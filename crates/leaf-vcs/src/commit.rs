use crate::{Entry, Error, History, REF, Result, View};
use gix::{
    ObjectId,
    refs::{
        FullName,
        transaction::{PreviousValue, RefEdit},
    },
};
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Source {
    Idle,
    #[serde(alias = "restore-after", alias = "milestone-before")]
    RestoreBefore,
    Agent,
    Translator,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Metadata {
    pub source: Source,
    pub time: i64,
    pub head: Option<String>,
}

#[derive(Debug)]
pub struct Snapshot {
    pub entry: Entry,
    pub created: bool,
}

fn expected(old: Option<ObjectId>) -> PreviousValue {
    old.map_or(PreviousValue::MustNotExist, |v| {
        PreviousValue::MustExistAndMatch(v.into())
    })
}

impl History {
    fn commit(
        &self,
        tree: ObjectId,
        parent: Option<ObjectId>,
        message: String,
        milestone: bool,
    ) -> Result<ObjectId> {
        let mut committer = self.repo.committer().ok_or(Error::Invalid)??.to_owned()?;
        committer.time = gix::date::Time::now_local_or_utc();
        let mut author = self
            .repo
            .author()
            .transpose()?
            .map_or_else(|| committer.clone(), Into::into);
        author.time = committer.time;
        let extra_headers = if milestone {
            vec![("leaf-milestone".into(), "1".into())]
        } else {
            Vec::new()
        };
        let commit = gix::objs::Commit {
            tree,
            parents: parent.into_iter().collect(),
            author,
            committer,
            encoding: None,
            message: message.into(),
            extra_headers,
        };
        Ok(self.repo.write_object(commit)?.detach())
    }

    /// Store an immutable view on the hidden first-parent chain.
    /// # Errors
    /// Refuses to overwrite concurrent ref updates.
    pub fn snapshot(&self, view: &View, source: Source) -> Result<Snapshot> {
        if view.scan.head != self.head()? || view.scan.branch != self.repo.head_name()? {
            return Err(Error::Conflict);
        }
        let parent = self.tip()?;
        if let Some(id) = parent
            && self.repo.find_commit(id)?.tree_id()?.detach() == view.tree
            && (source == Source::RestoreBefore || self.visible(Some(id))? == Some(id))
        {
            return Ok(Snapshot {
                entry: self.entry(id, true)?,
                created: false,
            });
        }
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| Error::Invalid)?
            .as_millis();
        let meta = Metadata {
            source,
            time: i64::try_from(time).map_err(|_| Error::Invalid)?,
            head: view.scan.head.map(|h| h.to_string()),
        };
        let id = self.commit(view.tree, parent, serde_json::to_string(&meta)?, false)?;
        self.repo
            .reference(REF, id, expected(parent), "leaf snapshot")
            .map_err(|_| Error::Conflict)?;
        Ok(Snapshot {
            entry: self.entry(id, true)?,
            created: true,
        })
    }

    fn check_index(&self) -> Result<()> {
        let actual = self.repo.index_or_empty()?;
        let expected = self
            .repo
            .index_from_tree(&self.repo.head_tree_id_or_empty()?)?;
        let entries = actual
            .entries()
            .iter()
            .map(|e| (e.path(&actual), e.id, e.mode, e.stage_raw()));
        let pristine = expected
            .entries()
            .iter()
            .map(|e| (e.path(&expected), e.id, e.mode, 0));
        if !entries.eq(pristine) {
            return Err(Error::Busy("请先处理已暂存的改动"));
        }
        Ok(())
    }

    fn branch(&self, view: &View) -> Result<FullName> {
        let name = self.repo.head_name()?.ok_or(Error::Busy("HEAD 已分离"))?;
        if !name.as_bstr().starts_with(b"refs/heads/") || self.repo.state().is_some() {
            return Err(Error::Busy("请先结束 Git 操作"));
        }
        if view.scan.head != self.head()? || view.scan.branch.as_ref() != Some(&name) {
            return Err(Error::Conflict);
        }
        if view.scan.filtered || view.excluded_source {
            return Err(Error::Unavailable(
                "请检查 Git 内容转换和被忽略的源码".into(),
            ));
        }
        self.check_index()?;
        Ok(name)
    }

    /// Publish the validated tree and index without checking anything out.
    /// # Errors
    /// Refuses detached, in-progress, staged or concurrently changed repositories.
    pub fn milestone(&self, view: &View, name: &str) -> Result<Entry> {
        let name = name.trim();
        if name.is_empty() || name.contains(['\r', '\n', '\0']) {
            return Err(Error::Invalid);
        }
        let mut lock = gix::lock::File::acquire(
            self.repo.index_path(),
            gix::lock::acquire::Fail::Immediately,
            None,
            gix_fs::SharedPermissions::default(),
            None,
        )
        .map_err(|_| Error::Busy("索引已锁定"))?;
        let branch = self.branch(view)?;
        let tree = self.branch_tree(view)?;
        let parent = view.scan.head;
        let id = self.commit(tree, parent, name.into(), true)?;
        let entry = self.entry(id, false)?;
        self.repo
            .index_from_tree(&tree)?
            .write_to(&mut lock, gix::index::write::Options::default())?;
        if self.branch(view)? != branch {
            return Err(Error::Conflict);
        }
        self.repo
            .reference(
                branch.clone(),
                id,
                expected(parent),
                format!("commit: {name}"),
            )
            .map_err(|_| Error::Conflict)?;
        self.publish_index(lock, branch, id, parent)?;
        Ok(entry)
    }

    fn publish_index(
        &self,
        lock: gix::lock::File,
        branch: FullName,
        id: ObjectId,
        parent: Option<ObjectId>,
    ) -> Result<()> {
        if let Err(error) = lock.commit() {
            let check = expected(Some(id));
            let edit = match parent {
                Some(old) => RefEdit::update(branch, old, check, "index publish failed"),
                None => RefEdit::delete(branch, check),
            };
            self.repo.edit_reference(edit)?;
            return Err(Error::Unavailable(error.to_string()));
        }
        Ok(())
    }

    fn branch_tree(&self, view: &View) -> Result<ObjectId> {
        if view.scan.oversized.is_empty() {
            return Ok(view.tree);
        }
        let mut tree = self.repo.edit_tree(view.tree)?;
        for (path, (id, mode)) in self.commit_files(view.scan.head)? {
            if view.scan.oversized.contains(&path) {
                tree.upsert(path, mode, id)?;
            }
        }
        Ok(tree.write()?.detach())
    }
}

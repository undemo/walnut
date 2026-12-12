//! Demultiplex location replies on the engine's stdout even when the preview actor is idle.
use crate::TexError;
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, mpsc},
    time::Instant,
};

#[derive(Default)]
struct State {
    closed: bool,
    pending: HashMap<String, mpsc::Sender<Option<usize>>>,
}

#[derive(Clone, Default)]
pub(super) struct Replies(Arc<Mutex<State>>);

pub(super) struct Ticket {
    replies: Replies,
    token: String,
    rx: mpsc::Receiver<Option<usize>>,
}

impl Replies {
    pub(super) fn register(&self, token: &str) -> Result<Ticket, TexError> {
        let (tx, rx) = mpsc::channel();
        let mut state = self
            .0
            .lock()
            .map_err(|_| TexError::Live("reply channel closed".into()))?;
        if state.closed {
            return Err(TexError::Live("engine output closed".into()));
        }
        state.pending.insert(token.into(), tx);
        Ok(Ticket {
            replies: self.clone(),
            token: token.into(),
            rx,
        })
    }
    pub(super) fn deliver(&self, event: &[Value]) -> bool {
        if event.first().and_then(Value::as_str) != Some("leaf-location") {
            return false;
        }
        if let Some(token) = event.get(1).and_then(Value::as_str)
            && let Ok(mut state) = self.0.lock()
            && let Some(tx) = state.pending.remove(token)
        {
            let _ = tx.send(
                event
                    .get(2)
                    .and_then(Value::as_u64)
                    .and_then(|n| usize::try_from(n).ok()),
            );
        }
        true
    }
    pub(super) fn close(&self) {
        if let Ok(mut state) = self.0.lock() {
            state.closed = true;
            state.pending.clear();
        }
    }
}

impl Ticket {
    pub(super) fn wait(&self, deadline: Instant) -> Option<usize> {
        self.rx
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .ok()
            .flatten()
    }
}
impl Drop for Ticket {
    fn drop(&mut self) {
        if let Ok(mut state) = self.replies.0.lock() {
            state.pending.remove(&self.token);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::Duration;

    #[test]
    fn stdout_routes_out_of_order_replies_and_closes_waiters() -> Result<(), TexError> {
        let replies = Replies::default();
        let first = replies.register("first")?;
        let second = replies.register("second")?;
        let interrupted = replies.register("interrupted")?;
        assert!(!replies.deliver(&[json!("leaf-frame"), json!(1)]));
        assert!(replies.deliver(&[json!("leaf-location"), json!("second"), json!(9)]));
        assert!(replies.deliver(&[json!("leaf-location"), json!("first"), json!(-1)]));
        replies.close();
        assert!(replies.register("after exit").is_err());
        let deadline = Instant::now() + Duration::from_secs(10);
        assert_eq!(second.wait(deadline), Some(9));
        assert_eq!(first.wait(deadline), None);
        assert_eq!(interrupted.wait(deadline), None);
        Ok(())
    }
}

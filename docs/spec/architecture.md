# 架构

## 1. 设计原则

1. **单一权威**：服务端的工作区持有所有文档状态。前端、agent、翻译器都是工作区的客户端。
2. **单一写入路径**：任何对项目文件的修改都经过 `Workspace.apply(origin, change)`。预览、块索引、对齐表、快照策略都订阅这条路径的事件，不另开入口。
3. **协议是唯一契约**：前端只依赖 `@leaf/protocol`。后端内部类型（包括 pi 的类型）不出现在协议里。
4. **函数式核心，命令式外壳**：解析、对齐、锚点解析、差异计算是纯函数，可以脱离 IO 单独测试。文件、网络、进程、模型调用只出现在外壳层。
5. **依赖朝内**：领域层不知道传输层和框架。agent、翻译器通过端口接口（`WorkspacePort`）访问工作区，不直接引用服务端实现。
6. **稳定定位**：跨时间的定位一律用锚点（块 ID + 原文引用）。行号只用于显示。
7. **最新优先**：编译、翻译这类耗时任务，新请求到来时取消旧任务，只保留最新结果。

## 2. 系统总览

```
┌──────────────────────────── 前端（验证期：浏览器页面） ────────────────────────────┐
│  文件树 │ 编辑器（CodeMirror 6） │ PDF 预览（页面图片 + 框选层） │ 侧栏（Agent / 历史） │
│                    只依赖 @leaf/protocol 的类型与 RPC 客户端                       │
└──────────────────────┬──────────────────────────────────┬─────────────────────────┘
                WebSocket JSON-RPC                    HTTP（页面图片、附件上传）
┌──────────────────────▼──────────────────────────────────▼─────────────────────────┐
│ leaf-server（Node）                                                                │
│   transport ──► handlers ──► Workspace ◄── services（preview / sync / history / assets）
│                                  ▲                                                 │
│                          WorkspacePort（接口）                                      │
│                       ┌──────────┴──────────┐                                       │
│                 @leaf/agent（pi）     @leaf/bilingual（翻译）                        │
│                                                                                    │
│   @leaf/native（napi-rs 绑定，唯一接触 Rust 的 TS 包）                               │
└──────────────────────────────────┬─────────────────────────────────────────────────┘
┌──────────────────────────────────▼─────────────────────────────────────────────────┐
│ Rust crates：leaf-core │ leaf-tex │ leaf-synctex │ leaf-blocks │ leaf-vcs │ leaf-assets │
└────────────────────────────────────────────────────────────────────────────────────┘
```

## 3. 仓库结构

```
leaf/
├── Cargo.toml                 Rust workspace
├── package.json               pnpm workspace
├── justfile                   常用任务入口（dev、test、bench、lint），在开发容器内运行
├── docker/                    开发容器：Dockerfile、compose.yaml
├── scripts/dev                宿主机入口：在开发容器内执行命令，如 `scripts/dev just bench …`
├── crates/
│   ├── leaf-core/             领域类型：TextRange、BlockId、Diagnostic、FileChange。无 IO
│   ├── leaf-tex/              编译：PreviewEngine trait，FullBuild 与 Live 两种实现，页面光栅化
│   ├── leaf-synctex/          SyncTeX 解析，正向与反向查询
│   ├── leaf-blocks/           tree-sitter-latex 分块，块 ID 协调（reconcile）
│   ├── leaf-vcs/              gix：快照、里程碑、差异、读取历史版本
│   ├── leaf-assets/           图片转换与压缩
│   ├── leaf-node/             napi-rs 绑定，导出给 Node。只做类型转换与线程调度
│   └── leaf-bench/            命令行基准：回放编辑脚本，测预览延迟
├── packages/
│   ├── protocol/              @leaf/protocol：方法表、通知表、zod schema、类型化 RPC 客户端
│   ├── native/                @leaf/native：加载 leaf-node 产物，附带生成的 .d.ts
│   ├── workspace-port/        @leaf/workspace-port：WorkspacePort 接口与工作区事件类型，无实现
│   ├── server/                @leaf/server：leaf-server 可执行程序
│   ├── agent/                 @leaf/agent：pi 集成，工具定义，补丁生成
│   ├── bilingual/             @leaf/bilingual：对齐、增量翻译、术语表
│   └── web/                   @leaf/web：验证期前端
├── spikes/                    技术验证原型，不进入产品代码，P0 后只读
├── fixtures/
│   ├── zh-thesis/             中文 ctex 论文，约 20 页，多文件，含图表公式与参考文献
│   └── en-ieee/               英文 IEEEtran 论文，约 8 页
└── docs/
    ├── spec/                  本规格说明
    └── spikes/                技术验证报告
```

### 依赖规则

```
web ─────────► protocol
server ──────► protocol, workspace-port, agent, bilingual, native
agent ───────► protocol, workspace-port
bilingual ───► protocol, workspace-port
workspace-port ► protocol
native ──────► leaf-node ──► leaf-tex / leaf-synctex / leaf-blocks / leaf-vcs / leaf-assets ──► leaf-core
```

- `web` 只能依赖 `protocol`。CI 中用 lint 规则禁止 `web` 引用其他内部包。
- `agent`、`bilingual` 只依赖 `@leaf/workspace-port` 接口和 `protocol` 中的领域类型，不依赖 `server` 实现。`server` 实现该接口并注入，依赖方向因此没有环。
- Rust crate 之间只能依赖 `leaf-core` 和各自明确需要的 crate，`leaf-node` 是唯一的汇聚点。
- `leaf-core` 不允许依赖任何 IO crate（`std::fs`、`tokio` 等），由 lint 检查。

## 4. 领域模型

协议中的领域类型（TypeScript 表示，Rust 侧有对应结构）：

```ts
type FilePath = Brand<string, 'FilePath'>;   // 相对项目根目录，正斜杠，已规范化
type BlockId  = Brand<string, 'BlockId'>;    // 形如 "b_01JF…"（ULID）

/** 文本范围。偏移量单位是 UTF-16 码元，与 JS 字符串和 CodeMirror 一致。 */
interface TextRange { from: number; to: number }

type BlockKind = 'heading' | 'paragraph' | 'caption' | 'equation' | 'list-item' | 'environment';

interface Block {
  id: BlockId;
  path: FilePath;
  kind: BlockKind;
  range: TextRange;
  hash: string;          // 规范化后内容的哈希，用于冷启动时的块 ID 协调
  parent?: BlockId;      // 所属章节标题
}

/** 稳定定位。思路同 W3C Web Annotation 的 TextQuoteSelector。 */
interface Anchor {
  path: FilePath;
  blockId: BlockId;
  quote: string;         // 被选中的原文；为空表示整个块
  prefix: string;        // quote 之前最多 32 个字符，用于消歧
  suffix: string;        // quote 之后最多 32 个字符
}

type Origin = 'user' | 'agent' | 'translator' | 'history' | 'external';

interface Patch {
  id: string;
  origin: Origin;
  anchor: Anchor;
  before: string;        // 提案生成时 anchor 指向的原文
  after: string;
  rationale?: string;
  status: 'proposed' | 'accepted' | 'rejected' | 'conflicted';
}

interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  path: FilePath;
  line: number;
  message: string;
  raw: string;           // 原始 TeX 日志片段
}
```

### 偏移量单位

协议和前端统一使用 UTF-16 码元偏移（中文字符各占 1 个码元，emoji 等占 2 个）。Rust 内部使用 UTF-8 字节偏移。转换只在 `leaf-node` 绑定层发生一次，由 `leaf-core::text::Utf16Index` 负责，其他 crate 不处理这个问题。

## 5. 工作区与写入路径

工作区是每个打开项目一个实例的 actor：所有写操作排队串行执行，读操作可以并发。

```ts
interface WorkspacePort {
  read(path: FilePath): Promise<string>;
  blocks(path?: FilePath): Promise<Block[]>;
  outline(): Promise<OutlineNode[]>;
  resolve(anchor: Anchor): Promise<ResolvedAnchor | AnchorLost>;
  propose(patch: Omit<Patch, 'id' | 'status'>): Promise<Patch>;
  apply(origin: Origin, change: FileChange): Promise<void>;
  on<E extends WorkspaceEvent['type']>(type: E, listener: Listener<E>): Unsubscribe;
}
```

一次写入的流程：

```
apply(origin, change)
  1. 校验路径在项目根目录内
  2. 转换为 CodeMirror ChangeSet，追加到该文档的更新序列，版本号 +1
  3. 写入内存文档；按防抖策略落盘
  4. 发出 WorkspaceEvent { type: 'changed', path, origin, changes, version }
       ├─► 协议层：广播 doc.updates 给所有客户端
       ├─► 块索引：增量重新分块，协调块 ID
       ├─► 预览服务：标记脏，调度编译（最新优先）
       ├─► 双语服务：更新对齐状态，调度翻译（仅 origin 为 user 时）
       └─► 历史服务：按快照策略计时
```

### 文档同步

采用 `@codemirror/collab` 的权威服务端模型：

- 客户端提交 `doc.push { path, version, updates }`。版本号与服务端一致时接受；否则拒绝，客户端先应用服务端推来的更新、变基本地改动后重试。
- 服务端通过 `doc.updates` 通知推送其他来源的更新，客户端不需要轮询。
- agent、翻译器、回滚产生的修改在服务端转成 ChangeSet，走同一个更新序列。编辑器因此能正确合并用户正在输入的内容。

### 外部修改

文件监听器（Rust `notify` crate）发现磁盘文件被其他程序修改时，计算与内存版本的差异，以 `origin: 'external'` 调用 `apply`。

## 6. 协议

### 传输

- WebSocket 上跑 JSON-RPC 2.0：请求、响应、通知。
- 二进制数据走 HTTP：
  - `GET /pages/:hash.png?scale=2`：页面图片，按内容哈希寻址，可永久缓存。
  - `POST /assets`：附件上传（multipart）。
- 连接时在 URL 带启动令牌：`ws://127.0.0.1:<port>/rpc?token=<token>`。

### 定义方式

方法和通知以表的形式集中声明，类型从表中推导，服务端处理函数做穷尽检查：

```ts
// packages/protocol/src/methods.ts
export const methods = {
  'project.open': method({ params: z.object({ root: z.string() }), result: ProjectInfo }),
  'doc.open':     method({ params: z.object({ path: FilePath }), result: DocState }),
  'doc.push':     method({ params: DocPush, result: z.object({ accepted: z.boolean() }) }),
  // …
} as const satisfies MethodTable;

export const notifications = {
  'doc.updates':   DocUpdates,
  'preview.frame': PreviewFrame,
  // …
} as const satisfies NotificationTable;
```

```ts
// 前端
const info = await rpc.call('project.open', { root });
rpc.on('preview.frame', frame => store.setFrame(frame));

// 服务端：缺少任一方法的处理函数都会编译失败
export const handlers = defineHandlers(methods, {
  'project.open': ({ root }, ctx) => ctx.projects.open(root),
  // …
});
```

- schema 用 zod 编写，服务端在入口处校验所有入参。
- 方法名采用 `命名空间.动词` 形式。命名空间：`project`、`fs`、`doc`、`preview`、`sync`、`history`、`agent`、`patch`、`bilingual`、`assets`。
- 每个阶段新增的方法和通知在 phases.md 中列出。

### 错误

领域错误统一为 `LeafError { code, message, data? }`，`code` 是字符串枚举（如 `path_outside_project`、`version_conflict`、`anchor_lost`），映射为 JSON-RPC 错误对象的 `data.code`。前端按 `code` 分支处理，不解析 `message`。

## 7. 预览管线

### 引擎接口

```rust
// crates/leaf-tex/src/engine.rs
pub trait PreviewEngine: Send {
    /// 把文件改动同步给引擎并产出新的预览帧。
    /// 收到更新的请求时，调用方通过 cancel 令牌取消旧调用。
    fn update(&mut self, changes: &[FileChange], cancel: &CancelToken) -> Result<PreviewFrame, TexError>;

    /// 把指定页面光栅化为 PNG。
    fn render_page(&self, page: PageRef, scale: f32) -> Result<Vec<u8>, TexError>;
}

pub struct PreviewFrame {
    pub revision: u64,
    pub pages: Vec<PageRef>,          // 每页：序号、尺寸、内容哈希
    pub diagnostics: Vec<Diagnostic>,
    pub sync: SyncIndex,              // 本次产物的 SyncTeX 索引
}
```

两个实现：

| 实现 | 原理 | 用途 |
|---|---|---|
| `FullBuild` | Tectonic 完整编译；导言区预编译为 format 文件缓存；产出 PDF 后用 MuPDF 计算每页内容哈希 | P1 起可用；实时引擎不可用时作为回退；L2 收敛编译（交叉引用、参考文献） |
| `Live` | 基于 TeXpresso：修改版 XeTeX 在排版过程中保留检查点，改动后从受影响位置之前的检查点恢复，只重排后续内容 | P2 起的默认引擎，前提是 P0 验证通过 |

### 变化页刷新

预览帧只包含页面哈希列表。前端对比新旧列表，只请求哈希变了的页面图片。无论用哪个引擎，“只刷新变化的页”这个行为都由同一机制保证。

### 调度

```
changed 事件 ─► 防抖 30ms ─► 取消在途 Live 更新 ─► Live.update ─► preview.frame（快速、可能含未收敛引用）
                         └─► 防抖 1.5s ─► FullBuild（后台）  ─► preview.frame（收敛后的最终结果）
```

前端始终显示 `revision` 最大的帧。

## 8. 定位：SyncTeX 与锚点

### 正向与反向跳转

- 源码到 PDF：`sync.forward { path, line }` 返回页码和矩形。
- PDF 到源码：`sync.backward { page, x, y }` 返回文件和行号。

### 框选解析为锚点

`sync.resolveSelection { page, rect }` 的处理步骤（全部在 Rust 中完成）：

1. 在矩形内按网格采样若干点，逐点做 SyncTeX 反向查询，得到候选（文件，行号）集合。
2. 把行号映射到块，按命中次数排序，得到候选块。
3. 用 MuPDF 提取矩形内的 PDF 文本。
4. 把候选块的源码去掉 TeX 命令后，与 PDF 文本做模糊匹配，找到对应的源码子串。
5. 返回 `{ anchor, lineRange, confidence }`。置信度低于阈值时退化为整块锚点（`quote` 为空）。

框中内容是图或表时，额外返回 `snapshotUrl`，供 agent 作为图片输入。

### 锚点解析

`Workspace.resolve(anchor)`：先在 `blockId` 对应的块内查找 `quote`，用 `prefix`/`suffix` 消歧；找不到则在整个文件中查找；仍然找不到返回 `AnchorLost`，相关补丁标为 `conflicted`。

### 块 ID 协调

块 ID 存在 `.leaf/blocks.json`，不写入 `.tex` 文件。

- **增量**：每次修改后 tree-sitter 增量重新解析。未被修改覆盖的块保留 ID（范围平移）；一个旧块对应一个新块时保留 ID；拆分时第一段保留 ID；合并时保留较长者的 ID；其余为新 ID。
- **冷启动**（项目在 leaf 外被修改过）：先按内容哈希精确匹配，再按顺序和相似度匹配剩余块。

这部分是纯函数 `reconcile(old: &[Block], new: &[Block], edits: &[Edit]) -> Vec<Block>`，用快照测试覆盖拆分、合并、移动等情况。

## 9. Agent

- 使用 `@earendil-works/pi-agent-core` 的 `Agent` 和 `@earendil-works/pi-ai` 的模型层，每个会话一个 `Agent` 实例。
- 不使用 pi-coding-agent 的 bash、write 工具。只注册论文领域工具：

| 工具 | 作用 |
|---|---|
| `outline` | 返回章节树和块 ID |
| `read_blocks` | 按块 ID 或章节读取源码 |
| `search` | 在项目内全文搜索 |
| `propose_edit` | 以锚点和新文本提交补丁，不直接写入 |
| `compile_status` | 返回最近一次预览帧的诊断信息 |

- 用户消息附带的上下文（锚点、框选截图）由 `@leaf/agent` 组装成提示，前端只传锚点对象。
- pi 的事件在 `@leaf/agent` 内映射为协议中的 `AgentEvent`（文本增量、工具调用开始/结束、补丁提出、结束），pi 的类型不进入协议。这一层是防腐层，pi 升级时只改这里。
- 会话持久化到 `.leaf/sessions/<id>.jsonl`。
- 补丁被接受时，工作区以 `origin: 'agent'` 写入，并立即触发一次快照。

## 10. 双语同步

### 数据

```
.leaf/zh/<与英文相同的相对路径>.tex    中文影子文档
.leaf/align.json                      [{ zh: BlockId, en: BlockId, zhHash, enHash, status }]
.leaf/glossary.toml                   术语表：中文 → 英文，可附说明
```

### 状态

| 状态 | 含义 | 触发 |
|---|---|---|
| `synced` | 两侧一致 | 翻译完成并应用 |
| `pending` | 中文已改，翻译排队中 | 中文块变化 |
| `zh-stale` | 英文被直接修改，中文落后 | 英文块变化且来源不是翻译器 |
| `conflict` | 上次同步后两侧都被修改 | 同时满足上两条 |
| `pinned` | 用户锁定英文，不再自动覆盖 | 用户操作 |

### 增量翻译

翻译器是直接的模型调用（经 pi-ai），不是 agent 会话。输入：术语表命中项、前后各一个块的英文作为语境、旧中文、新中文、旧英文。要求：在旧英文上做与中文改动对应的最小修改，保留未受影响的措辞。

LaTeX 结构保护：翻译前把 `\cite{…}`、`\ref{…}`、`\label{…}`、行内公式、自定义宏替换为占位符 `⟦0⟧`、`⟦1⟧`…，翻译后还原并校验占位符完整，不完整则判为失败并重试一次。这一步是纯函数，单独测试。

翻译结果作为 `origin: 'translator'` 的补丁。默认自动接受（用户的预期是“英文跟着变”），`conflict` 和 `pinned` 状态下改为等待审阅。

### 初始化

- 只有英文：按块把英文翻译成中文，生成影子文档。
- 只有中文草稿：用户把中文文件导入为影子文档，按块生成英文。

## 11. 历史

- 项目不是 git 仓库时，首次打开询问是否初始化。
- **快照**：提交到 `refs/leaf/snapshots`，不改变 HEAD、索引和用户的分支。触发：编辑停止 2 分钟、接受补丁、回滚之前、创建里程碑之前。
- **里程碑**：在当前分支上创建普通提交，提交信息即里程碑名称。用户在其他 git 工具里能看到它。
- **回滚**：读取历史版本的内容，以 `origin: 'history'` 调用 `apply`，然后产生一个新快照。粒度支持整个项目、单个文件、单个块。
- **差异**：按块对比，显示块级的增删改。
- `.leaf/cache/` 和编译产物写入 `.gitignore`；`.leaf/` 下的其他内容（影子文档、对齐表、术语表、会话）纳入版本管理。

## 12. 附件

- `POST /assets` 接收文件，`leaf-assets` 按类型处理：HEIC/WebP 转 PNG，SVG 用 resvg 转 PDF，长边超过 3000px 的位图缩放。
- 文件写入 `figures/`（重名时追加序号），返回路径和建议插入的代码片段。
- 前端在光标处插入代码片段，这次插入是普通的用户编辑。
- 文件树支持新建、重命名、删除；删除需要二次确认，且删除前会自动快照。

## 13. 项目目录

```
paper/
├── main.tex
├── sections/…
├── figures/…
├── refs.bib
└── .leaf/
    ├── project.toml        主文件、引擎、语言配置
    ├── blocks.json         块 ID 表
    ├── align.json          对齐表
    ├── glossary.toml       术语表
    ├── zh/…                中文影子文档
    ├── sessions/…          agent 会话
    └── cache/              编译缓存（不纳入版本管理）
```

## 14. 安全

- 服务只监听 `127.0.0.1`，端口随机。启动时生成随机令牌，WebSocket 和 HTTP 请求都必须携带；同时校验 `Origin` 头，防止其他网页访问本地服务。
- 所有路径参数经过规范化，并校验在项目根目录内。
- Tectonic 关闭 shell-escape。
- agent 没有 shell 和任意写文件工具，只能读项目内容和提交补丁。
- 模型 API 密钥从环境变量读取，不写入日志，不写入项目目录。
- 附件上传限制单文件 50MB，按扩展名和文件头双重校验类型。

## 15. 可观测性

- 服务端使用结构化日志（pino），每次写入、编译、翻译、agent 调用带 `traceId`。
- 预览管线记录各阶段耗时（防抖、引擎、光栅化），供 `leaf-bench` 和验收使用。
- 验证期前端提供一个调试面板，显示最近的协议消息和耗时。

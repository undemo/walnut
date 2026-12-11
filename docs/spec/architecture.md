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
│   │   └── texpresso/        产品 C 引擎的固定上游版本、补丁系列、export.c 与构建脚本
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
├── spikes/                    技术验证原型，live2 只保留基准协议薄壳和实验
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

### 修订、输入与页事件

PreviewService 为每次接受的工作区改动分配递增的项目修订 revision。两级引擎共用此修订。文档版本用于协作变基。打开项目和调试切换引擎也分配修订，使之前的任务失效。

```rust
// leaf-tex 接口示意
trait PreviewEngine: Send {
    fn update(&mut self, request: Update<'_>, cancel: &CancelToken,
              on_page: &mut dyn FnMut(PageReady)) -> Result<PreviewFrame, TexError>;
    fn render_page(&self, hash: &str, scale: f64) -> Result<Vec<u8>, TexError>;
}
```

Update 含修订、从引擎已同步状态到目标状态的改动及可选的视口主页面号（从 1 开始）。浏览器随编辑附上页号，Rust 用编辑起点的字节偏移选择段落快照，无须额外传光标。没有页提示时按排版顺序发布。外部保存、增删子文件及图片变化也产生修订。取消和合并须补齐中间输入；Workspace 将宿主保存的文本转换为范围编辑。多个文本改动按顺序在同一进程组执行，最后一个改动确认后才对外发布该修订。修改的文本保存在会话内存中，创建候选或冷启动时写入隔离镜像。图片内容变化和文件删除须重新解析依赖，从最新工程重建。FullBuild 读取该修订已落盘的工程，如果编译期间发生改动则丢弃旧结果。

`PageReady { revision, page }` 是 Rust 有序回调，表示新图已可读取。终帧携带完整页表、诊断及引擎耗时。成功终帧确定总页数。FullBuild 输出本修订的辅助文件和诊断，故障兜底时可直接输出页面。源码错误返回诊断，取消和进程故障走错误通道。leaf-node 转换类型、在线程池运行阻塞调用并依序转发页事件和结束事件。

### 两级调度

```text
工作区接受改动 → 分配修订 r → 取消旧定时器和在途任务
  ├─ 立即调度 Live，只合并尚未处理的编辑
  │    └─ 当前页 → 后续变化页 → 文末，各次发布 preview.frame(r, live)
  └─ 停笔 → flush → FullBuild 多轮 → aux/bbl → 候选 Live2 会话从头排至文末
        修订仍为 r → 原子提升候选会话并发布 converged → 回收旧交互进程组
        新编辑先到 → 取消并回收候选会话 → 当前交互会话处理新输入
  Live2 故障、退出或活动任务超时 → 直接以 FullBuild 页面兜底
```

Live 的 Rust 会话管理修订、取消、段落快照和页事件，驱动独立的 TeXpresso/XeTeX 子进程。C 引擎沿用固定上游版本与 P0b 的最终补丁，额外支持候选会话启动时设置段落检查点，并在达到进程数上限抽稀时保留该检查点。共享内存传输 RGB/QOI，局部重画纯文字页。基准薄壳调用同一会话。构建使用 O2 和 glibc。

FullBuild 复用 P1 的 Tectonic 和导言区缓存，隔离辅助文件，按工程需要运行 BibTeX 或 Biber，再排版至辅助文件稳定。辅助文件稳定后，从该修订一致的源码、图片及 aux/bbl 创建候选 Live2 会话，由它从头排到文末。启动时把最近的编辑文件和段落字节位置传给候选引擎，在首次读过段落前保存检查点，快照抽稀时保留它。候选页在本地暂存直到整篇成功。

在工作区的一次串行操作内复核修订、切换活动会话并发布 converged，此后同页输入沿用该会话的引用编号和快照。旧会话在提升后首个当前页可读时开始后台回收，最长等待 32 ms。回收任务等待整个旧进程组退出。若新编辑先到，立即使候选失效并停止其排版，交互会话照常处理输入；后台完成候选进程组与临时产物的回收。下次停笔时再收敛。达到轮数上限仍未收敛时报告诊断。快速路径跳过 P1 的 350 ms 等待，后台等待值由阶段 2 连续打字与停笔实测确定。调试模式 full 仅调度 FullBuild。

### 服务端合并与前端显示

每个修订维护已发布页集合和最近好页。每次通知都是完整的可显示页表，首次打开可以从空表渐进增加。新标签通过 preview.current 读取相同的合并结果。

| 当前修订的事件 | 页表处理 |
|---|---|
| 渐进页 | 图像可读后替换该页，其他页继续显示。 |
| 首条 TeX 错误 | 立即停止本修订发布新页。错误终帧保留本修订已经发布的页，从首个未发布页起沿用最近好页。用 P1 的日志解析器生成 Diagnostic。普通未解析引用警告允许继续排版。 |
| 同修订收敛终帧 | 完整且成功收敛时以实际变化的页原位更新引用等内容，此时才可移除已消失的尾页。遇错时两级共用已发布集合，旧 PDF、截短的终帧或后到的诊断均不能撤回好页。已因源码错误停止发布的修订等修正后在新修订恢复。 |
| 取消或过期事件 | 服务端按最新请求修订丢弃，已收敛修订的迟到 live 事件也丢弃。 |

服务端为同修订的每次发布递增 seq。浏览器按 (revision, seq) 接受通知和 preview.current 响应，拒绝同修订从 converged 回到 live。stage 表示调度阶段。正常的 live 和 converged 画面都由 Live2 渲染。Live2 故障期间允许直接用 FullBuild 的整篇图像兜底，即使所有页的哈希都变化。converged 的失败结果带诊断。错误期间新旧页交界可能缺行或重复，修复后按正常分页恢复。

两引擎在同一原生倍率内计算 XXH3-128（种子 0），以 32 个小写十六进制字符表示。输入为宽、高（各 4 字节大端）及该倍率下白底无 alpha 的紧凑 RGB 像素。1×、2×、3× 分别以 72、144、216 dpi 光栅化，每页仅绘制一次。客户端打开或变更倍率时上报当前档位，服务端按已连接预览中的最高档位建会话。档位变化分配新修订并从最新源码和已收敛辅助文件重建。低倍率请求可缩小原生图。高倍率等待相应档位的新页，期间保留屏幕上的旧图。合并页表要持有各页可渲染的产物，在途请求结束后才可清理被替换的版本。前端按页号、哈希与倍率复用图片，只预加载并解码变化页，解码完成时再次核对目标哈希和倍率后原位换图，保留页面占位和滚动锚点。

timings 的单位为毫秒。queueMs 从接受改动到本级任务开始，engineMs 从引擎调用到本次页事件或终帧，rasterMs 是其中已观测到的累计光栅化时间，totalMs 从接受改动到服务端发帧。日志按相同修订和阶段记录上述值，并记录恢复原因、收敛轮数和 HTTP 编码耗时。浏览器在本地时钟上单独测图片请求、解码和显示。

### 崩溃恢复与内存

EOF、异常退出或活动任务超时后，回收整个引擎进程组，释放未引用的临时目录及 /dev/shm 文件。保留已发布图像，FullBuild 立即兜底。用最新工程自动重建 Live，连续失败时退避。重建期间的新编辑保存在待提交的文件镜像中，冷启动有独立的取消令牌。若有待提交编辑，替代进程排出当前可见页后即可追平最新修订，连续输入期间也可重新发布快速帧。没有该页的事件时等待终帧。切换到 FullBuild 与关闭会话会取消重建。

每个 Live2 会话的快照私有页预算默认 64 MiB（LEAF_SNAPSHOT_BUDGET_MIB），最多 32 个引擎进程。正文每次新页 shipout 后，在下一次有新读取记录时建检查点，尚未编辑过的段落可从附近恢复。已知编辑段落仍保留段首检查点。达到预算时优先保留光标前驱，按相邻快照间的物理页跨度、读取记录跨度依次选择淘汰项。回滚时立即停止活动分支，并唤醒要恢复的快照。失效的中间快照退出可推迟到首张替换页 shipout 后，期间计入同一预算，遇到进程退出或会话关闭即回收。

当前页及前后邻页各最多缓存一张 8 MiB 原始图。低配目标为 4 核、8 GB，docker/compose.lowend.yaml 将容器限定在 CPU 0、1，配额 2 CPU、内存 2 GiB、无交换。常规档由操作系统调度。记录交互 Live2 进程组（含被重新托管的快照）、候选 Live2 进程组和同时运行的 FullBuild 等预览进程，总 PSS ≤1.5 GB；另列共享内存文件大小、峰值及 OOM 计数。[P0b 内存与风险](../spikes/p0b-live2.md)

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

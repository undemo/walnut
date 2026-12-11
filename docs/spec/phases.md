# 分阶段计划

每个阶段都是一个纵向切片：从 Rust 到协议到前端打通一条完整的用户路径，结束时可以人工演示和验收。后一阶段只在前一阶段的基础上加东西，不推倒重来。

## 阶段总览

| 阶段 | 名称 | 用户能做到的事 | 依赖 |
|---|---|---|---|
| P0 | 预览引擎技术验证 | （命令行）编辑论文，测出增量预览延迟，确定引擎方案 | 无 |
| P1 | 行走骨架 | 在浏览器里打开项目、编辑源码、看到编译后的 PDF 和错误 | P0 |
| P2 | 实时预览 | 边打字边看 PDF，只刷新变化的页；公式在编辑器里行内预览 | P1 |
| P3 | 定位 | 源码与 PDF 双向跳转；在 PDF 上框选，得到准确的源码锚点 | P2 |
| P4 | 历史 | 自动快照、命名里程碑、按块查看差异、回滚 | P3 |
| P5 | Agent | 带着锚点和 agent 对话，审阅并接受补丁 | P3、P4 |
| P6 | 双语 | 左中右英，改中文英文自动跟随，术语表，联动滚动 | P3、P4 |
| P7 | 附件与文件管理 | 拖入图片自动转换并插入；管理项目文件 | P1 |
| P8 | 写作质量 | 引用核验、编译错误一键修复、投稿前检查 | P5 |
| R | 前端重构 | 交给设计 agent：dockview 分屏、正式视觉、Electron 打包 | P6 |

P7 只依赖 P1，可以穿插在任意阶段之后做。

## 每阶段的固定结构

- **目标**：一句话。
- **范围**：做什么，明确不做什么。
- **交付**：按模块列出。
- **协议增量**：新增的方法（→）和通知（←）。
- **人工验收**：可以照着操作的步骤和预期结果。
- **完成定义**：自动化检查项。所有阶段都隐含：lint 零警告、新增代码有测试、本文件的协议清单已更新。

---

## P0 预览引擎技术验证

**目标**：用数据决定实时预览引擎走 Live（改造 TeXpresso）还是 FullBuild（Tectonic 加缓存）。

**背景**：TeXpresso 使用修改版 XeTeX 实现增量排版，用 MuPDF 渲染，但页面显示在它自己的 SDL 窗口里，没有无界面的页面导出接口。要嵌入 leaf，需要改造它。

**范围**
- 做：开发容器；测试论文；两种方案的最小原型；基准工具；报告。
- 不做：服务端、前端、产品协议。

**原型约定**：两个原型都是常驻进程，实现同一个“原型驱动协议”，基准工具因此可以用同一套代码测两者。
- 输入（stdin，每行一个 JSON）：`{"op":"open","path","text"}`、`{"op":"change","path","from","to","text"}`（UTF-8 字节偏移）、`{"op":"quit"}`。
- 输出（stdout，每行一个 JSON）：`{"event":"frame","revision","pages":[{"index","hash","png"}],"changed":[页序号],"diagnostics":[…],"timings":{…}}`。收到 frame 事件时，`changed` 中列出的 PNG 必须已经写完。
- 这份协议只用于 P0，放在 `spikes/README.md` 中说明。它的形状与产品中的 `PreviewFrame` 一致，方便结论迁移。

**交付**

| 模块 | 内容 |
|---|---|
| `docker/`、`scripts/dev`、`justfile` | 开发容器与任务入口（见 conventions.md“开发环境”） |
| `fixtures/zh-thesis` | 中文 ctex 论文，约 20 页，多文件，含图、表、公式、参考文献 |
| `fixtures/en-ieee` | 英文 IEEEtran 论文，约 8 页 |
| `fixtures/edits/*.jsonl` | 编辑脚本：改第 1 页、第 10 页、最后一页的段落；改导言区；引入语法错误 |
| `spikes/live`（原型 A） | 给 TeXpresso 增加无界面模式，实现原型驱动协议，每次排版后把变化页面输出为 PNG。上游代码按固定提交获取，我们的修改以补丁文件保存 |
| `spikes/fullbuild`（原型 B） | Tectonic 编译；导言区 format 缓存；MuPDF 计算每页内容哈希，只光栅化变化页；实现原型驱动协议 |
| `crates/leaf-bench` | 启动原型进程，回放编辑脚本，记录编辑发出到 frame 事件的延迟（p50/p95）和重新生成的页 |
| `docs/spikes/p0-preview.md` | 报告：延迟数据、中文字体与 ctex 兼容性、TeXpresso 许可证、改造工作量估计、结论 |

**决策规则**
- 原型 A 在 zh-thesis 第 10 页编辑上 p50 < 300ms，且改造代码量可控（无需大规模修改 XeTeX 本体）：选 Live，FullBuild 作为后台收敛编译和回退。
- 否则：P2 只用 FullBuild，目标 p50 < 1.5s；Live 推迟，作为后续优化项。
- 两种情况下 `PreviewEngine` 接口都不变，后续阶段不受影响。

实际结论：P2 采用 Live2 发布当前页和后续变化页，FullBuild 负责后台收敛与兜底。[P0 选型](../spikes/p0-preview.md) · [P0b 最终实测](../spikes/p0b-live2.md)

**人工验收**
1. 在只装了 Docker 的宿主机上运行 `scripts/dev just setup`，完成镜像和两个原型的构建。
2. 运行 `scripts/dev just bench live zh-thesis page10` 和 `scripts/dev just bench fullbuild zh-thesis page10`，终端输出每次编辑的延迟和重新生成的页码。
3. 运行 `scripts/dev just spike-watch live fixtures/zh-thesis`（以及 `fullbuild`），在 macOS 上用任意编辑器修改第 10 页的段落并保存；`out/` 目录下只有第 10 页及之后的 PNG 更新时间发生变化（原型 A），或只有内容真正变化的页更新（原型 B）。
4. 打开生成的 PNG，中文字符、公式、图片显示正确。
5. 阅读报告，结论与数据一致，并给出明确选择。

**完成定义**
- 两个原型都能在开发容器中从干净状态按报告中的步骤构建运行。
- 基准结果写入报告，可复现；报告注明测量环境（Docker Desktop on Apple Silicon）及其对数值的可能影响。
- `leaf-bench` 符合 conventions.md 的 Rust 规范；原型代码可以从简，但要能读懂。

---

## P1 行走骨架

**目标**：打通前端到 Rust 的完整链路：打开项目、编辑、完整编译、看到 PDF 和错误。

**范围**
- 做：仓库脚手架；协议框架；工作区与写入路径；文档同步；FullBuild 引擎；页面图片服务；最简前端（文件树、编辑器、PDF 页面、诊断列表）。
- 不做：Live 引擎、SyncTeX、块、任何 AI 功能。

**交付**

| 模块 | 内容 |
|---|---|
| 仓库 | pnpm 与 Cargo workspace、justfile、Biome、clippy 配置、CI（lint 与测试） |
| `leaf-core` | `TextRange`、`FileChange`、`Diagnostic`、`Utf16Index` |
| `leaf-tex` | `PreviewEngine` trait；`FullBuild` 实现（Tectonic、导言区缓存、页面哈希、光栅化）；TeX 日志解析为诊断 |
| `leaf-node` | 暴露 `FullBuild`；UTF-16 偏移转换；错误转换 |
| `@leaf/protocol` | `method`/`defineHandlers`/类型化客户端；本阶段的方法与通知 |
| `@leaf/server` | transport、handlers、`Workspace`（collab 模型、落盘防抖、文件监听）、`PreviewService`；启动时打印带令牌的访问地址 |
| `@leaf/web` | 三栏布局：文件树、CodeMirror 编辑器（LaTeX 语法高亮）、PDF 页面列表；底部诊断栏，点击跳到对应行；调试面板 |

**协议增量**
- → `project.open { root }` → `ProjectInfo { mainFile, files }`
- → `fs.list {}` → `FileEntry[]`
- → `doc.open { path }` → `DocState { text, version }`
- → `doc.push { path, version, updates }` → `{ accepted }`
- → `preview.current {}` → `PreviewFrame | null`
- ← `doc.updates { path, version, updates, origin }`
- ← `preview.frame PreviewFrame`
- ← `fs.changed { added, removed, modified }`
- HTTP `GET /pages/:hash.png?scale=`

**人工验收**
1. `just dev fixtures/zh-thesis`，终端打印访问地址；浏览器打开后看到文件树和 PDF 首屏。
2. 在文件树中打开 `sections/intro.tex`，修改一句话，约 1–3 秒后 PDF 中对应页更新；其他页的图片没有重新下载（调试面板可见）。
3. 删除一个 `}`，诊断栏出现错误，点击后编辑器跳到对应行；恢复后错误消失。
4. 在系统自带的文本编辑器里修改同一文件并保存，浏览器中的编辑器内容同步更新。
5. 打开两个浏览器标签页，在一个里输入，另一个实时看到相同内容。
6. 不带令牌访问地址，连接被拒绝。

**完成定义**
- `Workspace` 写入路径、collab 版本冲突与变基、`Utf16Index` 有单元测试（含中文与 emoji 用例）。
- 服务端集成测试：脚本打开 fixture、推送修改、收到新预览帧。
- `web` 包不引用除 `protocol` 外的任何内部包（lint 检查）。

---

## P2 实时预览

**目标**　打字时当前页跟随输入，文字跨页时下一页及时接上。暂时写错 TeX 时保留已交付的页面，修正后自动恢复。

**范围**　Live2 逐页发布，FullBuild 多轮生成 aux/bbl，由候选 Live2 会话排版，成功后提升为交互会话并交付收敛画面；Live 故障时允许直接使用 FullBuild 图像兜底。覆盖多文件、图片与外部保存。交互考核以当前页和跨页对为准，全文续排作后台指标。源码与 PDF 坐标互查留在 P3。

**交付**

| 模块 | 内容 |
|---|---|
| leaf-tex、spikes/live2 | 生产 Live 会话、修订、取消、页事件、诊断、进程重建及共享内存回收。crates/leaf-tex/texpresso/ 持有 C 补丁、export.c 与构建脚本，由 just setup 调用。spikes/live2 仅保留原型协议薄壳和实验。 |
| leaf-tex、leaf-node | 复用 FullBuild，支持多轮、按需运行 BibTeX/Biber。绑定负责类型转换、线程池和错误转换。 |
| @leaf/protocol、@leaf/server | 修订级两级调度、错误保页、收敛与兜底切换，帧与日志带分阶段计时。 |
| @leaf/web | 变化页预加载、解码再换图，保持滚动位置。调试面板显示修订、stage、耗时和实际请求。CodeMirror 用 KaTeX 展示光标外公式。 |
| leaf-bench、CI、scripts/e2e.mjs | 产品引擎回归基准、浏览器验收和 out/p2 下的证据。 |

**协议增量**

| 方向 | 方法或通知 | 参数和结果 |
|---|---|---|
| → | doc.push | 在 P1 参数中加入可选的 `visiblePage?: number`（视口主页面号，正整数）。结果仍为 `{ accepted: boolean }`。 |
| → | preview.setScale | `{ scale: 1 或 2 或 3 }` → `{}`，预览打开及设备倍率变化时上报。服务端按连接记录需求，最高档位变化时重建会话并分配修订。 |
| → | preview.setEngine | `{ engine: 'live' 或 'full' }` → `{}`，工作区级调试。live 恢复默认两级调度，full 仅完整编译，切换后重新调度。 |
| ← | preview.frame | `{ revision, seq, stage, pages, diagnostics, timings }`。stage 为 live 或 converged，seq 为同修订内递增的非负整数。pages 仍为 P1 页引用数组，含沿用的好页。 |
| → | preview.current | `{}` → 上述合并帧或 null。沿用 P1 的哈希 PNG 地址和倍率参数。 |

timings 含非负数 queueMs、engineMs、totalMs，可选 rasterMs。服务端发自同一次编辑的渐进页和收敛帧共用 revision。具体边界与过期帧处理见 [架构第 7 节](architecture.md#7-预览管线)。

**人工验收**　用 zh-thesis 的完整副本，在 DPR 2 的浏览器核验原生 144 dpi 图像。数字目标和采样口径见 [关键指标](README.md#关键指标)。

1. 首次打开副本，等到首个 converged 帧，把第 10 页滚入视口。在此前未编辑的 H22cA 段的“值得调整仪器”前输入一个“仍”，记录首次输入到第 10 页新图显示的时间。等收敛后删除该字，再等收敛，在同页 H22bA 段的“高于参考尺”前首次输入“略”，独立记录切换段落首键。每轮用新副本，两个首键场景各计 p50/p95。
2. 在 H22cA 段每 80 ms 输入一字共 30 字，逐键记录到第 10 页显示的耗时和交付修订。初次加载后，第 1–9 页 PNG 新请求为零；期间各页无闪白、滚动锚点稳定。
3. 回放 page10-cross-insert，核对第 10 页重新断行、第 11 页接上移来的文字，再还原；计时止于两页都显示新图。
4. 在副本中添加一个此前没有编号的文献条目和对应的 `\cite`。快速帧显示 `[?]`，停止输入后同修订收敛帧显示正确编号。随后在引用所在页继续输入，编号保持正确。核对不相关页的哈希与网络请求。
5. 在编辑器输入 `$E=mc^2$`、`\(a+b\)` 及 equation 环境。光标移出后显示排版，移入可编辑源码；KaTeX 无法渲染的内容显示原文。
6. 分别输入未闭合环境和 `\frac{a}{`，观察诊断。对照首条错误前的最后一张页表，验证已发布页保留、未发布页沿用最近好页，等待 FullBuild 后再核对。补齐语法后诊断消失，跨页移动的文字完整恢复。
7. 在副本编辑时终止当前 Live2 子进程，浏览器保留已显示页，FullBuild 自动接手并交付最新修订；继续编辑后重新收到 live 帧。记录进程重建及旧资源回收。
8. 从宿主编辑副本中的子文件并保存，记录宿主保存至相应页新图显示的耗时，核对增量更新持续使用同一进程组。新标签读到与已打开标签一致的页面和诊断。

**完成定义**

- 阶段 1 首先比较未修改的 zh-thesis、en-ieee 两份副本。分别用 Live2 和产品 FullBuild 渲染所有页，按架构第 7 节的尺寸与 RGB 定义逐页实测，列出像素相同页数 / 总页数。任一页不同即提供两图与差异截图，提交协调者决定收敛策略后再实施迁移。
- Rust 测试覆盖修订顺序、取消与补齐输入、崩溃重建、多文件和外部依赖改动。编辑态、还原态逐页解码交付图，与同引擎同 dpi 独立新编对照像素。
- 假引擎单测覆盖过期帧、同修订保页、错误终帧、兜底及恢复。真实服务与协议客户端推送第 10 页编辑，先得 live 后得 converged，仅内容变化页的哈希改变。
- CI 记录同档同脚本 p50/p95，对已有 P0b 同口径基线回退超过 20% 则失败并定位原因。新增指标由首份验收数据建立可复测基线。测速前确认无其他 Leaf 容器运行并保存负载，低配验证预览总 PSS ≤1.5 GB。最终验收在三个段落之间来回输入 300 键，记录进程数、快照私有内存峰值及退出后的共享内存残余。在 59 页 zh-long 副本上，分别测常规和低配 2× ↔ 3× 切换的峰值总 PSS。
- 在独立 Docker 项目经 scripts/dev 从干净状态运行 just setup、just lint、just test、just e2e。Playwright 执行以上可自动化项目，宿主保存沿用双终端方式。out/p2/report.md 给出逐项结果、延迟、规模、限制与复跑步骤，附截图与 acceptance.json。

---

## P3 定位

**目标**：源码与 PDF 精确互相定位；框选能转换为稳定的锚点。

**范围**
- 做：SyncTeX 双向查询；块模型与块 ID 协调；框选解析；编辑器选区生成锚点；锚点解析。
- 不做：把锚点发给 agent（P5）。

**交付**

| 模块 | 内容 |
|---|---|
| `leaf-synctex` | SyncTeX 解析；正向与反向查询；矩形采样查询 |
| `leaf-blocks` | tree-sitter-latex 分块；`reconcile` 增量协调与冷启动协调；`.leaf/blocks.json` 读写 |
| `leaf-tex` | MuPDF 提取矩形内文本 |
| `leaf-core` | 锚点匹配：去 TeX 命令的文本规范化、模糊匹配、前后文消歧 |
| `@leaf/server` | `SyncService`；`Workspace.resolve`；块索引订阅写入事件 |
| `@leaf/web` | PDF 上按住修饰键点击跳转到源码；编辑器中快捷键跳到 PDF 并高亮；PDF 框选工具；“锚点检查器”面板，显示解析结果（文件、行号、块 ID、引用文本、置信度），并在编辑器中高亮 |

**协议增量**
- → `sync.forward { path, line }` → `{ page, rect }[]`
- → `sync.backward { page, x, y }` → `{ path, line }`
- → `sync.resolveSelection { page, rect }` → `{ anchor, lineRange, confidence, snapshotUrl? }`
- → `sync.anchorFromRange { path, range }` → `Anchor`
- → `sync.resolveAnchor { anchor }` → `ResolvedAnchor | AnchorLost`
- → `doc.blocks { path }` → `Block[]`

**人工验收**
1. 在 PDF 某段文字上点击，编辑器跳到对应行；在编辑器某行按快捷键，PDF 滚到对应位置并闪烁高亮。
2. 在 PDF 上框选半句话，锚点检查器显示的引用文本与框选内容一致，编辑器中高亮的正是这半句。
3. 框选一个跨两段的区域，结果包含两个块（或给出整块锚点并标注低置信度）。
4. 框选一张图，结果指向 `figure` 环境，并带有截图地址。
5. 保存一个锚点后，在它前面插入几段文字，再点“重新解析”，仍然高亮原来的半句话。
6. 在锚点所在段落中间回车拆成两段，锚点仍能解析。

**完成定义**
- `reconcile` 的快照测试覆盖：不变、修改、拆分、合并、移动、删除、冷启动。
- 锚点匹配测试覆盖：含命令（`\textbf{…}`）、含公式、中文、重复短语消歧。
- 框选解析在 fixture 上的准确率测试：预设 30 个框选区域及期望结果，命中率 ≥ 90%。

---

## P4 历史

**目标**：任何修改都可以查看和回滚，为后续 AI 修改提供安全网。

**范围**
- 做：自动快照；里程碑；时间线；按块差异；项目、文件、块三种粒度回滚。
- 不做：PDF 视觉对比（列入待办）。

**交付**

| 模块 | 内容 |
|---|---|
| `leaf-vcs` | 初始化仓库；写快照到隐藏 ref（不动 HEAD 和索引）；创建里程碑提交；读取历史版本；列出时间线 |
| `leaf-blocks` | 两个版本之间的块级差异 |
| `@leaf/server` | `HistoryService`：快照策略、回滚经由 `Workspace.apply(origin: 'history')`，回滚前后各一个快照 |
| `@leaf/web` | 侧栏“历史”标签：时间线（快照与里程碑区分显示，标注来源）；选中一项显示块级差异；回滚按钮带确认 |

**协议增量**
- → `history.list { path? }` → `HistoryEntry[]`
- → `history.diff { from, to, path? }` → `BlockDiff[]`
- → `history.createMilestone { name }` → `HistoryEntry`
- → `history.restore { entry, scope: 'project' | { path } | { blockId } }`
- ← `history.changed { entry }`

**人工验收**
1. 打开一个非 git 目录的项目，提示初始化；确认后生成仓库。
2. 编辑后停止 2 分钟，时间线出现一个新快照；用 `git log` 查看当前分支，不包含快照。
3. 创建里程碑“初稿”，`git log` 中出现该提交。
4. 选中较早的快照，差异视图按段落显示新增、删除、修改。
5. 只回滚某一个段落，其他段落保持当前内容；时间线出现“回滚”来源的新快照。
6. 撤销上一步：选中回滚前的快照再回滚一次，内容恢复。

**完成定义**
- `leaf-vcs` 集成测试：快照不影响 HEAD、索引和工作区中未跟踪文件。
- 回滚的三种粒度有服务端集成测试。

---

## P5 Agent

**目标**：用户可以带着框选内容和 agent 对话，所有修改以补丁形式审阅。

**范围**
- 做：pi 集成；论文领域工具；补丁生成、解析、接受、拒绝；会话持久化；模型选择。
- 不做：引用核验、错误修复等专项能力（P8）。

**交付**

| 模块 | 内容 |
|---|---|
| `@leaf/agent` | `AgentSession`：封装 pi `Agent`；工具 `outline`、`read_blocks`、`search`、`propose_edit`、`compile_status`；pi 事件到 `AgentEvent` 的映射；系统提示词；会话读写 `.leaf/sessions/` |
| `@leaf/server` | `PatchService`：补丁存储、锚点重新解析、冲突检测；接受时写入并触发快照 |
| `@leaf/web` | 侧栏“Agent”标签：会话列表、消息流（流式文本、工具调用折叠显示）；输入框上方显示已附加的锚点卡片；从锚点检查器或编辑器选区“发送给 Agent”；补丁卡片（差异预览、接受、拒绝、全部接受）；补丁对应位置在编辑器中高亮 |

**协议增量**
- → `agent.listSessions {}` / `agent.createSession { model? }`
- → `agent.prompt { sessionId, text, anchors, images? }`
- → `agent.abort { sessionId }`
- → `agent.listModels {}`
- → `patch.list { status? }` / `patch.accept { id }` / `patch.reject { id }`
- ← `agent.event { sessionId, event: AgentEvent }`
- ← `patch.changed { patch }`

**人工验收**
1. 设置环境变量中的 API 密钥并启动，模型下拉框列出可用模型。
2. 在 PDF 上框选一段，点“发送给 Agent”，输入“让这段更简洁”；回复流式出现，随后出现补丁卡片，差异只涉及框选的那段。
3. 接受补丁，编辑器内容更新，预览随之刷新，历史中出现“agent”来源的快照。
4. 让 agent 修改另一段，补丁生成后先手动改掉那段的原文，再点接受：补丁显示为冲突，不会写入。
5. 问“第三章讲了什么”，agent 调用 `outline` 和 `read_blocks` 后回答，不产生补丁。
6. 重启服务后，会话列表和历史消息仍在。
7. 生成过程中点停止，生成中断，已产生的补丁保留。

**完成定义**
- 使用假模型（通过 pi-ai 接口注入）测试完整流程：提问、工具调用、补丁生成、接受。
- 事件映射有单元测试；协议中不出现 pi 的类型（类型检查保证）。
- agent 工具无法读取项目根目录外的文件（测试覆盖路径越界）。

---

## P6 双语

**目标**：左中文右英文，改中文时英文自动做最小修改；直接改英文时中文标记为过期。

**范围**
- 做：影子文档；对齐表；增量翻译；占位符保护；术语表；状态显示；联动滚动；两种初始化方式。
- 不做：中文版 PDF（列入待办）。

**交付**

| 模块 | 内容 |
|---|---|
| `@leaf/bilingual` | 对齐表维护；状态机；`protect`/`restore` 占位符；翻译提示构建与结果校验；最新优先的块级翻译队列；初始化（英译中、中译英） |
| `@leaf/server` | `BilingualService`：订阅写入事件，调用翻译器，以 `origin: 'translator'` 产生补丁并按状态决定是否自动接受 |
| `@leaf/web` | 双栏视图：左中文影子文档，右英文源文件；块边缘的状态色条（同步、等待、过期、冲突、锁定）；按块联动滚动；块菜单：重新翻译、反向同步、锁定；术语表编辑面板 |

**协议增量**
- → `bilingual.init { direction: 'en-to-zh' | 'zh-to-en' }`
- → `bilingual.status { path }` → `AlignmentEntry[]`
- → `bilingual.retranslate { zhBlockId }` / `bilingual.backSync { enBlockId }` / `bilingual.pin { enBlockId, pinned }`
- → `bilingual.glossary.get {}` / `bilingual.glossary.set { entries }`
- ← `bilingual.changed { entries }`

**人工验收**
1. 在 en-ieee 上执行英译中初始化，左栏出现中文，每个块一一对应，滚动时两侧对齐。
2. 修改中文某句的一个词，停止输入约 3 秒内，右侧对应英文只改动相应的词语，其余措辞不变。
3. 中文中的 `\cite{…}` 和行内公式翻译后原样保留。
4. 在术语表中加入“注意力机制 → attention mechanism”，改动包含该词的段落，英文使用了指定译法。
5. 直接修改某段英文，左侧对应中文块显示“过期”；点“反向同步”，中文更新。
6. 先改英文，再改对应中文，块显示“冲突”，英文不自动改写，出现待审阅补丁。
7. 锁定一段英文后改中文，英文不变。
8. 回滚历史后，对齐状态与内容一致。

**完成定义**
- 占位符保护的属性测试：任意 LaTeX 片段经 `protect` 再 `restore` 后与原文一致。
- 状态机的每个转换有单元测试。
- 用假翻译器测试队列：连续修改同一块只保留最后一次翻译。

---

## P7 附件与文件管理

**目标**：像 Overleaf 一样上传图片和附件，并管理项目文件。

**交付**

| 模块 | 内容 |
|---|---|
| `leaf-assets` | 类型识别（扩展名加文件头）；HEIC/WebP 转 PNG；SVG 转 PDF；大图缩放 |
| `@leaf/server` | `POST /assets`；`AssetService`；文件新建、重命名、删除（删除前快照） |
| `@leaf/web` | 拖入编辑器或文件树上传；上传进度；完成后在光标处插入 `figure` 代码片段；文件树右键菜单；图片文件点击预览 |

**协议增量**
- HTTP `POST /assets` → `{ path, snippet }`
- → `fs.create { path, kind }` / `fs.rename { from, to }` / `fs.delete { path }`

**人工验收**
1. 把一张 HEIC 照片拖进编辑器，`figures/` 下出现 PNG，光标处插入 `\begin{figure}…\includegraphics{figures/…}…`，预览中显示图片。
2. 拖入 SVG，得到 PDF 文件并正常显示。
3. 拖入同名文件，自动追加序号，不覆盖已有文件。
4. 拖入一个改了扩展名的可执行文件，被拒绝并提示原因。
5. 重命名、删除文件，文件树和编辑器标签同步更新；删除后能从历史恢复。

**完成定义**
- 每种转换有测试，输入样例放在 `fixtures/assets/`。
- 路径越界、超大文件、类型伪装有测试。

---

## P8 写作质量

**目标**：降低 AI 写作和投稿的常见风险。

**交付**

| 能力 | 内容 |
|---|---|
| 引用核验 | 解析 `.bib`，向 Crossref、Semantic Scholar、arXiv 查询每条文献；查不到或元数据不符的条目在编辑器和文献列表中标红；结果缓存在 `.leaf/cache/` |
| 编译错误一键修复 | 诊断栏每条错误旁有“修复”按钮，发起一次带错误上下文的 agent 请求，产出补丁 |
| 投稿前检查 | 页数上限、未定义的引用与标签、未使用的图片、双盲匿名检查（作者、致谢、自引措辞）；检查项可按期刊模板配置 |
| 拖入 PDF 文献 | 提取 DOI，查询 Crossref 生成 BibTeX 并追加到 `.bib` |

**协议增量**
- → `quality.verifyCitations {}` → `CitationCheck[]`
- → `quality.fixDiagnostic { diagnosticId }` → `{ sessionId }`
- → `quality.preflight { profile }` → `PreflightResult[]`
- ← `quality.citationsChanged { checks }`

**人工验收**
1. 在 `.bib` 中加入一条编造的文献，运行核验，该条标红并给出原因；真实文献显示为通过。
2. 制造一个缺少宏包的错误，点“修复”，得到添加 `\usepackage` 的补丁。
3. 在双盲模式下运行投稿前检查，列出作者信息和致谢段落的位置，点击可跳转。
4. 拖入一篇带 DOI 的论文 PDF，`.bib` 中新增对应条目。

**完成定义**
- 外部文献接口通过接口注入假实现测试；真实接口有限流与超时处理。
- 外部请求只发送文献元数据，不发送论文正文（代码审查项）。

---

## R 前端重构

**目标**：后端功能稳定后，由设计 agent 重做前端，后端不改动。

**前提**
- P1–P6 完成，协议在两周内没有破坏性变更。
- 每个界面都有截图和人工验收清单，作为重构后的回归标准。

**交给设计 agent 的材料**
- `packages/protocol`（只读）、本规格说明、现有 `packages/web` 代码、各界面截图。
- 硬性规则：不得修改 `crates/`、`packages/` 下除 `web` 以外的任何目录；需要新接口时提出协议变更请求，由人工评审。

**范围**
- dockview 拖拽分屏、标签页、浮动面板，布局持久化。
- 正式的视觉设计、明暗主题、快捷键体系、命令面板。
- Electron 外壳：启动时拉起 `leaf-server` 子进程，通过本地端口连接；macOS 打包与签名。

**人工验收**
- 重跑 P1–P8 的全部人工验收清单，结果与重构前一致。
- 拖拽任意面板到任意位置并重启应用，布局保持。

---

## 待办（未排期）

- 模拟审稿人：按目标期刊标准生成批注，批注挂在块上，可逐条交给 agent。
- 导出 Word（pandoc），中英文都支持。
- latexdiff 修订稿：两个里程碑之间生成带修订标记的 PDF。
- Zotero 同步（Better BibTeX）。
- 图表脚本绑定：图片关联生成脚本，数据变化时重新出图。
- PDF 视觉对比：两个版本逐页叠加显示差异。
- 中文影子文档的 PDF 预览。
- Typst 作为可选的排版引擎。
- 与 Overleaf 的 git 同步。

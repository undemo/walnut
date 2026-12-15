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
| P7 | 附件与文件管理 | 拖入附件、管理项目文件、请 Agent 提案插图 | P2–P6 |
| P8 | 写作质量 | 引用核验、编译错误一键修复、投稿前检查 | P5 |
| R | 前端重构 | walnut 工作区、写作交互与审阅 | P7 |

P7 复用 P4 历史、P5 提案与 P6 双语写入。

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

**目标**　在 PDF 点正文跳到源码行，在编辑器按快捷键滚到 PDF 并高亮光标所在块或选区覆盖的所有块。PDF 框选结果可保存为锚点，插入前文或拆段后仍能找回原文。

**范围**　已发布且同源的 Live 页支持双向跳转；PDF 框选在当前修订收敛并准备好文本 PDF 后开放。覆盖 FullBuild 兜底、外部编辑、多文件及中英文。P5 接入 agent。

**交付**

| 模块 | 内容 |
|---|---|
| leaf-synctex、leaf-blocks | 正反查与矩形采样，tree-sitter 分块、reconcile、块清单读写。 |
| leaf-core、leaf-tex | 引用匹配与上下文消歧，同源排版产物、MuPDF 取字及截图。框选算法在 Rust。 |
| leaf-node、protocol、server | 单次 UTF-16 边界转换、协议、SyncService、Workspace.resolve 和块索引事件订阅。 |
| web、scripts/e2e.mjs | 双向跳转、PDF 框选、编辑器高亮、锚点检查器、保存与重解析。P2、P3 均有真实浏览器验收。 |

**协议增量**

页号、行号从 1 开始。`Rect` 用左上原点的 PDF 点；`TextRange` 用 UTF-16 半开区间。下表沿用第 4 节的 FilePath、Anchor、Block 和 P2 的文档版本、页哈希。View 指发起操作时看到的帧；同修订的无关页更新不使当前页查询失效。

```ts
type View = { revision: number; seq: number };
type Page = View & { page: number; hash: string };
type Rect = { x: number; y: number; width: number; height: number };
type Hit = { page: number; hash: string; rect: Rect };
type Located = { path: FilePath; version: number; range: TextRange;
  lineRange: { from: number; to: number } }; // 含两端行号
type Selection = Located & { anchor: Anchor; confidence: number }; // 0–1
type Resolution = ({ status: 'resolved' } & Located) | { status: 'lost' };
```

| 方法 | 参数 | 结果 |
|---|---|---|
| sync.forward | `View & {path,version,range:TextRange}`，空区间表示光标 | `View & {hits:Hit[]}`，当前可定位的整块高亮框，按阅读顺序，同页同栏连续行合并。 |
| sync.backward | `Page & {x,y}` | `View & {target:(Located & {line:number}) 或 null}`，无命中返回 null。 |
| sync.resolveSelection | `Page & {rect:Rect}` | `View & {items:Selection[],snapshotUrl?:string}`，跨块依阅读顺序，图表附截图。 |
| sync.resolveAnchor | `{anchor:Anchor}` | `Resolution`。 |
| doc.blocks | `{path,version}` | `{version,blocks:Block[]}`。 |
| preview.frame、preview.current | 沿用 P2 | 帧增加 `syncState:'pending' 或 'ready' 或 'unavailable'`，描述 PDF 框选就绪状态。首次就绪通知递增 seq。 |
| GET snapshotUrl | 协议客户端附启动令牌 | PNG；未认证 403，修订过期 404。 |

当前新页的记录尚未闭合时，跳转请求可等到该页就绪；等待中发生新编辑即失效。过期图、未发布的目标页或尚未就绪的框选返回 `sync_pending`。排版失败或产物不可用返回 `sync_unavailable`。合法空白区域返回空命中。

文件版本冲突为 `version_conflict`，越页坐标、非法矩形或越界源码范围为 `invalid_params`。其余错误沿用 P1。

**人工验收**　使用 zh-thesis 和 en-ieee 副本，第 2–6 项在底栏打开「调试」并展开默认收起的「定位」，在这里核对路径、行号、块 ID、引用、置信度及可用的截图地址。

1. 在中文第 10 页的“值得调整仪器”按 Alt/Option 点击，编辑器跳到 study4.tex 的 H22cA 行。滚到首页，在该行按 Alt/Option+Enter，预览回到第 10 页并闪烁整段。用英文双栏、1×/2×/3× 和浏览器缩放复核位置。跨栏或跨页的段落应分框，预览滚到首框。选中相邻两段的部分源码，应圈住两段全文。
2. 在 PDF 框住“值得调整仪器”，编辑器只高亮这六字，在「定位」核对文件、块及引用。
3. 框相邻两段的末行与首行，「定位」按顺序给出两个块。只有唯一块归属而缺少内容证据时应显示低置信度 50%；再框页边空白应在 PDF 卡内短暂提示无命中。
4. 框中文图的主体，「定位」应显示 figure 并可打开所见区域的截图；框表应定位 table 并返回截图，两者置信度均为 100%；仅框图注应返回图注文字。
5. 在「定位」保存半句锚点，在前文插入三段，点“重新解析”应高亮原半句。删除该唯一引用后显示丢失。
6. 还原并保存锚点，在 H22cA 与引用之间按两次回车拆段，仍能解析到后半段。关闭并重开项目后在「定位」核对块 ID。
7. 在目标前插入源码行，立即点击旧图，应提示更新并保留光标。新第 10 页已显示时再次点击，应在 FullBuild 收敛前命中新行。在第 10 页输入后立即点击第 3 页正文，应在整篇收敛前跳到该处源码。另在提交后立即按源码快捷键，目标可用时自动跳转一次；等待期间继续输入则原跳转作废。语法错误保页期间应有明确提示。
8. 做标准跨页插入，在 live 帧上框末行，等待提示应出现且没有新锚点。框选 ready 后在第 11 页重新圈选移来的文字，结果应与新位置一致。延迟的旧回复不能覆盖此次选择。

**完成定义**

- reconcile 快照覆盖不变、修改、拆分、合并、移动、删除、冷启动。PDF 框选生成的锚点可保存与重解析，匹配覆盖 TeX 命令、公式、中文、重复短语消歧。
- 正文行距、字形边缘及紧邻行尾的点击命中最近行，页边、栏间中心及较大段间空白无命中。框选只采纳框内实际相交的排版记录。
- 正向高亮覆盖多源码行的段落、跨栏与跨页的段落、选区跨两段及公式块。图注单独高亮，列表项按整项高亮。
- 真实双样稿验证多文件双向往返。服务测试应覆盖第 10 页输入后立即点击第 3 页保留前缀仍正确跳转、像素先于页记录、修订变化但页哈希相同、待办快捷键取消、旧图点击、未收敛框选、故障兜底及编辑后重解析。
- **固定 30 框**。两稿各 15，每稿 4 个半句、3 个整段、2 个跨段、1 个陈列公式、1 张图、1 张表、1 个图注半句、1 个重复短语、1 个主文件摘要。正文分布至少 4 个子文件，英文覆盖两栏。至少一框紧邻栏间空白，一张图只框图体。
- **先标注后实现**。用真实收敛页独立划框，冻结源码指纹、截图、页号、点坐标、预期文件、块种类和源码精确范围。逐项回放，不依算法输出调框。文本只允许裁去两端空白；跨段必须两个范围及次序均正确，图表须环境、截图都正确。缺项、多项、错误、整块替代短句均计失败。逐项公布，至少 27/30 命中。
- 记录两档最后一键至框选就绪、双向与框选 p50/p95。服务端框选 p95 <50 ms；按 P2 基线验 CI 20% 线、低配总 PSS ≤1.5 GB，保留 300 键和 59 页切倍率回归。
- 独立 leaf-p3 项目经 scripts/dev 从干净状态通过 just setup、just lint、just test、just e2e。out/p3/report.md 包含八项结果、耗时、准确率、规模、限制和复跑步骤，并附截图和 acceptance.json。[测量口径](README.md#关键指标)

---

## P4 历史

**目标**　写作时自动保存历史，需要时能按段落查看改动，回滚一段、一个文件或整个项目，再从顶部提示撤销本次回滚。

**范围**　支持项目根的本地 Git 仓库、停笔两分钟快照、命名里程碑、分页时间线、块差异与三种向前回滚。历史仅做可操作的侧栏，视觉设计留给 R。P5 接入接受补丁后的快照。PDF 视觉对比留待后续。

**交付**

| 模块 | 内容 |
|---|---|
| leaf-vcs | gix 初始化、隐藏 ref 快照、分支里程碑、时间线、读取版本、文件比较和恢复计划。 |
| leaf-blocks | 复用 P3 的分块、清单和 reconcile，配对历史版本的块，定位可恢复范围。 |
| leaf-node、native、protocol | 异步绑定、错误和 UTF-16 转换，类型化 RPC 契约。 |
| server | HistoryService 管理触发、去重和通知。Workspace.apply 统一处理历史文本、文件增删和二进制。 |
| web、scripts/e2e.mjs | 初始化提示、历史侧栏、命名、按段查看、确认回滚及浏览器验收。 |

**协议增量**

沿用 P1 的 FileEntry 和 P3 的 Block、BlockId、TextRange。HistoryId 是完整提交 OID。HistoryPath 允许 FilePath、根 .gitignore 及 .leaf 下受管的规范相对路径，禁止 .git 和缓存。普通文档路径校验保持不变。时间用 Unix 毫秒，范围用 UTF-16 半开区间。可恢复范围由服务端给出。

```ts
type Repository = { state: 'missing' | 'ready' | 'unavailable'; needsIgnore: boolean; oversized: HistoryPath[] };
type Version = HistoryId | 'current';
type Scope = 'project' | { path: HistoryPath } | { path: FilePath; blockId: BlockId };
type Summary = { added: number; deleted: number; modified: number };
type HistoryEntry = { id: HistoryId; time: number; files: Summary } & (
  | { kind: 'snapshot'; source: 'idle' | 'agent'; head: HistoryId | null; parent: HistoryId | null }
  | { kind: 'milestone'; source: 'user' | 'external'; name: string }
);
type Side = { block: Block; text: string };
type Change = keyof Summary;
type BlockDiff = { change: Change; before: Side | null; after: Side | null;
  moved: boolean; restore: Scope | null };
type FileDiff = { path: HistoryPath; change: Change; binary: boolean;
  blocks: BlockDiff[]; restore: Scope | null };
type Comparison = { files: FileDiff[]; currentTree: string | null };
type HistoryPage = { entries: HistoryEntry[]; next: string | null };
type Restored = { undo: string | null; files: Summary };
type HistoryChange = { restored: true } | { entry: HistoryEntry } | { repository: Repository }
  | { error: { code: ErrorCode; message: string } };
```

| 方法或通知 | 参数 | 结果 |
|---|---|---|
| → project.open | `{root:string}` | `{mainFile:FilePath,files:FileEntry[],repository:Repository}`，缺仓库或不可用不阻断项目打开。 |
| → doc.save | `{path:FilePath}` | `{}`。立即保存当前打开文件，跳过 120 ms 防抖。文件未打开、不可用或写盘失败返回 `file_unavailable` 及原因。 |
| → history.init | `{}` | `Repository`，只在确认后建仓或补忽略规则。 |
| → history.list | `{path?:HistoryPath,cursor?:string,limit?:number}` | `HistoryPage`，默认 30，范围 1–100。next 为空表示结束，续页沿用原过滤条件。 |
| → history.diff | `{from:Version,to:Version,path?:HistoryPath}` | `Comparison`，path 只比较该文件。两端任一为 current 时返回整个当前树指纹，否则为 null。 |
| → history.createMilestone | `{name:string}` | `HistoryEntry`，含新分支提交 ID 和名称。 |
| → history.restore | `{entry:HistoryId,scope:Scope,currentTree:string}` 或 `{undo:string}` | `Restored`，正常回滚返回一次性 UUID，撤销或签发前已发生新编辑时为 null。撤销范围由服务端绑定。 |
| ← history.changed | `HistoryChange` | 回滚或撤销成功、初始化状态变化、每条可见新记录或后台故障分别通知所有客户端，复用快照不重复发。 |

默认选中最近一条可见记录，相邻自动版本折叠，内部恢复点及旧辅助记录不计入列表、摘要和分页。文件清单标题标明比较对象，空差异显示「与所选版本相同」。选中版本请求 `from:所选提交,to:'current'`。只在此方向返回可用的 restore 参数，其他方向或无法安全定位时为 null。新增块的 before 和删除块的 after 为 null，修改块两侧都有原文。已删除块保留历史原文，尝试恢复提示改用文件回滚。项目恢复使用同次差异的 currentTree。预览、文档和文件树沿用已有通知。

错误走 LeafError 和 JSON-RPC 的 data.code。ErrorCode 为协议错误枚举。无操作权限或失败时保留现有编辑能力。

| 适用范围 | 错误 |
|---|---|
| 所有方法 | 非法路径或参数、空或多行名称、无效游标、越界分页为 invalid_params，越过项目边界为 path_outside_project。意外故障为 internal_error。 |
| history.init、其他历史请求 | 不支持或损坏的仓库、忽略冲突和不安全文件为 history_unavailable。未初始化时除 init 外返回 history_disabled。超限文件列表随仓库状态变化持续显示在侧栏。 |
| list、diff、restore | 页间链头改变、当前视图过期或并发改写为 version_conflict。提交不存在或不属于当前时间线为 history_not_found。 |
| createMilestone | 已有暂存、分离 HEAD、合并、变基或锁冲突为 history_busy。发布前分支或索引变化为 version_conflict。 |
| restore | 仅单文件恢复超限文件为 history_too_large。路径不存在、缺主文件或禁止单独恢复的清单为 file_unavailable。块已丢失或歧义为 anchor_lost。内容相同为 history_unchanged。撤销凭据过期、已使用或写后内容变化为 history_undo_expired。撤销记录建立失败或文件恢复不完整为 history_incomplete，附 `data.recovery: {before: HistoryId 或 null, written: HistoryPath[]}`，依次为前快照 ID（初始化时为空）和已写入路径。 |

**人工验收**　用独立的 zh-thesis 副本，预先在副本根放入 old.txt。所有 Git 核对均在副本根进行。浏览器自动验收仅在测试启动时缩短等待，生产按两分钟验收。

1. 打开没有 .git 的副本，在初始化提示中选“暂不”。在编辑器输入文字后立即按 Cmd/Ctrl+S，核对当前文件落盘、标题旁「已保存」约两秒后消失、无下载和弹窗。焦点在侧栏时也能保存，保存本身不触发快照。编辑、预览正常，等待空闲间隔后仍无 .git，侧栏保留启用入口。确认启用后核对副本自己的 .git、.gitignore 和空时间线，外层仓库不变。
2. 打开 sections/study4.tex，修改 H22cA 后继续输入，停笔不足两分钟不出现记录。停满两分钟出现“另有 1 个自动保存版本”，展开看到“自动保存 · 时间”，记为 A。检查 refs/leaf/snapshots 指向 A，当前分支仍无提交。再等一个周期不重复记录。
3. 修改 H22bA，创建里程碑“初稿”。里程碑单列，之前和之后的连续自动版本各自折叠。`git log --oneline` 只有“初稿”，`git status --short` 为空。再次编辑停笔后核对当前分支仍只有“初稿”。
4. 在同一文件修改 H22cA、删除 H23bA、末尾插入独立新段，再编辑另一个子文件。选 A，标题标明所选记录。展开文件看到新增、删除和修改，修改段有前后原文和字词高亮。已删段提示原块丢失，可查看原文或恢复文件，不能覆盖邻段。
5. 在 H22bA 放置光标，选择 H22cA 回滚。先取消确认，核对内容没变。再确认，仅 H22cA 恢复。打开的编辑器立即更新，光标仍在原段原字旁，另一标签页和预览跟随更新，其他修改保留。页面顶部显示“已回滚段落 · 撤销”，等一个自动保存周期提示仍在。时间线没有“回滚前”“回滚后”“里程碑前”记录。
6. 点击顶部“撤销”，仅该段恢复，两个文件均与步骤 4 一致。提示改为“已撤销”，无二次撤销，点击关闭。再次查看 `git log`，分支无快照。
7. 选 A，确认只回滚 study4.tex，已删段恢复、新段消失，另一个子文件不变。核对打开文档无需重开，顶部出现“已回滚文件 · 撤销”。在其他文件输入后提示消失，旧撤销请求失效。
8. 在副本增加 new.txt，替换 figures/profile.png，删除 old.txt。选 A，确认项目回滚。核对新增文件消失、已删文件重现、原图字节一致，缓存和被忽略文件不动。点击“已回滚项目”旁的“撤销”，验证项目逐文件复原。

**完成定义**

- leaf-vcs 临时仓库集成测试核对快照前后 HEAD、当前分支、索引原始字节、已暂存内容、工作树和未跟踪文件不变。覆盖空仓、嵌套项目、忽略规则、二进制、超限文件跳过和单文件错误、链接、嵌套仓库、FIFO、gitfile、过滤器、树去重、分离 HEAD、操作中仓库、外部提交与切分支、分页和路径过滤、里程碑后状态。
- 块差异测试覆盖不变、修改、新增、删除、移动、拆分、合并，以及重复内容、无清单、中文和 emoji 偏移。服务单测覆盖计时、去重、来源、未落盘修改、快照期间继续输入和过期恢复计划。
- 真实 leaf-server 打开 zh-thesis 副本，验证块、文件、项目回滚及再次撤销，内部恢复点隐藏、自动版本折叠、撤销过期、文件增删、二进制、并发编辑变基、分支日志、中途失败停止并报告已写路径、前快照可恢复。回滚绝不重写历史。
- 阶段 1 测 Rust 快照、列表、差异。阶段 2 测真实服务上述操作、里程碑和三种回滚。常规档各至少 20 次，取最近秩 p50/p95。计时包含队列和工作区视图，回滚至撤销凭据返回，空闲快照不计等待。每次有实际改动，列表首屏 30 条，差异选相邻版本。保存逐次耗时和负载，复用情况单列。
- 沿用 P2 引擎 CI 20% 回退线和低配预览总 PSS ≤1.5 GB。真实两分钟空闲快照前后常规档各一轮 300 键，记录延迟和交付数，检查仓库工作未进入打字路径。测速前核对 docker ps 并独占 Leaf 容器窗口。
- 独立 leaf-p4 项目在干净环境经 scripts/dev 通过 just setup、just lint、just test、just e2e，P2、P3 用例继续通过。out/p4/ 保存各阶段证据、截图、acceptance.json 和 report.md，报告含逐项结果、耗时、交付规模、限制和人工复跑命令及端口。

---

## P5 Agent

**目标**

用户带着 PDF 框选或编辑器选区与 Agent 对话，能逐项审阅、接受、拒绝和回滚修改，期间正常写作和预览。

**范围**

- 集成 pi 预设模型清单、流式问答、五个论文工具、停止、会话恢复。补丁只由用户确认后写入，支持同会话全部接受、冲突检测、版本高亮和即时快照。
- 只做验证期侧栏。正式视觉留到 R，附件上传留到 P7，引用核验和编译错误一键修复留到 P8。无任意文件工具、截图上传、密钥输入或自动接受。

**交付**

| 模块 | 内容 |
|---|---|
| `@leaf/workspace-port` | 只依赖 protocol 的论文查询和提案接口 |
| `@leaf/agent` | 精确锁定 pi-agent-core 和 pi-ai 1.10.0、AgentSession、outline、read_blocks、search、propose_edit、compile_status、事件映射、上下文预算、会话 JSONL |
| `@leaf/protocol` | 品牌 ID、消息、用量、Patch、方法和通知的独立 schema |
| `@leaf/server`、leaf-node、leaf-vcs | 端口实现、选区锚点绑定、PatchService、处理器、会话目录排除规则。复用 P3 定位与 P4 快照入口 |
| `@leaf/web` | Agent 侧栏、模型及会话列表、流式 Markdown、块和文件链接、可折叠工具记录、停止、自动附加及右键固定选区、补丁差异与操作、编辑器高亮。只镜像服务端状态 |
| 验收 | `scripts/e2e.mjs`、`out/p5/acceptance.json`、截图、性能与用量记录、`out/p5/report.md` |

**协议增量**

沿用 [领域模型](architecture.md#4-领域模型) 的 Anchor、TextRange、Patch 和 PatchView。SessionId、PatchId、RunId 均为有品牌的 UUID，时间为 Unix 毫秒，计数和版本为非负整数。模型按 provider 和 id 唯一定位，可在会话空闲时切换模型和思考等级。工具定义与并发规则见 [第 9 节](architecture.md#9-agent)。

```ts
type ModelRef = { provider: string; id: string };
type ModelThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
type Session = { id: SessionId; model: ModelRef; thinking: ModelThinkingLevel; createdAt: number; running: boolean };
type Tool = 'outline' | 'read_blocks' | 'search' | 'propose_edit' | 'compile_status' | 'list_dir' | 'read_file' | 'image_info' | 'view_image';
type Usage = { requests: number; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };
type Quota =
  | { kind: "plan"; windows: { minutes: number; usedPercent: number; resetsAt: number }[] }
  | { kind: "balance"; remaining: number | null; used: number };
type Question = { text: string; anchors: Anchor[] };
type AgentEvent =
  | { type: 'start'; question: Question }
  | { type: 'text'; delta: string }
  | { type: 'tool-start'; callId: string; name: Tool }
  | { type: 'tool-end'; callId: string; name: Tool; isError: boolean; summary: string }
  | { type: 'patch'; patchId: PatchId }
  | { type: 'error'; code: 'model_error' | 'session_io' | 'interrupted'; message: string }
  | { type: 'end'; reason: 'completed' | 'aborted' | 'error'; usage: Usage; context: number };
type Run = { runId: RunId; events: AgentEvent[] };
type Review =
  | { item: PatchView; outcome: 'conflicted' }
  | { item: PatchView; outcome: 'accepted'; snapshotId: HistoryId }
  | { item: PatchView; outcome: 'snapshot_failed'; snapshotError: string };
```

每个 Run 从 start 开始，按序包含问题、文本、工具与补丁引用。历史可合并相邻文本增量。生成失败先 error 再 end，停止以 aborted 结束。用量是本次提问所有模型请求之和，cost 是按目录价格估算的美元花费，context 是最后一次请求的上下文 token 数。工具摘要最多 160 码元。补丁正文只经 patch 接口传输，当前状态由服务端确定。

| → 请求 | 结果 | 领域错误 |
|---|---|---|
| `agent.listModels {}` | `{models: (ModelRef & {name:string, account:string, thinking:ModelThinkingLevel[], contextWindow:number, image:boolean})[]}`，仅列凭据可用的预设，无密钥为空 | 无 |
| `agent.listSessions {}` | `{sessions:Session[]}`，新建在前 | session_io |
| `agent.createSession {model:ModelRef, thinking:ModelThinkingLevel, instructions?:string}` | `{session:Session}`，仅接受有凭据的预设，路由由服务端绑定 | model_unavailable、session_io |
| `agent.quota {provider}` | `{quota:Quota|null}`，套餐窗口含分钟数、已用百分比与重置时间，OpenRouter 返回美元余额及用量 | model_unavailable |
| `agent.configure {sessionId, model, thinking}` | `{session:Session}`，切换当前会话预设与思考等级并记入日志 | session_not_found、session_busy、model_unavailable、session_io |
| `agent.getSession {sessionId:SessionId}` | `{session:Session,seq:number,runs:Run[]}`，含未结束轮次 | session_not_found、session_io |
| `agent.selection {path:FilePath,version:number,range:TextRange}` | `{anchors:Anchor[]}` | path_outside_project、file_unavailable、version_conflict、anchor_lost、selection_too_large |
| `agent.locateBlock {id:BlockId}` | `{path:FilePath,version:number,range:TextRange} \| null`，未命中返回 null | file_unavailable、version_conflict |
| `agent.prompt {sessionId:SessionId,text:string,anchors:Anchor[]}` | 登记后立即回 `{runId:RunId}`，不等模型。旧会话的预设或凭据缺失时仍能查看，发送返回 model_unavailable | session_not_found、session_busy、model_unavailable、path_outside_project、file_unavailable、version_conflict、anchor_lost、selection_too_large、session_io |
| `agent.abort {sessionId:SessionId,runId:RunId}` | `{}`，已结束或不是当前轮则无操作 | session_not_found |
| `patch.list {sessionId:SessionId,status?:Patch['status']}` | `{items:PatchView[]}`，按提案顺序 | session_not_found、session_io、version_conflict |
| `patch.accept {id:PatchId}` | `Review` | 下列审阅错误 |
| `patch.reject {id:PatchId}` | `{item:PatchView}` | patch_not_found、patch_closed、session_io |
| `patch.acceptAll {sessionId:SessionId,ids:PatchId[]}` | `{results:Review[]}`，逐项返回接受或冲突 | session_not_found、下列审阅错误 |

- 共同错误为 invalid_params 和 internal_error，沿用第 6 节 LeafError。问题去空白后非空，最多 4096 码元。无选区传空数组。最多 8 个锚点且展开后原文共 ≤4096 码元。空选区、空批次和重复 ID 无效。选区过大返回 selection_too_large。服务端隐藏底层认证和 IO 错误详情。
- 文件链接复用项目清单。可编辑文件用 doc.open，其他文件使用带启动令牌的 `GET /file?path=<相对路径>`。常见位图原样查看，其他类型下载。未授权 403，越界、隐藏或已失效的路径 404。
- 审阅错误为 patch_not_found（含跨会话 ID）、patch_closed、version_conflict、history_disabled、history_unavailable、session_io。批次先校验 ID 和状态。原文变化、定位丢失、提案重叠返回 conflicted 和具体 reason，不中止批次。成功写入的 Review 带 snapshotId，若快照失败则改带 snapshotError，保留 accepted 并停止批次。其他中途错误沿用 RPC 错误返回。已处理项通过 patch.changed 通知，客户端出错后用 patch.list 重新核对状态。
- ← `agent.sessionChanged {session:Session}` 通知新建、配置和运行状态。← `agent.event {sessionId:SessionId,runId:RunId,seq:number,event:AgentEvent}` 按会话递增，重连用 getSession 补齐。← `patch.changed {item:PatchView}` 通知提案、状态或位置变化。文档、预览与历史复用既有通知。

**人工验收**

用仓库外的 zh-thesis 副本，根目录有独立 .git，历史已启用。真实模型在进程环境设置 pi 认可的密钥，自动验收由测试入口注入假模型。以下第 2、5 步分别统计用量。

1. 设置 `OPENROUTER_API_KEY` 后启动服务，在历史侧栏创建「修改前」里程碑。打开 Agent 侧栏，模型列表只出现「DeepSeek V4.1 Flash · Pearl Research」，选它新建会话。该预设只走 Pearl Research，禁止回退。无密钥时列表为空并提示配置环境变量。预设已移除或缺少凭据的旧会话仍可查看，不能继续发送。
2. 等第 10 页定位就绪，框选一个完整句子，检查输入框上的「当前选区」卡片。核对文件、行号和原文，右键框选结果选「添加到 Agent」固定，输入「让这段更简洁」。看到流式回复、可展开的工具记录和补丁差异。发送后选区卡片消失。打开对应源码，只高亮该句，接受前源码和预览不变。
3. 点击接受，确认高亮消失、源码更新、预览刷新且历史出现 agent 快照。对比操作前的里程碑确认只改目标，在历史中恢复原段并核对编辑器和预览。
4. 在项目文件标签下用鼠标或键盘选中一段源码，确认侧栏未切换。切到 Agent 标签，核对自动附加的当前选区，点击输入框后卡片仍在。右键选区选「添加到 Agent」，再选另一段，确认固定卡片保留并新增当前选区。用 × 移除后一张卡片，发送润色要求。提案出现后手动改掉目标原文，再点接受。卡片显示冲突原因，手动修改保留，无对应写入和快照。
5. 新建会话，不附选区，问「第三章讲了什么」。展开调用记录，看到 outline 后按标题 ID 调用 read_blocks，回答涉及第三节「横向布点」和正文中的断面加权，没有补丁。
6. 留一条待审提案，重启服务，重新打开项目并切换会话。问题、回复、工具记录和已接受、冲突、待审状态仍在，待审位置按当前文本重新高亮。
7. 请求分两处修改，首张补丁出现且仍在生成时点停止。输出结束，首张卡片仍可审阅，同会话可继续提问。第二个浏览器标签也能看到停止，其他会话正常。
8. 拒绝留下的待审补丁，确认显示已拒绝、操作和高亮消失，源码、预览和历史没有变化。刷新后仍为已拒绝。
9. 在同一会话生成两条不同段落的待审提案，手工改掉第一处，再点全部接受。第一张显示冲突，第二张接受并刷新预览，历史只增加第二处的 agent 快照。
10. 回到第 5 步，点击回答中的蓝色段落引用，确认编辑器打开对应文件并选中原文，PDF 同时跳转和高亮。点击行内代码形式的项目路径检查文件打开。检查流式 Markdown 的粗体、列表、代码和表格，失效引用仅显示文字和提示。

**完成定义**

- 用 pi-ai 假模型在真实服务中跑通提问、调用工具、提出补丁、接受、历史快照与预览刷新。覆盖停止、会话恢复、并发标签、重启中断、拒绝、重叠、部分冲突和版本竞争。
- 事件映射有单测，协议独立类型检查且无 pi 类型。所有工具有参数、截断与续取测试。验证伪造块 ID、越界路径、符号链接无法读取根外文件，密钥不进入日志、协议或会话，项目回滚不覆盖会话。
- zh-thesis 副本上断言系统提示词加五个工具声明（name、description、parameters 紧凑 JSON）≤3200 UTF-16 码元，outline 首次结果 ≤3600，第三节两个正文块与直接读标题 ID 的 read_blocks 结果各 ≤2400，同时验证命中所需标题和正文。检查长会话裁剪、工具配对和所有结果上限。报告第 2、5 步各次请求数、提示与工具结果长度，假模型估算不当作实测 token，真实验收补 input、output、cacheRead、cacheWrite。
- 保留 P2 CI 同口径 20% 线及低配预览总 PSS ≤1.5 GB。测速前查 docker ps 并记录负载，独占 Leaf 窗口，在假模型持续生成时常规档跑一轮 300 键，记录延迟和交付。干净 Docker 项目跑通 setup、lint、test、e2e，含 P2–P4 回归和上述步骤。

---

## P6 双语

**目标**　任一栏改一个词，停手约 3 秒内另一栏只改相应词语。两栏均可选文交给 Agent，已配对块在一次审阅中同时改两稿。PDF 始终取英文源文件，底栏能区分错误和排版提示。

**范围**

- 双向初始化、按块对齐和滚动、双向自动最小改译、结构保护、术语、冲突审阅、锁定和历史恢复。对齐及调度规则见[架构第 10 节](architecture.md#10-双语同步)。
- 在 [P5 的五个工具、选区与审阅](architecture.md#9-agent) 上增量支持中文选区、按需读取中文、双语补丁和两栏高亮。底栏错误计数与可展开的排版提示分开显示。
- 只做验证期双栏。中文 PDF 留在待办，附件、写作质量和视觉重构分别留给 P7、P8 和 R。

**交付**

| 模块 | 内容 |
|---|---|
| `@leaf/bilingual` | 对齐与五态、protect/restore、提示与校验、最新优先队列、批量初始化，模型和写入由外部注入 |
| `@leaf/protocol` | 以下 zod 契约、类型和 RPC，扩展 P5 选区、Patch 与 PatchView，沿用 Review |
| `@leaf/agent` | 翻译复用 P5 预设和凭据，直接调用 pi-ai，不建会话。已有 Agent 会话按需读取中文、提双语补丁 |
| `@leaf/server` 和原生绑定 | 双向调度、中文选区映射、双语补丁验证与配对、影子文档和元数据经 Workspace.apply、复用块索引、PatchService 和 P4 历史，预览只订阅论文输入 |
| `@leaf/web` | 双栏与 PDF、色条、联动滚动、块菜单、初始化和进度、术语面板、两栏复用 AgentSelections 和 TextDiff、诊断分级 |
| 验收 | `scripts/e2e.mjs`、`out/p6/` 下的 acceptance.json、截图、请求长度、性能证据和 report.md |

**协议增量**

沿用[领域模型](architecture.md#4-领域模型)与 P5 的品牌 ID、非负整数版本和计数。双语命名空间内的 path 指英文 .tex，服务端派生影子路径。`doc.open/push/save`、`doc.updates` 的 path 以及块和译文锚点允许 DocumentPath，影子必须已登记且通过项目路径校验。agent.selection 增加已登记的影子来源，Agent 主锚点、PDF 和普通文件入口仍只接受 FilePath。Patch 公共字段和状态不变，来源为 `{origin:'agent',sessionId:SessionId,zh?:PairedEdit}` 或 `{origin:'translator',structure?:'insert'|'delete'|'split'|'merge'}`，仅 translator 的结构插入允许空 before，删除用空 after，拆合按连续目标范围审阅。自动接受跟随 P4 空闲快照，手动接受译文立即记 source 为 translator 的快照。

```ts
type AgentAnchor = Anchor & { zh?:Omit<Anchor,'path'> };
type PairedEdit = { blockId:BlockId; before:string; after:string; enHash:string };
// Agent 的 Question.anchors 和 agent.selection 结果均采用 AgentAnchor[]。
// PatchView 增加 zhLocation?:{version:number;range:TextRange}。
type Direction = 'en-to-zh' | 'zh-to-en';
type Init =
  | { direction: 'en-to-zh' }
  | { direction: 'zh-to-en'; drafts?: {path:FilePath; text:string}[] };
type Term = { zh:string; en:string; note?:string };
type Glossary = { version:number; entries:Term[] };
type Side = { id:BlockId; range:TextRange };
type Failure = 'model_unavailable' | 'model_error' | 'invalid_translation'
  | 'block_too_large' | 'invalid_structure' | 'version_conflict'
  | 'history_disabled' | 'history_unavailable' | 'snapshot_failed' | 'bilingual_io';
type AlignmentEntry = {
  zh?:Side; en?:Side; kind:BlockKind;
  status:'synced' | 'pending' | 'zh-stale' | 'conflict' | 'pinned';
  pinned:boolean; direction?:Direction;
  mode:'translate' | 'copy' | 'unpaired';
  structure?:Extract<Patch,{origin:'translator'}>['structure'];
  activity:'idle' | 'queued' | 'translating' | 'review' | 'failed';
  error?:Failure; proposal?:PatchView;
};
type Progress = {
  runId:RunId; direction:Direction; state:'running' | 'completed' | 'cancelled';
  total:number; accepted:number; failed:number; skipped:number;
};
type Status = {
  path:FilePath; seq:number; available:boolean; direction?:Direction;
  unfinished:boolean; pairedPath?:FilePath;
  enVersion:number; shadow?:{path:ShadowPath; version:number};
  entries:AlignmentEntry[]; progress?:Progress;
};
```

| → 请求 | 结果 | 领域错误 |
|---|---|---|
| `bilingual.init Init` | `Progress`，登记后立即返回 | model_unavailable、history_disabled、history_unavailable、init_busy、init_conflict、path_outside_project、file_unavailable、version_conflict |
| `bilingual.cancel {runId:RunId}` | `{}`，非当前或已结束无操作 | 无 |
| `bilingual.status {path:FilePath}` | `Status`，未初始化无影子且 entries 为空 | path_outside_project、file_unavailable、version_conflict |
| `bilingual.retranslate {zhBlockId:BlockId} \| {enBlockId:BlockId}` | `{}`，传中文来源 ID 排中译英，传英文来源 ID 排英译中。结构组按变化侧确定方向，删除用存续 ID 定位原组 | 下列翻译错误 |
| `bilingual.pin {enBlockId:BlockId,pinned:boolean}` | `{}`，重复设置幂等 | anchor_lost、version_conflict |
| `bilingual.glossary.get {}` | `Glossary`，未建表为空 | invalid_glossary |
| `bilingual.glossary.set Glossary` | `Glossary`，含新版本 | invalid_glossary、version_conflict |
| `agent.selection {path:DocumentPath,version:number,range:TextRange}` | `{anchors:AgentAnchor[]}`，英文或 PDF 沿用原锚点，中文选区带 zh | P5 原错误，另加 selection_unpaired、selection_conflict、selection_copy、bilingual_io |
| `agent.prompt {sessionId:SessionId,text:string,anchors:AgentAnchor[]}` | `{runId:RunId}`，Question 同步扩展，发送时重新解析和核对配对 | P5 原错误及上述选区错误 |
| `patch.accept {id:PatchId}` / `patch.reject {id:PatchId}` | 沿用 P5 `Review` / `{item:PatchView}` | 沿用 P5 审阅错误，配对读写增加 bilingual_io，译文不访问会话日志 |

- AgentAnchor 顶层保持英文 FilePath。zh 是对应中文选中片段的块 ID、quote 和前后文，路径由服务端推导。按中文块与选区的交集映射各自英文整块，选区总计 ≤8 块，中英合计 ≤4096 码元。英文选区、PDF 框选与旧会话不需要 zh。遇缺配对、冲突、仅复制分别用 selection_unpaired、selection_conflict、selection_copy 返回具体原因，跨块不部分附加。卡片展示中文原文、文件名、中文行号或失败原因。
- `outline`、`read_blocks` 增加 `zh?:boolean`，默认英文，带中文选区时仅对应块附中文，显式 true 时按需展开。工具 `propose_edit` 增加 `zh?:string`，已配对时必填，指修改后的中文整块。after 沿用英文定位和替换语义。保留原段并用空行追加为插段，整段删除两侧均空。段数、块类型、命令、公式、引用或占位符不符时返回具体工具错误，允许模型在本轮修正。未初始化或未配对只提英文，已启用时由自动同步补可定位的中文块。
- PairedEdit 存中文块 ID、整块 before 和 after（各 ≤4096 码元），enHash 复用英文原块精确 SHA-256。英文局部替换仍保留 P5 锚点和范围。patch.list、patch.changed、Review 及日志保持同一 ID 和状态，视图增加影子版本与范围。双侧都复核通过才写入，任一侧原文、配对已变或重叠则整体 conflicted，沿用 text_changed、anchor_lost、overlap。acceptAll 逐提案同样处理。双语写后基线或快照失败以 snapshot_failed 明示已写入，不重复应用。
- 共同错误 invalid_params、internal_error，双语文件读写或对齐表损坏报 bilingual_io，不覆盖坏文件。翻译错误为 model_unavailable、history_disabled、history_unavailable、anchor_lost、version_conflict、invalid_structure（定位不明、仅复制、结构未闭合）、block_too_large。异步失败看条目 error，snapshot_failed 表示已写入。只显示安全文案，凭据和 pi 类型不得进入协议。
- 首次中译英要求非空 drafts，路径唯一且合法；续做不重传。init_busy 表示已有批次，init_conflict 表示目标非空、方向不符或文件无法纳入历史。术语去空白后中英文非空，中文唯一，note 可省略，空数组清空。版本不符先重读。
- ← `bilingual.changed Status` 按文件发送完整对齐视图，至少有一侧，单侧结构变化带 structure，服务端按邻居和变更方向决定是否可同步，无法定位或拒删后保留 unpaired。范围仅用于相应文档版本。pinned 独立表示英文锁位，待同步、冲突和正在执行的任务保留原状态，锁定且已同步时 status 为 pinned。direction 标记当前提案或失败重试的方向，review 带 proposal，failed 带 error。available 表示预设凭据就绪。← `bilingual.progress Progress` 项目级逐批和结束通知，total 为本轮候选数，已处理为 accepted + failed + skipped，取消时余项可续做。← `bilingual.glossary.changed Glossary` 通知保存和恢复。重连先订阅再取 status 和术语，按项目递增 seq 去旧、按 runId 区分任务。
- 复用 `patch.changed`、`doc.updates`、预览和历史通知。译文审阅按 ID 进入同一 PatchService。P5 的 patch.list、acceptAll 仍限所属 Agent 会话。拒绝不改稿，冲突返回具体 reason。结构校验和幅度判定均在服务端。

**人工验收**

在完成 setup 的仓库根目录用 macOS zsh 启动真实预设。先备份临时目录路径以便重启。en-ieee 的 study1 已有 `\cite{notes}` 和 `\label{eq:excess}`，无行内公式，仅在副本同段补入公式和引用。初始化会把分块正文发给 OpenRouter，实际用量由提供方计费。

```sh
(
  export COMPOSE_PROJECT_NAME=leaf-p6 LEAF_PORT=41760
  export COMPOSE_FILE="$PWD/docker/compose.yaml:$PWD/out/p6/clean/volumes.yaml:$PWD/out/p6/manual.yaml"
  export LEAF_PAPER="$(mktemp -d /tmp/leaf-p6-paper.XXXXXX)"
  cp -R fixtures/en-ieee/. "$LEAF_PAPER"/
  git -C "$LEAF_PAPER" init -q
  sed -i '' 's/Field names/For $E=0$, see Eq.~\\ref{eq:excess}. Field names/' "$LEAF_PAPER/sections/study1.tex"
  echo "$LEAF_PAPER"
  export OPENROUTER_API_KEY="$(security find-generic-password -s leaf-openrouter -a openrouter -w)"
  scripts/dev just dev /paper
)
```

打开服务输出的完整链接，确认预设为 DeepSeek V4.1 Flash · Pearl Research。重启时 Ctrl+C 停服，用原路径设置 LEAF_PAPER，跳过复制、git init 和 sed。自动验收用 pi-ai 假模型，真实质量、时延与 usage 另记。

1. 点「双语 → 英译中」，看进度。完成数开始增加后取消，确认已译保留、未译可见。重启再点同向初始化，只续剩余块。完成后再点应为零请求。打开 sections/study1.tex，上下滚动两栏，标题和正文逐块对应，图表只译图注，PDF 仍为英文。记下初始化总请求数和用量，建里程碑「初译」。
2. 找到 `The shaded wall gives a weaker second return.` 所在段，把左侧对应「较弱」改成「较强」（按实际译词替换）。最后一键到右侧可见约 3 秒内，只有 weaker 变为 stronger，下一句和标点不动，PDF 随后刷新。记录耗时和这次请求输入、输出。
3. 在 notebook 引用所在中文段改一个词，待同步后逐字检查 `\cite{notes}`、`$E=0$`、`\ref{eq:excess}`，三者顺序、内容不变，公式标签保留，PDF 收敛。
4. 在术语表保存「参考脉冲 → reference pulse」，确认未触发重译。在 study1 首段把相应中文短语改为「短参考脉冲」（若已有「短」则改为「清晰的参考脉冲」），英文含指定译法。
5. 直接把首段英文 Two recorders 改为 Three recorders。排队或翻译中短暂显示中文过期，停手约 3 秒内中文自动从两台变三台，其他措辞和英文手改保留。无需再点按钮。等 2 秒确认只发起一次翻译，中文落地不触发英文回写或新的 PDF 修订。
6. 另选同步段，先改英文，在译文返回前立刻改同块左栏（可先复制待粘贴内容）。确认红色冲突、英文没有被覆盖。查看差异并拒绝，确认两稿及冲突保留。重新翻译再接受，确认按差异更新并同步。
7. 锁定另一段，先手改英文一个词，确认中文自动跟随且英文仍锁定。再改中文。待审期间英文不动，拒绝、解锁也不追写。手动重译后检查锁位和状态。
8. 回滚整个项目到「初译」，检查中英文、术语和锁位与当时一致，旧请求不能写回。撤销恢复，再单独回滚英文文件，核对待同步或冲突状态，确认没有自动发请求。
9. 停服后用 `unset OPENROUTER_API_KEY` 替代取密钥一行重启。双栏、编辑和 PDF 可用，手改英文后中文提示过期，明确显示无凭据且无法发起翻译。恢复凭据后断网重译，等调用失败，原文保留、显示错误；联网点重试应恢复。自动用例另注入连续两次丢占位符，确认只重试一次且不改稿。
10. 用另一份独立 Git 副本新增空白 draft.tex，选择「中译英」导入同名中文草稿（如 `\section{声学}` 后换行写「两个记录仪相对放置。」）。只处理该草稿，右侧生成英文，左侧保留中文。向非空目标导入应提示冲突并保留原文件。
11. 回到第 1 步的双语副本，在 study1 两个已同步且未锁的段落之间用空行隔开新写「两台录音机同时开始记录。」。停手后右栏对应位置自动出现英文新段，两侧重新对齐，PDF 刷新。删掉刚写的中文段落，确认英文保留并出现待审删除差异。点击接受，英文对应段消失，前后段落不变，PDF 再次刷新。

12. 刷新后打开 study1，在左栏选中一段中的几个字。鼠标松开后切到 Agent，卡片应有中文、文件及行号。回到左栏右键「添加到 Agent」固定，再在英文栏用键盘选文，确认当前选区更新而固定卡片保留。移除英文选区。试选仅复制的公式块，应看到原因，不能误发。英文选区和 PDF 框选保持 P5 行为。
13. 新建会话，附上第 12 步的中文选区，问「把选中段落换个更简洁的说法，保留事实和引用」。回答用中文，卡片同时显示英文及中文差异，两栏原位置均高亮。接受后两稿同步、英文预览刷新，历史只多一次 agent 快照，服务端没有额外翻译请求。
14. 重新选中该段，请求「保留原段，在后面插入一段说明两台录音机同时开始记录」。确认提案包含两种文字。接受后各多一段且已配对。再请求改写，在接受前先手改其中一栏，原提案应标冲突，不能写入任一侧。另换一稿重复，核对另一侧保护。
15. 等待 PDF 收敛。仅有 Underfull 警告时标题诊断数为 0，灰色「排版提示 1 条」默认合起。展开可见原文并可点击跳转。临时输入一条不存在的 TeX 命令，确认红色错误直接显示且计数只含错误。撤销后 PDF 恢复，排版提示仍可查看。

**完成定义**

- 属性测试任意 LaTeX 片段 protect 再 restore 恒等，覆盖嵌套、转义、字面占位符、丢失、重复、错序和非法新增。五态每个转换有单测；假翻译器连续编辑同块只提交最后一次，覆盖取消、晚返回、跨块并发和回滚。
- 真实服务打开独立 Git 的 en-ieee 副本，注入 pi-ai 假模型，验证双向初始化、取消续做、中文修改 → translator 补丁自动接受 → 英文预览刷新 → 历史可回滚，覆盖上述过期、冲突、锁定、失败、重启、无凭据以及外部与 Agent 改写。中文输入本身不增加预览修订。
- 集成测试覆盖第 11 步插入、删除待审和接受，另测首尾定位、邻居锁定或过期、拒删保留缺配对、拆合整体审阅后重新配对、英文增删拆合对称调度。自动接受不逐次提交，验证 P4 空闲快照可同时恢复两稿及对齐；手动接受立即出现 translator 快照。
- 用假模型和真实服务验证英文手改及单语 Agent 接受后中文自动跟随、锁定英文手改、两侧抢改、失败重试、external 和历史不外发、translator 不回环。覆盖中文选区多块映射、缺配对、冲突、仅复制、过期和预算，双语工具参数、按需读取、结构校验、单次接受、双侧冲突零写入、插段配对、单次快照、接受后零翻译请求。验证诊断 severity、折叠计数和跳转。
- P5 拖选测试在目标行进入视口且坐标稳定后再拖，仍断言拖中 0、抬起后 1 次选区请求，不改生产选区时序。单独连续跑 P5 五次，逐次记录。P6 浏览器覆盖第 5、12–15 步。Agent 的 system 加五工具声明 ≤3200 码元，沿用 P5 其他结果与历史预算。
- 返工 2 真实预设仅在仓库外的独立副本运行，英改一词自动同步 3 次、中文选区让 Agent 改写 2 次、插段 1 次。含工具回合与重试共 ≤40 次模型请求，不做整篇付费初译。报告逐次给出输出、接受方式、请求数、耗时、input、output、cacheRead、cacheWrite。
- 按 UTF-16 统计实际 system + user 和输出，固定提示 ≤200 码元。第 2 步无重试 1 次，输入 ≤900、输出 ≤256 码元。全篇无重试 ≤65 次、输入合计 ≤80000 码元；断言不传整章、未命中术语或工具声明。报告分列单词和初始化的请求数、输入和输出总长，真实 token 以 pi usage 后补。 报告列出自动验收中待审译文补丁数、译文补丁总数及比例（按 PatchId 去重），单列初译、日常改词和强制审阅，区分幅度超限与锁定、冲突、删除、拆合等原因。
- 阶段 2 先查 docker ps，其他 Leaf 容器运行则暂停测速，记录负载。常规档仅一轮，沿用 P2 zh-thesis 第 10 页每 80 ms 一键 300 键，同时持续向另一段的中文影子输入 300 键。记录中文确认延迟及原样稿主文档 Live 首帧 p50/p95、交付数和漏帧，对照 P5 同脚本 13.53/18.31 ms 与 300/300，守住 20% 回退线。保留低配 PSS ≤1.5 GB 的既有要求，本轮不另测速。
- 独立干净 Docker 项目 leaf-p6 经 scripts/dev 完成 just setup、just lint、just test、just e2e。P2–P5 e2e 继续通过，P6 各步截图、数据与报告放 out/p6/，不覆盖前期证据。返工 2 沿用干净卷，执行 just lint、just test 及 P5、P6 浏览器验收。涉及 P2–P4 时再跑对应场景（底栏诊断涉及 P2 错误恢复），不重复测速。报告增列返工 2 结果，41760 换新 Git 副本重启并保留，不发起付费初始化。

---

## P7 附件与文件管理

**目标**：管理项目文件，拖入图片直接插图，或把附件交给 Agent，由用户审阅插图提案。

**范围**

- 文件树支持根目录和子目录上传、创建文件和空文件夹、重命名、拖动移动、确认删除和图片预览。编辑器接收外部文件，只有插图才插入源码。逐文件显示传输进度、处理状态与错误。
- 项目文件可右键或拖给 Agent，外部文件可直接拖进 Agent 上传并附加。模型可读受限的目录、文本与图片元信息。支持图片输入的模型可调用 `view_image` 查看图片或 PDF 首页，日志只保留尺寸。
- 不改编译入口，不自动改写引用，不让模型操作文件系统，不从 PDF 提取引用，不做写作质量或正式视觉。

**交付**

| 模块 | 内容 |
|---|---|
| `@leaf/server` 的 AssetService、Docker | 文件头识别、图片转换、尺寸与格式、PDF 首页预览，异步调用固定版本 CLI |
| `@leaf/protocol` | 文件清单和变动、文件操作、上传与预览客户端、问题和工具扩展 |
| `@leaf/server`、块索引 | 文件操作、受管范围检查、Workspace 批量发布和删除前快照，接通预览、块索引与双语服务 |
| `@leaf/workspace-port`、`@leaf/agent` | 限长只读查询、文件卡片解析、提示与会话恢复 |
| `@leaf/web` | 文件树菜单和拖放、进度、图片查看、光标插入、当前编辑视图与文件卡片同步 |
| 验收 | `fixtures/assets/`、`scripts/e2e.mjs`、`out/p7/` 下报告、截图和 acceptance.json |

**协议增量**

沿用 P1 的 FilePath、P4 的 HistoryId、P6 的选区和问题。目录与文件共用项目相对路径，根目录只在目标目录参数中用空字符串表示。服务端校验每个分量和实际文件类型，前端只提交选择和输入。详见[附件](architecture.md#12-附件)。

```ts
type FileEntry = { path: FilePath; editable: boolean; directory?: true; preview?: 'image' | 'pdf' };
type Create = { path: FilePath; kind: 'file' | 'directory' };
type Deleted = { before: HistoryId | null };
type Move = { from: FilePath; to: FilePath };
type FilesChanged = { added: FilePath[]; removed: FilePath[]; modified: FilePath[]; moved?: Move[] };
type Upload = { path: FilePath; snippet: string | null };
type FileAnchor = { kind: 'file'; path: FilePath };
type Question = { text: string; anchors: AgentAnchor[]; files?: FileAnchor[] };
type Tool = 'outline' | 'read_blocks' | 'search' | 'propose_edit' | 'compile_status'
  | 'list_dir' | 'read_file' | 'image_info' | 'view_image';
```

| → 请求或 ← 通知 | 结果或载荷 | 领域错误 |
|---|---|---|
| → `project.open {root:string}`、`fs.list {}` | 原结果中的文件清单统一为 `FileEntry[]`，含空目录。目录 editable 为 false，无 preview | 沿用 P1、P4 |
| → `fs.create Create` | `{}`，在已有父目录创建可编辑类型的空文本或空目录 | `file_exists`、`file_unavailable`、`type_mismatch` |
| → `fs.rename {from:FilePath,to:FilePath}` | `{}`，to 是完整目标路径，同父改名、跨父移动，目录连同子树一起处理 | `file_exists`、`file_unavailable`、`main_protected`、`invalid_move`、`type_mismatch` |
| → `fs.delete {path:FilePath}` | `Deleted`，确认后删除整棵指定子树，返回可见前快照，仅纯空目录为 null | `file_unavailable`、`main_protected`、`history_disabled`、`history_unavailable`、`history_busy`、`history_too_large` |
| ← `fs.changed` | `FilesChanged`。文件仍报增删改；移动另列受影响的旧新路径对，含子文件。纯目录变化也发通知，可三个数组均空。每次重取 fs.list | 回滚和撤销沿用 P4，不推断改名 |
| → `agent.prompt {sessionId:SessionId,...Question}` | `{runId:RunId}`，start 与会话回放沿用 Question。files 缺省为空，按路径去重，旧选区编号不变 | 沿用 P5/P6，另有 `file_unavailable`，超预算为 `selection_too_large` |

- 共用 `invalid_params`（格式或非法路径）、`path_outside_project`（越界、保留路径、链接或嵌套仓库）、`file_unavailable`（缺失、父目录不可用或不支持的对象）、`version_conflict`（准备期间变化）。`file_exists` 表示目标已占用，`invalid_move` 表示移入自身或后代，`main_protected` 保护主文件。双语文件操作还可返回 `init_busy`、`bilingual_io`、`history_unavailable`。批次部分发布按 P4 `history_incomplete` 给出恢复点和已写路径，失败不自动重试。快照按 P4 `history.changed` 通知。
- HTTP 沿用 token、Host、Origin 校验和 403、405。`POST /assets?name=<文件名>&dir=<目标目录>` 每请求一个原始文件，Content-Type 为 `application/octet-stream`，查询值按 URL 编码。name 只含末级文件名。省略 dir 由服务端分流，指定空值写根目录。201 JSON 返回 Upload，路径以转换和避重后的实际结果为准。XHR upload 的 loaded / total 只表示传输，传完显示「处理中」，收到成功响应才完成。
- 上传领域错误为 JSON `{code,message}`。400 参数或路径错误，404 `file_unavailable`，409 `version_conflict`，413 `asset_too_large`（输入或产物超过 50 MiB），415 `type_mismatch`（含伪装、禁止类型），422 `conversion_failed`（损坏、解码失败或超时）。批次中断按 P4 返回 500 并附恢复信息，故障按第 6 节给 `internal_error` 和 traceId。单项失败不中断其余文件。
- `GET /file?path=<FilePath>&preview=1` 200 返回受支持的位图原始字节及正确 image MIME，PDF 返回首页 PNG，no-store、nosniff。预览失败返回 JSON `{code,message}`，404 `file_unavailable`（路径无效或不可见），415 `type_mismatch`，422 `conversion_failed`。省略 preview 保留 P5 查看和下载行为。协议客户端统一构建 HTTP 请求。
- 文件与选区共用 8 项、4096 UTF-16 码元预算，文件按序列化的附加信息计。工具参数、输出与提示见[第 9 节](architecture.md#9-agent)。`agent.selection`、`propose_edit`、审阅和双语校验不变。

**人工验收**

在独立 Git 仓库的 en-ieee 副本打开 main.tex，启用历史。原样稿已加载 graphicx。测试图取 `fixtures/assets/` 中的 `courtyard-layout.heic`、`pulse-window.svg` 与 `microphone-height.webp`，启动命令见 `out/p7/report.md`。分步骤使用新副本或恢复初始状态。

1. 打开 sections/study1.tex，把光标置于第一段后，拖入庭院布置 HEIC。看到传输与处理状态，figures 下出现 PNG，源码光标处新增带路径、图注和标签的 figure，收敛后 PDF 出图，可正反定位。
2. 拖入脉冲窗口 SVG，检查生成的 PDF 与论文预览。点击树中 PNG 和 PDF，能查看图片和首页，编辑文档不切换。再拖入长边超过 3000 px 的 WebP，得到等比缩小的 PNG。
3. 在 figures 下新建子目录，向其中连续拖入同名图片两次。核对第二份带 `-2`，第一份内容未变，源码无新增。把普通附件拖到树根和编辑器，均可保存，不产生 figure。
4. 拖入改名为 .png 的可执行文件。提示类型不符，无残留文件或插入。尝试重命名 main.tex 和覆盖现有文件，均被拒绝。
5. 新建 notes/ 与 notes/draft.tex，输入文字后立即改名，再拖到另一目录。标题跟随，内容保留。取消一次删除，再确认删除目录，视图关闭，历史能看到删除前版本。按文件恢复，树与内容恢复，再试撤销。
6. 重命名已引用的图片，看到需手动调整引用的提示，源码不变，旧定位不冒充新结果。修正引用后 PDF 恢复，定位可用。
7. 树中右键把低位话筒与地面反射示意图添加到 Agent，再试拖到 Agent 标签、移除和重新附加。选真实 DeepSeek 预设，说明图片内容并要求「把这张图插到论文合适的位置」。检查读取论文结构、选择 Microphone Height 中相符的段落，补丁保留原段且路径、栏宽、图注与唯一标签合理。拒绝后稿件不变，再次提案接受后 PDF 出图且有 agent 快照。
8. 英译中初始化，锁定 study6 的一个块，重命名该 .tex 并手改 main.tex 引用。重开后中文、配对和锁位跟随，编辑未锁块可继续同步。向 Agent 面板直接拖入脉冲窗口图，请其在 Window Length 的配对段落后插图，检查双稿同一补丁、图注分别用中英文、路径一致。删除该子文件后整篇回滚到前快照，两稿与对齐一起恢复。

**完成定义**

- 每种转换有样例与结果断言，覆盖尺寸、格式、重名并发、类型伪装、损坏、超限、越界、保留目录、链接、主文件和目录循环。覆盖删除前快照失败不写入、删除恢复、打开文件移动、改名后块与对齐保留。
- 假模型覆盖附件、分页、越权拒绝、单语和双语插图审阅。断言固定提示 ≤315 码元，提示加全部工具声明 ≤3200，工具输出与历史沿用第 9 节预算。报告列请求数、长度和 token 估算，真实模型的选址和 usage 留给人工验收。
- 独立 `leaf-p7` 干净 Docker 环境经 `scripts/dev` 运行 `just setup`、`just lint`、`just test`、`just e2e`，P2–P6 回归通过。假模型浏览器逐项留证，报告区分自动结果与真实模型复核。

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

**目标**

按 c3 定稿重做 walnut 浏览器界面，保留 P1–P7 的全部操作与数据语义。

**范围**

- 以 `out/r/design/c3/` 为准，未改细节沿用 c2。只改 web、开发与验收脚本、规格文档及必要的依赖锁记录。保留包名、项目目录、服务和协议。使用文字标识，无 Electron、签名、产品图标或 P8 功能。
- 为编辑、阅读、审阅分别保留一个视觉重心。低频操作随上下文显示，不增加常驻按钮、重复入口或原型导航条。

**交付**

| 模块 | 交付 |
|---|---|
| 工作区 | 顶栏、文件与大纲、历史、dockview 卡片和预设、设置、可改键的命令面板、全局主题与本地偏好 |
| 写作 | CodeMirror、双语、诊断、连续缩放的 PDF、Agent 浮窗和七项交互 |
| 审阅 | 版本与会话时间线、主区差异和对话标签、回滚撤销、补丁试读 |
| 验证 | 迁移 P1–P7 浏览器用例，新增 R；在 `out/r/` 交付方案、明暗截图、验收数据、复跑与人工服务说明 |

**协议增量**

R 保留 `doc.blocks`、`preview.setScale` 和客户端 `pageUrl`。R2 增量如下。

| 请求或通知 | 返回或新增字段 |
| --- | --- |
| → `agent.createSession { model, thinking, instructions? }` | 可选全局提示词，最长 4096 个 UTF-16 码元。创建时写入会话头并固定为系统提示后缀，列表、通知和用户消息不携带该字段。 |
| → `GET /projects/models` | 与 `agent.listModels` 返回相同的可用预设及能力，不打开项目或调用生成。 |
| → `GET /accounts` | 单稿与项目库共用，返回 `{accounts: {provider, name, type, state}[]}`。状态为 signed_in、env 或 none。 |
| → `GET /accounts/{provider}/login` | SSE 推送登录步骤，断开连接取消登录。 |
| → `POST /accounts/{provider}/answer` | 提交 `{text}` 回答当前提示。 |
| → `DELETE /accounts/{provider}` | 退出该账号。 |
| → `GET /projects` | 项目库模式可用，按最近修改倒序返回 `{ id, name, modified, bilingual, tags, template? }[]`。id 是服务端登记的 32 位十六进制串，modified 为文件修改时间的毫秒时间戳。 |
| → `PUT /projects/labels` | `{ kind: "init", legacy? }` 仅在首次导入旧名称。保存用 `{ kind: "save", id?, name, color }`，删除用 `{ kind: "delete", id }`。均返回完整标签表。名称去首尾空白，限 1–24 个码元，不区分大小写查重。允许预设色和 `#RRGGBB`，颜色可重复。 |
| → `PUT /projects/:id/tags` | 请求和返回均为不重复的库标签 ID 数组。初始 ID 为六个旧颜色值，新增 ID 为 UUID。 |
| → `PUT /projects/:id/name` | `{ name }` 按新建项目的名称规则校验。成功返回新 ID 的项目项。重名、仍有编辑连接或后台任务时返回 409。 |
| → `POST /projects` | `{ name }` 创建含可编译 main.tex 的空白稿，返回 201 及 template 为 blank 的项目项，重名 409。 |
| → `POST /projects/zip?name=…&entry=…` | 请求体为 application/octet-stream 的 ZIP。首次省略 entry。多个候选返回 200 和 `{ entries: string[] }`，选定相对路径后重传，服务端重新校验。创建成功返回 201 及 template 为 zip 的项目项，重名 409。 |
| → `GET /projects/:id/cover` | 返回 PDF 第一页缩略图 `image/png`，`X-Page-Count` 为总页数。无可用封面时显示占位。 |
| → `GET /pdf?revision=<修订号>` | 鉴权后返回该修订的原始 `application/pdf` 附件 `main.pdf`，不缓存。无令牌返回 403。未收敛、编译失败、无页面或修订已变返回 409。 |
| → `project.outline {}` | `{ items: { id, path, version, range, line, level, parentId?, title, zhTitle?, pending }[], labels: { key, path, source }[] }`。按 main.tex 静态 input 和 include 顺序展开，每个源文件只出现一次。line 从 1 开始，level 按 part 到 subparagraph 从 1 到 7。pending 标记该节双语待同步或冲突。标签提供所在公式或所在行。 |
| → `bilingual.configure` | `{ retries }` 为 0–5 的整数，返回 `{}`。项目实例按最近一次设置执行，默认自动重试 3 次。 |
| → `bilingual.status`、← `bilingual.changed` | 增加 `unfinished: boolean` 标记仍有待译配对或新引用的未配对文件，失败条目可带 `detail` 说明具体原因，`pairedPath?: FilePath` 指向当前文件未配对时可打开的已有译稿对应的源码。`requests: number` 是本项目自服务启动以来累计发起的翻译请求数，含重试。 |

**人工验收**

用独立的 en-ieee 副本开启历史，准备三张 fixtures/assets 测试图，按报告以固定端口打开完整链接。下文 ⌘ 在非 Mac 上用 Ctrl，⌥ 用 Alt。对照旧条目时沿用相应 P 节的样稿、前置条件、输入、计时、Git 核对和预期结果。所有编辑在副本进行，自动化使用假模型，真实质量和用量单独记录。

使用项目库入口时，确认首页支持瀑布流、列表、搜索、双语和最近打开筛选。只填项目名新建空白稿并检查编译。分别拖入和点选 ZIP 包，检查指定项目名和自动按文件名避重两种情况，检查封面、页数和不同颜色标签，原地新增、改名、点击色点换色、删除标签后重开。在卡片和列表分别右键，检查重名提示、改名后标签与最近打开记录及原先布局。导入多入口 ZIP，选择主文件后核对首页及原始示例。确认不能用越界路径或覆盖已有项目。初译完成后在底部「调试」记下双语生成请求累计值，关闭双语，从左上角回主页，等待后台任务结束且离开满 21 秒，重开同一项目并打开双语。译稿和计数应保持不变。 双栏各自滚到两端，再点击中段正文，检查另一栏配对内容。

1. 以 1440×900 打开，核对页面标题、空状态、顶栏和设置为 walnut。顶栏非绿色、字重 400，左边侧栏开关和文字标识，中间文件名，右边双语、布局和轮齿清晰的设置图标。保存前无常驻保存提示。
2. 点齿轮，依次检查外观与配色、编辑器、Agent、快捷键、双语与布局。分别单击五套配色，在白天和夜间核对顶栏、卡片、编辑器、行号、选区、差异与浮窗。默认浅绿分界阴影、淡蓝栏底，换色两者联动。改强调色，选跟随系统并切换系统明暗，夜间 PDF 默认白纸，开关反色只影响页图。
3. 分别调界面与编辑器字号，两者独立，双语两栏同改。调代码主题、字体、行高和行内 KaTeX，对照独立预览。拖动透明度、模糊度，改圆角、宽度、密度、气泡样式，对照 ⌘K 浮窗。确认新会话沿用浮窗底栏的模型和思考等级，修改全局提示词只影响新会话。改绑 ⌘B，检查冲突提示、旧键失效和新键有效，恢复默认。刷新核对偏好仍在，项目目录无偏好文件。
4. 点文档名或按 ⌘P，输入关键词，用方向键和回车分别切模式、配色、布局、跳标题、建里程碑；Esc 退出并回到原焦点。⌘, 打开设置，输入法选字时命令不误触。
5. 文件页上树下纲，拖分隔条并折叠层级。打开 main.tex，核对八个章节及子节的顺序。从大纲和命令面板跨文件跳转，光标换节高亮当前标题，点标题源码与 PDF 同跳。切历史再返回，只有两个标签且宽度不变。点左上开关、按 ⌘B 收起和恢复。
6. 试经典三栏、源码与 PDF 上下、双语四栏和专注写作，再重置。悬停标题显示抓手和窗口操作。拖标签检查五向停靠提示，依次拆分、合并、排序、浮动、缩放浮卡、最大化和还原。五套配色的白天和夜间分别核对浮卡、文件、编辑器和 PDF 卡的 6px 圆角，四角无方框和双层描边。边距和缝隙 3px，分隔条拖动热区 9px。宽度 ≤1320px 时分别为 5px、2px 和 8px。保留一处分屏和浮卡，记录宽度与标签顺序，关页、停服，以原端口和副本重启，确认布局恢复。重置回经典布局。
7. 鼠标拖选源码松手约 300 ms，微浮条只给问 Agent、跳 PDF、固定到 Agent。逐项试用，在首末行和换行处检查不挡正文。键盘选择、拖选后立即输入、删除、复制各试一次，均无浮条。
8. 选文按 ⌘K，核对默认 68% 不透明度与 8px 背景模糊、当前选区与附件。中英文栏分别点段内、标题或行号，不拖选按 ⌘K，应附上完整块并标“本段”，焦点在输入框，输入后回车直接发送。换到空行或块外重试，不附加当前选区且无报错。拖动标题栏空白处移动浮窗，操作控件不移动；拖右下角改大小，缩窄窗口后标题栏仍可见。关闭再打开及刷新后应恢复位置和尺寸，⌘P 搜“重置浮窗位置”恢复默认。发起修改后收起浮窗，试读待审补丁，红删绿增且目标块不可改，PDF 标明仍为原稿。按住空格看原文，松开恢复；Esc 留待后审，从历史对话重新进入。分别用 ⌘Enter 接受、⌥⇧⌫ 拒绝两次独立提案，只有接受才改稿。双语提案同时显示两侧。
9. PDF 两侧各留 8 CSS px，默认适宽显示实际比例。100% 时 612pt 宽的页面为 816 CSS px，手动缩放后改变分栏保持比例。点击下载核对页数、可选文字和最新修改，编译错误时禁止下载旧页。试 ± 按钮、聚焦后 ⌘+、⌘−、⌘ 加滚轮和触控板捏合，比例连续变化，换清晰度不闪白。点比例或 ⌘0 适宽，调整面板仍适宽。放大后复测框选与跳转。
10. 光标换段停顿，PDF 段首大致对齐源码，同段输入保持稳定。手滚 PDF 后换段不动，分别点「跟回本段」和按 ⌥Enter 恢复。设置关闭跟随后换段不动，手动跳转仍可用。
11. 在不同节分别制造持续错误、待审提案、双语待同步或冲突，核对大纲红、琥珀、橙色 6px 点，解决后消失。双语默认中文标题，悬停看英文，未译回退英文，切中/英并点击标题检查两栏和 PDF 对齐。
12. 在主稿和 study1 分别写入指向 eq:excess 的 `\ref`，打开主稿，先在未打开 study1 时悬停检查公式，再核对同文件透镜。悬停 `\cite{notes}` 及插图后的 `\includegraphics`，核对文献和缩略图。移开关闭，找不到目标时不显示错误内容。
13. 单击两页间隙令其居中，改前文、换段时仍固定，再点击退出。聚焦 PDF 按 P 重试，Esc 退出，编辑器输入 p 不触发。
14. 连续输入并立即修复 TeX 错误，无行边闪烁。留两处错误停笔，行边红点与 PDF 未更新提示可见，按 F8 逐条原位查看，Esc 收起。修复后不显示错误 0 或已收敛提示，排版提示和调试按需展开。

**旧验收 → 新入口与复核**

| 原条目 | 新界面里的操作与结果 |
|---|---|
| P1.1–2 启动和修改 | 文件树开 sections/study4.tex（当前 zh-thesis 已无旧例 intro.tex），改一句，核对首屏与对应页更新，在底栏调试和网络记录查其余页未重取。 |
| P1.3 诊断 | 删右括号，停笔后点底部错误的文件位置跳行，点正文复制含文件名和行号的编译原文并短暂提示已复制，补回清除。 |
| P1.4–6 外部与连接 | 宿主保存后看源码卡片，第二标签输入后核对同步，去令牌另开应拒绝。 |
| P2.1–3 首键、连续输入、跨页 | DPR 2，适宽后按原步骤在第 10 页 H22cA、H22bA 录时，查 30 键、前九页零新请求、第 10–11 页衔接和滚动稳定。 |
| P2.4–5 引文与公式 | 文件树改文献和引用，看快帧到收敛的编号和后续稳定性。源码卡移入移出三种公式，错误公式保留原文。 |
| P2.6–8 诊断、崩溃、外部保存 | 输入两类错误并恢复，查保页。按原流程终止 Live2、宿主改子文件，查调试记录、进程、延迟与新标签一致性。 |
| P3.1 双向跳转 | PDF ⌥点击中文目标，在 study4.tex 按 ⌥Enter 返回。复测英文双栏、三档及网页缩放、跨页首框与跨段全文。 |
| P3.2–4 框选 | 点 PDF「框选」，依次框六字、跨段、低置信度、空白、图、表、图注。框旁试问 Agent、跳源码、固定到 Agent。底栏「调试 → 定位」展开核对路径、行号、块 ID、引用、置信度和截图。等待和无命中提示在 PDF 内短显。 |
| P3.5–6 保存锚点 | 在底栏「调试 → 定位」保存半句，插段、删除、还原并拆段后点重新解析，查命中和丢失，重开查 ID。 |
| P3.7–8 时序 | 在旧页、新页、未变化页试跳，查等待和输入取消。跨页插入后先框 live 页再框 ready 页，只有最新有效请求形成锚点。 |
| P4.1 启用与保存 | 暂不启用，编辑与侧栏聚焦各按 ⌘S，顶栏短显已保存且无快照。历史页启用或补齐忽略规则，核对独立仓库。 |
| P4.2–3 版本 | 等空闲两分钟，展开自动保存取 A，核对无重复。历史页点创建里程碑输入初稿并回车，检查前后折叠及 Git。 |
| P4.4 差异 | 多文件增删改，点 A 在主区差异标签展开文件，核对字词高亮和已删段不可误回滚。 |
| P4.5–6 段落 | 悬停差异段，先取消再确认回滚，查光标、跨标签、PDF 与时间线。等一个周期后点顶栏撤销，提示可关闭且不能再撤。 |
| P4.7–8 文件与项目 | 差异标签文件头回滚单文件，另处编辑使撤销失效。回滚项目核对增删、图片字节和忽略项，再从顶栏撤销。 |
| P5.1–2 模型和框选 | 历史建修改前，⌘K 选 Pearl Research 预设新建会话。无凭据或旧模型不可用时查提示与只读。第 10 页框句，右键固定后发送，查选区清理、流式回复、折叠工具、用量与待审原文。 |
| P5.3–4 接受与冲突 | 试读接受，查快照、版本差异和段落回滚。鼠标或键盘选文后 ⌘K，右键固定另一段，移除当前卡，发问后手改再接受，冲突不覆盖。 |
| P5.5–6 查询与恢复 | 浮窗新会话无选区问第三章，展开工具核对 outline、read_blocks、回复与用量。留待审重启，从历史打开会话核对所有状态和高亮，浮窗续聊。 |
| P5.7–9 停止、拒绝、批量 | 浮窗生成中点停止，跨标签查已出提案与续问。拒绝后刷新查无写入，再生成两条、改一处、全部接受，核对逐项结果和快照。 |
| P5.10 引用 | 在对话点段落和路径，核对编辑器、PDF 同步，检查 Markdown、表格及失效提示。 |
| P6.1 初始化 | 按 P6 准备含公式引用的副本。顶栏双语，文件页双语状态条「更多」选英译中，取消、重启续做、完成后重开，检查直接显示已有稿、无续做按钮且零翻译请求。检查两栏滚动、图注和英文 PDF，建初译。 |
| P6.2–5 双向同步与术语 | 左改强弱、含占位符的段落，状态条开术语表保存后再改短语，右改记录仪数量。核对时延、请求、术语、符号和无循环回写。 |
| P6.6–7 冲突与锁定 | 两侧抢改同块，展开当前块差异拒绝、重译再接受。「更多」锁定英文，分别改右左、拒绝、解锁、重译，核对锁位及无追写。 |
| P6.8–10 回滚与异常 | 历史差异回滚初译、撤销、单文件恢复。无凭据及断网试编辑和重试。在新副本「更多」中译英导入空白与非空目标，检查保护。 |
| P6.11 增删 | 中文两段间插段，等英文与 PDF 更新；删中文，展开待审差异并接受，查前后段保留。 |
| P6.12–14 联改 | 左选文 ⌘K 核对中文卡片，固定后右栏键选再移除，查公式限制。发起改写和追加，试读两稿，接受查一次快照与零额外翻译。分别手改任一稿验证整份冲突。 |
| P6.15 排版提示 | 底栏展开灰色提示点击文件位置跳转，加入错误停笔查仅计错误，撤销后只留折叠提示。 |
| P7.1–2 转换与预览 | 拖 HEIC、SVG、WebP 到源码，按需显示传输进度，查插入位置、格式、缩放与定位。树中打开 PNG 和 PDF 首页，不切换文稿。 |
| P7.3–4 上传边界 | 文件树新建目录并重复拖图，查 -2。树根和编辑器拖普通附件，伪装图片、主文件改名和覆盖应被拒绝。 |
| P7.5–6 文件管理 | 文件树标题新建，右键改名、拖动移动、取消和确认删除。历史差异恢复再撤销。改已引用图片名，确认提示，手改引用后定位恢复。 |
| P7.7 附件提案 | 文件右键添加到 Agent，再试拖到 ⌘K 浮窗、移除和重附。要求在合适位置插图，核对选址、路径、图注和标签，拒绝后再接受，检查预览与快照。 |
| P7.8 双语附件 | 双语锁块、改 study6 文件名与引用，重开查配对。直接拖 SVG 到浮窗请求联改，检查双语图注与路径，删子文件后从历史整篇恢复。 |

**完成定义**

- 独立 Compose 项目 leaf-r，使用干净卷经 scripts/dev 顺序运行 just setup、just lint、just test、just e2e，零警告，原验收可复跑。新增 R 用例验证布局重载、换色、Agent 浮窗、试读接受与拒绝。
- 对照 c3 检查明暗界面、七项交互和窄屏，逐条记录人工结果、证据和未验证项。报告列偏差、自主拓展、协议请求、代码与产物规模、冗余自查及限制。不覆盖旧证据。

---

## 0.3.0 · TeX 资源

见 [0.3.0 规格与验收计划](0.3.0.md)。资源操作沿用启动令牌、同源校验和项目 RPC。客户端不传本机路径、包下载地址或任意 TeX 配置。

| 接口 | 协议 |
|---|---|
| → `tex.current {}`、← `tex.changed` | 同一份项目状态。可选 `issue` 含决策 ID、类型、资源及下载字节、可用字体选项。另有诊断下标对应的 `hints` 和 ZIP 预取进度 `prefetch`。|
| → `tex.decide {id, choice}` | 对当前提示选择 `download`、`system` 或 `retry`。失效的决策返回 `version_conflict`。|
| GET `/tex`、`/tex?category=…` | 列出可删缓存或指定分类的可安装目录。分类为 `fonts`、`packages`、`bibliography`、`other`。缓存显示实际文件字节，浏览显示归档下载字节。`description` 优先显示中文，浏览列表还返回 `english` 用于英文检索。|
| POST `/tex/install`、GET `/tex/downloads` | 按包名安装，查询正在传输的字节和总量。使用该资源的打开项目重编一次。|
| POST `/tex/remove` | 指定 `name` 删除单包，省略表示清空全部。返回 `projects`。有 `confirmation` 时尚未删除，确认后带回该值，范围变化需要重新确认。|
| POST `/projects/zip` | 不带项目名时校验和解压，返回候选 `entries` 或临时 `id` 与缺项 `items`。多入口使用 `entry` 重传选定主文件。带 `name` 时沿用直接创建。|
| PUT、DELETE `/projects/zip?id=…` | 提交项目名并创建或取消。临时目录保留至创建、取消、关闭服务或 30 分钟到期。创建后异步预取小包。|

## 待办（未排期）

- 已支持 ChatGPT 套餐登录和 OpenAI、Gemini、OpenRouter API key。其他官方订阅登录待做，包括 Claude Pro/Max、GitHub Copilot 和 OpenRouter OAuth。Google AI Ultra 需自备经 Google 批准的 OAuth 客户端。
- 模拟审稿人：按目标期刊标准生成批注，批注挂在块上，可逐条交给 agent。
- 导出 Word（pandoc），中英文都支持。
- latexdiff 修订稿：两个里程碑之间生成带修订标记的 PDF。
- Zotero 同步（Better BibTeX）。
- 图表脚本绑定：图片关联生成脚本，数据变化时重新出图。
- PDF 视觉对比：两个版本逐页叠加显示差异。
- 中文影子文档的 PDF 预览。
- Typst 作为可选的排版引擎。
- 与 Overleaf 的 git 同步。

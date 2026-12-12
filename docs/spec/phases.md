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

**人工验收**　使用 zh-thesis 和 en-ieee 副本，在检查器核对路径、行号、块 ID、引用、置信度及可用的截图地址。

1. 在中文第 10 页的“值得调整仪器”按 Alt/Option 点击，编辑器跳到 study4.tex 的 H22cA 行。滚到首页，在该行按 Alt/Option+Enter，预览回到第 10 页并闪烁整段。用英文双栏、1×/2×/3× 和浏览器缩放复核位置。跨栏或跨页的段落应分框，预览滚到首框。选中相邻两段的部分源码，应圈住两段全文。
2. 在 PDF 框住“值得调整仪器”，编辑器只高亮这六字，在检查器核对文件、块及引用。
3. 框相邻两段的末行与首行，检查器按顺序给出两个块。只有唯一块归属而缺少内容证据时应显示低置信度 50%；再框页边空白应无命中。
4. 框中文图的主体，应定位 figure 并可打开所见区域的截图；框表应定位 table 并返回截图，两者置信度均为 100%；仅框图注应返回图注文字。
5. 保存半句锚点，在前文插入三段，点“重新解析”应高亮原半句。删除该唯一引用后显示丢失。
6. 还原并保存锚点，在 H22cA 与引用之间按两次回车拆段，仍能解析到后半段。关闭并重开项目后核对块 ID。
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

沿用 [领域模型](architecture.md#4-领域模型) 的 Anchor、TextRange、Patch 和 PatchView。SessionId、PatchId、RunId 均为有品牌的 UUID，时间为 Unix 毫秒，计数和版本为非负整数。模型按 provider 和 id 唯一定位，会话创建后固定。工具定义与并发规则见 [第 9 节](architecture.md#9-agent)。

```ts
type ModelRef = { provider: string; id: string };
type Session = { id: SessionId; model: ModelRef; createdAt: number; running: boolean };
type Tool = 'outline' | 'read_blocks' | 'search' | 'propose_edit' | 'compile_status';
type Usage = { requests: number; input: number; output: number; cacheRead: number; cacheWrite: number };
type Question = { text: string; anchors: Anchor[] };
type AgentEvent =
  | { type: 'start'; question: Question }
  | { type: 'text'; delta: string }
  | { type: 'tool-start'; callId: string; name: Tool }
  | { type: 'tool-end'; callId: string; name: Tool; isError: boolean; summary: string }
  | { type: 'patch'; patchId: PatchId }
  | { type: 'error'; code: 'model_error' | 'session_io' | 'interrupted'; message: string }
  | { type: 'end'; reason: 'completed' | 'aborted' | 'error'; usage: Usage };
type Run = { runId: RunId; events: AgentEvent[] };
type Review =
  | { item: PatchView; outcome: 'conflicted' }
  | { item: PatchView; outcome: 'accepted'; snapshotId: HistoryId }
  | { item: PatchView; outcome: 'snapshot_failed'; snapshotError: string };
```

每个 Run 从 start 开始，按序包含问题、文本、工具与补丁引用。历史可合并相邻文本增量。生成失败先 error 再 end，停止以 aborted 结束。用量是本次提问所有模型请求之和，工具摘要最多 160 码元。补丁正文只经 patch 接口传输，当前状态由服务端确定。

| → 请求 | 结果 | 领域错误 |
|---|---|---|
| `agent.listModels {}` | `{models: (ModelRef & {name:string})[]}`，仅列凭据可用的预设，无密钥为空 | 无 |
| `agent.listSessions {}` | `{sessions:Session[]}`，新建在前 | session_io |
| `agent.createSession {model:ModelRef}` | `{session:Session}`，仅接受有凭据的预设，路由由服务端绑定 | model_unavailable、session_io |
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
- ← `agent.sessionChanged {session:Session}` 通知新建和运行状态。← `agent.event {sessionId:SessionId,runId:RunId,seq:number,event:AgentEvent}` 按会话递增，重连用 getSession 补齐。← `patch.changed {item:PatchView}` 通知提案、状态或位置变化。文档、预览与历史复用既有通知。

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

- 官方订阅登录。接入 pi OAuth，支持 Anthropic Claude Pro/Max、OpenAI ChatGPT 订阅、GitHub Copilot 和 OpenRouter OAuth。需要登录界面、项目外可挂载进 Docker 的持久化 CredentialStore，以及回调或手动粘贴授权码。Google AI Ultra 需自备经 Google 批准的 OAuth 客户端，不在 pi 默认内置提供方中。
- 模拟审稿人：按目标期刊标准生成批注，批注挂在块上，可逐条交给 agent。
- 导出 Word（pandoc），中英文都支持。
- latexdiff 修订稿：两个里程碑之间生成带修订标记的 PDF。
- Zotero 同步（Better BibTeX）。
- 图表脚本绑定：图片关联生成脚本，数据变化时重新出图。
- PDF 视觉对比：两个版本逐页叠加显示差异。
- 中文影子文档的 PDF 预览。
- Typst 作为可选的排版引擎。
- 与 Overleaf 的 git 同步。

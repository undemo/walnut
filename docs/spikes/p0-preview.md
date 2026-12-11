# P0 预览引擎实测

**按现行完整帧规则，P2 选 FullBuild。我的工程建议是让 Live 提供编辑中的可见页，FullBuild 负责后台收敛和回退。** 20 页中文稿第 10 页等宽替换，Live 完整帧的五轮 p50 中位数为 **343.915 ms**，可见页为 **40.723 ms**。FullBuild 的两个数均为 **1,304.799 ms**。改为插入分句后，Live 为完整帧 **336.895 ms**、可见页 **41.273 ms**，FullBuild 均为 **1,285.081 ms**。

完整帧门槛是 300 ms。若产品把用户正在编辑的页作为交互完成点，提前导出带来的差距足以影响引擎选择。建议交由产品方确认这个验收口径。当前规范继续使用完整帧。Live 的单遍画面仍需 FullBuild 收敛交叉引用。[P0 决策规则](../spec/phases.md#p0-预览引擎技术验证)

## 第 10 页决策复测

每种引擎分别回放等宽替换和分句插入。每种组合独立启动五次，每轮新建驱动、工作副本和排版进程，沿用磁盘上的工具与 format 缓存。各轮先预热两次，再交替应用、撤销共 20 次。所有组合串行测量，偶数轮交换引擎和脚本顺序。每轮的 p50、p95 分别取排序后第 10、19 个样本。决策使用五个完整帧 p50 的中位数，范围给出五轮最小和最大值。表尾另列五个 p95 的中位数。评审者复跑旧版得到的完整帧 p50 为 300.591 ms，作为对照，未计入五轮。[逐轮汇总及校验](visible-runs.csv) · [逐次双计时](visible-samples.csv)

两项延迟共用一个单调时钟，起点是发出带锚点页码的 change。Live 在目标页完成排版并可由 MuPDF 渲染时先导出该页，驱动将 PNG 原子写入输出目录再发 visible。完整 frame 仍要等待余下各页排版、比较和写出。实验保留了终帧导出路径，早发页在终帧阶段会再次绘制，可以独立比较两次结果。FullBuild 只发布完整 frame，两个延迟使用同一读数。计时终点均为基准进程收到事件整行，此时 PNG 已可读。浏览器绘制不在 P0 的测量范围内。

### 编辑到完整帧（20 页中文稿第 10 页，毫秒）

| 引擎 | 编辑 | 第 1 轮 p50 | 第 2 轮 | 第 3 轮 | 第 4 轮 | 第 5 轮 | 五轮 p50 中位数 | 最小–最大 | 五轮 p95 中位数 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| live | 替换 | 325.660 | 340.612 | 343.915 | 343.959 | 346.578 | **343.915** | 325.660–346.578 | 408.163 |
| live | 插入 | 327.357 | 336.895 | 335.534 | 339.105 | 343.498 | **336.895** | 327.357–343.498 | 402.491 |
| fullbuild | 替换 | 1307.760 | 1305.417 | 1304.799 | 1275.461 | 1290.427 | **1304.799** | 1275.461–1307.760 | 1366.022 |
| fullbuild | 插入 | 1311.524 | 1285.080 | 1313.006 | 1285.081 | 1283.707 | **1285.081** | 1283.707–1313.006 | 1343.296 |

### 编辑到可见页（20 页中文稿第 10 页，毫秒）

| 引擎 | 编辑 | 第 1 轮 p50 | 第 2 轮 | 第 3 轮 | 第 4 轮 | 第 5 轮 | 五轮 p50 中位数 | 最小–最大 | 五轮 p95 中位数 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| live | 替换 | 40.319 | 43.955 | 37.579 | 40.723 | 41.163 | **40.723** | 37.579–43.955 | 72.024 |
| live | 插入 | 41.273 | 42.147 | 40.540 | 41.870 | 40.803 | **41.273** | 40.540–42.147 | 73.850 |
| fullbuild | 替换 | 1307.760 | 1305.417 | 1304.799 | 1275.461 | 1290.427 | **1304.799** | 1275.461–1307.760 | 1366.022 |
| fullbuild | 插入 | 1311.524 | 1285.080 | 1313.006 | 1285.081 | 1283.707 | **1285.081** | 1283.707–1313.006 | 1343.296 |

### 59 页长稿（毫秒）

| 锚点 | 编辑 | Live 可见 p50 / p95 | Live 完整 p50 / p95 | FullBuild 可见及完整 p50 / p95 |
|---:|---|---:|---:|---:|
| 10 | 替换 | 36.2 / 80.3 | 1401.2 / 1553.9 | 1998.3 / 2067.7 |
| 10 | 插入 | 39.2 / 79.5 | 1382.6 / 1519.5 | 2012.5 / 2111.3 |
| 30 | 替换 | 41.5 / 80.1 | 877.1 / 961.8 | 2012.3 / 2083.5 |
| 30 | 插入 | 54.5 / 84.2 | 911.2 / 990.1 | 2070.4 / 2124.6 |
| 55 | 替换 | 30.4 / 32.9 | 161.9 / 165.1 | 2041.6 / 2081.7 |
| 55 | 插入 | 29.9 / 34.5 | 167.8 / 185.8 | 2074.4 / 2189.6 |

长稿每组用一个新驱动、预热两次、计时 20 次，用于观察目标页位置与文末距离的影响。两份稿共 32 轮、640 次编辑。每个 Live 计时样本都收到了可见页事件，逐次核对了其页码与最终页哈希。FullBuild 的计时样本都在 frame 时得到可见页。第 19 次编辑后和第 20 次还原后，两个引擎共完成 64 次新进程逐页核对，Live 同时把提前页哈希与独立重编的该页哈希比较。各轮核对结果见逐轮汇总。

旧全矩阵保留在下方，记录当时只导出完整帧的基线。两批数据采集时间不同，不能由两者的差直接估算早发一页的额外成本。

同样替换第 10 页，长稿上 Live 可见页 p50 为 36.2 ms，完整帧为 1,401.2 ms，FullBuild 为 1,998.3 ms。提前发出的页绕过了等待后续页面完成的时间，仍受回滚位置、排到目标页所用时间及该页渲染成本影响。本次比较覆盖两种文档长度。

## 基线全矩阵（加入提前事件前）

每格延迟单位为毫秒。每个引擎、样稿、脚本各预热 2 次后串行测 20 次，从发出编辑计时到收到整行 frame。p50、p95 取排序后第 10、19 个样本。“发布”指实际写回的 PNG。两个方向一致时只列一次，若不同则依次列应用、撤销。删除页从 frame 的完整页表移除，发布数只计实际写出的 PNG。错误脚本只计引入错误的延迟，每次修复成功后再进行下一次。每个脚本的校验都包括编辑态和恢复态。[800 次编辑及各次实际光栅化页码](samples.csv) · [80 次逐页校验](verify.csv)

### 中文 ctexart，20 页

| 编辑位置与操作 | Live p50 / p95 | FullBuild p50 / p95 | Live 发布页数（页码） | FullBuild 发布页数（页码） | 两引擎校验 |
|---|---:|---:|---|---|---|
| 1 页替换 | 561.0 / 585.9 | 1,300.7 / 1,344.0 | 1（1） | 1（1） | 均通过 |
| 1 页插入 | 562.6 / 607.6 | 1,296.6 / 1,416.3 | 1（1） | 1（1） | 均通过 |
| 10 页替换 | 321.4 / 379.5 | 1,302.5 / 1,509.7 | 1（10） | 1（10） | 均通过 |
| 10 页插入 | 351.5 / 401.7 | 1,282.2 / 1,343.9 | 1（10） | 1（10） | 均通过 |
| 20 页替换 | 31.7 / 33.0 | 1,295.0 / 1,363.4 | 1（20） | 1（20） | 均通过 |
| 20 页插入 | 33.6 / 39.2 | 1,295.7 / 1,359.5 | 2（20–21） / 1（20） | 2（20–21） / 1（20） | 均通过 |
| 导言区 | 901.9 / 1,008.0 | 1,513.5 / 1,590.1 | 19（2–20） | 19（2–20） | 均通过 |
| 语法错误（第 1 页） | 572.8 / 583.6 | 385.2 / 420.4 | 0 | 0 | 均通过 |

### 英文 IEEEtran，8 页双栏

| 编辑位置与操作 | Live p50 / p95 | FullBuild p50 / p95 | Live 发布页数（页码） | FullBuild 发布页数（页码） | 两引擎校验 |
|---|---:|---:|---|---|---|
| 1 页替换 | 186.6 / 192.5 | 332.0 / 336.4 | 1（1） | 8（1–8） | 均通过 |
| 1 页插入 | 190.2 / 202.2 | 285.0 / 288.4 | 3（1–3） | 3（1–3） | 均通过 |
| 8 页替换 | 19.6 / 21.8 | 335.1 / 347.2 | 1（8） | 8（1–8） | 均通过 |
| 8 页插入 | 19.6 / 21.9 | 262.8 / 279.1 | 1（8） | 1（8） | 均通过 |
| 导言区 | 274.6 / 291.4 | 335.8 / 351.3 | 8（1–8） | 8（1–8） | 均通过 |
| 语法错误（第 1 页） | 191.2 / 204.4 | 90.6 / 92.4 | 0 | 0 | 均通过 |

英文两组等宽替换暴露了 FullBuild 的额外开销。改 E01A 或 E32A 的最后一个字符时，FullBuild 会重写八张 PNG。另起驱动检查输出文件，字节实际改变的分别只有第 1 或第 8 页。MuPDF 的 SVG 引用了随字体子集变化而重编号的字形，例如同一轮廓的 ID 由 font_10_12 变为 font_10_13。整页 SVG 哈希因而把未变的像素也判作变化。逐页校验仍通过，因为新驱动的版面和常驻驱动一致。P2 若沿用 SVG 哈希，需要消除这类误判。[两次编辑前后的逐页 SVG 与 PNG 哈希](evidence/en-page-hashes.csv)

英文稿只有 8 页，两种引擎的第 10 页替换和插入均无对应位置。英文第 1 页插入后，同一段原文落到了第 2 页。中文末页插入把文献条目挤到新增的第 21 页，删除分句后，两种驱动都恢复了原来的页数与哈希。

### 基线长稿

长稿在每次运行时从中文稿生成。三组章节文件有独立的文件名、站点编号和 LaTeX 标签，保留一份标题、摘要与文献表，自然排成 **59 页**。Tectonic 输出的 PDF 中，三个编辑锚点分别落在第 10、30、55 页。第 30 页与第 55 页插入后，都有原文移到下一页。[物理页、断行及跨页证据](layout.json)

| 编辑位置与操作 | Live p50 / p95 | FullBuild p50 / p95 | Live 发布页数（页码） | FullBuild 发布页数（页码） | 两引擎校验 |
|---|---:|---:|---|---|---|
| 10 页替换 | 1,313.2 / 1,518.4 | 2,030.5 / 2,084.5 | 1（10） | 1（10） | 均通过 |
| 10 页插入 | 1,295.5 / 1,396.8 | 2,021.9 / 2,045.5 | 1（10） | 1（10） | 均通过 |
| 30 页替换 | 833.7 / 898.3 | 2,033.0 / 2,307.5 | 1（30） | 1（30） | 均通过 |
| 30 页插入 | 818.1 / 879.3 | 2,101.3 / 2,165.0 | 6（30–35） | 6（30–35） | 均通过 |
| 55 页替换 | 143.1 / 156.5 | 2,028.5 / 2,050.6 | 1（55） | 1（55） | 均通过 |
| 55 页插入 | 149.9 / 159.9 | 2,094.3 / 2,150.2 | 6（55–60） / 5（55–59） | 6（55–60） / 5（55–59） | 均通过 |

长稿在三个位置做等宽替换时，FullBuild 的 p50 都约为 2.03 s，超过 1.5 s。它每次都要完成整篇 PDF。

同样只换几个等宽字，第 10 页的 Live p50 从 20 页稿的 321.4 ms 增至长稿的 1,313.2 ms。长稿第 30、55 页等宽替换的 p50 分别是 833.7 和 143.1 ms。Live 在回滚后继续排版并绘制候选页，直至文末才发 frame。即使最终只发布第 10 页，也得等其后的候选页全部处理完。上方复测在同一请求记录了用户可见页和整篇完成的时间。

## 样稿、锚点与正确性

中文稿按 8 章组织 48 组河道观测的模拟数据，英文稿按 8 节组织 32 个声学复测案例。样稿是为本实验写的技术文章，数据为构造的算例，部分定量分析沿用相同的记录格式。使用正常段落、无后缀的章节输入和 `[htbp]` 浮动图表。用 Tectonic 独立编译，逐页提取文字。中文全稿共 18,596 个汉字，每页中位数 953，第 10 页 961。16 页达到 900 字，最高 1,047 字。首页和带图表的页较疏。英文稿按空白分词共 7,043 词，各页为 577–981 词。长稿用于测量同类内容增加后的成本。字号、栏宽、浮动体和内容种类都会影响结果。[两份样稿](../../fixtures) · [逐页计数](layout.json)

| 样稿 | 锚点（原始 PDF 的物理页） |
|---|---|
| 中文 | “设定河岸基点”（1），“H22cA 为判断这点差异是否值得调整仪器”（10），“复算员从图像文件名推断日期”（20） |
| 英文 | E01A（1），E32A（8） |
| 长稿 | H22cA 的复测段（10），I22cA 的复测段（30），第三组“两次相邻操作之间只隔很短的停顿”（55） |

每个正文目标各有两种编辑。替换保持字宽，插入则向原段落加入 20–22 个汉字或 17–19 个英文词，下一次删除。定位工具对比插入点之后相同原文的行首，全部八个目标都检出了断行变化。它还搜索在原页消失、移到下一页的同一串字符。每个样稿至少找到一处。导言区改的是版本宏，语法错误在第一页正文锚点插入未定义命令。[编辑脚本](../../fixtures/edits) · [定位方法](../../spikes/layout.py)

每组第 19 个样本后和第 20 个样本结束后，leaf-bench 各启动新的同引擎进程。新驱动在独立工作目录中以当前源码首次排版，再与常驻会话逐页比较页数、序号和哈希。语法错误态另验新进程报错且无首帧图片，常驻会话保留的页面必须等于独立重编上一份有效源码的结果。任何不符都会导致命令失败。独立校验用时不计入编辑延迟。此检查能发现增量状态与同引擎首次排版的差异。跨引擎的排版差异另用截图检查。[基准程序](../../crates/leaf-bench/src/main.rs)

## 冷启动到首帧

单位为毫秒，从容器里启动新驱动前计时，至收到包含全部页的第一帧。每次使用单独驱动进程。每种 format 的创建只取一次，命中值为其后 3 次的中位数。命中项目 format 可以跳过样稿显式声明可缓存的前缀，文档类和字体仍在打开时载入。全部 32 次都检查了页数，缓存模式的 PNG 与同引擎普通编译的结果逐页相同。[冷启动原始记录](cold.csv)

| 引擎 | 样稿 | 创建基础 format | 命中基础 format，打开时加载前缀 | 创建项目 format | 命中项目 format |
|---|---|---:|---:|---:|---:|
| live | zh-thesis | 2,981.4 | 965.5 | 3,114.6 | 943.3 |
| live | en-ieee | 2,279.4 | 327.5 | 2,172.5 | 316.4 |
| fullbuild | zh-thesis | 3,525.6 | 1,524.3 | 3,553.3 | 1,558.2 |
| fullbuild | en-ieee | 2,397.3 | 372.0 | 2,315.5 | 370.2 |

在 20 页中文稿上，FullBuild 命中基础和项目 format 的首帧中位数分别为 1,524.3 与 1,558.2 ms。缓存当前这段较短的项目导言未表现出首帧提速。

## 实现、测量环境与发行

- Live 以 SDL dummy 驱动常驻运行，从检查点回滚，排版到文末，用 MuPDF 绘制候选页。适配器计算候选 PNG 的 SHA-256，只替换变化的图片。基础 format 用于日常编辑，项目 format 在冷启动实验中由临时初始化文件构建。Live 单遍排版，中文首页引文可见问号。FullBuild 收敛后显示编号。
- FullBuild 在每次编辑后用 Tectonic 完整编译并收敛交叉引用。它计算每页 MuPDF SVG（含字形轮廓与图像）的 SHA-256，只光栅化哈希变化的页。导言区前缀以其内容和 TeX bundle 摘要索引，类定义和原生字体保持在可安全 dump 的前缀之外。导言区脚本所用的 A、B 两版在预热时都已编译。
- Apple M4，macOS 15.3.1，Docker Desktop 的 Linux arm64 虚拟机分配 10 CPU、8,319,504,384 字节内存，Docker Engine 29.7.2、Compose 5.5.0。Rust 1.98.1，Tectonic 0.17.0，MuPDF 1.21.1。TeXpresso 提交 `e8df7709077b2f86f6e16e6c86ceefb86de06f8d`。Debian 12 基础镜像按摘要固定，两个原型均输出 72 dpi。源码与最终图片经过 macOS 绑定挂载，工作副本、TeX 和构建缓存使用容器文件系统。无需指令集仿真，虚拟机调度和挂载 I/O 仍会影响尾延迟。系统页缓存沿用当时状态，没有裸机对照。[镜像](../../docker/Dockerfile) · [卷与挂载](../../docker/compose.yaml)
- 最初两份 TeXpresso 补丁共增 35 行、删 1 行。`src/frontend/main.c` 增 26 删 1，负责驱动至文末、记录回滚页、导出和通知。`src/engine/main/main.c` 增 9 行，修复省略扩展名时回退到子进程直接打开源文件、从而漏记依赖的问题。补丁用同一受追踪的打开接口重试实际文件名，XeTeX 排版算法沿用上游实现。第三份补丁单独增 42 行、删 12 行，其中 frontend/editor.h 增 1 行，frontend/editor.c 增 10 删 2，frontend/main.c 增 31 删 10。它传入目标页，在目标页刚排出时中断本轮推进、导出该页并刷新通知，再继续排至文末。三份补丁相对上游的最终差异是 4 个文件增 70 行、删 6 行。若继续产品化，估计一名熟悉 TeX 与 C/Rust 的工程师需 2–3 周处理取消和过期帧、滚动中的可见页切换、子进程退出、诊断、收敛与更多文档类回归。工期为估算，未包括打包与许可安排。[页面导出补丁](../../spikes/live/patches/0001-export-pages.patch) · [文件跟踪补丁](../../spikes/live/patches/0002-track-tex-extension.patch) · [可见页补丁](../../spikes/live/patches/0003-visible-page.patch)
- TeXpresso 根目录采用 MIT，允许分发修改版本，副本需附版权和许可声明。引擎还包含标有 GPL-2.0-or-later 的 dvipdfmx 源文件，MuPDF 采用 AGPL 或商业许可。随 leaf 分发时要核对实际链接组件，附相应声明，按适用的开源条款提供相应源码，或为 MuPDF 取得商业许可。MuPDF 的商业授权只覆盖它自身。[TeXpresso 固定版本许可](https://github.com/let-def/texpresso/blob/e8df7709077b2f86f6e16e6c86ceefb86de06f8d/LICENSE) · [dvipdfmx 文件头](https://github.com/let-def/texpresso/blob/e8df7709077b2f86f6e16e6c86ceefb86de06f8d/src/engine/dpx/dpx-agl.c) · [MuPDF 许可](https://mupdf.readthedocs.io/en/latest/license.html)

## 基线的干净状态人工验收

以下命令从项目根目录运行。删除了项目的全部 4 个命名卷，保留 Docker Desktop 已下载的镜像构建层。

```sh
docker compose -f docker/compose.yaml down -v
scripts/dev just setup
scripts/dev just lint
scripts/dev just test
scripts/dev just layout
```

```text
Volume leaf-p0_target Removed
Volume leaf-p0_tex Removed
Volume leaf-p0_upstream Removed
Volume leaf-p0_cargo Removed
HEAD is now at e8df770 Merge pull request #149 ...
Finished `release` profile [optimized] target(s) in 6.72s
sh spikes/fullbuild/setup
cargo fmt --check
cargo clippy --locked -p leaf-bench --all-targets -- -D warnings
Finished `dev` profile [unoptimized + debuginfo] target(s) in 2.25s
cargo test --locked -p leaf-bench
test tests::fresh_comparison_rejects_stale_or_missing_pages ... ok
test tests::ranges_count_source_bytes ... ok
test tests::nearest_rank_for_twenty_edits ... ok
test result: ok. 3 passed; 0 failed
```

对两份样稿另在容器内用 `tectonic -b /cache/leaf-bundle --keep-logs -o "$tmp" "fixtures/$fixture/main.tex"` 直接编译并检查最终 TeX 日志。页数分别为 20 和 8，均无缺字、字体替换或未定义引用警告。

```sh
scripts/dev just bench live zh-thesis page10
scripts/dev just bench fullbuild zh-thesis page10
```

```text
live       sample=1 ms=399.560 changed=[10] rasterized=[6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20] diagnostics=0
live       verify state=edited pages=20 ok
live       verify state=restored pages=20 ok
live       p50_ms=321.412 p95_ms=379.479
fullbuild  sample=1 ms=1273.530 changed=[10] rasterized=[10] diagnostics=0
fullbuild  verify state=edited pages=20 ok
fullbuild  verify state=restored pages=20 ok
fullbuild  p50_ms=1302.453 p95_ms=1509.657
```

两次 bench 后分别启动对应 watcher，初始帧到达后在宿主机用 ex 修改第 10 页所在的章节。主文件使用 `\input{sections/study4}`。每次操作均等新 revision 后再比时间或还原。

```sh
scripts/dev just spike-watch live fixtures/zh-thesis
scripts/dev just spike-watch fullbuild fixtures/zh-thesis
```

```sh
file=fixtures/zh-thesis/sections/study4.tex
dir=out/watch/$engine/zh-thesis
stat -f '%N %Fm' "$dir"/*.png >"out/mtime-$engine-before"
ex -u NONE -i NONE -n -s -c '/H22cA/s/值得调整仪器/需要调整仪器/' -c wq "$file"
stat -f '%N %Fm' "$dir"/*.png >"out/mtime-$engine-after"
diff -U0 "out/mtime-$engine-before" "out/mtime-$engine-after"
ex -u NONE -i NONE -n -s -c '/H22cA/s/需要调整仪器/值得调整仪器/' -c wq "$file"
```

两种引擎都给出 `{"revision":2,"changed":[10],"diagnostics":[]}`，还原时 revision 3 同样只有第 10 页变化。逐个比较 20 张图的宿主机 mtime，两个 watcher 各只有一项差异。在已保存的原尺寸 PNG 上检查了中文标题、正文字形、首页残差公式、第 4 页剖面图和第 9 页观测表。第 10 页的 H22cA 正文也可读。Live 首页引用显示 [?]，FullBuild 显示 [1]。

| 检查页 | Live | FullBuild |
|---|---|---|
| 1，中文与公式 | [PNG](evidence/live-page1.png) | [PNG](evidence/fullbuild-page1.png) |
| 4，剖面图 | [PNG](evidence/live-page4.png) | [PNG](evidence/fullbuild-page4.png) |
| 9，读数表 | [PNG](evidence/live-page9.png) | [PNG](evidence/fullbuild-page9.png) |
| 10，编辑锚点 | [PNG](evidence/live-page10.png) | [PNG](evidence/fullbuild-page10.png) |

其余脚本和冷启动的复现命令如下。每一行表格都可用对应的 `just bench` 单独复测。基线的 800 条编辑记录独立排序复核了该轮全部分位数。

```sh
for engine in live fullbuild; do
  for fixture in zh-thesis en-ieee; do
    for edit in page1 page1-insert last last-insert preamble syntax-error; do
      scripts/dev just bench "$engine" "$fixture" "$edit"
    done
    if [ "$fixture" = zh-thesis ]; then
      scripts/dev just bench "$engine" "$fixture" page10-insert
    fi
    scripts/dev /usr/bin/python3 spikes/cold.py "$engine" "fixtures/$fixture"
  done
  for edit in page10 page10-insert page30 page30-insert page55 page55-insert; do
    scripts/dev just bench "$engine" zh-long "$edit"
  done
done
```

## 可见页补丁验收与复测命令

单独删除上游命名卷，再从固定提交重建并应用全部三份补丁。Rust 和 TeX 缓存沿用。Clippy 和 4 个单元测试通过，包括提前页序号或哈希错误必须被拒绝。

```sh
docker volume rm leaf-p0_upstream
scripts/dev just setup
scripts/dev just lint
scripts/dev just test
```

```text
leaf-p0_upstream
HEAD is now at e8df770 Merge pull request #149 ...
cargo build --locked --release -p leaf-bench
Finished `release` profile [optimized] target(s) in 0.59s
sh spikes/fullbuild/setup
cargo fmt --check
cargo clippy --locked -p leaf-bench --all-targets -- -D warnings
test tests::early_page_must_match_ordinal_and_hash ... ok
test result: ok. 4 passed; 0 failed
```

复测顺序如下。每次调用 just bench 都创建新的驱动。640 条原始记录分别按完整帧与可见页耗时排序，复算值与每轮工具输出一致。

```sh
for run in 1 2 3 4 5; do
  case "$run" in
    2|4) engines="fullbuild live"; edits="page10-insert page10" ;;
    *)   engines="live fullbuild"; edits="page10 page10-insert" ;;
  esac
  for edit in $edits; do
    for engine in $engines; do
      scripts/dev just bench "$engine" zh-thesis "$edit"
    done
  done
done
for page in 10 30 55; do
  for edit in "page$page" "page$page-insert"; do
    for engine in live fullbuild; do
      scripts/dev just bench "$engine" zh-long "$edit"
    done
  done
done
```

第 1 轮 Live 等宽替换的两条终端记录如下。

```text
sample=19 ms=306.078 changed=[10] rasterized=[10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20] diagnostics=0 visible_ms=27.516 early=true
verify state=edited pages=20 ok
sample=20 ms=306.737 changed=[10] rasterized=[10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20] diagnostics=0 visible_ms=28.680 early=true
verify state=restored pages=20 ok
```

另在同一会话中改变视口，直接在收到 visible 时读取文件并计算 SHA-256，再等待 frame 比较同页哈希。打开中文稿时请求第 4 页得到提前页 4，编辑第 10 页时请求第 12 页得到提前页 12。随后分别请求回滚点前的第 1 页、超出范围的第 200 页和省略视口，都只收到最终帧。FullBuild 五次均只发最终帧。

重新运行 `scripts/dev just spike-watch live fixtures/zh-thesis`，按基线命令在宿主机修改并恢复第 10 页，两次都只有该页 PNG 的修改时间变化。另运行 `scripts/dev just bench live zh-thesis syntax-error`，错误帧保留的画面与独立的上一份有效源码核对，修复后再与完整重编核对。

## P0 交付文件

```text
.gitignore  Cargo.toml  Cargo.lock  justfile
docker/{Dockerfile,compose.yaml}
scripts/dev
crates/leaf-bench/{Cargo.toml,src/main.rs,src/driver.rs}
fixtures/
  edits/{page1,page10,page30,page55,last}.jsonl 及对应的 -insert.jsonl
  edits/{preamble,syntax-error}.jsonl
  zh-thesis/main.tex, sections/study1.tex … study8.tex, figures/{profile.py,profile.png}
  en-ieee/main.tex, sections/study1.tex … study8.tex
spikes/
  README.md, bench.py, layout.py, driver.py, protocol.py, format.py, cold.py, watch.py
  fullbuild/{bundle.py,engine.py,setup}
  live/{build,engine.py,patches/0001-export-pages.patch,patches/0002-track-tex-extension.patch,patches/0003-visible-page.patch}
docs/spikes/
  p0-preview.md, samples.csv, cold.csv, verify.csv, layout.json, visible-runs.csv, visible-samples.csv
  evidence/{live,fullbuild}-page{1,4,9,10}.png, evidence/en-page-hashes.csv
```

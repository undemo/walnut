# P3 阶段 0 · 同源定位探针

P2 基线提交 `b87e9f8`。本探针在 leaf-p3 命名卷中的副本执行。两档分别实测最后一键到可框选，以及收敛前对新页做正反查。产品 Rust 索引、59 页总 PSS 与完整 P2 CI 留待集成验收。[排版对照原始数据](evidence/p3-sync-probe.json) · [交互与就绪原始数据](evidence/p3-sync-interaction.json)

## 最后一键到可框选

常规 p50 / p95 为 **1.815 / 1.887 s**，低配为 **1.844 / 1.908 s**。计时来自浏览器单一时钟。停止输入后立即点击 PDF 时，跳转可以用交互 Live 页；框选要等后台产物。

| 从最后一次编辑输入事件算起，ms | 常规 p50 / p95 | 低配 p50 / p95 |
|---|---:|---:|
| 收到当前修订第 10 页的新 live 帧 | 15.7 / 17.9 | 17.6 / 21.8 |
| 收到同修订的成功 converged 帧 | 1754.0 / 1823.5 | 1771.9 / 1833.9 |
| 收到同修订的 syncState ready | 1815.4 / 1886.7 | 1844.0 / 1907.9 |

真实 P2 服务与 Chromium 在同一个开发容器运行；低配浏览器与服务共享两核及 2 GiB。zh-thesis 第 10 页，72 dpi，每隔约 80 ms 输入三字，再逐键删除，预热两轮，正式 20 轮。起点为最后一个 beforeinput 或 Backspace keydown；终点是 WebSocket 收到定位就绪通知。20 个独立间隔按最近秩取分位，包含 180 ms 防抖和实际的两级排版。各阶段的分位不相加。

探针在 P2 服务副本上发布 ready。当次被提升候选的源码必须等于工作区当前文本，XDV 已转成可读的 PDF；标准 SyncTeX scanner 已建索引并正查到第 10 页，固定 Rust tree-sitter-latex 已解析九个源文件，MuPDF 实际读到目标页 H22cA。随后广播同修订 ready 并保留活动 scanner 和语法树。常规 / 低配在 converged 后转 PDF 的 p50 为 49.08 / 50.57 ms，准备索引和读取校验的 p50 为 13.19 / 19.09 ms。探针每次从头解析语法树；产品块协调和 P3 前端尚未实现。

## 已发布 Live 页的双向查询

两档共 40 次等宽替换与还原。每次第 10 页原生图哈希与**相同源码、独立新进程**的整页 RGB 哈希一致。插入注释行并将“值得”换为“需要”使源行从 28 变为 29；还原后为 28。每次从该页已完成的实时记录反查，都命中正确文件和源码行，正查得到的五个矩形也全部与独立新编一致。参考点击点 (245, 660) 取自独立 XDV 派生 PDF 中目标字的框中心。

| 单次成功查询，ms，p50 / p95 | 常规 | 低配 |
|---|---:|---:|
| 源码 → 当前已发布的第 10 页 | 6.31 / 6.90 | 6.26 / 10.49 |
| 页上点击 → 源码行 | 6.28 / 6.78 | 5.92 / 8.77 |
| 第一次请求发出至得到正确结果，含页记录未闭合时重试：正向 | 7.39 / 7.74 | 7.45 / 11.76 |
| 同口径反向 | 6.67 / 7.90 | 5.92 / 9.92 |

这些时间包括进程命令往返、读取交互 stex 的已闭合页及文件映射、临时页记录写入和启动参考查询工具。每档 20 个编辑修订，每个修订正反各一次，交替查询顺序。从收到新页像素事件立即发起第一条请求，不等待 Live 终帧或 FullBuild。成功单次口径从发出对应命令到完成参考查询；含重试列将该方向首次未就绪命令的往返一并计入。没有浏览器到服务的 RPC 或绘制时间。

两项结果决定了接口的行为：

- **页已经有图，映射可能晚一步。** 常规 19/20、低配 20/20 次第一条请求到来时 stex 只闭合到第 9 页。设置页级等待后，从发出首次请求至拿到第 10 页完整记录的 p95 分别为 7.03、10.10 ms。在两档中，故意传入上一修订或错误页哈希的请求均被拒绝。
- **原生查看器的反向近邻会偏一行。** 对同一份完整记录，查看器函数在 40/40 次给出下一行；标准 SyncTeX 盒查询 40/40 命中真值。产品按需读取该会话的页记录，在 Rust 做正反查；当点、文件或源码行缺少精确映射时保留 pending 或无命中。此实验验证了一个实际编辑位置及其回滚，其他文档、分栏与跨页需阶段 1/2 补足。[逐次哈希、行号、矩形对照和负载](evidence/p3-sync-interaction.json)

## 排版来源

| 样稿 | Tectonic PDF / gzip SyncTeX（字节） | Live2 XDV / 明文 SyncTeX / 派生 PDF（字节） | 读到的正文 |
|---|---:|---:|---|
| zh-thesis，20 页 | 457506 / 146305 | 390691 / 702437 / 455775 | 物理页 10 的 H22cA，含“值得调整仪器” |
| en-ieee，8 页 | 64053 / 133923 | 61048 / 548324 / 64085 | 物理页 1 左栏的 Two recorders |

Tectonic 0.17.0 使用产品本地 bundle、`--synctex --keep-intermediates`。官方 synctex view/edit 从中文 study4.tex 第 28 行定位第 10 页，再由点 (120, 698) 回到第 28 行；英文 study1.tex 第 19 行在第 1 页，(80, 690) 回到该行。两份索引均包含真实子文件路径。

P2 补丁版 TeXpresso/XeTeX 用原参数 `-texlive -json -lines main.tex`，原生日志分别有 51、28 个输入和 20、8 页。同样的两次 synctex-forward 分别命中引擎页 9、0（从零开始）。实验版仅在最终 shipout 取已有 XDV 与 SyncTeX 两份缓冲。后者有额外的 `/数字` 输入关闭记录；参考 CLI 直接查询会返回无标签。供参考工具使用的副本去除这些行后，两次正反查与上表 Tectonic 的页、行相同。产品 Rust 解析器应直接识别该行。实验没有修改 P2 引擎工作副本。[固定版本的流和回滚实现](https://github.com/let-def/texpresso/blob/e8df7709077b2f86f6e16e6c86ceefb86de06f8d/src/frontend/synctex.c)

从候选 XDV 用 `xdvipdfmx -q -o from-live.pdf from-live.xdv` 转 PDF，MuPDF 1.21.1 提取文字。中文页用 (244, 660) 点中“值”回到第 28 行；英文页用 (60, 195) 点中 Two 回到第 2 行。对照同一引擎 display list 的字形原点，中文六字最大相距 0.00030 bp，英文 Two recorders 最大 0.00531 bp。两张测试页 PDF 字符到最近 Live 原点的最大距离分别为 0.0122、0.0260 bp。本样本没有发现 XDV 派生 PDF 与 Live 画面存在可见的坐标错位。P3 只校验页边界、CropBox 和旋转。英文页提取到 4955 个 PDF 字符和 4945 个 Live 字符，不能按字符索引全页一一配对。

直接从 Live display list 取得的中文页有 1143 个字符的 Unicode 为 0；绘图层对原生字形传给 MuPDF 的字符参数为 0。采用同源 XDV 派生 PDF 提供文字。上述字形位置仅用于这次方案对照，产品不保存。实验按页立即释放结构化文本，原点、字符、包围盒记录为每项 32 字节，中文整篇 732416 字节，英文 1348288 字节。P2 已有逐页跨引擎对照为 0/20 和 0/8 像素完全一致，同修订 FullBuild 的 PDF 无法直接证明正常 Live 画面的文本坐标。[绘图层](https://github.com/let-def/texpresso/blob/e8df7709077b2f86f6e16e6c86ceefb86de06f8d/src/dvi/dvi_prim.c) · [逐页 RGB 对照](../../out/p2/page-identity/compare.log)

## 时延与内存

各组开测前 docker ps 均没有运行中的其他 Leaf 项目，常驻容器为 elasticsearch、grafana、rabbitmq、redis-admin、redis、mysql。宿主首次检查的负载为 2.80 / 2.70 / 2.47。常规容器 CPU 0–9、无 cgroup CPU/内存限额，低配 CPU 0–1、2 核、2 GiB 无交换。两档串行；逐组容器起止负载、配额保存在原始记录。

| zh-thesis，72 dpi，p50 / p95 ms | 常规对照 | 常规启用 | 低配对照 | 低配启用 |
|---|---:|---:|---:|---:|
| 第 10 页收到修改到新页事件 | 8.39 / 9.96 | 8.17 / 9.64 | 8.19 / 9.09 | 8.17 / 9.80 |
| FullBuild Tectonic 多轮编译 | 935.54 / 958.10 | 983.58 / 1024.44 | 933.36 / 943.89 | 979.01 / 1005.26 |
| 从冻结 XDV 生成文本 PDF | — | 43.51 / 46.88 | — | 43.26 / 45.07 |

每档预热一对，正式十对，每对交替 AB / BA，取最近秩。首行每次新建 Live 会话、预置 H22cA 检查点，在终帧后 15 ms，将该处“值得”替换为“需要”。计时从写入首条编辑命令至收到第 10 页 leaf-render。启用组在终帧冻结 XDV/SyncTeX、后台启动 xdvipdfmx，在提交新键时立即取消转换；对照组使用 P2 产品引擎。完整几何收集另测于下表。此口径覆盖取消转换时的引擎响应，浏览器显示时间由 P2 回归单独测量。低配 p95 增加 0.71 ms，该样本未跨 20% 线。

第二行在新副本目录用同一已热 bundle 编译，启用组多一个 `--synctex`；本探针从完整主文件启动，两组均未预切 P1 的自定义导言区格式。常规 / 低配编译 p50 分别增加 48.04 / 45.65 ms。因此仅实际发布 FullBuild 页时打开此参数。第三行计入已收敛后等待框选就绪的后台时间。最后五对每 5 ms 读取 Tectonic 或 xdvipdfmx 自身 PSS，前五对无探针；这些样本在原始记录中以 0 表示未采样。常规 Tectonic 峰值对照 / 启用为 265620 / 266036 KiB，低配 265620 / 264276 KiB；独立转换进程峰值分别为 11550 / 11576 KiB。

| 低配同时保留一个 P2 活动组和一个新候选组 | 原版候选 | 冻结、几何记录、后台转 PDF |
|---|---:|---:|
| 新建候选至 20 页终帧，p50 / p95 ms | 608.86 / 630.10 | 600.95 / 651.57 |
| 候选从完整显示列表写几何，每次 ms | — | 3.31–3.71 |
| 两组、全部组内快照、Node 驱动及转换器的最高合计 PSS，KiB | 812892 | 815855 |

候选探针沿用产品补丁、同卷源码与辅助文件，先预热一对，再交替五对，在同一长驻活动组下启动候选。每 25 ms 从 /proc 枚举两进程组的 PSS，转换期间也保留两组。记录试验中最高总量增加 2963 KiB，五对中最大配对差为 13894 KiB。页输出存在 /dev/shm，PSS 只统计映射到进程的内存。本试验覆盖 20 页、一组后台转换，不包括后续 Rust 索引、本地服务与 59 页全流程；P2 的 1.5 GB 约束仍在产品验收上检查。该表记录了初版几何采集的成本。修订后的产品方案移除这项采集；上文最后一键到 ready 试验已关闭几何采集。

## 复核

从工程根目录运行，独占窗口内使用阶段 0 的 leaf-p3 命名卷。样稿副本、产物与参考查询文件在卷内 /cache/probe-zh-thesis、/cache/probe-en-ieee，含 from-live.positions、from-live.synctex、checked.synctex 和 live-functional.log。探针自产品源码另拷贝至 /cache/p3-native-probe，只在首次终帧读取现有缓冲和几何。逐轮时序与 PSS 保存在本报告的 evidence 目录。探针源文件、补丁及固定依赖另行归档。[隔离探针源码](evidence/p3-sync-probe-sources.tar.gz)

```sh
docker ps
export COMPOSE_PROJECT_NAME=leaf-p3
scripts/dev sh -c 'cd /cache/probe-zh-thesis && synctex edit -o 10:244:660:checked.pdf'
scripts/dev sh -c 'cd /cache/probe-en-ieee && synctex view -i 19:0:sections/study1.tex -o checked.pdf'
scripts/dev node /cache/p3-probes/ready.cjs normal 20
scripts/dev node /cache/p3-probes/checked-jumps.cjs 20 normal
scripts/dev node /cache/p3-probes/bench.cjs normal
export COMPOSE_FILE="$PWD/docker/compose.yaml:$PWD/docker/compose.lowend.yaml"
scripts/dev node /cache/p3-probes/ready.cjs lowend 20
scripts/dev node /cache/p3-probes/checked-jumps.cjs 20 lowend
scripts/dev node /cache/p3-probes/bench.cjs lowend
scripts/dev node /cache/p3-probes/candidate.cjs
```

在全新专用 Compose 卷复跑交互探针时，先在仓库根目录用以下命令准备服务副本、工具、样稿和辅助文件，再执行上面的 ready.cjs 和 checked-jumps.cjs。探针会改写该专用卷内的试验结果。

```sh
scripts/dev sh -c 'tar xOzf docs/spikes/evidence/p3-sync-probe-sources.tar.gz ./prepare.sh | sh'
```

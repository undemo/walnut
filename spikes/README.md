# P0 预览原型

在项目根目录执行以下命令。首次构建需要联网。开发镜像使用 Linux arm64，Rust 目标文件、TeX 缓存和 TeXpresso 源码与构建产物保存在 Compose 命名卷。

```sh
scripts/dev just setup
scripts/dev just layout
scripts/dev just bench live zh-thesis page10
scripts/dev just bench fullbuild en-ieee last-insert
scripts/dev just bench live zh-long page30-insert
scripts/dev just spike-watch live fixtures/zh-thesis
```

每个编辑脚本包含项目相对路径和唯一的源文本。正文锚点另有期望物理页码。`just layout` 用 Tectonic 排版并从 PDF 定位锚点，检查插入前后相邻原文的断行位置，再搜索被挤到下一页的相同文本。页码、每页字数、换行与跨页证据写到 `out/layout/*.json`。

| 样稿 | 正文目标 | 编辑方式 |
|---|---|---|
| zh-thesis | page1、page10、last | 等宽替换，同名脚本加 `-insert` 插入一个分句 |
| en-ieee | page1、last | 等宽替换、分句插入 |
| zh-long | page10、page30、page55 | 等宽替换、分句插入 |

两份基础样稿还支持 `preamble` 和 `syntax-error`。长稿在每次基准启动时生成，连续排入三套中文章节。每套拥有独立路径、站点编号和 LaTeX 标签，临时目录随基准结束释放。

每组预热 2 次，再计时 20 次。替换与还原、插入与删除交替进行。语法错误每次从正确源码引入，修复操作单独执行。第 19 个样本和最后一个样本之后，leaf-bench 各自启动新的同引擎驱动，把当前源码通过首个 open 提供给它，逐页核对数量、顺序和哈希。错误态另核对新进程同样报错，并与独立编译的上一份有效源码比较保留画面。任一检查失败，命令以非零状态退出。

watch 轮询宿主机保存的 `.tex` 文件，直到中断。它的 100 ms 轮询间隔只影响手工演示。

## 原型驱动协议

在容器内运行 `/usr/bin/python3 spikes/driver.py ENGINE PROJECT OUTPUT`。一个进程负责一个项目，以 `main.tex` 为入口。请求和响应各占一行 UTF-8 JSON，通信走 stdin 和 stdout，进程故障写入 stderr。每个请求的最后一条响应是 frame，调用方收到它后再发下一个请求。

| 请求 | 含义 |
|---|---|
| `{"op":"open","path":"main.tex","text":"…"}` | 提供文件全文并排版。path 相对项目根目录。第一次 open 生成首帧，其他文件取自项目副本。 |
| `{"op":"change","path":"sections/study4.tex","from":12,"to":15,"text":"水","visible":10}` | 在该文件的上一版本上替换半开区间 [12,15)。两个偏移都以 UTF-8 字节计，必须落在字符边界。 |
| `{"op":"quit"}` | 结束会话，释放引擎进程。 |

open 和 change 都可带可选的 `visible`，值为从 1 开始的物理页码，仅对本次请求有效。leaf-bench 在正文编辑时传入脚本锚点所在的页。Live 回滚后重新排到该页，会先写好一张可读的 PNG，发出 visible，再继续到文末。保留在回滚点前的页、文档范围外的页没有提前事件。FullBuild 在完整 frame 到达时提供可见页。

下面是请求第 1 页时同一 revision 的两条响应。visible 的 PNG 在该会话下一个提前事件到来前有效，最终页面及诊断以 frame 为准。update_ms 为驱动开始更新至 PNG 已就绪的用时。

```json
{"event":"visible","revision":2,"page":1,"hash":"…","png":"/workspace/out/demo/visible.png","update_ms":22.5}
{"event":"frame","revision":2,"pages":[{"index":1,"hash":"…","png":"/workspace/out/demo/page-1.png"}],"changed":[1],"diagnostics":[],"timings":{"rasterized":[1],"update_ms":86.2}}
```

- 每次 open 或 change 可提前发一次 visible，最后发一个 frame，revision 从 1 递增。页码从 1 开始。pages 是完整有序的当前页面列表。
- changed 列出本帧实际替换的输出 PNG。发送 frame 前已经写完并重命名。删除页直接从 pages 移除。每个并行会话应使用单独的输出目录。
- hash 只在同一引擎内比较。FullBuild 用 MuPDF 的页面 SVG（字形轮廓、图片、图形）计算 SHA-256，然后光栅化哈希变化的页。Live 的补丁导出从回滚位置开始的候选 PNG，驱动比较 PNG 的 SHA-256 后发布内容变化的页。timings.rasterized 包括内部实际光栅化的候选页。
- Live 和 FullBuild 在源码报错时返回带 severity 和 message 的 diagnostics，并保留上一帧。Live2 在同一修订内已发布的页继续有效，详见下节。timings.update_ms 从驱动更新引擎计时。leaf-bench 用同一单调时钟从发出请求分别计至读完 visible 和 frame 整行。没有提前事件时，可见延迟取 frame 延迟。收到最终帧后检查提前页的页码和哈希，第 19、20 个样本还与同页的独立重编结果核对。
- bench 的输出在 `out/<引擎>/<论文>/`，watch 的输出在 `out/watch/<引擎>/<论文>/`。路径中的 `/workspace` 对应宿主机项目根目录。

## 导言区与冷启动

FullBuild 将 TeX Live 资源整理成 Tectonic 的本地目录 bundle。样稿在可缓存前缀末尾写一行 `% leaf-format-boundary`。该前缀只含自足的宏和镜像内的包，变动会生成新的 format。类、原生字体和正文在正常排版阶段加载。省略标记或设置 `LEAF_FORMAT=off` 可执行普通完整编译。Live 日常编辑使用上游的基础 format 和进程内检查点。

```sh
scripts/dev /usr/bin/python3 spikes/cold.py live fixtures/zh-thesis
scripts/dev /usr/bin/python3 spikes/cold.py fullbuild fixtures/zh-thesis
scripts/dev just lint
scripts/dev just test
```

冷启动实验每次新建驱动进程，以全部 PNG 写完为终点。Live 的冷启动对照在临时样稿中用独立的 xelatex.ini 预编译相同的前缀。脚本分别测量创建 format 和读已有 format，并逐页比对普通编译产生的 PNG。详细数据及适用范围见[实测报告](../docs/spikes/p0-preview.md)。

## Live2 驱动

在容器中运行 `/build/release/leaf-live PROJECT OUTPUT`，或使用相同的 `just bench` 和 `just spike-watch` 入口。默认 72 dpi，可在一个会话的每条请求中指定相同的 `dpi`（72 或 144）。`cursor` 为编辑后文件内的 UTF-8 字节偏移，省略时沿用编辑起点。`visible` 仍为从 1 开始的物理页码。

```sh
COMPOSE_PROJECT_NAME=leaf-p0b scripts/dev just bench live2 zh-thesis page10 --dpi 144
COMPOSE_PROJECT_NAME=leaf-p0b scripts/dev just bench live2 zh-thesis page10 --burst
COMPOSE_PROJECT_NAME=leaf-p0b scripts/dev env LEAF_LIVE2_LEVERS=l3,l4 just bench live2 zh-thesis page10-cross-insert
```

Live2 接受连续 change，偏移均相对前一条请求更新后的源码，包括已取消请求的编辑。调用方按 revision 关联响应。每个 revision 的终止事件为 frame 或 cancelled。当前页就绪仍发 visible。启用渐进发布后，变化页可额外产生 page 事件，含 revision、page、hash、image 和 format。早发页的像素在该修订的终帧中保持一致，终帧同时给出完整页集和诊断。PNG 与 QOI 的 image 均为容器内路径，接收方应在提交后续编辑前读取所需图片。watch 在收到 frame 后才向宿主机导出变化页的 PNG。

计时样本中的 pair_ms 为目标页与下一页均发布的时间，缺早发页时取完整帧时间。trace 的时间单位为 Linux CLOCK_MONOTONIC 纳秒。可用 `/usr/bin/python3 spikes/live2/stages.py 日志路径` 从原始样本计算每个阶段的均值与占比。burst 一次输入 30 个汉字，每 80 ms 发一个请求。若某次击键的预览被取消，其延迟计至首次包括该击键的较新预览。输出同时给出实际发送跨度、独立交付的修订数和取消数。

消融使用容器内的 LEAF_LIVE2_LEVERS 环境变量，空串运行 L1 对照，l3 为段落附近的快照，l4 为渐进发布，l5 为 QOI 共享内存与范围更新。每次核验除比对页序和驱动哈希外，还独立解码已交付的文件，比对 RGB 像素的尺寸与 SHA-256。

L5 也比较同一页的两份文字显示列表，仅重画受影响的像素区域。含其他绘制操作的页仍完整绘制。四份远端变化回归样例可用 `scripts/dev sh spikes/live2/research/test` 复测。每份都检查受影响的物理页，并核验编辑和还原两种状态。

另有跨页样例 `zh-thesis/page10-cross-insert`。[断行和跨页证据](../docs/spikes/evidence/live2-cross.json)

容器内运行 `sh spikes/live2/measure A 结果目录` 分阶段测量。A 为基线和最终组合，B 为逐项关闭，C 为跨页、打字、靠近文末及 144 dpi。每阶段三轮，串行场景每轮 20 次，打字每轮 30 次按绝对时间发送。每轮独立验证编辑态和还原态。运行前检查其他容器并记录 docker stats。引擎把 QOI 暂存和已发布图片都保存在 /dev/shm；published_shm_bytes 是抽样时完整帧唯一图片的总字节数。

启用 L5 和渐进发布时，visible 可交付 format 为 ppm 的共享内存文件（P6，原始 RGB）。它在下次编辑前有效，与 frame 中同页的 QOI 使用相同的 XXH3-128 像素标识。验收独立解码两种格式并比对 SHA-256。后续 change 直接传 UTF-8 字节范围。

R0 的可行性探针编译到单独的引擎目录。下列命令在同一个开发容器内执行，观察进程只读取自己启动的 XeTeX 子进程。在其他内核上运行时，已知写入小样例会给出该环境的 soft-dirty 和独占位结果。

```sh
sh spikes/live2/research/r0/build
/usr/bin/python3 spikes/live2/research/r0/control.py
mkdir -p out/p0b/r0
/usr/bin/python3 spikes/live2/research/r0/observe.py out/p0b/r0
```

低配配置使用 `docker/compose.lowend.yaml` 叠加默认 Compose 文件，限制为 2 CPU、2 GiB 且禁止交换。Live2 默认给快照私有页预留 64 MiB，容器内 `LEAF_SNAPSHOT_BUDGET_MIB` 可调整。基准附加 `--memory` 时，分别采样打开、20 次编辑和跨页跳转的进程组 PSS；附加 `--typing-states` 时，逐字符输入公式和文字命令，逐状态与完整新编对照。编辑脚本 `page10-figure` 在临时副本生成一张 3000×2000 JPEG 并报告逐页发布时刻。

Live2 收到 XeTeX 的第一条错误行后，该修订停止发布新的 `visible` 和 `page` 事件。带诊断的 `frame` 保留本修订已发布的页，其他页沿用上个帧的图片。若此前没有可用帧，只列出已经发布的页。修订内早发页的页号和像素标识必须与该修订的终帧相同。成功修订仍逐页补齐全文。调用方可以用终帧的 `changed` 更新页面，同时呈现 `diagnostics`。另一修订到达时可以取消尚未完成的修订。

从宿主机运行 `spikes/live2/measure-final C out/live2-c` 或 `spikes/live2/measure-final D out/live2-d` 会在独立 Compose 项目中串行测量两种配置，并保存每轮的输出和负载。C 覆盖跨页、输入、大图和 144 dpi，D 对验收指标做五轮确认。大图的物理布局可用 `scripts/dev just bench live2 zh-thesis page10-figure --layout` 单独核对。在容器内运行 `spikes/live2/image-profile/build`、`/usr/bin/python3 spikes/live2/publication-boundaries.py` 可复现晚发错误的像素和字形边界检查。

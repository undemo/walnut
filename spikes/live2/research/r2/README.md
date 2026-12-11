# R2 状态差异归因

在仓库根目录运行。先完成 R1 使用的普通 Live2 构建。R2 复用 R1 的比较、PFN 校验、输入跟踪和新编验证；研究构建位于容器卷的 `/texpresso/r1`。原型驱动的日常构建不加载 R2 探针。

```sh
export COMPOSE_PROJECT_NAME=leaf-p0b
scripts/dev env LEAF_R2_BUILD=1 LEAF_R2_NEUTRAL=1 sh spikes/live2/research/r1/build
spikes/live2/research/oracle r2-fixtures zh-thesis page10 out/r2/zh-thesis-page10-old old
spikes/live2/research/oracle r2-fixtures zh-thesis page10 out/r2/zh-thesis-page10-new new
spikes/live2/research/oracle r2-fixtures zh-thesis page10 out/r2/zh-thesis-page10-real real
```

每次用单独的空输出目录。`old` 与 `new` 各自从共同回滚点重放同一个输入两次；另一项编辑只负责在两次重放之间回到该共同点。`real` 比较编辑前后。三种模式都先用不同的新引擎构建期望结果，再核对冻结页对应的整篇输出。要复测原探针，构建时省略 `LEAF_R2_NEUTRAL`，运行时用 `raw-old` 或 `raw-new`。

`bytes.csv` 记录每个符号和存储状态上不同的字节数。内存读取、ELF 和 malloc 分块解析仅在观察进程进行。每个不同字节恰计一次。旧、新两侧的布局不同会同时记录两个标签。glibc 的结构偏移按开发镜像内 ELF build ID 与调试信息匹配。字体库等外部对象的 C++ 高层类型可能无法恢复，这些内存仍按所在 malloc 分块逐字节比较。

`kernel.csv` 在产生快照的进程等待观察者时采集，包括观察套接字。冻结子进程随后关闭文件描述符。两份前端文件表、活动栅栏和读取轨迹在 XDV 页数递增时各写入容器临时目录，按原始字节比较。`matching.csv` 在每个场景的首个页边界，选取完整检查中已知相等且可读的候选页，两条真实分支分别以单线程与四线程做全量读取与比较。这项对照不代表整个进程通过了等价检查。

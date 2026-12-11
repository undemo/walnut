# R1 快照比较实验

先在本项目的开发容器里编译 Live2，再构建单独的实验引擎。下列命令从仓库根目录运行。输出目录用于保存每个边界的比较结果。

```sh
export COMPOSE_PROJECT_NAME=leaf-p0b
scripts/dev just setup
scripts/dev sh -ec 'sh spikes/live2/research/r1/build; mkdir -p out/r1'
scripts/dev /usr/bin/python3 spikes/live2/research/r1/runner.py zh-thesis page10 out/r1
spikes/live2/research/oracle controls out/r1/oracle.csv
spikes/live2/research/oracle fixtures zh-long page55-insert out/r1
```

普通容器内，父进程可以读取自己的两个冻结子进程并比较相同映射范围。逐物理页校验需要独立的 Compose override，它只在 `live2-pfn-oracle` 子命令下增加能力。CSV 中的 `oracle_misses=-1` 表示物理页号不可用。特权校验若发现任何漏页，命令会失败。控制组第一行展示不审计系统调用时能够复现的漏页，CSV 另列审计后的全地址空间结果。

每次实验依次执行新编、预热、还原和再编辑。两个被比较的分支必须从同一进程恢复。在页输出后由 XeTeX 保存寄存器并 fork，冻结子进程。父进程继续排版并在另一个 CPU 上比较已经冻结的两份状态。进程组的旧参考快照按 1.5 GB PSS 预算淘汰，结果包含淘汰数。实验模式始终继续排到文末，独立新编分别校验还原态、编辑态的每一页。

比较输出含候选页数、实际读取字节数、不可读范围、逐映射字节差异及两种开销。`compare_ms` 只计原生的远程读和字节比较。`attempt_ms` 还含观察进程读取两个映射表、构造候选集合、特权校验和组织比较范围，均在后台线程执行。文件证据记录引擎在页边界已打开的受管输入流及其实际位置，并回看两个分支各次打开、关闭、读取的位置和内容。直接由库打开的文件与内核流状态仍需单独证明。

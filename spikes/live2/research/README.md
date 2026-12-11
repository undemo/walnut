# 已搁置的截断研究

生产引擎从相邻的 `patches/` 构建。这里的脚本单独复制并改编引擎，实验产物放在 Docker 卷的 `/texpresso/r0` 或 `/texpresso/r1`。普通 setup、lint 和 test 均不构建实验引擎。

从项目根目录运行以下命令。PFN 对照只在显式运行 `research/oracle` 的临时容器中启用 SYS_ADMIN。

```sh
export COMPOSE_PROJECT_NAME=leaf-p0b
scripts/dev just setup
scripts/dev sh spikes/live2/research/test
scripts/dev env LEAF_R2_BUILD=1 LEAF_R2_NEUTRAL=1 LEAF_R3_BUILD=1 sh spikes/live2/research/r1/build
spikes/live2/research/oracle r3-fixtures zh-thesis page10 out/cutoff/thesis
```

`round1` 保留初代摘要探针与重复输入反例；`r0` 测内核页标志，`r1` 进行进程比较和系统调用审计，`r2` 归因不同字节，`r3a` 做身份和尾页验证。最后开始的固定时钟、元数据和 PFN 直接比较代码也位于 `r3a`，属未完成的实验。完整实验记录和历史版本的测量见[报告](../../../docs/spikes/p0b-live2.md)。

另一个独立实验脚本 `compiler-variants` 在 `/texpresso/variants` 下构建 o2、o3、lto、pgo、mimalloc。普通产品构建固定使用 O2 和 glibc。要复测单个实验版本，可在容器中运行 `sh spikes/live2/research/compiler-variants o3`，再用 `env LEAF_TEXPRESSO=/texpresso/variants/o3/build/texpresso just bench live2 zh-long page10`。

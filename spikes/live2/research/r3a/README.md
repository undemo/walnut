# R3a 等宽替换

从仓库根目录构建并比较一次编辑。标准实验在隔离项目内运行，PFN 只给诊断程序使用。

```sh
export COMPOSE_PROJECT_NAME=leaf-p0b
scripts/dev env LEAF_R2_BUILD=1 LEAF_R2_NEUTRAL=1 LEAF_R3_BUILD=1 sh spikes/live2/research/r1/build
spikes/live2/research/oracle r3-fixtures zh-thesis page10 out/r3/thesis
```

旧、新排版进程在同一个 noinline 同步函数报告 SP 和保存的寄存器。在诊断子进程创建前，观察者还核对实际生产进程的私有可写内存。旧块临时存放在容器内，SHA-256 只用于索引，取用时仍比较全部字节。生产进程和冻结子进程分别校验自己的 pthread.tid。允许的差异局限于已识别的槽位。同时检查协议端点、空队列、追加日志和其他文件描述符。相同整数不参与身份判定。

旧分支的后续读取按每次打开分别保留。新分支在完成同一页时核对输入位置、文件表、fence、trace 和会被读取的可变文件。每个影子边界都比较旧尾页与新分支实际排到文末得到的 RGB。两个编辑状态再分别用同一个研究版可执行文件独立新编。用于全文比较与证据归因的时间列包含不同工作量。

`readers.py` 接受 Debian 源码树、引擎二进制、证据目录三个参数。源码包须与容器的 libc6 版本对应。它生成读者位置与实际 ELF 导入表。`runtime.py` 接受证据目录，分别检查动态绑定和使用 XeTeX 时钟的四页对照。旧版的“寻找相同整数”实验数据保存在报告的历史小节。

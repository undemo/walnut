# 技术验证归档

本目录收录预览引擎的实验报告、原始数据和证据。规格本身见 `docs/spec/`。

| 实验 | 状态 | 报告 | 结论 |
|---|---|---|---|
| P0 预览引擎选型 | 完成 | [p0-preview.md](p0-preview.md) | 20 页中文稿改第 10 页：FullBuild 约 1.3s；Live 当前页约 41ms、整篇约 344ms。整篇超过 300ms 门槛，但 Live 可以先出当前页 |
| P0b Live 深度改造 | 完成 | 方案 [p0b-plan.md](p0b-plan.md)，报告 [p0b-live2.md](p0b-live2.md) | 常规 72 dpi 当前页 11.5 ms、跨页双页 28.9 ms、打字 p95 20.0 ms。错误修订保留已发布页，全文继续后台重排 |
| 收敛截断研究（P0b 第二轮） | 已搁置 | p0b-live2.md 的“截断研究（已搁置）”一节，代码在 `spikes/live2/research/` | 截断已证明可行（3510 个尾页像素零错误），但需要确定性时钟、物理页号比较（产品要自带 Linux VM），插入类编辑不收敛。整篇速度用户感受不到，暂不投入 |

## 已定的决定

- P2 用 Live2 出当前页，FullBuild 在后台收敛交叉引用，并在出错时兜底。
- 考核以“当前页更新”和“跨页时下一页跟上”为主，整篇更新只作为后台指标。

## 原始数据

- P0：`samples.csv`、`verify.csv`、`cold.csv`、`layout.json`、`visible-runs.csv`、`visible-samples.csv`
- P0b：`evidence/` 下以 `live2-` 开头的文件

## 复现

所有实验都在 Docker 开发容器里运行，入口和命令见 [spikes/README.md](../../spikes/README.md)。P0b 使用独立的 Compose 项目：`COMPOSE_PROJECT_NAME=leaf-p0b scripts/dev …`。

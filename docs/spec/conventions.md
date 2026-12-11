# 代码规范

目标是让任何一个模块都能被单独读懂：名字说明意图，函数只做一件事，副作用集中在边缘。

## 通用

- 一个文件一个主题。文件超过 300 行、函数超过 40 行时，先考虑拆分。
- 命名使用术语表（README.md）中的词，同一概念只有一个名字。不用缩写，公认的除外（`id`、`url`、`rpc`）。
- 注释解释“为什么”，不复述“做了什么”。公开接口写文档注释。
- 不留注释掉的代码，不留没有对应 issue 的 `TODO`。
- 没有被当前阶段需要的抽象不写（YAGNI）。新增抽象时，至少要有两个使用方。

## 开发环境

- 所有构建、测试、基准都在 Docker 开发容器中运行（Linux arm64）。宿主机只需要 Docker，不安装 Rust、TeX 等工具链。
- 宿主机入口是 `scripts/dev <命令>`，例如 `scripts/dev just test`。它启动或复用开发容器，项目目录挂载到容器内 `/workspace`。
- 编译产物（`target/`、`node_modules/`、TeX 缓存）放在 Docker 命名卷中，不放在挂载目录里，避免 macOS 挂载的 IO 开销影响构建和基准。
- 容器镜像固定基础镜像和工具版本，任何人从干净环境执行 `scripts/dev just setup` 都能得到相同环境。
- 后续桌面打包（R 阶段）需要在 macOS 原生构建，届时再补充宿主机工具链说明。

## TypeScript

### 工具链

- Node 24 LTS，pnpm workspace，ESM。
- `tsconfig` 开启 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`verbatimModuleSyntax`。
- 格式化和 lint 用 Biome，CI 中零警告。
- 测试用 Vitest，测试文件与源文件同目录：`anchor.ts` 对应 `anchor.test.ts`。

### 风格

- 只用具名导出，不用默认导出。每个包只通过 `src/index.ts` 对外暴露。
- 禁止 `any`；外部输入先用 zod 解析，得到确定类型后再往里传。
- 用可辨识联合表达状态，用 `switch` 加穷尽检查处理：

  ```ts
  switch (event.type) {
    case 'text': …
    case 'tool-start': …
    case 'patch': …
    default: assertNever(event);
  }
  ```

- 标识符类型用品牌类型（`BlockId`、`FilePath`），防止不同 ID 混用。
- 优先使用纯函数和不可变数据。类只用于确实持有状态和生命周期的对象（`Workspace`、`AgentSession`）。
- 依赖通过构造参数注入，不在模块顶层创建单例：

  ```ts
  export class PreviewService {
    constructor(
      private readonly engine: NativePreviewEngine,
      private readonly workspace: WorkspacePort,
      private readonly log: Logger,
    ) {}
  }
  ```

- 异步操作都接受 `AbortSignal`，最新优先的任务用它取消旧调用。

### 服务端分层

```
packages/server/src/
├── main.ts          入口：解析参数、组装依赖、启动监听
├── transport/       JSON-RPC 与 HTTP 的编解码、令牌校验、入参校验。不含业务逻辑
├── handlers/        每个协议命名空间一个文件，把方法转成 service 调用。不含业务逻辑
├── workspace/       Workspace 实现：文档状态、写入路径、事件
└── services/        preview、sync、history、assets：编排 native 调用和工作区事件
```

handler 应该很薄，通常一行转发：

```ts
export const docHandlers = {
  'doc.open': ({ path }, { workspace }) => workspace.open(path),
  'doc.push': (params, { workspace }) => workspace.push(params),
} satisfies Handlers<'doc'>;
```

### 前端

- React 函数组件，状态用 zustand。store 是服务端状态的镜像，由协议通知驱动更新。
- 组件不包含业务规则：不计算翻译时机、不换算坐标到行号、不决定快照。这些都在服务端。
- 组件只通过 `rpc.call` 和 `rpc.on` 与后端交互，不直接拼 URL（页面图片地址由协议客户端提供的函数生成）。
- 验证期样式用纯 CSS，不引入组件库，方便之后整体重构。

## Rust

### 工具链

- stable 工具链，edition 2024。
- `cargo fmt`；`cargo clippy -- -D warnings`，启用 `clippy::pedantic` 并按需在 crate 根部显式放行个别规则。
- 测试用内置测试框架，快照测试用 `insta`，基准用 `criterion`。

### 风格

- 库 crate 用 `thiserror` 定义各自的错误枚举，不使用 `anyhow`；`anyhow` 只用于 `leaf-bench` 这类二进制。
- 生产代码不使用 `unwrap`、`expect`、`panic!`，测试代码除外。确实不可能失败的地方用 `expect("原因")` 并在评审中说明。
- 不使用 `unsafe`，FFI 封装（MuPDF、TeXpresso）除外；`unsafe` 块必须写 `// SAFETY:` 注释，并集中在各 crate 的 `ffi` 模块里。
- 公开类型尽量小：字段私有，通过构造函数保证不变量。
- 纯逻辑（分块协调、锚点匹配、SyncTeX 查询）与 IO 分开：纯逻辑函数接收数据、返回数据，便于测试。

### napi 绑定层

- `leaf-node` 只做三件事：类型转换（含 UTF-16 与 UTF-8 偏移转换）、把阻塞调用放到线程池、把 Rust 错误转成带 `code` 的 JS 错误。
- 不在 `leaf-node` 里写业务逻辑。新功能先在对应 crate 中实现并测试，再在绑定层暴露。

## 错误处理

- 错误分两类：**领域错误**（预期内，如版本冲突、锚点丢失、路径越界）和**故障**（预期外，如引擎崩溃）。
- 领域错误带稳定的 `code`，一路传到前端，前端据此显示提示。
- 故障记录完整日志和 `traceId`，前端显示通用提示和 `traceId`。
- 不吞错误。捕获后要么处理，要么带上下文重新抛出。

## 测试

| 层 | 方式 |
|---|---|
| 纯逻辑（Rust 与 TS） | 单元测试；分块、锚点、占位符保护用快照测试 |
| native 绑定 | 集成测试：从 Node 调用，跑 `fixtures/` 中的论文 |
| 服务端 | 启动真实 `leaf-server`，用协议客户端脚本驱动 |
| 翻译与 agent | 模型调用通过 pi-ai 的接口注入假实现，测流程；真实模型的效果靠人工验收 |
| 性能 | `leaf-bench` 回放固定编辑脚本，CI 记录结果，回退超过 20% 时失败 |

每个阶段的“完成定义”在 phases.md 中列出，至少包括：该阶段新增代码有测试、lint 零警告、人工验收清单全部通过。

## 提交

- Conventional Commits：`feat(preview): …`、`fix(blocks): …`、`docs(spec): …`。作用域使用包名或 crate 名去掉前缀。
- 一个提交只做一件事；协议变更与实现可以同一提交，但协议变更必须同时更新 phases.md 中的协议清单。

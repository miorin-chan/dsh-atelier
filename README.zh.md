# @miorin/dsh-atelier

让一个 DSH 插件在工作区全局页和会话右栏使用同一份正文。
共同行为与验收场景见[产品设计](DESIGN.md)，英文说明见 [README.md](README.md)。

## 本地开发

使用 Node.js 22.18 或更新版本，先构建相邻的 `dsh-client-micro-ui`，确保提供 `lazy-panel`、
`workspace-display`、`workspace-order` 与 `workspace-recency` 入口。
在本包运行 `pnpm install --frozen-lockfile` 和 `pnpm run check`。
消费插件以开发依赖链接本目录，构建时把代码内联到客户端，React 和 JSX 运行时仍由宿主提供。
修改本包后重新构建消费插件。

## 插件接入

客户端 `apply` 注入 `slots` 与 `locale`，调用 `registerAtelier(ctx, options)`。
按照[接口定义](src/types.ts)指定面板和页签标识、存储前缀、图标、文案与快捷键。
保留已有标识和用户键位。将分块加载函数传入 `load`，在 `install` 中安装词条和样式并返回清理函数。
`renderBody` 根据 `kind` 将同一组件装入两个入口。仅会话分支使用页签信息和会话钩子。
宿主端按请求中的标识重新解析目录、校验权限。

设置开关绑定返回值中的 `preference`，工作区菜单调用 `openWorkspace(id)`。
把 `viewJump` 接到正文标题，用 `handoff` 交接阅读位置，`onRemove` 清理工作区状态。
`createReadingStore(prefix, parse)` 适合可序列化的阅读状态，`parse` 负责校验会话存储中的值。

从 `@miorin/dsh-atelier/cache` 引入 `createSnapshotCache` 管理单一列表，
或将 `createWorkspaceStore` 注入管理多种资源的面板。
每次启用创建一份实例，在插件停用时释放。
使用宿主确认的规范目录及有效数据范围作缓存键，不同资源使用不同的请求键。
按 `refresh.revision` 消费刷新信号，手动操作调用 `requestRefresh`，写入后让受影响的数据失效。

接线示例
见[版本工作台](../../plugins/dsh-repo-atelier/src/client/index.tsx)和[上下文记录](../../plugins/dsh-file-based-context-continuation/src/client/index.tsx)。

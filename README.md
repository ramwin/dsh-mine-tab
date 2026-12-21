# dsh-mine-tab

DeepSeek Harness 的**「我的」视图**插件：在会话顶部「对话」「轨迹」等标签的右侧加一个「我的」标签，里面只显示**你自己的输入和选择**，不显示 AI 输出。轮次滚了几十轮以后，打开它就能顺着时间线快速回忆起这个会话到底在做什么。

## 显示什么

按事件发生时间（新的在下面）列成一条时间线，每条带类型徽标和本地时间（`MM-DD HH:mm`，跨年显示年份）：

| 徽标 | 内容 | 来源事件 |
| --- | --- | --- |
| 我 | 你直接发送的消息正文；图片显示「图片 ×N」，附件列出文件名 | `user/message`（`source.kind = user`） |
| 选择 | `ask_user_question` 的问题与你的选择/自定义回答/「已跳过」 | `tool/call` + `tool/result`、PTC 子调用、迟到的回复消息 |
| 审批 | 工具审批结果「已允许 / 已拒绝（+原因）」 | `approval/asked` + `approval/decided`（只显示 `allowed-once` 与 `rejected`） |
| 命令 | 你输入的斜杠命令：`/name args` | `command/run` |
| 卡片 | 动作卡片的标题（能取到提案时）与本地化的决定阶段、简单字段 | `plugin:action-cards/decision` |

行为细节：

- AI 消息、思考、工具输出、系统注入上下文（AGENTS.md、时间上下文等）一律不显示。
- **滚动位置**：首次打开跟随最新一条；切到别的标签再切回来会记住上次的阅读位置；「加载更早」把旧条目插到顶部时会保持当前阅读位置；停在底部时新输入自动跟随，往上翻看旧记录时不会被新条目打断。
- 会话历史还在加载时显示「载入历史…」，打开失败时显示同 Chat 口径的错误信息，不会误显示为空会话。
- 较早的历史还没载入时，顶部有「加载更早的记录」按钮；加载中/加载失败/重试状态直接跟随会话的 `loadingOlder` 与 `historyLoadStatus`。
- 较长的输入先按七行折叠；是否出现「展开全部」按钮按实际渲染是否溢出判断（窄列自动换行也算），并用 `aria-controls` 关联被控文本。
- 空白会话显示空状态提示，说明这里只会出现你的输入与选择。
- 列表根是 `role="region"` + `tabIndex=0` 的可聚焦区域，聚焦后可用键盘翻看长列表。

## 安装

本地目录直接安装到当前 profile：

```sh
dsh plugin --profile web add /absolute/path/to/dsh-mine-tab
```

或在 Web GUI 的 **Plugins → Add plugin** 里选择该目录。安装后刷新页面加载浏览器半边。

## 实现

- `lib/client.js`：浏览器半边。通过标准的 Conversation Definition / view target 机制从已载入的会话事件窗口派生数据（不新增会话事件、不发 RPC）：
  - 5 个 Definition 匹配上述用户动作事件，产出 `mine` 视图的节点；
  - `MineSnapshotBuilder` 按锚点序号排序并发布不可变条目列表；
  - `mineTab` 会话级 source（`useMineTab` hook）把快照交给 React 视图；
  - 向 `conversation.view` 注册 id 为 `mine`、`order` 为 20 的视图（Chat 是 0，轨迹是 10，因此在它们右侧）。
- `lib/index.js`：宿主半边留空，仅作为 bundle 插件行的锚点。
- 样式只用宿主主题变量（`--dsw-alias-*`、`--dsh-content-font-*`、`--dsh-chat-content-width`、`--dsh-composer-side-clearance` 等），跟随宿主内容列宽、用户字号设置和亮/暗主题切换；样式标签由 `ctx.effect` 管理，插件卸载时清理。

## 限制

- 只读取当前会话**已载入**的事件窗口。更早的输入需要先点「加载更早的记录」，一次加载一页（宿主按最多 500 条消息 / 至少 2 轮对齐），工具调用密集的长会话可能要连点多次。
- 没有读取尚未提交成功的草稿或已取消、从未进入会话记录的排队消息。
- 问题上下文（`ask_user_question` 的调用）在已载入窗口之外时，不会仅凭答案 JSON 猜测成一条选择，避免把其他工具的 JSON 输出误当成你的选择。
- 审批只显示用户做出的允许/拒绝决定；`unavailable`、`cancelled` 不算用户选择，不显示。宿主审批审计事件本身只记工具名与可选原因，没有参数摘要，所以连续多次审批可能显示为多条相同的「已允许：bash」。
- 动作卡片的字段 key 由各 kind 自定义，不做翻译，只在「字段：」行里列出最多 4 个简单标量值；未知阶段显示为「已记录决定」（原值在悬停提示里）。
- `model/selection`、权限预设切换等会话设置变更不在这里显示，它们不是会话主题的一部分。
- 窄屏（例如手机宽度）下宿主的标签宽度预算可能把「我的」折进「…」更多菜单；这是宿主标签行 `limit = floor((rowWidth - 48) / 120)` 的既有策略，插件不改变标签顺序。

## 开发与测试

```sh
node --test test/*.test.js
```

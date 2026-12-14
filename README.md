# dsh-received-ack

让 DSH 轻松收到你的反馈：在每条 AI 回复上一键确认「已收到」，并用点赞 / 点踩告诉模型你的评价。

A feedback plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): mark a reply as received with one click, and rate it with like / dislike — the model is told what you read and how you rated it.

## 它做什么

每条已完成的 AI 回复的操作栏上，多出两个工具：

### Get：告诉模型你已读到

- 点 **Get**：标记为已收到，按钮变为 `Get √`。
- 长按 **Get √**：取消。
- 不唤醒模型，也不在对话记录里留下任何内容。

### 赞 / 踩：五种评价

| 状态 | 怎么操作 |
|---|---|
| 赞 | 在无评价时点大拇指朝上 |
| 踩 | 在无评价时点大拇指朝下 |
| 强赞 | 在「赞」状态下长按大拇指朝上 |
| 强踩 | 在「踩」状态下长按大拇指朝下 |
| 超级赞 | 在「赞」状态下 1.5 秒内连点到第 10 次 |

- 已点赞时，间隔超过 1.5 秒再点一次即取消。
- 五种状态互斥，一条回复只能处于其中一种。
- 未评价时图标是空心的，评价后变为实心并带动效。

### 模型收到什么

模型**不会**被立即唤醒。它在你下一次发消息时，一次性收到待送达的通知：

- 收到：`[收到] 用户已确认收到以下回复：1.「…」`
- 普通评价：`[评价] 用户对以下回复给出了评价：1.「…」【点赞】…`
- 强评价：`[评价·重要] …【强烈点赞】…`
- 超级赞：`[评价·最高] …【超级赞】…`

每条通知会附上对应回复开头的摘要，让模型知道你指的是哪一条。

### 两个彩蛋

- **连击变大**：点赞后快速连点，大拇指逐次变大，到第 10 次触发超级赞。
- **来回切换**：在同一条回复上赞踩来回切换满 6 次，按钮会暂时锁定 3 秒，并飘出一个生气表情。

## 安装

### DSH Desktop（推荐）

在应用的 **插件市场**（dshmarket）中搜索 `dsh-received-ack` 并安装。桌面版的 profile 由应用管理；使用下面的命令可能会安装到另一个 profile，因此不建议用命令行给 Desktop 安装。

### 普通 `dsh web` 或自定义 profile

```sh
dsh plugin --profile <实际使用的 profile 名> add dsh-received-ack
```

例如，普通 Web profile 通常是：

```sh
dsh plugin --profile web add dsh-received-ack
```

请把 `<实际使用的 profile 名>` 换成正在运行的 DSH 使用的 profile。命令会把包添加到该 profile 的依赖中；安装后按宿主提示刷新或重启。

## 兼容性

- `dsh-received-ack@0.2.5` 声明兼容所有高于 DSH `0.2.2-rc.5` 的版本，不设上限，包括 `0.2.3-alpha.4` 和 `0.3.0-rc.1`。旧版插件 `0.2.3` 在 Alpha 上不能加载；请在插件管理器更新到 `0.2.5`，或在对应 Web profile 中显式安装 `dsh-received-ack@0.2.5`。
- DSH 会把预发布版本纳入 `engines.dsh` 检查；为通过 npm 的 peer 依赖解析，当前 peer 范围也显式覆盖 `0.2.3` 和 `0.3.0` 预发布线。以后若要用其他新预发布线安装，可能需要再补充对应范围；正式版没有上限。
- 「收到」和评价记录的存储位置、格式不变，不需要迁移。
- 依赖官方的 `@deepseek-ai/dsh-*` 包，均以 `peerDependencies` 声明。

## 数据保存在哪里

所有记录保存在 DSH 数据目录下的插件自有文件里：

```
<DSH 数据目录>/data/dsh-received-ack/acknowledgements.jsonl
```

重启或恢复会话后仍然有效。删除该文件即可清空全部记录。

## 已知限制

- 只对已完整生成的回复显示按钮；被中断的回复没有。
- 只在主对话里通知模型，子 agent 的回复不会单独通知。
- 本插件会遮蔽官方自带的点赞点踩按钮，同一行只显示一对。
- 同一浏览器的不同标签页之间不会实时同步按钮状态，重新打开会话后以保存的记录为准。

## License

MIT

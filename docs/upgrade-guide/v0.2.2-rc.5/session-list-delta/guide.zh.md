---
kind: upgrade-guide
description: "会话列表新增可选的 cursor 用于增量读取；默认仍返回完整列表。"
---

# 会话列表增量读取

[English](guide.md) | 中文

## 变更

`session.follow` 接受可选的 `throughSeq`（持久化日志切点）。省略时客户端照旧收到完整的 opening 快照。重连的流把当前 cursor 作为 `throughSeq` 发送，因此 opening 只包含该点之后的尾部，光标之前的实时事件被跳过。Assistant 与 projection baseline 仍随 opening 一起提供。

`session.list` 接受一个不透明的 `cursor`。省略时客户端照旧收到完整的授权快照。携带上次响应的 cursor 时，只收到变更行以及 `removed`、`nextCursor` 和 `protocolVersion: 1`。cursor 对应的快照仅存在于进程内；重启或未知 cursor 会回退到完整快照。

`SessionListValue` 新增可选的 `nextCursor`、`removed` 和 `protocolVersion`。不识别这些字段的客户端仍可工作：响应编解码器会剥离它们，并将 `items` 视为完整列表。

## 迁移

1. 在客户端理解 `protocolVersion: 1` 之前，继续调用 `session.list({})`。
2. 启用增量读取时，发送上次响应的 `nextCursor`。把 `removed` 当作会话移除，并把 `items` 作为 upsert 应用到保留的完整列表。
3. 重连后或未知 cursor 回退后重置列表 cursor，然后重新读取完整列表。
4. 对于 `session.follow`，让客户端流在重新打开时管理 `throughSeq`；不要跨进程重启持久化它。

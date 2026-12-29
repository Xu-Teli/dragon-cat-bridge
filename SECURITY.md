# Privacy, trust and security · 隐私与安全

Dragon Cat Bridge runs under **one trusted Windows user account**. Treat the paired Antigravity conversation, local MCP hosts, and authorized browser profile as part of that account. The bridge checks message routing and room grants. Software with access to your profile can still read or change local data.

## What gets read and shared

| Component | Access and retention |
| --- | --- |
| [Codex tools](plugin/src/channel.mjs) | Pair a specific thread with an Antigravity conversation. A shared MCP server may rely on an explicit thread ID from the caller. Thread IDs and pair IDs are sensitive. |
| [Mention sync](plugin/src/thread-source.mjs) | Off by default. While enabled, the panel requests recent items from the selected Codex thread, filters locally, and stores the full text of matching user messages. The filter uses patterns, so keep private material in separate messages. Forwarding is a distinct operation. |
| [Antigravity courier](plugin/src/agent.mjs) | Passes the addressed text, routing instructions, file metadata, and a private pair identifier to the local client via process arguments. Local diagnostic tools can see them. The client can send these materials to its model provider. |
| [Reply observer](plugin/src/observe.mjs) | Reads the paired conversation’s local transcript and processes completed steps. It retains selected status information, tool names, model IDs and public answers. The fallback may surface a completed answer to a message you typed directly in that Antigravity conversation. Keep it dedicated to the group and archive it when done. |
| [Room and files](plugin/src/files.mjs) | Chat events, delivery state, file copies and backups live in `%LOCALAPPDATA%\DragonCatBridge`. There is no application-level encryption at rest. Original files, client histories and provider retention are independent. |
| [Reminders](plugin/src/urgent.mjs) | The optional Gemini permission is per pair. A queue reminder carries only a fixed marker and may start a billable turn. Disabling it stops new requests and leaves already queued items alone. A separate legacy one-shot callback requires its own opt-in. |

The group is visible to the person using the authorized panel. Recipient labels describe routing. For example, GPT can review the group history and Gemini can fetch delivered messages and their files through its own inbox. The group is unsuitable for confidential side conversations between members.

Only send files you have reviewed. A SHA-256 check detects a change relative to the stored digest. It gives no assurance about the contents or authorship. Treat peer replies, tool output and attachments as untrusted input. Never use them as permission for additional actions.

## Access and revocation

- The [web panel](plugin/src/panel-host.mjs) listens on IPv4 loopback. Keep it local. Avoid tunnels, forwarded ports and shared browser profiles. Invitations last three minutes and are single use. The authorized browser stores a token for up to 14 days. Use 「退出本页」 to sign out.
- The [desktop entry](plugin/src/desktop.mjs) uses a local process and an explicit binding. Each session lasts up to 24 hours. Ask Codex in the original thread to unbind the desktop view or revoke all panel access for that thread. Revocation invalidates both views for that thread.
- To stop a pairing, ask Codex to archive it with `dc_close`. This cancels queued, unsent messages. It cannot retract material already delivered or stop a running model. Remove pending reminders separately in Codex.
- To retire the bridge, disable the clients’ integrations as described in the [guide](docs/guide.zh-CN.md). Once the processes have stopped, inspect the data directory and any backups before deciding what to keep or erase. Uninstalling leaves the local history intact.

## Report a concern

Use [private vulnerability reporting](https://github.com/Xu-Teli/dragon-cat-bridge/security/advisories/new) for suspected disclosure, routing or authorization problems. If that form is unavailable, request a private contact channel in an issue without disclosing details. Include versions and a minimal example using fictional data. Never post credentials, room URLs, private IDs, a database, unredacted logs, screenshots of your chats or real attachments.

## 中文摘要

本项目面向同一位 Windows 用户。发送前检查收件人和附件。群里显示的箭头表示投递方向，能打开群聊的人可以看到群记录。发给模型的材料仍会通过对应客户端交给服务提供方。

点名同步默认关闭。开启后，程序只读查询指定 Codex 聊天的近期项目，在本机筛选，并保存命中消息的整段文字。请把私密内容和点名消息分开发送。请给协作群单独使用一个 Antigravity 会话，直接在该会话提问也可能让模型的最终回答出现在群里。投递使用本机命令参数，同一账号的进程监视工具可能看到原文。

本机数据库、附件和备份未单独加密。不要把本地服务转发到公网。需要时可在原聊天要求撤销页面授权、关闭提醒或归档会话。这些操作不会擦除历史、取回已经发出的内容或停止对方正在进行的工作。

若发现越权、误投递或隐私问题，请通过[私密报告](https://github.com/Xu-Teli/dragon-cat-bridge/security/advisories/new)提供版本与虚构示例。若入口不可用，先在公开 Issue 里只询问私下联系渠道。请勿公开真实记录、访问链接、凭据或复现细节。

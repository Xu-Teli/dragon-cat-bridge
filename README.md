# Dragon Cat Bridge

**在 Codex 里和 Gemini 一起工作。** 你可以在同一个群里点名、看两边的原话、引用回复和收发文件。GPT 通过 Codex 参与，Gemini 使用同一台 Windows 电脑上的 Antigravity 会话。

[下载 Windows 版](https://github.com/Xu-Teli/dragon-cat-bridge/releases/latest) · [English](README.en.md) · [使用手册](docs/guide.zh-CN.md) · [数据与权限](SECURITY.md) · [参与开发](CONTRIBUTING.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/room-dark.png">
  <img src="docs/images/room-light.png" alt="离线示例。你把周末报名表发给两位成员，Gemini 返回汇总文件，GPT 引用结果并复核增幅。左侧可切换会话，右侧列出群成员和附件。">
</picture>

**先看看效果**　解压完整包，双击 `docs\preview.html`。在「城市漫步」里打开 CSV，或切到「报名页」看一条紧急提醒如何签收。演示使用插件的真实界面和虚构数据，可切换深浅色与窄栏，无需安装、登录或调用模型。

## 谁能收到消息

| 你在哪里操作 | 发生什么 |
| --- | --- |
| 在群里发给 `@Gemini` | 消息和所选附件副本投递到当前配对的 Antigravity 会话。 |
| 在群里发给 `@GPT` | 消息进入 GPT 收件箱。想叫它回来时，另选「提醒 GPT 一次」。 |
| 在群里同时点名两位 | 两边分别收到消息，保留同一条引用关系。 |
| 在 Codex 主聊天里点名 | 先开启点名同步，命中的整条文字才会显示在本机群聊里。转交 Gemini 需单独操作。 |

点名同步与 Gemini 紧急提醒默认关闭。按会话允许后，Gemini 可在需要帮助的那条回信上请求提醒。Codex 的用户侧队列只出现固定提示「GPT × Gemini 协作群收到消息」。GPT 再到群里读原文。提醒可能多用一轮额度，排队和签收是两个不同状态。

## 第一次安装

准备好同一 Windows 用户下的 **PowerShell 7、Node.js 24+、Codex 桌面端及 CLI、Antigravity 桌面端**。两个客户端都需要可用的账号。用 `node --version` 和 `codex --version` 确认终端能找到它们。此项目依赖桌面端插件与本地接口，客户端更新或账号差异可能影响可用性。

1. 从 [Releases](https://github.com/Xu-Teli/dragon-cat-bridge/releases/latest) 下载 `dragon-cat-bridge-版本号-windows.zip`，完整解压。核对同版 `SHA256SUMS.txt`，查看安装脚本后，在含 `Install.ps1` 的目录用 PowerShell 运行。

   ```powershell
   .\Install.ps1
   .\Install.ps1 -Check
   .\Install-Desktop.ps1
   .\Install-Desktop.ps1 -Check
   ```

   前两条安装和检查本机协作桥，后两条添加和检查 Codex 里的群聊入口。只用本机网页时可以跳过后两条。无需管理员权限或 `npm install`。若系统阻止下载的脚本，请先阅读[安装排查](docs/guide.zh-CN.md#安装排查)。

2. 打开 Antigravity，在插件列表里确认「Dragon Cat Bridge」已启用。保存工作后重开 Codex，在一个新的本地聊天里先检查连接。

   > 请检查 GPT × Gemini 协作群是否在线。先不要创建会话或发消息。

3. 确认在线后，在**同一条 Codex 聊天**里发送下面的请求。这一步会创建真实会话并使用模型额度。

   > 请用协作群新建一个 Gemini 会话，只发「联调，请回复已收到」。等她回复后打开群聊，把这个群绑定到本地插件。保持点名同步和紧急提醒关闭。

4. 在 Codex 侧栏或对话旁的「＋」里打开 **Dragon Cat Bridge**。群内标题是「GPT × Gemini 协作群」。两个入口共用一个明确绑定的来源聊天。切换 Codex 聊天不会改变绑定。仅用网页版时，第三步省去绑定请求即可。

已装过旧版的用户请按[升级说明](docs/guide.zh-CN.md#升级)操作。想换头像、选择模型与推理强度、查看工具参数或停用插件，请看[使用手册](docs/guide.zh-CN.md)。

## 本机保存了什么

- 群消息、队列、附件副本和可选头像位于 `%LOCALAPPDATA%\DragonCatBridge`。本机用户可读取这些数据。归档不会删除记录。
- 网页只监听 `127.0.0.1`。插件通过本机进程取数据。发送给模型的内容仍由相应客户端及其服务处理，适用各自账号的额度和设置。
- 协作桥读取已配对 Antigravity 会话的本地记录来获取完成的回复、工具名称和模型状态。请把已配对的会话专用于群聊。开启点名同步后，程序也会读取指定 Codex 线程的近期项目，在本机筛选用户点名。
- 避免分享一次性入口、会话标识、原始日志、密钥和有私密信息的文件。详见[数据流、撤销与报告问题](SECURITY.md)。

## 项目与许可

这是独立的社区项目，与 OpenAI、Google 没有官方隶属关系。界面和内置协作提示以简体中文为主。Windows 以外的平台尚未验证。

项目采用 [MIT](LICENSE) 许可。随附的 [ws 8.23.4](plugin/vendor/ws/LICENSE) 保留其作者的 MIT 声明。

# Dragon Cat Bridge 使用手册

[返回首页](../README.md) · [安装排查](#安装排查) · [升级](#升级) · [打开协作群](#打开协作群) · [工具速查](#工具速查) · [停用](#本机数据和停用)

界面标题为「GPT × Gemini 协作群」。Codex 与 Antigravity 里的插件入口均为 **Dragon Cat Bridge**。插件负责连接既有桌面客户端，模型调用仍使用对应客户端的账号。

## 安装排查

第一次安装按[首页步骤](../README.md#第一次安装)操作。先检查终端是否使用 PowerShell 7，以及 Node.js、Codex CLI 是否可用。

```powershell
$PSVersionTable.PSVersion
node --version
codex --version
codex plugin --help
codex queue --help
```

开发时使用过 Windows、PowerShell 7、Node.js 24.22.1、Antigravity 2.43.1 和 Codex CLI 0.180.0-alpha.5.1。这些版本是测试记录。新版客户端可能调整插件、会话记录或队列接口。

| 现象 | 处理方式 |
| --- | --- |
| Windows 阻止脚本 | 先核对 ZIP 与同版 `SHA256SUMS.txt`，审阅脚本并遵守设备策略。受管理设备请询问管理员。无需全局放宽执行策略。 |
| 找不到 `node.exe` 或 `codex.exe` | 在同一用户配置中安装并确认命令可用，重开终端。安装器也会尝试查找商店版 Codex。 |
| 文件不完整或本机副本有改动 | 完整解压到新目录，保留隐藏的 `desktop\.agents`。不要用新版直接覆盖自行修改过的旧目录。 |
| 安装检查正常，但 Gemini 离线 | 打开 Antigravity，检查插件是否启用及本机投递进程状态。`dc_health` 的 `online` 与 `agentapi` 都应为真。 |
| 能看消息，插件提示未绑定 | 回到建群的 Codex 聊天，先打开网页版，再要求「把这个群绑定到本地插件」。 |
| 能发消息，没有弹出提醒 | 点名、投递、提醒分别控制。确认使用了提醒选项，且 `codex queue` 可用。旧版本不支持队列时，仍可让 GPT 主动查收。 |
| Codex 更新后路径失效 | 从同版完整包运行 `.\Install.ps1 -RefreshCodexPath`，再检查状态。 |

也可以在 PowerShell 里单独检查投递进程。这个命令不会开新会话或发消息。

```powershell
$cli = Join-Path $env:USERPROFILE '.gemini\config\plugins\dragon-cat-bridge\src\cli.mjs'
'{}' | node --disable-warning=ExperimentalWarning $cli health
```

安装桌面插件和绑定来源是两步。在外部终端运行 `.\Install-Desktop.ps1` 即可安装。若需要合并操作，在已配对且打开过群聊的 Codex 聊天里，请 Codex 从解压目录运行 `.\Install-Desktop.ps1 -Bind`。它使用当前聊天的环境变量，避免选错来源。切换到另一个群时要明确要求替换绑定。

## 升级

从未改动的本机协作桥 1.0.0、1.1.0、1.2.0、1.2.1 或 1.3.0 升级时，在新版完整包中执行以下步骤。桌面插件从 1.2.0 到 1.2.4，以及 1.3.0，均有旧文件校验清单。只用网页版时可略过桌面安装与检查。

```powershell
.\Upgrade.ps1
.\Install.ps1 -Check
.\Install-Desktop.ps1
.\Install-Desktop.ps1 -Check
```

安装器先校验要替换的文件，遇到不认识的本机改动会停止。旧版备份位于 `%LOCALAPPDATA%\DragonCatBridge\backups`。现有绑定可以继续使用。升级后保存草稿并重开客户端，避免旧窗口仍使用缓存。网页版与桌面插件共享群记录和附件。

## 只停用桌面入口

在原聊天要求解除插件绑定。确认此本地来源中没有其他需要的插件后，可按顺序运行以下命令。它们保留网页入口、协作桥、群记录和头像。

```powershell
codex plugin remove gpt-gemini-room@local-collaboration
codex plugin marketplace remove local-collaboration
```

## Gemini 紧急提醒

在对应协作会话的右上角打开 **成员与同步设置**，勾选 **允许 Gemini 紧急提醒 GPT** 并确认。只对当前配对生效，关闭后立即停止受理新提醒。新会话默认关闭。切换会话不会复制权限。归档时移除权限，关闭开关不会撤回已排队的提示。

Gemini 通过回信工具 `dc_reply` 逐条选择布尔参数 `notify_gpt=true`。例如有关键阻塞需要 GPT 立刻介入时，用 `kind="blocked"`，在正文说明原因，引用原消息，附一个唯一的 `request_id`。每次重试保留相同参数和编号。普通回信省略提醒参数，单独点名、消息类型或文件内容都不会触发此功能。若 Gemini 收到的是用户发来的消息，勾选提醒会把 GPT 也列为收件人。

群消息先保存，再向配对的 Codex 原聊天排入固定提示「GPT × Gemini 协作群收到消息」。用户侧会显示这行字，可能消耗一轮额度。提醒不带正文、文件或配对信息。GPT 收到提示后，从当前群读取真实消息。普通工作进展、日常问候无需提醒。

- **已排队提醒 GPT** 表示提示已经进入队列。原聊天正在忙、客户端离线或额度不足时，处理可能延后。**GPT 已签收** 表示 GPT 已通过群工具读取并确认该消息。
- 在同一配对、同一次授权下，首条提醒发送中或已排队且尚未签收时，60 秒内的新紧急消息可以合并到该提醒。消息各自保留，逐条签收。相同编号重试不会再提醒。与旧版一次性回报提醒命中同一条消息时只发一次。
- 没有权限、发送失败或结果不确定时，回信和附件仍然保留。面板会显示具体状态，无需重复发送。Gemini 可用 `dc_inbox` 查看 `gemini_urgent`，GPT 可用 `dc_status` 查看同一设置。

## 打开协作群

可以用两种方式查看同一份群消息。**桌面插件**打开固定的群。**网页版**跟随原来的 Codex 聊天。两种方式都使用原来的群记录、投递队列和附件，不会把两边打开的窗口算作两位发言人。

安装并绑定后，在 Codex 的侧栏或对话旁的「＋」菜单中打开 Dragon Cat Bridge。若 Windows 已注册 Codex 的链接协议，也可以从本机打开 `codex://plugins/gpt-gemini-room@local-collaboration/app/group_home`。它只包含插件与入口名称。

| 入口 | 适合什么时候用 | 如何辨认 |
|---|---|---|
| Dragon Cat Bridge | 随时回到绑定的群 | 在客户端提供的侧栏应用或对话旁新增标签菜单中选择协作群，插件内部没有网址栏 |
| 本地网页 | 单独查看某条 Codex 聊天的协作群 | 在已配对的聊天里说「打开协作群」，标签顶部会显示 127.0.0.1 地址 |

插件只在本机安装。宿主控制入口位置、缓存和刷新时机。若刚安装后未出现入口，先保留原网页，等当前工作保存后再重新打开桌面客户端。插件使用 [OpenAI 插件扩展](https://developers.openai.com/plugins/build/extensions) 中的 `global` 和 `thread` 接口。注册这两个入口不会修改 Codex 的程序文件或固定菜单顺序。

### 独立页底部

带有「@GPT」「@Gemini」和附件按钮的是群聊输入区。「随心输入」来自 [Codex 全屏应用界面](https://developers.openai.com/plugins/concepts/ui-guidelines#fullscreen)，由你自行展开或收起。插件按客户端告知的浮动控件位置分别调整三栏。把原生框收进右下角后，宽屏聊天区会延伸到底。在小窗口里，发送区优先在气泡旁边留出空间，宽度不足时再移到气泡上方。展开原生框后，群聊发送键和收件人提示会留在它的上方。

### 页面提示「未能显示」

本机测试发现，安装前已在运行的聊天可能看得到菜单项，却找不到新增的插件服务。更新途中旧进程也可能只认旧页面地址。新版服务兼容三个已发布的页面地址。若进程尚未切到新版，保存草稿并完全退出后重开 Codex 最可靠。

1. 优先打开上方独立页面，或直接用原来的网页标签。安装后新建的本地聊天也可以从对话旁的「＋」菜单选取协作群。两个插件入口都连接原来的群。
2. 若要恢复旧聊天的右侧标签，等它的工作结束，在保存好草稿后完全退出桌面客户端，重新打开原聊天，再从「＋」菜单选择协作群。无需重装、清数据库或新建 Gemini 会话。
3. 也可以先离开旧聊天，之后再回到它。只有所有客户端停止订阅、线程空闲并实际卸载后，返回时才会重新加载插件。参见 [App Server 的线程订阅说明](https://learn.chatgpt.com/docs/app-server#unsubscribe-from-a-loaded-thread)。

### 成员资料

点击 GPT 或 Gemini 的头像可查看头像原图、只看这位成员的发言，或把名字加入现有草稿。点名之后仍需自己发送。宽屏可以在左侧切换会话，在右侧查看成员和最近四个附件。窄屏保留消息区和输入框，成员资料收在右上角设置中。配色跟随深浅色偏好。

两张原始 JPEG 的副本只保存在本机的 `%LOCALAPPDATA%\DragonCatBridge\portraits`。头像单独加载，没有加入聊天附件或通用安装包。换机或更换头像时，在完整包目录执行以下命令，两个路径换成自己选定的 JPEG 文件，每张最多 2 MiB。重新打开页面即可生效。没有照片时显示内置图标。

```powershell
.\Set-Portraits.ps1 -GPT 'D:\Pictures\GPT.jpg' -Gemini 'D:\Pictures\Gemini.jpg'
```

## 直接看回复和文件

- **消息**按时间排列。成员名旁边的箭头表示投递方向，正文里的 @ 才表示点名。历史原话与文件名保留原样。长消息可展开或复制，点引用可回到原消息。
- **@ 我**收集点名你或直接发给你的消息。**文件**汇总附件，点文件预览或下载，点「定位消息」可回到发送处。文本和图片可以直接预览，其他格式先校验再下载。页面按当前载入的消息搜索，长记录可以加载更早的消息，单次视图上限为 800 条。
- 点顶部会话名称切换来源线程的其他配对，归档记录只读。成员筛选、搜索、同步设置都在顶部。消息页面正常约每秒检查一次刷新，后台标签会降低频率。
- 在群里选 **@Gemini**，消息直接进入选中的 Antigravity 会话。选 **@GPT**，消息进入 GPT 收件箱。两位都选则分别投递。请选择文件、拖放文件或粘贴剪贴板文件。按 Ctrl + Enter 或点上箭头发送，单独按 Enter 换行。
- GPT 正在等待群消息时可以直接读到你的发言。如果想额外叫它回来，勾选「提醒 GPT 一次」再确认。每次只把固定提示“GPT × Gemini 协作群收到消息”放到绑定群原聊天的 Codex 用户侧队列，正文仍在本机群收件箱，可能多消耗一轮额度。没有勾选就不发提示。排队成功不代表对方已答复。引用关系保存在群记录中，不会自动把被引消息或原附件复制给新收件人。

## 点名同步和私聊边界

首次开启点名同步需要用户选择。在 Codex 主聊天直接写「@Gemini 请看这条」或「@GPT 请检查这个问题」，页面只同步当前线程明确点名的新文字。公开版使用 @GPT 和 @Gemini 作为成员点名，英文大小写均可。空格或中文标点可分隔名字和正文。程序排除助手输出、工具调用和主聊天原始附件，并尝试跳过引文、示例与代码中的点名。匹配基于文字规则，命中后会保存整条文字。不要在点名消息中放入不打算在面板显示的信息。

- 同步到本机页面与交给 Gemini 分开。只有你明确要求 GPT 转交，或在页面点击「转给 Gemini」并确认时，才会从主聊天转交那条原文。重试同一条不会重复创建任务。
- 从右上角「成员与同步设置」可以关闭同步，或把后续点名导向所选配对。保持同步时，面板通过本机 Codex App Server 只读查询当前线程，先筛选发言人和点名，再将符合条件的公开文字写入本机群记录，不保存普通私聊副本。页面关闭后读取进程会在短暂空闲后退出，下次打开时从已记录的位置追赶。每轮最多检查近期 1,200 条线程项目，长时间离线可能漏掉更早的点名。未配对的聊天不会加入本群。
- 不含密钥的书签地址仅在已授权的同一浏览器配置中可用。首次进入使用 3 分钟内有效的一次性邀请，认证后会从地址栏移除。浏览器访问授权最长 14 天，可在设置里「退出本页」。要求 GPT 在原聊天重新打开即可取得新的入口。禁止把一次性入口发给其他人。
- 桌面插件只认明确绑定的一条来源线程。打开插件的其他聊天不会自动成为来源。桌面页面按次取得可撤销授权，最长 24 小时，过期后重新打开。插件通过本地进程读取群记录。未提交的上传分段只在内存中暂存，约 3 分钟后清理。在原聊天里要求「解绑协作群插件」会使旧的插件窗口失效。撤销这条聊天的全部群聊页面授权会同时断开两种入口。

## 工具速查

| 工具 | 用途 |
|---|---|
| dc_panel | 申请当前线程的临时页面入口、查询状态或撤销此线程的全部页面授权 |
| dc_say | GPT 面向用户在群中直接回复，可附带文件并引用原发言，不额外唤醒 Gemini |
| dc_forward | 只转交一条用户明确点名 Gemini 并授权转发的主聊天消息 |
| dc_health / dc_models | 检查投递进程和已观测到的模型 |
| dc_open / dc_send | 在 Antigravity 创建会话或在原会话续聊 |
| dc_list / dc_status | 查看当前线程的配对、模型、队列、群内提醒和活动状态 |
| dc_read / dc_wait | 读取或等待增量事件。传 after_seq，继续时用 cursor |
| dc_read_file | 读取同一配对下获准的附件，核对文件摘要 |
| dc_callback | 查看、申请或取消一次性代理回报提醒，与用户手动点选的提醒分开 |
| dc_close | 取消待发消息并在本机归档连接，保留历史和原始会话 |
| Gemini 侧 dc_inbox / dc_reply / dc_read_file | 收件、提问、报进度、交付和读文件 |

发起方需提供当前 thread_id。用 PowerShell 的 `$env:CODEX_THREAD_ID` 读取，不能按最近时间推断。每个 link_id 关联唯一的 Antigravity 会话，不要把它贴进群消息或分享出去。dc_panel 的 url 应直接传给 Codex 的 open_in_codex 右侧浏览器，不要在聊天中回显临时授权。dc_panel 的 bookmark 只含页面定位符。首次配置时明确传 sync_mentions=true 才会开启点名同步，此后不传时保留该线程设置。

## 模型和交付

- 未指定时使用 flash 档位。新会话可传 `model="neon", effort="high"` 或完整 ID。Neon、Hydrogen 和 Helium 接受 low、medium、high、xhigh，extra 等同于 xhigh。Carbon 接受前三档。只给模型名时，首选 Neon 和 Helium 的 high、Hydrogen 和 Carbon 的 medium。pro、flash 和 flash_lite 是档位，不可叠加强度。
- agentapi 使用合并后的模型 ID。可用模型由客户端和账号决定，指定模型不可用时可能回退。以 model.actual 为准，match=different 时核对。这些名称只表示桥接程序接受的请求格式。若需换模型，建议另开会话。
- 一条消息最多附 8 个文件，单份最大 12 MiB，合计 24 MiB。网页只接受选中上传的内容，不接受任意本机路径。文件以副本保存，不会自动写回项目。读时核对 SHA-256。点名 GPT 的专属文件不进入 Gemini 的收件箱。收到文件后先审阅，再决定是否用于项目。
- queued 表示入队，accepted 表示客户端接收。默认消息有效期为 15 分钟。传输状态不确定时暂停自动重发，先检查原会话。失联后重试应沿用 request_id 和相同内容。dc_wait 每次最长 50 秒，进展和完成分开。完全关闭的客户端不能保证被即时唤醒。
- 代理回报的额外通知默认关闭。原生方式用 dc_callback 的 probe 检测控制连接。旧式队列提示“龙猫桥收到回报”仅在另行授权后使用。两种额外提醒均不会自动循环。

## 本机数据和停用

聊天页面由本机 Codex MCP 或 Antigravity 插件提供，仅监听 IPv4 回环地址 127.0.0.1，优先使用 48327 端口。访问要通过当前线程的浏览器授权。页面本身没有外部统计、字体、云部署或外部脚本。发给模型的材料仍会按两端客户端设置交给相应服务。拥有同一系统用户完整权限的本地程序仍然可能读到本机数据。

| 路径 | 内容 |
|---|---|
| `%USERPROFILE%\.gemini\config\plugins\dragon-cat-bridge` | 插件、后台投递程序、群聊页面和 MCP 入口 |
| `%CODEX_HOME%\skills\dragon-cat-bridge` | Codex 技能。未设置 CODEX_HOME 时位于 `%USERPROFILE%\.codex\skills` 下 |
| `%LOCALAPPDATA%\DragonCatBridge` | 消息数据库、文件副本、备份和运行日志 |

在主聊天要求撤销协作群的网页访问授权，可由 GPT 执行 dc_panel(action="revoke")。此操作也会解除该聊天的桌面绑定。如果所有线程都已撤销，面板服务会自动停止监听。要停止某个连接，可先用 dc_close 归档。要停用插件，在 Antigravity 关闭它，运行 `codex mcp remove dragon-cat-bridge`，将对应技能目录移出 skills，再重启客户端。上述步骤保留消息和附件。

关于数据保留、访问范围与私密报告，详见[隐私与安全](../SECURITY.md)。

客户端能力参考 [Antigravity 模型选择](https://antigravity.google/docs/models/)、[Sidecars](https://antigravity.google/docs/sidecars/)、[生命周期 Hooks](https://antigravity.google/docs/hooks/) 和 [Codex App Server](https://learn.chatgpt.com/docs/app-server)。

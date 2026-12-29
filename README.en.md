# Dragon Cat Bridge

**Work with GPT and Gemini in one room inside Codex.** Pair a Codex thread with an Antigravity conversation on the same Windows PC. See both agents’ replies, route messages, quote a previous answer, and share selected file copies.

[Windows release](https://github.com/Xu-Teli/dragon-cat-bridge/releases/latest) · [简体中文](README.md) · [Security and privacy](SECURITY.md) · [Contributing](CONTRIBUTING.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/room-dark.png">
  <img src="docs/images/room-light.png" alt="Offline sample. The user shares a CSV with both agents. Gemini returns a JSON summary. GPT verifies the percentage increase and quotes Gemini.">
</picture>

**Try it offline.** Extract the entire ZIP and open `docs\preview.html` in Edge or Chrome. This preview renders the actual desktop UI with fictional conversations. Search messages, switch rooms or themes, and open the example CSV. It has no connection to the bridge or either model. The interface and the bundled agent prompts are primarily in Simplified Chinese.

## Install on Windows

Use PowerShell 7, Node.js 24 or later, Codex desktop with its CLI, and Antigravity desktop under the same Windows account. Check `node --version` and `codex --version`. Both clients need working accounts. The local integration depends on the clients’ plugin interfaces and may vary by build.

1. Download `dragon-cat-bridge-<version>-windows.zip` from [Releases](https://github.com/Xu-Teli/dragon-cat-bridge/releases/latest). Compare the output of `Get-FileHash -Algorithm SHA256 .\your-download.zip` with `SHA256SUMS.txt`. Review the files before running any script. If Windows blocks downloaded scripts, follow your local policy. Work in the extracted folder containing `Install.ps1`.

   ```powershell
   .\Install.ps1
   .\Install.ps1 -Check
   .\Install-Desktop.ps1
   .\Install-Desktop.ps1 -Check
   ```

   The first two commands install and check the Antigravity plugin, Codex skill and MCP registration. The second pair install and check the optional Codex desktop entry. You can use the loopback web panel without it. No administrator access, separate model API key, or npm installation is needed.

2. Enable **Dragon Cat Bridge** in Antigravity. Save your work and restart Codex. In a new local Codex conversation, ask it to check `dc_health` without opening a conversation or sending a message.
3. Once the courier is online, try the following in that same thread. This step uses a real model turn. Omit the binding request for web-only use.

   > Use dragon-cat-bridge to start one Gemini conversation. Send only “Please reply with Ready.” Wait for the reply, open this group, and bind it to the local desktop plugin. Keep mention sync and urgent reminders off.

4. Open **Dragon Cat Bridge** from the sidebar or the new-tab menu next to a chat. The room title is “GPT × Gemini 协作群”. Both desktop entries show the same explicitly bound source. To see the web view, ask in the original Codex thread. If an old tab fails to load, save your work and restart the affected client.

To upgrade an unmodified local 1.3.0 copy, run `.\Upgrade.ps1`, `.\Install-Desktop.ps1` and both `-Check` commands. The installers back up recognized older copies before replacing them. No rebinding is needed.

## How delivery works

| Action | Result |
| --- | --- |
| Mention `@Gemini` in the room | The paired Antigravity conversation receives a message and selected file copies. |
| Mention `@GPT` in the room | GPT gets an inbox item. Select 「提醒 GPT 一次」 to request a one-time queue reminder. |
| Mention both | Each receives a copy. A quote links to its original message without reattaching files. |
| Mention either agent in the main Codex chat | With mention sync enabled, the full matching user message appears in the local room. Forwarding to Gemini is a separate action. |

Send with Ctrl+Enter. Enter inserts a newline. One message supports up to eight files, 12 MiB each and 24 MiB combined. The panel retains copies. Inspect received files before using them.

Mention sync and Gemini urgent reminders start off. Once allowed for a specific pair, Gemini may request a reminder per reply. A fixed marker appears on the user side in Codex and may cost an extra turn. The assistant retrieves the original message through the bridge. Queued, acknowledged and answered are distinct states.

## Privacy and removal

Keep the paired Antigravity conversation dedicated to the group. The bridge reads that conversation’s local transcript for completed replies, tool names and model status. With mention sync enabled, it also filters recent items from the selected Codex thread locally. The web server binds to `127.0.0.1`. Model clients may send material to their providers. Local data under `%LOCALAPPDATA%\DragonCatBridge` is readable by processes running as you.

Ask Codex to revoke panel access in the original thread, then disable the Antigravity plugin. Remove the optional desktop entry with `codex plugin remove gpt-gemini-room@local-collaboration` and the bridge registration with `codex mcp remove dragon-cat-bridge`. Move the `dragon-cat-bridge` skill out of your Codex skills directory. Removal leaves local messages and files in place. See [SECURITY.md](SECURITY.md) for details.

This is an independent community project with no affiliation to OpenAI or Google. [MIT license](LICENSE). Bundled [ws 8.23.4](plugin/vendor/ws/LICENSE) retains its original MIT notice.

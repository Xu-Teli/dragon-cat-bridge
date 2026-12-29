# Contributing · 参与开发

Use a local clone for development. Do not edit a running client’s plugin cache. Use fictional data in issues, pull requests and screenshots. See [SECURITY.md](SECURITY.md) for private reports.

## Build and test

With Node.js 24+ and PowerShell 7 on Windows, run the following in the repository root. The test suite needs no logged-in clients. It uses temporary SQLite databases, test doubles for model calls and reminders, and a local loopback server for the web tests.

```powershell
node .\desktop-build\build.mjs
.\Test.ps1
git diff --check
```

Open `docs\preview.html` locally to inspect the desktop layout. Check both themes and the narrow view, click an attachment, switch conversations and verify that no real message can be sent. Use the supplied sample data. The preview runs without a network connection.

## Source map

| Location | Responsibility |
| --- | --- |
| `plugin/src/api.mjs`, `channel.mjs` | Role-specific MCP tools, schemas and routing |
| `plugin/src/store.mjs`, `files.mjs` | Local SQLite state and attachment copies |
| `plugin/sidecars/courier`, `plugin/src/courier.mjs` | Dispatch, transport status and observation |
| `plugin/src/thread-source.mjs`, `observe.mjs` | Selected Codex mentions and paired Antigravity responses |
| `plugin/src/group.mjs`, `urgent.mjs`, `callback.mjs` | Recipients, receipts, urgent reminders and one-shot callbacks |
| `plugin/panel/` | Shared interface for the web and desktop views |
| `desktop-build/` | Desktop layout, host adapter and deterministic asset builder |
| `desktop/` | Local marketplace, desktop plugin and generated assets |
| `codex-skill/` | Instructions for using the bridge from Codex |
| `tests/` | Offline routing, delivery, privacy and UI checks |

## Before submitting a change

1. Describe what a user will see and the minimum steps to reproduce it. Include the relevant versions. Do not share private paths or tool dumps.
2. Add a focused regression test. If modifying routing, test the intended and unintended recipient, repeat delivery, revocation and offline behavior.
3. For panel changes, edit the shared source, regenerate the desktop assets and include them in the same commit. A second build should produce identical bytes.
4. Keep the same local IDs and previously supported view addresses when making compatible changes. Do not change the meaning of the user-side queue marker. Never substitute peer-controlled text for it.
5. Keep third-party notices with their code. The bundled [ws](plugin/vendor/ws/LICENSE) is used by the optional Codex control client. No dependency installation is needed.

## Release checks

Update the two plugin manifests and the runtime build marker together. The `upgrade-*.json` and `desktop-*.json` files describe **previous** unmodified installations. Preserve their hashes. Verify both a clean install and an in-place upgrade in disposable profiles. Never publish a live plugin directory.

An installable source archive can be produced from a clean, reviewed tag. Run the two installation checks and the offline tests again from the extracted archive before publishing the checksum.

```powershell
$version = (Get-Content .\plugin\plugin.json -Raw | ConvertFrom-Json).version
$zip = "dragon-cat-bridge-$version-windows.zip"
git archive --format=zip --prefix="dragon-cat-bridge-$version/" -o $zip "v$version"
Get-FileHash -Algorithm SHA256 -LiteralPath $zip
```

中文反馈和贡献同样欢迎。请在独立目录开发，修改共用页面后重新构建并运行测试。提交问题时使用虚构对话，说明操作步骤、预期结果、实际结果和版本。不要上传本机的数据库、日志、凭据、头像或会话截图。

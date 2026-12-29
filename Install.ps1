# Windows, PowerShell 5.1+ and Node.js 24+. No elevation, external downloads, or credentials.
[CmdletBinding()]
param([switch]$Check,[switch]$RefreshCodexPath)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$base=$PSScriptRoot
$name='dragon-cat-bridge'
$plugin=Join-Path $env:USERPROFILE ".gemini\config\plugins\$name"
$codexHome=if($env:CODEX_HOME){$env:CODEX_HOME}else{Join-Path $env:USERPROFILE '.codex'}
$skill=Join-Path $codexHome "skills\$name"
$node=(Get-Command 'node.exe' -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
if([int](& $node -p 'process.versions.node.split(".")[0]') -lt 24){throw 'Node.js 24 or newer is required.'}
$cli=Get-Command 'codex.exe' -CommandType Application -ErrorAction SilentlyContinue| Select-Object -First 1
if($cli){$codex=$cli.Source}else{
    $store=Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1
    if(!$store){throw 'Codex executable not found. Add codex.exe to PATH and retry.'}
    $codex=Join-Path $store.InstallLocation 'app\resources\codex.exe'
}
if(!(Test-Path -LiteralPath $codex -PathType Leaf)){throw 'Codex executable not found.'}
function Get-BridgeRegistration {
    $json=& $codex mcp list --json
    if($LASTEXITCODE -ne 0){throw 'Cannot read Codex MCP configuration.'}
    return ($json|ConvertFrom-Json) | Where-Object {$_.name -eq $name} | Select-Object -First 1
}
function Test-BridgeFiles([string]$Source,[string]$Destination){
    if(!(Test-Path -LiteralPath $Destination -PathType Container)){return $false}
    if((Get-Item -LiteralPath $Destination -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Refusing a linked installation folder.'}
    foreach($file in Get-ChildItem -LiteralPath $Source -File -Recurse){
        $rel=$file.FullName.Substring($Source.Length).TrimStart('\','/')
        $target=Join-Path $Destination $rel
        if(!(Test-Path -LiteralPath $target -PathType Leaf)){throw "Missing file in existing installation: $target. Preserve your current directory before installing a new copy."}
        if((Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $target).Hash){
            throw "Local changes detected in $target. This installer will not overwrite local files."
        }
    }
    return $true
}
$psrc=Join-Path $base 'plugin'
$ssrc=Join-Path $base 'codex-skill'
$hasPlugin=Test-BridgeFiles $psrc $plugin
$hasSkill=Test-BridgeFiles $ssrc $skill
$entry=Join-Path $plugin 'src\mcp.mjs'
$reg=Get-BridgeRegistration
if($reg -and (($reg.transport.args -notcontains $entry) -or $reg.transport.args[-1] -ne 'codex' -or $reg.transport.type -ne 'stdio')){
  throw 'The MCP name is in use by a different command. No files were changed.'
}
if($Check -and (!$hasPlugin -or !$hasSkill -or !$reg)){throw 'Incomplete installation. Run Install.ps1 without -Check.'}
if(!$Check){
    if(!$hasPlugin){
        New-Item -ItemType Directory -Path (Split-Path -Path $plugin) -Force | Out-Null
        New-Item -ItemType Directory -Path $plugin -ErrorAction Stop | Out-Null
        foreach ($part in @('vendor','panel','src','sidecars','hooks.json','mcp_config.json','plugin.json')){
            Copy-Item -LiteralPath (Join-Path $psrc $part) -Destination $plugin -Recurse -ErrorAction Stop
        }
    }
    if(!$hasSkill){
        New-Item -ItemType Directory -Path (Split-Path -Path $skill) -Force | Out-Null
        Copy-Item -LiteralPath $ssrc -Destination $skill -Recurse -ErrorAction Stop
    }
    $runtime=Join-Path $plugin 'local-runtime.json'
    if(!(Test-Path -LiteralPath $runtime) -or $RefreshCodexPath){
        [IO.File]::WriteAllText($runtime,(@{codex=$codex}|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))
    }
    if(!$reg){
        & $codex mcp add $name -- $node --disable-warning=ExperimentalWarning $entry codex
        if($LASTEXITCODE -ne 0){throw 'Codex MCP registration failed; existing files retained. Retry after fixing the CLI.'}
        $reg=Get-BridgeRegistration
    }
}
if(!$reg -or !$reg.enabled){throw 'The Codex MCP entry is missing or disabled.'}
if($reg.transport.args -notcontains $entry -or $reg.transport.args[-1] -ne 'codex'){throw 'Unexpected MCP command.'}
if(!(Test-BridgeFiles $psrc $plugin) -or !(Test-BridgeFiles $ssrc $skill)){throw 'File check failed.'}
$runtime=Join-Path $plugin 'local-runtime.json'
if(!(Test-Path -LiteralPath $runtime -PathType Leaf) -or ((Get-Content -LiteralPath $runtime -Raw -Encoding UTF8|ConvertFrom-Json).codex -ne $codex)){
    Write-Warning 'CLI changed. Run Install.ps1 -RefreshCodexPath to refresh the optional callback transport.'
}
Write-Output 'OK: plugin files, local skill, and registered Codex MCP transport.'
Write-Output 'To check the courier, open Antigravity and run the following with no message or attachment:'
Write-Output ('"{}" | node --disable-warning=ExperimentalWarning "'+(Join-Path $plugin 'src\cli.mjs')+'" health')

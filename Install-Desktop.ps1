# Companion desktop extension. No global MCP replacement or account upload.
[CmdletBinding()]
param([switch]$Bind,[switch]$Check)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$here=Join-Path $PSScriptRoot 'desktop'
$market='local-collaboration'
$name='gpt-gemini-room'
$spec="$name@$market"
$src=Join-Path $here "plugins\$name"
$ver=(Get-Content -LiteralPath "$src\plugin.json" -Encoding UTF8 -Raw|ConvertFrom-Json).version
$target=Join-Path $env:LOCALAPPDATA 'DragonCatBridge\codex-market'
$runtime=Join-Path $env:USERPROFILE '.gemini\config\plugins\dragon-cat-bridge'
$node=(Get-Command node.exe -CommandType Application|Select-Object -First 1).Source
$cli=Get-Command 'codex.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if($cli){$exe=$cli.Source}else{
   $store=Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1
   if(!$store){throw 'Codex executable not found. Add codex.exe to PATH and retry.'}
   $exe=Join-Path $store.InstallLocation 'app\resources\codex.exe'
}
if(!(Test-Path -LiteralPath $exe -PathType Leaf)){throw 'Codex executable not found.'}
if([int](& $node -p 'process.versions.node.split(".")[0]') -lt 24){throw 'Node.js 24 or newer required.'}
if(!(Test-Path -LiteralPath "$runtime\src\bind.mjs" -PathType Leaf)){throw 'Install or upgrade the local group bridge before installing its desktop view.'}
if($Bind -and $Check){throw 'Choose either -Bind or -Check.'}
if($Bind -and !$env:CODEX_THREAD_ID){throw 'Run -Bind from the paired Codex chat only.'}
function Test-DesktopCopies([string]$From,[string]$To) {
   if(!(Test-Path -LiteralPath $To -PathType Container)){return $false}
   if((Get-Item -LiteralPath $To -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Refusing a linked directory: $To"}
   foreach($f in Get-ChildItem $From -Recurse -File -Force){
      $path=Join-Path $To $f.FullName.Substring($From.Length+1)
      if(!(Test-Path -LiteralPath $path -PathType Leaf)){return $false}
      if((Get-FileHash -LiteralPath $path).Hash -ne (Get-FileHash -LiteralPath $f.FullName).Hash){return $false}
   }
   return $true
}
function Update-DesktopSource {
   # Only an exact copy of the previous bundled marketplace is eligible.
   # No direct edits to the managed Codex plugin cache or to Codex settings.
   $expected=@{}
   $fromVer=(Get-Content -LiteralPath "$target\plugins\$name\plugin.json" -Raw -Encoding UTF8 | ConvertFrom-Json).version
   $record=switch($fromVer){
      '1.2.0' {'upgrade-1.2.json'}
      '1.2.1' {'desktop-1.2.1.json'}
      '1.2.2' {'desktop-1.2.2.json'}
      '1.2.3' {'desktop-1.2.3.json'}
      '1.2.4' {'desktop-1.2.4.json'}
      '1.3.0' {'desktop-1.3.0.json'}
      default {throw 'Unknown or modified desktop version. No files were overwritten.'}
   }
   foreach($entry in (Get-Content -LiteralPath (Join-Path $PSScriptRoot $record) -Raw -Encoding UTF8 | ConvertFrom-Json)) {
      if($entry.key.StartsWith('desktop/')){$expected[$entry.key.Substring(8)]=$entry.sha256}
   }
   if($expected.Count -ne $(if($fromVer -eq '1.2.0'){6}else{7})){throw 'Invalid desktop upgrade manifest.'}
   $items=Get-ChildItem -LiteralPath $target -Recurse -Force
   foreach($entry in $items){
      if(($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $entry.LinkType){throw 'Refusing a linked marketplace path.'}
      if($entry.PSIsContainer){continue}
      $rel=$entry.FullName.Substring($target.Length+1).Replace('\','/')
      if(!$expected.ContainsKey($rel) -or $expected[$rel] -ne (Get-FileHash -LiteralPath $entry.FullName).Hash){
         throw "Unexpected local desktop file or change in $rel. No files were overwritten."
      }
      $expected.Remove($rel)
   }
   if($expected.Count){throw 'Incomplete previous desktop source. Nothing changed.'}
   $backup=Join-Path $env:LOCALAPPDATA ('DragonCatBridge\backups\desktop-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'-'+[guid]::NewGuid().ToString('N').Substring(0,6))
   [IO.Directory]::CreateDirectory((Split-Path -Path $backup -Parent))|Out-Null
   Copy-Item -LiteralPath $target -Destination $backup -Recurse -ErrorAction Stop
   if(!(Test-DesktopCopies $target $backup)){throw 'Marketplace backup failed. No files were overwritten.'}
   Write-Output "Desktop backup: $backup"
   # Write the manifest last. Keep the marketplace identity and existing chat binding.
   foreach($file in Get-ChildItem -LiteralPath $here -Recurse -File -Force | Sort-Object {if($_.Name -eq 'plugin.json'){1}else{0}}){
      $path=Join-Path $target $file.FullName.Substring($here.Length+1)
      if((Test-Path -LiteralPath $path -PathType Leaf) -and (Get-FileHash -LiteralPath $file.FullName).Hash -eq (Get-FileHash -LiteralPath $path).Hash){continue}
      Copy-Item -LiteralPath $file.FullName -Destination $path -Force -ErrorAction Stop
   }
   if(!(Test-DesktopCopies $here $target)){throw "Marketplace verification failed. Backup: $backup"}
}
$catalog=(& $exe plugin marketplace list --json | ConvertFrom-Json).marketplaces
if($LASTEXITCODE -ne 0){throw 'Unable to inspect local marketplaces.'}
$old=$catalog|Where-Object {$_.name -eq $market}|Select-Object -First 1
if($old -and ($old.root -ne $target)){throw 'Another marketplace uses the same name. No changes were made.'}
if(!$Check){
   if(Test-Path -LiteralPath $target){
      if(!(Test-DesktopCopies $here $target)){Update-DesktopSource}
   }else{
      [IO.Directory]::CreateDirectory((Split-Path $target -Parent))|Out-Null
      Copy-Item -LiteralPath $here -Destination $target -Recurse -ErrorAction Stop
   }
   if(!$old){
      $added=& $exe plugin marketplace add $target --json|ConvertFrom-Json
      if($LASTEXITCODE -ne 0 -or $added.marketplaceName -ne $market){throw 'Cannot register the local source.'}
   }
   $install=& $exe plugin add $spec --json | ConvertFrom-Json
   if($LASTEXITCODE -ne 0 -or $install.pluginId -ne $spec -or $install.version -ne $ver){throw 'Local desktop install failed.'}
}
if(!(Test-DesktopCopies $here $target)){throw 'The marketplace source failed validation.'}
$plugins=(& $exe plugin list --marketplace $market --json|ConvertFrom-Json).installed
$mine=$plugins|Where-Object {$_.pluginId -eq $spec}|Select-Object -First 1
if(!$mine -or !$mine.enabled -or $mine.version -ne $ver){throw 'Desktop plugin is disabled or missing.'}
$reg=(& $exe mcp list --json|ConvertFrom-Json)|Where-Object {$_.name -eq $name}|Select-Object -First 1
if(!$reg -or !$reg.enabled -or $reg.transport.type -ne 'stdio' -or $reg.transport.command -ne 'node' -or !$reg.transport.env.PLUGIN_ROOT){throw 'Desktop app MCP did not register.'}
$root=$reg.transport.env.PLUGIN_ROOT
if(!(Test-DesktopCopies $src $root)){throw 'Cached desktop plugin differs from package.'}
$entry=[IO.Path]::GetFullPath($reg.transport.args[-1])
if($entry -ne (Join-Path $root 'server.mjs')){throw 'Unexpected desktop app command.'}
Write-Output "OK: $spec $ver, local source, installed files, stdio command."
if($Bind) {
   & $node --disable-warning=ExperimentalWarning "$runtime\src\bind.mjs" bind
   if($LASTEXITCODE -ne 0){throw 'Installed. Open the local group in the source chat before binding.'}
}
if($Check -and $env:CODEX_THREAD_ID){
   & $node --disable-warning=ExperimentalWarning "$runtime\src\bind.mjs" status
   if($LASTEXITCODE -ne 0){throw 'Binding unavailable.'}
}

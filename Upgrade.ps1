# In-place update from recognized local bridge releases. Back up both components.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$homeDir=if($env:CODEX_HOME){$env:CODEX_HOME}else{Join-Path $env:USERPROFILE '.codex'}
$plugin=Join-Path $env:USERPROFILE '.gemini\config\plugins\dragon-cat-bridge'
$skill=Join-Path $homeDir 'skills\dragon-cat-bridge'
$map=@{plugin=$plugin;'codex-skill'=$skill}
if(!(Test-Path -LiteralPath $plugin)){ & "$PSScriptRoot\Install.ps1";return }
$v=(Get-Content -LiteralPath "$plugin\plugin.json" -Encoding UTF8 -Raw|ConvertFrom-Json).version
if($v -eq '1.3.1'){ & "$PSScriptRoot\Install.ps1" -Check;return }
$manifest=switch($v){
  '1.0.0' {'upgrade-1.0.json'}
  '1.1.0' {'upgrade-1.1.json'}
  '1.2.0' {'upgrade-1.2.json'}
  '1.2.1' {'upgrade-1.2.1.json'}
  '1.3.0' {'upgrade-1.3.0.json'}
  default {throw 'Unrecognized bridge version. No files changed.'}
}
$known=@{}
foreach($i in (Get-Content -LiteralPath (Join-Path $PSScriptRoot $manifest) -Encoding UTF8 -Raw|ConvertFrom-Json)){
  $known[$i.key]=$i.sha256
}
$ops=@()
foreach($part in @('plugin','codex-skill')){
  $src=Join-Path $PSScriptRoot $part
  $target=$map[$part]
  if(!(Test-Path -LiteralPath $target -PathType Container)){throw "Missing component: $part"}
  if((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked directories are not supported.'}
  foreach($node in Get-ChildItem -LiteralPath $target -Recurse -Force){
    if($node.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked installation paths are not supported.'}
  }
  foreach($item in Get-ChildItem -LiteralPath $src -Recurse -File){
    $rel=$item.FullName.Substring($src.Length+1)
    $path=Join-Path $target $rel
    $key=$part+'/'+$rel.Replace('\','/')
    if(Test-Path -LiteralPath $path){
      if((Get-Item -LiteralPath $path -Force).LinkType){throw "A link was found at $key. Update stopped."}
      $old=(Get-FileHash -LiteralPath $path).Hash
      if($old -eq (Get-FileHash -LiteralPath $item.FullName).Hash){continue}
      if(!$known.ContainsKey($key) -or $known[$key] -ne $old){throw "Local changes in $key. Update stopped before writing."}
    }
    $order=if ($key -eq 'plugin/src/build.txt'){3}elseif($key -eq 'plugin/plugin.json'){2}elseif($key -like 'plugin/sidecars/*'){1}else{0}
    $ops+=[pscustomobject]@{source=$item.FullName;target=$path;order=$order}
  }
}
$backup=Join-Path $env:LOCALAPPDATA ('DragonCatBridge\backups\v1-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'-'+[guid]::NewGuid().ToString('N').Substring(0,6))
New-Item -ItemType Directory -Path $backup -ErrorAction Stop | Out-Null
foreach($part in @('plugin','codex-skill')){
   Copy-Item -LiteralPath $map[$part] -Destination (Join-Path $backup $part) -Recurse -ErrorAction Stop
}
Write-Output "Backup: $backup"
foreach($op in $ops|Sort-Object order){
   $parent=Split-Path -Path $op.target
   if(!(Test-Path -LiteralPath $parent)){New-Item -Path $parent -ItemType Directory -Force|Out-Null}
   Copy-Item -LiteralPath $op.source -Destination $op.target -Force -ErrorAction Stop
}
& "$PSScriptRoot\Install.ps1" -Check

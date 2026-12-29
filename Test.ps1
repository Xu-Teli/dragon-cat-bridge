# Offline tests. No production conversations or model calls.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$node=(Get-Command 'node.exe' -CommandType Application -ErrorAction Stop|Select-Object -First 1).Source
$path=Join-Path $PSScriptRoot 'tests\bridge.test.mjs'
$desktop=Join-Path $PSScriptRoot 'tests\desktop.test.mjs'
$urgent=Join-Path $PSScriptRoot 'tests\urgent.test.mjs'
$release=Join-Path $PSScriptRoot 'tests\release.test.mjs'
$scratch=Join-Path ([IO.Path]::GetTempPath()) 'DragonCatBridge-checks'
New-Item -ItemType Directory -Path $scratch -Force|Out-Null
Push-Location -LiteralPath $scratch
try{
  & $node --disable-warning=ExperimentalWarning --test --test-reporter=spec $path $desktop $urgent $release
  if($LASTEXITCODE -ne 0){throw 'One or more isolated tests failed.'}
}finally{Pop-Location}

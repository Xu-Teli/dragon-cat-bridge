# Save the selected local JPEGs without re-encoding them. Never include these in plugin archives.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$GPT, [Parameter(Mandatory)][string]$Gemini)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$root=if ($env:DCB_DATA_DIR){$env:DCB_DATA_DIR}else{Join-Path $env:LOCALAPPDATA 'DragonCatBridge'}
$dir=Join-Path $root 'portraits'
$entries=@{'codex'=$GPT; 'antigravity'=$Gemini}
$files=@{}
foreach($key in $entries.Keys){
    $item=Get-Item -LiteralPath $entries[$key] -Force
    if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 2MB -or $item.Length -lt 10){throw 'Choose two regular local JPEGs up to 2 MiB each.'}
    $b=[IO.File]::ReadAllBytes($item.FullName)
    if($b[0] -ne 255 -or $b[1] -ne 216 -or $b[2] -ne 255 -or $b[-2] -ne 255 -or $b[-1] -ne 217){throw 'This is not a JPEG file.'}
    $files[$key]=$b
}
foreach($d in @($root,$dir)){
    if(!(Test-Path -LiteralPath $d)){New-Item -ItemType Directory -Path $d|Out-Null}
    $info=Get-Item -LiteralPath $d
    if(!$info.PSIsContainer -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Invalid portrait folder.'}
}
$stamp=[guid]::NewGuid().ToString('N')
foreach($key in $files.Keys){
    $dst=Join-Path $dir "$key.jpg"
    $tmp=Join-Path $dir "$key-$stamp.new"
    [IO.File]::WriteAllBytes($tmp,$files[$key])
    if([IO.File]::Exists($dst)){
        if((Get-Item -LiteralPath $dst -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'A portrait must not be a link.'}
        [IO.File]::Replace($tmp,$dst,"$dst.$stamp.bak")
    }else{[IO.File]::Move($tmp,$dst)}
}
Write-Output 'GPT and Gemini portraits saved locally. Reopen the view to load them.'

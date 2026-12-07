param(
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-zA-Z0-9_.@-]+$')][string]$SshHost,
    [string]$IdentityFile,
    [ValidateRange(1,65535)][int]$SshPort=22,
    [ValidateRange(1024,65535)][int]$LocalWebPort=8080,
    [ValidateRange(1024,65535)][int]$OllamaPort=11437
)
$ErrorActionPreference='Stop'
# Host key must be verified and saved beforehand, never bypass host checking.
$sshArgs=@('-N','-T','-p',"$SshPort",'-o','BatchMode=yes',
    '-o','StrictHostKeyChecking=yes','-o','ExitOnForwardFailure=yes',
    '-o','ServerAliveInterval=30','-o','ServerAliveCountMax=3',
    '-R',"127.0.0.1:11435:127.0.0.1:${OllamaPort}",
    '-L',"127.0.0.1:${LocalWebPort}:127.0.0.1:8080")
if($IdentityFile){
    $resolved=(Resolve-Path -LiteralPath $IdentityFile).Path
    $sshArgs+=@('-o','IdentitiesOnly=yes','-i',$resolved)
}
$sshArgs+=$SshHost
Write-Host 'Private Ollama and browser forwards: keep this process running. No public 11434 listener.'
& ssh.exe @sshArgs
exit $LASTEXITCODE

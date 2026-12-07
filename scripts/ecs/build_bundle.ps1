param(
    [ValidateSet('linux/amd64','linux/arm64')][string]$Platform='linux/amd64',
    [Parameter(Mandatory=$true)][string]$OutputDirectory
)
$ErrorActionPreference='Stop'
$repo=(Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$destination=[IO.Path]::GetFullPath($OutputDirectory)
if(Test-Path -LiteralPath $destination){throw 'Use a new output directory; existing files are preserved'}
New-Item -ItemType Directory -Path $destination | Out-Null
Push-Location $repo
try {
    & docker info --format '{{.OSType}}'; if($LASTEXITCODE){throw 'Docker Engine unavailable'}
    Push-Location frontend
    try { & npm.cmd run build; if($LASTEXITCODE){throw 'Frontend build failed'} } finally { Pop-Location }
    & docker build --platform $Platform -t knowledgepilot-api:v1.7.0 --iidfile "$destination/api.iid" .
    if($LASTEXITCODE){throw 'API image build failed'}
    & docker build --platform $Platform -f frontend/Dockerfile.production -t knowledgepilot-web:v1.7.0 --iidfile "$destination/web.iid" .
    if($LASTEXITCODE){throw 'Web image build failed'}
    & docker save -o "$destination/images.tar" knowledgepilot-api:v1.7.0 knowledgepilot-web:v1.7.0
    if($LASTEXITCODE){throw 'Image export failed'}
    $hash=Get-FileHash -LiteralPath "$destination/images.tar" -Algorithm SHA256
    ($hash.Hash.ToLower()+'  images.tar') | Set-Content -LiteralPath "$destination/images.sha256" -Encoding ascii
    & git rev-parse HEAD | Set-Content -LiteralPath "$destination/source-commit.txt" -Encoding ascii
    Write-Host 'Images exported. Verify architecture and hashes before docker load on ECS.'
} finally { Pop-Location }

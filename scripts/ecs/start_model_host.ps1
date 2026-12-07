param([ValidateRange(1024,65535)][int]$Port=11437)
$ErrorActionPreference='Stop'
# Process-scoped settings only: preserve the user's original 11434 Ollama server.
$ollama=(Get-Command ollama.exe -ErrorAction Stop).Source
$settings=@{
    OLLAMA_HOST="127.0.0.1:$Port"
    OLLAMA_MAX_LOADED_MODELS='1'
    OLLAMA_NUM_PARALLEL='1'
    OLLAMA_KEEP_ALIVE='5m'
}
$previous=@{}
foreach($name in $settings.Keys){$previous[$name]=[Environment]::GetEnvironmentVariable($name,'Process')}
try {
    foreach($name in $settings.Keys){[Environment]::SetEnvironmentVariable($name,$settings[$name],'Process')}
    Write-Host 'Dedicated ECS model host: loopback only; one resident model; no model downloads.'
    Write-Host 'Keep this terminal running. Avoid competing GPU workloads on the original Ollama instance.'
    & $ollama serve
    exit $LASTEXITCODE
} finally {
    foreach($name in $settings.Keys){[Environment]::SetEnvironmentVariable($name,$previous[$name],'Process')}
}

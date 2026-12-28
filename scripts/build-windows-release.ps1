$ErrorActionPreference = "Stop"
Push-Location (Join-Path $PSScriptRoot "..")
try {
    uv run --no-project --python 3.13 scripts/build_jarvis.py
    if ($LASTEXITCODE -ne 0) { throw "JARVIS build failed." }
} finally {
    Pop-Location
}

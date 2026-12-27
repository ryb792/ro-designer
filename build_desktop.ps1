param(
    [string]$Python = '.desktop-venv\Scripts\python.exe',
    [string]$Name = 'RO-Designer-3D'
)

$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    if (-not (Test-Path -LiteralPath 'backend/static/index.html')) {
        throw 'Build the frontend first with npm run build in frontend.'
    }

    $catalog = (Get-Item -LiteralPath 'backend/data/components.json').FullName
    $models = (Get-Item -LiteralPath 'backend/data/component_models.json').FullName
    $frontend = (Get-Item -LiteralPath 'backend/static').FullName
    $versionInfo = (Get-Item -LiteralPath 'backend/data/windows_version.txt').FullName
    & $Python -m PyInstaller --noconfirm --onefile --windowed --name $Name `
        --distpath 'dist' --workpath 'build/desktop' --specpath 'build' --paths 'backend' `
        --version-file $versionInfo `
        --add-data "$catalog;backend/data" --add-data "$models;backend/data" --add-data "$frontend;backend/static" `
        --hidden-import 'uvicorn.loops.asyncio' --hidden-import 'uvicorn.protocols.http.h11_impl' `
        --hidden-import 'uvicorn.lifespan.off' 'desktop.py'
    if ($LASTEXITCODE -ne 0) {
        throw "Desktop build failed with exit code $LASTEXITCODE."
    }
    Write-Output (Get-Item -LiteralPath "dist/$Name.exe").FullName
} finally {
    Pop-Location
}

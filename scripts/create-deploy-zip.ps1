Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = $PSScriptRoot | Split-Path -Parent
$deployZipPath = Join-Path $root "isuru-gems-hostinger-deploy.zip"

Write-Host "Creating clean Hostinger deployment zip (without stale .next directory)..."

if (Test-Path $deployZipPath) {
    [System.IO.File]::Delete($deployZipPath)
}

$tempFolder = Join-Path $env:TEMP "isuru_deploy_$(Get-Random)"
New-Item -ItemType Directory -Path $tempFolder | Out-Null

# Items to include in the deployment package
$itemsToCopy = @(
    "src",
    "public",
    "components",
    "scripts",
    "supabase",
    "package.json",
    "package-lock.json",
    ".npmrc",
    "server.js",
    "next.config.ts",
    "tsconfig.json",
    "postcss.config.mjs",
    "eslint.config.mjs",
    "ecosystem.config.cjs",
    ".htaccess.example",
    ".env.example",
    "HOSTINGER_DEPLOYMENT_GUIDE.md",
    "SEO-AUDIT-REPORT.md",
    "SEO-AUDIT.md",
    "SECURITY-AUDIT.md",
    "DATABASE-DATA-AUDIT.md",
    "AUDIT_REPORT.md",
    ".gitignore",
    "next-env.d.ts",
    "netlify.toml"
)

foreach ($item in $itemsToCopy) {
    $srcPath = Join-Path $root $item
    if (Test-Path $srcPath) {
        $destPath = Join-Path $tempFolder $item
        Copy-Item -Path $srcPath -Destination $destPath -Recurse -Force
    }
}

# Hostinger cannot install @imgly/background-removal-node (onnxruntime-node CUDA
# binary 404). Strip it from the deploy package.json / lockfile; keep it locally
# for `npm run images:process` only. Use Node (UTF-8 no BOM) — PowerShell
# Set-Content -Encoding utf8 writes a BOM that breaks Next.js JSON.parse.
$deployPkgPath = Join-Path $tempFolder "package.json"
if (Test-Path $deployPkgPath) {
    Write-Host "Deploy sanitize: stripping @imgly/background-removal-node via Node..."
    node -e @"
const fs = require('fs');
const path = process.argv[1];
const pkg = JSON.parse(fs.readFileSync(path, 'utf8'));
if (pkg.devDependencies && pkg.devDependencies['@imgly/background-removal-node']) {
  delete pkg.devDependencies['@imgly/background-removal-node'];
  console.log('removed @imgly/background-removal-node from devDependencies');
}
if (pkg.overrides && pkg.overrides['@imgly/background-removal-node']) {
  delete pkg.overrides['@imgly/background-removal-node'];
  console.log('removed @imgly override');
}
fs.writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
"@ $deployPkgPath

    Write-Host "Deploy sanitize: regenerating package-lock.json without imgly/onnxruntime..."
    Push-Location $tempFolder
    try {
        npm install --package-lock-only --ignore-scripts --no-audit --no-fund | Out-Host
    } finally {
        Pop-Location
    }
}

# Verify .next and node_modules are NOT in tempFolder
Get-ChildItem -Path $tempFolder -Include "node_modules", ".next" -Recurse -Directory -Force -ErrorAction SilentlyContinue | ForEach-Object {
    Remove-Item -Path $_.FullName -Recurse -Force
    Write-Host "Safeguard: Removed $($_.Name) from deployment staging."
}

# Compress into isuru-gems-hostinger-deploy.zip
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    $tempFolder,
    $deployZipPath,
    [System.IO.Compression.CompressionLevel]::Optimal,
    $false
)

Remove-Item -Path $tempFolder -Recurse -Force

$fileInfo = Get-Item $deployZipPath
$sizeMB = [math]::Round($fileInfo.Length / 1MB, 2)
Write-Host "Success: Created $deployZipPath ($sizeMB MB)"

param(
    [switch]$IncludeWorkspace,
    [string]$Passphrase
)

$ErrorActionPreference = 'Stop'

function Require-Command {
    param([string]$Name)
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "Missing required command: $Name"
    }
}

function Get-PlainPassphrase {
    param([string]$Existing)
    if ($Existing) {
        return $Existing
    }

    $secure = Read-Host 'Bundle passphrase' -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    }
    finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
}

function Read-EnvFile {
    param([string]$Path)
    $map = [ordered]@{}
    if (-not (Test-Path $Path)) {
        return $map
    }

    foreach ($line in Get-Content -Path $Path) {
        if ($line -match '^\s*#' -or $line -match '^\s*$') {
            continue
        }
        if ($line -match '^\s*([A-Z0-9_]+)=(.*)$') {
            $name = $Matches[1]
            $value = $Matches[2]
            $map[$name] = $value
        }
    }
    return $map
}

function Read-StartScriptExports {
    param([string]$Path)
    $map = [ordered]@{}
    if (-not (Test-Path $Path)) {
        return $map
    }

    foreach ($line in Get-Content -Path $Path) {
        if ($line -match '^\s*export\s+([A-Z0-9_]+)=(.*)$') {
            $name = $Matches[1]
            $value = $Matches[2].Trim()
            if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
                $value = $value.Substring(1, $value.Length - 2)
            }
            $map[$name] = $value
        }
    }
    return $map
}

function Write-LinuxEnvFile {
    param(
        $Values,
        [string]$Path
    )

    $linuxValues = [ordered]@{}
    foreach ($key in $Values.Keys) {
        if ($key -in @('OPENCLAW_CONFIG_DIR', 'OPENCLAW_WORKSPACE_DIR')) {
            continue
        }
        $linuxValues[$key] = $Values[$key]
    }

    if (-not $linuxValues.Contains('OPENCLAW_IMAGE')) {
        $linuxValues['OPENCLAW_IMAGE'] = 'openclaw:local'
    }
    if (-not $linuxValues.Contains('OPENCLAW_GATEWAY_PORT')) {
        $linuxValues['OPENCLAW_GATEWAY_PORT'] = '18789'
    }
    if (-not $linuxValues.Contains('OPENCLAW_BRIDGE_PORT')) {
        $linuxValues['OPENCLAW_BRIDGE_PORT'] = '18790'
    }
    if (-not $linuxValues.Contains('OPENCLAW_GATEWAY_BIND')) {
        $linuxValues['OPENCLAW_GATEWAY_BIND'] = 'lan'
    }

    $linuxValues['OPENCLAW_CONFIG_DIR'] = './deploy/linux/runtime/config'
    $linuxValues['OPENCLAW_WORKSPACE_DIR'] = './deploy/linux/runtime/workspace'

    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($entry in $linuxValues.GetEnumerator()) {
        $lines.Add("$($entry.Key)=$($entry.Value)")
    }
    Set-Content -Path $Path -Value $lines -Encoding UTF8
}

function New-EncryptedFile {
    param(
        [string]$InputPath,
        [string]$OutputPath,
        [string]$PlainPassphrase
    )

    $env:OPENCLAW_BUNDLE_PASSPHRASE = $PlainPassphrase
    try {
        & openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:OPENCLAW_BUNDLE_PASSPHRASE -in $InputPath -out $OutputPath | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "OpenSSL encryption failed for $InputPath"
        }
    }
    finally {
        Remove-Item Env:OPENCLAW_BUNDLE_PASSPHRASE -ErrorAction SilentlyContinue
    }
}

function Split-LargeFile {
    param(
        [string]$Path,
        [long]$MaxBytes = 99614720
    )

    if (-not (Test-Path $Path)) {
        return
    }

    $item = Get-Item $Path
    if ($item.Length -le $MaxBytes) {
        return
    }

    $bufferSize = 4MB
    $buffer = New-Object byte[] $bufferSize
    $index = 1

    $input = [System.IO.File]::OpenRead($Path)
    try {
        while ($input.Position -lt $input.Length) {
            $partPath = '{0}.part{1:D2}' -f $Path, $index
            $remainingInPart = $MaxBytes
            $output = [System.IO.File]::Create($partPath)
            try {
                while ($remainingInPart -gt 0 -and $input.Position -lt $input.Length) {
                    $toRead = [Math]::Min($buffer.Length, $remainingInPart)
                    $read = $input.Read($buffer, 0, $toRead)
                    if ($read -le 0) {
                        break
                    }
                    $output.Write($buffer, 0, $read)
                    $remainingInPart -= $read
                }
            }
            finally {
                $output.Dispose()
            }
            $index += 1
        }
    }
    finally {
        $input.Dispose()
    }

    Remove-Item $Path -Force
}

function New-EncryptedTarGz {
    param(
        [string]$SourceRoot,
        [string]$RelativeName,
        [string]$OutputPath,
        [string]$TempDir,
        [string]$PlainPassphrase
    )

    $plainArchive = Join-Path $TempDir ($RelativeName -replace '[\\/]', '-')
    $plainArchive = "$plainArchive.tar.gz"

    Push-Location $SourceRoot
    try {
        & tar -czf $plainArchive $RelativeName
        if ($LASTEXITCODE -ne 0) {
            throw "tar failed for $RelativeName"
        }
    }
    finally {
        Pop-Location
    }

    New-EncryptedFile -InputPath $plainArchive -OutputPath $OutputPath -PlainPassphrase $PlainPassphrase
    Remove-Item $plainArchive -Force
}

Require-Command openssl
Require-Command tar

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$bundleDir = Join-Path $PSScriptRoot 'bundles'
$stateRoot = Join-Path $repoRoot 'state'
$tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("openclaw-linux-bundle-" + [guid]::NewGuid().ToString('N'))

New-Item -ItemType Directory -Path $bundleDir -Force | Out-Null
New-Item -ItemType Directory -Path $tempDir -Force | Out-Null

$values = Read-EnvFile -Path (Join-Path $repoRoot '.env')
$startScriptValues = Read-StartScriptExports -Path (Join-Path $repoRoot 'start-openclaw.sh')
foreach ($key in $startScriptValues.Keys) {
    if (-not $values.Contains($key) -or [string]::IsNullOrWhiteSpace([string]$values[$key])) {
        $values[$key] = $startScriptValues[$key]
    }
}
if ($values.Count -eq 0) {
    throw 'No local secrets source found. Expected .env or start-openclaw.sh.'
}

$plainPassphrase = Get-PlainPassphrase -Existing $Passphrase
$linuxEnvPath = Join-Path $tempDir 'linux.env'

Write-LinuxEnvFile -Values $values -Path $linuxEnvPath
New-EncryptedFile -InputPath $linuxEnvPath -OutputPath (Join-Path $bundleDir 'linux.env.enc') -PlainPassphrase $plainPassphrase
Split-LargeFile -Path (Join-Path $bundleDir 'linux.env.enc')

$configDir = Join-Path $stateRoot 'config'
if (-not (Test-Path $configDir)) {
    throw 'Missing state/config; cannot package current OpenClaw config.'
}

New-EncryptedTarGz -SourceRoot $stateRoot -RelativeName 'config' -OutputPath (Join-Path $bundleDir 'openclaw-config.tar.gz.enc') -TempDir $tempDir -PlainPassphrase $plainPassphrase
Split-LargeFile -Path (Join-Path $bundleDir 'openclaw-config.tar.gz.enc')

$workspaceDir = Join-Path $stateRoot 'workspace'
if ($IncludeWorkspace -and (Test-Path $workspaceDir)) {
    New-EncryptedTarGz -SourceRoot $stateRoot -RelativeName 'workspace' -OutputPath (Join-Path $bundleDir 'openclaw-workspace.tar.gz.enc') -TempDir $tempDir -PlainPassphrase $plainPassphrase
    Split-LargeFile -Path (Join-Path $bundleDir 'openclaw-workspace.tar.gz.enc')
}

Remove-Item $linuxEnvPath -Force -ErrorAction SilentlyContinue
Remove-Item $tempDir -Recurse -Force -ErrorAction SilentlyContinue

Write-Host 'Encrypted bundles created:'
Write-Host (Join-Path $bundleDir 'linux.env.enc')
Write-Host (Join-Path $bundleDir 'openclaw-config.tar.gz.enc')
if ($IncludeWorkspace -and (Test-Path $workspaceDir)) {
    Write-Host (Join-Path $bundleDir 'openclaw-workspace.tar.gz.enc')
}
Write-Host 'You can commit the .enc files, but do not commit the passphrase.'

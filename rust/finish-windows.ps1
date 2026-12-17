# Assemble locally after the owner supplies signed files. No signing or uploading.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$OfflineRuntime,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$RuntimeSHA256,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$PublisherCertificateSHA256,
    [Parameter(Mandatory)][string]$UninstallerFinalizer,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$FinalizerSHA256,
    [Parameter(Mandatory)][string]$MakeNSIS
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$tree = Join-Path $root 'release\signed\win32-x64'
$output = Join-Path $root 'release\unsigned\Zoop-Setup-x64.exe'
if (Test-Path -LiteralPath $output) { throw 'Use a fresh output directory' }
$runtime = (Resolve-Path -LiteralPath $OfflineRuntime).Path
if ($runtime -match '[\r\n"$!]' -or (Get-FileHash -LiteralPath $runtime -Algorithm SHA256).Hash -ne $RuntimeSHA256) {
    throw 'Unexpected WebView2 installer'
}
function Assert-SignedInput([string]$Path, [bool]$Microsoft) {
    $item = Get-Item -LiteralPath $Path
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link at $Path" }
    $sig = Get-AuthenticodeSignature -LiteralPath $Path
    if ($sig.Status -ne 'Valid' -or !$sig.TimeStamperCertificate) { throw "Missing trusted timestamped signature on $Path" }
    if ($Microsoft) {
        if ($sig.SignerCertificate.Subject -notmatch '(^|, )O=Microsoft Corporation(,|$)') { throw 'Expected Microsoft signature' }
    } else {
        $digest = [Security.Cryptography.SHA256]::Create()
        try {
            $fingerprint = [BitConverter]::ToString($digest.ComputeHash($sig.SignerCertificate.RawData)).Replace('-','')
            if ($fingerprint -ne $PublisherCertificateSHA256) { throw "Unexpected publisher on $Path" }
        } finally { $digest.Dispose() }
    }
}
Assert-SignedInput $runtime $true
Assert-SignedInput (Join-Path $tree 'WebView2Loader.dll') $true
foreach ($file in 'zoop.exe','cli\zoop.exe','PairkitePoint.exe','agent-desktop-win32-x64.exe') {
    Assert-SignedInput (Join-Path $tree $file) $false
}
foreach ($file in 'SKILL.md','RUST-NOTICES.txt','LICENSE','THIRD_PARTY_NOTICES.md') {
    $original = Join-Path $root "release\unsigned\win32-x64\$file"
    if ((Get-FileHash -LiteralPath $original).Hash -ne (Get-FileHash -LiteralPath (Join-Path $tree $file)).Hash) {
        throw "Unexpected resource $file"
    }
}
# The release owner supplies the offline signing and verification service.
# Do not embed an unsigned generated uninstaller in the production package.
$finalizer = (Resolve-Path -LiteralPath $UninstallerFinalizer).Path
if ($finalizer -notmatch '^[a-zA-Z]:\\[a-zA-Z0-9_. \\-]+\.exe$' -or (Get-FileHash -LiteralPath $finalizer).Hash -ne $FinalizerSHA256) {
    throw 'Unexpected uninstaller finalizer'
}
& $MakeNSIS /V2 /DZOOP_DISTRIBUTION "/DZOOP_UNINSTALL_FINALIZER=$finalizer" "/DZOOP_WEBVIEW2=$runtime" (Join-Path $PSScriptRoot 'installer.nsi')
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $output -PathType Leaf)) { throw 'Setup build failed' }
Write-Output "Unsigned installer pending owner signing and review at $output"

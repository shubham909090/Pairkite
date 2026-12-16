# Runs only in a clean hosted VM. The updater must discover the public manifest
# on its own. No tokens, fake feed, debug switches or direct installer invocation
# for the target release.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_ACTIONS -ne 'true') {
  throw 'Requires a disposable GitHub-hosted runner'
}
$target = (Get-Content package.json -Raw | ConvertFrom-Json).version
$dest = Join-Path $env:LOCALAPPDATA 'Programs\windowharbor'
$exe = Join-Path $dest 'Pairkite.exe'
if ((Test-Path $dest) -or (Get-Process Pairkite -ErrorAction SilentlyContinue)) { throw 'Expected a fresh machine' }
$setup = Resolve-Path 'release\Pairkite-Setup-0.3.99-x64.exe'
$install = Start-Process $setup.Path -ArgumentList '/S' -PassThru
if (!$install.WaitForExit(90000) -or $install.ExitCode -ne 0) { throw 'Test installation failed' }
if ((Get-Item $exe).VersionInfo.ProductVersion -notmatch '^0\.3\.99\b') { throw 'Wrong test version' }
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$client = Start-Process $exe -ArgumentList '--force-renderer-accessibility' -PassThru
$deadline = [DateTime]::UtcNow.AddMinutes(4)
$checked = $false
$clicked = $false
while ([DateTime]::UtcNow -lt $deadline) {
  Start-Sleep -Seconds 1
  $client.Refresh()
  if ($client.HasExited) { throw 'Exited before Restart was selected' }
  if ($client.MainWindowHandle -eq [IntPtr]::Zero) { continue }
  $root = [Windows.Automation.AutomationElement]::FromHandle($client.MainWindowHandle)
  $all = $root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
  foreach ($control in $all) {
    $name = $control.Current.Name
    if ($name -eq 'Try again' -or $name -eq 'Check again') {
      $lines = $all | ForEach-Object { $_.Current.Name } | Where-Object { $_ -match 'update|version|download|failed|connect' }
      throw "Unexpected state while updating: $lines"
    }
    $ready = $name -eq "Restart to update v$target"
    if ($ready -or (!$checked -and $name -eq 'Check for updates')) {
      $pattern = $control.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
      Write-Host "Selecting $name"
      $pattern.Invoke()
      $checked = $true
      $clicked = $ready
      break
    }
  }
  if ($clicked) { break }
}
if (!$clicked -or !$client.WaitForExit(30000)) { throw 'Update did not restart' }
$deadline = [DateTime]::UtcNow.AddMinutes(2)
while ([DateTime]::UtcNow -lt $deadline) {
  Start-Sleep -Seconds 2
  $newApp = Get-Process Pairkite -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -eq $exe -and $_.MainWindowHandle -ne 0 -and $_.Id -ne $client.Id
  } | Select-Object -First 1
  if (!$newApp) { continue }
  $version = (Get-Item $exe).VersionInfo.ProductVersion
  if ($version -ne $target -and $version -ne "$target.0") { throw "Unexpected installed version $version" }
  $result = (& $exe --cli session | Out-String | ConvertFrom-Json)
  if ($result.connected -ne $false) { throw 'Fresh session check failed' }
  Write-Host "Verified installed $version, new window and live CLI"
  $null = $newApp.CloseMainWindow()
  exit 0
}
throw 'The updated app did not reopen'

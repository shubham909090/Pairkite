# Native Windows counterpart to companion.swift. Never opens user files.
param([Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{16}$')][string]$Nonce)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$form = [System.Windows.Forms.Form]::new()
$form.Text = "Pairkite Companion $Nonce"
$form.ClientSize = [System.Drawing.Size]::new(310,120)
$button = [System.Windows.Forms.Button]::new()
$button.Text = 'QA Confirm'
$button.Location = [System.Drawing.Point]::new(65,38)
$button.Size = [System.Drawing.Size]::new(180,42)
$script:count = 0
$button.Add_Click({
    $script:count += 1
    $button.Text = "Applied $script:count"
    [Console]::WriteLine("applied $script:count")
})
$form.Controls.Add($button)
$form.Add_Shown({ [Console]::WriteLine('ready') })
# Bound the fixture lifetime even if a test runner is terminated unexpectedly.
$timer = [System.Windows.Forms.Timer]::new()
$timer.Interval = 150000
$timer.Add_Tick({ $form.Close() })
$timer.Start()
[System.Windows.Forms.Application]::Run($form)

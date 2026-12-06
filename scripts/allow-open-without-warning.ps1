#Requires -Version 5.1
<#
.SYNOPSIS
    Stop the "打开文件 - 安全警告" prompt for the file types this repo uses.

.DESCRIPTION
    Windows raises that prompt from the Attachment Manager for files that carry
    the Mark-of-the-Web (Zone.Identifier). The publisher line ("未知发布者") is
    not the cause — it is Authenticode, which .md/.yml/.json cannot carry.

    This sets the documented per-user policy LowRiskFileTypes, so the listed
    extensions are treated as low risk: the prompt is skipped even when a zone
    is present, and even if a download manager keeps re-adding it.

    Reversible: run with -Remove to delete the value.

.PARAMETER Remove
    Delete the policy value instead of setting it.
#>
[CmdletBinding()]
param(
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Attachments'
$desired = '.md', '.markdown', '.txt', '.log', '.csv', '.yml', '.yaml', '.json', '.xml',
'.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.css', '.html', '.js', '.mjs', '.ts', '.patch'

if (-not (Test-Path -LiteralPath $key)) {
    New-Item -Path $key -Force | Out-Null
}

if ($Remove) {
    Remove-ItemProperty -Path $key -Name LowRiskFileTypes -ErrorAction SilentlyContinue
    Write-Host "已删除 LowRiskFileTypes（恢复默认：所有带 Internet 标记的文件都会提示）"
    exit 0
}

$current = (Get-ItemProperty -Path $key -Name LowRiskFileTypes -ErrorAction SilentlyContinue).LowRiskFileTypes
$merged = New-Object System.Collections.Generic.List[string]
foreach ($entry in @($current -split ';') + $desired) {
    $ext = $entry.Trim()
    if ($ext -eq '') { continue }
    if ($ext -notmatch '^\.') { $ext = ".$ext" }
    if (-not $merged.Contains($ext)) { $merged.Add($ext) }
}

$value = ($merged -join ';')
Set-ItemProperty -Path $key -Name LowRiskFileTypes -Value $value -Type String
Write-Host "已写入 HKCU\Software\Microsoft\Windows\CurrentVersion\Policies\Attachments"
Write-Host "LowRiskFileTypes = $value"
Write-Host "这些扩展名的文件打开时不再弹安全警告；其他类型维持默认。撤销：.\scripts\allow-open-without-warning.ps1 -Remove"

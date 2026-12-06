#Requires -Version 5.1
<#
.SYNOPSIS
    Strip the Mark-of-the-Web ("来自 Internet 的文件") from a folder tree.

.DESCRIPTION
    Windows records that a file arrived from the Internet in an NTFS alternate
    data stream named Zone.Identifier. While it is present, Explorer shows
    "打开文件 - 安全警告 / 未知发布者" for that file, and PowerShell's
    execution policy treats downloaded .ps1 files as untrusted.

    This removes the stream, which is the only thing that makes that dialog go
    away. The 发行商 (publisher) field itself comes from an Authenticode
    signature, which .yml/.md/.js/.svg files cannot carry at all — so removing
    the mark is the actual fix, not fake-signing.

    Read-only files (git objects, packed archives) report success from
    Remove-Item -Stream while keeping the stream, so the read-only bit is
    cleared first and restored afterwards.

.PARAMETER Path
    Folder to clean recursively. Defaults to the repository root.

.PARAMETER WhatIf
    List what would be unblocked without changing anything.

.EXAMPLE
    .\scripts\unblock.ps1
    .\scripts\unblock.ps1 -Path 'D:\downloads\some-extract' -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$Path = ''
)

$ErrorActionPreference = 'Stop'
# $PSScriptRoot is empty in some hosting contexts, so fall back to the invocation path.
if ([string]::IsNullOrWhiteSpace($Path)) {
    $scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
    $Path = Split-Path -Parent $scriptDir
}
$root = (Resolve-Path -LiteralPath $Path).Path
Write-Host "扫描 $root …"

$scanned = 0
$marked = 0
$cleaned = 0
$failed = 0
$leftovers = New-Object System.Collections.Generic.List[string]

foreach ($file in Get-ChildItem -LiteralPath $root -Recurse -File -Force -ErrorAction SilentlyContinue) {
    $scanned++
    if (-not (Get-Item -LiteralPath $file.FullName -Stream Zone.Identifier -ErrorAction SilentlyContinue)) { continue }
    $marked++
    if (-not $PSCmdlet.ShouldProcess($file.FullName, '移除 Zone.Identifier')) { continue }

    $item = Get-Item -LiteralPath $file.FullName -Force
    $readOnly = $item.IsReadOnly
    try {
        if ($readOnly) { $item.IsReadOnly = $false }
        Remove-Item -LiteralPath $file.FullName -Stream Zone.Identifier -ErrorAction Stop
        if (Get-Item -LiteralPath $file.FullName -Stream Zone.Identifier -ErrorAction SilentlyContinue) {
            $failed++
            $leftovers.Add($file.FullName)
        } else {
            $cleaned++
        }
    } catch {
        $failed++
        $leftovers.Add($file.FullName)
    } finally {
        if ($readOnly) { $item.IsReadOnly = $true }
    }
}

Write-Host ("文件总数 {0} · 带 Internet 标记 {1} · 已解除 {2} · 失败 {3}" -f $scanned, $marked, $cleaned, $failed)
if ($failed -gt 0) {
    Write-Host '以下文件仍带标记（可能被占用）：'
    $leftovers | Select-Object -First 20 | ForEach-Object { Write-Host "  $_" }
    exit 1
}

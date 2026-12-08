# uia-host.ps1 - long-lived JSON-RPC host for the UI Automation fallback.
#
# bctl.ps1 pays its whole start-up cost per call: powershell.exe itself, then
# dot-sourcing BctlLib.ps1, Add-Type'ing the P/Invoke shim and loading WPF's UI
# Automation assemblies. One tool call fans out to several bctl commands (target
# window, tab switch, read), so that cost was paid several times over.
#
# This script pays it once and then serves requests, one JSON object per line:
#
#   in   {"id":7,"method":"bctl","params":{"argv":["tabs","4242:7"]}}
#   out  {"id":7,"ok":true,"result":[...]}           <- bctl's own JSON, verbatim
#   out  {"id":7,"ok":false,"error":{"code":"BCTL_FAILED","message":"...","hint":""}}
#
# Methods
#   ping      -> { ok, pid, version }
#   bctl      -> run one bctl command line and answer with its --json output
#   shutdown  -> exit 0
#
# Only JSON lines ever reach stdout: the channel is a private UTF-8 writer on the
# raw stdout handle and [Console]::Out is pointed at stderr, so Write-Host,
# Write-Warning and Add-Type chatter cannot corrupt a response.
#
# stdin EOF means shutdown. A request that throws answers with an error line and
# the loop keeps serving; the process only dies with the pipe.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/uia-host.ps1 [-BctlPath <bctl.ps1>]

[CmdletBinding()]
param(
    # The bctl.ps1 whose dispatcher answers the requests. Defaults to the sibling copy.
    [string]$BctlPath = ''
)

$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------- stdio wiring
# Claim both streams before anything else can write to them. $RpcOut is the only
# writer of stdout for the rest of this process, and Console.Out is moved to
# stderr so a stray Write-Host from a command lands in the log, not in the
# protocol stream.
$utf8 = New-Object System.Text.UTF8Encoding($false)
$script:RpcOut = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$script:RpcOut.AutoFlush = $true
$script:RpcIn = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
[Console]::SetOut([Console]::Error)

function Write-RpcLine {
    param([string]$Line)
    # One WriteLine per response: the line is complete before it is flushed, so a
    # reader never sees half a JSON object.
    $script:RpcOut.WriteLine($Line)
}

function Format-RpcId {
    # The engine always sends an integer id. A missing id is this host answering
    # a request it could not parse, and that has to stay a JSON null.
    param($Id)
    if ($null -eq $Id) { return 'null' }
    if ($Id -is [string]) { return ('"' + $Id.Replace('\', '\\').Replace('"', '\"') + '"') }
    if ($Id -is [bool]) { if ($Id) { return 'true' } return 'false' }
    if ($Id -is [int] -or $Id -is [long] -or $Id -is [double] -or $Id -is [decimal]) {
        # InvariantCulture: a locale with ',' decimals would emit invalid JSON.
        return [System.Convert]::ToString($Id, [System.Globalization.CultureInfo]::InvariantCulture)
    }
    $json = ConvertTo-Json -InputObject $Id -Compress
    if (-not $json) { return 'null' }
    return $json
}

function Send-RpcError {
    param($Id, [string]$Code, [string]$Message, [string]$Hint = '')
    $errorJson = [ordered]@{ code = $Code; message = $Message; hint = $Hint } |
        ConvertTo-Json -Compress -Depth 3
    Write-RpcLine ('{"id":' + (Format-RpcId $Id) + ',"ok":false,"error":' + $errorJson + '}')
}

function Invoke-RpcBctl {
    param($Id, $Params)

    $argv = @()
    if ($null -ne $Params -and $Params.PSObject.Properties['argv']) {
        $argv = @($Params.argv | ForEach-Object { [string]$_ })
    }
    if ($argv.Count -eq 0) {
        Send-RpcError $Id 'BAD_REQUEST' 'bctl needs params.argv' 'Send {"method":"bctl","params":{"argv":["browsers"]}}.'
        return
    }
    if ($argv -notcontains '--json') { $argv += '--json' }

    try {
        # Invoke-BctlCli writes its --json answer with Write-Output, so it is
        # captured here instead of reaching stdout; its Write-Host lines already
        # go to stderr through Console.Out.
        $raw = @(Invoke-BctlCli -ArgList ([string[]]$argv))
        $payload = $null
        for ($i = $raw.Count - 1; $i -ge 0; $i--) {
            $text = [string]$raw[$i]
            if (-not $text) { continue }
            $text = $text.Trim()
            # Every Out-Result / Out-List answer is an object or an array.
            if ($text.StartsWith('{') -or $text.StartsWith('[')) { $payload = $text; break }
        }
        if ($null -eq $payload) {
            # A command that prints a bare JSON scalar (one string) does not start
            # with a bracket; accept the last line that parses, like batch does.
            for ($i = $raw.Count - 1; $i -ge 0; $i--) {
                $text = ([string]$raw[$i]).Trim()
                if (-not $text) { continue }
                try { $null = $text | ConvertFrom-Json; $payload = $text; break } catch { continue }
            }
        }
        # A command that said nothing is a success with no body, exactly what the
        # one-shot path returned for an empty stdout and exit code 0.
        if ($null -eq $payload) { $payload = '{"ok":true}' }
        # The payload is embedded verbatim. Re-serialising it through
        # ConvertFrom-Json/ConvertTo-Json would unroll single-element arrays and
        # flatten the shapes lib/engine/uia.js reads.
        Write-RpcLine ('{"id":' + (Format-RpcId $Id) + ',"ok":true,"result":' + $payload + '}')
    }
    catch {
        # BCTL_FAILED is this host's "bctl threw". The engine maps the message
        # through the same table the one-shot path used, so a failure keeps its
        # protocol code, retryability and hint.
        Send-RpcError $Id 'BCTL_FAILED' $_.Exception.Message ''
    }
}

# ---------------------------------------------------------------- load bctl
if (-not $BctlPath) { $BctlPath = Join-Path $PSScriptRoot 'bctl.ps1' }
try {
    if (-not (Test-Path -LiteralPath $BctlPath)) { throw "bctl.ps1 not found: $BctlPath" }
    # bctl.ps1 ends with its command dispatcher. The flag makes it define the
    # functions and return instead of running `help` onto this host's stdout.
    $env:BCTL_LIBRARY_ONLY = '1'
    . $BctlPath
    # Commands fail by throwing: an exit would take the whole host - and every
    # later call with it - down. This is the mechanism `batch` already relies on.
    $script:BatchMode = $true
}
catch {
    Send-RpcError $null 'SERVER_NOT_READY' ('uia-host could not load bctl.ps1: ' + $_.Exception.Message) 'Check config.scriptPath, and that this PowerShell may run scripts (the engine passes -ExecutionPolicy Bypass).'
    exit 1
}
finally {
    Remove-Item Env:\BCTL_LIBRARY_ONLY -ErrorAction SilentlyContinue
}

# ---------------------------------------------------------------- serve
while ($true) {
    $line = $script:RpcIn.ReadLine()
    if ($null -eq $line) { break }   # stdin closed means the plugin is gone or done
    if ($line.Trim() -eq '') { continue }

    $request = $null
    try { $request = $line | ConvertFrom-Json }
    catch {
        Send-RpcError $null 'BAD_REQUEST' ('request is not JSON: ' + $_.Exception.Message) 'Send one JSON object per line.'
        continue
    }

    $id = $null
    if ($null -ne $request -and $request.PSObject.Properties['id']) { $id = $request.id }
    $method = ''
    if ($null -ne $request -and $request.PSObject.Properties['method']) { $method = [string]$request.method }

    if ($method -ieq 'ping') {
        $result = @{ ok = $true; pid = $PID; version = [string]$script:BctlVersion }
        Write-RpcLine ('{"id":' + (Format-RpcId $id) + ',"ok":true,"result":' + ($result | ConvertTo-Json -Compress) + '}')
        continue
    }
    if ($method -ieq 'bctl') {
        Invoke-RpcBctl $id $request.params
        continue
    }
    if ($method -ieq 'shutdown') { break }

    Send-RpcError $id 'BAD_REQUEST' ('unknown method: ' + $method) 'uia-host serves ping, bctl and shutdown.'
}

$script:RpcOut.Flush()
exit 0

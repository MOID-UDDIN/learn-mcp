#Requires -Version 5.1

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$account = '472218bf3d691faca17ca31ca0a7ddfb'
$cli = Join-Path $root 'node_modules/cf/bin/cf'
$currentName = 'Step 18 preflight'
$failureStatus = 'PreflightStopped'
$hyperdriveIdPattern = '^[0-9a-f]{32}$'

# cf takes inline JSON. Carry the body across the process boundary on stdin,
# then pass it to the CLI in memory. Neither CLI stream is forwarded.
$bridge = @'
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [, cli, ...args] = process.argv;
if (args[1] === "create") args.push("--body", readFileSync(0, "utf8"));
process.argv = [process.execPath, cli, ...args];
await import(pathToFileURL(cli).href);
'@
$encodedBridge = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($bridge))

function Invoke-Hyperdrive {
    param([string[]] $Arguments, [string] $Body)
    $action = $Arguments[0]
    if (($Arguments.Count -ne 1 -or $action -cnotin @('list', 'create')) -and
        ($Arguments.Count -ne 2 -or $action -cne 'get' -or
            $Arguments[1] -notmatch $hyperdriveIdPattern)) {
        throw 'Invalid Hyperdrive command.'
    }
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = (Get-Command node -CommandType Application | Select-Object -First 1).Source
    $start.WorkingDirectory = $root
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.EnvironmentVariables['CLOUDFLARE_ACCOUNT_ID'] = $account
    $start.EnvironmentVariables['CF_SEND_TELEMETRY'] = 'false'
    foreach ($variable in @('DEBUG', 'NODE_DEBUG', 'NODE_OPTIONS', 'CF_LOG')) {
        $start.EnvironmentVariables.Remove($variable)
    }
    # Windows PowerShell 5.1 lacks ProcessStartInfo.ArgumentList. The bridge is
    # Base64 source code, the CLI path is relative, and only validated words or
    # an ID enter this command line. The password-bearing body still uses stdin.
    $start.Arguments = '-e "import(''data:text/javascript;base64,{0}'')" ./node_modules/cf/bin/cf hyperdrive {1}' -f
        $encodedBridge, ($Arguments -join ' ')

    $process = [Diagnostics.Process]::Start($start)
    try {
        $output = $process.StandardOutput.ReadToEndAsync()
        $errorOutput = $process.StandardError.ReadToEndAsync()
        if ($Body) { $process.StandardInput.Write($Body) }
        $process.StandardInput.Close()
        $process.WaitForExit()
        [void] $errorOutput.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0) { throw 'Cloudflare command failed.' }
        $json = $output.GetAwaiter().GetResult().Trim()
        if ($action -eq 'list') {
            if (!$json.StartsWith('[')) { throw 'Unexpected inventory response.' }
            $records = ConvertFrom-Json -InputObject $json
            return ,@($records)
        }
        ConvertFrom-Json -InputObject $json
    } finally {
        $process.Dispose()
    }
}

function Confirm-Origin {
    param($Remote, $Template)
    $Remote.id -match $hyperdriveIdPattern -and
        $Remote.name -ceq $Template.name -and $Remote.caching.disabled -eq $true -and
        $Remote.origin.host -ieq $Template.origin.host -and
        $Remote.origin.database -ceq $Template.origin.database -and
        $Remote.origin.user -ceq 'stockroom_connector' -and
        $Remote.origin.scheme -in @('postgres', 'postgresql') -and $Remote.origin.port -eq 5432
}

try {
    if (!(Test-Path -LiteralPath $cli -PathType Leaf)) { throw 'Install the pinned Cloudflare CLI first.' }
    $values = ConvertFrom-StringData -StringData (Get-Content -Raw -LiteralPath (Join-Path $root '.env.app.neon'))
    $hosts = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $passwords = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $plan = foreach ($mode in @('staging', 'production')) {
        $prefix = if ($mode -eq 'staging') { 'STAGING' } else { 'PROD' }
        foreach ($tier in @('shared', 'enterprise')) {
            $currentName = "learn-mcp-step-18-$mode-$tier"
            $infix = if ($tier -eq 'enterprise') { '_ENTERPRISE' } else { '' }
            $passwordKey = "${prefix}_CONNECTOR${infix}_PASSWORD"
            $password = $values[$passwordKey]
            if (!$password) { throw 'Connector password is missing.' }
            $connection = [Uri] $values["${prefix}${infix}_CONNECTOR_DATABASE_URL"]
            $login = $connection.UserInfo.Split(':', 2)
            $template = Get-Content -Raw -LiteralPath (Join-Path $root ".cloudflare/hyperdrive/$mode-$tier/hyperdrive.json") |
                ConvertFrom-Json
            if ($template.name -cne $currentName -or $template.caching.disabled -ne $true -or
                $template.origin.password -cne 'PASTE-PASSWORD-HERE' -or $template.origin.scheme -cne 'postgres' -or
                $template.origin.port -ne 5432 -or $template.origin.user -cne 'stockroom_connector' -or
                $connection.Scheme -notin @('postgres', 'postgresql') -or $connection.Host -notlike '*.neon.tech' -or
                $template.origin.host -ine $connection.Host -or $template.origin.database -cne $connection.AbsolutePath.TrimStart('/') -or
                $login.Count -ne 2 -or $login[0] -cne 'stockroom_connector' -or
                [Uri]::UnescapeDataString($login[1]) -cne $password -or
                !$hosts.Add($connection.Host) -or !$passwords.Add($password)) {
                throw 'Template or isolated connector validation failed.'
            }
            [pscustomobject]@{ Template = $template; PasswordKey = $passwordKey; Existing = $null }
        }
    }

    $currentName = 'Step 18 inventory'
    $failureStatus = 'InventoryStopped'
    $inventory = Invoke-Hyperdrive -Arguments @('list')
    if ($inventory -isnot [array]) { throw 'Unexpected inventory response.' }
    $missing = 0
    foreach ($entry in $plan) {
        $currentName = $entry.Template.name
        $failureStatus = 'ExistingCheckStopped'
        $matchesByName = @($inventory | Where-Object name -IEQ $currentName)
        if ($matchesByName.Count -gt 1) { throw 'Duplicate configuration name.' }
        if ($matchesByName.Count -eq 1) {
            $remote = Invoke-Hyperdrive -Arguments @('get', $matchesByName[0].id)
            if (!(Confirm-Origin $remote $entry.Template)) { throw 'Existing configuration does not match.' }
            $entry.Existing = $remote.id
        } else {
            $missing++
        }
    }
    $currentName = 'Step 18 capacity'
    $failureStatus = 'CapacityStopped'
    if ($inventory.Count + $missing -gt 10) { throw 'Free Hyperdrive capacity would be exceeded.' }

    foreach ($entry in $plan) {
        $currentName = $entry.Template.name
        if ($entry.Existing) {
            Write-Output "$currentName $($entry.Existing) ExistingVerified"
            continue
        }
        $failureStatus = 'CreateRequestStopped'
        $body = @{
            name = $currentName
            origin = @{
                scheme = 'postgres'; port = 5432; user = 'stockroom_connector'
                host = $entry.Template.origin.host
                database = $entry.Template.origin.database
                password = $values[$entry.PasswordKey]
            }
            caching = @{ disabled = $true }
        }
        try {
            $created = Invoke-Hyperdrive -Arguments @('create') -Body ($body | ConvertTo-Json -Compress -Depth 5)
        } finally {
            $body.origin.password = $null
            $body = $null
        }
        $failureStatus = 'CreateVerificationStopped'
        if ($created.id -notmatch $hyperdriveIdPattern) { throw 'Create response did not return a Hyperdrive ID.' }
        $verified = Invoke-Hyperdrive -Arguments @('get', $created.id)
        if (!(Confirm-Origin $verified $entry.Template)) { throw 'Created configuration could not be verified.' }
        Write-Output "$currentName $($created.id) CreatedVerified"
    }
} catch {
    Write-Output "$currentName - $failureStatus"
    exit 1
} finally {
    if ($values) { $values.Clear() }
    if ($passwords) { $passwords.Clear() }
}

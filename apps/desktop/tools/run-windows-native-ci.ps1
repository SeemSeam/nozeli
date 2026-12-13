# Hosted runner entry for native qualification and release journeys. Not a product launcher.
[CmdletBinding()]
param(
    [switch] $AsTestUser,
    [string] $NodePath,
    [string] $GitPath,
    [string] $FixtureTemp,
    [string] $ExpectedSid,
    [ValidateSet('Native', 'Reading', 'Update')]
    [string] $Journey = 'Native',
    [string] $Version,
    [string] $EvidenceParent,
    [string] $Target,
    [string] $Original,
    [string] $OriginalZip,
    [string] $TargetZip
)
$ErrorActionPreference = 'Stop'

if ($AsTestUser) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if ($identity.User.Value -ne $ExpectedSid -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Windows native qualification did not start under the dedicated standard user.'
    }
    $env:TEMP = $env:TMP = $FixtureTemp
    $results = Join-Path $FixtureTemp 'results'
    switch ($Journey) {
        'Native' {
            $env:PATH = "$(Split-Path -Parent $NodePath);$(Split-Path -Parent $GitPath);$env:PATH"
            & $NodePath tools/test-suites.mjs windows-native
        }
        'Reading' {
            & $NodePath tests/windows-desktop-reading.mjs $results (Join-Path $Target 'resources\app') (Join-Path $Target 'Nozeli.exe')
        }
        'Update' {
            & $NodePath tests/desktop-auto-update-windows-live.mjs --output $results `
                --original $Original --target $Target --original-zip $OriginalZip --target-zip $TargetZip `
                --scenarios 'success,startup-failure'
        }
    }
    exit $LASTEXITCODE
}

if (-not $env:RUNNER_TEMP) { throw 'This launcher requires a disposable Windows CI runner.' }
$app = Split-Path -Parent $PSScriptRoot
if ($Journey -ne 'Reading') {
    $NodePath = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
}
$suffix = [guid]::NewGuid().ToString('N').Substring(0, 10)
$name = "nzl-$suffix"
if ($Journey -eq 'Native') {
    $GitPath = (Get-Command git.exe -CommandType Application | Select-Object -First 1).Source
    # Cache the locked Electron binary before granting the test account read/execute access.
    & $NodePath -e 'require("electron")'
    if ($LASTEXITCODE -ne 0) { throw "Electron setup failed (exit $LASTEXITCODE)." }
    $FixtureTemp = Join-Path $env:RUNNER_TEMP $name
    $output = Join-Path $app '.test-output'
    $null = New-Item -ItemType Directory -Path $FixtureTemp, $output -Force
    $logBase = Join-Path $FixtureTemp 'suite'
} else {
    $prefix = if ($Journey -eq 'Reading') { 'nzr' } else { 'nzu' }
    if ($EvidenceParent -notmatch "\AC:\\${prefix}-[0-9]+\z" -or $Version -notmatch '\A[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\z') {
        throw 'Release journeys require a package version and a dedicated C: evidence parent for this run ID.'
    }
    # Resolve all release inputs here; the fresh logon does not inherit RUNNER_TEMP.
    $extracted = Join-Path $env:RUNNER_TEMP 'wx'
    $stem = "Nozeli-$Version-windows-x64"
    $Target = Join-Path $extracted $stem
    $inputTrees = @($app, $Target)
    $archives = @()
    if ($Journey -eq 'Reading') {
        $NodePath = Join-Path $Target 'resources\app\runtime\node\node.exe'
    } else {
        $baseline = 'Nozeli-0.1.0-beta.10-windows-x64'
        $Original = Join-Path $extracted $baseline
        $OriginalZip = Join-Path $env:RUNNER_TEMP "b10\$baseline.zip"
        $TargetZip = Join-Path $env:RUNNER_TEMP "nozeli-windows-release\$stem.zip"
        $inputTrees += $Original
        $archives = @($OriginalZip, $TargetZip)
    }
    # Never adopt a previous run's directory. Only the driver creates results.
    $null = New-Item -ItemType Directory -Path $EvidenceParent
    $FixtureTemp = $EvidenceParent
    $logBase = Join-Path $env:RUNNER_TEMP $name
}
$password = ConvertTo-SecureString ("a1!A" + [guid]::NewGuid().ToString('N')) -AsPlainText -Force
$user = New-LocalUser -Name $name -Password $password
try {
    $usersGroup = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')
    if (-not (Get-LocalGroupMember -SID $usersGroup | Where-Object SID -EQ $user.SID)) {
        Add-LocalGroupMember -SID $usersGroup -Member $user
    }
    $sid = $user.SID.Value
    $arguments = "-NoProfile -NonInteractive -File `"$PSCommandPath`" -AsTestUser -NodePath `"$NodePath`" -FixtureTemp `"$FixtureTemp`" -ExpectedSid $sid -Journey $Journey"
    if ($Journey -eq 'Native') {
        & icacls.exe $app /grant "*${sid}:(OI)(CI)(RX)"
        if ($LASTEXITCODE -ne 0) { throw 'Cannot grant access to the CI test inputs.' }
        foreach ($directory in @($FixtureTemp, $output)) {
            & icacls.exe $directory /grant "*${sid}:(OI)(CI)(M)"
            if ($LASTEXITCODE -ne 0) { throw "Cannot grant access to CI scratch: $directory" }
        }
        $arguments += " -GitPath `"$GitPath`""
    } else {
        # Ordinary reports inherit runner read access. Native private roots use
        # protected user-only DACLs; never traverse or re-ACL the resulting tree.
        $runnerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        & icacls.exe $FixtureTemp /inheritance:r /grant "*${sid}:(OI)(CI)(M)" "*${runnerSid}:(OI)(CI)(RX)"
        if ($LASTEXITCODE -ne 0) { throw 'Cannot isolate the release scratch directory.' }

        # Native source leases inspect each ancestor's attributes and security
        # descriptor. Do not grant listing or inheritable access to runner temp.
        foreach ($ancestor in @($env:RUNNER_TEMP, $extracted)) {
            & icacls.exe $ancestor /grant "*${sid}:(RA,RC,S)"
            if ($LASTEXITCODE -ne 0) { throw "Cannot inspect release input ancestor: $ancestor" }
        }
        # A read grant alone would leave inherited group write rights effective.
        foreach ($tree in $inputTrees) {
            & icacls.exe $tree /grant "*${sid}:(OI)(CI)(RX)" /deny "*${sid}:(OI)(CI)(WD,AD,WEA,WA,DE,DC,WDAC,WO)"
            if ($LASTEXITCODE -ne 0) { throw "Cannot restrict release input tree: $tree" }
        }
        foreach ($archive in $archives) {
            & icacls.exe $archive /grant "*${sid}:(R)" /deny "*${sid}:(WD,AD,WEA,WA,DE,WDAC,WO)"
            if ($LASTEXITCODE -ne 0) { throw "Cannot restrict release archive: $archive" }
        }
        $arguments += " -Target `"$Target`""
        if ($Journey -eq 'Update') {
            $arguments += " -Original `"$Original`" -OriginalZip `"$OriginalZip`" -TargetZip `"$TargetZip`""
        }
    }
    $credential = [pscredential]::new("$env:COMPUTERNAME\$name", $password)
    $stdout = "$logBase.out"
    $stderr = "$logBase.err"
    $run = Start-Process -FilePath (Join-Path $PSHOME 'pwsh.exe') -ArgumentList $arguments `
        -Credential $credential -LoadUserProfile -UseNewEnvironment -WorkingDirectory $app `
        -RedirectStandardOutput $stdout -RedirectStandardError $stderr -Wait:($Journey -eq 'Native') -PassThru
    # A failed updater driver may deliberately retain installed descendants.
    # Wait for the driver shell, not those processes, so its failure and report
    # reach the runner and finally still removes the account.
    if ($Journey -ne 'Native') { $run.WaitForExit() }
    Get-Content -LiteralPath $stdout -Encoding utf8
    Get-Content -LiteralPath $stderr -Encoding utf8
    if ($run.ExitCode -ne 0) { throw "Windows $Journey qualification failed (exit $($run.ExitCode))." }
    if ($Journey -ne 'Native') {
        $report = Get-Content -LiteralPath (Join-Path $FixtureTemp 'results\report.json') -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable
        if ($report.ok -isnot [bool] -or -not $report.ok) { throw "Windows $Journey did not report success." }
    }
} finally {
    Remove-LocalUser -SID $user.SID
}

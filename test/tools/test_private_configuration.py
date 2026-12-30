"""Private deployment settings and export boundaries; no credentials or network."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
POWERSHELL = shutil.which("pwsh") or shutil.which("powershell")


@unittest.skipUnless(POWERSHELL, "PowerShell is required for deployment configuration tests")
class PrivateConfigurationTests(unittest.TestCase):
    def run_script(self, script):
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder) / "test.ps1"
            helper = str(ROOT / "deploy/DeploymentSettings.ps1").replace("'", "''")
            file.write_text("$ErrorActionPreference='Stop'\n. '" + helper + "'\n" + script,
                            encoding="utf-8")
            result = subprocess.run([POWERSHELL, "-NoProfile", "-File", str(file)],
                                    capture_output=True, text=True, timeout=30)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            return result.stdout

    def test_user_secrets_are_captured_and_only_expected_sections_are_loaded(self):
        output = self.run_script(r"""
function dotnet {
    $global:LASTEXITCODE=0
    '//BEGIN'
    '{"Deployment:HostName":"weather-host.example","Maintenance:BackfillStart":"2025-01-01","Other:Password":"dummy-do-not-display"}'
    '//END'
}
$settings = Get-StationViewDeploymentSettings -LocalConfigurationPath (Join-Path $PSScriptRoot 'missing.json')
if ($settings['HostName'] -ne 'weather-host.example' -or $settings['Maintenance:BackfillStart'] -ne '2025-01-01' -or $settings.ContainsKey('Other:Password')) { throw 'Incorrect settings.' }
'passed'
""")
        self.assertNotIn("dummy-do-not-display", output)
        self.assertNotIn("weather-host.example", output)

    def test_ignored_local_overrides_take_precedence_and_service_default_is_retained(self):
        self.run_script(r"""
function dotnet { $global:LASTEXITCODE=0; '{"Deployment:HostName":"first.example"}' }
$path = Join-Path $PSScriptRoot 'override.json'
'{"Deployment:HostName":"override.example"}' | Set-Content -LiteralPath $path
$settings = Get-StationViewDeploymentSettings -LocalConfigurationPath $path
if ($settings['HostName'] -ne 'override.example' -or $settings['ServiceName'] -ne 'stationview') { throw 'Overrides failed.' }
""")

    def test_cli_failures_and_malformed_json_do_not_echo_private_input(self):
        self.run_script(r"""
function dotnet { $global:LASTEXITCODE=1; 'dummy-do-not-display' }
try { Get-StationViewDeploymentSettings; throw 'Expected failure.' }
catch { if ($_.Exception.Message -ne 'Unable to read deployment user secrets.') { throw } }
function dotnet { $global:LASTEXITCODE=0; '{dummy-do-not-display}' }
try { Get-StationViewDeploymentSettings; throw 'Expected failure.' }
catch { if ($_.Exception.Message -ne 'Invalid deployment user-secrets JSON.') { throw } }
""")

    def test_missing_target_and_shell_metacharacters_are_rejected(self):
        self.run_script(r"""
$good = @{HostName='weather-host.example';UserName='stationview';RemoteRoot='/srv/stationview';ServiceName='stationview'}
Assert-StationViewDeploymentSettings -Settings $good
foreach ($field in @('HostName','UserName','RemoteRoot','ServiceName')) {
    $bad=$good.Clone(); $bad[$field]='bad;command'
    try { Assert-StationViewDeploymentSettings -Settings $bad; throw 'Expected rejection.' }
    catch { if ($_.Exception.Message -notlike 'Configure a valid deployment target*') { throw } }
}
$bad=$good.Clone(); $bad['RemoteRoot']='/srv/../stationview'
try { Assert-StationViewDeploymentSettings -Settings $bad; throw 'Expected rejection.' }
catch { if ($_.Exception.Message -notlike 'Configure a valid deployment target*') { throw } }
try { Assert-StationViewDeploymentSettings -Settings @{}; throw 'Expected rejection.' }
catch { if ($_.Exception.Message -notlike 'Configure a valid deployment target*') { throw } }
""")

    def test_existing_key_is_required_when_requested(self):
        self.run_script(r"""
$settings=@{HostName='weather-host.example';UserName='stationview';RemoteRoot='/srv/stationview';ServiceName='stationview'}
try { Assert-StationViewDeploymentSettings -Settings $settings -RequireKey; throw 'Expected rejection.' }
catch { if ($_.Exception.Message -notlike 'Configure an existing SSH key*') { throw } }
$settings['KeyPath']=Join-Path $PSScriptRoot 'dummy-key'
Set-Content -LiteralPath $settings['KeyPath'] -Value 'test fixture, not a private key'
Assert-StationViewDeploymentSettings -Settings $settings -RequireKey
""")

    def test_export_allowlist_rejects_traversal_wrong_stations_and_case_changes(self):
        self.run_script(r"""
$allowed=@('TESTSTATION01')
foreach ($name in @('TESTSTATION01-observations.csv','TESTSTATION01-observations.partial.csv')) {
    if (!(Test-StationViewExportFile -FileName $name -AllowedStations $allowed)) { throw 'Valid export rejected.' }
}
foreach ($name in @('../TESTSTATION01-observations.csv','TESTSTATION02-observations.csv','teststation01-observations.csv','TESTSTATION01-observations.csv/extra','C:\TESTSTATION01-observations.csv')) {
    if (Test-StationViewExportFile -FileName $name -AllowedStations $allowed) { throw 'Unsafe export accepted.' }
}
""")


if __name__ == '__main__':
    unittest.main()

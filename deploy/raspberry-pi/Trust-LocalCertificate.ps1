<#
.SYNOPSIS
Trusts a verified local certificate authority for the current Windows account.
.DESCRIPTION
Loads a certificate and checks its SHA-256 fingerprint, validity dates, and CA
basic constraint before adding it to the CurrentUser Root certificate store.
Validation failures throw before the certificate is added.
.PARAMETER CertificatePath
Path to the public CA certificate file to import.
.PARAMETER ExpectedSha256
Expected SHA-256 fingerprint obtained through authenticated SSH. Colon separators
are removed and letters are normalized to uppercase before comparison.
.NOTES
Changes certificate trust for the current account. Does not import a private key.
.OUTPUTS
System.String. Confirmation including the imported certificate thumbprint.
#>
param(
    [Parameter(Mandatory = $true)][string]$CertificatePath,
    [Parameter(Mandatory = $true)][string]$ExpectedSha256
)
$ErrorActionPreference = 'Stop'
# Match a fingerprint obtained over authenticated SSH before adding any trust.
$certificate = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new(
    (Resolve-Path -LiteralPath $CertificatePath).Path)
$actual = $certificate.GetCertHashString([System.Security.Cryptography.HashAlgorithmName]::SHA256)
$expected = $ExpectedSha256.Replace(':', '').ToUpperInvariant()
if ($actual -ne $expected) {
    throw 'CA fingerprint mismatch. Certificate was not trusted.'
}
if ($certificate.NotBefore -gt (Get-Date) -or $certificate.NotAfter -le (Get-Date)) {
    throw 'The CA certificate is not currently valid.'
}
# Basic Constraints (OID 2.5.29.19) must identify this certificate as a CA.
$constraints = $certificate.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.19' }
if (-not $constraints.CertificateAuthority) {
    throw 'The supplied certificate is not a certificate authority.'
}
# Trust applies only to the current Windows account; private keys are never imported.
$store = [System.Security.Cryptography.X509Certificates.X509Store]::new('Root', 'CurrentUser')
try {
    $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
    $store.Add($certificate)
    Write-Output ("Trusted StationView Local CA for this Windows account. Thumbprint: " + $certificate.Thumbprint)
}
finally {
    $store.Close()
    $certificate.Dispose()
}

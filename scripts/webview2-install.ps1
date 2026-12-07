# Microsoft Edge WebView2, which the Tauri build's window needs, installed
# where it is missing (Windows 11 and most Windows 10 have it already). Run
# by the installer (installer.nsh, customInstall): Microsoft's own small
# installer downloaded from Microsoft, its signature checked (valid, and
# Microsoft's), then run silently; it fetches the rest itself. Nothing of
# Microsoft's is carried in Shroudly's installer.
# Exit: the WebView2 installer's own code; 2 no download; 3 not signed by
# Microsoft; 4 the signature check itself could not load.
$ErrorActionPreference = 'Stop'
# Windows PowerShell's own modules first: started from a program that runs
# under PowerShell 7, it inherits a module path where its signature check
# (Microsoft.PowerShell.Security) cannot load.
$env:PSModulePath = (@("$PSHOME\Modules", [Environment]::GetEnvironmentVariable('PSModulePath', 'Machine')) | Where-Object { $_ }) -join ';'
try { Import-Module Microsoft.PowerShell.Security -ErrorAction Stop } catch { exit 4 }
$file = Join-Path $PSScriptRoot 'MicrosoftEdgeWebview2Setup.exe'
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -UseBasicParsing -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $file -TimeoutSec 120
} catch { exit 2 }
$sig = Get-AuthenticodeSignature -FilePath $file
if ($sig.Status -ne 'Valid' -or -not $sig.SignerCertificate -or $sig.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') {
  Remove-Item $file -Force -ErrorAction SilentlyContinue
  exit 3
}
$p = Start-Process -FilePath $file -ArgumentList '/silent', '/install' -Wait -PassThru
Remove-Item $file -Force -ErrorAction SilentlyContinue
exit $p.ExitCode

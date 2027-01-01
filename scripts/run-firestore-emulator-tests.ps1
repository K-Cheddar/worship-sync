[CmdletBinding()]
param(
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateNotNullOrEmpty()]
  [string]$TestCommand
)

$ErrorActionPreference = "Continue"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$knownJbr = "C:\Program Files\Android\Android Studio\jbr"
$pathJava = Get-Command java.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$configuredJavaHome = $env:JAVA_HOME
$configuredJavaExe = if ($configuredJavaHome) { Join-Path $configuredJavaHome "bin\java.exe" } else { "" }
$selectedJavaHome = ""

if ($pathJava) {
  Write-Host "Java found on PATH: $($pathJava.Source)"
} else {
  Write-Host "Java was not found on PATH."
}

if ($configuredJavaExe -and (Test-Path -LiteralPath $configuredJavaExe -PathType Leaf)) {
  $selectedJavaHome = $configuredJavaHome
  Write-Host "Using valid JAVA_HOME: $selectedJavaHome"
} elseif (Test-Path -LiteralPath (Join-Path $knownJbr "bin\java.exe") -PathType Leaf) {
  $selectedJavaHome = $knownJbr
  Write-Host "Using Android Studio Java runtime: $selectedJavaHome"
} elseif ($pathJava) {
  $selectedJavaHome = Split-Path -Parent (Split-Path -Parent $pathJava.Source)
  if (-not (Test-Path -LiteralPath (Join-Path $selectedJavaHome "bin\java.exe") -PathType Leaf)) {
    $selectedJavaHome = ""
  } else {
    Write-Host "Using JAVA_HOME derived from PATH: $selectedJavaHome"
  }
}

if (-not $selectedJavaHome) {
  Write-Error @"
Java was not found in a usable JAVA_HOME, on PATH, or at:
  $knownJbr\bin\java.exe
Install a JDK or Android Studio, then rerun this command. The runner does not install software or change machine-wide settings.
"@
  exit 127
}

$env:JAVA_HOME = $selectedJavaHome
$env:PATH = "$(Join-Path $selectedJavaHome 'bin');$env:PATH"
$env:XDG_CONFIG_HOME = Join-Path $repoRoot ".firebase-cli-appdata"
$env:DOTENV_CONFIG_PATH = "NUL"
$env:CI = "1"
Remove-Item Env:DEBUG -ErrorAction SilentlyContinue

$javaExe = Join-Path $selectedJavaHome "bin\java.exe"
& $javaExe -version
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}

$firebase = Get-Command firebase.cmd -ErrorAction SilentlyContinue
if (-not $firebase) {
  Write-Error "Firebase CLI was not found as firebase.cmd on PATH. Install/configure the repository's Firebase CLI, then rerun this command."
  exit 127
}

Push-Location $repoRoot
try {
  & $firebase.Source emulators:exec --only firestore --project demo-worshipsync $TestCommand
  $testExitCode = $LASTEXITCODE
} finally {
  Pop-Location
}

exit $testExitCode

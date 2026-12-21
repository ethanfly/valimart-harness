<#
.SYNOPSIS
  Fast edit-compile-run loop for OpenCode (Rune) on Windows.

.DESCRIPTION
  Runs `opencode-desktop` with the `dev-fast` profile (`debug = 0` on workspace crates, 64 codegen
  units, `rune` at `-O2`; note Windows MSVC still writes a PDB for std/CRT), skips optional stories
  and the office feature crate via `--no-default-features --features knobs`, externalizes
  non-English locales via `OPENCODE_RUNE_BUNDLE_I18N=1` (~8 MiB less `.rdata` per relink while
  keeping all locales available at runtime), and enables plugin hot reload (`--plugin-hot`).

  Pass `-Sccache` (or `OPENCODE_DEV_SCCACHE=1`) when using `sccache >= 0.21` across multiple
  git worktrees: remaps the worktree root to `/w` via a Cargo `--config` TOML array (preserving
  hybrid static-CRT flags and paths containing spaces) and sets `SCCACHE_BASEDIRS` while keeping
  `CARGO_MANIFEST_DIR` / `CARGO_MANIFEST_PATH` verbatim so live plugin loading stays worktree-local.

.EXAMPLE
  pwsh scripts/dev-fast.ps1
  pwsh scripts/dev-fast.ps1 -Sccache
  pwsh scripts/dev-fast.ps1 --server http://127.0.0.1:4096
  pwsh scripts/dev-fast.ps1 -Office
#>
param(
  [switch]$Office,
  [switch]$Sccache
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Split-Path $PSScriptRoot -Parent)).Path.TrimEnd('\', '/')
$features = if ($Office -or $env:OPENCODE_DEV_OFFICE -eq '1') { 'knobs,office' } else { 'knobs' }
# Keep build-time plugin embedding available when an env override requires it (matches dev.sh).
$buildChannel = $env:OPENCODE_RUNE_BUILD_CHANNEL
if ($env:OPENCODE_RUNE_EMBED_PLUGINS -eq '1' -or $env:OPENCODE_RUNE_PACKAGED -eq '1' -or (-not [string]::IsNullOrEmpty($buildChannel) -and $buildChannel -cne 'local')) {
  $features = "$features,embed-plugins"
}
$useSccache = $Sccache -or $env:OPENCODE_DEV_SCCACHE -eq '1'

$cargoArgs = @('run', '--profile', 'dev-fast', '-p', 'opencode-desktop', '--no-default-features', '--features', $features)

$hadBundleI18n = Test-Path Env:OPENCODE_RUNE_BUNDLE_I18N
$prevBundleI18n = if ($hadBundleI18n) { $env:OPENCODE_RUNE_BUNDLE_I18N } else { $null }
$setBundleI18n = $false
$sccacheState = $null
$previousPath = $env:PATH
$previousCli = $env:OPENCODE_DESKTOP_CLI_DEV

Push-Location $root
try {
  $sourceCli = Join-Path (Split-Path $root -Parent) 'cli'
  if (!$previousCli -and (Test-Path -LiteralPath (Join-Path $sourceCli 'src/index.ts')) -and
      !$env:OPENCODE_RUNE_PACKAGED -and $Args -notcontains '--server') {
    $env:OPENCODE_DESKTOP_CLI_DEV = $sourceCli
  }
  if ($env:OPENCODE_DESKTOP_CLI_DEV -and !(Get-Command bun.exe -ErrorAction SilentlyContinue)) {
    # npm 安装的 Bun 可能只有脚本入口，Rust 启动后台服务需要找到实际的 bun.exe。
    $executable = & bun -e 'console.log(process.execPath)'
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $executable -PathType Leaf)) {
      throw 'Cannot resolve the Bun executable for the development CLI.'
    }
    $env:PATH = (Split-Path $executable -Parent) + [IO.Path]::PathSeparator + $previousPath
  }
  if ([string]::IsNullOrEmpty($env:OPENCODE_RUNE_BUNDLE_I18N)) {
    $env:OPENCODE_RUNE_BUNDLE_I18N = '1'
    $setBundleI18n = $true
  }

  if ($useSccache) {
    . (Join-Path $PSScriptRoot 'cargo-sccache.ps1')
    $sc = Resolve-CargoSccache -Caller 'dev-fast' -Remaps @(@{ From = $root; To = '/w' })
    $sccacheState = Enter-CargoSccacheEnv -Config $sc
    if ($sc.Rustflags.Count -gt 0) {
      # Serialize as a TOML basic string inside an array so spaces and backslashes never split.
      $escaped = ($sc.Rustflags | ForEach-Object { Format-TomlString $_ }) -join ','
      $tripleKey = Format-TomlKey $sc.HostTriple
      $cargoArgs += @('--config', "target.$tripleKey.rustflags=[$escaped]")
    }
  }

  $cargoArgs += @('--', '--live', '--plugin-hot') + $Args
  & cargo @cargoArgs
  exit $LASTEXITCODE
} finally {
  $env:PATH = $previousPath
  $env:OPENCODE_DESKTOP_CLI_DEV = $previousCli
  Pop-Location
  if ($setBundleI18n) {
    if ($hadBundleI18n) {
      $env:OPENCODE_RUNE_BUNDLE_I18N = $prevBundleI18n
    } else {
      Remove-Item Env:OPENCODE_RUNE_BUNDLE_I18N -ErrorAction SilentlyContinue
    }
  }
  if ($null -ne $sccacheState) {
    Exit-CargoSccacheEnv -State $sccacheState
  }
}

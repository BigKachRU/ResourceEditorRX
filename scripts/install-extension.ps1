[CmdletBinding()]
param(
  [string[]]$CodePath = @(),
  [string[]]$Profile = @(),
  [string]$NodePath = '',
  [switch]$SkipDependencies,
  [switch]$SkipBuild,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$extensionRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$repositoryRoot = Resolve-Path (Join-Path $extensionRoot '..\..\..')
$defaultNodeRoot = Join-Path $repositoryRoot '.ds\.tools\node'
$vsixPath = Join-Path $extensionRoot 'dist\ResourceEditorRX.vsix'

function Add-PathPrefix {
  param([string]$PathToAdd)

  if (-not [string]::IsNullOrWhiteSpace($PathToAdd) -and (Test-Path -LiteralPath $PathToAdd)) {
    $env:PATH = "$PathToAdd;$env:PATH"
  }
}

function Resolve-NodeBin {
  if (-not [string]::IsNullOrWhiteSpace($NodePath)) {
    $resolvedNodePath = Resolve-Path $NodePath
    $nodeItem = Get-Item -LiteralPath $resolvedNodePath
    if ($nodeItem.PSIsContainer) {
      return $nodeItem.FullName
    }

    return $nodeItem.DirectoryName
  }

  $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
  if ($nodeCommand) {
    return Split-Path -Parent $nodeCommand.Source
  }

  if (Test-Path -LiteralPath $defaultNodeRoot) {
    $portableNode = Get-ChildItem -LiteralPath $defaultNodeRoot -Directory -Filter 'node-*-win-x64' |
      Sort-Object Name -Descending |
      Select-Object -First 1

    if ($portableNode) {
      return $portableNode.FullName
    }
  }

  throw 'Node.js не найден. Передайте -NodePath или установите portable Node в .ds\.tools\node.'
}

function Resolve-CodeCommands {
  $resolvedCommands = New-Object System.Collections.Generic.List[string]

  foreach ($path in $CodePath) {
    if ([string]::IsNullOrWhiteSpace($path)) {
      continue
    }

    $resolvedCommands.Add((Resolve-Path $path).Path)
  }

  foreach ($commandName in @('code', 'code-insiders', 'codium')) {
    $command = Get-Command $commandName -ErrorAction SilentlyContinue
    if ($command) {
      $resolvedCommands.Add($command.Source)
    }
  }

  $knownPaths = @(
    "$env:LOCALAPPDATA\Programs\Microsoft VS Code\bin\code.cmd",
    "$env:LOCALAPPDATA\Programs\Microsoft VS Code Insiders\bin\code-insiders.cmd",
    "$env:LOCALAPPDATA\Programs\VSCodium\bin\codium.cmd",
    "$env:ProgramFiles\Microsoft VS Code\bin\code.cmd",
    "${env:ProgramFiles(x86)}\Microsoft VS Code\bin\code.cmd"
  )

  foreach ($knownPath in $knownPaths) {
    if (Test-Path -LiteralPath $knownPath) {
      $resolvedCommands.Add($knownPath)
    }
  }

  $uniqueCommands = $resolvedCommands |
    Where-Object { -not [string]::IsNullOrWhiteSpace($_) } |
    Select-Object -Unique

  if (-not $uniqueCommands) {
    throw 'VS Code CLI не найден. Передайте путь через -CodePath.'
  }

  return $uniqueCommands
}

function Invoke-CheckedCommand {
  param(
    [string]$Command,
    [string[]]$Arguments
  )

  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw "Команда завершилась с кодом $LASTEXITCODE`: $Command $($Arguments -join ' ')"
  }
}

function Install-Vsix {
  param(
    [string]$CodeCommand,
    [string]$TargetProfile
  )

  $arguments = @('--install-extension', $vsixPath, '--force')
  if (-not [string]::IsNullOrWhiteSpace($TargetProfile)) {
    $arguments = @('--profile', $TargetProfile) + $arguments
  }

  if ($DryRun) {
    Write-Host "DryRun: $CodeCommand $($arguments -join ' ')"
    return
  }

  Write-Host "Установка в $CodeCommand $TargetProfile"
  Invoke-CheckedCommand -Command $CodeCommand -Arguments $arguments
}

Set-Location $extensionRoot

$nodeBin = Resolve-NodeBin
Add-PathPrefix -PathToAdd $nodeBin

if (-not $SkipDependencies -and -not (Test-Path -LiteralPath (Join-Path $extensionRoot 'node_modules'))) {
  Invoke-CheckedCommand -Command 'npm' -Arguments @('ci')
}

if (-not $SkipBuild) {
  Invoke-CheckedCommand -Command 'npm' -Arguments @('run', 'compile')
  Invoke-CheckedCommand -Command 'npm' -Arguments @('run', 'package:vsix')
}

if (-not (Test-Path -LiteralPath $vsixPath)) {
  throw "VSIX не найден: $vsixPath"
}

$codeCommands = Resolve-CodeCommands
foreach ($codeCommand in $codeCommands) {
  if ($Profile.Count -eq 0) {
    Install-Vsix -CodeCommand $codeCommand -TargetProfile ''
    continue
  }

  foreach ($profileName in $Profile) {
    Install-Vsix -CodeCommand $codeCommand -TargetProfile $profileName
  }
}

Write-Host "Готово: $vsixPath"

# =====================================================================
#  deploy.ps1 —— 本地一键部署（Windows / PowerShell 5.1+）
# ---------------------------------------------------------------------
#  日常更新：  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1
#  只验包：    ... -DryRun            (打包+SHA256，不上传)
#  回滚：      ... -Rollback
#  首次/重置： ... -InitData          (用包内 runtime 覆盖线上数据)
#  迁移旧数据：... -Cleanup 后 ... -SeedFrom /opt/pvp-beta-seed-runtime
#  清理旧版：  ... -Cleanup           (任务 C，本阶段不执行)
#
#  密码只从环境变量 RP 读，绝不写进仓库/命令行/日志。
#  上传/远端执行走 scripts/pvp_ssh.py（paramiko），不依赖 scp 交互输入密码。
#
#  流程：校验(git/百科/幂等) -> 打包(dist/...tar.gz+SHA256) -> SFTP 上传
#        -> 远端 scripts/remote-deploy.sh -> 公网健康检查(version 匹配) -> 失败自动回滚
# =====================================================================
[CmdletBinding()]
param(
  [switch]$SkipTests,     # 跳过 wiki-check / test-b1
  [switch]$DryRun,        # 只打包，不上传不部署
  [switch]$Rollback,      # 切回上一个 release 并重启
  [switch]$InitData,      # 首次/重置：用随包 runtime 覆盖线上数据（先自动备份）
  [switch]$Cleanup,       # 任务 C：备份并删除 /opt/Debug-lite 与 /opt/pvp-debug-lite
  [string]$SeedFrom = '', # 首次/重置时的数据来源（服务器上的 runtime 目录，缺省用随包 runtime）
  [switch]$AllowDirty     # 工作区有未提交改动时继续（默认要确认）
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

# ------------------------------------------------------------ 固定参数
$Root        = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$RemoteHost  = '47.109.65.6'
$RemotePort  = 22
$RemoteUser  = 'root'
$RemoteApp   = '/opt/pvp-beta'
$RemoteIn    = '/opt/pvp-beta-incoming'
$RemoteSvc   = 'pvp-beta.service'
$HealthUrl   = 'http://47.109.65.6:3456/api/v1/health'
$HealthTimeoutSec = 90
$KeepReleases = 3
$SshPy       = Join-Path $Root 'scripts\pvp_ssh.py'

function Write-Step([string]$msg) { Write-Host ''; Write-Host "==> $msg" -ForegroundColor Cyan }
function Write-Info([string]$msg) { Write-Host "    $msg" }
function Write-Warn2([string]$msg) { Write-Host "    [warn] $msg" -ForegroundColor Yellow }

function Fail([string]$msg) { throw "[deploy] $msg" }

function Invoke-Native {
  param([string]$Exe, [string[]]$ArgList, [string]$What)
  & $Exe @ArgList
  $code = $LASTEXITCODE
  if ($code -ne 0) { Fail "$What 失败（exit $code）" }
}

# ------------------------------------------------------------ 版本/时间
function Get-ReleaseInfo {
  $file = Join-Path $Root 'server\data\version.json'
  if (-not (Test-Path -LiteralPath $file)) { Fail "缺少版本单一来源：$file" }
  $j = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
  if (-not $j.version) { Fail "$file 缺少 version 字段" }
  if ($j.version -notmatch '^[0-9A-Za-z._-]+$') { Fail "版本号含非法字符：$($j.version)" }
  $chan = 'beta'
  if ($j.channel) { $chan = [string]$j.channel }
  $bat = $null
  if ($j.buildAt) { $bat = [string]$j.buildAt }
  return [pscustomobject]@{
    Version = [string]$j.version
    Channel = $chan
    BuildAt = $bat
  }
}

# ------------------------------------------------------------ 工具检查
function Resolve-Python {
  $cands = @(
    @{ Exe = 'python'; Args = @() },
    @{ Exe = 'py'; Args = @('-3') }
  )
  foreach ($c in $cands) {
    $cmd = Get-Command $c.Exe -ErrorAction SilentlyContinue
    if (-not $cmd) { continue }
    $pyArgs = [string[]]$c.Args
    try { & $cmd.Source @pyArgs -c "import paramiko" 2>$null | Out-Null } catch { continue }
    if ($LASTEXITCODE -eq 0) { return [pscustomobject]@{ Exe = $cmd.Source; Args = $pyArgs } }
  }
  Fail '找不到可用的 python + paramiko（需要 Python 3 和 paramiko 包）'
}

function Invoke-PySsh {
  param([string[]]$ArgList, [string]$What)
  $pyArgs = @($script:Py.Args) + @($SshPy) + @($ArgList)
  # 用 Out-Host 把远端输出实时显示，同时让函数的返回值只有退出码（否则输出会串进 $rc）
  & $script:Py.Exe @pyArgs | Out-Host
  $code = $LASTEXITCODE
  return $code
}

function Invoke-Remote([string]$Command, [string]$What, [switch]$AllowNonZero) {
  $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($Command))
  Write-Info "ssh: $What"
  $code = Invoke-PySsh -ArgList @('run', '--host', $RemoteHost, '--port', "$RemotePort", '--user', $RemoteUser, '--command-b64', $b64) -What $What
  if ($code -ne 0 -and -not $AllowNonZero) { Fail "$What 失败（远端 exit $code）" }
  return $code
}

function Send-RemoteFile([string]$Local, [string]$Remote, [string]$Sha256, [string]$What) {
  $sshArgs = @('upload', '--host', $RemoteHost, '--port', "$RemotePort", '--user', $RemoteUser, '--local', $Local, '--remote', $Remote)
  if ($Sha256) { $sshArgs += @('--sha256', $Sha256) }
  Write-Info "sftp: $What -> $Remote"
  $code = Invoke-PySsh -ArgList $sshArgs -What $What
  if ($code -ne 0) { Fail "$What 失败（exit $code）" }
}

# ------------------------------------------------------------ 健康检查
function Get-Health([string]$ExpectVersion, [int]$TimeoutSec) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  $last = [pscustomobject]@{ Ok = $false; Code = '000'; Version = ''; Body = '' }
  while ((Get-Date) -lt $deadline) {
    $code = '000'; $body = ''
    try {
      if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
        $code = ((& curl.exe -s -m 5 -o NUL -w '%{http_code}' $HealthUrl) -join '').Trim()
        $body = ((& curl.exe -s -m 5 $HealthUrl) -join "`n").Trim()
      } else {
        $resp = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 5
        $code = [string]$resp.StatusCode
        $body = [string]$resp.Content
      }
    } catch { $code = '000'; $body = '' }

    $ver = ''
    $ok = $false
    if ($code -eq '200' -and $body) {
      try {
        $j = $body | ConvertFrom-Json
        if ($j.ok -and $j.data -and $j.data.status -eq 'ok') {
          $ver = [string]$j.data.version
          $ok = $true
          if ($ExpectVersion -and $ver -ne $ExpectVersion) { $ok = $false }
        }
      } catch { $ok = $false }
    }
    $last = [pscustomobject]@{ Ok = $ok; Code = $code; Version = $ver; Body = $body }
    if ($ok) { return $last }
    Start-Sleep -Seconds 2
  }
  return $last
}

# ------------------------------------------------------------ 打包
$script:SkipDirNames = @('logs', 'node_modules', '.git', 'dist', 'coverage')
$script:SkipFilePatterns = @('*.log', '*.corrupt*', '*.tgz', '.tmp-*', 'dev-roster*')

function Test-SkipDir([string]$name) {
  if ($name -eq '') { return $true }
  if ($name.StartsWith('_')) { return $true }            # _review / _e2e / _qm-edge-a / _archive …
  if ($name -like 'backup-*') { return $true }           # runtime/backup-2026…
  return ($script:SkipDirNames -contains $name)
}

function Test-SkipFile([string]$name) {
  if ($name.StartsWith('_')) { return $true }            # tools/_xxx.cjs 等一次性临时脚本
  if ($name -eq 'sessions.json' -or $name -eq 'lock') { return $true }
  foreach ($p in $script:SkipFilePatterns) { if ($name -like $p) { return $true } }
  return $false
}

function Copy-Tree([string]$Src, [string]$Dst) {
  New-Item -ItemType Directory -Force -Path $Dst | Out-Null
  foreach ($item in Get-ChildItem -LiteralPath $Src -Force) {
    if ($item.PSIsContainer) {
      if (Test-SkipDir $item.Name) { continue }
      Copy-Tree -Src $item.FullName -Dst (Join-Path $Dst $item.Name)
    } else {
      if (Test-SkipFile $item.Name) { continue }
      Copy-Item -LiteralPath $item.FullName -Destination (Join-Path $Dst $item.Name) -Force
    }
  }
}

function New-Package([pscustomobject]$Rel, [string]$Stamp) {
  $dist = Join-Path $Root 'dist'
  New-Item -ItemType Directory -Force -Path $dist | Out-Null
  $stage = Join-Path $dist "_stage-$Stamp"
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $stage | Out-Null

  Write-Step "打包（staging: dist/_stage-$Stamp）"

  # 代码（不含测试脚手架/依赖/日志）
  foreach ($d in @('server', 'public', 'assets', 'shared', 'tools', 'scripts', 'deploy')) {
    $src = Join-Path $Root $d
    if (Test-Path -LiteralPath $src) {
      Write-Info "copy $d/"
      Copy-Tree -Src $src -Dst (Join-Path $stage $d)
    }
  }
  foreach ($f in @('package.json', 'README.md')) {
    $src = Join-Path $Root $f
    if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $stage $f) -Force }
  }

  # 随包 runtime 数据（首次部署要用；后续更新由 remote-deploy.sh 忽略）
  $rt = Join-Path $Root 'runtime'
  if (Test-Path -LiteralPath $rt) {
    foreach ($sub in @('players', 'snapshots', 'journal')) {
      $src = Join-Path $rt $sub
      if (Test-Path -LiteralPath $src) {
        Write-Info "copy runtime/$sub/"
        Copy-Tree -Src $src -Dst (Join-Path $stage "runtime\$sub")
      }
    }
    $idx = Join-Path $rt 'index.json'
    if (Test-Path -LiteralPath $idx) {
      New-Item -ItemType Directory -Force -Path (Join-Path $stage 'runtime') | Out-Null
      Copy-Item -LiteralPath $idx -Destination (Join-Path $stage 'runtime\index.json') -Force
    }
  } else {
    Write-Warn2 "没有 runtime/ 目录：包内将不含初始数据（首次部署需要 -InitData 或 --seed-from）"
  }

  # 包内版本文件重写 buildAt = 本次打包时刻（仓库里的 version.json 不动）
  $buildAt = [DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
  $gitSha = ''
  try { $gitSha = (& git -C $Root rev-parse --short HEAD 2>$null | Select-Object -First 1) } catch { }
  $verObj = [ordered]@{
    version = $Rel.Version
    channel = $Rel.Channel
    buildAt = $buildAt
  }
  $verPath = Join-Path $stage 'server\data\version.json'
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $verPath) | Out-Null
  # 必须无 BOM：server/version.js 用 JSON.parse 读，BOM 会让它退回 0.0.0
  [System.IO.File]::WriteAllText($verPath, ($verObj | ConvertTo-Json),
    (New-Object System.Text.UTF8Encoding($false)))

  # 构建信息（运维排查用，不参与运行逻辑）
  $buildInfo = [ordered]@{
    version = $Rel.Version
    channel = $Rel.Channel
    buildAt = $buildAt
    gitCommit = $gitSha
    gitDirty = (@(git -C $Root status --porcelain).Count -gt 0)
    packagedBy = $env:USERNAME
    packagedAt = $buildAt
  }
  [System.IO.File]::WriteAllText((Join-Path $stage 'build-info.json'), ($buildInfo | ConvertTo-Json),
    (New-Object System.Text.UTF8Encoding($false)))

  # tar.gz（条目相对包根：./server/...；远端直接解到 release 目录）
  $archiveName = "pvp-beta-$($Rel.Version)-$Stamp.tar.gz"
  $archive = Join-Path $dist $archiveName
  if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive -Force }
  Write-Step "压缩 -> dist/$archiveName"
  $tarCmd = Get-Command tar.exe -ErrorAction SilentlyContinue
  if (-not $tarCmd) { $tarCmd = Get-Command tar -ErrorAction SilentlyContinue }
  if (-not $tarCmd) { Fail '系统没有 tar（Windows 10+ 自带 bsdtar）' }
  & $tarCmd.Source -czf $archive -C $stage .
  if ($LASTEXITCODE -ne 0) { Fail "tar 打包失败（exit $LASTEXITCODE）" }

  $hash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
  $shaFile = "$archive.sha256"
  "$hash  $archiveName" | Set-Content -LiteralPath $shaFile -Encoding ASCII

  # 内容清单（同时落盘 dist/<name>.manifest.txt）
  $files = @(Get-ChildItem -LiteralPath $stage -Recurse -File)
  $total = ($files | Measure-Object -Property Length -Sum).Sum
  $lines = New-Object System.Collections.Generic.List[string]
  $lines.Add("# pvp-beta package manifest")
  $lines.Add("version: $($Rel.Version)  channel: $($Rel.Channel)  buildAt: $buildAt")
  $lines.Add("archive: $archiveName")
  $lines.Add("sha256:  $hash")
  $lines.Add("files:   $($files.Count)  rawBytes: $total")
  $lines.Add('')
  foreach ($f in $files) {
    $rel = $f.FullName.Substring($stage.Length + 1).Replace('\', '/')
    $lines.Add(("{0}`t{1}" -f $rel, $f.Length))
  }
  $manifest = "$archive.manifest.txt"
  $lines | Set-Content -LiteralPath $manifest -Encoding UTF8

  # 顶层摘要（给终端看）
  $top = @{}
  foreach ($f in $files) {
    $rel = $f.FullName.Substring($stage.Length + 1)
    $head = $rel.Split('\')[0]
    if (-not $top.ContainsKey($head)) { $top[$head] = [pscustomobject]@{ Files = 0; Bytes = [int64]0 } }
    $top[$head].Files += 1
    $top[$head].Bytes += $f.Length
  }
  Write-Host ''
  Write-Host ("{0,-24} {1,8}  {2,12}" -f 'top-level', 'files', 'size') -ForegroundColor DarkGray
  foreach ($k in ($top.Keys | Sort-Object)) {
    Write-Host ("{0,-24} {1,8}  {2,12:N1} MB" -f $k, $top[$k].Files, ($top[$k].Bytes / 1MB))
  }
  $archiveLen = (Get-Item -LiteralPath $archive).Length
  Write-Host ''
  Write-Info ("archive : dist\{0}  ({1:N1} MB)" -f $archiveName, ($archiveLen / 1MB))
  Write-Info ("sha256  : {0}" -f $hash)
  Write-Info ("raw     : {0:N1} MB / {1} files" -f ($total / 1MB), $files.Count)
  Write-Info ("manifest: dist\{0}.manifest.txt" -f $archiveName)

  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue

  return [pscustomobject]@{
    Archive = $archive; ArchiveName = $archiveName; Sha256 = $hash
    RawBytes = $total; RawFiles = $files.Count; ArchiveBytes = $archiveLen
    BuildAt = $buildAt; Manifest = $manifest
  }
}

# ------------------------------------------------------------ 远端脚本
function Send-RemoteScript {
  # 远端 bash 不认 CRLF：显式转 LF 再上传（临时文件只含脚本内容，不含任何密码）
  $src = Join-Path $Root 'scripts\remote-deploy.sh'
  if (-not (Test-Path -LiteralPath $src)) { Fail "缺少 $src" }
  $text = [System.IO.File]::ReadAllText($src) -replace "`r`n", "`n"
  $tmp = Join-Path $env:TEMP ("pvp-remote-deploy-" + [Guid]::NewGuid().ToString('N') + ".sh")
  [System.IO.File]::WriteAllText($tmp, $text, (New-Object System.Text.UTF8Encoding($false)))
  try {
    Send-RemoteFile -Local $tmp -Remote "$RemoteIn/remote-deploy.sh" -Sha256 $null -What '上传 remote-deploy.sh'
  } finally {
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  }
  Invoke-Remote -Command "chmod +x $RemoteIn/remote-deploy.sh" -What 'chmod remote-deploy.sh' | Out-Null
}

# =====================================================================
#  主流程
# =====================================================================

Write-Host ''
Write-Host 'PVP Debug-Lite Beta 部署' -ForegroundColor Green
Write-Host "  root   : $Root"
Write-Host "  target : $RemoteUser@$RemoteHost  ($RemoteApp)"
Write-Host "  health : $HealthUrl"

$rel = Get-ReleaseInfo
Write-Info "version: $($rel.Version)  channel: $($rel.Channel)"

# ---- 只读模式：清理（任务 C）
if ($Cleanup) {
  if (-not $env:RP) { Fail '缺少环境变量 RP（SSH 密码），本阶段不写任何文件' }
  $env:PVP_SSH_PASSWORD = $env:RP
  $script:Py = Resolve-Python
  Write-Step '远端清理旧 debug 版（先备份到 /opt/_backup-before-beta-<ts>.tar.gz）'
  Invoke-Remote -Command "mkdir -p $RemoteIn" -What '创建 incoming 目录' | Out-Null
  Send-RemoteScript
  $rc = Invoke-Remote -Command "bash $RemoteIn/remote-deploy.sh --cleanup-old" -What '清理旧版本' -AllowNonZero
  if ($rc -ne 0) { Fail "清理失败（exit $rc）" }
  Write-Host ''
  Write-Host '清理完成（/opt/node-v24.22.3-linux-x64 保留）' -ForegroundColor Green
  return
}

# ---- 回滚
if ($Rollback) {
  if (-not $env:RP) { Fail '缺少环境变量 RP（SSH 密码）' }
  $env:PVP_SSH_PASSWORD = $env:RP
  $script:Py = Resolve-Python
  Write-Step '回滚到上一个 release'
  Invoke-Remote -Command "mkdir -p $RemoteIn" -What '创建 incoming 目录' | Out-Null
  Send-RemoteScript
  $rc = Invoke-Remote -Command "bash $RemoteIn/remote-deploy.sh --rollback" -What '远端回滚' -AllowNonZero
  if ($rc -ne 0) { Fail "回滚失败（exit $rc）" }
  $h = Get-Health -ExpectVersion '' -TimeoutSec $HealthTimeoutSec
  if (-not $h.Ok) { Fail "回滚后健康检查失败：HTTP $($h.Code) version=$($h.Version)" }
  Write-Host ''
  Write-Host "回滚完成，当前版本 $($h.Version)（HTTP $($h.Code)）" -ForegroundColor Green
  return
}

# ---- a. 校验
Write-Step 'a. 校验'
$dirty = @(& git -C $Root status --porcelain)
if ($dirty.Count -gt 0) {
  Write-Warn2 "工作区有 $($dirty.Count) 个未提交改动："
  $dirty | Select-Object -First 12 | ForEach-Object { Write-Host "      $_" -ForegroundColor DarkYellow }
  if (-not $AllowDirty) {
    $ans = Read-Host '    继续打包/部署？输入 y 继续，其它键中止'
    if ($ans -notmatch '^(y|yes|Y|YES)$') { Fail '工作区不干净，已中止（提交后重试，或加 -AllowDirty）' }
  } else {
    Write-Warn2 '已指定 -AllowDirty：继续（包内会是未提交的工作区状态）'
  }
} else {
  Write-Info 'git status 干净'
}

if (-not $SkipTests) {
  Write-Step 'a2. 百科数值一致性（node tools/wiki-check.mjs）'
  Invoke-Native -Exe 'node' -ArgList @((Join-Path $Root 'tools\wiki-check.mjs')) -What 'wiki-check'
  Write-Step 'a3. journal 幂等（node tools/test-b1-idempotency.cjs）'
  Invoke-Native -Exe 'node' -ArgList @((Join-Path $Root 'tools\test-b1-idempotency.cjs')) -What 'test-b1-idempotency'
} else {
  Write-Warn2 '-SkipTests：跳过 wiki-check 与 test-b1'
}

# ---- b. 打包
$stamp = [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')
$pkg = New-Package -Rel $rel -Stamp $stamp

if ($DryRun) {
  Write-Host ''
  Write-Host 'DryRun：只打包，未上传、未部署。' -ForegroundColor Yellow
  Write-Info "包文件 : $($pkg.Archive)"
  Write-Info "SHA256 : $($pkg.Sha256)"
  Write-Info "清单   : $($pkg.Manifest)"
  Write-Info "远端将执行：bash $RemoteIn/remote-deploy.sh --archive $RemoteIn/$($pkg.ArchiveName) --version $($rel.Version) --ts $stamp --sha256 $($pkg.Sha256)"
  Write-Info "健康检查：$HealthUrl  (期望 version=$($rel.Version))"
  return
}

# ---- c/d/e. 上传 + 远端部署 + 健康检查
if (-not $env:RP) { Fail '缺少环境变量 RP（SSH 密码）；密码只从环境变量读，不落盘' }
$env:PVP_SSH_PASSWORD = $env:RP
$script:Py = Resolve-Python
Write-Info "python : $($script:Py.Exe) $($script:Py.Args -join ' ')"

Write-Step 'c. 上传'
Invoke-Remote -Command "mkdir -p $RemoteIn" -What '创建 incoming 目录' | Out-Null
$remoteArchive = "$RemoteIn/$($pkg.ArchiveName)"
Send-RemoteFile -Local $pkg.Archive -Remote $remoteArchive -Sha256 $pkg.Sha256 -What '上传 package'
Send-RemoteScript

Write-Step 'd. 远端部署（scripts/remote-deploy.sh）'
$remoteCmd = "bash $RemoteIn/remote-deploy.sh --archive $remoteArchive --version $($rel.Version) --ts $stamp --sha256 $($pkg.Sha256)"
if ($InitData) { $remoteCmd += ' --init-data'; Write-Warn2 '-InitData：远端会用包内 runtime 覆盖线上数据（已自动备份）' }
if ($SeedFrom) {
  if ($SeedFrom -notmatch '^/[A-Za-z0-9._/-]+$') { Fail "-SeedFrom 必须是绝对路径：$SeedFrom" }
  $remoteCmd += " --seed-from $SeedFrom"
  Write-Warn2 "-SeedFrom：首次/重置的数据来源 = $SeedFrom"
}
$rc = Invoke-Remote -Command $remoteCmd -What '远端部署' -AllowNonZero

if ($rc -eq 3 -or $rc -eq 4) {
  Write-Host ''
  if ($rc -eq 3) {
    Write-Host '远端报告：健康检查失败，已自动回滚到上一个 release。' -ForegroundColor Red
    $h = Get-Health -ExpectVersion '' -TimeoutSec 15
    Write-Info "当前健康：HTTP $($h.Code) version=$($h.Version)"
  } else {
    Write-Host '远端报告：首次部署失败且没有上一版本可回滚（服务已停）。' -ForegroundColor Red
  }
  exit $rc
}
if ($rc -ne 0) {
  Write-Host ''
  Write-Host "远端部署失败（exit $rc），尝试自动回滚…" -ForegroundColor Red
  $rb = Invoke-Remote -Command "bash $RemoteIn/remote-deploy.sh --rollback" -What '自动回滚' -AllowNonZero
  if ($rb -ne 0) { Fail "远端部署失败且回滚也失败（deploy=$rc rollback=$rb）" }
  Fail "部署失败，已回滚（deploy exit $rc）"
}

Write-Step 'e. 健康检查'
$h = Get-Health -ExpectVersion $rel.Version -TimeoutSec $HealthTimeoutSec
if (-not $h.Ok) {
  Write-Host ''
  Write-Host "健康检查失败：HTTP $($h.Code) version=$($h.Version)（期望 $($rel.Version)）" -ForegroundColor Red
  Write-Host '触发自动回滚…' -ForegroundColor Red
  $rb = Invoke-Remote -Command "bash $RemoteIn/remote-deploy.sh --rollback" -What '自动回滚' -AllowNonZero
  if ($rb -ne 0) { Fail "健康检查失败且回滚失败（rollback exit $rb）" }
  $h2 = Get-Health -ExpectVersion '' -TimeoutSec 20
  Write-Info "回滚后：HTTP $($h2.Code) version=$($h2.Version)"
  Fail "部署版本 $($rel.Version) 健康检查失败，已回滚"
}

Write-Host ''
Write-Host "部署成功：$($rel.Version)（HTTP $($h.Code)）" -ForegroundColor Green
Write-Info "release: $RemoteApp/releases/$($rel.Version)-$stamp"
Write-Info "current: $RemoteApp/current"
Write-Info "日志   : journalctl -u $RemoteSvc -f   /   $RemoteApp/logs/stderr.log"

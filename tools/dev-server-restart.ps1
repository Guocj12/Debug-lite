# tools/dev-server-restart.ps1 —— 手动重启开发服务（**不会自动触发**，只在人手动调用时执行）
#
# 用法（在你自己的终端里跑，我在会话里不会自己调）：
#   pwsh -File tools\dev-server-restart.ps1
#   pwsh -File tools\dev-server-restart.ps1 -NoAiPlayer          # 只给 DL_DEV_ROSTER=1
#   pwsh -File tools\dev-server-restart.ps1 -Wait 45            # 起完最多等 45s 直到 /health 通
#
# 背景：回放索引与帧缓存都在进程内存里（2026-11-21 起的「索引 + 按需重算」），
#   重启 → 旧回放 id 全部失效（读旧 id 得到 404 unknown_replay / 410 replay_index_pruned）。
#   批量跑完想保留可点的回放，就不要重启；确实要重启时用这个脚本，别用别的包装。
#
# 注意：本脚本只做「停 3000 端口上的旧进程 → 用固定环境变量起 node server/index.js → 等健康」，
#   不改任何数据、不 seed、不跑对局。

param(
  [string]$Base = 'http://127.0.0.1:3000',
  [switch]$NoAiPlayer,
  [int]$Wait = 60
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $root 'server\index.js'))) { throw "找不到 $root\server\index.js（请在工程根目录内调用）" }

$listener = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listener) {
  Write-Host "[restart] 停掉旧进程 pid=$($listener.OwningProcess)"
  Stop-Process -Id $listener.OwningProcess -Force
  Start-Sleep -Seconds 2
} else {
  Write-Host '[restart] 3000 端口上没有监听进程，直接启动'
}

$env:DL_DEV_ROSTER = '1'
if (-not $NoAiPlayer) { $env:DL_AI_PLAYER = '1' }

$ts = Get-Date -Format 'yyyyMMdd-HHmmss'
$log = Join-Path $root "runs\_server-restart-$ts.log"
Write-Host "[restart] 启动：node server/index.js  →  $log"
$p = Start-Process -FilePath 'node' -ArgumentList 'server/index.js' -WorkingDirectory $root `
  -RedirectStandardOutput $log -RedirectStandardError "$log.err" -WindowStyle Hidden -PassThru
Write-Host "[restart] pid=$($p.Id)  DL_DEV_ROSTER=1  DL_AI_PLAYER=$(if ($NoAiPlayer) { '0' } else { '1' })"

for ($i = 1; $i -le [Math]::Max(1, $Wait); $i++) {
  Start-Sleep -Seconds 1
  try {
    $r = Invoke-WebRequest -Uri "$Base/api/v1/dev/replay-stats" -UseBasicParsing -TimeoutSec 3
    Write-Host "[restart] 就绪（${i}s）：$($r.Content)"
    Write-Host '[restart] 回放索引已归零；旧的 r<seq> 全部失效（预期行为）'
    exit 0
  } catch { }
}
Write-Host "[restart] ${Wait}s 内没起来，看日志：$log / $log.err"
exit 1

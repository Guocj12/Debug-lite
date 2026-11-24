#!/usr/bin/env bash
# =====================================================================
# remote-deploy.sh —— 在服务器上执行的部署/回滚/清理脚本
# ---------------------------------------------------------------------
# 由 scripts/deploy.ps1 通过 SFTP 上传后执行；也可以手动跑。
#
#   bash remote-deploy.sh --archive /opt/pvp-beta-incoming/pvp-beta-3.1.0-beta.1-20261124-210000.tar.gz \
#        --version 3.1.0-beta.1 --ts 20261124-210000 [--sha256 HEX] [--init-data] [--seed-from DIR]
#   bash remote-deploy.sh --rollback
#   bash remote-deploy.sh --cleanup-old        # 任务 C：清掉旧 debug 版（先备份，再删）
#
# 目录：
#   /opt/pvp-beta/releases/<version>-<ts>/   每个 release 一份代码
#   /opt/pvp-beta/current -> releases/...    软链（原子切换）
#   /opt/pvp-beta/shared/runtime/            线上玩家数据（所有 release 共用；release/runtime 是它的软链）
#   /opt/pvp-beta/backups/runtime-<ts>/      切换前的数据备份
#   /opt/pvp-beta/logs/                      systemd stdout/stderr
#   /opt/pvp-beta-incoming/                  上传落地目录
#
# 数据原则：
#   · 首次部署（没有 current）：把**随包** runtime 放进 shared/runtime
#   · 后续更新：绝不覆盖 shared/runtime（包里的 runtime 只解出来随即丢弃）
#   · --init-data：显式要求用随包数据（或 --seed-from）重置线上数据；重置前先备份
#   · 切换前一律备份 current 的 runtime（tar 复制，排除 logs/lock）
# =====================================================================
set -uo pipefail

APP_ROOT="/opt/pvp-beta"
INCOMING="/opt/pvp-beta-incoming"
RELEASES="$APP_ROOT/releases"
SHARED_RUNTIME="$APP_ROOT/shared/runtime"
BACKUPS="$APP_ROOT/backups"
LOGS="$APP_ROOT/logs"
SERVICE="pvp-beta.service"
UNIT_PATH="/etc/systemd/system/$SERVICE"
NODE_BIN="/opt/node-v24.22.3-linux-x64/bin/node"
HEALTH_URL="http://127.0.0.1:3456/api/v1/health"
PORT="3456"
KEEP_RELEASES=3
HEALTH_WAIT_SECONDS=75

MODE="deploy"
ARCHIVE=""
VERSION=""
TS=""
EXPECT_SHA=""
INIT_DATA=0
SEED_FROM=""

log()  { printf '[remote-deploy %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
warn() { printf '[remote-deploy %s] WARN: %s\n' "$(date -u +%H:%M:%S)" "$*" >&2; }
die()  { printf '[remote-deploy %s] ERROR: %s\n' "$(date -u +%H:%M:%S)" "$*" >&2; exit 1; }

usage() {
  sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --archive)     ARCHIVE="${2:-}"; shift 2 ;;
    --version)     VERSION="${2:-}"; shift 2 ;;
    --ts)          TS="${2:-}"; shift 2 ;;
    --sha256)      EXPECT_SHA="${2:-}"; shift 2 ;;
    --seed-from)   SEED_FROM="${2:-}"; shift 2 ;;
    --init-data)   INIT_DATA=1; shift ;;
    --rollback)    MODE="rollback"; shift ;;
    --cleanup-old) MODE="cleanup"; shift ;;
    -h|--help)     usage 0 ;;
    *) die "未知参数 $1（--help 看用法）" ;;
  esac
done

[ "$(id -u)" = "0" ] || die "需要 root 执行"
[ -x "$NODE_BIN" ] || die "找不到 node：$NODE_BIN"

# 并发部署保护（同一时刻只允许一个 deploy/rollback/cleanup）
mkdir -p "$APP_ROOT"
exec 9>"$APP_ROOT/.deploy.lock"
if command -v flock >/dev/null 2>&1; then
  flock -n 9 || die "已有另一个部署进程在跑（$APP_ROOT/.deploy.lock）"
fi

port_busy() {
  ss -ltn 2>/dev/null | awk 'NR > 1 { print $4 }' | grep -Eq '(^|[:.])'"$PORT"'$'
}

unit_exists() { [ -f "$UNIT_PATH" ]; }

stop_service() {
  if unit_exists; then
    systemctl stop "$SERVICE" >/dev/null 2>&1 || true
  fi
  local i
  for i in $(seq 1 20); do
    port_busy || return 0
    sleep 0.5
  done
  return 0
}

install_unit() {
  local release_dir="$1" src="$1/deploy/pvp-beta.service"
  [ -f "$src" ] || { warn "release 里没有 deploy/pvp-beta.service，沿用现有 unit"; return 0; }
  mkdir -p "$LOGS"
  if ! cmp -s "$src" "$UNIT_PATH"; then
    cp -f "$src" "$UNIT_PATH"
    systemctl daemon-reload
    log "已更新 systemd unit：$UNIT_PATH"
  fi
  systemctl enable "$SERVICE" >/dev/null 2>&1 || true
}

start_service() {
  systemctl restart "$SERVICE" || return 1
  return 0
}

# 健康检查：HTTP 200 + data.status=ok（可选版本精确匹配）
health_ok() {
  local expect="${1:-}" body=""
  body="$(curl -fsS -m 3 "$HEALTH_URL" 2>/dev/null)" || return 1
  [ -n "$body" ] || return 1
  printf '%s' "$body" | grep -q '"status":"ok"' || return 1
  if [ -n "$expect" ]; then
    printf '%s' "$body" | grep -Fq "\"version\":\"$expect\"" || return 1
  fi
  return 0
}

wait_health() {
  local expect="${1:-}" i
  for i in $(seq 1 "$HEALTH_WAIT_SECONDS"); do
    if health_ok "$expect"; then return 0; fi
    sleep 1
  done
  return 1
}

dump_logs() {
  log "---- systemctl status $SERVICE ----"
  systemctl status "$SERVICE" --no-pager -n 20 2>&1 | tail -n 30 || true
  log "---- journalctl -u $SERVICE (last 40) ----"
  journalctl -u "$SERVICE" -n 40 --no-pager 2>&1 || true
  [ -f "$LOGS/stderr.log" ] && { log "---- $LOGS/stderr.log (last 30) ----"; tail -n 30 "$LOGS/stderr.log" || true; }
}

switch_current() {
  local target="$1"
  ln -sfn "$target" "$APP_ROOT/.current.new"
  mv -Tf "$APP_ROOT/.current.new" "$APP_ROOT/current"
}

current_release() {
  # 注意：readlink -f 对**不存在的**路径也会回显规范化后的路径（首次部署会误判成"已有 current"），
  # 所以必须先判断链接/目录真实存在，再取真实路径。
  [ -e "$APP_ROOT/current" ] || return 0
  readlink -f "$APP_ROOT/current" 2>/dev/null || true
}

backup_runtime() {
  local stamp="$1" dest="$BACKUPS/runtime-$1"
  [ -f "$SHARED_RUNTIME/index.json" ] || { log "shared/runtime 还没有数据，跳过备份"; return 0; }
  if [ -e "$dest" ]; then log "备份已存在，跳过：$dest"; return 0; fi
  mkdir -p "$dest"
  # 排除 logs（可重生）与 lock（pid 锁）；players/snapshots/journal/index.json 全带
  if tar -C "$SHARED_RUNTIME" -cf - --exclude='./logs' --exclude='./lock' . 2>/dev/null | tar -C "$dest" -xf - 2>/dev/null; then
    log "已备份 runtime -> $dest ($(du -sh "$dest" | cut -f1))"
  else
    warn "runtime 备份失败（继续部署）"
  fi
  # 保留最近 5 份、删掉 7 天前的
  local n=0 d
  while IFS= read -r d; do
    n=$((n + 1))
    [ "$n" -gt 5 ] && rm -rf -- "$d"
  done < <(ls -1dt "$BACKUPS"/runtime-* 2>/dev/null)
  find "$BACKUPS" -maxdepth 1 -name 'runtime-*' -type d -mtime +7 -exec rm -rf -- {} + 2>/dev/null || true
}

seed_runtime() {
  # $1 = 数据源目录（随包 runtime 或 --seed-from），只在首次/--init-data 用
  local src="$1"
  [ -d "$src" ] || die "数据源不存在：$src"
  [ -f "$src/index.json" ] || [ -d "$src/journal" ] || die "数据源不像 runtime（缺 index.json/journal）：$src"
  mkdir -p "$SHARED_RUNTIME"
  if ! tar -C "$src" -cf - . 2>/dev/null | tar -C "$SHARED_RUNTIME" -xf - 2>/dev/null; then
    die "写入 shared/runtime 失败"
  fi
  log "已写入线上 runtime（来源 $src）"
}

link_runtime() {
  local rel="$1"
  rm -rf "$rel/runtime"
  ln -s "$SHARED_RUNTIME" "$rel/runtime"
}

prune_releases() {
  local keep="$1" n=0 d cur
  cur="$(current_release)"
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    n=$((n + 1))
    if [ "$n" -gt "$keep" ]; then
      [ "$(readlink -f "$d" 2>/dev/null)" = "$cur" ] && continue
      log "清理旧 release：$d"
      rm -rf -- "$d"
    fi
  done < <(ls -1dt "$RELEASES"/*/ 2>/dev/null)
}

# --------------------------------------------------------------- rollback
do_rollback() {
  local cur target
  cur="$(current_release)"
  target=""
  local d
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    if [ "$(readlink -f "$d")" != "$cur" ]; then target="$d"; break; fi
  done < <(ls -1dt "$RELEASES"/*/ 2>/dev/null)
  [ -n "$target" ] || die "没有可回滚的 release（$RELEASES 为空或只有当前版本）"

  log "回滚：${cur:-<无>} -> $target"
  stop_service
  if port_busy; then
    ss -ltnp 2>/dev/null | grep ":$PORT" || true
    die "端口 $PORT 仍被占用，回滚中止（检查 pvp-debug-lite.service 是否还在跑）"
  fi
  switch_current "$target"
  install_unit "$target"
  start_service || die "回滚后启动失败"
  if wait_health ""; then
    log "回滚完成，健康检查通过（$HEALTH_URL）"
    return 0
  fi
  dump_logs
  die "回滚后健康检查仍失败"
}

# ---------------------------------------------------------------- cleanup
do_cleanup() {
  # 任务 C：删除旧的 debug 版与早期版本；保留 node；先打包备份（7 天）
  local stamp backup paths=() d u
  stamp="$(date -u +%Y%m%d-%H%M%S)"
  backup="/opt/_backup-before-beta-$stamp.tar.gz"

  log "停止旧服务（备份前先停，保证 tar 里是静止数据）"
  for u in debug-lite.service pvp-debug-lite.service; do
    if [ -f "/etc/systemd/system/$u" ] || systemctl list-unit-files "$u" >/dev/null 2>&1; then
      systemctl stop "$u" >/dev/null 2>&1 || true
      log "已 stop $u"
    fi
  done

  for d in /opt/Debug-lite /opt/pvp-debug-lite; do
    if [ -e "$d" ] && [ ! -L "$d" ]; then paths+=("$(basename "$d")"); fi
  done
  if [ "${#paths[@]}" -gt 0 ]; then
    log "打包备份 -> $backup（${paths[*]}）"
    tar -czf "$backup" -C /opt "${paths[@]}" || die "备份失败，中止清理（什么都没删）"
    chmod 600 "$backup"
    log "备份大小：$(du -h "$backup" | cut -f1)"
  else
    log "没有找到待清理目录（已清理过？）"
  fi

  # 二次确认：只允许删这两个固定路径
  for d in /opt/Debug-lite /opt/pvp-debug-lite; do
    case "$d" in
      /opt/Debug-lite|/opt/pvp-debug-lite) ;;
      *) die "拒绝删除非白名单路径：$d" ;;
    esac
    if [ -e "$d" ]; then
      rm -rf -- "$d"
      log "已删除 $d"
    fi
  done
  for u in debug-lite.service pvp-debug-lite.service; do
    systemctl disable "$u" >/dev/null 2>&1 || true
    rm -f "/etc/systemd/system/$u"
    log "已移除 unit $u"
  done
  systemctl daemon-reload
  # 保留 /opt/node-v24.22.3-linux-x64（新版本也用它）：这里明确不碰
  find /opt -maxdepth 1 -name '_backup-before-beta-*.tar.gz' -type f -mtime +7 -delete 2>/dev/null || true
  log "清理完成；保留 $NODE_BIN 与 7 天内的备份"
}

# ----------------------------------------------------------------- deploy
do_deploy() {
  [ -n "$ARCHIVE" ] || die "缺少 --archive"
  [ -n "$VERSION" ] || die "缺少 --version"
  case "$VERSION" in
    *[!A-Za-z0-9._-]*) die "版本号含非法字符：$VERSION" ;;
  esac
  [ -f "$ARCHIVE" ] || die "找不到归档：$ARCHIVE"
  [ -z "$TS" ] && TS="$(date -u +%Y%m%d-%H%M%S)"
  case "$TS" in
    *[!0-9A-Za-z-]*) die "时间戳含非法字符：$TS" ;;
  esac

  if [ -n "$EXPECT_SHA" ]; then
    log "校验归档 SHA256"
    printf '%s  %s\n' "$EXPECT_SHA" "$ARCHIVE" | sha256sum -c - >/dev/null 2>&1 \
      || die "归档 SHA256 不符：$ARCHIVE"
  fi

  local rel="$RELEASES/$VERSION-$TS"
  local prev first=0
  prev="$(current_release)"
  [ -n "$prev" ] || first=1

  log "部署版本 $VERSION（first=$first, release=$rel）"
  mkdir -p "$RELEASES" "$SHARED_RUNTIME" "$BACKUPS" "$LOGS"

  stop_service
  if port_busy; then
    ss -ltnp 2>/dev/null | grep ":$PORT" || true
    die "端口 $PORT 仍被占用：先执行 --cleanup-old（停掉 /opt/pvp-debug-lite 的旧 pvp-debug-lite.service）"
  fi

  # 1) 解包（新目录，不碰 current）
  rm -rf -- "$rel"
  mkdir -p "$rel"
  log "解包 -> $rel"
  tar -xzf "$ARCHIVE" -C "$rel" --no-same-owner || die "解包失败"
  [ -f "$rel/server/index.js" ] || die "归档结构不对：缺 server/index.js"

  # 2) runtime：首次/显式 init 写入；其余情况保留线上数据
  local pkg_runtime="$rel/runtime"
  if [ "$first" = "1" ] || [ "$INIT_DATA" = "1" ]; then
    backup_runtime "$TS"
    local src="$pkg_runtime"
    [ -n "$SEED_FROM" ] && src="$SEED_FROM"
    if [ "$INIT_DATA" = "1" ] && [ -f "$SHARED_RUNTIME/index.json" ]; then
      log "--init-data：清空线上 runtime 后用 $src 重置"
      rm -rf -- "$SHARED_RUNTIME"
      mkdir -p "$SHARED_RUNTIME"
    elif [ "$first" = "1" ] && [ -f "$SHARED_RUNTIME/index.json" ]; then
      log "首次部署但 shared/runtime 已有数据：保留现有数据（要重置请加 --init-data）"
      src=""
    fi
    [ -n "$src" ] && seed_runtime "$src"
  else
    log "更新部署：保留线上 runtime（忽略包内 runtime）"
    backup_runtime "$TS"
  fi
  link_runtime "$rel"

  # 数据自检（首次/init 时尤其重要：没有账号说明包内 runtime 没写进来）
  local pcount jbytes
  pcount="$(find "$SHARED_RUNTIME/players" -type f 2>/dev/null | wc -l | tr -d ' ')"
  jbytes="$(du -sb "$SHARED_RUNTIME/journal" 2>/dev/null | cut -f1)"
  log "shared/runtime：players=$pcount journal=${jbytes:-0}B"
  [ "$pcount" -gt 0 ] || warn "shared/runtime 里没有玩家档案（首次部署应随包写入；检查 --init-data/--seed-from）"

  # 3) 切 current + systemd unit
  install_unit "$rel"
  switch_current "$rel"
  log "current -> $rel"

  # 4) 启动 + 健康检查
  if ! start_service; then
    dump_logs
    if [ -n "$prev" ]; then
      log "启动失败，自动回滚"
      switch_current "$prev"; install_unit "$prev"; start_service || true
      wait_health "" || true
      exit 3
    fi
    exit 4
  fi
  if wait_health "$VERSION"; then
    log "健康检查通过：$HEALTH_URL"
  else
    dump_logs
    if [ -n "$prev" ]; then
      log "健康检查失败，自动回滚到 $prev"
      stop_service
      switch_current "$prev"
      install_unit "$prev"
      start_service || true
      if wait_health ""; then
        log "已回滚并恢复服务：$prev"
      else
        warn "回滚后仍不健康，需要人工介入"
      fi
      exit 3
    fi
    warn "首次部署失败且无上一版本可回滚"
    systemctl stop "$SERVICE" >/dev/null 2>&1 || true
    exit 4
  fi

  # 5) 保留最近 3 个 release
  prune_releases "$KEEP_RELEASES"
  log "部署完成：$VERSION"
  return 0
}

case "$MODE" in
  rollback) do_rollback ;;
  cleanup)  do_cleanup ;;
  deploy)   do_deploy ;;
  *) die "未知模式 $MODE" ;;
esac

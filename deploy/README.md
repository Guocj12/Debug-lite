# PVP Debug-Lite Beta 部署

目标机：`root@47.109.65.6:22` · 端口 `3456` · 服务 `pvp-beta.service` · Node `/opt/node-v24.22.3-linux-x64`

```
本地: F:\Game\Debug-lite
远端: /opt/pvp-beta/{releases,current,shared,backups,logs}
      /opt/pvp-beta-incoming/        上传落地（tar.gz + remote-deploy.sh）
```

## 0. 一次性准备

```powershell
# 密码只放在环境变量里（不要写文件/不要提交）
$env:RP = '<服务器 root 密码>'
# 依赖：Python 3 + paramiko、Windows 自带 tar/curl、node
python -c "import paramiko; print(paramiko.__version__)"
```

## 1. 首次部署

```powershell
# 先清掉旧版本（会先备份到 /opt/_backup-before-beta-<ts>.tar.gz，再删目录/unit）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -Cleanup
# 再部署（首次会自动把包内 runtime/ 写进 shared/runtime）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -AllowDirty
```

首次部署会：解包到 `releases/<version>-<ts>/` → 把随包 `runtime/{players,snapshots,journal,index.json}` 复制到
`shared/runtime/` → `release/runtime` 软链到它 → 写 `/etc/systemd/system/pvp-beta.service` → `current` 软链切换 → 启动 → 健康检查。

> 数据选择：包内 runtime 是本地工作副本（当前约 402 个账号 / 86MB journal，含 400 套 bench 账号）。
> 若要用服务器上 `/opt/pvp-debug-lite/runtime` 的现有线上数据（60 个玩家 / 690KB journal），先在服务器上
> 把它复制到清理不会删的位置，再按下面顺序执行：
> ```bash
> cp -a /opt/pvp-debug-lite/runtime /opt/pvp-beta-seed-runtime   # 清理前保留旧线上数据
> ```
> ```powershell
> powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -Cleanup
> powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -SeedFrom /opt/pvp-beta-seed-runtime
> ```
> 写入前会先备份到 `/opt/pvp-beta/backups/runtime-<ts>/`；`-InitData` = 强制用随包 runtime 覆盖现有线上数据。

## 2. 日常更新

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1            # 校验 → 打包 → 上传 → 远端部署 → 健康检查
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -SkipTests # 跳过 wiki-check / test-b1（紧急更新）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -DryRun    # 只在本地产包：dist/pvp-beta-<version>-<ts>.tar.gz（+ .sha256/.manifest.txt）
```

流水线要点：

| 步骤 | 动作 | 失败时 |
|---|---|---|
| a | `git status` 干净检查（脏则确认/`-AllowDirty`）；`node tools/wiki-check.mjs`；`node tools/test-b1-idempotency.cjs` | 中止，不打包 |
| b | 打包：代码 + `runtime/{players,snapshots,journal,index.json}`；排除 `logs/`、`_*` 目录、`*.corrupt*`、`runtime/backup-*`、`sessions.json`、`lock`、`node_modules` | 中止 |
| c | paramiko SFTP 上传到 `/opt/pvp-beta-incoming/`（校验 SHA256） | 中止 |
| d | 远端 `remote-deploy.sh`：停服 → 解包 → 备份 runtime → 切 `current` → 起服 | 远端自动回滚 |
| e | `curl http://47.109.65.6:3456/api/v1/health` 200 且 `data.version` 匹配 | 自动回滚并报错 |

**后续更新不覆盖线上 runtime**（包里的 runtime 解出后即丢弃），玩家数据始终在 `shared/runtime/`。

## 3. 回滚

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -Rollback
# 或手动：
bash /opt/pvp-beta-incoming/remote-deploy.sh --rollback
```

回滚 = 取 `releases/` 中 mtime 第二新的目录（≠ 当前 `current`）→ 停服 → 切软链 → 起服 → 健康检查。
部署时健康检查失败也会自动走同一套回滚（远端 exit 3，本地不再二次回滚）。

## 4. 日志

```bash
journalctl -u pvp-beta -f                 # systemd + 应用 stdout/stderr
tail -f /opt/pvp-beta/logs/stdout.log
tail -f /opt/pvp-beta/logs/stderr.log
tail -f /opt/pvp-beta/shared/runtime/logs/server.log   # 应用日志（DL_LOG_MODE=prod，只写 warn/error）
```

unit 关键环境：`DL_PORT=3456`、`DL_HOST=0.0.0.0`（**必须**，代码默认 127.0.0.1，否则公网健康检查不通）、
`DL_LOG_MODE=prod`、`DL_LOG_LEVEL=warn`、`NODE_OPTIONS=--max-old-space-size=768`（1.8G 小机；1024 会挤压 swap）。

## 5. 数据位置与备份

| 内容 | 路径 |
|---|---|
| 玩家数据（唯一真源） | `/opt/pvp-beta/shared/runtime/{journal,players,snapshots,index.json}` |
| 每个 release 的 runtime | `releases/<v>-<ts>/runtime` → 软链到 `shared/runtime` |
| 部署前数据备份 | `/opt/pvp-beta/backups/runtime-<ts>/`（保留最近 5 份 + 7 天） |
| 旧版清理备份 | `/opt/_backup-before-beta-<ts>.tar.gz`（保留 7 天） |
| 上传包 | `/opt/pvp-beta-incoming/*.tar.gz` + `.sha256` |

手工恢复某一版数据：停服 → `rm -rf shared/runtime` → `cp -a backups/runtime-<ts> shared/runtime` → 起服。

## 6. 清理策略（任务 C）

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy.ps1 -Cleanup
```

- 先 `systemctl stop debug-lite.service pvp-debug-lite.service`，再打包
  `/opt/_backup-before-beta-<ts>.tar.gz`（`/opt/Debug-lite` + `/opt/pvp-debug-lite`），
- 打包成功才 `rm -rf` 两个目录并删除各自 unit（失败则什么都不删），
- **保留** `/opt/node-v24.22.3-linux-x64`（beta 也用这个 Node），
- 只保留 7 天内的 `/opt/_backup-before-beta-*.tar.gz`。

## 7. 目录/保留策略

- `releases/` 保留最近 **3** 个（按 mtime，`remote-deploy.sh` 部署成功后清理）。
- `backups/runtime-*` 保留最近 5 份 + 7 天。
- 旧版备份 `/opt/_backup-before-beta-*` 保留 7 天。
- 并发保护：`/opt/pvp-beta/.deploy.lock`（flock，同一时刻只允许一个部署）。

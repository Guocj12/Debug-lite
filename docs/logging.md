# 日志策略与运维（B2，2026-11-24）

目标部署：**2C2G**。旧行为是 debug 级、每请求两行 access log，磁盘写放大高；本策略把"写什么、写多少、
留多久"变成配置项，并统一日志目录。

## 1. 配置（`server/data/service-config.json` 的 `log` 段）

```json
"log": {
  "level": "debug",       // silent|fatal|error|warn|info|debug|trace|all
  "mode": "dev",          // dev | prod
  "dir": "logs",          // 相对 dataDir（=> runtime/logs）；可写绝对路径
  "maxBytes": 10485760,   // 单文件滚动阈值（10MB）
  "maxFiles": 5,          // 保留份数（含当前文件）
  "retainDays": 3         // 轮转/遗留日志保留天数
}
```

环境变量优先于配置表：

| 变量 | 含义 | 示例 |
| --- | --- | --- |
| `DL_LOG_MODE` | 覆盖 `mode` | `prod` / `dev` |
| `DL_LOG_LEVEL` | 覆盖 `level` | `warn`、`error` |
| `DL_LOG_DIR` | 覆盖日志目录 | `D:\dl\runtime\logs` |

### 模式语义

- **`mode: "dev"`**：保持旧行为 —— 级别按 `level`（默认 `debug`）；记录每请求的 access log
  （`api.req` / `api.res`）。
- **`mode: "prod"`**：面向线上 ——
  - 级别**下限抬到 warn**：`debug` / `info` 一律不写（`DL_LOG_LEVEL=debug` 也会被抬回 `warn`），
    warn / error / fatal 正常写；
  - **不记录 access log**：请求处理里的 `api.req` / `api.res` 直接不产生（这是旧日志的主要写放大量）。

### 开启 prod（部署到 2C2G）

任选其一：

1. 改表：把 `server/data/service-config.json` 的 `log.mode` 设为 `"prod"`（`level` 可留 `info`，会被抬到 warn）；
2. 环境变量（推荐，不改代码/数据表）：启动前 `DL_LOG_MODE=prod`；
3. 用启动脚本：

```powershell
# Windows（默认就是 prod，端口 3000，堆上限 1024MB）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start-server.ps1 -Mode prod
# 本地调试
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start-server.ps1 -Mode dev -Port 3001
# 前台运行（看 console）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start-server.ps1 -Mode prod -Foreground
```

脚本会：
- 设置 `DL_DATA_DIR` / `DL_PORT` / `DL_LOG_MODE` / `DL_LOG_DIR`；
- 把 stdout/stderr 也重定向到 `runtime/logs/srv-out.log`、`runtime/logs/srv-err.log`（**写入方统一指到
  `runtime/logs/`**）；
- 启动前跑一次 `tools/log-rotate.cjs` 兜底清理；
- 服务本体写 `runtime/logs/server.log`。

## 2. 滚动与清理

两层做同一套规则：

1. **服务内置（写入时自动滚）**：`server/logging.js` 的 sink 在写 `server.log` 时检查大小，超过
   `maxBytes` 就把当前文件滚成 `server.log.1`（旧的 `.1`→`.2`…），最多保留 `maxFiles` 份；
   每次打开 sink 还会按 `retainDays` 清理过期文件。
2. **离线工具** `tools/log-rotate.cjs`（可挂计划任务）：

```bash
node tools/log-rotate.cjs                 # 按配置清理：runtime/logs + runtime 第一层的 *.log
node tools/log-rotate.cjs --dry-run --json
node tools/log-rotate.cjs --dir runtime/logs --max-bytes 5242880 --max-files 3 --retain-days 7
```

- 扫描：`<dataDir>/logs`（默认 `runtime/logs`）+ `<dataDir>` 第一层的 `*.log`（历史遗留 `srv*.log`）；
- 动作：超限滚动、超过份数（`server.log.7` 之类）删除、早于 `retainDays` 的日志删除；
- **`runtime/journal/` 是业务真源，本策略不碰**；`runtime/players/`、`runtime/snapshots/` 同理。

## 3. 验证（可重复执行，全部在临时目录/临时端口）

```bash
node tools/test-log-b2.cjs     # 23 项：prod 不写 access log、warn/error 保留、dev 现状、滚动/清理
node tools/test-b1-idempotency.cjs  # B1：battleId 幂等（含被挤出后磁盘回查）
```

## 4. 注意

- 日志写失败不会影响业务：sink 内部捕获异常并退回 stderr。
- 滚动/删除活动日志在 Windows 上可能遇到文件占用（服务正在写 `.log` 时）：优先依赖服务内置滚动；
  离线工具失败会在输出里列出具体文件，不阻断服务。
- `level` 是"上限过滤"：prod 下 `info` 不会写盘；如果临时排障需要 `info`，用 `DL_LOG_MODE=dev` 单独起实例。

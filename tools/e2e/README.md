# tools/e2e —— 真实浏览器端到端巡检

用 Playwright（本机 Edge/Chromium 内核）把**玩家能点的功能**串行跑一遍，产出可复核的
通过/失败、耗时、截图与控制台/网络异常原文。

## 前置

- 服务已在 `http://127.0.0.1:3000` 运行（脚本只发请求，不启动/重启服务）。
- Playwright 已安装（未安装时）：

  ```powershell
  cd tools/e2e
  npm i -D playwright
  npx playwright install chromium    # 下载失败可跳过：脚本默认用本机 Edge
  ```

- 脚本默认 `chromium.launch({ channel: 'msedge', headless: true })`，因此**不需要**下载
  Playwright 自带 Chromium，只要求本机装有 Microsoft Edge。

## 运行

```powershell
cd tools/e2e
node journey.cjs
```

可选环境变量：`DL_E2E_BASE`（默认 `http://127.0.0.1:3000`）。

## 覆盖范围（14 项）

1. 注册（前端表单，新账号 `e2e<时间戳>`，记录 publicId）
2. 登录保持 / 登出 / 再登录
3. 主界面各入口可见可点（画布命中 + hover + 逐个入口点击）
4. 快速对战 3 场（匹配耗时、进战斗可播放耗时、帧数、判定、积分前后）
5. 战斗界面：播放 / 暂停 / 4x 倍速 / 拖到末帧跳过；血条、MP/SP 条、事件日志、HUD 像素
6. 战绩页：3 场可见、对手昵称、每行星标可点
7. 收藏：收藏第 1 条 → 收藏 tab 可见 → 再打 3 场仍在 → 取消收藏后消失（含服务端 count 校验）
8. 仓库：模态与独立页、5 个分类页签、详情词条无 `undefined/NaN`
9. 装配页：3 张配置卡（角色 / 三技能 / 点数）+ 主界面装配环绕层与插件弹层
10. 百科/图鉴：搜索「近战」（倍率 2）与「真实伤害」（−30%）
11. 排行榜：加载、昵称、积分/段位到达排序、全服/本段位切换
12. 设置：改昵称 → 保存 → 刷新仍生效 → 改回
13. 演练名单（`/battle.html`）：两个下拉各 400 条 → 选两个号开一局
14. 全程收集 console error / pageerror / 4xx-5xx / requestfailed 原文

## 产出

- `runtime/_e2e/report.md`：逐项通过/失败、耗时、截图名、控制台异常原文、失败请求、问题清单
- `runtime/_e2e/shots/NN-功能-状态.png`：过程截图（失败步骤另有 `99-fail-*.png`）
- `runtime/_e2e/journey-state.json`：原始测量数据（逐场耗时/帧数/积分等）

> `runtime/` 已 gitignore；`tools/e2e/` 是唯一入库部分。

## 收尾（脚本自动做）

1. 对比运行前后的 `runtime/players/**/pl_*.json`，找出本次新增档案；
2. 用 `POST /api/v1/dev/delete-accounts {usernames, dryRun:false}` 删除（需要服务端
   `DL_DEV_ROSTER=1`，本机开发环境默认开启）；
3. 复核：最终档案数 = 400、`GET /api/v1/dev/roster` = 400 条、剩余测试号为 0，
   结果写进报告「账号核对」一节。

## 约束

- **只起 1 个浏览器实例、1 个页面，全程串行**（任务要求；这台机器曾被多实例拖死）。
- 不改服务配置/数值/代码，不重启服务；只新增本目录。
- 失败步骤会截图并继续跑后续项（注册/登录/对战三条主链路失败时中止并写部分报告，
  收尾清理与报告仍会执行）。

# 物品数值「读取时派生」改造 · 迁移与验证报告

- 工程：`F:\Game\Debug-lite`（基线 `e68ad8f`）
- 日期：2026-11-23
- 目标：物品不再冻结最终数值，改存浮动系数；读取时用**当前** `server/data/*.json` 现算。
  以后只改表即可让所有玩家仓库物品数值一起变，无需重发。
- 约束：未改数值/平衡；未启停服务；未重发装/建删账号/跑对战。

## 1. 改动文件

| 文件 | 改动 |
|---|---|
| `server/core/items.js` | 新增派生内核：`rollRoleModifier` / `roleModifiedBase` / `deriveRoleStats` / `deriveSkillParams` / `derivePluginAffixes` / `resolvePlugin` / `decorateWarehouseBuckets`；`applyTypeModifier` 改为「掷分配 → 按当前表展开」；生成器写入 `rolls`/`rollMod`/`roll`；`buildRolePanel` 读取时派生 |
| `server/core/roles.js` | `instantiateRole` 与 `generateRoleItem` 同口径：存 `rolls`/`rollMod`，随机消耗顺序不变 |
| `server/loadout.js` | `buildPanel` 的技能 `params` 改为 `deriveSkillParams` 现算；插件先 `resolvePlugin` 再进词条链 |
| `server/account.js` | `GET /me/warehouse` 出口走 `decorateWarehouseBuckets`（仓库详情/UI 与面板同源） |
| `server/dev/grant.js` | 标准发装写 `rollMod:{type:'standard'}`/`rolls=1`/`roll=1`；结构变体插件写 `roll=coeff` |
| `server/dev/extras.js` | 沙包 8× 血量改乘 `rolls.hp`（读时派生后改 `stats` 不再生效） |
| `server/quickmatch.js` | 对战装配展示的词条数值也走 `resolvePlugin` |
| `tools/migrate-rolls.cjs` | 一次性迁移工具（幂等 / 备份 / 统计 / 自检） |

## 2. 数据模型

- 角色物品：`rolls:{hp,atk,def,sp,mp}`（**5 个独立系数**）+ `rollMod`（类型修饰分配：
  `{type:'specialized',high,low}` / `{type:'expert',high,spreadOrder}` / `{type:'balanced'}` / `{type:'standard'}`）。
  读取：`stats[k] = max(1, round(baseStats[k] × modifier(k, rollMod, 当前 typeModifiers) × rolls[k]))`。
- 技能物品：`roll = k`。读取：`multiplier = round3(baseMultiplier×k)`、
  `cooldown = max(minCooldown, round(baseCooldown×k))`；`cost/range/area/bulletCount/bulletLevel/distance/falloff/开关`
  全部从 `skill-templates.json` + `skill-mechanics.json` 现取。
  个别无法由同一 `k` 同时满足倍率与冷却的件写 `cooldownOverride` 保留原冷却。
- 插件物品：`roll = coeff`。读取：`stat` 类词条 `v = round3(base_v × coeff)`；
  **整数型词条（`hp_regen/sp_regen/mp_regen/true_convert`）显式不派生**，保留物品原值
  （生成时取整把系数抹成 1/2，反推不可靠）。
- 结构字段 `slotCount/slots/pluginPoints/tier` 原样保留，与表无关。
- 旧 `stats`/`params`/`affixes` 快照保留在存档里（兼容旧代码/工具）；**所有玩家可见读取路径均已改为派生**。

## 3. 语料与迁移统计

口径说明：`runtime/players/**/pl_*.json` 实际有 **407 份权威档案**；审计报告里的 814 份把
`pl_*.json.corrupt-*` 恢复隔离副本也算进去了，本工具只迁移权威 `.json`。

```
files: 407 / changed: 407 / parseErrors: 0
role  : total 13,706 / migrated 13,706 / unresolved 0 / mismatch 0 / standard 0
skill : total  6,057 / migrated  6,057 / unresolved 0 / mismatch 0 / displace 1,209
        kAdjusted 36 / cooldownOverride 8
plugin: total 76,655 / migrated 76,655 / unresolved 0 / mismatch 0
        stat 派生 53,655（其中标准件 1,017）/ int-only 3,656 / 无词条 19,344
exclusive 快照刷新: 0
```

- 备份：`runtime/backup-rolls-20261123-110557/`（407 份，保留分片目录）。
- 幂等：第二次运行 `filesChanged=0 / already=13,706+6,057+76,655`，不写盘。
- 自检：迁移后逐件用当前表重算，角色五维 / 技能全字段 / 插件词条 **0 处不一致**。
- 另外做了一次独立的全量复检（重新读盘）：13,706 角色 + 6,057 技能 + 76,655 插件，
  **0 处不一致**。

## 4. R5 验证

### 4.1 迁移前后面板逐字段比对

- 规定样本：每段 2 个账号（common/rare/epic/legendary/mythic 各 2）共 **10/10 完全一致**
  （角色五维/special/regen、三技能 mult/cd/cost/range/area/bulletCount/bulletLevel/distance/falloff、面板总五维）。
- 加强：用备份档案（无 `roll`，新代码自动回退旧值）与迁移后档案（有 `roll`）对**全部 407 份档案**
  跑 `loadout.buildPanel` 对比：**404/404 可算出面板的账号完全一致，0 处差异**（3 份无有效出战配置/面板不可算）。

### 4.2 改 `skill_melee.baseMultiplier`（2.6 → 2.0）

账号 `pl_074606a2fa906497`，临时改 `server/data/skill-templates.json`，不改任何物品：

| 字段 | 改前 | 改后 |
|---|---|---|
| melee `multiplier` | 2.678 | **2.061** |
| melee `cooldown` | 6 | 6 |
| melee `cost` | `{hp:0,mp:6,sp:17}` | 不变 |
| melee `range` | `[0,2]` | 不变 |

改回 2.6 后恢复 2.678；`git status` 对该表为空。

### 4.3 改 `role-templates.json` 的 `hp`（role_bal 192 → 211.2，+10%）

同一账号：

| 字段 | 改前 | 改后 |
|---|---|---|
| hp | 168 | **185** |
| atk/def/sp/mp | 13/12/76/70 | 不变 |

改回后恢复 168；`git status` 对该表为空。

### 4.4 专属插件现取表验证

- 权威档案里 `ex_pierce`/`ex_vine` 的 `exclusive` 快照与当前 `plugins.json` **0 件过期**
  （审计报告的 966 件来自 `.corrupt-*` 隔离副本，不是玩家真实档案，本工具不迁移）。
- 行为验证：把某个已装 `ex_pierce` 的实例快照 `overrides.multiplier` 在内存里改成 9.9，
  `buildPanel` 仍使用表值 1.4（面板倍率 1.596 不变）→ `skills.liveExclusive` 现取表已生效。

### 4.5 插件词条也随表变（内存验证）

把某角色插件定义的基础值 ×2（不改文件），`buildRolePanel` 的 mp 从 88 变 102，其余维不变 →
`stat` 类词条确实按当前定义 × `roll` 派生。

## 5. 遗留问题

1. **8 件技能**（全部 `skill_melee`，形如 `multiplier=2.38`、`cooldown=6`）的倍率是历史 2 位精度取整，
   在 3 位精度下不存在同一个 `k` 同时满足 `round3(2.6k)=2.38` 与 `round(6k)=6`。
   处理：`roll` 取倍率反推值（保住面板倍率），另写 `cooldownOverride` 保留原冷却。
   代价：这 8 件的冷却不再随 `skill-templates.cooldown` 变（其余 6,049 件正常追溯）。
2. **1,198 件角色物品的类型修饰分配不唯一**（同一组 stats 有 2~4 种「低属性/洗牌」都能解释）。
   迁移按「各维取整区间宽度乘积最大（最大似然）」选一个并写入 `rollMod`。
   在 `typeModifiers` 不变、只改 `baseStats` 时，任何分配的选择都等价（mod 在 `roll` 里约掉）；
   只有**改 typeModifiers 系数**时，这 1,198 件的相对变化会取决于所选分配。
3. **整数型插件词条 3,656 件**只写 `roll=1`，读取时保留原值、不派生——这是有意为之（系数不可反推）。
4. 无词条的专属插件 **19,344 件**写 `roll=1`（无 stat 词条可派生；专属形态/数值由 `plugins.json` 现取）。
5. `runtime/players/**/pl_*.json.corrupt-*`（恢复隔离副本，含审计报告里那 966 件旧专属快照）**未迁移**，
   它们不是玩家真实档案；如需彻底清理可另行删除。
6. 存档里保留了 `stats`/`params`/`affixes` 旧快照（兼容旧工具/回滚）；玩家可见路径全部读派生值。
   直接读原始档案的工具会看到旧快照，这是预期的兼容层。

## 6. 回滚

- 代码：`git checkout e68ad8f -- <files>` 或直接回退提交。
- 数据：`runtime/backup-rolls-20261123-110557/` 复制回 `runtime/players/`。
- 迁移工具支持 `--dry-run`（只统计不写盘）。

## 7. 复现

```powershell
node tools/migrate-rolls.cjs --dry-run   # 统计/自检，不写盘
node tools/migrate-rolls.cjs             # 迁移（幂等；写盘前备份）
```

/* 自动生成：node scripts/build-wiki-unlock.cjs（来源 server/data/*.json，勿手改） */
/*
 * 百科段位门控表：window.WIKI_UNLOCK = { order, items, skills, nodes, sections }
 *   order    段位序（= qualities.json 品质表顺序）
 *   items    74 件物品（插件 63 + 角色 11）→ 段位 = max(自身 unlockTier, 物品/图鉴大类段位)
 *   skills   技能模板 → 段位 = max(自身 unlockTier, 技能大类段位)
 *   nodes    AI 积木（16 块节点类型；base 节点恒可用是其中子集）→ 段位 = unlock.json 里首次出现的那一档
 *            （unlocks[].aiNodes 混着动作名/权限名，这里经 nodePermissions 展开成节点类型再入表）
 *   sections 百科大类默认段位（入门/基础属性/战斗机制/技能与弹幕/AI 编辑/模式与段位 = common；
 *            技能形态/物品与插件/图鉴/常见误解与排错 = rare）
 * 前端用法（public/ui/wiki.js）：词条段位 > 当前段位 → 不出现在目录/搜索/图鉴里。
 * 字段口径变更时改本脚本重跑，勿手改本文件。
 */
window.WIKI_UNLOCK = {
 "generatedAt": "2026-11-22T06:33:03.407Z",
 "_note": "自动生成，勿手改。段位 = max(内容 unlockTier, 所属大类段位)；百科按它隐藏未解锁内容。",
 "order": [
  "common",
  "rare",
  "epic",
  "legendary",
  "mythic"
 ],
 "items": {
  "ex_bash": "epic",
  "ex_blink": "legendary",
  "ex_curse": "legendary",
  "ex_dagger": "rare",
  "ex_fireball": "epic",
  "ex_hammer": "legendary",
  "ex_longsword": "epic",
  "ex_pierce": "rare",
  "ex_rain": "rare",
  "ex_rapid": "rare",
  "ex_retreat": "rare",
  "ex_scatter": "epic",
  "ex_snipe": "legendary",
  "ex_thrust": "rare",
  "ex_vine": "rare",
  "ex_whirl": "rare",
  "role_bal": "rare",
  "role_exp_atk": "legendary",
  "role_exp_def": "legendary",
  "role_exp_hp": "legendary",
  "role_exp_mp": "legendary",
  "role_exp_sp": "legendary",
  "role_spc_atk": "rare",
  "role_spc_def": "rare",
  "role_spc_hp": "rare",
  "role_spc_mp": "rare",
  "role_spc_sp": "rare",
  "rp_atk_flat": "rare",
  "rp_atk_flat_c1": "rare",
  "rp_atk_flat_c3": "rare",
  "rp_atk_pct": "rare",
  "rp_atk_pct_c1": "rare",
  "rp_atk_pct_c3": "rare",
  "rp_crit": "epic",
  "rp_crit_c3": "epic",
  "rp_critdmg": "epic",
  "rp_def_flat": "rare",
  "rp_def_flat_c1": "rare",
  "rp_def_flat_c3": "rare",
  "rp_dodge": "mythic",
  "rp_dodge_c3": "mythic",
  "rp_hp_flat": "rare",
  "rp_hp_flat_c1": "rare",
  "rp_hp_flat_c3": "rare",
  "rp_hp_pct": "rare",
  "rp_hp_pct_c1": "rare",
  "rp_hp_pct_c3": "rare",
  "rp_lifesteal": "legendary",
  "rp_lifesteal_c3": "legendary",
  "rp_lowhp": "legendary",
  "rp_mp_flat": "rare",
  "rp_mp_flat_c1": "rare",
  "rp_mp_flat_c3": "rare",
  "rp_mp_opt": "rare",
  "rp_mp_opt_c1": "rare",
  "rp_mp_opt_c3": "rare",
  "rp_mp_regen": "rare",
  "rp_regen": "rare",
  "rp_sp_flat": "rare",
  "rp_sp_flat_c1": "rare",
  "rp_sp_flat_c3": "rare",
  "rp_sp_opt": "rare",
  "rp_sp_opt_c1": "rare",
  "rp_sp_opt_c3": "rare",
  "rp_sp_regen": "rare",
  "rp_thorns": "legendary",
  "rp_thorns_c3": "legendary",
  "sk_cd_down": "rare",
  "sk_crit": "epic",
  "sk_critdmg": "legendary",
  "sk_mp_down": "rare",
  "sk_mult": "rare",
  "sk_sp_down": "rare",
  "sk_true": "epic"
 },
 "skills": {
  "skill_displace": "common",
  "skill_melee": "common",
  "skill_straight": "common",
  "skill_vertical": "common"
 },
 "nodes": {
  "action": "common",
  "arith": "common",
  "break": "common",
  "call": "common",
  "cmp": "common",
  "function": "common",
  "get": "common",
  "getVar": "common",
  "if": "common",
  "literal": "common",
  "logic": "common",
  "loop": "common",
  "random": "common",
  "seq": "common",
  "set": "common",
  "var": "common"
 },
 "sections": {
  "ai": "common",
  "attr": "common",
  "codex": "rare",
  "combat": "common",
  "faq": "rare",
  "forms": "rare",
  "intro": "common",
  "item": "rare",
  "mode": "common",
  "skill": "common"
 },
 "counts": {
  "items": 74,
  "plugins": 63,
  "roles": 11,
  "skills": 4,
  "nodes": 16,
  "sections": 10,
  "byTier": {
   "common": 0,
   "rare": 48,
   "epic": 9,
   "legendary": 15,
   "mythic": 2
  }
 }
};

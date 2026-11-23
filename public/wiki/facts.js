/* 自动生成，请勿手改正文外的值：node scripts/build-wiki-facts.cjs
   来源：server/data/{plugins,role-templates,skill-templates,qualities,battle-config}.json
   结构：window.WIKI_FACTS = { version, generatedAt, counts, plugins, roles, skills }
   纯数据、无函数；百科的数值卡与 {{f:…}} 占位符都读这一份。 */
window.WIKI_FACTS = {
 "version": 1,
 "generatedAt": "2026-11-22 11:24:19",
 "sources": [
  {
   "key": "plugins",
   "file": "server/data/plugins.json",
   "sha1": "c430367d82a98994c7fa58b19fb34e48bed82b46"
  },
  {
   "key": "roles",
   "file": "server/data/role-templates.json",
   "sha1": "40c313e85510a8bf57509f27554c1f0576ffec13"
  },
  {
   "key": "skills",
   "file": "server/data/skill-templates.json",
   "sha1": "aa0dee21a57e02c2e025548b806a84a7e79a20a3"
  },
  {
   "key": "qualities",
   "file": "server/data/qualities.json",
   "sha1": "977094e4893a3199aa2e0a95a57b22fa01d9247d"
  },
  {
   "key": "battle",
   "file": "server/data/battle-config.json",
   "sha1": "05edcde75865e9adf3d41661e998ab2d3dc1ee8a"
  },
  {
   "key": "affixRegistry",
   "file": "server/data/affix-registry.json",
   "sha1": "50eca11b8d9f2a82271f4b628d255a55f769ab4c"
  },
  {
   "key": "mechanics",
   "file": "server/data/skill-mechanics.json",
   "sha1": "0ed200304c26db711577c519da07366e40d5f514"
  }
 ],
 "counts": {
  "plugins": 63,
  "roles": 11,
  "skills": 4,
  "qualities": 5
 },
 "consts": {
  "defK": 40,
  "defendDefMul": 1.6,
  "collisionDmgMul": 0.8,
  "baseHitMul": 0.8,
  "overtimeStart": 48,
  "overtimeRatio": 0.0625,
  "lowHpThreshold": 0.5,
  "baseHp": 100,
  "baseDef": 64,
  "dodgeChanceBonus": 0.2,
  "minCooldownReduced": 1,
  "assembly": {
   "cooldownAdd": 2,
   "cooldownMin": 4,
   "costScale": 1.5
  }
 },
 "enums": {
  "slot": {
   "atk": "攻击",
   "hp": "生命",
   "def": "防御",
   "sp": "体力",
   "mp": "法力",
   "special": "特殊",
   "general": "通用",
   "exclusive": "专属"
  },
  "kind": {
   "rolePlugin": "角色插件",
   "skillPlugin": "技能插件"
  },
  "skillType": {
   "melee": "近战",
   "straight": "平射",
   "vertical": "定点",
   "displacement": "位移"
  },
  "roleType": {
   "balanced": "均衡",
   "specialized": "特化",
   "expert": "专家"
  },
  "stat": {
   "hp": "生命",
   "atk": "攻击",
   "def": "防御",
   "sp": "体力",
   "mp": "法力"
  },
  "tier": {
   "common": "绿",
   "rare": "蓝",
   "epic": "紫",
   "legendary": "橙",
   "mythic": "青"
  }
 },
 "plugins": {
  "rp_atk_pct_c1": {
   "id": "rp_atk_pct_c1",
   "name": "攻击提升·百分比",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "atk",
   "slotCn": "攻击",
   "category": "攻击提升",
   "desc": "攻击 +8.5%（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 6.8%–7.5% · 青三档 15.9%–17%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "atk_pct",
     "key": "攻击",
     "kind": "pct",
     "v": 0.085,
     "value": "8.5%",
     "signedValue": "+8.5%",
     "label": "攻击 +8.5%",
     "rangeText": "绿一档 6.8%–7.5% · 青三档 15.9%–17%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_atk_pct": {
   "id": "rp_atk_pct",
   "name": "攻击提升·百分比",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "atk",
   "slotCn": "攻击",
   "category": "攻击提升",
   "desc": "攻击 +17%（标准值，随品质浮动）",
   "pointCost": 2,
   "costText": "2 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 13.6%–15% · 青三档 31.7%–34%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "atk_pct",
     "key": "攻击",
     "kind": "pct",
     "v": 0.17,
     "value": "17%",
     "signedValue": "+17%",
     "label": "攻击 +17%",
     "rangeText": "绿一档 13.6%–15% · 青三档 31.7%–34%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_atk_pct_c3": {
   "id": "rp_atk_pct_c3",
   "name": "攻击提升·百分比",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "atk",
   "slotCn": "攻击",
   "category": "攻击提升",
   "desc": "攻击 +25.5%（标准值，随品质浮动）",
   "pointCost": 3,
   "costText": "3 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 20.4%–22.4% · 青三档 47.6%–51%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "atk_pct",
     "key": "攻击",
     "kind": "pct",
     "v": 0.255,
     "value": "25.5%",
     "signedValue": "+25.5%",
     "label": "攻击 +25.5%",
     "rangeText": "绿一档 20.4%–22.4% · 青三档 47.6%–51%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_atk_flat_c1": {
   "id": "rp_atk_flat_c1",
   "name": "攻击提升·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "atk",
   "slotCn": "攻击",
   "category": "攻击提升",
   "desc": "攻击 +1.275（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 1.02–1.122 · 青三档 2.38–2.55",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "atk_flat",
     "key": "攻击",
     "kind": "num",
     "v": 1.275,
     "value": "1.275",
     "signedValue": "+1.275",
     "label": "攻击 +1.275",
     "rangeText": "绿一档 1.02–1.122 · 青三档 2.38–2.55"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_atk_flat": {
   "id": "rp_atk_flat",
   "name": "攻击提升·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "atk",
   "slotCn": "攻击",
   "category": "攻击提升",
   "desc": "攻击 +2.55（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 2.04–2.244 · 青三档 4.76–5.1",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "atk_flat",
     "key": "攻击",
     "kind": "num",
     "v": 2.55,
     "value": "2.55",
     "signedValue": "+2.55",
     "label": "攻击 +2.55",
     "rangeText": "绿一档 2.04–2.244 · 青三档 4.76–5.1"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_atk_flat_c3": {
   "id": "rp_atk_flat_c3",
   "name": "攻击提升·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "atk",
   "slotCn": "攻击",
   "category": "攻击提升",
   "desc": "攻击 +3.825（标准值，随品质浮动）",
   "pointCost": 3,
   "costText": "3 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 3.06–3.366 · 青三档 7.14–7.65",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "atk_flat",
     "key": "攻击",
     "kind": "num",
     "v": 3.825,
     "value": "3.825",
     "signedValue": "+3.825",
     "label": "攻击 +3.825",
     "rangeText": "绿一档 3.06–3.366 · 青三档 7.14–7.65"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_hp_pct_c1": {
   "id": "rp_hp_pct_c1",
   "name": "生命强化·百分比",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "hp",
   "slotCn": "生命",
   "category": "生命强化",
   "desc": "生命 +8.5%（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 6.8%–7.5% · 青三档 15.9%–17%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "hp_pct",
     "key": "生命",
     "kind": "pct",
     "v": 0.085,
     "value": "8.5%",
     "signedValue": "+8.5%",
     "label": "生命 +8.5%",
     "rangeText": "绿一档 6.8%–7.5% · 青三档 15.9%–17%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_hp_pct": {
   "id": "rp_hp_pct",
   "name": "生命强化·百分比",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "hp",
   "slotCn": "生命",
   "category": "生命强化",
   "desc": "生命 +17%（标准值，随品质浮动）",
   "pointCost": 3,
   "costText": "3 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 13.6%–15% · 青三档 31.7%–34%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "hp_pct",
     "key": "生命",
     "kind": "pct",
     "v": 0.17,
     "value": "17%",
     "signedValue": "+17%",
     "label": "生命 +17%",
     "rangeText": "绿一档 13.6%–15% · 青三档 31.7%–34%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_hp_pct_c3": {
   "id": "rp_hp_pct_c3",
   "name": "生命强化·百分比",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "hp",
   "slotCn": "生命",
   "category": "生命强化",
   "desc": "生命 +25.5%（标准值，随品质浮动）",
   "pointCost": 4,
   "costText": "4 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 20.4%–22.4% · 青三档 47.6%–51%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "hp_pct",
     "key": "生命",
     "kind": "pct",
     "v": 0.255,
     "value": "25.5%",
     "signedValue": "+25.5%",
     "label": "生命 +25.5%",
     "rangeText": "绿一档 20.4%–22.4% · 青三档 47.6%–51%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_hp_flat_c1": {
   "id": "rp_hp_flat_c1",
   "name": "生命强化·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "hp",
   "slotCn": "生命",
   "category": "生命强化",
   "desc": "生命 +8.075（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 6.46–7.106 · 青三档 15.074–16.15",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "hp_flat",
     "key": "生命",
     "kind": "num",
     "v": 8.075,
     "value": "8.075",
     "signedValue": "+8.075",
     "label": "生命 +8.075",
     "rangeText": "绿一档 6.46–7.106 · 青三档 15.074–16.15"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_hp_flat": {
   "id": "rp_hp_flat",
   "name": "生命强化·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "hp",
   "slotCn": "生命",
   "category": "生命强化",
   "desc": "生命 +16.15（标准值，随品质浮动）",
   "pointCost": 2,
   "costText": "2 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 12.92–14.212 · 青三档 30.147–32.3",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "hp_flat",
     "key": "生命",
     "kind": "num",
     "v": 16.15,
     "value": "16.15",
     "signedValue": "+16.15",
     "label": "生命 +16.15",
     "rangeText": "绿一档 12.92–14.212 · 青三档 30.147–32.3"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_hp_flat_c3": {
   "id": "rp_hp_flat_c3",
   "name": "生命强化·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "hp",
   "slotCn": "生命",
   "category": "生命强化",
   "desc": "生命 +24.225（标准值，随品质浮动）",
   "pointCost": 2,
   "costText": "2 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 19.38–21.318 · 青三档 45.221–48.45",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "hp_flat",
     "key": "生命",
     "kind": "num",
     "v": 24.225,
     "value": "24.225",
     "signedValue": "+24.225",
     "label": "生命 +24.225",
     "rangeText": "绿一档 19.38–21.318 · 青三档 45.221–48.45"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_def_flat_c1": {
   "id": "rp_def_flat_c1",
   "name": "防御强化·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "def",
   "slotCn": "防御",
   "category": "防御强化",
   "desc": "防御 +4.08（标准值，按 (def+defK) 基准；随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 3.264–3.59 · 青三档 7.616–8.16",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "def_flat",
     "key": "防御",
     "kind": "num",
     "v": 4.08,
     "value": "4.08",
     "signedValue": "+4.08",
     "label": "防御 +4.08",
     "rangeText": "绿一档 3.264–3.59 · 青三档 7.616–8.16"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_def_flat": {
   "id": "rp_def_flat",
   "name": "防御强化·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "def",
   "slotCn": "防御",
   "category": "防御强化",
   "desc": "防御 +8.16（标准值，按 (def+defK) 基准；随品质浮动）",
   "pointCost": 2,
   "costText": "2 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 6.528–7.181 · 青三档 15.232–16.32",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "def_flat",
     "key": "防御",
     "kind": "num",
     "v": 8.16,
     "value": "8.16",
     "signedValue": "+8.16",
     "label": "防御 +8.16",
     "rangeText": "绿一档 6.528–7.181 · 青三档 15.232–16.32"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_def_flat_c3": {
   "id": "rp_def_flat_c3",
   "name": "防御强化·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "def",
   "slotCn": "防御",
   "category": "防御强化",
   "desc": "防御 +12.24（标准值，按 (def+defK) 基准；随品质浮动）",
   "pointCost": 3,
   "costText": "3 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 9.792–10.771 · 青三档 22.848–24.48",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "def_flat",
     "key": "防御",
     "kind": "num",
     "v": 12.24,
     "value": "12.24",
     "signedValue": "+12.24",
     "label": "防御 +12.24",
     "rangeText": "绿一档 9.792–10.771 · 青三档 22.848–24.48"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_sp_opt_c1": {
   "id": "rp_sp_opt_c1",
   "name": "SP 优化·上限",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "sp",
   "slotCn": "体力",
   "category": "SP 优化",
   "desc": "SP 上限 +8.5%（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 6.8%–7.5% · 青三档 15.9%–17%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "sp_cap",
     "key": "SP 上限",
     "kind": "pct",
     "v": 0.085,
     "value": "8.5%",
     "signedValue": "+8.5%",
     "label": "SP 上限 +8.5%",
     "rangeText": "绿一档 6.8%–7.5% · 青三档 15.9%–17%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_sp_opt": {
   "id": "rp_sp_opt",
   "name": "SP 优化·上限",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "sp",
   "slotCn": "体力",
   "category": "SP 优化",
   "desc": "SP 上限 +17%（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 13.6%–15% · 青三档 31.7%–34%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "sp_cap",
     "key": "SP 上限",
     "kind": "pct",
     "v": 0.17,
     "value": "17%",
     "signedValue": "+17%",
     "label": "SP 上限 +17%",
     "rangeText": "绿一档 13.6%–15% · 青三档 31.7%–34%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_sp_opt_c3": {
   "id": "rp_sp_opt_c3",
   "name": "SP 优化·上限",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "sp",
   "slotCn": "体力",
   "category": "SP 优化",
   "desc": "SP 上限 +25.5%（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 20.4%–22.4% · 青三档 47.6%–51%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "sp_cap",
     "key": "SP 上限",
     "kind": "pct",
     "v": 0.255,
     "value": "25.5%",
     "signedValue": "+25.5%",
     "label": "SP 上限 +25.5%",
     "rangeText": "绿一档 20.4%–22.4% · 青三档 47.6%–51%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_sp_flat_c1": {
   "id": "rp_sp_flat_c1",
   "name": "SP 强化·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "sp",
   "slotCn": "体力",
   "category": "SP 强化",
   "desc": "SP +6.205（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 4.964–5.46 · 青三档 11.583–12.41",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "sp_flat",
     "key": "SP",
     "kind": "num",
     "v": 6.205,
     "value": "6.205",
     "signedValue": "+6.205",
     "label": "SP +6.205",
     "rangeText": "绿一档 4.964–5.46 · 青三档 11.583–12.41"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_sp_flat": {
   "id": "rp_sp_flat",
   "name": "SP 强化·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "sp",
   "slotCn": "体力",
   "category": "SP 强化",
   "desc": "SP +12.41（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 9.928–10.921 · 青三档 23.166–24.82",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "sp_flat",
     "key": "SP",
     "kind": "num",
     "v": 12.41,
     "value": "12.41",
     "signedValue": "+12.41",
     "label": "SP +12.41",
     "rangeText": "绿一档 9.928–10.921 · 青三档 23.166–24.82"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_sp_flat_c3": {
   "id": "rp_sp_flat_c3",
   "name": "SP 强化·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "sp",
   "slotCn": "体力",
   "category": "SP 强化",
   "desc": "SP +18.615（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 14.892–16.381 · 青三档 34.749–37.23",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "sp_flat",
     "key": "SP",
     "kind": "num",
     "v": 18.615,
     "value": "18.615",
     "signedValue": "+18.615",
     "label": "SP +18.615",
     "rangeText": "绿一档 14.892–16.381 · 青三档 34.749–37.23"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_mp_opt_c1": {
   "id": "rp_mp_opt_c1",
   "name": "MP 优化·上限",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "mp",
   "slotCn": "法力",
   "category": "MP 优化",
   "desc": "MP 上限 +8.5%（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 6.8%–7.5% · 青三档 15.9%–17%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "mp_cap",
     "key": "MP 上限",
     "kind": "pct",
     "v": 0.085,
     "value": "8.5%",
     "signedValue": "+8.5%",
     "label": "MP 上限 +8.5%",
     "rangeText": "绿一档 6.8%–7.5% · 青三档 15.9%–17%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_mp_opt": {
   "id": "rp_mp_opt",
   "name": "MP 优化·上限",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "mp",
   "slotCn": "法力",
   "category": "MP 优化",
   "desc": "MP 上限 +17%（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 13.6%–15% · 青三档 31.7%–34%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "mp_cap",
     "key": "MP 上限",
     "kind": "pct",
     "v": 0.17,
     "value": "17%",
     "signedValue": "+17%",
     "label": "MP 上限 +17%",
     "rangeText": "绿一档 13.6%–15% · 青三档 31.7%–34%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_mp_opt_c3": {
   "id": "rp_mp_opt_c3",
   "name": "MP 优化·上限",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "mp",
   "slotCn": "法力",
   "category": "MP 优化",
   "desc": "MP 上限 +25.5%（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 20.4%–22.4% · 青三档 47.6%–51%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "mp_cap",
     "key": "MP 上限",
     "kind": "pct",
     "v": 0.255,
     "value": "25.5%",
     "signedValue": "+25.5%",
     "label": "MP 上限 +25.5%",
     "rangeText": "绿一档 20.4%–22.4% · 青三档 47.6%–51%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_mp_flat_c1": {
   "id": "rp_mp_flat_c1",
   "name": "MP 强化·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "mp",
   "slotCn": "法力",
   "category": "MP 强化",
   "desc": "MP +5.27（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 4.216–4.638 · 青三档 9.838–10.54",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "mp_flat",
     "key": "MP",
     "kind": "num",
     "v": 5.27,
     "value": "5.27",
     "signedValue": "+5.27",
     "label": "MP +5.27",
     "rangeText": "绿一档 4.216–4.638 · 青三档 9.838–10.54"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_mp_flat": {
   "id": "rp_mp_flat",
   "name": "MP 强化·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "mp",
   "slotCn": "法力",
   "category": "MP 强化",
   "desc": "MP +10.54（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 8.432–9.275 · 青三档 19.675–21.08",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "mp_flat",
     "key": "MP",
     "kind": "num",
     "v": 10.54,
     "value": "10.54",
     "signedValue": "+10.54",
     "label": "MP +10.54",
     "rangeText": "绿一档 8.432–9.275 · 青三档 19.675–21.08"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_mp_flat_c3": {
   "id": "rp_mp_flat_c3",
   "name": "MP 强化·数值",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "mp",
   "slotCn": "法力",
   "category": "MP 强化",
   "desc": "MP +15.81（标准值，随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 12.648–13.913 · 青三档 29.513–31.62",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "mp_flat",
     "key": "MP",
     "kind": "num",
     "v": 15.81,
     "value": "15.81",
     "signedValue": "+15.81",
     "label": "MP +15.81",
     "rangeText": "绿一档 12.648–13.913 · 青三档 29.513–31.62"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_regen": {
   "id": "rp_regen",
   "name": "再生",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "special",
   "slotCn": "特殊",
   "category": "回复",
   "desc": "每 tick 生命 +1（基准场次 T=20 时 EP ≈ 21%；随品质浮动）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1
   ],
   "tiersText": "仅一档",
   "tierShort": "仅一档",
   "tierLine": "仅一档 — 绿一档 0.8–0.88 · 青三档 1.867–2",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "hp_regen",
     "key": "每帧生命",
     "kind": "int",
     "v": 1,
     "value": "1",
     "signedValue": "+1",
     "label": "每帧生命 +1",
     "rangeText": "绿一档 0.8–0.88 · 青三档 1.867–2"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_sp_regen": {
   "id": "rp_sp_regen",
   "name": "体力循环",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "sp",
   "slotCn": "体力",
   "category": "SP 优化",
   "desc": "每 tick SP +1（价值 ∝ 战斗时长与资源模型）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1
   ],
   "tiersText": "仅一档",
   "tierShort": "仅一档",
   "tierLine": "仅一档 — 绿一档 0.8–0.88 · 青三档 1.867–2",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "sp_regen",
     "key": "每帧体力",
     "kind": "int",
     "v": 1,
     "value": "1",
     "signedValue": "+1",
     "label": "每帧体力 +1",
     "rangeText": "绿一档 0.8–0.88 · 青三档 1.867–2"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_mp_regen": {
   "id": "rp_mp_regen",
   "name": "法力循环",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "mp",
   "slotCn": "法力",
   "category": "MP 优化",
   "desc": "每 tick MP +1（价值 ∝ 战斗时长与资源模型）",
   "pointCost": 1,
   "costText": "1 点",
   "tiers": [
    1
   ],
   "tiersText": "仅一档",
   "tierShort": "仅一档",
   "tierLine": "仅一档 — 绿一档 0.8–0.88 · 青三档 1.867–2",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "mp_regen",
     "key": "每帧法力",
     "kind": "int",
     "v": 1,
     "value": "1",
     "signedValue": "+1",
     "label": "每帧法力 +1",
     "rangeText": "绿一档 0.8–0.88 · 青三档 1.867–2"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_dodge": {
   "id": "rp_dodge",
   "name": "闪避",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "special",
   "slotCn": "特殊",
   "category": "闪避",
   "desc": "闪避率 +14.53%（标准值，随品质浮动；累加封顶 100%）",
   "pointCost": 3,
   "costText": "3 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 11.6%–12.8% · 青三档 27.1%–29.1%",
   "unlockTier": "mythic",
   "unlockTierCn": "青",
   "affixes": [
    {
     "id": "dodge_chance",
     "key": "闪避率",
     "kind": "pct",
     "v": 0.1453,
     "value": "14.53%",
     "signedValue": "+14.53%",
     "label": "闪避率 +14.53%",
     "rangeText": "绿一档 11.6%–12.8% · 青三档 27.1%–29.1%"
    }
   ],
   "forTypes": [],
   "forTypesCn": [],
   "withDodgeAction": 0.3453,
   "withDodgeActionText": "34.53%"
  },
  "rp_dodge_c3": {
   "id": "rp_dodge_c3",
   "name": "闪避",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "special",
   "slotCn": "特殊",
   "category": "闪避",
   "desc": "闪避率 +20.32%（标准值，随品质浮动）",
   "pointCost": 5,
   "costText": "5 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 16.3%–17.9% · 青三档 37.9%–40.6%",
   "unlockTier": "mythic",
   "unlockTierCn": "青",
   "affixes": [
    {
     "id": "dodge_chance",
     "key": "闪避率",
     "kind": "pct",
     "v": 0.2032,
     "value": "20.32%",
     "signedValue": "+20.32%",
     "label": "闪避率 +20.32%",
     "rangeText": "绿一档 16.3%–17.9% · 青三档 37.9%–40.6%"
    }
   ],
   "forTypes": [],
   "forTypesCn": [],
   "withDodgeAction": 0.4032,
   "withDodgeActionText": "40.32%"
  },
  "rp_crit": {
   "id": "rp_crit",
   "name": "暴击",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "special",
   "slotCn": "特殊",
   "category": "暴击",
   "desc": "暴击率 +17%（标准值，随品质浮动；暴击倍率 2.0）",
   "pointCost": 2,
   "costText": "2 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 13.6%–15% · 青三档 31.7%–34%",
   "unlockTier": "epic",
   "unlockTierCn": "紫",
   "affixes": [
    {
     "id": "crit_chance",
     "key": "暴击率",
     "kind": "pct",
     "v": 0.17,
     "value": "17%",
     "signedValue": "+17%",
     "label": "暴击率 +17%",
     "rangeText": "绿一档 13.6%–15% · 青三档 31.7%–34%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_crit_c3": {
   "id": "rp_crit_c3",
   "name": "暴击",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "special",
   "slotCn": "特殊",
   "category": "暴击",
   "desc": "暴击率 +25.5%（标准值，随品质浮动）",
   "pointCost": 3,
   "costText": "3 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 20.4%–22.4% · 青三档 47.6%–51%",
   "unlockTier": "epic",
   "unlockTierCn": "紫",
   "affixes": [
    {
     "id": "crit_chance",
     "key": "暴击率",
     "kind": "pct",
     "v": 0.255,
     "value": "25.5%",
     "signedValue": "+25.5%",
     "label": "暴击率 +25.5%",
     "rangeText": "绿一档 20.4%–22.4% · 青三档 47.6%–51%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_lifesteal": {
   "id": "rp_lifesteal",
   "name": "吸血",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "special",
   "slotCn": "特殊",
   "category": "吸血",
   "desc": "吸血 +17%（标准值，随品质浮动）",
   "pointCost": 2,
   "costText": "2 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 13.6%–15% · 青三档 31.7%–34%",
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "affixes": [
    {
     "id": "lifesteal",
     "key": "吸血",
     "kind": "pct",
     "v": 0.17,
     "value": "17%",
     "signedValue": "+17%",
     "label": "吸血 +17%",
     "rangeText": "绿一档 13.6%–15% · 青三档 31.7%–34%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_lifesteal_c3": {
   "id": "rp_lifesteal_c3",
   "name": "吸血",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "special",
   "slotCn": "特殊",
   "category": "吸血",
   "desc": "吸血 +25.5%（标准值，随品质浮动）",
   "pointCost": 3,
   "costText": "3 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 20.4%–22.4% · 青三档 47.6%–51%",
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "affixes": [
    {
     "id": "lifesteal",
     "key": "吸血",
     "kind": "pct",
     "v": 0.255,
     "value": "25.5%",
     "signedValue": "+25.5%",
     "label": "吸血 +25.5%",
     "rangeText": "绿一档 20.4%–22.4% · 青三档 47.6%–51%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_thorns": {
   "id": "rp_thorns",
   "name": "荆棘",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "special",
   "slotCn": "特殊",
   "category": "荆棘",
   "desc": "受击反弹 攻击者攻击力 × 11.33%（标准值，随品质浮动）",
   "pointCost": 3,
   "costText": "3 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 9.1%–10% · 青三档 21.1%–22.7%",
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "affixes": [
    {
     "id": "thorns",
     "key": "受击反弹：攻击者攻击力 ×",
     "kind": "pct",
     "v": 0.1133,
     "value": "11.33%",
     "signedValue": "11.33%",
     "label": "受击反弹：攻击者攻击力 ×11.33%",
     "rangeText": "绿一档 9.1%–10% · 青三档 21.1%–22.7%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_thorns_c3": {
   "id": "rp_thorns_c3",
   "name": "荆棘",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "special",
   "slotCn": "特殊",
   "category": "荆棘",
   "desc": "受击反弹 攻击者攻击力 × 17%（标准值，随品质浮动）",
   "pointCost": 4,
   "costText": "4 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 13.6%–15% · 青三档 31.7%–34%",
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "affixes": [
    {
     "id": "thorns",
     "key": "受击反弹：攻击者攻击力 ×",
     "kind": "pct",
     "v": 0.17,
     "value": "17%",
     "signedValue": "17%",
     "label": "受击反弹：攻击者攻击力 ×17%",
     "rangeText": "绿一档 13.6%–15% · 青三档 31.7%–34%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_critdmg": {
   "id": "rp_critdmg",
   "name": "致命",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "special",
   "slotCn": "特殊",
   "category": "致命",
   "desc": "暴击倍率 +0.34（标准值，随品质浮动；需配合暴击率使用）",
   "pointCost": 2,
   "costText": "2 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 0.272–0.299 · 青三档 0.635–0.68",
   "unlockTier": "epic",
   "unlockTierCn": "紫",
   "affixes": [
    {
     "id": "critMul",
     "key": "暴击倍率",
     "kind": "num",
     "v": 0.34,
     "value": "0.34",
     "signedValue": "+0.34",
     "label": "暴击倍率 +0.34",
     "rangeText": "绿一档 0.272–0.299 · 青三档 0.635–0.68",
     "at50CritText": "17%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "rp_lowhp": {
   "id": "rp_lowhp",
   "name": "背水",
   "kind": "rolePlugin",
   "kindCn": "角色插件",
   "slot": "special",
   "slotCn": "特殊",
   "category": "背水",
   "desc": "生命低于 50% 时 攻击 +51%（标准值，随品质浮动）",
   "pointCost": 3,
   "costText": "3 点",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 40.8%–44.9% · 青三档 95.2%–102%",
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "affixes": [
    {
     "id": "lowHpAtk",
     "key": "生命低于 50% 时攻击",
     "kind": "pct",
     "v": 0.51,
     "value": "51%",
     "signedValue": "+51%",
     "label": "生命低于 50% 时攻击 +51%",
     "rangeText": "绿一档 40.8%–44.9% · 青三档 95.2%–102%"
    }
   ],
   "forTypes": [],
   "forTypesCn": [],
   "lowHpMul": 1.51,
   "lowHpMulText": "1.51",
   "twoStacksMul": 2.02,
   "twoStacksMulText": "2.02"
  },
  "sk_mult": {
   "id": "sk_mult",
   "name": "增伤",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "general",
   "slotCn": "通用",
   "category": "增伤",
   "desc": "倍率 +8.5%（标准值，随品质浮动）",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 6.8%–7.5% · 青三档 15.9%–17%",
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "affixes": [
    {
     "id": "mult_up",
     "key": "技能倍率",
     "kind": "pct",
     "v": 0.085,
     "value": "8.5%",
     "signedValue": "+8.5%",
     "label": "技能倍率 +8.5%",
     "rangeText": "绿一档 6.8%–7.5% · 青三档 15.9%–17%",
     "onePlusText": "1.085",
     "twoStacksText": "1.177"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "sk_crit": {
   "id": "sk_crit",
   "name": "暴击率",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "general",
   "slotCn": "通用",
   "category": "暴击",
   "desc": "暴击率 +8.5%（标准值，随品质浮动）",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 6.8%–7.5% · 青三档 15.9%–17%",
   "unlockTier": "epic",
   "unlockTierCn": "紫",
   "affixes": [
    {
     "id": "crit_chance",
     "key": "暴击率",
     "kind": "pct",
     "v": 0.085,
     "value": "8.5%",
     "signedValue": "+8.5%",
     "label": "暴击率 +8.5%",
     "rangeText": "绿一档 6.8%–7.5% · 青三档 15.9%–17%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "sk_critdmg": {
   "id": "sk_critdmg",
   "name": "暴击伤害",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "general",
   "slotCn": "通用",
   "category": "致命",
   "desc": "暴击倍率 +0.17（标准值，按 50% 暴击率折算 = +8.5% 伤害）",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 0.136–0.15 · 青三档 0.317–0.34",
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "affixes": [
    {
     "id": "critMul",
     "key": "暴击倍率",
     "kind": "num",
     "v": 0.17,
     "value": "0.17",
     "signedValue": "+0.17",
     "label": "暴击倍率 +0.17",
     "rangeText": "绿一档 0.136–0.15 · 青三档 0.317–0.34",
     "at50CritText": "8.5%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "sk_cd_down": {
   "id": "sk_cd_down",
   "name": "冷却缩减",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "general",
   "slotCn": "通用",
   "category": "冷却",
   "desc": "冷却 −25%（向下取整，下限 1）",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 20%–22% · 青三档 46.7%–50%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "cooldown_down",
     "key": "冷却",
     "kind": "pct",
     "v": 0.25,
     "value": "25%",
     "signedValue": "−25%",
     "label": "冷却 −25%",
     "rangeText": "绿一档 20%–22% · 青三档 46.7%–50%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "sk_sp_down": {
   "id": "sk_sp_down",
   "name": "体力消耗",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "general",
   "slotCn": "通用",
   "category": "减耗",
   "desc": "SP 消耗 −20%",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 16%–17.6% · 青三档 37.3%–40%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "cost_down_sp",
     "key": "SP 消耗",
     "kind": "pct",
     "v": 0.2,
     "value": "20%",
     "signedValue": "−20%",
     "label": "SP 消耗 −20%",
     "rangeText": "绿一档 16%–17.6% · 青三档 37.3%–40%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "sk_mp_down": {
   "id": "sk_mp_down",
   "name": "法力消耗",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "general",
   "slotCn": "通用",
   "category": "减耗",
   "desc": "MP 消耗 −20%",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 16%–17.6% · 青三档 37.3%–40%",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [
    {
     "id": "cost_down_mp",
     "key": "MP 消耗",
     "kind": "pct",
     "v": 0.2,
     "value": "20%",
     "signedValue": "−20%",
     "label": "MP 消耗 −20%",
     "rangeText": "绿一档 16%–17.6% · 青三档 37.3%–40%"
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "sk_true": {
   "id": "sk_true",
   "name": "真实伤害",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "general",
   "slotCn": "通用",
   "category": "真伤",
   "desc": "倍率 −10%，整次命中改为真实伤害（无视防御）",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档 — 绿一档 −8%–8.8% · 青三档 −18.7%–20%",
   "unlockTier": "epic",
   "unlockTierCn": "紫",
   "affixes": [
    {
     "id": "mult_up",
     "key": "技能倍率",
     "kind": "pct",
     "v": -0.1,
     "value": "10%",
     "signedValue": "−10%",
     "label": "技能倍率 −10%",
     "rangeText": "绿一档 −8%–8.8% · 青三档 −18.7%–20%"
    },
    {
     "id": "true_convert",
     "key": "整次命中改真伤",
     "kind": "flag",
     "v": 1,
     "value": "是",
     "label": "整次命中改真伤",
     "rangeText": ""
    }
   ],
   "forTypes": [],
   "forTypesCn": []
  },
  "ex_longsword": {
   "id": "ex_longsword",
   "name": "双刀",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "近战·双刀",
   "desc": "范围改为 [0,3]",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "epic",
   "unlockTierCn": "紫",
   "affixes": [],
   "forTypes": [
    "melee"
   ],
   "forTypesCn": [
    "近战"
   ],
   "overrides": {
    "range": [
     0,
     3
    ],
    "cost": {
     "hp": 0,
     "mp": 8,
     "sp": 25
    },
    "cooldown": 5
   },
   "overrideList": [
    {
     "key": "range",
     "label": "射程",
     "value": "0~3"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 8 / 体力 25"
    }
   ],
   "specials": null,
   "specialsText": "",
   "hitText": "",
   "castText": "",
   "baseSkillId": "skill_melee",
   "baseSkillName": "近战",
   "merged": {
    "range": [
     0,
     3
    ],
    "cost": {
     "hp": 0,
     "mp": 8,
     "sp": 25
    },
    "cooldown": 5,
    "multiplier": 2.6,
    "bulletLevel": 2,
    "bulletCount": null,
    "area": null,
    "distance": null,
    "falloff": 0,
    "rangeText": "0~3",
    "costText": "法力 8 / 体力 25",
    "areaText": null
   },
   "mergedText": [
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "2.6"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "2"
    },
    {
     "key": "range",
     "label": "射程",
     "value": "0~3"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 8 / 体力 25"
    }
   ],
   "assembly": {
    "cooldown": 7,
    "cost": {
     "mp": 12,
     "sp": 38,
     "hp": 0
    },
    "costText": "法力 12 / 体力 38"
   },
   "baseAssembly": {
    "cooldown": 6,
    "cost": {
     "mp": 6,
     "sp": 17,
     "hp": 0
    },
    "costText": "法力 6 / 体力 17"
   }
  },
  "ex_dagger": {
   "id": "ex_dagger",
   "name": "匕首",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "近战·匕首",
   "desc": "范围改为 [0,1]；暴击率 +25%、暴击倍率 +0.50",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [],
   "forTypes": [
    "melee"
   ],
   "forTypesCn": [
    "近战"
   ],
   "overrides": {
    "range": [
     0,
     1
    ],
    "multiplier": 2.34,
    "cost": {
     "hp": 0,
     "mp": 3,
     "sp": 10
    },
    "cooldown": 2
   },
   "overrideList": [
    {
     "key": "range",
     "label": "射程",
     "value": "0~1"
    },
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "2.34"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "2 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 3 / 体力 10"
    }
   ],
   "specials": {
    "critChance": 0.25,
    "critMul": 0.5
   },
   "specialsText": "暴击率 +25%、暴击倍率 +0.5",
   "hitText": "",
   "castText": "",
   "baseSkillId": "skill_melee",
   "baseSkillName": "近战",
   "merged": {
    "range": [
     0,
     1
    ],
    "cost": {
     "hp": 0,
     "mp": 3,
     "sp": 10
    },
    "cooldown": 2,
    "multiplier": 2.34,
    "bulletLevel": 2,
    "bulletCount": null,
    "area": null,
    "distance": null,
    "falloff": 0,
    "rangeText": "0~1",
    "costText": "法力 3 / 体力 10",
    "areaText": null
   },
   "mergedText": [
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "2.34"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "2"
    },
    {
     "key": "range",
     "label": "射程",
     "value": "0~1"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "2 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 3 / 体力 10"
    }
   ],
   "assembly": {
    "cooldown": 4,
    "cost": {
     "mp": 5,
     "sp": 15,
     "hp": 0
    },
    "costText": "法力 5 / 体力 15"
   },
   "baseAssembly": {
    "cooldown": 6,
    "cost": {
     "mp": 6,
     "sp": 17,
     "hp": 0
    },
    "costText": "法力 6 / 体力 17"
   }
  },
  "ex_whirl": {
   "id": "ex_whirl",
   "name": "旋风斩",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "近战·旋风斩",
   "desc": "范围改为 [-1,1]",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [],
   "forTypes": [
    "melee"
   ],
   "forTypesCn": [
    "近战"
   ],
   "overrides": {
    "range": [
     -1,
     1
    ],
    "cost": {
     "hp": 0,
     "mp": 4,
     "sp": 13
    },
    "cooldown": 3
   },
   "overrideList": [
    {
     "key": "range",
     "label": "射程",
     "value": "-1~1"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "3 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 4 / 体力 13"
    }
   ],
   "specials": null,
   "specialsText": "",
   "hitText": "",
   "castText": "",
   "baseSkillId": "skill_melee",
   "baseSkillName": "近战",
   "merged": {
    "range": [
     -1,
     1
    ],
    "cost": {
     "hp": 0,
     "mp": 4,
     "sp": 13
    },
    "cooldown": 3,
    "multiplier": 2.6,
    "bulletLevel": 2,
    "bulletCount": null,
    "area": null,
    "distance": null,
    "falloff": 0,
    "rangeText": "-1~1",
    "costText": "法力 4 / 体力 13",
    "areaText": null
   },
   "mergedText": [
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "2.6"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "2"
    },
    {
     "key": "range",
     "label": "射程",
     "value": "-1~1"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "3 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 4 / 体力 13"
    }
   ],
   "assembly": {
    "cooldown": 5,
    "cost": {
     "mp": 6,
     "sp": 20,
     "hp": 0
    },
    "costText": "法力 6 / 体力 20"
   },
   "baseAssembly": {
    "cooldown": 6,
    "cost": {
     "mp": 6,
     "sp": 17,
     "hp": 0
    },
    "costText": "法力 6 / 体力 17"
   }
  },
  "ex_hammer": {
   "id": "ex_hammer",
   "name": "重锤",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "近战·重锤",
   "desc": "命中后施加 1 tick 眩晕",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "affixes": [],
   "forTypes": [
    "melee"
   ],
   "forTypesCn": [
    "近战"
   ],
   "overrides": {
    "range": [
     0,
     2
    ],
    "cost": {
     "hp": 0,
     "mp": 10,
     "sp": 29
    },
    "cooldown": 5
   },
   "overrideList": [
    {
     "key": "range",
     "label": "射程",
     "value": "0~2"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 10 / 体力 29"
    }
   ],
   "specials": null,
   "specialsText": "",
   "hitText": "命中眩晕 1 帧",
   "castText": "",
   "baseSkillId": "skill_melee",
   "baseSkillName": "近战",
   "merged": {
    "range": [
     0,
     2
    ],
    "cost": {
     "hp": 0,
     "mp": 10,
     "sp": 29
    },
    "cooldown": 5,
    "multiplier": 2.6,
    "bulletLevel": 2,
    "bulletCount": null,
    "area": null,
    "distance": null,
    "falloff": 0,
    "rangeText": "0~2",
    "costText": "法力 10 / 体力 29",
    "areaText": null
   },
   "mergedText": [
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "2.6"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "2"
    },
    {
     "key": "range",
     "label": "射程",
     "value": "0~2"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 10 / 体力 29"
    }
   ],
   "assembly": {
    "cooldown": 7,
    "cost": {
     "mp": 15,
     "sp": 44,
     "hp": 0
    },
    "costText": "法力 15 / 体力 44"
   },
   "baseAssembly": {
    "cooldown": 6,
    "cost": {
     "mp": 6,
     "sp": 17,
     "hp": 0
    },
    "costText": "法力 6 / 体力 17"
   }
  },
  "ex_pierce": {
   "id": "ex_pierce",
   "name": "穿甲",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "平射·穿甲",
   "desc": "弹幕等级 +2；倍率 1.40",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [],
   "forTypes": [
    "straight"
   ],
   "forTypesCn": [
    "平射"
   ],
   "overrides": {
    "bulletLevel": 1,
    "multiplier": 1.1,
    "cost": {
     "hp": 0,
     "mp": 14,
     "sp": 4
    },
    "cooldown": 5
   },
   "overrideList": [
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "1.1"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "1"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 14 / 体力 4"
    }
   ],
   "specials": null,
   "specialsText": "",
   "hitText": "",
   "castText": "",
   "baseSkillId": "skill_straight",
   "baseSkillName": "平射",
   "merged": {
    "range": 5,
    "cost": {
     "hp": 0,
     "mp": 14,
     "sp": 4
    },
    "cooldown": 5,
    "multiplier": 1.1,
    "bulletLevel": 1,
    "bulletCount": 1,
    "area": null,
    "distance": null,
    "falloff": 0,
    "rangeText": "5",
    "costText": "法力 14 / 体力 4",
    "areaText": null
   },
   "mergedText": [
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "1.1"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "1"
    },
    {
     "key": "bulletCount",
     "label": "弹数",
     "value": "1"
    },
    {
     "key": "range",
     "label": "射程",
     "value": "5"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 14 / 体力 4"
    }
   ],
   "assembly": {
    "cooldown": 7,
    "cost": {
     "mp": 21,
     "sp": 6,
     "hp": 0
    },
    "costText": "法力 21 / 体力 6"
   },
   "baseAssembly": {
    "cooldown": 4,
    "cost": {
     "mp": 11,
     "sp": 3,
     "hp": 0
    },
    "costText": "法力 11 / 体力 3"
   }
  },
  "ex_rapid": {
   "id": "ex_rapid",
   "name": "连射",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "平射·连射",
   "desc": "弹幕数随品质；单发伤害降低；弹幕等级 −1",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [],
   "forTypes": [
    "straight"
   ],
   "forTypesCn": [
    "平射"
   ],
   "overrides": {
    "bulletLevel": 4,
    "bulletCount": 3,
    "multiplier": 0.45,
    "cost": {
     "hp": 0,
     "mp": 11,
     "sp": 3
    },
    "cooldown": 2
   },
   "overrideList": [
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "0.45"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "4"
    },
    {
     "key": "bulletCount",
     "label": "弹数",
     "value": "3"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "2 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 11 / 体力 3"
    }
   ],
   "specials": null,
   "specialsText": "",
   "hitText": "",
   "castText": "",
   "qualityOverrides": {
    "common": {
     "bulletCount": 3
    },
    "rare": {
     "bulletCount": 3
    },
    "epic": {
     "bulletCount": 4
    },
    "legendary": {
     "bulletCount": 4
    },
    "mythic": {
     "bulletCount": 5
    }
   },
   "bulletCountByQualityText": "3/3/4/4/5",
   "baseSkillId": "skill_straight",
   "baseSkillName": "平射",
   "merged": {
    "range": 5,
    "cost": {
     "hp": 0,
     "mp": 11,
     "sp": 3
    },
    "cooldown": 2,
    "multiplier": 0.45,
    "bulletLevel": 4,
    "bulletCount": 3,
    "area": null,
    "distance": null,
    "falloff": 0,
    "rangeText": "5",
    "costText": "法力 11 / 体力 3",
    "areaText": null
   },
   "mergedText": [
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "0.45"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "4"
    },
    {
     "key": "bulletCount",
     "label": "弹数",
     "value": "3"
    },
    {
     "key": "range",
     "label": "射程",
     "value": "5"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "2 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 11 / 体力 3"
    }
   ],
   "assembly": {
    "cooldown": 4,
    "cost": {
     "mp": 17,
     "sp": 5,
     "hp": 0
    },
    "costText": "法力 17 / 体力 5"
   },
   "baseAssembly": {
    "cooldown": 4,
    "cost": {
     "mp": 11,
     "sp": 3,
     "hp": 0
    },
    "costText": "法力 11 / 体力 3"
   }
  },
  "ex_scatter": {
   "id": "ex_scatter",
   "name": "霰弹",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "平射·霰弹",
   "desc": "射程 −3、弹幕 +4、单发伤害降低、命中击退、弹幕等级 −1",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "epic",
   "unlockTierCn": "紫",
   "affixes": [],
   "forTypes": [
    "straight"
   ],
   "forTypesCn": [
    "平射"
   ],
   "overrides": {
    "range": 2,
    "bulletCount": 5,
    "bulletLevel": 4,
    "multiplier": 0.5,
    "cost": {
     "hp": 0,
     "mp": 21,
     "sp": 7
    },
    "cooldown": 5
   },
   "overrideList": [
    {
     "key": "range",
     "label": "射程",
     "value": "2"
    },
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "0.5"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "4"
    },
    {
     "key": "bulletCount",
     "label": "弹数",
     "value": "5"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 21 / 体力 7"
    }
   ],
   "specials": null,
   "specialsText": "",
   "hitText": "命中击退 1 格",
   "castText": "",
   "baseSkillId": "skill_straight",
   "baseSkillName": "平射",
   "merged": {
    "range": 2,
    "cost": {
     "hp": 0,
     "mp": 21,
     "sp": 7
    },
    "cooldown": 5,
    "multiplier": 0.5,
    "bulletLevel": 4,
    "bulletCount": 5,
    "area": null,
    "distance": null,
    "falloff": 0,
    "rangeText": "2",
    "costText": "法力 21 / 体力 7",
    "areaText": null
   },
   "mergedText": [
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "0.5"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "4"
    },
    {
     "key": "bulletCount",
     "label": "弹数",
     "value": "5"
    },
    {
     "key": "range",
     "label": "射程",
     "value": "2"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 21 / 体力 7"
    }
   ],
   "assembly": {
    "cooldown": 7,
    "cost": {
     "mp": 32,
     "sp": 11,
     "hp": 0
    },
    "costText": "法力 32 / 体力 11"
   },
   "baseAssembly": {
    "cooldown": 4,
    "cost": {
     "mp": 11,
     "sp": 3,
     "hp": 0
    },
    "costText": "法力 11 / 体力 3"
   }
  },
  "ex_snipe": {
   "id": "ex_snipe",
   "name": "狙击",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "平射·狙击",
   "desc": "弹幕等级 +1、射程 +3；暴击率 +30%、暴击倍率 +0.50",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "affixes": [],
   "forTypes": [
    "straight"
   ],
   "forTypesCn": [
    "平射"
   ],
   "overrides": {
    "bulletLevel": 2,
    "range": 8,
    "multiplier": 1,
    "cost": {
     "hp": 0,
     "mp": 17,
     "sp": 5
    },
    "cooldown": 3
   },
   "overrideList": [
    {
     "key": "range",
     "label": "射程",
     "value": "8"
    },
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "1"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "2"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "3 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 17 / 体力 5"
    }
   ],
   "specials": {
    "critChance": 0.3,
    "critMul": 0.5
   },
   "specialsText": "暴击率 +30%、暴击倍率 +0.5",
   "hitText": "",
   "castText": "",
   "baseSkillId": "skill_straight",
   "baseSkillName": "平射",
   "merged": {
    "range": 8,
    "cost": {
     "hp": 0,
     "mp": 17,
     "sp": 5
    },
    "cooldown": 3,
    "multiplier": 1,
    "bulletLevel": 2,
    "bulletCount": 1,
    "area": null,
    "distance": null,
    "falloff": 0,
    "rangeText": "8",
    "costText": "法力 17 / 体力 5",
    "areaText": null
   },
   "mergedText": [
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "1"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "2"
    },
    {
     "key": "bulletCount",
     "label": "弹数",
     "value": "1"
    },
    {
     "key": "range",
     "label": "射程",
     "value": "8"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "3 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 17 / 体力 5"
    }
   ],
   "assembly": {
    "cooldown": 5,
    "cost": {
     "mp": 26,
     "sp": 8,
     "hp": 0
    },
    "costText": "法力 26 / 体力 8"
   },
   "baseAssembly": {
    "cooldown": 4,
    "cost": {
     "mp": 11,
     "sp": 3,
     "hp": 0
    },
    "costText": "法力 11 / 体力 3"
   }
  },
  "ex_fireball": {
   "id": "ex_fireball",
   "name": "火球",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "定点·火球",
   "desc": "范围改为 [-1,1]；命中后每 tick 造成 20% 攻击力伤害，持续 3 tick",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "epic",
   "unlockTierCn": "紫",
   "affixes": [],
   "forTypes": [
    "vertical"
   ],
   "forTypesCn": [
    "定点"
   ],
   "overrides": {
    "range": 5,
    "area": [
     -1,
     1
    ],
    "falloff": 0.2,
    "multiplier": 1,
    "cost": {
     "hp": 0,
     "mp": 29,
     "sp": 10
    },
    "cooldown": 6
   },
   "overrideList": [
    {
     "key": "range",
     "label": "射程",
     "value": "5"
    },
    {
     "key": "area",
     "label": "覆盖范围",
     "value": "-1~1"
    },
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "1"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0.2"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "6 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 29 / 体力 10"
    }
   ],
   "specials": null,
   "specialsText": "",
   "hitText": "持续伤害 0.2×3 帧",
   "castText": "",
   "baseSkillId": "skill_vertical",
   "baseSkillName": "定点",
   "merged": {
    "range": 5,
    "cost": {
     "hp": 0,
     "mp": 29,
     "sp": 10
    },
    "cooldown": 6,
    "multiplier": 1,
    "bulletLevel": 1,
    "bulletCount": null,
    "area": [
     -1,
     1
    ],
    "distance": null,
    "falloff": 0.2,
    "rangeText": "5",
    "costText": "法力 29 / 体力 10",
    "areaText": "-1~1"
   },
   "mergedText": [
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "1"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "1"
    },
    {
     "key": "range",
     "label": "射程",
     "value": "5"
    },
    {
     "key": "area",
     "label": "覆盖",
     "value": "-1~1"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0.2"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "6 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 29 / 体力 10"
    }
   ],
   "assembly": {
    "cooldown": 8,
    "cost": {
     "mp": 44,
     "sp": 15,
     "hp": 0
    },
    "costText": "法力 44 / 体力 15"
   },
   "baseAssembly": {
    "cooldown": 4,
    "cost": {
     "mp": 3,
     "sp": 0,
     "hp": 0
    },
    "costText": "法力 3 / 体力 0"
   }
  },
  "ex_rain": {
   "id": "ex_rain",
   "name": "箭雨",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "定点·箭雨",
   "desc": "射程 +2、范围改为 [-2,2]、伤害降低、不再衰减",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [],
   "forTypes": [
    "vertical"
   ],
   "forTypesCn": [
    "定点"
   ],
   "overrides": {
    "range": 7,
    "area": [
     -2,
     2
    ],
    "falloff": 0,
    "multiplier": 0.5,
    "cost": {
     "hp": 0,
     "mp": 25,
     "sp": 8
    },
    "cooldown": 5
   },
   "overrideList": [
    {
     "key": "range",
     "label": "射程",
     "value": "7"
    },
    {
     "key": "area",
     "label": "覆盖范围",
     "value": "-2~2"
    },
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "0.5"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 25 / 体力 8"
    }
   ],
   "specials": null,
   "specialsText": "",
   "hitText": "",
   "castText": "",
   "baseSkillId": "skill_vertical",
   "baseSkillName": "定点",
   "merged": {
    "range": 7,
    "cost": {
     "hp": 0,
     "mp": 25,
     "sp": 8
    },
    "cooldown": 5,
    "multiplier": 0.5,
    "bulletLevel": 1,
    "bulletCount": null,
    "area": [
     -2,
     2
    ],
    "distance": null,
    "falloff": 0,
    "rangeText": "7",
    "costText": "法力 25 / 体力 8",
    "areaText": "-2~2"
   },
   "mergedText": [
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "0.5"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "1"
    },
    {
     "key": "range",
     "label": "射程",
     "value": "7"
    },
    {
     "key": "area",
     "label": "覆盖",
     "value": "-2~2"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 25 / 体力 8"
    }
   ],
   "assembly": {
    "cooldown": 7,
    "cost": {
     "mp": 38,
     "sp": 12,
     "hp": 0
    },
    "costText": "法力 38 / 体力 12"
   },
   "baseAssembly": {
    "cooldown": 4,
    "cost": {
     "mp": 3,
     "sp": 0,
     "hp": 0
    },
    "costText": "法力 3 / 体力 0"
   }
  },
  "ex_vine": {
   "id": "ex_vine",
   "name": "藤蔓",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "定点·藤蔓",
   "desc": "射程 −2；命中 2 tick 眩晕",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [],
   "forTypes": [
    "vertical"
   ],
   "forTypesCn": [
    "定点"
   ],
   "overrides": {
    "range": 3,
    "area": [
     0,
     0
    ],
    "falloff": 0.2,
    "multiplier": 1,
    "cost": {
     "hp": 0,
     "mp": 27,
     "sp": 9
    },
    "cooldown": 6
   },
   "overrideList": [
    {
     "key": "range",
     "label": "射程",
     "value": "3"
    },
    {
     "key": "area",
     "label": "覆盖范围",
     "value": "0~0"
    },
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "1"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0.2"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "6 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 27 / 体力 9"
    }
   ],
   "specials": null,
   "specialsText": "",
   "hitText": "命中眩晕 2 帧",
   "castText": "",
   "baseSkillId": "skill_vertical",
   "baseSkillName": "定点",
   "merged": {
    "range": 3,
    "cost": {
     "hp": 0,
     "mp": 27,
     "sp": 9
    },
    "cooldown": 6,
    "multiplier": 1,
    "bulletLevel": 1,
    "bulletCount": null,
    "area": [
     0,
     0
    ],
    "distance": null,
    "falloff": 0.2,
    "rangeText": "3",
    "costText": "法力 27 / 体力 9",
    "areaText": "0~0"
   },
   "mergedText": [
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "1"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "1"
    },
    {
     "key": "range",
     "label": "射程",
     "value": "3"
    },
    {
     "key": "area",
     "label": "覆盖",
     "value": "0~0"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0.2"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "6 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 27 / 体力 9"
    }
   ],
   "assembly": {
    "cooldown": 8,
    "cost": {
     "mp": 41,
     "sp": 14,
     "hp": 0
    },
    "costText": "法力 41 / 体力 14"
   },
   "baseAssembly": {
    "cooldown": 4,
    "cost": {
     "mp": 3,
     "sp": 0,
     "hp": 0
    },
    "costText": "法力 3 / 体力 0"
   }
  },
  "ex_curse": {
   "id": "ex_curse",
   "name": "诅咒",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "定点·诅咒",
   "desc": "范围改为 [-1,1]；命中 −4 防御 × 3 tick",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "affixes": [],
   "forTypes": [
    "vertical"
   ],
   "forTypesCn": [
    "定点"
   ],
   "overrides": {
    "range": 5,
    "area": [
     -1,
     1
    ],
    "falloff": 0.2,
    "multiplier": 1,
    "cost": {
     "hp": 0,
     "mp": 25,
     "sp": 8
    },
    "cooldown": 5
   },
   "overrideList": [
    {
     "key": "range",
     "label": "射程",
     "value": "5"
    },
    {
     "key": "area",
     "label": "覆盖范围",
     "value": "-1~1"
    },
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "1"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0.2"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 25 / 体力 8"
    }
   ],
   "specials": null,
   "specialsText": "",
   "hitText": "命中防御 −4 × 3 帧",
   "castText": "",
   "baseSkillId": "skill_vertical",
   "baseSkillName": "定点",
   "merged": {
    "range": 5,
    "cost": {
     "hp": 0,
     "mp": 25,
     "sp": 8
    },
    "cooldown": 5,
    "multiplier": 1,
    "bulletLevel": 1,
    "bulletCount": null,
    "area": [
     -1,
     1
    ],
    "distance": null,
    "falloff": 0.2,
    "rangeText": "5",
    "costText": "法力 25 / 体力 8",
    "areaText": "-1~1"
   },
   "mergedText": [
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "1"
    },
    {
     "key": "bulletLevel",
     "label": "弹级",
     "value": "1"
    },
    {
     "key": "range",
     "label": "射程",
     "value": "5"
    },
    {
     "key": "area",
     "label": "覆盖",
     "value": "-1~1"
    },
    {
     "key": "falloff",
     "label": "距离衰减",
     "value": "0.2"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 25 / 体力 8"
    }
   ],
   "assembly": {
    "cooldown": 7,
    "cost": {
     "mp": 38,
     "sp": 12,
     "hp": 0
    },
    "costText": "法力 38 / 体力 12"
   },
   "baseAssembly": {
    "cooldown": 4,
    "cost": {
     "mp": 3,
     "sp": 0,
     "hp": 0
    },
    "costText": "法力 3 / 体力 0"
   }
  },
  "ex_bash": {
   "id": "ex_bash",
   "name": "盾突",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "位移·盾突",
   "desc": "造成伤害；释放时自身 防御 +4 × 2 tick",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "epic",
   "unlockTierCn": "紫",
   "affixes": [],
   "forTypes": [
    "displacement"
   ],
   "forTypesCn": [
    "位移"
   ],
   "overrides": {
    "distance": 3,
    "dealDamage": true,
    "multiplier": 0.8,
    "cost": {
     "hp": 0,
     "mp": 10,
     "sp": 30
    },
    "cooldown": 5
   },
   "overrideList": [
    {
     "key": "distance",
     "label": "位移距离",
     "value": "3 格"
    },
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "0.8"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 10 / 体力 30"
    },
    {
     "key": "dealDamage",
     "label": "造成伤害",
     "value": "是"
    }
   ],
   "specials": null,
   "specialsText": "",
   "hitText": "命中击退 1 格",
   "castText": "释放时自身防御 +4 × 2 帧",
   "baseSkillId": "skill_displace",
   "baseSkillName": "位移",
   "merged": {
    "range": null,
    "cost": {
     "hp": 0,
     "mp": 10,
     "sp": 30
    },
    "cooldown": 5,
    "multiplier": 0.8,
    "bulletLevel": 1,
    "bulletCount": null,
    "area": null,
    "distance": 3,
    "falloff": 0,
    "dealDamage": true,
    "rangeText": "—",
    "costText": "法力 10 / 体力 30",
    "areaText": null
   },
   "mergedText": [
    {
     "key": "distance",
     "label": "距离",
     "value": "3 格"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 10 / 体力 30"
    }
   ],
   "assembly": {
    "cooldown": 7,
    "cost": {
     "mp": 15,
     "sp": 45,
     "hp": 0
    },
    "costText": "法力 15 / 体力 45"
   },
   "baseAssembly": {
    "cooldown": 5,
    "cost": {
     "mp": 6,
     "sp": 20,
     "hp": 0
    },
    "costText": "法力 6 / 体力 20"
   }
  },
  "ex_blink": {
   "id": "ex_blink",
   "name": "瞬移",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "位移·瞬移",
   "desc": "穿过敌人、全程闪避、距离改为 5",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "affixes": [],
   "forTypes": [
    "displacement"
   ],
   "forTypesCn": [
    "位移"
   ],
   "overrides": {
    "distance": 5,
    "passThroughEnemy": true,
    "fullDodgeDuring": true,
    "cost": {
     "hp": 0,
     "mp": 11,
     "sp": 31
    },
    "cooldown": 8
   },
   "overrideList": [
    {
     "key": "distance",
     "label": "位移距离",
     "value": "5 格"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "8 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 11 / 体力 31"
    },
    {
     "key": "passThroughEnemy",
     "label": "穿透敌人",
     "value": "是"
    },
    {
     "key": "fullDodgeDuring",
     "label": "位移帧免疫",
     "value": "是"
    }
   ],
   "specials": null,
   "specialsText": "",
   "hitText": "",
   "castText": "",
   "baseSkillId": "skill_displace",
   "baseSkillName": "位移",
   "merged": {
    "range": null,
    "cost": {
     "hp": 0,
     "mp": 11,
     "sp": 31
    },
    "cooldown": 8,
    "multiplier": 0,
    "bulletLevel": 1,
    "bulletCount": null,
    "area": null,
    "distance": 5,
    "falloff": 0,
    "passThroughEnemy": true,
    "fullDodgeDuring": true,
    "rangeText": "—",
    "costText": "法力 11 / 体力 31",
    "areaText": null
   },
   "mergedText": [
    {
     "key": "distance",
     "label": "距离",
     "value": "5 格"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "8 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 11 / 体力 31"
    }
   ],
   "assembly": {
    "cooldown": 10,
    "cost": {
     "mp": 17,
     "sp": 47,
     "hp": 0
    },
    "costText": "法力 17 / 体力 47"
   },
   "baseAssembly": {
    "cooldown": 5,
    "cost": {
     "mp": 6,
     "sp": 20,
     "hp": 0
    },
    "costText": "法力 6 / 体力 20"
   }
  },
  "ex_thrust": {
   "id": "ex_thrust",
   "name": "突刺",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "位移·突刺",
   "desc": "造成伤害；暴击率 +25%、暴击倍率 +0.50；距离 −1",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [],
   "forTypes": [
    "displacement"
   ],
   "forTypesCn": [
    "位移"
   ],
   "overrides": {
    "distance": 2,
    "dealDamage": true,
    "multiplier": 0.8,
    "passThroughEnemy": true,
    "cost": {
     "hp": 0,
     "mp": 7,
     "sp": 19
    },
    "cooldown": 5
   },
   "overrideList": [
    {
     "key": "distance",
     "label": "位移距离",
     "value": "2 格"
    },
    {
     "key": "multiplier",
     "label": "倍率",
     "value": "0.8"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 7 / 体力 19"
    },
    {
     "key": "dealDamage",
     "label": "造成伤害",
     "value": "是"
    },
    {
     "key": "passThroughEnemy",
     "label": "穿透敌人",
     "value": "是"
    }
   ],
   "specials": {
    "critChance": 0.25,
    "critMul": 0.5
   },
   "specialsText": "暴击率 +25%、暴击倍率 +0.5",
   "hitText": "",
   "castText": "",
   "baseSkillId": "skill_displace",
   "baseSkillName": "位移",
   "merged": {
    "range": null,
    "cost": {
     "hp": 0,
     "mp": 7,
     "sp": 19
    },
    "cooldown": 5,
    "multiplier": 0.8,
    "bulletLevel": 1,
    "bulletCount": null,
    "area": null,
    "distance": 2,
    "falloff": 0,
    "dealDamage": true,
    "passThroughEnemy": true,
    "rangeText": "—",
    "costText": "法力 7 / 体力 19",
    "areaText": null
   },
   "mergedText": [
    {
     "key": "distance",
     "label": "距离",
     "value": "2 格"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "5 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 7 / 体力 19"
    }
   ],
   "assembly": {
    "cooldown": 7,
    "cost": {
     "mp": 11,
     "sp": 29,
     "hp": 0
    },
    "costText": "法力 11 / 体力 29"
   },
   "baseAssembly": {
    "cooldown": 5,
    "cost": {
     "mp": 6,
     "sp": 20,
     "hp": 0
    },
    "costText": "法力 6 / 体力 20"
   }
  },
  "ex_retreat": {
   "id": "ex_retreat",
   "name": "后撤",
   "kind": "skillPlugin",
   "kindCn": "技能插件",
   "slot": "exclusive",
   "slotCn": "专属",
   "category": "位移·后撤",
   "desc": "向背向位移 2 格；释放时自身 攻击 +4.5 × 2 tick",
   "pointCost": null,
   "costText": "不耗点数",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "一档 / 二档 / 三档",
   "tierShort": "一档–三档",
   "tierLine": "一档 / 二档 / 三档",
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "affixes": [],
   "forTypes": [
    "displacement"
   ],
   "forTypesCn": [
    "位移"
   ],
   "overrides": {
    "distance": 2,
    "moveDir": "backward",
    "cost": {
     "hp": 0,
     "mp": 4,
     "sp": 11
    },
    "cooldown": 4
   },
   "overrideList": [
    {
     "key": "distance",
     "label": "位移距离",
     "value": "2 格"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "4 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 4 / 体力 11"
    },
    {
     "key": "moveDir",
     "label": "位移方向",
     "value": "向后"
    }
   ],
   "specials": null,
   "specialsText": "",
   "hitText": "",
   "castText": "释放时自身攻击 +4.5 × 2 帧",
   "baseSkillId": "skill_displace",
   "baseSkillName": "位移",
   "merged": {
    "range": null,
    "cost": {
     "hp": 0,
     "mp": 4,
     "sp": 11
    },
    "cooldown": 4,
    "multiplier": 0,
    "bulletLevel": 1,
    "bulletCount": null,
    "area": null,
    "distance": 2,
    "falloff": 0,
    "moveDir": "backward",
    "rangeText": "—",
    "costText": "法力 4 / 体力 11",
    "areaText": null
   },
   "mergedText": [
    {
     "key": "distance",
     "label": "距离",
     "value": "2 格"
    },
    {
     "key": "moveDir",
     "label": "方向",
     "value": "向后"
    },
    {
     "key": "cooldown",
     "label": "冷却",
     "value": "4 帧"
    },
    {
     "key": "cost",
     "label": "消耗",
     "value": "法力 4 / 体力 11"
    }
   ],
   "assembly": {
    "cooldown": 6,
    "cost": {
     "mp": 6,
     "sp": 17,
     "hp": 0
    },
    "costText": "法力 6 / 体力 17"
   },
   "baseAssembly": {
    "cooldown": 5,
    "cost": {
     "mp": 6,
     "sp": 20,
     "hp": 0
    },
    "costText": "法力 6 / 体力 20"
   }
  }
 },
 "roles": {
  "role_bal": {
   "id": "role_bal",
   "name": "均衡",
   "type": "balanced",
   "typeCn": "均衡",
   "highStat": null,
   "highStatCn": "",
   "hp": 192,
   "atk": 19,
   "def": 15,
   "sp": 90,
   "mp": 80,
   "regenMp": 2,
   "regenSp": 2,
   "slotCount": null,
   "pluginPoints": null,
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "slotRange": [
    0,
    2
   ],
   "slotRangeText": "0~2",
   "pointsRange": [
    2,
    3
   ],
   "pointsRangeText": "2~3",
   "statsText": "192/19/15/90/80",
   "reducePct": "27.27",
   "reduceText": "27.27%",
   "guardPct": "37.5",
   "guardText": "37.5%",
   "reduceLine": "DEF 15 → 减伤 27.27%（15 ÷ (15+40)）；防御行动时防御 ×1.6 = 24 → 37.5%。",
   "hitLine": "平砍：倍率 1、打一个防御 8 的目标：原始伤害 15.833 → 压缩后 11 点。",
   "baseLine": "撞基地：19×0.8×0.3846 = 5.846 → 5 点／次，20 次破家。",
   "timeoutLine": "超时扣血：第 48 帧起每帧向上取整(192×0.0625) = 12 点。",
   "regenLine": "每帧回复法力 2/体力 2",
   "regenAssembly": "1",
   "assemblyRegenMp": 1,
   "assemblyRegenSp": 1
  },
  "role_spc_hp": {
   "id": "role_spc_hp",
   "name": "特化·HP",
   "type": "specialized",
   "typeCn": "特化",
   "highStat": "hp",
   "highStatCn": "生命",
   "hp": 288,
   "atk": 12,
   "def": 10,
   "sp": 62,
   "mp": 50,
   "regenMp": 2,
   "regenSp": 2,
   "slotCount": null,
   "pluginPoints": null,
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "slotRange": [
    1,
    3
   ],
   "slotRangeText": "1~3",
   "pointsRange": [
    4,
    6
   ],
   "pointsRangeText": "4~6",
   "statsText": "288/12/10/62/50",
   "reducePct": "20",
   "reduceText": "20%",
   "guardPct": "28.57",
   "guardText": "28.57%",
   "reduceLine": "DEF 10 → 减伤 20%（10 ÷ (10+40)）；防御行动时防御 ×1.6 = 16 → 28.57%。",
   "hitLine": "平砍：倍率 1、打一个防御 8 的目标：原始伤害 10 → 压缩后 7 点。",
   "baseLine": "撞基地：12×0.8×0.3846 = 3.692 → 3 点／次，34 次破家。",
   "timeoutLine": "超时扣血：第 48 帧起每帧向上取整(288×0.0625) = 18 点。",
   "regenLine": "每帧回复法力 2/体力 2",
   "regenAssembly": "1",
   "assemblyRegenMp": 1,
   "assemblyRegenSp": 1
  },
  "role_spc_atk": {
   "id": "role_spc_atk",
   "name": "特化·攻击",
   "type": "specialized",
   "typeCn": "特化",
   "highStat": "atk",
   "highStatCn": "攻击",
   "hp": 136,
   "atk": 28,
   "def": 8,
   "sp": 60,
   "mp": 48,
   "regenMp": 2,
   "regenSp": 2,
   "slotCount": null,
   "pluginPoints": null,
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "slotRange": [
    1,
    3
   ],
   "slotRangeText": "1~3",
   "pointsRange": [
    4,
    6
   ],
   "pointsRangeText": "4~6",
   "statsText": "136/28/8/60/48",
   "reducePct": "16.67",
   "reduceText": "16.67%",
   "guardPct": "24.24",
   "guardText": "24.24%",
   "reduceLine": "DEF 8 → 减伤 16.67%（8 ÷ (8+40)）；防御行动时防御 ×1.6 = 12.8 → 24.24%。",
   "hitLine": "平砍：倍率 1、打一个防御 8 的目标：原始伤害 23.333 → 压缩后 17 点。",
   "baseLine": "撞基地：28×0.8×0.3846 = 8.615 → 8 点／次，13 次破家。",
   "timeoutLine": "超时扣血：第 48 帧起每帧向上取整(136×0.0625) = 9 点。",
   "regenLine": "每帧回复法力 2/体力 2",
   "regenAssembly": "1",
   "assemblyRegenMp": 1,
   "assemblyRegenSp": 1
  },
  "role_spc_def": {
   "id": "role_spc_def",
   "name": "特化·防御",
   "type": "specialized",
   "typeCn": "特化",
   "highStat": "def",
   "highStatCn": "防御",
   "hp": 152,
   "atk": 13,
   "def": 27,
   "sp": 60,
   "mp": 48,
   "regenMp": 2,
   "regenSp": 2,
   "slotCount": null,
   "pluginPoints": null,
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "slotRange": [
    1,
    3
   ],
   "slotRangeText": "1~3",
   "pointsRange": [
    4,
    6
   ],
   "pointsRangeText": "4~6",
   "statsText": "152/13/27/60/48",
   "reducePct": "40.3",
   "reduceText": "40.3%",
   "guardPct": "51.92",
   "guardText": "51.92%",
   "reduceLine": "DEF 27 → 减伤 40.3%（27 ÷ (27+40)）；防御行动时防御 ×1.6 = 43.2 → 51.92%。",
   "hitLine": "平砍：倍率 1、打一个防御 8 的目标：原始伤害 10.833 → 压缩后 8 点。",
   "baseLine": "撞基地：13×0.8×0.3846 = 4 → 4 点／次，25 次破家。",
   "timeoutLine": "超时扣血：第 48 帧起每帧向上取整(152×0.0625) = 10 点。",
   "regenLine": "每帧回复法力 2/体力 2",
   "regenAssembly": "1",
   "assemblyRegenMp": 1,
   "assemblyRegenSp": 1
  },
  "role_spc_sp": {
   "id": "role_spc_sp",
   "name": "特化·SP",
   "type": "specialized",
   "typeCn": "特化",
   "highStat": "sp",
   "highStatCn": "体力",
   "hp": 136,
   "atk": 13,
   "def": 8,
   "sp": 115,
   "mp": 48,
   "regenMp": 2,
   "regenSp": 2,
   "slotCount": null,
   "pluginPoints": null,
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "slotRange": [
    1,
    3
   ],
   "slotRangeText": "1~3",
   "pointsRange": [
    4,
    6
   ],
   "pointsRangeText": "4~6",
   "statsText": "136/13/8/115/48",
   "reducePct": "16.67",
   "reduceText": "16.67%",
   "guardPct": "24.24",
   "guardText": "24.24%",
   "reduceLine": "DEF 8 → 减伤 16.67%（8 ÷ (8+40)）；防御行动时防御 ×1.6 = 12.8 → 24.24%。",
   "hitLine": "平砍：倍率 1、打一个防御 8 的目标：原始伤害 10.833 → 压缩后 8 点。",
   "baseLine": "撞基地：13×0.8×0.3846 = 4 → 4 点／次，25 次破家。",
   "timeoutLine": "超时扣血：第 48 帧起每帧向上取整(136×0.0625) = 9 点。",
   "regenLine": "每帧回复法力 2/体力 2",
   "regenAssembly": "1",
   "assemblyRegenMp": 1,
   "assemblyRegenSp": 1
  },
  "role_spc_mp": {
   "id": "role_spc_mp",
   "name": "特化·MP",
   "type": "specialized",
   "typeCn": "特化",
   "highStat": "mp",
   "highStatCn": "法力",
   "hp": 136,
   "atk": 13,
   "def": 8,
   "sp": 60,
   "mp": 105,
   "regenMp": 2,
   "regenSp": 2,
   "slotCount": null,
   "pluginPoints": null,
   "unlockTier": "rare",
   "unlockTierCn": "蓝",
   "slotRange": [
    1,
    3
   ],
   "slotRangeText": "1~3",
   "pointsRange": [
    4,
    6
   ],
   "pointsRangeText": "4~6",
   "statsText": "136/13/8/60/105",
   "reducePct": "16.67",
   "reduceText": "16.67%",
   "guardPct": "24.24",
   "guardText": "24.24%",
   "reduceLine": "DEF 8 → 减伤 16.67%（8 ÷ (8+40)）；防御行动时防御 ×1.6 = 12.8 → 24.24%。",
   "hitLine": "平砍：倍率 1、打一个防御 8 的目标：原始伤害 10.833 → 压缩后 8 点。",
   "baseLine": "撞基地：13×0.8×0.3846 = 4 → 4 点／次，25 次破家。",
   "timeoutLine": "超时扣血：第 48 帧起每帧向上取整(136×0.0625) = 9 点。",
   "regenLine": "每帧回复法力 2/体力 2",
   "regenAssembly": "1",
   "assemblyRegenMp": 1,
   "assemblyRegenSp": 1
  },
  "role_exp_hp": {
   "id": "role_exp_hp",
   "name": "专家·HP",
   "type": "expert",
   "typeCn": "专家",
   "highStat": "hp",
   "highStatCn": "生命",
   "hp": 384,
   "atk": 11,
   "def": 8,
   "sp": 55,
   "mp": 45,
   "regenMp": 2,
   "regenSp": 2,
   "slotCount": null,
   "pluginPoints": null,
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "slotRange": [
    3,
    5
   ],
   "slotRangeText": "3~5",
   "pointsRange": [
    8,
    12
   ],
   "pointsRangeText": "8~12",
   "statsText": "384/11/8/55/45",
   "reducePct": "16.67",
   "reduceText": "16.67%",
   "guardPct": "24.24",
   "guardText": "24.24%",
   "reduceLine": "DEF 8 → 减伤 16.67%（8 ÷ (8+40)）；防御行动时防御 ×1.6 = 12.8 → 24.24%。",
   "hitLine": "平砍：倍率 1、打一个防御 8 的目标：原始伤害 9.167 → 压缩后 6 点。",
   "baseLine": "撞基地：11×0.8×0.3846 = 3.385 → 3 点／次，34 次破家。",
   "timeoutLine": "超时扣血：第 48 帧起每帧向上取整(384×0.0625) = 24 点。",
   "regenLine": "每帧回复法力 2/体力 2",
   "regenAssembly": "1",
   "assemblyRegenMp": 1,
   "assemblyRegenSp": 1
  },
  "role_exp_atk": {
   "id": "role_exp_atk",
   "name": "专家·攻击",
   "type": "expert",
   "typeCn": "专家",
   "highStat": "atk",
   "highStatCn": "攻击",
   "hp": 112,
   "atk": 36,
   "def": 7,
   "sp": 52,
   "mp": 42,
   "regenMp": 2,
   "regenSp": 2,
   "slotCount": null,
   "pluginPoints": null,
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "slotRange": [
    3,
    5
   ],
   "slotRangeText": "3~5",
   "pointsRange": [
    8,
    12
   ],
   "pointsRangeText": "8~12",
   "statsText": "112/36/7/52/42",
   "reducePct": "14.89",
   "reduceText": "14.89%",
   "guardPct": "21.88",
   "guardText": "21.88%",
   "reduceLine": "DEF 7 → 减伤 14.89%（7 ÷ (7+40)）；防御行动时防御 ×1.6 = 11.2 → 21.88%。",
   "hitLine": "平砍：倍率 1、打一个防御 8 的目标：原始伤害 30 → 压缩后 22 点。",
   "baseLine": "撞基地：36×0.8×0.3846 = 11.077 → 11 点／次，10 次破家。",
   "timeoutLine": "超时扣血：第 48 帧起每帧向上取整(112×0.0625) = 7 点。",
   "regenLine": "每帧回复法力 2/体力 2",
   "regenAssembly": "1",
   "assemblyRegenMp": 1,
   "assemblyRegenSp": 1
  },
  "role_exp_def": {
   "id": "role_exp_def",
   "name": "专家·防御",
   "type": "expert",
   "typeCn": "专家",
   "highStat": "def",
   "highStatCn": "防御",
   "hp": 136,
   "atk": 11,
   "def": 36,
   "sp": 52,
   "mp": 42,
   "regenMp": 2,
   "regenSp": 2,
   "slotCount": null,
   "pluginPoints": null,
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "slotRange": [
    3,
    5
   ],
   "slotRangeText": "3~5",
   "pointsRange": [
    8,
    12
   ],
   "pointsRangeText": "8~12",
   "statsText": "136/11/36/52/42",
   "reducePct": "47.37",
   "reduceText": "47.37%",
   "guardPct": "59.02",
   "guardText": "59.02%",
   "reduceLine": "DEF 36 → 减伤 47.37%（36 ÷ (36+40)）；防御行动时防御 ×1.6 = 57.6 → 59.02%。",
   "hitLine": "平砍：倍率 1、打一个防御 8 的目标：原始伤害 9.167 → 压缩后 6 点。",
   "baseLine": "撞基地：11×0.8×0.3846 = 3.385 → 3 点／次，34 次破家。",
   "timeoutLine": "超时扣血：第 48 帧起每帧向上取整(136×0.0625) = 9 点。",
   "regenLine": "每帧回复法力 2/体力 2",
   "regenAssembly": "1",
   "assemblyRegenMp": 1,
   "assemblyRegenSp": 1
  },
  "role_exp_sp": {
   "id": "role_exp_sp",
   "name": "专家·SP",
   "type": "expert",
   "typeCn": "专家",
   "highStat": "sp",
   "highStatCn": "体力",
   "hp": 112,
   "atk": 11,
   "def": 7,
   "sp": 150,
   "mp": 42,
   "regenMp": 2,
   "regenSp": 2,
   "slotCount": null,
   "pluginPoints": null,
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "slotRange": [
    3,
    5
   ],
   "slotRangeText": "3~5",
   "pointsRange": [
    8,
    12
   ],
   "pointsRangeText": "8~12",
   "statsText": "112/11/7/150/42",
   "reducePct": "14.89",
   "reduceText": "14.89%",
   "guardPct": "21.88",
   "guardText": "21.88%",
   "reduceLine": "DEF 7 → 减伤 14.89%（7 ÷ (7+40)）；防御行动时防御 ×1.6 = 11.2 → 21.88%。",
   "hitLine": "平砍：倍率 1、打一个防御 8 的目标：原始伤害 9.167 → 压缩后 6 点。",
   "baseLine": "撞基地：11×0.8×0.3846 = 3.385 → 3 点／次，34 次破家。",
   "timeoutLine": "超时扣血：第 48 帧起每帧向上取整(112×0.0625) = 7 点。",
   "regenLine": "每帧回复法力 2/体力 2",
   "regenAssembly": "1",
   "assemblyRegenMp": 1,
   "assemblyRegenSp": 1
  },
  "role_exp_mp": {
   "id": "role_exp_mp",
   "name": "专家·MP",
   "type": "expert",
   "typeCn": "专家",
   "highStat": "mp",
   "highStatCn": "法力",
   "hp": 112,
   "atk": 11,
   "def": 7,
   "sp": 52,
   "mp": 135,
   "regenMp": 2,
   "regenSp": 2,
   "slotCount": null,
   "pluginPoints": null,
   "unlockTier": "legendary",
   "unlockTierCn": "橙",
   "slotRange": [
    3,
    5
   ],
   "slotRangeText": "3~5",
   "pointsRange": [
    8,
    12
   ],
   "pointsRangeText": "8~12",
   "statsText": "112/11/7/52/135",
   "reducePct": "14.89",
   "reduceText": "14.89%",
   "guardPct": "21.88",
   "guardText": "21.88%",
   "reduceLine": "DEF 7 → 减伤 14.89%（7 ÷ (7+40)）；防御行动时防御 ×1.6 = 11.2 → 21.88%。",
   "hitLine": "平砍：倍率 1、打一个防御 8 的目标：原始伤害 9.167 → 压缩后 6 点。",
   "baseLine": "撞基地：11×0.8×0.3846 = 3.385 → 3 点／次，34 次破家。",
   "timeoutLine": "超时扣血：第 48 帧起每帧向上取整(112×0.0625) = 7 点。",
   "regenLine": "每帧回复法力 2/体力 2",
   "regenAssembly": "1",
   "assemblyRegenMp": 1,
   "assemblyRegenSp": 1
  }
 },
 "skills": {
  "skill_melee": {
   "id": "skill_melee",
   "name": "近战",
   "type": "melee",
   "typeCn": "近战",
   "multiplier": 2.6,
   "cooldown": 4,
   "cost": {
    "hp": 0,
    "mp": 4,
    "sp": 11
   },
   "costText": "法力 4 / 体力 11",
   "range": [
    0,
    2
   ],
   "rangeText": "0~2",
   "bulletLevel": 2,
   "bulletCount": null,
   "area": null,
   "distance": null,
   "falloff": 0,
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "assembly": {
    "cooldown": 6,
    "cost": {
     "mp": 6,
     "sp": 17,
     "hp": 0
    },
    "costText": "法力 6 / 体力 17"
   },
   "cd": {
    "base": 4,
    "afterReduction": 3,
    "assembly": 5,
    "without": 6,
    "useful": true
   },
   "spMinus": 9,
   "spAssemblyMinus": 14,
   "mpMinus": 4,
   "mpAssemblyMinus": 5
  },
  "skill_straight": {
   "id": "skill_straight",
   "name": "平射",
   "type": "straight",
   "typeCn": "平射",
   "multiplier": 1.2,
   "cooldown": 2,
   "cost": {
    "hp": 0,
    "mp": 7,
    "sp": 2
   },
   "costText": "法力 7 / 体力 2",
   "range": 5,
   "rangeText": "5",
   "bulletLevel": 3,
   "bulletCount": 1,
   "area": null,
   "distance": null,
   "falloff": 0,
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "assembly": {
    "cooldown": 4,
    "cost": {
     "mp": 11,
     "sp": 3,
     "hp": 0
    },
    "costText": "法力 11 / 体力 3"
   },
   "cd": {
    "base": 2,
    "afterReduction": 1,
    "assembly": 4,
    "without": 4,
    "useful": false
   },
   "spMinus": 2,
   "spAssemblyMinus": 3,
   "mpMinus": 6,
   "mpAssemblyMinus": 9
  },
  "skill_vertical": {
   "id": "skill_vertical",
   "name": "定点",
   "type": "vertical",
   "typeCn": "定点",
   "multiplier": 1,
   "cooldown": 2,
   "cost": {
    "hp": 0,
    "mp": 2,
    "sp": 0
   },
   "costText": "法力 2 / 体力 0",
   "range": 5,
   "rangeText": "5",
   "bulletLevel": 1,
   "bulletCount": null,
   "area": [
    0,
    0
   ],
   "distance": null,
   "falloff": 0.2,
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "assembly": {
    "cooldown": 4,
    "cost": {
     "mp": 3,
     "sp": 0,
     "hp": 0
    },
    "costText": "法力 3 / 体力 0"
   },
   "cd": {
    "base": 2,
    "afterReduction": 1,
    "assembly": 4,
    "without": 4,
    "useful": false
   },
   "spMinus": 0,
   "spAssemblyMinus": 0,
   "mpMinus": 2,
   "mpAssemblyMinus": 3
  },
  "skill_displace": {
   "id": "skill_displace",
   "name": "位移",
   "type": "displacement",
   "typeCn": "位移",
   "multiplier": 0,
   "cooldown": 3,
   "cost": {
    "hp": 0,
    "mp": 4,
    "sp": 13
   },
   "costText": "法力 4 / 体力 13",
   "range": null,
   "rangeText": "—",
   "bulletLevel": 1,
   "bulletCount": null,
   "area": null,
   "distance": 3,
   "falloff": 0,
   "unlockTier": "common",
   "unlockTierCn": "绿",
   "assembly": {
    "cooldown": 5,
    "cost": {
     "mp": 6,
     "sp": 20,
     "hp": 0
    },
    "costText": "法力 6 / 体力 20"
   },
   "cd": {
    "base": 3,
    "afterReduction": 2,
    "assembly": 4,
    "without": 5,
    "useful": true
   },
   "spMinus": 11,
   "spAssemblyMinus": 16,
   "mpMinus": 4,
   "mpAssemblyMinus": 5
  }
 }
};

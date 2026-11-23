/* 自动生成：node scripts/build-codex.cjs（来源 server/data/*.json，勿手改） */
window.WIKI_CODEX = {
 "version": 1,
 "counts": {
  "all": 52,
  "role": 11,
  "rolePlugin": 18,
  "rolePluginMembers": 40,
  "rolePluginFamilies": 13,
  "skillGen": 7,
  "skillEx": 16,
  "forms": 20,
  "sum": 52
 },
 "qualities": [
  {
   "id": "common",
   "name": "绿",
   "color": "#2ecc71",
   "tiers": [
    [
     0.8,
     0.88
    ],
    [
     0.88,
     0.97
    ],
    [
     0.97,
     1.05
    ]
   ]
  },
  {
   "id": "rare",
   "name": "蓝",
   "color": "#3498db",
   "tiers": [
    [
     1,
     1.0833
    ],
    [
     1.0833,
     1.1667
    ],
    [
     1.1667,
     1.25
    ]
   ]
  },
  {
   "id": "epic",
   "name": "紫",
   "color": "#9b59b6",
   "tiers": [
    [
     1.2,
     1.2833
    ],
    [
     1.2833,
     1.3667
    ],
    [
     1.3667,
     1.45
    ]
   ]
  },
  {
   "id": "legendary",
   "name": "橙",
   "color": "#e67e22",
   "tiers": [
    [
     1.4,
     1.5
    ],
    [
     1.5,
     1.6
    ],
    [
     1.6,
     1.7
    ]
   ]
  },
  {
   "id": "mythic",
   "name": "青",
   "color": "#1abc9c",
   "tiers": [
    [
     1.6,
     1.7333
    ],
    [
     1.7333,
     1.8667
    ],
    [
     1.8667,
     2
    ]
   ]
  }
 ],
 "cats": [
  {
   "id": "role",
   "title": "角色",
   "en": "ROLE"
  },
  {
   "id": "rolePlugin",
   "title": "角色插件",
   "en": "ROLE PLUGIN"
  },
  {
   "id": "skillGen",
   "title": "技能通用",
   "en": "SKILL · GENERAL"
  },
  {
   "id": "skillEx",
   "title": "专属技能",
   "en": "SKILL · EXCLUSIVE"
  }
 ],
 "entries": [
  {
   "id": "role_bal",
   "cat": "role",
   "kind": "role",
   "name": "均衡",
   "sub": "均衡型",
   "quality": "common",
   "qualityCn": "绿",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "—",
   "lines": [
    "回复 MP 1 / SP 1 每帧"
   ],
   "kv": [
    [
     "HP",
     192
    ],
    [
     "ATK",
     13
    ],
    [
     "DEF",
     15
    ],
    [
     "SP",
     90
    ],
    [
     "MP",
     80
    ]
   ],
   "icon": {
    "kind": "role",
    "templateId": "role_bal",
    "name": "均衡",
    "quality": "common"
   },
   "skillId": null
  },
  {
   "id": "role_spc_hp",
   "cat": "role",
   "kind": "role",
   "name": "特化·HP",
   "sub": "特化型",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "—",
   "lines": [
    "回复 MP 1 / SP 1 每帧"
   ],
   "kv": [
    [
     "HP",
     288
    ],
    [
     "ATK",
     8
    ],
    [
     "DEF",
     10
    ],
    [
     "SP",
     62
    ],
    [
     "MP",
     50
    ]
   ],
   "icon": {
    "kind": "role",
    "templateId": "role_spc_hp",
    "name": "特化·HP",
    "quality": "rare"
   },
   "skillId": null
  },
  {
   "id": "role_spc_atk",
   "cat": "role",
   "kind": "role",
   "name": "特化·攻击",
   "sub": "特化型",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "—",
   "lines": [
    "回复 MP 1 / SP 1 每帧"
   ],
   "kv": [
    [
     "HP",
     136
    ],
    [
     "ATK",
     20
    ],
    [
     "DEF",
     8
    ],
    [
     "SP",
     60
    ],
    [
     "MP",
     48
    ]
   ],
   "icon": {
    "kind": "role",
    "templateId": "role_spc_atk",
    "name": "特化·攻击",
    "quality": "rare"
   },
   "skillId": null
  },
  {
   "id": "role_spc_def",
   "cat": "role",
   "kind": "role",
   "name": "特化·防御",
   "sub": "特化型",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "—",
   "lines": [
    "回复 MP 1 / SP 1 每帧"
   ],
   "kv": [
    [
     "HP",
     152
    ],
    [
     "ATK",
     9
    ],
    [
     "DEF",
     27
    ],
    [
     "SP",
     60
    ],
    [
     "MP",
     48
    ]
   ],
   "icon": {
    "kind": "role",
    "templateId": "role_spc_def",
    "name": "特化·防御",
    "quality": "rare"
   },
   "skillId": null
  },
  {
   "id": "role_spc_sp",
   "cat": "role",
   "kind": "role",
   "name": "特化·SP",
   "sub": "特化型",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "—",
   "lines": [
    "回复 MP 1 / SP 1 每帧"
   ],
   "kv": [
    [
     "HP",
     136
    ],
    [
     "ATK",
     9
    ],
    [
     "DEF",
     8
    ],
    [
     "SP",
     115
    ],
    [
     "MP",
     48
    ]
   ],
   "icon": {
    "kind": "role",
    "templateId": "role_spc_sp",
    "name": "特化·SP",
    "quality": "rare"
   },
   "skillId": null
  },
  {
   "id": "role_spc_mp",
   "cat": "role",
   "kind": "role",
   "name": "特化·MP",
   "sub": "特化型",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "—",
   "lines": [
    "回复 MP 1 / SP 1 每帧"
   ],
   "kv": [
    [
     "HP",
     136
    ],
    [
     "ATK",
     9
    ],
    [
     "DEF",
     8
    ],
    [
     "SP",
     60
    ],
    [
     "MP",
     105
    ]
   ],
   "icon": {
    "kind": "role",
    "templateId": "role_spc_mp",
    "name": "特化·MP",
    "quality": "rare"
   },
   "skillId": null
  },
  {
   "id": "role_exp_hp",
   "cat": "role",
   "kind": "role",
   "name": "专家·HP",
   "sub": "专家型",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "—",
   "lines": [
    "回复 MP 1 / SP 1 每帧"
   ],
   "kv": [
    [
     "HP",
     384
    ],
    [
     "ATK",
     8
    ],
    [
     "DEF",
     8
    ],
    [
     "SP",
     55
    ],
    [
     "MP",
     45
    ]
   ],
   "icon": {
    "kind": "role",
    "templateId": "role_exp_hp",
    "name": "专家·HP",
    "quality": "legendary"
   },
   "skillId": null
  },
  {
   "id": "role_exp_atk",
   "cat": "role",
   "kind": "role",
   "name": "专家·攻击",
   "sub": "专家型",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "—",
   "lines": [
    "回复 MP 1 / SP 1 每帧"
   ],
   "kv": [
    [
     "HP",
     112
    ],
    [
     "ATK",
     25
    ],
    [
     "DEF",
     7
    ],
    [
     "SP",
     52
    ],
    [
     "MP",
     42
    ]
   ],
   "icon": {
    "kind": "role",
    "templateId": "role_exp_atk",
    "name": "专家·攻击",
    "quality": "legendary"
   },
   "skillId": null
  },
  {
   "id": "role_exp_def",
   "cat": "role",
   "kind": "role",
   "name": "专家·防御",
   "sub": "专家型",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "—",
   "lines": [
    "回复 MP 1 / SP 1 每帧"
   ],
   "kv": [
    [
     "HP",
     136
    ],
    [
     "ATK",
     8
    ],
    [
     "DEF",
     36
    ],
    [
     "SP",
     52
    ],
    [
     "MP",
     42
    ]
   ],
   "icon": {
    "kind": "role",
    "templateId": "role_exp_def",
    "name": "专家·防御",
    "quality": "legendary"
   },
   "skillId": null
  },
  {
   "id": "role_exp_sp",
   "cat": "role",
   "kind": "role",
   "name": "专家·SP",
   "sub": "专家型",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "—",
   "lines": [
    "回复 MP 1 / SP 1 每帧"
   ],
   "kv": [
    [
     "HP",
     112
    ],
    [
     "ATK",
     8
    ],
    [
     "DEF",
     7
    ],
    [
     "SP",
     150
    ],
    [
     "MP",
     42
    ]
   ],
   "icon": {
    "kind": "role",
    "templateId": "role_exp_sp",
    "name": "专家·SP",
    "quality": "legendary"
   },
   "skillId": null
  },
  {
   "id": "role_exp_mp",
   "cat": "role",
   "kind": "role",
   "name": "专家·MP",
   "sub": "专家型",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "—",
   "lines": [
    "回复 MP 1 / SP 1 每帧"
   ],
   "kv": [
    [
     "HP",
     112
    ],
    [
     "ATK",
     8
    ],
    [
     "DEF",
     7
    ],
    [
     "SP",
     52
    ],
    [
     "MP",
     135
    ]
   ],
   "icon": {
    "kind": "role",
    "templateId": "role_exp_mp",
    "name": "专家·MP",
    "quality": "legendary"
   },
   "skillId": null
  },
  {
   "id": "rp_atk_pct",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "攻击提升·百分比",
   "sub": "攻击提升",
   "quality": "common",
   "qualityCn": "绿",
   "points": 1,
   "pointsText": "1 / 2 / 3 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [],
   "kv": [
    [
     "槽位",
     "攻击槽"
    ],
    [
     "版本",
     "3 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "atk",
    "category": "攻击提升",
    "quality": "common",
    "name": "攻击提升·百分比",
    "affixes": [
     {
      "id": "atk_pct",
      "desc": "攻击 +8.5%",
      "params": {
       "v": 0.085
      }
     }
    ],
    "pointCost": 1,
    "pointCount": 1
   },
   "family": true,
   "members": 3,
   "pick": "适合：点数预算紧就选 1 点版（攻击 +8.5%），吃满就选 3 点版（攻击 +15%），中间那档是折中。",
   "versions": [
    {
     "id": "rp_atk_pct_c1",
     "points": 1,
     "pointsText": "1 点",
     "effect": "攻击 +8.5%",
     "value": 0.085,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · 攻击 +8.5%",
     "note": "攻击 +8.5%（标准值，随品质浮动）",
     "slotCn": "攻击槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "atk",
      "category": "攻击提升",
      "quality": "common",
      "name": "攻击提升·百分比",
      "affixes": [
       {
        "id": "atk_pct",
        "desc": "攻击 +8.5%",
        "params": {
         "v": 0.085
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    },
    {
     "id": "rp_atk_pct",
     "points": 2,
     "pointsText": "2 点",
     "effect": "攻击 +10%",
     "value": 0.1,
     "quality": "rare",
     "qualityCn": "蓝",
     "tiersText": "1 / 2 / 3",
     "line": "点数 2 · 攻击 +10%",
     "note": "攻击 +10%（标准值，随品质浮动）",
     "slotCn": "攻击槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "atk",
      "category": "攻击提升",
      "quality": "rare",
      "name": "攻击提升·百分比",
      "affixes": [
       {
        "id": "atk_pct",
        "desc": "攻击 +10%",
        "params": {
         "v": 0.1
        }
       }
      ],
      "pointCost": 2,
      "pointCount": 2
     }
    },
    {
     "id": "rp_atk_pct_c3",
     "points": 3,
     "pointsText": "3 点",
     "effect": "攻击 +15%",
     "value": 0.15,
     "quality": "epic",
     "qualityCn": "紫",
     "tiersText": "1 / 2 / 3",
     "line": "点数 3 · 攻击 +15%",
     "note": "攻击 +15%（标准值，随品质浮动）",
     "slotCn": "攻击槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "atk",
      "category": "攻击提升",
      "quality": "epic",
      "name": "攻击提升·百分比",
      "affixes": [
       {
        "id": "atk_pct",
        "desc": "攻击 +15%",
        "params": {
         "v": 0.15
        }
       }
      ],
      "pointCost": 3,
      "pointCount": 3
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_atk_flat",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "攻击提升·数值",
   "sub": "攻击提升",
   "quality": "common",
   "qualityCn": "绿",
   "points": 1,
   "pointsText": "1 / 3 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [],
   "kv": [
    [
     "槽位",
     "攻击槽"
    ],
    [
     "版本",
     "3 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "atk",
    "category": "攻击提升",
    "quality": "common",
    "name": "攻击提升·数值",
    "affixes": [
     {
      "id": "atk_flat",
      "desc": "攻击 +2.55",
      "params": {
       "v": 1.78
      }
     }
    ],
    "pointCost": 1,
    "pointCount": 1
   },
   "family": true,
   "members": 3,
   "pick": "适合：点数预算紧就选 1 点版（攻击 +2.55），吃满就选 3 点版（攻击 +3.825）。 注意 1 点这档有不止一个版本：同点数取排在前面（数值更高）的那版。",
   "versions": [
    {
     "id": "rp_atk_flat",
     "points": 1,
     "pointsText": "1 点",
     "effect": "攻击 +2.55",
     "value": 1.78,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · 攻击 +2.55",
     "note": "攻击 +2.55（标准值，随品质浮动）",
     "slotCn": "攻击槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "atk",
      "category": "攻击提升",
      "quality": "common",
      "name": "攻击提升·数值",
      "affixes": [
       {
        "id": "atk_flat",
        "desc": "攻击 +2.55",
        "params": {
         "v": 1.78
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    },
    {
     "id": "rp_atk_flat_c1",
     "points": 1,
     "pointsText": "1 点",
     "effect": "攻击 +1.275",
     "value": 0.89,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · 攻击 +1.275",
     "note": "攻击 +1.275（标准值，随品质浮动）",
     "slotCn": "攻击槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "atk",
      "category": "攻击提升",
      "quality": "common",
      "name": "攻击提升·数值",
      "affixes": [
       {
        "id": "atk_flat",
        "desc": "攻击 +1.275",
        "params": {
         "v": 0.89
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    },
    {
     "id": "rp_atk_flat_c3",
     "points": 3,
     "pointsText": "3 点",
     "effect": "攻击 +3.825",
     "value": 2.68,
     "quality": "epic",
     "qualityCn": "紫",
     "tiersText": "1 / 2 / 3",
     "line": "点数 3 · 攻击 +3.825",
     "note": "攻击 +3.825（标准值，随品质浮动）",
     "slotCn": "攻击槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "atk",
      "category": "攻击提升",
      "quality": "epic",
      "name": "攻击提升·数值",
      "affixes": [
       {
        "id": "atk_flat",
        "desc": "攻击 +3.825",
        "params": {
         "v": 2.68
        }
       }
      ],
      "pointCost": 3,
      "pointCount": 3
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_hp_pct",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "生命强化·百分比",
   "sub": "生命强化",
   "quality": "common",
   "qualityCn": "绿",
   "points": 1,
   "pointsText": "1 / 3 / 4 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [],
   "kv": [
    [
     "槽位",
     "生命槽"
    ],
    [
     "版本",
     "3 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "hp",
    "category": "生命强化",
    "quality": "common",
    "name": "生命强化·百分比",
    "affixes": [
     {
      "id": "hp_pct",
      "desc": "生命 +8.5%",
      "params": {
       "v": 0.085
      }
     }
    ],
    "pointCost": 1,
    "pointCount": 1
   },
   "family": true,
   "members": 3,
   "pick": "适合：点数预算紧就选 1 点版（生命 +8.5%），吃满就选 4 点版（生命 +25.5%），中间那档是折中。",
   "versions": [
    {
     "id": "rp_hp_pct_c1",
     "points": 1,
     "pointsText": "1 点",
     "effect": "生命 +8.5%",
     "value": 0.085,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · 生命 +8.5%",
     "note": "生命 +8.5%（标准值，随品质浮动）",
     "slotCn": "生命槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "hp",
      "category": "生命强化",
      "quality": "common",
      "name": "生命强化·百分比",
      "affixes": [
       {
        "id": "hp_pct",
        "desc": "生命 +8.5%",
        "params": {
         "v": 0.085
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    },
    {
     "id": "rp_hp_pct",
     "points": 3,
     "pointsText": "3 点",
     "effect": "生命 +17%",
     "value": 0.17,
     "quality": "epic",
     "qualityCn": "紫",
     "tiersText": "1 / 2 / 3",
     "line": "点数 3 · 生命 +17%",
     "note": "生命 +17%（标准值，随品质浮动）",
     "slotCn": "生命槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "hp",
      "category": "生命强化",
      "quality": "epic",
      "name": "生命强化·百分比",
      "affixes": [
       {
        "id": "hp_pct",
        "desc": "生命 +17%",
        "params": {
         "v": 0.17
        }
       }
      ],
      "pointCost": 3,
      "pointCount": 3
     }
    },
    {
     "id": "rp_hp_pct_c3",
     "points": 4,
     "pointsText": "4 点",
     "effect": "生命 +25.5%",
     "value": 0.255,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 4 · 生命 +25.5%",
     "note": "生命 +25.5%（标准值，随品质浮动）",
     "slotCn": "生命槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "hp",
      "category": "生命强化",
      "quality": "common",
      "name": "生命强化·百分比",
      "affixes": [
       {
        "id": "hp_pct",
        "desc": "生命 +25.5%",
        "params": {
         "v": 0.255
        }
       }
      ],
      "pointCost": 4,
      "pointCount": 4
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_hp_flat",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "生命强化·数值",
   "sub": "生命强化",
   "quality": "common",
   "qualityCn": "绿",
   "points": 1,
   "pointsText": "1 / 2 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [],
   "kv": [
    [
     "槽位",
     "生命槽"
    ],
    [
     "版本",
     "3 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "hp",
    "category": "生命强化",
    "quality": "common",
    "name": "生命强化·数值",
    "affixes": [
     {
      "id": "hp_flat",
      "desc": "生命 +8.075",
      "params": {
       "v": 8.075
      }
     }
    ],
    "pointCost": 1,
    "pointCount": 1
   },
   "family": true,
   "members": 3,
   "pick": "适合：点数预算紧就选 1 点版（生命 +8.075），吃满就选 2 点版（生命 +24.225）。 注意 2 点这档有不止一个版本：同点数取排在前面（数值更高）的那版。",
   "versions": [
    {
     "id": "rp_hp_flat_c1",
     "points": 1,
     "pointsText": "1 点",
     "effect": "生命 +8.075",
     "value": 8.075,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · 生命 +8.075",
     "note": "生命 +8.075（标准值，随品质浮动）",
     "slotCn": "生命槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "hp",
      "category": "生命强化",
      "quality": "common",
      "name": "生命强化·数值",
      "affixes": [
       {
        "id": "hp_flat",
        "desc": "生命 +8.075",
        "params": {
         "v": 8.075
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    },
    {
     "id": "rp_hp_flat_c3",
     "points": 2,
     "pointsText": "2 点",
     "effect": "生命 +24.225",
     "value": 24.225,
     "quality": "rare",
     "qualityCn": "蓝",
     "tiersText": "1 / 2 / 3",
     "line": "点数 2 · 生命 +24.225",
     "note": "生命 +24.225（标准值，随品质浮动）",
     "slotCn": "生命槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "hp",
      "category": "生命强化",
      "quality": "rare",
      "name": "生命强化·数值",
      "affixes": [
       {
        "id": "hp_flat",
        "desc": "生命 +24.225",
        "params": {
         "v": 24.225
        }
       }
      ],
      "pointCost": 2,
      "pointCount": 2
     }
    },
    {
     "id": "rp_hp_flat",
     "points": 2,
     "pointsText": "2 点",
     "effect": "生命 +16.15",
     "value": 16.15,
     "quality": "rare",
     "qualityCn": "蓝",
     "tiersText": "1 / 2 / 3",
     "line": "点数 2 · 生命 +16.15",
     "note": "生命 +16.15（标准值，随品质浮动）",
     "slotCn": "生命槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "hp",
      "category": "生命强化",
      "quality": "rare",
      "name": "生命强化·数值",
      "affixes": [
       {
        "id": "hp_flat",
        "desc": "生命 +16.15",
        "params": {
         "v": 16.15
        }
       }
      ],
      "pointCost": 2,
      "pointCount": 2
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_def_flat",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "防御强化·数值",
   "sub": "防御强化",
   "quality": "common",
   "qualityCn": "绿",
   "points": 1,
   "pointsText": "1 / 2 / 3 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [],
   "kv": [
    [
     "槽位",
     "防御槽"
    ],
    [
     "版本",
     "3 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "def",
    "category": "防御强化",
    "quality": "common",
    "name": "防御强化·数值",
    "affixes": [
     {
      "id": "def_flat",
      "desc": "防御 +4.08",
      "params": {
       "v": 4.08
      }
     }
    ],
    "pointCost": 1,
    "pointCount": 1
   },
   "family": true,
   "members": 3,
   "pick": "适合：点数预算紧就选 1 点版（防御 +4.08），吃满就选 3 点版（防御 +12.24），中间那档是折中。",
   "versions": [
    {
     "id": "rp_def_flat_c1",
     "points": 1,
     "pointsText": "1 点",
     "effect": "防御 +4.08",
     "value": 4.08,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · 防御 +4.08",
     "note": "防御 +4.08（标准值，按 (def+defK) 基准；随品质浮动）",
     "slotCn": "防御槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "def",
      "category": "防御强化",
      "quality": "common",
      "name": "防御强化·数值",
      "affixes": [
       {
        "id": "def_flat",
        "desc": "防御 +4.08",
        "params": {
         "v": 4.08
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    },
    {
     "id": "rp_def_flat",
     "points": 2,
     "pointsText": "2 点",
     "effect": "防御 +8.16",
     "value": 8.16,
     "quality": "rare",
     "qualityCn": "蓝",
     "tiersText": "1 / 2 / 3",
     "line": "点数 2 · 防御 +8.16",
     "note": "防御 +8.16（标准值，按 (def+defK) 基准；随品质浮动）",
     "slotCn": "防御槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "def",
      "category": "防御强化",
      "quality": "rare",
      "name": "防御强化·数值",
      "affixes": [
       {
        "id": "def_flat",
        "desc": "防御 +8.16",
        "params": {
         "v": 8.16
        }
       }
      ],
      "pointCost": 2,
      "pointCount": 2
     }
    },
    {
     "id": "rp_def_flat_c3",
     "points": 3,
     "pointsText": "3 点",
     "effect": "防御 +12.24",
     "value": 12.24,
     "quality": "epic",
     "qualityCn": "紫",
     "tiersText": "1 / 2 / 3",
     "line": "点数 3 · 防御 +12.24",
     "note": "防御 +12.24（标准值，按 (def+defK) 基准；随品质浮动）",
     "slotCn": "防御槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "def",
      "category": "防御强化",
      "quality": "epic",
      "name": "防御强化·数值",
      "affixes": [
       {
        "id": "def_flat",
        "desc": "防御 +12.24",
        "params": {
         "v": 12.24
        }
       }
      ],
      "pointCost": 3,
      "pointCount": 3
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_sp_opt",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "SP 优化·上限",
   "sub": "SP 优化",
   "quality": "common",
   "qualityCn": "绿",
   "points": 1,
   "pointsText": "1 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [],
   "kv": [
    [
     "槽位",
     "体力槽"
    ],
    [
     "版本",
     "3 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "sp",
    "category": "SP 优化",
    "quality": "common",
    "name": "SP 优化·上限",
    "affixes": [
     {
      "id": "sp_cap",
      "desc": "SP 上限 +25.5%",
      "params": {
       "v": 0.255
      }
     }
    ],
    "pointCost": 1,
    "pointCount": 1
   },
   "family": true,
   "members": 3,
   "pick": "适合：3 版都是 1 点，同点数不用取舍，直接拿数值最高的那版（SP 上限 +25.5%）。",
   "versions": [
    {
     "id": "rp_sp_opt_c3",
     "points": 1,
     "pointsText": "1 点",
     "effect": "SP 上限 +25.5%",
     "value": 0.255,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · SP 上限 +25.5%",
     "note": "SP 上限 +25.5%（标准值，随品质浮动）",
     "slotCn": "体力槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "sp",
      "category": "SP 优化",
      "quality": "common",
      "name": "SP 优化·上限",
      "affixes": [
       {
        "id": "sp_cap",
        "desc": "SP 上限 +25.5%",
        "params": {
         "v": 0.255
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    },
    {
     "id": "rp_sp_opt",
     "points": 1,
     "pointsText": "1 点",
     "effect": "SP 上限 +17%",
     "value": 0.17,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · SP 上限 +17%",
     "note": "SP 上限 +17%（标准值，随品质浮动）",
     "slotCn": "体力槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "sp",
      "category": "SP 优化",
      "quality": "common",
      "name": "SP 优化·上限",
      "affixes": [
       {
        "id": "sp_cap",
        "desc": "SP 上限 +17%",
        "params": {
         "v": 0.17
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    },
    {
     "id": "rp_sp_opt_c1",
     "points": 1,
     "pointsText": "1 点",
     "effect": "SP 上限 +8.5%",
     "value": 0.085,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · SP 上限 +8.5%",
     "note": "SP 上限 +8.5%（标准值，随品质浮动）",
     "slotCn": "体力槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "sp",
      "category": "SP 优化",
      "quality": "common",
      "name": "SP 优化·上限",
      "affixes": [
       {
        "id": "sp_cap",
        "desc": "SP 上限 +8.5%",
        "params": {
         "v": 0.085
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_sp_flat",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "SP 强化·数值",
   "sub": "SP 强化",
   "quality": "common",
   "qualityCn": "绿",
   "points": 1,
   "pointsText": "1 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [],
   "kv": [
    [
     "槽位",
     "体力槽"
    ],
    [
     "版本",
     "3 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "sp",
    "category": "SP 强化",
    "quality": "common",
    "name": "SP 强化·数值",
    "affixes": [
     {
      "id": "sp_flat",
      "desc": "SP +18.615",
      "params": {
       "v": 18.615
      }
     }
    ],
    "pointCost": 1,
    "pointCount": 1
   },
   "family": true,
   "members": 3,
   "pick": "适合：3 版都是 1 点，同点数不用取舍，直接拿数值最高的那版（SP +18.615）。",
   "versions": [
    {
     "id": "rp_sp_flat_c3",
     "points": 1,
     "pointsText": "1 点",
     "effect": "SP +18.615",
     "value": 18.615,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · SP +18.615",
     "note": "SP +18.615（标准值，随品质浮动）",
     "slotCn": "体力槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "sp",
      "category": "SP 强化",
      "quality": "common",
      "name": "SP 强化·数值",
      "affixes": [
       {
        "id": "sp_flat",
        "desc": "SP +18.615",
        "params": {
         "v": 18.615
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    },
    {
     "id": "rp_sp_flat",
     "points": 1,
     "pointsText": "1 点",
     "effect": "SP +12.41",
     "value": 12.41,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · SP +12.41",
     "note": "SP +12.41（标准值，随品质浮动）",
     "slotCn": "体力槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "sp",
      "category": "SP 强化",
      "quality": "common",
      "name": "SP 强化·数值",
      "affixes": [
       {
        "id": "sp_flat",
        "desc": "SP +12.41",
        "params": {
         "v": 12.41
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    },
    {
     "id": "rp_sp_flat_c1",
     "points": 1,
     "pointsText": "1 点",
     "effect": "SP +6.205",
     "value": 6.205,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · SP +6.205",
     "note": "SP +6.205（标准值，随品质浮动）",
     "slotCn": "体力槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "sp",
      "category": "SP 强化",
      "quality": "common",
      "name": "SP 强化·数值",
      "affixes": [
       {
        "id": "sp_flat",
        "desc": "SP +6.205",
        "params": {
         "v": 6.205
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_mp_opt",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "MP 优化·上限",
   "sub": "MP 优化",
   "quality": "common",
   "qualityCn": "绿",
   "points": 1,
   "pointsText": "1 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [],
   "kv": [
    [
     "槽位",
     "法力槽"
    ],
    [
     "版本",
     "3 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "mp",
    "category": "MP 优化",
    "quality": "common",
    "name": "MP 优化·上限",
    "affixes": [
     {
      "id": "mp_cap",
      "desc": "MP 上限 +25.5%",
      "params": {
       "v": 0.255
      }
     }
    ],
    "pointCost": 1,
    "pointCount": 1
   },
   "family": true,
   "members": 3,
   "pick": "适合：3 版都是 1 点，同点数不用取舍，直接拿数值最高的那版（MP 上限 +25.5%）。",
   "versions": [
    {
     "id": "rp_mp_opt_c3",
     "points": 1,
     "pointsText": "1 点",
     "effect": "MP 上限 +25.5%",
     "value": 0.255,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · MP 上限 +25.5%",
     "note": "MP 上限 +25.5%（标准值，随品质浮动）",
     "slotCn": "法力槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "mp",
      "category": "MP 优化",
      "quality": "common",
      "name": "MP 优化·上限",
      "affixes": [
       {
        "id": "mp_cap",
        "desc": "MP 上限 +25.5%",
        "params": {
         "v": 0.255
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    },
    {
     "id": "rp_mp_opt",
     "points": 1,
     "pointsText": "1 点",
     "effect": "MP 上限 +17%",
     "value": 0.17,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · MP 上限 +17%",
     "note": "MP 上限 +17%（标准值，随品质浮动）",
     "slotCn": "法力槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "mp",
      "category": "MP 优化",
      "quality": "common",
      "name": "MP 优化·上限",
      "affixes": [
       {
        "id": "mp_cap",
        "desc": "MP 上限 +17%",
        "params": {
         "v": 0.17
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    },
    {
     "id": "rp_mp_opt_c1",
     "points": 1,
     "pointsText": "1 点",
     "effect": "MP 上限 +8.5%",
     "value": 0.085,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · MP 上限 +8.5%",
     "note": "MP 上限 +8.5%（标准值，随品质浮动）",
     "slotCn": "法力槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "mp",
      "category": "MP 优化",
      "quality": "common",
      "name": "MP 优化·上限",
      "affixes": [
       {
        "id": "mp_cap",
        "desc": "MP 上限 +8.5%",
        "params": {
         "v": 0.085
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_mp_flat",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "MP 强化·数值",
   "sub": "MP 强化",
   "quality": "common",
   "qualityCn": "绿",
   "points": 1,
   "pointsText": "1 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [],
   "kv": [
    [
     "槽位",
     "法力槽"
    ],
    [
     "版本",
     "3 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "mp",
    "category": "MP 强化",
    "quality": "common",
    "name": "MP 强化·数值",
    "affixes": [
     {
      "id": "mp_flat",
      "desc": "MP +15.81",
      "params": {
       "v": 15.81
      }
     }
    ],
    "pointCost": 1,
    "pointCount": 1
   },
   "family": true,
   "members": 3,
   "pick": "适合：3 版都是 1 点，同点数不用取舍，直接拿数值最高的那版（MP +15.81）。",
   "versions": [
    {
     "id": "rp_mp_flat_c3",
     "points": 1,
     "pointsText": "1 点",
     "effect": "MP +15.81",
     "value": 15.81,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · MP +15.81",
     "note": "MP +15.81（标准值，随品质浮动）",
     "slotCn": "法力槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "mp",
      "category": "MP 强化",
      "quality": "common",
      "name": "MP 强化·数值",
      "affixes": [
       {
        "id": "mp_flat",
        "desc": "MP +15.81",
        "params": {
         "v": 15.81
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    },
    {
     "id": "rp_mp_flat",
     "points": 1,
     "pointsText": "1 点",
     "effect": "MP +10.54",
     "value": 10.54,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · MP +10.54",
     "note": "MP +10.54（标准值，随品质浮动）",
     "slotCn": "法力槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "mp",
      "category": "MP 强化",
      "quality": "common",
      "name": "MP 强化·数值",
      "affixes": [
       {
        "id": "mp_flat",
        "desc": "MP +10.54",
        "params": {
         "v": 10.54
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    },
    {
     "id": "rp_mp_flat_c1",
     "points": 1,
     "pointsText": "1 点",
     "effect": "MP +5.27",
     "value": 5.27,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 1 · MP +5.27",
     "note": "MP +5.27（标准值，随品质浮动）",
     "slotCn": "法力槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "mp",
      "category": "MP 强化",
      "quality": "common",
      "name": "MP 强化·数值",
      "affixes": [
       {
        "id": "mp_flat",
        "desc": "MP +5.27",
        "params": {
         "v": 5.27
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_regen",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "再生",
   "sub": "回复",
   "quality": "common",
   "qualityCn": "绿",
   "points": 1,
   "pointsText": "1 点",
   "tiers": [],
   "tiersText": "1",
   "lines": [
    "说明：每 tick 生命 +1（基准场次 T=20 时 EP ≈ 21%；随品质浮动）"
   ],
   "kv": [
    [
     "槽位",
     "特殊槽"
    ],
    [
     "版本",
     "1 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "special",
    "category": "回复",
    "quality": "common",
    "name": "再生",
    "affixes": [
     {
      "id": "hp_regen",
      "desc": "每 tick 生命 +1",
      "params": {
       "v": 1
      }
     }
    ],
    "pointCost": 1,
    "pointCount": 1
   },
   "family": true,
   "members": 1,
   "pick": "",
   "versions": [
    {
     "id": "rp_regen",
     "points": 1,
     "pointsText": "1 点",
     "effect": "每 tick 生命 +1",
     "value": 1,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1",
     "line": "点数 1 · 每 tick 生命 +1",
     "note": "每 tick 生命 +1（基准场次 T=20 时 EP ≈ 21%；随品质浮动）",
     "slotCn": "特殊槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "special",
      "category": "回复",
      "quality": "common",
      "name": "再生",
      "affixes": [
       {
        "id": "hp_regen",
        "desc": "每 tick 生命 +1",
        "params": {
         "v": 1
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_sp_regen",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "体力循环",
   "sub": "SP 优化",
   "quality": "common",
   "qualityCn": "绿",
   "points": 1,
   "pointsText": "1 点",
   "tiers": [],
   "tiersText": "1",
   "lines": [
    "说明：每 tick SP +1（价值 ∝ 战斗时长与资源模型）"
   ],
   "kv": [
    [
     "槽位",
     "体力槽"
    ],
    [
     "版本",
     "1 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "sp",
    "category": "SP 优化",
    "quality": "common",
    "name": "体力循环",
    "affixes": [
     {
      "id": "sp_regen",
      "desc": "每 tick SP +1",
      "params": {
       "v": 1
      }
     }
    ],
    "pointCost": 1,
    "pointCount": 1
   },
   "family": true,
   "members": 1,
   "pick": "",
   "versions": [
    {
     "id": "rp_sp_regen",
     "points": 1,
     "pointsText": "1 点",
     "effect": "每 tick SP +1",
     "value": 1,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1",
     "line": "点数 1 · 每 tick SP +1",
     "note": "每 tick SP +1（价值 ∝ 战斗时长与资源模型）",
     "slotCn": "体力槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "sp",
      "category": "SP 优化",
      "quality": "common",
      "name": "体力循环",
      "affixes": [
       {
        "id": "sp_regen",
        "desc": "每 tick SP +1",
        "params": {
         "v": 1
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_mp_regen",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "法力循环",
   "sub": "MP 优化",
   "quality": "common",
   "qualityCn": "绿",
   "points": 1,
   "pointsText": "1 点",
   "tiers": [],
   "tiersText": "1",
   "lines": [
    "说明：每 tick MP +1（价值 ∝ 战斗时长与资源模型）"
   ],
   "kv": [
    [
     "槽位",
     "法力槽"
    ],
    [
     "版本",
     "1 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "mp",
    "category": "MP 优化",
    "quality": "common",
    "name": "法力循环",
    "affixes": [
     {
      "id": "mp_regen",
      "desc": "每 tick MP +1",
      "params": {
       "v": 1
      }
     }
    ],
    "pointCost": 1,
    "pointCount": 1
   },
   "family": true,
   "members": 1,
   "pick": "",
   "versions": [
    {
     "id": "rp_mp_regen",
     "points": 1,
     "pointsText": "1 点",
     "effect": "每 tick MP +1",
     "value": 1,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1",
     "line": "点数 1 · 每 tick MP +1",
     "note": "每 tick MP +1（价值 ∝ 战斗时长与资源模型）",
     "slotCn": "法力槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "mp",
      "category": "MP 优化",
      "quality": "common",
      "name": "法力循环",
      "affixes": [
       {
        "id": "mp_regen",
        "desc": "每 tick MP +1",
        "params": {
         "v": 1
        }
       }
      ],
      "pointCost": 1,
      "pointCount": 1
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_dodge",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "闪避",
   "sub": "闪避",
   "quality": "epic",
   "qualityCn": "紫",
   "points": 3,
   "pointsText": "3 / 5 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [],
   "kv": [
    [
     "槽位",
     "特殊槽"
    ],
    [
     "版本",
     "2 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "special",
    "category": "闪避",
    "quality": "epic",
    "name": "闪避",
    "affixes": [
     {
      "id": "dodge_chance",
      "desc": "闪避率 +8%",
      "params": {
       "v": 0.08
      }
     }
    ],
    "pointCost": 3,
    "pointCount": 3
   },
   "family": true,
   "members": 2,
   "pick": "适合：点数预算紧就选 3 点版（闪避率 +8%），吃满就选 5 点版（闪避率 +10%）。",
   "versions": [
    {
     "id": "rp_dodge",
     "points": 3,
     "pointsText": "3 点",
     "effect": "闪避率 +8%",
     "value": 0.08,
     "quality": "epic",
     "qualityCn": "紫",
     "tiersText": "1 / 2 / 3",
     "line": "点数 3 · 闪避率 +8%",
     "note": "闪避率 +8%（标准值，随品质浮动；乘法叠加，叠越多边际收益越低）",
     "slotCn": "特殊槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "special",
      "category": "闪避",
      "quality": "epic",
      "name": "闪避",
      "affixes": [
       {
        "id": "dodge_chance",
        "desc": "闪避率 +8%",
        "params": {
         "v": 0.08
        }
       }
      ],
      "pointCost": 3,
      "pointCount": 3
     }
    },
    {
     "id": "rp_dodge_c3",
     "points": 5,
     "pointsText": "5 点",
     "effect": "闪避率 +10%",
     "value": 0.1,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 5 · 闪避率 +10%",
     "note": "闪避率 +10%（标准值，随品质浮动；乘法叠加，叠越多边际收益越低）",
     "slotCn": "特殊槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "special",
      "category": "闪避",
      "quality": "common",
      "name": "闪避",
      "affixes": [
       {
        "id": "dodge_chance",
        "desc": "闪避率 +10%",
        "params": {
         "v": 0.1
        }
       }
      ],
      "pointCost": 5,
      "pointCount": 5
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_crit",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "暴击",
   "sub": "暴击",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": 2,
   "pointsText": "2 / 3 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [],
   "kv": [
    [
     "槽位",
     "特殊槽"
    ],
    [
     "版本",
     "2 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "special",
    "category": "暴击",
    "quality": "rare",
    "name": "暴击",
    "affixes": [
     {
      "id": "crit_chance",
      "desc": "暴击率 +17%",
      "params": {
       "v": 0.17
      }
     }
    ],
    "pointCost": 2,
    "pointCount": 2
   },
   "family": true,
   "members": 2,
   "pick": "适合：点数预算紧就选 2 点版（暴击率 +17%），吃满就选 3 点版（暴击率 +25.5%）。",
   "versions": [
    {
     "id": "rp_crit",
     "points": 2,
     "pointsText": "2 点",
     "effect": "暴击率 +17%",
     "value": 0.17,
     "quality": "rare",
     "qualityCn": "蓝",
     "tiersText": "1 / 2 / 3",
     "line": "点数 2 · 暴击率 +17%",
     "note": "暴击率 +17%（标准值，随品质浮动；暴击倍率 2.0）",
     "slotCn": "特殊槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "special",
      "category": "暴击",
      "quality": "rare",
      "name": "暴击",
      "affixes": [
       {
        "id": "crit_chance",
        "desc": "暴击率 +17%",
        "params": {
         "v": 0.17
        }
       }
      ],
      "pointCost": 2,
      "pointCount": 2
     }
    },
    {
     "id": "rp_crit_c3",
     "points": 3,
     "pointsText": "3 点",
     "effect": "暴击率 +25.5%",
     "value": 0.255,
     "quality": "epic",
     "qualityCn": "紫",
     "tiersText": "1 / 2 / 3",
     "line": "点数 3 · 暴击率 +25.5%",
     "note": "暴击率 +25.5%（标准值，随品质浮动）",
     "slotCn": "特殊槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "special",
      "category": "暴击",
      "quality": "epic",
      "name": "暴击",
      "affixes": [
       {
        "id": "crit_chance",
        "desc": "暴击率 +25.5%",
        "params": {
         "v": 0.255
        }
       }
      ],
      "pointCost": 3,
      "pointCount": 3
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_lifesteal",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "吸血",
   "sub": "吸血",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": 2,
   "pointsText": "2 / 3 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [],
   "kv": [
    [
     "槽位",
     "特殊槽"
    ],
    [
     "版本",
     "2 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "special",
    "category": "吸血",
    "quality": "rare",
    "name": "吸血",
    "affixes": [
     {
      "id": "lifesteal",
      "desc": "吸血 +8%",
      "params": {
       "v": 0.08
      }
     }
    ],
    "pointCost": 2,
    "pointCount": 2
   },
   "family": true,
   "members": 2,
   "pick": "适合：点数预算紧就选 2 点版（吸血 +8%），吃满就选 3 点版（吸血 +12%）。",
   "versions": [
    {
     "id": "rp_lifesteal",
     "points": 2,
     "pointsText": "2 点",
     "effect": "吸血 +8%",
     "value": 0.08,
     "quality": "rare",
     "qualityCn": "蓝",
     "tiersText": "1 / 2 / 3",
     "line": "点数 2 · 吸血 +8%",
     "note": "吸血 +8%（标准值，随品质浮动；乘法叠加，叠越多边际收益越低）",
     "slotCn": "特殊槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "special",
      "category": "吸血",
      "quality": "rare",
      "name": "吸血",
      "affixes": [
       {
        "id": "lifesteal",
        "desc": "吸血 +8%",
        "params": {
         "v": 0.08
        }
       }
      ],
      "pointCost": 2,
      "pointCount": 2
     }
    },
    {
     "id": "rp_lifesteal_c3",
     "points": 3,
     "pointsText": "3 点",
     "effect": "吸血 +12%",
     "value": 0.12,
     "quality": "epic",
     "qualityCn": "紫",
     "tiersText": "1 / 2 / 3",
     "line": "点数 3 · 吸血 +12%",
     "note": "吸血 +12%（标准值，随品质浮动；乘法叠加，叠越多边际收益越低）",
     "slotCn": "特殊槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "special",
      "category": "吸血",
      "quality": "epic",
      "name": "吸血",
      "affixes": [
       {
        "id": "lifesteal",
        "desc": "吸血 +12%",
        "params": {
         "v": 0.12
        }
       }
      ],
      "pointCost": 3,
      "pointCount": 3
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_thorns",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "荆棘",
   "sub": "荆棘",
   "quality": "epic",
   "qualityCn": "紫",
   "points": 3,
   "pointsText": "3 / 4 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [],
   "kv": [
    [
     "槽位",
     "特殊槽"
    ],
    [
     "版本",
     "2 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "special",
    "category": "荆棘",
    "quality": "epic",
    "name": "荆棘",
    "affixes": [
     {
      "id": "thorns",
      "desc": "受击反弹 攻击者攻击力 × 11.33%",
      "params": {
       "v": 0.1133
      }
     }
    ],
    "pointCost": 3,
    "pointCount": 3
   },
   "family": true,
   "members": 2,
   "pick": "适合：点数预算紧就选 3 点版（受击反弹 攻击者攻击力 × 11.33%），吃满就选 4 点版（受击反弹 攻击者攻击力 × 17%）。",
   "versions": [
    {
     "id": "rp_thorns",
     "points": 3,
     "pointsText": "3 点",
     "effect": "受击反弹 攻击者攻击力 × 11.33%",
     "value": 0.1133,
     "quality": "epic",
     "qualityCn": "紫",
     "tiersText": "1 / 2 / 3",
     "line": "点数 3 · 受击反弹 攻击者攻击力 × 11.33%",
     "note": "受击反弹 攻击者攻击力 × 11.33%（标准值，随品质浮动）",
     "slotCn": "特殊槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "special",
      "category": "荆棘",
      "quality": "epic",
      "name": "荆棘",
      "affixes": [
       {
        "id": "thorns",
        "desc": "受击反弹 攻击者攻击力 × 11.33%",
        "params": {
         "v": 0.1133
        }
       }
      ],
      "pointCost": 3,
      "pointCount": 3
     }
    },
    {
     "id": "rp_thorns_c3",
     "points": 4,
     "pointsText": "4 点",
     "effect": "受击反弹 攻击者攻击力 × 17%",
     "value": 0.17,
     "quality": "common",
     "qualityCn": "绿",
     "tiersText": "1 / 2 / 3",
     "line": "点数 4 · 受击反弹 攻击者攻击力 × 17%",
     "note": "受击反弹 攻击者攻击力 × 17%（标准值，随品质浮动）",
     "slotCn": "特殊槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "special",
      "category": "荆棘",
      "quality": "common",
      "name": "荆棘",
      "affixes": [
       {
        "id": "thorns",
        "desc": "受击反弹 攻击者攻击力 × 17%",
        "params": {
         "v": 0.17
        }
       }
      ],
      "pointCost": 4,
      "pointCount": 4
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_critdmg",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "致命",
   "sub": "致命",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": 2,
   "pointsText": "2 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [
    "说明：暴击倍率 +0.34（标准值，随品质浮动；需配合暴击率使用）"
   ],
   "kv": [
    [
     "槽位",
     "特殊槽"
    ],
    [
     "版本",
     "1 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "special",
    "category": "致命",
    "quality": "rare",
    "name": "致命",
    "affixes": [
     {
      "id": "critMul",
      "desc": "暴击倍率 +0.34",
      "params": {
       "v": 0.34
      }
     }
    ],
    "pointCost": 2,
    "pointCount": 2
   },
   "family": true,
   "members": 1,
   "pick": "",
   "versions": [
    {
     "id": "rp_critdmg",
     "points": 2,
     "pointsText": "2 点",
     "effect": "暴击倍率 +0.34",
     "value": 0.34,
     "quality": "rare",
     "qualityCn": "蓝",
     "tiersText": "1 / 2 / 3",
     "line": "点数 2 · 暴击倍率 +0.34",
     "note": "暴击倍率 +0.34（标准值，随品质浮动；需配合暴击率使用）",
     "slotCn": "特殊槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "special",
      "category": "致命",
      "quality": "rare",
      "name": "致命",
      "affixes": [
       {
        "id": "critMul",
        "desc": "暴击倍率 +0.34",
        "params": {
         "v": 0.34
        }
       }
      ],
      "pointCost": 2,
      "pointCount": 2
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "rp_lowhp",
   "cat": "rolePlugin",
   "kind": "rolePlugin",
   "name": "背水",
   "sub": "背水",
   "quality": "epic",
   "qualityCn": "紫",
   "points": 3,
   "pointsText": "3 点",
   "tiers": [],
   "tiersText": "1 / 2 / 3",
   "lines": [
    "说明：生命低于 50% 时 攻击 +51%（标准值，随品质浮动）"
   ],
   "kv": [
    [
     "槽位",
     "特殊槽"
    ],
    [
     "版本",
     "1 个"
    ]
   ],
   "icon": {
    "kind": "rolePlugin",
    "slot": "special",
    "category": "背水",
    "quality": "epic",
    "name": "背水",
    "affixes": [
     {
      "id": "lowHpAtk",
      "desc": "生命低于 50% 时 攻击 +51%",
      "params": {
       "v": 0.51
      }
     }
    ],
    "pointCost": 3,
    "pointCount": 3
   },
   "family": true,
   "members": 1,
   "pick": "",
   "versions": [
    {
     "id": "rp_lowhp",
     "points": 3,
     "pointsText": "3 点",
     "effect": "生命低于 50% 时 攻击 +51%",
     "value": 0.51,
     "quality": "epic",
     "qualityCn": "紫",
     "tiersText": "1 / 2 / 3",
     "line": "点数 3 · 生命低于 50% 时 攻击 +51%",
     "note": "生命低于 50% 时 攻击 +51%（标准值，随品质浮动）",
     "slotCn": "特殊槽",
     "icon": {
      "kind": "rolePlugin",
      "slot": "special",
      "category": "背水",
      "quality": "epic",
      "name": "背水",
      "affixes": [
       {
        "id": "lowHpAtk",
        "desc": "生命低于 50% 时 攻击 +51%",
        "params": {
         "v": 0.51
        }
       }
      ],
      "pointCost": 3,
      "pointCount": 3
     }
    }
   ],
   "skillId": null
  },
  {
   "id": "sk_mult",
   "cat": "skillGen",
   "kind": "skillPlugin",
   "name": "增伤",
   "sub": "增伤",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": null,
   "pointsText": "—",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "1 / 2 / 3",
   "lines": [
    "词条 · 倍率 +8.5%",
    "说明：倍率 +8.5%（标准值，随品质浮动）"
   ],
   "kv": [
    [
     "槽位",
     "general"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "general",
    "category": "增伤",
    "quality": "rare",
    "name": "增伤",
    "affixes": [
     {
      "id": "mult_up",
      "desc": "倍率 +8.5%",
      "params": {
       "v": 0.085
      }
     }
    ]
   },
   "skillId": null
  },
  {
   "id": "sk_crit",
   "cat": "skillGen",
   "kind": "skillPlugin",
   "name": "暴击率",
   "sub": "暴击",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": null,
   "pointsText": "—",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "1 / 2 / 3",
   "lines": [
    "词条 · 暴击率 +8.5%",
    "说明：暴击率 +8.5%（标准值，随品质浮动）"
   ],
   "kv": [
    [
     "槽位",
     "general"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "general",
    "category": "暴击",
    "quality": "rare",
    "name": "暴击率",
    "affixes": [
     {
      "id": "crit_chance",
      "desc": "暴击率 +8.5%",
      "params": {
       "v": 0.085
      }
     }
    ]
   },
   "skillId": null
  },
  {
   "id": "sk_critdmg",
   "cat": "skillGen",
   "kind": "skillPlugin",
   "name": "暴击伤害",
   "sub": "致命",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": null,
   "pointsText": "—",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "1 / 2 / 3",
   "lines": [
    "词条 · 暴击倍率 +0.17",
    "说明：暴击倍率 +0.17（标准值，按 50% 暴击率折算 = +8.5% 伤害）"
   ],
   "kv": [
    [
     "槽位",
     "general"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "general",
    "category": "致命",
    "quality": "rare",
    "name": "暴击伤害",
    "affixes": [
     {
      "id": "critMul",
      "desc": "暴击倍率 +0.17",
      "params": {
       "v": 0.17
      }
     }
    ]
   },
   "skillId": null
  },
  {
   "id": "sk_cd_down",
   "cat": "skillGen",
   "kind": "skillPlugin",
   "name": "冷却缩减",
   "sub": "冷却",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": null,
   "pointsText": "—",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "1 / 2 / 3",
   "lines": [
    "词条 · 冷却 −18%",
    "说明：冷却 −18%（向下取整，下限 3）"
   ],
   "kv": [
    [
     "槽位",
     "general"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "general",
    "category": "冷却",
    "quality": "rare",
    "name": "冷却缩减",
    "affixes": [
     {
      "id": "cooldown_down",
      "desc": "冷却 −18%",
      "params": {
       "v": 0.18
      }
     }
    ]
   },
   "skillId": null
  },
  {
   "id": "sk_sp_down",
   "cat": "skillGen",
   "kind": "skillPlugin",
   "name": "体力消耗",
   "sub": "减耗",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": null,
   "pointsText": "—",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "1 / 2 / 3",
   "lines": [
    "词条 · SP 消耗 −20%",
    "说明：SP 消耗 −20%"
   ],
   "kv": [
    [
     "槽位",
     "general"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "general",
    "category": "减耗",
    "quality": "rare",
    "name": "体力消耗",
    "affixes": [
     {
      "id": "cost_down_sp",
      "desc": "SP 消耗 −20%",
      "params": {
       "v": 0.2
      }
     }
    ]
   },
   "skillId": null
  },
  {
   "id": "sk_mp_down",
   "cat": "skillGen",
   "kind": "skillPlugin",
   "name": "法力消耗",
   "sub": "减耗",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": null,
   "pointsText": "—",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "1 / 2 / 3",
   "lines": [
    "词条 · MP 消耗 −20%",
    "说明：MP 消耗 −20%"
   ],
   "kv": [
    [
     "槽位",
     "general"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "general",
    "category": "减耗",
    "quality": "rare",
    "name": "法力消耗",
    "affixes": [
     {
      "id": "cost_down_mp",
      "desc": "MP 消耗 −20%",
      "params": {
       "v": 0.2
      }
     }
    ]
   },
   "skillId": null
  },
  {
   "id": "sk_true",
   "cat": "skillGen",
   "kind": "skillPlugin",
   "name": "真实伤害",
   "sub": "真伤",
   "quality": "rare",
   "qualityCn": "蓝",
   "points": null,
   "pointsText": "—",
   "tiers": [
    1,
    2,
    3
   ],
   "tiersText": "1 / 2 / 3",
   "lines": [
    "词条 · 倍率 −30%",
    "词条 · 改为真实伤害",
    "说明：倍率 −30%，整次命中改为真实伤害（无视防御）"
   ],
   "kv": [
    [
     "槽位",
     "general"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "general",
    "category": "真伤",
    "quality": "rare",
    "name": "真实伤害",
    "affixes": [
     {
      "id": "mult_up",
      "desc": "倍率 −30%",
      "params": {
       "v": -0.3
      },
      "noRoll": true
     },
     {
      "id": "true_convert",
      "desc": "改为真实伤害",
      "params": {
       "v": 1
      }
     }
    ]
   },
   "skillId": null
  },
  {
   "id": "ex_longsword",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "双刀",
   "sub": "近战·双刀",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：近战技能（近战）",
    "真实数值：射程 0 – 3 格 · 等级 弹幕 2 · 消耗 MP 12 · SP 38 · 冷却 7 帧 · 倍率 ×2.00"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "近战·双刀",
    "quality": "legendary",
    "name": "双刀",
    "affixes": []
   },
   "skillId": "ex_longsword"
  },
  {
   "id": "ex_dagger",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "匕首",
   "sub": "近战·匕首",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：近战技能（近战）",
    "真实数值：射程 0 – 1 格 · 等级 弹幕 2 · 消耗 MP 5 · SP 15 · 冷却 4 帧 · 倍率 ×2.34 · 命中效果 暴击率 +25% / 暴击倍率 +0.50",
    "命中/施放效果：暴击率 +25% / 暴击倍率 +0.50"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "近战·匕首",
    "quality": "legendary",
    "name": "匕首",
    "affixes": []
   },
   "skillId": "ex_dagger"
  },
  {
   "id": "ex_whirl",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "旋风斩",
   "sub": "近战·旋风斩",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：近战技能（近战）",
    "真实数值：射程 -1 – 1 格 · 等级 弹幕 2 · 消耗 MP 6 · SP 20 · 冷却 5 帧 · 倍率 ×2.00"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "近战·旋风斩",
    "quality": "legendary",
    "name": "旋风斩",
    "affixes": []
   },
   "skillId": "ex_whirl"
  },
  {
   "id": "ex_hammer",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "重锤",
   "sub": "近战·重锤",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：近战技能（近战）",
    "真实数值：射程 0 – 2 格 · 等级 弹幕 2 · 消耗 MP 15 · SP 44 · 冷却 7 帧 · 倍率 ×2.00 · 命中效果 眩晕 1 帧",
    "命中/施放效果：眩晕 1 帧"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "近战·重锤",
    "quality": "legendary",
    "name": "重锤",
    "affixes": []
   },
   "skillId": "ex_hammer"
  },
  {
   "id": "ex_pierce",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "穿甲",
   "sub": "平射·穿甲",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：平射技能（平射）",
    "真实数值：射程 5 格 · 弹幕 等级 1 · 1 发 · 消耗 MP 21 · SP 6 · 冷却 7 帧 · 倍率 ×1.40"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "平射·穿甲",
    "quality": "legendary",
    "name": "穿甲",
    "affixes": []
   },
   "skillId": "ex_pierce"
  },
  {
   "id": "ex_rapid",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "连射",
   "sub": "平射·连射",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：平射技能（平射）",
    "真实数值：射程 5 格 · 弹幕 等级 4 · 3 发 · 消耗 MP 17 · SP 5 · 冷却 4 帧 · 倍率 ×0.45"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "平射·连射",
    "quality": "legendary",
    "name": "连射",
    "affixes": []
   },
   "skillId": "ex_rapid"
  },
  {
   "id": "ex_scatter",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "霰弹",
   "sub": "平射·霰弹",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：平射技能（平射）",
    "真实数值：射程 2 格 · 弹幕 等级 4 · 5 发 · 消耗 MP 32 · SP 11 · 冷却 7 帧 · 倍率 ×0.50 · 命中效果 击退 1 格（1 帧）",
    "命中/施放效果：击退 1 格（1 帧）"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "平射·霰弹",
    "quality": "legendary",
    "name": "霰弹",
    "affixes": []
   },
   "skillId": "ex_scatter"
  },
  {
   "id": "ex_snipe",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "狙击",
   "sub": "平射·狙击",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：平射技能（平射）",
    "真实数值：射程 8 格 · 弹幕 等级 2 · 1 发 · 消耗 MP 26 · SP 8 · 冷却 5 帧 · 倍率 ×1.00 · 命中效果 暴击率 +30% / 暴击倍率 +0.50",
    "命中/施放效果：暴击率 +30% / 暴击倍率 +0.50"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "平射·狙击",
    "quality": "legendary",
    "name": "狙击",
    "affixes": []
   },
   "skillId": "ex_snipe"
  },
  {
   "id": "ex_fireball",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "火球",
   "sub": "定点·火球",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：定点技能（定点）",
    "真实数值：射程 5 格 · 范围 3 格 · 等级 弹幕 1 · 消耗 MP 44 · SP 15 · 冷却 8 帧 · 倍率 ×1.00 · 衰减 0.2 · 命中效果 持续伤害 20% 攻击力 × 3 帧",
    "命中/施放效果：持续伤害 20% 攻击力 × 3 帧"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "定点·火球",
    "quality": "legendary",
    "name": "火球",
    "affixes": []
   },
   "skillId": "ex_fireball"
  },
  {
   "id": "ex_rain",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "箭雨",
   "sub": "定点·箭雨",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：定点技能（定点）",
    "真实数值：射程 7 格 · 范围 5 格 · 等级 弹幕 1 · 消耗 MP 38 · SP 12 · 冷却 7 帧 · 倍率 ×0.50 · 衰减 无"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "定点·箭雨",
    "quality": "legendary",
    "name": "箭雨",
    "affixes": []
   },
   "skillId": "ex_rain"
  },
  {
   "id": "ex_vine",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "藤蔓",
   "sub": "定点·藤蔓",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：定点技能（定点）",
    "真实数值：射程 3 格 · 范围 1 格 · 等级 弹幕 1 · 消耗 MP 18 · SP 6 · 冷却 6 帧 · 倍率 ×1.00 · 衰减 0.2 · 命中效果 眩晕 2 帧",
    "命中/施放效果：眩晕 2 帧"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "定点·藤蔓",
    "quality": "legendary",
    "name": "藤蔓",
    "affixes": []
   },
   "skillId": "ex_vine"
  },
  {
   "id": "ex_curse",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "诅咒",
   "sub": "定点·诅咒",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：定点技能（定点）",
    "真实数值：射程 5 格 · 范围 3 格 · 等级 弹幕 1 · 消耗 MP 38 · SP 12 · 冷却 7 帧 · 倍率 ×1.00 · 衰减 0.2 · 命中效果 目标防御 -4 × 3 帧",
    "命中/施放效果：目标防御 -4 × 3 帧"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "定点·诅咒",
    "quality": "legendary",
    "name": "诅咒",
    "affixes": []
   },
   "skillId": "ex_curse"
  },
  {
   "id": "ex_bash",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "盾突",
   "sub": "位移·盾突",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：位移技能（位移）",
    "真实数值：位移 3 格 · 穿人 不可 · 消耗 MP 15 · SP 45 · 冷却 7 帧 · 倍率 ×0.80 · 命中效果 击退 1 格（1 帧） / 自身防御 +4 × 2 帧",
    "命中/施放效果：击退 1 格（1 帧） / 自身防御 +4 × 2 帧"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "位移·盾突",
    "quality": "legendary",
    "name": "盾突",
    "affixes": []
   },
   "skillId": "ex_bash"
  },
  {
   "id": "ex_blink",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "瞬移",
   "sub": "位移·瞬移",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：位移技能（位移）",
    "真实数值：位移 5 格 · 穿人 可 · 消耗 MP 17 · SP 47 · 冷却 10 帧 · 倍率 无"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "位移·瞬移",
    "quality": "legendary",
    "name": "瞬移",
    "affixes": []
   },
   "skillId": "ex_blink"
  },
  {
   "id": "ex_thrust",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "突刺",
   "sub": "位移·突刺",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：位移技能（位移）",
    "真实数值：位移 2 格 · 穿人 可 · 消耗 MP 11 · SP 29 · 冷却 7 帧 · 倍率 ×0.80 · 命中效果 暴击率 +25% / 暴击倍率 +0.50",
    "命中/施放效果：暴击率 +25% / 暴击倍率 +0.50"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "位移·突刺",
    "quality": "legendary",
    "name": "突刺",
    "affixes": []
   },
   "skillId": "ex_thrust"
  },
  {
   "id": "ex_retreat",
   "cat": "skillEx",
   "kind": "skillPlugin",
   "name": "后撤",
   "sub": "位移·后撤",
   "quality": "legendary",
   "qualityCn": "橙",
   "points": null,
   "pointsText": "—",
   "tiers": [],
   "tiersText": "不浮动",
   "lines": [
    "归属：位移技能（位移）",
    "真实数值：位移 背向 2 格 · 穿人 不可 · 消耗 MP 6 · SP 17 · 冷却 6 帧 · 倍率 无 · 命中效果 自身攻击 +4.5 × 2 帧",
    "命中/施放效果：自身攻击 +4.5 × 2 帧"
   ],
   "kv": [
    [
     "槽位",
     "专属"
    ]
   ],
   "icon": {
    "kind": "skillPlugin",
    "slot": "exclusive",
    "category": "位移·后撤",
    "quality": "legendary",
    "name": "后撤",
    "affixes": []
   },
   "skillId": "ex_retreat"
  }
 ]
};
(function () {
  window.WIKI_SECTIONS = window.WIKI_SECTIONS || [];

  /* ---------------------------------------------------------------- 图鉴页 */
  window.WIKI_SECTIONS.push({
    id: 'codex',
    title: '图鉴',
    en: 'CODEX',
    entries: [{
      id: 'codex-item',
      title: '物品图鉴',
      en: 'ITEM CODEX',
      body:
        '<p><b>11 个角色 + 18 个角色插件家族 + ' +
        '7 个技能通用 + 16 个专属技能</b>的一页图鉴：' +
        '左边是分类图标网格，点任意一格在右边看详情；点开<b>专属技能插件</b>时，详情里会直接插入' +
        '它把技能改成什么样的<b>实机演示</b>。</p>' +
        '<p><b>同类型不同点数算同一件物品</b>：角色插件按<b>家族</b>占一格（40 个版本合并成 ' +
        '18 格，其中 13 个家族有多档），' +
        '格子上只写家族名，点开才看得到这一家的<b>版本表</b>——点数、词条数值、适合怎么选都在里面。</p>' +
        '<div data-demo="codex" data-id="codex"></div>'
    }]
  });

  /* ------------------------------------------------- 技能演示（20 个形态） */
  window.WIKI_SECTIONS.push({
    id: 'forms',
    title: '技能形态',
    en: 'SKILL FORMS',
    entries: [{
      id: 'skill-demos',
      title: '技能演示（20 形态）',
      en: 'SKILL DEMOS',
      body:
        '<p>四类技能各一段：近战、平射、定点、' +
        '位移。下面 4 块是默认形态，再往下 16 块是 16 个专属插件把技能改成的样子。</p>' +
        '<h3>默认形态 4</h3>' +
        '<div data-demo="skill" data-id="skill_melee" data-title="近战 · 三格扇刃"></div>' +
        '<div data-demo="skill" data-id="skill_straight" data-title="平射 · 单发光矛"></div>' +
        '<div data-demo="skill" data-id="skill_vertical" data-title="定点 · 天坠贯穿"></div>' +
        '<div data-demo="skill" data-id="skill_displace" data-title="位移 · 三格冲刺"></div>' +
        '<h3>近战 4</h3>' +
        '<div data-demo="skill" data-id="ex_longsword" data-title="双刀 · 刃带拉到 3 格 + 两道交叉斜斩"></div>' +
        '<div data-demo="skill" data-id="ex_dagger" data-title="匕首 · 只 1 格 + 两道极短快刺"></div>' +
        '<div data-demo="skill" data-id="ex_whirl" data-title="旋风斩 · 360° 双环，前后各一格"></div>' +
        '<div data-demo="skill" data-id="ex_hammer" data-title="重锤 · 天降锤 + 方框冲击波 + 眩晕星环"></div>' +
        '<h3>平射 4</h3>' +
        '<div data-demo="skill" data-id="ex_pierce" data-title="穿甲 · 紫钻头贯穿 + 甲片碎开"></div>' +
        '<div data-demo="skill" data-id="ex_rapid" data-title="连射 · 三发错峰弹链"></div>' +
        '<div data-demo="skill" data-id="ex_scatter" data-title="霰弹 · 5 发扇形 + 击退"></div>' +
        '<div data-demo="skill" data-id="ex_snipe" data-title="狙击 · 长蓄 + 8 格白线 + 落点爆点"></div>' +
        '<h3>定点 4</h3>' +
        '<div data-demo="skill" data-id="ex_rain" data-title="箭雨 · 5 格宽箭幕，逐支落下"></div>' +
        '<div data-demo="skill" data-id="ex_vine" data-title="藤蔓 · 从落点长出来缠住"></div>' +
        '<div data-demo="skill" data-id="ex_fireball" data-title="火球 · 抛物线飞行 + 灼烧火柱"></div>' +
        '<div data-demo="skill" data-id="ex_curse" data-title="诅咒 · 紫符环 + DEF−4"></div>' +
        '<h3>位移 4</h3>' +
        '<div data-demo="skill" data-id="ex_bash" data-title="盾突 · 举盾冲撞 + 方框冲击波"></div>' +
        '<div data-demo="skill" data-id="ex_blink" data-title="瞬移 · 像素散开重组，无残影"></div>' +
        '<div data-demo="skill" data-id="ex_thrust" data-title="突刺 · 细针穿刺 + CRIT"></div>' +
        '<div data-demo="skill" data-id="ex_retreat" data-title="后撤 · 背向位移 + 落点符文光环"></div>'
    }]
  });
})();

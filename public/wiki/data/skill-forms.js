/* 自动生成：node scripts/build-codex.cjs（来源 server/data/*.json，勿手改） */
window.WIKI_SKILL_FORMS = [
 {
  "id": "skill_melee",
  "cn": "近战",
  "en": "MELEE",
  "family": "melee",
  "familyCn": "近战",
  "art": "skill_melee",
  "base": "skill_melee",
  "from": "base",
  "plugin": null,
  "values": {
   "range": [
    0,
    2
   ],
   "area": [
    0,
    0
   ],
   "bulletCount": 1,
   "bulletLevel": 2,
   "multiplier": 1,
   "cooldown": 4,
   "cost": {
    "hp": 0,
    "mp": 4,
    "sp": 11
   },
   "falloff": 0,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": null,
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "0 – 2 格"
   ],
   [
    "等级",
    "弹幕 2"
   ],
   [
    "消耗",
    "MP 4 · SP 11"
   ],
   [
    "冷却",
    "4 帧"
   ],
   [
    "倍率",
    "×1.00"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 8,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    8
   ],
   "cells": [
    6,
    7,
    8
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 510,
   "mvPx": 0
  }
 },
 {
  "id": "skill_straight",
  "cn": "平射",
  "en": "STRAIGHT",
  "family": "straight",
  "familyCn": "平射",
  "art": "skill_straight",
  "base": "skill_straight",
  "from": "base",
  "plugin": null,
  "values": {
   "range": 5,
   "area": [
    0,
    0
   ],
   "bulletCount": 1,
   "bulletLevel": 3,
   "multiplier": 1.2,
   "cooldown": 2,
   "cost": {
    "hp": 0,
    "mp": 7,
    "sp": 2
   },
   "falloff": 0,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": null,
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "5 格"
   ],
   [
    "弹幕",
    "等级 3 · 1 发"
   ],
   [
    "消耗",
    "MP 7 · SP 2"
   ],
   [
    "冷却",
    "2 帧"
   ],
   [
    "倍率",
    "×1.20"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 11,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    11
   ],
   "cells": [
    7,
    8,
    9,
    10,
    11
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 690,
   "mvPx": 0
  }
 },
 {
  "id": "skill_vertical",
  "cn": "定点",
  "en": "VERTICAL",
  "family": "vertical",
  "familyCn": "定点",
  "art": "skill_vertical",
  "base": "skill_vertical",
  "from": "base",
  "plugin": null,
  "values": {
   "range": 5,
   "area": [
    0,
    0
   ],
   "bulletCount": 1,
   "bulletLevel": 1,
   "multiplier": 1,
   "cooldown": 2,
   "cost": {
    "hp": 0,
    "mp": 2,
    "sp": 0
   },
   "falloff": 0.2,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": null,
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "5 格"
   ],
   [
    "范围",
    "1 格"
   ],
   [
    "等级",
    "弹幕 1"
   ],
   [
    "消耗",
    "MP 2"
   ],
   [
    "冷却",
    "2 帧"
   ],
   [
    "倍率",
    "×1.00"
   ],
   [
    "衰减",
    "0.2"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 8,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    8
   ],
   "cells": [
    8
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 510,
   "mvPx": 0
  }
 },
 {
  "id": "skill_displace",
  "cn": "位移",
  "en": "DISPLACE",
  "family": "displacement",
  "familyCn": "位移",
  "art": "skill_displace",
  "base": "skill_displace",
  "from": "base",
  "plugin": null,
  "values": {
   "area": [
    0,
    0
   ],
   "distance": 3,
   "bulletCount": 1,
   "bulletLevel": 1,
   "multiplier": 0,
   "cooldown": 3,
   "cost": {
    "hp": 0,
    "mp": 4,
    "sp": 13
   },
   "falloff": 0,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": null,
   "castEffects": null
  },
  "meta": [
   [
    "位移",
    "3 格"
   ],
   [
    "穿人",
    "不可"
   ],
   [
    "消耗",
    "MP 4 · SP 13"
   ],
   [
    "冷却",
    "3 帧"
   ],
   [
    "倍率",
    "无（不造成伤害）"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 11,
   "land": 9,
   "dir": 1,
   "moved": true,
   "hitCells": [],
   "cells": [
    6,
    7,
    8,
    9
   ],
   "startX": 390,
   "landX": 570,
   "enemyX": 690,
   "mvPx": 180
  }
 },
 {
  "id": "ex_longsword",
  "cn": "双刀",
  "en": "EX_LONGSWORD",
  "family": "melee",
  "familyCn": "近战",
  "art": "ex_longsword",
  "base": "skill_melee",
  "from": "ex",
  "plugin": {
   "id": "ex_longsword",
   "name": "双刀",
   "category": "近战·双刀",
   "desc": "范围改为 [0,3]"
  },
  "values": {
   "range": [
    0,
    3
   ],
   "area": [
    0,
    0
   ],
   "bulletCount": 1,
   "bulletLevel": 2,
   "multiplier": 1,
   "cooldown": 5,
   "cost": {
    "hp": 0,
    "mp": 8,
    "sp": 25
   },
   "falloff": 0,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": null,
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "0 – 3 格"
   ],
   [
    "等级",
    "弹幕 2"
   ],
   [
    "消耗",
    "MP 8 · SP 25"
   ],
   [
    "冷却",
    "5 帧"
   ],
   [
    "倍率",
    "×1.00"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 9,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    9
   ],
   "cells": [
    6,
    7,
    8,
    9
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 570,
   "mvPx": 0
  }
 },
 {
  "id": "ex_dagger",
  "cn": "匕首",
  "en": "EX_DAGGER",
  "family": "melee",
  "familyCn": "近战",
  "art": "ex_dagger",
  "base": "skill_melee",
  "from": "ex",
  "plugin": {
   "id": "ex_dagger",
   "name": "匕首",
   "category": "近战·匕首",
   "desc": "范围改为 [0,1]；暴击率 +25%、暴击倍率 +0.50"
  },
  "values": {
   "range": [
    0,
    1
   ],
   "area": [
    0,
    0
   ],
   "bulletCount": 1,
   "bulletLevel": 2,
   "multiplier": 0.9,
   "cooldown": 2,
   "cost": {
    "hp": 0,
    "mp": 3,
    "sp": 10
   },
   "falloff": 0,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": {
    "critChance": 0.25,
    "critMul": 0.5
   },
   "hitEffects": null,
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "0 – 1 格"
   ],
   [
    "等级",
    "弹幕 2"
   ],
   [
    "消耗",
    "MP 3 · SP 10"
   ],
   [
    "冷却",
    "2 帧"
   ],
   [
    "倍率",
    "×0.90"
   ],
   [
    "命中效果",
    "暴击率 +25% / 暴击倍率 +0.50"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 7,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    7
   ],
   "cells": [
    6,
    7
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 450,
   "mvPx": 0
  }
 },
 {
  "id": "ex_whirl",
  "cn": "旋风斩",
  "en": "EX_WHIRL",
  "family": "melee",
  "familyCn": "近战",
  "art": "ex_whirl",
  "base": "skill_melee",
  "from": "ex",
  "plugin": {
   "id": "ex_whirl",
   "name": "旋风斩",
   "category": "近战·旋风斩",
   "desc": "范围改为 [-1,1]"
  },
  "values": {
   "range": [
    -1,
    1
   ],
   "area": [
    0,
    0
   ],
   "bulletCount": 1,
   "bulletLevel": 2,
   "multiplier": 1,
   "cooldown": 3,
   "cost": {
    "hp": 0,
    "mp": 4,
    "sp": 13
   },
   "falloff": 0,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": null,
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "-1 – 1 格"
   ],
   [
    "等级",
    "弹幕 2"
   ],
   [
    "消耗",
    "MP 4 · SP 13"
   ],
   [
    "冷却",
    "3 帧"
   ],
   [
    "倍率",
    "×1.00"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 7,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    5,
    7
   ],
   "cells": [
    5,
    6,
    7
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 450,
   "mvPx": 0
  }
 },
 {
  "id": "ex_hammer",
  "cn": "重锤",
  "en": "EX_HAMMER",
  "family": "melee",
  "familyCn": "近战",
  "art": "ex_hammer",
  "base": "skill_melee",
  "from": "ex",
  "plugin": {
   "id": "ex_hammer",
   "name": "重锤",
   "category": "近战·重锤",
   "desc": "命中后施加 1 tick 眩晕"
  },
  "values": {
   "range": [
    0,
    2
   ],
   "area": [
    0,
    0
   ],
   "bulletCount": 1,
   "bulletLevel": 2,
   "multiplier": 1,
   "cooldown": 5,
   "cost": {
    "hp": 0,
    "mp": 10,
    "sp": 29
   },
   "falloff": 0,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": [
    {
     "kind": "control",
     "displacement": 0,
     "remaining": 1
    }
   ],
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "0 – 2 格"
   ],
   [
    "等级",
    "弹幕 2"
   ],
   [
    "消耗",
    "MP 10 · SP 29"
   ],
   [
    "冷却",
    "5 帧"
   ],
   [
    "倍率",
    "×1.00"
   ],
   [
    "命中效果",
    "眩晕 1 帧"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 8,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    8
   ],
   "cells": [
    6,
    7,
    8
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 510,
   "mvPx": 0
  }
 },
 {
  "id": "ex_pierce",
  "cn": "穿甲",
  "en": "EX_PIERCE",
  "family": "straight",
  "familyCn": "平射",
  "art": "ex_pierce",
  "base": "skill_straight",
  "from": "ex",
  "plugin": {
   "id": "ex_pierce",
   "name": "穿甲",
   "category": "平射·穿甲",
   "desc": "弹幕等级 +2；倍率 1.40"
  },
  "values": {
   "range": 5,
   "area": [
    0,
    0
   ],
   "bulletCount": 1,
   "bulletLevel": 1,
   "multiplier": 1.1,
   "cooldown": 5,
   "cost": {
    "hp": 0,
    "mp": 14,
    "sp": 4
   },
   "falloff": 0,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": null,
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "5 格"
   ],
   [
    "弹幕",
    "等级 1 · 1 发"
   ],
   [
    "消耗",
    "MP 14 · SP 4"
   ],
   [
    "冷却",
    "5 帧"
   ],
   [
    "倍率",
    "×1.10"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 11,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    11
   ],
   "cells": [
    7,
    8,
    9,
    10,
    11
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 690,
   "mvPx": 0
  }
 },
 {
  "id": "ex_rapid",
  "cn": "连射",
  "en": "EX_RAPID",
  "family": "straight",
  "familyCn": "平射",
  "art": "ex_rapid",
  "base": "skill_straight",
  "from": "ex",
  "plugin": {
   "id": "ex_rapid",
   "name": "连射",
   "category": "平射·连射",
   "desc": "弹幕数随品质；单发伤害降低；弹幕等级 −1"
  },
  "values": {
   "range": 5,
   "area": [
    0,
    0
   ],
   "bulletCount": 3,
   "bulletLevel": 4,
   "multiplier": 0.45,
   "cooldown": 2,
   "cost": {
    "hp": 0,
    "mp": 11,
    "sp": 3
   },
   "falloff": 0,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": null,
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "5 格"
   ],
   [
    "弹幕",
    "等级 4 · 3 发"
   ],
   [
    "消耗",
    "MP 11 · SP 3"
   ],
   [
    "冷却",
    "2 帧"
   ],
   [
    "倍率",
    "×0.45"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 11,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    11
   ],
   "cells": [
    7,
    8,
    9,
    10,
    11
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 690,
   "mvPx": 0
  }
 },
 {
  "id": "ex_scatter",
  "cn": "霰弹",
  "en": "EX_SCATTER",
  "family": "straight",
  "familyCn": "平射",
  "art": "ex_scatter",
  "base": "skill_straight",
  "from": "ex",
  "plugin": {
   "id": "ex_scatter",
   "name": "霰弹",
   "category": "平射·霰弹",
   "desc": "射程 −3、弹幕 +4、单发伤害降低、命中击退、弹幕等级 −1"
  },
  "values": {
   "range": 2,
   "area": [
    0,
    0
   ],
   "bulletCount": 5,
   "bulletLevel": 4,
   "multiplier": 0.5,
   "cooldown": 5,
   "cost": {
    "hp": 0,
    "mp": 21,
    "sp": 7
   },
   "falloff": 0,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": [
    {
     "kind": "control",
     "displacementFrom": "v",
     "sign": 1,
     "remaining": 1,
     "params": {
      "v": 1
     }
    }
   ],
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "2 格"
   ],
   [
    "弹幕",
    "等级 4 · 5 发"
   ],
   [
    "消耗",
    "MP 21 · SP 7"
   ],
   [
    "冷却",
    "5 帧"
   ],
   [
    "倍率",
    "×0.50"
   ],
   [
    "命中效果",
    "击退 1 格（1 帧）"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 8,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    8
   ],
   "cells": [
    7,
    8
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 510,
   "mvPx": 0
  }
 },
 {
  "id": "ex_snipe",
  "cn": "狙击",
  "en": "EX_SNIPE",
  "family": "straight",
  "familyCn": "平射",
  "art": "ex_snipe",
  "base": "skill_straight",
  "from": "ex",
  "plugin": {
   "id": "ex_snipe",
   "name": "狙击",
   "category": "平射·狙击",
   "desc": "弹幕等级 +1、射程 +3；暴击率 +30%、暴击倍率 +0.50"
  },
  "values": {
   "range": 8,
   "area": [
    0,
    0
   ],
   "bulletCount": 1,
   "bulletLevel": 2,
   "multiplier": 1,
   "cooldown": 3,
   "cost": {
    "hp": 0,
    "mp": 17,
    "sp": 5
   },
   "falloff": 0,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": {
    "critChance": 0.3,
    "critMul": 0.5
   },
   "hitEffects": null,
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "8 格"
   ],
   [
    "弹幕",
    "等级 2 · 1 发"
   ],
   [
    "消耗",
    "MP 17 · SP 5"
   ],
   [
    "冷却",
    "3 帧"
   ],
   [
    "倍率",
    "×1.00"
   ],
   [
    "命中效果",
    "暴击率 +30% / 暴击倍率 +0.50"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 14,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    14
   ],
   "cells": [
    7,
    8,
    9,
    10,
    11,
    12,
    13,
    14
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 870,
   "mvPx": 0
  }
 },
 {
  "id": "ex_fireball",
  "cn": "火球",
  "en": "EX_FIREBALL",
  "family": "vertical",
  "familyCn": "定点",
  "art": "ex_fireball",
  "base": "skill_vertical",
  "from": "ex",
  "plugin": {
   "id": "ex_fireball",
   "name": "火球",
   "category": "定点·火球",
   "desc": "范围改为 [-1,1]；命中后每 tick 造成 20% 攻击力伤害，持续 3 tick"
  },
  "values": {
   "range": 5,
   "area": [
    -1,
    1
   ],
   "bulletCount": 1,
   "bulletLevel": 1,
   "multiplier": 1,
   "cooldown": 6,
   "cost": {
    "hp": 0,
    "mp": 29,
    "sp": 10
   },
   "falloff": 0.2,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": [
    {
     "kind": "continuous",
     "stat": "hp",
     "multFrom": "v",
     "params": {
      "v": 0.2
     },
     "remaining": 3
    }
   ],
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "5 格"
   ],
   [
    "范围",
    "3 格"
   ],
   [
    "等级",
    "弹幕 1"
   ],
   [
    "消耗",
    "MP 29 · SP 10"
   ],
   [
    "冷却",
    "6 帧"
   ],
   [
    "倍率",
    "×1.00"
   ],
   [
    "衰减",
    "0.2"
   ],
   [
    "命中效果",
    "持续伤害 20% 攻击力 × 3 帧"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 8,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    8
   ],
   "cells": [
    7,
    8,
    9
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 510,
   "mvPx": 0
  }
 },
 {
  "id": "ex_rain",
  "cn": "箭雨",
  "en": "EX_RAIN",
  "family": "vertical",
  "familyCn": "定点",
  "art": "ex_rain",
  "base": "skill_vertical",
  "from": "ex",
  "plugin": {
   "id": "ex_rain",
   "name": "箭雨",
   "category": "定点·箭雨",
   "desc": "射程 +2、范围改为 [-2,2]、伤害降低、不再衰减"
  },
  "values": {
   "range": 7,
   "area": [
    -2,
    2
   ],
   "bulletCount": 1,
   "bulletLevel": 1,
   "multiplier": 0.5,
   "cooldown": 5,
   "cost": {
    "hp": 0,
    "mp": 25,
    "sp": 8
   },
   "falloff": 0,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": null,
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "7 格"
   ],
   [
    "范围",
    "5 格"
   ],
   [
    "等级",
    "弹幕 1"
   ],
   [
    "消耗",
    "MP 25 · SP 8"
   ],
   [
    "冷却",
    "5 帧"
   ],
   [
    "倍率",
    "×0.50"
   ],
   [
    "衰减",
    "无"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 8,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    8
   ],
   "cells": [
    6,
    7,
    8,
    9,
    10
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 510,
   "mvPx": 0
  }
 },
 {
  "id": "ex_vine",
  "cn": "藤蔓",
  "en": "EX_VINE",
  "family": "vertical",
  "familyCn": "定点",
  "art": "ex_vine",
  "base": "skill_vertical",
  "from": "ex",
  "plugin": {
   "id": "ex_vine",
   "name": "藤蔓",
   "category": "定点·藤蔓",
   "desc": "射程 −2；命中 2 tick 眩晕"
  },
  "values": {
   "range": 3,
   "area": [
    0,
    0
   ],
   "bulletCount": 1,
   "bulletLevel": 1,
   "multiplier": 1,
   "cooldown": 6,
   "cost": {
    "hp": 0,
    "mp": 27,
    "sp": 9
   },
   "falloff": 0.2,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": [
    {
     "kind": "control",
     "displacement": 0,
     "remaining": 2
    }
   ],
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "3 格"
   ],
   [
    "范围",
    "1 格"
   ],
   [
    "等级",
    "弹幕 1"
   ],
   [
    "消耗",
    "MP 27 · SP 9"
   ],
   [
    "冷却",
    "6 帧"
   ],
   [
    "倍率",
    "×1.00"
   ],
   [
    "衰减",
    "0.2"
   ],
   [
    "命中效果",
    "眩晕 2 帧"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 8,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    8
   ],
   "cells": [
    8
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 510,
   "mvPx": 0
  }
 },
 {
  "id": "ex_curse",
  "cn": "诅咒",
  "en": "EX_CURSE",
  "family": "vertical",
  "familyCn": "定点",
  "art": "ex_curse",
  "base": "skill_vertical",
  "from": "ex",
  "plugin": {
   "id": "ex_curse",
   "name": "诅咒",
   "category": "定点·诅咒",
   "desc": "范围改为 [-1,1]；命中 −4 防御 × 3 tick"
  },
  "values": {
   "range": 5,
   "area": [
    -1,
    1
   ],
   "bulletCount": 1,
   "bulletLevel": 1,
   "multiplier": 1,
   "cooldown": 5,
   "cost": {
    "hp": 0,
    "mp": 25,
    "sp": 8
   },
   "falloff": 0.2,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": [
    {
     "kind": "continuous",
     "stat": "def",
     "delta": -4,
     "remaining": 3
    }
   ],
   "castEffects": null
  },
  "meta": [
   [
    "射程",
    "5 格"
   ],
   [
    "范围",
    "3 格"
   ],
   [
    "等级",
    "弹幕 1"
   ],
   [
    "消耗",
    "MP 25 · SP 8"
   ],
   [
    "冷却",
    "5 帧"
   ],
   [
    "倍率",
    "×1.00"
   ],
   [
    "衰减",
    "0.2"
   ],
   [
    "命中效果",
    "目标防御 -4 × 3 帧"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 8,
   "land": 6,
   "dir": 1,
   "moved": false,
   "hitCells": [
    8
   ],
   "cells": [
    7,
    8,
    9
   ],
   "startX": 390,
   "landX": 390,
   "enemyX": 510,
   "mvPx": 0
  }
 },
 {
  "id": "ex_bash",
  "cn": "盾突",
  "en": "EX_BASH",
  "family": "displacement",
  "familyCn": "位移",
  "art": "ex_bash",
  "base": "skill_displace",
  "from": "ex",
  "plugin": {
   "id": "ex_bash",
   "name": "盾突",
   "category": "位移·盾突",
   "desc": "造成伤害；释放时自身 防御 +4 × 2 tick"
  },
  "values": {
   "area": [
    0,
    0
   ],
   "distance": 3,
   "bulletCount": 1,
   "bulletLevel": 1,
   "multiplier": 0.8,
   "cooldown": 5,
   "cost": {
    "hp": 0,
    "mp": 10,
    "sp": 30
   },
   "falloff": 0,
   "passThroughEnemy": false,
   "dealDamage": true,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": [
    {
     "kind": "control",
     "displacementFrom": "v",
     "sign": 1,
     "remaining": 1,
     "params": {
      "v": 1
     }
    }
   ],
   "castEffects": [
    {
     "kind": "continuous",
     "stat": "def",
     "delta": 4,
     "remaining": 2
    }
   ]
  },
  "meta": [
   [
    "位移",
    "3 格"
   ],
   [
    "穿人",
    "不可"
   ],
   [
    "消耗",
    "MP 10 · SP 30"
   ],
   [
    "冷却",
    "5 帧"
   ],
   [
    "倍率",
    "×0.80"
   ],
   [
    "命中效果",
    "击退 1 格（1 帧） / 自身防御 +4 × 2 帧"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 8,
   "land": 7,
   "dir": 1,
   "moved": true,
   "hitCells": [
    8
   ],
   "cells": [
    6,
    7
   ],
   "startX": 390,
   "landX": 450,
   "enemyX": 510,
   "mvPx": 60
  }
 },
 {
  "id": "ex_blink",
  "cn": "瞬移",
  "en": "EX_BLINK",
  "family": "displacement",
  "familyCn": "位移",
  "art": "ex_blink",
  "base": "skill_displace",
  "from": "ex",
  "plugin": {
   "id": "ex_blink",
   "name": "瞬移",
   "category": "位移·瞬移",
   "desc": "穿过敌人、全程闪避、距离改为 5"
  },
  "values": {
   "area": [
    0,
    0
   ],
   "distance": 5,
   "bulletCount": 1,
   "bulletLevel": 1,
   "multiplier": 0,
   "cooldown": 8,
   "cost": {
    "hp": 0,
    "mp": 11,
    "sp": 31
   },
   "falloff": 0,
   "passThroughEnemy": true,
   "dealDamage": false,
   "fullDodgeDuring": true,
   "moveDir": "forward",
   "specials": null,
   "hitEffects": null,
   "castEffects": null
  },
  "meta": [
   [
    "位移",
    "5 格"
   ],
   [
    "穿人",
    "可"
   ],
   [
    "消耗",
    "MP 11 · SP 31"
   ],
   [
    "冷却",
    "8 帧"
   ],
   [
    "倍率",
    "无（不造成伤害）"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 8,
   "land": 11,
   "dir": 1,
   "moved": true,
   "hitCells": [],
   "cells": [
    6,
    7,
    8,
    9,
    10,
    11
   ],
   "startX": 390,
   "landX": 690,
   "enemyX": 510,
   "mvPx": 300
  }
 },
 {
  "id": "ex_thrust",
  "cn": "突刺",
  "en": "EX_THRUST",
  "family": "displacement",
  "familyCn": "位移",
  "art": "ex_thrust",
  "base": "skill_displace",
  "from": "ex",
  "plugin": {
   "id": "ex_thrust",
   "name": "突刺",
   "category": "位移·突刺",
   "desc": "造成伤害；暴击率 +25%、暴击倍率 +0.50；距离 −1"
  },
  "values": {
   "area": [
    0,
    0
   ],
   "distance": 2,
   "bulletCount": 1,
   "bulletLevel": 1,
   "multiplier": 0.8,
   "cooldown": 5,
   "cost": {
    "hp": 0,
    "mp": 7,
    "sp": 19
   },
   "falloff": 0,
   "passThroughEnemy": true,
   "dealDamage": true,
   "fullDodgeDuring": false,
   "moveDir": "forward",
   "specials": {
    "critChance": 0.25,
    "critMul": 0.5
   },
   "hitEffects": null,
   "castEffects": null
  },
  "meta": [
   [
    "位移",
    "2 格"
   ],
   [
    "穿人",
    "可"
   ],
   [
    "消耗",
    "MP 7 · SP 19"
   ],
   [
    "冷却",
    "5 帧"
   ],
   [
    "倍率",
    "×0.80"
   ],
   [
    "命中效果",
    "暴击率 +25% / 暴击倍率 +0.50"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 8,
   "land": 8,
   "dir": 1,
   "moved": true,
   "hitCells": [
    8
   ],
   "cells": [
    6,
    7,
    8
   ],
   "startX": 390,
   "landX": 510,
   "enemyX": 510,
   "mvPx": 120
  }
 },
 {
  "id": "ex_retreat",
  "cn": "后撤",
  "en": "EX_RETREAT",
  "family": "displacement",
  "familyCn": "位移",
  "art": "ex_retreat",
  "base": "skill_displace",
  "from": "ex",
  "plugin": {
   "id": "ex_retreat",
   "name": "后撤",
   "category": "位移·后撤",
   "desc": "向背向位移 2 格；释放时自身 攻击 +4.5 × 2 tick"
  },
  "values": {
   "area": [
    0,
    0
   ],
   "distance": 2,
   "bulletCount": 1,
   "bulletLevel": 1,
   "multiplier": 0,
   "cooldown": 4,
   "cost": {
    "hp": 0,
    "mp": 4,
    "sp": 11
   },
   "falloff": 0,
   "passThroughEnemy": false,
   "dealDamage": false,
   "fullDodgeDuring": false,
   "moveDir": "backward",
   "specials": null,
   "hitEffects": null,
   "castEffects": [
    {
     "kind": "continuous",
     "stat": "atk",
     "delta": 4.5,
     "remaining": 2
    }
   ]
  },
  "meta": [
   [
    "位移",
    "2 格（背向）"
   ],
   [
    "穿人",
    "不可"
   ],
   [
    "消耗",
    "MP 4 · SP 11"
   ],
   [
    "冷却",
    "4 帧"
   ],
   [
    "倍率",
    "无（不造成伤害）"
   ],
   [
    "命中效果",
    "自身攻击 +4.5 × 2 帧"
   ]
  ],
  "scene": {
   "c1": 6,
   "enemy": 8,
   "land": 4,
   "dir": -1,
   "moved": true,
   "hitCells": [],
   "cells": [
    4,
    5,
    6
   ],
   "startX": 390,
   "landX": 270,
   "enemyX": 510,
   "mvPx": 120
  }
 }
];

/* =====================================================================
   hub-layout.js —— 主界面权威布局表
   ---------------------------------------------------------------------
   逐字节来自 F:\Game\debug-lite-frontend\hub-demo\layout.json（22 个元素）。
   +1：btn_wiki（百科 / CODEX 入口，本轮新增，layout.json 里没有，其余 22 条一字未改）。
   字段原样保留：id / kind / rect / hit / action / target / label / desc / press / z / pathPointsPx
     · rect  = 相对画布左上（px，画布 1280×720）
     · hit='path' → 绘制与点击都必须用 pathPointsPx 多边形（相对 rect 左上）
     · hit='alpha' → 点击区 = 实际绘制的像素形状；cut 是绘制时的切角（hub-demo 视觉：
       64px 方块按钮 cut=8，96px 高宽按钮 cut=12），alpha 判定按这个切角多边形算
     · label 里的 {roleName}{skill1Name}{tierName}{nickname} 是数据占位，由 hub.js 填
   ===================================================================== */
'use strict';

window.HUB_LAYOUT = {
  canvas: { w: 1280, h: 720 },
  screen: 'hub',
  elements: [
    { id: '用户头像', kind: 'button', action: 'goto-profile', hit: 'rect',
      rect: [36, 36, 64, 64], z: null, label: null, desc: null, target: null, press: null },

    { id: '段位图标', kind: 'deco', action: '', hit: 'rect',
      rect: [110, 76, 24, 24], z: 2, label: null, desc: null, target: null, press: null },

    { id: 'btn_warehouse', kind: 'button', action: 'warehouse-open', hit: 'alpha', cut: 8,
      rect: [36, 256, 64, 64], z: null, label: '仓库', target: 'modal_warehouse', press: 'tap',
      desc: null },

    { id: 'btn_ai', kind: 'button', action: 'goto-ai-editor', hit: 'alpha', cut: 12,
      rect: [36, 456, 256, 96], z: null, label: 'AI 编辑', target: 'ai_list', press: null,
      desc: null },

    { id: 'btn_settings', kind: 'button', action: 'goto-settings', hit: 'alpha', cut: 12,
      rect: [36, 588, 256, 96], z: null, label: '设置', target: null, press: null, desc: null },

    { id: 'btn_board', kind: 'button', action: 'goto-leaderboard', hit: 'alpha', cut: 8,
      rect: [1180, 256, 64, 64], z: null, label: '排行', target: null, press: null, desc: null },

    { id: 'btn_tournament', kind: 'button', action: 'goto-tournament', hit: 'alpha', cut: 12,
      rect: [990, 456, 256, 96], z: null, label: '锦标赛', target: null, press: null, desc: null },

    { id: 'btn_quick', kind: 'button', action: 'goto-quick', hit: 'alpha', cut: 12,
      rect: [990, 588, 256, 96], z: 2, label: '快速对战', target: null, press: null, desc: null },

    { id: 'crest_role', kind: 'button', action: 'config-open', hit: 'path',
      rect: [490, 128, 300, 306], z: null, label: '{roleName}', target: 'modal_role_slots', press: null,
      pathRaw: 'M50,0 L91.9,25 L91.9,75 L50,100 L8.1,75 L8.1,25 Z',
      pathPointsPx: [[150, 0], [275.7, 76.5], [275.7, 229.5], [150, 306], [24.3, 229.5], [24.3, 76.5]] },

    { id: 'skill_1', kind: 'button', action: 'config-open', hit: 'path',
      rect: [424, 362, 144, 144], z: null, label: '{skill1Name}', target: 'modal_skill1_slots', press: null,
      pathRaw: 'M43.5,3.8 L13.2,21.3 L93.3,67.5 L93.3,32.5 Z',
      pathPointsPx: [[62.6, 5.5], [19, 30.7], [134.4, 97.2], [134.4, 46.8]] },

    { id: 'skill_2', kind: 'button', action: 'config-open', hit: 'path',
      rect: [568, 362, 144, 144], z: null, label: '{skill2Name}', target: 'modal_skill2_slots', press: null,
      pathRaw: 'M50,65 L93.3,40 L93.3,75 L50,100 L6.7,75 L6.7,40 Z',
      pathPointsPx: [[72, 93.6], [134.4, 57.6], [134.4, 108], [72, 144], [9.6, 108], [9.6, 57.6]] },

    { id: 'skill_3', kind: 'button', action: 'config-open', hit: 'path',
      rect: [712, 364, 144, 144], z: null, label: '{skill3Name}', target: 'modal_skill3_slots', press: null,
      pathRaw: 'M56.5,3.8 L86.8,21.3 L6.7,67.5 L6.7,32.5 Z',
      pathPointsPx: [[81.4, 5.5], [125, 30.7], [9.6, 97.2], [9.6, 46.8]] },

    { id: 'slot_1', kind: 'button', action: 'config-select', hit: 'rect',
      rect: [520, 564, 48, 48], z: null, label: '1', target: null, press: 'state',
      desc: null },

    { id: 'slot_2', kind: 'button', action: 'config-select', hit: 'rect',
      rect: [616, 564, 48, 48], z: null, label: '2', target: null, press: 'state',
      desc: null },

    { id: 'slot_3', kind: 'button', action: 'config-select', hit: 'rect',
      rect: [712, 564, 48, 48], z: null, label: '3', target: null, press: 'state',
      desc: null },

    { id: '设为出战', key: 'battle', kind: 'button', action: 'config-activate', hit: 'rect',
      rect: [576, 648, 128, 36], z: null, label: '设为出战', target: null, press: 'state',
      desc: null },

    /* 对战历史：整块可点（第四批）——点它进 #/records，不再额外挂一个小按钮。
       画法与坐标不变（drawHistory 只看 key），只是从 deco 变成 button 才吃点击。 */
    { id: '对战历史', kind: 'button', action: 'goto-records', hit: 'rect',
      rect: [1052, 36, 192, 64], z: null, label: null, desc: null, target: null, press: 'tap' },

    /* 百科（CODEX）：第六批之后新增的**第三枚次入口**，位置按用户口径放在战绩表左边。
       64×64 + cut 8 = 与「仓库 / 排行」同一档（尺寸、描边、字号、hover 手感全部共用
       drawMini），不抢四个主行动按钮的注意力。点击 → 全屏浮层（ui/wiki.js）。 */
    { id: 'btn_wiki', kind: 'button', action: 'wiki-open', hit: 'alpha', cut: 8,
      rect: [974, 36, 64, 64], z: null, label: '百科', target: 'modal_wiki', press: 'tap',
      desc: null },

    { id: '段位名', kind: 'deco', action: '', hit: 'rect',
      rect: [144, 76, 64, 24], z: 2, label: '{tierName}', desc: null, target: null, press: null },

    { id: '用户名', kind: 'deco', action: '', hit: 'rect',
      rect: [110, 36, 128, 30], z: 2, label: '{nickname}', desc: null, target: null, press: null },

    { id: 'battle_badge_1', kind: 'deco', action: '', hit: 'rect',
      rect: [520, 542, 48, 18], z: 4, label: '出战', desc: null, target: null, press: null },

    { id: 'battle_badge_2', kind: 'deco', action: '', hit: 'rect',
      rect: [616, 542, 48, 18], z: 4, label: '出战', desc: null, target: null, press: null },

    { id: 'battle_badge_3', kind: 'deco', action: '', hit: 'rect',
      rect: [712, 542, 48, 18], z: 4, label: '出战', desc: null, target: null, press: null }
  ]
};

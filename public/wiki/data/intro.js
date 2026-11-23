/* =====================================================================
   百科「入门」大类（12 条）
   ---------------------------------------------------------------------
   写法口径（2026-11-22 重写）：说明文。第三人称陈述机制，不写第二人称与祈使句；
   小标题用名词短语；<div data-demo> 演示块位置与内容不动。
   配图：百科 img 目录下的 intro- 系列。
   ===================================================================== */
'use strict';

var WIKI_INTRO_ROOT = this;

(function (G) {
  var list = G.WIKI_SECTIONS || (G.WIKI_SECTIONS = []);

  list.push({
    id: "intro",
    title: "入门",
    en: "INTRO",
    entries: [
      {
        id: "what-is-this",
        title: "玩法",
        en: "WHAT IS IT",
        body:
          "<p>对局双方各持<b>一个角色、三个技能</b>与<b>一套「何时做什么」的规则</b>，在同一场地自动交战。胜负由开战前的配置决定，开战后双方<b>不再接受操作</b>。</p><img src=\"wiki/img/intro-01-arena.png\" alt=\"两个角色自动对打\">"
      },
      {
        id: "home-screen",
        title: "主界面",
        en: "HOME",
        body:
          "<p>主界面为首屏：左上角为段位与昵称，右上角为<b>百科</b>与最近战绩。正中为出战角色及其三个技能。</p><p>左侧两块为<b>写 AI</b> 与设置，右侧两块为<b>锦标赛</b>与<b>快速对战</b>。正下方三格为备选配置，高亮者为当前生效的一套。</p><img src=\"wiki/img/intro-02-hub.png\" alt=\"主界面导览\">"
      },
      {
        id: "how-a-round-works",
        title: "对局流程",
        en: "A ROUND",
        body:
          "<p>一局包含三步：点右下角<b>快速对战</b>，观看两个角色交战，读取结算屏。交战期间可查看血条、基地条、回合数，以及右侧 AI 正在执行的块。结束后给出胜负与积分增减，并可能掉落包。</p><img src=\"wiki/img/intro-03-flow.png\" alt=\"一局三步\">"
      },
      {
        id: "battle-screen",
        title: "战斗界面",
        en: "BATTLE UI",
        body:
          "<p>战斗屏<b>左侧为一方、右侧为另一方</b>。每人一条血条，其下依次为法力条与体力条，顶端中间为回合数。</p><p>两侧高竖条为<b>基地</b>，旁注当前百分比。右侧树状图展示 AI 的执行过程，<b>高亮的块</b>为该回合执行的动作。</p><img src=\"wiki/img/intro-04-battle.png\" alt=\"战斗画面标注\">"
      },
      {
        id: "how-to-win",
        title: "胜负判定",
        en: "HOW TO WIN",
        body:
          "<p>三种情形立即结束一局：<b>对方角色血条归零</b>、<b>对方基地条归零</b>。后半场双方一起掉血时，先归零的一方落败。双方在同一回合归零为<b>平局</b>。</p><img src=\"wiki/img/intro-05-endings.png\" alt=\"三种结局\">"
      },
      {
        id: "loadout",
        title: "出战配置",
        en: "LOADOUT",
        body:
          "<p>一套配置由<b>一个角色、三个技能</b>及插槽中的<b>插件</b>组成。角色给出五维基准，技能决定可执行的动作，插件在基准上加减。配置页保留三套配置，可随时切换。</p><img src=\"wiki/img/intro-06-loadout.png\" alt=\"配置页\">"
      },
      {
        id: "ai-basics",
        title: "战术程序",
        en: "AI",
        body:
          "<p>AI 是一段<b>「何时做什么」</b>的规则。它由积木拼成循环、条件与动作，自上而下执行。</p><div data-demo=\"ai-node\" data-id=\"loop\" data-title=\"循环：一直重复里面的事\"></div><div data-demo=\"ai-node\" data-id=\"if\" data-title=\"如果 / 否则：条件成立走一边\"></div><img src=\"wiki/img/intro-07-ai.png\" alt=\"一份真能跑的 AI\">"
      },
      {
        id: "warehouse-plugins",
        title: "仓库与插件",
        en: "WAREHOUSE",
        body:
          "<p>物品存放在<b>仓库</b>，按角色、技能、两种插件、包、AI 节点分为<b>六个分区</b>。包中开出的物品先入仓库。插件装入某件物品的插槽后才生效。</p><img src=\"wiki/img/intro-08-warehouse.png\" alt=\"仓库\"><div data-demo=\"item\" data-id=\"ex_pierce\"></div>"
      },
      {
        id: "rank-tier",
        title: "锦标赛与段位",
        en: "RANK",
        body:
          "<p>积分用于配对：分数越高对手越强，与段位无关。升段需在锦标赛一轮打满 10 场并胜 7 场以上。段位决定可得内容，绿段位仅有绿档角色、插件与积木。</p><img src=\"wiki/img/intro-09-rank.png\" alt=\"锦标赛与排行榜\">"
      },
      {
        id: "why-lose",
        title: "低伤害与失利",
        en: "WHY LOSE",
        body:
          "<p>落败的来源通常有三处。三者彼此独立，可依次核对。</p><ul><li><b>攻击偏低</b>：对方血条下降缓慢，攻击一项的数值不足。</li><li><b>血量偏低</b>：前半场无碍，后半场先归零。</li><li><b>AI 逻辑有误</b>：技能不成立或角色原地不动，条件与动作的匹配存在缺口。</li></ul><img src=\"wiki/img/intro-10-tune.png\" alt=\"三个常见原因\">"
      },
      {
        id: "glossary",
        title: "术语",
        en: "CHEAT SHEET",
        body:
          "<p>界面中反复出现的缩写与术语如下。细节各见对应词条。</p><table class=\"wg-tbl\"><tr><th>写法</th><th>含义</th></tr><tr><td>HP</td><td>生命值。归零判负。</td></tr><tr><td>MP</td><td>法力。施放技能消耗，每帧回复。</td></tr><tr><td>SP</td><td>体力。施放技能消耗，每帧回复。</td></tr><tr><td>ATK</td><td>攻击力。伤害基准。</td></tr><tr><td>DEF</td><td>防御力。决定减伤比例。</td></tr><tr><td>弹幕等级</td><td>技能强度档位，<b>数字越小越强</b>。</td></tr><tr><td>定点</td><td>固定落在指定位置，不随角色移动。</td></tr><tr><td>背刺</td><td>从背后命中，伤害更高。</td></tr><tr><td>暴击</td><td>按概率出现的高倍率一击。</td></tr></table><div data-demo=\"sandbox\" data-title=\"五项数值长什么样\"></div>"
      },
      {
        id: "next-steps",
        title: "索引",
        en: "NEXT",
        body:
          "<p>入门部分至此结束，可开局、可读战斗屏、可改配置与 AI。属性计算、弹幕碰撞、技能装配、插件种类与段位规则各有独立词条。左侧目录默认收起，点大类标题展开后选取词条。</p><img src=\"wiki/img/intro-11-nav.png\" alt=\"百科目录\">"
      }
    ]
  });
})(WIKI_INTRO_ROOT);

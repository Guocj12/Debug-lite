#!/usr/bin/env node
/**
 * 百科数值一致性校验：把百科里出现的数值断言，逐条与 server/data 的真实数据比对。
 * 数据表一改，这里就会报出百科里过期的行号。
 *
 * 用法: node tools/wiki-check.mjs [--wiki PATH]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const D = path.join(ROOT, 'server', 'data');
const wikiArg = process.argv.indexOf('--wiki');
const WIKI = wikiArg > 0 ? process.argv[wikiArg + 1] : 'F:/Game/dny/docs/wiki/00-OUTLINE.md';

const roles = JSON.parse(fs.readFileSync(path.join(D, 'role-templates.json'), 'utf8')).roleTemplates;
const skills = JSON.parse(fs.readFileSync(path.join(D, 'skill-templates.json'), 'utf8')).skillTemplates;
const cfg = JSON.parse(fs.readFileSync(path.join(D, 'battle-config.json'), 'utf8'));
const doc = fs.readFileSync(WIKI, 'utf8');

const bal = roles.find((r) => r.id === 'role_bal');
const byId = Object.fromEntries(skills.map((s) => [s.id, s]));
/* 撞基地按「被撞基地」的段位血防结算：默认绿段（basesByTier.common） */
const greenBase = (cfg.basesByTier && cfg.basesByTier.common) || cfg.bases.p1;
const baseDef = greenBase.def;

const checks = [];
const add = (name, expect, pattern) => {
  const m = doc.match(pattern);
  checks.push({ name, expect: String(expect), got: m ? m[1] : '(未找到)' });
};

add('role_bal.hp', bal.baseStats.hp, /`role_bal` 的 hp=(\d+)/);
add('role_bal.regen.mp', bal.regen.mp, /`role_bal` mp=\d+、regen\.mp=(\d+)/);
add('critBonus', cfg.critBonus, /critM = 1 \+ critBonus\(([\d.]+)\)/);
add('技能冷却（近战）', byId.skill_melee.cooldown, /技能冷却：近战 (\d+)、平射/);
add('技能冷却（平射）', byId.skill_straight.cooldown, /技能冷却：近战 \d+、平射 (\d+)、/);
add('技能消耗（近战）', `mp${byId.skill_melee.baseCost.mp}/sp${byId.skill_melee.baseCost.sp}`, /技能消耗：近战 (mp\d+\/sp\d+)、/);
add('撞基地 atk', `${bal.baseStats.atk} → ${Math.max(1, Math.floor(bal.baseStats.atk * cfg.baseHitMul * (1 - baseDef / (baseDef + cfg.defK))))} 点`, /撞基地 atk(\d+) → \d+ 点/);
const straightMult = byId.skill_straight.baseMultiplier;
add('平射对 def15 伤害', Math.floor(bal.baseStats.atk * straightMult * (cfg.defK / (cfg.defK + 15))),
  new RegExp('atk13、倍率' + straightMult.toFixed(1).replace('.', '\\.') + '、def15[^\\n]*→ \\*\\*(\\d+) 点\\*\\*'));
add('defK', cfg.defK, /`defK=(\d+)`/);

let bad = 0;
for (const c of checks) {
  const ok = c.expect === c.got || (c.got !== '(未找到)' && c.expect.includes(c.got));
  if (!ok) bad++;
  console.log(`${ok ? '✅' : '❌'} ${c.name.padEnd(22)} 数据表 ${c.expect.padEnd(18)} 百科 ${c.got}`);
}
console.log(bad === 0 ? '\n全部一致' : `\n${bad} 处不一致`);
process.exitCode = bad === 0 ? 0 : 1;

import { CONFIG } from './config.js';

// Loadout catalogue shown before a match. The rules themselves live in sim.js.
export const SKILLS = {
  magnet: {
    id: 'magnet', kind: 'active', name: '双磁极', cost: CONFIG.magnet.cost, cooldown: CONFIG.magnet.cooldown,
    desc: '依次投出两颗磁极，再按一次让它们相撞爆炸。第二颗落位后蓄力越久威力越大。',
  },
  swap: {
    id: 'swap', kind: 'active', name: '目视换位', cost: CONFIG.swap.cost, cooldown: CONFIG.swap.cooldown,
    desc: '与看得见的箱子或角色交换位置。对敌人有短暂标记，断开视线可取消。',
  },
  bolt: {
    id: 'bolt', kind: 'active', name: '远程魔弹', cost: CONFIG.bolt.cost, cooldown: CONFIG.bolt.cooldown,
    desc: '直线飞行的魔弹，可打断治疗、拆墙和击碎磁极。',
  },
  siphon: {
    id: 'siphon', kind: 'active', name: '近身吸蓝', cost: CONFIG.siphon.cost, cooldown: CONFIG.siphon.cooldown,
    desc: '按住抽取近身敌人的法力，自己获得一半。格挡挡不住，挨打会被打断。',
  },
  eco: { id: 'eco', kind: 'passive', name: '节能回流', desc: '技能与治疗耗蓝 ×0.9，自然回蓝 ×1.1。' },
  regen: { id: 'regen', kind: 'passive', name: '脱战再生', desc: '6 秒未交战后每秒回复 3 点生命。' },
  parry: { id: 'parry', kind: 'passive', name: '精准格挡', desc: '举盾后 0.15 秒内挡下的一击只消耗一半平衡。' },
};

export const ACTIVE_COUNT = 2;

export function skillsOfKind(kind) {
  return Object.values(SKILLS).filter((s) => s.kind === kind);
}

const isKind = (id, kind) => typeof id === 'string' && Object.hasOwn(SKILLS, id) && SKILLS[id].kind === kind;

// Returns a normalized loadout { actives: [id, id], passive: id } or null when invalid.
export function validateLoadout(loadout) {
  if (!loadout || !Array.isArray(loadout.actives)) return null;
  const actives = loadout.actives;
  if (actives.length !== ACTIVE_COUNT || new Set(actives).size !== actives.length) return null;
  if (!actives.every((id) => isKind(id, 'active')) || !isKind(loadout.passive, 'passive')) return null;
  return { actives: [...actives], passive: loadout.passive };
}

// Fixed computer loadouts so repeated playtests face the same opponent.
export const BOT_LOADOUTS = [
  { actives: ['bolt', 'magnet'], passive: 'regen' },
  { actives: ['bolt', 'siphon'], passive: 'parry' },
  { actives: ['magnet', 'swap'], passive: 'eco' },
  { actives: ['bolt', 'swap'], passive: 'regen' },
];

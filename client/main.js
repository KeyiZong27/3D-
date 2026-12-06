import { CONFIG, magnetPower } from '/shared/config.js';
import { TEAM_COLORS, TEAM_NAMES } from '/shared/characters.js';
import { SKILLS, skillsOfKind, validateLoadout, ACTIVE_COUNT } from '/shared/skills.js';
import { STAGE_LIST } from '/shared/stages.js';
import { Renderer } from './render.js';
import { Input } from './input.js';
import { unlockAudio } from './sound.js';
import { fractureReady } from './fracture.js';

const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const cssColor = (hex) => `#${hex.toString(16).padStart(6, '0')}`;
const SKILL_KEYS = ['Q', 'E'];
const MODES = [['1v1', '1 对 1'], ['2v2', '2 对 2']];
const INPUT_KEEPALIVE_MS = 100;

const canvas = $('view');
const renderer = new Renderer(canvas);
const input = new Input(canvas);

const saved = JSON.parse(localStorage.getItem('arena.prefs') ?? '{}');
const known = (id, kind) => typeof id === 'string' && Object.hasOwn(SKILLS, id) && SKILLS[id].kind === kind;
const loadout = {
  actives: Array.isArray(saved.actives) ? saved.actives.filter((id) => known(id, 'active')).slice(0, ACTIVE_COUNT) : [],
  passive: known(saved.passive, 'passive') ? saved.passive : null,
};
let lobby = null;
let socket = null;
let match = null;
let lastSent = '';
let lastSentAt = 0;

function send(msg) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}

function savePrefs() {
  localStorage.setItem('arena.prefs', JSON.stringify({ name: $('name').value, ...loadout }));
}

const mySlot = () => lobby?.you.slot ?? -1;
const me = () => lobby?.players[mySlot()] ?? null;
const loadoutText = (l) => (l ? [...l.actives, l.passive].map((id) => SKILLS[id].name).join(' / ') : '尚未选好技能');

function sendLoadout() {
  savePrefs();
  send({ t: 'loadout', loadout });
  renderLobby();
}

function chip(title, desc, selected, disabled, onClick) {
  const button = el('button', selected ? 'chip on' : 'chip', title);
  if (desc) button.append(el('span', '', desc));
  button.disabled = disabled;
  button.addEventListener('click', onClick);
  return button;
}

// ---- lobby ------------------------------------------------------------------------------------

function renderLobby() {
  if (!lobby) return;
  const slot = mySlot();
  const mine = me();
  const open = lobby.phase === 'lobby';
  const locked = !open || Boolean(mine?.ready);
  const hostLocked = locked || !lobby.you.host;

  $('slots').replaceChildren(...lobby.players.map((p) => {
    const card = el('div', p.slot === slot ? 'slot me' : 'slot');
    card.style.setProperty('--c', cssColor(TEAM_COLORS[p.team]));
    card.append(el('div', 'title', `${TEAM_NAMES[p.team]}${p.bot ? ' · 电脑' : ''}`));
    card.append(el('div', 'name', p.name));
    card.append(el('div', p.ready ? 'state ready' : 'state', p.bot ? '固定配置' : p.ready ? '已准备' : '未准备'));
    card.append(el('div', 'loadout', loadoutText(p.loadout)));
    return card;
  }));

  const watchers = lobby.spectators ? `，${lobby.spectators} 人观战` : '';
  $('role').textContent = !open ? `对局进行中${watchers}`
    : slot < 0 ? '座位已满，你正在观战，有空位时会自动入座'
      : `你在${TEAM_NAMES[mine.team]}${lobby.you.host ? '（房主，可选模式和场地）' : ''}${watchers}`;

  $('mode-note').textContent = lobby.you.host ? '' : '由房主选择';
  $('modes').replaceChildren(...MODES.map(([id, name]) => chip(name, '', id === lobby.mode, hostLocked, () => send({ t: 'mode', mode: id }))));
  $('stages').replaceChildren(...STAGE_LIST.map((s) => chip(s.name, '', s.id === lobby.stage, hostLocked, () => send({ t: 'stage', id: s.id }))));

  $('actives').replaceChildren(...skillsOfKind('active').map((s) => {
    const index = loadout.actives.indexOf(s.id);
    const full = index < 0 && loadout.actives.length >= ACTIVE_COUNT;
    const title = index < 0 ? s.name : `${SKILL_KEYS[index]} · ${s.name}`;
    return chip(title, `${s.desc}（耗蓝 ${s.cost}，冷却 ${s.cooldown}s）`, index >= 0, locked || full, () => {
      loadout.actives = index >= 0 ? loadout.actives.filter((id) => id !== s.id) : [...loadout.actives, s.id];
      sendLoadout();
    });
  }));
  $('passives').replaceChildren(...skillsOfKind('passive').map((s) => chip(s.name, s.desc, loadout.passive === s.id, locked, () => {
    loadout.passive = s.id;
    sendLoadout();
  })));

  const ready = $('ready');
  const valid = validateLoadout(loadout) !== null;
  ready.disabled = slot < 0 || !open || !valid;
  ready.className = mine?.ready ? 'on' : '';
  ready.textContent = slot < 0 ? '观战中' : !valid ? '请选 2 个主动和 1 个被动' : mine?.ready ? '已准备（点击取消）' : '准备';
}

// ---- match HUD --------------------------------------------------------------------------------

const ICONS = {
  magnet: '<circle cx="6.5" cy="12" r="3.5"/><path d="M17 7.5l4.5 4.5-4.5 4.5-4.5-4.5z"/><path d="M10 12h2.5"/>',
  swap: '<path d="M4 8h14l-3.5-3.5M20 16H6l3.5 3.5"/>',
  bolt: '<path d="M13 2L5 14h6l-1 8 8-12h-6z"/>',
  siphon: '<path d="M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11z"/><path d="M9 14a3 3 0 0 0 3 3"/>',
  heal: '<path d="M12 5v14M5 12h14"/>',
  eco: '<path d="M5 13a7 7 0 0 1 12-5M19 4v5h-5M19 11a7 7 0 0 1-12 5M5 20v-5h5"/>',
  regen: '<path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/>',
  parry: '<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/>',
  dash: '<path d="M4 6l6 6-6 6M12 6l6 6-6 6"/>',
};
// How long an enemy's status stays visible after your last hit on them.
const REVEAL_MS = 4000;
let revealUntil = [];
let plates = [];
let lastPlayers = [];

function ability(icon, key, cost, label, extraClass = '') {
  const wrap = el('div', 'slot-wrap');
  const tile = el('div', `ability ${extraClass}`);
  tile.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[icon]}</svg>`;
  tile.append(el('div', 'charge'));
  if (key) tile.append(el('span', 'key', key));
  if (cost !== null) tile.append(el('span', 'cost', cost));
  const cd = el('div', 'cd');
  cd.hidden = true;
  tile.append(cd);
  wrap.append(el('div', 'note'), tile, el('div', 'label', label));
  return wrap;
}

function buildHud(state) {
  const slot = mySlot();
  const myTeam = state.players[slot]?.team;
  revealUntil = state.players.map(() => 0);
  lastPlayers = state.players;
  plates = state.players.map((p, i) => {
    if (i === slot) return null;
    const plate = el('div', `plate ${p.team === myTeam ? 'ally' : 'enemy'}`);
    const who = el('div', 'who', state.names[i]);
    who.append(el('i'));
    plate.append(who);
    for (const kind of ['hp', 'mp', 'bal']) {
      const track = el('div', kind === 'hp' ? 'track' : 'track thin');
      track.append(el('div', `fill ${kind}`));
      plate.append(track);
    }
    plate.hidden = true;
    return plate;
  });
  $('plates').replaceChildren(...plates.filter(Boolean));

  const cards = state.players.map((p, i) => {
    const card = el('div', 'card', `${state.names[i]}${i === slot ? '（你）' : ''}`);
    card.style.setProperty('--c', cssColor(TEAM_COLORS[p.team]));
    for (const id of [...p.loadout.actives, p.loadout.passive]) card.append(el('div', '', SKILLS[id].name));
    return card;
  });
  $('hud-loadouts').replaceChildren(...cards, el('div', 'keys', 'WASD 移动 · Shift 奔跑 · 双击 Shift 冲刺 · 鼠标瞄准 · 左键近战 · 右键格挡 · 空格跳 · Q / E 技能 · 按住 R 治疗'));

  $('hud-bar').hidden = slot < 0;
  $('crosshair').hidden = slot < 0;
  if (slot < 0) return;
  const mine = state.players[slot].loadout;
  const factor = mine.passive === 'eco' ? CONFIG.passives.eco.costFactor : 1;
  const shown = (cost) => String(Math.round(cost * factor * 10) / 10);
  $('abilities').replaceChildren(
    ability(mine.passive, '', null, SKILLS[mine.passive].name, 'passive'),
    ...mine.actives.map((id, i) => ability(id, SKILL_KEYS[i], shown(SKILLS[id].cost), SKILLS[id].name)),
    ability('heal', 'R', `${shown(CONFIG.heal.mpPerSec)}/s`, '治疗', 'heal'),
    ability('dash', '⇧⇧', null, '冲刺', 'dash'),
  );
}

function setVital(id, value, max) {
  $(id).style.width = `${(value / max) * 100}%`;
  $(`${id}-n`).textContent = `${Math.round(value)} / ${max}`;
}

function statusLine(p, slot, players) {
  if (players.some((o) => o.mark === slot)) return '被换位标记！断开视线可取消';
  if (players.some((o) => o.siphon?.target === slot)) return '正在被吸蓝！走开或出拳打断';
  if (p.broken) return '破防：平衡恢复前无法格挡';
  if (p.st === 'heal') return p.healing ? '治疗中' : '治疗起手…';
  if (p.st === 'siphon') return p.siphon.active ? '吸蓝中' : '吸蓝起手…';
  if (p.mark >= 0) return '换位标记中…';
  return '';
}

function updateHud(snap) {
  const slot = mySlot();
  const now = performance.now();
  lastPlayers = snap.players;
  // Landing a hit (blocked or not) or an active siphon reveals that enemy's status for a while.
  for (const e of snap.events) {
    if ((e.type === 'hit' || e.type === 'block') && e.by === slot) revealUntil[e.slot] = now + REVEAL_MS;
  }
  const p = snap.players[slot];
  if (p?.siphon?.active) revealUntil[p.siphon.target] = now + REVEAL_MS;
  snap.players.forEach((o, i) => {
    const plate = plates[i];
    if (!plate) return;
    plate.querySelector('.hp').style.width = `${o.hp}%`;
    plate.querySelector('.mp').style.width = `${o.mp}%`;
    plate.querySelector('.bal').style.width = `${o.bal}%`;
    plate.querySelector('i').textContent = Math.ceil(o.hp);
  });

  $('hud-time').textContent = snap.time;
  $('hud-banner').textContent = snap.countdown > 0 ? snap.countdown : snap.tick < 240 ? '开始！' : '';
  $('hud-loadouts').hidden = snap.countdown === 0;
  if (!p) return;

  setVital('me-hp', p.hp, CONFIG.hp);
  setVital('me-mp', p.mp, CONFIG.mp);
  setVital('me-bal', p.bal, CONFIG.balance);
  $('me-bal').parentElement.classList.toggle('broken', p.broken);
  $('hud-status').textContent = statusLine(p, slot, snap.players);
  $('crosshair').className = p.aim ? (p.aim.ok ? 'ok' : 'bad') : '';

  const factor = match.loadout.passive === 'eco' ? CONFIG.passives.eco.costFactor : 1;
  const wraps = $('abilities').querySelectorAll('.slot-wrap');
  match.loadout.actives.forEach((id, i) => {
    const wrap = wraps[i + 1];
    const tile = wrap.querySelector('.ability');
    const cd = tile.querySelector('.cd');
    cd.hidden = p.cd[i] <= 0;
    cd.textContent = p.cd[i] >= 1 ? Math.ceil(p.cd[i]) : (Math.ceil(p.cd[i] * 10) / 10).toFixed(1);
    let cost = SKILLS[id].cost * factor;
    let note = '';
    let live = false;
    let fill = 0;
    if (id === 'magnet') {
      const { count, charge, flying } = p.mag;
      const armed = count === 2 && !flying;
      if (count === 2) cost = 0;
      live = armed;
      fill = armed ? Math.min(1, charge / 10) : 0;
      note = flying ? '汇合中' : armed ? `${charge.toFixed(1)}s · 伤害 ${Math.round(magnetPower(charge).damage)}` : count === 1 ? '再投一颗' : '';
      tile.querySelector('.cost').textContent = armed ? '引爆' : String(Math.round(SKILLS[id].cost * factor * 10) / 10);
    } else if (id === 'siphon') {
      live = Boolean(p.siphon);
    } else if (id === 'swap') {
      live = p.mark >= 0;
    }
    wrap.querySelector('.note').textContent = note;
    tile.querySelector('.charge').style.height = `${fill * 100}%`;
    tile.classList.toggle('live', live);
    tile.classList.toggle('short', p.mp < cost);
  });
  const dash = wraps[wraps.length - 1].querySelector('.cd');
  dash.hidden = p.dashCd <= 0;
  dash.textContent = (Math.ceil(p.dashCd * 10) / 10).toFixed(1);
  const heal = wraps[wraps.length - 2].querySelector('.ability');
  heal.classList.toggle('live', p.st === 'heal');
  heal.classList.toggle('short', p.mp <= 0 || p.hp >= CONFIG.hp);
}

// Keeps each visible plate glued above its fighter's head.
function placePlates(now) {
  const slot = mySlot();
  plates.forEach((plate, i) => {
    if (!plate) return;
    const p = lastPlayers[i];
    const ally = plate.classList.contains('ally');
    const remaining = slot < 0 || ally ? REVEAL_MS : revealUntil[i] - now;
    const point = remaining > 0 && p.hp > 0 ? renderer.screenPoint(i) : null;
    plate.hidden = !point?.front;
    if (plate.hidden) return;
    plate.style.left = `${point.x}px`;
    plate.style.top = `${point.y}px`;
    plate.style.opacity = Math.min(1, remaining / 500);
  });
}

function showMatch(visible) {
  $('hud').hidden = !visible;
  $('lobby').hidden = visible;
  if (visible) document.activeElement?.blur();
  else input.disable();
}

function onMessage(msg) {
  switch (msg.t) {
    case 'lobby':
      lobby = msg;
      if (msg.phase === 'lobby' && match) {
        match = null;
        showMatch(false);
      }
      renderLobby();
      break;
    case 'start': {
      const slot = mySlot();
      match = { loadout: msg.players[slot]?.loadout ?? null };
      renderer.loadStage(msg, slot);
      showMatch(true);
      buildHud(msg);
      $('hud-result').hidden = true;
      $('hud-banner').textContent = '';
      $('hud-status').textContent = '';
      if (slot >= 0) input.enable(msg.players[slot].yaw);
      lastSent = '';
      break;
    }
    case 'snap':
      if (!match) break;
      renderer.applySnapshot(msg);
      updateHud(msg);
      break;
    case 'end': {
      if (!match) break;
      const slot = mySlot();
      const team = lobby.players[slot]?.team;
      const text = msg.winner < 0 ? '平局' : slot < 0 ? `${TEAM_NAMES[msg.winner]}获胜` : msg.winner === team ? '胜利' : '失败';
      $('result-text').textContent = (msg.reason === 'time' ? '时间到 · ' : '') + text;
      $('hud-result').hidden = false;
      $('hud-result').querySelector('.buttons').hidden = slot < 0;
      $('hud-status').textContent = '';
      input.disable();
      break;
    }
  }
}

function connect() {
  socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  socket.addEventListener('open', () => {
    $('conn').textContent = '已连接';
    const name = $('name').value.trim();
    if (name) send({ t: 'name', name });
    if (validateLoadout(loadout)) send({ t: 'loadout', loadout });
  });
  socket.addEventListener('message', (e) => onMessage(JSON.parse(e.data)));
  socket.addEventListener('close', () => {
    $('conn').textContent = '连接断开，正在重连…';
    lobby = null;
    match = null;
    showMatch(false);
    setTimeout(connect, 1500);
  });
}

function pumpInput(now, dt) {
  if (!match || !input.enabled) return;
  const sample = input.sample(dt);
  renderer.setView(sample.yaw, sample.pitch);
  const encoded = `${sample.f},${sample.s},${sample.yaw},${sample.pitch},${sample.btn}`;
  if (encoded === lastSent && now - lastSentAt < INPUT_KEEPALIVE_MS) return;
  lastSent = encoded;
  lastSentAt = now;
  send({ t: 'input', ...sample });
}

$('name').value = saved.name ?? '';
$('name').addEventListener('change', () => {
  savePrefs();
  send({ t: 'name', name: $('name').value });
});
$('ready').addEventListener('click', () => {
  unlockAudio();
  send({ t: 'ready', ready: !me()?.ready });
});
$('again').addEventListener('click', () => send({ t: 'again' }));
$('reselect').addEventListener('click', () => send({ t: 'lobby' }));
canvas.addEventListener('mousedown', unlockAudio);
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyH' && match) renderer.toggleDebug();
});

fetch('/info').then((r) => r.json()).then(({ addresses, port }) => {
  const hint = $('lan-hint');
  if (!addresses.length) return;
  hint.append('局域网里的其他人用浏览器打开：');
  addresses.forEach((ip, i) => hint.append(i ? ' 或 ' : '', el('code', '', `http://${ip}:${port}`)));
}).catch(() => {});

fractureReady.then((loaded) => {
  $('fracture-status').textContent = loaded ? '增强破坏组件：已加载' : '增强破坏组件：未加载（主机运行 npm install 后重启），使用基础破坏效果';
});

let previous = performance.now();
function loop(now) {
  const dt = Math.min((now - previous) / 1000, 0.1);
  previous = now;
  pumpInput(now, dt);
  $('hud-lock').hidden = !input.enabled || document.pointerLockElement === canvas;
  renderer.frame(dt, now / 1000);
  if (match) placePlates(now);
  requestAnimationFrame(loop);
}

connect();
requestAnimationFrame(loop);

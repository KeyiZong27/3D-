import { CONFIG, magnetPower } from '/shared/config.js';
import { TEAM_COLORS, SKINS, DEFAULT_SKIN, isSkin } from '/shared/characters.js';
import { SKILLS, skillsOfKind, validateLoadout, ACTIVE_COUNT } from '/shared/skills.js';
import { STAGE_IDS } from '/shared/stages.js';
import { Renderer } from './render.js';
import { Input, ACTIONS, RESERVED } from './input.js';
import { unlockAudio, setVolume } from './sound.js';
import { fractureReady } from './fracture.js';
import { t, hasText, setLanguage, getLanguage, isLanguage, LANGUAGES, DEFAULT_LANGUAGE } from './i18n.js';

const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const cssColor = (hex) => `#${hex.toString(16).padStart(6, '0')}`;
const MODES = ['1v1', '2v2'];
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
let skin = isSkin(saved.skin) ? saved.skin : DEFAULT_SKIN;
const setting = (value, lo, hi, fallback) => (Number.isFinite(value) && value >= lo && value <= hi ? value : fallback);
input.sensitivity = setting(saved.sensitivity, 0.3, 3, 1);
input.setBindings(saved.bindings);
let volume = setting(saved.volume, 0, 1, 1);
setVolume(volume);
let lobby = null;
let rooms = [];
let socket = null;
let match = null;
let lastSent = '';
let lastSentAt = 0;

function send(msg) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}

function savePrefs() {
  localStorage.setItem('arena.prefs', JSON.stringify({
    name: $('name').value, ...loadout, skin, sensitivity: input.sensitivity, volume, bindings: input.bindings, language: getLanguage(),
  }));
}

// ---- names and keys -----------------------------------------------------------------------------

const skillName = (id) => t(`skill.${id}.name`);
// A seat without a chosen name is called by its number, in the viewer's language.
const seatName = (p) => (p.bot ? t('name.bot', { n: p.number }) : p.name || t('name.player', { n: p.number }));

function keyLabel(code) {
  if (!code) return t('key.none');
  if (hasText(`key.${code}`)) return t(`key.${code}`);
  return code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
}
const bound = (action) => keyLabel(input.bindings[action]);

function keysLine() {
  const moves = ['forward', 'left', 'back', 'right'].map(bound);
  const labels = Object.fromEntries(ACTIONS.map((action) => [action, bound(action)]));
  // "WASD" reads fine run together; longer key names need separating.
  return t('keys.line', { ...labels, move: moves.join(moves.every((label) => label.length === 1) ? '' : ' ') });
}

// ---- screens ------------------------------------------------------------------------------------

const SCREENS = ['menu', 'settings', 'play', 'lobby', 'hud'];

function show(screen) {
  for (const id of SCREENS) $(id).hidden = id !== screen;
  if (screen === 'hud') document.activeElement?.blur();
  else input.disable();
  if (screen === 'play') $('play-error').textContent = '';
}

const online = () => socket?.readyState === WebSocket.OPEN;
let connection = 'connecting';

function renderConnection() {
  $('conn').textContent = t(`conn.${connection}`);
}

function renderRooms() {
  $('create-room').disabled = !online();
  $('join-room').disabled = !online();
  if (!rooms.length) {
    $('rooms').replaceChildren(el('p', 'rooms-empty', t(online() ? 'play.none' : 'play.connecting')));
    return;
  }
  $('rooms').replaceChildren(...rooms.map((room) => {
    const row = el('div', 'room');
    const host = room.host || t('name.player', { n: room.hostNumber });
    const about = t('play.room', { host, mode: t(`mode.${room.mode}`), people: room.people, phase: t(`phase.${room.phase}`) });
    row.append(el('b', '', room.code), el('span', '', about));
    const join = el('button', '', t(room.phase === 'lobby' && room.people < room.seats ? 'play.joinButton' : 'play.watch'));
    join.addEventListener('click', () => send({ t: 'join', code: room.code }));
    row.append(join);
    return row;
  }));
}

const mySlot = () => lobby?.you.slot ?? -1;
const me = () => lobby?.players[mySlot()] ?? null;
const loadoutText = (l) => (l ? [...l.actives, l.passive].map(skillName).join(' / ') : t('room.noLoadout'));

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
  $('room-code').textContent = lobby.room;

  $('slots').replaceChildren(...lobby.players.map((p) => {
    const card = el('div', p.slot === slot ? 'slot me' : 'slot');
    card.style.setProperty('--c', cssColor(TEAM_COLORS[p.team]));
    card.append(el('div', 'title', `${t(`team.${p.team}`)}${p.bot ? t('room.cpu') : ''}`));
    card.append(el('div', 'name', seatName(p)));
    card.append(el('div', p.ready ? 'state ready' : 'state', t(p.bot ? 'room.fixed' : p.ready ? 'room.isReady' : 'room.notReady')));
    card.append(el('div', 'loadout', `${t(`skin.${p.skin}`)} · ${loadoutText(p.loadout)}`));
    return card;
  }));

  const watchers = lobby.spectators ? t('room.watchers', { n: lobby.spectators }) : '';
  $('role').textContent = !open ? `${t('room.inMatch')}${watchers}`
    : slot < 0 ? t('room.full')
      : `${t('room.youAre', { team: t(`team.${mine.team}`) })}${lobby.you.host ? t('room.host') : ''}${watchers}`;

  $('mode-note').textContent = lobby.you.host ? '' : t('room.hostPicks');
  $('modes').replaceChildren(...MODES.map((id) => chip(t(`mode.${id}`), '', id === lobby.mode, hostLocked, () => send({ t: 'mode', mode: id }))));
  $('stages').replaceChildren(...STAGE_IDS.map((id) => chip(t(`stage.${id}`), '', id === lobby.stage, hostLocked, () => send({ t: 'stage', id }))));

  $('skins').replaceChildren(...Object.values(SKINS).map((s) => {
    const button = chip(t(`skin.${s.id}`), '', skin === s.id, locked, () => {
      skin = s.id;
      savePrefs();
      send({ t: 'skin', id: skin });
      renderLobby();
    });
    const picture = el('img');
    picture.src = `/client/assets/characters/${s.id}.png`;
    picture.alt = '';
    button.classList.add('skin');
    button.prepend(picture);
    return button;
  }));

  const skillKeys = [bound('skill1'), bound('skill2')];
  $('actives-note').textContent = t('room.activesNote', { first: skillKeys[0], second: skillKeys[1] });
  $('actives').replaceChildren(...skillsOfKind('active').map((s) => {
    const index = loadout.actives.indexOf(s.id);
    const full = index < 0 && loadout.actives.length >= ACTIVE_COUNT;
    const title = index < 0 ? skillName(s.id) : `${skillKeys[index]} · ${skillName(s.id)}`;
    return chip(title, `${t(`skill.${s.id}.desc`)}${t('room.cost', s)}`, index >= 0, locked || full, () => {
      loadout.actives = index >= 0 ? loadout.actives.filter((id) => id !== s.id) : [...loadout.actives, s.id];
      sendLoadout();
    });
  }));
  $('passives').replaceChildren(...skillsOfKind('passive').map((s) => chip(skillName(s.id), t(`skill.${s.id}.desc`), loadout.passive === s.id, locked, () => {
    loadout.passive = s.id;
    sendLoadout();
  })));

  const ready = $('ready');
  const valid = validateLoadout(loadout) !== null;
  ready.disabled = slot < 0 || !open || !valid;
  ready.className = mine?.ready ? 'on' : '';
  ready.textContent = t(slot < 0 ? 'room.spectating' : !valid ? 'room.pick' : mine?.ready ? 'room.readyCancel' : 'room.ready');
  $('room-help').textContent = `${t('room.fill')} ${keysLine()}`;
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
const OVERTIME_BANNER_MS = 2000;
let revealUntil = [];
let plates = [];
let lastPlayers = [];
let overtimeAt = -Infinity;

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
  overtimeAt = -Infinity;
  plates = state.players.map((p, i) => {
    if (i === slot) return null;
    const plate = el('div', `plate ${p.team === myTeam ? 'ally' : 'enemy'}`);
    const who = el('div', 'who', seatName(lobby.players[i]));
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
    const card = el('div', 'card', `${seatName(lobby.players[i])}${i === slot ? t('hud.you') : ''}`);
    card.style.setProperty('--c', cssColor(TEAM_COLORS[p.team]));
    for (const id of [...p.loadout.actives, p.loadout.passive]) card.append(el('div', '', skillName(id)));
    return card;
  });
  $('hud-loadouts').replaceChildren(...cards, el('div', 'keys', keysLine()));

  $('hud-bar').hidden = slot < 0;
  $('crosshair').hidden = slot < 0;
  if (slot < 0) return;
  const mine = state.players[slot].loadout;
  const factor = mine.passive === 'eco' ? CONFIG.passives.eco.costFactor : 1;
  const shown = (cost) => String(Math.round(cost * factor * 10) / 10);
  $('abilities').replaceChildren(
    ability(mine.passive, '', null, skillName(mine.passive), 'passive'),
    ...mine.actives.map((id, i) => ability(id, bound(`skill${i + 1}`), shown(SKILLS[id].cost), skillName(id))),
    ability('heal', bound('heal'), `${shown(CONFIG.heal.mpPerSec)}/s`, t('hud.heal'), 'heal'),
    ability('dash', `${bound('sprint')}×2`, null, t('hud.dash'), 'dash'),
  );
}

function setVital(id, value, max) {
  $(id).style.width = `${(value / max) * 100}%`;
  $(`${id}-n`).textContent = `${Math.round(value)} / ${max}`;
}

function statusLine(p, slot, players, overtime) {
  if (players.some((o) => o.mark === slot)) return t('status.marked');
  if (players.some((o) => o.siphon?.target === slot)) return t('status.siphoned');
  if (p.broken) return t('status.broken');
  if (p.heal) return t(p.healing ? 'status.healing' : 'status.healWindup');
  if (p.st === 'siphon') return t(p.siphon.active ? 'status.siphoning' : 'status.siphonWindup');
  if (p.mark >= 0) return t('status.marking');
  if (overtime && p.hp > 0) return t(p.st === 'block' ? 'status.overtimeGuard' : 'status.overtime');
  return '';
}

function updateHud(snap) {
  const slot = mySlot();
  const now = performance.now();
  lastPlayers = snap.players;
  // Landing a hit (blocked or not) or an active siphon reveals that enemy's status for a while.
  for (const e of snap.events) {
    if ((e.type === 'hit' || e.type === 'block') && e.by === slot) revealUntil[e.slot] = now + REVEAL_MS;
    if (e.type === 'overtime') overtimeAt = now;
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

  $('hud-time').textContent = snap.overtime ? t('hud.overtimeClock') : snap.time;
  $('hud-time').classList.toggle('overtime', snap.overtime);
  $('hud-banner').textContent = snap.countdown > 0 ? snap.countdown : snap.tick < 240 ? t('hud.fight') : now - overtimeAt < OVERTIME_BANNER_MS ? t('hud.overtime') : '';
  $('hud-loadouts').hidden = snap.countdown === 0;
  if (!p) return;

  setVital('me-hp', p.hp, CONFIG.hp);
  setVital('me-mp', p.mp, CONFIG.mp);
  setVital('me-bal', p.bal, CONFIG.balance);
  $('me-bal').parentElement.classList.toggle('broken', p.broken);
  $('hud-status').textContent = statusLine(p, slot, snap.players, snap.overtime);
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
      note = flying ? t('magnet.flying')
        : armed ? t('magnet.charge', { seconds: charge.toFixed(1), damage: Math.round(magnetPower(charge).damage) })
          : count === 1 ? t('magnet.second') : '';
      tile.querySelector('.cost').textContent = armed ? t('magnet.detonate') : String(Math.round(SKILLS[id].cost * factor * 10) / 10);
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
  heal.classList.toggle('live', p.heal);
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

function onMessage(msg) {
  switch (msg.t) {
    case 'rooms':
      rooms = msg.rooms;
      renderRooms();
      break;
    case 'error':
      $('play-error').textContent = t(`error.${msg.code}`);
      break;
    case 'left':
      lobby = null;
      match = null;
      show('play');
      break;
    case 'lobby':
      lobby = msg;
      if (msg.phase === 'lobby') match = null;
      if (!match) show('lobby');
      renderLobby();
      break;
    case 'start': {
      const slot = mySlot();
      match = { loadout: msg.players[slot]?.loadout ?? null };
      renderer.loadStage(msg, slot);
      show('hud');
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
      const text = msg.winner < 0 ? t('result.draw')
        : slot < 0 ? t('result.teamWins', { team: t(`team.${msg.winner}`) })
          : t(msg.winner === team ? 'result.victory' : 'result.defeat');
      $('result-text').textContent = text;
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
    connection = 'online';
    renderConnection();
    const name = $('name').value.trim();
    if (name) send({ t: 'name', name });
    send({ t: 'skin', id: skin });
    if (validateLoadout(loadout)) send({ t: 'loadout', loadout });
    renderRooms();
  });
  socket.addEventListener('message', (e) => onMessage(JSON.parse(e.data)));
  socket.addEventListener('close', () => {
    connection = 'lost';
    renderConnection();
    const inRoom = lobby !== null;
    lobby = null;
    match = null;
    rooms = [];
    renderRooms();
    // Whoever was in a room is put back at the front door; menus stay where they are.
    if (inRoom) show('menu');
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

$('menu-play').addEventListener('click', () => show('play'));
$('menu-settings').addEventListener('click', () => show('settings'));
$('settings-back').addEventListener('click', () => show('menu'));
$('play-back').addEventListener('click', () => show('menu'));
$('create-room').addEventListener('click', () => {
  unlockAudio();
  send({ t: 'create' });
});
const joinByCode = () => {
  const code = $('join-code').value.trim();
  if (code) send({ t: 'join', code });
  else $('play-error').textContent = t('play.needCode');
};
$('join-room').addEventListener('click', joinByCode);
$('join-code').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') joinByCode();
});
for (const id of ['leave-room', 'quit-room']) $(id).addEventListener('click', () => send({ t: 'leave' }));

const sliders = [
  ['sensitivity', () => input.sensitivity, (v) => { input.sensitivity = v; }, (v) => `${v.toFixed(1)}×`],
  ['volume', () => volume, (v) => { volume = v; setVolume(v); }, (v) => `${Math.round(v * 100)}%`],
];
for (const [id, get, set, label] of sliders) {
  $(id).value = get();
  $(`${id}-n`).textContent = label(get());
  $(id).addEventListener('input', () => {
    set(Number($(id).value));
    $(`${id}-n`).textContent = label(get());
    savePrefs();
  });
}
canvas.addEventListener('mousedown', unlockAudio);
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyH' && match) renderer.toggleDebug();
});

// ---- key bindings -------------------------------------------------------------------------------

// The action waiting for its new key, if any.
let rebinding = null;
// A mouse button used as the new binding must not also click whatever is under the pointer.
let swallowClicksUntil = 0;

function renderBindings() {
  $('bindings').replaceChildren(...ACTIONS.map((action) => {
    const row = el('div', 'binding');
    const waiting = rebinding === action;
    const button = el('button', waiting ? 'on' : '', waiting ? t('settings.pressKey') : bound(action));
    button.addEventListener('click', () => {
      rebinding = action;
      renderBindings();
    });
    row.append(el('span', '', t(`action.${action}`)), button);
    return row;
  }));
}

function captureBinding(code, event) {
  if (!rebinding) return;
  event.preventDefault();
  event.stopPropagation();
  if (!RESERVED.has(code)) {
    input.rebind(rebinding, code);
    savePrefs();
  }
  rebinding = null;
  renderBindings();
}
window.addEventListener('keydown', (e) => captureBinding(e.code, e), true);
window.addEventListener('mousedown', (e) => {
  if (rebinding) swallowClicksUntil = performance.now() + 400;
  captureBinding(`Mouse${e.button}`, e);
}, true);
for (const type of ['click', 'contextmenu', 'auxclick']) {
  window.addEventListener(type, (e) => {
    if (performance.now() >= swallowClicksUntil) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
}
$('reset-keys').addEventListener('click', () => {
  input.setBindings({});
  savePrefs();
  renderBindings();
});

// ---- language -----------------------------------------------------------------------------------

let lanInfo = null;
let fractureLoaded = null;

function renderLanHint() {
  const hint = $('lan-hint');
  hint.replaceChildren();
  if (!lanInfo?.addresses.length) return;
  hint.append(t('room.lanBefore'));
  lanInfo.addresses.forEach((ip, i) => hint.append(i ? t('room.lanOr') : '', el('code', '', `http://${ip}:${lanInfo.port}`)));
  hint.append(t('room.lanAfter'));
}

// Text built in code has to be rebuilt; the fixed text of the page is handled by setLanguage.
function applyLanguage(id) {
  setLanguage(id);
  renderConnection();
  renderBindings();
  renderRooms();
  renderLobby();
  renderLanHint();
  if (fractureLoaded !== null) $('fracture-status').textContent = t(fractureLoaded ? 'fracture.on' : 'fracture.off');
}

$('language').replaceChildren(...LANGUAGES.map(([id, name]) => {
  const option = el('option', '', name);
  option.value = id;
  return option;
}));
$('language').addEventListener('change', () => {
  applyLanguage($('language').value);
  savePrefs();
});
applyLanguage(isLanguage(saved.language) ? saved.language : DEFAULT_LANGUAGE);
$('language').value = getLanguage();

fetch('/info').then((r) => r.json()).then((info) => {
  lanInfo = info;
  renderLanHint();
}).catch(() => {});

fractureReady.then((loaded) => {
  fractureLoaded = loaded;
  $('fracture-status').textContent = t(loaded ? 'fracture.on' : 'fracture.off');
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

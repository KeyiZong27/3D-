import test from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../shared/sim.js';
import { STAGES } from '../shared/stages.js';
import { bodyBox, boxFree, blocked } from '../shared/world.js';
import { damagePart, isFinal } from '../shared/destructibles.js';
import { BTN, COUNTDOWN_TICKS } from '../shared/constants.js';
import { CONFIG } from '../shared/config.js';
import { aimAt } from '../shared/aim.js';

const loadout = { actives: ['bolt', 'siphon'], passive: 'parry' };
function cityMatch(first = loadout) {
  return new Match({ stageId: 'city', entrants: [{ team: 0, loadout: first }, { team: 1, loadout }] });
}
// A city match past its countdown, with both fighters parked out of the way.
function started(first) {
  const match = cityMatch(first);
  for (let n = 0; n <= COUNTDOWN_TICKS; n++) match.step();
  return match;
}
const steps = (match, n) => { for (let i = 0; i < n; i++) match.step(); };
const loose = (match) => match.destructibles.filter((d) => d.look === 'rubble');
function put(p, x, y, z) { Object.assign(p, { x, y, z, prevY: y, vy: 0, grounded: true }); }
function walk(match, p, yaw, ticks) {
  p.input = { f: 1, s: 0, btn: 0, yaw, pitch: 0 };
  for (let n = 0; n < ticks; n++) { match.updatePlayer(p); match.collideWorld(p); }
}

test('city has four hollow multistorey buildings, open entrances and safe spawns', () => {
  const match = cityMatch();
  const houses = match.destructibles.filter((d) => d.kind === 'house');
  assert.equal(houses.length, 4);
  for (const h of houses) {
    for (let z = -8; z <= 8; z += 0.25)
      assert.ok(boxFree(match, bodyBox({ x: h.x, y: 0, z: h.z + z })), `entrance corridor ${h.id}, ${z}`);
    for (let level = 0; level < h.floors; level++)
      assert.ok(boxFree(match, bodyBox({ x: h.x, y: level * h.floorHeight, z: h.z })));
  }
  for (const count of [2, 4]) for (const spawn of STAGES.city.spawns[count])
    assert.ok(boxFree(match, bodyBox({ ...spawn, y: 0 })));
});

test('fighters actually walk through both entrances of each building', () => {
  const match = cityMatch(), p = match.players[0];
  for (const h of match.destructibles.filter((d) => d.kind === 'house')) {
    put(p, h.x, 0, h.z - 8);
    walk(match, p, 0, 185);
    assert.ok(p.z > h.z + 7.8, `crossed house ${h.id}: ${p.z}`);
    assert.equal(p.y, 0);
  }
});

test('stairs can be climbed without jumping on both mirrored plans, to every floor and roof', () => {
  const match = cityMatch(), p = match.players[0];
  for (const h of match.destructibles.filter((d) => d.kind === 'house')) {
    for (let level = 0; level < h.floors; level++) {
      put(p, h.x - 4.3 * h.front, level * h.floorHeight, h.z - 4.8 * h.front);
      walk(match, p, h.front === 1 ? 0 : Math.PI, 112);
      assert.ok(Math.abs(p.y - (level + 1) * h.floorHeight) < 0.02, `house ${h.id} floor ${level}: y=${p.y}, z=${p.z}`);
      assert.ok((p.z - h.z) * h.front > 4.5, 'reached upper landing');
    }
  }
});

test('solid walls block movement and attacks; breaking a wall opens the same space for both', () => {
  const match = cityMatch(), h = match.destructibles[0], p = match.players[0];
  put(p, h.x + 6.8, 0, h.z);
  walk(match, p, -Math.PI / 2, 30);
  assert.ok(p.x >= h.x + 6.45);
  // Adjacent bays meet at z=0; remove all wall pieces intersecting a body-width passage.
  const from = { x: h.x + 7, y: 0.7, z: h.z }, to = { x: h.x + 5, y: 0.7, z: h.z };
  assert.ok(blocked(match, from, to));
  h.parts.forEach((part, i) => {
    if (part.role === 'wall' && part.box.cx === 6 && Math.abs(part.box.cz) - part.box.hz < 0.5 && part.box.cy < 2.7)
      damagePart(h, i, 999, 0, { changed: new Set(), events: [] });
  });
  assert.equal(blocked(match, from, to), false);
  walk(match, p, -Math.PI / 2, 28);
  assert.ok(p.x < h.x + 5);
  const floor = h.parts.findIndex((part) => part.role === 'floor');
  damagePart(h, floor, 999, 0, { changed: new Set(), events: [] });
  assert.equal(h.parts[floor].solid, true, 'structural floor remains supported');
});

test('a crouched fighter fits under the stair flight and cannot stand up until clear of it', () => {
  const match = cityMatch(), h = match.destructibles[0], p = match.players[0];
  const still = () => {
    p.input = { f: 0, s: 0, btn: 0, yaw: 0, pitch: 0 };
    for (let n = 0; n < 10; n++) { match.updatePlayer(p); match.collideWorld(p); }
  };
  put(p, h.x - 4.3, 0, h.z - 0.9);
  p.crouching = true;
  still();
  assert.equal(p.crouching, true, 'no headroom under the treads');
  assert.deepEqual([p.x, p.z], [h.x - 4.3, h.z - 0.9], 'and not squeezed out sideways');
  put(p, h.x, 0, h.z);
  still();
  assert.equal(p.crouching, false);
});

test('a window is too low to jump through standing, but a crouched jump gets in', () => {
  const attempt = (btn) => {
    const match = cityMatch(), h = match.destructibles[0], p = match.players[0];
    for (let n = 0; n <= COUNTDOWN_TICKS; n++) match.step();
    put(p, h.x - 4.5, 0, h.z + 7);
    match.setInput(0, { f: 1, s: 0, yaw: Math.PI, pitch: 0, btn });
    let top = 0;
    for (let n = 0; n < 72; n++) {
      match.step();
      top = Math.max(top, p.y);
    }
    return { z: p.z - h.z, y: p.y, top };
  };
  const standing = attempt(BTN.JUMP);
  assert.ok(standing.z > 6.4 && standing.y === 0, `still outside, back on the ground: z=${standing.z.toFixed(2)} y=${standing.y.toFixed(2)}`);
  assert.ok(standing.top > 1.2, `the lintel beside the fighter does not cut the jump short: ${standing.top.toFixed(2)}`);
  const crouched = attempt(BTN.JUMP | BTN.CROUCH);
  assert.ok(crouched.z < 5.5 && crouched.y === 0, `inside, on the floor: z=${crouched.z.toFixed(2)} y=${crouched.y.toFixed(2)}`);
});

test('jumping under a ceiling does not pass through it or push the fighter sideways', () => {
  const match = cityMatch(), h = match.destructibles[0], p = match.players[0];
  put(p, h.x, 1.4, h.z);
  p.grounded = false; p.vy = 6;
  p.input = { f: 0, s: 0, btn: 0, yaw: 0, pitch: 0 };
  for (let n = 0; n < 10; n++) { match.updatePlayer(p); match.collideWorld(p); }
  assert.ok(p.y <= 1.6);
  assert.equal(p.x, h.x); assert.equal(p.z, h.z);
});

// ---- destruction --------------------------------------------------------------------------------

test('an upper floor is made of panels: breaking one drops whoever stood on it, and leaves a loose block', () => {
  const match = started(), h = match.destructibles[0], p = match.players[0], fh = h.floorHeight;
  const panel = h.parts.findIndex((part) => part.role === 'floor' && part.level === 1 && part.box.cx === 1.5 && part.box.cz === 1.5);
  const next = h.parts.find((part) => part.role === 'floor' && part.level === 1 && part.box.cx === 4.5 && part.box.cz === 1.5);
  put(p, h.x + 1.5, fh, h.z + 1.5);
  steps(match, 5);
  assert.equal(p.y, fh, 'standing on the first floor');

  match.damageStructure(h, panel, h.parts[panel].hp, 0);
  steps(match, 90);
  assert.equal(p.y, 0, 'fell through the hole to the ground floor');
  assert.ok(next.solid && !isFinal(h, next), 'the panel beside it is untouched');
  const [block] = loose(match);
  assert.ok(block && block.y === 0, 'the broken panel left a block, which fell to the floor below');
  assert.deepEqual(match.snapshot().spawned.map((d) => d.id), [block.id], 'clients are told about it once');
  assert.deepEqual(match.snapshot().spawned, []);
});

test('a pier cannot hang in the air: it goes when the sill under it does', () => {
  const match = started(), h = match.destructibles[0];
  const sill = h.parts.findIndex((part) => part.piece === 'sill' && part.level === 1);
  const piers = h.parts.filter((part) => part.piece === 'pier' && part.bay === h.parts[sill].bay);
  assert.equal(piers.length, 2);
  match.damageStructure(h, sill, h.parts[sill].hp, 0);
  assert.ok(piers.every((part) => isFinal(h, part) && !part.solid));
  assert.equal(h.floors, 3, 'one bay is nowhere near enough to bring a storey down');
});

test('a storey that has lost most of its piers is flattened, and everything above comes down a floor', () => {
  const match = started(), h = match.destructibles[0], [inside, onRoof] = match.players, fh = h.floorHeight;
  const piers = h.parts.map((part, i) => i).filter((i) => h.parts[i].piece === 'pier' && h.parts[i].level === 0);
  const groundWalls = h.parts.filter((part) => part.level === 0 && part.role !== 'floor');
  const ceiling = h.parts.filter((part) => part.role === 'floor' && part.level === 1);
  const upperWall = h.parts.find((part) => part.role === 'wall' && part.level === 1 && !part.piece);
  const roofPanel = h.parts.find((part) => part.role === 'roof');
  const parapet = h.parts.find((part) => part.role === 'parapet');
  const before = { wall: upperWall.box.cy, roof: roofPanel.box.cy, parapet: parapet.box.cy };
  put(inside, h.x, 0, h.z);
  put(onRoof, h.x + 2, 3 * fh, h.z);
  steps(match, 2);

  let broken = 0;
  while (h.floors === 3) {
    assert.ok(piers.length - broken >= piers.length * 0.4, `still standing with ${piers.length - broken} of ${piers.length} piers`);
    match.damageStructure(h, piers[broken++], 999, 0);
  }
  assert.ok(broken > piers.length / 2, `it took most of them: ${broken} of ${piers.length}`);
  assert.equal(h.floors, 2);
  assert.deepEqual(match.events.filter((e) => e.type === 'collapse').map((e) => [e.d, e.level, e.floors]), [[h.id, 0, 2]]);

  assert.ok(groundWalls.every((part) => !part.solid && isFinal(h, part)), 'the ground storey is rubble, furniture and stairs included');
  assert.ok(ceiling.every((part) => !part.solid), 'and so is its ceiling');
  assert.ok(Math.abs(before.wall - upperWall.box.cy - fh) < 1e-9 && upperWall.solid && upperWall.level === 0, 'the storey above now stands on the ground');
  assert.ok(Math.abs(before.roof - roofPanel.box.cy - fh) < 1e-9 && Math.abs(before.parapet - parapet.box.cy - fh) < 1e-9, 'roof and parapet came down with it');
  assert.ok(upperWall.hp < upperWall.maxHp, 'what fell took damage');
  const top = Math.max(...h.parts.filter((part) => part.solid).map((part) => part.box.cy + part.box.hy));
  assert.ok(Math.abs(top - (2 * fh + 0.9)) < 1e-9, `nothing is left hanging above the new roof line: ${top}`);

  assert.equal(inside.hp, CONFIG.hp - CONFIG.collapseDamage, 'caught inside the flattened storey');
  assert.equal(onRoof.hp, CONFIG.hp);
  steps(match, 90);
  assert.ok(Math.abs(onRoof.y - 2 * fh) < 1e-9, `rode the roof down: y=${onRoof.y}`);
  assert.ok(loose(match).length > 0 && loose(match).length <= CONFIG.rubble.max);
});

test('a loose block from a broken wall is a swap target, like a crate', () => {
  const kit = { actives: ['swap', 'bolt'], passive: 'parry' };
  const match = started(kit), h = match.destructibles[0], p = match.players[0];
  const sill = h.parts.findIndex((part) => part.piece === 'sill' && part.level === 0 && part.box.cx === -4.5 && part.box.cz === 6);
  match.damageStructure(h, sill, 999, Math.PI);
  steps(match, 60);
  const [block] = loose(match);
  assert.ok(block && block.y === 0 && block.kind === 'crate');
  const spot = { x: block.x, z: block.z };
  put(p, h.x - 4.5, 0, h.z + 11);
  const stand = { x: p.x, z: p.z };
  const aim = aimAt(p, { x: block.x, y: 0.5, z: block.z });
  match.setInput(0, { f: 0, s: 0, ...aim, btn: BTN.SKILL1 });
  match.step();
  assert.deepEqual({ x: p.x, z: p.z }, spot, 'the caster stands where the block was');
  assert.deepEqual({ x: block.x, z: block.z }, stand);
});

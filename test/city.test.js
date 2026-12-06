import test from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../shared/sim.js';
import { STAGES } from '../shared/stages.js';
import { bodyBox, boxFree, blocked } from '../shared/world.js';
import { damagePart } from '../shared/destructibles.js';

const loadout = { actives: ['bolt', 'siphon'], passive: 'parry' };
function cityMatch() {
  return new Match({ stageId: 'city', entrants: [{ team: 0, loadout }, { team: 1, loadout }] });
}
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

test('jumping under a ceiling does not pass through it or push the fighter sideways', () => {
  const match = cityMatch(), h = match.destructibles[0], p = match.players[0];
  put(p, h.x, 1.4, h.z);
  p.grounded = false; p.vy = 6;
  p.input = { f: 0, s: 0, btn: 0, yaw: 0, pitch: 0 };
  for (let n = 0; n < 10; n++) { match.updatePlayer(p); match.collideWorld(p); }
  assert.ok(p.y <= 1.6);
  assert.equal(p.x, h.x); assert.equal(p.z, h.z);
});

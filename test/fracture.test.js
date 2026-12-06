import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { fractureReady, fractureChunk, clearFractureGeometry } from '../client/fracture.js';

const available = await fractureReady;
const options = { skip: available ? false : 'three-pinata dependency unavailable; run npm install' };

test('fractured chunks have finite geometry, interior faces and reproducible seeds', options, () => {
  const outer = new THREE.MeshStandardMaterial();
  const inner = new THREE.MeshStandardMaterial();
  const a = fractureChunk(3, 104, outer, inner);
  const b = fractureChunk(3, 104, outer, inner);
  assert.ok(a && a.length > 1, 'real library produced fragments');
  assert.equal(a.length, b.length);
  let hasInterior = false;
  for (let i = 0; i < a.length; i++) {
    const mesh = a[i];
    assert.deepEqual(mesh.position.toArray(), b[i].position.toArray());
    assert.deepEqual(mesh.geometry.attributes.position.array, b[i].geometry.attributes.position.array);
    assert.deepEqual(mesh.material, [outer, inner]);
    hasInterior ||= mesh.geometry.groups.some((group) => group.materialIndex === 1 && group.count > 0);
    const positions = mesh.geometry.attributes.position;
    for (let v = 0; v < positions.count; v++) {
      const point = new THREE.Vector3().fromBufferAttribute(positions, v).add(mesh.position);
      assert.ok(point.toArray().every((n) => Number.isFinite(n) && Math.abs(n) <= 1.501));
    }
  }
  assert.ok(hasInterior, 'fracture exposes inner material');
  for (const mesh of [...a, ...b]) mesh.geometry.dispose();
  outer.dispose();
  inner.dispose();
});

test('removing fractured geometry does not dispose borrowed materials', options, () => {
  const material = new THREE.MeshStandardMaterial();
  const group = new THREE.Group();
  const pieces = fractureChunk(3, 7, material, material);
  assert.ok(pieces?.length > 1);
  let disposed = 0;
  let materialDisposed = false;
  material.addEventListener('dispose', () => { materialDisposed = true; });
  for (const piece of pieces) {
    piece.geometry.addEventListener('dispose', () => disposed++);
    group.add(piece);
  }
  clearFractureGeometry(group);
  assert.equal(disposed, pieces.length);
  assert.equal(group.children.length, 0);
  assert.equal(materialDisposed, false);
  material.dispose();
});

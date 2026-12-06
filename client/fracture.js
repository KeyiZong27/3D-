import * as THREE from 'three';

// Load locally, with a safe fallback for installations that have not run npm install.
let pinata = null;
export const fractureReady = import('@dgreenheck/three-pinata')
  .then((module) => { pinata = module; return true; })
  .catch((error) => {
    console.warn('three-pinata 未加载，暂用原有破坏效果。请运行 npm install。', error);
    return false;
  });

// Each returned fragment owns its geometry, but borrows the caller's materials.
// Fixed seeds make permanent damage look the same on both clients and late joins.
export function fractureChunk(size, seed, outside, inside) {
  if (!pinata) return null;
  const geometry = new THREE.BoxGeometry(size, size, size);
  const source = new pinata.DestructibleMesh(geometry, outside, inside);
  source.updateMatrixWorld(true);
  try {
    const fragments = source.fracture(new pinata.FractureOptions({
      fractureMethod: 'voronoi', fragmentCount: 12, seed,
      voronoiOptions: { mode: '3D', useApproximation: false },
    }));
    if (!fragments.length) return null;
    for (const fragment of fragments) {
      fragment.castShadow = true;
      fragment.receiveShadow = true;
      fragment.userData.ownedGeometry = true;
    }
    return fragments;
  } catch (error) {
    console.warn('建筑断裂生成失败，使用原有破坏效果。', error);
    return null;
  } finally {
    geometry.dispose();
  }
}

export function clearFractureGeometry(group) {
  group.traverse((object) => {
    if (object.userData.ownedGeometry) object.geometry.dispose();
  });
  group.clear();
}

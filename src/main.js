// BENCH DRIVE — isometric three.js driving toy.
// Procedural canyon wilderness: fbm hills, ridged rim mountains, carved canyon + river,
// reflective water, sky + image-based lighting, soft shadows, lens flare, drifting clouds,
// bloom and an occlusion-aware radial-blur god-ray pass. Arcade car on arrow keys.

import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { Water } from 'three/addons/objects/Water.js';
import { Lensflare, LensflareElement } from 'three/addons/objects/Lensflare.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ---------------------------------------------------------------- utils

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const damp = (cur, target, k, dt) => lerp(cur, target, 1 - Math.exp(-k * dt));

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// deterministic hash-based value noise ------------------------------------
let worldSeed = (parseInt(new URLSearchParams(location.search).get('seed'), 10) || (Math.random() * 0x7fffffff)) >>> 0;

function hash2(ix, iz, s) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(s | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 2147483648 - 1; // [-1, 1]
}

function vnoise(x, z, s) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, s), b = hash2(ix + 1, iz, s);
  const c = hash2(ix, iz + 1, s), d = hash2(ix + 1, iz + 1, s);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uz);
}

function fbm(x, z, oct, s) {
  let sum = 0, amp = 1, freq = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += vnoise(x * freq, z * freq, s + i * 1013) * amp;
    norm += amp; amp *= 0.5; freq *= 2.03;
  }
  return sum / norm;
}

function ridged(x, z, oct, s) {
  let sum = 0, amp = 1, freq = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    const n = 1 - Math.abs(vnoise(x * freq, z * freq, s + i * 733));
    sum += n * n * amp; norm += amp; amp *= 0.55; freq *= 2.1;
  }
  return sum / norm;
}

// ---------------------------------------------------------------- terrain shape

export const WATER_Y = 0;
const WORLD = 800;          // terrain extent (square, centred on origin)
const HALF = WORLD / 2;
const BOUND = 372;           // soft drivable bound

const canyonCenterZ = (x) => 30 * Math.sin(x * 0.016) + 16 * Math.sin(x * 0.0055 + 1.3);

function carveMask(x, z) {
  const d = Math.abs(z - canyonCenterZ(x));
  const w = 30 + 12 * Math.sin(x * 0.009 + 2.2);
  return 1 - smoothstep(w * 0.45, w + 26, d);
}

function heightAt(x, z) {
  // rolling hills + occasional basins that flood into lakes
  let h = fbm(x * 0.0045, z * 0.0045, 4, worldSeed) * 10
        + fbm(x * 0.018, z * 0.018, 2, worldSeed + 7) * 1.6
        + 2.2;
  // ridged rim mountains ring the map so the horizon feels enclosed
  const rim = smoothstep(150, 330, Math.hypot(x, z));
  h += ridged(x * 0.0016 + 31.7, z * 0.0016 - 12.4, 3, worldSeed + 13) ** 2 * 46 * rim;

  // carve the canyon: pull everything near the centreline down to a riverbed
  const c = carveMask(x, z);
  if (c > 0) {
    const floorH = -4.8 + fbm(x * 0.05, z * 0.05, 2, worldSeed + 21) * 2.8;
    const wall = floorH + Math.max(h - floorH, 0) * 0.22;
    h = lerp(h, wall, c);
  }
  h += fbm(x * 0.06, z * 0.06, 2, worldSeed + 31) * 0.5 * (1 - c * 0.7);
  return Math.max(h, -8.5);
}

function slopeAt(x, z, e = 0.9) {
  const hx = heightAt(x + e, z) - heightAt(x - e, z);
  const hz = heightAt(x, z + e) - heightAt(x, z - e);
  return Math.hypot(hx, hz) / (2 * e);
}

// ---------------------------------------------------------------- renderer / scene

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.62;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xbdd7ea, 170, 950);

const camera = new THREE.PerspectiveCamera(20, window.innerWidth / window.innerHeight, 1, 5000);

// sun ---------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const SUN_EL = THREE.MathUtils.degToRad(clamp(parseFloat(params.get('sunel')) || 31, 4, 80));
const SUN_AZ = THREE.MathUtils.degToRad(Number.isFinite(parseFloat(params.get('sunaz'))) ? clamp(parseFloat(params.get('sunaz')), 0, 360) : 255);
const sunVec = new THREE.Vector3(
  Math.cos(SUN_EL) * Math.cos(SUN_AZ),
  Math.sin(SUN_EL),
  Math.cos(SUN_EL) * Math.sin(SUN_AZ),
).normalize();

const sky = new Sky();
sky.scale.setScalar(4500);
scene.add(sky);
const skyU = sky.material.uniforms;
skyU.turbidity.value = 6;
skyU.rayleigh.value = 1.7;
skyU.mieCoefficient.value = 0.005;
skyU.mieDirectionalG.value = 0.8;
skyU.sunPosition.value.copy(sunVec);

// image-based lighting straight off the sky so metals get something to reflect
{
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envSky = new Sky();
  envSky.scale.setScalar(80);
  envSky.material.uniforms.turbidity.value = skyU.turbidity.value;
  envSky.material.uniforms.rayleigh.value = skyU.rayleigh.value;
  envSky.material.uniforms.mieCoefficient.value = skyU.mieCoefficient.value;
  envSky.material.uniforms.mieDirectionalG.value = skyU.mieDirectionalG.value;
  envSky.material.uniforms.sunPosition.value.copy(sunVec);
  envScene.add(envSky);
  scene.environment = pmrem.fromScene(envScene, 0.02).texture;
  pmrem.dispose();
}

const hemi = new THREE.HemisphereLight(0xbfd8ff, 0x8a7a5a, 0.5);
scene.add(hemi);

const sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
const SHADOW_EXTENT = 140;
sun.shadow.camera.near = 10;
sun.shadow.camera.far = 560;
sun.shadow.camera.left = -SHADOW_EXTENT;
sun.shadow.camera.right = SHADOW_EXTENT;
sun.shadow.camera.top = SHADOW_EXTENT;
sun.shadow.camera.bottom = -SHADOW_EXTENT;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.6;
scene.add(sun, sun.target);

// lens flare ----------------------------------------------------------------
function radialTexture(stops, size = 256) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [t, col] of stops) g.addColorStop(t, col);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const flareTex = radialTexture([[0, 'rgba(255,250,235,1)'], [0.25, 'rgba(255,220,160,0.55)'], [1, 'rgba(255,200,120,0)']]);
const haloTex = radialTexture([[0, 'rgba(255,255,255,0)'], [0.42, 'rgba(255,255,255,0)'], [0.5, 'rgba(200,220,255,0.5)'], [0.58, 'rgba(255,255,255,0)'], [1, 'rgba(255,255,255,0)']]);
const ghostTex = radialTexture([[0, 'rgba(190,215,255,0.9)'], [0.6, 'rgba(140,180,255,0.35)'], [1, 'rgba(120,160,255,0)']]);

const lensflare = new Lensflare();
lensflare.addElement(new LensflareElement(flareTex, 110, 0, 0xffeecf));
lensflare.addElement(new LensflareElement(haloTex, 200, 0.2, 0xbbccdd));
lensflare.addElement(new LensflareElement(ghostTex, 46, 0.45, 0x88aaff));
lensflare.addElement(new LensflareElement(ghostTex, 80, 0.7, 0xffbb88));
lensflare.addElement(new LensflareElement(ghostTex, 30, 0.9, 0xaaddff));
scene.add(lensflare);

// clouds -------------------------------------------------------------------
function puffTexture() {
  const size = 256;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const rnd = mulberry32(1234);
  for (let i = 0; i < 26; i++) {
    const x = size * (0.2 + rnd() * 0.6);
    const y = size * (0.35 + rnd() * 0.3);
    const r = size * (0.08 + rnd() * 0.16);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,0.55)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const cloudGroup = new THREE.Group();
scene.add(cloudGroup);
{
  const rnd = mulberry32(worldSeed ^ 0x5eed);
  const texes = [puffTexture(), puffTexture(), puffTexture()];
  for (let i = 0; i < 16; i++) {
    const mat = new THREE.SpriteMaterial({
      map: texes[i % 3], transparent: true, opacity: 0.42 + rnd() * 0.22,
      depthWrite: false, fog: false,
    });
    const sp = new THREE.Sprite(mat);
    const ang = rnd() * Math.PI * 2;
    const rad = 150 + rnd() * 750;
    sp.position.set(Math.cos(ang) * rad, 130 + rnd() * 90, Math.sin(ang) * rad);
    const s = 130 + rnd() * 160;
    sp.scale.set(s, s * (0.4 + rnd() * 0.2), 1);
    sp.userData.drift = 1.5 + rnd() * 2.5;
    cloudGroup.add(sp);
  }
}

// water --------------------------------------------------------------------
function waterNormalTexture(size = 256) {
  // tileable-ish procedural ripple normals so we don't depend on external assets
  const hmap = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      hmap[y * size + x] =
        fbm(x * 0.06, y * 0.06, 3, 991) * 0.7 +
        fbm(x * 0.22, y * 0.22, 2, 577) * 0.3;
    }
  }
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(size, size);
  const wrap = (v) => (v + size) % size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const hl = hmap[y * size + wrap(x - 1)], hr = hmap[y * size + wrap(x + 1)];
      const hu = hmap[wrap(y - 1) * size + x], hd = hmap[wrap(y + 1) * size + x];
      const nx = (hl - hr) * 2.2, ny = (hu - hd) * 2.2, nz = 1;
      const inv = 1 / Math.hypot(nx, ny, nz);
      const i = (y * size + x) * 4;
      img.data[i] = (nx * inv * 0.5 + 0.5) * 255;
      img.data[i + 1] = (ny * inv * 0.5 + 0.5) * 255;
      img.data[i + 2] = (nz * inv * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

const water = new Water(new THREE.PlaneGeometry(4000, 4000), {
  textureWidth: 512,
  textureHeight: 512,
  waterNormals: waterNormalTexture(),
  sunDirection: sunVec.clone(),
  sunColor: 0xffeecf,
  waterColor: 0x1c4a5e,
  distortionScale: 2.6,
  size: 5,
  fog: true,
});
water.rotation.x = -Math.PI / 2;
water.position.y = WATER_Y;
scene.add(water);

// ---------------------------------------------------------------- world building

const worldGroup = new THREE.Group();
scene.add(worldGroup);

const trunkMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0 });
const leafMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0, flatShading: true });
const rockMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0.02, flatShading: true });
const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0, envMapIntensity: 0.25, flatShading: true });

function faceColour(h, slope, carve, x, z, out) {
  const tint = fbm(x * 0.02, z * 0.02, 2, worldSeed + 55) * 0.5 + 0.5; // 0..1 patchiness
  if (slope > 0.68) out.setHex(0x8a8177);                       // bare rock on cliffs
  else if (carve > 0.45 && h < 9) {                              // canyon walls: terracotta banding
    const band = Math.sin(h * 1.7 + tint * 2) * 0.5 + 0.5;
    out.setHex(0xb0714d).lerp(new THREE.Color(0xc98f63), band * 0.32);
    if (h < 0.6) out.lerp(new THREE.Color(0x9a6a4a), 0.5);       // damp riverbed rock
  } else if (h < WATER_Y + 0.9) out.setHex(0xd6c294);            // sand
  else if (h > 26) out.lerpColors(new THREE.Color(0x8d867c), new THREE.Color(0xeef2f5), smoothstep(26, 34, h)); // alpine -> snow
  else {
    out.setHex(0x6fa04a).lerp(new THREE.Color(0x9aa54f), tint);  // grass, dry patches
    if (h > 17) out.lerp(new THREE.Color(0x77804f), smoothstep(17, 26, h));
  }
  return out;
}

function buildWorld() {
  // clear previous
  for (const child of [...worldGroup.children]) {
    worldGroup.remove(child);
    child.traverse?.((o) => o.geometry?.dispose());
  }

  // --- terrain mesh -------------------------------------------------------
  const SEG = 190;
  let geo = new THREE.PlaneGeometry(WORLD, WORLD, SEG, SEG);
  geo.rotateX(-Math.PI / 2);
  {
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, heightAt(pos.getX(i), pos.getZ(i)));
    }
  }
  geo = geo.toNonIndexed();
  geo.computeVertexNormals();
  {
    const pos = geo.attributes.position;
    const nor = geo.attributes.normal;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let f = 0; f < pos.count; f += 3) {
      const cx = (pos.getX(f) + pos.getX(f + 1) + pos.getX(f + 2)) / 3;
      const cz = (pos.getZ(f) + pos.getZ(f + 1) + pos.getZ(f + 2)) / 3;
      const ch = (pos.getY(f) + pos.getY(f + 1) + pos.getY(f + 2)) / 3;
      const ny = (nor.getY(f) + nor.getY(f + 1) + nor.getY(f + 2)) / 3;
      const slope = 1 - clamp(ny, 0, 1);
      faceColour(ch, slope, carveMask(cx, cz), cx, cz, c);
      for (let k = 0; k < 3; k++) {
        colors[(f + k) * 3] = c.r; colors[(f + k) * 3 + 1] = c.g; colors[(f + k) * 3 + 2] = c.b;
      }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  const terrain = new THREE.Mesh(geo, terrainMat);
  terrain.receiveShadow = true;
  terrain.castShadow = true;
  worldGroup.add(terrain);

  // --- scatter trees & rocks ---------------------------------------------
  const rnd = mulberry32(worldSeed ^ 0xbeef);
  const treeSpots = [];
  for (let tries = 0; tries < 5200 && treeSpots.length < 430; tries++) {
    const x = (rnd() * 2 - 1) * (BOUND - 10);
    const z = (rnd() * 2 - 1) * (BOUND - 10);
    const h = heightAt(x, z);
    if (h < WATER_Y + 1.1 || h > 24) continue;
    if (slopeAt(x, z) > 0.42) continue;
    treeSpots.push([x, h, z]);
  }
  const trunkGeo = new THREE.CylinderGeometry(0.16, 0.3, 1.9, 5);
  trunkGeo.translate(0, 0.95, 0);
  const coneA = new THREE.ConeGeometry(1.5, 3.4, 6); coneA.translate(0, 3.1, 0);
  const coneB = new THREE.ConeGeometry(1.05, 2.4, 6); coneB.translate(0, 4.9, 0);
  const leafGeo = mergeGeometries([coneA, coneB]);
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeSpots.length);
  const leaves = new THREE.InstancedMesh(leafGeo, leafMat, treeSpots.length);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pv = new THREE.Vector3();
  const col = new THREE.Color();
  treeSpots.forEach(([x, h, z], i) => {
    const s = 0.7 + rnd() * 0.9;
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * Math.PI * 2);
    sc.setScalar(s); pv.set(x, h - 0.15, z);
    m4.compose(pv, q, sc);
    trunks.setMatrixAt(i, m4);
    leaves.setMatrixAt(i, m4);
    col.setHSL(0.32 + rnd() * 0.06, 0.45 + rnd() * 0.2, 0.24 + rnd() * 0.12);
    leaves.setColorAt(i, col);
    col.setHSL(0.07, 0.35, 0.2 + rnd() * 0.1);
    trunks.setColorAt(i, col);
  });
  trunks.castShadow = leaves.castShadow = true;
  trunks.receiveShadow = leaves.receiveShadow = true;
  worldGroup.add(trunks, leaves);

  const rockGeo = new THREE.DodecahedronGeometry(1, 0);
  const ROCKS = 190;
  const rocks = new THREE.InstancedMesh(rockGeo, rockMat, ROCKS);
  let placed = 0;
  for (let tries = 0; tries < 4000 && placed < ROCKS; tries++) {
    const x = (rnd() * 2 - 1) * (BOUND - 5);
    const z = (rnd() * 2 - 1) * (BOUND - 5);
    const h = heightAt(x, z);
    if (h < -1.2 || slopeAt(x, z) > 0.8) continue;
    const s = 0.4 + rnd() * rnd() * 2.6;
    q.setFromEuler(new THREE.Euler(rnd() * 0.6, rnd() * Math.PI * 2, rnd() * 0.6));
    sc.set(s * (0.7 + rnd() * 0.6), s * (0.55 + rnd() * 0.5), s * (0.7 + rnd() * 0.6));
    pv.set(x, h + s * 0.15, z);
    m4.compose(pv, q, sc);
    rocks.setMatrixAt(placed, m4);
    const g = 0.42 + rnd() * 0.2;
    col.setRGB(g, g * 0.97, g * 0.92);
    rocks.setColorAt(placed, col);
    placed++;
  }
  rocks.count = placed;
  rocks.castShadow = rocks.receiveShadow = true;
  worldGroup.add(rocks);
}

buildWorld();

// find a decent spawn point: gentle-ish ground, not in the canyon, above water
function findSpawn() {
  for (let r = 0; r < 60; r += 6) {
    for (let a = 0; a < 12; a++) {
      const ang = (a / 12) * Math.PI * 2;
      const x = 40 + Math.cos(ang) * r;
      const z = canyonCenterZ(40) + 55 + Math.sin(ang) * r;
      if (Math.hypot(x, z) > BOUND - 20) continue;
      const h = heightAt(x, z);
      if (h > 1.2 && h < 8 && slopeAt(x, z) < 0.3 && carveMask(x, z) < 0.1) return new THREE.Vector3(x, h, z);
    }
  }
  return new THREE.Vector3(60, heightAt(60, canyonCenterZ(60) + 70), canyonCenterZ(60) + 70);
}

// ---------------------------------------------------------------- car

function buildCar() {
  const g = new THREE.Group();          // world placement + yaw
  const body = new THREE.Group();       // pitch / roll
  g.add(body);

  const paint = new THREE.MeshStandardMaterial({ color: 0xc2342a, metalness: 0.75, roughness: 0.32, envMapIntensity: 1.1 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x14181d, metalness: 0.9, roughness: 0.12, envMapIntensity: 1.3 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xd8dde2, metalness: 1.0, roughness: 0.18, envMapIntensity: 1.4 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x181818, roughness: 0.95 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x0e1620, metalness: 0.9, roughness: 0.08, envMapIntensity: 1.6 });

  const add = (mesh, x, y, z, parent = body) => {
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    parent.add(mesh);
    return mesh;
  };

  add(new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.52, 3.5), paint), 0, 0.62, 0);        // hull
  add(new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.2, 3.56), paint), 0, 0.92, 0);        // shoulder line
  add(new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.5, 1.75), glass), 0, 1.22, -0.25);   // cabin glass
  add(new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.1, 1.5), paint), 0, 1.5, -0.3);      // roof
  add(new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.22, 0.3), chrome), 0, 0.5, 1.78);    // front bumper
  add(new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.22, 0.3), chrome), 0, 0.5, -1.78);   // rear bumper
  add(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.06, 1.1), chrome), 0.45, 0.95, 1.0);  // hood vents
  add(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.06, 1.1), chrome), -0.45, 0.95, 1.0);

  const headMat = new THREE.MeshStandardMaterial({ color: 0xfff6d8, emissive: 0xffedb0, emissiveIntensity: 0.9 });
  const tailMat = new THREE.MeshStandardMaterial({ color: 0x550000, emissive: 0xff2211, emissiveIntensity: 0.7 });
  add(new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.16, 0.08), headMat), 0.55, 0.78, 1.76);
  add(new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.16, 0.08), headMat), -0.55, 0.78, 1.76);
  add(new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.14, 0.08), tailMat), 0.55, 0.78, -1.77);
  add(new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.14, 0.08), tailMat), -0.55, 0.78, -1.77);

  // exhaust
  const exh = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.35, 8), chrome);
  exh.rotation.x = Math.PI / 2;
  add(exh, 0.55, 0.42, -1.8);

  // wheels: steer groups (front) wrapping spinning meshes
  const wheelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.36, 12);
  wheelGeo.rotateZ(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.38, 8);
  hubGeo.rotateZ(Math.PI / 2);
  const wheels = [];
  const steerGroups = [];
  for (const [x, z, front] of [[0.86, 1.15, true], [-0.86, 1.15, true], [0.86, -1.2, false], [-0.86, -1.2, false]]) {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.42, z);
    const spin = new THREE.Group();
    const tyre = new THREE.Mesh(wheelGeo, rubber); tyre.castShadow = true;
    const hub = new THREE.Mesh(hubGeo, chrome);
    spin.add(tyre, hub);
    pivot.add(spin);
    body.add(pivot);
    wheels.push(spin);
    if (front) steerGroups.push(pivot);
  }

  return { group: g, body, wheels, steerGroups };
}

const carRig = buildCar();
scene.add(carRig.group);

const car = {
  pos: new THREE.Vector3(),
  heading: 0,
  speed: 0,
  steer: 0,
  pitchVis: 0,
  rollVis: 0,
};

function resetCar() {
  const p = findSpawn();
  car.pos.copy(p);
  car.heading = Math.atan2(-p.x, -p.z); // face roughly back toward the canyon
  car.speed = 0;
  car.steer = 0;
  syncCarTransform(0, true);
}

// ---------------------------------------------------------------- dust particles

const DUST_N = 420;
const dust = {
  pos: new Float32Array(DUST_N * 3),
  vel: new Float32Array(DUST_N * 3),
  life: new Float32Array(DUST_N),
  size: new Float32Array(DUST_N),
  cursor: 0,
};
dust.pos.fill(-9999);

const dustGeo = new THREE.BufferGeometry();
dustGeo.setAttribute('position', new THREE.BufferAttribute(dust.pos, 3));
dustGeo.setAttribute('aLife', new THREE.BufferAttribute(dust.life, 1));
dustGeo.setAttribute('aSize', new THREE.BufferAttribute(dust.size, 1));
const dustMat = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  uniforms: { uColor: { value: new THREE.Color(0xcdbb9a) } },
  vertexShader: /* glsl */`
    attribute float aLife;
    attribute float aSize;
    varying float vLife;
    void main() {
      vLife = aLife;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_PointSize = aSize * (150.0 / max(-mv.z, 1.0)) * (0.35 + 0.65 * aLife);
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */`
    uniform vec3 uColor;
    varying float vLife;
    void main() {
      float d = length(gl_PointCoord - 0.5);
      float a = smoothstep(0.5, 0.08, d) * vLife * 0.5;
      if (a < 0.012) discard;
      gl_FragColor = vec4(uColor, a);
    }`,
});
const dustPoints = new THREE.Points(dustGeo, dustMat);
dustPoints.frustumCulled = false;
scene.add(dustPoints);

const dustColGround = new THREE.Color(0xcdbb9a);
const dustColWater = new THREE.Color(0xbfe0ea);

function spawnDust(x, y, z, vx, vy, vz, s) {
  const i = dust.cursor;
  dust.cursor = (dust.cursor + 1) % DUST_N;
  dust.pos[i * 3] = x; dust.pos[i * 3 + 1] = y; dust.pos[i * 3 + 2] = z;
  dust.vel[i * 3] = vx; dust.vel[i * 3 + 1] = vy; dust.vel[i * 3 + 2] = vz;
  dust.life[i] = 1;
  dust.size[i] = s;
}

function updateDust(dt) {
  for (let i = 0; i < DUST_N; i++) {
    if (dust.life[i] <= 0) continue;
    dust.life[i] -= dt / 0.85;
    if (dust.life[i] <= 0) { dust.life[i] = 0; dust.pos[i * 3 + 1] = -9999; continue; }
    dust.pos[i * 3] += dust.vel[i * 3] * dt;
    dust.pos[i * 3 + 1] += dust.vel[i * 3 + 1] * dt;
    dust.pos[i * 3 + 2] += dust.vel[i * 3 + 2] * dt;
    dust.vel[i * 3 + 1] -= 1.6 * dt;
    dust.vel[i * 3] *= 1 - 1.4 * dt;
    dust.vel[i * 3 + 2] *= 1 - 1.4 * dt;
  }
  dustGeo.attributes.position.needsUpdate = true;
  dustGeo.attributes.aLife.needsUpdate = true;
  dustGeo.attributes.aSize.needsUpdate = true;
}

// ---------------------------------------------------------------- input

const keys = Object.create(null);
window.addEventListener('keydown', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  keys[e.code] = true;
  ensureAudio();
  if (e.code === 'KeyR') regenerate();
  if (e.code === 'KeyG') raysOn = !raysOn;
  if (e.code === 'KeyM') audioMuted = !audioMuted;
  if (e.code === 'KeyH') {
    const hud = document.getElementById('hud'), tag = document.getElementById('seedtag');
    const show = hud.style.display === 'none';
    hud.style.display = show ? '' : 'none';
    tag.style.display = show ? '' : 'none';
  }
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });

let camDist = 170, camDistTarget = 170;
window.addEventListener('wheel', (e) => {
  camDistTarget = clamp(camDistTarget + e.deltaY * 0.08, 55, 320);
}, { passive: true });

function regenerate() {
  worldSeed = (Math.random() * 0x7fffffff) >>> 0;
  buildWorld();
  resetCar();
  document.getElementById('seedtag').textContent = 'seed ' + worldSeed.toString(16);
}
document.getElementById('seedtag').textContent = 'seed ' + worldSeed.toString(16);

// ---------------------------------------------------------------- audio (tiny engine hum)

let actx = null, engOsc1 = null, engOsc2 = null, engGain = null, engFilter = null;
let audioMuted = false;

function ensureAudio() {
  if (actx || audioMuted) return;
  try {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    engGain = actx.createGain(); engGain.gain.value = 0;
    engFilter = actx.createBiquadFilter(); engFilter.type = 'lowpass'; engFilter.frequency.value = 700;
    engOsc1 = actx.createOscillator(); engOsc1.type = 'sawtooth';
    engOsc2 = actx.createOscillator(); engOsc2.type = 'square';
    engOsc1.connect(engFilter); engOsc2.connect(engFilter);
    engFilter.connect(engGain); engGain.connect(actx.destination);
    engOsc1.start(); engOsc2.start();
  } catch { actx = null; }
}

function updateAudio(dt) {
  if (!actx) return;
  if (actx.state === 'suspended') actx.resume();
  const rpm = clamp(Math.abs(car.speed) / 26, 0, 1);
  const thr = (keys.ArrowUp || keys.KeyW) ? 1 : 0;
  const f = 52 + rpm * 150 + thr * 14;
  engOsc1.frequency.setTargetAtTime(f, actx.currentTime, 0.05);
  engOsc2.frequency.setTargetAtTime(f * 0.5 + 3, actx.currentTime, 0.05);
  const vol = audioMuted ? 0 : 0.028 + thr * 0.02 + rpm * 0.018;
  engGain.gain.setTargetAtTime(vol, actx.currentTime, 0.08);
}

// ---------------------------------------------------------------- post-processing

const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, {
  type: THREE.HalfFloatType,
  samples: 4,
}));
composer.addPass(new RenderPass(scene, camera));

const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.45, 0.65, 0.85);
composer.addPass(bloom);

const GodRaysShader = {
  uniforms: {
    tDiffuse: { value: null },
    tMask: { value: null },
    uSun: { value: new THREE.Vector2(0.5, 0.7) },
    uStrength: { value: 0 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform sampler2D tMask;
    uniform vec2 uSun;
    uniform float uStrength;
    varying vec2 vUv;
    const int SAMPLES = 56;
    void main() {
      vec3 base = texture2D(tDiffuse, vUv).rgb;
      if (uStrength < 0.004 || distance(vUv, uSun) < 0.002) {
        gl_FragColor = vec4(base, 1.0);
        return;
      }
      vec2 delta = (uSun - vUv) * (0.5 / float(SAMPLES));
      vec2 uv = vUv;
      float illum = 1.0;
      vec3 acc = vec3(0.0);
      for (int i = 0; i < SAMPLES; i++) {
        uv += delta;
        float m = texture2D(tMask, uv).r;   // 1 = open sky, 0 = occluded
        acc += vec3(1.0, 0.8, 0.55) * m * illum;
        illum *= 0.962;
      }
      acc /= float(SAMPLES);
      float fall = 1.0 - smoothstep(0.15, 1.9, distance(vUv, uSun));
      gl_FragColor = vec4(base + acc * uStrength * fall * 3.0, 1.0);
    }`,
};
const godraysPass = new ShaderPass(GodRaysShader);
composer.addPass(godraysPass);
composer.addPass(new OutputPass());

// quarter-res occlusion mask: black silhouettes on white sky
let raysOn = params.get('rays') !== '0';
let sceneTris = 0;
const maskRT = new THREE.WebGLRenderTarget(1, 1);
const maskBlack = new THREE.MeshBasicMaterial({ color: 0x000000 });
const _v = new THREE.Vector3();
const _camDir = new THREE.Vector3();
let rayStrength = 0;

function renderMask() {
  const hidden = [sky, cloudGroup, lensflare, water, dustPoints];
  const wasVisible = hidden.map((o) => o.visible);
  hidden.forEach((o) => (o.visible = false));
  scene.overrideMaterial = maskBlack;
  const oldClear = renderer.getClearColor(new THREE.Color());
  renderer.setRenderTarget(maskRT);
  renderer.setClearColor(0xffffff, 1);
  renderer.clear();
  renderer.render(scene, camera);
  sceneTris = renderer.info.render.triangles;
  renderer.setRenderTarget(null);
  renderer.setClearColor(oldClear, 1);
  scene.overrideMaterial = null;
  hidden.forEach((o, i) => (o.visible = wasVisible[i]));
}

// ---------------------------------------------------------------- car physics

const WHEEL_R = 0.42;
const ACCEL = 17, REV_ACCEL = 9, MAX_SPEED = 27, MAX_REV = 11;
const DEEP_WATER_H = -2.3;

function syncCarTransform(dt, snap = false) {
  const g = carRig.group;
  g.position.copy(car.pos);
  g.rotation.y = car.heading;

  // sample ground under the four wheel contacts for pitch/roll
  const sinH = Math.sin(car.heading), cosH = Math.cos(car.heading);
  const fx = sinH, fz = cosH;       // forward
  const rx = cosH, rz = -sinH;      // lateral
  const hf = heightAt(car.pos.x + fx * 1.2, car.pos.z + fz * 1.2);
  const hb = heightAt(car.pos.x - fx * 1.2, car.pos.z - fz * 1.2);
  const hr = heightAt(car.pos.x + rx * 0.86, car.pos.z + rz * 0.86);
  const hl = heightAt(car.pos.x - rx * 0.86, car.pos.z - rz * 0.86);
  const hAvg = (hf + hb + hr + hl) / 4;
  car.pos.y = damp(car.pos.y, hAvg, snap ? 1e9 : 14, dt || 0.016);

  const pitchT = Math.atan2(hb - hf, 2.4);
  const rollT = Math.atan2(hr - hl, 1.72);
  car.pitchVis = snap ? pitchT : damp(car.pitchVis, pitchT, 8, dt || 0.016);
  car.rollVis = snap ? rollT : damp(car.rollVis, rollT, 8, dt || 0.016);
  carRig.body.rotation.x = -car.pitchVis;
  carRig.body.rotation.z = car.rollVis;
}

function updateCar(dt) {
  const up = keys.ArrowUp || keys.KeyW;
  const down = keys.ArrowDown || keys.KeyS;
  const left = keys.ArrowLeft || keys.KeyA;
  const right = keys.ArrowRight || keys.KeyD;
  const brake = keys.Space;

  const inWater = heightAt(car.pos.x, car.pos.z) < WATER_Y - 0.25;

  // longitudinal
  let accelInput = 0;
  if (up) { car.speed += ACCEL * dt; accelInput = 1; }
  if (down) {
    if (car.speed > 0.6) car.speed -= 34 * dt;                 // braking
    else car.speed -= REV_ACCEL * dt;                          // reversing
  }
  if (brake) {
    const s = Math.sign(car.speed);
    car.speed -= s * 26 * dt;
    if (Math.sign(car.speed) !== s) car.speed = 0;
  }
  // drag + rolling resistance
  car.speed -= car.speed * (inWater ? 2.4 : 0.55) * dt;
  car.speed -= Math.sign(car.speed) * Math.min(Math.abs(car.speed), 2.2 * dt);
  car.speed = clamp(car.speed, -MAX_REV, MAX_SPEED);
  if (Math.abs(car.speed) < 0.02 && !up && !down) car.speed = 0;

  // steering
  const steerIn = (left ? 1 : 0) - (right ? 1 : 0);
  car.steer = damp(car.steer, steerIn, 10, dt);
  const speedFactor = clamp(car.speed / 9, -1, 1);
  const turnRate = 1.85 * (brake ? 1.55 : 1) * (inWater ? 0.5 : 1);
  car.heading += car.steer * turnRate * speedFactor * dt;

  // integrate with collision probes
  const nx = car.pos.x + Math.sin(car.heading) * car.speed * dt;
  const nz = car.pos.z + Math.cos(car.heading) * car.speed * dt;
  const hNext = heightAt(nx, nz);
  if (hNext < DEEP_WATER_H) {
    car.speed *= -0.25;                                         // bounce off deep water
  } else {
    car.pos.x = nx; car.pos.z = nz;
  }
  // world bounds
  if (Math.abs(car.pos.x) > BOUND) { car.pos.x = clamp(car.pos.x, -BOUND, BOUND); car.speed *= 0.5; }
  if (Math.abs(car.pos.z) > BOUND) { car.pos.z = clamp(car.pos.z, -BOUND, BOUND); car.speed *= 0.5; }

  syncCarTransform(dt);

  // wheel spin + steering visual
  const spin = (car.speed / WHEEL_R) * dt;
  for (const w of carRig.wheels) w.rotation.x += spin;
  for (const p of carRig.steerGroups) p.rotation.y = car.steer * 0.45;

  // dust / spray
  const hard = brake && Math.abs(car.speed) > 4;
  if (Math.abs(car.speed) > 7 || hard) {
    const count = hard ? 5 : Math.abs(car.speed) > 18 ? 3 : 2;
    const bx = car.pos.x - Math.sin(car.heading) * 1.3;
    const bz = car.pos.z - Math.cos(car.heading) * 1.3;
    for (let i = 0; i < count; i++) {
      const side = i % 2 === 0 ? 0.7 : -0.7;
      spawnDust(
        bx + Math.cos(car.heading) * side + (Math.random() - 0.5) * 0.5,
        car.pos.y + 0.25,
        bz - Math.sin(car.heading) * side + (Math.random() - 0.5) * 0.5,
        -Math.sin(car.heading) * car.speed * 0.18 + (Math.random() - 0.5) * 1.5,
        1.2 + Math.random() * 1.6,
        -Math.cos(car.heading) * car.speed * 0.18 + (Math.random() - 0.5) * 1.5,
        2.2 + Math.random() * 2.6,
      );
    }
  }
  dustMat.uniforms.uColor.value.lerp(inWater ? dustColWater : dustColGround, 1 - Math.exp(-6 * dt));

  updateAudio(dt);
}

resetCar();

// ---------------------------------------------------------------- camera rig

// classic iso is 35.264° elevation (?elev=N tilts the rig so you can see sky/flare)
const elevParam = parseFloat(params.get('elev'));
const CAM_EL = THREE.MathUtils.degToRad(Number.isFinite(elevParam) ? clamp(elevParam, 6, 60) : 35.264);
const ISO_DIR = new THREE.Vector3(
  Math.cos(CAM_EL) * Math.SQRT1_2,
  Math.sin(CAM_EL),
  Math.cos(CAM_EL) * Math.SQRT1_2,
).normalize();
const camTarget = car.pos.clone();
camera.position.copy(car.pos).addScaledVector(ISO_DIR, camDist);

function updateCamera(dt) {
  camDist = damp(camDist, camDistTarget, 6, dt);

  // look slightly ahead of travel
  const lead = _v.set(Math.sin(car.heading), 0, Math.cos(car.heading)).multiplyScalar(clamp(car.speed * 0.35, -7, 9));
  const want = new THREE.Vector3().copy(car.pos).add(lead);
  want.y += 1.5;
  camTarget.x = damp(camTarget.x, want.x, 5, dt);
  camTarget.y = damp(camTarget.y, want.y, 5, dt);
  camTarget.z = damp(camTarget.z, want.z, 5, dt);

  const desired = new THREE.Vector3().copy(camTarget).addScaledVector(ISO_DIR, camDist);

  // keep the camera out of hills: walk the iso ray, stop before entering terrain
  const steps = 10;
  for (let i = steps; i >= 1; i--) {
    const t = (i / steps) * camDist;
    const px = camTarget.x + ISO_DIR.x * t;
    const py = camTarget.y + ISO_DIR.y * t;
    const pz = camTarget.z + ISO_DIR.z * t;
    if (heightAt(px, pz) > py + 1.0) {
      desired.set(px, Math.max(py, heightAt(px, pz) + 2.5), pz);
    } else break;
  }
  camera.position.lerp(desired, 1 - Math.exp(-8 * dt));
  camera.lookAt(camTarget);
}

// shadow frustum follows the car, snapped to reduce shimmer
const _snap = new THREE.Vector3();
function updateSunShadow() {
  _snap.set(Math.round(car.pos.x / 4) * 4, 0, Math.round(car.pos.z / 4) * 4);
  sun.position.copy(_snap).addScaledVector(sunVec, 180);
  sun.target.position.copy(_snap);
  sun.target.updateMatrixWorld();
}

// god-ray sun screen position + fade
function updateGodRays(dt) {
  const u = godraysPass.uniforms;
  u.tMask.value = maskRT.texture;
  if (!raysOn) {
    u.uStrength.value = 0;
    return;
  }
  _v.copy(camera.position).addScaledVector(sunVec, 2500).project(camera);
  camera.getWorldDirection(_camDir);
  const facing = _camDir.dot(sunVec);
  // sun is usually above the top of the frame with an iso camera — that's fine,
  // radial streaks still rake in from the clamped off-screen position
  let target = facing > 0.12 && _v.z <= 1 ? 0.9 : 0;
  rayStrength = damp(rayStrength, target, 3, dt);
  u.uSun.value.set(
    clamp(_v.x * 0.5 + 0.5, -0.25, 1.25),
    clamp(_v.y * 0.5 + 0.5, -0.25, 1.25),
  );
  u.uStrength.value = rayStrength * 0.65;
}

// ---------------------------------------------------------------- resize

function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  composer.setSize(w, h);
  const pr = renderer.getPixelRatio();
  maskRT.setSize(Math.max(2, Math.floor(w * pr / 4)), Math.max(2, Math.floor(h * pr / 4)));
}
window.addEventListener('resize', onResize);
onResize();

// ---------------------------------------------------------------- main loop

const clock = new THREE.Clock();
let booted = false;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;

  updateCar(dt);
  updateCamera(dt);
  updateSunShadow();
  updateDust(dt);

  // ambient life
  water.material.uniforms.time.value += dt * 0.45;
  cloudGroup.position.set(camera.position.x, 0, camera.position.z);
  for (const sp of cloudGroup.children) {
    sp.position.x += sp.userData.drift * dt;
    if (sp.position.x > 900) sp.position.x = -900;
  }
  lensflare.position.copy(camera.position).addScaledVector(sunVec, 2200);

  updateGodRays(dt);
  if (raysOn) renderMask();

  composer.render();

  if (!booted) {
    booted = true;
    const boot = document.getElementById('boot');
    boot.style.opacity = '0';
    setTimeout(() => boot.remove(), 700);
  }
}
animate();

// small debug handle for console twiddling
window.__bench = { scene, camera, car, renderer, heightAt, sun, water };

// ?debug=1 → live telemetry in the seed tag
if (new URLSearchParams(location.search).has('debug')) {
  const tag = document.getElementById('seedtag');
  const base = tag.textContent;
  setTimeout(() => {
    tag.textContent = `${base} | car y ${car.pos.y.toFixed(1)} spd ${car.speed.toFixed(1)}`
      + ` | cam ${camera.position.toArray().map((v) => v.toFixed(0)).join(',')}`
      + ` | tris ${sceneTris}`;
  }, 1500);
}

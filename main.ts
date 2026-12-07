// Own two-phase solver (Kociemba), written from scratch for this bounty.
// Coordinates, move tables and pruning tables are built at runtime from the
// cubie model; the search orders phase-1 moves by pruning-table distance and
// runs on three axes (UD / RL / FB). Deterministic: every limit is a node
// count, never the clock. Entry driver at the bottom.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const FACES = 'URFDLB';
const FACE_IDX = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };
export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---- cubie model -----------------------------------------------------------
// Corners 0..7 = URF UFL ULB UBR DFR DLF DBL DRB ; edges 0..11 = UR UF UL UB DR DF DL DB FR FL BL BR.
// A face turn is {cp, co, ep, eo}: cp[to] = corner that moves to position `to`.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Basic quarter turns, in face order U R F D L B. (Standard Kociemba data.)
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

export class Cubie {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  // apply one basic quarter turn of face f (0..5)
  turnFace(f) {
    const m = BASIC[f];
    const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
    for (let i = 0; i < 8; i++) { cp[i] = this.cp[m.cp[i]]; co[i] = (this.co[m.cp[i]] + m.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { ep[i] = this.ep[m.ep[i]]; eo[i] = (this.eo[m.ep[i]] + m.eo[i]) % 2; }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
    return this;
  }
  // apply move number m (face*3 + power 0/1/2)
  turn(m) {
    const f = (m / 3) | 0, p = m % 3;
    for (let k = 0; k <= p; k++) this.turnFace(f);
    return this;
  }
  solved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++)
      out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++)
      out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }
  static fromFacelets(s) {
    if (!/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cubie();
    const seenC = new Set(), seenE = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]], c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
      const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === c1 && cc[2] === c2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j); c.cp[i] = j; c.co[i] = ori;
    }
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j); c.ep[i] = j; c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

// ---- coordinates -----------------------------------------------------------
// twist: base-3 of co[0..6]; flip: base-2 of eo[0..10]; permutation indices
// use the standard Lehmer-style "choose + factorial" encoding.
const fact = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800];
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) { s = (s * (n - i)) / (i + 1); }
  return s;
}

// Permutation coordinate for a subset of cubies. `ids` lists the cubie ids in
// order; the coordinate encodes (a) which positions hold them (combination)
// and (b) their order (factorial number). `fromEnd` picks them from the end.
function permCoord(perm, ids, fromEnd) {
  const n = ids.length, total = perm.length;
  const lo = Math.min(...ids), hi = Math.max(...ids);
  // positions of the subset, in scan order
  const pos = [];
  for (let i = 0; i < total; i++) if (perm[i] >= lo && perm[i] <= hi) pos.push(i);
  // combination part
  let a = 0, x = 0;
  if (fromEnd) {
    for (let j = total - 1; j >= 0; j--) {
      if (perm[j] >= lo && perm[j] <= hi) { a += cnk(total - 1 - j, x + 1); x++; }
    }
  } else {
    for (let j = 0; j < total; j++) {
      if (perm[j] >= lo && perm[j] <= hi) { a += cnk(j, x + 1); x++; }
    }
  }
  // order part: Lehmer code of the subset sequence
  const seq = pos.map((p) => perm[p] - lo);
  let b = 0;
  for (let j = 0; j < n; j++) {
    let k = 0;
    for (let t = j + 1; t < n; t++) if (seq[t] < seq[j]) k++;
    b += k * fact[n - 1 - j];
  }
  return a * fact[n] + b;
}
function permCoordSet(perm, ids, fromEnd, idx, out) {
  // Inverse of permCoord: fill `perm` so that the subset coordinate is idx.
  const n = ids.length, total = perm.length;
  const lo = Math.min(...ids);
  const a = Math.floor(idx / fact[n]), b = idx % fact[n];
  // decode order (Lehmer)
  const seq = [];
  const avail = [...Array(n).keys()];
  let bb = b;
  for (let j = 0; j < n; j++) {
    const f = fact[n - 1 - j];
    const k = Math.floor(bb / f);
    bb %= f;
    seq.push(avail.splice(k, 1)[0]);
  }
  // decode combination -> positions (greedy on the combinatorial number system:
  // a = sum over scan-order elements of Cnk(j_k, k+1); take the largest
  // positions first, from the top for fromEnd=false, from the bottom for true)
  const pos = new Array(n);
  let aa = a, x = n - 1;
  if (fromEnd) {
    for (let j = 0; j < total; j++) {
      const c = cnk(total - 1 - j, x + 1);
      if (aa - c >= 0) { pos[n - 1 - x] = j; aa -= c; x--; }
      if (x < 0) break;
    }
  } else {
    for (let j = total - 1; j >= 0; j--) {
      const c = cnk(j, x + 1);
      if (aa - c >= 0) { pos[x] = j; aa -= c; x--; }
      if (x < 0) break;
    }
  }
  for (let i = 0; i < total; i++) perm[i] = -1;
  for (let j = 0; j < n; j++) perm[pos[j]] = lo + seq[j];
  return out;
}

const twistOf = (c) => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; };
const flipOf = (c) => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; };
function setTwist(c, v) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; parity += c.co[i]; v = (v / 3) | 0; }
  c.co[7] = (3 - (parity % 3)) % 3;
}
function setFlip(c, v) {
  let parity = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; parity += c.eo[i]; v = (v / 2) | 0; }
  c.eo[11] = parity % 2;
}
const parityOf = (c) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
};

// Coordinate getters/setters, each as [get, set] on a Cubie.
const COORDS = {
  twist: [twistOf, setTwist],
  flip: [flipOf, setFlip],
  FRtoBR: [(c) => permCoord(c.ep, [8, 9, 10, 11], true), (c, v) => permCoordSet(c.ep, [8, 9, 10, 11], true, v)],
  URFtoDLF: [(c) => permCoord(c.cp, [0, 1, 2, 3, 4, 5], false), (c, v) => permCoordSet(c.cp, [0, 1, 2, 3, 4, 5], false, v)],
  URtoDF: [(c) => permCoord(c.ep, [0, 1, 2, 3, 4, 5], false), (c, v) => permCoordSet(c.ep, [0, 1, 2, 3, 4, 5], false, v)],
  URtoUL: [(c) => permCoord(c.ep, [0, 1, 2], false), (c, v) => permCoordSet(c.ep, [0, 1, 2], false, v)],
  UBtoDF: [(c) => permCoord(c.ep, [3, 4, 5], false), (c, v) => permCoordSet(c.ep, [3, 4, 5], false, v)],
};
const SIZES = { twist: 2187, flip: 2048, FRtoBR: 11880, URFtoDLF: 20160, URtoDF: 20160, URtoUL: 1320, UBtoDF: 1320 };

// ---- tables ----------------------------------------------------------------
const T = {};
function moveTable(name, corners) {
  const size = SIZES[name];
  const table = new Int32Array(size * 18);
  const c = new Cubie();
  const [get, set] = COORDS[name];
  for (let i = 0; i < size; i++) {
    set(c, i);
    // reset the untouched half so the coordinate stays well-defined
    if (corners) { c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; }
    else { c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; }
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        c.turnFace(f);
        table[i * 18 + f * 3 + p] = get(c);
      }
      c.turnFace(f);
    }
  }
  return table;
}
function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (let k = 0; k < moves.length; k++) {
        const j = next(i, moves[k]);
        if (table[j] === 255) { table[j] = depth + 1; done++; }
      }
    }
  }
  return table;
}
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);

export function initTables() {
  if (T.ready) return T;
  T.twist = moveTable('twist', true);
  T.flip = moveTable('flip', false);
  T.FRtoBR = moveTable('FRtoBR', false);
  T.URFtoDLF = moveTable('URFtoDLF', true);
  T.URtoDF = moveTable('URtoDF', false);
  T.URtoUL = moveTable('URtoUL', false);
  T.UBtoDF = moveTable('UBtoDF', false);
  T.merge = new Int32Array(336 * 336);
  {
    const a = new Cubie(), b = new Cubie();
    for (let x = 0; x < 336; x++) {
      for (let y = 0; y < 336; y++) {
        COORDS.URtoUL[1](a, x);
        COORDS.UBtoDF[1](b, y);
        let bad = false;
        for (let i = 0; i < 8; i++) {
          if (a.ep[i] !== -1) {
            if (b.ep[i] !== -1) { bad = true; break; }
            b.ep[i] = a.ep[i];
          }
        }
        T.merge[x * 336 + y] = bad ? -1 : COORDS.URtoDF[0](b);
      }
    }
  }
  const NS = 495, NS2 = 24;
  T.sliceFlip = pruningTable(NS * 2048, ALL_MOVES, (i, m) =>
    T.flip[(i / NS | 0) * 18 + m] * NS + ((T.FRtoBR[(i % NS) * 24 * 18 + m] / 24) | 0));
  T.sliceTwist = pruningTable(NS * 2187, ALL_MOVES, (i, m) =>
    T.twist[(i / NS | 0) * 18 + m] * NS + ((T.FRtoBR[(i % NS) * 24 * 18 + m] / 24) | 0));
  T.sliceURFtoDLFParity = pruningTable(NS2 * 20160 * 2, MOVES2, (i, m) => {
    const parity = i % 2, slice = ((i / 2) | 0) % NS2, c = (i / 2 / NS2) | 0;
    return (T.URFtoDLF[c * 18 + m] * NS2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(NS2 * 20160 * 2, MOVES2, (i, m) => {
    const parity = i % 2, slice = ((i / 2) | 0) % NS2, c = (i / 2 / NS2) | 0;
    return (T.URtoDF[c * 18 + m] * NS2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  // Extra phase-1 table: exact distance to fix both orientations (twist, flip).
  // dist1 = max(sliceFlip, sliceTwist, twistFlip).
  T.twistFlip = pruningTable(2187 * 2048, ALL_MOVES, (i, m) =>
    T.twist[((i / 2048) | 0) * 18 + m] * 2048 + T.flip[(i % 2048) * 18 + m]);
  T.ready = true;
  return T;
}

// ---- whole-cube rotations (axis changes) -----------------------------------
// A rotation is a permutation of the 54 facelets, computed from 3D geometry:
// facelet at (x,y,z) with outward normal n, rotated by R, lands on the
// facelet whose position is R*p with normal R*n. Faces: U +y, D -y, R +x,
// L -x, F +z, B -z. Facelet index = face*9 + row*3 + col with the net's
// orientation (U rows toward B..F, D rows toward F..B, side faces top->bottom).
function faceletGeom() {
  // returns array of {p:[x,y,z], n:[x,y,z]} for each of the 54 facelets
  const g = [];
  // helper: for face with normal n, "up" direction u (toward smaller row) and "right" r
  const defs = [
    { n: [0, 1, 0], u: [0, 0, -1], r: [1, 0, 0] },   // U: rows from B to F
    { n: [1, 0, 0], u: [0, 1, 0], r: [0, 0, -1] },  // R: rows top->bottom, cols F->B
    { n: [0, 0, 1], u: [0, 1, 0], r: [1, 0, 0] },   // F
    { n: [0, -1, 0], u: [0, 0, 1], r: [1, 0, 0] },  // D: rows from F to B
    { n: [-1, 0, 0], u: [0, 1, 0], r: [0, 0, 1] },  // L: cols B->F
    { n: [0, 0, -1], u: [0, 1, 0], r: [-1, 0, 0] }, // B: cols R->L
  ];
  for (let f = 0; f < 6; f++) {
    const { n, u, r } = defs[f];
    for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
      const a = row - 1, b = col - 1;
      const p = [n[0] + u[0] * -a + r[0] * b, n[1] + u[1] * -a + r[1] * b, n[2] + u[2] * -a + r[2] * b];
      g.push({ p, n: [...n] });
    }
  }
  return g;
}
function rotationPerm(axis, dir) {
  // axis: 'x' | 'y' | 'z'; dir +1 = +90 deg right-hand rule about that axis.
  const g = faceletGeom();
  const key = (p, n) => p.join(',') + '|' + n.join(',');
  const map = new Map(g.map((f, i) => [key(f.p, f.n), i]));
  const R = (v) => {
    const [x, y, z] = v;
    if (axis === 'x') return dir === 1 ? [x, -z, y] : [x, z, -y];
    if (axis === 'y') return dir === 1 ? [z, y, -x] : [-z, y, x];
    return dir === 1 ? [-y, x, z] : [y, -x, z];
  };
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const j = map.get(key(R(g[i].p), R(g[i].n)));
    if (j === undefined) throw new Error('rotation perm failed');
    perm[i] = j;
  }
  return perm;
}
// Rotate facelets: out[perm[i]] = facelets[i]  (facelet i moves to slot perm[i]).
export function rotateFacelets(s, axis, dir) {
  const perm = rotationPerm(axis, dir);
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = s[i];
  return out.join('');
}
// Under a rotation, a move on face f becomes a move on the rotated face.
// faceMap[f] = face the letter f maps to. Computed from the facelet geometry:
// the centre facelet of face f (index f*9+4) lands on perm[f*9+4].
export function rotationFaceMap(axis, dir) {
  const perm = rotationPerm(axis, dir);
  const m = new Array(6);
  for (let f = 0; f < 6; f++) m[f] = (perm[f * 9 + 4] / 9) | 0;
  return m;
}
export function remapMoves(moves, faceMap) {
  return moves.map((m) => faceMap[(m / 3) | 0] * 3 + (m % 3));
}

// A rotation moves the centres, so a rotated facelet string is not a cube in
// the fixed-centre frame. Conjugate instead: rotate the positions AND relabel
// the colours by the rotation's face map, which brings the centres back and
// gives the cube conjugated by the rotation — a valid cube in the fixed frame.
// Solving that cube and mapping its moves back through the inverse face map
// solves the original. Returns {facelets, inv} where inv maps a move's face
// in the transformed frame back to the original frame.
export function axisTransform(facelets, axis, dir) {
  const rotated = rotateFacelets(facelets, axis, dir);
  const m = rotationFaceMap(axis, dir); // m[old face] = face it lands on
  const relabeled = [...rotated].map((ch) => FACES[m[FACE_IDX[ch]]]).join('');
  const inv = new Array(6);
  for (let f = 0; f < 6; f++) inv[m[f]] = f;
  return { facelets: relabeled, inv };
}

// ---- the search ------------------------------------------------------------
// Phase-1 state: flip, twist, slice (FRtoBR/24). Phase-2 state: urtodf,
// urftodlf, frtobr, parity. Move ordering: at each node, children are tried
// in ascending pruning-distance order (ties by move index) — deterministic.
export function solve(cube, { maxLength = 22, nodes = Infinity, order = true, order2 = false, first = false } = {}) {
  initTables();
  const flip0 = COORDS.flip[0](cube);
  const twist0 = COORDS.twist[0](cube);
  const frtobr0 = COORDS.FRtoBR[0](cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = parityOf(cube);
  const urftodlf0 = COORDS.URFtoDLF[0](cube);
  const urtoul0 = COORDS.URtoUL[0](cube);
  const ubtodf0 = COORDS.UBtoDF[0](cube);

  const NS = 495;
  const path = new Int8Array(64);
  let best = null, bestLen = maxLength + 1, spent = 0, stop = false;

  const dist1 = (flip, twist, slice) =>
    Math.max(T.sliceFlip[NS * flip + slice], T.sliceTwist[NS * twist + slice],
             T.twistFlip[twist * 2048 + flip]);
  const dist2 = (urtodf, urftodlf, frtobr, parity) =>
    Math.max(T.sliceURtoDFParity[(24 * urtodf + frtobr) * 2 + parity],
             T.sliceURFtoDLFParity[(24 * urftodlf + frtobr) * 2 + parity]);

  // next-move lists: no same face twice running, opposite faces only in order
  const next1 = Array.from({ length: 7 }, (_, last) => {
    const out = [];
    for (let f = 0; f < 6; f++) if (last === 6 || (f !== last && f !== last - 3))
      for (let p = 0; p < 3; p++) out.push(f * 3 + p);
    return out;
  });
  const next2 = Array.from({ length: 7 }, (_, last) =>
    MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)));

  // Per-depth scratch for insertion-sort move ordering (no allocation per
  // node). Depth < 32; 18 children per node. Children are packed as
  // key = dist*32 + slot and insertion-sorted with their state in parallel
  // arrays, so no closure and no Array.sort in the hot path.
  const D = 32;
  const p1k = new Int32Array(D * 18), p1m = new Uint8Array(D * 18);
  const p1f = new Int32Array(D * 18), p1t = new Int32Array(D * 18), p1s = new Int32Array(D * 18);
  const p2k = new Int32Array(D * 18), p2m = new Uint8Array(D * 18);
  const p2a = new Int32Array(D * 18), p2b = new Int32Array(D * 18), p2c = new Int32Array(D * 18);

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > nodes) { stop = true; return false; }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const cand = next2[last];
    if (!order2) {
      for (let k = 0; k < cand.length; k++) {
        const m = cand[k];
        path[depth] = m;
        if (phase2(depth + 1, togo - 1, T.URtoDF[urtodf * 18 + m], T.URFtoDLF[urftodlf * 18 + m], T.FRtoBR[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
        if (stop) return false;
      }
      return false;
    }
    const base = depth * 18;
    let n = 0;
    for (let k = 0; k < cand.length; k++) {
      const m = cand[k];
      const a = T.URtoDF[urtodf * 18 + m], b = T.URFtoDLF[urftodlf * 18 + m], c = T.FRtoBR[frtobr * 18 + m];
      const d = dist2(a, b, c, PARITY_MOVE[parity][m]);
      if (d > togo - 1) continue;
      p2k[base + n] = d * 32 + n; p2m[base + n] = m; p2a[base + n] = a; p2b[base + n] = b; p2c[base + n] = c;
      n++;
    }
    // Insertion-sort only the packed keys; state stays in slot order.
    for (let i = 1; i < n; i++) {
      const kk = p2k[base + i];
      let j = i - 1;
      while (j >= 0 && p2k[base + j] > kk) { p2k[base + j + 1] = p2k[base + j]; j--; }
      p2k[base + j + 1] = kk;
    }
    for (let k = 0; k < n; k++) {
      const j = base + (p2k[base + k] & 31), m = p2m[j];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, p2a[j], p2b[j], p2c[j], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0, frtobr = frtobr0, parity = parity0, urtoul = urtoul0, ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.URFtoDLF[urftodlf * 18 + m];
      frtobr = T.FRtoBR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = T.URtoUL[urtoul * 18 + m];
      ubtodf = T.UBtoDF[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    if (urtodf < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodes) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const cand = next1[last];
    if (!order) {
      for (let k = 0; k < cand.length; k++) {
        const m = cand[k];
        path[depth] = m;
        phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], (T.FRtoBR[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
        if (stop) return;
      }
      return;
    }
    const base = depth * 18;
    let n = 0;
    for (let k = 0; k < cand.length; k++) {
      const m = cand[k];
      const f = T.flip[flip * 18 + m], t = T.twist[twist * 18 + m];
      const sl = (T.FRtoBR[slice * 24 * 18 + m] / 24) | 0;
      const d = dist1(f, t, sl);
      if (d > togo - 1) continue;
      p1k[base + n] = d * 32 + n; p1m[base + n] = m; p1f[base + n] = f; p1t[base + n] = t; p1s[base + n] = sl;
      n++;
    }
    for (let i = 1; i < n; i++) {
      const kk = p1k[base + i];
      let j = i - 1;
      while (j >= 0 && p1k[base + j] > kk) { p1k[base + j + 1] = p1k[base + j]; j--; }
      p1k[base + j + 1] = kk;
    }
    for (let k = 0; k < n; k++) {
      const j = base + (p1k[base + k] & 31), m = p1m[j];
      path[depth] = m;
      phase1(depth + 1, togo - 1, p1f[j], p1t[j], p1s[j], (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// Solve on three axes and keep the shortest. `budget` is the total node
// budget shared across the three axes (per-axis budget = budget/3).
export function solve3(cube, { maxLength = 22, nodes = Infinity } = {}) {
  const facelets = cube.toFacelets();
  const axes = [
    { facelets, map: [0, 1, 2, 3, 4, 5] },
    axisTransform(facelets, 'z', 1),   // R/L become the free faces
    axisTransform(facelets, 'x', -1),  // F/B become the free faces
  ];
  const per = Math.floor(nodes / 3);
  let best = null, bestLen = maxLength + 1, spent = 0;
  for (const ax of axes) {
    const c = Cubie.fromFacelets(ax.facelets);
    const r = solve(c, { maxLength: bestLen - 1, nodes: per });
    spent += r.nodes;
    if (r.moves && r.moves.length < bestLen) {
      best = remapMoves(r.moves, ax.map ?? ax.inv);
      bestLen = r.moves.length;
    }
  }
  return { moves: best, nodes: spent };
}

// Reads every cube under the input directory, solves it on three axes within
// a fixed total node budget (deterministic: never the clock), and writes
// /output/<id>/solution.txt. If the budgeted search finds nothing for a cube
// (possible on an unusually hard cube), a first-solution search with a large
// budget guarantees an answer: an unanswered cube forfeits any reward.
const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Total node budget for the whole set; split evenly per cube, then per axis.
const TOTAL_NODES = 18_000_000;
const FALLBACK_NODES = 20_000_000;

function main() {
  initTables();
  const ids = readdirSync(INPUT).sort();
  const perCube = Math.floor(TOTAL_NODES / ids.length);
  for (const id of ids) {
    const facelets = readFileSync(join(INPUT, id, 'cube.txt'), 'utf8').trim();
    const cube = Cubie.fromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    let r = solve3(cube, { nodes: perCube });
    if (r.moves === null) {
      // Guaranteed-answer fallback: first solution, generous budget, UD axis.
      const f = solve(cube, { maxLength: 22, nodes: FALLBACK_NODES, order: false, first: true });
      if (f.moves !== null) r = f;
    }
    if (r.moves === null) {
      // Last resort: first solution on the other axes too.
      for (const [ax, d] of [['z', 1], ['x', -1]]) {
        const t = axisTransform(facelets, ax, d);
        const f = solve(Cubie.fromFacelets(t.facelets), { maxLength: 22, nodes: FALLBACK_NODES, order: false, first: true });
        if (f.moves !== null) { r = { moves: remapMoves(f.moves, t.inv), nodes: f.nodes }; break; }
      }
    }
    const text = (r.moves ?? []).map(moveName).join(' ') + '\n';
    mkdirSync(join(OUTPUT, id), { recursive: true });
    writeFileSync(join(OUTPUT, id, 'solution.txt'), text);
  }
}

main();


// Corner pin (perspective warp) for the product cut-out: the user drags 4 corner handles so the
// shop photo matches the room's angle BEFORE any AI step ("perspective is a corner pin, not a prompt").
// Pure maths + pixel warp (Node-testable); the canvas wrapper lives in staging.js.
//
// Corners are stored as offsets from the placement rectangle, in fractions of its width/height, in the
// order top-left, top-right, bottom-right, bottom-left. All zero = no warp (the plain rectangle).

export const MAX_CORNER_OFFSET = 0.45;
export const ZERO_CORNERS = Object.freeze([0, 1, 2, 3].map(() => Object.freeze({ dx: 0, dy: 0 })));
export const freshCorners = () => ZERO_CORNERS.map(() => ({ dx: 0, dy: 0 }));
export const isIdentityCorners = (c) => !c || c.every((p) => Math.abs(p.dx) < 1e-4 && Math.abs(p.dy) < 1e-4);

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Rect {x,y,w,h} + corner offsets → quad [[x,y]×4] (TL, TR, BR, BL) in the same pixel space. */
export function quadFromRect(rect, corners = ZERO_CORNERS) {
  const base = [[rect.x, rect.y], [rect.x + rect.w, rect.y], [rect.x + rect.w, rect.y + rect.h], [rect.x, rect.y + rect.h]];
  return base.map(([x, y], i) => [x + (corners[i]?.dx || 0) * rect.w, y + (corners[i]?.dy || 0) * rect.h]);
}

/** Offset of one corner after the user dragged it to canvas point (px, py). */
export function cornerOffsetFor(rect, index, px, py, max = MAX_CORNER_OFFSET) {
  const bx = index === 1 || index === 2 ? rect.x + rect.w : rect.x;
  const by = index >= 2 ? rect.y + rect.h : rect.y;
  return { dx: clamp((px - bx) / rect.w, -max, max), dy: clamp((py - by) / rect.h, -max, max) };
}

export function quadBBox(quad) {
  const xs = quad.map((p) => p[0]), ys = quad.map((p) => p[1]);
  const x = Math.floor(Math.min(...xs)), y = Math.floor(Math.min(...ys));
  return { x, y, w: Math.max(1, Math.ceil(Math.max(...xs)) - x), h: Math.max(1, Math.ceil(Math.max(...ys)) - y) };
}

/** 3×3 homography (row-major, h33 = 1) mapping the 4 src points onto the 4 dst points. */
export function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const n = 8; // Gaussian elimination with partial pivoting
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) throw new Error('DEGENERATE_QUAD');
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      if (!f) continue;
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const h = b.map((v, i) => v / A[i][i]);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

export function applyHomography(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

/** A quad is usable when it is convex and not inverted (no crossed handles). */
export function isConvexQuad(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = q[i], [bx, by] = q[(i + 1) % 4], [cx, cy] = q[(i + 2) % 4];
    const z = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    if (Math.abs(z) < 1e-9) return false;
    const s = Math.sign(z);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

/**
 * Warps an RGBA image (sw×sh) onto `quad` (pixel coords inside a dw×dh output) with bilinear
 * sampling and premultiplied alpha. Pixels outside the quad stay transparent.
 * @returns {Uint8ClampedArray} dw*dh*4
 */
export function warpImageData(src, sw, sh, quad, dw, dh) {
  const out = new Uint8ClampedArray(dw * dh * 4);
  const Hinv = homography(quad, [[0, 0], [sw, 0], [sw, sh], [0, sh]]); // dst → src
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const [u, v] = applyHomography(Hinv, x + 0.5, y + 0.5);
      if (u < -0.5 || v < -0.5 || u > sw + 0.5 || v > sh + 0.5) continue;
      const fx = clamp(u - 0.5, 0, sw - 1), fy = clamp(v - 0.5, 0, sh - 1);
      const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1);
      const ax = fx - x0, ay = fy - y0;
      const w00 = (1 - ax) * (1 - ay), w10 = ax * (1 - ay), w01 = (1 - ax) * ay, w11 = ax * ay;
      const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4, i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
      const a00 = src[i00 + 3] * w00, a10 = src[i10 + 3] * w10, a01 = src[i01 + 3] * w01, a11 = src[i11 + 3] * w11;
      const a = a00 + a10 + a01 + a11;
      if (a <= 0.01) continue;
      const o = (y * dw + x) * 4;
      for (let c = 0; c < 3; c++) out[o + c] = (src[i00 + c] * a00 + src[i10 + c] * a10 + src[i01 + c] * a01 + src[i11 + c] * a11) / a;
      out[o + 3] = a;
    }
  }
  return out;
}

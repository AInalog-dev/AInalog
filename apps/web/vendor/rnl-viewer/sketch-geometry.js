// Pure geometry, budget helpers, and layer color mapping shared by the canvas sketch tools,
// comment mark renderer, and image export. Coordinates are in scene units (y up).

export const MAX_MARKS_PER_COMMENT = 1024;
export const MAX_POINTS_PER_STROKE = 4096;
export const MAX_POINTS_PER_COMMENT = 32768;

export const LAYER_PALETTE = Object.freeze({
  purple: Object.freeze({
    light: "#7048e8",
    dark: "#9775fa",
    fillLight: "rgba(112, 72, 232, 0.12)",
    fillDark: "rgba(151, 117, 250, 0.18)",
  }),
  red: Object.freeze({
    light: "#d6334c",
    dark: "#ff6b7f",
    fillLight: "rgba(214, 51, 76, 0.12)",
    fillDark: "rgba(255, 107, 127, 0.18)",
  }),
  orange: Object.freeze({
    light: "#d96b00",
    dark: "#ffa94d",
    fillLight: "rgba(217, 107, 0, 0.12)",
    fillDark: "rgba(255, 169, 77, 0.18)",
  }),
  blue: Object.freeze({
    light: "#0b7285",
    dark: "#3bc9db",
    fillLight: "rgba(11, 114, 133, 0.12)",
    fillDark: "rgba(59, 201, 219, 0.18)",
  }),
  green: Object.freeze({
    light: "#2b8a3e",
    dark: "#69db7c",
    fillLight: "rgba(43, 138, 62, 0.12)",
    fillDark: "rgba(105, 219, 124, 0.18)",
  }),
});

/** Canonical palette key for a comment layer; unknown or custom names fall back to purple. */
export function layerKey(name) {
  return Object.hasOwn(LAYER_PALETTE, name) ? name : "purple";
}

export function layerColor(name, dark = false) {
  const entry = LAYER_PALETTE[layerKey(name)];
  return dark ? entry.dark : entry.light;
}

export function layerFill(name, dark = false) {
  const entry = LAYER_PALETTE[layerKey(name)];
  return dark ? entry.fillDark : entry.fillLight;
}

/** Round to at most two decimal places, never emitting -0. */
export function roundCoord(value) {
  return Math.round(value * 100) / 100 + 0;
}

export function roundPoint([x, y]) {
  return [roundCoord(x), roundCoord(y)];
}

export function countMarkPoints(marks) {
  let total = 0;
  for (const mark of marks) total += mark.points?.length ?? 0;
  return total;
}

export function pointToSegmentDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function cross(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment(p, a, b) {
  return p[0] >= Math.min(a[0], b[0]) - 1e-12 && p[0] <= Math.max(a[0], b[0]) + 1e-12
    && p[1] >= Math.min(a[1], b[1]) - 1e-12 && p[1] <= Math.max(a[1], b[1]) + 1e-12;
}

function segmentsIntersect(a, b, c, d) {
  const o1 = cross(a, b, c);
  const o2 = cross(a, b, d);
  const o3 = cross(c, d, a);
  const o4 = cross(c, d, b);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    return true;
  }
  if (Math.abs(o1) <= 1e-12 && onSegment(c, a, b)) return true;
  if (Math.abs(o2) <= 1e-12 && onSegment(d, a, b)) return true;
  if (Math.abs(o3) <= 1e-12 && onSegment(a, c, d)) return true;
  if (Math.abs(o4) <= 1e-12 && onSegment(b, c, d)) return true;
  return false;
}

export function segmentToSegmentDist(a, b, c, d) {
  if (segmentsIntersect(a, b, c, d)) return 0;
  return Math.min(
    pointToSegmentDist(a, c, d),
    pointToSegmentDist(b, c, d),
    pointToSegmentDist(c, a, b),
    pointToSegmentDist(d, a, b),
  );
}

function pointToSegmentDistSq(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ux = p[0] - a[0], uy = p[1] - a[1];
    return ux * ux + uy * uy;
  }
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  const ux = p[0] - (a[0] + t * dx);
  const uy = p[1] - (a[1] + t * dy);
  return ux * ux + uy * uy;
}

/** Iterative Ramer-Douglas-Peucker polyline simplification (stack-safe and balanced on ties). */
export function simplifyRdp(points, epsilon) {
  const n = points.length;
  if (n <= 2) return points.slice();
  if (!(epsilon > 0)) return points.slice();
  const epsSq = epsilon * epsilon;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [start, end] = stack.pop();
    if (end - start <= 1) continue;
    let best = -1;
    let maxDistSq = -1;
    const mid = (start + end) >> 1;
    const a = points[start];
    const b = points[end];
    for (let i = start + 1; i < end; i++) {
      const distSq = pointToSegmentDistSq(points[i], a, b);
      if (distSq > maxDistSq + 1e-12
          || (Math.abs(distSq - maxDistSq) <= 1e-12 && best >= 0 && Math.abs(i - mid) < Math.abs(best - mid))) {
        maxDistSq = distSq;
        best = i;
      }
    }
    if (best > start && maxDistSq > epsSq) {
      keep[best] = 1;
      stack.push([start, best], [best, end]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(points[i]);
  return out;
}

function dedupeRounded(points) {
  const out = [];
  for (const p of points) {
    const r = roundPoint(p);
    const prev = out[out.length - 1];
    if (!prev || prev[0] !== r[0] || prev[1] !== r[1]) out.push(r);
  }
  return out;
}

function capPointCount(points, maxPoints) {
  if (points.length <= maxPoints) return points;
  const cap = Math.max(2, maxPoints);
  const out = [points[0]];
  const last = points.length - 1;
  for (let i = 1; i < cap - 1; i++) {
    const idx = Math.round((i * last) / (cap - 1));
    const pt = points[idx];
    const prev = out[out.length - 1];
    if (pt[0] !== prev[0] || pt[1] !== prev[1]) out.push(pt);
  }
  const end = points[last];
  const prev = out[out.length - 1];
  if (end[0] !== prev[0] || end[1] !== prev[1] || out.length === 1) out.push(end);
  return out;
}

/**
 * Convert raw scene-space pointer samples into a rounded, simplified @LINE(cap="round", join="round")
 * mark expressed relative to `origin`. Single taps collapse to a 2-point round dot [(x, y), (x, y)].
 */
export function buildStrokeMark(rawScenePoints, {
  origin = [0, 0],
  tolerance = 0.05,
  maxPoints = MAX_POINTS_PER_STROKE,
} = {}) {
  if (!rawScenePoints?.length) return null;
  const [ox, oy] = origin;
  const rel = [];
  for (const [x, y] of rawScenePoints) {
    const rx = x - ox;
    const ry = y - oy;
    const prev = rel[rel.length - 1];
    if (!prev || Math.hypot(rx - prev[0], ry - prev[1]) > 1e-9) rel.push([rx, ry]);
  }
  if (!rel.length) return null;
  if (rel.length === 1) {
    const dot = roundPoint(rel[0]);
    return { kind: "LINE", points: [dot, dot], text: null, params: { cap: "round", join: "round" } };
  }
  const limit = Math.max(2, Math.min(MAX_POINTS_PER_STROKE, maxPoints));
  let eps = Math.max(0, tolerance);
  let pts = dedupeRounded(simplifyRdp(rel, eps));
  for (let attempt = 0; pts.length > limit && attempt < 12; attempt++) {
    eps = Math.max(eps, 0.01) * 2;
    pts = dedupeRounded(simplifyRdp(pts, eps));
  }
  if (pts.length > limit) pts = capPointCount(pts, limit);
  if (pts.length === 1) pts = [pts[0], pts[0]];
  return { kind: "LINE", points: pts, text: null, params: { cap: "round", join: "round" } };
}

export function cubicAt(p0, p1, p2, p3, t) {
  const s = 1 - t;
  const s2 = s * s;
  const t2 = t * t;
  return [
    s2 * s * p0[0] + 3 * s2 * t * p1[0] + 3 * s * t2 * p2[0] + t2 * t * p3[0],
    s2 * s * p0[1] + 3 * s2 * t * p1[1] + 3 * s * t2 * p2[1] + t2 * t * p3[1],
  ];
}

function segmentHitsTrail(a, b, trail, radius) {
  if (!trail.length) return false;
  if (trail.length === 1) return pointToSegmentDist(trail[0], a, b) <= radius;
  const minX = Math.min(a[0], b[0]) - radius;
  const maxX = Math.max(a[0], b[0]) + radius;
  const minY = Math.min(a[1], b[1]) - radius;
  const maxY = Math.max(a[1], b[1]) + radius;
  for (let j = 0; j < trail.length - 1; j++) {
    const c = trail[j];
    const d = trail[j + 1];
    if (Math.max(c[0], d[0]) < minX || Math.min(c[0], d[0]) > maxX
        || Math.max(c[1], d[1]) < minY || Math.min(c[1], d[1]) > maxY) {
      continue;
    }
    if (segmentToSegmentDist(a, b, c, d) <= radius) return true;
  }
  return false;
}

function cubicHitsTrail(p0, p1, p2, p3, trail, radius) {
  if (!trail.length) return false;
  let tMinX = Infinity, tMinY = Infinity, tMaxX = -Infinity, tMaxY = -Infinity;
  for (const [tx, ty] of trail) {
    if (tx < tMinX) tMinX = tx;
    if (tx > tMaxX) tMaxX = tx;
    if (ty < tMinY) tMinY = ty;
    if (ty > tMaxY) tMaxY = ty;
  }
  // Adaptive De Casteljau hit-test only (output keeps exact original 4 control points).
  // A cubic's distance to chord (a, d) is bounded by 0.75 * max(dist(b, ad), dist(c, ad)),
  // so tol = 0.1 * radius keeps chord deviation <= 0.075 * radius (~0.75px at 10px eraser).
  const tol = Math.max(1e-4, radius * 0.1);
  const tolSq = tol * tol;
  const MAX_DEPTH = 12;
  const stack = [[p0, p1, p2, p3, 0]];
  while (stack.length) {
    const [a, b, c, d, depth] = stack.pop();
    const minX = Math.min(a[0], b[0], c[0], d[0]) - radius;
    const maxX = Math.max(a[0], b[0], c[0], d[0]) + radius;
    if (maxX < tMinX || minX > tMaxX) continue;
    const minY = Math.min(a[1], b[1], c[1], d[1]) - radius;
    const maxY = Math.max(a[1], b[1], c[1], d[1]) + radius;
    if (maxY < tMinY || minY > tMaxY) continue;

    if (depth >= MAX_DEPTH
        || Math.max(pointToSegmentDistSq(b, a, d), pointToSegmentDistSq(c, a, d)) <= tolSq) {
      if (segmentHitsTrail(a, d, trail, radius)) return true;
      continue;
    }
    const ab = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    const bc = [(b[0] + c[0]) * 0.5, (b[1] + c[1]) * 0.5];
    const cd = [(c[0] + d[0]) * 0.5, (c[1] + d[1]) * 0.5];
    const abc = [(ab[0] + bc[0]) * 0.5, (ab[1] + bc[1]) * 0.5];
    const bcd = [(bc[0] + cd[0]) * 0.5, (bc[1] + cd[1]) * 0.5];
    const mid = [(abc[0] + bcd[0]) * 0.5, (abc[1] + bcd[1]) * 0.5];
    stack.push([mid, bcd, cd, d, depth + 1], [a, ab, abc, mid, depth + 1]);
  }
  return false;
}

/**
 * Segment-level eraser on local-offset marks (relative to the comment's origin).
 * - LINE: tests each segment (p_i, p_{i+1}); hit segments are removed and surviving contiguous runs
 *   keep exact original vertices with zero inserted points. Single-segment lines vanish completely.
 * - BEZIER: tests each cubic segment (4 points, stride 3) via sampling; hit segments are removed
 *   and surviving contiguous runs keep exact original control points with zero subdivision.
 * - All other marks and untouched strokes are returned unchanged by reference.
 */
export function eraseMarks(marks, eraserTrail, radius) {
  if (!marks?.length || !eraserTrail?.length || !(radius >= 0)) {
    return { marks: marks ?? [], changed: false };
  }
  let changed = false;
  const out = [];
  for (const mark of marks) {
    if (mark.kind === "LINE" && mark.points.length >= 2) {
      const pts = mark.points;
      const segCount = pts.length - 1;
      const hit = new Uint8Array(segCount);
      let anyHit = false;
      for (let i = 0; i < segCount; i++) {
        if (segmentHitsTrail(pts[i], pts[i + 1], eraserTrail, radius)) {
          hit[i] = 1;
          anyHit = true;
        }
      }
      if (!anyHit) {
        out.push(mark);
        continue;
      }
      changed = true;
      let runStart = -1;
      for (let i = 0; i <= segCount; i++) {
        if (i < segCount && !hit[i]) {
          if (runStart < 0) runStart = i;
        } else if (runStart >= 0) {
          out.push({
            kind: "LINE",
            points: pts.slice(runStart, i + 1),
            text: mark.text ?? null,
            params: mark.params ?? {},
          });
          runStart = -1;
        }
      }
    } else if (mark.kind === "BEZIER" && mark.points.length >= 4) {
      const pts = mark.points;
      const segCount = Math.floor((pts.length - 1) / 3);
      if (segCount < 1) {
        out.push(mark);
        continue;
      }
      const hit = new Uint8Array(segCount);
      let anyHit = false;
      for (let s = 0; s < segCount; s++) {
        const base = s * 3;
        if (cubicHitsTrail(pts[base], pts[base + 1], pts[base + 2], pts[base + 3], eraserTrail, radius)) {
          hit[s] = 1;
          anyHit = true;
        }
      }
      if (!anyHit) {
        out.push(mark);
        continue;
      }
      changed = true;
      let runStart = -1;
      for (let s = 0; s <= segCount; s++) {
        if (s < segCount && !hit[s]) {
          if (runStart < 0) runStart = s;
        } else if (runStart >= 0) {
          out.push({
            kind: "BEZIER",
            points: pts.slice(runStart * 3, s * 3 + 1),
            text: mark.text ?? null,
            params: mark.params ?? {},
          });
          runStart = -1;
        }
      }
    } else {
      out.push(mark);
    }
  }
  return { marks: changed ? out : marks, changed };
}

function numParam(mark, name) {
  const v = Number(mark.params?.[name]);
  return Number.isFinite(v) ? v : null;
}

function addBezierExtrema(p0, p1, p2, p3, add) {
  add(p0);
  add(p3);
  for (let axis = 0; axis < 2; axis++) {
    const a = p3[axis] - 3 * p2[axis] + 3 * p1[axis] - p0[axis];
    const b = 2 * (p2[axis] - 2 * p1[axis] + p0[axis]);
    const c = p1[axis] - p0[axis];
    const d = b * b - 4 * a * c;
    if (d < 0) continue;
    const roots = Math.abs(a) < 1e-12
      ? (Math.abs(b) < 1e-12 ? [] : [-c / b])
      : [(-b - Math.sqrt(d)) / (2 * a), (-b + Math.sqrt(d)) / (2 * a)];
    for (const t of roots) {
      if (t > 0 && t < 1) add(cubicAt(p0, p1, p2, p3, t));
    }
  }
}

function addArcExtrema(a, b, c, add) {
  add(a);
  add(c);
  const det = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(det) < 1e-9) {
    add(b);
    return;
  }
  const sq = ([x, y]) => x * x + y * y;
  const cx = (sq(a) * (b[1] - c[1]) + sq(b) * (c[1] - a[1]) + sq(c) * (a[1] - b[1])) / det;
  const cy = (sq(a) * (c[0] - b[0]) + sq(b) * (a[0] - c[0]) + sq(c) * (b[0] - a[0])) / det;
  const r = Math.hypot(a[0] - cx, a[1] - cy);
  const tau = 2 * Math.PI;
  const rem = (v) => ((v % tau) + tau) % tau;
  const angle = ([x, y]) => Math.atan2(y - cy, x - cx);
  const start = angle(a);
  let sweep = rem(angle(c) - start);
  if (rem(angle(b) - start) > sweep) sweep -= tau;
  const sign = sweep >= 0 ? 1 : -1;
  const span = Math.abs(sweep);
  const cardinals = [[cx + r, cy], [cx, cy + r], [cx - r, cy], [cx, cy - r]];
  cardinals.forEach((pt, k) => {
    const delta = rem((k * Math.PI / 2 - start) * sign);
    if (delta <= span) add(pt);
  });
}

/**
 * Scene-space bounding box [xMin, yMin, xMax, yMax] (y up) of `marks` offset by `origin`,
 * matching rnl_view::review::geometry::bounds. Returns null when no mark has geometry.
 */
export function marksBounds(marks, origin = [0, 0]) {
  if (!marks?.length || !origin) return null;
  const [ox, oy] = origin;
  let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
  const add = ([x, y]) => {
    const ax = x + ox;
    const ay = y + oy;
    if (!Number.isFinite(ax) || !Number.isFinite(ay)) return;
    if (ax < xMin) xMin = ax;
    if (ay < yMin) yMin = ay;
    if (ax > xMax) xMax = ax;
    if (ay > yMax) yMax = ay;
  };
  for (const m of marks) {
    const pts = m.points ?? [];
    if (!pts.length) continue;
    if (m.kind === "CIRCLE") {
      const r = numParam(m, "radius");
      if (r !== null) {
        const ar = Math.abs(r);
        for (const [cx, cy] of pts) { add([cx - ar, cy - ar]); add([cx + ar, cy + ar]); }
      } else if (pts.length >= 2) {
        const ar = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
        add([pts[0][0] - ar, pts[0][1] - ar]);
        add([pts[0][0] + ar, pts[0][1] + ar]);
      }
    } else if (m.kind === "RECTANGLE" || m.kind === "ELLIPSE") {
      const w = numParam(m, "width");
      const h = numParam(m, "height");
      if (w !== null && h !== null) {
        const hw = Math.abs(w) / 2, hh = Math.abs(h) / 2;
        for (const [cx, cy] of pts) { add([cx - hw, cy - hh]); add([cx + hw, cy + hh]); }
      } else if (pts.length >= 2) {
        add(pts[0]);
        add(pts[1]);
      }
    } else if (m.kind === "BEZIER") {
      for (let i = 0; i + 3 < pts.length; i += 3) {
        addBezierExtrema(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], add);
      }
    } else if (m.kind === "ARC" && pts.length >= 3) {
      addArcExtrema(pts[0], pts[1], pts[2], add);
    } else {
      for (const p of pts) add(p);
    }
  }
  return xMin <= xMax && yMin <= yMax ? [xMin, yMin, xMax, yMax] : null;
}

/** Whether a comment's marks represent freehand ink strokes (for corner badge placement). */
export function isSketchComment(comment) {
  if (!comment?.marks?.length) return false;
  return comment.marks.some((m) => (m.kind === "LINE" && !m.params?.arrow) || m.kind === "BEZIER");
}

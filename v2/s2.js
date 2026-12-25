import { r1, s1, s2 } from 's2js';

// Keep the 64-bit cell ID as text across JSON boundaries. Leaflet expects each corner
// in latitude, longitude order.
export function makeCell(id) {
  const cell = s2.Cell.fromCellID(id);
  const corners = [];
  for (let i = 0; i < 4; i += 1) {
    const ll = s2.LatLng.fromPoint(cell.vertex(i));
    corners.push([ll.lat * 180 / Math.PI, ll.lng * 180 / Math.PI]);
  }
  const center = s2.LatLng.fromPoint(cell.center());
  return {
    id: String(id), token: s2.cellid.toToken(id), level: s2.cellid.level(id),
    center: [center.lat * 180 / Math.PI, center.lng * 180 / Math.PI], corners,
  };
}

// Use the level 14 ancestor so every stop in the same showcase cell shares one lookup
// key.
export function tokenFor(lat, lng) {
  const id = s2.cellid.parent(s2.cellid.fromLatLng(s2.LatLng.fromDegrees(Number(lat), Number(lng))), 14);
  return s2.cellid.toToken(id);
}

const EARTH_METERS = 6371008.8;

function haversine(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLng = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_METERS * Math.asin(Math.sqrt(Math.min(1, h)));
}

// Cover a spherical radius with each level 14 S2 cell that intersects it.
// The final decision uses S2's exact point-to-cell distance, represented as a
// squared chord length, rather than a screen-space polygon approximation.
export function cellsTouchingCircle(lat, lng, radiusMeters = 2000) {
  const origin = [Number(lat), Number(lng)];
  const radius = Number(radiusMeters);
  const originLatLng = s2.LatLng.fromDegrees(...origin);
  const originPoint = s2.Point.fromLatLng(originLatLng);
  const originId = s2.cellid.parent(s2.cellid.fromLatLng(originLatLng), 14);
  const queue = [originId];
  const queued = new Set([String(originId)]);
  const included = [];
  const centerToken = s2.cellid.toToken(originId);
  // The extra 3 km bounds the neighbor walk. A cell center may lie outside the radius
  // even when its edge touches the circle.
  const searchLimit = radius + 3000;
  // Allow one centimeter for rounding at a tangent before converting the angle to a
  // squared chord on the unit sphere.
  const radiusRadians = (radius + 0.01) / EARTH_METERS;
  const maximumChordSquared = (2 * Math.sin(radiusRadians / 2)) ** 2;

  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const id = queue[cursor];
    const cell = makeCell(id);
    const centerDistance = haversine(origin, cell.center);
    if (centerDistance > searchLimit) continue;
    const distanceChordSquared = s2.Cell.fromCellID(id).distance(originPoint);
    if (distanceChordSquared <= maximumChordSquared) {
      included.push({ ...cell, isCenter: cell.token === centerToken, centerDistanceMeters: Math.round(centerDistance) });
    }
    for (const neighborId of s2.cellid.allNeighbors(id, 14)) {
      const key = String(neighborId);
      if (!queued.has(key)) { queued.add(key); queue.push(neighborId); }
    }
  }
  return included.sort((a, b) => Number(b.isCenter) - Number(a.isCenter) || a.centerDistanceMeters - b.centerDistanceMeters);
}

export function cellsForBounds(bounds, maxCells = 3000) {
  const rad = Math.PI / 180;
  const south = Math.max(-85.051129, Number(bounds.south));
  const north = Math.min(85.051129, Number(bounds.north));
  const west = Number(bounds.west);
  const east = Number(bounds.east);
  const longitudeSpan = east - west;
  if (!(north > south) || !(longitudeSpan > 0) || longitudeSpan >= 120) return { cells: [], tooMany: true, estimatedCells: Infinity };
  const area = EARTH_METERS ** 2 * (Math.sin(north * rad) - Math.sin(south * rad)) * (longitudeSpan * rad);
  // Estimate grid cost before enumerating cells. Six cube faces each split four ways per
  // level. Actual cell areas vary.
  const averageLevel14Area = (4 * Math.PI * EARTH_METERS ** 2) / (6 * (4 ** 14));
  const estimatedCells = Math.ceil(area / averageLevel14Area);
  if (estimatedCells > maxCells * 0.6) return { cells: [], tooMany: true, estimatedCells };

  // Leaflet can report longitudes beyond a single world copy. Normalize the endpoints
  // after measuring the visible span.
  const normalizeLongitude = degree => {
    let value = degree % 360;
    if (value > 180) value -= 360;
    if (value < -180) value += 360;
    return value * rad;
  };
  const lngInterval = s1.Interval.fromEndpoints(normalizeLongitude(west), normalizeLongitude(east));
  const region = new s2.Rect(new r1.Interval(south * rad, north * rad), lngInterval);
  const coverer = new s2.RegionCoverer({ minLevel: 14, maxLevel: 14, levelMod: 1, maxCells });
  const ids = coverer.covering(region);
  if (ids.length > maxCells) return { cells: [], tooMany: true, estimatedCells: ids.length };
  const cells = Array.from(ids, id => ({ ...makeCell(id), isCenter: false }));
  return { cells, tooMany: false, estimatedCells: cells.length };
}

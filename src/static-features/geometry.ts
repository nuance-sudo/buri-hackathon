export type Point = readonly [longitude: number, latitude: number];

const COLS_PER_DEGREE = 320;
const ROWS_PER_DEGREE = 480;
const WGS84_A = 6_378_137;
const WGS84_E2 = 0.0066943799901413165;
// The publisher stores coordinates as single-precision floats.
const KML_ROUNDING_DEGREES = 0.00002;

function gridCell(col: number, row: number) {
  const quadrant = (x: number, y: number) => 1 + x + 2 * y;
  const code = [
    String(Math.floor(row / 320)).padStart(2, "0"),
    String(Math.floor(col / 320) - 100).padStart(2, "0"),
    Math.floor(row / 40) % 8, Math.floor(col / 40) % 8,
    Math.floor(row / 4) % 10, Math.floor(col / 4) % 10,
    quadrant(Math.floor(col / 2) % 2, Math.floor(row / 2) % 2),
    quadrant(col % 2, row % 2),
  ].join("");
  return {
    code,
    centerLongitude: (col + 0.5) / COLS_PER_DEGREE,
    centerLatitude: (row + 0.5) / ROWS_PER_DEGREE,
  };
}

export function meshFromRing(ring: Point[]) {
  if (ring.length !== 5 || ring[0][0] !== ring[4][0] || ring[0][1] !== ring[4][1]) {
    throw new Error("Expected a closed rectangular 250 m mesh ring");
  }
  if (ring.some(([lon, lat]) => !Number.isFinite(lon) || !Number.isFinite(lat))) {
    throw new Error("Non-finite KML coordinate");
  }
  const west = Math.min(...ring.map(([lon]) => lon));
  const south = Math.min(...ring.map(([, lat]) => lat));
  const col = Math.round(west * COLS_PER_DEGREE);
  const row = Math.round(south * ROWS_PER_DEGREE);
  const corners = ring.slice(0, 4).map(([lon, lat]) => {
    const x = Math.round(lon * COLS_PER_DEGREE);
    const y = Math.round(lat * ROWS_PER_DEGREE);
    if (x < col || x > col + 1 || y < row || y > row + 1 ||
        Math.abs(lon - x / COLS_PER_DEGREE) > KML_ROUNDING_DEGREES ||
        Math.abs(lat - y / ROWS_PER_DEGREE) > KML_ROUNDING_DEGREES) {
      throw new Error(`KML vertex is off the 250 m grid: ${lon},${lat}`);
    }
    return [x, y] as const;
  });
  if (new Set(corners.map(String)).size !== 4 || corners.some(([x, y], i) => {
    const [nextX, nextY] = corners[(i + 1) % 4];
    return Math.abs(x - nextX) + Math.abs(y - nextY) !== 1;
  })) throw new Error("Expected four consecutive mesh corners");
  return gridCell(col, row);
}

// Integral of the circle height from x=0 to x, on the upper half plane.
function circleIntegral(x: number, radius: number) {
  return (x * Math.sqrt(Math.max(0, radius * radius - x * x)) +
    radius * radius * Math.asin(x / radius)) / 2;
}

// Signed disk area from the origin to (x,y), for inclusion-exclusion.
function diskPrimitive(x: number, y: number, radius: number) {
  const width = Math.min(Math.abs(x), radius);
  const height = Math.min(Math.abs(y), radius);
  const flat = Math.min(width, Math.sqrt(radius * radius - height * height));
  return Math.sign(x) * Math.sign(y) *
    (flat * height + circleIntegral(width, radius) - circleIntegral(flat, radius));
}

export function circleRectangleArea(west: number, south: number, east: number, north: number, radius: number) {
  const nearX = Math.max(west, -east, 0);
  const nearY = Math.max(south, -north, 0);
  if (nearX ** 2 + nearY ** 2 >= radius ** 2) return 0;
  const rectangleArea = (east - west) * (north - south);
  const farX = Math.max(Math.abs(west), Math.abs(east));
  const farY = Math.max(Math.abs(south), Math.abs(north));
  if (farX ** 2 + farY ** 2 <= radius ** 2) return rectangleArea;
  const area = diskPrimitive(east, north, radius) - diskPrimitive(west, north, radius) -
    diskPrimitive(east, south, radius) + diskPrimitive(west, south, radius);
  return Math.max(0, Math.min(rectangleArea, area));
}

export function metersPerDegree(latitude: number) {
  // WGS84 tangent-plane scales frozen at the camera latitude.
  const radians = Math.PI / 180;
  const lat = latitude * radians;
  const scale = Math.sqrt(1 - WGS84_E2 * Math.sin(lat) ** 2);
  return {
    xScale: radians * WGS84_A * Math.cos(lat) / scale,
    yScale: radians * WGS84_A * (1 - WGS84_E2) / scale ** 3,
  };
}

export function circleMeshes(longitude: number, latitude: number, radius: number) {
  const { xScale, yScale } = metersPerDegree(latitude);
  const firstCol = Math.floor((longitude - radius / xScale) * COLS_PER_DEGREE);
  const lastCol = Math.floor((longitude + radius / xScale) * COLS_PER_DEGREE);
  const firstRow = Math.floor((latitude - radius / yScale) * ROWS_PER_DEGREE);
  const lastRow = Math.floor((latitude + radius / yScale) * ROWS_PER_DEGREE);
  const meshArea = xScale / COLS_PER_DEGREE * (yScale / ROWS_PER_DEGREE);
  const meshes = [];
  for (let col = firstCol; col <= lastCol; col++) {
    const west = (col / COLS_PER_DEGREE - longitude) * xScale;
    const east = ((col + 1) / COLS_PER_DEGREE - longitude) * xScale;
    for (let row = firstRow; row <= lastRow; row++) {
      const south = (row / ROWS_PER_DEGREE - latitude) * yScale;
      const north = ((row + 1) / ROWS_PER_DEGREE - latitude) * yScale;
      const area = circleRectangleArea(west, south, east, north, radius);
      if (area > 0) meshes.push({ code: gridCell(col, row).code, area, weight: Math.min(1, area / meshArea) });
    }
  }
  return meshes;
}

type Position = readonly [number, number];
const EARTH_RADIUS = 6_371_008.8;
const RADIANS = Math.PI / 180;

export function straightLineRing([lon, lat]: Position, radius: number, sides = 64): [number, number][] {
  const arc = radius / EARTH_RADIUS;
  const latitude = lat * RADIANS;
  const ring = Array.from({ length: sides }, (_, index): [number, number] => {
    const bearing = 2 * Math.PI * index / sides;
    const target = Math.asin(Math.sin(latitude) * Math.cos(arc) + Math.cos(latitude) * Math.sin(arc) * Math.cos(bearing));
    const longitude = lon + Math.atan2(Math.sin(bearing) * Math.sin(arc) * Math.cos(latitude),
      Math.cos(arc) - Math.sin(latitude) * Math.sin(target)) / RADIANS;
    return [longitude, target / RADIANS];
  });
  return [...ring, ring[0]];
}

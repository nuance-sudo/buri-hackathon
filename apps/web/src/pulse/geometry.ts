export type Position = [number, number];
type Site = { longitude: number; latitude: number };

export type MapFocus = { center: Position; zoom?: number; drawer?: boolean };

// Centre on the cluster of cameras, so an outlying site does not pull the view away from the station.
export function areaCamera(sites: readonly (Site & { areaId: string })[], areaId: string) {
  const members = sites.filter(site => site.areaId === areaId);
  if (!members.length) return undefined;
  const longitude = members.reduce((sum, site) => sum + site.longitude, 0) / members.length;
  const latitude = members.reduce((sum, site) => sum + site.latitude, 0) / members.length;
  return { center: [longitude, latitude] as Position, zoom: 16.2 };
}

export function mapCamera(sites: readonly Site[]) {
  if (!sites.length) return { center: [137.21325, 36.69325] as Position, bounds: undefined };
  const west = Math.min(...sites.map((site) => site.longitude));
  const east = Math.max(...sites.map((site) => site.longitude));
  const south = Math.min(...sites.map((site) => site.latitude));
  const north = Math.max(...sites.map((site) => site.latitude));
  const center: Position = [(west + east) / 2, (south + north) / 2];
  const bounds: [Position, Position] = [[west, south], [east, north]];
  return { center, bounds };
}

export function metersRing([lon, lat]: Position, radius: number, sides = 64): Position[] {
  const dx = radius / (111_320 * Math.cos(lat * Math.PI / 180));
  const dy = radius / 110_574;
  const ring: Position[] = Array.from({ length: sides }, (_, index) => {
    const angle = index * Math.PI * 2 / sides;
    return [lon + dx * Math.cos(angle), lat + dy * Math.sin(angle)];
  });
  return [...ring, ring[0]];
}

export function meshRing(lon: number, lat: number): Position[] {
  // JIS X 0410 quarter mesh: 11.25 arcseconds longitude, 7.5 arcseconds latitude.
  const dx = 11.25 / 7200;
  const dy = 7.5 / 7200;
  return [[lon - dx, lat - dy], [lon + dx, lat - dy], [lon + dx, lat + dy],
    [lon - dx, lat + dy], [lon - dx, lat - dy]];
}

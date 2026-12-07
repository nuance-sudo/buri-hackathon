import { meshFromRing } from "./geometry.js";
import type { Point } from "./geometry.js";

const KML_NAMESPACES = new Set([
  "http://www.opengis.net/kml/2.2", "http://earth.google.com/kml/2.1", "http://earth.google.com/kml/2.0",
]);
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function xmlText(value: string) {
  return value.replace(/&([^;]+);/g, (_, entity: string) => {
    if (Object.hasOwn(ENTITIES, entity)) return ENTITIES[entity];
    if (/^#(?:[0-9]+|x[0-9a-f]+)$/i.test(entity)) {
      return String.fromCodePoint(entity.startsWith("#x") ? parseInt(entity.slice(2), 16) : Number(entity.slice(1)));
    }
    throw new Error(`Unsupported XML entity: ${entity}`);
  });
}

interface Placemark {
  description: string;
  coordinates: string;
  polygons: number;
  hasHole: boolean;
}
const outerRing = "Placemark/Polygon/outerBoundaryIs/LinearRing/coordinates";

// A reader for the MESH+ KML subset. Point labels and display markup carry no input metrics.
export function* readMeshKml(xml: string) {
  const xmlTokens = /<!--[^]*?-->|<\?[^]*?\?>|<!\[CDATA\[[^]*?\]\]>|<\/?[A-Za-z_][\w.:-]*(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+/gy;
  const stack: string[] = [];
  let roots = 0;
  let placemark: Placemark | undefined;
  while (xmlTokens.lastIndex < xml.length) {
    const token = xmlTokens.exec(xml)?.[0];
    if (!token) throw new Error("Malformed KML or unsupported XML declaration");
    if (token.startsWith("<!--") || token.startsWith("<?")) continue;
    const cdata = token.startsWith("<![CDATA[");
    if (cdata || !token.startsWith("<")) {
      if (!stack.length && token.trim()) throw new Error("Text outside KML root");
      if (!placemark) continue;
      if (stack.at(-1) === "description" && stack.at(-2) === "Placemark") {
        placemark.description += cdata ? token.slice(9, -3) : xmlText(token);
      }
      if (stack.slice(-5).join("/") === outerRing) placemark.coordinates += cdata ? token.slice(9, -3) : xmlText(token);
      continue;
    }
    const qualifiedName = /^<\/?([\w.:-]+)/.exec(token)![1];
    const name = qualifiedName.split(":").at(-1)!;
    if (token.startsWith("</")) {
      if (stack.pop() !== name) throw new Error(`Misnested KML element: ${name}`);
      if (name === "Placemark" && placemark) {
        if (placemark.polygons) {
          if (placemark.hasHole || placemark.polygons !== 1 || !placemark.coordinates.trim()) {
            throw new Error("Expected one rectangular mesh polygon without holes");
          }
          const ring = placemark.coordinates.trim().split(/\s+/).map((tuple): Point => {
            const [lon, lat] = tuple.split(",");
            if (!lon || !lat) throw new Error("Missing KML longitude or latitude");
            return [Number(lon), Number(lat)];
          });
          yield { ...meshFromRing(ring), description: placemark.description };
        }
        placemark = undefined;
      }
      continue;
    }
    if (!stack.length) {
      const prefix = qualifiedName === name ? "" : ":" + qualifiedName.split(":")[0];
      const namespace = new RegExp(`\\sxmlns${prefix}\\s*=\\s*(["'])(.*?)\\1`).exec(token)?.[2];
      if (++roots !== 1 || name !== "kml" || !namespace || !KML_NAMESPACES.has(namespace)) {
        throw new Error("Expected a namespaced KML root");
      }
    }
    if (name === "Placemark") {
      if (placemark) throw new Error("Nested KML Placemark");
      if (!token.endsWith("/>")) placemark = { description: "", coordinates: "", polygons: 0, hasHole: false };
    }
    if (name === "Polygon" && placemark) placemark.polygons++;
    if (name === "innerBoundaryIs" && placemark) placemark.hasHole = true;
    if (!token.endsWith("/>")) stack.push(name);
  }
  if (stack.length || !roots) throw new Error("Incomplete KML document");
}

export function descriptionValue(description: string, field: string) {
  for (const line of description.split(/<br\s*\/?>/i)) {
    const match = /^\s*([^:]+):\s*:?\s*(.*?)\s*$/s.exec(line);
    if (match?.[1].trim() === field) return match[2];
  }
  return undefined;
}

export function meshCount(value: string | undefined) {
  if (value === undefined) throw new Error("Expected an aggregate count in KML description");
  const text = value.normalize("NFKC").replace(/\s*\(人\)$/, "").trim();
  if (["", "x", "X", "秘匿", "-", "—", "null"].includes(text)) return null;
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) throw new Error(`Invalid KML count: ${value}`);
  const count = Number(text.replaceAll(",", ""));
  if (!Number.isSafeInteger(count)) throw new Error(`Unsafe KML count: ${value}`);
  return count === 0 ? 0 : count;
}

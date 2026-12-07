"""Build the MESH+ extension from local KML or the pinned municipal ZIPs."""
import argparse
import errno
import hashlib
import json
import math
import re
import unicodedata
import xml.etree.ElementTree as ET
from collections import defaultdict
from datetime import date, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from .contracts import load_table_contract, read_json, valid_cell
from .spark_runtime import typed_value

TABLES = ("gold_mesh_profile", "gold_location_mesh_features")
FACILITIES = ("commercial_walk", "commercial_market", "public_facility")
RADII = (250, 500)
CRS = "EPSG:4326"
KML_NAMESPACES = (
    "http://www.opengis.net/kml/2.2", "http://earth.google.com/kml/2.1", "http://earth.google.com/kml/2.0",
)
COLS, ROWS = 320, 480


def timestamp(value):
    if not valid_cell(value, "timestamp_jst", {}):
        raise ValueError(f"Expected JST timestamp: {value}")
    return datetime.fromisoformat(value)


def filter_as_of(versions, as_of_at_jst):
    as_of = timestamp(as_of_at_jst)
    day = as_of.date().isoformat()
    return [
        row for row in versions if timestamp(row["published_at_jst"]) <= as_of
        and row["stat_reference_date"] <= day and row["valid_from_date"] <= day
        and (row["valid_until_date"] is None or day < row["valid_until_date"])
    ]


def join_static_features_as_of(targets, features, radius_m):
    if radius_m not in RADII:
        raise ValueError(f"Unsupported radius: {radius_m}")
    by_location = defaultdict(list)
    keys = set()
    for row in features:
        if row["radius_m"] != radius_m:
            continue
        key = (row["location_id"], row["stat_reference_date"])
        if key in keys:
            raise ValueError(f"Duplicate location/radius/statistical date: {key}")
        keys.add(key)
        by_location[key[0]].append(row)
    for versions in by_location.values():
        versions.sort(key=lambda row: row["stat_reference_date"], reverse=True)
    return [
        dict(row, mesh_features=next(iter(filter_as_of(by_location[row["location_id"]], row["as_of_at_jst"])), None))
        for row in targets
    ]


def mesh_code(col, row):
    def quadrant(x, y):
        return 1 + x + 2 * y

    return (
        f"{row // 320:02}{col // 320 - 100:02}{row // 40 % 8}{col // 40 % 8}"
        f"{row // 4 % 10}{col // 4 % 10}{quadrant(col // 2 % 2, row // 2 % 2)}{quadrant(col % 2, row % 2)}"
    )


def mesh_from_ring(ring):
    if len(ring) != 5 or ring[0] != ring[-1] or any(not math.isfinite(v) for point in ring for v in point):
        raise ValueError("Expected a closed rectangular 250 m mesh ring")
    col = round(min(lon for lon, _ in ring) * COLS)
    row = round(min(lat for _, lat in ring) * ROWS)
    corners = []
    for lon, lat in ring[:-1]:
        x, y = round(lon * COLS), round(lat * ROWS)
        if (x not in (col, col + 1) or y not in (row, row + 1)
                or abs(lon - x / COLS) > 0.00002 or abs(lat - y / ROWS) > 0.00002):
            raise ValueError(f"KML vertex is off the 250 m grid: {lon},{lat}")
        corners.append((x, y))
    if len(set(corners)) != 4 or any(
        abs(x - u) + abs(y - v) != 1 for (x, y), (u, v) in zip(corners, corners[1:] + corners[:1])
    ):
        raise ValueError("Expected four consecutive mesh corners")
    return mesh_code(col, row), ((col + 0.5) / COLS, (row + 0.5) / ROWS)


def kml_meshes(raw):
    text = raw.decode("utf-8-sig")
    # ElementTree resolves internal XML entities by default.
    if re.search(r"<!DOCTYPE|<!ENTITY", text, re.IGNORECASE):
        raise ValueError("Unsupported XML declaration")
    root = ET.fromstring(text)
    if root.tag not in [f"{{{ns}}}kml" for ns in KML_NAMESPACES]:
        raise ValueError("Expected a namespaced KML root")
    for placemark in root.findall(".//{*}Placemark"):
        polygons = placemark.findall(".//{*}Polygon")
        if not polygons:
            continue
        if len(polygons) != 1 or polygons[0].find("{*}innerBoundaryIs") is not None:
            raise ValueError("Expected one rectangular mesh polygon without holes")
        coords = polygons[0].findtext("./{*}outerBoundaryIs/{*}LinearRing/{*}coordinates", "")
        ring = [tuple(map(float, point.split(",")[:2])) for point in coords.split()]
        code, center = mesh_from_ring(ring)
        description = placemark.findtext("{*}description", "")
        fields = {}
        for segment in re.split(r"<br\s*/?>", description, flags=re.IGNORECASE):
            match = re.fullmatch(r"\s*([^:]+):\s*:?\s*(.*?)\s*", segment, re.DOTALL)
            if match:
                fields.setdefault(match[1].strip(), match[2])
        yield code, center, fields


def mesh_count(value):
    if value is None:
        raise ValueError("Expected an aggregate count in KML description")
    value = re.sub(r"\s*\(人\)$", "", unicodedata.normalize("NFKC", value)).strip()
    if value in ("", "x", "X", "秘匿", "-", "—", "null"):
        return None
    if not re.fullmatch(r"[+-]?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)", value):
        raise ValueError(f"Invalid KML count: {value}")
    count = int(value.replace(",", ""))
    if abs(count) >= 2**53:
        raise ValueError(f"Unsafe KML count: {value}")
    return count


def circle_integral(x, radius):
    return (x * math.sqrt(max(0, radius * radius - x * x)) + radius * radius * math.asin(x / radius)) / 2


def disk_primitive(x, y, radius):
    width, height = min(abs(x), radius), min(abs(y), radius)
    flat = min(width, math.sqrt(radius * radius - height * height))
    return math.copysign(1, x) * math.copysign(1, y) * (
        flat * height + circle_integral(width, radius) - circle_integral(flat, radius)
    )


def circle_rectangle_area(west, south, east, north, radius):
    near_x, near_y = max(west, -east, 0), max(south, -north, 0)
    if near_x**2 + near_y**2 >= radius**2:
        return 0
    area = (east - west) * (north - south)
    if max(abs(west), abs(east))**2 + max(abs(south), abs(north))**2 <= radius**2:
        return area
    return max(0, min(area, disk_primitive(east, north, radius) - disk_primitive(west, north, radius)
                      - disk_primitive(east, south, radius) + disk_primitive(west, south, radius)))


def meters_per_degree(lat):
    a, e2 = 6_378_137, 0.0066943799901413165
    radians, phi = math.pi / 180, math.radians(lat)
    scale = math.sqrt(1 - e2 * math.sin(phi)**2)
    return radians * a * math.cos(phi) / scale, radians * a * (1 - e2) / scale**3


def circle_meshes(lon, lat, radius):
    xscale, yscale = meters_per_degree(lat)
    mesh_area = xscale / COLS * (yscale / ROWS)
    for col in range(math.floor((lon - radius / xscale) * COLS), math.floor((lon + radius / xscale) * COLS) + 1):
        west, east = (col / COLS - lon) * xscale, ((col + 1) / COLS - lon) * xscale
        for row in range(math.floor((lat - radius / yscale) * ROWS), math.floor((lat + radius / yscale) * ROWS) + 1):
            south, north = (row / ROWS - lat) * yscale, ((row + 1) / ROWS - lat) * yscale
            area = circle_rectangle_area(west, south, east, north, radius)
            if area > 0:
                yield mesh_code(col, row), area, min(1, area / mesh_area)


def load_contracts(path):
    mappings = read_json(Path(path) / "type-mappings.json")
    return {name: load_table_contract(path, name, mappings) for name in TABLES}


def to_dataframes(spark, tables, contracts):
    """Build typed DataFrames for the dedicated Gold extension in a Fabric notebook."""
    from pyspark.sql.types import StructType

    spark.conf.set("spark.sql.session.timeZone", "Asia/Tokyo")
    spark.conf.set("spark.sql.parquet.outputTimestampType", "TIMESTAMP_MICROS")
    return {
        name: spark.createDataFrame([
            tuple(typed_value(row[column["name"]], column["logical_type"]) for column in contract.columns)
            for row in contract.unique(tables[name]).values()
        ], StructType.fromJson(contract.spark))
        for name, contract in contracts.items()
    }


def validate_manifest(manifest):
    if not all(manifest[key] for key in ("source_id", "dataset_version", "population")):
        raise ValueError("Incomplete mesh manifest")
    for layer in manifest["population"] + manifest["auxiliary"]:
        name = layer["file"]
        if not name or Path(name).name != name or name in {".", ".."} or "\\" in name:
            raise ValueError(f"Invalid input path: {name}")
        day = date.fromisoformat(layer["stat_reference_date"])
        if day.isoformat() != layer["stat_reference_date"] or day > timestamp(layer["published_at_jst"]).date():
            raise ValueError(f"Invalid statistical or publication date: {name}")
    for key in ("stat_year_label", "stat_reference_date"):
        if len({layer[key] for layer in manifest["population"]}) != len(manifest["population"]):
            raise ValueError(f"Repeated population version: {key}")
    for layer in manifest["population"]:
        start, end = layer["valid_from_date"], layer["valid_until_date"]
        if (not re.fullmatch(r"R[1-9][0-9]*", layer["stat_year_label"])
                or date.fromisoformat(start).isoformat() != start or start < layer["stat_reference_date"]
                or (end is not None and (date.fromisoformat(end).isoformat() != end or end <= start))):
            raise ValueError(f"Invalid population version: {layer}")
    if any(layer["kind"] not in ("social_change", *FACILITIES) for layer in manifest["auxiliary"]):
        raise ValueError("Unknown auxiliary layer")


def read_inputs(manifest, root):
    classification = manifest["data_classification"]
    if classification == "synthetic_fixture":
        fetched_at = manifest["fetched_at_jst"]
    elif classification == "estimated":
        receipts = {row["file"]: row for row in read_json(root / "sha256-ledger.json")}
        archives = manifest["archives"]
        files = {layer["file"] for layer in manifest["population"] + manifest["auxiliary"]}
        if files != archives.keys():
            raise ValueError("Expected a pinned receipt for each archive")
        for name, pin in archives.items():
            receipt = receipts[name]
            if (not name.endswith(".zip") or any(receipt[key] != pin[key] for key in ("url", "sha256"))
                    or hashlib.sha256((root / name).read_bytes()).hexdigest() != pin["sha256"]):
                raise ValueError(f"Unverified source archive: {name}")
        fetched_at = max((receipts[name]["fetched_at_jst"] for name in files), key=timestamp)
    else:
        raise ValueError(f"Unsupported classification: {classification}")
    timestamp(fetched_at)
    return fetched_at


def read_layer(layer, root):
    path = root / layer["file"]
    suffix = layer.get("member_suffix", ".kml")
    if path.suffix == ".zip":
        with ZipFile(path) as archive:
            names = sorted(name for name in archive.namelist() if name.endswith(suffix))
            if not names:
                raise ValueError(f"No KML matches {path}: {suffix}")
            for name in names:
                yield from kml_meshes(archive.read(name))
    elif path.name.endswith(suffix):
        yield from kml_meshes(path.read_bytes())
    else:
        raise ValueError(f"No KML matches {path}: {suffix}")


def aggregate_location(location, radius, meshes, profiles, has_delta, has_social):
    def ratio(area):
        return min(1, area / (math.pi * radius**2))

    def weighted(name):
        area, count, total = 0, 0, 0
        for code, size, weight in meshes:
            value = profiles.get(code, {}).get(name)
            if value is not None:
                area += size
                count += 1
                total += weight * value
        return area, count, total if count else None

    def facility_ratio(name):
        known = [(profiles.get(code, {}).get(name), area) for code, area, _ in meshes]
        if all(value is None for value, _ in known):
            return None
        return ratio(sum(area for value, area in known if value))

    area, valid, population = weighted("population_total")
    delta_area, _, delta = weighted("population_delta_r3_r7")
    social_area, _, migration = weighted("social_change_net")
    return dict(
        location_id=location["location_id"], radius_m=radius, allocation_method="area_weighted_250m_circle",
        intersecting_mesh_count=len(meshes), valid_mesh_count=valid, missing_mesh_count=len(meshes) - valid,
        coverage_ratio=ratio(area), population_weighted_sum=population,
        population_density_per_km2=None if population is None else population * 1e6 / area,
        population_delta_r3_r7_weighted_sum=delta, population_delta_coverage_ratio=ratio(delta_area) if has_delta else None,
        social_change_net_weighted_sum=migration, social_change_coverage_ratio=ratio(social_area) if has_social else None,
        **{f"{kind}_coverage_ratio": facility_ratio(f"{kind}_flag") for kind in FACILITIES},
        coordinate_precision=location["coordinatePrecision"],
    )


def build_features(manifest_path, input_root, locations, contracts):
    manifest = read_json(manifest_path)
    validate_manifest(manifest)
    root = Path(input_root)
    fetched_at = read_inputs(manifest, root)
    classification = manifest["data_classification"]
    precision_spec = contracts[TABLES[1]].schema["properties"]["coordinate_precision"]
    ids = set()
    buffers = []
    for location in sorted(locations, key=lambda row: row["location_id"]):
        key, lon, lat = location["location_id"], location["longitude"], location["latitude"]
        precision = location["coordinatePrecision"]
        if (not key or key in ids or not 101 <= lon < 179 or not 1 < lat < 65
                or not valid_cell(precision, "string", precision_spec)
                or (classification == "synthetic_fixture") != (precision == "synthetic_reference")):
            raise ValueError(f"Invalid or repeated location: {key}")
        ids.add(key)
        buffers.extend((location, radius, list(circle_meshes(lon, lat, radius))) for radius in RADII)

    geography, population, auxiliary = {}, {}, []
    for layer in manifest["population"]:
        label = layer["stat_year_label"]
        cells = {}
        for code, center, fields in read_layer(layer, root):
            count = mesh_count(fields.get("P_1"))
            if code in cells or (count is not None and count < 0):
                raise ValueError(f"Invalid or repeated population cell: {code}")
            geography[code] = center
            cells[code] = (count, (fields.get(f"人口密度_{label}") or None) if count is not None else None)
        if not cells:
            raise ValueError(f"Empty population layer: {layer['file']}")
        population[label] = (layer, cells)
    for layer in manifest["auxiliary"]:
        cells = {}
        for code, center, fields in read_layer(layer, root):
            geography[code] = center
            if layer["kind"] == "social_change":
                negative = "S_21_24_Z" in fields
                count = mesh_count(fields.get("S_21_24_Z" if negative else "S_21_24"))
                if code in cells or (negative and count is not None and count < 0):
                    raise ValueError(f"Invalid or repeated net migration cell: {code}")
                cells[code] = -count if negative and count else count
            else:
                membership = fields.get("membership")
                if membership not in (None, "true", "false"):
                    raise ValueError(f"Invalid facility membership: {membership}")
                cells[code] = cells.get(code, False) or membership != "false"
        if not cells:
            raise ValueError(f"Empty auxiliary layer: {layer['file']}")
        auxiliary.append((layer, cells))

    profiles, features = [], []
    for label, (version, population_cells) in sorted(population.items(), key=lambda item: item[1][0]["stat_reference_date"]):
        def eligible(layer):
            return (layer["stat_reference_date"] <= version["stat_reference_date"]
                    and timestamp(layer["published_at_jst"]) <= timestamp(version["published_at_jst"]))

        aux = {}
        for layer, cells in auxiliary:
            if eligible(layer):
                if layer["kind"] in aux:
                    raise ValueError("Multiple eligible inputs for an auxiliary layer")
                aux[layer["kind"]] = cells
        has_delta = all(label in population and eligible(population[label][0]) for label in ("R3", "R7"))
        codes = set(population_cells).union(*(cells.keys() for cells in aux.values()))
        meta = {key: version[key] for key in ("stat_reference_date", "published_at_jst", "valid_from_date", "valid_until_date")}
        meta.update(crs=CRS, data_classification=classification, source_id=manifest["source_id"],
                    dataset_version=manifest["dataset_version"], fetched_at_jst=fetched_at)
        by_mesh = {}
        for code in sorted(codes):
            lon, lat = geography[code]
            total, band = population_cells.get(code, (None, None))
            delta = None
            if has_delta:
                r3, r7 = [population[year][1].get(code, (None, None))[0] for year in ("R3", "R7")]
                if r3 is not None and r7 is not None:
                    delta = r7 - r3
            values = dict(population_total=total, population_density_band=band, population_delta_r3_r7=delta,
                          social_change_net=aux.get("social_change", {}).get(code),
                          **{f"{kind}_flag": aux.get(kind, {}).get(code) for kind in FACILITIES})
            by_mesh[code] = values
            profiles.append(dict(mesh_code_250m=code, center_longitude=lon, center_latitude=lat,
                                 stat_year_label=label, **values, **meta))
        features.extend(dict(aggregate_location(location, radius, meshes, by_mesh, has_delta, "social_change" in aux), **meta)
                        for location, radius, meshes in buffers)
    result = dict(zip(TABLES, (profiles, features), strict=True))
    for name, rows in result.items():
        normalized = contracts[name].unique(rows)
        if len(normalized) != len(rows):
            raise ValueError(f"Duplicate natural key in {name}")
        result[name] = list(normalized.values())
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("manifest", "input", "locations", "contracts", "out"):
        parser.add_argument(f"--{option}", required=True, type=Path)
    parser.add_argument("--repeat", type=int, choices=(1, 2), default=1)
    args = parser.parse_args()
    contracts = load_contracts(args.contracts)
    reference = read_json(args.locations)
    if reference["crs"] != CRS or not reference["cameras"]:
        raise ValueError("Unexpected camera master CRS or count")
    if read_json(args.manifest)["data_classification"] == "estimated":
        root = Path(".artifacts/issue-32").resolve()
        if not args.out.resolve().is_relative_to(root) or not args.input.resolve().is_relative_to(root):
            raise ValueError("Keep real inputs and outputs within .artifacts/issue-32")
    tables = build_features(args.manifest, args.input, reference["cameras"], contracts)
    if args.repeat == 2 and tables != build_features(args.manifest, args.input, reference["cameras"], contracts):
        raise ValueError("Output changed on a repeated execution")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".mesh-plus-", dir=args.out.parent) as directory:
        temp = Path(directory)
        for name, rows in tables.items():
            (temp / f"{name}.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        try:
            temp.rename(args.out)
        except OSError as error:
            if error.errno not in (errno.EEXIST, errno.ENOTEMPTY):
                raise
            for name in tables:
                candidate = temp / f"{name}.json"
                final = args.out / candidate.name
                if not final.is_file() or final.read_bytes() != candidate.read_bytes():
                    raise ValueError(f"Output differs from the existing snapshot: {final}") from error
    print(json.dumps({name: len(rows) for name, rows in tables.items()}))


if __name__ == "__main__":
    main()

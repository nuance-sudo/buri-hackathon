"""GTFS archive selection and JST civil-hour departure counts."""
import io
from collections import defaultdict
from datetime import date, timedelta
from zipfile import ZipFile

from .transform import HOURS, csv_records, hour_start, integer, parse_date, pedigree

WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")


class Feed:
    def __init__(self, uid, load, source):
        self.uid, self.source = uid, source
        info, = load("feed_info.txt")
        self.version = info["feed_version"]
        self.start, self.end = parse_date(info["feed_start_date"]), parse_date(info["feed_end_date"])
        if self.start > self.end:
            raise ValueError(f"Invalid GTFS validity dates for {uid}")
        self.agency_names = [row["agency_name"].strip() for row in load("agency.txt")]
        routes = {row["route_id"]: integer(row["route_type"]) for row in load("routes.txt")}
        if 3 not in routes.values():
            raise ValueError(f"No route_type=3 in {uid}")
        self.route_types = [3]
        self.stops = load("stops.txt")
        self.calendars = load("calendar.txt")
        self.exceptions = load("calendar_dates.txt")
        self.trips = {row["trip_id"]: row for row in load("trips.txt")}
        self.departures = []
        for departure in load("stop_times.txt"):
            trip = self.trips[departure["trip_id"]]
            if routes[trip["route_id"]] != 3 or departure.get("pickup_type") == "1" or not departure["departure_time"]:
                continue
            hour = integer(departure["departure_time"].split(":")[0])
            self.departures.append((departure["stop_id"], hour, trip))

    def covers(self, day):
        return self.start <= day <= self.end

    def active_services(self, day):
        weekday = WEEKDAYS[date.fromisoformat(day).weekday()]
        active = {row["service_id"] for row in self.calendars if row[weekday] == "1"
                  and parse_date(row["start_date"]) <= day <= parse_date(row["end_date"])}
        for row in self.exceptions:
            if parse_date(row["date"]) != day:
                continue
            if row["exception_type"] == "1":
                active.add(row["service_id"])
            if row["exception_type"] == "2":
                active.discard(row["service_id"])
        return active


def read_feeds(batch, sources):
    def loader(files):
        def load(name):
            if name in files:
                return csv_records(files[name])
            if name in {"calendar.txt", "calendar_dates.txt"}:
                return []
            raise ValueError(f"Missing GTFS file {name}")
        return load

    for entry in batch.index["feeds"]:
        uid, identity = entry["uid"], entry["source_id"]
        if "files" in entry:
            files = {path.rsplit("/", 1)[-1]: batch.read(identity, path) for path in entry["files"]}
        else:
            with ZipFile(io.BytesIO(batch.read(identity, entry["path"]))) as archive:
                files = {name: archive.read(name) for name in archive.namelist() if name.endswith(".txt")}
        feed = Feed(uid, loader(files), sources[identity])
        if "start" in entry and (feed.start, feed.end) != (entry["start"], entry["end"]):
            raise ValueError(f"GTFS catalog and feed_info validity differ for {uid}")
        yield feed


def transit_hours(feeds, days, stops, catalog):
    for day in days:
        feed = next((entry for entry in feeds if entry.covers(day)), None)
        active, groups = set(), defaultdict(list)
        if feed:
            active = feed.active_services(day)
            previous = (date.fromisoformat(day) - timedelta(days=1)).isoformat()
            prior_services = feed.active_services(previous) if feed.covers(previous) else set()
            for stop, departure, trip in feed.departures:
                if 0 <= departure < 24 and trip["service_id"] in active:
                    groups[stop, departure].append(trip)
                if 24 <= departure < 48 and trip["service_id"] in prior_services:
                    groups[stop, departure - 24].append(trip)
        source = pedigree(feed.source if feed else catalog)
        for stop in stops:
            for hour in HOURS:
                trips = groups.get((stop, hour), [])
                yield dict(
                    stop_id=stop, service_date_jst=day, hour_jst=hour, observed_at_jst=hour_start(day, hour),
                    scheduled_departures=len(trips) if feed else None, **source,
                    active_service_ids=sorted(active | {trip["service_id"] for trip in trips}) if feed else None,
                    route_ids=sorted({trip["route_id"] for trip in trips}) if feed else None,
                    feed_uid=feed.uid if feed else None, feed_version=feed.version if feed else None,
                    feed_start_date=feed.start if feed else None, feed_end_date=feed.end if feed else None,
                    validity_status="valid" if feed else "out_of_feed_validity",
                )

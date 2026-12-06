"""The day's sea for the nightly sea post (#766), printed as JSON: {day, height, period, dir, tides}.

Waves come from NOAA's GFS-Wave model (WAVEWATCH III, the one Surf-Forecast uses): public, free also for commercial use.
Tides come from Copernicus Marine's IBI model (sea level every 15 minutes, tides included): free with an account, read from
COPERNICUSMARINE_SERVICE_USERNAME and COPERNICUSMARINE_SERVICE_PASSWORD.

python scripts/daily-sea/sea_data.py [--day YYYY-MM-DD] [--no-tides]
"""
import argparse
import json
import math
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

SHOP_ZONE = ZoneInfo('Atlantic/Canary')
# Open ocean north-west of Fuerteventura, where the island's swell arrives from.
WAVE_POINT = (28.75, -14.5)
# Just off Puerto del Rosario, the island's tide port.
TIDE_POINT = (28.5, -13.84)
# The waves of the day: the hours with daylight.
DAY_HOURS = range(8, 19)
NOAA_FILTER = 'https://nomads.ncep.noaa.gov/cgi-bin/filter_gfswave.pl'
TIDE_DATASET = 'cmems_mod_ibi_phy_anfc_0.027deg-2D_PT15M-i'


def fetch_wave_grib(run: datetime, hour: int) -> bytes | None:
    """One forecast hour of one GFS-Wave run around the wave point, or None while that run isn't published yet."""
    lat, lon = WAVE_POINT
    query = {
        'dir': f'/gfs.{run:%Y%m%d}/{run:%H}/wave/gridded',
        'file': f'gfswave.t{run:%H}z.global.0p25.f{hour:03d}.grib2',
        'var_HTSGW': 'on', 'var_PERPW': 'on', 'var_DIRPW': 'on', 'subregion': '',
        'toplat': lat + 0.25, 'bottomlat': lat - 0.25, 'leftlon': lon + 360 - 0.25, 'rightlon': lon + 360 + 0.25,
    }
    url = f'{NOAA_FILTER}?{urllib.parse.urlencode(query)}'
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=60) as response:
                data = response.read()
            return data if data[:4] == b'GRIB' else None
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return None
            time.sleep(5 * (attempt + 1))
        except urllib.error.URLError:
            time.sleep(5 * (attempt + 1))
    raise RuntimeError('NOAA wave data could not be fetched')


def read_wave_point(grib: bytes) -> dict[str, float]:
    """Height, period and direction at the wave point from a small GRIB file."""
    import eccodes

    values = {}
    for message in split_grib(grib):
        handle = eccodes.codes_new_from_message(message)
        try:
            lats, lons = eccodes.codes_get_array(handle, 'latitudes'), eccodes.codes_get_array(handle, 'longitudes')
            data, missing = eccodes.codes_get_values(handle), eccodes.codes_get(handle, 'missingValue')
            nearest = min(
                (abs(la - WAVE_POINT[0]) + abs((lo - 360 if lo > 180 else lo) - WAVE_POINT[1]), value)
                for la, lo, value in zip(lats, lons, data) if value != missing
            )
            values[eccodes.codes_get(handle, 'shortName')] = float(nearest[1])
        finally:
            eccodes.codes_release(handle)
    return values


def split_grib(data: bytes) -> list[bytes]:
    """The messages of a GRIB2 file (each carries its own length)."""
    messages, start = [], 0
    while (start := data.find(b'GRIB', start)) != -1:
        length = int.from_bytes(data[start + 8:start + 16], 'big')
        messages.append(data[start:start + length])
        start += length
    return messages


def missing_hour() -> bytes:
    raise RuntimeError('A NOAA wave hour is missing')


def day_waves(day: datetime) -> dict:
    """The day's waves from the newest NOAA run that covers its daylight hours: mean height and period, mean direction."""
    hours_utc = [(day + timedelta(hours=h)).astimezone(timezone.utc) for h in DAY_HOURS]
    now = datetime.now(timezone.utc)
    newest = now.replace(hour=now.hour - now.hour % 6, minute=0, second=0, microsecond=0)
    for back in range(6):
        run = newest - timedelta(hours=6 * back)
        if (hours_utc[0] - run).total_seconds() < 0:
            continue
        # The run's last hour we need is there only once the whole run is published.
        last = fetch_wave_grib(run, int((hours_utc[-1] - run).total_seconds() // 3600))
        if last is None:
            continue
        readings = [read_wave_point(fetch_wave_grib(run, int((t - run).total_seconds() // 3600)) or missing_hour()) for t in hours_utc[:-1]]
        readings.append(read_wave_point(last))
        heights = [r['swh'] for r in readings]
        periods = [r['perpw'] for r in readings]
        dirs = [math.radians(r['dirpw']) for r in readings]
        direction = math.degrees(math.atan2(sum(map(math.sin, dirs)), sum(map(math.cos, dirs)))) % 360
        return {'height': round(sum(heights) / len(heights), 1), 'period': round(sum(periods) / len(periods)), 'dir': round(direction)}
    raise RuntimeError('No NOAA wave run covers the day yet')


def day_tides(day: datetime) -> list[dict]:
    """The highs and lows around the day: hour from the day's midnight, height over the mean, and the clock time."""
    import copernicusmarine
    import numpy as np

    start, end = (day - timedelta(hours=14)).astimezone(timezone.utc), (day + timedelta(hours=38)).astimezone(timezone.utc)
    lat, lon = TIDE_POINT
    data = copernicusmarine.open_dataset(
        dataset_id=TIDE_DATASET, variables=['zos'],
        minimum_latitude=lat - 0.05, maximum_latitude=lat + 0.05, minimum_longitude=lon - 0.05, maximum_longitude=lon + 0.05,
        start_datetime=start.strftime('%Y-%m-%dT%H:%M:%S'), end_datetime=end.strftime('%Y-%m-%dT%H:%M:%S'),
    )['zos'].load()
    # The nearest cell that is sea (land cells have no values).
    cells = [(abs(la - lat) + abs(lo - lon), la, lo) for la in data.latitude.values for lo in data.longitude.values
             if not np.isnan(data.sel(latitude=la, longitude=lo).values).all()]
    _, la, lo = min(cells)
    series = data.sel(latitude=la, longitude=lo)
    level = series.values - np.nanmean(series.values)
    times = [datetime.fromtimestamp(t.astype('datetime64[s]').astype(int), timezone.utc) for t in series.time.values]
    step = (times[1] - times[0]).total_seconds() / 3600
    extremes = []
    for i in range(1, len(level) - 1):
        a, b, c = level[i - 1:i + 2]
        if (b >= a and b > c) or (b <= a and b < c):
            # A parabola through the three points finds the moment between samples.
            shift = 0.5 * (a - c) / (a - 2 * b + c) if a - 2 * b + c else 0
            moment = times[i] + timedelta(hours=shift * step)
            extremes.append({'moment': moment, 'lv': float(b - 0.25 * (a - c) * shift)})
    # Small wiggles are not tides: highs and lows alternate with a real difference.
    tides = []
    for extreme in extremes:
        if tides and abs(extreme['lv'] - tides[-1]['lv']) < 0.15:
            continue
        tides.append(extreme)
    result = []
    for tide in tides:
        local = tide['moment'].astimezone(SHOP_ZONE)
        # Real hours since midnight (also on clock-change days), as the poster's sun uses.
        hours = (tide['moment'] - day).total_seconds() / 3600
        rounded = local + timedelta(seconds=30)
        result.append({'h': round(hours, 2), 'lv': round(tide['lv'], 2), 'time': f'{rounded.hour}:{rounded.minute:02d}'})
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--day', help='YYYY-MM-DD in the Canaries; default today there')
    parser.add_argument('--no-tides', action='store_true', help='leave the tides out (only to test without a Copernicus account)')
    args = parser.parse_args()
    day_text = args.day or datetime.now(SHOP_ZONE).strftime('%Y-%m-%d')
    day = datetime.strptime(day_text, '%Y-%m-%d').replace(tzinfo=SHOP_ZONE)
    sea = {'day': day_text, **day_waves(day), 'tides': [] if args.no_tides else day_tides(day)}
    json.dump(sea, sys.stdout)


if __name__ == '__main__':
    main()

#!/usr/bin/env python3
"""
Wind Turbine Plant Lookup — Data Builder
========================================
Downloads the USWTDB (US Wind Turbine Database) and converts it into
a compact plants.js file that the web app can load as a local script
— no API calls, no CORS issues, works from file:// or localhost.

Usage
-----
  python build-data.py                     # auto-download
  python build-data.py --local uswtdb.csv  # use a pre-downloaded CSV

The CSV can also be a ZIP containing a CSV (the USWTDB bulk download format).

Output: data/plants.js  (~1–3 MB depending on USWTDB version)

Data sources tried (in order):
  1. https://eerscmap.usgs.gov/uswtdb/assets/data/uswtdbCSV.zip
  2. https://eerscmap.usgs.gov/uswtdb/data/uswtdbCSV.zip
  3. https://eerscmap.usgs.gov/uswtdb/api/v1/turbines.csv?limit=200000
"""

import csv
import io
import json
import os
import sys
import urllib.request
import zipfile
from collections import defaultdict

# ── Download URLs ────────────────────────────────────────────────────────────
DOWNLOAD_URLS = [
    "https://eerscmap.usgs.gov/uswtdb/assets/data/uswtdbCSV.zip",
    "https://eerscmap.usgs.gov/uswtdb/data/uswtdbCSV.zip",
    "https://eerscmap.usgs.gov/uswtdb/api/v1/turbines.csv?limit=200000",
]

HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; WindTurbineLookup/1.0; +research)",
    "Accept": "*/*",
}

OUT_DIR  = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
OUT_FILE = os.path.join(OUT_DIR, "plants.js")


# ── Helpers ──────────────────────────────────────────────────────────────────
def _int(v):
    try:
        x = int(float(v))
        return x if x else None
    except Exception:
        return None


def _float(v):
    try:
        x = float(v)
        return round(x, 4) if x else None
    except Exception:
        return None


# ── Download ─────────────────────────────────────────────────────────────────
def download_raw(urls):
    for url in urls:
        print(f"  Trying: {url}")
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = resp.read()
            print(f"  ✓ {len(data):,} bytes from {url}")
            return data, url
        except Exception as e:
            print(f"  ✗ {e}")
    return None, None


# ── Extract CSV from ZIP or plain bytes ──────────────────────────────────────
def to_csv_text(raw_bytes, url):
    if url and url.endswith(".csv"):
        return raw_bytes.decode("utf-8", errors="replace")

    # Try as ZIP first regardless of extension
    try:
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as z:
            names = z.namelist()
            csvs = [n for n in names if n.lower().endswith(".csv")]
            if not csvs:
                raise ValueError(f"No CSV in ZIP. Contents: {names}")
            fname = max(csvs, key=lambda n: z.getinfo(n).file_size)
            print(f"  Extracting {fname} from ZIP…")
            return z.read(fname).decode("utf-8", errors="replace")
    except zipfile.BadZipFile:
        pass

    # Plain CSV
    return raw_bytes.decode("utf-8", errors="replace")


# ── Process ──────────────────────────────────────────────────────────────────
def process(csv_text):
    reader = csv.DictReader(io.StringIO(csv_text))
    plants = {}   # key → dict

    total_rows = 0
    skipped = 0

    for row in reader:
        total_rows += 1
        manu  = (row.get("t_manu")  or "").strip()
        model = (row.get("t_model") or "").strip()
        name  = (row.get("p_name")  or "").strip()
        state = (row.get("t_state") or "").strip()

        if not manu or not model or not name:
            skipped += 1
            continue

        key = "\x00".join([manu, model, name, state])

        if key not in plants:
            retrofit_flag = (row.get("retrofit") or "").strip()
            retrofit_year = _int(row.get("retrofit_year"))
            is_repowered  = retrofit_flag in ("1", "1.0", "True", "true", "yes") or bool(retrofit_year)

            plants[key] = {
                "name":  name,
                "state": state,
                "cod":   _int(row.get("p_year")),
                "cap":   _float(row.get("p_cap")),
                "tot":   _int(row.get("p_tnum")),
                "eia":   _int(row.get("eia_id")),
                "rep":   is_repowered,
                "ry":    retrofit_year,
                # accumulators — stripped from final output
                "_n":   0,
                "_lat": 0.0,
                "_lng": 0.0,
                "_nc":  0,
            }

        p = plants[key]
        p["_n"] += 1

        lat = _float(row.get("ylat"))
        lng = _float(row.get("xlong"))
        if lat and lng:
            p["_lat"] += lat
            p["_lng"] += lng
            p["_nc"]  += 1

    print(f"  {total_rows:,} turbine rows → {len(plants):,} plant-model combinations "
          f"({skipped} skipped, no manu/model/name)")

    # ── Build output: {manu: {model: [plant, ...]}} ──
    out = defaultdict(lambda: defaultdict(list))

    for key, p in plants.items():
        manu, model, _, _ = key.split("\x00")

        entry = {
            "name":  p["name"],
            "state": p["state"],
            "cod":   p["cod"],
            "cap":   p["cap"],
            "tot":   p["tot"],
            "n":     p["_n"],
            "rep":   p["rep"],
        }
        if p["eia"]:
            entry["eia"] = p["eia"]
        if p["ry"]:
            entry["ry"] = p["ry"]
        if p["_nc"]:
            entry["lat"] = round(p["_lat"] / p["_nc"], 4)
            entry["lng"] = round(p["_lng"] / p["_nc"], 4)

        out[manu][model].append(entry)

    # Sort plants within each model by COD year
    for manu in out:
        for model in out[manu]:
            out[manu][model].sort(key=lambda x: x.get("cod") or 9999)

    return {k: dict(v) for k, v in out.items()}


# ── Write output ─────────────────────────────────────────────────────────────
def write_output(data):
    os.makedirs(OUT_DIR, exist_ok=True)

    total_combos  = sum(len(v) for v in data.values())
    total_records = sum(len(lst) for v in data.values() for lst in v.values())

    header = (
        "// USWTDB plant data — generated by build-data.py\n"
        f"// {total_records:,} plant-model records | "
        f"{len(data)} manufacturers | {total_combos} make-model combos\n"
        "window.PLANTS_DB = "
    )
    body = json.dumps(data, separators=(",", ":"), ensure_ascii=False)

    with open(OUT_FILE, "w", encoding="utf-8") as f:
        f.write(header)
        f.write(body)
        f.write(";\n")

    size_kb = os.path.getsize(OUT_FILE) / 1024
    print(f"\n  ✓ Wrote {OUT_FILE}")
    print(f"    {size_kb:,.0f} KB | {total_records:,} records | {len(data)} manufacturers")


# ── Main ─────────────────────────────────────────────────────────────────────
def main():
    print("=" * 60)
    print("Wind Turbine Plant Lookup — Data Builder")
    print("=" * 60)

    csv_text = None

    # ── Option A: --local <file> ──────────────────────────────────
    if "--local" in sys.argv:
        idx = sys.argv.index("--local")
        if idx + 1 >= len(sys.argv):
            print("ERROR: --local requires a file path argument")
            sys.exit(1)
        local_path = sys.argv[idx + 1]
        print(f"\n[1/3] Loading local file: {local_path}")
        with open(local_path, "rb") as f:
            raw = f.read()
        csv_text = to_csv_text(raw, local_path)

    # ── Option B: download ────────────────────────────────────────
    else:
        print("\n[1/3] Downloading USWTDB…")
        raw, url = download_raw(DOWNLOAD_URLS)

        if raw is None:
            print(
                "\nERROR: Could not download USWTDB automatically.\n"
                "\nManual steps:\n"
                "  1. Go to: https://eerscmap.usgs.gov/uswtdb/\n"
                "  2. Click 'Download' and save the CSV or ZIP file\n"
                "  3. Re-run: python build-data.py --local <downloaded-file>\n"
            )
            sys.exit(1)

        print("\n[2/3] Extracting CSV…")
        csv_text = to_csv_text(raw, url)

    print(f"\n[{'2' if '--local' in sys.argv else '3'}/3] Processing turbine records…")
    data = process(csv_text)

    print("\n[Writing] Saving plants.js…")
    write_output(data)

    print(
        "\nDone! Open index.html in your browser.\n"
        "The app will now load US data from data/plants.js instead of the live API.\n"
        "(Canadian data is embedded in index.html and works without this step.)"
    )


if __name__ == "__main__":
    main()

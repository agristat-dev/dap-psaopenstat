"""Reshape agricultural trade observations into trade_long.csv + trade.db."""

from __future__ import annotations

import csv
import json
import re
import sqlite3
from pathlib import Path
from typing import Any

try:
    from .geo import parse_value
    from .paths import DATA_DIR, RAW_DIR, ensure_data_dirs
    from .trade_tables import (
        IMT_PCG_TABLES,
        SUA_EXPORT_ITEM,
        SUA_IMPORT_ITEM,
        SUA_TABLES,
    )
except ImportError:
    from geo import parse_value
    from paths import DATA_DIR, RAW_DIR, ensure_data_dirs
    from trade_tables import (
        IMT_PCG_TABLES,
        SUA_EXPORT_ITEM,
        SUA_IMPORT_ITEM,
        SUA_TABLES,
    )

ensure_data_dirs()
DB_PATH = DATA_DIR / "trade.db"
FINAL_CSV = DATA_DIR / "trade_long.csv"
LONG_TABLE = "trade_long"
ANNUAL_TABLE = "trade_annual"
DIM_PREFIX = "trade_dim"
JOIN_KEYS = [
    "year",
    "month",
    "quarter",
    "semester",
    "flow",
    "data_family",
    "crop_group",
    "crop_subtype",
    "partner_country",
    "is_aggregate",
]
FINAL_FIELDS = JOIN_KEYS + ["volume_mt", "value_usd", "value_php"]
ANNUAL_MONTH = 0


def parse_trade_value(raw: Any) -> float | None:
    if raw is None or raw == "":
        return None
    if isinstance(raw, (int, float)):
        return float(raw)
    text = str(raw).strip()
    if text in {"", "..", "...", "-", "NA", "N/A", "a/", "b/", "c/"}:
        return None
    return parse_value(raw)


def clean_label(label: str) -> str | None:
    name = re.sub(r"^\.+", "", (label or "")).strip()
    name = re.sub(r"\s+", " ", name).strip()
    return name or None


def _flow_from_sua_item(item_label: str) -> str | None:
    if item_label == SUA_IMPORT_ITEM:
        return "import"
    if item_label == SUA_EXPORT_ITEM:
        return "export"
    return None


def _sua_rows_from_csv(path: Path, sector: str) -> list[dict]:
    rows: list[dict] = []
    if not path.is_file():
        return rows
    with path.open(encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            commodity = clean_label(row.get("commodity_label") or "")
            flow = _flow_from_sua_item((row.get("item_label") or "").strip())
            if not commodity or not flow:
                continue
            try:
                year = int(row.get("year") or "")
            except (TypeError, ValueError):
                continue
            volume = parse_trade_value(row.get("value"))
            if volume is None:
                continue
            quarter = 0
            semester = 0
            rows.append(
                {
                    "year": year,
                    "month": ANNUAL_MONTH,
                    "quarter": quarter,
                    "semester": semester,
                    "flow": flow,
                    "data_family": "sua_annual",
                    "crop_group": sector,
                    "crop_subtype": commodity,
                    "partner_country": "Philippines",
                    "is_aggregate": 0,
                    "volume_mt": volume,
                    "value_usd": None,
                    "value_php": None,
                }
            )
    return rows


def _imt_rows_from_csv(path: Path) -> list[dict]:
    """Pivot Item dimension into volume_mt / value_usd / value_php on one row."""
    bucket: dict[tuple, dict[str, Any]] = {}
    if not path.is_file():
        return []
    with path.open(encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            flow = (row.get("flow") or "").strip().lower()
            if flow not in ("import", "export"):
                continue
            commodity = clean_label(row.get("commodity_label") or "")
            partner = clean_label(row.get("partner_country") or "")
            if not commodity or not partner:
                continue
            try:
                year = int(row.get("year") or "")
            except (TypeError, ValueError):
                continue
            item = (row.get("item_label") or "").strip()
            value = parse_trade_value(row.get("value"))
            if value is None:
                continue
            key = (flow, year, commodity, partner)
            entry = bucket.get(key)
            if not entry:
                entry = {
                    "year": year,
                    "month": ANNUAL_MONTH,
                    "quarter": 0,
                    "semester": 0,
                    "flow": flow,
                    "data_family": "imt_pcg",
                    "crop_group": "Trade",
                    "crop_subtype": commodity,
                    "partner_country": partner,
                    "is_aggregate": 0,
                    "volume_mt": None,
                    "value_usd": None,
                    "value_php": None,
                }
                bucket[key] = entry
            if item == "Quantity":
                entry["volume_mt"] = value
            elif item == "FOB":
                entry["value_usd"] = value
            elif item == "CIF":
                entry["value_php"] = value

    out: list[dict] = []
    for entry in bucket.values():
        if entry["volume_mt"] is None and entry["value_usd"] is None and entry["value_php"] is None:
            continue
        out.append(entry)
    return out


def load_all_rows() -> list[dict]:
    combined: list[dict] = []
    for spec in SUA_TABLES:
        combined.extend(_sua_rows_from_csv(RAW_DIR / spec["csv"], spec["sector"]))
    for spec in IMT_PCG_TABLES:
        combined.extend(_imt_rows_from_csv(RAW_DIR / spec["csv"]))
    combined.sort(
        key=lambda r: (
            r["data_family"],
            r["flow"],
            r["year"],
            r["crop_group"],
            r["crop_subtype"],
            r["partner_country"],
        )
    )
    return combined


def ensure_schema(conn: sqlite3.Connection) -> None:
    conn.execute(f"DROP TABLE IF EXISTS {LONG_TABLE}")
    conn.execute(
        f"""
        CREATE TABLE {LONG_TABLE} (
            year INTEGER NOT NULL,
            month INTEGER NOT NULL,
            quarter INTEGER NOT NULL,
            semester INTEGER NOT NULL,
            flow TEXT NOT NULL,
            data_family TEXT NOT NULL,
            crop_group TEXT NOT NULL,
            crop_subtype TEXT NOT NULL,
            partner_country TEXT NOT NULL,
            is_aggregate INTEGER NOT NULL,
            volume_mt REAL,
            value_usd REAL,
            value_php REAL
        )
        """
    )
    conn.execute(f"CREATE INDEX IF NOT EXISTS idx_{LONG_TABLE}_flow_year ON {LONG_TABLE}(flow, year)")
    conn.execute(
        f"CREATE INDEX IF NOT EXISTS idx_{LONG_TABLE}_family_flow "
        f"ON {LONG_TABLE}(data_family, flow, year, crop_subtype)"
    )
    conn.execute(
        f"CREATE INDEX IF NOT EXISTS idx_{LONG_TABLE}_partner "
        f"ON {LONG_TABLE}(flow, partner_country, year)"
    )


def ensure_trade_annual(conn: sqlite3.Connection) -> None:
    conn.execute(f"DROP TABLE IF EXISTS {ANNUAL_TABLE}")
    conn.execute(
        f"""
        CREATE TABLE {ANNUAL_TABLE} AS
        SELECT year, flow, data_family, crop_group, crop_subtype, partner_country,
               SUM(volume_mt) AS volume_mt,
               SUM(value_usd) AS value_usd,
               SUM(value_php) AS value_php
        FROM {LONG_TABLE}
        GROUP BY year, flow, data_family, crop_group, crop_subtype, partner_country
        """
    )
    conn.execute(f"CREATE INDEX IF NOT EXISTS idx_{ANNUAL_TABLE}_flow_year ON {ANNUAL_TABLE}(flow, year)")


def ensure_trade_dims(conn: sqlite3.Connection) -> None:
    for suffix in ("year", "flow", "partner", "crop", "family"):
        conn.execute(f"DROP TABLE IF EXISTS {DIM_PREFIX}_{suffix}")
    conn.execute(f"CREATE TABLE {DIM_PREFIX}_year AS SELECT DISTINCT year AS value FROM {ANNUAL_TABLE} ORDER BY year")
    conn.execute(f"CREATE TABLE {DIM_PREFIX}_flow AS SELECT DISTINCT flow AS value FROM {ANNUAL_TABLE} ORDER BY flow")
    conn.execute(
        f"CREATE TABLE {DIM_PREFIX}_partner AS "
        f"SELECT DISTINCT partner_country AS value FROM {ANNUAL_TABLE} ORDER BY partner_country"
    )
    conn.execute(
        f"CREATE TABLE {DIM_PREFIX}_crop AS "
        f"SELECT DISTINCT crop_group, crop_subtype FROM {ANNUAL_TABLE} ORDER BY crop_group, crop_subtype"
    )
    conn.execute(
        f"CREATE TABLE {DIM_PREFIX}_family AS "
        f"SELECT DISTINCT data_family AS value FROM {ANNUAL_TABLE} ORDER BY data_family"
    )


def ensure_trade_perf(conn: sqlite3.Connection, *, force: bool = False) -> None:
    has_annual = conn.execute(
        f"SELECT 1 FROM sqlite_master WHERE type='table' AND name='{ANNUAL_TABLE}'"
    ).fetchone()
    needs_rebuild = force or not has_annual
    if has_annual and not force:
        long_n = conn.execute(f"SELECT COUNT(*) FROM {LONG_TABLE}").fetchone()[0]
        annual_n = conn.execute(f"SELECT COUNT(*) FROM {ANNUAL_TABLE}").fetchone()[0]
        if annual_n <= 0 or long_n <= 0:
            needs_rebuild = True
    if needs_rebuild:
        ensure_trade_annual(conn)
    ensure_trade_dims(conn)
    conn.commit()


INSERT_SQL = (
    f"INSERT INTO {LONG_TABLE} ({', '.join(FINAL_FIELDS)}) "
    f"VALUES ({', '.join(':' + f for f in FINAL_FIELDS)})"
)
BATCH_SIZE = 5000


def write_final_csv(rows: list[dict]) -> Path:
    tmp = FINAL_CSV.with_suffix(".tmp.csv")
    with tmp.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=FINAL_FIELDS, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
    try:
        tmp.replace(FINAL_CSV)
    except PermissionError:
        FINAL_CSV.write_bytes(tmp.read_bytes())
        tmp.unlink(missing_ok=True)
    return FINAL_CSV


def write_sqlite(rows: list[dict]) -> Path:
    conn = sqlite3.connect(DB_PATH)
    try:
        ensure_schema(conn)
        batch: list[dict] = []
        for row in rows:
            batch.append(row)
            if len(batch) >= BATCH_SIZE:
                conn.executemany(INSERT_SQL, batch)
                batch.clear()
        if batch:
            conn.executemany(INSERT_SQL, batch)
        ensure_trade_perf(conn, force=True)
        conn.commit()
    finally:
        conn.close()
    return DB_PATH


def write_sqlite_from_final_csv(path: Path | None = None) -> Path:
    csv_path = path or FINAL_CSV
    rows: list[dict] = []
    with csv_path.open(encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            rows.append(
                {
                    "year": int(row["year"]),
                    "month": int(row.get("month") or 0),
                    "quarter": int(row.get("quarter") or 0),
                    "semester": int(row.get("semester") or 0),
                    "flow": row["flow"],
                    "data_family": row["data_family"],
                    "crop_group": row["crop_group"],
                    "crop_subtype": row["crop_subtype"],
                    "partner_country": row["partner_country"],
                    "is_aggregate": int(float(row.get("is_aggregate") or 0)),
                    "volume_mt": parse_trade_value(row.get("volume_mt")),
                    "value_usd": parse_trade_value(row.get("value_usd")),
                    "value_php": parse_trade_value(row.get("value_php")),
                }
            )
    return write_sqlite(rows)


def _update_trade_source_row_counts(rows: list[dict]) -> None:
    path = DATA_DIR / "trade_source.json"
    spec: dict[str, Any] = {}
    if path.is_file():
        spec = json.loads(path.read_text(encoding="utf-8"))
    by_family: dict[str, int] = {}
    for row in rows:
        fam = row.get("data_family") or "unknown"
        by_family[fam] = by_family.get(fam, 0) + 1
    spec.update(
        {
            "phase": 1,
            "status": "pipeline_ready",
            "long_row_count": len(rows),
            "long_rows_by_family": by_family,
        }
    )
    path.write_text(json.dumps(spec, indent=2), encoding="utf-8")


def transform_from_csvs() -> int:
    rows = load_all_rows()
    if not rows:
        raise RuntimeError("No trade rows produced; run python -m scraping.fetch_trade first.")
    write_final_csv(rows)
    write_sqlite(rows)
    _update_trade_source_row_counts(rows)
    return len(rows)


def load_csv_rows(path: Path) -> list[dict]:
    rows: list[dict] = []
    with path.open(encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            rows.append(row)
    return rows


if __name__ == "__main__":
    count = transform_from_csvs()
    print(f"Wrote {count:,} rows to {FINAL_CSV} and {DB_PATH}")
"""
Fetch agricultural trade observations from PSA OpenSTAT / BetterGov.

Families:
  - SUA (Supply Utilization Accounts): annual metric tons, SU Imports / UT Exports
  - IMT PCG: partner country, FOB (USD), CIF (PHP on imports), Quantity
"""

from __future__ import annotations

import csv
import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

try:
    from .data_source import px as bettergov
    from .paths import DATA_DIR, RAW_DIR, ensure_data_dirs
    from .trade_tables import (
        IMT_PCG_TABLES,
        IMT_PCG_VALUE_ITEMS,
        SUA_EXPORT_ITEM,
        SUA_IMPORT_ITEM,
        SUA_TABLES,
    )
except ImportError:
    from data_source import px as bettergov
    from paths import DATA_DIR, RAW_DIR, ensure_data_dirs
    from trade_tables import (
        IMT_PCG_TABLES,
        IMT_PCG_VALUE_ITEMS,
        SUA_EXPORT_ITEM,
        SUA_IMPORT_ITEM,
        SUA_TABLES,
    )

MAX_POINTS = 5000
SUA_OBS_FIELDS = ["sector", "commodity_label", "year", "item_label", "value"]
IMT_OBS_FIELDS = ["flow", "commodity_label", "partner_country", "year", "item_label", "value"]


def _chunks(items: list[Any], size: int) -> list[list[Any]]:
    return [items[i : i + size] for i in range(0, len(items), size)]


def _codes(values: list[dict[str, str]]) -> list[str]:
    return [str(item["code"]) for item in values if (item.get("label") or "").strip()]


def _code_by_label(values: list[dict[str, str]], label: str) -> str | None:
    for item in values:
        if item.get("label") == label:
            return str(item["code"])
    return None


def _year_pairs(values: list[dict[str, str]], year_from: int = 1990) -> list[tuple[str, int]]:
    pairs: list[tuple[str, int]] = []
    for item in values:
        try:
            year = int(item["label"])
        except (TypeError, ValueError):
            continue
        if year >= year_from:
            pairs.append((str(item["code"]), year))
    pairs.sort(key=lambda item: item[1])
    return pairs


def _row_map(dimensions: list[dict[str, str]], row: dict[str, Any]) -> dict[str, Any]:
    labels = row.get("labels") or []
    codes = row.get("codes") or []
    mapped: dict[str, Any] = {"value": row.get("value"), "status": row.get("status")}
    for index, dim in enumerate(dimensions):
        mapped[dim.get("code")] = {
            "code": codes[index] if index < len(codes) else None,
            "label": labels[index] if index < len(labels) else None,
        }
    return mapped


def _csv_has_rows(path: Path) -> bool:
    if not path.exists() or path.stat().st_size < 32:
        return False
    with path.open(encoding="utf-8", newline="") as fh:
        reader = csv.reader(fh)
        next(reader, None)
        return next(reader, None) is not None


def _merge_trade_source(patch: dict[str, Any]) -> None:
    path = DATA_DIR / "trade_source.json"
    base: dict[str, Any] = {}
    if path.is_file():
        base = json.loads(path.read_text(encoding="utf-8"))
    base.update(patch)
    path.write_text(json.dumps(base, indent=2), encoding="utf-8")


def fetch_sua_table(spec: dict[str, Any], *, skip_existing: bool) -> dict[str, Any]:
    sector = spec["sector"]
    out_csv = RAW_DIR / spec["csv"]
    if skip_existing and _csv_has_rows(out_csv):
        return {"sector": sector, "csv": out_csv.name, "skipped": True}

    summary = bettergov.find_dataset(spec["path"].split("/")[-1])
    dataset = bettergov.get_dataset(summary["id"])
    release = dataset["release"]
    commodities = bettergov.list_all_values(dataset["id"], "Commodity", release)
    years = bettergov.list_all_values(dataset["id"], "Year", release)
    items = bettergov.list_all_values(dataset["id"], "Item", release)
    import_code = _code_by_label(items, SUA_IMPORT_ITEM)
    export_code = _code_by_label(items, SUA_EXPORT_ITEM)
    if not import_code or not export_code:
        raise RuntimeError(f"{spec['path']}: missing SU Imports / UT Exports items")
    item_codes = [import_code, export_code]
    crop_codes = _codes(commodities)
    year_pairs = _year_pairs(years)
    if not crop_codes or not year_pairs:
        raise RuntimeError(f"Incomplete SUA dimensions for {sector}")

    per_year = max(1, len(crop_codes) * len(item_codes))
    crop_chunk = max(1, min(len(crop_codes), MAX_POINTS // per_year))
    crop_groups = _chunks(crop_codes, crop_chunk)
    total_queries = len(year_pairs) * len(crop_groups)
    print(f"  SUA {sector}: {len(year_pairs)} years, {len(crop_codes)} commodities (~{total_queries} queries)")

    count = 0
    out_csv.parent.mkdir(parents=True, exist_ok=True)
    with out_csv.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=SUA_OBS_FIELDS)
        writer.writeheader()
        query_i = 0
        for year_code, year in year_pairs:
            for crops in crop_groups:
                query_i += 1
                if query_i == 1 or query_i % 20 == 0 or query_i == total_queries:
                    print(f"    {sector} {year} query {query_i}/{total_queries}")
                result = bettergov.query_dataset(
                    dataset["id"],
                    release,
                    {
                        "Commodity": crops,
                        "Year": [year_code],
                        "Item": item_codes,
                    },
                )
                time.sleep(0.35)
                dimensions = result.get("dimensions") or []
                for row in result.get("rows") or []:
                    mapped = _row_map(dimensions, row)
                    commodity = (mapped.get("Commodity") or {}).get("label") or ""
                    item = (mapped.get("Item") or {}).get("label") or ""
                    val = mapped.get("value")
                    if val is None and mapped.get("status"):
                        val = ""
                    writer.writerow(
                        {
                            "sector": sector,
                            "commodity_label": commodity,
                            "year": year,
                            "item_label": item,
                            "value": val if val is not None else "",
                        }
                    )
                    count += 1

    return {
        "family": "sua_annual",
        "path": spec["path"],
        "sector": sector,
        "csv": out_csv.name,
        "observation_count": count,
        "skipped": False,
    }


def fetch_imt_pcg_table(spec: dict[str, Any], *, skip_existing: bool) -> dict[str, Any]:
    flow = spec.get("flow") or ("export" if spec["sector"] == "Exports" else "import")
    partner_dim = spec.get("partner_dim") or (
        "Country Of Destination" if flow == "export" else "Country of Origin"
    )
    out_csv = RAW_DIR / spec["csv"]
    if skip_existing and _csv_has_rows(out_csv):
        return {"flow": flow, "csv": out_csv.name, "skipped": True}

    summary = bettergov.find_dataset(spec["path"].split("/")[-1])
    dataset = bettergov.get_dataset(summary["id"])
    release = dataset["release"]
    commodities = bettergov.list_all_values(dataset["id"], "Commodity", release)
    partners = bettergov.list_all_values(dataset["id"], partner_dim, release)
    years = bettergov.list_all_values(dataset["id"], "Year", release)
    items = bettergov.list_all_values(dataset["id"], "Item", release)
    item_labels = IMT_PCG_VALUE_ITEMS.get(flow, IMT_PCG_VALUE_ITEMS["export"])
    item_codes = [c for c in (_code_by_label(items, label) for label in item_labels) if c]
    if not item_codes:
        raise RuntimeError(f"{spec['path']}: no Item codes for {item_labels}")

    comm_codes = _codes(commodities)
    partner_codes = _codes(partners)
    year_pairs = _year_pairs(years, year_from=2000)
    if not comm_codes or not partner_codes or not year_pairs:
        raise RuntimeError(f"Incomplete IMT PCG dimensions for {flow}")

    points_per_query = len(item_codes)
    comm_chunk = max(1, min(len(comm_codes), 40))
    partner_chunk = max(1, min(len(partner_codes), MAX_POINTS // max(1, comm_chunk * points_per_query)))
    comm_groups = _chunks(comm_codes, comm_chunk)
    partner_groups = _chunks(partner_codes, partner_chunk)
    total_queries = len(year_pairs) * len(comm_groups) * len(partner_groups)
    print(
        f"  IMT PCG {flow}: {len(year_pairs)} years, comm chunk {comm_chunk}, "
        f"partner chunk {partner_chunk} (~{total_queries} queries)"
    )

    count = 0
    out_csv.parent.mkdir(parents=True, exist_ok=True)
    with out_csv.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=IMT_OBS_FIELDS)
        writer.writeheader()
        query_i = 0
        for year_code, year in year_pairs:
            for comms in comm_groups:
                for partners_sel in partner_groups:
                    query_i += 1
                    if query_i == 1 or query_i % 50 == 0 or query_i == total_queries:
                        print(f"    IMT {flow} {year} query {query_i}/{total_queries}")
                    result = bettergov.query_dataset(
                        dataset["id"],
                        release,
                        {
                            "Commodity": comms,
                            partner_dim: partners_sel,
                            "Year": [year_code],
                            "Item": item_codes,
                        },
                    )
                    time.sleep(0.35)
                    dimensions = result.get("dimensions") or []
                    for row in result.get("rows") or []:
                        mapped = _row_map(dimensions, row)
                        commodity = (mapped.get("Commodity") or {}).get("label") or ""
                        partner = (mapped.get(partner_dim) or {}).get("label") or ""
                        item = (mapped.get("Item") or {}).get("label") or ""
                        val = mapped.get("value")
                        if val is None and mapped.get("status"):
                            val = ""
                        writer.writerow(
                            {
                                "flow": flow,
                                "commodity_label": commodity,
                                "partner_country": partner,
                                "year": year,
                                "item_label": item,
                                "value": val if val is not None else "",
                            }
                        )
                        count += 1

    return {
        "family": "imt_pcg",
        "path": spec["path"],
        "flow": flow,
        "csv": out_csv.name,
        "observation_count": count,
        "skipped": False,
    }


def fetch_trade(
    *,
    skip_existing: bool = True,
    sua: bool = True,
    imt_pcg: bool = True,
) -> dict[str, Any]:
    ensure_data_dirs()
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    tables: list[dict[str, Any]] = []
    csv_paths: list[Path] = []

    if sua:
        print("Fetching Supply Utilization Accounts trade volumes…")
        for spec in SUA_TABLES:
            meta = fetch_sua_table(spec, skip_existing=skip_existing)
            tables.append(meta)
            csv_paths.append(RAW_DIR / spec["csv"])

    if imt_pcg:
        print("Fetching IMT commodity-group (partner) trade values…")
        for spec in IMT_PCG_TABLES:
            meta = fetch_imt_pcg_table(spec, skip_existing=skip_existing)
            tables.append(meta)
            csv_paths.append(RAW_DIR / spec["csv"])

    provenance = {
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "api_origin": bettergov.API_ORIGIN,
        "tables": tables,
    }
    _merge_trade_source(
        {
            "phase": 1,
            "status": "fetched",
            "fetched_at": provenance["fetched_at"],
            "api_origin": provenance["api_origin"],
            "fetch_tables": tables,
        }
    )
    return {"csv_paths": csv_paths, "provenance": provenance}


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Fetch PSA agricultural trade raw observations.")
    parser.add_argument("--force", action="store_true", help="Re-download even if raw CSV exists.")
    parser.add_argument("--sua-only", action="store_true", help="Fetch SUA tables only.")
    parser.add_argument("--imt-only", action="store_true", help="Fetch IMT PCG tables only.")
    args = parser.parse_args()
    fetch_trade(
        skip_existing=not args.force,
        sua=not args.imt_only,
        imt_pcg=not args.sua_only,
    )
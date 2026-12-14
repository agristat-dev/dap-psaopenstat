"""Phase 0: discover PSA trade / SUA datasets via BetterGov search and OpenSTAT metadata."""
from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scraping import bettergov, openstat_px

SEARCH_QUERIES = [
    "Supply Utilization Accounts",
    "Fruits: Supply Utilization",
    "Rice and Corn: Supply Utilization",
    "Vegetables: Supply Utilization",
    "Philippine Imports by Commodity Group",
    "Philippine Exports by Commodity Group",
    "Monthly CIF Value of Philippine Imports",
    "Monthly FOB Value of Philippine Export",
    "Monthly Quantity of Philippine Import",
    "Monthly Quantity of Philippine Export",
    "Import Dependency Ratio",
    "Self-Sufficiency Ratio",
]

IMPORT_EXPORT_ITEMS_SUA = ("SU Imports", "UT Exports")


def search_bettergov() -> list[dict]:
    seen: set[str] = set()
    rows: list[dict] = []
    for q in SEARCH_QUERIES:
        try:
            payload = bettergov.get_json("/datasets", q=q, ready="true", limit=25)
        except bettergov.BetterGovError as exc:
            print(f"search failed {q!r}: {exc}", file=sys.stderr)
            continue
        for row in payload.get("data") or []:
            path = str(row.get("path") or "")
            if not path or path in seen:
                continue
            seen.add(path)
            rows.append(
                {
                    "bettergov_id": row.get("id"),
                    "path": path,
                    "title": row.get("title"),
                    "search_hit": q,
                }
            )
    return sorted(rows, key=lambda r: r["path"] or "")


def describe_openstat(path_token: str) -> dict | None:
    db_path = path_token.replace(".px", "").strip("/")
    if db_path.count("/") < 2:
        return None
    try:
        meta = openstat_px._load_metadata(db_path)  # noqa: SLF001
    except openstat_px.BetterGovError as exc:
        return {"path": db_path, "openstat_error": str(exc)[:200]}
    variables = []
    for var in meta.get("variables") or []:
        code = var.get("code") or ""
        values = var.get("values") or []
        texts = var.get("valueTexts") or []
        labels = [str(t) for t in texts[:12]]
        if len(texts) > 12:
            labels.append(f"... (+{len(texts) - 12} more)")
        variables.append(
            {
                "code": code,
                "value_count": len(values),
                "sample_labels": labels,
            }
        )
    item_labels: list[str] = []
    for var in meta.get("variables") or []:
        if (var.get("code") or "").lower() in ("item", "items"):
            item_labels = [str(t) for t in (var.get("valueTexts") or [])]
            break
    has_su_import = any("SU Imports" in t for t in item_labels)
    has_ut_export = any("UT Exports" in t for t in item_labels)
    return {
        "path": db_path,
        "title": meta.get("title"),
        "updated": meta.get("updated") or meta.get("lastUpdated"),
        "unit": meta.get("unit"),
        "variables": variables,
        "has_su_imports": has_su_import,
        "has_ut_exports": has_ut_export,
        "item_labels": item_labels[:20],
    }


def sample_query(path: str, release: str, selection: dict, label: str) -> dict:
    try:
        ds_id = path.replace(".px", "").replace("/", "__")
        # BetterGov uses opaque ids from search; query by path via find
        found = bettergov.find_dataset(path.replace(".px", "").split("/")[-1])
        ds = bettergov.get_dataset(found["id"])
        rel = ds.get("release") or release
        data = bettergov.query_dataset(found["id"], rel, selection)
        rows = data.get("rows") or []
        return {
            "probe": label,
            "dataset_id": found["id"],
            "path": path,
            "row_count": len(rows),
            "sample": rows[:3],
        }
    except Exception as exc:
        return {"probe": label, "path": path, "error": str(exc)[:300]}


def main() -> None:
    discovered = search_bettergov()
    print(f"BetterGov unique paths: {len(discovered)}")

    enriched: list[dict] = []
    for row in discovered:
        desc = describe_openstat(row["path"])
        enriched.append({**row, "openstat": desc})

    # Probe metadata on key table families (first of each pattern)
    key_paths = []
    for prefix in (
        "2B/AA/SU/",
        "2L/IMT/PCG/",
        "2L/IMT/FOB/",
        "2L/IMT/CIF/",
        "2L/IMT/QTY/",
        "2L/IMT/AVI/",
        "2L/IMT/AVE/",
    ):
        for row in enriched:
            p = row["path"] or ""
            if p.startswith(prefix) and p not in key_paths:
                key_paths.append(p)
                if len([k for k in key_paths if k.startswith(prefix)]) >= 2:
                    break

    probes: list[dict] = []
    # Try SUA non-food sample if present
    sua_path = next((r["path"] for r in enriched if "0012B5ESUA0" in (r["path"] or "")), None)
    if sua_path:
        found = bettergov.find_dataset("0012B5ESUA0")
        ds = bettergov.get_dataset(found["id"])
        rel = ds["release"]
        dims = {}
        for dim in ("Commodity", "Year", "Item"):
            vals = bettergov.list_all_values(found["id"], dim, rel)
            dims[dim] = vals

        def code(dim: str, label: str) -> str:
            for v in dims[dim]:
                if v["label"] == label:
                    return v["code"]
            raise KeyError(label)

        sel = {
            "Commodity": [code("Commodity", "Rice")],
            "Year": [code("Year", "2022")],
            "Item": [code("Item", "SU Imports"), code("Item", "UT Exports")],
        }
        try:
            data = bettergov.query_dataset(found["id"], rel, sel)
            probes.append(
                {
                    "probe": "SUA Rice 2022 import/export MT",
                    "path": sua_path,
                    "rows": data.get("rows") or [],
                }
            )
        except Exception as exc:
            probes.append({"probe": "SUA Rice 2022", "error": str(exc)})

    discovery_path = ROOT / "docs" / "trade_phase0_discovery.json"
    discovery_path.parent.mkdir(parents=True, exist_ok=True)
    discovery_payload = {
        "phase": 0,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "discovered_dataset_count": len(enriched),
        "datasets": enriched,
        "probes": probes,
    }
    discovery_path.write_text(json.dumps(discovery_payload, indent=2), encoding="utf-8")

    spec_path = ROOT / "data" / "trade_source.json"

    # Human-readable summary on stdout
    sua_tables = [r for r in enriched if (r.get("path") or "").startswith("2B/AA/SU/")]
    imt_pcg = [r for r in enriched if "/IMT/PCG/" in (r.get("path") or "")]
    imt_monthly = [
        r
        for r in enriched
        if any(x in (r.get("path") or "") for x in ("/IMT/FOB/", "/IMT/CIF/", "/IMT/QTY/", "/IMT/GKE/"))
    ]
    print(f"SUA tables: {len(sua_tables)}")
    print(f"IMT commodity group (PCG): {len(imt_pcg)}")
    print(f"IMT monthly measure tables: {len(imt_monthly)}")
    print(f"Wrote {discovery_path}")
    if spec_path.is_file():
        print(f"Curated spec (unchanged): {spec_path}")
    else:
        print(f"Missing curated spec at {spec_path}")


if __name__ == "__main__":
    main()
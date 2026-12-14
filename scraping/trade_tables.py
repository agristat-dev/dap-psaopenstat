"""
Phase 0 — canonical PSA OpenSTAT / BetterGov table map for agricultural trade.

Used by fetch_trade (Phase 1) and documented in data/trade_source.json.
"""

from __future__ import annotations

from typing import Any, TypedDict

# Supply Utilization Accounts (annual, metric tons, national, no partner country)
SUA_IMPORT_ITEM = "SU Imports"
SUA_EXPORT_ITEM = "UT Exports"

SUA_FLOW_ITEMS: dict[str, str] = {
    "import": SUA_IMPORT_ITEM,
    "export": SUA_EXPORT_ITEM,
}


class TradeTableSpec(TypedDict, total=False):
    path: str
    sector: str
    flow: str
    partner_dim: str
    csv: str
    dimensions: list[str]
    unit: str
    frequency: str


SUA_TABLES: list[TradeTableSpec] = [
    {
        "path": "2B/AA/SU/0012B5ESUA0",
        "sector": "Rice and Corn",
        "csv": "sua_rice_corn_obs.csv",
        "dimensions": ["Commodity", "Year", "Item"],
        "unit": "metric ton",
        "frequency": "annual",
    },
    {
        "path": "2B/AA/SU/0022B5ESUA1",
        "sector": "Rootcrops",
        "csv": "sua_rootcrops_obs.csv",
        "dimensions": ["Commodity", "Year", "Item"],
        "unit": "metric ton",
        "frequency": "annual",
    },
    {
        "path": "2B/AA/SU/0032B5ESUA2",
        "sector": "Vegetables",
        "csv": "sua_vegetables_obs.csv",
        "dimensions": ["Commodity", "Year", "Item"],
        "unit": "metric ton",
        "frequency": "annual",
    },
    {
        "path": "2B/AA/SU/0042B5ESUA3",
        "sector": "Nuts",
        "csv": "sua_nuts_obs.csv",
        "dimensions": ["Commodity", "Year", "Item"],
        "unit": "metric ton",
        "frequency": "annual",
    },
    {
        "path": "2B/AA/SU/0052B5ESUA4",
        "sector": "Fruits",
        "csv": "sua_fruits_obs.csv",
        "dimensions": ["Commodity", "Year", "Item"],
        "unit": "metric ton",
        "frequency": "annual",
    },
    {
        "path": "2B/AA/SU/0062B5ESUA5",
        "sector": "Commercial Crops",
        "csv": "sua_commercial_obs.csv",
        "dimensions": ["Commodity", "Year", "Item"],
        "unit": "metric ton",
        "frequency": "annual",
    },
    {
        "path": "2B/AA/SU/0072B5ESUA6",
        "sector": "Non-food",
        "csv": "sua_nonfood_obs.csv",
        "dimensions": ["Commodity", "Year", "Item"],
        "unit": "metric ton",
        "frequency": "annual",
    },
    {
        "path": "2B/AA/SU/0082B5ESUA7",
        "sector": "Livestock",
        "csv": "sua_livestock_obs.csv",
        "dimensions": ["Commodity", "Year", "Item"],
        "unit": "metric ton",
        "frequency": "annual",
    },
    {
        "path": "2B/AA/SU/0092B5ESUA8",
        "sector": "Poultry",
        "csv": "sua_poultry_obs.csv",
        "dimensions": ["Commodity", "Year", "Item"],
        "unit": "metric ton",
        "frequency": "annual",
    },
    {
        "path": "2B/AA/SU/0102B5ESUA9",
        "sector": "Fishery",
        "csv": "sua_fishery_obs.csv",
        "dimensions": ["Commodity", "Year", "Item"],
        "unit": "metric ton",
        "frequency": "annual",
    },
]

# International Merchandise Trade — commodity group (partner country, annual 2000–2025)
IMT_PCG_TABLES: list[TradeTableSpec] = [
    {
        "path": "2L/IMT/PCG/0012L4DGXA0",
        "sector": "Exports",
        "flow": "export",
        "partner_dim": "Country Of Destination",
        "csv": "imt_pcg_export_obs.csv",
        "dimensions": ["Commodity", "Country Of Destination", "Year", "Item"],
        "unit": "see Item (FOB USD, Quantity, Gross Kilo)",
        "frequency": "annual",
    },
    {
        "path": "2L/IMT/PCG/0022L4DGMA0",
        "sector": "Imports",
        "flow": "import",
        "partner_dim": "Country of Origin",
        "csv": "imt_pcg_import_obs.csv",
        "dimensions": ["Commodity", "Country of Origin", "Year", "Item"],
        "unit": "see Item (FOB, CIF, Quantity, Gross Kilo)",
        "frequency": "annual",
    },
]

# Raw Item labels to pull per flow (reshape maps FOB → value_usd, CIF → value_php).
IMT_PCG_VALUE_ITEMS: dict[str, list[str]] = {
    "export": ["Quantity", "FOB"],
    "import": ["Quantity", "FOB", "CIF"],
}

# Monthly IMT tables are published one PX file per calendar year (FOB/CIF/QTY/GKE × import/export).
IMT_MONTHLY_FAMILIES: dict[str, dict[str, Any]] = {
    "import_cif_value": {
        "folder": "2L/IMT/CIF",
        "title_pattern": "Monthly CIF Value of Philippine Imports",
        "dimensions": ["Commodity Code", "Country", "Year", "Period"],
        "flow": "import",
        "measure": "value_usd",
    },
    "export_fob_value": {
        "folder": "2L/IMT/FOB",
        "title_pattern": "Monthly FOB Value",
        "dimensions": ["Commodity Code", "Country", "Year", "Period"],
        "flow": "export",
        "measure": "value_usd",
    },
    "import_qty": {
        "folder": "2L/IMT/QTY",
        "title_pattern": "Monthly Quantity of Philippine Imports",
        "dimensions": ["Commodity Code", "Country", "Year", "Period"],
        "flow": "import",
        "measure": "quantity",
    },
    "export_qty": {
        "folder": "2L/IMT/QTY",
        "title_pattern": "Monthly Quantity of Philippine Export",
        "dimensions": ["Commodity Code", "Country", "Year", "Period"],
        "flow": "export",
        "measure": "quantity",
    },
}

# Long-table columns (Phase 1 reshape_trade.py)
LONG_SCHEMA_FIELDS = [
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
    "volume_mt",
    "value_usd",
    "value_php",
]
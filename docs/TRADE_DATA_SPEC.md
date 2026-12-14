# Agricultural import / export — Phase 0 data spec

This document records discovery for **import and export dashboards** under **Marketing & Trade**. Machine-readable constants live in [`data/trade_source.json`](../data/trade_source.json) and [`scraping/trade_tables.py`](../scraping/trade_tables.py). Full BetterGov/OpenSTAT metadata for 93 matched datasets is in [`trade_phase0_discovery.json`](trade_phase0_discovery.json).

## Recommended product shape (signed off in Phase 0)

| Topic | Decision |
|--------|-----------|
| Dashboards | **One** dashboard: `/dashboards/agri-trade` with **Import / Export** toggle |
| MVP data | **Supply Utilization Accounts (SUA)** — metric tons, annual, by agricultural commodity |
| Stretch | **IMT commodity group (PCG)** — partner country + FOB/CIF/quantity, annual 2000–2025 |
| Later | Monthly IMT by year (`2L/IMT/FOB`, `CIF`, `QTY`, `GKE`) — one PX file per calendar year |
| Geography | SUA = national only; partner charts from IMT |
| Metrics v1 | Quantity (MT) from SUA |
| Metrics v2 | USD (FOB/CIF) + quantity from IMT `Item` dimension |

## Data families

### 1. Supply Utilization Accounts (primary for MVP)

**Folder:** `2B/AA/SU/` on [PSA OpenSTAT](https://openstat.psa.gov.ph/)

**Ten sector tables** (paths use matrix prefix `2B5ESUA*`, not legacy `2B5FSUA*`):

| Path | Sector |
|------|--------|
| `2B/AA/SU/0012B5ESUA0` | Rice and Corn |
| `2B/AA/SU/0022B5ESUA1` | Rootcrops |
| `2B/AA/SU/0032B5ESUA2` | Vegetables |
| `2B/AA/SU/0042B5ESUA3` | Nuts |
| `2B/AA/SU/0052B5ESUA4` | Fruits |
| `2B/AA/SU/0062B5ESUA5` | Commercial Crops |
| `2B/AA/SU/0072B5ESUA6` | Non-food |
| `2B/AA/SU/0082B5ESUA7` | Livestock |
| `2B/AA/SU/0092B5ESUA8` | Poultry |
| `2B/AA/SU/0102B5ESUA9` | Fishery |

**Dimensions:** `Commodity`, `Year`, `Item`

**Trade-relevant items:**

- **Import:** `SU Imports`
- **Export:** `UT Exports`

**Unit:** metric ton (per table footnotes on OpenSTAT).

**Update frequency:** Annual (Agricultural Accounts Division; metadata cites annual updates).

**Long-table mapping (Phase 1):**

| Column | Source |
|--------|--------|
| `flow` | `import` / `export` from `Item` |
| `crop_group` | Sector name (e.g. Fruits) |
| `crop_subtype` | `Commodity` |
| `year` | `Year` |
| `volume_mt` | Value for import/export rows |
| `partner_country` | `NULL` |

### 2. IMT commodity group — partner country (Phase 1b)

| Path | Flow | Partner dimension | Measures (`Item`) |
|------|------|-------------------|-------------------|
| `2L/IMT/PCG/0012L4DGXA0` | Export | Country Of Destination | Gross Kilo, Quantity, FOB |
| `2L/IMT/PCG/0022L4DGMA0` | Import | Country of Origin | Gross Kilo, Quantity, FOB, CIF |

**Period:** 2000–2025 (annual).

**Use:** Top trading partners, broader commodity groups (e.g. Bananas Fresh, Tuna), USD values.

### 3. Monthly IMT (Phase 2)

Discovered **26** ready datasets under `2L/IMT/FOB`, `CIF`, `QTY`, `GKE` — typically **one file per year** (e.g. `2L/IMT/CIF/0022L4DMVD4` = imports CIF 2025).

**Dimensions:** `Commodity Code`, `Country`, `Year`, `Period` (months).

**Note:** `Commodity Code` may show `value_count: 0` in metadata until queried; plan paging by country/month like farmgate.

## Validation probe (live API)

```
Table:  2B/AA/SU/0012B5ESUA0
Rice · Year 2022 · SU Imports → 3862.664 MT
Rice · Year 2022 · UT Exports → null (status a/)
```

Re-run: `python scripts/probe_trade_datasets.py`

## Related indicators (not primary trade series)

- **IDR:** `2B/AA/AFIS/0032E5EIDR0` — Import Dependency Ratio
- **SSR:** `2B/AA/AFIS/0022E5ESSR0` — Self-Sufficiency Ratio

Use for KPI context alongside SUA trade volumes.

## Known gaps

1. SUA latest year varies; always read `Year` values from live metadata on refresh.
2. No provincial trade in SUA/PCG — do not reuse production choropleth maps.
3. Monthly IMT requires year-by-year fetch orchestration.
4. PSA status codes (`..`, `a/`, `b/`) → store as null in SQLite.
5. OpenSTAT path resolution: add prefixes `2B/AA/SU`, `2L/IMT` (see `scraping/openstat_px.py`).

## Phase 1 entry checklist

- [ ] `scraping/fetch_trade.py` — pull SUA items for all 10 tables
- [ ] `scraping/reshape_trade.py` — `trade_long.csv` / `trade.db`
- [ ] Register `trade` in `app.py` `DATASETS`
- [ ] `static/dashboards/agri-trade.html` + `DASHBOARD_CONFIG`
- [ ] Catalog card under Marketing & Trade
- [ ] `python -m scraping.pipeline` includes trade step
- [ ] Extend `data/trade_source.json` with `fetched_at`, row counts (mirror `farmgate_source.json`)
# Agricultural import / export — Phase 0 data spec

This document records discovery for **import and export dashboards** under **Marketing & Trade**. Machine-readable constants live in [`data/trade_source.json`](../data/trade_source.json) and [`scraping/trade_tables.py`](../scraping/trade_tables.py). Full BetterGov/OpenSTAT metadata for 93 matched datasets is in [`trade_phase0_discovery.json`](trade_phase0_discovery.json).

## Recommended product shape (signed off in Phase 0–1)

| Topic | Decision |
|--------|-----------|
| Dashboards | **Single** dashboard: `/dashboards/agri-trade` with **Import / Export** toggle |
| Flow toggle | `import` · `export` (default import) |
| Metric toggle | **Quantity (MT)** · **Value (USD)** · **Value (PHP)** |
| Quantity | **SUA** (`SU Imports` / `UT Exports`, MT) + **IMT PCG** `Quantity` (partner level) |
| Value USD | **IMT PCG** `FOB` item (imports and exports) |
| Value PHP | **IMT PCG** `CIF` item on **imports** (exports may need monthly CIF/PHP in Phase 2) |
| Partner country | **IMT PCG** annual 2000–2025 |
| Later | Monthly IMT by year (`2L/IMT/FOB`, `CIF`, `QTY`, `GKE`) — one PX file per calendar year |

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
| `volume_mt` | Value for import/export rows (metric tons) |
| `value_usd` | `NULL` (SUA has no USD series) |
| `value_php` | `NULL` |
| `partner_country` | `Philippines` (national total) |
| `data_family` | `sua_annual` |

### 2. IMT commodity group — partner country (Phase 1 values)

| Path | Flow | Partner dimension | Measures (`Item`) |
|------|------|-------------------|-------------------|
| `2L/IMT/PCG/0012L4DGXA0` | Export | Country Of Destination | Quantity, FOB |
| `2L/IMT/PCG/0022L4DGMA0` | Import | Country of Origin | Quantity, FOB, CIF |

**Period:** 2000–2025 (annual).

**Long-table mapping:** `crop_group = Trade`, `crop_subtype = Commodity`, `partner_country` from country dimension; `volume_mt` ← Quantity, `value_usd` ← FOB, `value_php` ← CIF (imports).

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

## Phase 1 — pipeline (implemented)

```bash
python -m scraping.fetch_trade          # raw CSVs under data/raw/
python -m scraping.fetch_trade --force  # re-download
python -m scraping.fetch_trade --sua-only
python -m scraping.reshape_trade        # data/trade_long.csv, data/trade.db
```

Long schema columns: `year`, `month`, `quarter`, `semester`, `flow`, `data_family`, `crop_group`, `crop_subtype`, `partner_country`, `is_aggregate`, `volume_mt`, `value_usd`, `value_php`.

Annual SUA rows use `month = 0`, `partner_country = Philippines`, `data_family = sua_annual`.

## Phase 2 — API (implemented)

- `trade` registered in `app.py` `DATASETS`
- Query params on trade routes: `flow`, `partner_country`, `data_family`, `metric` (`quantity_mt` | `value_usd` | `value_php`)
- Endpoints:
  - `GET /api/meta?dataset=trade`
  - `GET /api/series?dataset=trade&flow=import&metric=value_usd&data_family=imt_pcg`
  - `GET /api/kpis?dataset=trade&...`
  - `GET /api/series-by-partner?dataset=trade&...`
  - `GET /api/by-partner?dataset=trade&year=2022&limit=15`
  - Browse: `GET /api/browse/init?dataset=trade` (filters + export)

**Metric ↔ data family (dashboard Phase 3):** use `data_family=sua_annual` for national quantity (MT); `data_family=imt_pcg` for value USD/PHP and partner charts.

## Phase 3 — dashboard UI (implemented)

- [`static/dashboards/agri-trade.html`](../static/dashboards/agri-trade.html) — Import / Export and Quantity · USD · PHP toggles
- Shared charts via `static/assets/dashboard.js` (`tradeMode` + `refreshTradeDashboard`)
- Catalog: Marketing & Trade gallery card + `/dashboards/agri-trade` rewrite in `vercel.json`

## Phase 4+ checklist

- [ ] Browse sidebar polish for trade-specific filters in `browse.js`
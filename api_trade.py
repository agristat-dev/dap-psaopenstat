"""Trade dataset API helpers (Phase 2) — used by app.py routes."""

from __future__ import annotations

from typing import Any, Optional

from fastapi import HTTPException

TRADE_METRIC_COLUMNS: dict[str, str] = {
    "quantity_mt": "volume_mt",
    "value_usd": "value_usd",
    "value_php": "value_php",
}

TRADE_METRIC_LABELS: dict[str, str] = {
    "quantity_mt": "Quantity (MT)",
    "value_usd": "Value (USD)",
    "value_php": "Value (PHP)",
}


def is_trade_dataset(cfg: dict[str, Any]) -> bool:
    return cfg.get("board_family") == "trade"


def resolve_trade_metric(cfg: dict[str, Any], metric: Optional[str]) -> str:
    allowed = cfg.get("trade_metrics") or list(TRADE_METRIC_COLUMNS.keys())
    key = (metric or cfg.get("default_trade_metric") or "quantity_mt").strip().lower()
    if key not in allowed:
        raise HTTPException(
            status_code=400,
            detail=f"metric must be one of: {', '.join(allowed)}",
        )
    return key


def trade_metric_column(cfg: dict[str, Any], metric: Optional[str]) -> str:
    key = resolve_trade_metric(cfg, metric)
    return TRADE_METRIC_COLUMNS[key]


def trade_measure_agg(cfg: dict[str, Any], metric: Optional[str]) -> str:
    col = trade_metric_column(cfg, metric)
    return f"SUM({col})"


def trade_filters_sql(
    *,
    year_from: Optional[int],
    year_to: Optional[int],
    crop_group: Optional[list[str]],
    crop_subtype: Optional[list[str]],
    flow: Optional[list[str]] = None,
    partner_country: Optional[list[str]] = None,
    data_family: Optional[list[str]] = None,
) -> tuple[str, list[Any]]:
    clauses: list[str] = []
    params: list[Any] = []

    if year_from is not None:
        clauses.append("year >= ?")
        params.append(year_from)
    if year_to is not None:
        clauses.append("year <= ?")
        params.append(year_to)
    if flow:
        clauses.append(f"flow IN ({','.join('?' for _ in flow)})")
        params.extend(flow)
    if partner_country:
        clauses.append(f"partner_country IN ({','.join('?' for _ in partner_country)})")
        params.extend(partner_country)
    if data_family:
        clauses.append(f"data_family IN ({','.join('?' for _ in data_family)})")
        params.extend(data_family)
    if crop_group:
        clauses.append(f"crop_group IN ({','.join('?' for _ in crop_group)})")
        params.extend(crop_group)
    if crop_subtype:
        clauses.append(f"crop_subtype IN ({','.join('?' for _ in crop_subtype)})")
        params.extend(crop_subtype)

    where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    return where, params


def dataset_meta_trade(conn, cfg: dict[str, Any]) -> dict[str, Any]:
    table = cfg["table"]
    annual = cfg["annual_table"]
    dim = cfg["dim_prefix"]

    years = [r[0] for r in conn.execute(f"SELECT value FROM {dim}_year ORDER BY value")]
    flows = [r[0] for r in conn.execute(f"SELECT value FROM {dim}_flow ORDER BY value")]
    partners = [r[0] for r in conn.execute(f"SELECT value FROM {dim}_partner ORDER BY value")]
    families = [r[0] for r in conn.execute(f"SELECT value FROM {dim}_family ORDER BY value")]
    crops = [
        {"crop_group": r["crop_group"], "crop_subtype": r["crop_subtype"]}
        for r in conn.execute(
            f"SELECT crop_group, crop_subtype FROM {dim}_crop ORDER BY crop_group, crop_subtype"
        )
    ]
    crop_groups = sorted({c["crop_group"] for c in crops})

    totals = conn.execute(
        f"""
        SELECT COUNT(*) AS rows,
               MIN(year) AS year_min,
               MAX(year) AS year_max,
               SUM(volume_mt) AS volume_sum,
               SUM(value_usd) AS value_usd_sum,
               SUM(value_php) AS value_php_sum
        FROM {annual}
        """
    ).fetchone()
    summary = dict(totals) if totals else {}
    summary["rows"] = conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]

    return {
        "dataset": cfg["key"],
        "years": years,
        "regions": [],
        "provinces": [],
        "crops": crops,
        "crop_groups": crop_groups,
        "quarters": [],
        "semesters": [],
        "months": [0],
        "flows": flows,
        "partner_countries": partners,
        "data_families": families,
        "trade_metrics": cfg.get("trade_metrics") or list(TRADE_METRIC_COLUMNS.keys()),
        "trade_metric_labels": TRADE_METRIC_LABELS,
        "default_flow": cfg.get("default_flow") or "import",
        "default_trade_metric": cfg.get("default_trade_metric") or "quantity_mt",
        "period_grain": cfg.get("period_grain") or "year",
        "value_mode": cfg.get("value_mode") or "sum",
        "summary": summary,
    }


def trade_series(
    conn,
    cfg: dict[str, Any],
    *,
    year_from: Optional[int],
    year_to: Optional[int],
    crop_group: Optional[list[str]],
    crop_subtype: Optional[list[str]],
    flow: Optional[list[str]],
    partner_country: Optional[list[str]],
    data_family: Optional[list[str]],
    metric: Optional[str],
) -> dict[str, Any]:
    metric_key = resolve_trade_metric(cfg, metric)
    table = cfg["annual_table"]
    agg = trade_measure_agg(cfg, metric_key)
    col = trade_metric_column(cfg, metric_key)
    where, params = trade_filters_sql(
        year_from=year_from,
        year_to=year_to,
        crop_group=crop_group,
        crop_subtype=crop_subtype,
        flow=flow,
        partner_country=partner_country,
        data_family=data_family,
    )
  # Exclude null measure rows from charts
    if where:
        where = f"{where} AND {col} IS NOT NULL"
    else:
        where = f" WHERE {col} IS NOT NULL"
    sql = f"""
        SELECT year, {agg} AS volume_mt
        FROM {table}
        {where}
        GROUP BY year
        ORDER BY year
    """
    rows = [dict(r) for r in conn.execute(sql, params)]
    return {
        "grain": "year",
        "metric": metric_key,
        "metric_label": TRADE_METRIC_LABELS.get(metric_key, metric_key),
        "flow": flow,
        "data_family": data_family,
        "partner_country": partner_country,
        "points": rows,
    }


def trade_series_by_partner(
    conn,
    cfg: dict[str, Any],
    *,
    year_from: Optional[int],
    year_to: Optional[int],
    crop_group: Optional[list[str]],
    crop_subtype: Optional[list[str]],
    flow: Optional[list[str]],
    partner_country: Optional[list[str]],
    data_family: Optional[list[str]],
    metric: Optional[str],
) -> dict[str, Any]:
    metric_key = resolve_trade_metric(cfg, metric)
    table = cfg["annual_table"]
    agg = trade_measure_agg(cfg, metric_key)
    col = trade_metric_column(cfg, metric_key)
    where, params = trade_filters_sql(
        year_from=year_from,
        year_to=year_to,
        crop_group=crop_group,
        crop_subtype=crop_subtype,
        flow=flow,
        partner_country=partner_country,
        data_family=data_family,
    )
    if where:
        where = f"{where} AND {col} IS NOT NULL AND partner_country != 'Philippines'"
    else:
        where = " WHERE col IS NOT NULL AND partner_country != 'Philippines'".replace("col", col)
    sql = f"""
        SELECT year, partner_country, {agg} AS volume_mt
        FROM {table}
        {where}
        GROUP BY year, partner_country
        ORDER BY year, partner_country
    """
    rows = [dict(r) for r in conn.execute(sql, params)]
    return {
        "metric": metric_key,
        "metric_label": TRADE_METRIC_LABELS.get(metric_key, metric_key),
        "flow": flow,
        "data_family": data_family,
        "points": rows,
    }


def trade_by_partner(
    conn,
    cfg: dict[str, Any],
    *,
    year: int,
    crop_group: Optional[list[str]],
    crop_subtype: Optional[list[str]],
    flow: Optional[list[str]],
    data_family: Optional[list[str]],
    metric: Optional[str],
    limit: int,
) -> dict[str, Any]:
    metric_key = resolve_trade_metric(cfg, metric)
    table = cfg["annual_table"]
    agg = trade_measure_agg(cfg, metric_key)
    col = trade_metric_column(cfg, metric_key)
    where, params = trade_filters_sql(
        year_from=year,
        year_to=year,
        crop_group=crop_group,
        crop_subtype=crop_subtype,
        flow=flow,
        partner_country=None,
        data_family=data_family,
    )
    where = f"{where} AND {col} IS NOT NULL AND partner_country != 'Philippines'"
    sql = f"""
        SELECT partner_country, {agg} AS volume_mt
        FROM {table}
        {where}
        GROUP BY partner_country
        ORDER BY {agg} DESC, partner_country
        LIMIT ?
    """
    rows = [dict(r) for r in conn.execute(sql, [*params, limit])]
    return {
        "year": year,
        "metric": metric_key,
        "metric_label": TRADE_METRIC_LABELS.get(metric_key, metric_key),
        "flow": flow,
        "data_family": data_family,
        "rows": rows,
    }


def trade_kpis(
    conn,
    cfg: dict[str, Any],
    *,
    year_from: Optional[int],
    year_to: Optional[int],
    crop_group: Optional[list[str]],
    crop_subtype: Optional[list[str]],
    flow: Optional[list[str]],
    partner_country: Optional[list[str]],
    data_family: Optional[list[str]],
    metric: Optional[str],
) -> dict[str, Any]:
    metric_key = resolve_trade_metric(cfg, metric)
    table = cfg["annual_table"]
    agg = trade_measure_agg(cfg, metric_key)
    col = trade_metric_column(cfg, metric_key)

    bounds = conn.execute(f"SELECT MIN(year) AS y_min, MAX(year) AS y_max FROM {table}").fetchone()
    y_min = int(bounds["y_min"]) if bounds and bounds["y_min"] is not None else 2000
    y_max = int(bounds["y_max"]) if bounds and bounds["y_max"] is not None else 2025
    if year_from is None:
        year_from = y_min
    if year_to is None:
        year_to = y_max
    if year_from > year_to:
        year_from, year_to = year_to, year_from

    compare_to = year_to
    compare_from = max(y_min, compare_to - 1)
    year_count = year_to - year_from + 1

    def _sum_for(yf: int, yt: int) -> Optional[float]:
        where, params = trade_filters_sql(
            year_from=yf,
            year_to=yt,
            crop_group=crop_group,
            crop_subtype=crop_subtype,
            flow=flow,
            partner_country=partner_country,
            data_family=data_family,
        )
        where = f"{where} AND {col} IS NOT NULL" if where else f" WHERE {col} IS NOT NULL"
        row = conn.execute(f"SELECT {agg} AS total FROM {table} {where}", params).fetchone()
        return row["total"] if row else None

    vol_range = _sum_for(year_from, year_to)
    vol_to = _sum_for(compare_to, compare_to)
    vol_from = _sum_for(compare_from, compare_from)
    volume_avg = (vol_range / year_count) if vol_range is not None and year_count else None

    growth_rate_pct = None
    if vol_to is not None and vol_from is not None and vol_from != 0:
        growth_rate_pct = ((vol_to - vol_from) / abs(vol_from)) * 100.0

    spark_from = max(y_min, compare_to - 9)
    where_spark, params_spark = trade_filters_sql(
        year_from=spark_from,
        year_to=compare_to,
        crop_group=crop_group,
        crop_subtype=crop_subtype,
        flow=flow,
        partner_country=partner_country,
        data_family=data_family,
    )
    where_spark = (
        f"{where_spark} AND {col} IS NOT NULL"
        if where_spark
        else f" WHERE {col} IS NOT NULL"
    )
    series = [
        dict(r)
        for r in conn.execute(
            f"""
            SELECT year, {agg} AS volume_mt
            FROM {table}
            {where_spark}
            GROUP BY year
            ORDER BY year
            """,
            params_spark,
        )
    ]

    # Top commodity in range
    where_top, params_top = trade_filters_sql(
        year_from=year_from,
        year_to=year_to,
        crop_group=crop_group,
        crop_subtype=crop_subtype,
        flow=flow,
        partner_country=partner_country,
        data_family=data_family,
    )
    where_top = f"{where_top} AND {col} IS NOT NULL" if where_top else f" WHERE {col} IS NOT NULL"
    leader = conn.execute(
        f"""
        SELECT crop_subtype, {agg} AS volume_sum
        FROM {table}
        {where_top}
        GROUP BY crop_subtype
        ORDER BY {agg} DESC
        LIMIT 1
        """,
        params_top,
    ).fetchone()
    top_crop = None
    if leader and leader["crop_subtype"]:
        share_pct = None
        if vol_range and leader["volume_sum"] is not None and vol_range > 0:
            share_pct = (float(leader["volume_sum"]) / float(vol_range)) * 100.0
        top_crop = {
            "crop_subtype": leader["crop_subtype"],
            "volume_sum": leader["volume_sum"],
            "share_pct": share_pct,
        }

    return {
        "metric": metric_key,
        "metric_label": TRADE_METRIC_LABELS.get(metric_key, metric_key),
        "flow": flow,
        "data_family": data_family,
        "year_from": year_from,
        "year_to": year_to,
        "year_count": year_count,
        "volume_mt_avg": volume_avg,
        "volume_mt_sum": vol_range,
        "area_ha_avg": None,
        "yield_mt_ha": None,
        "comparison": {
            "year_from": compare_from,
            "year_to": compare_to,
            "volume_mt_from": vol_from,
            "volume_mt_to": vol_to,
            "growth_rate_pct": growth_rate_pct,
        },
        "top_crop": top_crop,
        "series": series,
        "by_priority_crop": [],
    }


def trade_browse_where(
    *,
    year_from: Optional[int],
    year_to: Optional[int],
    crop_group: Optional[list[str]],
    crop_subtype: Optional[list[str]],
    flow: Optional[list[str]],
    partner_country: Optional[list[str]],
    data_family: Optional[list[str]],
    q: Optional[str],
) -> tuple[str, list[Any]]:
    where, params = trade_filters_sql(
        year_from=year_from,
        year_to=year_to,
        crop_group=crop_group,
        crop_subtype=crop_subtype,
        flow=flow,
        partner_country=partner_country,
        data_family=data_family,
    )
    term = (q or "").strip()
    if not term:
        return where, params
    like = f"%{term}%"
    extra = (
        "(crop_subtype LIKE ? OR crop_group LIKE ? OR partner_country LIKE ? OR flow LIKE ?)"
    )
    if where:
        where = f"{where} AND {extra}"
    else:
        where = f" WHERE {extra}"
    params.extend([like, like, like, like])
    return where, params
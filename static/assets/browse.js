(function () {
  "use strict";

  const state = {
    datasets: [],
    datasetId: null,
    valueMode: "sum",
    meta: null,
    offset: 0,
    limit: 100,
    pageMax: 1000,
    total: 0,
    loading: false,
    loadCount: 0,
    columns: [],
    filtersSyncing: false,
    exporting: false,
    exportingFormat: null,
    unfilteredBootstrap: false,
  };

  const pivot = {
    loading: false,
    rowFields: [],
    colFields: [],
    valueField: null,
    agg: "sum",
    csvRows: null,
    result: null,
    savedByDataset: new Map(),
  };

  const PIVOT_VALUE_SENTINEL = "__records__";
  const PIVOT_EXPORT_MAX_ROWS = 250_000;
  const PIVOT_MEASURE_COLUMNS = new Set(["volume_mt", "area_ha"]);

  let pivotFetchController = null;

  const DATASETS_CACHE_KEY = "psa_browse_datasets_v1";
  const DATASETS_CACHE_TTL_MS = 5 * 60 * 1000;

  let browseFilterApplyTimer = null;

  const PAGE_SIZE_CHOICES = [50, 100, 200, 500, 1000];

  const els = {};

  let browseYearBounds = { min: 1990, max: new Date().getFullYear() };
  let browseActiveYearThumb = "to";

  /** Matches dashboard gallery sections (Commodity Production vs Marketing & Trade). */
  const DATASET_GROUPS = [
    {
      label: "Commodity Production",
      ids: ["palay_corn", "fruits", "vegetables", "industrial", "livestock", "fisheries"],
    },
    {
      label: "Marketing & Trade",
      ids: ["farmgate", "farmgate_fisheries", "farmgate_livestock"],
    },
  ];

  function $(id) {
    return document.getElementById(id);
  }

  function api(path) {
    return window.agriApiUrl(path);
  }

  function formatInt(n) {
    if (n == null || Number.isNaN(n)) return "—";
    return new Intl.NumberFormat("en-PH").format(n);
  }

  const BROWSE_PLAIN_NUMBER_COLUMNS = new Set(["year", "quarter", "semester"]);

  function formatBrowseNumber(n) {
    return new Intl.NumberFormat("en-PH", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 4,
    }).format(n);
  }

  function formatBrowseMonthLabel(raw) {
    const n = Number(raw);
    if (n >= 1 && n <= 12) return MONTH_NAMES[n];
    return raw == null || raw === "" ? "—" : String(raw);
  }

  function formatBrowseCellValue(col, raw) {
    if (raw == null || raw === "") return "—";
    if (
      col === "month" &&
      state.datasetId &&
      BROWSE_FARMGATE_IDS.has(state.datasetId)
    ) {
      return formatBrowseMonthLabel(raw);
    }
    if (BROWSE_PLAIN_NUMBER_COLUMNS.has(col)) {
      const plain = Number(raw);
      return Number.isFinite(plain) ? String(Math.trunc(plain)) : String(raw);
    }
    const n = Number(raw);
    if (!Number.isFinite(n)) return String(raw);
    return formatBrowseNumber(n);
  }

  const BROWSE_HIDDEN_COLUMNS = new Set(["is_aggregate"]);
  const BROWSE_FARMGATE_IDS = new Set(["farmgate", "farmgate_fisheries", "farmgate_livestock"]);
  const BROWSE_LEADING_COLUMNS = ["crop_group", "crop_subtype", "region", "province"];

  const BROWSE_DATASET_FIELD_LABELS = {
    palay_corn: {
      crop_group: "Crop",
      crop_subtype: "Ecosystem / Variety",
      groupAll: "All crops",
      subtypeAll: "All ecosystems / varieties",
      subtypeSearch: "Search ecosystems / varieties…",
    },
    fruits: {
      crop_group: "Fruit Crop",
      crop_subtype: "Variety",
      groupAll: "All fruit crops",
      subtypeAll: "All varieties",
      subtypeSearch: "Search varieties…",
    },
    vegetables: {
      crop_group: "Vegetable Crop",
      crop_subtype: "Variety",
      groupAll: "All vegetable crops",
      subtypeAll: "All varieties",
      subtypeSearch: "Search varieties…",
    },
    industrial: {
      crop_group: "Crop",
      crop_subtype: "Specifics",
      groupAll: "All crops",
      subtypeAll: "All specifics",
      subtypeSearch: "Search specifics…",
    },
    livestock: {
      crop_group: "Commodity",
      hideSubtype: true,
      groupAll: "All commodities",
    },
    fisheries: {
      crop_group: "Species",
      crop_subtype: "Sub-sector",
      groupAll: "All species",
      subtypeAll: "All sub-sectors",
      subtypeSearch: "Search sub-sectors…",
    },
    farmgate: {
      crop_group: "Crop / Commodity",
      crop_subtype: "Crop group",
      groupAll: "All commodities",
      subtypeAll: "All groups",
      subtypeSearch: "Search groups…",
      leadingColumns: ["crop_subtype", "crop_group", "region", "province"],
    },
    farmgate_fisheries: {
      crop_group: "Species",
      crop_subtype: "Classification",
      groupAll: "All species",
      subtypeAll: "All classifications",
      subtypeSearch: "Search classifications…",
    },
    farmgate_livestock: {
      crop_group: "Commodity",
      crop_subtype: "Price Source",
      groupAll: "All commodities",
      subtypeAll: "All price sources",
      subtypeSearch: "Search price sources…",
    },
  };

  function browseLeadingColumns(datasetId) {
    const spec = datasetId ? BROWSE_DATASET_FIELD_LABELS[datasetId] : null;
    if (spec?.leadingColumns?.length) return spec.leadingColumns;
    return BROWSE_LEADING_COLUMNS;
  }

  function orderBrowseColumns(columns, datasetId) {
    const list = columns || [];
    const leadingCols = browseLeadingColumns(datasetId);
    const leadingSet = new Set(leadingCols);
    const leading = leadingCols.filter((col) => list.includes(col));
    const rest = list.filter((col) => !leadingSet.has(col));
    return [...leading, ...rest];
  }

  function defaultBrowseFieldLabels() {
    return {
      crop_group: "Crop group",
      crop_subtype: "Crop / commodity",
      groupAll: "All groups",
      subtypeAll: "All commodities",
      subtypeSearch: "Search commodities…",
      hideSubtype: false,
    };
  }

  function browseFieldLabelsForDataset(datasetId) {
    const spec = datasetId ? BROWSE_DATASET_FIELD_LABELS[datasetId] : null;
    return spec ? { ...defaultBrowseFieldLabels(), ...spec } : defaultBrowseFieldLabels();
  }

  function visibleBrowseColumns(columns, datasetId) {
    const hidden = new Set(BROWSE_HIDDEN_COLUMNS);
    if (datasetId && BROWSE_FARMGATE_IDS.has(datasetId)) hidden.add("area_ha");
    const labels = browseFieldLabelsForDataset(datasetId);
    if (labels.hideSubtype) hidden.add("crop_subtype");
    const visible = (columns || []).filter((col) => !hidden.has(col));
    return orderBrowseColumns(visible, datasetId);
  }

  function syncBrowseTableColgroup(dataColumnCount) {
    const table = els.table;
    if (!table || dataColumnCount < 1) return;
    let colgroup = table.querySelector("colgroup");
    if (!colgroup) {
      colgroup = document.createElement("colgroup");
      table.insertBefore(colgroup, table.firstChild);
    }
    const rowCol = document.createElement("col");
    rowCol.className = "browse-col-rownum";
    const dataCols = Array.from({ length: dataColumnCount }, () => {
      const col = document.createElement("col");
      col.className = "browse-col-data";
      return col;
    });
    colgroup.replaceChildren(rowCol, ...dataCols);
    table.style.setProperty("--browse-col-count", String(dataColumnCount));
  }

  function isFarmgateBrowseDataset(datasetId) {
    return Boolean(datasetId && BROWSE_FARMGATE_IDS.has(datasetId));
  }

  function syncBrowseCropFilterLabels() {
    const labels = browseFieldLabelsForDataset(state.datasetId);

    if (els.cropGroup) {
      els.cropGroup.dataset.allLabel = labels.groupAll;
      const labelEl = els.cropGroup.closest(".filter-field")?.querySelector(".filter-label-text");
      if (labelEl) labelEl.textContent = labels.crop_group;
      const panel = els.cropGroup.querySelector(".multi-select-panel");
      if (panel) panel.setAttribute("aria-label", labels.crop_group);
      syncBrowseMultiSummary(els.cropGroup);
    }
    const subtypeField = els.cropSubtype?.closest(".filter-field");
    if (subtypeField) subtypeField.hidden = Boolean(labels.hideSubtype);
    if (els.cropSubtype && !labels.hideSubtype) {
      els.cropSubtype.dataset.allLabel = labels.subtypeAll;
      els.cropSubtype.dataset.searchPlaceholder = labels.subtypeSearch;
      const labelEl = els.cropSubtype.closest(".filter-field")?.querySelector(".filter-label-text");
      if (labelEl) labelEl.textContent = labels.crop_subtype;
      const panel = els.cropSubtype.querySelector(".multi-select-panel");
      if (panel) panel.setAttribute("aria-label", labels.crop_subtype);
      const searchInput = els.cropSubtype.querySelector(".multi-select-search-input");
      if (searchInput) {
        searchInput.placeholder = labels.subtypeSearch;
        searchInput.setAttribute("aria-label", labels.subtypeSearch);
      }
      syncBrowseMultiSummary(els.cropSubtype);
    }
  }

  function columnTitle(key, valueMode) {
    const labels = browseFieldLabelsForDataset(state.datasetId);
    if (key === "crop_group") return labels.crop_group;
    if (key === "crop_subtype") return labels.crop_subtype;
    const map = {
      year: "Year",
      month: "Month",
      quarter: "Quarter",
      semester: "Semester",
      region: "Region",
      province: "Province",
      volume_mt: valueMode === "avg" ? "Price (PHP/kg)" : "Volume (MT)",
      area_ha: "Area (ha)",
    };
    return map[key] || key;
  }

  const BROWSE_MULTI_IDS = [
    "browseQuarter",
    "browseRegion",
    "browseProvince",
    "browseCropGroup",
    "browseCropSubtype",
  ];

  const MONTH_NAMES = [
    "",
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];

  function formatFilterOptionLabel(field, value) {
    if (field === "month") {
      const n = Number(value);
      if (n >= 1 && n <= 12) return MONTH_NAMES[n];
    }
    if (field === "quarter") {
      const n = Number(value);
      if (n >= 1 && n <= 4) return `Quarter ${n}`;
    }
    return String(value);
  }

  function escapeAttr(value) {
    return escapeHtml(value).replace(/'/g, "&#39;");
  }

  function browseCheckedValues(groupEl) {
    if (!groupEl) return [];
    return [...groupEl.querySelectorAll('input[type="checkbox"]:checked')].map((el) => el.value);
  }

  function browseMultiFilterValues(groupEl) {
    if (!groupEl || groupEl.closest("[hidden]")) return [];
    const total = groupEl.querySelectorAll('input[type="checkbox"]').length;
    const checked = browseCheckedValues(groupEl);
    if (!total || !checked.length || checked.length === total) return [];
    return checked;
  }

  function syncBrowseMultiSummary(groupEl) {
    if (!groupEl) return;
    const summary = groupEl.querySelector(".multi-select-summary");
    if (!summary) return;
    const allLabel = groupEl.dataset.allLabel || "All";
    const boxes = [...groupEl.querySelectorAll('input[type="checkbox"]')];
    const selected = boxes.filter((b) => b.checked);
    if (!boxes.length || selected.length === boxes.length) {
      summary.textContent = allLabel;
      return;
    }
    if (!selected.length) {
      summary.textContent = allLabel;
      return;
    }
    summary.textContent = `${selected.length} selected`;
  }

  function setBrowseMultiOpen(groupEl, open) {
    if (!groupEl) return;
    const panel = groupEl.querySelector(".multi-select-panel");
    const toggle = groupEl.querySelector(".multi-select-toggle");
    groupEl.classList.toggle("is-open", open);
    if (panel) panel.hidden = !open;
    if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
    if (open && groupEl.dataset.searchable === "true") {
      const input = groupEl.querySelector(".multi-select-search-input");
      if (input) {
        input.value = "";
        filterBrowseMultiOptions(groupEl, "");
        requestAnimationFrame(() => input.focus());
      }
    }
  }

  function closeBrowseMultiSelects(exceptEl = null) {
    document.querySelectorAll(".browse-sidebar .multi-select.is-open").forEach((el) => {
      if (el === exceptEl || el.classList.contains("browse-single-select")) return;
      setBrowseMultiOpen(el, false);
    });
  }

  function multiSelectActionsHtml(groupEl) {
    const searchable = groupEl?.dataset?.searchable === "true";
    const placeholder = groupEl?.dataset?.searchPlaceholder || "Search…";
    const search = searchable
      ? `<div class="multi-select-search"><input type="search" class="multi-select-search-input" placeholder="${escapeAttr(
          placeholder
        )}" aria-label="${escapeAttr(placeholder)}" autocomplete="off" /></div>`
      : "";
    return `${search}<div class="multi-select-actions">
      <button type="button" class="multi-select-action" data-multi-action="select-all">Select all</button>
      <span class="multi-select-actions-sep" aria-hidden="true">·</span>
      <button type="button" class="multi-select-action" data-multi-action="clear">Deselect all</button>
    </div>`;
  }

  function filterBrowseMultiOptions(groupEl, query) {
    if (!groupEl) return;
    const panel = groupEl.querySelector(".multi-select-panel");
    if (!panel) return;
    const q = String(query || "")
      .trim()
      .toLowerCase();
    let visible = 0;
    panel.querySelectorAll(".multi-select-option").forEach((opt) => {
      const text = (opt.textContent || "").trim().toLowerCase();
      const show = !q || text.includes(q);
      opt.hidden = !show;
      if (show) visible += 1;
    });
    let empty = panel.querySelector(".multi-select-empty");
    if (!empty) {
      empty = document.createElement("div");
      empty.className = "multi-select-empty";
      empty.textContent = "No matches";
      panel.appendChild(empty);
    }
    empty.hidden = !q || visible > 0;
  }

  function checkAllBrowseMulti(groupEl, { visibleOnly = false } = {}) {
    if (!groupEl) return;
    groupEl.querySelectorAll(".multi-select-option").forEach((opt) => {
      if (visibleOnly && opt.hidden) return;
      const input = opt.querySelector('input[type="checkbox"]');
      if (input) input.checked = true;
    });
    syncBrowseMultiSummary(groupEl);
  }

  function clearAllBrowseMulti(groupEl, { visibleOnly = false } = {}) {
    if (!groupEl) return;
    groupEl.querySelectorAll(".multi-select-option").forEach((opt) => {
      if (visibleOnly && opt.hidden) return;
      const input = opt.querySelector('input[type="checkbox"]');
      if (input) input.checked = false;
    });
    syncBrowseMultiSummary(groupEl);
  }

  function fillBrowseMultiSelect(groupEl, values, { field = "", preserve = true, checkAll = true } = {}) {
    if (!groupEl) return;
    const panel = groupEl.querySelector(".multi-select-panel");
    if (!panel) return;
    const previous = preserve ? new Set(browseCheckedValues(groupEl)) : new Set();
    const hadPrevious = previous.size > 0;
    const optionsHtml = (values || [])
      .map((value) => {
        const str = String(value);
        const checked = checkAll && (!hadPrevious || previous.has(str));
        const label = formatFilterOptionLabel(field, value);
        return `<label class="multi-select-option"><input type="checkbox" value="${escapeHtml(
          str
        )}"${checked ? " checked" : ""} /><span>${escapeHtml(label)}</span></label>`;
      })
      .join("");
    panel.innerHTML = `${multiSelectActionsHtml(groupEl)}${optionsHtml}`;
    if (hadPrevious && !browseCheckedValues(groupEl).length && checkAll) {
      checkAllBrowseMulti(groupEl);
    } else {
      syncBrowseMultiSummary(groupEl);
    }
  }

  function bindBrowseMultiSelects() {
    BROWSE_MULTI_IDS.forEach((id) => {
      const group = document.getElementById(id);
      if (!group) return;
      syncBrowseMultiSummary(group);

      const toggle = group.querySelector(".multi-select-toggle");
      toggle?.addEventListener("click", (event) => {
        event.preventDefault();
        closeBrowseDatasetSelect();
        const willOpen = !group.classList.contains("is-open");
        closeBrowseMultiSelects(willOpen ? group : null);
        setBrowseMultiOpen(group, willOpen);
      });

      group.addEventListener("click", (event) => {
        const actionBtn = event.target.closest("[data-multi-action]");
        if (!actionBtn || !group.contains(actionBtn)) return;
        event.preventDefault();
        const action = actionBtn.dataset.multiAction;
        const searchInput = group.querySelector(".multi-select-search-input");
        const searchActive = Boolean(searchInput?.value?.trim());
        if (action === "select-all") checkAllBrowseMulti(group, { visibleOnly: searchActive });
        else if (action === "clear") clearAllBrowseMulti(group, { visibleOnly: searchActive });
        else return;
        if (id === "browseRegion") refreshProvinceDropdown();
        if (id === "browseCropGroup") refreshCropSubtypeDropdown();
        scheduleApplyBrowseFilters();
      });

      group.addEventListener("input", (event) => {
        if (!event.target?.matches?.(".multi-select-search-input")) return;
        filterBrowseMultiOptions(group, event.target.value);
      });

      group.addEventListener("change", (event) => {
        if (!event.target?.matches?.('input[type="checkbox"]')) return;
        syncBrowseMultiSummary(group);
        if (id === "browseRegion") refreshProvinceDropdown();
        if (id === "browseCropGroup") refreshCropSubtypeDropdown();
        scheduleApplyBrowseFilters();
      });
    });

    document.addEventListener("click", (event) => {
      if (event.target.closest(".browse-sidebar .multi-select")) return;
      closeBrowseMultiSelects();
      closeBrowseDatasetSelect();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        closeBrowseMultiSelects();
        closeBrowseDatasetSelect();
      }
    });
  }

  function browseGetYearRange() {
    let from = Number(els.yearFrom?.value);
    let to = Number(els.yearTo?.value);
    if (!Number.isFinite(from) || !Number.isFinite(to)) {
      return { year_from: null, year_to: null };
    }
    if (from > to) [from, to] = [to, from];
    return { year_from: from, year_to: to };
  }

  function browseYearRangeIsFull() {
    const { year_from, year_to } = browseGetYearRange();
    if (year_from == null || year_to == null) return true;
    return year_from === browseYearBounds.min && year_to === browseYearBounds.max;
  }

  function syncBrowseYearRangeUI() {
    const { year_from, year_to } = browseGetYearRange();
    if (year_from == null || year_to == null) return;
    const min = browseYearBounds.min;
    const max = browseYearBounds.max;
    const span = Math.max(max - min, 1);
    const startPct = ((year_from - min) / span) * 100;
    const endPct = ((year_to - min) / span) * 100;

    if (els.yearRangeTrack) {
      els.yearRangeTrack.style.setProperty("--range-start", `${startPct}%`);
      els.yearRangeTrack.style.setProperty("--range-span", `${Math.max(endPct - startPct, 0)}%`);
    }

    if (els.yearTooltip) {
      els.yearTooltip.textContent =
        year_from === year_to ? String(year_from) : `${year_from} – ${year_to}`;
    }

    if (els.yearFrom && els.yearTo) {
      els.yearFrom.style.zIndex = year_from >= year_to - 1 ? "5" : "3";
      els.yearTo.style.zIndex = "4";
      els.yearFrom.classList.toggle("is-active", browseActiveYearThumb === "from");
      els.yearTo.classList.toggle("is-active", browseActiveYearThumb === "to");
    }

    const yearCount = year_to - year_from + 1;
    const isFullRange = browseYearRangeIsFull();
    if (els.yearRangeCount) {
      els.yearRangeCount.textContent = isFullRange
        ? "All years"
        : yearCount === 1
          ? "1 year"
          : `${yearCount} years`;
    }
  }

  function buildBrowseYearScale() {
    const host = els.yearRangeScale;
    if (!host) return;
    const min = browseYearBounds.min;
    const max = browseYearBounds.max;
    const span = Math.max(max - min, 1);
    const steps = 4;
    const labels = [];
    for (let i = 0; i <= steps; i += 1) {
      const year = Math.round(min + (span * i) / steps);
      const pct = ((year - min) / span) * 100;
      const edge = i === 0 ? " is-start" : i === steps ? " is-end" : "";
      labels.push(
        `<span class="year-scale-label${edge}" style="left:${pct}%">${year}</span>`
      );
    }
    host.innerHTML = labels.join("");
  }

  function setBrowseYearRange(from, to, { silent = false } = {}) {
    if (!els.yearFrom || !els.yearTo) return;
    const min = browseYearBounds.min;
    const max = browseYearBounds.max;
    let yFrom = Math.min(Math.max(Number(from), min), max);
    let yTo = Math.min(Math.max(Number(to), min), max);
    if (yFrom > yTo) [yFrom, yTo] = [yTo, yFrom];
    els.yearFrom.min = String(min);
    els.yearFrom.max = String(max);
    els.yearTo.min = String(min);
    els.yearTo.max = String(max);
    els.yearFrom.value = String(yFrom);
    els.yearTo.value = String(yTo);
    syncBrowseYearRangeUI();
  }

  function bindBrowseYearRange() {
    if (!els.yearFrom || !els.yearTo) return;

    const onYearFromInput = () => {
      browseActiveYearThumb = "from";
      if (Number(els.yearFrom.value) > Number(els.yearTo.value)) {
        els.yearTo.value = els.yearFrom.value;
      }
      syncBrowseYearRangeUI();
      scheduleApplyBrowseFilters();
    };
    const onYearToInput = () => {
      browseActiveYearThumb = "to";
      if (Number(els.yearTo.value) < Number(els.yearFrom.value)) {
        els.yearFrom.value = els.yearTo.value;
      }
      syncBrowseYearRangeUI();
      scheduleApplyBrowseFilters();
    };
    const markThumb = (which) => () => {
      browseActiveYearThumb = which;
      syncBrowseYearRangeUI();
    };

    els.yearFrom.addEventListener("pointerdown", markThumb("from"));
    els.yearTo.addEventListener("pointerdown", markThumb("to"));
    els.yearFrom.addEventListener("focus", markThumb("from"));
    els.yearTo.addEventListener("focus", markThumb("to"));
    els.yearFrom.addEventListener("input", onYearFromInput);
    els.yearTo.addEventListener("input", onYearToInput);
  }

  function applyBrowseFilters() {
    if (!state.datasetId || state.filtersSyncing) return;
    state.offset = 0;
    setStatus("");
    loadRows();
  }

  function scheduleApplyBrowseFilters(delayMs = 320) {
    if (state.filtersSyncing) return;
    clearTimeout(browseFilterApplyTimer);
    browseFilterApplyTimer = setTimeout(() => {
      browseFilterApplyTimer = null;
      applyBrowseFilters();
    }, delayMs);
  }

  function buildQueryParams(forExport = false, { paginationOnly = false } = {}) {
    const params = new URLSearchParams();
    if (state.datasetId) params.set("dataset", state.datasetId);
    if (!state.unfilteredBootstrap) {
      if (!browseYearRangeIsFull()) {
        const { year_from, year_to } = browseGetYearRange();
        if (year_from != null) params.set("year_from", String(year_from));
        if (year_to != null) params.set("year_to", String(year_to));
      }
      for (const value of browseMultiFilterValues(els.region)) params.append("region", value);
      for (const value of browseMultiFilterValues(els.province)) params.append("province", value);
      for (const value of browseMultiFilterValues(els.cropGroup)) params.append("crop_group", value);
      for (const value of browseMultiFilterValues(els.cropSubtype)) params.append("crop_subtype", value);
      for (const value of browseMultiFilterValues(els.quarter)) params.append("quarter", value);
    }
    if (!forExport) {
      params.set("limit", String(state.limit));
      params.set("offset", String(state.offset));
      if (paginationOnly && state.total > 0 && state.offset > 0) {
        params.set("total_hint", String(state.total));
      }
    }
    return params;
  }

  function setStatus(message, isError = false) {
    if (!els.status) return;
    els.status.textContent = message || "";
    els.status.classList.toggle("is-error", Boolean(isError));
  }

  function loadingHintForMessage(message) {
    const text = String(message || "").toLowerCase();
    if (text.includes("starting api")) {
      return "The hosted API may take up to a minute to wake after idle on Render.";
    }
    if (text.includes("dataset")) {
      return "Loading filters and preparing the table";
    }
    if (text.includes("datasets")) {
      return "Discovering available PSA OpenSTAT datasets";
    }
    return "Applying filters and fetching rows";
  }

  function scheduleColdStartHint() {
    return window.setTimeout(() => {
      if (state.loadCount <= 0) return;
      updateLoadingChrome("Starting API server…");
    }, 4000);
  }

  function clearColdStartHint(timerId) {
    if (timerId != null) window.clearTimeout(timerId);
  }

  function updateLoadingChrome(message) {
    const active = state.loadCount > 0;
    if (els.loading) els.loading.hidden = !active;
    if (els.loadingLabel && message) els.loadingLabel.textContent = message;
    if (els.loadingHint) {
      els.loadingHint.textContent = loadingHintForMessage(message);
    }
    if (els.panel) els.panel.classList.toggle("is-data-loading", active);
    if (els.results) {
      els.results.classList.toggle("is-loading", active);
      els.results.setAttribute("aria-busy", active ? "true" : "false");
    }
  }

  function setBusy(busy, { message = "Loading data…" } = {}) {
    if (busy) {
      state.loadCount += 1;
      updateLoadingChrome(message);
    } else {
      state.loadCount = Math.max(0, state.loadCount - 1);
      if (state.loadCount === 0) {
        updateLoadingChrome();
      }
    }
    state.loading = state.loadCount > 0;
    if (els.form) {
      els.form.querySelectorAll("button, select, input[type='range']").forEach((el) => {
        el.disabled = state.loading;
      });
    }
    document.querySelectorAll(".browse-sidebar .multi-select .multi-select-toggle").forEach((btn) => {
      btn.disabled = state.loading;
    });
    if (els.prevPage) els.prevPage.disabled = state.loading || state.offset <= 0;
    if (els.nextPage) {
      els.nextPage.disabled = state.loading || state.offset + state.limit >= state.total;
    }
    syncBrowseExportUI();
    if (els.datasetSelect) els.datasetSelect.disabled = state.loading;
    updateBrowseDatasetSelectSummary();
    if (els.pageSize) els.pageSize.disabled = state.loading;
  }

  function updateDatasetTitle(label) {
    if (els.title) els.title.textContent = label || "Browse data";
  }

  function updateDatasetMeta(ds) {
    if (!els.meta) return;
    const parts = [];
    const range = (ds?.period_range || "").trim();
    if (range) {
      parts.push(range);
    } else {
      const summary = state.meta?.summary || {};
      if (summary.year_min != null && summary.year_max != null) {
        parts.push(`${summary.year_min}–${summary.year_max}`);
      }
    }
    const source = (state.meta?.source || "").trim();
    if (source) parts.push(source);
    const text = parts.join(" · ");
    els.meta.textContent = text;
    const show = Boolean(text);
    els.meta.hidden = !show;
    if (els.metaSep) els.metaSep.hidden = !show;
  }

  function datasetOptionLabel(ds) {
    return ds.label || ds.id || "";
  }

  function renderDatasetSelect() {
    if (!els.datasetSelect) return;
    const current = state.datasetId || els.datasetSelect.value;
    const byId = new Map(state.datasets.map((ds) => [ds.id, ds]));
    const groupedIds = new Set();
    const parts = [];

    for (const group of DATASET_GROUPS) {
      const items = group.ids.map((id) => byId.get(id)).filter(Boolean);
      if (!items.length) continue;
      items.forEach((ds) => groupedIds.add(ds.id));
      parts.push(`<optgroup label="${escapeHtml(group.label)}">`);
      for (const ds of items) {
        parts.push(
          `<option value="${escapeHtml(ds.id)}">${escapeHtml(datasetOptionLabel(ds))}</option>`
        );
      }
      parts.push("</optgroup>");
    }

    const ungrouped = state.datasets.filter((ds) => !groupedIds.has(ds.id));
    if (ungrouped.length) {
      parts.push(`<optgroup label="Other">`);
      for (const ds of ungrouped) {
        parts.push(
          `<option value="${escapeHtml(ds.id)}">${escapeHtml(datasetOptionLabel(ds))}</option>`
        );
      }
      parts.push("</optgroup>");
    }

    els.datasetSelect.innerHTML = parts.join("");
    const next = current && state.datasets.some((d) => d.id === current) ? current : state.datasets[0]?.id;
    if (next) els.datasetSelect.value = next;
    els.datasetSelect.disabled = state.loading;
    els.datasetSelect.removeAttribute("aria-busy");
    syncBrowseDatasetSelectUI();
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function browseDatasetSelectWrap() {
    return els.datasetSelect?.closest(".browse-single-select") || null;
  }

  function setBrowseDatasetSelectOpen(open) {
    const wrap = browseDatasetSelectWrap();
    if (!wrap) return;
    const panel = wrap.querySelector(".multi-select-panel");
    const toggle = wrap.querySelector(".multi-select-toggle");
    if (open) closeBrowseMultiSelects();
    wrap.classList.toggle("is-open", open);
    if (panel) panel.hidden = !open;
    if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      const input = panel?.querySelector(".multi-select-search-input");
      if (input) {
        input.value = "";
        filterBrowseDatasetSelectPanel("");
        requestAnimationFrame(() => input.focus());
      }
    }
  }

  function closeBrowseDatasetSelect() {
    setBrowseDatasetSelectOpen(false);
  }

  function updateBrowseDatasetSelectSummary() {
    const wrap = browseDatasetSelectWrap();
    const select = els.datasetSelect;
    if (!wrap || !select) return;
    const summary = wrap.querySelector(".multi-select-summary");
    const toggle = wrap.querySelector(".multi-select-toggle");
    if (!summary) return;
    const option = select.selectedOptions?.[0] || select.options[select.selectedIndex];
    summary.textContent = option?.textContent?.trim() || "Choose dataset…";
    if (toggle) {
      toggle.disabled = select.disabled;
      toggle.setAttribute("aria-expanded", wrap.classList.contains("is-open") ? "true" : "false");
    }
    wrap.querySelectorAll(".browse-single-select-option").forEach((btn) => {
      const selected = btn.dataset.value === select.value;
      btn.classList.toggle("is-selected", selected);
      btn.setAttribute("aria-selected", selected ? "true" : "false");
    });
  }

  function filterBrowseDatasetSelectPanel(query) {
    const wrap = browseDatasetSelectWrap();
    if (!wrap) return;
    const q = String(query || "")
      .trim()
      .toLowerCase();
    let visible = 0;
    wrap.querySelectorAll(".browse-single-select-option").forEach((btn) => {
      const text = btn.textContent?.toLowerCase() || "";
      const show = !q || text.includes(q);
      btn.hidden = !show;
      if (show) visible += 1;
    });
    wrap.querySelectorAll(".browse-single-select-optgroup-label").forEach((label) => {
      let next = label.nextElementSibling;
      let groupVisible = false;
      while (next && !next.classList.contains("browse-single-select-optgroup-label")) {
        if (next.classList.contains("browse-single-select-option") && !next.hidden) {
          groupVisible = true;
          break;
        }
        next = next.nextElementSibling;
      }
      label.hidden = !groupVisible;
    });
    const empty = wrap.querySelector(".browse-single-select-empty");
    if (empty) empty.hidden = !q || visible > 0;
  }

  function appendBrowseDatasetOptionButton(select, optionEl, panel) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "multi-select-option browse-single-select-option";
    btn.dataset.value = optionEl.value;
    btn.setAttribute("role", "option");
    btn.innerHTML = `<span>${escapeHtml(optionEl.textContent || "")}</span>`;
    btn.addEventListener("click", () => {
      select.value = optionEl.value;
      updateBrowseDatasetSelectSummary();
      closeBrowseDatasetSelect();
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    panel.appendChild(btn);
  }

  function syncBrowseDatasetSelectUI() {
    const select = els.datasetSelect;
    const wrap = browseDatasetSelectWrap();
    if (!select || !wrap) return;
    const panel = wrap.querySelector(".multi-select-panel");
    if (!panel) return;

    panel.innerHTML = "";
    const searchWrap = document.createElement("div");
    searchWrap.className = "multi-select-search";
    searchWrap.innerHTML =
      '<input type="search" class="multi-select-search-input" placeholder="Search datasets…" autocomplete="off" aria-label="Search datasets" />';
    panel.appendChild(searchWrap);
    const input = searchWrap.querySelector("input");
    input?.addEventListener("input", () => filterBrowseDatasetSelectPanel(input.value));
    input?.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeBrowseDatasetSelect();
      }
    });

    for (const node of select.children) {
      if (node.tagName === "OPTGROUP") {
        const heading = document.createElement("div");
        heading.className = "browse-single-select-optgroup-label";
        heading.textContent = node.label || "";
        panel.appendChild(heading);
        for (const opt of node.children) {
          if (opt.tagName === "OPTION") appendBrowseDatasetOptionButton(select, opt, panel);
        }
      } else if (node.tagName === "OPTION") {
        appendBrowseDatasetOptionButton(select, node, panel);
      }
    }

    const empty = document.createElement("div");
    empty.className = "multi-select-empty browse-single-select-empty";
    empty.hidden = true;
    empty.textContent = "No matches";
    panel.appendChild(empty);

    updateBrowseDatasetSelectSummary();
    filterBrowseDatasetSelectPanel("");
  }

  function initBrowseDatasetSelectWidget() {
    const select = els.datasetSelect;
    if (!select || select.closest(".browse-single-select")) return;
    const field = select.closest(".filter-field");
    const label = field?.querySelector('label[for="browseDatasetSelect"]');

    const wrap = document.createElement("div");
    wrap.className = "multi-select browse-single-select browse-dataset-select";

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "multi-select-toggle";
    toggle.id = "browseDatasetSelect-toggle";
    toggle.setAttribute("aria-haspopup", "listbox");
    toggle.setAttribute("aria-expanded", "false");
    if (label) {
      toggle.setAttribute("aria-labelledby", label.id || "browse-datasets-heading");
    }

    const summary = document.createElement("span");
    summary.className = "multi-select-summary";
    toggle.appendChild(summary);

    const panel = document.createElement("div");
    panel.className = "multi-select-panel multi-select-panel-tall";
    panel.hidden = true;
    panel.setAttribute("role", "listbox");

    select.classList.add("browse-native-select");
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");

    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(toggle);
    wrap.appendChild(panel);
    wrap.appendChild(select);

    if (label) label.setAttribute("for", toggle.id);

    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      if (toggle.disabled) return;
      setBrowseDatasetSelectOpen(!wrap.classList.contains("is-open"));
    });

    syncBrowseDatasetSelectUI();
  }

  function provinceNamesForRegions(regions) {
    let rows = state.meta?.provinces || [];
    if (regions?.length) rows = rows.filter((p) => regions.includes(p.region));
    return [...new Set(rows.map((p) => p.province).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b)
    );
  }

  function cropSubtypesForGroups(groups) {
    let rows = state.meta?.crops || [];
    if (groups?.length) rows = rows.filter((c) => groups.includes(c.crop_group));
    return [...new Set(rows.map((c) => c.crop_subtype).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b)
    );
  }

  function refreshProvinceDropdown() {
    const regions = browseMultiFilterValues(els.region);
    const names = provinceNamesForRegions(regions.length ? regions : null);
    fillBrowseMultiSelect(els.province, names, { preserve: true, checkAll: true });
  }

  function refreshCropSubtypeDropdown() {
    const groups = browseMultiFilterValues(els.cropGroup);
    const names = cropSubtypesForGroups(groups.length ? groups : null);
    fillBrowseMultiSelect(els.cropSubtype, names, { preserve: true, checkAll: true });
  }

  function populateFilters(meta) {
    state.filtersSyncing = true;
    try {
    const years = (meta.years || []).map(Number).filter((y) => Number.isFinite(y));
    if (els.yearField) els.yearField.hidden = years.length === 0;
    if (years.length) {
      browseYearBounds = { min: Math.min(...years), max: Math.max(...years) };
      setBrowseYearRange(browseYearBounds.min, browseYearBounds.max, { silent: true });
      buildBrowseYearScale();
    }
    fillBrowseMultiSelect(els.region, meta.regions || [], { preserve: false, checkAll: true });
    fillBrowseMultiSelect(els.cropGroup, meta.crop_groups || [], { preserve: false, checkAll: true });
    refreshProvinceDropdown();
    refreshCropSubtypeDropdown();

    const hasQuarter = (meta.quarters || []).length > 0;
    if (els.quarterWrap) els.quarterWrap.hidden = !hasQuarter;
    if (hasQuarter) {
      fillBrowseMultiSelect(els.quarter, meta.quarters, { field: "quarter", preserve: false, checkAll: true });
    }
    } finally {
      state.filtersSyncing = false;
    }
  }

  function renderTableHeader(columns) {
    const rowNumHead = `<th scope="col" class="browse-th-rownum" aria-label="Row number">#</th>`;
    const labelCells = columns
      .map(
        (col) =>
          `<th scope="col"><span class="browse-th-label">${escapeHtml(
            columnTitle(col, state.valueMode)
          )}</span></th>`
      )
      .join("");
    return `<tr class="browse-table-label-row">${rowNumHead}${labelCells}</tr>`;
  }

  function renderTableBodyRows(columns, rows) {
    if (!els.tableBody) return;
    const colSpan = columns.length + 1;
    if (!rows.length) {
      els.tableBody.innerHTML = `<tr><td colspan="${colSpan}">No matching records.</td></tr>`;
      return;
    }
    els.tableBody.innerHTML = rows
      .map((row, index) => {
        const rowNum = state.offset + index + 1;
        const rowNumCell = `<td class="browse-rownum">${formatInt(rowNum)}</td>`;
        const cells = columns
          .map((col) => {
            const display = formatBrowseCellValue(col, row[col]);
            return `<td>${escapeHtml(display)}</td>`;
          })
          .join("");
        return `<tr>${rowNumCell}${cells}</tr>`;
      })
      .join("");
  }

  function renderTable(payload) {
    const columns = visibleBrowseColumns(payload.columns || [], state.datasetId);
    state.columns = columns;
    if (!els.tableHead || !els.tableBody || !els.tableWrap) return;

    syncBrowseTableColgroup(columns.length);
    els.tableHead.innerHTML = renderTableHeader(columns);
    renderTableBodyRows(columns, payload.rows || []);
    if (els.tableShell) els.tableShell.hidden = false;
    syncBrowseExportUI();
  }

  function updatePagination() {
    if (!els.pagination || !els.pageIndicator) return;
    const page = Math.floor(state.offset / state.limit) + 1;
    const pages = Math.max(1, Math.ceil(state.total / state.limit) || 1);
    els.pageIndicator.textContent = `${page} / ${pages}`;
    els.pagination?.classList.toggle("is-inactive", state.total === 0);
    if (els.prevPage) {
      els.prevPage.disabled = state.loading || state.total === 0 || state.offset <= 0;
    }
    if (els.nextPage) {
      els.nextPage.disabled =
        state.loading || state.total === 0 || state.offset + state.limit >= state.total;
    }
    if (els.pageSize) els.pageSize.disabled = state.loading;
  }

  async function loadMeta(datasetId) {
    const res = await fetch(api(`/api/meta?dataset=${encodeURIComponent(datasetId)}`), {
      cache: "no-store",
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `Could not load filters (${res.status})`);
    }
    return res.json();
  }

  function applyRowsPayload(payload) {
    state.total = payload.total || 0;
    state.valueMode = payload.value_mode || state.valueMode;
    renderTable(payload);
    setStatus(state.total ? "" : "No matching records.");
    updatePagination();
  }

  async function handleRowsFetchError(res, retryFn) {
    const err = await res.json().catch(() => ({}));
    if (
      res.status === 422 &&
      state.limit > 500 &&
      isPageLimitValidationError(err.detail)
    ) {
      configurePageSizeOptions(500);
      setStatus(
        "This backend allows up to 500 rows per page. Restart run_dashboard.bat to enable 1,000-row pages.",
        false
      );
      return retryFn();
    }
    throw new Error(formatApiDetail(err.detail) || `Could not load table (${res.status})`);
  }

  async function loadRows({ paginationOnly = false } = {}) {
    if (!state.datasetId) return;
    setBusy(true, { message: "Loading data…" });
    setStatus("");
    try {
      const params = buildQueryParams(false, { paginationOnly });
      const res = await fetch(api(`/api/browse/rows?${params}`), { cache: "no-store" });
      if (!res.ok) {
        await handleRowsFetchError(res, () => loadRows({ paginationOnly }));
        return;
      }
      const payload = await res.json();
      applyRowsPayload(payload);
    } catch (error) {
      setStatus(error.message || "Failed to load data.", true);
      if (els.tableShell) els.tableShell.hidden = true;
      if (els.pagination) els.pagination.classList.add("is-inactive");
    } finally {
      setBusy(false);
    }
  }

  async function loadDatasetInit(datasetId) {
    const params = new URLSearchParams();
    params.set("dataset", datasetId);
    params.set("limit", String(state.limit));
    params.set("offset", "0");
    const res = await fetch(api(`/api/browse/init?${params}`), { cache: "no-store" });
    if (res.status === 404) return null;
    if (!res.ok) {
      await handleRowsFetchError(res, () => loadDatasetInit(datasetId));
      return null;
    }
    return res.json();
  }

  async function selectDatasetLegacyParallel(datasetId, ds) {
    state.unfilteredBootstrap = true;
    try {
      await Promise.all([
        (async () => {
          state.meta = await loadMeta(datasetId);
          populateFilters(state.meta);
          syncBrowseCropFilterLabels();
          updateDatasetMeta(ds);
        })(),
        loadRows(),
      ]);
    } finally {
      state.unfilteredBootstrap = false;
    }
  }

  async function selectDataset(datasetId) {
    state.datasetId = datasetId;
    state.offset = 0;
    const ds = state.datasets.find((d) => d.id === datasetId);
    state.valueMode = ds?.value_mode || "sum";
    updateDatasetTitle(ds?.label);
    if (els.meta) {
      els.meta.textContent = "";
      els.meta.hidden = true;
    }
    if (els.metaSep) els.metaSep.hidden = true;
    renderDatasetSelect();
    syncBrowseCropFilterLabels();
    setBusy(true, { message: "Loading dataset…" });
    setStatus("");
    const coldHintTimer = scheduleColdStartHint();
    try {
      const initPayload = await loadDatasetInit(datasetId);
      if (initPayload?.meta && initPayload?.page) {
        if (initPayload.page_max != null) {
          configurePageSizeOptions(initPayload.page_max);
        }
        state.meta = initPayload.meta;
        populateFilters(state.meta);
        syncBrowseCropFilterLabels();
        updateDatasetMeta(ds);
        applyRowsPayload(initPayload.page);
      } else {
        await selectDatasetLegacyParallel(datasetId, ds);
      }
    } catch (error) {
      setStatus(error.message || "Dataset unavailable.", true);
    } finally {
      clearColdStartHint(coldHintTimer);
      setBusy(false);
    }
  }

  function formatApiDetail(detail) {
    if (detail == null) return "";
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      return detail
        .map((item) => (item && typeof item.msg === "string" ? item.msg : JSON.stringify(item)))
        .join(" ");
    }
    return JSON.stringify(detail);
  }

  async function readApiError(res) {
    try {
      const body = await res.json();
      if (body && body.detail) return formatApiDetail(body.detail);
    } catch (_err) {
      /* ignore */
    }
    return `Request failed (${res.status})`;
  }

  function configurePageSizeOptions(pageMax) {
    state.pageMax = Math.max(1, Number(pageMax) || 1000);
    if (!els.pageSize) return;
    const previous = state.limit || Number(els.pageSize.value) || 100;
    let allowed = PAGE_SIZE_CHOICES.filter((n) => n <= state.pageMax);
    if (!allowed.length) allowed = [state.pageMax];
    els.pageSize.innerHTML = allowed
      .map((n) => {
        const label = n >= 1000 ? formatInt(n) : String(n);
        return `<option value="${n}">${label}</option>`;
      })
      .join("");
    const next = allowed.includes(previous)
      ? previous
      : allowed.reduce((best, n) => (n <= previous ? n : best), allowed[0]);
    state.limit = next;
    els.pageSize.value = String(next);
  }

  function isPageLimitValidationError(detail) {
    const text = formatApiDetail(detail).toLowerCase();
    return text.includes("limit") && (text.includes("less than") || text.includes("maximum"));
  }

  function readDatasetsCache() {
    try {
      const raw = sessionStorage.getItem(DATASETS_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed?.payload?.datasets?.length) return null;
      if (Date.now() - Number(parsed.at) > DATASETS_CACHE_TTL_MS) return null;
      return parsed.payload;
    } catch (_err) {
      return null;
    }
  }

  function writeDatasetsCache(payload) {
    try {
      sessionStorage.setItem(
        DATASETS_CACHE_KEY,
        JSON.stringify({ at: Date.now(), payload })
      );
    } catch (_err) {
      /* quota / private mode */
    }
  }

  function applyDatasetsPayload(payload) {
    state.datasets = payload.datasets || [];
    configurePageSizeOptions(payload.page_max ?? 1000);
    renderDatasetSelect();
  }

  async function fetchDatasetsPayload() {
    const res = await fetch(api("/api/browse/datasets"));
    if (!res.ok) {
      const detail = await readApiError(res);
      if (res.status === 404) {
        throw new Error(
          "Browse API not found. Restart the backend (run_dashboard.bat or uvicorn app:app on port 8765), then open http://127.0.0.1:8765/browse — do not open browse.html from a static-only server."
        );
      }
      throw new Error(detail || "Could not list datasets. Is the API running?");
    }
    const payload = await res.json();
    writeDatasetsCache(payload);
    return payload;
  }

  async function initDatasets() {
    setBusy(true, { message: "Loading datasets…" });
    const cached = readDatasetsCache();
    let firstId = cached?.datasets?.[0]?.id;
    try {
      if (cached) {
        applyDatasetsPayload(cached);
        fetchDatasetsPayload()
          .then((fresh) => {
            if (!fresh.datasets?.length) return;
            applyDatasetsPayload(fresh);
          })
          .catch(() => {});
      } else {
        const payload = await fetchDatasetsPayload();
        applyDatasetsPayload(payload);
        firstId = payload.datasets?.[0]?.id;
      }
      if (!state.datasets.length) {
        setStatus("No datasets are available yet. Run the data refresh pipeline first.", true);
        return;
      }
      await selectDataset(firstId || state.datasets[0].id);
    } finally {
      setBusy(false);
    }
  }

  function browsePivotableColumns() {
    return (state.columns || []).filter((col) => !BROWSE_HIDDEN_COLUMNS.has(col));
  }

  function browsePivotDimensionColumns() {
    return browsePivotableColumns().filter((col) => !PIVOT_MEASURE_COLUMNS.has(col));
  }

  function escapePivotDataField(col) {
    return String(col)
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "");
  }

  function defaultPivotValueField() {
    const cols = browsePivotableColumns();
    if (cols.includes("volume_mt")) return "volume_mt";
    if (cols.includes("area_ha")) return "area_ha";
    return PIVOT_VALUE_SENTINEL;
  }

  function pivotFieldTitle(col) {
    if (col === PIVOT_VALUE_SENTINEL) return "Number of records";
    return columnTitle(col, state.valueMode);
  }

  function pivotFieldsAvailable(axis) {
    const assigned = axis === "row" ? pivot.rowFields : pivot.colFields;
    return browsePivotDimensionColumns().filter((col) => !assigned.includes(col));
  }

  function pivotFieldKeyFromSelect(select) {
    if (!select || select.disabled) return "";
    const value = (select.value || "").trim();
    const dims = browsePivotDimensionColumns();
    if (value && dims.includes(value)) return value;
    const option = select.selectedOptions?.[0] || select.options[select.selectedIndex];
    const optValue = (option?.value || "").trim();
    if (optValue && dims.includes(optValue)) return optValue;
    return value;
  }

  function savePivotConfigForDataset() {
    if (!state.datasetId) return;
    pivot.savedByDataset.set(state.datasetId, {
      rowFields: [...pivot.rowFields],
      colFields: [...pivot.colFields],
      valueField: pivot.valueField,
      agg: pivot.agg,
    });
  }

  function restorePivotConfigForDataset() {
    const saved = state.datasetId ? pivot.savedByDataset.get(state.datasetId) : null;
    const cols = browsePivotableColumns();
    if (saved) {
      pivot.rowFields = saved.rowFields.filter((f) => cols.includes(f));
      pivot.colFields = saved.colFields.filter((f) => cols.includes(f));
      pivot.valueField =
        saved.valueField === PIVOT_VALUE_SENTINEL || cols.includes(saved.valueField)
          ? saved.valueField
          : defaultPivotValueField();
      pivot.agg = saved.agg || "sum";
    } else {
      pivot.rowFields = cols.includes("region") ? ["region"] : cols.slice(0, 1);
      pivot.colFields = cols.includes("year") ? ["year"] : cols.includes("quarter") ? ["quarter"] : [];
      pivot.valueField = defaultPivotValueField();
      pivot.agg = "sum";
    }
    if (!pivot.rowFields.length && !pivot.colFields.length && cols.length) {
      pivot.rowFields = [cols[0]];
    }
  }

  function setPivotStatus(message, isError = false) {
    const el = els.pivotStatus;
    if (!el) return;
    el.textContent = message || "";
    el.classList.toggle("is-error", Boolean(isError));
  }

  function syncPivotFieldPickers() {
    const rowPick = els.pivotRowPick;
    const colPick = els.pivotColPick;
    const fill = (select, fields) => {
      if (!select) return;
      select.innerHTML = fields.length
        ? fields
            .map(
              (col) =>
                `<option value="${escapeHtml(col)}">${escapeHtml(pivotFieldTitle(col))}</option>`
            )
            .join("")
        : `<option value="">No fields left</option>`;
      select.disabled = !fields.length;
    };
    const rowAvailable = pivotFieldsAvailable("row");
    const colAvailable = pivotFieldsAvailable("col");
    fill(rowPick, rowAvailable);
    fill(colPick, colAvailable);
    if (rowPick && rowAvailable.length && !rowAvailable.includes(rowPick.value)) {
      rowPick.value = rowAvailable[0];
    }
    if (colPick && colAvailable.length && !colAvailable.includes(colPick.value)) {
      colPick.value = colAvailable[0];
    }

    const valueSel = els.pivotValueField;
    if (valueSel) {
      const valueCols = browsePivotableColumns().filter((c) => c === "volume_mt" || c === "area_ha");
      const options = [
        ...valueCols.map(
          (col) => `<option value="${escapeAttr(col)}">${escapeHtml(pivotFieldTitle(col))}</option>`
        ),
        `<option value="${PIVOT_VALUE_SENTINEL}">Number of records</option>`,
      ];
      valueSel.innerHTML = options.join("");
      if (pivot.valueField && [...valueCols, PIVOT_VALUE_SENTINEL].includes(pivot.valueField)) {
        valueSel.value = pivot.valueField;
      } else {
        pivot.valueField = defaultPivotValueField();
        valueSel.value = pivot.valueField;
      }
    }

    if (els.pivotAgg) {
      const countOnly = pivot.valueField === PIVOT_VALUE_SENTINEL;
      els.pivotAgg.disabled = countOnly;
      if (countOnly) pivot.agg = "count";
      els.pivotAgg.value = pivot.agg;
    }

    if (els.pivotHint) {
      const total = state.total || 0;
      els.pivotHint.textContent = total
        ? `${formatInt(total)} row${total === 1 ? "" : "s"} match current filters (export limit ${formatInt(
            PIVOT_EXPORT_MAX_ROWS
          )}).`
        : "No rows match the current filters.";
    }

    renderPivotFieldLists();
    if (els.pivotRowAdd) els.pivotRowAdd.disabled = !rowAvailable.length;
    if (els.pivotColAdd) els.pivotColAdd.disabled = !colAvailable.length;
    syncPivotActionUI();
  }

  function renderPivotFieldLists() {
    const renderList = (listEl, fields, axis) => {
      if (!listEl) return;
      listEl.innerHTML = fields
        .map((col, index) => {
          const upDisabled = index === 0;
          const downDisabled = index === fields.length - 1;
          return `<li class="browse-pivot-field-chip" data-axis="${axis}" data-field="${escapeAttr(col)}">
            <span class="browse-pivot-field-chip-label">${escapeHtml(pivotFieldTitle(col))}</span>
            <button type="button" class="browse-pivot-chip-btn" data-pivot-move="up" title="Move up" ${
              upDisabled ? "disabled" : ""
            }>↑</button>
            <button type="button" class="browse-pivot-chip-btn" data-pivot-move="down" title="Move down" ${
              downDisabled ? "disabled" : ""
            }>↓</button>
            <button type="button" class="browse-pivot-chip-btn" data-pivot-remove title="Remove">×</button>
          </li>`;
        })
        .join("");
    };
    renderList(els.pivotRowFields, pivot.rowFields, "row");
    renderList(els.pivotColFields, pivot.colFields, "col");
  }

  function pivotMoveField(axis, col, direction) {
    const list = axis === "row" ? pivot.rowFields : pivot.colFields;
    const idx = list.indexOf(col);
    if (idx < 0) return;
    const next = direction === "up" ? idx - 1 : idx + 1;
    if (next < 0 || next >= list.length) return;
    const swap = list[next];
    list[next] = list[idx];
    list[idx] = swap;
    savePivotConfigForDataset();
    syncPivotFieldPickers();
  }

  function pivotRemoveField(axis, col) {
    if (axis === "row") pivot.rowFields = pivot.rowFields.filter((f) => f !== col);
    else pivot.colFields = pivot.colFields.filter((f) => f !== col);
    savePivotConfigForDataset();
    syncPivotFieldPickers();
  }

  function pivotAddField(axis, col) {
    const key = (typeof col === "string" ? col : "").trim();
    if (!key) {
      setPivotStatus(`Choose a field to add to ${axis === "row" ? "rows" : "columns"}.`, true);
      return;
    }
    if (!browsePivotDimensionColumns().includes(key)) {
      setPivotStatus("Measure columns (volume, area) belong under Values, not row/column fields.", true);
      return;
    }
    const target = axis === "row" ? pivot.rowFields : pivot.colFields;
    const other = axis === "row" ? pivot.colFields : pivot.rowFields;
    if (target.includes(key)) {
      setPivotStatus("That field is already in this axis.", true);
      return;
    }
    if (other.includes(key)) {
      if (axis === "row") pivot.colFields = pivot.colFields.filter((f) => f !== key);
      else pivot.rowFields = pivot.rowFields.filter((f) => f !== key);
      setPivotStatus(`Moved ${pivotFieldTitle(key)} from ${axis === "row" ? "columns" : "rows"} to ${
        axis === "row" ? "rows" : "columns"
      }.`);
    } else {
      setPivotStatus("");
    }
    target.push(key);
    savePivotConfigForDataset();
    syncPivotFieldPickers();
  }

  function pivotChipField(chip) {
    return chip?.getAttribute("data-field") || "";
  }

  function pivotPartLabel(field, part) {
    return formatBrowseCellValue(field, part === "—" || part == null || part === "" ? null : part);
  }

  function buildPivotColumnHeaderModel(colKeys, colFields) {
    const depth = colFields.length;
    const sorted = [...colKeys].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (!depth) {
      return { rows: [], sorted, headerRowCount: 0, leafCount: sorted.length || 1 };
    }
    const rows = [];
    for (let level = 0; level < depth; level++) {
      const cells = [];
      let i = 0;
      while (i < sorted.length) {
        const parts = sorted[i].split("\x1f");
        const label = pivotPartLabel(colFields[level], parts[level]);
        let span = 1;
        while (i + span < sorted.length) {
          const nextParts = sorted[i + span].split("\x1f");
          let same = true;
          for (let l = 0; l <= level; l++) {
            if (parts[l] !== nextParts[l]) {
              same = false;
              break;
            }
          }
          if (!same) break;
          span += 1;
        }
        cells.push({ label, colspan: span });
        i += span;
      }
      rows.push(cells);
    }
    return { rows, sorted, headerRowCount: depth, leafCount: sorted.length };
  }

  function syncPivotActionUI() {
    const blocked = !state.datasetId || state.total === 0;
    const busy = pivot.loading;
    if (els.pivotGenerate) {
      els.pivotGenerate.disabled = blocked || busy || (!pivot.rowFields.length && !pivot.colFields.length);
      els.pivotGenerate.classList.toggle("is-busy", busy);
      els.pivotGenerate.setAttribute("aria-busy", busy ? "true" : "false");
      els.pivotGenerate.setAttribute("aria-label", busy ? "Generating pivot" : "Generate pivot");
    }
    if (els.pivotGenerateSpinner) els.pivotGenerateSpinner.hidden = !busy;
    if (els.pivotGenerateLabel) {
      els.pivotGenerateLabel.textContent = busy ? "Generating…" : "Generate pivot";
    }
    const pivotDownloadBlocked = !pivot.result || busy;
    if (els.pivotDownloadCsv) els.pivotDownloadCsv.disabled = pivotDownloadBlocked;
    if (els.pivotDownloadExcel) els.pivotDownloadExcel.disabled = pivotDownloadBlocked;
    if (els.pivotLoading) els.pivotLoading.hidden = !busy;
    if (busy) {
      if (els.pivotEmpty) els.pivotEmpty.hidden = true;
    }
  }

  function parsePivotNumeric(raw) {
    if (raw == null || raw === "" || raw === "—") return null;
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    const n = Number(String(raw).replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }

  function pivotCompositeKey(record, fields) {
    if (!fields.length) return "";
    return fields
      .map((field) => {
        const v = record[field];
        if (v == null || v === "") return "—";
        return String(v);
      })
      .join("\x1f");
  }

  function pivotDisplayKey(key, fields) {
    if (!fields.length) return "Total";
    const parts = key.split("\x1f");
    return parts.map((part, idx) => formatBrowseCellValue(fields[idx], part === "—" ? null : part)).join(" · ");
  }

  function pivotCreateAccumulator(agg) {
    if (agg === "count") return { count: 0, sum: 0, min: null, max: null };
    return { count: 0, sum: 0, min: null, max: null };
  }

  function pivotAddToAccumulator(acc, value, agg) {
    if (agg === "count") {
      acc.count += 1;
      return;
    }
    const n = parsePivotNumeric(value);
    if (n == null) return;
    acc.count += 1;
    acc.sum += n;
    if (acc.min == null || n < acc.min) acc.min = n;
    if (acc.max == null || n > acc.max) acc.max = n;
  }

  function pivotFinalizeAccumulator(acc, agg) {
    if (agg === "count") return acc.count;
    if (!acc.count) return null;
    if (agg === "sum") return acc.sum;
    if (agg === "avg") return acc.sum / acc.count;
    if (agg === "min") return acc.min;
    if (agg === "max") return acc.max;
    return null;
  }

  function buildPivotFromRows(rows) {
    const rowFields = pivot.rowFields;
    const colFields = pivot.colFields;
    const valueField = pivot.valueField;
    const agg = valueField === PIVOT_VALUE_SENTINEL ? "count" : pivot.agg;

    const rowMap = new Map();
    const colKeySet = new Set();

    for (const record of rows) {
      const rk = pivotCompositeKey(record, rowFields);
      const ck = colFields.length ? pivotCompositeKey(record, colFields) : "";
      colKeySet.add(ck);
      if (!rowMap.has(rk)) rowMap.set(rk, new Map());
      const colMap = rowMap.get(rk);
      if (!colMap.has(ck)) colMap.set(ck, pivotCreateAccumulator(agg));
      const measure =
        valueField === PIVOT_VALUE_SENTINEL ? 1 : record[valueField];
      pivotAddToAccumulator(colMap.get(ck), measure, agg);
    }

    const colHeader = buildPivotColumnHeaderModel([...colKeySet], colFields);
    const colKeys = colHeader.sorted;
    const rowKeys = [...rowMap.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    function rollupPivotValues(values) {
      const vals = values.filter((v) => v != null);
      if (!vals.length) return null;
      const effectiveAgg = valueField === PIVOT_VALUE_SENTINEL ? "count" : agg;
      if (effectiveAgg === "avg") return vals.reduce((s, v) => s + v, 0) / vals.length;
      if (effectiveAgg === "min") return Math.min(...vals);
      if (effectiveAgg === "max") return Math.max(...vals);
      return vals.reduce((s, v) => s + v, 0);
    }

    const grid = rowKeys.map((rk) => {
      const colMap = rowMap.get(rk);
      const cells = colKeys.map((ck) =>
        pivotFinalizeAccumulator(colMap.get(ck) || pivotCreateAccumulator(agg), agg)
      );
      const rowTotal = colKeys.length > 1 ? rollupPivotValues(cells) : cells[0] ?? null;
      const rkParts = rk.split("\x1f");
      return {
        key: rk,
        label: pivotDisplayKey(rk, rowFields),
        parts: rowFields.map((field, idx) => pivotPartLabel(field, rkParts[idx])),
        cells,
        total: rowTotal,
      };
    });

    const grandCells = colKeys.map((_, colIndex) =>
      rollupPivotValues(grid.map((row) => row.cells[colIndex]))
    );
    const grandTotal = colKeys.length > 1 ? rollupPivotValues(grandCells) : grandCells[0] ?? null;

    return {
      rowFields,
      colFields,
      colKeys,
      colLabels: colKeys.map((ck) => pivotDisplayKey(ck, colFields)),
      colHeader,
      rows: grid,
      grandCells,
      grandTotal,
      agg,
      valueLabel: pivotFieldTitle(valueField),
    };
  }

  function formatPivotValue(value, agg) {
    if (value == null) return "—";
    if (agg === "count" || Number.isInteger(value)) return formatInt(value);
    return formatBrowseNumber(value);
  }

  function syncPivotHeaderTierOffsets() {
    const table = els.pivotTable;
    if (!table) return;

    const headRows = [...table.querySelectorAll("thead .browse-pivot-head-row")];
    let top = 0;
    headRows.forEach((row, idx) => {
      table.style.setProperty(`--browse-pivot-head-tier-top-${idx}`, `${top}px`);
      top += row.getBoundingClientRect().height;
    });
  }

  function syncPivotStickyLayout() {
    syncPivotHeaderTierOffsets();
    syncPivotStickyColumnOffsets();
  }

  function syncPivotStickyColumnOffsets() {
    const table = els.pivotTable;
    if (!table) return;

    const headerRow = table.querySelector("thead .browse-pivot-head-tier-0");
    if (!headerRow) return;

    const corners = [...headerRow.querySelectorAll(":scope > .browse-pivot-head-corner")];
    let left = 0;
    corners.forEach((cell, idx) => {
      table.style.setProperty(`--browse-pivot-sticky-left-${idx}`, `${left}px`);
      left += cell.getBoundingClientRect().width;
    });

    table.querySelectorAll(".browse-pivot-sticky-edge").forEach((el) => {
      el.classList.remove("browse-pivot-sticky-edge");
    });

    const lastIdx = corners.length - 1;
    if (lastIdx >= 0) {
      corners[lastIdx]?.classList.add("browse-pivot-sticky-edge");
      table.querySelectorAll(`.browse-pivot-row-dim-${lastIdx}`).forEach((el) => {
        el.classList.add("browse-pivot-sticky-edge");
      });
      table
        .querySelectorAll("tbody td.browse-pivot-row-label[colspan]")
        .forEach((el) => el.classList.add("browse-pivot-sticky-edge"));
      table
        .querySelectorAll("tbody tr.browse-pivot-grand .browse-pivot-row-label")
        .forEach((el) => el.classList.add("browse-pivot-sticky-edge"));
    }
  }

  function syncPivotTableColgroup(rowColumnCount, valueColumnCount) {
    const table = els.pivotTable;
    if (!table || valueColumnCount < 1) return;
    const rowCount = Math.max(1, rowColumnCount);
    let colgroup = table.querySelector("colgroup");
    if (!colgroup) {
      colgroup = document.createElement("colgroup");
      table.insertBefore(colgroup, table.firstChild);
    }
    const rowCols = Array.from({ length: rowCount }, () => {
      const col = document.createElement("col");
      col.className = "browse-pivot-col-row";
      return col;
    });
    const valCols = Array.from({ length: valueColumnCount }, () => {
      const col = document.createElement("col");
      col.className = "browse-pivot-col-val";
      return col;
    });
    colgroup.replaceChildren(...rowCols, ...valCols);
  }

  function renderPivotCornerHeader(rowFields, colHeaderRowCount) {
    const rowCount = Math.max(1, rowFields.length);
    const depth = Math.max(1, colHeaderRowCount);
    if (!rowFields.length) {
      return `<th scope="colgroup" class="browse-pivot-row-label browse-pivot-head-corner" rowspan="${depth}"><span class="browse-th-label">Rows</span></th>`;
    }
    if (rowFields.length === 1) {
      return `<th scope="colgroup" class="browse-pivot-row-label browse-pivot-head-corner browse-pivot-head-row-dim-0" rowspan="${depth}"><span class="browse-th-label">${escapeHtml(
        pivotFieldTitle(rowFields[0])
      )}</span></th>`;
    }
    return rowFields
      .map(
        (field, idx) =>
          `<th scope="colgroup" class="browse-pivot-row-label browse-pivot-head-corner browse-pivot-head-row-dim browse-pivot-head-row-dim-${idx}" rowspan="${depth}"><span class="browse-th-label">${escapeHtml(
            pivotFieldTitle(field)
          )}</span></th>`
      )
      .join("");
  }

  function renderPivotResult(result) {
    if (!result || !els.pivotTableHead || !els.pivotTableBody) return;
    const rowDimCount = Math.max(1, result.rowFields.length);
    const colModel = result.colHeader || buildPivotColumnHeaderModel(result.colKeys, result.colFields);
    const showTotalCol = result.colKeys.length > 1;
    const valueColCount = colModel.leafCount + (showTotalCol ? 1 : 0);
    syncPivotTableColgroup(rowDimCount, valueColCount);

    const corner = renderPivotCornerHeader(result.rowFields, colModel.headerRowCount);
    const totalHeader = (level) =>
      showTotalCol && level === 0
        ? `<th scope="col" class="browse-pivot-val browse-pivot-col-head browse-pivot-grand" rowspan="${colModel.headerRowCount}"><span class="browse-th-label">Total</span></th>`
        : "";

    let headerHtml = "";
    if (result.colFields.length > 1 && colModel.rows.length) {
      headerHtml = colModel.rows
        .map((rowCells, level) => {
          const groupCells = rowCells
            .map((cell) => {
              const isLeaf = level === colModel.rows.length - 1;
              const cellClass = isLeaf
                ? "browse-pivot-val browse-pivot-col-head browse-pivot-col-leaf"
                : "browse-pivot-col-head browse-pivot-col-group";
              return `<th scope="col" colspan="${cell.colspan}" class="${cellClass}"><span class="browse-th-label">${escapeHtml(
                cell.label
              )}</span></th>`;
            })
            .join("");
          const cornerCells = level === 0 ? corner : "";
          return `<tr class="browse-table-label-row browse-pivot-head-row browse-pivot-head-tier-${level}">${cornerCells}${groupCells}${totalHeader(
            level
          )}</tr>`;
        })
        .join("");
    } else {
      const headerCells = result.colLabels
        .map(
          (label) =>
            `<th scope="col" class="browse-pivot-val browse-pivot-col-head browse-pivot-col-leaf"><span class="browse-th-label">${escapeHtml(
              label
            )}</span></th>`
        )
        .join("");
      headerHtml = `<tr class="browse-table-label-row browse-pivot-head-row browse-pivot-head-tier-0">${corner}${headerCells}${
        showTotalCol
          ? `<th scope="col" class="browse-pivot-val browse-pivot-col-head browse-pivot-grand"><span class="browse-th-label">Total</span></th>`
          : ""
      }</tr>`;
    }

    els.pivotTableHead.innerHTML = headerHtml;
    els.pivotTable?.style.setProperty("--browse-pivot-head-tiers", String(Math.max(1, colModel.headerRowCount)));

    const rowLabelCells = (row) => {
      if (result.rowFields.length > 1 && row.parts?.length) {
        return row.parts
          .map(
            (part, idx) =>
              `<td class="browse-pivot-row-label browse-pivot-row-dim-${idx}">${escapeHtml(part)}</td>`
          )
          .join("");
      }
      const colspan = Math.max(1, result.rowFields.length);
      const label = row.parts?.[0] ?? row.label;
      return `<td class="browse-pivot-row-label" ${colspan > 1 ? `colspan="${colspan}"` : ""}>${escapeHtml(
        label
      )}</td>`;
    };

    const body = result.rows
      .map((row) => {
        const cells = row.cells
          .map((v) => `<td class="browse-pivot-val">${escapeHtml(formatPivotValue(v, result.agg))}</td>`)
          .join("");
        const totalCell = showTotalCol
          ? `<td class="browse-pivot-val browse-pivot-grand">${escapeHtml(formatPivotValue(row.total, result.agg))}</td>`
          : "";
        return `<tr>${rowLabelCells(row)}${cells}${totalCell}</tr>`;
      })
      .join("");

    const grandLabel =
      result.rowFields.length > 1
        ? `<td class="browse-pivot-row-label browse-pivot-grand-label" colspan="${result.rowFields.length}">Grand total</td>`
        : `<td class="browse-pivot-row-label browse-pivot-grand-label">Grand total</td>`;
    const grandRow = showTotalCol
      ? `<tr class="browse-pivot-grand">
            ${grandLabel}
            ${result.grandCells
              .map((v) => `<td class="browse-pivot-val">${escapeHtml(formatPivotValue(v, result.agg))}</td>`)
              .join("")}
            <td class="browse-pivot-val browse-pivot-grand">${escapeHtml(formatPivotValue(result.grandTotal, result.agg))}</td>
          </tr>`
      : "";

    els.pivotTableBody.innerHTML = body + grandRow;
    if (els.pivotEmpty) els.pivotEmpty.hidden = true;
    if (els.pivotTableOuter) els.pivotTableOuter.hidden = false;
    requestAnimationFrame(() => syncPivotStickyLayout());
  }

  function pivotResultToCsv(result) {
    const lines = [];
    const rowHeaders = result.rowFields.length
      ? result.rowFields.map((f) => pivotFieldTitle(f))
      : ["Row"];
    const headers = [...rowHeaders, ...result.colLabels];
    if (result.colKeys.length > 1) headers.push("Total");
    lines.push(headers.map(csvEscapeCell).join(","));
    for (const row of result.rows) {
      const rowCells =
        result.rowFields.length > 1 && row.parts?.length ? row.parts : [row.label];
      const cells = [
        ...rowCells,
        ...row.cells.map((v) => (v == null ? "" : String(v))),
        ...(result.colKeys.length > 1 ? [row.total == null ? "" : String(row.total)] : []),
      ];
      lines.push(cells.map(csvEscapeCell).join(","));
    }
    if (result.colKeys.length > 1) {
      lines.push(
        [
          ...Array(result.rowFields.length || 1).fill("Grand total").map((label, i) =>
            i === 0 ? label : ""
          ),
          ...result.grandCells.map((v) => (v == null ? "" : String(v))),
          result.grandTotal == null ? "" : String(result.grandTotal),
        ]
          .map(csvEscapeCell)
          .join(",")
      );
    }
    return lines.join("\r\n");
  }

  function csvEscapeCell(value) {
    const text = value == null ? "" : String(value);
    if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
    return text;
  }

  async function fetchPivotSourceRows() {
    const total = state.total;
    if (!total) return [];

    if (total > PIVOT_EXPORT_MAX_ROWS) {
      throw new Error(
        `Pivot is limited to ${formatInt(PIVOT_EXPORT_MAX_ROWS)} rows; narrow filters (${formatInt(
          total
        )} rows match).`
      );
    }

    pivotFetchController?.abort();
    pivotFetchController = new AbortController();
    const { signal } = pivotFetchController;

    const pageSize = Math.min(1000, state.pageMax || 1000);
    const rows = [];
    let offset = 0;

    while (offset < total) {
      if (signal.aborted) throw new DOMException("Pivot load cancelled", "AbortError");

      setPivotStatus(`Loading rows for pivot… ${formatInt(rows.length)} / ${formatInt(total)}`);

      const params = buildQueryParams(false, { paginationOnly: offset > 0 });
      params.set("limit", String(pageSize));
      params.set("offset", String(offset));
      if (offset > 0) params.set("total_hint", String(total));

      const res = await fetch(api(`/api/browse/rows?${params}`), { cache: "no-store", signal });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(formatApiDetail(err.detail) || `Could not load rows (${res.status})`);
      }
      const payload = await res.json();
      const pageRows = payload.rows || [];
      if (!pageRows.length) break;
      rows.push(...pageRows);
      offset += pageRows.length;
      if (pageRows.length < pageSize) break;
    }

    return rows;
  }

  async function generateBrowsePivot() {
    if (pivot.loading || !state.datasetId || state.total === 0) return;
    if (!pivot.rowFields.length && !pivot.colFields.length) {
      setPivotStatus("Add at least one row or column field.", true);
      return;
    }
    savePivotConfigForDataset();
    pivot.valueField = els.pivotValueField?.value || defaultPivotValueField();
    pivot.agg = els.pivotAgg?.value || "sum";
    pivot.loading = true;
    pivot.result = null;
    setPivotStatus("");
    syncPivotActionUI();
    syncBrowseExportUI();
    try {
      const rows = await fetchPivotSourceRows();
      pivot.csvRows = rows;
      const result = buildPivotFromRows(rows);
      pivot.result = result;
      renderPivotResult(result);
      setPivotStatus(
        `Pivot from ${formatInt(rows.length)} row${rows.length === 1 ? "" : "s"} · ${pivotFieldTitle(
          pivot.valueField
        )} (${pivot.agg})`
      );
    } catch (error) {
      if (error?.name === "AbortError") {
        setPivotStatus("");
        return;
      }
      setPivotStatus(error.message || "Pivot failed.", true);
      if (els.pivotEmpty) els.pivotEmpty.hidden = false;
      if (els.pivotTableOuter) els.pivotTableOuter.hidden = true;
    } finally {
      pivot.loading = false;
      syncPivotActionUI();
      syncBrowseExportUI();
    }
  }

  function pivotDownloadBasename() {
    return `psa-openstat-${state.datasetId || "data"}-pivot`;
  }

  function downloadPivotCsv() {
    if (!pivot.result) return;
    const csv = pivotResultToCsv(pivot.result);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${pivotDownloadBasename()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function downloadPivotExcel() {
    if (!pivot.result) return;
    if (typeof XLSX === "undefined") {
      setPivotStatus("Excel export is unavailable.", true);
      return;
    }
    const csv = pivotResultToCsv(pivot.result);
    const workbook = XLSX.read(csv, { type: "string" });
    XLSX.writeFile(workbook, `${pivotDownloadBasename()}.xlsx`);
    setPivotStatus("");
  }

  function isBrowsePivotOpen() {
    const modal = els.pivotModal;
    return Boolean(modal && !modal.hidden);
  }

  function closeBrowsePivotModal() {
    const modal = els.pivotModal;
    if (!modal || modal.hidden) return;
    pivotFetchController?.abort();
    pivotFetchController = null;
    pivot.loading = false;
    savePivotConfigForDataset();
    modal.hidden = true;
    document.body.classList.remove("modal-open");
    document.removeEventListener("keydown", onBrowsePivotKeyDown);
    syncPivotActionUI();
    syncBrowseExportUI();
    els.pivotOpen?.focus();
  }

  function onBrowsePivotKeyDown(event) {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    closeBrowsePivotModal();
  }

  function openBrowsePivotModal() {
    if (!state.datasetId || state.total === 0) {
      setStatus(state.datasetId ? "Load data first, or widen filters — pivot needs at least one row." : "", false);
      return;
    }
    const modal = els.pivotModal;
    if (!modal) {
      setStatus("Pivot dialog is missing from this page. Hard-refresh Browse (Ctrl+Shift+R).", true);
      return;
    }
    restorePivotConfigForDataset();
    pivot.result = null;
    pivot.csvRows = null;
    setPivotStatus("");
    if (els.pivotEmpty) els.pivotEmpty.hidden = false;
    if (els.pivotTableOuter) els.pivotTableOuter.hidden = true;
    if (els.pivotSubtitle && els.title) {
      els.pivotSubtitle.textContent = `Dataset: ${els.title.textContent || "Browse data"} — current sidebar filters apply.`;
    }
    syncPivotFieldPickers();
    modal.hidden = false;
    document.body.classList.add("modal-open");
    document.addEventListener("keydown", onBrowsePivotKeyDown);
    els.pivotGenerate?.focus();
  }

  function bindBrowsePivotModal() {
    els.pivotOpen?.addEventListener("click", () => openBrowsePivotModal());
    const modal = els.pivotModal;
    if (!modal) return;
    modal.querySelectorAll("[data-browse-pivot-dismiss]").forEach((el) => {
      el.addEventListener("click", () => closeBrowsePivotModal());
    });
    els.pivotRowAdd?.addEventListener("click", () => {
      pivotAddField("row", pivotFieldKeyFromSelect(els.pivotRowPick));
    });
    els.pivotColAdd?.addEventListener("click", () => {
      pivotAddField("col", pivotFieldKeyFromSelect(els.pivotColPick));
    });
    els.pivotRowPick?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        pivotAddField("row", pivotFieldKeyFromSelect(els.pivotRowPick));
      }
    });
    els.pivotColPick?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        pivotAddField("col", pivotFieldKeyFromSelect(els.pivotColPick));
      }
    });
    els.pivotRowFields?.addEventListener("click", (event) => {
      const btn = event.target.closest("button[data-pivot-remove], button[data-pivot-move]");
      if (!btn) return;
      const chip = btn.closest(".browse-pivot-field-chip");
      const axis = chip?.dataset.axis;
      const field = pivotChipField(chip);
      if (!axis || !field) return;
      if (btn.hasAttribute("data-pivot-remove")) pivotRemoveField(axis, field);
      else pivotMoveField(axis, field, btn.getAttribute("data-pivot-move"));
    });
    els.pivotColFields?.addEventListener("click", (event) => {
      const btn = event.target.closest("button[data-pivot-remove], button[data-pivot-move]");
      if (!btn) return;
      const chip = btn.closest(".browse-pivot-field-chip");
      const axis = chip?.dataset.axis;
      const field = pivotChipField(chip);
      if (!axis || !field) return;
      if (btn.hasAttribute("data-pivot-remove")) pivotRemoveField(axis, field);
      else pivotMoveField(axis, field, btn.getAttribute("data-pivot-move"));
    });
    els.pivotValueField?.addEventListener("change", () => {
      pivot.valueField = els.pivotValueField.value;
      savePivotConfigForDataset();
      syncPivotFieldPickers();
    });
    els.pivotAgg?.addEventListener("change", () => {
      pivot.agg = els.pivotAgg.value;
      savePivotConfigForDataset();
    });
    els.pivotGenerate?.addEventListener("click", () => generateBrowsePivot());
    els.pivotDownloadCsv?.addEventListener("click", () => downloadPivotCsv());
    els.pivotDownloadExcel?.addEventListener("click", () => downloadPivotExcel());
  }

  function resetFilters() {
    setBrowseYearRange(browseYearBounds.min, browseYearBounds.max, { silent: true });
    BROWSE_MULTI_IDS.forEach((id) => {
      const group = document.getElementById(id);
      if (!group || group.closest("[hidden]")) return;
      checkAllBrowseMulti(group);
    });
    refreshProvinceDropdown();
    refreshCropSubtypeDropdown();
    state.offset = 0;
    setStatus("");
    loadRows();
  }

  function syncBrowseExportUI() {
    const busy = state.exporting;
    const blocked = state.loading || busy || pivot.loading || !state.datasetId;
    const pivotOpenBlocked = state.loading || busy || !state.datasetId || state.total === 0;
    const busyCsv = busy && state.exportingFormat === "csv";
    const busyExcel = busy && state.exportingFormat === "xlsx";

    if (els.downloadCsvBtn) {
      els.downloadCsvBtn.disabled = blocked;
      els.downloadCsvBtn.classList.toggle("is-busy", busyCsv);
      els.downloadCsvBtn.setAttribute("aria-busy", busyCsv ? "true" : "false");
      els.downloadCsvBtn.setAttribute(
        "aria-label",
        busyCsv ? "Preparing CSV download" : "Download CSV"
      );
    }
    if (els.downloadCsvSpinner) els.downloadCsvSpinner.hidden = !busyCsv;

    if (els.downloadExcelBtn) {
      els.downloadExcelBtn.disabled = blocked;
      els.downloadExcelBtn.classList.toggle("is-busy", busyExcel);
      els.downloadExcelBtn.setAttribute("aria-busy", busyExcel ? "true" : "false");
      els.downloadExcelBtn.setAttribute(
        "aria-label",
        busyExcel ? "Preparing Excel download" : "Download Excel"
      );
    }
    if (els.downloadExcelSpinner) els.downloadExcelSpinner.hidden = !busyExcel;

    if (els.pivotOpen) {
      els.pivotOpen.disabled = pivotOpenBlocked;
    }
  }

  function setExportBusy(busy, format = null) {
    state.exporting = busy;
    state.exportingFormat = busy ? format : null;
    syncBrowseExportUI();
  }

  async function downloadCsv() {
    if (!state.datasetId || state.exporting) return;
    setExportBusy(true, "csv");
    setStatus("");
    try {
      const params = buildQueryParams(true);
      const res = await fetch(api(`/api/browse/export?${params}`), { cache: "no-store" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Export failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `psa-openstat-${state.datasetId}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      setStatus("");
    } catch (error) {
      setStatus(error.message || "CSV export failed.", true);
    } finally {
      setExportBusy(false);
    }
  }

  async function downloadExcel() {
    if (!state.datasetId || state.exporting) return;
    if (typeof XLSX === "undefined") {
      setStatus("Excel export is unavailable.", true);
      return;
    }
    setExportBusy(true, "xlsx");
    setStatus("");
    try {
      const params = buildQueryParams(true);
      const res = await fetch(api(`/api/browse/export?${params}`), { cache: "no-store" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Export failed (${res.status})`);
      }
      const csvText = await res.text();
      const workbook = XLSX.read(csvText, { type: "string" });
      XLSX.writeFile(workbook, `psa-openstat-${state.datasetId}.xlsx`);
      setStatus("");
    } catch (error) {
      setStatus(error.message || "Excel export failed.", true);
    } finally {
      setExportBusy(false);
    }
  }

  function bindEvents() {
    els.form?.addEventListener("submit", (event) => event.preventDefault());
    els.reset?.addEventListener("click", resetFilters);
    els.datasetSelect?.addEventListener("change", () => {
      const id = els.datasetSelect.value;
      if (id && id !== state.datasetId) selectDataset(id);
    });
    els.pageSize?.addEventListener("change", () => {
      const parsed = Number(els.pageSize.value);
      state.limit =
        Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, state.pageMax) : 100;
      state.offset = 0;
      loadRows();
    });
    els.prevPage?.addEventListener("click", () => {
      state.offset = Math.max(0, state.offset - state.limit);
      loadRows({ paginationOnly: state.offset > 0 });
    });
    els.nextPage?.addEventListener("click", () => {
      if (state.offset + state.limit < state.total) {
        state.offset += state.limit;
        loadRows({ paginationOnly: true });
      }
    });
    els.downloadCsvBtn?.addEventListener("click", () => downloadCsv());
    els.downloadExcelBtn?.addEventListener("click", () => downloadExcel());
    syncBrowseExportUI();
  }

  function browseGlobalEscape(event) {
    if (event.key !== "Escape") return;
    if (isBrowsePivotOpen()) {
      event.stopPropagation();
      closeBrowsePivotModal();
    }
  }

  function cacheElements() {
    els.datasetSelect = $("browseDatasetSelect");
    els.title = $("browseDatasetTitle");
    els.meta = $("browseDatasetMeta");
    els.metaSep = $("browseDatasetMetaSep");
    els.form = $("browseFiltersForm");
    els.yearField = $("browseYearField");
    els.yearFrom = $("browseYearFrom");
    els.yearTo = $("browseYearTo");
    els.yearRangeTrack = $("browseYearRangeTrack");
    els.yearTooltip = $("browseYearTooltip");
    els.yearRangeCount = $("browseYearRangeCount");
    els.yearRangeScale = $("browseYearRangeScale");
    els.region = $("browseRegion");
    els.province = $("browseProvince");
    els.cropGroup = $("browseCropGroup");
    els.cropSubtype = $("browseCropSubtype");
    els.quarter = $("browseQuarter");
    els.quarterWrap = $("browseQuarterWrap");
    els.panel = $("browsePanel");
    els.head = $("browseHead");
    els.results = $("browseResults");
    els.loading = $("browseLoading");
    els.loadingLabel = $("browseLoadingLabel");
    els.loadingHint = $("browseLoadingHint");
    els.status = $("browseStatus");
    els.tableShell = $("browseTableShell");
    els.tableWrap = $("browseTableWrap");
    els.table = $("browseTable");
    els.tableHead = $("browseTableHead");
    els.tableBody = $("browseTableBody");
    els.pagination = $("browsePagination");
    els.pageIndicator = $("browsePageIndicator");
    els.pageSize = $("browsePageSize");
    els.prevPage = $("browsePrevPage");
    els.nextPage = $("browseNextPage");
    els.downloadCsvBtn = $("browseDownloadCsv");
    els.downloadExcelBtn = $("browseDownloadExcel");
    els.downloadCsvSpinner = $("browseDownloadCsvSpinner");
    els.downloadExcelSpinner = $("browseDownloadExcelSpinner");
    els.reset = $("browseResetFilters");
    els.pivotOpen = $("browsePivotOpen");
    els.pivotModal = $("browsePivotModal");
    els.pivotStatus = $("browsePivotStatus");
    els.pivotRowPick = $("browsePivotRowPick");
    els.pivotRowAdd = $("browsePivotRowAdd");
    els.pivotColPick = $("browsePivotColPick");
    els.pivotColAdd = $("browsePivotColAdd");
    els.pivotRowFields = $("browsePivotRowFields");
    els.pivotColFields = $("browsePivotColFields");
    els.pivotValueField = $("browsePivotValueField");
    els.pivotAgg = $("browsePivotAgg");
    els.pivotHint = $("browsePivotHint");
    els.pivotEmpty = $("browsePivotEmpty");
    els.pivotTableOuter = $("browsePivotTableOuter");
    els.pivotTableHead = $("browsePivotTableHead");
    els.pivotTableBody = $("browsePivotTableBody");
    els.pivotLoading = $("browsePivotLoading");
    els.pivotGenerate = $("browsePivotGenerate");
    els.pivotGenerateLabel = $("browsePivotGenerateLabel");
    els.pivotGenerateSpinner = $("browsePivotGenerateSpinner");
    els.pivotDownloadCsv = $("browsePivotDownloadCsv");
    els.pivotDownloadExcel = $("browsePivotDownloadExcel");
    els.pivotSubtitle = $("browsePivotSubtitle");
  }

  function bindBrowseSidebar() {
    const layout = document.getElementById("browseLayout");
    const sidebar = document.getElementById("app-sidebar");
    const backdrop = document.getElementById("sidebarBackdrop");
    const menuToggle = document.getElementById("menuToggle");
    const storageKey = "browse-sidebar-collapsed";

    function syncFilterToggleAria(filtersVisible) {
      if (!menuToggle) return;
      if (window.innerWidth <= 900) return;
      menuToggle.setAttribute("aria-expanded", filtersVisible ? "true" : "false");
      const label = filtersVisible ? "Hide filters" : "Show filters";
      menuToggle.setAttribute("aria-label", label);
      menuToggle.setAttribute("title", label);
    }

    function setSidebarCollapsed(collapsed) {
      if (!layout || !sidebar) return;
      layout.classList.toggle("sidebar-collapsed", collapsed);
      sidebar.classList.remove("is-collapsed");
      sidebar.setAttribute("aria-expanded", collapsed ? "false" : "true");
      syncFilterToggleAria(!collapsed);

      try {
        localStorage.setItem(storageKey, collapsed ? "1" : "0");
      } catch {
        /* ignore */
      }
    }

    function toggleSidebarCollapsed() {
      setSidebarCollapsed(!layout.classList.contains("sidebar-collapsed"));
    }

    function setSidebarOpen(open) {
      if (!sidebar || !menuToggle) return;
      sidebar.classList.toggle("is-open", open);
      if (backdrop) {
        backdrop.hidden = !open;
        backdrop.setAttribute("aria-hidden", open ? "false" : "true");
      }
      const label = open ? "Close filters" : "Show filters";
      menuToggle.setAttribute("aria-expanded", open ? "true" : "false");
      menuToggle.setAttribute("aria-label", label);
      menuToggle.setAttribute("title", label);
      document.body.classList.toggle("nav-open", open);
    }

    let startCollapsed = false;
    try {
      const stored = localStorage.getItem(storageKey);
      if (stored === "1") startCollapsed = true;
      else if (stored === "0") startCollapsed = false;
    } catch {
      /* ignore */
    }
    setSidebarCollapsed(startCollapsed);

    menuToggle?.addEventListener("click", () => {
      if (window.innerWidth <= 900) {
        setSidebarOpen(!sidebar.classList.contains("is-open"));
      } else {
        toggleSidebarCollapsed();
      }
    });

    backdrop?.addEventListener("click", () => setSidebarOpen(false));

    window.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (typeof window.isPreliminaryNoticeOpen === "function" && window.isPreliminaryNoticeOpen()) {
        return;
      }
      if (window.innerWidth <= 900) {
        setSidebarOpen(false);
      } else if (layout && !layout.classList.contains("sidebar-collapsed")) {
        setSidebarCollapsed(true);
      }
    });

    window.addEventListener("resize", () => {
      if (window.innerWidth > 900) {
        setSidebarOpen(false);
        syncFilterToggleAria(!layout.classList.contains("sidebar-collapsed"));
      }
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    cacheElements();
    initBrowseDatasetSelectWidget();
    bindBrowseMultiSelects();
    bindBrowseYearRange();
    bindBrowseSidebar();
    bindBrowsePivotModal();
    bindEvents();
    window.addEventListener("keydown", browseGlobalEscape, true);
    initDatasets().catch((error) => {
      setBusy(false);
      setStatus(error.message || "Could not initialize data browser.", true);
    });
  });
})();

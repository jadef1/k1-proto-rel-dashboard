const PROTO_WATERFALL_SHEET_URL =
  "https://docs.google.com/spreadsheets/d/1TK0QFCKurZKMJAjKq_yFNnJ-FJIPHyUn/edit?gid=680547548#gid=680547548";
const DEFAULT_SOURCE_URL = PROTO_WATERFALL_SHEET_URL;
const STORAGE_KEY = "reliability-dashboard-source-url-proto-waterfall";

const sourceInput = document.querySelector("[data-source-url]");
const saveSourceButton = document.querySelector("[data-save-source]");
const refreshButton = document.querySelector("[data-refresh]");
const refreshIntervalSelect = document.querySelector("[data-refresh-interval]");
const statusText = document.querySelector("[data-status]");
const resolvedSourceText = document.querySelector("[data-source-resolved]");

const filterStatus = document.querySelector("[data-filter-status]");
const filterTest = document.querySelector("[data-filter-test]");
const filterSearch = document.querySelector("[data-filter-search]");
const sortBy = document.querySelector("[data-sort-by]");
const sortOrder = document.querySelector("[data-sort-order]");

const kpiTotal = document.querySelector("[data-kpi-total]");
const kpiPass = document.querySelector("[data-kpi-pass]");
const kpiFail = document.querySelector("[data-kpi-fail]");
const kpiFailureRate = document.querySelector("[data-kpi-failure-rate]");
const kpiUnits = document.querySelector("[data-kpi-units]");

const resultsMixEl = document.querySelector("[data-results-mix]");
const topFailingTestsEl = document.querySelector("[data-top-failing-tests]");
const recordsHeadEl = document.querySelector("[data-records-head]");
const recordsBodyEl = document.querySelector("[data-records-body]");
const tabButtons = Array.from(document.querySelectorAll("[data-tab-button]"));
const tabPanels = Array.from(document.querySelectorAll("[data-tab-panel]"));

const totalTasksEl = document.querySelector("[data-total-tasks]");
const windowStartEl = document.querySelector("[data-window-start]");
const windowEndEl = document.querySelector("[data-window-end]");
const ganttAxisEl = document.querySelector("[data-gantt-axis]");
const ganttBodyEl = document.querySelector("[data-gantt-body]");
const calendarScheduleEl = document.querySelector("[data-calendar-schedule]");

let rows = [];
let columns = [];
let columnMap = {};
let autoRefreshId = null;

sourceInput.value = localStorage.getItem(STORAGE_KEY) || DEFAULT_SOURCE_URL;
saveSourceButton.addEventListener("click", handleSaveSource);
refreshButton.addEventListener("click", loadData);
refreshIntervalSelect.addEventListener("change", configureAutoRefresh);

filterStatus.addEventListener("change", render);
filterTest.addEventListener("change", render);
filterSearch.addEventListener("input", render);
sortBy.addEventListener("change", render);
sortOrder.addEventListener("change", render);

initTabs();
configureAutoRefresh();
loadData();

function initTabs() {
  tabButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const target = button.dataset.tabButton;
      tabButtons.forEach((btn) => btn.classList.toggle("active", btn === button));
      tabPanels.forEach((panel) => {
        panel.hidden = panel.dataset.tabPanel !== target;
      });
    });
  });
}

function handleSaveSource() {
  const raw = sourceInput.value.trim();
  if (!raw) {
    setStatus("Please provide a CSV or Google Sheet URL.", "error");
    return;
  }
  localStorage.setItem(STORAGE_KEY, raw);
  setStatus("Source URL saved.", "success");
  loadData();
}

function configureAutoRefresh() {
  if (autoRefreshId) {
    clearInterval(autoRefreshId);
    autoRefreshId = null;
  }

  const seconds = Number(refreshIntervalSelect.value);
  if (seconds > 0) {
    autoRefreshId = setInterval(loadData, seconds * 1000);
  }
}

async function loadData() {
  const rawUrl = sourceInput.value.trim();
  const sourceUrl = normalizeSourceUrl(rawUrl);
  const sheetRef = parseGoogleSheetRef(sourceUrl);
  const csvUrl = toGoogleCsvUrl(sourceUrl);
  const gvizJsonpUrl = sheetRef ? toGoogleGvizJsonpUrl(sheetRef) : null;
  const proxyUrl = sourceUrl ? `/api/sheet?url=${encodeURIComponent(sourceUrl)}` : "";

  resolvedSourceText.textContent = sourceUrl ? `Resolved: ${proxyUrl}` : "";

  if (!csvUrl && !gvizJsonpUrl) {
    setStatus("Could not resolve source URL. Paste a valid CSV or Google Sheet link.", "error");
    return;
  }

  setStatus("Loading data...", "");

  try {
    let parsed;
    let proxyError = null;
    let gvizError = null;

    try {
      const proxyResponse = await fetch(proxyUrl, { cache: "no-store" });
      if (!proxyResponse.ok) {
        let errorMessage = `HTTP ${proxyResponse.status}`;
        try {
          const payload = await proxyResponse.json();
          if (payload && payload.error) {
            errorMessage = payload.error;
          }
        } catch {
          // Ignore JSON parse failure and keep default message.
        }
        throw new Error(errorMessage);
      }
      const csvText = await proxyResponse.text();
      parsed = parseCsv(csvText);
    } catch (error) {
      parsed = null;
      proxyError = error;
    }

    // If proxy isn't available, fallback to direct browser methods.
    if (!parsed && gvizJsonpUrl) {
      try {
        parsed = await loadViaGvizJsonp(gvizJsonpUrl);
      } catch (error) {
        parsed = null;
        gvizError = error;
      }
    }

    if (!parsed) {
      try {
        const response = await fetch(csvUrl, { cache: "no-store" });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const csvText = await response.text();
        if (csvText.trim().startsWith("<!DOCTYPE html") || csvText.trim().startsWith("<html")) {
          throw new Error("Sheet returned HTML instead of CSV (likely not publicly accessible)");
        }
        parsed = parseCsv(csvText);
      } catch (csvError) {
        const parts = [];
        if (proxyError) {
          parts.push(`Proxy: ${proxyError.message}`);
        }
        if (gvizError) {
          parts.push(`GViz: ${gvizError.message}`);
        }
        parts.push(`CSV: ${csvError.message}`);
        const detail = parts.join("; ");
        throw new Error(detail);
      }
    }
    if (parsed.length < 2) {
      throw new Error("No data rows found.");
    }

    columns = parsed[0].map((header, index) =>
      header && header.trim() ? header.trim() : `Column ${index + 1}`,
    );
    rows = parsed.slice(1).map((values, index) => {
      const row = {
        _index: index,
      };
      columns.forEach((column, i) => {
        row[column] = (values[i] ?? "").trim();
      });
      return row;
    });

    columnMap = detectColumns(columns);
    rows = fillDownRows(rows, [
      columnMap.testColumn,
      columnMap.startColumn,
      columnMap.endColumn,
      columnMap.unitColumn,
      columnMap.locationColumn,
    ]);
    buildTestFilterOptions(rows, columnMap.testColumn);
    render();

    const timestamp = new Date().toLocaleString();
    setStatus(`Loaded ${rows.length} rows at ${timestamp}.`, "success");
  } catch (error) {
    setStatus(
      `Failed to load data: ${error.message}. Use one of: (1) public "Anyone with the link can view", (2) private service-account mode on server.py, or (3) local CSV URL like /data/proto-waterfall.csv.`,
      "error",
    );
  }
}

function render() {
  const filteredRows = applyFilters(rows, columnMap);
  const sortedRows = sortRows(filteredRows, columnMap);
  const stats = calculateStats(sortedRows, columnMap);

  kpiTotal.textContent = String(sortedRows.length);
  kpiPass.textContent = String(stats.passCount);
  kpiFail.textContent = String(stats.failCount);
  kpiUnits.textContent = String(stats.uniqueUnits);
  kpiFailureRate.textContent = `${stats.failureRate.toFixed(1)}%`;

  renderResultsMix(stats);
  renderTopFailingTests(sortedRows, columnMap);
  renderRecordsTable(sortedRows, columnMap);
  renderGantt(sortedRows, columnMap);
}

function applyFilters(allRows, map) {
  const selectedStatus = filterStatus.value;
  const selectedTest = filterTest.value;
  const searchTerm = filterSearch.value.trim().toLowerCase();

  return allRows.filter((row) => {
    const status = classifyStatus(row, map.statusColumn);
    const testName = map.testColumn ? row[map.testColumn] || "Unspecified" : "Unspecified";

    if (selectedStatus !== "all" && status !== selectedStatus) {
      return false;
    }

    if (selectedTest !== "all" && testName !== selectedTest) {
      return false;
    }

    if (searchTerm) {
      const rowText = Object.values(row).join(" ").toLowerCase();
      if (!rowText.includes(searchTerm)) {
        return false;
      }
    }

    return true;
  });
}

function sortRows(filteredRows, map) {
  const key = sortBy.value;
  const direction = sortOrder.value === "asc" ? 1 : -1;
  const sorted = [...filteredRows];

  sorted.sort((a, b) => {
    let left = "";
    let right = "";

    if (key === "date") {
      left = map.dateColumn ? a[map.dateColumn] || "" : "";
      right = map.dateColumn ? b[map.dateColumn] || "" : "";
      const leftDate = parseMaybeDate(left);
      const rightDate = parseMaybeDate(right);
      if (leftDate || rightDate) {
        const leftTime = leftDate ? leftDate.getTime() : Number.NEGATIVE_INFINITY;
        const rightTime = rightDate ? rightDate.getTime() : Number.NEGATIVE_INFINITY;
        return (leftTime - rightTime) * direction;
      }
    } else if (key === "status") {
      left = classifyStatus(a, map.statusColumn);
      right = classifyStatus(b, map.statusColumn);
    } else if (key === "test") {
      left = map.testColumn ? a[map.testColumn] || "" : "";
      right = map.testColumn ? b[map.testColumn] || "" : "";
    } else if (key === "unit") {
      left = map.unitColumn ? a[map.unitColumn] || "" : "";
      right = map.unitColumn ? b[map.unitColumn] || "" : "";
    }

    const cmp = String(left).localeCompare(String(right), undefined, { sensitivity: "base" });
    if (cmp !== 0) {
      return cmp * direction;
    }
    return (a._index - b._index) * direction;
  });

  return sorted;
}

function calculateStats(filteredRows, map) {
  let passCount = 0;
  let failCount = 0;
  const unitValues = new Set();

  for (const row of filteredRows) {
    const status = classifyStatus(row, map.statusColumn);
    if (status === "pass") {
      passCount += 1;
    } else if (status === "fail") {
      failCount += 1;
    }

    if (map.unitColumn && row[map.unitColumn]) {
      unitValues.add(row[map.unitColumn]);
    }
  }

  const denominator = passCount + failCount;
  const failureRate = denominator > 0 ? (failCount / denominator) * 100 : 0;

  return {
    passCount,
    failCount,
    uniqueUnits: unitValues.size,
    failureRate,
  };
}

function renderResultsMix(stats) {
  const data = [
    { label: "Pass", value: stats.passCount, className: "pass" },
    { label: "Fail", value: stats.failCount, className: "fail" },
  ];
  renderBars(resultsMixEl, data);
}

function renderTopFailingTests(filteredRows, map) {
  const counts = new Map();
  for (const row of filteredRows) {
    if (classifyStatus(row, map.statusColumn) !== "fail") {
      continue;
    }
    const name = map.testColumn ? row[map.testColumn] || "Unspecified" : "Unspecified";
    counts.set(name, (counts.get(name) || 0) + 1);
  }

  const items = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([label, value]) => ({ label, value, className: "fail" }));

  if (items.length === 0) {
    topFailingTestsEl.innerHTML = '<p class="muted">No failures in current filter.</p>';
    return;
  }
  renderBars(topFailingTestsEl, items);
}

function renderBars(container, items) {
  if (!items.length) {
    container.innerHTML = '<p class="muted">No data.</p>';
    return;
  }

  const max = Math.max(...items.map((item) => item.value), 1);
  container.textContent = "";

  for (const item of items) {
    const row = document.createElement("div");
    row.className = "bar-row";
    row.innerHTML = `
      <span class="bar-label" title="${escapeHtml(item.label)}">${escapeHtml(item.label)}</span>
      <strong>${item.value}</strong>
      <div class="bar-track">
        <div class="bar-fill ${item.className || ""}" style="width:${(item.value / max) * 100}%"></div>
      </div>
    `;
    container.appendChild(row);
  }
}

function renderRecordsTable(filteredRows, map) {
  const visibleRows = filteredRows.slice(0, 200);
  const displayColumns = buildDisplayColumns(map, columns);

  recordsHeadEl.innerHTML = `<tr>${displayColumns
    .map((column) => `<th>${escapeHtml(column)}</th>`)
    .join("")}</tr>`;

  if (!visibleRows.length) {
    recordsBodyEl.innerHTML = `<tr><td colspan="${displayColumns.length}" class="muted">No rows in current filter.</td></tr>`;
    return;
  }

  recordsBodyEl.innerHTML = visibleRows
    .map((row) => {
      return `<tr>${displayColumns
        .map((column) => {
          if (column === map.statusColumn) {
            const status = classifyStatus(row, map.statusColumn);
            return `<td><span class="status-chip ${status}">${escapeHtml((row[column] || status).toUpperCase())}</span></td>`;
          }
          return `<td>${escapeHtml(row[column] || "-")}</td>`;
        })
        .join("")}</tr>`;
    })
    .join("");
}

function renderGantt(filteredRows, map) {
  const tasks = toTasks(filteredRows, map);
  totalTasksEl.textContent = String(tasks.length);

  if (!tasks.length) {
    windowStartEl.textContent = "-";
    windowEndEl.textContent = "-";
    renderGanttAxis(null, map);
    ganttBodyEl.innerHTML =
      '<p class="empty">No valid schedule rows found. Expected test/start/end columns.</p>';
    renderScheduleCalendar([]);
    return;
  }

  const minStart = new Date(Math.min(...tasks.map((task) => task.start.getTime())));
  const maxEnd = new Date(Math.max(...tasks.map((task) => task.end.getTime())));
  windowStartEl.textContent = formatDate(minStart);
  windowEndEl.textContent = formatDate(maxEnd);

  const timeline = buildTimeline(minStart, maxEnd);
  renderGanttAxis(timeline, map);

  ganttBodyEl.innerHTML = tasks
    .map((task) => {
      const left = percent(task.start.getTime(), timeline.minMs, timeline.maxMs);
      const right = percent(task.end.getTime(), timeline.minMs, timeline.maxMs);
      const width = Math.max(right - left, 0.8);
      return `
        <div class="gantt-row">
          <div class="gantt-cell task-name" title="${escapeHtml(task.name)}">${escapeHtml(task.name)}</div>
          <div class="gantt-cell date">${escapeHtml(formatDate(task.start))}</div>
          <div class="gantt-cell date">${escapeHtml(formatDate(task.end))}</div>
          <div class="gantt-cell timeline">
            <div class="gantt-bar" style="left:${left}%; width:${width}%;" title="${escapeHtml(task.name)}: ${escapeHtml(formatDate(task.start))} to ${escapeHtml(formatDate(task.end))}"></div>
          </div>
        </div>
      `;
    })
    .join("");

  renderScheduleCalendar(tasks);
}

function renderGanttAxis(timeline, map) {
  const nameHeader = map?.testColumn || "Test";
  const startHeader = map?.startColumn || "Start";
  const endHeader = map?.endColumn || "End";

  let ticksHtml = "";
  if (timeline) {
    ticksHtml = timeline.ticks
      .map(
        (tick) =>
          `<div class="axis-tick" style="left:${tick.pct}%;"><span>${escapeHtml(formatShortDate(tick.date))}</span></div>`,
      )
      .join("");
  }

  ganttAxisEl.innerHTML = `
    <div class="axis-title">${escapeHtml(nameHeader)}</div>
    <div class="axis-title">${escapeHtml(startHeader)}</div>
    <div class="axis-title">${escapeHtml(endHeader)}</div>
    <div class="axis-timeline">${ticksHtml}</div>
  `;
}

function renderScheduleCalendar(tasks) {
  if (!tasks.length) {
    calendarScheduleEl.innerHTML =
      '<p class="empty">No schedule data available for calendar view.</p>';
    return;
  }

  const minStart = new Date(Math.min(...tasks.map((task) => task.start.getTime())));
  const maxEnd = new Date(Math.max(...tasks.map((task) => task.end.getTime())));
  const months = getMonthRange(minStart, maxEnd, 18);

  const startsByDay = new Map();
  const endsByDay = new Map();

  for (const task of tasks) {
    const startKey = toDayKey(task.start);
    const endKey = toDayKey(task.end);
    if (!startsByDay.has(startKey)) startsByDay.set(startKey, []);
    if (!endsByDay.has(endKey)) endsByDay.set(endKey, []);
    startsByDay.get(startKey).push(task.name);
    endsByDay.get(endKey).push(task.name);
  }

  calendarScheduleEl.innerHTML = months
    .map((monthDate) => renderMonthHtml(monthDate, startsByDay, endsByDay))
    .join("");
}

function renderMonthHtml(monthDate, startsByDay, endsByDay) {
  const year = monthDate.getFullYear();
  const month = monthDate.getMonth();
  const firstOfMonth = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const leadEmpty = firstOfMonth.getDay();

  const weekdayHeader = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    .map((day) => `<span>${day}</span>`)
    .join("");

  const cells = [];

  for (let i = 0; i < leadEmpty; i += 1) {
    cells.push('<div class="calendar-cell empty"></div>');
  }

  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = new Date(year, month, day);
    const key = toDayKey(date);
    const starts = startsByDay.get(key) || [];
    const ends = endsByDay.get(key) || [];

    const chips = [];
    for (const name of starts) {
      chips.push(`<span class="calendar-chip start" title="Start: ${escapeHtml(name)}">S ${escapeHtml(name)}</span>`);
    }
    for (const name of ends) {
      chips.push(`<span class="calendar-chip end" title="End: ${escapeHtml(name)}">E ${escapeHtml(name)}</span>`);
    }

    const visibleChips = chips.slice(0, 3).join("");
    const hiddenCount = chips.length - 3;
    const more = hiddenCount > 0 ? `<span class="calendar-chip">+${hiddenCount} more</span>` : "";

    cells.push(`
      <div class="calendar-cell">
        <div class="day-num">${day}</div>
        ${visibleChips}${more}
      </div>
    `);
  }

  return `
    <article class="calendar-month">
      <h3>${escapeHtml(formatMonthYear(monthDate))}</h3>
      <div class="calendar-days-header">${weekdayHeader}</div>
      <div class="calendar-days">${cells.join("")}</div>
    </article>
  `;
}

function getMonthRange(startDate, endDate, maxMonths = 18) {
  const result = [];
  const cursor = new Date(startDate.getFullYear(), startDate.getMonth(), 1);
  const end = new Date(endDate.getFullYear(), endDate.getMonth(), 1);

  while (
    (cursor.getFullYear() < end.getFullYear() ||
      (cursor.getFullYear() === end.getFullYear() && cursor.getMonth() <= end.getMonth())) &&
    result.length < maxMonths
  ) {
    result.push(new Date(cursor.getFullYear(), cursor.getMonth(), 1));
    cursor.setMonth(cursor.getMonth() + 1);
  }

  return result;
}

function formatMonthYear(date) {
  return new Intl.DateTimeFormat(undefined, {
    month: "long",
    year: "numeric",
  }).format(date);
}

function toDayKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function toTasks(rowsForView, map) {
  if (!map.testColumn) {
    return [];
  }

  const startKey = map.startColumn || map.dateColumn;
  const endKey = map.endColumn || map.dateColumn || map.startColumn;
  if (!startKey || !endKey) {
    return [];
  }

  const tasks = [];
  for (const row of rowsForView) {
    const name = String(row[map.testColumn] || "").trim();
    if (!name) {
      continue;
    }

    const unit = map.unitColumn ? String(row[map.unitColumn] || "").trim() : "";
    const location = map.locationColumn ? String(row[map.locationColumn] || "").trim() : "";

    const start = parseDateValue(row[startKey]);
    const end = parseDateValue(row[endKey]);
    if (!start || !end) {
      continue;
    }

    const normalizedStart = startOfDay(start);
    const normalizedEnd = endOfDay(end);
    const orderedStart = normalizedStart.getTime() <= normalizedEnd.getTime() ? normalizedStart : normalizedEnd;
    const orderedEnd = normalizedStart.getTime() <= normalizedEnd.getTime() ? normalizedEnd : normalizedStart;

    const displayName = [name, unit, location].filter(Boolean).join(" - ");

    tasks.push({
      name: displayName || name,
      start: orderedStart,
      end: orderedEnd,
    });
  }

  return tasks.sort((a, b) => a.start.getTime() - b.start.getTime() || a.name.localeCompare(b.name));
}

function buildTimeline(minDate, maxDate) {
  const dayMs = 24 * 60 * 60 * 1000;
  const minMs = startOfDay(minDate).getTime();
  const maxMs = Math.max(endOfDay(maxDate).getTime(), minMs + dayMs);
  const spanMs = maxMs - minMs;
  const tickCount = 7;
  const ticks = [];

  for (let i = 0; i < tickCount; i += 1) {
    const ratio = i / (tickCount - 1);
    const ms = minMs + spanMs * ratio;
    ticks.push({ date: new Date(ms), pct: ratio * 100 });
  }

  return { minMs, maxMs, ticks };
}

function percent(value, min, max) {
  if (max <= min) {
    return 0;
  }
  const ratio = (value - min) / (max - min);
  return Math.max(0, Math.min(100, ratio * 100));
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

function endOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

function buildDisplayColumns(map, allColumns) {
  const preferred = [map.dateColumn, map.unitColumn, map.testColumn, map.statusColumn].filter(Boolean);
  const extras = allColumns.filter((column) => !preferred.includes(column)).slice(0, 3);
  const combined = [...preferred, ...extras].slice(0, 6);
  if (combined.length > 0) {
    return combined;
  }
  return allColumns.slice(0, 6);
}

function buildTestFilterOptions(allRows, testColumn) {
  const current = filterTest.value;
  const names = new Set();

  if (testColumn) {
    for (const row of allRows) {
      names.add(row[testColumn] || "Unspecified");
    }
  } else {
    names.add("Unspecified");
  }

  const sorted = [...names].sort((a, b) => a.localeCompare(b));
  filterTest.innerHTML = '<option value="all">All Tests</option>';
  for (const name of sorted) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name;
    filterTest.appendChild(option);
  }

  if (sorted.includes(current)) {
    filterTest.value = current;
  } else {
    filterTest.value = "all";
  }
}

function classifyStatus(row, statusColumn) {
  if (!statusColumn) {
    return "unknown";
  }
  const raw = String(row[statusColumn] || "").trim().toLowerCase();
  if (!raw) {
    return "unknown";
  }
  if (/^(p|pass|ok|good|success)$/.test(raw) || raw.includes("pass")) {
    return "pass";
  }
  if (/^(f|fail|ng|reject|bad|error)$/.test(raw) || raw.includes("fail") || raw.includes("ng")) {
    return "fail";
  }
  return "unknown";
}

function detectColumns(headers) {
  return {
    statusColumn: findColumn(headers, ["status", "result", "outcome", "pass/fail", "pass_fail", "verdict"]),
    testColumn: findColumn(headers, [
      "test 1",
      "test1",
      "test flow",
      "test",
      "test name",
      "test item",
      "test case",
      "condition",
      "scenario",
    ]),
    unitColumn: findColumn(headers, ["unit", "sample", "serial", "sn", "device id", "fixture"]),
    locationColumn: findColumn(headers, ["test location", "location", "site", "lab"]),
    dateColumn: findColumn(headers, ["date", "time", "timestamp", "tested", "run date"]),
    startColumn: findColumn(headers, [
      "plan start",
      "actual start",
      "start",
      "start date",
      "planned start",
      "begin",
      "kickoff",
      "start time",
    ]),
    endColumn: findColumn(headers, [
      "plan finish",
      "actual finish",
      "plan end",
      "end",
      "end date",
      "finish",
      "planned end",
      "complete",
      "completion",
      "target end",
      "due",
    ]),
  };
}

function fillDownRows(sourceRows, carryColumns) {
  const columnsToCarry = carryColumns.filter(Boolean);
  if (!columnsToCarry.length) {
    return sourceRows;
  }

  const lastSeen = {};
  return sourceRows.map((row) => {
    const next = { ...row };
    for (const column of columnsToCarry) {
      const value = String(next[column] ?? "").trim();
      if (value) {
        lastSeen[column] = value;
      } else if (lastSeen[column]) {
        next[column] = lastSeen[column];
      }
    }
    return next;
  });
}

function findColumn(headers, keywords) {
  const normalized = headers.map((header) => ({
    raw: header,
    normalized: normalizeHeader(header),
  }));

  for (const keyword of keywords) {
    const key = normalizeHeader(keyword);
    const exact = normalized.find((entry) => entry.normalized === key);
    if (exact) {
      return exact.raw;
    }
  }

  for (const keyword of keywords) {
    const key = normalizeHeader(keyword);
    const partial = normalized.find((entry) => entry.normalized.includes(key));
    if (partial) {
      return partial.raw;
    }
  }

  return null;
}

function normalizeHeader(header) {
  return String(header || "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
}

function normalizeSourceUrl(inputUrl) {
  if (!inputUrl) {
    return "";
  }

  try {
    return new URL(inputUrl, window.location.href).toString();
  } catch {
    return "";
  }
}

function toGoogleCsvUrl(inputUrl) {
  const ref = parseGoogleSheetRef(inputUrl);
  if (!ref) {
    try {
      const url = new URL(inputUrl);
      if (!url.hostname.includes("docs.google.com")) {
        return inputUrl;
      }
      return null;
    } catch {
      return null;
    }
  }

  return `https://docs.google.com/spreadsheets/d/${ref.spreadsheetId}/export?format=csv&gid=${encodeURIComponent(ref.gid)}`;
}

function parseGoogleSheetRef(inputUrl) {
  if (!inputUrl) {
    return null;
  }

  try {
    const url = new URL(inputUrl);
    if (!url.hostname.includes("docs.google.com")) {
      return null;
    }

    const match = url.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    if (!match) {
      return null;
    }
    const spreadsheetId = match[1];

    const gidFromQuery = url.searchParams.get("gid");
    const gidFromHash = url.hash.startsWith("#gid=") ? url.hash.slice(5) : "";
    const gid = gidFromQuery || gidFromHash || "0";

    return { spreadsheetId, gid };
  } catch {
    return null;
  }
}

function toGoogleGvizJsonpUrl(ref) {
  return `https://docs.google.com/spreadsheets/d/${ref.spreadsheetId}/gviz/tq?gid=${encodeURIComponent(ref.gid)}&tqx=${encodeURIComponent("out:json;responseHandler=__GVIZ_CALLBACK__")}`;
}

function loadViaGvizJsonp(templateUrl) {
  return new Promise((resolve, reject) => {
    const callbackName = `__gviz_cb_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const script = document.createElement("script");
    const timeoutMs = 12000;
    let done = false;

    const cleanup = () => {
      if (script.parentNode) {
        script.parentNode.removeChild(script);
      }
      delete window[callbackName];
    };

    const fail = (message) => {
      if (done) return;
      done = true;
      cleanup();
      reject(new Error(message));
    };

    window[callbackName] = (payload) => {
      if (done) return;
      done = true;
      cleanup();
      try {
        resolve(gvizToRows(payload));
      } catch (error) {
        reject(error);
      }
    };

    script.src = templateUrl.replace("__GVIZ_CALLBACK__", callbackName);
    script.async = true;
    script.onerror = () => fail("GViz JSONP request failed");
    document.head.appendChild(script);

    setTimeout(() => fail("GViz JSONP timed out"), timeoutMs);
  });
}

function gvizToRows(payload) {
  if (payload && payload.status && payload.status !== "ok") {
    const reason = payload.errors?.[0]?.detailed_message || payload.errors?.[0]?.message || "GViz error";
    throw new Error(reason);
  }

  if (!payload || !payload.table || !Array.isArray(payload.table.cols) || !Array.isArray(payload.table.rows)) {
    throw new Error("Unexpected GViz response shape");
  }

  const headers = payload.table.cols.map((col, index) => {
    const label = (col.label || "").trim();
    return label || `Column ${index + 1}`;
  });

  const body = payload.table.rows.map((row) =>
    row.c.map((cell) => {
      if (!cell) {
        return "";
      }
      if (cell.f != null) {
        return String(cell.f);
      }
      if (cell.v == null) {
        return "";
      }
      return String(cell.v);
    }),
  );

  return [headers, ...body];
}

function formatDate(date) {
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(date);
}

function formatShortDate(date) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
  }).format(date);
}

function parseDateValue(value) {
  if (value == null) {
    return null;
  }

  const raw = String(value).trim();
  if (!raw) {
    return null;
  }

  const gvizMatch = raw.match(/^Date\((\d+),(\d+),(\d+)(?:,(\d+),(\d+),(\d+))?\)$/);
  if (gvizMatch) {
    const year = Number(gvizMatch[1]);
    const month = Number(gvizMatch[2]);
    const day = Number(gvizMatch[3]);
    const hours = Number(gvizMatch[4] || 0);
    const minutes = Number(gvizMatch[5] || 0);
    const seconds = Number(gvizMatch[6] || 0);
    return new Date(year, month, day, hours, minutes, seconds);
  }

  if (/^-?\d+(\.\d+)?$/.test(raw)) {
    const numeric = Number(raw);
    const parsedNumeric = parseNumericDate(numeric);
    if (parsedNumeric) {
      return parsedNumeric;
    }
  }

  const ts = Date.parse(raw);
  if (Number.isFinite(ts)) {
    return new Date(ts);
  }

  const slash = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (slash) {
    const a = Number(slash[1]);
    const b = Number(slash[2]);
    const year = Number(slash[3].length === 2 ? `20${slash[3]}` : slash[3]);
    const month = Math.min(a, 12) === a ? a : b;
    const day = month === a ? b : a;
    const alt = new Date(year, month - 1, day);
    if (!Number.isNaN(alt.getTime())) {
      return alt;
    }
  }

  return null;
}

function parseNumericDate(num) {
  if (!Number.isFinite(num)) {
    return null;
  }

  if (num > 1e12) {
    return new Date(num);
  }

  if (num > 1e9) {
    return new Date(num * 1000);
  }

  if (num >= 20000 && num <= 80000) {
    const excelEpochMs = Date.UTC(1899, 11, 30);
    return new Date(excelEpochMs + num * 24 * 60 * 60 * 1000);
  }

  return null;
}

function parseMaybeDate(value) {
  return parseDateValue(value);
}

function parseCsv(text) {
  const normalizedText = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rowsOut = [];
  let row = [];
  let value = "";
  let inQuotes = false;

  for (let i = 0; i < normalizedText.length; i += 1) {
    const char = normalizedText[i];
    const next = normalizedText[i + 1];

    if (char === '"' && inQuotes && next === '"') {
      value += '"';
      i += 1;
      continue;
    }

    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }

    if (char === "," && !inQuotes) {
      row.push(value);
      value = "";
      continue;
    }

    if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") {
        i += 1;
      }
      row.push(value);
      rowsOut.push(row);
      row = [];
      value = "";
      continue;
    }

    value += char;
  }

  if (value.length > 0 || row.length > 0) {
    row.push(value);
    rowsOut.push(row);
  }

  return rowsOut.filter((rowValues) => rowValues.some((cell) => String(cell).trim() !== ""));
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function setStatus(message, type) {
  statusText.textContent = message;
  statusText.classList.remove("error", "success");
  if (type) {
    statusText.classList.add(type);
  }
}

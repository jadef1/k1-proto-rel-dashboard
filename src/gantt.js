const DEFAULT_SOURCE_URL =
  "https://docs.google.com/spreadsheets/d/1TK0QFCKurZKMJAjKq_yFNnJ-FJIPHyUn/edit?gid=680547548#gid=680547548";
const STORAGE_KEY = "reliability-gantt-source-url";

const sourceInput = document.querySelector("[data-source-url]");
const saveSourceButton = document.querySelector("[data-save-source]");
const refreshButton = document.querySelector("[data-refresh]");
const refreshIntervalSelect = document.querySelector("[data-refresh-interval]");
const statusText = document.querySelector("[data-status]");
const resolvedSourceText = document.querySelector("[data-source-resolved]");

const totalTasksEl = document.querySelector("[data-total-tasks]");
const windowStartEl = document.querySelector("[data-window-start]");
const windowEndEl = document.querySelector("[data-window-end]");
const lastRefreshEl = document.querySelector("[data-last-refresh]");

const ganttAxisEl = document.querySelector("[data-gantt-axis]");
const ganttBodyEl = document.querySelector("[data-gantt-body]");

let autoRefreshId = null;

sourceInput.value = localStorage.getItem(STORAGE_KEY) || DEFAULT_SOURCE_URL;
saveSourceButton.addEventListener("click", handleSaveSource);
refreshButton.addEventListener("click", loadData);
refreshIntervalSelect.addEventListener("change", configureAutoRefresh);

configureAutoRefresh();
loadData();

function handleSaveSource() {
  const raw = sourceInput.value.trim();
  if (!raw) {
    setStatus("Please provide a Google Sheet URL.", "error");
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
  const sheetRef = parseGoogleSheetRef(rawUrl);
  const csvUrl = toGoogleCsvUrl(rawUrl);
  const gvizJsonpUrl = sheetRef ? toGoogleGvizJsonpUrl(sheetRef) : null;
  const proxyUrl = `/api/sheet?url=${encodeURIComponent(rawUrl)}`;

  resolvedSourceText.textContent = rawUrl ? `Resolved: ${proxyUrl}` : "";

  if (!csvUrl && !gvizJsonpUrl) {
    setStatus("Could not build CSV URL. Paste a valid Google Sheet link.", "error");
    return;
  }

  setStatus("Loading sheet...", "");

  try {
    let parsed;
    let proxyError = null;
    let gvizError = null;
    let proxyHadResponseError = false;

    try {
      const proxyResponse = await fetch(proxyUrl, { cache: "no-store" });
      if (!proxyResponse.ok) {
        proxyHadResponseError = true;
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

    // If proxy returned a concrete upstream error, surface that directly.
    if (!parsed && proxyHadResponseError && proxyError) {
      throw proxyError;
    }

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
        throw new Error(parts.join("; "));
      }
    }

    if (!parsed || parsed.length < 2) {
      throw new Error("No data rows found.");
    }

    const headers = parsed[0].map((value, index) =>
      value && value.trim() ? value.trim() : `Column ${index + 1}`,
    );
    const rows = parsed.slice(1).map((values, rowIndex) => {
      const row = { _index: rowIndex };
      headers.forEach((header, i) => {
        row[header] = (values[i] ?? "").trim();
      });
      return row;
    });

    const map = detectColumns(headers);
    const tasks = toTasks(rows, map);
    render(tasks, map);

    const timestamp = new Date();
    lastRefreshEl.textContent = formatDateTime(timestamp);
    setStatus(`Loaded ${tasks.length} scheduled tests from ${rows.length} rows.`, "success");
  } catch (error) {
    render([], null);
    setStatus(
      `Failed to load data: ${error.message}. Make sure sharing is set to 'Anyone with the link can view'.`,
      "error",
    );
  }
}

function render(tasks, map) {
  totalTasksEl.textContent = String(tasks.length);

  if (!tasks.length) {
    windowStartEl.textContent = "-";
    windowEndEl.textContent = "-";
    renderAxis(null, []);
    ganttBodyEl.innerHTML = '<p class="empty">No valid schedule rows found. Expected test/start/end columns.</p>';
    return;
  }

  const minStart = new Date(Math.min(...tasks.map((task) => task.start.getTime())));
  const maxEnd = new Date(Math.max(...tasks.map((task) => task.end.getTime())));

  windowStartEl.textContent = formatDate(minStart);
  windowEndEl.textContent = formatDate(maxEnd);

  const timeline = buildTimeline(minStart, maxEnd);
  renderAxis(timeline, map ? [map.testColumn, map.startColumn, map.endColumn] : []);

  const rowsHtml = tasks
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

  ganttBodyEl.innerHTML = rowsHtml;
}

function renderAxis(timeline, headers) {
  const nameHeader = headers?.[0] || "Test";
  const startHeader = headers?.[1] || "Start";
  const endHeader = headers?.[2] || "End";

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

function toTasks(rows, map) {
  if (!map.testColumn || !map.startColumn || !map.endColumn) {
    return [];
  }

  const tasks = [];

  for (const row of rows) {
    const name = String(row[map.testColumn] || "").trim();
    if (!name) {
      continue;
    }

    const start = parseDateValue(row[map.startColumn]);
    const end = parseDateValue(row[map.endColumn]);

    if (!start || !end) {
      continue;
    }

    const normalizedStart = startOfDay(start);
    const normalizedEnd = endOfDay(end);
    const orderedStart = normalizedStart.getTime() <= normalizedEnd.getTime() ? normalizedStart : normalizedEnd;
    const orderedEnd = normalizedStart.getTime() <= normalizedEnd.getTime() ? normalizedEnd : normalizedStart;

    tasks.push({
      name,
      start: orderedStart,
      end: orderedEnd,
    });
  }

  return tasks.sort((a, b) => a.start.getTime() - b.start.getTime() || a.name.localeCompare(b.name));
}

function detectColumns(headers) {
  return {
    testColumn: findColumn(headers, [
      "test",
      "test name",
      "test item",
      "test case",
      "reliability test",
      "activity",
      "task",
    ]),
    startColumn: findColumn(headers, [
      "start",
      "start date",
      "planned start",
      "begin",
      "kickoff",
      "start time",
    ]),
    endColumn: findColumn(headers, [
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

function formatDateTime(date) {
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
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

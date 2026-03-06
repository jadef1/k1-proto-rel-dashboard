# Reliability Dashboard

Lightweight web dashboard for reliability test tracking with:
- Results view (filters, sorting, KPIs, records)
- Live Gantt view
- Calendar schedule (start/end markers)

## Run Locally

```bash
cd /Users/jadef_1/Documents/Playground
python3 server.py
```

Open: `http://127.0.0.1:4173`

## Data Source Modes

The dashboard accepts either a Google Sheet URL or a CSV URL in the **Data Source** input.

### 1) Public Google Sheet (quickest)
Set sheet/tab sharing to `Anyone with the link` + `Viewer`.

### 2) Private Google Sheet (recommended)
Use service-account auth in the proxy server.

Local run example:

```bash
export GOOGLE_SERVICE_ACCOUNT_FILE="/absolute/path/to/service-account.json"
python3 server.py
```

Or inline JSON:

```bash
export GOOGLE_SERVICE_ACCOUNT_JSON='{"type":"service_account", ... }'
python3 server.py
```

Also share the sheet with the service account email (`...iam.gserviceaccount.com`) as `Viewer`.

### 3) Local CSV fallback
Use: `/data/proto-waterfall.csv`

## Blockcell Deployment

Use a Python web service deployment (not static-only).

1. Repo root: `/Users/jadef_1/Documents/Playground`
2. Start command:

```bash
python3 server.py
```

3. Environment variables:
- `HOST=0.0.0.0`
- `PORT` (provided by Blockcell, or set one)
- `GOOGLE_SERVICE_ACCOUNT_JSON` (recommended for private sheets)

4. In Google Sheets, share the sheet with the service account email as `Viewer`.
5. Open deployed app URL, set/paste the sheet URL in **Data Source**, click **Save URL**, then **Refresh**.

## Manual Verification Checklist

1. Data loads without red error text.
2. Results tab filters/search/sort work.
3. Gantt tab shows timeline bars.
4. Calendar schedule shows `S` (start) and `E` (end).
5. Refresh and auto-refresh update data.

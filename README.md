# panoptica web

Interactive playground and tutorial companion for the [panoptica](https://github.com/BrainLesion/panoptica) paper.
Draw a prediction and a reference mask in the browser and see how panoptica evaluates them, computed server-side by the actual `panoptica` package.

## Repository layout

| Path        | What                                                                  |
| ----------- | --------------------------------------------------------------------- |
| `frontend/` | Static client: React + TypeScript + Vite, Tailwind CSS, react-konva   |
| `server/`   | Small Bottle API (Python, managed with uv) that wraps `panoptica`     |

## Development

Prerequisites: Node.js with npm, and [uv](https://docs.astral.sh/uv/) (the server's Python version is pinned in `server/.python-version`).

Run both processes in separate terminals:

```sh
# API on http://127.0.0.1:8000 (Bottle dev server, auto-reload)
cd server
uv sync
uv run panoptica-server
```

```sh
# Frontend dev server; proxies /api to 127.0.0.1:8000 (see frontend/vite.config.ts)
cd frontend
npm ci
npm run dev
```

Checks:

```sh
cd frontend && npm run lint     # oxlint
cd frontend && npm run build    # tsc -b type check + production build into frontend/dist
cd server && uv run ruff check
```

## API

| Method | Path            | Description                                                                                                  |
| ------ | --------------- | ------------------------------------------------------------------------------------------------------------ |
| GET    | `/api/health`   | `{"status": "ok"}`                                                                                           |
| GET    | `/api/metrics`  | `{"metrics": [{"name", "long_name", "increasing"}, ...]}`: the selectable panoptica `Metric`s (see below)    |
| POST   | `/api/evaluate` | Multipart form, fields below. Returns the metrics                                                           |

Fields of `/api/evaluate`:

| Field                                     | Required                     | Meaning                                                                         |
| ----------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------- |
| `prediction`, `reference`                 | yes                          | PNG files of equal size                                                         |
| `matching_metric`, `matching_threshold`   | yes                          | `NaiveThresholdMatching` metric (a `Metric` name, e.g. `IOU`) and threshold     |
| `decision_metric`                         | no                           | Re-checks every matched pair after matching. Omit for no decision step          |
| `decision_threshold`                      | if `decision_metric` is set  | Threshold for `decision_metric`                                                 |

Only metrics that panoptica's default `EdgeCaseHandler` covers are selectable. For the others (CEDI, HD, HD95 and NSD in panoptica 2.1.7), panoptica raises `NotImplementedError` as soon as there are zero true positives.

A pair passes a threshold when the score is ≥ it for metrics where higher is better, and ≤ it otherwise (`increasing` in `/api/metrics`).

Every non-transparent pixel (alpha channel) counts as foreground. The binary masks are split into instances via connected components, then matched and checked as configured (`server/src/panoptica_server/evaluation.py`). The instance metrics are panoptica's default (DSC, IoU, ASSD, RVD) plus the chosen matching and decision metrics.
The response is panoptica's result dictionary, with non-finite values (NaN/inf) returned as `null`. Errors are always JSON, `{"error": "..."}`, with status 400 for invalid input and 500 for evaluation failures.

## Deployment

Caddy serves the frontend as static files and proxies `/api/*` to the API on `127.0.0.1:8000`. In production the API runs in a Docker container (`server/Dockerfile`) under gunicorn with two workers; `panoptica-server` (Bottle's development server with `debug=True` and `reloader=True`) is for development only.

### panoptica.koflerlab.org (manual)

1. Build the frontend: `cd frontend && npm ci && npm run build`, then copy `frontend/dist/` to `/srv/frontend` on the host.
2. Run the API so it listens on `127.0.0.1:8000`, e.g. `docker build -t panoptica-server server && docker run -d --restart unless-stopped -p 127.0.0.1:8000:8000 panoptica-server`.

Caddyfile:
```
panoptica.koflerlab.org {
    handle /api/* {
        reverse_proxy 127.0.0.1:8000 # Locally exposed server socket
    }

    handle {
        root * /srv/frontend
        try_files {path} /index.html
        file_server
    }
}
```

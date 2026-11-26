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

| Method | Path            | Description                                                                                   |
| ------ | --------------- | --------------------------------------------------------------------------------------------- |
| GET    | `/api/health`   | `{"status": "ok"}`                                                                            |
| POST   | `/api/evaluate` | Multipart form with PNG files `prediction` and `reference` of equal size. Returns the metrics |

For `/api/evaluate`, every non-transparent pixel (alpha channel) counts as foreground. The binary masks are split into instances via connected components and matched by IoU ≥ 0.5 (`server/src/panoptica_server/evaluation.py`).
The response is panoptica's result dictionary, with non-finite values (NaN/inf) returned as `null`. Errors are always JSON, `{"error": "..."}`, with status 400 for invalid input and 500 for evaluation failures.

## Deployment

1. Build the frontend: `cd frontend && npm ci && npm run build`, then copy `frontend/dist/` to `/srv/frontend` on the host.
2. Run the API so it listens on `127.0.0.1:8000`. Caddy proxies `/api/*` to it.

How the API process runs in production is not decided yet. `panoptica-server` starts Bottle's built-in development server with `debug=True` and `reloader=True`, which is not meant for production.

## Server configuration
### caddyfile:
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

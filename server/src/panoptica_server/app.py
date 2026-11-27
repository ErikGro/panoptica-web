import json

from bottle import BaseRequest, Bottle, HTTPError, response

from panoptica_server.evaluation import evaluate_panoptica, list_metrics

# Bottle uses this as both the per-part spill-to-disk threshold and the cap on all in-memory parts
# together, so at its 100 KB default two moderately sized mask PNGs fail with "Memory limit reached".
# The largest canvas is 900x600 RGBA (~2.2 MB raw), so two masks fit comfortably.
MAX_IN_MEMORY_BODY_BYTES = 8 * 1024 * 1024


class JsonErrorBottle(Bottle):
    """Answers HTTP errors raised by Bottle itself (bad multipart, 404, 405, ...) with JSON."""

    def default_error_handler(self, res: HTTPError) -> str:
        response.content_type = "application/json"
        return json.dumps({"error": res.body})


def health() -> dict[str, str]:
    return {"status": "ok"}

def create_app() -> Bottle:
    BaseRequest.MEMFILE_MAX = MAX_IN_MEMORY_BODY_BYTES
    app = JsonErrorBottle()
    app.route("/api/health", "GET", health)
    app.route("/api/metrics", "GET", list_metrics)
    app.route("/api/evaluate", "POST", evaluate_panoptica)

    return app

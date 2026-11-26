from bottle import Bottle
from panoptica_server.evaluation import evaluate_panoptica, list_metrics

def health() -> dict[str, str]:
    return {"status": "ok"}

def create_app() -> Bottle:
    app = Bottle()
    app.route("/api/health", "GET", health)
    app.route("/api/metrics", "GET", list_metrics)
    app.route("/api/evaluate", "POST", evaluate_panoptica)

    return app
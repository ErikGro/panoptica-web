import math

import numpy as np
from bottle import request, response
from PIL import Image

from panoptica import (
    ConnectedComponentsInstanceApproximator,
    InputType,
    MaxBipartiteMatching,
    Panoptica_Evaluator,
)
from panoptica.metrics import Metric
from panoptica.utils.edge_case_handling import EdgeCaseHandler

try:  # keep the server non-interactive; harmless if the API differs
    from panoptica import disable_citation_reminder

    disable_citation_reminder()
except Exception:  # noqa: BLE001
    pass

# Panoptica_Evaluator's own default; the chosen matching/decision metrics are added on top.
DEFAULT_INSTANCE_METRICS = [Metric.DSC, Metric.IOU, Metric.ASSD, Metric.RVD]


# panoptica raises NotImplementedError at zero TP for metrics its default EdgeCaseHandler doesn't cover.
SUPPORTED_METRICS = [metric for metric in Metric if metric in EdgeCaseHandler().listmetric_zeroTP_handling]


class InvalidRequest(ValueError):
    pass


def _build_evaluator(
    matching_metric: Metric,
    matching_threshold: float,
    decision_metric: Metric | None,
    decision_threshold: float | None,
) -> Panoptica_Evaluator:
    """Binary masks -> instances via connected components, then threshold matching.

    panoptica requires the decision metric to be among instance_metrics.
    """
    chosen = [matching_metric] if decision_metric is None else [matching_metric, decision_metric]
    instance_metrics = list(dict.fromkeys([*DEFAULT_INSTANCE_METRICS, *chosen]))
    return Panoptica_Evaluator(
        expected_input=InputType.SEMANTIC,
        instance_approximator=ConnectedComponentsInstanceApproximator(),
        instance_matcher=MaxBipartiteMatching(
            matching_metric=matching_metric,
            matching_threshold=matching_threshold,
            strict_threshold=True
        ),
        instance_metrics=instance_metrics,
        decision_metric=decision_metric,
        decision_threshold=decision_threshold,
    )


def _required_field(name: str) -> str:
    value = request.forms.get(name)
    if not value:
        raise InvalidRequest(f"missing form field '{name}'")
    return value


def _parse_metric(name: str) -> Metric:
    supported_names = [metric.name for metric in SUPPORTED_METRICS]
    if name not in supported_names:
        raise InvalidRequest(f"unsupported metric '{name}', expected one of {supported_names}")
    return Metric[name]


def _parse_threshold(field: str, text: str) -> float:
    try:
        value = float(text)
    except ValueError:
        raise InvalidRequest(f"'{field}' must be a number, got '{text}'") from None
    if not math.isfinite(value):
        raise InvalidRequest(f"'{field}' must be finite, got '{text}'")
    return value


def _evaluator_from_form() -> Panoptica_Evaluator:
    matching_metric = _parse_metric(_required_field("matching_metric"))
    matching_threshold = _parse_threshold("matching_threshold", _required_field("matching_threshold"))
    decision_metric_name = request.forms.get("decision_metric")
    if not decision_metric_name:
        return _build_evaluator(matching_metric, matching_threshold, None, None)
    decision_metric = _parse_metric(decision_metric_name)
    decision_threshold = _parse_threshold("decision_threshold", _required_field("decision_threshold"))
    return _build_evaluator(matching_metric, matching_threshold, decision_metric, decision_threshold)


def list_metrics():
    return {
        "metrics": [
            {"name": metric.name, "long_name": metric.value.long_name, "increasing": metric.increasing}
            for metric in SUPPORTED_METRICS
        ]
    }


def _to_binary_mask(upload) -> np.ndarray:
    """Decode an uploaded RGBA PNG into a 2-D binary (0/1) uint8 array.

    Foreground = any drawn (non-transparent) pixel. Using the alpha channel is
    robust to stroke color and to the layer's display opacity; a luminance
    threshold would drop dark strokes (e.g. red ~119/255).
    """
    img = Image.open(upload.file).convert("RGBA")
    alpha = np.asarray(img)[..., 3]
    return (alpha > 10).astype(np.uint8)


def _json_safe(value):
    """Recursively make a to_dict() result JSON-serializable.

    numpy scalars -> python numbers; NaN/inf -> None (Bottle would otherwise
    emit NaN/Infinity tokens that break strict JSON.parse on the frontend).
    """
    if isinstance(value, dict):
        return {k: _json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(v) for v in value]
    if isinstance(value, np.generic):
        value = value.item()
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    return value


def evaluate_panoptica():
    if "prediction" not in request.files or "reference" not in request.files:
        response.status = 400
        return {"error": "expected multipart fields 'prediction' and 'reference'"}

    try:
        evaluator = _evaluator_from_form()
    except InvalidRequest as exc:
        response.status = 400
        return {"error": str(exc)}

    try:
        pred = _to_binary_mask(request.files["prediction"])
        ref = _to_binary_mask(request.files["reference"])

        if pred.shape != ref.shape:
            response.status = 400
            return {"error": f"shape mismatch: prediction {pred.shape} vs reference {ref.shape}"}

        result = evaluator.evaluate(pred, ref)["ungrouped"]
        return _json_safe(result.to_dict())
    except Exception as exc:  # noqa: BLE001 — always answer /api with JSON, never an HTML 500
        response.status = 500
        return {"error": f"{type(exc).__name__}: {exc}"}

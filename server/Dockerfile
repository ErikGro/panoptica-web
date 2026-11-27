FROM python:3.11.18-slim-trixie
COPY --from=ghcr.io/astral-sh/uv:0.12.9 /uv /bin/uv

ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /app

# The project itself is not installed: building it needs ../README.md (pyproject's `readme`),
# which is outside this build context. The code is imported from /app/src instead.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY src ./src

ENV PATH="/app/.venv/bin:$PATH" PYTHONPATH=/app/src
RUN useradd --system --create-home panoptica
USER panoptica
EXPOSE 8000
CMD ["gunicorn", "--bind", "0.0.0.0:8000", "--workers", "2", "--access-logfile", "-", "panoptica_server.app:create_app()"]

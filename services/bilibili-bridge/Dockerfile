FROM python:3.13-slim

WORKDIR /app

COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /bin/

COPY pyproject.toml uv.lock README.md ./
COPY src/ src/

RUN uv sync --no-dev --frozen

ENV PORT=8091
ENV BILI_DATA_DIR=/data

EXPOSE 8091

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD uv run python -c "from urllib.request import urlopen; urlopen('http://127.0.0.1:8091/health')" || exit 1

CMD ["uv", "run", "bilibili-bridge"]

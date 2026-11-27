FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOST=0.0.0.0 \
    PORT=8787 \
    EDGE_NODE_ID=docker-edge-01 \
    EDGE_REGION=self-hosted

WORKDIR /app

RUN groupadd --system edge && useradd --system --gid edge edge

COPY shared ./shared
COPY server ./server
COPY web ./web

USER edge

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8787/api/health', timeout=3)"

CMD ["python3", "-m", "server.edge_server"]

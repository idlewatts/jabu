FROM python:3.13-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 JABU_DATA=/data
WORKDIR /app
RUN useradd --uid 1000 --create-home app
COPY pyproject.toml README.md ./
COPY jabu ./jabu
RUN pip install . && mkdir -p /data && chown app:app /data
USER app
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/healthz')"
CMD ["jabu"]

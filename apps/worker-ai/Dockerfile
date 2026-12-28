# Собирать из корня: docker build -f apps/worker-ai/Dockerfile .
FROM python:3.13-slim-trixie
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/* && useradd --create-home worker && install -d -o worker /models
WORKDIR /app
COPY apps/worker-ai/requirements.txt apps/worker-ai/requirements-model.txt ./
# torch без видеокарты: с ней образ больше на несколько гигабайт, а на сервере её нет.
RUN pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cpu -r requirements.txt "torch==2.16.0+cpu" -r requirements-model.txt \
 && pip install --no-cache-dir --no-deps https://github.com/salute-developers/GigaAM/archive/323ca6982c2238f9a7dd728e769dce09e1bcb908.tar.gz
COPY apps/worker-ai/worker_ai ./worker_ai
COPY apps/web/models/faces.onnx ./faces.onnx
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 AI_MODELS=/models AI_FACES=/app/faces.onnx
USER worker
# Веса, 1.6 ГБ, скачиваются при первом запуске и остаются в томе.
VOLUME /models
CMD ["python", "-m", "worker_ai"]

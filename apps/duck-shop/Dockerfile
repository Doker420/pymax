FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY duck_shop ./duck_shop

RUN useradd -m -u 10001 duck && mkdir -p /app/data && chown -R duck /app/data
USER duck

CMD ["python", "-m", "duck_shop.bot"]

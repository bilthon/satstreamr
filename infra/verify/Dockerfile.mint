FROM python:3.12-slim-bookworm

WORKDIR /opt/mint
COPY requirements-mint.lock.txt .
RUN pip install --no-cache-dir -r requirements-mint.lock.txt

EXPOSE 3338
CMD ["mint"]

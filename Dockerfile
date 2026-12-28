FROM node:22-slim

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-pip ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# VNY TOOLS bot (Node)
COPY package.json package-lock.json bot.js vny-logo-transparent.png ./
COPY src ./src
COPY web ./web
RUN npm ci --omit=dev

# VNY HUB bot (Python)
COPY hub ./hub
RUN python3 -m pip install --break-system-packages --no-cache-dir -r hub/requirements.txt

# Remnant backend (Node)
COPY remnant ./remnant
RUN cd remnant && npm ci --omit=dev

# Combined entrypoint + reverse proxy
COPY allinone ./allinone

ENV NODE_ENV=production
ENV PYTHONUNBUFFERED=1
EXPOSE 10000

CMD ["python3", "allinone/supervisor.py"]

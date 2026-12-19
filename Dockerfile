FROM node:20-bookworm-slim AS builder

# Install build essentials in case any transitive dependency needs native compilation
RUN apt-get update && \
    apt-get install -y --no-install-recommends python3 make g++ ca-certificates && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

FROM node:20-bookworm-slim

WORKDIR /app

COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json server.js bot-worker.js ./
COPY --chown=node:node public/ ./public/

RUN mkdir -p /data && \
    chown -R node:node /app /data && \
    chmod 700 /data

ENV NODE_ENV=production \
    DATA_DIR=/data

USER node

CMD ["node", "server.js"]

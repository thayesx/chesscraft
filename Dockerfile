# Chesscraft needs a real Stockfish binary, which no Node base image ships.
# Debian packages one, so install it and point the server at it explicitly --
# apt puts it in /usr/games, which is not on PATH for non-login shells.
FROM node:22-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends stockfish \
 && rm -rf /var/lib/apt/lists/*

ENV STOCKFISH_PATH=/usr/games/stockfish
ENV NODE_ENV=production

WORKDIR /app

# Install deps first so the layer caches across code changes.
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

COPY shared ./shared
COPY server ./server
COPY public ./public

# Railway injects PORT; this is only the documented default.
EXPOSE 3000
CMD ["node", "server/index.js"]

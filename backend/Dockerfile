# Railway builds the game server from this file (set the service's Root Directory to "backend").
# Node 22 is pinned because the server uses Node's built-in SQLite, which needs 22.13 or newer.
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]

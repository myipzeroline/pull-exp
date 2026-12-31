# lt-api — lottery results API (API + Telegram reader in one container by default; set ROLE=api|worker to split)
# The Telegram session (npm run tg:login) and the OCR language data live in /app/data: mount a volume there.
FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY migrations ./migrations
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 5111
# /v1/health answers 503 when the database is unreachable (not available when ROLE=worker)
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-5111}/v1/health" >/dev/null || exit 1
CMD ["node", "src/main.js"]

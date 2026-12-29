# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json ./shared/
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY shared ./shared
COPY backend ./backend
RUN npm run build -w @kairo/shared && npm run build -w @kairo/backend

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY shared/package.json ./shared/
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
RUN npm ci --omit=dev --workspace=@kairo/shared --workspace=@kairo/backend --no-audit --no-fund

COPY --from=build /app/shared/dist ./shared/dist
COPY --from=build /app/backend/dist ./backend/dist

RUN useradd --system --uid 1001 --create-home kairo && chown -R kairo:kairo /app
USER kairo

EXPOSE 4000
CMD ["node", "backend/dist/server.js"]

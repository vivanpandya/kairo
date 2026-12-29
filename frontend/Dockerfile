# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json ./shared/
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
RUN npm ci --no-audit --no-fund

FROM deps AS build
ARG BACKEND_ORIGIN=http://localhost:4000
ARG NEXT_PUBLIC_SOCKET_ORIGIN=http://localhost:4000
ENV BACKEND_ORIGIN=${BACKEND_ORIGIN}
ENV NEXT_PUBLIC_SOCKET_ORIGIN=${NEXT_PUBLIC_SOCKET_ORIGIN}
ENV NEXT_TELEMETRY_DISABLED=1

COPY shared ./shared
COPY frontend ./frontend
RUN npm run build -w @kairo/shared && npm run build -w @kairo/frontend

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

COPY --from=build /app/frontend/.next/standalone ./
COPY --from=build /app/frontend/.next/static ./frontend/.next/static
COPY --from=build /app/frontend/public ./frontend/public

RUN useradd --system --uid 1001 --create-home kairo && chown -R kairo:kairo /app
USER kairo

EXPOSE 3000
CMD ["node", "frontend/server.js"]

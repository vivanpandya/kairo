# Kairo Architecture Decisions

A concise record of key choices to explain and defend in an internship review.

## 1. One Express backend instead of microservices

The brief listed Express, Spring Boot, and Flask as alternatives. Using a single TypeScript Express application with Socket.IO, MongoDB, and Redis keeps the message path easy to trace from browser to database and back, avoids duplicating auth or validation across services, and fits cleanly inside one Render web service.

## 2. One Turn document per user prompt and assistant reply

Each `Turn` stores both `userText` and `assistantText` alongside its lifecycle state (`generating`, `completed`, `cancelled`, `failed`, `blocked`, `interrupted`), timing metrics, and optional rating. This keeps `Conversation` documents small, enforces "one active turn per conversation" with a single partial unique index, and lets one atomic `findOneAndUpdate` settle cancellation versus completion.

## 3. MongoDB owns history; Redis handles ephemeral coordination

Chat transcripts, accounts, sessions, and ratings live in MongoDB so restarting Redis never loses user history. Redis handles atomic rate-limit counters, 30-second single-use Socket.IO tickets, and a 30-second cache for admin analytics aggregates.

## 4. Relative `/api/v1` proxy + direct Socket.IO with single-use tickets

Browser REST calls go to same-origin `/api/v1/...`, rewritten server-side by Next.js to `BACKEND_ORIGIN` so host-only `HttpOnly` `SameSite=Lax` cookies work seamlessly without third-party cookie issues. WebSockets connect directly to the backend origin using a single-use Redis-backed ticket issued over an authenticated POST request, avoiding cross-site cookie reliance on upgrades.

## 5. Official `@google/genai` Interactions streaming with `store: false`

The backend wraps `@google/genai` behind a small `AiProvider` interface so production uses Gemini (`stream: true`, `store: false`), local development can use a clearly labeled deterministic `demo` provider, and automated tests inject a controllable `test` provider. Context is built from the last 10 completed turns in MongoDB, capped at 24,000 Unicode code points.

## 6. Local Argon2id + MongoDB-backed JWT sessions

Passwords are hashed with Argon2id (15–128 code points for new accounts, spaces preserved, existing login lengths supported). Sessions are stored in MongoDB with a TTL index and referenced by a bounded 12-hour JWT inside a host-only `HttpOnly` cookie, allowing immediate server-side revocation on logout and per-request validity checks without refresh-token complexity.

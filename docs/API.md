# Kairo HTTP & Socket.IO API Contract

Base path: `/api/v1`. All responses include `X-Request-Id`. Authenticated endpoints return `Cache-Control: no-store, private`.

## Security Headers for Unsafe Methods

All `POST`, `PUT`, `PATCH`, and `DELETE` requests (including `login` and `logout`) require:

- `Origin`: exact allowed browser origin (e.g. `http://localhost:3000`)
- `X-Kairo-Client: web`
- `Content-Type: application/json` whenever a request body is present

## Envelope Shapes

Success:

```json
{ "data": { ... } }
```

Error:

```json
{
  "error": {
    "code": "RATE_LIMITED",
    "message": "Kairo has reached its current limit. Try again in 24 seconds.",
    "traceId": "78f3a7c8-12a8-4698-aae6-4e28a336f69c",
    "retryAfterSeconds": 24
  }
}
```

## HTTP Endpoints

| Method & Path                                 | Purpose                                                        | Status Codes                                           |
| --------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------ |
| `GET /health/live`                            | Process liveness                                               | `200`                                                  |
| `GET /health/ready`                           | Bounded MongoDB + Redis readiness ping                         | `200`, `503`                                           |
| `POST /auth/register`                         | Create user, session, HttpOnly cookie                          | `201`, `409`, `422`, `429`                             |
| `POST /auth/login`                            | Verify Argon2id password, create session cookie                | `200`, `401`, `422`, `429`                             |
| `GET /auth/me`                                | Return current profile, role, prefs, AI mode                   | `200`, `401`                                           |
| `POST /auth/logout`                           | Revoke session & clear cookie (idempotent)                     | `204`                                                  |
| `POST /auth/socket-ticket`                    | Issue 30s single-use WebSocket ticket                          | `200`, `401`, `503`                                    |
| `PATCH /me/preferences`                       | Update `theme`, `assistantName`, `defaultMode`, `reduceMotion` | `200`, `401`, `422`                                    |
| `POST /conversations`                         | Idempotent create by `clientCreateId`                          | `201`, `200`, `401`, `422`                             |
| `GET /conversations?cursor=&limit=&q=`        | List owned non-deleted active conversations                    | `200`, `400`, `401`                                    |
| `GET /conversations/:id`                      | Get one owned conversation                                     | `200`, `401`, `404`                                    |
| `PATCH /conversations/:id`                    | Rename owned conversation                                      | `200`, `401`, `404`, `422`                             |
| `DELETE /conversations/:id`                   | Soft-delete, abort active turn, delete turns                   | `204`, `401`, `404`                                    |
| `GET /conversations/:id/turns?before=&limit=` | Chronological turn history page                                | `200`, `400`, `401`, `404`                             |
| `POST /conversations/:id/turns`               | REST send (`requestId`, `text`, optional `retryOf`)            | `202`, `200`, `401`, `404`, `409`, `422`, `429`, `503` |
| `GET /conversations/:id/turns/:turnId`        | Fetch turn state for polling/reconciliation                    | `200`, `401`, `404`                                    |
| `POST /conversations/:id/turns/:turnId/stop`  | Cancel active generation or return terminal turn               | `200`, `401`, `404`                                    |
| `PUT /conversations/:id/turns/:turnId/rating` | Set `up`, `down`, or `null` on completed turn                  | `200`, `401`, `404`, `409`, `422`                      |
| `GET /admin/analytics?days=7\|30`             | Admin-only UTC aggregate stats (30s Redis cache)               | `200`, `401`, `403`, `422`                             |

## Socket.IO Contract

Connect directly to `NEXT_PUBLIC_SOCKET_ORIGIN` passing `{ auth: { ticket } }` obtained from `POST /api/v1/auth/socket-ticket`.

- Client → server: `chat:send`, `chat:stop` (both use acknowledgement callbacks returning `{ ok: true, data }` or `{ ok: false, error }`).
- Server → user room (`user:<id>`): `turn:started`, `turn:delta` (monotonic `seq`), `turn:finished`, `conversation:changed`.

A runnable Postman collection is available at [kairo.postman_collection.json](kairo.postman_collection.json).

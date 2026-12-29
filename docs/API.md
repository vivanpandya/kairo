# Kairo HTTP & Socket.IO API Contract

Base path: `/api/v1`. All responses include server-generated `X-Request-Id`. Authenticated endpoints return `Cache-Control: no-store, private`.

## Security Headers for Unsafe Methods

All `POST`, `PUT`, `PATCH`, and `DELETE` requests (including `login` and `logout`) require:

- `Origin`: exact allowed browser origin (e.g. `http://localhost:3000`)
- `X-Kairo-Client: web`
- `Content-Type: application/json` whenever a request body is present (exact media type; optional charset allowed)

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

| Method & Path                                 | Purpose                                                                                               | Status Codes                                           |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `GET /health/live`                            | Process liveness                                                                                      | `200`                                                  |
| `GET /health/ready`                           | Bounded MongoDB + Redis readiness ping (reduced payload in production)                                | `200`, `503`                                           |
| `GET /auth/config`                            | Public non-secret auth flow (`local-demo` or `verified`)                                              | `200`                                                  |
| `POST /auth/register`                         | `local-demo`: create account + session cookie (`201`). `verified`: neutral email confirmation (`202`) | `201`, `202`, `409`, `422`, `429`                      |
| `POST /auth/resend-verification`              | Neutral resend of email verification link (`#token=` fragment)                                        | `202`, `422`, `429`                                    |
| `POST /auth/verify-email`                     | Consume verification token atomically and set initial passphrase                                      | `204`, `400`, `422`, `429`                             |
| `POST /auth/forgot-password`                  | Neutral password reset request (`#token=` fragment)                                                   | `202`, `422`, `429`                                    |
| `POST /auth/reset-password`                   | Consume reset token atomically, bump `credentialVersion`, revoke all sessions, preserve MFA           | `204`, `400`, `422`, `429`                             |
| `POST /auth/login`                            | Verify Argon2id password; returns session cookie (`200`) or WebAuthn MFA challenge (`202`)            | `200`, `202`, `401`, `422`, `429`                      |
| `POST /auth/passkey/verify`                   | Verify WebAuthn authentication assertion and issue MFA-verified session cookie                        | `200`, `401`, `422`, `429`                             |
| `POST /auth/recovery-code`                    | Redeem one single-use recovery code into a restricted recovery session                                | `200`, `401`, `422`, `429`                             |
| `GET /auth/me`                                | Return profile, role, prefs, AI mode, `authFlow`, idle/absolute expiry, MFA flags (no idle extend)    | `200`, `401`                                           |
| `POST /auth/logout`                           | Revoke current session & clear cookie (idempotent; `503` if revocation write fails)                   | `204`, `503`                                           |
| `POST /auth/logout-all`                       | Revoke all active sessions for caller and disconnect their sockets                                    | `204`, `401`, `403`, `503`                             |
| `POST /auth/socket-ticket`                    | Issue 30s single-use WebSocket ticket (30/min per user)                                               | `200`, `401`, `429`, `503`                             |
| `POST /me/session/continue`                   | Deliberately extend idle expiry within absolute session lifetime                                      | `200`, `401`                                           |
| `GET /me/sessions`                            | List caller's active sessions with summarized device labels                                           | `200`, `401`                                           |
| `DELETE /me/sessions/:handle`                 | Revoke one owned session by opaque handle                                                             | `204`, `401`, `404`                                    |
| `POST /me/change-password`                    | Change passphrase (requires recent auth & current passphrase); revokes all sessions                   | `204`, `401`, `403`, `422`, `429`                      |
| `GET /me/passkeys`                            | List caller's enrolled passkeys                                                                       | `200`, `401`                                           |
| `POST /me/passkeys/options`                   | Generate WebAuthn registration options (challenge stored in Redis)                                    | `200`, `401`, `422`                                    |
| `POST /me/passkeys/verify`                    | Verify WebAuthn registration response and store passkey                                               | `201`, `400`, `401`, `422`                             |
| `DELETE /me/passkeys/:handle`                 | Remove an owned passkey (enforces factor retention for admins)                                        | `204`, `401`, `403`, `404`                             |
| `POST /me/recovery-codes`                     | Regenerate single-use recovery codes (shown once; MFA required)                                       | `200`, `401`, `403`                                    |
| `PATCH /me/preferences`                       | Update `theme`, `assistantName`, `defaultMode`, `reduceMotion`                                        | `200`, `401`, `422`                                    |
| `POST /conversations`                         | Idempotent create by `clientCreateId`                                                                 | `201`, `200`, `401`, `422`                             |
| `GET /conversations?cursor=&limit=&q=`        | List owned non-deleted active conversations                                                           | `200`, `400`, `401`                                    |
| `GET /conversations/:id`                      | Get one owned conversation                                                                            | `200`, `401`, `404`                                    |
| `PATCH /conversations/:id`                    | Rename owned conversation                                                                             | `200`, `401`, `404`, `422`                             |
| `DELETE /conversations/:id`                   | Soft-delete, abort active turn, delete turns                                                          | `204`, `401`, `404`                                    |
| `GET /conversations/:id/turns?before=&limit=` | Chronological turn history page                                                                       | `200`, `400`, `401`, `404`                             |
| `POST /conversations/:id/turns`               | REST send (`requestId`, `text`, optional `retryOf`)                                                   | `202`, `200`, `401`, `404`, `409`, `422`, `429`, `503` |
| `GET /conversations/:id/turns/:turnId`        | Fetch turn state for polling/reconciliation                                                           | `200`, `401`, `404`                                    |
| `POST /conversations/:id/turns/:turnId/stop`  | Cancel active generation or return terminal turn                                                      | `200`, `401`, `404`                                    |
| `PUT /conversations/:id/turns/:turnId/rating` | Set `up`, `down`, or `null` on completed turn                                                         | `200`, `401`, `404`, `409`, `422`                      |
| `GET /admin/analytics?days=7\|30`             | Admin-only UTC aggregate stats (live role + MFA checked before 30s Redis cache)                       | `200`, `401`, `403`, `422`                             |

## Socket.IO Contract

Connect directly to `NEXT_PUBLIC_SOCKET_ORIGIN` passing `{ auth: { ticket } }` obtained from `POST /api/v1/auth/socket-ticket`. Handshake enforces exact allowed `Origin`, 43-char ticket format, atomic single-use consumption, and active session/idle validity. Passive sockets are rechecked every 60 seconds and disconnected on revocation or password reset.

- Client → server: `chat:send`, `chat:stop` (both enforce payload byte limits and use acknowledgement callbacks returning `{ ok: true, data }` or `{ ok: false, error }`).
- Server → user room (`user:<id>`): `turn:started`, `turn:delta` (monotonic `seq`), `turn:finished`, `conversation:changed`.

A runnable Postman collection is available at [kairo.postman_collection.json](kairo.postman_collection.json).

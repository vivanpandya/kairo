# Kairo Five-Minute Demo & Viva Guide

## Setup Before Presenting

1. Run `npm run infra:up` and `npm run dev` (demo mode requires no Gemini key).
2. Open http://localhost:3000 in a browser.
3. Optional: promote your demo account to admin in another terminal:
   ```powershell
   npm run admin:promote -- your-demo@example.com
   ```

## Walkthrough (5 Minutes)

1. **Register & Auth Cookie (0:30)** — Create a synthetic account (e.g. `Aarav`, `demo-student@example.com`, 15+ character passphrase). Mention passwords use Argon2id and sessions live in MongoDB behind an HttpOnly cookie.
2. **New Chat & Starters (0:30)** — Point out the Kairo folded-ribbon halo mark and **Demo mode · simulated replies** badge. Click _Explain a concept_ to fill the composer without auto-sending.
3. **First Turn & Streaming (0:45)** — Send `"Explain a stack using three books"`. Watch tokens stream live via Socket.IO with the halo glint active.
4. **Multi-Turn Context (0:30)** — Follow up with `"Now show it in TypeScript"`. Highlight the syntax-highlighted code block and Copy button.
5. **Refresh Persistence (0:30)** — Reload the page. History restores from MongoDB with no duplicate turn or regenerated reply.
6. **Controlled Failure Demo (0:45)** — Send `/demo-fail` or `/demo-quota` to show graceful safe error copy, countdown notice, and Retry control.
7. **Stop Mid-Stream (0:30)** — Send a prompt and click **Stop** while streaming; show the `Stopped` badge.
8. **Settings & Theme (0:30)** — Open Settings, switch Dark → Light, rename the assistant, save, and refresh to prove persistence.
9. **Rating & Admin Analytics (0:45)** — Thumbs-up a completed reply, then open `/admin` to show real MongoDB aggregates, UTC bar chart, accessible table, and 30s Redis cache note.

## Short Viva Answers

- **How do you stop duplicate messages on double-click?** Each send generates a client UUID `requestId`. MongoDB enforces a unique `(userId, requestId)` index, and a second partial unique index allows at most one `generating` turn per conversation.
- **Why use both REST and Socket.IO?** REST handles cookies, CSRF-safe mutations, history, and fallback polling. Socket.IO handles low-latency streaming deltas using a 30s single-use Redis ticket so upgrades never rely on third-party cookies.
- **What happens if Redis goes down?** Chat history in MongoDB stays intact, analytics falls back to MongoDB, and protected rate-limited operations return a recoverable `503` instead of bypassing limits.
- **What happens if the server crashes mid-reply?** On restart and periodically, `maintenanceWorker` finds overdue `generating` turns past their deadline + grace window and marks them `interrupted` without re-billing Gemini.

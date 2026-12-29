# Kairo Architecture

## Message Flow (One Turn End-to-End)

```mermaid
sequenceDiagram
  actor User
  participant Web as Next.js Browser
  participant API as Express + Socket.IO
  participant Redis as Redis
  participant Mongo as MongoDB
  participant Gemini as Gemini API

  User->>Web: Type prompt & press Send
  Web->>API: POST /api/v1/auth/socket-ticket (via rewrite)
  API->>Redis: Store ticket digest (30s TTL)
  Web->>API: WSS connect with single-use ticket
  API->>Redis: Atomically consume ticket (GET+DEL)
  Web->>API: chat:send { conversationId, requestId, text }
  API->>Redis: Reserve RPM, daily cap, concurrency slot
  API->>Mongo: Insert Turn (status="generating", unique requestId & active-turn index)
  API-->>Web: ack + emit turn:started
  API->>Mongo: Fetch last 10 completed Turns
  API->>Gemini: interactions.create({ stream: true, store: false })
  loop Visible text deltas
    Gemini-->>API: step.delta (text)
    API-->>Web: emit turn:delta { seq, delta }
  end
  Gemini-->>API: interaction.completed
  API->>Mongo: Conditional update ({ _id, status: "generating" } -> "completed")
  API-->>Web: emit turn:finished (canonical Turn)
  API->>Redis: Release concurrency reservation
```

## Key Files to Inspect in a Review

- **Entry & wiring**: `backend/src/server.ts`, `backend/src/app.ts`
- **Data schemas & indexes**: `backend/src/models/User.ts`, `Session.ts`, `Conversation.ts`, `Turn.ts`
- **Turn lifecycle & concurrency**: `backend/src/services/chatService.ts` (`acceptChatTurn`, `runGeneration`, `stopGeneration`, `settleTurn`)
- **AI adapter & context window**: `backend/src/services/ai/geminiProvider.ts`, `demoProvider.ts`, `buildContext.ts`
- **Auth & CSRF**: `backend/src/services/authService.ts`, `backend/src/middleware/csrfGuard.ts`, `authenticate.ts`
- **Atomic Redis controls**: `backend/src/services/rateLimitService.ts`
- **Recovery worker**: `backend/src/workers/maintenanceWorker.ts`
- **Realtime frontend**: `frontend/src/features/chat/WorkspaceProvider.tsx`, `ChatWorkspace.tsx`, `chatReducer.ts`

## Why This Architecture?

1. **One Express backend**: Keeps HTTP and Socket.IO in the same process sharing `chatService`, auth, and Zod validation without microservice overhead.
2. **MongoDB owns history**: Every accepted prompt + reply lives in a single `Turn` document. Restarting Redis never loses conversations.
3. **Two unique indexes prevent double work**: `(userId, requestId)` guarantees idempotent retries across REST and Socket.IO; partial unique `(conversationId)` where `status: 'generating'` guarantees at most one active reply per conversation.
4. **Maintenance worker**: Runs in-process on a non-overlapping timer to mark overdue `generating` turns as `interrupted` after a crash, finish soft-deleted turn cleanup, and prune stale empty drafts.
5. **Scaling later**: This version intentionally runs one backend instance. Scaling horizontally would require the Socket.IO Redis adapter for cross-instance broadcasts, distributed cancellation pub/sub, and sticky sessions or WebSocket-only transport.

import type { AppLogger } from '../config/logger.js';
import { ConversationModel } from '../models/Conversation.js';
import { TurnModel } from '../models/Turn.js';

export interface MaintenanceResult {
  recoveredTurns: number;
  cleanedTurns: number;
  prunedEmptyConversations: number;
}

export class MaintenanceWorker {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private stopped = false;

  constructor(
    private readonly options: {
      intervalMs: number;
      graceMs: number;
      emptyConversationTtlMs: number;
      logger: AppLogger;
      batchSize?: number;
    },
  ) {}

  async runOnce(now: Date = new Date()): Promise<MaintenanceResult> {
    if (this.isRunning) {
      return { recoveredTurns: 0, cleanedTurns: 0, prunedEmptyConversations: 0 };
    }
    this.isRunning = true;

    const batchSize = this.options.batchSize ?? 50;
    let recoveredTurns = 0;
    let cleanedTurns = 0;
    let prunedEmptyConversations = 0;

    try {
      // 1. Recover overdue generating turns (never re-invoke Gemini automatically).
      const staleCutoff = new Date(now.getTime() - this.options.graceMs);
      const staleTurns = await TurnModel.find({
        status: 'generating',
        deadlineAt: { $lt: staleCutoff },
      })
        .select('_id startedAt')
        .limit(batchSize)
        .lean()
        .exec();

      for (const turn of staleTurns) {
        const res = await TurnModel.updateOne(
          { _id: turn._id, status: 'generating' },
          {
            $set: {
              status: 'interrupted',
              finishedAt: now,
              durationMs: Math.max(0, now.getTime() - turn.startedAt.getTime()),
              safeErrorCode: 'STREAM_INTERRUPTED',
            },
          },
        ).exec();
        if (res.modifiedCount > 0) {
          recoveredTurns += 1;
        }
      }

      // 2. Finish idempotent deletion cleanup for soft-deleted conversations.
      const deletedConvs = await ConversationModel.find({
        deletedAt: { $ne: null },
      })
        .select('_id')
        .limit(batchSize)
        .lean()
        .exec();

      if (deletedConvs.length > 0) {
        const ids = deletedConvs.map((c) => c._id);
        const deleteRes = await TurnModel.deleteMany({ conversationId: { $in: ids } }).exec();
        cleanedTurns = deleteRes.deletedCount ?? 0;
      }

      // 3. Remove stale empty draft conversations older than TTL.
      const emptyCutoff = new Date(now.getTime() - this.options.emptyConversationTtlMs);
      const pruneRes = await ConversationModel.deleteMany({
        deletedAt: null,
        hasAcceptedTurn: false,
        createdAt: { $lt: emptyCutoff },
      }).exec();
      prunedEmptyConversations = pruneRes.deletedCount ?? 0;

      if (recoveredTurns > 0 || cleanedTurns > 0 || prunedEmptyConversations > 0) {
        this.options.logger.info(
          { recoveredTurns, cleanedTurns, prunedEmptyConversations },
          'Maintenance sweep completed',
        );
      }

      return { recoveredTurns, cleanedTurns, prunedEmptyConversations };
    } finally {
      this.isRunning = false;
    }
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    // Run an initial sweep quickly, then schedule non-overlapping ticks.
    void this.runOnce().catch((err) => {
      this.options.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Initial maintenance sweep failed',
      );
    });

    const scheduleNext = () => {
      if (this.stopped) return;
      this.timer = setTimeout(async () => {
        try {
          await this.runOnce();
        } catch (err) {
          this.options.logger.warn(
            { err: err instanceof Error ? err.message : String(err) },
            'Scheduled maintenance sweep failed',
          );
        } finally {
          scheduleNext();
        }
      }, this.options.intervalMs);
      this.timer.unref();
    };

    scheduleNext();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

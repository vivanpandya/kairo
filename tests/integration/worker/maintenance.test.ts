import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../../../backend/src/config/logger.js';
import { connectMongo, disconnectMongo } from '../../../backend/src/config/mongo.js';
import { ConversationModel } from '../../../backend/src/models/Conversation.js';
import { TurnModel } from '../../../backend/src/models/Turn.js';
import { MaintenanceWorker } from '../../../backend/src/workers/maintenanceWorker.js';

describe('MaintenanceWorker integration', () => {
  const logger = createLogger('silent');

  beforeAll(async () => {
    await connectMongo(process.env.MONGODB_URI!, logger);
    await Promise.all([ConversationModel.createIndexes(), TurnModel.createIndexes()]);
  });

  beforeEach(async () => {
    await Promise.all([TurnModel.deleteMany({}), ConversationModel.deleteMany({})]);
  });

  afterAll(async () => {
    await disconnectMongo(logger);
  });

  it('recovers overdue generating turns, cleans deleted conversation turns, and prunes stale empty drafts', async () => {
    const userId = new mongoose.Types.ObjectId();
    const now = new Date('2026-12-29T12:00:00.000Z');

    const activeConv = await ConversationModel.create({
      userId,
      clientCreateId: crypto.randomUUID(),
      title: 'Stale generating chat',
      mode: 'professional',
      lastActivityAt: now,
      deletedAt: null,
      hasAcceptedTurn: true,
    });
    const staleTurn = await TurnModel.create({
      userId,
      conversationId: activeConv._id,
      requestId: crypto.randomUUID(),
      userText: 'Orphaned prompt',
      assistantText: 'Partial',
      status: 'generating',
      startedAt: new Date(now.getTime() - 120_000),
      deadlineAt: new Date(now.getTime() - 30_000),
      model: 'kairo-test',
    });

    const deletedConv = await ConversationModel.create({
      userId,
      clientCreateId: crypto.randomUUID(),
      title: 'Deleted chat',
      mode: 'casual',
      lastActivityAt: now,
      deletedAt: new Date(now.getTime() - 10_000),
      hasAcceptedTurn: true,
    });
    await TurnModel.create({
      userId,
      conversationId: deletedConv._id,
      requestId: crypto.randomUUID(),
      userText: 'Should be deleted',
      assistantText: 'Gone',
      status: 'completed',
      startedAt: now,
      deadlineAt: now,
      finishedAt: now,
      model: 'kairo-test',
    });

    await ConversationModel.create({
      userId,
      clientCreateId: crypto.randomUUID(),
      title: 'Stale empty draft',
      mode: 'creative',
      lastActivityAt: new Date(now.getTime() - 2 * 86400_000),
      deletedAt: null,
      hasAcceptedTurn: false,
      createdAt: new Date(now.getTime() - 2 * 86400_000),
    });

    const worker = new MaintenanceWorker({
      intervalMs: 60000,
      graceMs: 15000,
      emptyConversationTtlMs: 86400_000,
      logger,
    });

    const res = await worker.runOnce(now);
    expect(res.recoveredTurns).toBe(1);
    expect(res.cleanedTurns).toBe(1);
    expect(res.prunedEmptyConversations).toBe(1);

    const updatedTurn = await TurnModel.findById(staleTurn._id).lean();
    expect(updatedTurn?.status).toBe('interrupted');
    expect(updatedTurn?.safeErrorCode).toBe('STREAM_INTERRUPTED');
    expect(await TurnModel.countDocuments({ conversationId: deletedConv._id })).toBe(0);

    // Repeating sweep must be harmless and idempotent.
    const repeat = await worker.runOnce(now);
    expect(repeat).toEqual({
      recoveredTurns: 0,
      cleanedTurns: 0,
      prunedEmptyConversations: 0,
    });
  });
});

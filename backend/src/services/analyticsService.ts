import {
  LIMITS,
  type AdminAnalyticsDto,
  type AnalyticsDays,
  type DailyActivityPoint,
} from '@kairo/shared';
import { ConversationModel } from '../models/Conversation.js';
import { TurnModel } from '../models/Turn.js';
import { UserModel } from '../models/User.js';
import { getUtcDayKey } from '../utils/redaction.js';
import type { RateLimitService } from './rateLimitService.js';

export class AnalyticsService {
  constructor(private readonly rateLimitService: RateLimitService) {}

  async getAdminAnalytics(days: AnalyticsDays): Promise<AdminAnalyticsDto> {
    const cacheKey = ['cache', 'admin', 'analytics', String(days)];
    const cached = await this.rateLimitService.getJsonCache<AdminAnalyticsDto>(cacheKey);
    if (cached) {
      return { ...cached, fromCache: true };
    }

    const now = new Date();
    const endUtcDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const startUtcDay = new Date(endUtcDay.getTime() - (days - 1) * 24 * 60 * 60 * 1000);
    const rangeEndExclusive = new Date(endUtcDay.getTime() + 24 * 60 * 60 * 1000);

    const [totalUsers, activeConversationIds] = await Promise.all([
      UserModel.countDocuments({}).exec(),
      ConversationModel.find({ deletedAt: null }).distinct('_id').exec(),
    ]);

    const matchStage = {
      createdAt: { $gte: startUtcDay, $lt: rangeEndExclusive },
      conversationId: { $in: activeConversationIds },
    };

    const [summaryAgg, dailyAgg] = await Promise.all([
      TurnModel.aggregate<{
        acceptedTurns: number;
        completedTurns: number;
        cancelledTurns: number;
        failedTurns: number;
        blockedTurns: number;
        interruptedTurns: number;
        ratingsUp: number;
        ratingsDown: number;
        activeUserIds: unknown[];
        completedDurationSum: number;
        completedDurationCount: number;
      }>([
        { $match: matchStage },
        {
          $group: {
            _id: null,
            acceptedTurns: { $sum: 1 },
            completedTurns: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
            cancelledTurns: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } },
            failedTurns: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } },
            blockedTurns: { $sum: { $cond: [{ $eq: ['$status', 'blocked'] }, 1, 0] } },
            interruptedTurns: { $sum: { $cond: [{ $eq: ['$status', 'interrupted'] }, 1, 0] } },
            ratingsUp: { $sum: { $cond: [{ $eq: ['$rating', 'up'] }, 1, 0] } },
            ratingsDown: { $sum: { $cond: [{ $eq: ['$rating', 'down'] }, 1, 0] } },
            activeUserIds: { $addToSet: '$userId' },
            completedDurationSum: {
              $sum: {
                $cond: [
                  {
                    $and: [{ $eq: ['$status', 'completed'] }, { $isNumber: '$durationMs' }],
                  },
                  '$durationMs',
                  0,
                ],
              },
            },
            completedDurationCount: {
              $sum: {
                $cond: [
                  {
                    $and: [{ $eq: ['$status', 'completed'] }, { $isNumber: '$durationMs' }],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ]).exec(),
      TurnModel.aggregate<{
        _id: string;
        activeUserIds: unknown[];
        acceptedTurns: number;
        completedTurns: number;
        failedTurns: number;
      }>([
        { $match: matchStage },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' } },
            activeUserIds: { $addToSet: '$userId' },
            acceptedTurns: { $sum: 1 },
            completedTurns: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
            failedTurns: {
              $sum: {
                $cond: [{ $in: ['$status', ['failed', 'blocked', 'interrupted']] }, 1, 0],
              },
            },
          },
        },
      ]).exec(),
    ]);

    const summary = summaryAgg[0];
    const dailyMap = new Map(dailyAgg.map((row) => [row._id, row]));
    const daily: DailyActivityPoint[] = [];

    for (let i = 0; i < days; i += 1) {
      const dateObj = new Date(startUtcDay.getTime() + i * 24 * 60 * 60 * 1000);
      const dateKey = getUtcDayKey(dateObj);
      const row = dailyMap.get(dateKey);
      daily.push({
        date: dateKey,
        activeUsers: row ? row.activeUserIds.length : 0,
        acceptedTurns: row ? row.acceptedTurns : 0,
        completedTurns: row ? row.completedTurns : 0,
        failedTurns: row ? row.failedTurns : 0,
      });
    }

    const completedTurns = summary?.completedTurns ?? 0;
    const cancelledTurns = summary?.cancelledTurns ?? 0;
    const failedTurns = summary?.failedTurns ?? 0;
    const blockedTurns = summary?.blockedTurns ?? 0;
    const interruptedTurns = summary?.interruptedTurns ?? 0;
    const terminalTurns =
      completedTurns + cancelledTurns + failedTurns + blockedTurns + interruptedTurns;

    const completionRate =
      terminalTurns > 0 ? Math.round((completedTurns / terminalTurns) * 1000) / 10 : null;
    const avgDurationMs =
      summary && summary.completedDurationCount > 0
        ? Math.round(summary.completedDurationSum / summary.completedDurationCount)
        : null;

    const cachedUntil = new Date(
      now.getTime() + LIMITS.ANALYTICS_CACHE_TTL_SECONDS * 1000,
    ).toISOString();

    const payload: AdminAnalyticsDto = {
      days,
      rangeStart: getUtcDayKey(startUtcDay),
      rangeEnd: getUtcDayKey(endUtcDay),
      generatedAt: now.toISOString(),
      cachedUntil,
      fromCache: false,
      totalUsers,
      activeUsers: summary ? summary.activeUserIds.length : 0,
      acceptedTurns: summary?.acceptedTurns ?? 0,
      terminalTurns,
      completedTurns,
      cancelledTurns,
      failedTurns,
      blockedTurns,
      interruptedTurns,
      completionRate,
      avgDurationMs,
      ratingsUp: summary?.ratingsUp ?? 0,
      ratingsDown: summary?.ratingsDown ?? 0,
      daily,
      deletionNote:
        'Deleted conversations and their turns are excluded from these totals. Aggregates may be cached for up to 30 seconds.',
    };

    await this.rateLimitService.setJsonCache(cacheKey, payload, LIMITS.ANALYTICS_CACHE_TTL_SECONDS);

    return payload;
  }
}

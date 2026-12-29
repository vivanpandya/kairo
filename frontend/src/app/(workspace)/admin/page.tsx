'use client';

import type { AdminAnalyticsDto, AnalyticsDays } from '@kairo/shared';
import {
  AlertCircle,
  ArrowLeft,
  Clock,
  PanelLeft,
  RefreshCw,
  ShieldAlert,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { useSession } from '@/features/auth/AuthProvider';
import { useWorkspace } from '@/features/chat/WorkspaceProvider';
import { fetchAdminAnalytics } from '@/services/chatApi';
import { ApiClientError } from '@/services/httpClient';
import { formatDurationMs } from '@/utils/format';

export default function AdminPage() {
  const { user } = useSession();
  const { isSidebarOpen, setSidebarOpen, setMobileDrawerOpen } = useWorkspace();
  const [days, setDays] = useState<AnalyticsDays>(7);
  const [data, setData] = useState<AdminAnalyticsDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  const loadAnalytics = useCallback(async (selectedDays: AnalyticsDays) => {
    setIsLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const result = await fetchAdminAnalytics(selectedDays);
      setData(result);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setForbidden(true);
      } else {
        setError('Could not load analytics right now. Please try again.');
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAnalytics(days);
  }, [days, loadAnalytics]);

  const maxDailyTurns = data ? Math.max(1, ...data.daily.map((d) => d.acceptedTurns)) : 1;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--canvas)]">
      <header className="flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-3 sm:px-5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (window.innerWidth < 768) setMobileDrawerOpen(true);
              else setSidebarOpen(!isSidebarOpen);
            }}
            aria-label="Toggle sidebar"
            className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)]"
          >
            <PanelLeft className="h-5 w-5" aria-hidden="true" />
          </button>
          <h1 className="text-[15px] font-medium text-[var(--text-main)]">Admin analytics</h1>
        </div>

        <Link
          href="/chat"
          className="inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to chat
        </Link>
      </header>

      <div className="kairo-scroll flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        <div className="mx-auto w-full max-w-5xl space-y-6">
          {forbidden || user?.role !== 'admin' ? (
            <div className="rounded-2xl border border-[var(--danger)]/35 bg-[var(--panel)] p-8 text-center">
              <ShieldAlert className="mx-auto h-7 w-7 text-[var(--danger)]" aria-hidden="true" />
              <h2 className="mt-3 text-lg font-semibold text-[var(--text-main)]">
                Admin access required
              </h2>
              <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
                Your account does not have permission to view aggregate usage analytics.
              </p>
              <Link
                href="/chat"
                className="mt-5 inline-flex min-h-10 items-center rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-[var(--accent-ink)]"
              >
                Return to chat
              </Link>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-xl font-semibold tracking-tight text-[var(--text-main)]">
                    Usage overview
                  </h2>
                  {data ? (
                    <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      UTC range: {data.rangeStart} to {data.rangeEnd}
                      {data.fromCache ? ' · served from 30s Redis cache' : ' · fresh aggregate'}
                    </p>
                  ) : null}
                </div>

                <div className="flex items-center gap-2">
                  {([7, 30] as AnalyticsDays[]).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setDays(d)}
                      aria-pressed={days === d}
                      className={`min-h-9 cursor-pointer rounded-xl border px-3.5 text-xs font-medium ${
                        days === d
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-main)]'
                          : 'border-[var(--border-subtle)] bg-[var(--panel)] text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                      }`}
                    >
                      Last {d} days
                    </button>
                  ))}
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void loadAnalytics(days)}
                    aria-label="Refresh analytics"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>

              {isLoading ? (
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <Skeleton className="h-24 w-full" />
                  <Skeleton className="h-24 w-full" />
                  <Skeleton className="h-24 w-full" />
                  <Skeleton className="h-24 w-full" />
                </div>
              ) : error ? (
                <div className="rounded-2xl border border-[var(--danger)]/35 bg-[var(--panel)] p-6 text-center">
                  <AlertCircle
                    className="mx-auto h-6 w-6 text-[var(--danger)]"
                    aria-hidden="true"
                  />
                  <p className="mt-2 text-sm text-[var(--text-main)]">{error}</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mt-4"
                    onClick={() => void loadAnalytics(days)}
                  >
                    Retry
                  </Button>
                </div>
              ) : data ? (
                <>
                  {/* Summary metrics (no private transcripts) */}
                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-4">
                      <p className="text-xs text-[var(--text-secondary)]">Total users</p>
                      <p className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-main)]">
                        {data.totalUsers}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-4">
                      <p className="text-xs text-[var(--text-secondary)]">Active users</p>
                      <p className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-main)]">
                        {data.activeUsers}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-4">
                      <p className="text-xs text-[var(--text-secondary)]">Accepted turns</p>
                      <p className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-main)]">
                        {data.acceptedTurns}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-4">
                      <p className="text-xs text-[var(--text-secondary)]">Completion rate</p>
                      <p className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-main)]">
                        {data.completionRate === null ? '—' : `${data.completionRate}%`}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex items-center justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] px-5 py-4">
                      <div className="flex items-center gap-2.5 text-sm text-[var(--text-secondary)]">
                        <Clock className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                        Average response time
                      </div>
                      <span className="text-lg font-semibold tabular-nums text-[var(--text-main)]">
                        {formatDurationMs(data.avgDurationMs)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] px-5 py-4">
                      <span className="text-sm text-[var(--text-secondary)]">Feedback counts</span>
                      <div className="flex items-center gap-4 text-sm font-semibold tabular-nums">
                        <span className="inline-flex items-center gap-1.5 text-[var(--success)]">
                          <ThumbsUp className="h-4 w-4" aria-hidden="true" />
                          {data.ratingsUp}
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-[var(--danger)]">
                          <ThumbsDown className="h-4 w-4" aria-hidden="true" />
                          {data.ratingsDown}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Daily activity chart */}
                  <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-5">
                    <h3 className="text-sm font-semibold text-[var(--text-main)]">
                      Daily turns (UTC)
                    </h3>
                    {data.acceptedTurns === 0 ? (
                      <p className="py-10 text-center text-sm text-[var(--text-muted)]">
                        No turn activity recorded during this date range yet.
                      </p>
                    ) : (
                      <div className="kairo-scroll mt-4 overflow-x-auto pb-2">
                        <svg
                          viewBox={`0 0 ${Math.max(420, data.daily.length * 36)} 180`}
                          className="h-44 w-full min-w-[420px]"
                          role="img"
                          aria-label={`Bar chart showing daily accepted turns for the last ${days} days`}
                        >
                          {data.daily.map((point, index) => {
                            const barWidth = Math.max(10, Math.floor(24));
                            const gap = 12;
                            const x = 16 + index * (barWidth + gap);
                            const barHeight = Math.round(
                              (point.acceptedTurns / maxDailyTurns) * 120,
                            );
                            const y = 140 - barHeight;
                            return (
                              <g key={point.date}>
                                <rect
                                  x={x}
                                  y={Math.min(y, 138)}
                                  width={barWidth}
                                  height={Math.max(2, barHeight)}
                                  rx={4}
                                  fill="var(--accent)"
                                  opacity={point.acceptedTurns > 0 ? 0.92 : 0.2}
                                >
                                  <title>
                                    {point.date}: {point.acceptedTurns} turns (
                                    {point.completedTurns} completed)
                                  </title>
                                </rect>
                                {days === 7 ||
                                index % 5 === 0 ||
                                index === data.daily.length - 1 ? (
                                  <text
                                    x={x + barWidth / 2}
                                    y={162}
                                    textAnchor="middle"
                                    fontSize="10"
                                    fill="var(--text-muted)"
                                  >
                                    {point.date.slice(5)}
                                  </text>
                                ) : null}
                              </g>
                            );
                          })}
                        </svg>
                      </div>
                    )}
                  </section>

                  {/* Accessible table equivalent */}
                  <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--panel)] p-5">
                    <h3 className="text-sm font-semibold text-[var(--text-main)]">
                      Daily breakdown
                    </h3>
                    <div className="kairo-scroll mt-3 overflow-x-auto">
                      <table className="w-full min-w-[460px] border-collapse text-left text-sm">
                        <thead>
                          <tr className="border-b border-[var(--border-subtle)] text-xs text-[var(--text-secondary)]">
                            <th className="py-2 pr-4 font-medium">Date (UTC)</th>
                            <th className="py-2 pr-4 text-right font-medium">Active users</th>
                            <th className="py-2 pr-4 text-right font-medium">Accepted</th>
                            <th className="py-2 pr-4 text-right font-medium">Completed</th>
                            <th className="py-2 text-right font-medium">Issues</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]/60 tabular-nums">
                          {data.daily.map((row) => (
                            <tr key={row.date}>
                              <td className="py-2 pr-4 text-[var(--text-main)]">{row.date}</td>
                              <td className="py-2 pr-4 text-right text-[var(--text-secondary)]">
                                {row.activeUsers}
                              </td>
                              <td className="py-2 pr-4 text-right text-[var(--text-main)]">
                                {row.acceptedTurns}
                              </td>
                              <td className="py-2 pr-4 text-right text-[var(--success)]">
                                {row.completedTurns}
                              </td>
                              <td className="py-2 text-right text-[var(--text-secondary)]">
                                {row.failedTurns}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>

                  <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                    {data.deletionNote}
                  </p>
                </>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

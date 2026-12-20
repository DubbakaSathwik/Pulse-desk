import React from 'react';
import {
  RefreshCw,
  CalendarDays,
  Trash2,
  Star,
  ArrowRight,
  AlertTriangle,
  MessageSquarePlus,
  Clock,
} from 'lucide-react';
import type {
  AccountFilter,
  AppPage,
  EmailNote,
  UnifiedEvent,
} from '../types';
import {
  computeEventConflicts,
  daysUntilEvent,
  formatDateShort,
  formatRelativeDay,
  formatTimeShort,
} from '../lib/store';

interface BriefingViewProps {
  emails: EmailNote[];
  events: UnifiedEvent[];
  accountFilter: AccountFilter;
  lastBriefText: string;
  lastScanAt: string;
  eventMorningTime: string;
  eventEveningTime: string;
  scanning: boolean;
  onScanInbox: () => void;
  onNavigate: (page: AppPage) => void;
  onToggleImportant: (emailId: string) => void;
  onToggleClearDelete: (emailId: string) => void;
  onOpenNotifications: () => void;
}

export const BriefingView: React.FC<BriefingViewProps> = ({
  emails,
  events,
  accountFilter,
  lastBriefText,
  lastScanAt,
  eventMorningTime,
  eventEveningTime,
  scanning,
  onScanInbox,
  onNavigate,
  onToggleImportant,
  onToggleClearDelete,
  onOpenNotifications,
}) => {
  const activeEmails = emails.filter((m) => m.status === 'active');
  const inboxEmails = activeEmails.filter((m) => m.category !== 'spam');
  const spamEmails = activeEmails.filter((m) => m.category === 'spam');
  const importantCount = inboxEmails.filter((m) => m.isImportant).length;
  const queuedDeleteCount = inboxEmails.filter((m) => m.isClearedToDelete).length;

  const activeEvents = events.filter(
    (e) => e.lifecycleStatus !== 'completed' && e.lifecycleStatus !== 'skipped'
  );
  const todayEvents = activeEvents
    .filter((e) => daysUntilEvent(e.startIso) === 0)
    .sort((a, b) => a.startIso.localeCompare(b.startIso));
  const upcomingEvents = activeEvents
    .filter((e) => {
      const d = daysUntilEvent(e.startIso);
      return d >= 0 && d <= 5;
    })
    .sort((a, b) => a.startIso.localeCompare(b.startIso));
  const next3DaysCount = activeEvents.filter((e) => {
    const d = daysUntilEvent(e.startIso);
    return d >= 0 && d <= 3;
  }).length;

  const conflicts = computeEventConflicts(events);
  const conflictCount = Object.keys(conflicts).length;

  const hour = new Date().getHours();
  const digestWindow = hour < 15 ? 'Morning Brief' : 'Evening Brief';

  const getSourceLabel = (source: UnifiedEvent['source']): string => {
    if (source === 'google_calendar') return 'Google Calendar';
    if (source === 'school_mail') return 'School Mail';
    if (source === 'personal_mail') return 'Personal Mail';
    return 'WhatsApp';
  };

  const recentNotes = [...inboxEmails]
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
    .slice(0, 6);

  return (
    <div className="animate-page-in space-y-4 sm:space-y-6">
      {/* Top Briefing Banner */}
      <section className="animate-fade-up relative overflow-hidden rounded-2xl border border-[#FCE59A] bg-gradient-to-br from-[#FEF8DF] via-white to-[#E6F7FB] p-4 sm:p-6">
        {scanning && (
          <div className="absolute inset-x-0 top-0 h-1 overflow-hidden bg-[#E6F7FB]">
            <div className="animate-progress-bar h-full w-1/3 rounded-full bg-gradient-to-r from-[#218DAE] via-[#2BBBD7] to-[#FFD758]" />
          </div>
        )}
        <div className="flex flex-col gap-3 sm:gap-4 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0 max-w-2xl space-y-1.5 sm:space-y-2">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-medium text-[#166B87] sm:text-xs">
              <span>{digestWindow}</span>
              <span aria-hidden="true">·</span>
              <span className="capitalize">
                {accountFilter === 'all' ? 'School & Personal' : `${accountFilter} Gmail`}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-slate-600">
                Updated {formatTimeShort(lastScanAt)}
              </span>
            </div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Your inbox and day plan, distilled.
            </h1>
            {scanning ? (
              <div className="space-y-2 pt-1">
                <div className="shimmer-bar h-3.5 w-full rounded-md" />
                <div className="shimmer-bar h-3.5 w-4/5 rounded-md" />
              </div>
            ) : (
              <p className="text-xs leading-relaxed text-slate-600 sm:text-sm">{lastBriefText}</p>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2 sm:gap-2.5">
            <button
              type="button"
              onClick={onOpenNotifications}
              className="flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 whitespace-nowrap sm:min-h-[42px] sm:flex-none sm:gap-2 sm:px-4 sm:py-2 sm:text-sm"
            >
              <Clock className="h-3.5 w-3.5 text-[#218DAE] sm:h-4 sm:w-4" />
              {eventMorningTime} / {eventEveningTime} Alerts
            </button>
            <button
              type="button"
              onClick={onScanInbox}
              disabled={scanning}
              className="flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#166B87] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#12586F] disabled:opacity-60 whitespace-nowrap sm:min-h-[42px] sm:flex-none sm:gap-2 sm:px-4 sm:py-2 sm:text-sm"
            >
              <RefreshCw className={`h-3.5 w-3.5 sm:h-4 sm:w-4 ${scanning ? 'animate-spin' : ''}`} />
              {scanning ? 'Scanning...' : 'Scan Inbox'}
            </button>
          </div>
        </div>
      </section>

      {/* Compact Numeric Strip (Tabular Numerals) */}
      <section style={{ animationDelay: '50ms' }} className="animate-fade-up grid grid-cols-3 gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200 lg:grid-cols-6">
        {[
          { label: 'Active mail', value: inboxEmails.length, tone: 'text-slate-900' },
          { label: 'Important', value: importantCount, tone: 'text-[#166B87]' },
          { label: 'Today', value: todayEvents.length, tone: 'text-slate-900' },
          { label: 'Next 3 days', value: next3DaysCount, tone: 'text-[#166B87]' },
          { label: 'Queued', value: queuedDeleteCount, tone: 'text-amber-800' },
          { label: 'Spam', value: spamEmails.length, tone: spamEmails.length ? 'text-red-700' : 'text-slate-900' },
        ].map((stat) => (
          <div key={stat.label} className="min-w-0 bg-white px-3 py-2.5 sm:px-4 sm:py-3.5">
            <p className="truncate text-[11px] text-slate-500 sm:text-xs">{stat.label}</p>
            <p className={`mt-0.5 font-mono text-lg font-semibold tabular-nums sm:mt-1 sm:text-2xl ${stat.tone}`}>
              {stat.value}
            </p>
          </div>
        ))}
      </section>

      {/* Main 2-Column Workspace Grid */}
      <div className="grid gap-4 sm:gap-6 lg:grid-cols-12">
        {/* Left: Today's Day Plan + Quick Notes */}
        <div className="min-w-0 space-y-4 sm:space-y-6 lg:col-span-7">
          {/* Today's Day Plan */}
          <section className="rounded-2xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Today&apos;s Day Plan</h2>
                <p className="text-xs text-slate-500">
                  Merged from Google Calendar, Gmail, and WhatsApp
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('calendar')}
                className="flex items-center gap-1 text-xs font-semibold text-[#166B87] hover:underline whitespace-nowrap"
              >
                Open Calendar
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {todayEvents.length === 0 ? (
              <div className="px-5 py-8 text-center">
                <CalendarDays className="mx-auto h-6 w-6 text-slate-400" />
                <p className="mt-2 text-sm font-medium text-slate-700">No events scheduled today</p>
                <p className="mt-1 text-xs text-slate-500">
                  Capture a WhatsApp forward or check your next 5-day upcoming plans.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {todayEvents.map((ev) => (
                  <div key={ev.id} className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-mono font-medium tabular-nums text-[#166B87]">
                          {formatTimeShort(ev.startIso)} – {formatTimeShort(ev.endIso)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{getSourceLabel(ev.source)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{ev.lifecycleStatus}</span>
                      </div>
                      <p className="mt-1 text-sm font-semibold text-slate-900">{ev.title}</p>
                      <p className="mt-0.5 text-xs text-slate-600">{ev.location}</p>
                    </div>
                    <span className="shrink-0 font-mono text-xs tabular-nums text-slate-500">
                      {ev.actionSteps.filter((s) => s.done).length}/{ev.actionSteps.length} tasks
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Recent Email Quick Notes */}
          <section className="rounded-2xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Quick Email Notes</h2>
                <p className="text-xs text-slate-500">
                  One-line summaries from your latest scan
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('inbox')}
                className="flex items-center gap-1 text-xs font-semibold text-[#166B87] hover:underline whitespace-nowrap"
              >
                Triage All
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {recentNotes.length === 0 ? (
              <div className="px-5 py-8 text-center text-sm text-slate-500">
                No active emails in this mailbox view.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {recentNotes.map((mail) => (
                  <div key={mail.id} className="flex items-start justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-slate-50/70">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                        <span className="font-medium text-slate-700">{mail.sender}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{mail.accountLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{mail.category}</span>
                        {mail.riskFlag && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-amber-800">{mail.riskFlag}</span>
                          </>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-sm font-medium text-slate-900">
                        {mail.subject}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-600">{mail.summary}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onToggleImportant(mail.id)}
                        className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
                          mail.isImportant
                            ? 'bg-[#FEF8DF] text-amber-800'
                            : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
                        }`}
                        title={mail.isImportant ? 'Unmark important' : 'Mark important'}
                        aria-label={mail.isImportant ? 'Unmark important' : 'Mark important'}
                      >
                        <Star className={`h-4 w-4 ${mail.isImportant ? 'fill-[#FFD758] text-amber-700' : ''}`} />
                      </button>
                      {mail.category !== 'important' && mail.category !== 'event' && (
                        <button
                          type="button"
                          onClick={() => onToggleClearDelete(mail.id)}
                          className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
                            mail.isClearedToDelete
                              ? 'bg-red-50 text-red-700'
                              : 'text-slate-400 hover:bg-slate-100 hover:text-red-700'
                          }`}
                          title={mail.isClearedToDelete ? 'Keep email' : 'Queue for deletion'}
                          aria-label={mail.isClearedToDelete ? 'Keep email' : 'Queue for deletion'}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right: Cleanup Ready + Conflicts + Upcoming 5-Day Events + WhatsApp CTA */}
        <div className="min-w-0 space-y-4 sm:space-y-6 lg:col-span-5">
          {/* Cleanup Ready Action Card */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Cleanup Ready</h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  <span className="font-mono font-semibold tabular-nums text-slate-900">
                    {queuedDeleteCount}
                  </span>{' '}
                  promotion(s) cleared for Trash and{' '}
                  <span className="font-mono font-semibold tabular-nums text-slate-900">
                    {spamEmails.length}
                  </span>{' '}
                  message(s) sitting in Spam. Nothing deletes until you review the summary.
                </p>
              </div>
              <Trash2 className="h-5 w-5 shrink-0 text-[#218DAE]" />
            </div>
            <button
              type="button"
              onClick={() => onNavigate('inbox')}
              className="mt-4 flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-[#166B87] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#12586F]"
            >
              Review Delete Summary
              <ArrowRight className="h-4 w-4" />
            </button>
          </section>

          {/* Schedule Conflict Notice */}
          {conflictCount > 0 && (
            <section className="rounded-2xl border border-red-200 bg-red-50/60 p-5">
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-700" />
                <div>
                  <h2 className="text-sm font-semibold text-red-900">
                    {conflictCount} event(s) overlap on your calendar
                  </h2>
                  <p className="mt-1 text-xs text-red-800/90">
                    Check your Unified Calendar to resolve overlapping Google Calendar and Gmail events.
                  </p>
                  <button
                    type="button"
                    onClick={() => onNavigate('calendar')}
                    className="mt-2 text-xs font-semibold text-red-900 underline"
                  >
                    Inspect conflicts
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Upcoming 5-Day Event Plans */}
          <section className="rounded-2xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <h2 className="text-base font-semibold text-slate-900">Upcoming 5 Days</h2>
              <button
                type="button"
                onClick={() => onNavigate('events')}
                className="flex items-center gap-1 text-xs font-semibold text-[#166B87] hover:underline whitespace-nowrap"
              >
                All Plans
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="divide-y divide-slate-100">
              {upcomingEvents.slice(0, 4).map((ev) => (
                <div key={ev.id} className="px-5 py-3.5">
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                    <span className="font-medium text-[#166B87]">
                      {formatRelativeDay(ev.startIso)} · {formatDateShort(ev.startIso)}
                    </span>
                    <span className="capitalize">{ev.lifecycleStatus}</span>
                  </div>
                  <p className="mt-1 text-sm font-semibold text-slate-900">{ev.title}</p>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {formatTimeShort(ev.startIso)} · {ev.location}
                  </p>
                </div>
              ))}
              {upcomingEvents.length === 0 && (
                <div className="px-5 py-6 text-center text-xs text-slate-500">
                  No upcoming events in the next 5 days.
                </div>
              )}
            </div>
          </section>

          {/* AI WhatsApp Event Capture Shortcut */}
          <section className="rounded-2xl border border-[#2BBBD7]/40 bg-[#E6F7FB] p-5">
            <div className="flex items-start gap-3">
              <MessageSquarePlus className="mt-0.5 h-5 w-5 shrink-0 text-[#166B87]" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Got an event forward on WhatsApp?
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-700">
                  Paste the text, upload the poster screenshot, and let AI read every link and build a day plan with 5 AM / 5 PM reminders.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('capture')}
                  className="mt-3 rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-[#166B87] shadow-sm transition-colors hover:bg-slate-50"
                >
                  Open Event Capture
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};

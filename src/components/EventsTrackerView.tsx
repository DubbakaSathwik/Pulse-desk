import React, { useMemo, useState } from 'react';
import {
  ExternalLink,
  Check,
  Download,
  CalendarPlus,
  Trash2,
  AlertTriangle,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { LifecycleStatus, UnifiedEvent } from '../types';
import {
  computeEventConflicts,
  daysUntilEvent,
  downloadEventIcs,
  formatDateShort,
  formatTimeShort,
} from '../lib/store';
import { ConfirmModal } from './ConfirmModal';

interface EventsTrackerViewProps {
  events: UnifiedEvent[];
  onEventStatusChange: (eventId: string, status: LifecycleStatus) => void;
  onToggleStep: (eventId: string, stepId: string) => void;
  onPushToGoogleCalendar: (eventId: string) => void;
  onDeleteEvent: (eventId: string) => void;
}

const STATUS_TABS: Array<'all' | LifecycleStatus> = [
  'all',
  'new',
  'read',
  'attending',
  'going',
  'doing',
  'completed',
  'skipped',
];

const sourceLabel = (s: UnifiedEvent['source']): string => {
  if (s === 'google_calendar') return 'Google Calendar';
  if (s === 'school_mail') return 'School Mail';
  if (s === 'personal_mail') return 'Personal Mail';
  return 'WhatsApp';
};

export const EventsTrackerView: React.FC<EventsTrackerViewProps> = ({
  events,
  onEventStatusChange,
  onToggleStep,
  onPushToGoogleCalendar,
  onDeleteEvent,
}) => {
  const [statusFilter, setStatusFilter] = useState<'all' | LifecycleStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<UnifiedEvent | null>(null);

  const conflicts = useMemo(() => computeEventConflicts(events), [events]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events
      .filter((e) => {
        if (statusFilter !== 'all' && e.lifecycleStatus !== statusFilter) return false;
        if (!q) return true;
        return (
          e.title.toLowerCase().includes(q) ||
          e.location.toLowerCase().includes(q) ||
          e.summary.toLowerCase().includes(q) ||
          (e.organizer || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.startIso.localeCompare(b.startIso));
  }, [events, statusFilter, searchQuery]);

  const activeFilterCount = statusFilter !== 'all' ? 1 : 0;

  const groups = useMemo(() => {
    const today: UnifiedEvent[] = [];
    const next3: UnifiedEvent[] = [];
    const next5: UnifiedEvent[] = [];
    const later: UnifiedEvent[] = [];
    const closed: UnifiedEvent[] = [];

    filtered.forEach((ev) => {
      if (ev.lifecycleStatus === 'completed' || ev.lifecycleStatus === 'skipped') {
        closed.push(ev);
        return;
      }
      const d = daysUntilEvent(ev.startIso);
      if (d <= 0) today.push(ev);
      else if (d <= 3) next3.push(ev);
      else if (d <= 5) next5.push(ev);
      else later.push(ev);
    });

    return [
      { key: 'today', title: 'Today & Active', items: today },
      { key: 'next3', title: 'Next 3 Days (Short Countdown)', items: next3 },
      { key: 'next5', title: '4–5 Days Out (Heads-Up)', items: next5 },
      { key: 'later', title: 'Later', items: later },
      { key: 'closed', title: 'Completed / Skipped (Reminders Muted)', items: closed },
    ].filter((g) => g.items.length > 0);
  }, [filtered]);

  return (
    <div className="animate-page-in space-y-4 sm:space-y-5">
      <div className="min-w-0">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
          Event Plans &amp; Status
        </h1>
        <p className="mt-0.5 text-xs text-slate-600 sm:mt-1 sm:text-sm">
          Track every event across Gmail, WhatsApp, and Google Calendar. Marking Completed or Skipped automatically silences future reminders.
        </p>
      </div>

      {/* Compact Search + Mobile Filter Button */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search events, locations..."
              aria-label="Search events"
              className="h-9 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#218DAE] focus:outline-none sm:h-10 sm:text-sm"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setFiltersOpen((v) => !v)}
            aria-expanded={filtersOpen}
            className={`flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium whitespace-nowrap lg:hidden ${
              filtersOpen || activeFilterCount > 0
                ? 'border-[#218DAE] bg-[#E6F7FB] text-[#166B87]'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
            <span>Filter</span>
            {activeFilterCount > 0 && (
              <span className="font-mono text-[11px] font-semibold tabular-nums">
                ({activeFilterCount})
              </span>
            )}
          </button>
        </div>

        {/* Mobile Collapsible Single-Line Status Filter Strip */}
        {filtersOpen && (
          <div className="animate-fade-up rounded-xl border border-slate-200 bg-white p-2 lg:hidden">
            <div className="flex flex-nowrap items-center gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1">
              {STATUS_TABS.map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => {
                    setStatusFilter(tab);
                    setFiltersOpen(false);
                  }}
                  className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-medium capitalize transition-colors ${
                    statusFilter === tab
                      ? 'bg-white text-[#166B87] shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Desktop Single-Line Status Filter Tabs */}
        <div className="hidden flex-nowrap items-center gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1 lg:flex">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition-colors ${
                statusFilter === tab
                  ? 'bg-white text-[#166B87] shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {groups.length === 0 ? (
        <div className="animate-fade-up rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center text-sm text-slate-500">
          No events match your search or status filter.
        </div>
      ) : (
        <div className="space-y-6">
          {groups.map((group) => (
            <section key={group.key} className="space-y-3">
              <h2 className="text-sm font-semibold text-slate-700">
                {group.title}{' '}
                <span className="font-mono text-xs tabular-nums text-slate-400">
                  ({group.items.length})
                </span>
              </h2>
              <div className="grid gap-3 sm:gap-4 lg:grid-cols-2">
                {group.items.map((ev, idx) => {
                  const conflictList = conflicts[ev.id] || [];
                  const doneCount = ev.actionSteps.filter((s) => s.done).length;
                  return (
                    <article
                      key={ev.id}
                      style={{ animationDelay: `${Math.min(idx * 45, 220)}ms` }}
                      className="animate-fade-up flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-4 transition-shadow hover:shadow-sm sm:p-5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                        <span className="font-medium text-[#166B87]">
                          {sourceLabel(ev.source)} · {formatDateShort(ev.startIso)} ·{' '}
                          {formatTimeShort(ev.startIso)}
                        </span>
                        <span className="font-mono tabular-nums">
                          {doneCount}/{ev.actionSteps.length} tasks
                        </span>
                      </div>

                      <h3 className="mt-1.5 text-base font-bold text-slate-900">{ev.title}</h3>
                      <p className="mt-0.5 text-xs text-slate-500">{ev.location}</p>
                      <p className="mt-2 text-xs leading-relaxed text-slate-600">{ev.summary}</p>

                      {conflictList.length > 0 && (
                        <div className="mt-2.5 flex items-center gap-1.5 text-xs font-medium text-red-700">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          Overlaps with: {conflictList.join(', ')}
                        </div>
                      )}

                      {/* Status Buttons */}
                      <div className="mt-4 flex flex-wrap gap-1.5">
                        {(
                          ['read', 'attending', 'going', 'doing', 'completed', 'skipped'] as LifecycleStatus[]
                        ).map((st) => (
                          <button
                            key={st}
                            type="button"
                            onClick={() => onEventStatusChange(ev.id, st)}
                            className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium capitalize transition-colors ${
                              ev.lifecycleStatus === st
                                ? 'border-[#166B87] bg-[#166B87] text-white'
                                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                            }`}
                          >
                            {st}
                          </button>
                        ))}
                      </div>

                      {/* Checklist */}
                      {ev.actionSteps.length > 0 && (
                        <div className="mt-4 space-y-1.5 border-t border-slate-100 pt-3">
                          {ev.actionSteps.map((step) => (
                            <button
                              key={step.id}
                              type="button"
                              onClick={() => onToggleStep(ev.id, step.id)}
                              className="flex w-full items-center gap-2.5 rounded-lg py-1 text-left text-xs hover:bg-slate-50"
                            >
                              <span
                                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                  step.done
                                    ? 'border-[#218DAE] bg-[#218DAE] text-white'
                                    : 'border-slate-300 bg-white'
                                }`}
                              >
                                {step.done && <Check className="h-3 w-3" />}
                              </span>
                              <span
                                className={
                                  step.done ? 'line-through text-slate-400' : 'text-slate-700'
                                }
                              >
                                {step.text}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Links & Footer Actions */}
                      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                        {ev.links.map((link) => (
                          <a
                            key={link.url}
                            href={link.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg bg-[#E6F7FB] px-2.5 py-1.5 text-xs font-medium text-[#166B87] hover:underline"
                          >
                            {link.label}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ))}

                        <div className="ml-auto flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => downloadEventIcs(ev)}
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
                            title="Export .ics"
                            aria-label="Export .ics calendar file"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onPushToGoogleCalendar(ev.id)}
                            className={`flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium ${
                              ev.syncedToGoogle
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                : 'border-slate-200 text-[#166B87] hover:bg-[#E6F7FB]'
                            }`}
                          >
                            <CalendarPlus className="h-3.5 w-3.5" />
                            {ev.syncedToGoogle ? 'Synced' : 'Sync'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(ev)}
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-400 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                            title="Delete event"
                            aria-label="Delete event"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete event plan?"
        description={
          deleteTarget
            ? `Remove "${deleteTarget.title}" and its checklist from your In-App Calendar?`
            : ''
        }
        confirmLabel="Delete Event"
        variant="danger"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) onDeleteEvent(deleteTarget.id);
          setDeleteTarget(null);
        }}
      />
    </div>
  );
};

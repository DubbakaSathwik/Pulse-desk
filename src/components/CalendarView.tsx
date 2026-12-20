import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  AlertTriangle,
  ExternalLink,
  Download,
  CalendarPlus,
  X,
  Check,
  Search,
  SlidersHorizontal,
  MapPin,
  Clock,
} from 'lucide-react';
import type { EventSource, LifecycleStatus, UnifiedEvent } from '../types';
import {
  computeEventConflicts,
  daysUntilEvent,
  downloadEventIcs,
  formatDateShort,
  formatTimeShort,
  startOfLocalDay,
} from '../lib/store';
import { ConfirmModal } from './ConfirmModal';

interface CalendarViewProps {
  events: UnifiedEvent[];
  lastSyncIso: string;
  onSyncGoogleCalendar: () => void;
  onEventStatusChange: (eventId: string, status: LifecycleStatus) => void;
  onToggleStep: (eventId: string, stepId: string) => void;
  onPushToGoogleCalendar: (eventId: string) => void;
}

type CalMode = 'day' | '3day' | '5day' | 'week' | 'month';
type StatusQuickFilter = 'all' | 'active' | 'going' | 'conflicts' | 'done';

const STATUS_OPTIONS: LifecycleStatus[] = [
  'new',
  'read',
  'attending',
  'going',
  'doing',
  'completed',
  'skipped',
];

const sourceLabel = (s: EventSource): string => {
  if (s === 'google_calendar') return 'Google Cal';
  if (s === 'school_mail') return 'School';
  if (s === 'personal_mail') return 'Personal';
  return 'WhatsApp';
};

const sourceDotColor = (s: EventSource): string => {
  if (s === 'google_calendar') return 'bg-[#218DAE]';
  if (s === 'whatsapp') return 'bg-[#FFD758]';
  if (s === 'school_mail') return 'bg-slate-700';
  return 'bg-[#2BBBD7]';
};

const sourceCardClass = (s: EventSource): string => {
  if (s === 'google_calendar') return 'bg-[#E6F7FB]/80 text-[#0F172A] border-[#2BBBD7]/45';
  if (s === 'whatsapp') return 'bg-[#FEF8DF] text-[#0F172A] border-[#FFD758]';
  if (s === 'school_mail') return 'bg-slate-50 text-[#0F172A] border-slate-300';
  return 'bg-white text-[#0F172A] border-slate-200';
};

export const CalendarView: React.FC<CalendarViewProps> = ({
  events,
  lastSyncIso,
  onSyncGoogleCalendar,
  onEventStatusChange,
  onToggleStep,
  onPushToGoogleCalendar,
}) => {
  const [mode, setMode] = useState<CalMode>('month');
  const [cursorDate, setCursorDate] = useState<Date>(() => startOfLocalDay(new Date()));
  const [selectedDay, setSelectedDay] = useState<Date>(() => startOfLocalDay(new Date()));
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [pushConfirmId, setPushConfirmId] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<'all' | EventSource>('all');
  const [statusFilter, setStatusFilter] = useState<StatusQuickFilter>('all');

  const conflicts = useMemo(() => computeEventConflicts(events), [events]);

  const filteredEvents = useMemo(() => {
    return events.filter((ev) => {
      if (sourceFilter !== 'all' && ev.source !== sourceFilter) return false;
      if (statusFilter === 'active') {
        if (ev.lifecycleStatus === 'completed' || ev.lifecycleStatus === 'skipped') return false;
      } else if (statusFilter === 'going') {
        if (!['attending', 'going', 'doing'].includes(ev.lifecycleStatus)) return false;
      } else if (statusFilter === 'conflicts') {
        if (!conflicts[ev.id]?.length) return false;
      } else if (statusFilter === 'done') {
        if (ev.lifecycleStatus !== 'completed' && ev.lifecycleStatus !== 'skipped') return false;
      }

      if (query.trim()) {
        const q = query.toLowerCase();
        return (
          ev.title.toLowerCase().includes(q) ||
          ev.location.toLowerCase().includes(q) ||
          ev.summary.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [events, sourceFilter, statusFilter, query, conflicts]);

  const activeFilterCount = (sourceFilter !== 'all' ? 1 : 0) + (statusFilter !== 'all' ? 1 : 0);

  const selectedEvent = useMemo(
    () => events.find((e) => e.id === selectedEventId) || null,
    [events, selectedEventId]
  );

  const pushEvent = useMemo(
    () => events.find((e) => e.id === pushConfirmId) || null,
    [events, pushConfirmId]
  );

  const handleSync = () => {
    setSyncing(true);
    setTimeout(() => {
      onSyncGoogleCalendar();
      setSyncing(false);
    }, 650);
  };

  const shiftCursor = (dir: -1 | 1) => {
    const next = new Date(cursorDate);
    if (mode === 'month') next.setMonth(next.getMonth() + dir);
    else if (mode === 'week') next.setDate(next.getDate() + dir * 7);
    else if (mode === '5day') next.setDate(next.getDate() + dir * 5);
    else if (mode === '3day') next.setDate(next.getDate() + dir * 3);
    else next.setDate(next.getDate() + dir);
    setCursorDate(next);
    if (mode === 'day') setSelectedDay(next);
  };

  const eventsForDay = (day: Date): UnifiedEvent[] => {
    const y = day.getFullYear();
    const m = day.getMonth();
    const d = day.getDate();
    return filteredEvents
      .filter((ev) => {
        const ed = new Date(ev.startIso);
        return ed.getFullYear() === y && ed.getMonth() === m && ed.getDate() === d;
      })
      .sort((a, b) => a.startIso.localeCompare(b.startIso));
  };

  const monthCells = useMemo(() => {
    const first = new Date(cursorDate.getFullYear(), cursorDate.getMonth(), 1);
    const start = new Date(first);
    start.setDate(first.getDate() - first.getDay());
    return Array.from({ length: 35 }, (_, i) => {
      const cell = new Date(start);
      cell.setDate(start.getDate() + i);
      return cell;
    });
  }, [cursorDate]);

  const columnDays = useMemo(() => {
    const count = mode === 'day' ? 1 : mode === '3day' ? 3 : mode === '5day' ? 5 : 7;
    const base = new Date(cursorDate);
    if (mode === 'week') base.setDate(base.getDate() - base.getDay());
    return Array.from({ length: count }, (_, idx) => {
      const day = new Date(base);
      day.setDate(base.getDate() + idx);
      return day;
    });
  }, [cursorDate, mode]);

  const isSameDay = (a: Date, b: Date): boolean =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();

  const today = startOfLocalDay(new Date());
  const selectedDayEvents = eventsForDay(selectedDay);

  return (
    <div className="animate-page-in space-y-3 sm:space-y-4">
      {/* Compact Header Row */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-lg font-bold tracking-tight text-slate-900 sm:text-2xl">
            Calendar
          </h1>
          <p className="truncate text-[11px] text-slate-500 sm:text-xs">
            Synced <span className="font-mono tabular-nums">{formatTimeShort(lastSyncIso)}</span> ·{' '}
            <span className="font-mono tabular-nums">{filteredEvents.length}</span> events
          </p>
        </div>

        <button
          type="button"
          onClick={handleSync}
          disabled={syncing}
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-[#166B87] px-3 text-xs font-semibold text-white hover:bg-[#12586F] disabled:opacity-60 whitespace-nowrap"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
          <span>{syncing ? 'Syncing' : 'Sync'}</span>
        </button>
      </div>

      {/* Slim Search + Compact Filter Button Row */}
      <div className="relative">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search events or location..."
              className="h-9 w-full rounded-xl border border-slate-200 bg-white pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#218DAE] focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => setFiltersOpen((o) => !o)}
            className={`flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium whitespace-nowrap ${
              filtersOpen || activeFilterCount > 0
                ? 'border-[#218DAE] bg-[#E6F7FB] text-[#166B87]'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Filter</span>
            {activeFilterCount > 0 && (
              <span className="font-mono text-[11px] font-semibold tabular-nums">
                ({activeFilterCount})
              </span>
            )}
          </button>
        </div>

        {/* Collapsible Single-Line Filter Popover */}
        {filtersOpen && (
          <div className="animate-modal-in mt-2 space-y-2.5 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-lg">
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-500">Source</span>
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSourceFilter('all');
                      setStatusFilter('all');
                    }}
                    className="text-[11px] font-medium text-[#166B87] hover:underline whitespace-nowrap"
                  >
                    Reset
                  </button>
                )}
              </div>
              <div className="flex flex-nowrap gap-1 overflow-x-auto pb-0.5">
                {([
                  ['all', 'All'],
                  ['google_calendar', 'Google Cal'],
                  ['school_mail', 'School'],
                  ['personal_mail', 'Personal'],
                  ['whatsapp', 'WhatsApp'],
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSourceFilter(id)}
                    className={`shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                      sourceFilter === id
                        ? 'border-[#166B87] bg-[#166B87] text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="mb-1.5 block text-[11px] font-semibold text-slate-500">Status</span>
              <div className="flex flex-nowrap gap-1 overflow-x-auto pb-0.5">
                {([
                  ['all', 'All'],
                  ['active', 'Active'],
                  ['going', 'Going'],
                  ['conflicts', 'Conflicts'],
                  ['done', 'Done'],
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setStatusFilter(id)}
                    className={`shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                      statusFilter === id
                        ? 'border-[#166B87] bg-[#166B87] text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Date Navigation + Single-Line View Mode Switcher */}
      <div className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center justify-between gap-2 sm:justify-start">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => shiftCursor(-1)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
              aria-label="Previous"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                const t = startOfLocalDay(new Date());
                setCursorDate(t);
                setSelectedDay(t);
              }}
              className="h-7 shrink-0 rounded-lg border border-slate-200 px-2.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => shiftCursor(1)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
              aria-label="Next"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <span className="truncate text-xs font-semibold text-slate-900 sm:ml-2 sm:text-sm">
            {cursorDate.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
          </span>
        </div>

        <div className="flex flex-nowrap items-center gap-1 rounded-xl bg-slate-100 p-1">
          {([
            ['day', 'Day', 'D'],
            ['3day', '3D', '3D'],
            ['5day', '5D', '5D'],
            ['week', 'Week', 'Wk'],
            ['month', 'Month', 'Mo'],
          ] as const).map(([id, desk, mob]) => (
            <button
              key={id}
              type="button"
              onClick={() => setMode(id)}
              className={`h-7 flex-1 rounded-lg px-2.5 text-[11px] font-medium whitespace-nowrap shrink-0 sm:flex-none ${
                mode === id
                  ? 'bg-white text-[#166B87] shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span className="sm:hidden">{mob}</span>
              <span className="hidden sm:inline">{desk}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Syncing Shimmer Banner */}
      {syncing && (
        <div className="shimmer-bar h-1.5 w-full rounded-full" aria-label="Syncing calendar" />
      )}

      {/* Calendar Body */}
      {mode === 'month' ? (
        <div className="space-y-3">
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
            <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50 text-center text-[10px] font-semibold text-slate-500 sm:text-xs">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                <div key={d} className="py-2">
                  <span className="sm:hidden">{d[0]}</span>
                  <span className="hidden sm:inline">{d}</span>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7 divide-x divide-y divide-slate-100">
              {monthCells.map((cell) => {
                const dayEvs = eventsForDay(cell);
                const isCurMonth = cell.getMonth() === cursorDate.getMonth();
                const isTodayCell = isSameDay(cell, today);
                const isSel = isSameDay(cell, selectedDay);

                return (
                  <button
                    key={cell.toISOString()}
                    type="button"
                    onClick={() => setSelectedDay(cell)}
                    className={`flex min-h-[56px] min-w-0 flex-col items-center p-1.5 text-left transition-colors sm:min-h-[108px] sm:items-stretch sm:p-2 ${
                      isSel
                        ? 'bg-[#E6F7FB]/80 ring-1 ring-inset ring-[#218DAE]/50'
                        : isCurMonth
                          ? 'bg-white hover:bg-slate-50/70'
                          : 'bg-slate-50/60'
                    }`}
                  >
                    <span
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-full font-mono text-[11px] tabular-nums ${
                        isTodayCell
                          ? 'bg-[#218DAE] font-semibold text-white'
                          : isCurMonth
                            ? 'text-slate-800'
                            : 'text-slate-400'
                      }`}
                    >
                      {cell.getDate()}
                    </span>

                    {/* Mobile: crisp source dots for instant legibility */}
                    <div className="mt-1.5 flex flex-wrap items-center justify-center gap-1 sm:hidden">
                      {dayEvs.slice(0, 4).map((ev) => (
                        <span
                          key={ev.id}
                          className={`h-1.5 w-1.5 rounded-full ${
                            conflicts[ev.id]?.length ? 'bg-red-600' : sourceDotColor(ev.source)
                          }`}
                        />
                      ))}
                    </div>

                    {/* Desktop: full readable event chips */}
                    <div className="mt-1.5 hidden w-full space-y-1 sm:block">
                      {dayEvs.slice(0, 3).map((ev) => (
                        <div
                          key={ev.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedEventId(ev.id);
                          }}
                          className={`truncate rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${sourceCardClass(ev.source)}`}
                        >
                          {conflicts[ev.id]?.length ? '⚠ ' : ''}
                          {ev.title}
                        </div>
                      ))}
                      {dayEvs.length > 3 && (
                        <span className="block text-[10px] font-medium text-slate-500">
                          +{dayEvs.length - 3} more
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Selected Day Spacious Agenda Panel */}
          <section className="animate-fade-up rounded-2xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  {formatDateShort(selectedDay.toISOString())}
                  {isSameDay(selectedDay, today) ? ' · Today' : ''}
                </h2>
                <p className="text-[11px] text-slate-500">
                  {selectedDayEvents.length === 0
                    ? 'Open day — tap any highlighted date above'
                    : `${selectedDayEvents.length} scheduled item(s)`}
                </p>
              </div>
              <div className="flex items-center gap-2 text-[10px] text-slate-500 sm:text-xs">
                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                  <span className="h-2 w-2 rounded-full bg-[#218DAE]" />
                  GCal
                </span>
                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                  <span className="h-2 w-2 rounded-full bg-[#FFD758]" />
                  WA
                </span>
              </div>
            </div>

            {selectedDayEvents.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-slate-400">
                No events matching your filter on this date.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {selectedDayEvents.map((ev) => {
                  const hasConflict = Boolean(conflicts[ev.id]?.length);
                  return (
                    <button
                      key={ev.id}
                      type="button"
                      onClick={() => setSelectedEventId(ev.id)}
                      className="flex w-full items-start justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-slate-50/80"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500">
                          <span className="font-mono font-medium tabular-nums text-[#166B87]">
                            {formatTimeShort(ev.startIso)} – {formatTimeShort(ev.endIso)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{sourceLabel(ev.source)}</span>
                          <span aria-hidden="true">·</span>
                          <span className="capitalize">{ev.lifecycleStatus}</span>
                        </div>
                        <p className="mt-0.5 text-sm font-semibold text-slate-900">{ev.title}</p>
                        <p className="mt-0.5 flex items-center gap-1 text-xs text-slate-500">
                          <MapPin className="h-3 w-3 shrink-0" />
                          <span className="truncate">{ev.location}</span>
                        </p>
                      </div>
                      {hasConflict && (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-red-700 whitespace-nowrap">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Overlap
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      ) : (
        /* Day / 3D / 5D / Week Columns */
        <div
          className={`grid gap-3 ${
            mode === 'day'
              ? 'grid-cols-1'
              : mode === '3day'
                ? 'grid-cols-1 md:grid-cols-3'
                : mode === '5day'
                  ? 'grid-cols-1 md:grid-cols-3 xl:grid-cols-5'
                  : 'grid-cols-1 md:grid-cols-4 xl:grid-cols-7'
          }`}
        >
          {columnDays.map((day, i) => {
            const dayEvents = eventsForDay(day);
            const isTodayCol = isSameDay(day, today);
            return (
              <div
                key={day.toISOString()}
                style={{ animationDelay: `${i * 35}ms` }}
                className={`animate-fade-up flex min-h-[240px] flex-col rounded-2xl border bg-white ${
                  isTodayCol ? 'border-[#218DAE]' : 'border-slate-200'
                }`}
              >
                <div
                  className={`flex items-center justify-between border-b px-3.5 py-2.5 ${
                    isTodayCol ? 'border-[#2BBBD7]/40 bg-[#E6F7FB]/60' : 'border-slate-100'
                  }`}
                >
                  <div>
                    <p className="text-[11px] text-slate-500">
                      {day.toLocaleDateString(undefined, { weekday: 'short' })}
                    </p>
                    <p className="font-mono text-base font-semibold tabular-nums text-slate-900">
                      {day.getDate()}{' '}
                      <span className="font-sans text-xs font-normal text-slate-500">
                        {day.toLocaleDateString(undefined, { month: 'short' })}
                      </span>
                    </p>
                  </div>
                  <span className="font-mono text-[11px] tabular-nums text-slate-400">
                    {dayEvents.length}
                  </span>
                </div>

                <div className="flex-1 space-y-2 p-2.5">
                  {dayEvents.length === 0 ? (
                    <p className="py-10 text-center text-xs text-slate-400">Open</p>
                  ) : (
                    dayEvents.map((ev) => {
                      const hasConflict = Boolean(conflicts[ev.id]?.length);
                      const isDone =
                        ev.lifecycleStatus === 'completed' || ev.lifecycleStatus === 'skipped';
                      return (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => setSelectedEventId(ev.id)}
                          className={`w-full rounded-xl border p-3 text-left transition-shadow hover:shadow-sm ${sourceCardClass(ev.source)} ${
                            isDone ? 'opacity-60' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 text-[11px] font-mono tabular-nums text-slate-600">
                            <span className="inline-flex items-center gap-1 whitespace-nowrap">
                              <Clock className="h-3 w-3" />
                              {formatTimeShort(ev.startIso)}
                            </span>
                            <span className="whitespace-nowrap font-sans text-[10px] font-medium">
                              {sourceLabel(ev.source)}
                            </span>
                          </div>
                          <p className={`mt-1 text-xs font-semibold text-slate-900 ${isDone ? 'line-through' : ''}`}>
                            {ev.title}
                          </p>
                          <p className="mt-0.5 truncate text-[11px] text-slate-600">{ev.location}</p>
                          <div className="mt-1.5 flex items-center justify-between text-[11px]">
                            <span className="capitalize font-medium text-slate-700">
                              {ev.lifecycleStatus}
                            </span>
                            {hasConflict && (
                              <span className="inline-flex items-center gap-1 font-semibold text-red-700">
                                <AlertTriangle className="h-3 w-3" />
                                Overlap
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Event Detail Slide-Over Drawer */}
      {selectedEvent &&
        createPortal(
          <div
            className="animate-backdrop-in fixed inset-0 z-[70] flex justify-end bg-slate-950/35 backdrop-blur-[1px]"
            onClick={() => setSelectedEventId(null)}
          >
            <div
              className="animate-drawer-in flex h-full w-full max-w-lg flex-col border-l border-slate-200 bg-white shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#166B87]">
                  {sourceLabel(selectedEvent.source)} · {formatDateShort(selectedEvent.startIso)} ·{' '}
                  {daysUntilEvent(selectedEvent.startIso) === 0
                    ? 'Today'
                    : daysUntilEvent(selectedEvent.startIso) > 0
                      ? `In ${daysUntilEvent(selectedEvent.startIso)}d`
                      : 'Past'}
                </p>
                <h2 className="mt-1 text-lg font-bold text-slate-900">{selectedEvent.title}</h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEventId(null)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
                aria-label="Close event drawer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 text-sm">
              {conflicts[selectedEvent.id]?.length > 0 && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-900">
                  <strong className="font-semibold">Time overlap:</strong> Conflicts with{' '}
                  {conflicts[selectedEvent.id].join(', ')}.
                </div>
              )}

              <div className="space-y-1 text-slate-700">
                <p className="font-mono text-xs tabular-nums text-slate-500">
                  {formatTimeShort(selectedEvent.startIso)} – {formatTimeShort(selectedEvent.endIso)}
                </p>
                <p className="text-sm font-medium">{selectedEvent.location}</p>
                {selectedEvent.fee && (
                  <p className="text-xs text-slate-600">Fee: {selectedEvent.fee}</p>
                )}
              </div>

              <p className="text-sm leading-relaxed text-slate-600">{selectedEvent.summary}</p>
              {selectedEvent.revisedDetails && (
                <p className="rounded-xl bg-[#FEF8DF]/75 p-3.5 text-xs leading-relaxed text-slate-700">
                  {selectedEvent.revisedDetails}
                </p>
              )}

              <div>
                <p className="mb-2 text-xs font-semibold text-slate-700">Status</p>
                <div className="flex flex-nowrap gap-1.5 overflow-x-auto pb-1">
                  {STATUS_OPTIONS.map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => onEventStatusChange(selectedEvent.id, st)}
                      className={`shrink-0 rounded-lg border px-2.5 py-1 text-xs font-medium capitalize whitespace-nowrap ${
                        selectedEvent.lifecycleStatus === st
                          ? 'border-[#166B87] bg-[#166B87] text-white'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>

              {selectedEvent.links.length > 0 && (
                <div>
                  <p className="mb-2 text-xs font-semibold text-slate-700">Clickable Links</p>
                  <div className="space-y-1.5">
                    {selectedEvent.links.map((link) => (
                      <a
                        key={link.url}
                        href={link.url}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center justify-between rounded-xl border border-slate-200 bg-[#E6F7FB]/50 px-3.5 py-2 text-xs font-medium text-[#166B87] hover:bg-[#E6F7FB]"
                      >
                        <span className="truncate">{link.label}</span>
                        <ExternalLink className="ml-2 h-3.5 w-3.5 shrink-0" />
                      </a>
                    ))}
                  </div>
                </div>
              )}

              {selectedEvent.actionSteps.length > 0 && (
                <div>
                  <p className="mb-2 text-xs font-semibold text-slate-700">Checklist</p>
                  <div className="space-y-1.5">
                    {selectedEvent.actionSteps.map((step) => (
                      <button
                        key={step.id}
                        type="button"
                        onClick={() => onToggleStep(selectedEvent.id, step.id)}
                        className="flex w-full items-center gap-2.5 rounded-xl border border-slate-200 px-3 py-2 text-left text-xs hover:bg-slate-50"
                      >
                        <span
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                            step.done
                              ? 'border-[#166B87] bg-[#166B87] text-white'
                              : 'border-slate-300 bg-white'
                          }`}
                        >
                          {step.done && <Check className="h-3 w-3" />}
                        </span>
                        <span className={step.done ? 'line-through text-slate-400' : 'text-slate-800'}>
                          {step.text}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 border-t border-slate-100 px-5 py-3.5">
              <button
                type="button"
                onClick={() => downloadEventIcs(selectedEvent)}
                className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                .ics
              </button>
              <button
                type="button"
                onClick={() => setPushConfirmId(selectedEvent.id)}
                className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#166B87] px-3 text-xs font-semibold text-white hover:bg-[#12586F] whitespace-nowrap"
              >
                <CalendarPlus className="h-3.5 w-3.5" />
                {selectedEvent.syncedToGoogle ? 'Update Google Cal' : 'Add to Google Cal'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      <ConfirmModal
        open={Boolean(pushEvent)}
        title={pushEvent?.syncedToGoogle ? 'Update Google Calendar event?' : 'Add event to Google Calendar?'}
        description={
          pushEvent
            ? `"${pushEvent.title}" on ${formatDateShort(pushEvent.startIso)} (${formatTimeShort(pushEvent.startIso)}) will be synced with 5-day, 3-day, morning 5 AM, and evening 5 PM reminders.`
            : ''
        }
        confirmLabel={pushEvent?.syncedToGoogle ? 'Update Event' : 'Add to Calendar'}
        onCancel={() => setPushConfirmId(null)}
        onConfirm={() => {
          if (pushEvent) onPushToGoogleCalendar(pushEvent.id);
          setPushConfirmId(null);
        }}
      />
    </div>
  );
};

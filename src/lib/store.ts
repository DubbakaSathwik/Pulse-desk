import type {
  AppState,
  DynamicNotification,
  UnifiedEvent,
  EmailNote,
  DeleteRecap,
} from '../types';
import { createInitialDemoState } from './demoData';

const STORAGE_KEY = 'mailbrief_state_v2';

export const loadAppState = (): AppState => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return createInitialDemoState();
    }
    const parsed = JSON.parse(raw) as AppState;
    if (!parsed || !Array.isArray(parsed.emails) || !Array.isArray(parsed.events)) {
      return createInitialDemoState();
    }
    return parsed;
  } catch {
    return createInitialDemoState();
  }
};

export const saveAppState = (state: AppState): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota issues safely
  }
};

export const resetAppState = (): AppState => {
  const fresh = createInitialDemoState();
  saveAppState(fresh);
  return fresh;
};

export const getStorageDiagnostics = (): {
  bytesUsed: number;
  kbUsed: string;
  available: boolean;
} => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || '';
    const bytes = new Blob([raw]).size;
    return {
      bytesUsed: bytes,
      kbUsed: (bytes / 1024).toFixed(1),
      available: true,
    };
  } catch {
    return { bytesUsed: 0, kbUsed: '0.0', available: false };
  }
};

export const startOfLocalDay = (date: Date): Date => {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
};

export const daysUntilEvent = (startIso: string): number => {
  const today = startOfLocalDay(new Date()).getTime();
  const target = startOfLocalDay(new Date(startIso)).getTime();
  return Math.round((target - today) / (1000 * 60 * 60 * 24));
};

export const formatRelativeDay = (iso: string): string => {
  const diff = daysUntilEvent(iso);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  if (diff > 1 && diff <= 6) return `In ${diff} days`;
  if (diff < -1) return `${Math.abs(diff)} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

export const formatTimeShort = (iso: string): string => {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
};

export const formatDateShort = (iso: string): string => {
  return new Date(iso).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
};

// Detect overlapping active events
export const computeEventConflicts = (events: UnifiedEvent[]): Record<string, string[]> => {
  const conflicts: Record<string, string[]> = {};
  const active = events.filter(
    (e) => e.lifecycleStatus !== 'completed' && e.lifecycleStatus !== 'skipped'
  );

  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      const aStart = new Date(a.startIso).getTime();
      const aEnd = new Date(a.endIso).getTime();
      const bStart = new Date(b.startIso).getTime();
      const bEnd = new Date(b.endIso).getTime();
      if (aStart < bEnd && bStart < aEnd) {
        conflicts[a.id] = [...(conflicts[a.id] || []), b.title];
        conflicts[b.id] = [...(conflicts[b.id] || []), a.title];
      }
    }
  }
  return conflicts;
};

// Dynamic Notification Engine (5 AM, 5 PM, 5-day, 3-day, daily, conflicts, status prompts, cleanup)
export const evaluateDynamicNotifications = (state: AppState): DynamicNotification[] => {
  const items: DynamicNotification[] = [];
  const conflicts = computeEventConflicts(state.events);
  const overrides = state.notificationOverrides || {};

  const activeEvents = state.events.filter(
    (e) => e.lifecycleStatus !== 'completed' && e.lifecycleStatus !== 'skipped'
  );
  const todayEvents = activeEvents.filter((e) => daysUntilEvent(e.startIso) === 0);
  const next3Days = activeEvents.filter((e) => {
    const d = daysUntilEvent(e.startIso);
    return d >= 0 && d <= 3;
  });
  const next5Days = activeEvents.filter((e) => {
    const d = daysUntilEvent(e.startIso);
    return d >= 0 && d <= 5;
  });
  const tomorrowEvents = activeEvents.filter((e) => daysUntilEvent(e.startIso) === 1);
  const pendingSteps = activeEvents.reduce(
    (sum, e) => sum + e.actionSteps.filter((s) => !s.done).length,
    0
  );

  // 1. Morning 5:00 AM Dynamic Event Brief
  if (state.settings.defaultDailyReminder) {
    const id = `morning-${new Date().toISOString().slice(0, 10)}`;
    items.push({
      id,
      type: 'morning_5am',
      title: `Morning Event Brief · ${state.settings.eventMorningTime}`,
      body:
        todayEvents.length > 0
          ? `${todayEvents.length} event(s) today (${todayEvents.map((e) => e.title).join(', ')}) and ${next3Days.length} coming up in the next 3 days.`
          : `Clear morning today. ${next5Days.length} upcoming event(s) over the next 5 days.`,
      dueLabel: `Daily ${state.settings.eventMorningTime}`,
      priority: todayEvents.length > 0 ? 'high' : 'low',
      state: overrides[id] || 'active',
      targetPage: 'calendar',
    });
  }

  // 2. Evening 5:00 PM Dynamic Check-In
  if (state.settings.defaultDailyReminder) {
    const id = `evening-${new Date().toISOString().slice(0, 10)}`;
    items.push({
      id,
      type: 'evening_5pm',
      title: `Evening Check-In · ${state.settings.eventEveningTime}`,
      body: `${tomorrowEvents.length} event(s) tomorrow · ${pendingSteps} unfinished prep task(s) across active plans.`,
      dueLabel: `Daily ${state.settings.eventEveningTime}`,
      priority: tomorrowEvents.length > 0 || pendingSteps > 0 ? 'medium' : 'low',
      state: overrides[id] || 'active',
      targetPage: 'events',
    });
  }

  // 3. Conflict alerts
  Object.entries(conflicts).forEach(([eventId, titles]) => {
    const ev = activeEvents.find((e) => e.id === eventId);
    if (!ev) return;
    const id = `conflict-${eventId}`;
    items.push({
      id,
      eventId,
      type: 'conflict',
      title: `Schedule conflict: ${ev.title}`,
      body: `Overlaps with ${titles.join(', ')} (${formatDateShort(ev.startIso)} at ${formatTimeShort(ev.startIso)}).`,
      dueLabel: formatRelativeDay(ev.startIso),
      priority: 'high',
      state: overrides[id] || 'active',
      targetPage: 'calendar',
    });
  });

  // 4. Per-event 3-day, 5-day, and status prompts
  activeEvents.forEach((ev) => {
    const diff = daysUntilEvent(ev.startIso);
    const isCommitted =
      ev.lifecycleStatus === 'attending' ||
      ev.lifecycleStatus === 'going' ||
      ev.lifecycleStatus === 'doing';

    if (diff >= 1 && diff <= 3 && (ev.reminders.threeDaysBefore || state.settings.defaultLead3Days)) {
      const id = `lead3-${ev.id}`;
      items.push({
        id,
        eventId: ev.id,
        type: 'lead_3d',
        title: `${diff}-day countdown: ${ev.title}`,
        body: isCommitted
          ? `Confirmed (${ev.lifecycleStatus}). ${ev.actionSteps.filter((s) => !s.done).length} prep task(s) left before ${formatTimeShort(ev.startIso)}.`
          : `Happening in ${diff} day(s) at ${ev.location}. Update your status so reminders adjust automatically.`,
        dueLabel: formatRelativeDay(ev.startIso),
        priority: isCommitted ? 'high' : 'medium',
        state: overrides[id] || 'active',
        targetPage: 'events',
      });
    } else if (
      diff >= 4 &&
      diff <= 5 &&
      (ev.reminders.fiveDaysBefore || state.settings.defaultLead5Days)
    ) {
      const id = `lead5-${ev.id}`;
      items.push({
        id,
        eventId: ev.id,
        type: 'lead_5d',
        title: `5-day heads-up: ${ev.title}`,
        body: `Scheduled for ${formatDateShort(ev.startIso)} at ${formatTimeShort(ev.startIso)} (${ev.location}).`,
        dueLabel: `In ${diff} days`,
        priority: 'medium',
        state: overrides[id] || 'active',
        targetPage: 'events',
      });
    }

    if (ev.lifecycleStatus === 'new' && diff >= 0 && diff <= 7) {
      const id = `status-${ev.id}`;
      items.push({
        id,
        eventId: ev.id,
        type: 'status_prompt',
        title: `Action needed: ${ev.title}`,
        body: `Still marked New. Mark Read, Attending, Going, or Skipped to tune your reminders.`,
        dueLabel: formatRelativeDay(ev.startIso),
        priority: 'medium',
        state: overrides[id] || 'active',
        targetPage: 'events',
      });
    }
  });

  // 5. Cleanup queue ready reminder
  const queuedCount = state.emails.filter(
    (m) => m.status === 'active' && m.category !== 'spam' && m.isClearedToDelete
  ).length;
  const spamCount = state.emails.filter((m) => m.status === 'active' && m.category === 'spam').length;

  if (queuedCount > 0 || spamCount > 0) {
    const id = 'cleanup-ready-live';
    items.push({
      id,
      type: 'cleanup_ready',
      title: `Inbox cleanup ready`,
      body: `${queuedCount} promotion(s) staged for deletion and ${spamCount} message(s) in Spam waiting for review.`,
      dueLabel: 'Ready now',
      priority: 'low',
      state: overrides[id] || 'active',
      targetPage: 'inbox',
    });
  }

  return items;
};

// Local fallback grouping recap when AI server key is unavailable
export const buildLocalDeleteRecap = (emails: EmailNote[]): DeleteRecap => {
  const byDomain = new Map<string, EmailNote[]>();
  const warnings: string[] = [];

  emails.forEach((em) => {
    const list = byDomain.get(em.senderDomain) || [];
    list.push(em);
    byDomain.set(em.senderDomain, list);
    if (em.riskFlag) {
      warnings.push(`${em.sender}: "${em.subject}" (${em.riskFlag})`);
    }
  });

  const groupedSummary = Array.from(byDomain.entries()).map(([domain, list]) => ({
    group: domain,
    count: list.length,
    note: `${list.map((x) => x.category).filter((v, i, a) => a.indexOf(v) === i).join(', ')} — ${list[0].subject}`,
  }));

  return {
    headline: `Ready to move ${emails.length} email${emails.length === 1 ? '' : 's'} across ${byDomain.size} sender${byDomain.size === 1 ? '' : 's'} to Gmail Trash.`,
    groupedSummary,
    warnings,
    safeToDelete: warnings.length === 0,
    poweredByAi: false,
  };
};

// Extract useful structured fallback points from email text locally if AI route is offline
export const buildLocalEmailExtraction = (mail: EmailNote): {
  summary: string;
  keyPoints: string[];
  actionItems: string[];
  datesMentioned: string[];
  links: Array<{ label: string; url: string }>;
  sentiment: string;
  cleanupRecommendation: string;
  poweredByAi: boolean;
} => {
  const full = mail.fullBody || mail.snippet || '';
  const urlMatches = full.match(/https?:\/\/[^\s)>"',]+/gi) ?? [];
  const links = Array.from(new Set(urlMatches)).map((url) => ({
    label: url.replace(/^https?:\/\//, '').slice(0, 40),
    url,
  }));

  const dateMatches =
    full.match(
      /\b(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|month-end|\d+\s+days?|\d{1,2}:\d{2}\s*(?:AM|PM)?)\b/gi
    ) ?? [];
  const datesMentioned = Array.from(new Set(dateMatches)).slice(0, 5);

  const lines = full
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 20 && !l.startsWith('Dear') && !l.startsWith('Best') && !l.startsWith('Hello'));

  const keyPoints = lines.slice(0, 3);
  const actionItems = mail.riskFlag
    ? [mail.riskFlag, mail.category === 'event' ? 'Add event to calendar and verify details' : 'Review before taking action']
    : mail.category === 'promotion' || mail.category === 'offer'
      ? ['Optional promo — safe to move to Trash if not needed']
      : ['Keep for reference or mark read'];

  const cleanupRecommendation =
    mail.riskFlag && mail.riskFlag.toLowerCase().includes('receipt')
      ? 'Keep — looks like a payment receipt.'
      : mail.isImportant || mail.category === 'important' || mail.category === 'event'
        ? 'Keep protected in your inbox.'
        : mail.category === 'spam'
          ? 'Review carefully and discard if unsolicited.'
          : 'Safe to move to Trash during evening cleanup.';

  return {
    summary: mail.summary,
    keyPoints: keyPoints.length > 0 ? keyPoints : [mail.snippet],
    actionItems,
    datesMentioned,
    links,
    sentiment: mail.category === 'spam' ? 'Suspicious' : mail.category === 'important' ? 'Urgent / Informational' : mail.category === 'offer' || mail.category === 'promotion' ? 'Promotional' : 'Informational',
    cleanupRecommendation,
    poweredByAi: false,
  };
};

// Download standard .ics file so any event opens cleanly in Android / Google Calendar
export const downloadEventIcs = (event: UnifiedEvent): void => {
  const toIcsDate = (iso: string): string => {
    return new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  };

  const escape = (val: string): string =>
    val.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Pulse Desk//Event Planner//EN',
    'BEGIN:VEVENT',
    `UID:${event.id}@pulsedesk.app`,
    `DTSTAMP:${toIcsDate(new Date().toISOString())}`,
    `DTSTART:${toIcsDate(event.startIso)}`,
    `DTEND:${toIcsDate(event.endIso)}`,
    `SUMMARY:${escape(event.title)}`,
    `DESCRIPTION:${escape(event.summary + (event.links.length ? '\nLinks: ' + event.links.map((l) => l.url).join(' , ') : ''))}`,
    `LOCATION:${escape(event.location || '')}`,
    'BEGIN:VALARM',
    'TRIGGER:-P3D',
    'ACTION:DISPLAY',
    `DESCRIPTION:3-day reminder: ${escape(event.title)}`,
    'END:VALARM',
    'BEGIN:VALARM',
    'TRIGGER:-P5D',
    'ACTION:DISPLAY',
    `DESCRIPTION:5-day reminder: ${escape(event.title)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];

  const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${event.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'event'}.ics`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};

import type { EmailNote, UnifiedEvent } from '../types';
import { CALENDAR_API_BASE, GMAIL_API_BASE, setLiveAccessToken } from './workspaceConfig';

export interface WorkspaceProbeResult {
  ok: boolean;
  status: number;
  summary: string;
  detail: string;
  latencyMs: number;
}

const parseGoogleError = async (res: Response): Promise<string> => {
  try {
    const json = (await res.json()) as {
      error?: { message?: string; status?: string };
    };
    const msg = json.error?.message || res.statusText || 'Request failed';
    return msg;
  } catch {
    return res.statusText || `HTTP ${res.status}`;
  }
};

export const probeGmailApi = async (accessToken: string): Promise<WorkspaceProbeResult> => {
  const started = performance.now();
  try {
    const res = await fetch(`${GMAIL_API_BASE}/profile`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok) {
      const msg = await parseGoogleError(res);
      return {
        ok: false,
        status: res.status,
        summary: res.status === 401 ? 'Token expired — reconnect' : `API error (${res.status})`,
        detail: msg,
        latencyMs,
      };
    }
    const data = (await res.json()) as {
      emailAddress?: string;
      messagesTotal?: number;
      threadsTotal?: number;
    };
    return {
      ok: true,
      status: res.status,
      summary: `Connected · ${data.emailAddress || 'Gmail'}`,
      detail: `${data.messagesTotal ?? 0} messages · ${data.threadsTotal ?? 0} threads reachable with live access.`,
      latencyMs,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      summary: 'Network error',
      detail: err instanceof Error ? err.message : 'Unable to reach Gmail API.',
      latencyMs: Math.round(performance.now() - started),
    };
  }
};

export const probeCalendarApi = async (accessToken: string): Promise<WorkspaceProbeResult> => {
  const started = performance.now();
  try {
    const nowIso = new Date().toISOString();
    const res = await fetch(
      `${CALENDAR_API_BASE}/events?maxResults=3&singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(nowIso)}`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok) {
      const msg = await parseGoogleError(res);
      return {
        ok: false,
        status: res.status,
        summary: res.status === 401 ? 'Token expired — reconnect' : `API error (${res.status})`,
        detail: msg,
        latencyMs,
      };
    }
    const data = (await res.json()) as {
      summary?: string;
      items?: Array<{ id?: string; summary?: string }>;
    };
    const count = Array.isArray(data.items) ? data.items.length : 0;
    return {
      ok: true,
      status: res.status,
      summary: `Connected · ${data.summary || 'Primary Calendar'}`,
      detail: `Primary calendar reachable · ${count > 0 ? `${count}+ upcoming event(s) found` : 'No upcoming events yet'}.`,
      latencyMs,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      summary: 'Network error',
      detail: err instanceof Error ? err.message : 'Unable to reach Google Calendar API.',
      latencyMs: Math.round(performance.now() - started),
    };
  }
};

const getHeader = (
  headers: Array<{ name?: string; value?: string }> | undefined,
  name: string
): string => {
  if (!headers) return '';
  const match = headers.find((h) => h.name?.toLowerCase() === name.toLowerCase());
  return match?.value || '';
};

const parseSender = (raw: string): { sender: string; senderEmail: string; senderDomain: string } => {
  const emailMatch = raw.match(/<([^>]+)>/);
  const senderEmail = (emailMatch ? emailMatch[1] : raw).trim().toLowerCase();
  const sender = emailMatch ? raw.replace(/<[^>]+>/, '').replace(/"/g, '').trim() : senderEmail;
  const senderDomain = senderEmail.includes('@') ? senderEmail.split('@')[1] : 'gmail.com';
  return {
    sender: sender || senderEmail || 'Sender',
    senderEmail: senderEmail || 'unknown@gmail.com',
    senderDomain,
  };
};

export const fetchLiveGmailMessages = async (
  accessToken: string,
  maxResults = 50
): Promise<{
  ok: boolean;
  status: number;
  messages: EmailNote[];
  isCompleteInbox: boolean;
  error?: string;
}> => {
  const listRes = await fetch(
    `${GMAIL_API_BASE}/messages?maxResults=${maxResults}&labelIds=INBOX`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!listRes.ok) {
    if (listRes.status === 401) {
      setLiveAccessToken(null);
    }
    return {
      ok: false,
      status: listRes.status,
      messages: [],
      isCompleteInbox: false,
      error: await parseGoogleError(listRes),
    };
  }
  const listData = (await listRes.json()) as {
    messages?: Array<{ id: string }>;
    nextPageToken?: string;
  };
  const rawList = listData.messages || [];
  const isCompleteInbox = !listData.nextPageToken && rawList.length < maxResults;
  const ids = rawList.slice(0, maxResults);

  const fetched = await Promise.all(
    ids.map(async (entry) => {
      const msgRes = await fetch(
        `${GMAIL_API_BASE}/messages/${encodeURIComponent(entry.id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (!msgRes.ok) return null;
      const msg = (await msgRes.json()) as {
        id: string;
        snippet?: string;
        internalDate?: string;
        labelIds?: string[];
        payload?: { headers?: Array<{ name?: string; value?: string }> };
      };
      const fromRaw = getHeader(msg.payload?.headers, 'From');
      const subject = getHeader(msg.payload?.headers, 'Subject') || '(No subject)';
      const parsed = parseSender(fromRaw);
      const labels = msg.labelIds || [];
      const isSpam = labels.includes('SPAM');
      const isPromo = labels.includes('CATEGORY_PROMOTIONS');
      const receivedAt = msg.internalDate
        ? new Date(Number(msg.internalDate)).toISOString()
        : new Date().toISOString();

      const item: EmailNote = {
        id: `live-gm-${msg.id}`,
        accountId: 'live-primary',
        accountLabel: 'personal',
        sender: parsed.sender,
        senderEmail: parsed.senderEmail,
        senderDomain: parsed.senderDomain,
        subject,
        snippet: msg.snippet || '',
        fullBody: msg.snippet || '',
        receivedAt,
        category: isSpam ? 'spam' : isPromo ? 'promotion' : 'general',
        summary: msg.snippet ? msg.snippet.slice(0, 120) : subject,
        riskFlag: '',
        isImportant: labels.includes('STARRED') || labels.includes('IMPORTANT'),
        isRead: !labels.includes('UNREAD'),
        isClearedToDelete: false,
        status: 'active',
        gmailUrl: `https://mail.google.com/mail/u/0/#inbox/${msg.id}`,
      };
      return item;
    })
  );

  return {
    ok: true,
    status: 200,
    isCompleteInbox,
    messages: fetched.filter((x): x is EmailNote => x !== null),
  };
};

export const trashLiveGmailMessages = async (
  accessToken: string,
  emailIds: string[]
): Promise<{
  trashedCount: number;
  failedCount: number;
  trashedIds: string[];
  failedIds: string[];
  authExpired: boolean;
}> => {
  const liveEntries = emailIds
    .filter((id) => id.startsWith('live-gm-'))
    .map((fullId) => ({ fullId, gmId: fullId.slice('live-gm-'.length) }));
  if (liveEntries.length === 0) {
    return { trashedCount: 0, failedCount: 0, trashedIds: [], failedIds: [], authExpired: false };
  }

  const trashedIds: string[] = [];
  const failedIds: string[] = [];
  let authExpired = false;

  for (const { fullId, gmId } of liveEntries) {
    if (authExpired) {
      failedIds.push(fullId);
      continue;
    }
    try {
      const res = await fetch(`${GMAIL_API_BASE}/messages/${encodeURIComponent(gmId)}/trash`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (res.ok || res.status === 404) {
        // 404 means the message is already permanently deleted in Gmail
        trashedIds.push(fullId);
      } else if (res.status === 401) {
        setLiveAccessToken(null);
        authExpired = true;
        failedIds.push(fullId);
      } else {
        failedIds.push(fullId);
      }
    } catch {
      failedIds.push(fullId);
    }
  }
  return {
    trashedCount: trashedIds.length,
    failedCount: failedIds.length,
    trashedIds,
    failedIds,
    authExpired,
  };
};

export const updateLiveGmailLabels = async (
  accessToken: string,
  emailId: string,
  options: { addLabelIds?: string[]; removeLabelIds?: string[] }
): Promise<{ ok: boolean; status: number; error?: string }> => {
  if (!emailId.startsWith('live-gm-')) return { ok: false, status: 0, error: 'Not a live Gmail message.' };
  const gmId = emailId.slice('live-gm-'.length);
  try {
    const res = await fetch(`${GMAIL_API_BASE}/messages/${encodeURIComponent(gmId)}/modify`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        addLabelIds: options.addLabelIds || [],
        removeLabelIds: options.removeLabelIds || [],
      }),
    });
    if (!res.ok) {
      if (res.status === 401) {
        setLiveAccessToken(null);
      }
      return { ok: false, status: res.status, error: await parseGoogleError(res) };
    }
    return { ok: true, status: res.status };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Unable to update Gmail labels.',
    };
  }
};

// Merge incoming Gmail messages with existing local state two-way:
// - Preserves AI analysis, extractions, summaries, and pending local edits
// - Marks active live emails missing from Gmail INBOX as trashed (when deleted/archived in Gmail)
export const mergeGmailMessagesPreservingLocal = (
  existing: EmailNote[],
  incoming: EmailNote[],
  options?: { isCompleteInbox?: boolean; pruneMissing?: boolean }
): { merged: EmailNote[]; newCount: number; updatedCount: number; removedCount: number } => {
  const byId = new Map(existing.map((m) => [m.id, m]));
  const incomingIds = new Set(incoming.map((m) => m.id));
  let newCount = 0;
  let updatedCount = 0;
  let removedCount = 0;

  for (const fresh of incoming) {
    const prev = byId.get(fresh.id);
    if (!prev) {
      byId.set(fresh.id, fresh);
      newCount++;
      continue;
    }

    // Keep pending local trash/star/rescue/read edits intact until successfully pushed UP to Gmail
    const keepPendingStar = prev.gmailSyncPending === 'star' || prev.gmailSyncPending === 'unstar';
    const keepPendingRead = prev.gmailSyncPending === 'mark_read' || prev.gmailSyncPending === 'mark_unread';
    const nextImportant = keepPendingStar ? prev.isImportant : fresh.isImportant;
    const nextIsRead = keepPendingRead ? prev.isRead : fresh.isRead;
    const changed =
      nextImportant !== prev.isImportant ||
      nextIsRead !== prev.isRead ||
      fresh.snippet !== prev.snippet;
    if (changed) updatedCount++;

    byId.set(fresh.id, {
      ...prev,
      subject: fresh.subject || prev.subject,
      snippet: fresh.snippet || prev.snippet,
      fullBody: prev.fullBody && prev.fullBody.length > fresh.snippet.length ? prev.fullBody : fresh.fullBody,
      isImportant: nextImportant,
      isRead: nextIsRead,
      // Only overwrite category if not already analyzed by AI
      category: prev.aiAnalyzedAt ? prev.category : fresh.category,
    });
  }

  // Two-way removal sync: if an active non-spam live email disappeared from Gmail INBOX, reflect deletion locally
  if (options?.pruneMissing !== false && incoming.length > 0) {
    const oldestIncomingMs = Math.min(
      ...incoming.map((m) => new Date(m.receivedAt).getTime()).filter((t) => Number.isFinite(t))
    );
    const isComplete = Boolean(options?.isCompleteInbox);

    for (const [id, item] of byId.entries()) {
      if (!id.startsWith('live-gm-')) continue;
      if (item.status !== 'active' || item.category === 'spam') continue;
      if (item.gmailSyncPending) continue; // Wait for pending local actions to finish syncing first
      if (incomingIds.has(id)) continue;

      const itemTimeMs = new Date(item.receivedAt).getTime();
      const withinSnapshot = isComplete || (Number.isFinite(oldestIncomingMs) && itemTimeMs >= oldestIncomingMs);
      if (withinSnapshot) {
        byId.set(id, { ...item, status: 'trashed', isClearedToDelete: false });
        removedCount++;
      }
    }
  } else if (options?.pruneMissing !== false && options?.isCompleteInbox && incoming.length === 0) {
    // Inbox is genuinely empty in Gmail — mark all synced active non-spam inbox emails removed
    for (const [id, item] of byId.entries()) {
      if (!id.startsWith('live-gm-')) continue;
      if (item.status !== 'active' || item.category === 'spam') continue;
      if (item.gmailSyncPending) continue;
      byId.set(id, { ...item, status: 'trashed', isClearedToDelete: false });
      removedCount++;
    }
  }

  const merged = Array.from(byId.values()).sort(
    (a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
  );
  return { merged, newCount, updatedCount, removedCount };
};

export const fetchLiveCalendarEvents = async (
  accessToken: string,
  maxResults = 25
): Promise<{ ok: boolean; events: UnifiedEvent[]; error?: string }> => {
  const nowIso = new Date().toISOString();
  const res = await fetch(
    `${CALENDAR_API_BASE}/events?maxResults=${maxResults}&singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(nowIso)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    if (res.status === 401) {
      setLiveAccessToken(null);
    }
    return { ok: false, events: [], error: await parseGoogleError(res) };
  }
  const data = (await res.json()) as {
    items?: Array<{
      id: string;
      summary?: string;
      description?: string;
      location?: string;
      htmlLink?: string;
      start?: { dateTime?: string; date?: string };
      end?: { dateTime?: string; date?: string };
      updated?: string;
    }>;
  };

  const events: UnifiedEvent[] = (data.items || []).map((ev) => {
    const isAllDay = Boolean(ev.start?.date && !ev.start?.dateTime);
    const startIso = ev.start?.dateTime || (ev.start?.date ? `${ev.start.date}T09:00:00.000Z` : new Date().toISOString());
    const endIso = ev.end?.dateTime || (ev.end?.date ? `${ev.end.date}T10:00:00.000Z` : startIso);

    return {
      id: `live-gc-${ev.id}`,
      source: 'google_calendar',
      googleEventId: ev.id,
      title: ev.summary || 'Untitled Event',
      startIso,
      endIso,
      allDay: isAllDay,
      location: ev.location || 'Google Calendar',
      summary: (ev.description || '').slice(0, 240) || 'Synced live from Google Calendar.',
      links: ev.htmlLink ? [{ label: 'Open in Google Calendar', url: ev.htmlLink, verified: true }] : [],
      actionSteps: [],
      lifecycleStatus: 'new',
      reminders: {
        morning5am: true,
        evening5pm: true,
        fiveDaysBefore: true,
        threeDaysBefore: true,
        daily: true,
      },
      syncedToGoogle: true,
      updatedAt: ev.updated || new Date().toISOString(),
    };
  });

  return { ok: true, events };
};

export const createLiveCalendarEvent = async (
  accessToken: string,
  event: UnifiedEvent
): Promise<{ ok: boolean; googleEventId?: string; htmlLink?: string; error?: string }> => {
  const overrides: Array<{ method: 'popup'; minutes: number }> = [];
  if (event.reminders.fiveDaysBefore) overrides.push({ method: 'popup', minutes: 5 * 24 * 60 });
  if (event.reminders.threeDaysBefore) overrides.push({ method: 'popup', minutes: 3 * 24 * 60 });
  if (event.reminders.daily) overrides.push({ method: 'popup', minutes: 24 * 60 });
  overrides.push({ method: 'popup', minutes: 30 });

  const body = {
    summary: event.title,
    location: event.location || undefined,
    description:
      event.summary +
      (event.links.length ? `\n\nLinks:\n${event.links.map((l) => `${l.label}: ${l.url}`).join('\n')}` : ''),
    start: { dateTime: event.startIso },
    end: { dateTime: event.endIso },
    reminders: {
      useDefault: false,
      overrides: overrides.slice(0, 5),
    },
  };

  const res = await fetch(`${CALENDAR_API_BASE}/events`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    if (res.status === 401) {
      setLiveAccessToken(null);
    }
    return { ok: false, error: await parseGoogleError(res) };
  }
  const created = (await res.json()) as { id?: string; htmlLink?: string };
  return { ok: true, googleEventId: created.id, htmlLink: created.htmlLink };
};

import { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, Settings } from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  AccountFilter,
  AppPage,
  AppSettings,
  AppState,
  EmailAiExtraction,
  LifecycleStatus,
  UnifiedEvent,
} from './types';
import {
  evaluateDynamicNotifications,
  loadAppState,
  resetAppState,
  saveAppState,
} from './lib/store';
import {
  apiFetch,
  subscribeForegroundMessages,
  syncEventToCloud,
  syncOwnerProfile,
} from './lib/firebase';
import { getLiveAccessToken } from './lib/workspaceConfig';
import {
  createLiveCalendarEvent,
  fetchLiveCalendarEvents,
  fetchLiveGmailMessages,
  mergeGmailMessagesPreservingLocal,
  trashLiveGmailMessages,
  updateLiveGmailLabels,
} from './lib/workspaceApi';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthGate } from './components/AuthGate';
import { Sidebar } from './components/Sidebar';
import { BriefingView } from './components/BriefingView';
import { InboxCleanupView } from './components/InboxCleanupView';
import { CalendarView } from './components/CalendarView';
import { EventCaptureView } from './components/EventCaptureView';
import { EventsTrackerView } from './components/EventsTrackerView';
import { SettingsDiagnosticsView } from './components/SettingsDiagnosticsView';
import { NotificationsDrawer } from './components/NotificationsDrawer';

const PAGE_TITLES: Record<AppPage, string> = {
  briefing: 'Briefing Overview',
  inbox: 'Inbox & Cleanup',
  calendar: 'Unified Calendar',
  capture: 'AI Event Capture',
  events: 'Event Plans',
  settings: 'Settings & Diagnostics',
};

interface WorkspaceProps {
  user: User;
  onSignOut: () => void;
}

function PulseDeskWorkspace({ user, onSignOut }: WorkspaceProps) {
  const [state, setState] = useState<AppState>(() => loadAppState());
  const [activePage, setActivePage] = useState<AppPage>('briefing');
  const [accountFilter, setAccountFilter] = useState<AccountFilter>('all');
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [analyzingRemaining, setAnalyzingRemaining] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [bootPhase, setBootPhase] = useState<'loading' | 'leaving' | 'done'>('loading');
  const autoSyncedRef = useRef(false);

  useEffect(() => {
    const leaveTimer = window.setTimeout(() => setBootPhase('leaving'), 420);
    const doneTimer = window.setTimeout(() => setBootPhase('done'), 700);
    return () => {
      window.clearTimeout(leaveTimer);
      window.clearTimeout(doneTimer);
    };
  }, []);

  useEffect(() => {
    saveAppState(state);
  }, [state]);

  // Listen for foreground Firebase Cloud Messaging push alerts
  useEffect(() => {
    return subscribeForegroundMessages((title, body) => {
      showToast(`${title}: ${body}`);
    });
  }, []);

  // Debounced owner preferences sync to Firestore
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void syncOwnerProfile(state.settings).catch(() => {
        // Safely handled & logged inside syncOwnerProfile
      });
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [
    state.settings.mode,
    state.settings.gmailMorningTime,
    state.settings.gmailEveningTime,
    state.settings.eventMorningTime,
    state.settings.eventEveningTime,
    state.settings.defaultLead5Days,
    state.settings.defaultLead3Days,
    state.settings.defaultDailyReminder,
    state.settings.autoGoogleCalendarReminders,
  ]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3600);
  };

  const isDemoEmail = (id: string) => /^em-(s|p)\d+$/.test(id);
  const isDemoEvent = (id: string) => /^ev-\d+$/.test(id);
  const isDemoRule = (id: string) => /^rule-\d+$/.test(id) && id.length <= 8;
  const isDemoLog = (id: string) => /^log-\d+$/.test(id) && id.length <= 8;

  // Hide seeded demo items when Live Google Mode is active (keeps real Gmail, Google Calendar, and captured events)
  const visibleState = useMemo<AppState>(() => {
    if (state.settings.mode !== 'live') return state;
    return {
      ...state,
      emails: state.emails.filter((m) => !isDemoEmail(m.id)),
      events: state.events.filter((e) => !isDemoEvent(e.id)),
      senderRules: state.senderRules.filter((r) => !isDemoRule(r.id)),
      cleanupLogs: state.cleanupLogs.filter((l) => !isDemoLog(l.id)),
    };
  }, [state]);

  const notifications = useMemo(() => evaluateDynamicNotifications(visibleState), [visibleState]);
  const activeNotifCount = notifications.filter((n) => n.state === 'active').length;

  const filteredEmails = useMemo(() => {
    if (accountFilter === 'all') return visibleState.emails;
    return visibleState.emails.filter((m) => m.accountLabel === accountFilter);
  }, [visibleState.emails, accountFilter]);

  const filteredEvents = useMemo(() => {
    if (accountFilter === 'all') return visibleState.events;
    return visibleState.events.filter(
      (e) =>
        e.source === 'google_calendar' ||
        e.source === 'whatsapp' ||
        e.accountLabel === accountFilter
    );
  }, [visibleState.events, accountFilter]);

  const cleanupCount = useMemo(
    () =>
      filteredEmails.filter(
        (m) => m.status === 'active' && (m.isClearedToDelete || m.category === 'spam')
      ).length,
    [filteredEmails]
  );

  const batchSize = Math.max(1, Math.min(20, Math.round(state.settings.analyzeBatchSize || 3)));

  const normalizeRiskFlag = (val?: string): string => {
    const trimmed = (val || '').trim();
    if (!trimmed) return '';
    if (['none', 'low', 'no', 'n/a', 'nil', 'null', 'safe'].includes(trimmed.toLowerCase())) {
      return '';
    }
    return trimmed;
  };

  // Handlers
  const runBatchAnalysis = async (
    targetEmails: AppState['emails'],
    source: 'scan' | 'remaining'
  ): Promise<{
    analyzedCount: number;
    failed: boolean;
    errorMessage?: string;
    lastBrief?: string;
    engineLabel?: string;
  }> => {
    const CHUNK_SIZE = batchSize;
    let analyzedCount = 0;
    let failed = false;
    let errorMessage: string | undefined;
    let lastBrief: string | undefined;
    let engineLabel = 'Gemini';

    for (let i = 0; i < targetEmails.length; i += CHUNK_SIZE) {
      const chunk = targetEmails.slice(i, i + CHUNK_SIZE);
      const res = await apiFetch('/api/analyze', {
        method: 'POST',
        body: JSON.stringify({
          accountLabel: accountFilter,
          emails: chunk.map((m) => ({
            id: m.id,
            sender: m.sender,
            subject: m.subject,
            snippet: m.snippet,
            receivedAt: m.receivedAt,
          })),
        }),
      });

      if (!res.ok) {
        failed = true;
        try {
          const errJson = (await res.json()) as { error?: string };
          errorMessage = errJson.error || `HTTP ${res.status}`;
        } catch {
          errorMessage = `HTTP ${res.status}`;
        }
        break;
      }

      const data = await res.json();
      if (data.engine === 'nvidia_primary') engineLabel = 'NVIDIA Fallback 1';
      else if (data.engine === 'nvidia_fallback') engineLabel = 'NVIDIA Fallback 2';
      else if (data.engine === 'nvidia') engineLabel = 'NVIDIA Rerank';
      else engineLabel = 'Gemini';
      if (data.overallBrief) lastBrief = data.overallBrief;
      const analyzedAt = new Date().toISOString();
      const updates = new Map<
        string,
        { category: string; summary: string; riskFlag: string; clearedToDelete: boolean }
      >();

      if (Array.isArray(data.items)) {
        data.items.forEach(
          (item: {
            id: string;
            category: string;
            summary: string;
            riskFlag: string;
            clearedToDelete: boolean;
          }) => {
            updates.set(item.id, item);
          }
        );
      }

      const chunkIds = new Set(chunk.map((c) => c.id));
      analyzedCount += chunk.length;

      setState((prev) => ({
        ...prev,
        emails: prev.emails.map((m) => {
          if (!chunkIds.has(m.id)) return m;
          // Double guard: never overwrite an email that was already analyzed concurrently
          if (m.aiAnalyzedAt) return m;
          const u = updates.get(m.id);
          const cleanRisk = normalizeRiskFlag(u?.riskFlag ?? m.riskFlag);
          return {
            ...m,
            summary: u?.summary || m.summary,
            riskFlag: cleanRisk,
            category: (u?.category as typeof m.category) || m.category,
            isClearedToDelete:
              m.isImportant || cleanRisk
                ? m.isClearedToDelete
                : Boolean(u?.clearedToDelete) || m.isClearedToDelete,
            aiAnalyzedAt: analyzedAt,
          };
        }),
        settings: {
          ...prev.settings,
          lastBriefText: data.overallBrief ? data.overallBrief : prev.settings.lastBriefText,
          lastScanAt: analyzedAt,
        },
      }));
    }

    return { analyzedCount, failed, errorMessage, lastBrief, engineLabel };
  };

  // Push all pending local actions (star, unstar, rescue_spam, trash) UP to real Gmail
  const pushPendingGmailChanges = async (
    accessToken: string,
    emails: AppState['emails']
  ): Promise<{ pushedCount: number; syncedIds: Set<string>; authExpired: boolean }> => {
    const pendingItems = emails.filter(
      (m) => m.id.startsWith('live-gm-') && m.gmailSyncPending
    );
    const syncedIds = new Set<string>();
    let pushedCount = 0;
    let authExpired = false;

    const pendingTrashIds = pendingItems
      .filter((m) => m.gmailSyncPending === 'trash')
      .map((m) => m.id);
    if (pendingTrashIds.length > 0) {
      const trashRes = await trashLiveGmailMessages(accessToken, pendingTrashIds);
      trashRes.trashedIds.forEach((id) => {
        syncedIds.add(id);
        pushedCount++;
      });
      if (trashRes.authExpired) {
        authExpired = true;
      }
    }

    if (!authExpired) {
      const labelItems = pendingItems.filter((m) => m.gmailSyncPending !== 'trash');
      for (const item of labelItems) {
        const action =
          item.gmailSyncPending === 'star'
            ? { addLabelIds: ['STARRED', 'IMPORTANT'] }
            : item.gmailSyncPending === 'unstar'
              ? { removeLabelIds: ['STARRED'] }
              : item.gmailSyncPending === 'mark_read'
                ? { removeLabelIds: ['UNREAD'] }
                : item.gmailSyncPending === 'mark_unread'
                  ? { addLabelIds: ['UNREAD'] }
                  : { removeLabelIds: ['SPAM'], addLabelIds: ['INBOX'] };

        const modRes = await updateLiveGmailLabels(accessToken, item.id, action);
        if (modRes.ok) {
          pushedCount++;
          syncedIds.add(item.id);
        } else if (modRes.status === 401) {
          authExpired = true;
          break;
        }
      }
    }

    return { pushedCount, syncedIds, authExpired };
  };

  const handleScanInbox = async () => {
    if (scanning || analyzingRemaining) return;
    setScanning(true);

    try {
      const liveToken = getLiveAccessToken();
      let workingEmails = state.emails;
      let pushedCount = 0;
      let newFromGmail = 0;
      let removedFromGmail = 0;
      let gmailWarning = '';

      if (liveToken) {
        // 1. Push ALL pending local app changes (Star/Unstar, Spam Rescue, Trash/Delete) UP to real Gmail
        const pushRes = await pushPendingGmailChanges(liveToken, workingEmails);
        pushedCount = pushRes.pushedCount;
        const syncedIds = pushRes.syncedIds;
        if (pushRes.authExpired) {
          gmailWarning = 'Gmail session expired — tap Reconnect in Settings.';
        }

        if (syncedIds.size > 0) {
          workingEmails = workingEmails.map((m) =>
            syncedIds.has(m.id) ? { ...m, gmailSyncPending: null } : m
          );
        }

        // 2. Pull latest Gmail INBOX & merge TWO-WAY (reflecting Gmail-side deletions without wiping AI analysis)
        if (!gmailWarning) {
          const gmailRes = await fetchLiveGmailMessages(liveToken, 50);
          if (gmailRes.ok) {
            const mergeOpts = {
              isCompleteInbox: gmailRes.isCompleteInbox,
              pruneMissing: true,
            };
            const { merged, newCount, removedCount } = mergeGmailMessagesPreservingLocal(
              workingEmails,
              gmailRes.messages,
              mergeOpts
            );
            workingEmails = merged;
            newFromGmail = newCount;
            removedFromGmail = removedCount;
            setState((prev) => {
              const clearedPrev =
                syncedIds.size > 0
                  ? prev.emails.map((m) =>
                      syncedIds.has(m.id) ? { ...m, gmailSyncPending: null } : m
                    )
                  : prev.emails;
              const { merged: latestMerged } = mergeGmailMessagesPreservingLocal(
                clearedPrev,
                gmailRes.messages,
                mergeOpts
              );
              return {
                ...prev,
                emails: latestMerged,
                settings: { ...prev.settings, lastScanAt: new Date().toISOString() },
              };
            });
          } else {
            gmailWarning =
              gmailRes.status === 401
                ? 'Gmail session expired — tap Reconnect in Settings.'
                : gmailRes.error || 'Could not pull latest Gmail messages.';
            setState((prev) => ({
              ...prev,
              emails:
                syncedIds.size > 0
                  ? prev.emails.map((m) =>
                      syncedIds.has(m.id) ? { ...m, gmailSyncPending: null } : m
                    )
                  : prev.emails,
              settings: { ...prev.settings, lastScanAt: new Date().toISOString() },
            }));
          }
        } else if (syncedIds.size > 0) {
          setState((prev) => ({
            ...prev,
            emails: prev.emails.map((m) =>
              syncedIds.has(m.id) ? { ...m, gmailSyncPending: null } : m
            ),
            settings: { ...prev.settings, lastScanAt: new Date().toISOString() },
          }));
        }
      }

      // 3. Analyze any unanalyzed emails from the merged app data (never re-analyzes already-analyzed mail)
      const scopedEmails = workingEmails.filter((m) => {
        if (state.settings.mode === 'live' && isDemoEmail(m.id)) return false;
        if (accountFilter !== 'all' && m.accountLabel !== accountFilter) return false;
        return m.status === 'active' && m.category !== 'spam' && !m.aiAnalyzedAt;
      });

      let analyzedCount = 0;
      let engineLabel = '';
      let analyzeError = '';

      if (scopedEmails.length > 0) {
        const result = await runBatchAnalysis(scopedEmails.slice(0, batchSize), 'scan');
        analyzedCount = result.analyzedCount;
        engineLabel = result.engineLabel || 'AI';
        if (result.failed && result.errorMessage) {
          analyzeError = result.errorMessage;
        }
      } else {
        setState((prev) => ({
          ...prev,
          settings: { ...prev.settings, lastScanAt: new Date().toISOString() },
        }));
      }

      const parts: string[] = [];
      if (liveToken && !gmailWarning) {
        parts.push(newFromGmail > 0 ? `${newFromGmail} new from Gmail` : 'Gmail up to date');
        if (pushedCount > 0) parts.push(`${pushedCount} updated in Gmail`);
        if (removedFromGmail > 0) parts.push(`${removedFromGmail} removed from Gmail`);
      } else if (state.settings.mode === 'live' && !liveToken) {
        parts.push('Connect Gmail in Settings to sync live');
      }
      if (analyzedCount > 0) {
        parts.push(`${analyzedCount} analyzed (${engineLabel})`);
      } else if (!analyzeError && scopedEmails.length === 0) {
        parts.push('all emails analyzed');
      }

      if (gmailWarning) {
        showToast(`${gmailWarning}${analyzedCount > 0 ? ` (${analyzedCount} analyzed)` : ''}`);
      } else if (analyzeError && analyzedCount === 0) {
        showToast(`${parts.length ? `${parts.join(' · ')} · ` : ''}${analyzeError}`);
      } else {
        showToast(`Scan complete: ${parts.join(' · ')}.`);
      }
    } catch {
      showToast('Inbox scan failed. Please check your connection and retry.');
    } finally {
      setScanning(false);
    }
  };

  const handleAnalyzeRemainingEmails = async () => {
    if (analyzingRemaining || scanning) return;
    const unanalyzed = filteredEmails.filter(
      (m) => m.status === 'active' && m.category !== 'spam' && !m.aiAnalyzedAt && !m.isRead
    );

    if (unanalyzed.length === 0) {
      showToast('No new unanalyzed emails left.');
      return;
    }

    setAnalyzingRemaining(true);
    try {
      const { analyzedCount, failed, errorMessage, engineLabel } = await runBatchAnalysis(
        unanalyzed,
        'remaining'
      );
      if (failed && analyzedCount === 0) {
        showToast(errorMessage || 'Could not analyze remaining emails right now.');
      } else if (failed) {
        showToast(`Analyzed ${analyzedCount} email(s); paused: ${errorMessage || 'API limit reached'}.`);
      } else {
        showToast(
          `Analyzed ${analyzedCount} new email(s) with ${engineLabel || 'AI'} and moved to Inbox.`
        );
      }
    } catch {
      showToast('AI analysis failed. Please check your connection and retry.');
    } finally {
      setAnalyzingRemaining(false);
    }
  };

  const handleToggleRead = (emailId: string, nextRead: boolean) => {
    const isLive = emailId.startsWith('live-gm-');
    const pendingFlag: 'mark_read' | 'mark_unread' = nextRead ? 'mark_read' : 'mark_unread';

    setState((prev) => ({
      ...prev,
      emails: prev.emails.map((m) =>
        m.id === emailId
          ? {
              ...m,
              isRead: nextRead,
              gmailSyncPending: isLive ? pendingFlag : m.gmailSyncPending,
            }
          : m
      ),
    }));

    const liveToken = getLiveAccessToken();
    if (isLive && liveToken) {
      void updateLiveGmailLabels(
        liveToken,
        emailId,
        nextRead ? { removeLabelIds: ['UNREAD'] } : { addLabelIds: ['UNREAD'] }
      ).then((res) => {
        if (res.ok) {
          setState((prev) => ({
            ...prev,
            emails: prev.emails.map((m) =>
              m.id === emailId ? { ...m, gmailSyncPending: null } : m
            ),
          }));
          showToast(
            nextRead
              ? 'Marked as read & moved to Inbox (synced with Gmail).'
              : 'Marked as unread (synced with Gmail).'
          );
        } else {
          showToast(
            nextRead
              ? 'Marked as read locally — will sync with Gmail next scan.'
              : 'Marked as unread locally — will sync with Gmail next scan.'
          );
        }
      });
      return;
    }

    showToast(
      nextRead
        ? isLive
          ? 'Marked as read & moved to Inbox — queued for Gmail sync.'
          : 'Marked as read & moved to Inbox.'
        : 'Marked as unread.'
    );
  };

  const handleMarkAllRead = (emailIds: string[]) => {
    if (emailIds.length === 0) return;
    const idSet = new Set(emailIds);
    const liveIds = emailIds.filter((id) => id.startsWith('live-gm-'));

    setState((prev) => ({
      ...prev,
      emails: prev.emails.map((m) =>
        idSet.has(m.id)
          ? {
              ...m,
              isRead: true,
              gmailSyncPending: m.id.startsWith('live-gm-') ? 'mark_read' : m.gmailSyncPending,
            }
          : m
      ),
    }));

    const liveToken = getLiveAccessToken();
    if (liveIds.length > 0 && liveToken) {
      void (async () => {
        const synced = new Set<string>();
        let authExpired = false;
        for (const id of liveIds) {
          const res = await updateLiveGmailLabels(liveToken, id, { removeLabelIds: ['UNREAD'] });
          if (res.ok) synced.add(id);
          else if (res.status === 401) {
            authExpired = true;
            break;
          }
        }
        if (synced.size > 0) {
          setState((prev) => ({
            ...prev,
            emails: prev.emails.map((m) =>
              synced.has(m.id) ? { ...m, gmailSyncPending: null } : m
            ),
          }));
        }
        if (authExpired) {
          showToast('Marked read locally — reconnect Gmail to finish syncing.');
        } else {
          showToast(`Marked ${emailIds.length} email(s) as read & moved to Inbox.`);
        }
      })();
      return;
    }

    showToast(
      liveIds.length > 0
        ? `Marked ${emailIds.length} email(s) as read locally — queued for Gmail sync.`
        : `Marked ${emailIds.length} email(s) as read & moved to Inbox.`
    );
  };

  const handleSaveEmailExtraction = (emailId: string, extraction: EmailAiExtraction) => {
    const nowIso = new Date().toISOString();
    setState((prev) => ({
      ...prev,
      emails: prev.emails.map((m) =>
        m.id === emailId
          ? {
              ...m,
              aiExtraction: extraction,
              summary: extraction.summary || m.summary,
              aiAnalyzedAt: m.aiAnalyzedAt || nowIso,
            }
          : m
      ),
    }));
  };

  const handleToggleImportant = (emailId: string) => {
    const target = state.emails.find((m) => m.id === emailId);
    if (!target) return;
    const nextImportant = !target.isImportant;
    const isLive = emailId.startsWith('live-gm-');
    const pendingFlag: 'star' | 'unstar' = nextImportant ? 'star' : 'unstar';

    setState((prev) => ({
      ...prev,
      emails: prev.emails.map((m) =>
        m.id === emailId
          ? {
              ...m,
              isImportant: nextImportant,
              isClearedToDelete: nextImportant ? false : m.isClearedToDelete,
              gmailSyncPending: isLive ? pendingFlag : m.gmailSyncPending,
            }
          : m
      ),
    }));

    const liveToken = getLiveAccessToken();
    if (isLive && liveToken) {
      void updateLiveGmailLabels(
        liveToken,
        emailId,
        nextImportant
          ? { addLabelIds: ['STARRED', 'IMPORTANT'] }
          : { removeLabelIds: ['STARRED'] }
      ).then((res) => {
        if (res.ok) {
          setState((prev) => ({
            ...prev,
            emails: prev.emails.map((m) =>
              m.id === emailId ? { ...m, gmailSyncPending: null } : m
            ),
          }));
          showToast(nextImportant ? 'Starred in Pulse Desk & Gmail.' : 'Unstarred in Pulse Desk & Gmail.');
        }
      });
    }
  };

  const handleToggleClearDelete = (emailId: string) => {
    setState((prev) => ({
      ...prev,
      emails: prev.emails.map((m) =>
        m.id === emailId ? { ...m, isClearedToDelete: !m.isClearedToDelete } : m
      ),
    }));
  };

  const handleBulkQueuePromotions = () => {
    let added = 0;
    setState((prev) => ({
      ...prev,
      emails: prev.emails.map((m) => {
        if (
          m.status === 'active' &&
          !m.isImportant &&
          (m.category === 'promotion' || m.category === 'offer') &&
          !m.isClearedToDelete &&
          (accountFilter === 'all' || m.accountLabel === accountFilter)
        ) {
          added++;
          return { ...m, isClearedToDelete: true };
        }
        return m;
      }),
    }));
    showToast(
      added > 0 ? `Queued ${added} promotion(s) for review.` : 'All promos are already queued.'
    );
  };

  const handleConfirmTrashEmails = (emailIds: string[], recapText: string) => {
    const idSet = new Set(emailIds);
    const liveIds = emailIds.filter((id) => id.startsWith('live-gm-'));
    const liveToken = getLiveAccessToken();

    setState((prev) => ({
      ...prev,
      emails: prev.emails.map((m) =>
        idSet.has(m.id)
          ? {
              ...m,
              status: 'trashed',
              isClearedToDelete: false,
              gmailSyncPending: m.id.startsWith('live-gm-') ? 'trash' : m.gmailSyncPending,
            }
          : m
      ),
      cleanupLogs: [
        {
          id: `log-${Date.now()}`,
          accountLabel: accountFilter === 'all' ? 'personal' : accountFilter,
          executedAt: new Date().toISOString(),
          type: 'promotions_trash' as const,
          count: emailIds.length,
          summaryText: recapText,
        },
        ...prev.cleanupLogs,
      ].slice(0, 30),
    }));

    if (liveIds.length > 0 && liveToken) {
      void trashLiveGmailMessages(liveToken, liveIds).then(
        ({ trashedIds, failedCount, authExpired }) => {
          if (trashedIds.length > 0) {
            const doneSet = new Set(trashedIds);
            setState((prev) => ({
              ...prev,
              emails: prev.emails.map((m) =>
                doneSet.has(m.id) ? { ...m, gmailSyncPending: null } : m
              ),
            }));
          }
          if (authExpired) {
            showToast('Deleted locally — reconnect Gmail in Settings to push Trash.');
          } else if (failedCount > 0) {
            showToast(`${failedCount} email(s) queued — tap Scan Inbox to finish deleting in Gmail.`);
          } else {
            showToast(`Moved ${emailIds.length} email(s) to Trash in Pulse Desk & Gmail.`);
          }
        }
      );
      return;
    }

    showToast(
      liveIds.length > 0
        ? `Moved ${emailIds.length} email(s) locally — queued for Gmail Trash on next sync.`
        : `Moved ${emailIds.length} email(s) to Trash.`
    );
  };

  const handleRescueSpam = (emailId: string) => {
    const isLive = emailId.startsWith('live-gm-');
    setState((prev) => ({
      ...prev,
      emails: prev.emails.map((m) =>
        m.id === emailId
          ? {
              ...m,
              category: 'general',
              riskFlag: '',
              status: 'active',
              gmailSyncPending: isLive ? 'rescue_spam' : m.gmailSyncPending,
            }
          : m
      ),
      cleanupLogs: [
        {
          id: `log-${Date.now()}`,
          accountLabel: accountFilter === 'all' ? 'personal' : accountFilter,
          executedAt: new Date().toISOString(),
          type: 'spam_rescue' as const,
          count: 1,
          summaryText: 'Rescued 1 legitimate message back to Inbox.',
        },
        ...prev.cleanupLogs,
      ].slice(0, 30),
    }));

    const liveToken = getLiveAccessToken();
    if (isLive && liveToken) {
      void updateLiveGmailLabels(liveToken, emailId, {
        removeLabelIds: ['SPAM'],
        addLabelIds: ['INBOX'],
      }).then((res) => {
        if (res.ok) {
          setState((prev) => ({
            ...prev,
            emails: prev.emails.map((m) =>
              m.id === emailId ? { ...m, gmailSyncPending: null } : m
            ),
          }));
          showToast('Moved back to Inbox in Pulse Desk & Gmail.');
        } else {
          showToast('Moved locally — tap Scan Inbox to sync with Gmail.');
        }
      });
      return;
    }

    showToast(
      isLive
        ? 'Moved locally — reconnect or tap Scan Inbox to sync with Gmail.'
        : 'Moved message back to Inbox.'
    );
  };

  const handleConfirmDiscardSpam = (emailIds: string[]) => {
    const idSet = new Set(emailIds);
    const liveIds = emailIds.filter((id) => id.startsWith('live-gm-'));
    const liveToken = getLiveAccessToken();

    setState((prev) => ({
      ...prev,
      emails: prev.emails.map((m) =>
        idSet.has(m.id)
          ? {
              ...m,
              status: 'deleted',
              gmailSyncPending: m.id.startsWith('live-gm-') ? 'trash' : m.gmailSyncPending,
            }
          : m
      ),
      cleanupLogs: [
        {
          id: `log-${Date.now()}`,
          accountLabel: accountFilter === 'all' ? 'personal' : accountFilter,
          executedAt: new Date().toISOString(),
          type: 'spam_clear' as const,
          count: emailIds.length,
          summaryText: `Discarded ${emailIds.length} reviewed spam message(s).`,
        },
        ...prev.cleanupLogs,
      ].slice(0, 30),
    }));

    if (liveIds.length > 0 && liveToken) {
      void trashLiveGmailMessages(liveToken, liveIds).then(
        ({ trashedIds, failedCount, authExpired }) => {
          if (trashedIds.length > 0) {
            const doneSet = new Set(trashedIds);
            setState((prev) => ({
              ...prev,
              emails: prev.emails.map((m) =>
                doneSet.has(m.id) ? { ...m, gmailSyncPending: null } : m
              ),
            }));
          }
          if (authExpired) {
            showToast('Discarded locally — reconnect Gmail in Settings to remove from Gmail.');
          } else if (failedCount > 0) {
            showToast(`${failedCount} spam item(s) queued — tap Scan Inbox to sync with Gmail.`);
          } else {
            showToast(`Discarded ${emailIds.length} spam message(s) in Pulse Desk & Gmail.`);
          }
        }
      );
      return;
    }

    showToast(
      liveIds.length > 0
        ? `Discarded ${emailIds.length} spam item(s) locally — queued for Gmail Trash.`
        : `Discarded ${emailIds.length} spam message(s).`
    );
  };

  const handleAddSenderRule = (
    domain: string,
    action: 'always_important' | 'suggest_delete'
  ) => {
    setState((prev) => {
      if (prev.senderRules.some((r) => r.senderDomain === domain)) return prev;
      return {
        ...prev,
        senderRules: [
          {
            id: `rule-${Date.now()}`,
            accountLabel: accountFilter,
            senderDomain: domain,
            action,
            updatedAt: new Date().toISOString(),
          },
          ...prev.senderRules,
        ],
      };
    });
    showToast(`Saved rule for @${domain}.`);
  };

  const handleRemoveSenderRule = (ruleId: string) => {
    setState((prev) => ({
      ...prev,
      senderRules: prev.senderRules.filter((r) => r.id !== ruleId),
    }));
    showToast('Removed sender rule.');
  };

  const handleEventStatusChange = (eventId: string, status: LifecycleStatus) => {
    let updatedEvent: UnifiedEvent | null = null;
    setState((prev) => ({
      ...prev,
      events: prev.events.map((ev) => {
        if (ev.id !== eventId) return ev;
        updatedEvent = { ...ev, lifecycleStatus: status, updatedAt: new Date().toISOString() };
        return updatedEvent;
      }),
    }));
    if (updatedEvent) {
      void syncEventToCloud(updatedEvent).catch(() => {});
    }
    showToast(`Event updated to "${status}". Reminders adjusted.`);
  };

  const handleToggleStep = (eventId: string, stepId: string) => {
    setState((prev) => ({
      ...prev,
      events: prev.events.map((ev) =>
        ev.id === eventId
          ? {
              ...ev,
              actionSteps: ev.actionSteps.map((s) =>
                s.id === stepId ? { ...s, done: !s.done } : s
              ),
            }
          : ev
      ),
    }));
  };

  const handlePushToGoogleCalendar = (eventId: string) => {
    const targetEvent = state.events.find((e) => e.id === eventId);
    const liveToken = getLiveAccessToken();

    if (liveToken && targetEvent && !targetEvent.googleEventId) {
      void createLiveCalendarEvent(liveToken, targetEvent).then((res) => {
        if (!res.ok) {
          showToast(res.error || 'Could not push event to Google Calendar.');
          return;
        }
        let syncedLive: UnifiedEvent | null = null;
        setState((prev) => ({
          ...prev,
          events: prev.events.map((ev) => {
            if (ev.id !== eventId) return ev;
            syncedLive = {
              ...ev,
              syncedToGoogle: true,
              googleEventId: res.googleEventId || ev.googleEventId,
              updatedAt: new Date().toISOString(),
            };
            return syncedLive;
          }),
          settings: {
            ...prev.settings,
            googleCalendarLastSync: new Date().toISOString(),
          },
        }));
        if (syncedLive) {
          void syncEventToCloud(syncedLive).catch(() => {});
        }
        showToast('Event added live to your Google Calendar!');
      });
      return;
    }

    let syncedEvent: UnifiedEvent | null = null;
    setState((prev) => {
      const target = prev.events.find((e) => e.id === eventId);
      return {
        ...prev,
        events: prev.events.map((ev) => {
          if (ev.id !== eventId) return ev;
          syncedEvent = {
            ...ev,
            syncedToGoogle: true,
            googleEventId: ev.googleEventId || `gcal-${Date.now()}`,
            updatedAt: new Date().toISOString(),
          };
          return syncedEvent;
        }),
        cleanupLogs: target
          ? [
              {
                id: `log-${Date.now()}`,
                accountLabel: 'personal' as const,
                executedAt: new Date().toISOString(),
                type: 'calendar_sync' as const,
                count: 1,
                summaryText: `Synced "${target.title}" to Google Calendar with reminders.`,
              },
              ...prev.cleanupLogs,
            ].slice(0, 30)
          : prev.cleanupLogs,
        settings: {
          ...prev.settings,
          googleCalendarLastSync: new Date().toISOString(),
        },
      };
    });
    if (syncedEvent) {
      void syncEventToCloud(syncedEvent).catch(() => {});
    }
    showToast(liveToken ? 'Event already synced to Google Calendar.' : 'Synced event to Google Calendar (demo mode).');
  };

  const handleSyncLiveWorkspace = async (accessToken: string, silent = false) => {
    // 1. Push ALL pending local edits (Star/Unstar, Spam Rescue, Trash/Delete) UP to Gmail
    const { pushedCount, syncedIds, authExpired } = await pushPendingGmailChanges(
      accessToken,
      state.emails
    );
    if (authExpired) {
      if (!silent) showToast('Google session expired — tap Reconnect in Settings.');
      return;
    }

    // 2. Pull fresh Gmail INBOX (up to 50) & Google Calendar events in parallel
    const [gmailRes, calRes] = await Promise.all([
      fetchLiveGmailMessages(accessToken, 50),
      fetchLiveCalendarEvents(accessToken, 25),
    ]);

    let newEmailCount = 0;
    let removedEmailCount = 0;
    setState((prev) => {
      const clearedPrev =
        syncedIds.size > 0
          ? prev.emails.map((m) =>
              syncedIds.has(m.id) ? { ...m, gmailSyncPending: null } : m
            )
          : prev.emails;
      const mergedEmails = gmailRes.ok
        ? mergeGmailMessagesPreservingLocal(clearedPrev, gmailRes.messages, {
            isCompleteInbox: gmailRes.isCompleteInbox,
            pruneMissing: true,
          })
        : { merged: clearedPrev, newCount: 0, updatedCount: 0, removedCount: 0 };
      newEmailCount = mergedEmails.newCount;
      removedEmailCount = mergedEmails.removedCount;

      const eventMap = new Map(prev.events.map((e) => [e.id, e]));
      if (calRes.ok) {
        calRes.events.forEach((e) => eventMap.set(e.id, e));
      }
      return {
        ...prev,
        emails: mergedEmails.merged,
        events: Array.from(eventMap.values()),
        settings: {
          ...prev.settings,
          googleCalendarLastSync: calRes.ok ? new Date().toISOString() : prev.settings.googleCalendarLastSync,
          lastScanAt: gmailRes.ok ? new Date().toISOString() : prev.settings.lastScanAt,
        },
      };
    });

    if (silent) return;

    if (gmailRes.ok || calRes.ok) {
      const gmailText = gmailRes.ok
        ? `${gmailRes.messages.length} email(s) synced${newEmailCount > 0 ? ` (${newEmailCount} new)` : ''}`
        : 'Gmail unchanged';
      const pushedText = pushedCount > 0 ? ` · ${pushedCount} updated in Gmail` : '';
      const removedText = removedEmailCount > 0 ? ` · ${removedEmailCount} removed from Gmail` : '';
      showToast(
        `${gmailText}${pushedText}${removedText} · ${calRes.ok ? calRes.events.length : 0} calendar event(s).`
      );
    } else {
      showToast(gmailRes.error || calRes.error || 'Could not pull live Gmail/Calendar data yet.');
    }
  };

  // Silently sync Gmail & Calendar once on load whenever a valid persisted token already exists
  useEffect(() => {
    if (autoSyncedRef.current) return;
    if (state.settings.mode !== 'live') return;
    const savedToken = getLiveAccessToken();
    if (!savedToken) return;
    autoSyncedRef.current = true;
    void handleSyncLiveWorkspace(savedToken, true);
  }, [state.settings.mode]);

  const handleSyncGoogleCalendar = () => {
    const liveToken = getLiveAccessToken();
    if (liveToken) {
      void fetchLiveCalendarEvents(liveToken, 25).then((res) => {
        if (!res.ok) {
          showToast(res.error || 'Google Calendar sync failed.');
          return;
        }
        setState((prev) => {
          const eventMap = new Map(prev.events.map((e) => [e.id, e]));
          res.events.forEach((e) => eventMap.set(e.id, e));
          return {
            ...prev,
            events: Array.from(eventMap.values()),
            settings: {
              ...prev.settings,
              googleCalendarLastSync: new Date().toISOString(),
            },
          };
        });
        showToast(`Synced ${res.events.length} live Google Calendar event(s).`);
      });
      return;
    }

    setState((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        googleCalendarLastSync: new Date().toISOString(),
      },
    }));
    showToast('Google Calendar events refreshed.');
  };

  const handleSaveCapturedEvent = (event: UnifiedEvent, syncGoogle: boolean) => {
    setState((prev) => ({
      ...prev,
      events: [event, ...prev.events],
      cleanupLogs: syncGoogle
        ? [
            {
              id: `log-${Date.now()}`,
              accountLabel: 'personal' as const,
              executedAt: new Date().toISOString(),
              type: 'calendar_sync' as const,
              count: 1,
              summaryText: `Captured "${event.title}" from WhatsApp and synced to Google Calendar.`,
            },
            ...prev.cleanupLogs,
          ].slice(0, 30)
        : prev.cleanupLogs,
    }));
    void syncEventToCloud(event).catch(() => {});
    showToast(
      syncGoogle
        ? 'Event saved and queued for Google Calendar!'
        : 'Event saved to your In-App Calendar!'
    );
  };

  const handleDeleteEvent = (eventId: string) => {
    setState((prev) => ({
      ...prev,
      events: prev.events.filter((e) => e.id !== eventId),
    }));
    showToast('Event deleted from calendar.');
  };

  const handleNotificationAction = (
    id: string,
    nextState: 'snoozed' | 'dismissed' | 'done'
  ) => {
    setState((prev) => ({
      ...prev,
      notificationOverrides: {
        ...prev.notificationOverrides,
        [id]: nextState,
      },
    }));
  };

  const handleUpdateSettings = (patch: Partial<AppSettings>) => {
    setState((prev) => ({
      ...prev,
      settings: { ...prev.settings, ...patch },
    }));
  };

  const handleResetDemo = () => {
    const fresh = resetAppState();
    setState(fresh);
    setAccountFilter('all');
    showToast('Demo dataset restored.');
  };

  const ownerEmail = user.email || 'dubbakasathwik@gmail.com';

  return (
    <div className="flex min-h-screen w-full max-w-full overflow-x-clip bg-[#F8FAFC] text-slate-900">
      <Sidebar
        activePage={activePage}
        onSelectPage={setActivePage}
        accountFilter={accountFilter}
        onAccountFilterChange={setAccountFilter}
        accounts={state.accounts}
        activeNotificationCount={activeNotifCount}
        cleanupCount={cleanupCount}
        mode={state.settings.mode}
        ownerEmail={ownerEmail}
        onSignOut={onSignOut}
        onOpenNotifications={() => setNotificationsOpen(true)}
      />

      <div className="flex min-w-0 w-full flex-1 flex-col overflow-x-clip">
        <header className="sticky top-0 z-30 flex h-12 items-center justify-between gap-2 border-b border-slate-200 bg-white/95 px-3 backdrop-blur-md lg:h-16 lg:gap-4 lg:px-8">
          <div className="flex min-w-0 items-center gap-2 lg:gap-3">
            <img src="/icon.svg" alt="Pulse Desk" className="h-6 w-6 shrink-0 rounded-md lg:hidden" />
            <span className="truncate font-display text-sm font-bold text-slate-900 lg:text-base">
              {PAGE_TITLES[activePage]}
            </span>
            <span className="hidden text-xs text-slate-500 sm:inline">
              · {state.settings.mode === 'demo' ? 'Demo Mode' : 'Live Mode'}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 lg:gap-2">
            <button
              type="button"
              onClick={() => setNotificationsOpen(true)}
              className="flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-[#FEF8DF] lg:min-h-[38px] lg:gap-1.5 lg:rounded-xl lg:px-3 lg:py-1.5"
              aria-label="Open dynamic reminders"
            >
              <Bell className="h-3.5 w-3.5 text-[#218DAE] lg:h-4 lg:w-4" />
              <span className="font-mono font-semibold tabular-nums">{activeNotifCount}</span>
            </button>
            <button
              type="button"
              onClick={() => setActivePage('settings')}
              className={`flex h-[34px] w-[34px] items-center justify-center rounded-lg border transition-colors lg:hidden ${
                activePage === 'settings'
                  ? 'border-[#218DAE] bg-[#E6F7FB] text-[#166B87]'
                  : 'border-slate-200 bg-white text-slate-600'
              }`}
              aria-label="Open settings and diagnostics"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          </div>
          {scanning && (
            <div className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-[#E6F7FB]">
              <div className="animate-progress-bar h-full w-1/3 rounded-full bg-gradient-to-r from-[#218DAE] via-[#2BBBD7] to-[#FFD758]" />
            </div>
          )}
        </header>

        <main className="mx-auto w-full min-w-0 max-w-[1220px] flex-1 px-3 pb-20 pt-3 sm:px-4 sm:pt-5 lg:px-8 lg:pb-10 lg:pt-7">
          <div key={activePage} className="animate-page-in">
            {activePage === 'briefing' && (
              <BriefingView
                emails={filteredEmails}
                events={filteredEvents}
                accountFilter={accountFilter}
                lastBriefText={state.settings.lastBriefText}
                lastScanAt={state.settings.lastScanAt}
                eventMorningTime={state.settings.eventMorningTime}
                eventEveningTime={state.settings.eventEveningTime}
                scanning={scanning}
                onScanInbox={handleScanInbox}
                onNavigate={setActivePage}
                onToggleImportant={handleToggleImportant}
                onToggleClearDelete={handleToggleClearDelete}
                onOpenNotifications={() => setNotificationsOpen(true)}
              />
            )}

            {activePage === 'inbox' && (
              <InboxCleanupView
                emails={filteredEmails}
                senderRules={visibleState.senderRules}
                lastBriefText={state.settings.lastBriefText}
                onToggleImportant={handleToggleImportant}
                onToggleRead={handleToggleRead}
                onMarkAllRead={handleMarkAllRead}
                onToggleClearDelete={handleToggleClearDelete}
                onBulkQueuePromotions={handleBulkQueuePromotions}
                onConfirmTrashEmails={handleConfirmTrashEmails}
                onRescueSpam={handleRescueSpam}
                onConfirmDiscardSpam={handleConfirmDiscardSpam}
                onAddSenderRule={handleAddSenderRule}
                analyzingRemaining={analyzingRemaining}
                batchSize={batchSize}
                onAnalyzeRemaining={handleAnalyzeRemainingEmails}
                onSaveEmailExtraction={handleSaveEmailExtraction}
              />
            )}

            {activePage === 'calendar' && (
              <CalendarView
                events={filteredEvents}
                lastSyncIso={state.settings.googleCalendarLastSync}
                onSyncGoogleCalendar={handleSyncGoogleCalendar}
                onEventStatusChange={handleEventStatusChange}
                onToggleStep={handleToggleStep}
                onPushToGoogleCalendar={handlePushToGoogleCalendar}
              />
            )}

            {activePage === 'capture' && (
              <EventCaptureView
                existingEvents={visibleState.events}
                onSaveEvent={handleSaveCapturedEvent}
                defaultLead5Days={state.settings.defaultLead5Days}
                defaultLead3Days={state.settings.defaultLead3Days}
                defaultDailyReminder={state.settings.defaultDailyReminder}
              />
            )}

            {activePage === 'events' && (
              <EventsTrackerView
                events={filteredEvents}
                onEventStatusChange={handleEventStatusChange}
                onToggleStep={handleToggleStep}
                onPushToGoogleCalendar={handlePushToGoogleCalendar}
                onDeleteEvent={handleDeleteEvent}
              />
            )}

            {activePage === 'settings' && (
              <SettingsDiagnosticsView
                state={visibleState}
                ownerEmail={ownerEmail}
                onSignOut={onSignOut}
                onUpdateSettings={handleUpdateSettings}
                onAddSenderRule={handleAddSenderRule}
                onRemoveSenderRule={handleRemoveSenderRule}
                onResetDemo={handleResetDemo}
                onSyncLiveWorkspace={handleSyncLiveWorkspace}
                onNotifyToast={showToast}
              />
            )}
          </div>
        </main>
      </div>

      <NotificationsDrawer
        open={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
        notifications={notifications}
        onNotificationAction={handleNotificationAction}
        onEventStatusChange={handleEventStatusChange}
        onNavigate={setActivePage}
        eventMorningTime={state.settings.eventMorningTime}
        eventEveningTime={state.settings.eventEveningTime}
      />

      {toast && (
        <div
          role="status"
          className="animate-fade-up fixed bottom-[68px] left-1/2 z-50 w-[calc(100vw-24px)] max-w-md -translate-x-1/2 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-center text-xs leading-relaxed font-medium text-white shadow-lg [overflow-wrap:anywhere] lg:bottom-6"
        >
          {toast}
        </div>
      )}

      {bootPhase !== 'done' && (
        <div
          aria-hidden={bootPhase === 'leaving'}
          className={`fixed inset-0 z-[100] flex flex-col items-center justify-center bg-gradient-to-br from-[#F8FAFC] via-white to-[#E6F7FB] transition-opacity duration-300 ${
            bootPhase === 'leaving' ? 'pointer-events-none opacity-0' : 'opacity-100'
          }`}
        >
          <div className="flex flex-col items-center gap-4 px-6 text-center">
            <div className="animate-float flex h-16 w-16 items-center justify-center rounded-2xl border border-[#2BBBD7]/30 bg-white shadow-lg shadow-[#218DAE]/15">
              <img src="/icon.svg" alt="Pulse Desk" className="h-12 w-12 rounded-xl" />
            </div>
            <div>
              <p className="font-display text-xl font-bold tracking-tight text-slate-900">
                Pulse Desk
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Unlocking your private inbox &amp; calendar...
              </p>
            </div>
            <div className="h-1.5 w-44 overflow-hidden rounded-full bg-slate-200/80">
              <div className="animate-progress-bar h-full w-2/5 rounded-full bg-gradient-to-r from-[#166B87] via-[#2BBBD7] to-[#FFD758]" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthGate>
        {(user, onSignOut) => (
          <PulseDeskWorkspace user={user} onSignOut={() => void onSignOut()} />
        )}
      </AuthGate>
    </ErrorBoundary>
  );
}

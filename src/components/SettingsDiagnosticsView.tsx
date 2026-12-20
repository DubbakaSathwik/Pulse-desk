import React, { useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RefreshCw,
  Bell,
  Database,
  Mail,
  CalendarDays,
  Sparkles,
  Server,
  Smartphone,
  Trash2,
  RotateCcw,
  Plus,
  ShieldCheck,
  LogOut,
  Download,
  BellOff,
} from 'lucide-react';
import type {
  AppSettings,
  AppState,
  CleanupLog,
  DiagnosticCheck,
  SenderRule,
} from '../types';
import { getStorageDiagnostics, formatDateShort, formatTimeShort } from '../lib/store';
import {
  WORKSPACE_SCOPES,
  getLiveAccessToken,
  getLiveTokenStatus,
  testBrowserNotifications,
} from '../lib/workspaceConfig';
import {
  ALLOWED_OWNER_EMAIL,
  FIREBASE_DATABASE_ID,
  FIREBASE_PROJECT_ID,
  FIREBASE_VAPID_KEY,
  apiFetch,
  connectGoogleWorkspace,
  disableNotificationsOnThisDevice,
  enableNotificationsOnThisDevice,
  getDefaultDeviceLabel,
  getOrCreateDeviceId,
  isFirestoreReachable,
  listUserDevices,
  removeUserDevice,
  testConnection,
  type RegisteredDeviceRecord,
} from '../lib/firebase';
import { probeCalendarApi, probeGmailApi } from '../lib/workspaceApi';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { ConfirmModal } from './ConfirmModal';

interface SettingsDiagnosticsViewProps {
  state: AppState;
  ownerEmail: string;
  onSignOut: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onAddSenderRule: (domain: string, action: 'always_important' | 'suggest_delete') => void;
  onRemoveSenderRule: (ruleId: string) => void;
  onResetDemo: () => void;
  onSyncLiveWorkspace?: (accessToken: string) => Promise<void>;
  onNotifyToast: (msg: string) => void;
}

const initialChecks: DiagnosticCheck[] = [
  { id: 'auth', name: 'Owner Lock (Firebase Auth)', status: 'idle', summary: 'Not checked yet', detail: `Restricted exclusively to ${ALLOWED_OWNER_EMAIL}.` },
  { id: 'server', name: 'Express Backend Server', status: 'idle', summary: 'Not checked yet', detail: 'Checks /api/health endpoint and owner-lock verification.' },
  { id: 'gemini', name: '1st · Gemini AI API (Primary)', status: 'idle', summary: 'Not checked yet', detail: 'Sends a live authenticated probe to /api/diagnose/ai.' },
  { id: 'nvidia_primary', name: '2nd · NVIDIA AI API (Fallback 1)', status: 'idle', summary: 'Not checked yet', detail: 'Tests NVIDIA_API_KEY on both Chat & Rerank endpoints.' },
  { id: 'nvidia_fallback', name: '3rd · NVIDIA AI API (Fallback 2)', status: 'idle', summary: 'Not checked yet', detail: 'Tests NVIDIA_API_KEY_FALLBACK for automatic failover.' },
  { id: 'firebase_db', name: 'Cloud Firestore Database', status: 'idle', summary: 'Not checked yet', detail: `Verifies owner-scoped persistence (${FIREBASE_DATABASE_ID}).` },
  { id: 'fcm', name: 'Firebase Notifications (FCM)', status: 'idle', summary: 'Not checked yet', detail: 'Checks notification permission, service worker, and Web Push VAPID key.' },
  { id: 'gmail', name: 'Gmail API Readiness', status: 'idle', summary: 'Not checked yet', detail: 'Validates gmail.modify scope & token state.' },
  { id: 'calendar', name: 'Google Calendar API Readiness', status: 'idle', summary: 'Not checked yet', detail: 'Validates calendar.events scope & token state.' },
  { id: 'database', name: 'Local Browser Cache', status: 'idle', summary: 'Not checked yet', detail: 'Checks local storage cache & record counts.' },
];

export const SettingsDiagnosticsView: React.FC<SettingsDiagnosticsViewProps> = ({
  state,
  ownerEmail,
  onSignOut,
  onUpdateSettings,
  onAddSenderRule,
  onRemoveSenderRule,
  onResetDemo,
  onSyncLiveWorkspace,
  onNotifyToast,
}) => {
  const [tab, setTab] = useState<'devices' | 'schedule' | 'diagnostics' | 'connections'>('devices');
  const [checks, setChecks] = useState<DiagnosticCheck[]>(initialChecks);
  const [runningDiag, setRunningDiag] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);

  const [deviceLabel, setDeviceLabel] = useState(getDefaultDeviceLabel);
  const [devices, setDevices] = useState<RegisteredDeviceRecord[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [notifBusy, setNotifBusy] = useState(false);

  const [newRuleDomain, setNewRuleDomain] = useState('');
  const [newRuleAction, setNewRuleAction] = useState<'always_important' | 'suggest_delete'>('suggest_delete');

  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const { settings } = state;
  const currentDeviceId = getOrCreateDeviceId();
  const currentDeviceRecord = devices.find((d) => d.id === currentDeviceId);

  const loadDevices = async () => {
    setDevicesLoading(true);
    try {
      const list = await listUserDevices();
      setDevices(list);
    } catch {
      // Errors surfaced safely through Firestore logger
    } finally {
      setDevicesLoading(false);
    }
  };

  useEffect(() => {
    void loadDevices();
  }, []);

  const handleEnableThisDevice = async () => {
    setNotifBusy(true);
    try {
      const res = await enableNotificationsOnThisDevice(deviceLabel);
      onUpdateSettings({ browserNotificationsEnabled: res.ok });
      onNotifyToast(res.message);
      await loadDevices();
    } catch (err) {
      onNotifyToast(
        err instanceof Error ? err.message : 'Could not enable notifications on this device.'
      );
    } finally {
      setNotifBusy(false);
    }
  };

  const handleDisableThisDevice = async () => {
    setNotifBusy(true);
    try {
      await disableNotificationsOnThisDevice();
      onUpdateSettings({ browserNotificationsEnabled: false });
      onNotifyToast('Notifications turned off for this device.');
      await loadDevices();
    } finally {
      setNotifBusy(false);
    }
  };

  const handleRemoveDevice = async (id: string) => {
    try {
      await removeUserDevice(id);
      setDevices((prev) => prev.filter((d) => d.id !== id));
      onNotifyToast('Removed device.');
    } catch {
      onNotifyToast('Could not remove device.');
    }
  };

  const runDiagnostics = async () => {
    setRunningDiag(true);
    setChecks((prev) => prev.map((c) => ({ ...c, status: 'checking', summary: 'Checking...' })));

    const results: DiagnosticCheck[] = [];

    // 1. Firebase Auth Owner Lock
    results.push({
      id: 'auth',
      name: 'Owner Lock (Firebase Auth)',
      status: ownerEmail.toLowerCase() === ALLOWED_OWNER_EMAIL ? 'ok' : 'error',
      summary: 'Verified owner active',
      detail: `Signed in as ${ownerEmail}. All other Google accounts are denied by UI, Firestore Rules, and server token verification.`,
    });

    // 2. Server health
    let serverGeminiConfigured = false;
    let serverNvidiaPrimaryConfigured = false;
    let serverNvidiaFallbackConfigured = false;
    try {
      const t0 = performance.now();
      const res = await fetch('/api/health');
      const latency = Math.round(performance.now() - t0);
      const data = await res.json();
      serverGeminiConfigured = Boolean(data.geminiConfigured);
      serverNvidiaPrimaryConfigured = Boolean(data.nvidiaConfigured);
      serverNvidiaFallbackConfigured = Boolean(data.nvidiaFallbackConfigured);
      const chainLabel = Array.isArray(data.aiPriorityChain) && data.aiPriorityChain.length > 0
        ? data.aiPriorityChain.join(' → ')
        : 'none configured';
      results.push({
        id: 'server',
        name: 'Express Backend Server',
        status: res.ok && data.ok && data.ownerLockActive ? 'ok' : 'warn',
        summary: res.ok ? `Healthy · Owner Lock ${data.ownerLockActive ? 'ON' : 'OFF'}` : `HTTP ${res.status}`,
        detail: `Node ${data.nodeVersion} · Project ${data.firebaseProjectId || FIREBASE_PROJECT_ID} (${data.firebaseSource === 'secrets' ? 'Custom Secrets' : 'Managed'}) · AI chain: ${chainLabel}`,
        latencyMs: latency,
      });
    } catch (err) {
      results.push({
        id: 'server',
        name: 'Express Backend Server',
        status: 'error',
        summary: 'Unreachable',
        detail: err instanceof Error ? err.message : 'Failed to connect to /api/health.',
      });
    }

    // 3. Gemini AI authenticated probe (1st preference)
    try {
      const res = await apiFetch('/api/diagnose/ai', { method: 'POST' });
      const data = await res.json();
      if (res.ok && data.ok) {
        results.push({
          id: 'gemini',
          name: '1st · Gemini AI API (Primary)',
          status: 'ok',
          summary: `Connected (${data.model || 'gemini'})`,
          detail: `Live reply: "${data.reply}" · Automatic failover to NVIDIA on any error or rate limit.`,
          latencyMs: data.latencyMs,
        });
      } else {
        results.push({
          id: 'gemini',
          name: '1st · Gemini AI API (Primary)',
          status: serverGeminiConfigured ? 'error' : 'warn',
          summary: serverGeminiConfigured ? 'Rate limited / error' : 'Key not configured',
          detail: `${data.error || 'Check GEMINI_API_KEY in Settings > Secrets.'}${serverNvidiaPrimaryConfigured || serverNvidiaFallbackConfigured ? ' Requests automatically shift to NVIDIA fallback.' : ''}`,
          latencyMs: data.latencyMs,
        });
      }
    } catch (err) {
      results.push({
        id: 'gemini',
        name: '1st · Gemini AI API (Primary)',
        status: 'error',
        summary: 'Probe failed',
        detail: err instanceof Error ? err.message : 'Could not reach /api/diagnose/ai.',
      });
    }

    // 3b & 3c. NVIDIA Fallback 1 & Fallback 2 live probes (in parallel)
    const probeNvidiaSlot = async (
      slot: 'primary' | 'fallback',
      id: string,
      name: string,
      configuredHint: boolean
    ): Promise<DiagnosticCheck> => {
      try {
        const res = await apiFetch('/api/diagnose/nvidia', {
          method: 'POST',
          body: JSON.stringify({ slot }),
        });
        const data = await res.json();
        if (res.ok && data.ok) {
          return {
            id,
            name,
            status: data.partial ? 'warn' : 'ok',
            summary: data.summary || 'Connected & verified',
            detail: data.detail || 'NVIDIA endpoints verified.',
            latencyMs: data.latencyMs,
          };
        }
        return {
          id,
          name,
          status: data.keyConfigured === false || !configuredHint ? 'warn' : 'error',
          summary: data.summary || (configuredHint ? 'API call failed' : 'Key not configured'),
          detail: data.detail || `Add ${slot === 'primary' ? 'NVIDIA_API_KEY' : 'NVIDIA_API_KEY_FALLBACK'} in AI Studio Secrets.`,
          latencyMs: data.latencyMs,
        };
      } catch (err) {
        return {
          id,
          name,
          status: 'error',
          summary: 'Probe failed',
          detail: err instanceof Error ? err.message : 'Could not reach /api/diagnose/nvidia.',
        };
      }
    };

    const [nvidiaPrimaryRes, nvidiaFallbackRes] = await Promise.all([
      probeNvidiaSlot('primary', 'nvidia_primary', '2nd · NVIDIA AI API (Fallback 1)', serverNvidiaPrimaryConfigured),
      probeNvidiaSlot('fallback', 'nvidia_fallback', '3rd · NVIDIA AI API (Fallback 2)', serverNvidiaFallbackConfigured),
    ]);
    results.push(nvidiaPrimaryRes, nvidiaFallbackRes);

    // 4. Cloud Firestore check (re-probes connectivity when user runs diagnostics)
    try {
      const t0 = performance.now();
      const reachable = await testConnection(true);
      if (!reachable) {
        results.push({
          id: 'firebase_db',
          name: 'Cloud Firestore Database',
          status: 'warn',
          summary: 'Not enabled / offline',
          detail: `Cloud Firestore API or (${FIREBASE_DATABASE_ID}) DB isn't enabled on "${FIREBASE_PROJECT_ID}" yet. Enable it in Firebase Console → Firestore Database. Local storage is active meanwhile.`,
        });
      } else {
        const devList = await listUserDevices();
        const latency = Math.round(performance.now() - t0);
        setDevices(devList);
        if (isFirestoreReachable() === false) {
          results.push({
            id: 'firebase_db',
            name: 'Cloud Firestore Database',
            status: 'warn',
            summary: 'Offline / unavailable',
            detail: `Unable to reach Firestore on "${FIREBASE_PROJECT_ID}". Check Firestore API & rules in Firebase Console.`,
          });
        } else {
          results.push({
            id: 'firebase_db',
            name: 'Cloud Firestore Database',
            status: 'ok',
            summary: `Connected · ${devList.length} device(s)`,
            detail: `Project ${FIREBASE_PROJECT_ID} · Database ${FIREBASE_DATABASE_ID} · Single-owner rules enforced.`,
            latencyMs: latency,
          });
        }
      }
    } catch (err) {
      results.push({
        id: 'firebase_db',
        name: 'Cloud Firestore Database',
        status: 'error',
        summary: 'Read/write error',
        detail: err instanceof Error ? err.message : 'Could not reach Firestore.',
      });
    }

    // 5. Firebase Cloud Messaging / Notifications
    const notif = testBrowserNotifications();
    const manifestPresent = Boolean(document.querySelector('link[rel="manifest"]'));
    const hasVapid = Boolean(FIREBASE_VAPID_KEY);
    results.push({
      id: 'fcm',
      name: 'Firebase Notifications (FCM)',
      status:
        notif.permission === 'granted' && hasVapid
          ? 'ok'
          : notif.permission === 'granted'
            ? 'warn'
            : 'warn',
      summary: hasVapid
        ? `Key set · Permission: ${notif.permission}`
        : `Permission: ${notif.permission} · VAPID key optional`,
      detail: hasVapid
        ? 'Background Firebase push ready for registered devices.'
        : 'Browser alerts work now. Add VITE_FIREBASE_VAPID_KEY from Firebase Console → Cloud Messaging for closed-app background pushes.',
    });

    // 6. Gmail API Live Probe
    const liveToken = getLiveAccessToken();
    if (liveToken) {
      const gmProbe = await probeGmailApi(liveToken);
      results.push({
        id: 'gmail',
        name: 'Gmail API Readiness',
        status: gmProbe.ok ? 'ok' : gmProbe.status === 403 ? 'warn' : 'error',
        summary: gmProbe.summary,
        detail:
          !gmProbe.ok && gmProbe.status === 403
            ? `${gmProbe.detail} (Enable Gmail API in Google Cloud Console for project "${FIREBASE_PROJECT_ID}".)`
            : gmProbe.detail,
        latencyMs: gmProbe.latencyMs,
      });

      const calProbe = await probeCalendarApi(liveToken);
      results.push({
        id: 'calendar',
        name: 'Google Calendar API Readiness',
        status: calProbe.ok ? 'ok' : calProbe.status === 403 ? 'warn' : 'error',
        summary: calProbe.summary,
        detail:
          !calProbe.ok && calProbe.status === 403
            ? `${calProbe.detail} (Enable Google Calendar API in Google Cloud Console for project "${FIREBASE_PROJECT_ID}".)`
            : calProbe.detail,
        latencyMs: calProbe.latencyMs,
      });
    } else {
      results.push({
        id: 'gmail',
        name: 'Gmail API Readiness',
        status: 'warn',
        summary: 'Tap "Connect Gmail & Calendar"',
        detail: `Scope ready: ${WORKSPACE_SCOPES[0]} · Authorize once per session to read live mail.`,
      });
      results.push({
        id: 'calendar',
        name: 'Google Calendar API Readiness',
        status: 'warn',
        summary: 'Tap "Connect Gmail & Calendar"',
        detail: `Scope ready: ${WORKSPACE_SCOPES[1]} · Authorize once per session to sync live events.`,
      });
    }

    // 8. Local Storage Cache
    const storage = getStorageDiagnostics();
    results.push({
      id: 'database',
      name: 'Local Browser Cache',
      status: storage.available && manifestPresent ? 'ok' : 'warn',
      summary: storage.available ? `Healthy · ${storage.kbUsed} KB` : 'Unavailable',
      detail: `${state.emails.length} emails · ${state.events.length} events · PWA Manifest: ${manifestPresent ? 'Ready' : 'Missing'}.`,
    });

    setChecks(results);
    setRunningDiag(false);
    onNotifyToast('Diagnostics complete.');
  };

  const handleRuleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newRuleDomain.trim().replace(/^@/, '').toLowerCase();
    if (!cleaned || !cleaned.includes('.')) {
      onNotifyToast('Enter a valid domain like example.com');
      return;
    }
    onAddSenderRule(cleaned, newRuleAction);
    setNewRuleDomain('');
  };

  const renderStatusIcon = (status: DiagnosticCheck['status']) => {
    if (status === 'checking') return <RefreshCw className="h-4 w-4 animate-spin text-[#218DAE]" />;
    if (status === 'ok') return <CheckCircle2 className="h-4 w-4 text-emerald-700" />;
    if (status === 'warn') return <AlertTriangle className="h-4 w-4 text-amber-700" />;
    if (status === 'error') return <XCircle className="h-4 w-4 text-red-700" />;
    return <Activity className="h-4 w-4 text-slate-400" />;
  };

  const renderCheckIcon = (id: string) => {
    if (id === 'auth') return <ShieldCheck className="h-4 w-4 text-[#166B87]" />;
    if (id === 'server') return <Server className="h-4 w-4 text-[#166B87]" />;
    if (id === 'gemini' || id === 'nvidia_primary' || id === 'nvidia_fallback') {
      return <Sparkles className="h-4 w-4 text-[#166B87]" />;
    }
    if (id === 'firebase_db' || id === 'database') return <Database className="h-4 w-4 text-[#166B87]" />;
    if (id === 'gmail') return <Mail className="h-4 w-4 text-[#166B87]" />;
    if (id === 'calendar') return <CalendarDays className="h-4 w-4 text-[#166B87]" />;
    return <Bell className="h-4 w-4 text-[#166B87]" />;
  };

  return (
    <div className="animate-page-in space-y-4 sm:space-y-6">
      {/* Header & Single-Line Tabs */}
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between md:gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            Settings &amp; Diagnostics
          </h1>
          <p className="mt-0.5 text-xs text-slate-600 sm:mt-1 sm:text-sm">
            Enable notifications for this mobile device, manage reminders, and verify owner security &amp; Firebase health.
          </p>
        </div>

        <div className="flex flex-nowrap items-center gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1">
          {([
            ['devices', 'Devices'],
            ['schedule', 'Schedule'],
            ['diagnostics', 'Diagnostics'],
            ['connections', 'Setup'],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`min-h-[34px] shrink-0 rounded-lg px-3 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap sm:min-h-[36px] sm:px-3.5 sm:text-xs ${
                tab === id
                  ? 'bg-white text-[#166B87] shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* NEW: This Device & Mobile Firebase Notifications Tab */}
      {tab === 'devices' && (
        <div className="grid gap-4 sm:gap-6 lg:grid-cols-2">
          <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#E6F7FB] text-[#166B87]">
                  <Smartphone className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Notifications on This Device
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Turn on mobile or browser alerts specifically for this phone or computer.
                  </p>
                </div>
              </div>
            </div>

            <label className="block text-xs font-medium text-slate-700">
              Device Name
              <input
                type="text"
                value={deviceLabel}
                maxLength={80}
                onChange={(e) => setDeviceLabel(e.target.value)}
                placeholder="My Android Phone"
                className="mt-1.5 min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#218DAE] focus:bg-white focus:outline-none"
              />
            </label>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-700 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-800">This Device Status</span>
                <span
                  className={`font-semibold ${
                    currentDeviceRecord?.notificationsEnabled
                      ? 'text-emerald-700'
                      : 'text-slate-500'
                  }`}
                >
                  {currentDeviceRecord?.notificationsEnabled
                    ? currentDeviceRecord.pushMode === 'fcm'
                      ? 'Firebase Push Active'
                      : 'Browser Alerts Active'
                    : 'Not Enabled'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Firebase Web Push Key</span>
                <span className={FIREBASE_VAPID_KEY ? 'font-medium text-emerald-700' : 'font-medium text-amber-800'}>
                  {FIREBASE_VAPID_KEY ? 'Configured' : 'Pending VAPID Key'}
                </span>
              </div>
              {!FIREBASE_VAPID_KEY && (
                <p className="pt-1 text-[11px] leading-relaxed text-slate-600">
                  Browser &amp; foreground alerts work right away. For closed-app Firebase push notifications, copy your Web Push certificate key from{' '}
                  <strong>Firebase Console → Project Settings → Cloud Messaging → Web Push certificates</strong> and set{' '}
                  <span className="font-mono">VITE_FIREBASE_VAPID_KEY</span> in environment settings.
                </p>
              )}
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={handleEnableThisDevice}
                disabled={notifBusy}
                className="flex min-h-[42px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#166B87] px-4 text-xs font-semibold text-white hover:bg-[#12586F] disabled:opacity-60 sm:text-sm"
              >
                <Bell className="h-4 w-4 shrink-0" />
                {notifBusy
                  ? 'Enabling...'
                  : currentDeviceRecord?.notificationsEnabled
                    ? 'Refresh & Test Alert'
                    : 'Enable Notifications on This Device'}
              </button>

              {currentDeviceRecord?.notificationsEnabled && (
                <button
                  type="button"
                  onClick={handleDisableThisDevice}
                  disabled={notifBusy}
                  className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <BellOff className="h-4 w-4 shrink-0" />
                  Turn Off
                </button>
              )}
            </div>
          </section>

          {/* Registered Devices List + Install App */}
          <div className="space-y-4 sm:space-y-6">
            <section className="rounded-2xl border border-slate-200 bg-white">
              <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3.5 sm:px-5">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 sm:text-base">
                    Registered Devices ({devices.length})
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Saved privately in Firestore for {ownerEmail}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadDevices()}
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50"
                  aria-label="Refresh devices"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${devicesLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>
              <div className="divide-y divide-slate-100">
                {devices.length === 0 ? (
                  <p className="px-5 py-8 text-center text-xs text-slate-500">
                    No devices registered yet. Tap &ldquo;Enable Notifications on This Device&rdquo; to register this phone or browser.
                  </p>
                ) : (
                  devices.map((dev) => (
                    <div key={dev.id} className="flex items-center justify-between gap-3 px-4 py-3 text-xs sm:px-5">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-900">
                          {dev.deviceLabel}
                          {dev.id === currentDeviceId && (
                            <span className="ml-1.5 font-normal text-[#166B87]">(This device)</span>
                          )}
                        </p>
                        <p className="mt-0.5 capitalize text-slate-500">
                          {dev.platform} ·{' '}
                          {dev.notificationsEnabled
                            ? dev.pushMode === 'fcm'
                              ? 'Firebase Push ON'
                              : 'Browser Alerts ON'
                            : 'Muted'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRemoveDevice(dev.id)}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-700"
                        aria-label={`Remove ${dev.deviceLabel}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </section>

            <section className="rounded-2xl border border-[#2BBBD7]/40 bg-[#E6F7FB]/70 p-4 sm:p-5 space-y-3">
              <div className="flex items-start gap-3">
                <img src="/pwa-192x192.png" alt="Pulse Desk" className="h-11 w-11 shrink-0 rounded-xl shadow-sm" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Install Pulse Desk on Mobile
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {isInstalled
                      ? 'Installed and running in standalone app mode on this device.'
                      : 'Add Pulse Desk to your home screen for quick full-screen access.'}
                  </p>
                </div>
              </div>
              {!isInstalled && isInstallable && (
                <button
                  type="button"
                  onClick={() => void install()}
                  className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl bg-[#166B87] px-4 text-xs font-semibold text-white hover:bg-[#12586F]"
                >
                  <Download className="h-4 w-4" />
                  Install App on This Device
                </button>
              )}
              {!isInstalled && !isInstallable && isIOS && (
                <p className="rounded-xl bg-white/90 px-3.5 py-2.5 text-xs text-slate-700">
                  On iPhone / iPad Safari: tap the <strong>Share</strong> button, then tap{' '}
                  <strong>Add to Home Screen</strong>.
                </p>
              )}
            </section>
          </div>
        </div>
      )}

      {tab === 'diagnostics' && (
        <div className="space-y-6">
          <section className="rounded-2xl border border-slate-200 bg-white">
            <div className="flex flex-col gap-3 border-b border-slate-100 p-5 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Live API, Security, AI &amp; Firebase Diagnostics
                </h2>
                <p className="text-xs text-slate-500">
                  Verify your single-owner lock, Express server, Gemini AI, NVIDIA Fallback 1 &amp; 2, Firestore, and notifications.
                </p>
              </div>
              <button
                type="button"
                onClick={runDiagnostics}
                disabled={runningDiag}
                className="flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-[#166B87] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#12586F] disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`h-4 w-4 ${runningDiag ? 'animate-spin' : ''}`} />
                {runningDiag ? 'Running checks...' : 'Run Full Diagnostics'}
              </button>
            </div>

            {runningDiag && (
              <div className="h-1 w-full overflow-hidden bg-[#E6F7FB]">
                <div className="animate-progress-bar h-full w-1/3 rounded-full bg-gradient-to-r from-[#218DAE] via-[#2BBBD7] to-[#FFD758]" />
              </div>
            )}

            <div className="divide-y divide-slate-100">
              {checks.map((chk, idx) => (
                <div
                  key={chk.id}
                  style={{ animationDelay: `${Math.min(idx * 40, 220)}ms` }}
                  className="animate-fade-up flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#E6F7FB] sm:h-9 sm:w-9">
                      {renderCheckIcon(chk.id)}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900">{chk.name}</p>
                      <p className="mt-0.5 break-words text-xs text-slate-600">{chk.detail}</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2 pl-11 sm:pl-0">
                    {chk.latencyMs !== undefined && (
                      <span className="font-mono text-xs tabular-nums text-slate-500">
                        {chk.latencyMs}ms
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-800 whitespace-nowrap">
                      {renderStatusIcon(chk.status)}
                      {chk.summary}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white">
            <div className="border-b border-slate-100 px-5 py-4">
              <h2 className="text-base font-semibold text-slate-900">
                Recent Cleanup &amp; Sync Log
              </h2>
            </div>
            <div className="divide-y divide-slate-100">
              {state.cleanupLogs.length === 0 ? (
                <div className="px-5 py-8 text-center text-xs text-slate-500">
                  No cleanup actions logged yet.
                </div>
              ) : (
                state.cleanupLogs.map((log: CleanupLog) => (
                  <div key={log.id} className="flex items-center justify-between gap-4 px-5 py-3.5 text-xs">
                    <div>
                      <p className="font-medium text-slate-900">{log.summaryText}</p>
                      <p className="mt-0.5 text-slate-500 capitalize">
                        {log.accountLabel} · {formatDateShort(log.executedAt)} ·{' '}
                        {formatTimeShort(log.executedAt)}
                      </p>
                    </div>
                    <span className="shrink-0 font-mono font-semibold tabular-nums text-[#166B87]">
                      {log.count}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {tab === 'schedule' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="text-base font-semibold text-slate-900">
              Daily Reminder &amp; Scan Times
            </h2>

            <div className="grid grid-cols-2 gap-4">
              <label className="block text-xs font-medium text-slate-700">
                Morning Event Alert
                <input
                  type="time"
                  value={settings.eventMorningTime}
                  onChange={(e) => onUpdateSettings({ eventMorningTime: e.target.value })}
                  className="mt-1.5 min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 font-mono text-sm text-slate-900 focus:border-[#218DAE] focus:bg-white focus:outline-none"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Evening Event Alert
                <input
                  type="time"
                  value={settings.eventEveningTime}
                  onChange={(e) => onUpdateSettings({ eventEveningTime: e.target.value })}
                  className="mt-1.5 min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 font-mono text-sm text-slate-900 focus:border-[#218DAE] focus:bg-white focus:outline-none"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Gmail Morning Scan
                <input
                  type="time"
                  value={settings.gmailMorningTime}
                  onChange={(e) => onUpdateSettings({ gmailMorningTime: e.target.value })}
                  className="mt-1.5 min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 font-mono text-sm text-slate-900 focus:border-[#218DAE] focus:bg-white focus:outline-none"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Gmail Evening Scan
                <input
                  type="time"
                  value={settings.gmailEveningTime}
                  onChange={(e) => onUpdateSettings({ gmailEveningTime: e.target.value })}
                  className="mt-1.5 min-h-[40px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 font-mono text-sm text-slate-900 focus:border-[#218DAE] focus:bg-white focus:outline-none"
                />
              </label>
            </div>

            <div className="space-y-2 border-t border-slate-100 pt-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-slate-800">
                    Emails Analyzed at a Time
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Smaller batches are faster and avoid timeouts. Already-analyzed mail is always skipped.
                  </p>
                </div>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={settings.analyzeBatchSize || 3}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const clamped = Number.isFinite(parsed)
                      ? Math.max(1, Math.min(20, Math.round(parsed)))
                      : 3;
                    onUpdateSettings({ analyzeBatchSize: clamped });
                  }}
                  aria-label="Emails analyzed per batch"
                  className="h-9 w-16 shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-center font-mono text-sm font-semibold text-slate-900 focus:border-[#218DAE] focus:bg-white focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-1.5">
                {[1, 3, 5, 10].map((size) => {
                  const active = (settings.analyzeBatchSize || 3) === size;
                  return (
                    <button
                      key={size}
                      type="button"
                      onClick={() => onUpdateSettings({ analyzeBatchSize: size })}
                      className={`h-8 flex-1 rounded-lg border text-xs font-semibold transition-colors ${
                        active
                          ? 'border-[#218DAE] bg-[#E6F7FB] text-[#166B87]'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {size}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2.5 border-t border-slate-100 pt-4 text-xs">
              {[
                { key: 'defaultLead5Days' as const, label: '5-day advance event reminder' },
                { key: 'defaultLead3Days' as const, label: '3-day short countdown reminder' },
                { key: 'defaultDailyReminder' as const, label: 'Daily 5 AM / 5 PM event summaries' },
                {
                  key: 'autoGoogleCalendarReminders' as const,
                  label: 'Attach native Google Calendar phone alerts when syncing',
                },
              ].map((item) => (
                <label
                  key={item.key}
                  className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200 px-3.5 py-2.5"
                >
                  <span className="font-medium text-slate-800">{item.label}</span>
                  <input
                    type="checkbox"
                    checked={settings[item.key]}
                    onChange={(e) => onUpdateSettings({ [item.key]: e.target.checked })}
                    className="h-4 w-4 accent-[#166B87]"
                  />
                </label>
              ))}
            </div>

            <button
              type="button"
              onClick={handleEnableThisDevice}
              className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-[#FFD758] bg-[#FEF8DF] px-4 py-2 text-xs font-semibold text-slate-900 hover:bg-[#FCE59A]"
            >
              <Bell className="h-4 w-4 text-[#166B87]" />
              Allow &amp; Send Test Alert on This Device
            </button>
          </section>

          <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Sender Rules</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Always protect important senders or auto-suggest promo domains for cleanup.
              </p>
            </div>

            <form onSubmit={handleRuleSubmit} className="flex flex-wrap gap-2">
              <input
                type="text"
                value={newRuleDomain}
                onChange={(e) => setNewRuleDomain(e.target.value)}
                placeholder="domain.com"
                className="min-h-[40px] flex-1 min-w-[140px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs text-slate-900 focus:border-[#218DAE] focus:bg-white focus:outline-none"
              />
              <select
                value={newRuleAction}
                onChange={(e) =>
                  setNewRuleAction(e.target.value as 'always_important' | 'suggest_delete')
                }
                className="min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs text-slate-900 focus:border-[#218DAE] focus:outline-none"
              >
                <option value="suggest_delete">Suggest Cleanup</option>
                <option value="always_important">Always Important</option>
              </select>
              <button
                type="submit"
                className="flex min-h-[40px] items-center gap-1 rounded-xl bg-[#166B87] px-3.5 text-xs font-semibold text-white hover:bg-[#12586F]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </form>

            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {state.senderRules.length === 0 ? (
                <p className="px-4 py-6 text-center text-xs text-slate-500">No rules yet.</p>
              ) : (
                state.senderRules.map((rule: SenderRule) => (
                  <div key={rule.id} className="flex items-center justify-between px-4 py-3 text-xs">
                    <div>
                      <p className="font-mono font-medium text-slate-900">@{rule.senderDomain}</p>
                      <p className="text-slate-500">
                        {rule.action === 'always_important' ? 'Always Important' : 'Suggest Cleanup'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRemoveSenderRule(rule.id)}
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-700"
                      aria-label={`Remove rule for ${rule.senderDomain}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {tab === 'connections' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="text-base font-semibold text-slate-900">Owner Access &amp; Data Mode</h2>

            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs text-emerald-950">
              <div className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                <div>
                  <p className="font-semibold">Single-Owner Lock Active</p>
                  <p className="mt-0.5">
                    Only <span className="font-mono font-medium">{ALLOWED_OWNER_EMAIL}</span> can
                    sign in, read Firestore data, or call backend AI routes.
                  </p>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => onUpdateSettings({ mode: 'demo' })}
                className={`min-h-[40px] rounded-lg text-xs font-semibold transition-colors ${
                  settings.mode === 'demo'
                    ? 'bg-white text-[#166B87] shadow-sm'
                    : 'text-slate-600'
                }`}
              >
                Demo Data Mode
              </button>
              <button
                type="button"
                onClick={() => {
                  onUpdateSettings({ mode: 'live' });
                  onNotifyToast('Live Google Mode enabled.');
                }}
                className={`min-h-[40px] rounded-lg text-xs font-semibold transition-colors ${
                  settings.mode === 'live'
                    ? 'bg-white text-[#166B87] shadow-sm'
                    : 'text-slate-600'
                }`}
              >
                Live Google Mode
              </button>
            </div>

            <button
              type="button"
              disabled={workspaceBusy}
              onClick={async () => {
                setWorkspaceBusy(true);
                try {
                  const existingToken = getLiveAccessToken();
                  if (existingToken && onSyncLiveWorkspace) {
                    onUpdateSettings({ mode: 'live' });
                    await onSyncLiveWorkspace(existingToken);
                    return;
                  }
                  const res = await connectGoogleWorkspace();
                  onNotifyToast(res.message);
                  if (res.ok && res.accessToken) {
                    onUpdateSettings({ mode: 'live' });
                    if (onSyncLiveWorkspace) {
                      await onSyncLiveWorkspace(res.accessToken);
                    }
                  }
                } finally {
                  setWorkspaceBusy(false);
                }
              }}
              className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-[#166B87] px-4 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-[#12586F] disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${workspaceBusy ? 'animate-spin' : ''}`} />
              {workspaceBusy
                ? 'Syncing Google Workspace...'
                : (() => {
                    const status = getLiveTokenStatus();
                    return status.connected
                      ? `Sync Gmail + Calendar Now (${status.minutesLeft}m session left)`
                      : 'Connect Gmail & Calendar';
                  })()}
            </button>

            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={() => setResetConfirmOpen(true)}
                className="flex min-h-[40px] flex-1 items-center justify-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 text-xs font-semibold text-red-800 hover:bg-red-100"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Demo Data
              </button>
              <button
                type="button"
                onClick={onSignOut}
                className="flex min-h-[40px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign Out
              </button>
            </div>
          </section>

          <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex items-start gap-3">
              <Smartphone className="mt-0.5 h-5 w-5 shrink-0 text-[#218DAE]" />
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Publish &amp; Install on Android
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Even on a public HTTPS URL, Pulse Desk denies every Google account except{' '}
                  <span className="font-mono font-medium">{ALLOWED_OWNER_EMAIL}</span>.
                </p>
              </div>
            </div>

            <ol className="space-y-2.5 text-xs text-slate-700">
              <li className="rounded-xl bg-slate-50 px-3.5 py-2.5">
                <strong>1. Publish:</strong> Deploy Pulse Desk to your permanent HTTPS URL.
              </li>
              <li className="rounded-xl bg-slate-50 px-3.5 py-2.5">
                <strong>2. Open on Android Chrome:</strong> Sign in with{' '}
                <span className="font-mono">{ALLOWED_OWNER_EMAIL}</span>.
              </li>
              <li className="rounded-xl bg-slate-50 px-3.5 py-2.5">
                <strong>3. Install &amp; Enable Alerts:</strong> Tap <strong>Install App</strong>,
                then open <strong>Settings → Devices</strong> to enable notifications on your phone.
              </li>
              <li className="rounded-xl bg-[#FEF8DF] px-3.5 py-2.5 text-slate-900">
                <strong>4. Closed-App Firebase Push (Optional):</strong> Add your Firebase Web Push
                certificate key as <span className="font-mono">VITE_FIREBASE_VAPID_KEY</span> for
                background FCM alerts.
              </li>
            </ol>
          </section>
        </div>
      )}

      <ConfirmModal
        open={resetConfirmOpen}
        title="Reset all demo data?"
        description="This restores the fresh sample School & Personal inbox, Spam folder, Unified Calendar events, sender rules, and notification history."
        confirmLabel="Reset Demo Data"
        variant="danger"
        onCancel={() => setResetConfirmOpen(false)}
        onConfirm={() => {
          onResetDemo();
          setResetConfirmOpen(false);
        }}
      />
    </div>
  );
};

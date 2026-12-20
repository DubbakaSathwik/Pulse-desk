// Google Workspace API configuration & minimal scopes (ready for Live Mode)
export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/calendar.events',
] as const;

export const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
export const CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3/calendars/primary';

// Session-persisted OAuth token with expiry (cleared immediately on sign-out or HTTP 401)
const TOKEN_STORAGE_KEY = 'pulsedesk_google_ws_token_v1';
let inMemoryAccessToken: string | null = null;
let inMemoryExpiresAt = 0;

interface StoredTokenPayload {
  token: string;
  expiresAt: number;
}

const loadStoredToken = (): StoredTokenPayload | null => {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredTokenPayload>;
    if (!parsed.token || typeof parsed.expiresAt !== 'number') return null;
    // Treat tokens within 60s of expiry as expired
    if (Date.now() >= parsed.expiresAt - 60_000) {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
      return null;
    }
    return { token: parsed.token, expiresAt: parsed.expiresAt };
  } catch {
    return null;
  }
};

export const setLiveAccessToken = (token: string | null, expiresInSeconds = 3500): void => {
  inMemoryAccessToken = token;
  if (!token) {
    inMemoryExpiresAt = 0;
    try {
      if (typeof window !== 'undefined') localStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch {
      // Ignore storage errors in restricted environments
    }
    return;
  }

  const safeTtlMs = Math.max(60, Math.min(3600, expiresInSeconds)) * 1000;
  inMemoryExpiresAt = Date.now() + safeTtlMs;
  try {
    if (typeof window !== 'undefined') {
      const payload: StoredTokenPayload = { token, expiresAt: inMemoryExpiresAt };
      localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(payload));
    }
  } catch {
    // Fallback to in-memory only if storage is blocked
  }
};

export const getLiveAccessToken = (): string | null => {
  if (inMemoryAccessToken) {
    if (inMemoryExpiresAt > 0 && Date.now() >= inMemoryExpiresAt - 60_000) {
      setLiveAccessToken(null);
      return null;
    }
    return inMemoryAccessToken;
  }
  const stored = loadStoredToken();
  if (stored) {
    inMemoryAccessToken = stored.token;
    inMemoryExpiresAt = stored.expiresAt;
    return stored.token;
  }
  return null;
};

export const getLiveTokenStatus = (): {
  connected: boolean;
  expiresAt: number;
  minutesLeft: number;
} => {
  const token = getLiveAccessToken();
  if (!token || !inMemoryExpiresAt) {
    return { connected: false, expiresAt: 0, minutesLeft: 0 };
  }
  const minutesLeft = Math.max(0, Math.round((inMemoryExpiresAt - Date.now()) / 60_000));
  return { connected: true, expiresAt: inMemoryExpiresAt, minutesLeft };
};

export const testBrowserNotifications = (): {
  supported: boolean;
  permission: string;
} => {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return { supported: false, permission: 'unsupported' };
  }
  return { supported: true, permission: Notification.permission };
};

export const requestAndSendTestNotification = async (
  title: string,
  body: string
): Promise<{ ok: boolean; message: string }> => {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return { ok: false, message: 'Browser notifications are not supported in this browser.' };
  }
  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }
  if (permission !== 'granted') {
    return {
      ok: false,
      message: 'Notification permission was blocked. Allow notifications in browser site settings.',
    };
  }
  try {
    new Notification(title, { body, icon: '/icon.svg' });
    return { ok: true, message: 'Test notification sent!' };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Unable to display notification.',
    };
  }
};

import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  deleteDoc,
  collection,
  query,
  where,
  limit,
  serverTimestamp,
  type Firestore,
  type Timestamp,
} from 'firebase/firestore';
import {
  getMessaging,
  getToken,
  isSupported as isMessagingSupported,
  onMessage,
  type Messaging,
} from 'firebase/messaging';
import managedFirebaseConfig from '../../firebase-applet-config.json';
import type { AppSettings, UnifiedEvent } from '../types';
import { WORKSPACE_SCOPES, setLiveAccessToken } from './workspaceConfig';

export interface ActivePublicFirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  firestoreDatabaseId: string;
  vapidKey: string;
  source: 'secrets' | 'managed';
}

declare global {
  interface Window {
    __PULSE_DESK_FIREBASE_CONFIG__?: ActivePublicFirebaseConfig;
  }
}

const runtimeConfig =
  typeof window !== 'undefined' ? window.__PULSE_DESK_FIREBASE_CONFIG__ : undefined;

const hasRuntimeConfig = Boolean(
  runtimeConfig?.apiKey &&
    runtimeConfig?.authDomain &&
    runtimeConfig?.projectId &&
    runtimeConfig?.appId
);

const firebaseConfig: ActivePublicFirebaseConfig = hasRuntimeConfig && runtimeConfig
  ? runtimeConfig
  : {
      apiKey: managedFirebaseConfig.apiKey,
      authDomain: managedFirebaseConfig.authDomain,
      projectId: managedFirebaseConfig.projectId,
      storageBucket: managedFirebaseConfig.storageBucket,
      messagingSenderId: managedFirebaseConfig.messagingSenderId,
      appId: managedFirebaseConfig.appId,
      firestoreDatabaseId:
        (managedFirebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
        '(default)',
      vapidKey: '',
      source: 'managed',
    };

export const ALLOWED_OWNER_EMAIL = 'dubbakasathwik@gmail.com';
export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIREBASE_DATABASE_ID = firebaseConfig.firestoreDatabaseId || '(default)';
export const FIREBASE_SOURCE: 'secrets' | 'managed' = firebaseConfig.source;
export const FIREBASE_VAPID_KEY =
  firebaseConfig.vapidKey?.trim() ||
  (import.meta.env.VITE_FIREBASE_VAPID_KEY as string | undefined)?.trim() ||
  '';

const app = getApps().length ? getApp() : initializeApp({
  apiKey: firebaseConfig.apiKey,
  authDomain: firebaseConfig.authDomain,
  projectId: firebaseConfig.projectId,
  storageBucket: firebaseConfig.storageBucket,
  messagingSenderId: firebaseConfig.messagingSenderId,
  appId: firebaseConfig.appId,
});
export const auth = getAuth(app);

// Use auto-detected long polling so Firestore works reliably inside iframes and mobile networks
const createFirestoreInstance = (): Firestore => {
  const dbId = FIREBASE_DATABASE_ID && FIREBASE_DATABASE_ID !== '(default)' ? FIREBASE_DATABASE_ID : undefined;
  try {
    return dbId
      ? initializeFirestore(app, { experimentalAutoDetectLongPolling: true }, dbId)
      : initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
  } catch {
    return dbId ? getFirestore(app, dbId) : getFirestore(app);
  }
};

export const db: Firestore = createFirestoreInstance();

export const isFirestoreUnavailableError = (error: unknown): boolean => {
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    msg.includes('client is offline') ||
    msg.includes('could not reach cloud firestore backend') ||
    msg.includes('unavailable') ||
    msg.includes('permission denied on the service') ||
    msg.includes('firestore api has not been used') ||
    msg.includes('service firestore.googleapis.com') ||
    msg.includes('database (default) does not exist') ||
    msg.includes('not_found')
  );
};

let firestoreUnavailableLogged = false;
let firestoreReachable: boolean | null = null;
export const isFirestoreReachable = (): boolean | null => firestoreReachable;

const googleProvider = new GoogleAuthProvider();
WORKSPACE_SCOPES.forEach((scope) => googleProvider.addScope(scope));
googleProvider.setCustomParameters({ prompt: 'select_account' });

// Dedicated provider for smooth Gmail/Calendar reconnection (no forced account picker)
const workspaceReconnectProvider = new GoogleAuthProvider();
WORKSPACE_SCOPES.forEach((scope) => workspaceReconnectProvider.addScope(scope));
workspaceReconnectProvider.setCustomParameters({ login_hint: ALLOWED_OWNER_EMAIL });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export const isAuthorizedOwner = (user: User | null | undefined): boolean => {
  if (!user || !user.email) return false;
  return user.emailVerified === true && user.email.toLowerCase() === ALLOWED_OWNER_EMAIL;
};

export const signInOwnerWithGoogle = async (): Promise<User> => {
  const result = await signInWithPopup(auth, googleProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (credential?.accessToken) {
    setLiveAccessToken(credential.accessToken);
  }
  return result.user;
};

export const connectGoogleWorkspace = async (): Promise<{
  ok: boolean;
  accessToken: string;
  message: string;
}> => {
  try {
    const result = await signInWithPopup(auth, workspaceReconnectProvider);
    if (!isAuthorizedOwner(result.user)) {
      setLiveAccessToken(null);
      await signOut(auth);
      return {
        ok: false,
        accessToken: '',
        message: `Access denied. Sign in only with ${ALLOWED_OWNER_EMAIL}.`,
      };
    }
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      return {
        ok: false,
        accessToken: '',
        message: 'Google did not return an access token. Please allow Gmail & Calendar permissions and retry.',
      };
    }
    setLiveAccessToken(credential.accessToken);
    return {
      ok: true,
      accessToken: credential.accessToken,
      message: 'Gmail & Google Calendar connected and saved for this session.',
    };
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/popup-closed-by-user') {
      return { ok: false, accessToken: '', message: 'Sign-in window closed before completing.' };
    }
    if (code === 'auth/popup-blocked') {
      return { ok: false, accessToken: '', message: 'Popup was blocked. Allow popups for this site and retry.' };
    }
    return {
      ok: false,
      accessToken: '',
      message: err instanceof Error ? err.message : 'Unable to connect Google Workspace right now.',
    };
  }
};

export const signOutOwner = async (): Promise<void> => {
  setLiveAccessToken(null);
  await signOut(auth);
};

// Startup Firestore connection check (offline / unenabled service detection)
let connectionTestPromise: Promise<boolean> | null = null;
export const testConnection = async (force = false): Promise<boolean> => {
  if (connectionTestPromise && !force) return connectionTestPromise;
  connectionTestPromise = (async () => {
    try {
      await getDocFromServer(doc(db, 'test', 'connection'));
      firestoreReachable = true;
      return true;
    } catch (error) {
      if (isFirestoreUnavailableError(error)) {
        firestoreReachable = false;
        if (!firestoreUnavailableLogged) {
          firestoreUnavailableLogged = true;
          console.warn(
            `Cloud Firestore is currently offline or not enabled on project "${FIREBASE_PROJECT_ID}". Running with local storage sync until Firestore is enabled.`
          );
        }
        return false;
      }
      // Standard rule denial ("Missing or insufficient permissions.") confirms Firestore backend is live & reachable
      firestoreReachable = true;
      return true;
    }
  })();
  return connectionTestPromise;
};

// Authenticated fetch attaching Firebase ID token for server-side owner verification
export const apiFetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
  const user = auth.currentUser;
  const headers = new Headers(init.headers || {});
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (user) {
    const idToken = await user.getIdToken();
    headers.set('Authorization', `Bearer ${idToken}`);
  }
  return fetch(url, { ...init, headers });
};

// Device identity stored locally so each mobile/desktop browser updates its own device doc
const DEVICE_ID_KEY = 'pulsedesk_device_id_v1';

export const getOrCreateDeviceId = (): string => {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{1,128}$/.test(existing)) {
      return existing;
    }
    const rand = Math.random().toString(36).slice(2, 10);
    const created = `dev-${Date.now().toString(36)}-${rand}`;
    localStorage.setItem(DEVICE_ID_KEY, created);
    return created;
  } catch {
    return `dev-${Date.now().toString(36)}`;
  }
};

export type DevicePlatform = 'android' | 'ios' | 'desktop' | 'other';

export const detectDevicePlatform = (): DevicePlatform => {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent.toLowerCase();
  if (/android/.test(ua)) return 'android';
  if (/iphone|ipad|ipod/.test(ua)) return 'ios';
  if (/windows|macintosh|linux|cros/.test(ua)) return 'desktop';
  return 'other';
};

export const getDefaultDeviceLabel = (): string => {
  const platform = detectDevicePlatform();
  if (platform === 'android') return 'My Android Phone';
  if (platform === 'ios') return 'My iPhone / iPad';
  if (platform === 'desktop') return 'My Desktop Browser';
  return 'My Device';
};

export interface RegisteredDeviceRecord {
  id: string;
  ownerId: string;
  deviceLabel: string;
  platform: DevicePlatform;
  notificationsEnabled: boolean;
  pushMode: 'fcm' | 'browser';
  fcmToken: string;
  userAgentShort: string;
  updatedAt?: Timestamp | string;
}

// Save/sync owner preferences to Firestore (gracefully falls back to local storage if Firestore isn't enabled/online)
export const syncOwnerProfile = async (settings: AppSettings): Promise<void> => {
  const user = auth.currentUser;
  if (!user || !isAuthorizedOwner(user)) return;
  if (firestoreReachable === false) return;

  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    firestoreReachable = true;
    const payloadBase = {
      ownerId: user.uid,
      email: (user.email || ALLOWED_OWNER_EMAIL).toLowerCase(),
      displayName: (user.displayName || 'Sathwik').slice(0, 120),
      mode: settings.mode,
      gmailMorningTime: settings.gmailMorningTime,
      gmailEveningTime: settings.gmailEveningTime,
      eventMorningTime: settings.eventMorningTime,
      eventEveningTime: settings.eventEveningTime,
      defaultLead5Days: Boolean(settings.defaultLead5Days),
      defaultLead3Days: Boolean(settings.defaultLead3Days),
      defaultDailyReminder: Boolean(settings.defaultDailyReminder),
      autoGoogleCalendarReminders: Boolean(settings.autoGoogleCalendarReminders),
      updatedAt: serverTimestamp(),
    };
    if (snap.exists()) {
      await setDoc(ref, { ...payloadBase, createdAt: snap.data().createdAt }, { merge: false });
    } else {
      await setDoc(ref, { ...payloadBase, createdAt: serverTimestamp() });
    }
  } catch (error) {
    if (isFirestoreUnavailableError(error)) {
      firestoreReachable = false;
      if (!firestoreUnavailableLogged) {
        firestoreUnavailableLogged = true;
        console.warn(
          `Firestore sync paused: enable Cloud Firestore on "${FIREBASE_PROJECT_ID}" to sync settings across devices.`
        );
      }
      return;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
};

// Sync a single event summary to Firestore for cross-device continuity
export const syncEventToCloud = async (event: UnifiedEvent): Promise<void> => {
  const user = auth.currentUser;
  if (!user || !isAuthorizedOwner(user)) return;
  if (firestoreReachable === false) return;
  const safeId = event.id.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  const path = `users/${user.uid}/events/${safeId}`;
  const ref = doc(db, 'users', user.uid, 'events', safeId);

  try {
    const snap = await getDoc(ref);
    firestoreReachable = true;
    const base = {
      ownerId: user.uid,
      title: event.title.slice(0, 200) || 'Untitled Event',
      source: event.source,
      startIso: event.startIso.slice(0, 64),
      endIso: event.endIso.slice(0, 64),
      location: (event.location || 'TBD').slice(0, 200),
      summary: (event.summary || '').slice(0, 1000),
      lifecycleStatus: event.lifecycleStatus,
      syncedToGoogle: Boolean(event.syncedToGoogle),
      updatedAt: serverTimestamp(),
    };
    if (snap.exists()) {
      await setDoc(ref, { ...base, createdAt: snap.data().createdAt });
    } else {
      await setDoc(ref, { ...base, createdAt: serverTimestamp() });
    }
  } catch (error) {
    if (isFirestoreUnavailableError(error)) {
      firestoreReachable = false;
      return;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
};

// Firebase Cloud Messaging helper + per-device registration in Firestore
let messagingInstance: Messaging | null = null;
const getMessagingSafe = async (): Promise<Messaging | null> => {
  if (typeof window === 'undefined') return null;
  const supported = await isMessagingSupported().catch(() => false);
  if (!supported) return null;
  if (!messagingInstance) {
    messagingInstance = getMessaging(app);
  }
  return messagingInstance;
};

export const enableNotificationsOnThisDevice = async (
  customLabel?: string
): Promise<{
  ok: boolean;
  pushMode: 'fcm' | 'browser';
  fcmToken: string;
  deviceId: string;
  message: string;
}> => {
  const user = auth.currentUser;
  if (!user || !isAuthorizedOwner(user)) {
    return {
      ok: false,
      pushMode: 'browser',
      fcmToken: '',
      deviceId: getOrCreateDeviceId(),
      message: 'Please sign in with the authorized owner account first.',
    };
  }

  if (typeof window === 'undefined' || !('Notification' in window)) {
    return {
      ok: false,
      pushMode: 'browser',
      fcmToken: '',
      deviceId: getOrCreateDeviceId(),
      message: 'This browser does not support notifications.',
    };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return {
      ok: false,
      pushMode: 'browser',
      fcmToken: '',
      deviceId: getOrCreateDeviceId(),
      message:
        permission === 'denied'
          ? 'Notifications are blocked in browser settings. Enable them for this site and retry.'
          : 'Notification permission was dismissed.',
    };
  }

  let swRegistration: ServiceWorkerRegistration | undefined;
  if ('serviceWorker' in navigator) {
    try {
      swRegistration = await navigator.serviceWorker.register('/firebase-messaging-sw.js');
    } catch (err) {
      console.warn('Service worker registration warning:', err);
    }
  }

  let fcmToken = '';
  let pushMode: 'fcm' | 'browser' = 'browser';

  if (FIREBASE_VAPID_KEY) {
    const messaging = await getMessagingSafe();
    if (messaging) {
      try {
        fcmToken = await getToken(messaging, {
          vapidKey: FIREBASE_VAPID_KEY,
          serviceWorkerRegistration: swRegistration,
        });
        if (fcmToken) pushMode = 'fcm';
      } catch (err) {
        console.warn('FCM token retrieval fallback to browser alerts:', err);
      }
    }
  }

  const deviceId = getOrCreateDeviceId();
  const label = (customLabel?.trim() || getDefaultDeviceLabel()).slice(0, 80);
  const path = `users/${user.uid}/devices/${deviceId}`;
  const ref = doc(db, 'users', user.uid, 'devices', deviceId);

  let syncedToCloud = false;
  if (firestoreReachable !== false) {
    try {
      const snap = await getDoc(ref);
      firestoreReachable = true;
      const payload = {
        ownerId: user.uid,
        deviceLabel: label,
        platform: detectDevicePlatform(),
        notificationsEnabled: true,
        pushMode,
        fcmToken: fcmToken.slice(0, 512),
        userAgentShort: (navigator.userAgent || 'Browser').slice(0, 160),
        updatedAt: serverTimestamp(),
      };
      if (snap.exists()) {
        await setDoc(ref, { ...payload, createdAt: snap.data().createdAt });
      } else {
        await setDoc(ref, { ...payload, createdAt: serverTimestamp() });
      }
      syncedToCloud = true;
    } catch (error) {
      if (isFirestoreUnavailableError(error)) {
        firestoreReachable = false;
      } else {
        handleFirestoreError(error, OperationType.WRITE, path);
      }
    }
  }

  // Trigger an immediate confirmation alert on this device
  try {
    if (swRegistration && swRegistration.showNotification) {
      await swRegistration.showNotification('Pulse Desk Alerts Enabled', {
        body:
          pushMode === 'fcm'
            ? `Firebase Cloud Messaging is active on ${label}.`
            : `Local reminders are active on ${label}.`,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
      });
    } else {
      new Notification('Pulse Desk Alerts Enabled', {
        body: `Notifications are enabled on ${label}.`,
        icon: '/pwa-192x192.png',
      });
    }
  } catch {
    // Some mobile contexts only allow SW notifications; safe to ignore
  }

  const syncSuffix = syncedToCloud
    ? ''
    : ` (Cloud device sync paused until Firestore is enabled on "${FIREBASE_PROJECT_ID}".)`;

  return {
    ok: true,
    pushMode,
    fcmToken,
    deviceId,
    message:
      pushMode === 'fcm'
        ? `Firebase Push enabled on ${label}.${syncSuffix}`
        : `Browser alerts enabled on ${label}. Add VITE_FIREBASE_VAPID_KEY for background FCM push when closed.${syncSuffix}`,
  };
};

export const disableNotificationsOnThisDevice = async (): Promise<void> => {
  const user = auth.currentUser;
  if (!user || !isAuthorizedOwner(user) || firestoreReachable === false) return;
  const deviceId = getOrCreateDeviceId();
  const path = `users/${user.uid}/devices/${deviceId}`;
  const ref = doc(db, 'users', user.uid, 'devices', deviceId);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    await setDoc(ref, {
      ...snap.data(),
      notificationsEnabled: false,
      fcmToken: '',
      pushMode: 'browser',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (isFirestoreUnavailableError(error)) {
      firestoreReachable = false;
      return;
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
};

export const listUserDevices = async (): Promise<RegisteredDeviceRecord[]> => {
  const user = auth.currentUser;
  if (!user || !isAuthorizedOwner(user)) return [];
  if (firestoreReachable === false) return [];
  const path = `users/${user.uid}/devices`;
  try {
    const q = query(
      collection(db, 'users', user.uid, 'devices'),
      where('ownerId', '==', user.uid),
      limit(20)
    );
    const snap = await getDocs(q);
    firestoreReachable = true;
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<RegisteredDeviceRecord, 'id'>),
    }));
  } catch (error) {
    if (isFirestoreUnavailableError(error)) {
      firestoreReachable = false;
      return [];
    }
    handleFirestoreError(error, OperationType.LIST, path);
  }
};

export const removeUserDevice = async (deviceId: string): Promise<void> => {
  const user = auth.currentUser;
  if (!user || !isAuthorizedOwner(user) || firestoreReachable === false) return;
  const path = `users/${user.uid}/devices/${deviceId}`;
  try {
    await deleteDoc(doc(db, 'users', user.uid, 'devices', deviceId));
  } catch (error) {
    if (isFirestoreUnavailableError(error)) {
      firestoreReachable = false;
      return;
    }
    handleFirestoreError(error, OperationType.DELETE, path);
  }
};

export const subscribeForegroundMessages = (
  onPayload: (title: string, body: string) => void
): (() => void) => {
  let unsubscribe: (() => void) | null = null;
  let cancelled = false;

  void getMessagingSafe().then((messaging) => {
    if (!messaging || cancelled) return;
    unsubscribe = onMessage(messaging, (payload) => {
      const title = payload.notification?.title || 'Pulse Desk Reminder';
      const body = payload.notification?.body || 'Check your latest mail brief or upcoming event.';
      onPayload(title, body);
    });
  });

  return () => {
    cancelled = true;
    if (unsubscribe) unsubscribe();
  };
};

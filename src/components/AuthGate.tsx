import React, { useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { ShieldAlert, LogOut, Lock } from 'lucide-react';
import {
  ALLOWED_OWNER_EMAIL,
  auth,
  isAuthorizedOwner,
  signInOwnerWithGoogle,
  signOutOwner,
  testConnection,
} from '../lib/firebase';

interface AuthGateProps {
  children: (user: User, onSignOut: () => Promise<void>) => React.ReactNode;
}

export const AuthGate: React.FC<AuthGateProps> = ({ children }) => {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [deniedEmail, setDeniedEmail] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    void testConnection();

    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) {
        setUser(null);
        setAuthReady(true);
        return;
      }

      if (isAuthorizedOwner(fbUser)) {
        setDeniedEmail(null);
        setUser(fbUser);
        setAuthReady(true);
      } else {
        // Immediately deny & sign out any non-owner or unverified account
        const rejected = fbUser.email || 'unknown account';
        setUser(null);
        setDeniedEmail(rejected);
        try {
          await signOutOwner();
        } catch {
          // Safe fallback
        }
        setAuthReady(true);
      }
    });

    return unsub;
  }, []);

  const handleGoogleSignIn = async () => {
    setBusy(true);
    setErrorMsg(null);
    setDeniedEmail(null);
    try {
      const signedIn = await signInOwnerWithGoogle();
      if (!isAuthorizedOwner(signedIn)) {
        setDeniedEmail(signedIn.email || 'unknown account');
        await signOutOwner();
      }
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user') {
        setErrorMsg('Sign-in window was closed before completing.');
      } else if (code === 'auth/popup-blocked') {
        setErrorMsg('Popup was blocked by your browser. Please allow popups for this site.');
      } else {
        setErrorMsg(
          err instanceof Error ? err.message : 'Unable to sign in right now. Please try again.'
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    setBusy(true);
    try {
      await signOutOwner();
      setUser(null);
      setDeniedEmail(null);
    } finally {
      setBusy(false);
    }
  };

  if (!authReady) {
    return (
      <div className="fixed inset-0 flex flex-col items-center justify-center bg-gradient-to-br from-[#F8FAFC] via-white to-[#E6F7FB]">
        <div className="flex flex-col items-center gap-4 px-6 text-center">
          <div className="animate-float flex h-16 w-16 items-center justify-center rounded-2xl border border-[#2BBBD7]/30 bg-white shadow-lg shadow-[#218DAE]/15">
            <img src="/icon.svg" alt="Pulse Desk" className="h-12 w-12 rounded-xl" />
          </div>
          <div>
            <p className="font-display text-xl font-bold tracking-tight text-slate-900">
              Pulse Desk
            </p>
            <p className="mt-0.5 text-xs text-slate-500">Verifying private access...</p>
          </div>
          <div className="h-1.5 w-44 overflow-hidden rounded-full bg-slate-200/80">
            <div className="animate-progress-bar h-full w-2/5 rounded-full bg-gradient-to-r from-[#166B87] via-[#2BBBD7] to-[#FFD758]" />
          </div>
        </div>
      </div>
    );
  }

  if (user && isAuthorizedOwner(user)) {
    return <>{children(user, handleSignOut)}</>;
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-[#0E4D64] via-[#166B87] to-[#218DAE] p-4">
      <div className="animate-popup-in w-full max-w-md rounded-3xl border border-white/20 bg-white p-6 shadow-2xl sm:p-8">
        <div className="flex flex-col items-center text-center">
          <img
            src="/pwa-192x192.png"
            alt="Pulse Desk"
            className="h-16 w-16 rounded-2xl shadow-md shadow-[#166B87]/25"
          />
          <h1 className="mt-4 font-display text-2xl font-bold tracking-tight text-slate-900">
            Pulse Desk
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Private mail digest, unified calendar &amp; event planner
          </p>
        </div>

        {deniedEmail ? (
          <div className="mt-6 rounded-2xl border border-red-200 bg-red-50 p-4 text-center">
            <ShieldAlert className="mx-auto h-6 w-6 text-red-700" />
            <h2 className="mt-2 text-sm font-bold text-red-900">Access Denied</h2>
            <p className="mt-1 text-xs leading-relaxed text-red-800">
              <span className="font-semibold break-all">{deniedEmail}</span> is not authorized to
              open this private Pulse Desk. Only the owner account is allowed.
            </p>
          </div>
        ) : (
          <div className="mt-6 rounded-2xl border border-[#2BBBD7]/40 bg-[#E6F7FB]/70 p-4">
            <div className="flex items-start gap-2.5 text-xs text-slate-700">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#166B87]" />
              <p className="leading-relaxed">
                This app is locked to a single owner account. Even if someone finds or installs
                this URL, all other Google accounts are blocked at sign-in, database, and server
                level.
              </p>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="mt-3 rounded-xl border border-amber-200 bg-[#FEF8DF] px-3.5 py-2.5 text-xs text-amber-900">
            {errorMsg}
          </div>
        )}

        <button
          type="button"
          onClick={handleGoogleSignIn}
          disabled={busy}
          className="mt-6 flex h-11 w-full items-center justify-center gap-2.5 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-800 shadow-sm transition-colors hover:bg-slate-50 disabled:opacity-60"
        >
          {deniedEmail ? (
            <LogOut className="h-4 w-4 shrink-0 text-slate-700" />
          ) : (
            <svg viewBox="0 0 48 48" className="h-4.5 w-4.5 shrink-0" aria-hidden="true">
              <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
              <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
              <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
              <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
            </svg>
          )}
          {busy
            ? 'Checking account...'
            : deniedEmail
              ? 'Switch Google Account'
              : 'Sign in with Google'}
        </button>

        <p className="mt-4 text-center text-[11px] text-slate-500">
          Authorized owner: <span className="font-mono font-medium text-slate-700">{ALLOWED_OWNER_EMAIL}</span>
        </p>
      </div>
    </div>
  );
};

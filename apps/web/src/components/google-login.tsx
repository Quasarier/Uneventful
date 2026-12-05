'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '@/lib/auth-config';
import { useAuth } from '@/components/auth-provider';

interface ApiSession {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
}

interface AuthPopupCompletion {
  type: 'uneventful:oauth-complete';
  status: 'success' | 'error';
}

type LoginState = 'signed-out' | 'waiting' | 'loading' | 'signed-in' | 'error';

interface GoogleLoginProps {
  buttonLabel?: string;
  onAuthenticated?: () => void;
}

const AUTH_POPUP_CHANNEL = 'uneventful-oauth-completion';
const LOGIN_TIMEOUT_MS = 5 * 60_000;

export function GoogleLogin({
  buttonLabel = 'Continue with Google',
  onAuthenticated,
}: GoogleLoginProps) {
  const { acceptSession } = useAuth();
  const popupRef = useRef<WindowProxy | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const timeoutRef = useRef<number | null>(null);
  const loginHandledRef = useRef(false);
  const [state, setState] = useState<LoginState>('signed-out');
  const [session, setSession] = useState<ApiSession | null>(null);

  const finishLogin = useCallback(
    async (status: AuthPopupCompletion['status']) => {
      if (loginHandledRef.current) return;
      loginHandledRef.current = true;
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      channelRef.current?.close();
      channelRef.current = null;
      popupRef.current?.close();
      popupRef.current = null;

      if (status === 'error') {
        setState('error');
        return;
      }

      setState('loading');
      try {
        const newSession = await fetchSession();
        setSession(newSession);
        acceptSession(newSession);
        onAuthenticated?.();
        setState('signed-in');
      } catch {
        setState('error');
      }
    },
    [acceptSession, onAuthenticated],
  );

  const stopLogin = useCallback(() => {
    if (loginHandledRef.current) return;
    loginHandledRef.current = true;
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    channelRef.current?.close();
    channelRef.current = null;
    popupRef.current?.close();
    popupRef.current = null;
    setState('error');
  }, []);

  useEffect(() => {
    return () => {
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      channelRef.current?.close();
      channelRef.current = null;
      popupRef.current?.close();
      popupRef.current = null;
    };
  }, []);

  const startLogin = () => {
    if (channelRef.current) {
      popupRef.current?.focus();
      return;
    }
    if (!('BroadcastChannel' in window)) {
      setState('error');
      return;
    }

    loginHandledRef.current = false;
    const channel = new BroadcastChannel(AUTH_POPUP_CHANNEL);
    channel.addEventListener('message', (event: MessageEvent<unknown>) => {
      if (isAuthPopupCompletion(event.data)) {
        void finishLogin(event.data.status);
      }
    });
    channelRef.current = channel;

    const popup = window.open(
      `${API_BASE_URL}/auth/google`,
      'uneventful-google-login',
      'popup,width=520,height=680',
    );
    if (!popup) {
      stopLogin();
      return;
    }

    popupRef.current = popup;
    setSession(null);
    setState('waiting');
    timeoutRef.current = window.setTimeout(stopLogin, LOGIN_TIMEOUT_MS);
  };

  return (
    <section aria-label="Google sign-in">
      <button
        className="w-full rounded-full bg-forest px-5 py-3.5 font-bold text-white transition hover:bg-forest/90 focus-visible:outline"
        onClick={startLogin}
        type="button"
      >
        {buttonLabel}
      </button>
      <p aria-live="polite" className="mt-3 min-h-5 text-sm text-ink/70" role="status">
        {state === 'signed-out' && 'Not signed in.'}
        {state === 'waiting' && 'Waiting for Google sign-in.'}
        {state === 'loading' && 'Loading your session.'}
        {state === 'signed-in' && session && 'Signed in.'}
        {state === 'error' && 'Sign-in failed. Please try again.'}
      </p>
    </section>
  );
}

async function fetchSession(): Promise<ApiSession> {
  const response = await fetch(`${API_BASE_URL}/auth/refresh`, {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
    headers: {
      'X-Uneventful-CSRF': '1',
    },
  });
  if (!response.ok) {
    throw new Error('Session could not be loaded.');
  }

  const body: unknown = await response.json();
  if (!isApiSession(body)) {
    throw new Error('Session response was invalid.');
  }
  return body;
}

function isApiSession(value: unknown): value is ApiSession {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    Object.keys(candidate).length === 3 &&
    typeof candidate.accessToken === 'string' &&
    candidate.accessToken.length > 0 &&
    candidate.tokenType === 'Bearer' &&
    typeof candidate.expiresIn === 'number' &&
    Number.isInteger(candidate.expiresIn) &&
    candidate.expiresIn > 0
  );
}

function isAuthPopupCompletion(value: unknown): value is AuthPopupCompletion {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    Object.keys(candidate).length === 2 &&
    candidate.type === 'uneventful:oauth-complete' &&
    (candidate.status === 'success' || candidate.status === 'error')
  );
}

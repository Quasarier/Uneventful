'use client';

import { useEffect, useState } from 'react';

export default function AuthPopupPage() {
  const [status, setStatus] = useState<'success' | 'error' | 'invalid'>('invalid');

  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get('status');
    if (result !== 'success' && result !== 'error') return;

    setStatus(result);
    if ('BroadcastChannel' in window) {
      const channel = new BroadcastChannel('uneventful-oauth-completion');
      channel.postMessage({ type: 'uneventful:oauth-complete', status: result });
      channel.close();
    }
    const closeTimeout = window.setTimeout(() => window.close(), 0);
    return () => window.clearTimeout(closeTimeout);
  }, []);

  return (
    <main>
      <h1>
        {status === 'success'
          ? 'Sign-in complete'
          : status === 'error'
            ? 'Sign-in failed'
            : 'Sign-in could not be completed'}
      </h1>
      <p>You may close this window and return to the sign-in page.</p>
    </main>
  );
}

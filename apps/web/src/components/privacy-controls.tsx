'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { clearApplicationCaches, useAuth } from '@/components/auth-provider';
import { GoogleLogin } from '@/components/google-login';
import { createApiClient, errorMessage } from '@/lib/api-client';
import type { components } from '@/lib/api-schema';

type PrivacyChoices = components['schemas']['PrivacyConsents'];
const PRIVACY_NOTICE_VERSION = '1.0';
const REAUTH_WINDOW_MS = 10 * 60_000;

export function PrivacyControls() {
  const { accessToken, clearSession } = useAuth();
  const [choices, setChoices] = useState<PrivacyChoices | null>(null);
  const [acceptedNotice, setAcceptedNotice] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [freshAuthentication, setFreshAuthentication] = useState(false);
  const [confirmingDeletion, setConfirmingDeletion] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [message, setMessage] = useState('');
  const freshAuthTimer = useRef<number | undefined>(undefined);

  const loadChoices = useCallback(async () => {
    if (!accessToken) {
      setLoading(false);
      return;
    }
    try {
      const { data, response, error } = await createApiClient(accessToken).GET(
        '/me/privacy-consents',
        { cache: 'no-store' },
      );
      if (!response.ok || !data) {
        throw new Error(errorMessage(error, 'Privacy choices could not be loaded.'));
      }
      setChoices(data);
      setAcceptedNotice(data.privacyNoticeVersion === PRIVACY_NOTICE_VERSION);
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : 'Privacy choices could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [accessToken]);

  useEffect(() => {
    void loadChoices();
  }, [loadChoices]);

  useEffect(() => {
    return () => {
      if (freshAuthTimer.current !== undefined) window.clearTimeout(freshAuthTimer.current);
    };
  }, []);

  const onAuthenticated = useCallback(() => {
    setFreshAuthentication(true);
    if (freshAuthTimer.current !== undefined) window.clearTimeout(freshAuthTimer.current);
    freshAuthTimer.current = window.setTimeout(
      () => setFreshAuthentication(false),
      REAUTH_WINDOW_MS,
    );
    setMessage(
      'Google sign-in confirmed. You can export or delete your data for the next 10 minutes.',
    );
  }, []);

  async function saveChoices(
    field: 'acceptPrivacyNotice' | 'shareAttendeeNameWithOrganizers',
    value: boolean,
  ) {
    if (!accessToken || !choices) return;
    const body = {
      acceptPrivacyNotice: field === 'acceptPrivacyNotice' ? value : acceptedNotice,
      shareAttendeeNameWithOrganizers:
        field === 'shareAttendeeNameWithOrganizers'
          ? value
          : choices.shareAttendeeNameWithOrganizers,
    };
    setSaving(true);
    setMessage('');
    try {
      const { data, response, error } = await createApiClient(accessToken).PATCH(
        '/me/privacy-consents',
        { body },
      );
      if (!response.ok || !data) {
        throw new Error(errorMessage(error, 'Your privacy choice could not be saved.'));
      }
      setChoices(data);
      setAcceptedNotice(data.privacyNoticeVersion === PRIVACY_NOTICE_VERSION);
      setMessage('Your privacy choice has been saved.');
    } catch (reason) {
      setMessage(
        reason instanceof Error ? reason.message : 'Your privacy choice could not be saved.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function downloadData() {
    if (!accessToken) return;
    setSaving(true);
    setMessage('');
    try {
      const { data, response, error } = await createApiClient(accessToken).GET('/me/data-export', {
        cache: 'no-store',
      });
      if (!response.ok || !data) {
        throw new Error(errorMessage(error, 'Your data export could not be created.'));
      }
      const file = new Blob([JSON.stringify(data, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'campuspulse-data-export.json';
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage('Your data export has been downloaded.');
    } catch (reason) {
      setFreshAuthentication(false);
      setMessage(
        reason instanceof Error ? reason.message : 'Your data export could not be created.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function deleteAccount() {
    if (!accessToken || confirmation !== 'DELETE') return;
    setSaving(true);
    setMessage('');
    try {
      const { response, error } = await createApiClient(accessToken).DELETE('/me', {
        body: { confirmation: 'DELETE' },
      });
      if (!response.ok) {
        throw new Error(errorMessage(error, 'Your account could not be deleted.'));
      }
      await clearApplicationCaches();
      clearSession();
      window.location.assign('/');
    } catch (reason) {
      setFreshAuthentication(false);
      setMessage(reason instanceof Error ? reason.message : 'Your account could not be deleted.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-labelledby="privacy-controls-heading"
      className="mt-6 rounded-3xl border border-forest/10 bg-white p-6 shadow-card"
    >
      <h2 className="font-display text-2xl font-bold" id="privacy-controls-heading">
        Privacy and your data
      </h2>
      <p className="mt-2 text-sm leading-6 text-ink/70">
        Read the{' '}
        <Link className="font-semibold text-forest underline" href="/privacy">
          privacy notice
        </Link>{' '}
        for what is collected, who can see it, and how long it is retained.
      </p>

      <div className="mt-5 grid gap-4">
        <label className="flex items-start gap-3">
          <input
            checked={acceptedNotice}
            className="mt-1 size-5 accent-forest"
            disabled={loading || saving}
            onChange={(event) => void saveChoices('acceptPrivacyNotice', event.target.checked)}
            type="checkbox"
          />
          <span>I have read and accept privacy notice version {PRIVACY_NOTICE_VERSION}.</span>
        </label>
        <label className="flex items-start gap-3">
          <input
            checked={choices?.shareAttendeeNameWithOrganizers ?? false}
            className="mt-1 size-5 accent-forest"
            disabled={loading || saving || !choices}
            onChange={(event) =>
              void saveChoices('shareAttendeeNameWithOrganizers', event.target.checked)
            }
            type="checkbox"
          />
          <span>
            Let organizers of my events see my display name and check-in time. Admins can still see
            my email for platform operations.
          </span>
        </label>
      </div>

      <div className="mt-6 border-t border-forest/10 pt-5">
        <h3 className="font-display text-xl font-bold">Export or delete your data</h3>
        <p className="mt-2 text-sm leading-6 text-ink/70">
          These actions require a recent Google sign-in. Re-authentication is valid for up to 10
          minutes.
        </p>
        <div className="mt-4 max-w-sm">
          <GoogleLogin
            buttonLabel="Re-authenticate with Google"
            onAuthenticated={onAuthenticated}
          />
        </div>
        <button
          className="mt-4 rounded-full bg-forest px-5 py-3 font-bold text-white disabled:opacity-60"
          disabled={saving || !freshAuthentication}
          onClick={() => void downloadData()}
          type="button"
        >
          Download my data
        </button>
        <div className="mt-5">
          {!confirmingDeletion ? (
            <button
              className="rounded-full border border-coral px-5 py-3 font-bold text-coral"
              disabled={saving}
              onClick={() => setConfirmingDeletion(true)}
              type="button"
            >
              Delete my account
            </button>
          ) : (
            <div className="rounded-2xl border border-coral/40 bg-coral/5 p-4">
              <p className="font-bold text-coral">This action cannot be undone.</p>
              <p className="mt-2 text-sm leading-6">
                Your account will be anonymized, sessions revoked, and future RSVPs cancelled. Type
                DELETE to confirm.
              </p>
              <label
                className="mt-3 block text-sm font-semibold"
                htmlFor="delete-account-confirmation"
              >
                Confirmation
              </label>
              <input
                autoComplete="off"
                className="mt-1 w-full rounded-xl border border-forest/20 px-3 py-2"
                id="delete-account-confirmation"
                onChange={(event) => setConfirmation(event.target.value)}
                value={confirmation}
              />
              <div className="mt-4 flex flex-wrap gap-3">
                <button
                  className="rounded-full bg-coral px-5 py-3 font-bold text-white disabled:opacity-60"
                  disabled={saving || !freshAuthentication || confirmation !== 'DELETE'}
                  onClick={() => void deleteAccount()}
                  type="button"
                >
                  Permanently delete account
                </button>
                <button
                  className="rounded-full border border-forest/20 px-5 py-3 font-bold"
                  disabled={saving}
                  onClick={() => {
                    setConfirmingDeletion(false);
                    setConfirmation('');
                  }}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      {message && (
        <p aria-live="polite" className="mt-4 text-sm" role="status">
          {message}
        </p>
      )}
    </section>
  );
}

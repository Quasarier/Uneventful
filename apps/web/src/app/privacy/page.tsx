import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Privacy notice',
  description: 'How Uneventful uses and protects campus event data.',
};

export default function PrivacyNoticePage() {
  return (
    <main className="mx-auto max-w-3xl px-5 py-12">
      <Link className="text-sm font-bold text-forest underline underline-offset-4" href="/">
        Uneventful
      </Link>
      <article className="mt-8 rounded-3xl border border-forest/10 bg-white p-6 shadow-card sm:p-10">
        <p className="eyebrow">Privacy notice · version 1.0</p>
        <h1 className="font-display mt-3 text-4xl font-black tracking-tight">
          Your data on campus
        </h1>
        <p className="mt-5 leading-7 text-ink/80">
          Uneventful uses account, event, RSVP, ticket, check-in, notification, and report data to
          provide campus event services, protect accounts, and respond to safety reports. The
          purposes and legal bases in our data inventory are provisional assumptions and may need
          review for your jurisdiction.
        </p>

        <h2 className="font-display mt-8 text-2xl font-bold">Who can see your information</h2>
        <ul className="mt-3 list-disc space-y-2 pl-6 leading-7 text-ink/80">
          <li>
            Organizers can see attendee display names and check-in times only when you enable
            attendee-name sharing in your profile. They do not receive attendee email addresses.
          </li>
          <li>
            Administrators can access your university email and account details for platform
            operations, safety reports, and account support.
          </li>
          <li>
            Event analytics are aggregate only. Groups smaller than the configured minimum are
            suppressed or combined; no student-level attendance history is shown in analytics.
          </li>
          <li>
            Reports are visible to administrators. A reported club or its organizers do not see the
            reporter's identity.
          </li>
        </ul>

        <h2 className="font-display mt-8 text-2xl font-bold">Retention</h2>
        <p className="mt-3 leading-7 text-ink/80">
          Defaults are configured by the service operator and are documented in the{' '}
          <Link className="font-semibold text-forest underline" href="/profile">
            data controls
          </Link>
          : expired or revoked refresh tokens are removed after 30 days; terminal notification
          outbox and delivery records after 90 days; expired push subscriptions after 365 days;
          event tickets are removed and attendance is anonymized 365 days after the event; resolved
          reports are removed after 365 days. Account deletion anonymizes your profile and removes
          sessions, preferences, consents, push subscriptions, and derived recommendation caches.
          Immutable audit records are retained with stable pseudonymous references. Backups expire
          under the deployment retention schedule; restored backups must rerun deletion and
          retention jobs before access is restored.
        </p>

        <h2 className="font-display mt-8 text-2xl font-bold">Your choices and rights</h2>
        <p className="mt-3 leading-7 text-ink/80">
          You can opt out of personalized recommendations, control whether organizers see your
          display name, export your own data, or request account deletion from your profile. Export
          and deletion require a recent Google sign-in. Deletion cancels future RSVPs and preserves
          only anonymized attendance needed for aggregate reporting.
        </p>
        <p className="mt-6 text-sm text-ink/70">
          Effective version: 1.0. Contact your campus platform administrator for privacy questions.
        </p>
      </article>
    </main>
  );
}

import { requireStaff } from '@/lib/auth';
import PushSetup from './PushSetup';

export const dynamic = 'force-dynamic';

/** Phone notifications: install the CRM as an app and turn on push alerts, one device at a time. */
export default async function NotificationsPage() {
  await requireStaff();
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Phone notifications</h1>
        <p className="text-sm text-[var(--text-tertiary)]">
          New leads, texts, missed calls, bookings and signed estimates pop up on this phone like any other app.
          Turn it on once on each phone or computer you use.
        </p>
      </div>
      <PushSetup />
    </div>
  );
}

import { createClient } from '@/lib/supabase/server';
import { requireAdmin } from '@/lib/auth';
import { APP_URL } from '@/lib/notify';
import CopyBox from '../email/CopyBox';

export const dynamic = 'force-dynamic';

const on = (v: string | undefined) => v === '1' || v === 'true';

/** Facebook & Instagram DMs: what the Meta app needs (callback URL, verify token), what is set, and when the last DM arrived. */
export default async function SocialInboxPage() {
  await requireAdmin();
  const supabase = createClient();
  const [{ data: setting, error }, { data: last }] = await Promise.all([
    supabase.from('app_settings').select('value').eq('key', 'meta_verify_token').maybeSingle(),
    supabase.from('messages').select('created_at').in('channel', ['facebook', 'instagram']).order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ]);
  const token = typeof setting?.value === 'string' ? setting.value : null;
  if (error || !token) return <div className="card text-sm">Facebook and Instagram aren&apos;t ready yet. They need database update 0071.</div>;

  const lastAt = last?.created_at
    ? new Date(last.created_at).toLocaleString('en-US', { timeZone: 'America/Detroit', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : null;
  const checks = [
    { label: 'Receiving switched on (FF_META_INBOX)', ok: on(process.env.FF_META_INBOX) },
    { label: 'App secret set (META_APP_SECRET)', ok: !!process.env.META_APP_SECRET },
    { label: 'Page token set (META_PAGE_TOKEN), needed for names and replies', ok: !!process.env.META_PAGE_TOKEN },
  ];

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Facebook &amp; Instagram</h1>
        <p className="text-sm text-[var(--text-tertiary)]">
          Messages to the Sanchez Junk &amp; Haul Co. Facebook Page and Instagram account show up in the Inbox, and you can answer them there.
          Meta only allows a reply within 24 hours of the customer&apos;s last message.
          {lastAt ? ` Last message received ${lastAt}.` : ' No message has come in yet.'}
        </p>
      </div>
      <div className="card space-y-2 text-sm">
        <h2 className="font-semibold">Status</h2>
        <ul className="space-y-1">
          {checks.map((c) => <li key={c.label}>{c.ok ? '✓' : '○'} {c.label}</li>)}
        </ul>
      </div>
      <div className="card space-y-2 text-sm">
        <h2 className="font-semibold">Connect (once)</h2>
        <ol className="list-decimal space-y-1 pl-5">
          <li>In Meta for Developers, open the business app (or create one) and add Messenger and Instagram messaging.</li>
          <li>Under Webhooks, set the callback URL and verify token below, then subscribe the Page and Instagram account to <b>messages</b>.</li>
          <li>Put the app secret and a long-lived Page token in Netlify as META_APP_SECRET and META_PAGE_TOKEN, then turn on FF_META_INBOX.</li>
          <li>Until Meta approves the app, only people with a role on the app get through. Approval needs pages_messaging and instagram_manage_messages.</li>
        </ol>
      </div>
      <CopyBox title="Callback URL" text={`${APP_URL}/api/webhooks/meta`} />
      <CopyBox title="Verify token" text={token} />
    </div>
  );
}

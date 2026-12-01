import { createClient } from '@/lib/supabase/server';
import { requireAdmin } from '@/lib/auth';
import { gmailScript } from '@/lib/gmailScript';
import { APP_URL } from '@/lib/notify';
import CopyBox from './CopyBox';

export const dynamic = 'force-dynamic';

/** Email inbox setup: the Gmail sync script with this CRM's token, and whether mail has arrived yet. */
export default async function EmailInboxPage() {
  await requireAdmin();
  const supabase = createClient();
  const [{ data: setting, error }, { data: last }] = await Promise.all([
    supabase.from('app_settings').select('value').eq('key', 'email_ingest_token').maybeSingle(),
    supabase.from('messages').select('created_at').eq('channel', 'email').order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ]);
  const token = typeof setting?.value === 'string' ? setting.value : null;
  if (error || !token) return <div className="card text-sm">Email isn&apos;t ready yet. It needs database update 0070.</div>;

  const lastAt = last?.created_at
    ? new Date(last.created_at).toLocaleString('en-US', { timeZone: 'America/Detroit', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : null;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Email inbox</h1>
        <p className="text-sm text-[var(--text-tertiary)]">
          Emails to the business Gmail show up in the Inbox next to texts and missed calls. Receipts, newsletters and no-reply senders are left out.
          {lastAt ? ` Last email received ${lastAt}.` : ' No email has come in yet.'}
        </p>
      </div>
      <div className="card space-y-2 text-sm">
        <h2 className="font-semibold">Set up (once, about 2 minutes)</h2>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Sign in to the business Gmail, open script.google.com and start a new project.</li>
          <li>Replace everything in the editor with the script below and save.</li>
          <li>Pick <b>install</b> in the function menu, press <b>Run</b> and allow access when Google asks.</li>
        </ol>
        <p className="text-[var(--text-tertiary)]">The script only reads mail. It runs every 5 minutes and picks up the last 3 days on its first run.</p>
      </div>
      <CopyBox text={gmailScript(APP_URL, token)} />
    </div>
  );
}

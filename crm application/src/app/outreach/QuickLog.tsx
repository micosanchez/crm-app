'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { toast } from '@/components/Feedback';
import { fmtYmd } from '@/lib/dates';
import { followUpDate, type Channel, type Outcome } from '@/lib/outreach';

const AGAIN_DAYS = 3; // no answer, a message left or an email sent comes back around in 3 days

/** One tap logs the try and puts them back on the list. "Talked" opens the person to write down what was said. */
export default function QuickLog({ id, phone, email, today }: { id: string; phone: string | null; email: string | null; today: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function log(channel: Channel, outcome: Outcome | null) {
    setBusy(true);
    const next = followUpDate(today, AGAIN_DAYS);
    const { error } = await createClient().rpc('log_outreach', { p: { prospect_id: id, channel, outcome, next_follow_up_on: next } });
    setBusy(false);
    if (error) { toast(`Couldn't log it: ${error.message}`, 'error'); return; }
    toast(`Logged. Back on your list ${fmtYmd(next, { weekday: 'short', month: 'short', day: 'numeric' })}.`);
    router.refresh();
  }
  const b = 'btn-ghost min-h-[44px] flex-1 whitespace-nowrap px-2';
  return (
    <div className="mt-3 flex gap-2">
      {phone ? (
        <>
          <a href={`tel:${phone}`} className="btn-primary min-h-[44px] flex-1 px-2">Call</a>
          <button className={b} disabled={busy} onClick={() => log('call', 'no_answer')}>No answer</button>
          <button className={b} disabled={busy} onClick={() => log('call', 'left_message')}>Left msg</button>
        </>
      ) : email ? (
        <>
          <a href={`mailto:${email}`} className="btn-primary min-h-[44px] flex-1 px-2">Email</a>
          <button className={b} disabled={busy} onClick={() => log('email', null)}>Emailed</button>
        </>
      ) : null}
      <Link href={`/outreach/${id}#log`} className={b}>{phone ? 'Talked' : 'Log'}</Link>
    </div>
  );
}

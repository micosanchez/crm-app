'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { toast } from '@/components/Feedback';
import { CHANNELS, OUTCOMES, followUpDate, type Channel, type Outcome } from '@/lib/outreach';

const AGAIN = [['Tomorrow', 1], ['3 days', 3], ['1 week', 7], ['1 month', 30]] as const;
const pill = (on: boolean) => `min-h-[40px] rounded-md px-3 text-sm font-medium ${on ? 'bg-[var(--brand-primary)] text-white' : 'bg-gray-100 text-gray-600'}`;

/** What happened, what was said, and when to reach out again. */
export default function LogForm({ id, today, nextStep, followUp }: { id: string; today: string; nextStep: string | null; followUp: string | null }) {
  const router = useRouter();
  const [channel, setChannel] = useState<Channel>('call');
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [body, setBody] = useState('');
  const [next, setNext] = useState(followUp && followUp > today ? followUp : '');
  const [step, setStep] = useState(nextStep ?? '');
  const [busy, setBusy] = useState(false);
  const ended = outcome === 'not_interested';

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (channel === 'note' && !body.trim()) { toast('Write the note first.', 'error'); return; }
    setBusy(true);
    const { error } = await createClient().rpc('log_outreach', { p: {
      prospect_id: id, channel, outcome: channel === 'note' ? null : outcome, body,
      ...(ended ? {} : { next_follow_up_on: next, next_step: step }),
    } });
    setBusy(false);
    if (error) { toast(`Couldn't log it: ${error.message}`, 'error'); return; }
    setBody(''); setOutcome(null);
    toast('Logged');
    router.refresh();
  }

  return (
    <form id="log" onSubmit={save} className="card scroll-mt-4 space-y-3">
      <p className="panel-label">Log a contact</p>
      <div className="flex flex-wrap gap-1.5">{(Object.keys(CHANNELS) as Channel[]).map((c) => <button key={c} type="button" aria-pressed={channel === c} className={pill(channel === c)} onClick={() => setChannel(c)}>{CHANNELS[c]}</button>)}</div>
      {channel === 'text' && <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>Texts from the business line log themselves. Use this for texts from your own phone.</p>}
      {channel !== 'note' && <div className="flex flex-wrap gap-1.5">{(Object.keys(OUTCOMES) as Outcome[]).map((o) => <button key={o} type="button" aria-pressed={outcome === o} className={pill(outcome === o)} onClick={() => setOutcome(outcome === o ? null : o)}>{OUTCOMES[o]}</button>)}</div>}
      <textarea className="input" rows={3} aria-label="What was said" placeholder="What was said" value={body} onChange={(e) => setBody(e.target.value)} />
      {!ended && (
        <>
          <div>
            <p className="panel-label mb-1">Follow up</p>
            <div className="flex flex-wrap gap-1.5">
              {AGAIN.map(([label, n]) => { const d = followUpDate(today, n); return <button key={label} type="button" aria-pressed={next === d} className={pill(next === d)} onClick={() => setNext(next === d ? '' : d)}>{label}</button>; })}
              <input type="date" aria-label="Follow-up date" className="input w-auto" min={today} value={next} onChange={(e) => setNext(e.target.value)} />
            </div>
          </div>
          <input className="input min-h-[44px]" aria-label="Next step" placeholder="Next step, like send W-9 and insurance" value={step} onChange={(e) => setStep(e.target.value)} />
        </>
      )}
      <button className="btn-primary min-h-[44px] w-full" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
    </form>
  );
}

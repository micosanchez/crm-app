'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { toast, promptDialog } from '@/components/Feedback';
import { STAGES, STAGE_LABEL, type Stage } from '@/lib/outreach';

/** Stage picker and "Start estimate" (for them, or for someone they sent). */
export default function PersonActions({ id, name, stage }: { id: string; name: string; stage: Stage }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function setStage(s: string) {
    setBusy(true);
    const { error } = await createClient().from('prospects').update({ stage: s, ...(s === 'dead' ? { next_follow_up_on: null } : {}) }).eq('id', id);
    setBusy(false);
    if (error) toast(`Couldn't change the stage: ${error.message}`, 'error'); else router.refresh();
  }
  async function estimate() {
    const who = await promptDialog('Who is the estimate for? Change the name if they sent you a homeowner.', name);
    if (who === null) return;
    setBusy(true);
    const { data, error } = await createClient().rpc('prospect_start_estimate', { p_prospect: id, p_name: who });
    setBusy(false);
    if (error) { toast(`Couldn't start the estimate: ${error.message}`, 'error'); return; }
    router.push(`/estimates/${data}`);
  }
  return (
    <div className="flex gap-2">
      <select aria-label="Stage" className="input min-h-[44px] flex-1" value={stage} disabled={busy} onChange={(e) => setStage(e.target.value)}>{STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}</select>
      <button className="btn-ghost min-h-[44px] flex-1" disabled={busy} onClick={estimate}>Start estimate</button>
    </div>
  );
}

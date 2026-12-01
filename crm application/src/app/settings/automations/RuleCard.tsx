'use client';
import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { toast } from '@/components/Feedback';
import { TEMPLATE_VARS, unknownVars, renderRule, type Rule } from '@/lib/automations';

const STAGE: Record<string, string> = { lead: 'A lead', estimate: 'A quote', job: 'A job' };
const SAMPLE = { first_name: 'Pat', name: 'Pat Doe', business: 'Sanchez Junk & Haul Co.', quote_number: '1042', booking_link: 'https://crmsjh.netlify.app/book/…', when: 'Saturday, Dec 6, 8:00 AM to 12:00 PM', title: 'Garage cleanout' };

export default function RuleCard({ rule }: { rule: Rule }) {
  const [r, setR] = useState(rule);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(r) !== JSON.stringify(rule);
  const bad = unknownVars(r.template);

  async function save(next: Rule) {
    setSaving(true);
    const { error } = await createClient().from('automation_rules')
      .update({ enabled: next.enabled, template: next.template, delay_hours: next.delay_hours, stop_if_replied: next.stop_if_replied, updated_at: new Date().toISOString() })
      .eq('id', next.id);
    setSaving(false);
    if (error) toast(`Couldn't save: ${error.message}`, 'error');
    else { Object.assign(rule, next); setR({ ...next }); toast(next.enabled ? 'Rule saved and on' : 'Rule saved (off)'); }
  }

  return (
    <div className="card space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">{r.name}</h2>
          <p className="text-sm text-[var(--text-tertiary)]">
            {STAGE[r.entity]} moves to <b>{r.to_status}</b>
            {r.delay_hours ? `, then ${r.delay_hours} hours later` : ''}: {r.action === 'notify_owner' ? 'text you' : 'text the customer'}.
          </p>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-sm">
          <input type="checkbox" checked={r.enabled} disabled={saving || bad.length > 0} onChange={(e) => save({ ...r, enabled: e.target.checked })} />
          {r.enabled ? 'On' : 'Off'}
        </label>
      </div>
      <label className="block text-sm">Message
        <textarea className="input mt-1 w-full" rows={3} value={r.template} onChange={(e) => setR({ ...r, template: e.target.value })} />
      </label>
      <p className="text-xs text-[var(--text-muted)]">You can use: {TEMPLATE_VARS.map((v) => `{${v}}`).join(' ')}</p>
      {bad.length > 0 && <p className="text-xs font-semibold text-[var(--status-danger)]">Unknown: {bad.map((v) => `{${v}}`).join(' ')}. Fix before turning on.</p>}
      <p className="rounded bg-[var(--surface-secondary)] p-2 text-sm">Preview: {renderRule(r.template, SAMPLE)}</p>
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label>Wait <input className="input w-20" type="number" min={0} max={720} value={r.delay_hours} onChange={(e) => setR({ ...r, delay_hours: Math.max(0, Math.min(720, Number(e.target.value) || 0)) })} /> hours</label>
        {r.action === 'text_customer' && (
          <label className="flex items-center gap-2"><input type="checkbox" checked={r.stop_if_replied} onChange={(e) => setR({ ...r, stop_if_replied: e.target.checked })} /> Skip if they texted back</label>
        )}
        {dirty && <button className="btn-primary px-4 py-2" disabled={saving || bad.length > 0} onClick={() => save(r)}>{saving ? 'Saving…' : 'Save'}</button>}
      </div>
    </div>
  );
}

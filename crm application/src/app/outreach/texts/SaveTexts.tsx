'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { toast } from '@/components/Feedback';
import { formatPhone } from '@/lib/requests';
import { fmtShort } from '@/lib/dates';

type Row = { phone: string; first_body: string; last_body: string; last_at: string; replied: boolean; name: string; place: string };

export default function SaveTexts({ rows: initial }: { rows: Row[] }) {
  const router = useRouter();
  const [rows, setRows] = useState(initial.map((r) => ({ ...r, on: !!r.name })));
  const [busy, setBusy] = useState(false);
  const picked = rows.filter((r) => r.on && r.name.trim());
  const patch = (phone: string, p: Partial<(typeof rows)[number]>) => setRows((rs) => rs.map((r) => (r.phone === phone ? { ...r, ...p } : r)));

  async function save() {
    setBusy(true);
    const { data, error } = await createClient().rpc('add_prospects', { p_rows: picked.slice(0, 500).map((r) => ({ name: r.name, phone: r.phone, source: 'text', source_detail: r.place })) });
    setBusy(false);
    if (error) { toast(`Couldn't save them: ${error.message}`, 'error'); return; }
    const r = data as { added: number; rejected: { name: string; reason: string }[] };
    toast(r.rejected.length ? `Saved ${r.added}. ${r.rejected.length} failed: ${r.rejected[0].name}, ${r.rejected[0].reason}` : `Saved ${r.added} people`);
    router.push('/outreach'); router.refresh();
  }

  if (!rows.length) return <p className="card text-sm">Everyone you texted is saved.</p>;
  return (
    <>
      <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>Names come from your texts. Untick anyone who isn&apos;t a prospect.</p>
      <ul className="grid grid-cols-1 gap-2 pb-16 md:grid-cols-2">
        {rows.map((r) => (
          <li key={r.phone} className="card flex gap-3">
            <input type="checkbox" className="mt-2 h-6 w-6 shrink-0 accent-[var(--brand-secondary)]" checked={r.on} aria-label={`Save ${r.name || formatPhone(r.phone)}`} onChange={(e) => patch(r.phone, { on: e.target.checked })} />
            <div className="min-w-0 flex-1">
              <input className="input min-h-[40px]" placeholder="Name" aria-label="Name" value={r.name} onChange={(e) => patch(r.phone, { name: e.target.value, on: !!e.target.value.trim() })} />
              <p className="mt-1 text-xs" style={{ color: 'var(--text-tertiary)' }}>{formatPhone(r.phone)} · {fmtShort(r.last_at)}{r.replied && <strong> · replied</strong>}</p>
              <p className="mt-0.5 line-clamp-2 text-sm">{r.place || r.last_body}</p>
            </div>
          </li>
        ))}
      </ul>
      <div className="fixed inset-x-0 bottom-16 z-30 px-4 md:static md:px-0" style={{ marginBottom: 'env(safe-area-inset-bottom)' }}>
        <button className="btn-primary min-h-[48px] w-full" disabled={busy || !picked.length} onClick={save}>{busy ? 'Saving…' : `Save ${picked.length} people`}</button>
      </div>
    </>
  );
}

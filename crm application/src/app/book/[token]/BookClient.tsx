'use client';
import { useEffect, useState } from 'react';

type Slot = { start: string; end: string; label: string };
type Data = { title: string; booked: string | null; slots: Slot[] };

const wrap: React.CSSProperties = { maxWidth: 520, margin: '0 auto', padding: '32px 16px', fontFamily: 'system-ui, sans-serif', color: '#1c1b1a' };
const brand = '#5b1225';

export default function BookClient({ token }: { token: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/public/booking?token=${encodeURIComponent(token)}`)
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error); setData(j); })
      .catch((e) => setError(e.message || 'Something went wrong.'));
  }, [token]);

  async function book(s: Slot) {
    setBusy(s.start); setError(null);
    const r = await fetch('/api/public/booking', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, start: s.start }) });
    const j = await r.json().catch(() => ({}));
    setBusy(null);
    if (r.ok) setDone(j.booked);
    else {
      setError(j.error ?? 'That time could not be booked.');
      fetch(`/api/public/booking?token=${encodeURIComponent(token)}`).then((x) => x.json()).then((d) => d.slots && setData(d)).catch(() => {});
    }
  }

  // Group by day: the label starts "Saturday, Dec 6, …"
  const days = new Map<string, Slot[]>();
  for (const s of data?.slots ?? []) {
    const day = s.label.split(', ').slice(0, 2).join(', ');
    days.set(day, [...(days.get(day) ?? []), s]);
  }

  return (
    <main style={wrap}>
      <p style={{ fontSize: 13, letterSpacing: 1, textTransform: 'uppercase', color: brand, fontWeight: 700 }}>Sanchez Junk &amp; Haul Co.</p>
      <h1 style={{ fontSize: 24, margin: '6px 0 4px' }}>Pick a day for your job</h1>
      {data && <p style={{ color: '#6b6966', marginTop: 0 }}>{data.title}</p>}

      {done || data?.booked ? (
        <div style={{ marginTop: 20, padding: 16, borderRadius: 12, background: '#eef7f2', border: '1px solid #cfe7da' }}>
          <p style={{ margin: 0, fontWeight: 600 }}>You&apos;re booked{done ? '' : ' already'}: {done ?? data?.booked}.</p>
          <p style={{ margin: '6px 0 0', fontSize: 14, color: '#3f3d3b' }}>We&apos;ll text you a reminder the day before. Need a different time? Just reply to our text.</p>
        </div>
      ) : (
        <>
          {error && <p role="alert" style={{ color: '#b03040', fontWeight: 600 }}>{error}</p>}
          {!data && !error && <p style={{ color: '#6b6966' }}>Loading open times…</p>}
          {data && days.size === 0 && <p>No open times in the next two weeks. Reply to our text and we&apos;ll find one with you.</p>}
          {Array.from(days.entries()).map(([day, slots]) => (
            <section key={day} style={{ marginTop: 18 }}>
              <h2 style={{ fontSize: 15, margin: '0 0 8px', color: '#3f3d3b' }}>{day}</h2>
              <div style={{ display: 'grid', gap: 8 }}>
                {slots.map((s) => (
                  <button key={s.start} onClick={() => book(s)} disabled={!!busy}
                    style={{ textAlign: 'left', padding: '12px 14px', borderRadius: 10, border: `1px solid ${brand}`, background: busy === s.start ? brand : '#fff', color: busy === s.start ? '#fff' : brand, fontSize: 16, fontWeight: 600, cursor: busy ? 'wait' : 'pointer' }}>
                    {s.label.split(', ').slice(2).join(', ')}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </>
      )}
    </main>
  );
}

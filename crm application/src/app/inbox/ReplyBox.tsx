'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { toast } from '@/components/Feedback';

/** Reply over the business line; marks the open conversation read. */
export default function ReplyBox({ phone, unreadIds }: { phone: string; unreadIds: string[] }) {
  const router = useRouter();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const ids = unreadIds.join(',');

  useEffect(() => {
    if (!ids) return;
    createClient().from('messages').update({ read_at: new Date().toISOString() }).in('id', ids.split(','))
      .then(({ error }) => { if (!error) router.refresh(); });
  }, [ids, router]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const content = text.trim();
    if (!content || busy) return;
    setBusy(true);
    const res = await fetch('/api/text', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to: phone, content }) });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { toast(body.error ?? 'The text did not send.', 'error'); return; }
    setText('');
    toast('Sent');
    // The sent text appears in the thread when Quo confirms delivery.
    setTimeout(() => router.refresh(), 2500);
  }

  return (
    <form onSubmit={send} className="flex items-end gap-2 border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
      <textarea className="input min-h-[44px] flex-1 resize-y" rows={2} placeholder="Text back…" value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(e); }} />
      <button className="btn-primary" disabled={busy || !text.trim()}>{busy ? 'Sending…' : 'Send'}</button>
    </form>
  );
}

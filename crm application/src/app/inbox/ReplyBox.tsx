'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { toast } from '@/components/Feedback';

/** Reply over the business line, or to a Facebook/Instagram DM; marks the open conversation read. Email-only threads are answered from Gmail. */
export default function ReplyBox({ thread, unreadIds }: { thread: string; unreadIds: string[] }) {
  const social = /^(fb|ig):/.test(thread);
  const phone = social || thread.startsWith('email:') ? null : thread;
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
    if (!content || busy || (!phone && !social)) return;
    setBusy(true);
    const res = social
      ? await fetch('/api/social/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ thread, content }) })
      : await fetch('/api/text', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to: phone, content }) });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { toast(body.error ?? 'The message did not send.', 'error'); return; }
    setText('');
    toast('Sent');
    // The sent text appears in the thread when Quo confirms delivery.
    setTimeout(() => router.refresh(), 2500);
  }

  if (!phone && !social) return <p className="border-t pt-3 text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}>No phone number on file, so reply with Email back.</p>;

  return (
    <form onSubmit={send} className="flex items-end gap-2 border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
      <textarea className="input min-h-[44px] flex-1 resize-y" rows={2} placeholder={social ? 'Reply…' : 'Text back…'} value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(e); }} />
      <button className="btn-primary" disabled={busy || !text.trim()}>{busy ? 'Sending…' : 'Send'}</button>
    </form>
  );
}

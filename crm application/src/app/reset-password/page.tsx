'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import BrandMark from '@/components/BrandMark';

/** Landing page for the emailed reset link: confirms the link, then sets a new password. */
export default function ResetPasswordPage() {
  const router = useRouter();
  const [ready, setReady] = useState<'checking' | 'ok' | 'bad'>('checking');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const supabase = createClient();
    (async () => {
      const url = new URL(window.location.href);
      const hash = new URLSearchParams(url.hash.slice(1));
      if (url.searchParams.get('error_description') || hash.get('error_description')) { setReady('bad'); return; }
      const code = url.searchParams.get('code');
      if (code) {
        // The link opens a short-lived session; this page is the only thing it's good for.
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        window.history.replaceState(null, '', '/reset-password');
        if (error) { setReady('bad'); return; }
      } else if (hash.get('access_token') && hash.get('refresh_token')) {
        const { error } = await supabase.auth.setSession({ access_token: hash.get('access_token')!, refresh_token: hash.get('refresh_token')! });
        window.history.replaceState(null, '', '/reset-password');
        if (error) { setReady('bad'); return; }
      }
      const { data: { session } } = await supabase.auth.getSession();
      setReady(session ? 'ok' : 'bad');
    })().catch(() => setReady('bad'));
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) return setError("The two passwords don't match.");
    setBusy(true);
    setError(null);
    const { error } = await createClient().auth.updateUser({ password });
    setBusy(false);
    if (error) return setError(error.message);
    router.push('/');
    router.refresh();
  }

  return (
    <div className="fixed inset-0 flex items-center justify-center bg-[var(--bg-primary)] p-4">
      <div className="w-full max-w-sm">
        <div className="mb-10 flex flex-col items-center text-center">
          <BrandMark size="lg" />
          <p className="mt-2 text-[11px] font-semibold uppercase tracking-[0.25em] text-[var(--text-muted)]">Set a new password</p>
        </div>
        <div className="rounded-lg border border-[var(--border-standard)] bg-[var(--surface-primary)] p-6 shadow-lg">
          {ready === 'checking' && <p className="text-sm">Checking your link…</p>}
          {ready === 'bad' && (
            <div className="space-y-3 text-sm">
              <p>This reset link has expired or was already used. Links only work once, on the device that asked for them.</p>
              <button className="btn-primary w-full py-2.5" onClick={() => router.push('/login')}>Send a new link</button>
            </div>
          )}
          {ready === 'ok' && (
            <form onSubmit={save} className="space-y-3">
              <input className="input" type="password" placeholder="New password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
              <input className="input" type="password" placeholder="New password again" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required minLength={8} />
              {error && <p className="text-sm text-[var(--status-danger)]">{error}</p>}
              <button className="btn-primary w-full py-2.5" disabled={busy}>{busy ? 'Saving…' : 'Save and sign in'}</button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

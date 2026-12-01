'use client';
import { useEffect, useState } from 'react';

type State = 'loading' | 'unsupported' | 'install' | 'off' | 'on' | 'blocked';

function keyBytes(b64: string): ArrayBuffer {
  const raw = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer;
}

export default function PushSetup() {
  const [state, setState] = useState<State>('loading');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
      const standalone = window.matchMedia('(display-mode: standalone)').matches
        || (navigator as Navigator & { standalone?: boolean }).standalone === true;
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        setState(ios && !standalone ? 'install' : 'unsupported'); return;
      }
      if (Notification.permission === 'denied') { setState('blocked'); return; }
      const reg = await navigator.serviceWorker.ready;
      setState((await reg.pushManager.getSubscription()) ? 'on' : 'off');
    })().catch(() => setState('unsupported'));
  }, []);

  async function turnOn() {
    setBusy(true); setMsg(null);
    try {
      // Must run straight from the tap, or iPhone ignores the request.
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { setState(perm === 'denied' ? 'blocked' : 'off'); return; }
      const res = await fetch('/api/push/subscribe');
      const { publicKey, error } = await res.json();
      if (!publicKey) throw new Error(error || 'Could not get the app key.');
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
      const saved = await fetch('/api/push/subscribe', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sub.toJSON()),
      });
      if (!saved.ok) throw new Error((await saved.json()).error || 'Could not save this phone.');
      setState('on'); setMsg('Notifications are on for this phone.');
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Something went wrong.');
    } finally { setBusy(false); }
  }

  async function turnOff() {
    setBusy(true); setMsg(null);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await fetch('/api/push/subscribe', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) });
        await sub.unsubscribe();
      }
      setState('off'); setMsg('Notifications are off for this phone.');
    } finally { setBusy(false); }
  }

  async function test() {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch('/api/push/test', { method: 'POST' });
      const j = await r.json();
      setMsg(r.ok ? 'Sent. It should pop up in a few seconds.' : j.error || 'Could not send.');
    } finally { setBusy(false); }
  }

  if (state === 'loading') return <div className="card text-sm">Checking this phone…</div>;
  if (state === 'install') return (
    <div className="card space-y-2 text-sm">
      <h2 className="font-semibold">Add the app to your Home Screen first</h2>
      <p>iPhone only sends notifications to apps on the Home Screen.</p>
      <ol className="list-decimal space-y-1 pl-5">
        <li>In Safari, tap the <b>Share</b> button.</li>
        <li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
        <li>Open <b>SJHC</b> from your Home Screen and come back to Settings › Notifications.</li>
      </ol>
      <p className="text-[var(--text-tertiary)]">Needs iOS 16.4 or newer.</p>
    </div>
  );
  if (state === 'unsupported') return <div className="card text-sm">This browser can&apos;t show notifications. On iPhone, open the CRM from its Home Screen icon.</div>;
  if (state === 'blocked') return (
    <div className="card space-y-1 text-sm">
      <h2 className="font-semibold">Notifications are blocked</h2>
      <p>On iPhone: Settings › Notifications › SJHC, then turn on Allow Notifications and come back here.</p>
    </div>
  );

  return (
    <div className="card space-y-3 text-sm">
      <p>{state === 'on' ? '✓ Notifications are on for this phone.' : 'Notifications are off for this phone.'}</p>
      <div className="flex flex-wrap gap-2">
        {state === 'off' && <button className="btn-primary" disabled={busy} onClick={turnOn}>Turn on notifications</button>}
        {state === 'on' && <button className="btn-primary" disabled={busy} onClick={test}>Send a test</button>}
        {state === 'on' && <button className="btn-ghost" disabled={busy} onClick={turnOff}>Turn off</button>}
      </div>
      {msg && <p className="text-[var(--text-tertiary)]">{msg}</p>}
    </div>
  );
}

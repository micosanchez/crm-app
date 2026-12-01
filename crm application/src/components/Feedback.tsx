'use client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

/**
 * In-app replacements for window.alert / confirm / prompt.
 *   toast('Saved')                         — non-blocking message, auto-hides
 *   await confirmDialog('Delete this?')    — resolves true / false
 *   await promptDialog('Reason?', 'x')     — resolves the text, or null on cancel
 * <FeedbackHost /> is mounted once in the root layout.
 */

type Toast = { id: number; text: string; tone: 'info' | 'error' };
type Dialog = {
  kind: 'confirm' | 'prompt';
  message: string;
  value: string;
  confirmLabel: string;
  danger: boolean;
  resolve: (v: boolean | string | null) => void;
};

let toasts: Toast[] = [];
let dialogs: Dialog[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
let snapshot = { toasts, dialog: dialogs[0] as Dialog | undefined };
const emit = () => { snapshot = { toasts, dialog: dialogs[0] }; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

const ERROR_HINT = /fail|error|could not|couldn't|can't|cannot|not allowed|denied|invalid|missing|required/i;

export function toast(text: unknown, tone?: 'info' | 'error') {
  const t = String(text ?? '');
  if (typeof window === 'undefined' || !t) return;
  const id = nextId++;
  toasts = [...toasts, { id, text: t, tone: tone ?? (ERROR_HINT.test(t) ? 'error' : 'info') }].slice(-4);
  emit();
  setTimeout(() => { toasts = toasts.filter((x) => x.id !== id); emit(); }, Math.min(9000, 3500 + t.length * 40));
}

function openDialog(d: Omit<Dialog, 'resolve'>): Promise<boolean | string | null> {
  // No host (e.g. server render) — fall back to the browser so nothing silently passes.
  if (typeof window === 'undefined') return Promise.resolve(d.kind === 'confirm' ? false : null);
  if (listeners.size === 0) {
    return Promise.resolve(d.kind === 'confirm' ? window.confirm(d.message) : window.prompt(d.message, d.value));
  }
  return new Promise((resolve) => { dialogs = [...dialogs, { ...d, resolve }]; emit(); });
}

export function confirmDialog(message: string, opts: { confirmLabel?: string; danger?: boolean } = {}): Promise<boolean> {
  const danger = opts.danger ?? /delete|remove|void|cancel|revert|archive|stop/i.test(message);
  return openDialog({ kind: 'confirm', message, value: '', confirmLabel: opts.confirmLabel ?? 'Confirm', danger }) as Promise<boolean>;
}

export function promptDialog(message: string, defaultValue = ''): Promise<string | null> {
  return openDialog({ kind: 'prompt', message, value: defaultValue, confirmLabel: 'OK', danger: false }) as Promise<string | null>;
}

function close(result: boolean | string | null) {
  const [d, ...rest] = dialogs;
  if (!d) return;
  dialogs = rest;
  emit();
  d.resolve(result);
}

export default function FeedbackHost() {
  const { toasts: list, dialog } = useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!dialog) return;
    setValue(dialog.value);
    const t = setTimeout(() => (dialog.kind === 'prompt' ? inputRef.current?.select() : okRef.current?.focus()), 0);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(dialog.kind === 'confirm' ? false : null); };
    window.addEventListener('keydown', onKey);
    return () => { clearTimeout(t); window.removeEventListener('keydown', onKey); };
  }, [dialog]);

  const cancel = () => close(dialog?.kind === 'confirm' ? false : null);
  const ok = () => close(dialog?.kind === 'confirm' ? true : value);

  return (
    <>
      <div aria-live="polite" className="no-print pointer-events-none fixed inset-x-0 bottom-20 z-[70] flex flex-col items-center gap-2 px-4 md:bottom-6">
        {list.map((t) => (
          <div key={t.id} role="status"
            className="hud-rise pointer-events-auto max-w-md rounded-xl px-4 py-2.5 text-sm font-medium shadow-lg"
            style={{
              background: t.tone === 'error' ? 'var(--status-danger)' : 'var(--text-primary)',
              color: '#fff',
            }}>
            {t.text}
          </div>
        ))}
      </div>

      {dialog && (
        <div className="no-print fixed inset-0 z-[80] flex items-end justify-center bg-black/40 p-4 sm:items-center" onClick={cancel}>
          <form role="dialog" aria-modal="true" aria-label={dialog.message}
            className="card hud-rise w-full max-w-md space-y-4"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => { e.preventDefault(); ok(); }}>
            <p className="whitespace-pre-line text-sm" style={{ color: 'var(--text-primary)' }}>{dialog.message}</p>
            {dialog.kind === 'prompt' && (
              <input ref={inputRef} className="input" value={value} onChange={(e) => setValue(e.target.value)} />
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost" onClick={cancel}>Cancel</button>
              <button ref={okRef} type="submit" className="btn-primary"
                style={dialog.danger ? { background: 'var(--status-danger)', borderColor: 'var(--status-danger)' } : undefined}>
                {dialog.confirmLabel}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

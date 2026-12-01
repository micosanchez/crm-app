'use client';
import { useEffect } from 'react';
import Link from 'next/link';

/** Catches a crash in any page so the user sees a way out instead of a blank screen. */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <div className="card mx-auto mt-10 max-w-md space-y-3 text-center">
      <h1 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>This page didn&apos;t load</h1>
      <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>
        Nothing was lost. Try again, or head back to the dashboard.
        {error.digest ? <span className="mt-1 block text-xs">Ref {error.digest}</span> : null}
      </p>
      <div className="flex justify-center gap-2">
        <button className="btn-primary" onClick={reset}>Try again</button>
        <Link href="/" className="btn-ghost">Dashboard</Link>
      </div>
    </div>
  );
}

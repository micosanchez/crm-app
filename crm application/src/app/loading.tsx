/** Shown instantly on every navigation while the next page's data loads. */
export default function Loading() {
  const bar = (w: string, h = 'h-4') => <div className={`${h} ${w} animate-pulse rounded-md`} style={{ background: 'var(--bg-tertiary)' }} />;
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      {bar('w-48', 'h-7')}
      <div className="grid gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((i) => <div key={i} className="card space-y-2">{bar('w-1/3', 'h-3')}{bar('w-1/2', 'h-6')}</div>)}
      </div>
      <div className="card space-y-3">
        {[0, 1, 2, 3, 4].map((i) => <div key={i} className="flex gap-3">{bar('w-1/4')}{bar('flex-1')}{bar('w-16')}</div>)}
      </div>
    </div>
  );
}

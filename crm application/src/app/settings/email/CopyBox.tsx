'use client';
import { toast } from '@/components/Feedback';

export default function CopyBox({ text, title = 'Gmail script' }: { text: string; title?: string }) {
  return (
    <div className="card space-y-2">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">{title}</h2>
        <button className="btn-primary" onClick={() => navigator.clipboard.writeText(text).then(() => toast('Copied'), () => toast('Copy failed, select the text instead', 'error'))}>
          Copy
        </button>
      </div>
      <pre className="max-h-80 overflow-auto rounded-lg p-3 text-xs" style={{ background: 'var(--bg-tertiary)' }}>{text}</pre>
    </div>
  );
}

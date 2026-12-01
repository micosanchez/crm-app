'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { mutate } from '@/lib/offline/sync';
import { JOB_PIPELINE, type Job, type JobStatus } from '@/lib/types';
import { toast } from '@/components/Feedback';

const LABELS: Record<JobStatus, string> = {
  lead: 'Leads', scheduled: 'Scheduled', in_progress: 'In progress',
  completed: 'Completed', invoiced: 'Invoiced', paid: 'Paid', cancelled: 'Cancelled',
};

export default function KanbanBoard({ jobs: initial, invoiceByJob = {} }: {
  jobs: Job[];
  /** job id → its live invoice id, so money moves go through the invoice. */
  invoiceByJob?: Record<string, string>;
}) {
  const router = useRouter();
  const [jobs, setJobs] = useState(initial);
  const [dragId, setDragId] = useState<string | null>(null);

  async function moveJob(id: string, status: JobStatus) {
    const invoiceId = invoiceByJob[id];
    // Same rules as the job page: invoicing creates the invoice; paying happens on it.
    if (status === 'invoiced' && !invoiceId) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) { toast('Generating an invoice needs a connection.'); return; }
      const res = await fetch('/api/invoices', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ job_id: id }),
      });
      if (!res.ok) { toast('Could not generate the invoice.'); return; }
      router.refresh();
      return;
    }
    if (status === 'paid' && invoiceId) {
      router.push(`/invoices/${invoiceId}`);
      return;
    }
    const prev = jobs.find((j) => j.id === id)?.status;
    setJobs((js) => js.map((j) => (j.id === id ? { ...j, status } : j))); // optimistic
    const res = await mutate({ table: 'jobs', op: 'update', id, label: 'job', payload: { status } });
    if (res.status === 'failed') {
      if (prev) setJobs((js) => js.map((j) => (j.id === id ? { ...j, status: prev } : j))); // revert
      toast(`Couldn't move job: ${res.error}`);
      return;
    }
    router.refresh();
  }

  return (
    <div className="flex gap-3 overflow-x-auto pb-4">
      {JOB_PIPELINE.map((status) => {
        const col = jobs.filter((j) => j.status === status);
        return (
          <div key={status}
            className="min-w-[240px] flex-1 rounded-xl bg-gray-100 p-2"
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => dragId && moveJob(dragId, status)}>
            <p className="mb-2 px-1 text-sm font-semibold text-gray-600">
              {LABELS[status]} <span className="text-gray-400">({col.length})</span>
            </p>
            <div className="space-y-2">
              {col.map((j) => (
                <div key={j.id} draggable
                  onDragStart={() => setDragId(j.id)}
                  onDragEnd={() => setDragId(null)}
                  className="cursor-grab rounded-lg border border-gray-200 bg-white p-3 shadow-sm active:cursor-grabbing">
                  <Link href={`/jobs/${j.id}`} className="font-medium hover:text-brand-700">{j.title}</Link>
                  <p className="text-xs text-gray-500">{j.customers?.name}</p>
                  {(j.billed_value ?? j.estimated_value) != null && <p className="text-xs font-semibold text-brand-700">${Number(j.billed_value ?? j.estimated_value).toFixed(0)}</p>}
                  {/* Mobile-friendly advance button (drag/drop is desktop) */}
                  {status !== 'paid' && (
                    <button
                      className="mt-2 w-full rounded-md bg-gray-100 py-1 text-xs font-medium text-gray-600 hover:bg-brand-50 hover:text-brand-700"
                      onClick={() => moveJob(j.id, JOB_PIPELINE[JOB_PIPELINE.indexOf(status) + 1])}>
                      → {JOB_PIPELINE[JOB_PIPELINE.indexOf(status) + 1] === 'invoiced' && !invoiceByJob[j.id]
                        ? 'Generate invoice'
                        : JOB_PIPELINE[JOB_PIPELINE.indexOf(status) + 1] === 'paid' && invoiceByJob[j.id]
                          ? 'Mark paid on invoice'
                          : LABELS[JOB_PIPELINE[JOB_PIPELINE.indexOf(status) + 1]]}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

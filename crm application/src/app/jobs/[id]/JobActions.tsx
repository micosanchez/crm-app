'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { mutate } from '@/lib/offline/sync';
import DeleteRecordButton from '@/components/DeleteRecordButton';
import { CANCEL_REASONS, JOB_PIPELINE, type Job, type JobStatus } from '@/lib/types';
import { toast, confirmDialog, promptDialog } from '@/components/Feedback';

export default function JobActions({ job, hasInvoice, invoiceId, isStaff = true }: {
  job: Job; hasInvoice: boolean; invoiceId?: string | null; isStaff?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const idx = JOB_PIPELINE.indexOf(job.status);
  let next: JobStatus | undefined = job.status === 'cancelled' ? undefined : JOB_PIPELINE[idx + 1];
  // Technicians move a job through the field stages only — invoicing is back office.
  if (!isStaff && next && !['in_progress', 'completed'].includes(next)) next = undefined;
  // The invoice is the record of money: mark it paid there so the payment is written down.
  const paidViaInvoice = next === 'paid' && hasInvoice && !!invoiceId;

  async function advance() {
    if (!next) return;
    if (paidViaInvoice) { router.push(`/invoices/${invoiceId}`); return; }
    setBusy(true);
    if (next === 'invoiced' && !hasInvoice) {
      // Generate invoice server-side (requires connectivity; invoicing is a back-office step)
      const res = await fetch('/api/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ job_id: job.id }),
      });
      if (!res.ok) toast('Could not generate invoice — are you online?');
    } else {
      const res = await mutate({ table: 'jobs', op: 'update', id: job.id, label: 'job', payload: { status: next } });
      if (res.status === 'failed') { setBusy(false); toast(`Couldn't update job: ${res.error}`); return; }
    }
    setBusy(false);
    router.refresh();
  }

  async function setStatus(status: JobStatus, confirmMsg?: string) {
    if (confirmMsg && !await confirmDialog(confirmMsg)) return;
    const payload: Record<string, unknown> = { status };
    if (status === 'cancelled') {
      const reason = (await promptDialog(`Why? One of: ${CANCEL_REASONS.join(', ')}`, 'customer_cancelled'))?.trim();
      if (!reason || !(CANCEL_REASONS as readonly string[]).includes(reason)) { toast('Pick one of the listed reasons.'); return; }
      payload.cancel_reason = reason;
    }
    setBusy(true);
    const res = await mutate({ table: 'jobs', op: 'update', id: job.id, label: 'job', payload });
    setBusy(false);
    if (res.status === 'failed') { toast(`Couldn't update job: ${res.error}`); return; }
    router.refresh();
  }

  return (
    <div className="flex flex-wrap gap-2">
      {next && (
        <button className="btn-primary" onClick={advance} disabled={busy}>
          {busy ? 'Working…' : next === 'invoiced' && !hasInvoice ? 'Generate invoice' : paidViaInvoice ? 'Mark paid on invoice →' : `Mark ${next.replace('_', ' ')}`}
        </button>
      )}
      {/* Couldn't do the job (no access, customer bailed, etc.) — keep the record, drop it from the pipeline */}
      {isStaff && job.status !== 'cancelled' && job.status !== 'paid' && (
        <button
          className="btn-ghost"
          style={{ color: 'var(--status-danger)' }}
          disabled={busy}
          onClick={() => setStatus('cancelled', 'Cancel this job? It stays on the record but leaves the pipeline, field list, and revenue numbers.')}>
          Cancel job
        </button>
      )}
      {isStaff && job.status === 'cancelled' && (
        <button className="btn-ghost" disabled={busy} onClick={() => setStatus('scheduled')}>
          Reopen job
        </button>
      )}
      {isStaff && job.status === 'paid' && (
        <button className="btn-ghost" disabled={busy}
          onClick={() => setStatus('in_progress', 'Reopen this closed job for correction? Its invoice and payments stay as they are.')}>
          Reopen for correction
        </button>
      )}
      {isStaff && !hasInvoice && job.status !== 'paid' && (
        <DeleteRecordButton table="jobs" id={job.id} redirectTo="/jobs" label="job"
          confirmMessage="Delete this job for good? This can’t be undone. (To just drop it from the pipeline, use Cancel job instead.)"
          linkedHint="If it has an invoice, delete that first." />
      )}
    </div>
  );
}

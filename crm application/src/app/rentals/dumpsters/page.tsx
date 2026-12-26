import { createClient } from '@/lib/supabase/server';
import { requireStaff } from '@/lib/auth';
import { ymd } from '@/lib/dates';
import { Cluster, Cell } from '@/components/Hud';
import RentalsNav from '../RentalsNav';
import DumpsterManager, { type Dumpster, type Trailer } from './DumpsterManager';

export const dynamic = 'force-dynamic';

/** Dumpster trailers: which one is where, who has it, and what's next. Money lives on the linked job + invoice. */
export default async function DumpstersPage() {
  await requireStaff();
  const supabase = createClient();
  const select = '*, jobs(id, address, scheduled_start, customer_id, customers(name, phone), invoices(id, status, total, amount_paid, voided_at, deleted_at))';
  const [{ data: trailers, error }, { data: active }, { data: past }, { data: customers }] = await Promise.all([
    supabase.from('dumpster_trailers').select('*').neq('status', 'retired').order('created_at').order('name'),
    supabase.from('dumpster_rentals').select(select).in('status', ['booked', 'out', 'picked_up']).order('drop_date'),
    supabase.from('dumpster_rentals').select(select).eq('status', 'done').order('dumped_on', { ascending: false }).limit(20),
    supabase.from('customers').select('id, name, address').order('name'),
  ]);
  const today = ymd();
  const rentals = (active ?? []) as unknown as Dumpster[];
  const n = (s: string) => rentals.filter((r) => r.status === s).length;
  const late = rentals.filter((r) => r.status === 'out' && r.pickup_date < today).length;
  return (
    <div className="space-y-4">
      <div><p className="panel-label">Rentals</p><h1 className="text-2xl">Dumpster trailers</h1></div>
      <RentalsNav active="/rentals/dumpsters" />
      {error ? <p className="card text-sm text-red-700">Dumpster rentals aren&apos;t set up in the database yet. Run migration 0075 in Supabase. ({error.message})</p> : <>
        <Cluster cols="grid-cols-2 sm:grid-cols-4">
          <Cell label="Booked" value={String(n('booked'))} />
          <Cell label="At a customer" value={String(n('out'))} />
          <Cell label="Full, needs dumping" value={String(n('picked_up'))} tone={n('picked_up') ? 'var(--status-warning)' : undefined} />
          <Cell label="Late pickup" value={String(late)} tone={late ? 'var(--status-danger)' : undefined} />
        </Cluster>
        <DumpsterManager trailers={(trailers ?? []) as Trailer[]} rentals={rentals} past={(past ?? []) as unknown as Dumpster[]} customers={customers ?? []} today={today} />
      </>}
    </div>
  );
}

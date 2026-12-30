import { createClient } from '@/lib/supabase/server';
import { requireStaff } from '@/lib/auth';
import PersonForm from '../PersonForm';

export const dynamic = 'force-dynamic';

export default async function NewPersonPage({ searchParams }: { searchParams: { phone?: string; name?: string; company?: string; from?: string } }) {
  await requireStaff();
  const { data } = await createClient().from('accounts_crm').select('id, name').eq('is_test', false).order('name');
  const { phone = '', name = '', company = '', from = '' } = searchParams;
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Add person</h1>
      <div className="card"><PersonForm companies={data ?? []} initial={{ phone, name, company, source_detail: from }} /></div>
    </div>
  );
}

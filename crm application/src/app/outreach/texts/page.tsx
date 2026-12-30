import { createClient } from '@/lib/supabase/server';
import { requireStaff } from '@/lib/auth';
import { parseOutreachText } from '@/lib/outreach';
import SaveTexts from './SaveTexts';

export const dynamic = 'force-dynamic';

/** Numbers we texted first that aren't a customer or in Outreach. The name and address come from the text itself. */
export default async function TextsPage() {
  await requireStaff();
  const { data, error } = await createClient().rpc('outreach_unsaved');
  const rows = ((data ?? []) as { phone: string; first_body: string; last_body: string; last_at: string; replied: boolean }[])
    .map((r) => { const t = parseOutreachText(r.first_body); return { ...r, name: t.name ?? '', place: t.place ?? '' }; });
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Save people you texted</h1>
      {error ? <p className="card text-sm">Couldn&apos;t load them: {error.message}</p> : <SaveTexts rows={rows} />}
    </div>
  );
}

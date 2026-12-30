import Link from 'next/link';

const TABS = [['/outreach', 'Today'], ['/outreach/people', 'People'], ['/outreach/companies', 'Companies'], ['/outreach/numbers', 'Numbers']];

export default function OutreachNav({ active }: { active: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-2xl font-bold">Outreach</h1>
      <Link href="/outreach/new" className="btn-primary min-h-[44px]">+ Add person</Link>
      <nav className="flex w-full gap-1 text-sm">
        {TABS.map(([href, label]) => (
          <Link key={href} href={href} className={`flex min-h-[44px] flex-1 items-center justify-center rounded-md px-3 sm:flex-none ${active === href ? 'bg-[var(--brand-primary)] text-white' : 'text-gray-600 hover:bg-gray-100'}`}>{label}</Link>
        ))}
      </nav>
    </div>
  );
}

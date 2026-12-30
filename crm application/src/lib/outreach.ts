/** Outreach: labels and small pure helpers. No app imports, so scripts/check-outreach.mjs can run it directly. */

export const STAGES = ['new', 'contacted', 'talking', 'quoted', 'booked', 'partner', 'dead'] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABEL: Record<Stage, string> = {
  new: 'To contact', contacted: 'Contacted', talking: 'Talking', quoted: 'Quoted', booked: 'Booked', partner: 'Partner', dead: 'Dead',
};
export const CHANNELS = { call: 'Call', text: 'Text', email: 'Email', in_person: 'In person', dm: 'DM', note: 'Note' } as const;
export type Channel = keyof typeof CHANNELS;
export const OUTCOMES = {
  no_answer: 'No answer', left_message: 'Left message', spoke: 'Talked', meeting_set: 'Meeting set',
  estimate_requested: 'Wants an estimate', not_interested: 'Not interested',
} as const;
export type Outcome = keyof typeof OUTCOMES;
export const COMPANY_TYPES = {
  hoa_management: 'HOA / condo management', association: 'Association', property_manager: 'Property manager', apartment_complex: 'Apartment complex',
  realtor: 'Realtor / brokerage', landlord: 'Landlord', estate_sale: 'Estate sale company', storage: 'Self storage', contractor: 'Contractor',
  nonprofit_league: 'Nonprofit / league', business: 'Business', other: 'Other',
} as const;
export type CompanyType = keyof typeof COMPANY_TYPES;
export const COMPANY_STAGE_LABEL = {
  prospect: 'Prospect', contacted: 'Contacted', meeting: 'Meeting', trial_job: 'Trial job', active: 'Active', inactive: 'Inactive',
} as const;

export interface Prospect {
  id: string; name: string; title: string | null; account_id: string | null; phone: string | null; phone_e164: string | null; email: string | null;
  stage: Stage; next_follow_up_on: string | null; next_step: string | null; notes: string | null; source: string; source_detail: string | null;
  do_not_contact: boolean; last_at: string | null; last_channel: Channel | null; last_direction: 'inbound' | 'outbound' | null; last_body: string | null;
  created_at: string; accounts_crm?: { id: string; name: string; phone?: string | null } | null;
}
export interface Company {
  id: string; name: string; type: CompanyType; stage: keyof typeof COMPANY_STAGE_LABEL; phone: string | null; email: string | null; website: string | null;
  address: string | null; notes: string | null; parent_account_id: string | null;
}
export interface Activity {
  id: string; prospect_id: string; channel: Channel; direction: 'inbound' | 'outbound'; outcome: Outcome | 'missed_call' | null; body: string | null; happened_at: string; logged: boolean;
}
export interface OutreachNumbers {
  outreaches: number; people: number; by_channel: Record<string, number>; by_day: { day: string; n: number }[]; conversations: number;
  estimates_requested: number; estimates_sent: number; jobs_booked: number; revenue_booked: number; partners: number;
}
export interface OutreachReport {
  from: string; to: string;
  plan: { start_on: string | null; days: number; daily_goal: number; today: number; this_week: number; total: number; day: number | null; days_left: number | null; starts_in: number | null };
  outreach: OutreachNumbers;
  business: { estimates_requested: number; estimates_sent: number; jobs_booked: number; revenue_booked: number; cash_collected: number; gross_profit: number; cash_on_hand: number | null; monthly_need: number | null; runway_days: number | null };
}

/** n days after a YYYY-MM-DD; a Saturday or Sunday rolls to Monday, since offices are closed. */
export function followUpDate(today: string, n: number): string {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  const dow = d.getUTCDay();
  if (n > 0 && (dow === 0 || dow === 6)) d.setUTCDate(d.getUTCDate() + (dow === 6 ? 2 : 1));
  return d.toISOString().slice(0, 10);
}

/** What an outreach text already tells us: "Hi Chad, ... your rental at 12 Oak St in Taylor. ..." → { name: 'Chad', place: '12 Oak St in Taylor' }. */
export function parseOutreachText(body: string): { name: string | null; place: string | null } {
  const name = body.match(/^\s*(?:hi|hey|hello)\s+(?:there\b)?([A-Z][\w'’-]*(?:\s+(?!Mico\b)[A-Z][\w'’-]+)?)\s*[,!]/i)?.[1] ?? null;
  const place = body.match(/\b(\d+\s+(?:[\w'’.#-]+\s+){1,5}?in\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*)/)?.[1] ?? body.match(/\bat\s+(\d+\s+[^.,?!\n]{3,40})[.,?!\n]/)?.[1] ?? null;
  return { name: name && /^[A-Z]/.test(name) ? name : null, place };
}

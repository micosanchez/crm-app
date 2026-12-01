/**
 * Stage automations — pure helpers. The hourly cron (/api/cron/follow-ups) runs the queue
 * that the 0069 triggers fill whenever a lead, quote or job enters a stage.
 */
export type Entity = 'lead' | 'estimate' | 'job';
export type Action = 'text_customer' | 'notify_owner';

export interface Rule {
  id: string; name: string; enabled: boolean; entity: Entity; to_status: string;
  delay_hours: number; action: Action; template: string; stop_if_replied: boolean;
}

/** The variables a rule's template may use. None of them carries a price. */
export const TEMPLATE_VARS = ['first_name', 'name', 'business', 'quote_number', 'booking_link', 'when', 'title'] as const;
export type Vars = Partial<Record<(typeof TEMPLATE_VARS)[number], string>>;

/** Fill {var} placeholders; a blank first name turns "Hi {first_name}," into "Hi,". */
export function renderRule(template: string, v: Vars): string {
  return template
    .replace(/\{(\w+)\}/g, (_, k: string) => (v as Record<string, string | undefined>)[k] ?? '')
    .replace(/[ \t]+([,.!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** Placeholders in a template that aren't known variables (shown as a warning on the settings screen). */
export function unknownVars(template: string): string[] {
  const known = new Set<string>(TEMPLATE_VARS);
  return Array.from(new Set(Array.from(template.matchAll(/\{(\w+)\}/g), (m) => m[1]).filter((k) => !known.has(k))));
}

/** Runs still pending this long after they fell due are dropped, so a stale nudge never goes out days late. */
export const STALE_HOURS = 72;

export type Verdict = { go: true } | { go: false; status: 'skipped'; reason: string };

/** Decide whether a due run should still fire. */
export function decide(args: {
  rule: Pick<Rule, 'enabled' | 'to_status' | 'stop_if_replied'>;
  currentStatus: string | null;
  dueAt: string;
  queuedAt: string;
  lastInboundAt: string | null;
  now: Date;
}): Verdict {
  if (!args.rule.enabled) return { go: false, status: 'skipped', reason: 'rule turned off' };
  if (args.currentStatus === null) return { go: false, status: 'skipped', reason: 'record not found' };
  if (args.currentStatus !== args.rule.to_status) return { go: false, status: 'skipped', reason: `moved on to ${args.currentStatus}` };
  if (args.rule.stop_if_replied && args.lastInboundAt && Date.parse(args.lastInboundAt) > Date.parse(args.queuedAt)) {
    return { go: false, status: 'skipped', reason: 'customer replied' };
  }
  if (args.now.getTime() - Date.parse(args.dueAt) > STALE_HOURS * 3600e3) return { go: false, status: 'skipped', reason: 'too late to send' };
  return { go: true };
}

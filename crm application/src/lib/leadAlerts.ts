/**
 * Speed-to-lead alerts: a lead nobody has answered gets Mico a text at 5 minutes,
 * and again at 15. Pure logic here; the cron route does the I/O.
 */

export interface OpenLead {
  id: string;
  name: string | null;
  phone: string | null;
  source: string | null;
  created_at: string;
}

export interface DueAlert { lead: OpenLead; level: 5 | 15; minutes: number; event: string }

export const ALERT_LEVELS = [15, 5] as const;
/** Alerts go out 7am–10pm Detroit; an overnight lead gets one alert at 7am. */
export const ALERT_START_HOUR = 7;
export const ALERT_END_HOUR = 22;

export const alertEvent = (level: 5 | 15) => `sms:lead_alert_${level}`;

/**
 * Which leads need a text now. `sent` holds "<event>|<lead id>" for alerts already in the outbox.
 * One alert per lead per run: the highest level that's due and not yet sent; a lead that already
 * got its 15-minute alert gets nothing more.
 */
export function dueAlerts(leads: OpenLead[], sent: Set<string>, now = new Date()): DueAlert[] {
  const out: DueAlert[] = [];
  for (const lead of leads) {
    const minutes = Math.floor((now.getTime() - new Date(lead.created_at).getTime()) / 60000);
    if (sent.has(`${alertEvent(15)}|${lead.id}`)) continue;
    const level = ALERT_LEVELS.find((l) => minutes >= l);
    if (!level || sent.has(`${alertEvent(level)}|${lead.id}`)) continue;
    out.push({ lead, level, minutes, event: alertEvent(level) });
  }
  return out;
}

export function inAlertHours(now = new Date()): boolean {
  const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Detroit', hour: 'numeric', hour12: false }).format(now)) % 24;
  return h >= ALERT_START_HOUR && h < ALERT_END_HOUR;
}

/** Internal text to Mico, never to the customer. */
export function alertText(a: DueAlert, appUrl: string): string {
  const who = a.lead.name?.trim() || 'Unknown';
  const src = a.lead.source && a.lead.source !== 'unknown' ? ` (${a.lead.source.replace(/_/g, ' ')})` : '';
  const wait = a.minutes >= 120 ? `${Math.floor(a.minutes / 60)} hr` : `${a.minutes} min`;
  return `${a.level === 15 ? 'Still waiting' : 'New lead waiting'} ${wait}: ${who}${src}${a.lead.phone ? `, ${a.lead.phone}` : ''}. ${appUrl}/leads`;
}

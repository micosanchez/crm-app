/**
 * The Google Apps Script that copies new business Gmail into the CRM inbox. Settings > Email inbox shows it with the
 * token filled in, so it can be pasted into script.google.com while signed in to the business Gmail.
 * It only reads mail: no labels, no forwarding, no changes to the mailbox.
 */
export function gmailScript(crmUrl: string, token: string): string {
  return `// Sanchez Junk & Haul Co. CRM: copy new Gmail into the CRM inbox.
// Setup: paste this into a new project at script.google.com (signed in to the business Gmail),
// pick "install" in the function menu, press Run once and allow access. It then runs every 5 minutes.
const CRM_URL = '${crmUrl}/api/webhooks/email';
const TOKEN = '${token}';

function install() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('syncInbox').timeBased().everyMinutes(5).create();
  syncInbox();
}

function syncInbox() {
  const props = PropertiesService.getScriptProperties();
  const since = Number(props.getProperty('since') || Math.floor(Date.now() / 1000) - 3 * 86400);
  // Primary inbox mail plus replies sent from Gmail, newer than the last run.
  const threads = GmailApp.search('(in:inbox category:primary OR in:sent) after:' + since, 0, 50);
  const messages = [];
  let newest = since;
  threads.forEach((t) => t.getMessages().forEach((m) => {
    const ts = Math.floor(m.getDate().getTime() / 1000);
    if (ts < since) return;
    newest = Math.max(newest, ts);
    messages.push({ id: m.getId(), thread_id: t.getId(), from: m.getFrom(), to: m.getTo(), subject: m.getSubject(),
      text: m.getPlainBody().slice(0, 8000), date: m.getDate().toISOString() });
  }));
  if (!messages.length) return;
  const res = UrlFetchApp.fetch(CRM_URL, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'X-CRM-Token': TOKEN }, payload: JSON.stringify({ account: Session.getEffectiveUser().getEmail(), messages: messages }) });
  // Only move forward when the CRM took the batch; otherwise the next run sends it again (the CRM skips repeats).
  if (res.getResponseCode() === 200) props.setProperty('since', String(newest));
  else console.log('CRM said ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
}
`;
}

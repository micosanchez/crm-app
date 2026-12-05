"""Connector v3.4.0: itemized quotes (quote_lines_tools.js). Needs migration 0074.
Apply on top of v3.3.0 (patch_v33.py). Usage: python3 patch_v34.py index.js index.patched.js  (prints fails: 0)
Deployed through the Cloudflare dashboard editor with Find/Replace (literal, non-regex), using the
same anchors as below; the module is inserted as one line (esbuild --minify-whitespace)."""
import pathlib, subprocess, sys
S = pathlib.Path(__file__).parent
s = open(sys.argv[1]).read()
fails = 0

def rep(a, b, label=''):
    global s, fails
    if s.count(a) != 1:
        print('anchor not unique/missing:', label or a[:80], s.count(a)); fails += 1; return
    s = s.replace(a, b)

mod = (S / 'quote_lines_tools.js').read_text()
rep('// src/server.ts\nfunction buildServer(env) {', mod + '\n// src/server.ts\nfunction buildServer(env) {', 'module')
rep('registerScrapTools(server, dbc, env);',
    'registerScrapTools(server, dbc, env); try { registerQuoteLineTools(server, dbc, env); } catch (e) { console.error("quote line tools", e); }', 'register')
rep('{ name: "SJHC Connector", version: "3.3.0" }', '{ name: "SJHC Connector", version: "3.4.0" }', 'version')
# send_quote: itemized breakdown in the SMS and email body ("" for one-line quotes, so those are unchanged)
rep('is ready: $${total}. Review and sign here: ${link}`;',
    'is ready: $${total}.${await sjhcQuoteBreakdown(dbc, est.id, "sms") || " "}Review and sign here: ${link}`;', 'send_quote sms')
rep('is ready: $${total}.\\n\\nReview and sign it here:',
    'is ready: $${total}.\\n\\n${await sjhcQuoteBreakdown(dbc, est.id, "email")}Review and sign it here:', 'send_quote email')
# server instructions: drop the one-line-only rule, keep the internal-data rule
rep("quotes always have exactly one line item (job_title + job_description), never itemized, and internal notes/cost breakdowns never appear on anything the customer sees.",
    "a quote is one line (job_title + job_description + total) or itemized (line_items[] + discounts[], totals computed by the CRM); internal notes and cost data (dump fee, fuel, helper labor, margin) never appear on anything the customer sees.", 'instructions')
open(sys.argv[2], 'w').write(s)
print('fails:', fails)

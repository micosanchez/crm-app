"""Connector v3.3.0: scrap income (scrap_tools.js) + complete_job / close_out_job_details take `scrap`.
Apply on top of v3.2.0 (patch_v32.py). Needs migration 0073.
Usage: python3 patch_v33.py index.js index.patched.js   (prints fails: 0)
The bundle-only reports (job_profitability, revenue_summary, dashboard_summary) are patched by
anchors checked against the live bundle when deploying; see SCRAP_REPORT_PATCHES below."""
import pathlib, sys
S = pathlib.Path(__file__).parent
s = open(sys.argv[1]).read()
fails = 0

def rep(a, b, label=''):
    global s, fails
    if s.count(a) != 1:
        print('anchor not unique/missing:', label or a[:80], s.count(a)); fails += 1; return
    s = s.replace(a, b)

SCRAP = 'scrap: external_exports.object({ amount: external_exports.number().positive().describe("What the scrap yard paid, in dollars"), material: external_exports.string().optional(), weight_lbs: external_exports.number().min(0).optional(), sold_to: external_exports.string().optional().describe("Scrap yard"), sold_on: external_exports.string().optional().describe("YYYY-MM-DD, default the completed date"), paid_with: external_exports.string().optional(), notes: external_exports.string().optional() }).optional().describe("Scrap metal sold from this job: residual income, counted in job profit and reports, never on the invoice")'

mod = (S / 'scrap_tools.js').read_text()
rep('// src/server.ts\nfunction buildServer(env) {', mod + '\n// src/server.ts\nfunction buildServer(env) {', 'module')
rep('registerPushTools(server, dbc, env);', 'registerPushTools(server, dbc, env); registerScrapTools(server, dbc, env);', 'register')
rep('{ name: "SJHC Connector", version: "3.2.0" }', '{ name: "SJHC Connector", version: "3.3.0" }', 'version')
# complete_job: accept scrap and pass it to job_close_out
rep('        disposed_at: external_exports.string().optional().describe("When the load was dumped (ISO or YYYY-MM-DD HH:MM Detroit)"),\n        review_requested: external_exports.boolean().optional()\n      }',
    '        disposed_at: external_exports.string().optional().describe("When the load was dumped (ISO or YYYY-MM-DD HH:MM Detroit)"),\n        review_requested: external_exports.boolean().optional(),\n        ' + SCRAP + '\n      }', 'complete_job schema')
rep('"allocate_ticket_ids", "review_requested", "disposed_at"]) if (a[k] !== void 0) p[k] = a[k];',
    '"allocate_ticket_ids", "review_requested", "disposed_at", "scrap"]) if (a[k] !== void 0) p[k] = a[k];', 'applyCloseOutDetails keys')
# close_out_job_details: accept scrap
rep('      review_requested: external_exports.boolean().optional(), completed_on: DATE3.optional(), internal_notes: external_exports.string().optional()\n    }',
    '      review_requested: external_exports.boolean().optional(), completed_on: DATE3.optional(), internal_notes: external_exports.string().optional(),\n      ' + SCRAP + '\n    }', 'close_out schema')
open(sys.argv[2], 'w').write(s)
print('fails:', fails)

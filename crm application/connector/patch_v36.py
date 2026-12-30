"""Connector v3.6.0: outreach (outreach_tools.js). Needs migration 0076.
Works on top of v3.4.0 (live as of Dec 30) or v3.5.0 (patch_v35.py, dumpster branch). Also lets create_account and
update_account use the new company types and set who manages a company.
Usage: python3 patch_v36.py index.js index.patched.js  (prints fails: 0)"""
import pathlib, re, sys
S = pathlib.Path(__file__).parent
s = open(sys.argv[1]).read()
fails = 0

def rep(a, b):
    global s, fails
    if s.count(a) != 1:
        print('anchor not unique/missing:', a[:80], s.count(a)); fails += 1; return
    s = s.replace(a, b)

mod = (S / 'outreach_tools.js').read_text()
rep('// src/server.ts\nfunction buildServer(env) {', mod + '\n// src/server.ts\nfunction buildServer(env) {')
rep('registerScrapTools(server, dbc, env);', 'registerScrapTools(server, dbc, env); try { registerOutreachTools(server, dbc, env); } catch (e) { console.error("outreach tools", e); }')
rep('var ACCOUNT_KINDS = ["property_manager",', 'var ACCOUNT_KINDS = ["hoa_management", "association", "estate_sale", "storage", "property_manager",')
NEW = 'units_managed: external_exports.number().int().optional(), phone: external_exports.string().optional().describe("Main line"), parent_account_id: external_exports.string().uuid().optional().describe("The company that manages this one, e.g. an association\'s HOA manager"),\n      stage: external_exports.enum(ACCOUNT_STAGES)'
OLD = 'units_managed: external_exports.number().int().optional(),\n      stage: external_exports.enum(ACCOUNT_STAGES)'
rep(OLD + '.default("prospect")', NEW + '.default("prospect")')
rep(OLD + '.optional(), rate_card', NEW + '.optional(), rate_card')
m = re.findall(r'\{ name: "SJHC Connector", version: "3\.[45]\.0" \}', s)
rep(m[0] if m else '{ name: "SJHC Connector"', '{ name: "SJHC Connector", version: "3.6.0" }')
open(sys.argv[2], 'w').write(s)
print('fails:', fails)

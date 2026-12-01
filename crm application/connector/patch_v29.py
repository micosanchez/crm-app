"""Connector v2.9.0 (2026-12-01): Phase 2 — list_automations, update_automation, booking_link (phase2_tools.js).
Apply on top of v2.8.0 (patch_v28.py). Needs migration 0069 and the CRM deploy with /api/public/booking.
Usage: python3 patch_v29.py index.js index.patched.js   (prints fails: 0)"""
import pathlib, sys
S = pathlib.Path(__file__).parent
s = open(sys.argv[1]).read()
fails = 0

def rep(a, b):
    global s, fails
    if s.count(a) != 1:
        print('anchor not unique/missing:', a[:80], s.count(a)); fails += 1; return
    s = s.replace(a, b)

mod = (S / 'phase2_tools.js').read_text()
rep('// src/server.ts\nfunction buildServer(env) {', mod + '\n// src/server.ts\nfunction buildServer(env) {')
rep('registerInboxTools(server, dbc, env);', 'registerInboxTools(server, dbc, env); registerPhase2Tools(server, dbc, env);')
rep('{ name: "SJHC Connector", version: "2.8.0" }', '{ name: "SJHC Connector", version: "2.9.0" }')
open(sys.argv[2], 'w').write(s)
print('fails:', fails)

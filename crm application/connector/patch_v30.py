"""Connector v3.0.0 (2026-12-01): Phase 3 — list_emails, source_report (phase3_tools.js).
Apply on top of v2.9.0 (patch_v29.py). Needs migration 0070.
Usage: python3 patch_v30.py index.js index.patched.js   (prints fails: 0)"""
import pathlib, sys
S = pathlib.Path(__file__).parent
s = open(sys.argv[1]).read()
fails = 0

def rep(a, b):
    global s, fails
    if s.count(a) != 1:
        print('anchor not unique/missing:', a[:80], s.count(a)); fails += 1; return
    s = s.replace(a, b)

mod = (S / 'phase3_tools.js').read_text()
rep('// src/server.ts\nfunction buildServer(env) {', mod + '\n// src/server.ts\nfunction buildServer(env) {')
rep('registerPhase2Tools(server, dbc, env);', 'registerPhase2Tools(server, dbc, env); registerPhase3Tools(server, dbc, env);')
rep('{ name: "SJHC Connector", version: "2.9.0" }', '{ name: "SJHC Connector", version: "3.0.0" }')
open(sys.argv[2], 'w').write(s)
print('fails:', fails)

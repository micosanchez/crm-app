"""Connector v2.8.0 (2026-12-01): inbox + text automations, for the CRM's Quo webhook that replaces the
sjhc-auto-reply Worker. Adds list_conversations, get_conversation and automation_status (inbox_tools.js).
Needs migrations 0067 + 0068 and CRM main @ 537051c or later.
Usage: python3 patch_v28.py index.js index.patched.js   (prints fails: 0)"""
import pathlib, sys
S = pathlib.Path(__file__).parent
src_path, out = sys.argv[1], sys.argv[2]
s = open(src_path).read()
fails = 0

def rep(a, b):
    global s, fails
    if s.count(a) != 1:
        print('anchor not unique/missing:', a[:80], s.count(a)); fails += 1; return
    s = s.replace(a, b)

inbox = (S / 'inbox_tools.js').read_text()
rep('// src/server.ts\nfunction buildServer(env) {', inbox + '\n// src/server.ts\nfunction buildServer(env) {')
rep('  registerRentalTools(server, dbc, env);\n', '  registerRentalTools(server, dbc, env);\n  registerInboxTools(server, dbc, env);\n')
rep('{ name: "SJHC Connector", version: "2.7.0" }', '{ name: "SJHC Connector", version: "2.8.0" }')

open(out, 'w').write(s)
print('fails:', fails)

"""Connector v3.5.0: dumpster trailer rentals (dumpster_tools.js). Needs migration 0075.
Apply on top of v3.4.0 (patch_v34.py). Usage: python3 patch_v35.py index.js index.patched.js  (prints fails: 0)"""
import pathlib, sys
S = pathlib.Path(__file__).parent
s = open(sys.argv[1]).read()
fails = 0

def rep(a, b):
    global s, fails
    if s.count(a) != 1:
        print('anchor not unique/missing:', a[:80], s.count(a)); fails += 1; return
    s = s.replace(a, b)

mod = (S / 'dumpster_tools.js').read_text()
rep('// src/server.ts\nfunction buildServer(env) {', mod + '\n// src/server.ts\nfunction buildServer(env) {')
rep('registerScrapTools(server, dbc, env);', 'registerScrapTools(server, dbc, env); try { registerDumpsterTools(server, dbc, env); } catch (e) { console.error("dumpster tools", e); }')
rep('{ name: "SJHC Connector", version: "3.4.0" }', '{ name: "SJHC Connector", version: "3.5.0" }')
open(sys.argv[2], 'w').write(s)
print('fails:', fails)

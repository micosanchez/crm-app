"""Connector v3.2.0: push_devices (push_tools.js).
Apply on top of v3.1.0 (patch_v31.py). Needs migration 0072.
Usage: python3 patch_v32.py index.js index.patched.js   (prints fails: 0)"""
import pathlib, sys
S = pathlib.Path(__file__).parent
s = open(sys.argv[1]).read()
fails = 0

def rep(a, b):
    global s, fails
    if s.count(a) != 1:
        print('anchor not unique/missing:', a[:80], s.count(a)); fails += 1; return
    s = s.replace(a, b)

mod = (S / 'push_tools.js').read_text()
rep('// src/server.ts\nfunction buildServer(env) {', mod + '\n// src/server.ts\nfunction buildServer(env) {')
rep('registerPhase4Tools(server, dbc, env);', 'registerPhase4Tools(server, dbc, env); registerPushTools(server, dbc, env);')
rep('{ name: "SJHC Connector", version: "3.1.0" }', '{ name: "SJHC Connector", version: "3.2.0" }')
open(sys.argv[2], 'w').write(s)
print('fails:', fails)

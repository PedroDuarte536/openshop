#!/usr/bin/env python3
"""Two servers of one shop, customers' changes through both of them all the time, and the shop moving from database to
database while one of the servers is killed or frozen at a random moment. Afterwards both have to be on the same
database, and everything that was answered with "done" has to be there.

    python3 scripts/stress-database-move.py [rounds=15] [seed]          Node 26 as `node`; everything in a temporary folder
    POSTGRES_URL=postgres://… python3 scripts/stress-database-move.py   also to and from PostgreSQL (its schema "stress" is replaced)
"""
import json, os, random, shutil, signal, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROUNDS, SEED = int(sys.argv[1]) if len(sys.argv) > 1 else 15, int(sys.argv[2]) if len(sys.argv) > 2 else random.randrange(10**6)
PG, D = os.environ.get("POSTGRES_URL"), tempfile.mkdtemp(prefix="stress-")
TARGETS = [{"driver": "openshop.sqlite", "values": {"file": "a.db"}}, {"driver": "openshop.sqlite", "values": {"file": "b.db"}}] + ([{"driver": "openshop.postgres", "values": {"schema": "stress"}, "secrets": {"url": PG}}] if PG else [])
ENV = {k: v for k, v in os.environ.items() if k not in ("POSTGRES_URL", "MONGO_URL")} | {"DB_PATH": f"{D}/shop.db", "ADDONS_DIR": f"{D}/addons", "SECRETS_KEY_FILE": f"{D}/key", "UPLOAD_DIR": f"{D}/up", "AUTH_SECRET": "stress", "ADMIN_EMAIL": "o@x.io", "ADMIN_PASSWORD": "a-good-password-1"}
servers = {3111: None, 3112: None}

def start(port):
    servers[port] = subprocess.Popen(["node", "apps/api/src/main.ts"], cwd=ROOT, env={**ENV, "PORT": str(port), "SITE_DIR": f"{D}/site{port}"}, stdin=subprocess.DEVNULL, stdout=open(f"{D}/{port}.log", "a"), stderr=subprocess.STDOUT)
    for _ in range(400):
        try:
            if call(port, "GET", "/health", timeout=2)[0] == 200: return
        except OSError: pass
        time.sleep(0.15)
    sys.exit(f"{port} didn't start:\n{open(f'{D}/{port}.log').read()[-2000:]}")
def call(port, method, path, body=None, timeout=150):
    r = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method=method, data=json.dumps(body).encode() if body is not None else None, headers={"content-type": "application/json", "authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(r, timeout=timeout) as x: return x.status, json.load(x)
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b"{}")

token, done, numbers, running, refused = "", [], iter(range(10**9)), True, 0
def customer(port):
    global refused
    while running:
        slug = f"c-{next(numbers)}"
        try:
            if call(port, "POST", "/api/categories", {"name": slug, "slug": slug})[0] == 201: done.append(slug)
            else: refused += 1
        except OSError: refused += 1; time.sleep(0.2)
        time.sleep(0.02)

random.seed(SEED); print(f"seed {SEED}, in {D}")
for port in servers: start(port)
token = call(3111, "POST", "/api/auth/login", {"email": "o@x.io", "password": "a-good-password-1"})[1]["token"]
for port in servers: [threading.Thread(target=customer, args=(port,), daemon=True).start() for _ in range(2)]
try:
    for n in range(ROUNDS):
        mover, other, what, delay = random.choice(list(servers)), random.choice(list(servers)), random.choice(["kill", "kill", "freeze", "nothing"]), random.uniform(0, 2.2)
        now = call(mover, "GET", "/api/database")[1]["current"]["about"]
        to = random.choice([t for t in TARGETS if t["values"].get("file", "schema stress") not in now])
        status, body = call(mover, "POST", "/api/database/move", {**to, "replace": True}); assert status == 202, body
        time.sleep(delay)
        if what == "kill": servers[other].kill(); servers[other].wait(); time.sleep(random.uniform(0, 3)); start(other)
        # Shorter and longer than a server may be silent before the others give it up.
        if what == "freeze": servers[other].send_signal(signal.SIGSTOP); time.sleep(random.choice([3, 28, 40])); servers[other].send_signal(signal.SIGCONT)
        for _ in range(600):
            v = [call(p, "GET", "/api/database")[1] for p in servers]
            if all(not x["move"] or x["move"]["state"] not in ("copying", "closing") for x in v) and v[0]["current"]["about"] == v[1]["current"]["about"]: break
            time.sleep(0.2)
        else: sys.exit(f"they don't agree: {v}")
        must = set(done); time.sleep(0.3)
        lost = [len(must - {c["slug"] for c in call(p, "GET", "/api/shop/categories")[1]}) for p in servers]
        print(f"{n + 1}: server {mover} moves it, {what} {other if what != 'nothing' else ''} after {delay:.1f} s: {v[0]['move']['state']}, on {v[0]['current']['about'][:50]}; {len(must)} changes, lost {lost}, refused {refused}", flush=True)
        if any(lost): sys.exit("changes were lost")
    print("Nothing was lost.")
finally:
    running = False
    for p in servers.values(): p.send_signal(signal.SIGCONT); p.terminate()
    for p in servers.values(): p.wait()
    shutil.rmtree(D, ignore_errors=True)

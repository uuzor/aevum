#!/usr/bin/env python3
"""Fystack sandbox smoke test for the Stellar path.

Read-only by default. Pass --create-wallet to provision an MPC wallet if the
workspace has none.

    python3 scripts/fystack_smoke.py
    python3 scripts/fystack_smoke.py --create-wallet

Signing per https://docs.fystack.io/authentication:
    canonical = method=&path=&timestamp=&body=   (body = exact bytes sent)
    ACCESS-SIGN = base64( hex( HMAC-SHA256(secret, canonical) ) )
"""

import base64
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load_env(path=os.path.join(ROOT, '.env')):
    env = {}
    with open(path, encoding='utf-8') as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            key, _, value = line.partition('=')
            env[key.strip()] = value.strip()
    return env


ENV = load_env()
BASE = ENV['FYSTACK_BASE_URL'].rstrip('/')
API_KEY = ENV['FYSTACK_API_KEY']
API_SECRET = ENV['FYSTACK_API_SECRET']
WORKSPACE_ID = ENV['FYSTACK_WORKSPACE_ID']

PREFIX = '/api/v1'


def sign(method, path, body=''):
    ts = str(int(time.time()))
    canonical = f'method={method}&path={path}&timestamp={ts}&body={body}'
    digest = hmac.new(API_SECRET.encode(), canonical.encode(), hashlib.sha256).hexdigest()
    return ts, base64.b64encode(digest.encode()).decode()


def call(method, route, body_obj=None, query=''):
    """route is the API path after /api/v1, e.g. '/wallets'."""
    body = json.dumps(body_obj, separators=(',', ':')) if body_obj is not None else ''
    path = PREFIX + route
    ts, sig = sign(method, path, body)

    url = BASE + route + (('?' + query) if query else '')
    req = urllib.request.Request(url, method=method, data=body.encode() if body else None)
    req.add_header('ACCESS-API-KEY', API_KEY)
    req.add_header('ACCESS-TIMESTAMP', ts)
    req.add_header('ACCESS-SIGN', sig)
    req.add_header('Content-Type', 'application/json')
    req.add_header('Accept', 'application/json')
    try:
        with urllib.request.urlopen(req, timeout=45) as resp:
            return resp.status, json.loads(resp.read().decode() or '{}')
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode(errors='replace')
        try:
            return exc.code, json.loads(raw)
        except json.JSONDecodeError:
            return exc.code, {'raw': raw[:300]}
    except Exception as exc:  # noqa: BLE001
        return None, {'error': f'{type(exc).__name__}: {exc}'}


def show(label, status, payload, limit=700):
    print(f'\n--- {label}')
    print(f'    HTTP {status}')
    text = json.dumps(payload, indent=2) if isinstance(payload, dict) else str(payload)
    print('    ' + text[:limit].replace('\n', '\n    '))
    return status


print('Fystack sandbox smoke test')
print(f'  base      : {BASE}')
print(f'  workspace : {WORKSPACE_ID}')
print(f'  api key   : {API_KEY[:8]}… ({len(API_KEY)} chars)')
print(f'  secret    : {len(API_SECRET)} chars')

# 1. Auth check: list wallets in the workspace.
status, payload = call('GET', f'/workspaces/{WORKSPACE_ID}/wallets')
show('GET /workspaces/:id/wallets  (auth check)', status, payload)

if status != 200:
    print('\nAuth failed — stopping before any writes.')
    sys.exit(1)

wallets = (payload.get('data') or {}).get('wallets') or payload.get('data') or []
if isinstance(wallets, dict):
    wallets = wallets.get('items', [])

print(f'\n    wallets found: {len(wallets)}')
for w in wallets[:5]:
    print(f"      - {w.get('id') or w.get('wallet_id')}  {w.get('name')}  {w.get('wallet_type')}  {w.get('status')}")

# 2. Stellar network + assets from the public catalogue.
status, payload = call('GET', '/networks', query='search=Stellar')
show('GET /networks?search=Stellar', status, payload)

status, payload = call('GET', '/assets')
if status == 200:
    stellar = [a for a in payload.get('data', [])
               if (a.get('network') or {}).get('internal_code', '').startswith('STELLAR')]
    show('GET /assets  (Stellar only)', status, {'data': stellar})

# 3. Optionally provision a wallet, then request a Stellar deposit address.
if not wallets and '--create-wallet' in sys.argv:
    status, payload = call('POST', '/wallets', {
        'name': 'aevum stellar smoke',
        'wallet_type': 'mpc',
        'wallet_purpose': 'payment',
    })
    show('POST /wallets  (mpc)', status, payload)
    wallet_id = (payload.get('data') or {}).get('wallet_id')
else:
    wallet_id = (wallets[0].get('id') or wallets[0].get('wallet_id')) if wallets else None

if not wallet_id:
    print('\nNo wallet available. Re-run with --create-wallet to provision one.')
    sys.exit(0)

print(f'\n    using wallet: {wallet_id}')

status, payload = call('GET', f'/wallets/{wallet_id}/deposit-address', query='address_type=stellar')
show('GET /wallets/:id/deposit-address?address_type=stellar', status, payload)

status, payload = call('GET', f'/wallets/{wallet_id}/balances')
show('GET /wallets/:id/balances', status, payload)

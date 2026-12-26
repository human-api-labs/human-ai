#!/usr/bin/env python3
"""Initialize private admin settings without exposing generated keys."""
import argparse, base64, secrets
from pathlib import Path
parser=argparse.ArgumentParser()
parser.add_argument('--origin',required=True)
parser.add_argument('--notify-to',required=True)
args=parser.parse_args()
path=Path('/opt/human-api/.env.server')
lines=path.read_text().splitlines()
values=dict(line.split('=',1) for line in lines if '=' in line and not line.startswith('#'))
updates={'ADMIN_ORIGIN':args.origin,'NOTIFY_EMAIL_TO':args.notify_to}
if not values.get('MAIL_SETTINGS_KEY'): updates['MAIL_SETTINGS_KEY']=base64.b64encode(secrets.token_bytes(32)).decode()
for name,value in updates.items():
    if '\n' in value or '\r' in value: raise ValueError('invalid setting')
    lines=[line for line in lines if not line.startswith(name+'=')]
    lines.append(name+'='+value)
path.write_text('\n'.join(lines)+'\n')
path.chmod(0o600)
print('Private admin origin, notification recipient and settings key configured.')

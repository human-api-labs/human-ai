#!/bin/sh
set -eu
cd /opt/human-api
umask 077
if [ ! -f .env.server ]; then
python3 - <<'PY'
import secrets
from pathlib import Path
password=secrets.token_hex(32)
token=secrets.token_urlsafe(36)
Path('.env.server').write_text('POSTGRES_USER=humanapi\nPOSTGRES_DB=humanapi\nPOSTGRES_PASSWORD='+password+'\nDATABASE_URL=postgresql://humanapi:'+password+'@db:5432/humanapi\nADMIN_TOKEN='+token+'\nPUBLIC_URL=https://62.83.134.211\nPORT=3000\n')
Path('.env.server').chmod(0o600)
PY
fi
docker compose -p human-api -f compose.server.yaml up -d --build db api
docker compose -p human-api -f compose.server.yaml ps

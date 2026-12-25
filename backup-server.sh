#!/bin/sh
set -eu
cd /opt/human-api
umask 077
mkdir -p backups
stamp=$(date -u +%Y%m%d-%H%M%S)
docker compose -p human-api -f compose.server.yaml exec -T db pg_dump -U humanapi -d humanapi -Fc > "backups/humanapi-$stamp.dump.tmp"
mv "backups/humanapi-$stamp.dump.tmp" "backups/humanapi-$stamp.dump"
find /opt/human-api/backups -maxdepth 1 -type f -name 'humanapi-*.dump' -mtime +14 -delete

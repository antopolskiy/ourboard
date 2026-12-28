#!/usr/bin/env bash
# Saves the database and the uploaded images to /var/backups/ourboard. Runs on the server, daily through ourboard-backup.timer.
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")"
target=/var/backups/ourboard
dump=$target/ourboard-$(date -u +%Y-%m-%dT%H%M%S).dump
umask 027
rm -f "$target"/*.part
trap 'rm -f "$dump.part"' EXIT

if (($(df --output=avail -B1G "$target" | tail -1) < 12)); then
    echo "Less than 12 GB free, which a full database and all images could need" >&2
    exit 1
fi
# An emptied database must not push out the good backups
if [[ $(docker compose exec -T db psql -U ourboard -tAc 'SELECT count(*) FROM board') == 0 ]]; then
    echo "There are no boards to back up" >&2
    exit 1
fi

docker compose exec -T db pg_dump -U ourboard --format=custom ourboard >"$dump.part"
# A dump that was cut short can't be read to the end
docker compose exec -T db pg_restore --file=/dev/null <"$dump.part"
mv "$dump.part" "$dump"

# An image never changes after it's stored
mkdir -p "$target/images"
rsync -rt --ignore-existing --chmod=F640 --exclude='*.part' /var/lib/ourboard/assets/files/ "$target/images/"

find "$target" -maxdepth 1 -name 'ourboard-*.dump' -mtime +6 -delete
echo "Saved $dump ($(du -h "$dump" | cut -f1)) and $(find "$target/images" -type f | wc -l) images"

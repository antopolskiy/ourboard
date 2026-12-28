#!/usr/bin/env bash
# Brings one board back from a backup as a new board, next to the current one. Runs on the server.
# Usage: ./restore-board.sh <dump-file> <board-id>
set -euo pipefail

dump=$(readlink -f "${1:?Usage: ./restore-board.sh <dump-file> <board-id>}")
old=${2:?Usage: ./restore-board.sh <dump-file> <board-id>}
# The id is replaced everywhere in the board's data, which is only safe for a random id
if [[ ! $old =~ ^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$ ]]; then
    echo "Not a board id: $old. It's the part after /b/ in the board's address." >&2
    exit 1
fi
cd "$(dirname "$(readlink -f "$0")")"
new=$(python3 -c 'import uuid; print(uuid.uuid4())')
backup=ourboard-restore-$$

# The backup is unpacked in a separate database, because it could fill the live one's disk
from_backup() { docker exec -i "$backup" psql -h 127.0.0.1 -U ourboard -v ON_ERROR_STOP=1 -qAtc "$1"; }
trap 'docker rm --force --volumes "$backup" >/dev/null' EXIT
docker run --detach --name "$backup" --network none --env POSTGRES_USER=ourboard --env POSTGRES_HOST_AUTH_METHOD=trust \
    postgres:17-bookworm >/dev/null
for _ in {1..60}; do
    docker exec "$backup" pg_isready -q -h 127.0.0.1 -U ourboard && break
    sleep 1
done
docker exec -i "$backup" pg_restore -h 127.0.0.1 -U ourboard --exit-on-error -d ourboard <"$dump"
if [[ $(from_backup "SELECT count(*) FROM board WHERE id = '$old'") != 1 ]]; then
    echo "This backup has no board $old" >&2
    exit 1
fi

{
    echo "BEGIN;"
    echo "COPY board (id, name, content, public_read, public_write) FROM stdin;"
    from_backup "COPY (SELECT '$new', name, replace(content::text, '$old', '$new')::jsonb, public_read, public_write FROM board WHERE id = '$old') TO STDOUT"
    echo '\.'
    echo "COPY board_access (board_id, domain, email, access) FROM stdin;"
    from_backup "COPY (SELECT '$new', domain, email, access FROM board_access WHERE board_id = '$old') TO STDOUT"
    echo '\.'
    echo "COPY board_event (board_id, first_serial, last_serial, events, crdt_update, saved_at) FROM stdin;"
    from_backup "COPY (SELECT '$new', first_serial, last_serial, replace(events::text, '$old', '$new')::jsonb, crdt_update, saved_at FROM board_event WHERE board_id = '$old' ORDER BY ctid) TO STDOUT"
    echo '\.'
    echo "COMMIT;"
} | docker compose exec -T db psql -U ourboard -v ON_ERROR_STOP=1 -q

echo "Restored as /b/$new"

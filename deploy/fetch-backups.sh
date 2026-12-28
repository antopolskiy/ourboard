#!/usr/bin/env bash
# Copies the server's backups to this computer and keeps them for 90 days. Runs on another computer, for example daily.
# Usage: fetch-backups.sh <ssh-host> <folder>
set -uo pipefail

host=${1:?Usage: fetch-backups.sh <ssh-host> <folder>}
folder=${2:?Usage: fetch-backups.sh <ssh-host> <folder>}
umask 077
mkdir -p "$folder"

date
# A copy that is already here stays as it is, even if the file on the server got damaged
rsync -rt --ignore-existing --exclude='*.part' -e 'ssh -o BatchMode=yes -o ConnectTimeout=20' "$host:/var/backups/ourboard/" "$folder/"
copied=$?

problem=
if [[ -z $(find "$folder" -name 'ourboard-*.dump' -mtime -2 | head -1) ]]; then
    problem="There is no OurBoard backup from the last two days."
elif [[ $copied == 23 ]]; then
    problem="Some OurBoard backup files could not be copied."
fi
if [[ -n $problem ]]; then
    echo "$problem (rsync exit code $copied)" >&2
    if command -v osascript >/dev/null; then
        osascript -e "display notification \"$problem\" with title \"OurBoard backup\""
    fi
    exit 1
fi
# Only after a recent backup is here, so that old ones stay if the server stops making them
find "$folder" -name 'ourboard-*.dump' -mtime +90 -delete
ls -lh "$folder"/ourboard-*.dump | tail -1
exit "$copied"

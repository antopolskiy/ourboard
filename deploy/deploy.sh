#!/usr/bin/env bash
# Builds the committed revision on the server and switches the running app to it.
# Usage: deploy/deploy.sh <ssh-host>   (a login that may use Docker and write to /opt/ourboard)
set -euo pipefail

host=${1:?Usage: deploy/deploy.sh <ssh-host>}
cd "$(git rev-parse --show-toplevel)"

if [[ -n $(git status --porcelain) ]]; then
    echo "Commit your changes first. Only a committed revision can be deployed." >&2
    exit 1
fi
revision=$(git rev-parse HEAD)
release=/opt/ourboard/releases/$revision

echo "==> Uploading $revision"
git archive "$revision" | ssh "$host" "mkdir -p '$release' && tar -x -C '$release'"

ssh "$host" bash -s -- "$revision" "$release" <<'REMOTE'
set -euo pipefail
revision=$1
release=$2
current=/opt/ourboard/current

echo "==> Building the image"
docker build --quiet --tag "ourboard:$revision" "$release" </dev/null

install -m 600 /etc/ourboard/ourboard.env "$release/deploy/.env"
echo "OURBOARD_REVISION=$revision" >>"$release/deploy/.env"

previous=$(readlink "$current" || true)
start() {
    (cd "$1/deploy" && docker compose up --detach --wait --wait-timeout 120 </dev/null)
}

echo "==> Starting"
if start "$release"; then
    ln -sfn "$release" "$current"
    echo "==> Running $revision"
else
    (cd "$release/deploy" && docker compose logs --tail 50 app </dev/null) || true
    if [[ -n $previous && $previous != "$release" ]]; then
        echo "==> Failed. Going back to $previous" >&2
        start "$previous"
    fi
    exit 1
fi
REMOTE

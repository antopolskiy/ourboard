# Self-hosting with Docker Compose

Runs OurBoard and PostgreSQL in containers on one server. The app listens on `127.0.0.1:4320` only, so you need an HTTPS proxy on the same machine in front of it.

There are no accounts. Anyone who opens the site can create a board, and anyone with a board's link can edit it. The link contains a random id and there is no list of boards, so share a link only with the people you want on the board.

To keep one board from slowing down or stopping the others, a board holds at most 10,000 items or about 30 MB, one change can touch at most 2,000 items, and an uploaded image can be 25 MB.

## Set up the server once

The database and the uploaded images each live on their own 5 GB filesystem. Heavy use can't fill the rest of the disk, and uploads can't stop the database from saving boards. Copy the two `.mount` files to `/etc/systemd/system/`, then run as root:

```
mkdir -p /etc/ourboard /opt/ourboard/releases
for name in assets postgres; do
    fallocate -l 5G /var/lib/ourboard-$name.img
    chmod 600 /var/lib/ourboard-$name.img
    mkfs.ext4 -q /var/lib/ourboard-$name.img
    mkdir -p /var/lib/ourboard/$name
done
systemctl daemon-reload
systemctl enable --now var-lib-ourboard-assets.mount var-lib-ourboard-postgres.mount
install -d -m 700 -o 10001 -g 10001 /var/lib/ourboard/assets/files
install -d -m 700 /var/lib/ourboard/postgres/data
```

Create `/etc/ourboard/ourboard.env` with mode 600:

```
ROOT_URL=https://ourboard.example.com
POSTGRES_PASSWORD=<output of: openssl rand -hex 32>
SESSION_SIGNING_SECRET=<output of: openssl rand -hex 32>
```

Add the site to the proxy. For Caddy:

```
ourboard.example.com {
	encode gzip
	header {
		X-Content-Type-Options nosniff
		X-Robots-Tag noindex
		Referrer-Policy same-origin
	}
	request_body {
		max_size 25MB
	}
	reverse_proxy 127.0.0.1:4320
}
```

`Referrer-Policy` matters here. Without it, links from a board can leak the board's address.

## Deploy

```
deploy/deploy.sh <ssh-host>
```

This uploads the committed revision, builds it on the server and waits until it's healthy. If the new version doesn't start, the script starts the previous one again.

## Operate

On the server, in `/opt/ourboard/current/deploy`:

```
docker compose ps
docker compose logs --tail 100 app
docker compose restart app
docker compose exec -T db pg_dump -U ourboard --format=custom ourboard > ourboard.dump
```

A complete backup is that dump plus `/var/lib/ourboard/assets/files`.

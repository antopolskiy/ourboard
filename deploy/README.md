# Self-hosting with Docker Compose

Runs OurBoard and PostgreSQL in containers on one server. The app listens on `127.0.0.1:4320` only, so you need an HTTPS proxy on the same machine in front of it.

There are no accounts. Creating a board needs the password from the server's settings, which the browser asks for once and remembers. Attempts are not limited, so keep it long and random. Anyone with a board's link can edit it and add images, without a password. The link contains a random id and there is no list of boards, so share a link only with the people you want on the board.

To keep one board from slowing down or stopping the others, a board holds at most 10,000 items or about 30 MB, one change can touch at most 2,000 items, and an uploaded image can be 25 MB.

## Set up the server once

The database and the uploaded images each live on their own 5 GB filesystem. Heavy use can't fill the rest of the disk, and uploads can't stop the database from saving boards. Copy the two `.mount` files, `ourboard-backup.service` and `ourboard-backup.timer` to `/etc/systemd/system/`, then run as root:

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
install -d -m 2750 -g <group that may read backups> /var/backups/ourboard
```

Create `/etc/ourboard/ourboard.env` with mode 600:

```
ROOT_URL=https://ourboard.example.com
POSTGRES_PASSWORD=<output of: openssl rand -hex 32>
SESSION_SIGNING_SECRET=<output of: openssl rand -hex 32>
BOARD_CREATION_PASSWORD=<output of: openssl rand -hex 16>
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

If Cloudflare proxies the site, let the proxy on your server refuse everyone else. Otherwise people can go around Cloudflare. In Caddy, add this to the site with [Cloudflare's current addresses](https://www.cloudflare.com/ips/):

```
@direct not remote_ip <addresses separated by spaces>
abort @direct
```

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
```

## Back up and restore

After the first deployment, turn on the daily backup and make one right away:

```
systemctl enable --now ourboard-backup.timer
systemctl start ourboard-backup.service
```

This saves the database and the images to `/var/backups/ourboard` and keeps a week of database dumps. They're outside the two 5 GB filesystems, and the backup stops if less than 12 GB is free. To also have them somewhere else, run this every day on another computer. It keeps 90 days and, on a Mac, shows a notification if no recent backup arrives:

```
deploy/fetch-backups.sh <ssh-host> <folder>
```

To bring back one board that somebody emptied, run this on the server in `/opt/ourboard/current/deploy`. It restores the board under a new address and leaves the current one alone. The id is the part after `/b/` in the board's address:

```
./restore-board.sh /var/backups/ourboard/<dump> <board-id>
```

To bring back everything, for example on a new server, set the server up and deploy as described above. Then run this in the same folder:

```
docker compose stop app
docker compose exec -T db createdb -U ourboard restored
docker compose exec -T db pg_restore -U ourboard --exit-on-error -d restored < <dump>
# Go on only if that printed no error. The current database stays as "replaced".
docker compose exec -T db psql -U ourboard -d postgres -c 'ALTER DATABASE ourboard RENAME TO replaced' -c 'ALTER DATABASE restored RENAME TO ourboard'
rsync -rt --chown=10001:10001 <images folder>/ /var/lib/ourboard/assets/files/
docker compose start app
```

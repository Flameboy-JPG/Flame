# Database backups

Everything that matters — accounts, messages, purchases, inventories, roles —
is in one file: `server/data/db/flame.db`. There is no other copy. If the VPS
dies, that is the whole product gone.

## Taking a snapshot

```bash
bun run backup                    # ./backups, keeps the newest 14
bun run backup -- --keep 30
bun run backup -- --out /mnt/vol/flame
```

Each run writes `backups/flame-<timestamp>.db.gz`, verifies it opens and
passes `PRAGMA integrity_check` before keeping it, then prunes older ones.

**Do not back this database up with `cp`.** It runs in WAL mode, so recent
commits live in `flame.db-wal` and a plain file copy can capture a torn state
or silently drop them. The script uses `VACUUM INTO`, which asks SQLite for a
consistent copy with the WAL already folded in.

`backups/` is gitignored. These files are the entire database — do not commit
them and do not serve them.

## Automating it

```
crontab -e
```

```cron
# Hourly snapshot, keep four days' worth.
0 * * * * cd /path/to/flame-v3 && /usr/local/bin/bun run scripts/backup-db.ts --keep 96 >> /var/log/flame-backup.log 2>&1
```

Use the absolute path to `bun`; cron's `PATH` is not your shell's, and a cron
job that silently fails to find `bun` looks exactly like one that is working.

## Getting them off the box

A backup sitting on the same disk as the database protects you from a bad
migration or a fat-fingered `DELETE`. It does **not** protect you from the VPS
being lost, which is the case that ends the project. Pick one:

```bash
# rclone to any S3-compatible bucket (Backblaze B2, R2, S3)
rclone sync ./backups remote:flame-backups

# or scp to a machine you control
scp -q backups/$(ls -1t backups | head -1) you@other-host:/backups/flame/
```

Append that to the same cron line so it runs after every snapshot.

## Restoring

```bash
pm2 stop v3
gunzip -c backups/flame-2026-07-28T20-40-01.db.gz > /tmp/restore.db
sqlite3 /tmp/restore.db "PRAGMA integrity_check;"    # expect: ok
mv server/data/db/flame.db server/data/db/flame.db.broken
mv /tmp/restore.db server/data/db/flame.db
rm -f server/data/db/flame.db-wal server/data/db/flame.db-shm
pm2 start v3
```

Keep the `.broken` file until you are sure — it may hold writes newer than the
snapshot.

Delete the stale `-wal` and `-shm`: they belong to the *old* database file and
pairing them with a restored one is how a good backup gets corrupted on the way
back in.

## Test the restore before you need it

An untested backup is a guess. Once, before launch:

```bash
gunzip -c backups/<newest>.db.gz > /tmp/verify.db
sqlite3 /tmp/verify.db "SELECT COUNT(*) FROM users; SELECT COUNT(*) FROM messages;"
```

If those numbers look like production, the backup is real.

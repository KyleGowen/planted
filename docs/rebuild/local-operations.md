# Field Notes local operations

The legacy `docker-compose.yml` and original checkout are untouched. The Field Notes stack uses `compose.field-notes.yml`, its own project name and named data volumes, and the same backend API on desktop and phone. Deploying it against the household data is a separate cutover, not part of a rehearsal.

## Start or stop the isolated local stack

On a machine with Docker and Compose V2, from the worktree:

```sh
docker compose -f compose.field-notes.yml up --build -d --wait
```

Open **http://127.0.0.1:23010/field-notes**. To share it on a trusted home network, set `PLANTED_BIND_ADDRESS` to that host's private Wi-Fi IPv4 address before starting Compose. Use that address and port on the other device. Choose `PLANTED_WEB_PORT` if the default conflicts. Never forward the port through the router or use a public interface: this is a household app without logins. Database and backend ports are never published. Phone keyboard dictation works through the note field. These defaults do not install a local HTTPS certificate or implement a microphone input.

A fresh Compose project starts empty. It does **not** adopt the legacy database, images, or seeded preview. Keep the checked-out worktree and external backup directory separate from the old application. Keep DB credentials stable once initialized; use a protected local `.env` to set `PLANTED_DATABASE_PASSWORD` and optionally `OPENAI_API_KEY`. Running without an AI key does not prevent factual care logging. The legacy in-app key setting can take precedence. External weather lookups are opt-in for this stack and remain off during rehearsal. There is no host cron/start-at-login registration. To stop the stack while retaining its data:

```sh
docker compose -f compose.field-notes.yml down
```

Do not add `--volumes` when stopping the real stack.

## Automatic local backups

While the stack is running the backup service creates a matched logical PostgreSQL dump and gzipped file archive, validates both, writes SHA-256 checksums, and atomically publishes the snapshot folder. Field Notes photos are inside the PostgreSQL dump; the file archive covers older photos. Legacy file paths are unique and not physically deleted by the application. Capture the database first, then archive referenced files and any harmless extras; review any future change that deletes or overwrites those files before relying on this strategy.

A successful new installation gets its first snapshot as soon as the backend is healthy. The service checks every 15 minutes and takes a new snapshot once a day, retrying transient failures. It keeps seven days of completed snapshots during normal operation and protects existing snapshots if a new backup fails. This retention does not touch older archives outside the configured backup directory. The host-side destination defaults to `local-backups/` (git-ignored); for household use set `PLANTED_BACKUP_DIR` to an owner-only folder on a different local disk if available. Backups may contain personal photos, notes, and a stored key; do not share or commit them. A stopped stack does not take snapshots.

View recent outcomes and request a snapshot outside the daily interval:

```sh
docker compose -f compose.field-notes.yml logs --tail 20 backup
docker compose -f compose.field-notes.yml exec -T backup /bin/sh /opt/planted/backup.sh once
```

If the container is forcibly stopped mid-snapshot, it may leave an `.incomplete.*` directory. Never treat that as a backup. The file lock is released on process exit; the next run can proceed without operator intervention.

## Rehearse an upgrade/restore without switching the household app

The script validates archive checksums before using a fresh, randomly named Compose project and unused loopback port. The archived database and photos are passed read-only and restored into dedicated temporary volumes. The API/DB network is private and internal-only, so existing archived credentials cannot send household data to an external service. Do not use normal browser access unless external image origins are blocked. The script itself fetches only local URLs and does not render or upload plant media.

Use one of these flows, with archive paths replaced locally:

```sh
# Logical snapshots from this Compose stack
python3 scripts/rehearse-field-notes.py --build --snapshot /path/to/snapshot-YYYYMMDDThhmmssZ

# Legacy PostgreSQL 15 volume archive plus the image archive from the same backup
python3 scripts/rehearse-field-notes.py --build \
  --legacy-db /path/to/postgres-volume.tgz \
  --legacy-photos /path/to/photos.tgz
```

For the legacy format, each archive must have its original `SHA256SUMS` beside it. The legacy physical restore uses PostgreSQL 15 and the original local stack's database and account names. Prefer logical snapshots for future portability. The proof compares old and new Flyway history (including the matching V49 checksum), entire preserved plant/photo/note/care-event rows, and the archived file checksums; it fetches a representative old photo through the proxy and compares bytes. A missing file already missing in the input is reported separately and still fails the promotion gate. No checksum repair, household database migrations, or unsupported implicit cutover.

By default the rehearsal removes only its randomly named project and temporary volumes. Use `--keep` to retain a successful, isolated instance for brief desktop review; the script prints its loopback address and exact cleanup command. Do not place that copy on Wi-Fi or make real AI requests from it. Physical phone checks should use a separate synthetic dataset. A successful rehearsal proves that these specific archives restored and upgraded; it does not certify a later snapshot or perform deployment.

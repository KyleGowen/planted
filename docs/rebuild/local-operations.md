# Field Notes local operations

Planted runs on `compose.field-notes.yml`. The Compose project name selects the named database and image volumes. Desktop and phone use the same app and data.

## Start or stop Planted

For a fresh local installation, run this from the repository root with Docker Compose V2.

```sh
docker compose -f compose.field-notes.yml up --build -d --wait
```

Open **http://127.0.0.1:23010/field-notes**. To share it on a trusted home network, set `PLANTED_BIND_ADDRESS` to that host's private Wi-Fi IPv4 address before starting Compose. Use that address and port on the other device. Choose `PLANTED_WEB_PORT` if the default conflicts. Never forward the port through the router or use a public interface: this is a household app without logins. Database and backend ports are never published. Phone keyboard dictation works through the note field. These defaults do not install a local HTTPS certificate or implement a microphone input.

A fresh Compose project starts with an empty library. For an existing installation, pass the same project name with `-p`, the same protected `--env-file`, and the same override files on every Compose command. This reuses the database, images, and backup destination when the checkout moves. Keep `PLANTED_DATABASE_PASSWORD` stable after initialization. Set `OPENAI_API_KEY` for suggestions, or set the in-app key from Settings. Care logging works without an AI key. External weather lookups are opt-in.

Use this command to stop the default project and retain its data.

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

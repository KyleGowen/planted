#!/usr/bin/env python3
"""Restore a private snapshot to random, localhost-only Compose services."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import socket
import subprocess
import tarfile
import tempfile
from urllib.parse import quote
from urllib.request import urlopen
import zlib

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "backend/src/main/resources/db/migration"
V49 = MIGRATIONS / "V49__health_assessment_multi_image_prompt.sql"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def digest(file):
    result = hashlib.sha256()
    with file.open("rb") as contents:
        for block in iter(lambda: contents.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def verify(manifest, files):
    expected = {}
    for line in manifest.read_text().splitlines():
        parts = line.split(maxsplit=1)
        require(len(parts) == 2 and re.fullmatch(r"[a-f0-9]{64}", parts[0]), "Malformed archive manifest")
        expected[Path(parts[1].lstrip("*")).name] = parts[0]
    for file in files:
        require(digest(file) == expected.get(file.name), f"Archive checksum failed for {file.name}")


def validate_tar(archive, legacy_photos=False):
    with tarfile.open(archive, "r:gz") as source:
        for item in source:
            parts = PurePosixPath(item.name).parts
            require(not item.name.startswith("/") and ".." not in parts and (item.isdir() or item.isfile()),
                    "Unsafe member in archive")
            if legacy_photos and item.name != "._images":
                require(parts and parts[0] == "images", "Expected images/ in legacy photo archive")


def crc(file):
    # Flyway checks UTF-8 lines without newline separators or a BOM.
    value = zlib.crc32("".join(file.read_text(encoding="utf-8-sig").splitlines()).encode())
    return value if value < 2 ** 31 else value - 2 ** 32


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--snapshot", type=Path, help="logical snapshot directory")
    ap.add_argument("--legacy-db", type=Path, help="postgres-volume.tgz beside SHA256SUMS")
    ap.add_argument("--legacy-photos", type=Path, help="photos.tgz beside SHA256SUMS")
    ap.add_argument("--build", action="store_true", help="build current working branch images")
    ap.add_argument("--keep", action="store_true", help="retain successful isolated stack for localhost review")
    args = ap.parse_args()
    legacy = bool(args.legacy_db and args.legacy_photos)
    require((legacy and not args.snapshot) or (args.snapshot and not (args.legacy_db or args.legacy_photos)),
            "Pass --snapshot or both legacy archives.")
    if legacy:
        db, photos = (args.legacy_db.resolve(), args.legacy_photos.resolve())
        verify(db.parent / "SHA256SUMS", [db])
        verify(photos.parent / "SHA256SUMS", [photos])
        validate_tar(db)
        with tarfile.open(db, "r:gz") as source:
            version = next(item for item in source if PurePosixPath(item.name) == PurePosixPath("PG_VERSION"))
            require(source.extractfile(version).read().strip() == b"15", "Archive must contain PostgreSQL 15")
    else:
        snapshot = args.snapshot.resolve()
        db, photos = snapshot / "database.dump", snapshot / "photos.tar.gz"
        verify(snapshot / "SHA256SUMS", [db, photos, snapshot / "created-epoch"])
    validate_tar(photos, legacy)

    project = "planted-rehearsal-" + secrets.token_hex(6)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    print(f"Isolated project {project}, localhost port {port}", flush=True)

    with tempfile.TemporaryDirectory(prefix="planted-rehearsal-") as temp:
        # No inherited secrets/project .env, no direct exposure or external backend route.
        env = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR", "USER", "LOGNAME") if k in os.environ}
        env.update({"COMPOSE_DISABLE_ENV_FILE": "1", "PLANTED_NETWORK_INTERNAL": "true",
                    "PLANTED_BIND_ADDRESS": "127.0.0.1", "PLANTED_WEB_PORT": port,
                    "PLANTED_DATABASE_PASSWORD": "planted" if legacy else secrets.token_hex(24),
                    "PLANTED_BACKUP_DIR": temp, "OPENAI_API_KEY": "", "PLANTED_WEATHER_ENABLED": "false",
                    "PLANTED_OUTDOOR_REMINDER_REFRESH_ENABLED": "false", "PLANTED_POSTGRES_IMAGE": "postgres:15"})
        command = ["docker", "compose", "-f", str(ROOT / "compose.field-notes.yml"), "-p", project]

        def run(*words, archive=None, read=False, check=True):
            kw = dict(env=env, cwd=ROOT, stdout=subprocess.PIPE if read else None, check=check)
            if archive:
                with archive.open("rb") as data:
                    return subprocess.run(command + list(words), stdin=data, **kw).stdout
            return subprocess.run(command + list(words), **kw).stdout

        def sql(query):
            return run("exec", "-T", "postgres", "psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-U", "planted",
                       "-d", "planted_db", "-c", query, read=True).decode().strip()

        tables = ("plants", "plant_images", "plant_history_entries", "plant_watering_events",
                  "plant_fertilizer_events", "plant_prune_events", "plant_reminder_state")

        def columns(table):
            return set(json.loads(sql("SELECT json_agg(column_name ORDER BY ordinal_position) "
                                      "FROM information_schema.columns WHERE table_schema='public' "
                                      f"AND table_name='{table}'")))

        def preserved_tables(baseline):
            # Compare every pre-upgrade field, not additive migration defaults.
            result = {}
            for t in tables:
                actual = columns(t)
                require(baseline[t] <= actual, f"Upgrade removed preserved columns from {t}")
                added = sorted(actual - baseline[t])
                require(all(re.fullmatch(r"[a-z_][a-z0-9_]*", c) for c in added), "Invalid column name")
                expr = "to_jsonb(t)"
                if added:
                    expr += " - ARRAY[" + ",".join(f"'{c}'" for c in added) + "]::text[]"
                result[t] = sql(f"SELECT count(*) || ':' || md5(coalesce(string_agg(({expr})::text, '' ORDER BY id), '')) FROM {t} t")
            return result

        def photo_hashes():
            paths = list(dict.fromkeys(json.loads(sql("SELECT coalesce(json_agg(storage_path ORDER BY id), '[]') "
                                                      "FROM plant_images WHERE storage_type='LOCAL'"))))
            if not paths:
                return {}
            require(all(re.fullmatch(r"[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*", p) and not any(part in {".", ".."} for part in p.split("/")) for p in paths),
                    "Unexpected local photo path; resolve it before applying a migration")
            data = run("run", "-T", "--rm", "--no-deps", "--entrypoint", "sh", "backup", "-ec",
                       'cd /images; for path do if [ -f "$path" ]; then sha256sum -- "$path" | cut -d " " -f1; else echo MISSING; fi; done',
                       "sh", *paths, read=True).decode().splitlines()
            require(len(data) == len(paths), "Photo checksum listing incomplete")
            return dict(zip(paths, data))

        def verify_network():
            container = run("ps", "-q", "backend", read=True).decode().strip()
            network = subprocess.check_output(["docker", "network", "inspect", project + "_data",
                                               "--format", "{{.Internal}}"], env=env, text=True).strip()
            attached = json.loads(subprocess.check_output(["docker", "inspect", container, "--format",
                                                          "{{json .NetworkSettings.Networks}}"], env=env, text=True))
            require(network == "true" and list(attached) == [project + "_data"], "Backend has a non-isolated network")

        if args.build:
            run("build", "backend", "frontend")
        success = False
        try:
            if legacy:
                run("run", "-T", "--no-deps", "--rm", "--entrypoint", "sh", "postgres", "-ec",
                    'dest=/var/lib/postgresql/data; test -z "$(ls -A "$dest")"; cd "$dest"; '
                    'tar -xzf -; test "$(cat PG_VERSION)" = 15; chown -R postgres:postgres "$dest"; chmod 0700 "$dest"',
                    archive=db)
            run("up", "-d", "--wait", "--wait-timeout", "120", "postgres")
            if not legacy:
                run("exec", "-T", "postgres", "pg_restore", "--exit-on-error", "--no-owner", "--no-privileges",
                    "-U", "planted", "-d", "planted_db", archive=db)
            photo_tar = 'tar --warning=no-unknown-keyword -xzf - --strip-components=1 images' if legacy else 'tar -xzf -'
            run("run", "-T", "--no-deps", "--rm",
                "-v", project + "_plant_images:/new-images", "--entrypoint", "sh", "backup", "-ec",
                f'cd /new-images; test -z "$(ls -A)"; {photo_tar}', archive=photos)

            history = "SELECT version||':'||checksum FROM flyway_schema_history WHERE success=true ORDER BY installed_rank"
            original = sql(history).splitlines()
            if legacy or any(item.startswith("49:") for item in original):
                require(f"49:{crc(V49)}" in original, "Archive V49 does not match checked-in V49; do not repair/checksum override")
            baseline_columns = {t: columns(t) for t in tables}
            before = preserved_tables(baseline_columns)
            hashes = photo_hashes()
            missing = sum(value == "MISSING" for value in hashes.values())
            if missing:
                print(f"Archive already has {missing} missing local photo paths; checking preservation, not repairing.", flush=True)
            require(not legacy or before["plants"].split(":")[0] != "0", "Legacy snapshot is empty")

            run("up", "-d", "--no-build", "--wait", "--wait-timeout", "180", "frontend")
            verify_network()
            after = preserved_tables(baseline_columns)
            require(before == after, "Upgrade changed preserved plant/photo/care rows")
            require(hashes == photo_hashes(), "Upgrade changed archived photo bytes or references")
            migrated = sql(history).splitlines()
            require(set(original) <= set(migrated), "Upgrade rewrote applied Flyway history")
            require(f"49:{crc(V49)}" in migrated, "V49 was not validated")
            target = max(int(p.name.split("__", 1)[0][1:]) for p in MIGRATIONS.glob("V*__*.sql"))
            require(any(row.startswith(f"{target}:") for row in migrated), f"Target V{target} is not installed")

            origin = f"http://127.0.0.1:{port}"
            with urlopen(origin + "/api/field-notes/plants", timeout=20) as response:
                plants = json.load(response)
            require(isinstance(plants, list) and (not legacy or plants), "Field Notes library unavailable via web proxy")
            with urlopen(origin + "/field-notes", timeout=20) as response:
                require(response.status == 200, "Field Notes page unavailable")
            photo = next(((p, h) for p, h in hashes.items() if h != "MISSING"), None)
            if photo:
                with urlopen(origin + "/images/" + quote(photo[0]), timeout=20) as response:
                    require(hashlib.sha256(response.read()).hexdigest() == photo[1], "Served gallery photo changed")
            print(f"Verified V49 CRC {crc(V49)} through V{target}; preserved row counts: " +
                  ", ".join(f"{name}={value.split(':')[0]}" for name, value in after.items()), flush=True)
            print(f"Verified {len(hashes)-missing} distinct legacy file checksums, " +
                  ("one unchanged served image, and " if photo else "") + "the web and API routes.", flush=True)
            require(missing == 0, "No production upgrade: account for archive's pre-existing missing photos first.")
            success = True
        finally:
            if success and args.keep:
                print(f"Temporary review only: http://127.0.0.1:{port}/field-notes", flush=True)
                print(f"Cleanup only this isolated copy: docker compose -f compose.field-notes.yml -p {project} down --volumes", flush=True)
            else:
                run("down", "--volumes", "--timeout", "12", check=False)


if __name__ == "__main__":
    main()

#!/bin/sh
# Run only in the Field Notes backup container; /images is read only.
set -eu
umask 077
root=/backups
retention=$((7 * 24 * 60 * 60))
interval=$((24 * 60 * 60))
snapshot_glob='snapshot-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z'

# A lock on this filesystem prevents an operator-requested backup from
# racing the scheduled one. flock releases automatically on container exit.
snapshot() (
    exec 9>"$root/.planted-backup-lock"
    if ! flock -n 9; then
        echo "Another backup is active." >&2
        return 1
    fi
    temp=
    trap 'if [ -n "$temp" ]; then rm -rf -- "$temp"; fi' EXIT
    trap 'exit 143' TERM
    trap 'exit 130' INT
    started=$(date +%s)
    name=snapshot-$(date -u +%Y%m%dT%H%M%SZ)
    [ ! -e "$root/$name" ] || return 1
    temp=$(mktemp -d "$root/.incomplete.XXXXXX")
    (
        cd "$temp"
        # Database snapshot first: legacy file paths are immutable, written
        # before their database rows; Field Notes' new media is in Postgres.
        pg_dump --format=custom --no-owner --no-privileges --file=database.dump || exit 1
        # tar's nonzero status leaves no published snapshot. Never ignore changes.
        tar -czf photos.tar.gz -C /images . || exit 1
        pg_restore --list database.dump >/dev/null || exit 1
        tar -tzf photos.tar.gz >/dev/null || exit 1
        printf '%s\n' "$started" > created-epoch || exit 1
        sha256sum database.dump photos.tar.gz created-epoch > SHA256SUMS
    ) || return 1
    mv -- "$temp" "$root/$name" || return 1
    temp=
    printf 'Completed Planted backup %s\n' "$name"
)

prune() {
    now=$(date +%s)
    for dir in "$root"/$snapshot_glob; do
        [ -d "$dir" ] && [ ! -L "$dir" ] && [ -f "$dir/created-epoch" ] || continue
        epoch=$(cat "$dir/created-epoch")
        case "$epoch" in ''|*[!0-9]*) continue ;; esac
        if [ "$((now - epoch))" -ge "$retention" ]; then
            rm -rf -- "$dir"
            printf 'Expired Planted backup %s\n' "${dir##*/}"
        fi
    done
}

is_due() {
    now=$(date +%s)
    for dir in "$root"/$snapshot_glob; do
        [ -d "$dir" ] && [ ! -L "$dir" ] && [ -f "$dir/created-epoch" ] || continue
        epoch=$(cat "$dir/created-epoch")
        case "$epoch" in ''|*[!0-9]*) continue ;; esac
        if [ "$((now - epoch))" -lt "$interval" ]; then return 1; fi
    done
    return 0
}

case "${1:-run}" in
    once) snapshot && prune ;;
    run)
        while :; do
            if is_due; then
                # Leave known snapshots alone until a new one is safely published.
                if snapshot; then prune; else echo "Planted backup failed; retrying in 15 minutes." >&2; fi
            else
                prune
            fi
            sleep 900 &
            wait "$!"
        done ;;
    *) echo 'Use run or once.' >&2; exit 2 ;;
esac

#!/usr/bin/env bash
# Backups of SystemCraft's data (saved designs, accounts, AI traces, spend ledger). Run as root.
#
#   backup.sh run [--local]       make a backup now (the nightly timer calls this); --local: do not copy it elsewhere
#   backup.sh list                show the backups, newest first
#   backup.sh verify [FILE]       check that a backup can be read (default: the newest)
#   backup.sh restore FILE        stop the service, put this backup in place, start the service.
#                                 The data it replaces is kept next to it as <data dir>.before-restore-<time>
#
# With DATABASE_URL set (in /etc/systemcraft/systemcraft.env) the backup also holds the Postgres database, which is
# where accounts and saved designs are. That needs pg_dump and pg_restore of the server's version or newer.
#
# Settings (environment, or /etc/systemcraft/backup.env):
#   DATA_DIR=/var/lib/systemcraft   BACKUP_DIR=/var/backups/systemcraft   BACKUP_KEEP=14
#   BACKUP_COPY_TO=user@host:/path  also copy each backup there with rsync. Without it the only copy is on this
#                                   machine, and is lost with its disk. Only encrypted backups are copied, so this
#                                   needs BACKUP_KEY_FILE. The health check warns when 26 hours pass without a copy.
#   BACKUP_KEY_FILE=/etc/systemcraft/backup.key   encrypt each backup with the passphrase in this file (needs gpg).
#                                   Make one:  openssl rand -base64 32 > /etc/systemcraft/backup.key; chmod 600 it.
#                                   Keep a copy somewhere else: without it the backups cannot be read by anyone.
set -euo pipefail
umask 077
[ -r /etc/systemcraft/backup.env ] && . /etc/systemcraft/backup.env
DATA_DIR=${DATA_DIR:-/var/lib/systemcraft}
BACKUP_DIR=${BACKUP_DIR:-/var/backups/systemcraft}
BACKUP_KEEP=${BACKUP_KEEP:-14}
SERVICE=${SERVICE-systemcraft}
ENV_FILE=${ENV_FILE:-/etc/systemcraft/systemcraft.env}
[ -n "${DATABASE_URL:-}" ] || DATABASE_URL=$(sed -n 's/^DATABASE_URL=//p' "$ENV_FILE" 2>/dev/null | tail -n1 | tr -d "\"'" || true)
die() { echo "backup: $*" >&2; exit 1; }
BACKUP_KEY_FILE=${BACKUP_KEY_FILE:-}
newest() { find "$BACKUP_DIR" -maxdepth 1 \( -name 'systemcraft-*.tar.gz' -o -name 'systemcraft-*.tar.gz.gpg' \) -printf '%f\n' 2>/dev/null | sort -r; }

# run a Postgres tool on the database. The password goes in the environment: arguments show in the process list
pg() {
  local rest=${DATABASE_URL#*://} userinfo pass=""
  if [[ $rest == *@* ]]; then userinfo=${rest%%@*}; [[ $userinfo == *:* ]] && pass=${userinfo#*:}; rest="${userinfo%%:*}@${rest#*@}"; fi
  local tool=$1; shift
  command -v "$tool" >/dev/null || die "$tool is not installed (apt-get install postgresql-client)"
  PGPASSWORD=$(printf '%b' "${pass//%/\\x}") "$tool" "$@" "--dbname=postgresql://$rest"
}

key_ready() {
  [ -n "$BACKUP_KEY_FILE" ] || die "this backup is encrypted: set BACKUP_KEY_FILE to the file with its passphrase"
  [ -s "$BACKUP_KEY_FILE" ] || die "the key file $BACKUP_KEY_FILE is missing or empty"
  command -v gpg >/dev/null || die "gpg is not installed (apt-get install gnupg)"
}
# gpg keeps its own files in GNUPGHOME: a throwaway one, so that nothing depends on the user it runs as
gpg_run() { local home r=0; home=$(mktemp -d); gpg --homedir "$home" --batch --quiet --no-tty --pinentry-mode loopback --passphrase-file "$BACKUP_KEY_FILE" "$@" || r=$?; rm -rf "$home"; return $r; }
unpack() { # FILE DIR: an encrypted one that was changed fails here, because gpg checks it
  if [[ $1 == *.gpg ]]; then gpg_run --decrypt "$1" 2>/dev/null | tar -xzf - -C "$2" 2>/dev/null; else tar -xzf "$1" -C "$2" 2>/dev/null; fi
}

check() { # FILE: readable archive whose files match the checksums made with it
  local f=$1 tmp
  [ -f "$f" ] || die "no such file: $f"
  [[ $f != *.gpg ]] || key_ready
  tmp=$(mktemp -d "$BACKUP_DIR/.verify.XXXXXX")
  if unpack "$f" "$tmp" && [ -f "$tmp/SHA256SUMS" ] && { [ ! -s "$tmp/SHA256SUMS" ] || (cd "$tmp/data" && sha256sum --quiet -c ../SHA256SUMS >/dev/null 2>&1); }; then rm -rf "$tmp"; return 0; fi
  rm -rf "$tmp"; return 1
}

case "${1:-}" in
  run)
    [ -d "$DATA_DIR" ] || die "no data folder at $DATA_DIR"
    [[ $BACKUP_KEEP =~ ^[1-9][0-9]*$ ]] || die "BACKUP_KEEP must be a whole number above 0, not '$BACKUP_KEEP'"
    [ -z "$BACKUP_KEY_FILE" ] || key_ready
    mkdir -p "$BACKUP_DIR"
    # .copied holds the time of the last copy elsewhere, for healthcheck.sh: long ago until the first one succeeds
    if [ -z "${BACKUP_COPY_TO:-}" ]; then rm -f "$BACKUP_DIR/.copied"; elif [ ! -e "$BACKUP_DIR/.copied" ]; then touch -d @0 "$BACKUP_DIR/.copied"; fi
    work=$(mktemp -d "$BACKUP_DIR/.work.XXXXXX"); trap 'rm -rf "$work"' EXIT
    # the server appends to these files while it runs, so copy first and archive the copy. A line cut off at the end
    # is skipped when the server loads it.
    cp -a "$DATA_DIR" "$work/data"
    # the app's user can write to the data folder: a link of this name there must not lead the dump, made by root, elsewhere
    rm -rf "$work/data/database.dump"
    if [ -n "$DATABASE_URL" ]; then pg pg_dump --format=custom --no-owner --no-privileges "--file=$work/data/database.dump" || die "could not back up the database"; fi
    (cd "$work/data" && find . -type f -print0 | sort -z | xargs -0 -r sha256sum) > "$work/SHA256SUMS"
    out="$BACKUP_DIR/systemcraft-$(date -u +%Y%m%dT%H%M%S%NZ).tar.gz"
    # made in the work folder, which goes away whatever happens, so a plain copy never stays next to an encrypted one
    made="$work/$(basename "$out")"
    tar -czf "$made" -C "$work" data SHA256SUMS
    if [ -n "$BACKUP_KEY_FILE" ]; then gpg_run --symmetric --cipher-algo AES256 --output "$made.gpg" "$made" || die "could not encrypt the backup"; made="$made.gpg"; out="$out.gpg"; fi
    check "$made" || die "the new backup could not be read back"
    mv "$made" "$out"
    newest | tail -n +$((BACKUP_KEEP + 1)) | while read -r old; do rm -f "$BACKUP_DIR/$old"; done
    echo "backup: $out ($(du -h "$out" | cut -f1))"
    if [ -n "${BACKUP_COPY_TO:-}" ] && [ "${2:-}" != --local ]; then
      [ -n "$BACKUP_KEY_FILE" ] || die "made the backup, but did not copy it: only encrypted backups leave this machine. Set BACKUP_KEY_FILE"
      rsync -a "$out" "$BACKUP_COPY_TO/" || die "made the backup, but could not copy it to BACKUP_COPY_TO"
      touch "$BACKUP_DIR/.copied"; echo "backup: copied off this machine"
    fi
    ;;
  list) newest ;;
  verify)
    f=${2:-$BACKUP_DIR/$(newest | head -n1)}
    check "$f" || die "$f is damaged"
    echo "backup: $f is good" ;;
  restore)
    f=${2:-}; [ -n "$f" ] || die "name the backup to restore (see: backup.sh list)"
    [ -f "$f" ] || f="$BACKUP_DIR/$f"
    check "$f" || die "$f is damaged, so nothing was changed"
    new=$(mktemp -d "$(dirname "$DATA_DIR")/.restore.XXXXXX")
    unpack "$f" "$new"
    if [ -f "$new/data/database.dump" ] && [ -z "$DATABASE_URL" ]; then rm -rf "$new"; die "this backup holds a database, but DATABASE_URL is not set. Nothing was changed"; fi
    [ -n "$SERVICE" ] && systemctl stop "$SERVICE"
    if [ -f "$new/data/database.dump" ]; then
      # first the database, in one transaction, so that a failure leaves everything as it was
      if ! (pg pg_dump --format=custom --no-owner --no-privileges "--file=$new/replaced.dump" &&
            pg pg_restore --clean --if-exists --no-owner --no-privileges --single-transaction --exit-on-error "$new/data/database.dump"); then
        rm -rf "$new"; [ -n "$SERVICE" ] && systemctl start "$SERVICE"
        die "the database could not be restored. Nothing was changed"
      fi
      rm "$new/data/database.dump"
    fi
    old="$DATA_DIR.before-restore-$(date -u +%Y%m%dT%H%M%SZ)"
    [ -d "$DATA_DIR" ] && mv "$DATA_DIR" "$old"
    mkdir -p "$old"
    [ -f "$new/replaced.dump" ] && mv "$new/replaced.dump" "$old/database.dump"
    mv "$new/data" "$DATA_DIR"; rm -rf "$new"
    [ -n "$SERVICE" ] && systemctl start "$SERVICE"
    echo "backup: restored $f. The data it replaced is in $old" ;;
  *) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac

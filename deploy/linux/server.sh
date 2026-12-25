#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")/../.."
root=${AMEET_ROOT:-/srv/ameet}
project=${AMEET_PROJECT:-ameet-lan}
dc() { docker compose --env-file "$root/config/server.env" -p "$project" -f compose.server.yaml "$@"; }
idle() {
  test "$(dc exec -T postgres psql -U postgres -d ameet -Atc "select exists(select 1 from meetings where status in ('live','processing') union all select 1 from jobs where state='running')")" = f
}
case "${1:-status}" in
 init)
  test "$(id -u)" != 0 || { echo 'Run as the service account, not root.'; exit 1; }
  node scripts/server-config.js "$root" "${2:?LAN IPv4 required}" "${3:-$2}"
  # Compose mounts local file secrets as bind mounts. Grant only the PostgreSQL container UID read access.
  uid=$(docker run --rm postgres:17-bookworm id -u postgres)
  if test "$uid" != "$(id -u)"; then setfacl -m "u:$uid:r" "$root/secrets/db_owner"; fi
  ;;
 start)
  dc up -d --build --wait --wait-timeout 180
  dc cp gateway:/data/caddy/pki/authorities/local/root.crt "$root/config/ca.crt"
  sha256sum "$root/config/ca.crt"
  ;;
 status) dc ps -a; dc exec -T api node -e "fetch('http://localhost:3860/readyz').then(r=>r.text()).then(console.log)";;
 admin) dc exec api node scripts/server-admin.js "${2:-admin}" "${3:-Administrator}";;
 stop) idle || { echo 'Finish meetings and jobs first'; exit 1; }; dc stop;;
 backup) node scripts/server-archive.js backup "$root" "$project";;
 restore)
  dc build api
  dc run --rm migrate
  node scripts/server-archive.js restore "$root" "$project" "${2:?encrypted archive directory required}"
  ;;
 *) echo 'init|start|stop|admin|status|backup|restore'; exit 2;;
esac

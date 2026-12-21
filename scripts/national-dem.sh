#!/usr/bin/env bash
# Administrative import only. The web and API containers never receive the tile store.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"
ENV_FILE=.env.production
[[ -f "$ENV_FILE" ]] || { echo '请先安装逐光天气。' >&2; exit 1; }
. "$SCRIPT_DIR/lib/site-mode.sh" "" no
docker_cli=(docker)
if [[ "$(id -u)" != 0 ]]; then docker_cli=(sudo docker); fi
compose() {
  "${docker_cli[@]}" compose --profile astro --env-file "$ENV_FILE" -f docker-compose.prod.yml "${SITE_COMPOSE[@]}" "$@"
}
run_import() {
  compose run --rm -T --no-deps astro-service python -m scripts.national_dem "$@"
}
status() {
  compose exec -T astro-service python -m scripts.national_dem status
  compose exec -T api node -e 'if(process.env.ENABLE_TERRAIN_DEM!=="true")process.exit(1);console.log("API terrain enabled")'
}
case "${1:-}" in
  plan|prepare|install)
    compose build astro-service
    run_import "$1" --workers "${DEM_WORKERS:-4}"
    if [[ "$1" != install ]]; then exit 0; fi
    ;;
  verify) run_import verify; exit 0 ;;
  status) status; exit 0 ;;
  rollback) run_import rollback ;;
  sample) run_import sample --point "${2:?请输入 WGS84 纬度}" "${3:?请输入 WGS84 经度}"; exit 0 ;;
  activate) run_import activate ;;
  *) echo "用法  bash scripts/national-dem.sh {plan|prepare|sample LAT LON|activate|install|status|verify|rollback}" >&2; exit 2 ;;
esac

# Preserve all credentials, certificate settings and independent astronomy options.
python3 - "$ENV_FILE" <<'PY'
import os, pathlib, re, sys, tempfile
path = pathlib.Path(sys.argv[1]).resolve(strict=True)
before = path.read_bytes()
setting = b"ENABLE_TERRAIN_DEM=true"
after, n = re.subn(rb"(?m)^ENABLE_TERRAIN_DEM=.*$", setting, before)
if n > 1:
    raise SystemExit("Duplicate ENABLE_TERRAIN_DEM")
if not n:
    after = before.rstrip(b"\n") + b"\n" + setting + b"\n"
if after != before:
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".env.production.", delete=False) as tmp:
        tmp.write(after)
    os.replace(tmp.name, path)
PY
compose up -d --no-deps --wait --wait-timeout 180 --force-recreate astro-service api
status

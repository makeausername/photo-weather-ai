GATEWAY_DIR="$PROJECT_ROOT/deploy/site-gateway"
SITE_ID=weather
SITE_COMPOSE_FN=compose
. "$GATEWAY_DIR/mode.sh"
gateway_mode "$PROJECT_ROOT/.env.production.mode" "$PROJECT_ROOT/.env.production" "${1:-}" "${2:-no}"
gateway_access "$PROJECT_ROOT/.env.production.access" "$PROJECT_ROOT/.env.production" cloudflare \
  "$PROJECT_ROOT/deploy/certs" "${3:-}" "${2:-no}"
SITE_COMPOSE=()
if [[ "$SITE_MODE" == shared ]]; then
  SITE_COMPOSE=(-f "$PROJECT_ROOT/deploy/compose.shared.yaml")
fi

check_site_certificate() {
  if [[ "$SITE_ACCESS" == cloudflare ]]; then
    bash "$SCRIPT_DIR/check-cloudflare.sh"
  fi
}

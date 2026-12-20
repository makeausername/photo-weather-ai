GATEWAY_DIR="$PROJECT_ROOT/deploy/site-gateway"
SITE_ID=weather
SITE_COMPOSE_FN=compose
SITE_ORIGIN="$PROJECT_ROOT/deploy/certs"
. "$GATEWAY_DIR/mode.sh"
gateway_mode "$PROJECT_ROOT/.env.production.mode" "$PROJECT_ROOT/.env.production" "${1:-}" "${2:-no}"
SITE_COMPOSE=()
if [[ "$SITE_MODE" == shared ]]; then
  SITE_COMPOSE=(-f "$PROJECT_ROOT/deploy/compose.shared.yaml")
fi

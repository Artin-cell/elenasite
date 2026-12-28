#!/usr/bin/env bash
# Проверка сайта ekosta.ru после выката.
# Ничего не меняет: только чтение и один POST на вебхук, который должен получить отказ 403.
# Платежей и писем не создаёт, данные клиентов не печатает.
#
# Запуск с машины Олега:   scripts/smoke.sh
# Без проверок на сервере: SMOKE_NO_SSH=1 scripts/smoke.sh
# Код выхода 0 — всё в порядке, 1 — есть ошибки.
set -u

SITE="${SITE:-https://ekosta.ru}"
SSH_HOST="${SSH_HOST:-ElenaSite}"
PASS=0
FAIL=0
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

ok()  { PASS=$((PASS + 1)); printf '  OK    %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

# fetch <url> [curl-аргументы...] — тело в $TMP/body, на stdout HTTP-код
fetch() {
  local url=$1; shift
  curl -s -m 15 -o "$TMP/body" -w '%{http_code}' "$@" "$url" 2>/dev/null || echo 000
}

# page <название> <путь> <строка, которая должна быть на странице>
# nginx на любой неизвестный путь отдаёт главную с кодом 200, поэтому проверяем содержимое.
page() {
  local code
  code=$(fetch "$SITE$2")
  if [ "$code" != 200 ]; then bad "$1: код $code"; return; fi
  if ! grep -qF -- "$3" "$TMP/body"; then bad "$1: на странице нет «$3»"; return; fi
  ok "$1"
}

# api <название> <ожидаемый код> <путь> [условие на Python над d — разобранным JSON]
api() {
  local code
  code=$(fetch "$SITE$3")
  if [ "$code" != "$2" ]; then bad "$1: код $code, ожидался $2"; return; fi
  if [ -n "${4:-}" ] && ! python3 -c 'import json,sys
d = json.load(open(sys.argv[1]))
sys.exit(0 if eval(sys.argv[2]) else 1)' "$TMP/body" "$4" 2>/dev/null; then
    bad "$1: неожиданный ответ (не JSON или не тот формат)"; return
  fi
  ok "$1"
}

echo "Проверка $SITE — $(date '+%d.%m.%Y %H:%M')"

echo "Страницы:"
page "главная страница"       "/"              'id="s-booking"'
cp "$TMP/body" "$TMP/index"
page "вход в админку"         "/admin/"        'login.js'
page "панель админки"         "/admin/admin/"  'switchTab'

for asset in css/style.css js/script.js; do
  ref=$(grep -o "$asset?v=[0-9a-z]*" "$TMP/index" | head -1)
  if [ -z "$ref" ]; then bad "ссылка на $asset в главной странице не найдена"; continue; fi
  case $asset in
    *.css) marker='.s-card' ;;
    *)     marker='loadServicesSection' ;;
  esac
  page "$asset (версия из главной)" "/$ref" "$marker"
done
page "js/news.js" "/js/news.js" 'nwOpen'

# Админские проверки необязательны: включаются, только если логин и пароль заданы в окружении.
# Пароль не читается из файлов и не попадает в аргументы команд (не виден в ps):
#   read -rs SMOKE_ADMIN_PASSWORD && export SMOKE_ADMIN_PASSWORD
#   SMOKE_ADMIN_USER=elena scripts/smoke.sh
# Ответы админского API никуда не выводятся: в них данные клиентов.
admin_checks() {
  if [ -z "${SMOKE_ADMIN_USER:-}" ] || [ -z "${SMOKE_ADMIN_PASSWORD:-}" ]; then
    printf '  INFO  админские проверки пропущены: не заданы SMOKE_ADMIN_USER и SMOKE_ADMIN_PASSWORD\n'
    return
  fi
  local code token path
  code=$(python3 -c 'import json,os; print(json.dumps({"username": os.environ["SMOKE_ADMIN_USER"], "password": os.environ["SMOKE_ADMIN_PASSWORD"]}))' \
    | curl -s -m 15 -o "$TMP/login" -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
        --data-binary @- "$SITE/api/v1/admin/login" 2>/dev/null || echo 000)
  token=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("token", ""))' "$TMP/login" 2>/dev/null)
  rm -f "$TMP/login"
  if [ "$code" != 200 ] || [ -z "$token" ]; then bad "вход в админку по API: код $code"; return; fi
  ok "вход в админку по API"
  # Токен передаётся через файл заголовков, чтобы не попасть в аргументы curl.
  ( umask 077; printf 'Authorization: Bearer %s\n' "$token" > "$TMP/auth" )
  for path in appointments services reviews news; do
    code=$(curl -s -m 15 -o /dev/null -w '%{http_code}' -H "@$TMP/auth" "$SITE/api/v1/admin/$path" 2>/dev/null || echo 000)
    if [ "$code" = 200 ]; then ok "админский API: $path"; else bad "админский API $path: код $code"; fi
  done
  rm -f "$TMP/auth"
}

echo "API:"
# Пустой список API отдаёт как null.
api "список услуг отдаётся"  200 "/api/v1/services" \
    'd is None or (isinstance(d, list) and all(k in s for s in d for k in ("id", "title", "duration_min")))'
if python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if d else 1)' "$TMP/body" 2>/dev/null; then
  ok "на сайте есть хотя бы одна услуга"
else
  bad "нет ни одной услуги с отметкой «Показывать на сайте»: онлайн-запись невозможна"
fi
api "свободные часы"         200 "/api/v1/availability?month=$(date +%Y-%m)" 'isinstance(d, dict)'
api "новости"                200 "/api/v1/news?kind=news"    'isinstance(d, list)'
api "статьи"                 200 "/api/v1/news?kind=article" 'isinstance(d, list)'
api "неверный раздел новостей отклоняется" 400 "/api/v1/news?kind=bad"
api "отзывы"                 200 "/api/v1/reviews"           'd is None or isinstance(d, list)'
api "админский API без входа закрыт" 401 "/api/v1/admin/appointments"
admin_checks

code=$(fetch "$SITE/api/v1/webhooks/yookassa" -X POST -H 'Content-Type: application/json' --data '{}')
if [ "$code" = 403 ]; then ok "вебхук ЮKassa с чужого IP отклоняется"; else bad "вебхук ЮKassa с чужого IP: код $code, ожидался 403"; fi

echo "HTTPS и заголовки:"
redir=$(curl -s -o /dev/null -m 10 -w '%{http_code} %{redirect_url}' "http://${SITE#https://}/" 2>/dev/null)
case $redir in 301\ https://*) ok "http перенаправляет на https" ;; *) bad "http -> https: $redir" ;; esac
if curl -sI -m 10 "$SITE/" 2>/dev/null | grep -qi '^x-content-type-options: *nosniff'; then
  ok "заголовки безопасности на месте"
else
  bad "нет заголовка X-Content-Type-Options"
fi

if [ "${SMOKE_NO_SSH:-}" != 1 ]; then
  echo "Сервер:"
  remote=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$SSH_HOST" 'bash -s' 2>/dev/null <<'REMOTE'
r() { if eval "$2" >/dev/null 2>&1; then echo "OK|$1"; else echo "FAIL|$1"; fi; }
r "бэкенд отвечает (/healthz)"      'curl -s -m 5 http://127.0.0.1:8080/healthz | grep -q "\"ok\":true"'
r "база данных доступна (/readyz)" 'curl -s -m 5 http://127.0.0.1:8080/readyz | grep -q "\"ok\":true"'
r "контейнер elena_app запущен"     '[ "$(docker inspect -f "{{.State.Running}}" elena_app)" = true ]'
r "контейнер elena_db здоров"       '[ "$(docker inspect -f "{{.State.Health.Status}}" elena_db)" = healthy ]'
r "в логах приложения нет panic за 10 минут" '! docker logs elena_app --since 10m 2>&1 | grep -qi panic'
REMOTE
)
  if [ -z "$remote" ]; then
    bad "нет связи с сервером по ssh ($SSH_HOST)"
  else
    while IFS='|' read -r status name; do
      if [ "$status" = OK ]; then ok "$name"; else bad "$name"; fi
    done <<< "$remote"
  fi
fi

echo "Итог: $((PASS + FAIL)) проверок, ошибок: $FAIL"
[ "$FAIL" -eq 0 ]

#!/usr/bin/env bash
#
# 직접 만든 MCP 서버를 한곳에서 켜고 끈다. ./ac.sh mcp 가 부른다.
#
# 켜고 끄는 방법은 서버마다 다르므로(Python, Docker) 각자의 관리 스크립트에 맡기고,
# 여기서는 이름으로 골라 부르고 상태를 모아 보여주기만 한다.
#
# macOS 기본 bash 3.2 에서 돌아야 하므로 연관배열(declare -A)은 쓰지 않는다.

set -uo pipefail

# shellcheck source=lib/common.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

# 관리할 MCP. 한 줄에 하나씩 더하면 된다.
# 관리 스크립트는 start / stop / restart / logs 를 알아듣고, 서버는 /health 에 답해야 한다.
#
#   이름|폴더|관리 스크립트|.env 의 포트 이름|기본 포트
#
# 폴더는 ai-cli 옆에서 찾는다. 다른 곳에 두었으면 ai-cli 의 .env 에 적는다.
#   예: SOSIKFORGE_DIR=/Users/me/work/SosikForge
MCP_LIST="
eumforge|EumForge|ef.sh|EUMFORGE_PORT|20006
queryforge|QueryForge|qf.sh|QUERYFORGE_BIND_PORT|20001
sosikforge|SosikForge|sf.sh|SK_PORT|20021
"

usage() {
  printf '쓰는 법: ./ac.sh mcp <status|start|stop|restart|update> [이름...]\n'
  printf '         ./ac.sh mcp logs <이름>\n'
  printf '이름: %s (앞부분만 적어도 된다. 없으면 전부)\n' "$(all_names | tr '\n' ' ')"
}

all_names() { printf '%s' "$MCP_LIST" | awk -F'|' 'NF { print $1 }'; }

# 이름의 앞부분으로 하나를 고른다. 없거나 둘 이상이면 실패한다.
find_name() {
  local found
  found="$(all_names | awk -v want="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" 'index($0, want) == 1')"
  case "$found" in
    ''|*$'\n'*) return 1 ;;
  esac
  printf '%s' "$found"
}

# 고른 MCP 의 정보를 MCP_* 변수에 담는다.
load_mcp() {
  local folder port_key default_port
  IFS='|' read -r MCP_NAME folder MCP_SCRIPT port_key default_port \
    <<< "$(printf '%s' "$MCP_LIST" | grep "^$1|")"
  MCP_LABEL="$folder"
  MCP_DIR="$(env_value "$(printf '%s' "$MCP_NAME" | tr '[:lower:]' '[:upper:]')_DIR" "$PROJECT_ROOT/../$folder")"
  MCP_PORT="$(env_file_value "$MCP_DIR/.env" "$port_key" "$default_port")"
}

installed() { [ -x "$MCP_DIR/$MCP_SCRIPT" ]; }
listening() { lsof -nP -iTCP:"$MCP_PORT" -sTCP:LISTEN >/dev/null 2>&1; }

# 한 줄로 상태를 찍는다. 포트가 열렸는지가 아니라 /health 의 답으로 가린다. 켜져
# 있어도 쓸 수 없는 상태가 있고, 다른 프로그램이 그 포트를 쓰고 있을 수도 있다.
print_status() {
  local health color="$C_GREEN" state="정상" note="포트 $MCP_PORT"
  # 본문 다음 줄에 상태 코드를 붙여 받는다. QueryForge 는 DB 가 전부 끊기면 503 으로
  # 답하므로, 503 이라고 버리면 켜져 있는 서버가 "응답 없음"으로 보인다.
  health="$(curl -s --max-time 3 -w '\n%{http_code}' "http://127.0.0.1:$MCP_PORT/health" 2>/dev/null)"
  case "$health" in
    *$'\n'200|*'"degraded"'*$'\n'503) ;;
    *) health="" ;;
  esac
  if [ -n "$health" ]; then
    case "$health" in
      *'"degraded"'*$'\n'503)
        color="$C_YELLOW"; state="준비 필요"
        note="DB 에 연결하지 못했습니다 → http://127.0.0.1:$MCP_PORT/ui" ;;
      *'"degraded"'*)
        color="$C_YELLOW"; state="일부 정상"
        note="연결하지 못한 DB 가 있습니다 → http://127.0.0.1:$MCP_PORT/ui" ;;
      *'"UNINITIALIZED"'*)
        color="$C_YELLOW"; state="준비 필요"
        note="Vault 를 아직 만들지 않았습니다 → http://127.0.0.1:$MCP_PORT/ui/" ;;
      *'"LOCKED"'*)
        color="$C_YELLOW"; state="준비 필요"
        note="Vault 가 잠겨 있습니다 → $MCP_DIR/$MCP_SCRIPT unlock" ;;
    esac
  elif listening; then
    color="$C_YELLOW"; state="응답 없음"
    note="포트 $MCP_PORT 는 열려 있습니다 → ./ac.sh mcp logs $MCP_NAME"
  elif installed; then
    color="$C_RED"; state="꺼짐"
  else
    color="$C_DIM"; state="설치 안 됨"; note="$MCP_DIR"
  fi
  printf "  %-12s%s%s%s  %s%s%s\n" "$MCP_LABEL" "$color" "$state" "$C_OFF" "$C_DIM" "$note" "$C_OFF"
}

# 그 서버의 관리 스크립트를 부른다.
run_script() {
  if ! installed; then
    fail "$MCP_LABEL: 관리 스크립트가 없습니다 ($MCP_DIR/$MCP_SCRIPT)"
    return 1
  fi
  (cd "$MCP_DIR" && "./$MCP_SCRIPT" "$1")
}

# 원격의 새 커밋을 받는다. 받았으면 0, 이미 최신이면 1, 받지 못했으면 2.
# 빨리 감기로만 합치므로 직접 고친 파일이나 올리지 않은 커밋을 덮어쓰지 않는다.
pull_source() {
  local before after
  if [ ! -e "$MCP_DIR/.git" ]; then
    warn "$MCP_LABEL: git 으로 받은 폴더가 아닙니다"
    return 2
  fi
  # 인증이 없을 때 아이디를 물으며 멈춰 있지 않게 한다.
  if ! GIT_TERMINAL_PROMPT=0 git -C "$MCP_DIR" fetch --quiet </dev/null; then
    warn "$MCP_LABEL: 원격 저장소에 연결하지 못했습니다"
    return 2
  fi
  before="$(git -C "$MCP_DIR" rev-parse HEAD 2>/dev/null)"
  if ! git -C "$MCP_DIR" merge --ff-only --quiet '@{upstream}'; then
    warn "$MCP_LABEL: 고친 파일이나 올리지 않은 커밋이 있어 받지 못했습니다"
    return 2
  fi
  after="$(git -C "$MCP_DIR" rev-parse HEAD)"
  [ "$before" != "$after" ] || return 1
  ok "$MCP_LABEL: 새 버전을 받았습니다"
  git --no-pager -C "$MCP_DIR" log --oneline --no-decorate -5 "$before..$after" | sed 's/^/  /'
}

# 새 버전을 받아 다시 켠다. 받지 못해도 다시 켜기는 한다. 꺼져 있던 서버는 켜지 않는다.
update_mcp() {
  local pulled=0
  pull_source || pulled=$?
  if ! listening; then
    info "$MCP_LABEL: 꺼져 있어 켜지 않습니다"
  elif [ "$pulled" -eq 1 ]; then
    ok "$MCP_LABEL: 이미 최신입니다"
  elif ! run_script restart; then
    # 다음 update 는 "이미 최신"이라 다시 켜지 않으므로 여기서 방법을 알린다.
    warn "$MCP_LABEL: 다시 켜지 못했습니다 → ./ac.sh mcp restart $MCP_NAME"
    return 1
  fi
}

action="${1:-status}"
[ $# -gt 0 ] && shift

case "$action" in
  status|start|stop|restart|update|logs|summary) ;;
  -h|--help|help) usage; exit 0 ;;
  *) fail "모르는 명령: $action"; usage; exit 2 ;;
esac

# 하나라도 모르는 이름이면 아무것도 하지 않는다. 반만 켜지면 더 헷갈린다.
names=""
for arg in "$@"; do
  if [ "$arg" = "all" ]; then names="$(all_names)"; break; fi
  name="$(find_name "$arg")" || { fail "모르는 MCP: $arg"; usage; exit 2; }
  names="$names $name"
done

if [ "$action" = "logs" ]; then
  # shellcheck disable=SC2086
  set -- $names
  [ $# -eq 1 ] || { fail "로그를 볼 MCP 를 하나만 적어 주세요"; usage; exit 2; }
  load_mcp "$1"
  run_script logs
  exit
fi

# 이름을 적지 않았으면 설치된 것만 다룬다. 없는 것까지 실패로 치면 일부만 쓰는
# 컴퓨터에서는 언제나 실패한다.
[ -n "$names" ] && chosen=1 || chosen=0
[ -n "$names" ] || names="$(all_names)"

# ac.sh status 안에 끼워 넣는 요약. 설치된 것이 없으면 아무것도 찍지 않는다.
if [ "$action" = "summary" ]; then
  title="\n  MCP\n"
  for name in $names; do
    load_mcp "$name"
    installed || continue
    printf "%b  " "$title"; title=""
    print_status
  done
  exit 0
fi

failed=""
if [ "$action" != "status" ]; then
  for name in $names; do
    load_mcp "$name"
    # update 는 관리 스크립트가 생기기 전의 옛 버전도 받아야 하므로 저장소만 있으면 된다.
    [ "$chosen" -eq 1 ] || installed || { [ "$action" = "update" ] && [ -e "$MCP_DIR/.git" ]; } || continue
    info "$MCP_LABEL $action"
    if [ "$action" = "update" ]; then
      update_mcp || failed="$failed $MCP_LABEL"
    else
      run_script "$action" || failed="$failed $MCP_LABEL"
    fi
    printf "\n"
  done
fi

printf "\n  MCP 서버\n\n"
for name in $names; do
  load_mcp "$name"
  print_status
done
printf "\n"

[ -z "$failed" ] || { fail "$action 하지 못했습니다:$failed"; exit 1; }

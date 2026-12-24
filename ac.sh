#!/usr/bin/env bash
#
# AI-CLI 관리 스크립트. 평소에는 이것만 쓰면 된다.
#
# 처음 설치는 ./install.sh 를 먼저 한 번 돌린다.

set -uo pipefail

# shellcheck source=bin/lib/common.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/bin/lib/common.sh"

usage() {
  cat <<USAGE
쓰는 법: ./ac.sh <명령> [인자]

운영
  start                켠다 (watchdog 포함, 터미널을 닫아도 계속 돈다)
  stop                 끈다
  restart [-n]         빌드하고 껐다 켠다. 라이브러리가 바뀌었으면 먼저 설치한다
                       (-n: 설치·빌드 없이)
  status               서버·watchdog·응답·빌드 상태와 로그 크기
  logs [server|watchdog]  로그를 따라 본다 (Ctrl+C 로 빠져나옴)
  build                빌드만 한다 (필요하면 라이브러리 설치부터)
  fg                   터미널을 잡고 실행 (watchdog 없음, 디버깅용)
  autostart [on|off|status]  로그인하면 저절로 켜지게 한다 (macOS)

터널   ※ ai-cli 를 재시작하거나 꺼도 외부 주소는 그대로다
  tunnel [status|off]  외부 터널을 보거나 닫는다. 켜는 것은 화면의 설정 > 외부 연결에서

MCP    ※ ai-cli 를 켜고 꺼도 MCP 는 그대로다
  mcp status           상태를 본다
  mcp start|stop|restart [이름...]  이름이 없으면 전부
  mcp update [이름...] 새 버전을 받아 다시 켠다. 받지 못하면 다시 켜기만 한다
  mcp logs <이름>      로그를 따라 본다

잠금   ※ 화면에서는 잠글 수만 있고, 없애는 것은 여기서만 한다
  locks                걸린 잠금을 본다
  unlock [번호|all]    잠금을 없앤다 (비밀번호를 잊었을 때도). 번호가 없으면 물어본다

설정  .env — SERVER_PORT / HOST / HTTPS_ENABLED / DATABASE_PATH
      현재: $(health_url)
USAGE
}

access_urls() {
  local scheme="http"
  https_enabled && scheme="https"
  local port host
  port="$(server_port)"
  host="$(server_host)"

  printf "  %s%s://localhost:%s%s\n" "$C_BLUE" "$scheme" "$port" "$C_OFF"

  # 0.0.0.0 으로 열었으면 다른 기기에서도 붙을 수 있다. 그 주소를 알려준다.
  if [ "$host" = "0.0.0.0" ]; then
    local ip=''
    for iface in en0 en1 en2; do
      ip="$(ipconfig getifaddr "$iface" 2>/dev/null)" && [ -n "$ip" ] && break
    done
    [ -n "$ip" ] || ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
    if [ -n "$ip" ]; then
      printf "  %s%s://%s:%s%s  %s(같은 네트워크의 다른 기기)%s\n" \
        "$C_BLUE" "$scheme" "$ip" "$port" "$C_OFF" "$C_DIM" "$C_OFF"
    fi
  fi
}

# git pull 로 라이브러리 목록이 바뀌었으면 설치한다. 맞으면 아무것도 하지 않는다.
#
# npm ci 를 쓰지 않는 이유: node_modules 를 통째로 지우고 시작해서, 아직 돌고 있는
# 서버가 그동안 깨지고 중간에 실패하면 되돌릴 것도 없다. --no-save 는
# package-lock.json 을 고쳐 다음 git pull 이 충돌하는 것을 막는다.
ensure_dependencies() {
  local diff code
  diff="$(node "$PROJECT_ROOT/scripts/deps-check.mjs")"
  code=$?
  [ "$code" -eq 0 ] && return 0

  if [ "$code" -ne 1 ]; then
    fail "package-lock.json 을 읽을 수 없습니다. git 충돌이 남아 있는지 확인하세요 (git status)"
    [ -n "$diff" ] && printf "  %s%s%s\n" "$C_DIM" "$diff" "$C_OFF"
    return 1
  fi

  # start·build 로 들어온 경우에도 화면에서 시작한 설치와 겹치지 않게 한다.
  ensure_no_sdk_update || return 1

  info "바뀐 라이브러리를 설치합니다: $diff"
  if (cd "$PROJECT_ROOT" && OPENUI_TELEMETRY_DISABLED=1 \
      npm install --no-save --include=dev --no-fund --no-audit) > "$INSTALL_LOG" 2>&1 \
      && diff="$(node "$PROJECT_ROOT/scripts/deps-check.mjs")"; then
    ok "라이브러리 설치 완료"
    return 0
  fi

  fail "라이브러리 설치에 실패했습니다"
  [ -n "$diff" ] && printf "  아직 맞지 않는 것: %s\n" "$diff"
  printf "\n"
  tail -n 25 "$INSTALL_LOG"
  printf "\n  %s전체 로그: %s%s\n\n" "$C_DIM" "${INSTALL_LOG#"$PROJECT_ROOT"/}" "$C_OFF"
  return 1
}

# 빌드 산출물을 다시 만든다.
#
# `restart` 가 이걸 먼저 부르는 이유: ac.sh 는 dist-server/ 를 실행하는데,
# 소스를 고치고 재시작만 하면 예전 빌드가 그대로 뜬다. 고친 것이 반영된 줄
# 알고 한참을 헤매게 되는 종류의 함정이라, 기본값을 안전한 쪽에 둔다.
#
# 출력은 파일로 보낸다. 성공하면 볼 일이 없고, 실패했을 때 터미널을 거슬러
# 올라가는 것보다 파일 하나를 보는 편이 낫다.
cmd_build() {
  ensure_dirs
  ensure_dependencies || return 1

  info "빌드합니다 (npm run build)"
  if (cd "$PROJECT_ROOT" && npm run build) > "$BUILD_LOG" 2>&1; then
    ok "빌드 완료"
    return 0
  fi

  fail "빌드에 실패했습니다"
  printf "\n"
  tail -n 25 "$BUILD_LOG"
  printf "\n  %s전체 로그: %s%s\n\n" "$C_DIM" "${BUILD_LOG#"$PROJECT_ROOT"/}" "$C_OFF"
  return 1
}

# 화면에서 시작한 에이전트 SDK 설치가 돌고 있으면 재시작을 미룬다. 설치 중에는
# node_modules 가 반쯤 바뀌어 있어, 그때 빌드하거나 켜면 깨진 채로 올라온다.
ensure_no_sdk_update() {
  (cd "$PROJECT_ROOT" && node scripts/agent-sdk-update.mjs running) || return 0
  fail "에이전트 SDK 를 설치하고 있습니다. 화면에서 끝난 것을 보고 다시 실행해 주세요"
  return 1
}

cmd_start() {
  ensure_dirs

  if process_running "$SERVER_PID_FILE" && health_check 3; then
    ok "이미 돌고 있습니다"
    access_urls
    return 0
  fi

  # 산출물이 없으면 만들면 된다. 예전에는 ./install.sh 를 다시 돌리라고
  # 돌려보냈는데, 정작 필요한 것은 빌드 한 번뿐이었다.
  if ! build_exists; then
    info "빌드 산출물이 없습니다"
    cmd_build || return 1
  elif build_is_stale; then
    # `restart` 는 어차피 먼저 빌드하므로 여기 걸리지 않는다. 걸리는 것은
    # 고친 뒤 `start` 만 친 경우인데, 그대로 띄우면 예전 코드가 올라온다.
    info "소스가 빌드 산출물보다 새롭습니다"
    cmd_build || return 1
  fi

  # 남아 있는 PID 파일은 지난번에 비정상 종료된 흔적이다. 정리하고 시작한다.
  process_running "$SERVER_PID_FILE"   || rm -f "$SERVER_PID_FILE"
  process_running "$WATCHDOG_PID_FILE" || rm -f "$WATCHDOG_PID_FILE"

  if process_running "$WATCHDOG_PID_FILE"; then
    info "watchdog 이 이미 돌고 있습니다. 서버 기동은 watchdog 에 맡깁니다"
  else
    info "서버와 watchdog 을 시작합니다"
    rotate_all_logs
    nohup "$PROJECT_ROOT/bin/watchdog.sh" >> "$WATCHDOG_LOG" 2>&1 &
    disown 2>/dev/null || true
  fi

  # watchdog 이 서버를 띄우고 /health 가 200 을 줄 때까지 기다린다.
  printf "  기동을 기다리는 중"
  local waited=0
  while [ "$waited" -lt 60 ]; do
    if health_check 3; then
      printf "\n"
      ok "준비됐습니다"
      access_urls
      printf "\n  %s열어 둔 탭은 새 빌드를 감지하면 스스로 새로고침합니다.%s\n" \
        "$C_DIM" "$C_OFF"
      printf "\n  %s로그: ./ac.sh logs   ·   상태: ./ac.sh status   ·   중지: ./ac.sh stop%s\n\n" \
        "$C_DIM" "$C_OFF"
      return 0
    fi
    printf "."
    sleep 1
    waited=$((waited + 1))
  done

  printf "\n"
  fail "60초 안에 응답이 없습니다. 로그를 확인하세요."
  printf "  %s./ac.sh logs server%s\n" "$C_BLUE" "$C_OFF"
  return 1
}

cmd_stop() {
  local stopped=0

  # watchdog 을 먼저 끈다. 서버부터 끄면 watchdog 이 죽은 줄 알고 다시 띄운다.
  if stop_pid_file "$WATCHDOG_PID_FILE" "watchdog" 20; then
    ok "watchdog 을 껐습니다"
    stopped=1
  fi

  if stop_pid_file "$SERVER_PID_FILE" "서버" 15; then
    ok "서버를 껐습니다"
    stopped=1
  fi

  # PID 파일이 유실된 경우를 대비해 이름으로도 한 번 더 확인한다.
  stop_stray "$PROJECT_ROOT/bin/watchdog.sh" "watchdog" && stopped=1
  stop_stray "node $PROJECT_ROOT/dist-server/server/index.js" "서버" && stopped=1

  if [ "$stopped" -eq 0 ]; then
    info "돌고 있는 프로세스가 없습니다"
  fi
  if tunnel_pid >/dev/null; then
    info "외부 터널은 열어 두었습니다. 닫으려면 ./ac.sh tunnel off"
  fi
  return 0
}

cmd_tunnel() {
  local pid
  pid="$(tunnel_pid)" || pid=''
  case "${1:-status}" in
    status)
      if [ -n "$pid" ]; then
        ok "외부 터널이 열려 있습니다 (pid $pid)"
        printf "  %s%s%s\n" "$C_BLUE" "$(tunnel_field url)" "$C_OFF"
      else
        info "외부 터널이 닫혀 있습니다"
      fi
      ;;
    off)
      if [ -z "$pid" ]; then
        info "외부 터널이 닫혀 있습니다"
        return 0
      fi
      # 서버가 돌고 있으면 끊긴 것으로 보고 새 주소로 다시 연다. 화면에서 꺼야 한다.
      if process_running "$SERVER_PID_FILE"; then
        fail "서버가 돌고 있습니다. 화면의 설정 > 외부 연결에서 꺼 주세요"
        return 1
      fi
      kill "$pid" 2>/dev/null
      rm -f "$(tunnel_record)"
      ok "외부 터널을 닫았습니다"
      info "외부 연결을 켜 둔 상태라면 다음에 ai-cli 를 켤 때 새 주소로 다시 열립니다"
      ;;
    *) fail "쓰는 법: ./ac.sh tunnel [status|off]"; return 2 ;;
  esac
}

cmd_status() {
  local port
  port="$(server_port)"

  printf "\n"
  printf "  %-12s" "서버"
  if process_running "$SERVER_PID_FILE"; then
    printf "%s돌고 있음%s (pid %s)\n" "$C_GREEN" "$C_OFF" "$(read_pid "$SERVER_PID_FILE")"
  else
    printf "%s꺼져 있음%s\n" "$C_RED" "$C_OFF"
  fi

  printf "  %-12s" "watchdog"
  if process_running "$WATCHDOG_PID_FILE"; then
    printf "%s돌고 있음%s (pid %s)\n" "$C_GREEN" "$C_OFF" "$(read_pid "$WATCHDOG_PID_FILE")"
  elif pgrep -f "$PROJECT_ROOT/bin/watchdog.sh" >/dev/null 2>&1; then
    # PID 파일 없이 떠 있는 경우. stop 이 이름으로 정리하지만 상태에도 드러낸다.
    printf "%s돌고 있음(PID 파일 없음)%s\n" "$C_YELLOW" "$C_OFF"
  else
    printf "%s꺼져 있음%s\n" "$C_RED" "$C_OFF"
  fi

  printf "  %-12s" "응답"
  if health_check 5; then
    printf "%s정상%s  %s%s%s\n" "$C_GREEN" "$C_OFF" "$C_DIM" "$(health_url)" "$C_OFF"
  else
    printf "%s없음%s  %s%s%s\n" "$C_RED" "$C_OFF" "$C_DIM" "$(health_url)" "$C_OFF"
  fi

  printf "  %-12s" "빌드"
  if ! build_exists; then
    printf "%s없음%s\n" "$C_RED" "$C_OFF"
  elif build_is_stale; then
    printf "%s소스보다 오래됨%s  %s(./ac.sh restart)%s\n" "$C_YELLOW" "$C_OFF" "$C_DIM" "$C_OFF"
  else
    printf "%s최신%s\n" "$C_GREEN" "$C_OFF"
  fi

  printf "  %-12s%s  (HOST=%s, HTTPS=%s)\n" "설정" "$port" "$(server_host)" \
    "$(https_enabled && echo on || echo off)"

  printf "  %-12s" "외부 터널"
  if tunnel_pid >/dev/null; then
    printf "%s열림%s  %s%s%s\n" "$C_GREEN" "$C_OFF" "$C_DIM" "$(tunnel_field url)" "$C_OFF"
  else
    printf "닫힘\n"
  fi

  "$PROJECT_ROOT/bin/mcp.sh" summary

  printf "\n  로그\n"
  local f
  for f in "$SERVER_LOG" "$WATCHDOG_LOG"; do
    if [ -f "$f" ]; then
      printf "    %-28s %s\n" "${f#"$PROJECT_ROOT"/}" "$(human_size "$(file_size "$f")")"
    fi
  done
  # 회전된 것도 같이 보여준다. 몇 개나 쌓였는지 한눈에 보이는 편이 낫다.
  for f in "$LOG_DIR"/*.log.[0-9]; do
    [ -f "$f" ] || continue
    printf "    %-28s %s\n" "${f#"$PROJECT_ROOT"/}" "$(human_size "$(file_size "$f")")"
  done
  printf "\n"
}

human_size() {
  local bytes="$1"
  if [ "$bytes" -ge 1048576 ]; then
    printf '%s MB' "$((bytes / 1048576))"
  elif [ "$bytes" -ge 1024 ]; then
    printf '%s KB' "$((bytes / 1024))"
  else
    printf '%s B' "$bytes"
  fi
}

cmd_logs() {
  local which="${1:-all}"
  ensure_dirs
  touch "$SERVER_LOG" "$WATCHDOG_LOG"

  case "$which" in
    server)   tail -n 50 -f "$SERVER_LOG" ;;
    watchdog) tail -n 50 -f "$WATCHDOG_LOG" ;;
    all|*)    tail -n 30 -f "$SERVER_LOG" "$WATCHDOG_LOG" ;;
  esac
}

cmd_foreground() {
  if ! build_exists; then
    fail "빌드 산출물이 없습니다. ./install.sh 를 먼저 실행하세요."
    return 1
  fi
  info "터미널을 잡고 실행합니다. watchdog 은 돌지 않습니다. (Ctrl+C 로 종료)"
  access_urls
  printf "\n"
  cd "$PROJECT_ROOT" && exec node "$PROJECT_ROOT/dist-server/server/index.js"
}

cmd_locks() {
  printf "\n"
  node "$PROJECT_ROOT/scripts/project-locks.mjs" list
  local code=$?
  printf "\n"
  return "$code"
}

cmd_unlock() {
  local target="${1:-}"
  if [ -z "$target" ]; then
    cmd_locks || { [ "$?" -eq 3 ] && return 0; return 1; }
    if [ ! -t 0 ]; then
      fail "없앨 잠금의 번호를 적어 주세요: ./ac.sh unlock <번호|all>"
      return 1
    fi
    printf "  없앨 잠금의 번호 (그냥 Enter 면 그만둠): "
    read -r target
    [ -n "$target" ] || return 0
  fi

  node "$PROJECT_ROOT/scripts/project-locks.mjs" remove "$target" || return 1
  # 서버는 다음 요청에서 바뀐 것을 알아챈다. 열어 둔 화면이 바로 바뀌도록 하나 보내 둔다.
  local base
  base="$(health_url)"
  curl -sk -o /dev/null --max-time 3 "${base%/health}/api/projects" 2>/dev/null
  return 0
}

case "${1:-help}" in
  start)      cmd_start ;;
  stop)       cmd_stop ;;
  # 빌드를 끄기 전에 한다. 먼저 껐다가 빌드가 깨지면 서버가 내려간 채로
  # 남는다 — 고치는 동안 아무도 쓸 수 없게 되는 것이 가장 나쁜 결과다.
  # 에이전트 SDK 새 버전은 여기서 넣지 않는다. 사이드바의 새 버전 상자에서 한다.
  restart)
    ensure_no_sdk_update || exit 1
    case "${2:-}" in
      -n|--no-build) ;;
      *) cmd_build || exit 1 ;;
    esac
    cmd_stop; cmd_start ;;
  build)      cmd_build ;;
  locks)      cmd_locks; [ "$?" -ne 1 ] ;;
  unlock)     cmd_unlock "${2:-}" ;;
  status)     cmd_status ;;
  logs)       cmd_logs "${2:-all}" ;;
  mcp)        shift; "$PROJECT_ROOT/bin/mcp.sh" "$@" ;;
  tunnel)     cmd_tunnel "${2:-status}" ;;
  autostart)  shift; "$PROJECT_ROOT/bin/autostart.sh" "$@" ;;
  foreground|fg) cmd_foreground ;;
  -h|--help|help) usage ;;
  *)          fail "모르는 명령: $1"; printf "\n"; usage; exit 2 ;;
esac

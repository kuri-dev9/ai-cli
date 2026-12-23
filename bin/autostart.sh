#!/usr/bin/env bash
#
# 로그인하면 ai-cli 가 저절로 켜지게 한다 (macOS launchd). ./ac.sh autostart 로 부른다.
#
# 로그인 전(부팅 직후)에 띄우지 않는 이유: Claude 로그인 정보가 키체인에 있고, 키체인은
# 사용자가 로그인해야 열린다. 그래서 LaunchDaemon 이 아니라 LaunchAgent 로 둔다.
# 무인 재부팅 뒤에도 켜지게 하려면 macOS 의 자동 로그인을 함께 켠다.

set -uo pipefail

# shellcheck source=lib/common.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

# 같은 맥에 ai-cli 를 두 벌 받아 두어도 서로 덮어쓰지 않게 폴더마다 이름을 나눈다.
LABEL="local.ai-cli.$(printf '%s' "$PROJECT_ROOT" | shasum | cut -c1-8)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
AUTOSTART_LOG="$LOG_DIR/autostart.log"

xml_escape() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

require_macos() {
  if [ "$(uname -s)" != "Darwin" ]; then
    fail "자동 실행 등록은 macOS 에서만 됩니다"
    return 1
  fi
}

is_loaded() { launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; }

cmd_on() {
  require_macos || return 1
  ensure_dirs
  if ! command -v node >/dev/null 2>&1; then
    fail "node 를 찾지 못했습니다. node 가 잡히는 터미널에서 다시 실행하세요"
    return 1
  fi
  # 로그인 때 launchd 는 PATH 를 거의 비워서 실행한다. 지금 터미널의 PATH 를 적어 두어야
  # node·claude·codex 를 찾는다. node 를 옮기면(nvm 버전 바꿈 등) 다시 on 을 한다.
  mkdir -p "$(dirname "$PLIST")"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$(xml_escape "$PROJECT_ROOT/ac.sh")</string>
    <string>start</string>
  </array>
  <key>WorkingDirectory</key><string>$(xml_escape "$PROJECT_ROOT")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(xml_escape "$PATH")</string>
    <key>HOME</key><string>$(xml_escape "$HOME")</string>
    <key>LANG</key><string>${LANG:-ko_KR.UTF-8}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <!-- start 는 watchdog 을 띄우고 끝난다. 끝날 때 launchd 가 watchdog 까지 끄지 않게 한다. -->
  <key>AbandonProcessGroup</key><true/>
  <key>StandardOutPath</key><string>$(xml_escape "$AUTOSTART_LOG")</string>
  <key>StandardErrorPath</key><string>$(xml_escape "$AUTOSTART_LOG")</string>
</dict>
</plist>
PLIST
  if ! plutil -lint "$PLIST" >/dev/null; then
    fail "실행 설정 파일이 올바르지 않습니다: $PLIST"
    rm -f "$PLIST"
    return 1
  fi
  # 이미 등록돼 있으면 새 설정으로 바꿔 끼운다. 등록하는 순간 start 가 한 번 도는데,
  # 이미 켜져 있으면 그대로 둔다.
  is_loaded && launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
  if ! launchctl bootstrap "gui/$(id -u)" "$PLIST"; then
    fail "launchd 에 등록하지 못했습니다"
    return 1
  fi
  ok "로그인하면 ai-cli 가 저절로 켜집니다"
  printf "  설정 파일: %s\n  기록: %s\n" "$PLIST" "${AUTOSTART_LOG#"$PROJECT_ROOT"/}"
  printf "  %s무인 재부팅 뒤에도 켜지려면 시스템 설정 > 사용자 및 그룹 > 자동 로그인을 켜세요 (FileVault 가 켜져 있으면 쓸 수 없습니다)%s\n" "$C_DIM" "$C_OFF"
}

cmd_off() {
  require_macos || return 1
  # 등록만 푼다. 지금 돌고 있는 서버는 끄지 않는다.
  is_loaded && launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
  if [ -f "$PLIST" ]; then
    rm -f "$PLIST"
    ok "자동 실행을 껐습니다. 지금 돌고 있는 서버는 그대로입니다"
  else
    info "자동 실행이 등록돼 있지 않습니다"
  fi
}

cmd_status() {
  require_macos || return 1
  if [ -f "$PLIST" ] && is_loaded; then
    ok "켜져 있음 — 로그인하면 ai-cli 가 켜집니다"
    printf "  설정 파일: %s\n" "$PLIST"
    if [ -f "$AUTOSTART_LOG" ]; then
      printf "  마지막 기록:\n"
      tail -n 5 "$AUTOSTART_LOG" | sed 's/^/    /'
    fi
  elif [ -f "$PLIST" ]; then
    warn "설정 파일은 있는데 등록돼 있지 않습니다. ./ac.sh autostart on 으로 다시 등록하세요"
  else
    info "꺼져 있음 — ./ac.sh autostart on 으로 켭니다"
  fi
}

case "${1:-status}" in
  on)     cmd_on ;;
  off)    cmd_off ;;
  status) cmd_status ;;
  *)      fail "모르는 명령: $1 (on | off | status)"; exit 2 ;;
esac

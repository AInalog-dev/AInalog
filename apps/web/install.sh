#!/usr/bin/env bash
# AInalog / SpiceOwl Connector one-line installer for macOS & Linux.
# Usage:
#   curl -fsSL https://ainalog-dev.github.io/AInalog/install.sh | bash
# Optional env vars:
#   AINALOG_AUTOSTART=0   Disable silent login autostart (enabled by default)
#   SPICEOWL_SOURCE=...   Override SpiceOwl package source URL or local path
set -euo pipefail

AINALOG_URL="https://ainalog-dev.github.io/AInalog/"
SPICEOWL_SOURCE="${SPICEOWL_SOURCE:-https://github.com/spiceowl-dev/spiceowl/archive/refs/heads/main.zip}"
if [ "$(uname -s)" = "Darwin" ]; then
  APP_HOME="${HOME}/Library/Application Support/SpiceOwl"
else
  APP_HOME="${XDG_DATA_HOME:-${HOME}/.local/share}/spiceowl"
fi
VENV_DIR="${APP_HOME}/venv"
VENV_PY="${VENV_DIR}/bin/python"

printf '\n============================================================\n'
printf '  AInalog 本机连接器 · 一键安装 (macOS / Linux · SpiceOwl)\n'
printf '============================================================\n\n'

mkdir -p "$APP_HOME"

if [ -x "$VENV_PY" ]; then
  "$VENV_PY" -m spiceowl connector stop >/dev/null 2>&1 || true
fi

PY_BIN=""
if [ -x "$VENV_PY" ] && "$VENV_PY" -c 'import ssl, sqlite3, sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)' >/dev/null 2>&1; then
  PY_BIN="$VENV_PY"
  REUSE_VENV=1
else
  REUSE_VENV=0
  for candidate in \
    python3.15 python3.14 python3.13 python3.12 python3.11 python3 \
    /opt/homebrew/bin/python3.15 /opt/homebrew/bin/python3.14 /opt/homebrew/bin/python3.13 /opt/homebrew/bin/python3.12 /opt/homebrew/bin/python3.11 /opt/homebrew/bin/python3 \
    /usr/local/bin/python3.12 /usr/local/bin/python3.11 /usr/local/bin/python3; do
    if command -v "$candidate" >/dev/null 2>&1; then
      resolved="$(command -v "$candidate")"
      if "$resolved" -c 'import ssl, sqlite3, sys, venv; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)' >/dev/null 2>&1; then
        PY_BIN="$resolved"
        break
      fi
    fi
  done
fi

if [ -z "$PY_BIN" ]; then
  printf '\n[AInalog] 需要 Python 3.11+。\n' >&2
  if [ "$(uname -s)" = "Darwin" ]; then
    printf '  推荐安装：brew install python@3.12\n' >&2
    printf '  或前往：https://www.python.org/downloads/macos/\n' >&2
  else
    printf '  请安装 Python 3.11+（例如 sudo apt install -y python3.12 python3.12-venv）后重试。\n' >&2
  fi
  exit 1
fi

printf '[1/4] Python 运行时就绪：%s\n' "$("$PY_BIN" --version 2>&1)"
printf '[2/4] 安装/更新独立 SpiceOwl 连接器环境（%s）…\n' "$VENV_DIR"
if [ "$REUSE_VENV" != "1" ]; then
  "$PY_BIN" -m venv --clear "$VENV_DIR"
fi
"$VENV_PY" -m pip install --upgrade --no-deps --quiet "$SPICEOWL_SOURCE" \
  || "$VENV_PY" -m pip install --upgrade --no-deps "$SPICEOWL_SOURCE"

printf '[3/4] 注册 spiceowl:// 协议并启动后台无界面连接器…\n'
INSTALL_ARGS=(-m spiceowl connector install --restart)
if [ "${AINALOG_AUTOSTART:-${CHIPDOCK_AUTOSTART:-1}}" = "0" ]; then
  INSTALL_ARGS+=(--no-autostart)
fi
"$VENV_PY" "${INSTALL_ARGS[@]}"

printf '[4/4] 核验本机连接器健康状态…\n'
READY_URL=""
for _ in $(seq 1 15); do
  for port in 8765 18765 28765 38765 48765; do
    if curl -fsS -H "Origin: https://ainalog-dev.github.io" "http://127.0.0.1:${port}/health" 2>/dev/null | grep -q '"product" *: *"spiceowl"'; then
      READY_URL="http://127.0.0.1:${port}"
      break 2
    fi
  done
  sleep 0.4
done

printf '\n============================================================\n'
if [ -n "$READY_URL" ]; then
  printf '  ✓ 安装完成！AInalog / SpiceOwl 本机连接器已就绪：%s/health\n' "$READY_URL"
else
  printf '  ✓ 安装完成！连接器正在后台启动。\n'
fi
printf '  安装路径：%s\n' "$APP_HOME"
printf '  已注册 spiceowl:// 唤醒协议，以后可直接在网页点击连接。\n'
printf '  请切回浏览器：%s\n' "$AINALOG_URL"
printf '============================================================\n\n'

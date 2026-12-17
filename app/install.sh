#!/usr/bin/env bash
# Builds and installs the "Belltower" helper app into ~/Applications.
#
#   ./install.sh                install (build, ad-hoc sign, register, ask for permission once)
#   ./install.sh --uninstall    remove the app and its Application Support folder
#   ./install.sh --build-only   build + sign only (no LaunchServices registration, no prompt)
#
# Env: BELLTOWER_DEST overrides the install directory (default: $HOME/Applications).
#
# Troubleshooting: UNErrorDomain error 1 ("Notifications are not allowed for this application")
# means macOS remembered the permission as "no". It typically happens when the app was killed
# while the permission prompt was on screen. macOS never asks again for the same bundle id and
# path. Fix: open System Settings > Notifications > Belltower and allow it; if the entry is
# missing or stuck, either change CFBundleIdentifier in Info.plist (or install to another
# folder via BELLTOWER_DEST) and run this script again, or remove the stale entry first.
set -euo pipefail

APP_NAME="Belltower"
BUNDLE_ID="io.github.pedromcj95.belltower"
EXECUTABLE="belltower"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST_DIR="${BELLTOWER_DEST:-$HOME/Applications}"
APP="$DEST_DIR/$APP_NAME.app"
SUPPORT="$HOME/Library/Application Support/$APP_NAME"
LOG="$HOME/Library/Logs/$APP_NAME.log"

# Refuse to delete anything that is not clearly ours: non-empty, under $HOME, ending in the expected name.
safe_rm() {
  local p
  for p in "$@"; do
    case "$p" in
      "") echo "Refusing to remove an empty path." >&2; exit 1 ;;
      "$HOME"/*) ;;
      *"/$APP_NAME.app") [[ -n "${BELLTOWER_DEST:-}" ]] || { echo "Refusing to remove $p (not under \$HOME)." >&2; exit 1; } ;;
      *) echo "Refusing to remove $p (not under \$HOME)." >&2; exit 1 ;;
    esac
    case "$p" in
      */"$APP_NAME".app|*/Application\ Support/"$APP_NAME"|*/Logs/"$APP_NAME".log) ;;
      *) echo "Refusing to remove $p (unexpected name)." >&2; exit 1 ;;
    esac
  done
  rm -rf -- "$@"
}

if [[ -z "${HOME:-}" || "$HOME" == "/" ]]; then echo "HOME is not set to a user folder." >&2; exit 1; fi

mode="install"
for arg in "$@"; do
  case "$arg" in
    --uninstall) mode="uninstall" ;;
    --build-only) mode="build" ;;
    -h|--help) sed -n '2,/^set -e/{/^set -e/!p;}' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

if [[ "$mode" == "uninstall" ]]; then
  pkill -x "$EXECUTABLE" 2>/dev/null || true
  if [[ -d "$APP" ]]; then "$LSREGISTER" -u "$APP" 2>/dev/null || true; fi
  safe_rm "$APP" "$SUPPORT" "$LOG"
  tccutil reset AppleEvents "$BUNDLE_ID" >/dev/null 2>&1 || true
  echo "Removed $APP and $SUPPORT."
  echo "The 'Belltower' entry may linger in System Settings > Notifications until you log out."
  exit 0
fi

if [[ "$(uname)" != "Darwin" ]]; then echo "macOS only." >&2; exit 1; fi
command -v swiftc >/dev/null || { echo "swiftc not found. Run: xcode-select --install" >&2; exit 1; }

echo "Building $APP_NAME ..."
mkdir -p "$APP/Contents/MacOS"
cp "$HERE/Info.plist" "$APP/Contents/Info.plist"
swiftc -O -o "$APP/Contents/MacOS/$EXECUTABLE" "$HERE/main.swift"
mkdir -p "$APP/Contents/Resources"
cp "$HERE/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
codesign --force -s - "$APP"

if [[ "$mode" == "build" ]]; then
  echo "Built (not registered): $APP"
  exit 0
fi

"$LSREGISTER" -f "$APP"

# First launch: macOS shows the permission prompt. `open -W` waits until the app quits, and the
# app only quits after the prompt is answered, so it is never killed mid-prompt.
echo
echo "A macOS permission prompt for \"$APP_NAME\" is about to appear. Click Allow."
/usr/bin/open -W -n "$APP" --args --check --request || true

# `open -W` can return while the prompt is still being answered, so poll the real status.
BIN="$APP/Contents/MacOS/$EXECUTABLE"
status=""
for _ in $(seq 1 45); do
  status="$("$BIN" --check 2>/dev/null || true)"
  case "$status" in authorized|provisional|denied) break ;; esac
  sleep 2
done

if [[ "$status" == "denied" ]]; then
  echo
  echo "Notifications are denied. Open System Settings > Notifications > $APP_NAME and turn on"
  echo "\"Allow notifications\" (see the notes at the top of this script if the entry is missing)."
fi
echo
echo "Installed: $APP (version $("$APP/Contents/MacOS/$EXECUTABLE" --version))"
echo "Notification permission: ${status:-unknown}"
echo
echo "Next steps:"
echo "  1. Open System Settings > Notifications > $APP_NAME."
echo "  2. Turn on \"Allow notifications\" and choose the Alerts style, so banners stay"
echo "     on screen until you act on them and the action buttons are always shown."
echo "  3. The first time you click \"Go to terminal\", macOS asks to let $APP_NAME control"
echo "     Terminal or iTerm2 (Automation). Allow it."
if [[ "$status" != "authorized" && "$status" != "provisional" && "$status" != "denied" ]]; then
  echo
  echo "Permission is not granted yet. If no prompt appeared, or you see UNErrorDomain error 1,"
  echo "macOS remembered \"no\" (see the notes at the top of this script)."
fi

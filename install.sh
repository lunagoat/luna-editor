#!/usr/bin/env sh
set -eu

REPO_OWNER="${LUNA_EDITOR_REPO_OWNER:-lunagoat}"
REPO_NAME="${LUNA_EDITOR_REPO_NAME:-luna-editor}"
REPO_BRANCH="${LUNA_EDITOR_BRANCH:-main}"
INSTALL_DIR="${LUNA_EDITOR_INSTALL_DIR:-$HOME/.local/share/luna-editor}"
BIN_DIR="${LUNA_EDITOR_BIN_DIR:-$HOME/.local/bin}"

TARGET_DIR=""
SITE_NAME=""
SITE_DOMAIN=""
SITE_OUT=""
CLOUDFLARE=0
START_NOW=0
GO_ONLINE=0
RUN_SETUP=1

usage() {
  cat <<'EOF'
Luna Editor Installer

Install luna-editor, then answer a few questions to set up your website: a new site on
a domain you just bought, one on a domain you already use, or just a local one to try.
Give a website-dir (or --no-setup) to skip the questions.

Usage:
  ./install.sh [website-dir] [options]
  curl -fsSL https://raw.githubusercontent.com/lunagoat/luna-editor/main/install.sh | sh -s -- [website-dir] [options]

Options:
  --dir <path>          Website directory to initialize (same as positional arg)
  --name <title>        Website name for the starter page & config
  --domain <host>       Custom domain (e.g. mysite.com)
  --out <dir>           Static build output folder (default: dist)
  --cloudflare          Scaffold media-worker.mjs & wrangler.jsonc for Cloudflare
  --start               Launch the editor immediately after setup
  --online              Put the site online at --domain (free Cloudflare hosting),
                        then open the editor. Run it right after buying a domain.
  --no-setup            Only install; don't ask the setup questions
  --install-dir <path>  Where to install luna-editor (default: ~/.local/share/luna-editor)
  --bin-dir <path>      Where to place the luna-editor command (default: ~/.local/bin)
  -h, --help            Show this help message

Examples:
  ./install.sh
  ./install.sh ~/my-weird-site
  ./install.sh ~/my-weird-site --name "My Corner" --start
  ./install.sh ~/my-weird-site --domain mycorner.net --online
  curl -fsSL https://raw.githubusercontent.com/lunagoat/luna-editor/main/install.sh | sh -s -- ~/my-site
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --dir)
      TARGET_DIR="${2:?--dir requires a path}"
      shift 2
      ;;
    --dir=*)
      TARGET_DIR="${1#--dir=}"
      shift
      ;;
    --name)
      SITE_NAME="${2:?--name requires a value}"
      shift 2
      ;;
    --name=*)
      SITE_NAME="${1#--name=}"
      shift
      ;;
    --domain)
      SITE_DOMAIN="${2:?--domain requires a value}"
      shift 2
      ;;
    --domain=*)
      SITE_DOMAIN="${1#--domain=}"
      shift
      ;;
    --out)
      SITE_OUT="${2:?--out requires a value}"
      shift 2
      ;;
    --out=*)
      SITE_OUT="${1#--out=}"
      shift
      ;;
    --install-dir)
      INSTALL_DIR="${2:?--install-dir requires a path}"
      shift 2
      ;;
    --install-dir=*)
      INSTALL_DIR="${1#--install-dir=}"
      shift
      ;;
    --bin-dir)
      BIN_DIR="${2:?--bin-dir requires a path}"
      shift 2
      ;;
    --bin-dir=*)
      BIN_DIR="${1#--bin-dir=}"
      shift
      ;;
    --cloudflare)
      CLOUDFLARE=1
      shift
      ;;
    --start)
      START_NOW=1
      shift
      ;;
    --online)
      GO_ONLINE=1
      shift
      ;;
    --no-setup)
      RUN_SETUP=0
      shift
      ;;
    -*)
      printf 'Error: unknown option: %s\n' "$1" >&2
      printf 'Run with --help to see available options.\n' >&2
      exit 1
      ;;
    *)
      if [ -z "$TARGET_DIR" ]; then
        TARGET_DIR="$1"
      else
        printf 'Error: unexpected extra argument: %s\n' "$1" >&2
        exit 1
      fi
      shift
      ;;
  esac
done

# 1. Check Node.js (>= 18) and npm
if ! command -v node >/dev/null 2>&1; then
  printf 'Error: Node.js 18+ is required. Install it from https://nodejs.org/ and run this script again.\n' >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 18 ]; then
  printf 'Error: Node.js 18 or newer is required (found v%s).\n' "$(node -v)" >&2
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  printf 'Error: npm is required alongside Node.js.\n' >&2
  exit 1
fi

# 2. Re-running the installer updates Luna Editor in place. Only the program is replaced;
#    websites live in their own folders and are never touched here.
UPDATING=0
OLD_VERSION=""
if [ -e "$INSTALL_DIR" ]; then
  if [ -f "$INSTALL_DIR/bin/luna-editor.mjs" ] && [ -f "$INSTALL_DIR/package.json" ]; then
    if [ -e "$INSTALL_DIR/.git" ]; then
      printf 'Error: %s is a git checkout of Luna Editor. Update it with "git pull" instead.\n' "$INSTALL_DIR" >&2
      exit 1
    fi
    UPDATING=1
    OLD_VERSION="$(node -p 'require(process.argv[1]).version' "$INSTALL_DIR/package.json" 2>/dev/null || true)"
  elif [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]; then
    printf 'Error: %s already exists and is not a Luna Editor install, so it was left alone.\n' "$INSTALL_DIR" >&2
    printf 'Choose another location with --install-dir.\n' >&2
    exit 1
  fi
fi

# 3. Locate local checkout or download from GitHub
SCRIPT_DIR=""
if [ -n "${0:-}" ] && [ -f "$0" ]; then
  SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
fi

LOCAL_SOURCE=""
if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/package.json" ] && [ -f "$SCRIPT_DIR/bin/luna-editor.mjs" ]; then
  LOCAL_SOURCE="$SCRIPT_DIR"
fi

# Stage next to INSTALL_DIR (same filesystem), so swapping versions is two quick renames
# and an editor that's running never sees a half-installed copy.
mkdir -p "$(dirname "$INSTALL_DIR")"
STAGE_DIR="$(mktemp -d "$(dirname "$INSTALL_DIR")/.luna-editor-new.XXXXXX")"
OLD_DIR=""
cleanup() {
  rm -rf "$STAGE_DIR"
  if [ -n "$OLD_DIR" ]; then
    rm -rf "$OLD_DIR"
  fi
}
trap cleanup EXIT INT TERM

if [ "$UPDATING" -eq 1 ]; then
  printf 'Updating Luna Editor in %s (you have version %s)...\n' "$INSTALL_DIR" "${OLD_VERSION:-unknown}"
fi

if [ -n "$LOCAL_SOURCE" ]; then
  printf 'Getting Luna Editor from local checkout (%s)...\n' "$LOCAL_SOURCE"
  for item in package.json package-lock.json LICENSE README.md install.sh bin editor lib src templates; do
    if [ -e "$LOCAL_SOURCE/$item" ]; then
      cp -R "$LOCAL_SOURCE/$item" "$STAGE_DIR/$item"
    fi
  done
else
  REPO_URL="https://github.com/$REPO_OWNER/$REPO_NAME.git"
  TAR_URL="https://github.com/$REPO_OWNER/$REPO_NAME/archive/refs/heads/$REPO_BRANCH.tar.gz"
  printf 'Downloading Luna Editor from github.com/%s/%s...\n' "$REPO_OWNER" "$REPO_NAME"
  if command -v git >/dev/null 2>&1; then
    git clone --depth 1 --branch "$REPO_BRANCH" "$REPO_URL" "$STAGE_DIR" >/dev/null 2>&1
    rm -rf "$STAGE_DIR/.git"
  elif command -v curl >/dev/null 2>&1 && command -v tar >/dev/null 2>&1; then
    curl -fsSL "$TAR_URL" | tar -xz -C "$STAGE_DIR" --strip-components=1
  else
    printf 'Error: git or curl+tar is required to download Luna Editor.\n' >&2
    exit 1
  fi
fi

# 4. Install runtime dependencies (just Quill) before swapping, so a failed download or
#    npm error leaves the current version working.
printf 'Installing dependencies...\n'
(
  cd "$STAGE_DIR"
  npm install --omit=dev --no-audit --no-fund >/dev/null
)
chmod +x "$STAGE_DIR/bin/luna-editor.mjs"
chmod 755 "$STAGE_DIR"

if [ "$UPDATING" -eq 1 ]; then
  OLD_DIR="$(dirname "$INSTALL_DIR")/.luna-editor-old.$$"
  mv "$INSTALL_DIR" "$OLD_DIR"
fi
mv "$STAGE_DIR" "$INSTALL_DIR"
# Removed now rather than in the exit trap: the script may end with exec, which skips traps.
if [ -n "$OLD_DIR" ]; then
  rm -rf "$OLD_DIR"
  OLD_DIR=""
fi
NEW_VERSION="$(node -p 'require(process.argv[1]).version' "$INSTALL_DIR/package.json")"

# 5. Create CLI launcher in BIN_DIR
mkdir -p "$BIN_DIR"
LAUNCHER="$BIN_DIR/luna-editor"
cat > "$LAUNCHER" <<EOF
#!/usr/bin/env sh
# Lets "luna-editor update" reinstall to the same place.
export LUNA_EDITOR_BIN_DIR="$BIN_DIR"
exec node "$INSTALL_DIR/bin/luna-editor.mjs" "\$@"
EOF
chmod +x "$LAUNCHER"

# Written last, once the new version is complete: open editors watch this file and
# switch to the new version when it changes.
printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$$" > "$INSTALL_DIR/.installed.tmp"
mv "$INSTALL_DIR/.installed.tmp" "$INSTALL_DIR/.installed"

if [ "$UPDATING" -eq 1 ]; then
  if [ -n "$OLD_VERSION" ] && [ "$OLD_VERSION" != "$NEW_VERSION" ]; then
    printf 'Updated Luna Editor from version %s to %s.\n' "$OLD_VERSION" "$NEW_VERSION"
  else
    printf 'Updated Luna Editor to the latest version (%s).\n' "$NEW_VERSION"
  fi
  printf 'Your websites were not changed. Editors that are open switch to the new version by themselves.\n'
else
  printf 'Installed luna-editor %s to %s\n' "$NEW_VERSION" "$LAUNCHER"
fi

# Check optional helpers
MISSING_OPTIONAL=""
if ! command -v pdftohtml >/dev/null 2>&1; then
  MISSING_OPTIONAL="${MISSING_OPTIONAL}  - Poppler (pdftohtml) for PDF import\n"
fi
if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  MISSING_OPTIONAL="${MISSING_OPTIONAL}  - FFmpeg/FFprobe for automatic HEVC (H.265) MP4 conversion\n"
fi
if [ -n "$MISSING_OPTIONAL" ]; then
  printf '\nOptional tools not detected (everything else works without them):\n%b' "$MISSING_OPTIONAL"
fi

# 6. Initialize the target website directory if one was provided
#    (luna-editor online does its own setup, so it is skipped there)
if [ -n "$TARGET_DIR" ] && [ "$GO_ONLINE" -eq 0 ]; then
  set -- init "$TARGET_DIR"
  if [ -n "$SITE_NAME" ]; then
    set -- "$@" --name "$SITE_NAME"
  fi
  if [ -n "$SITE_DOMAIN" ]; then
    set -- "$@" --domain "$SITE_DOMAIN"
  fi
  if [ -n "$SITE_OUT" ]; then
    set -- "$@" --out "$SITE_OUT"
  fi
  if [ "$CLOUDFLARE" -eq 1 ]; then
    set -- "$@" --cloudflare
  fi
  "$LAUNCHER" "$@"
fi

# 7. Warn if BIN_DIR is not on PATH
case ":${PATH:-}:" in
  *":$BIN_DIR:"*)
    PATH_OK=1
    ;;
  *)
    PATH_OK=0
    ;;
esac

if [ "$PATH_OK" -eq 0 ]; then
  printf '\nNote: %s is not in your PATH yet. Add this to your shell profile (~/.bashrc or ~/.zshrc):\n' "$BIN_DIR"
  printf '  export PATH="%s:$PATH"\n' "$BIN_DIR"
fi

if [ "$GO_ONLINE" -eq 1 ]; then
  set -- online "${TARGET_DIR:-.}"
  if [ -n "$SITE_NAME" ]; then
    set -- "$@" --name "$SITE_NAME"
  fi
  if [ -n "$SITE_DOMAIN" ]; then
    set -- "$@" --domain "$SITE_DOMAIN"
  fi
  # Under "curl | sh" stdin is the script itself; the login and domain prompts need the terminal.
  if (exec </dev/tty) 2>/dev/null; then
    exec "$LAUNCHER" "$@" </dev/tty
  fi
  exec "$LAUNCHER" "$@"
fi

if [ "$START_NOW" -eq 1 ]; then
  if [ -n "$TARGET_DIR" ]; then
    exec "$LAUNCHER" "$TARGET_DIR"
  else
    exec "$LAUNCHER" .
  fi
fi

if [ -z "$TARGET_DIR" ] && [ "$RUN_SETUP" -eq 1 ] && (exec </dev/tty) 2>/dev/null; then
  printf '\n'
  if [ "$UPDATING" -eq 1 ]; then
    exec "$LAUNCHER" setup --updated </dev/tty
  fi
  exec "$LAUNCHER" setup </dev/tty
fi

if [ -z "$TARGET_DIR" ]; then
  printf '\nTo set up a website step by step, run:\n'
  if [ "$PATH_OK" -eq 1 ]; then
    printf '  luna-editor setup\n'
  else
    printf '  %s setup\n' "$LAUNCHER"
  fi
  printf '\nOr start building a website in any directory:\n'
  if [ "$PATH_OK" -eq 1 ]; then
    printf '  luna-editor ~/my-weird-site\n\n'
  else
    printf '  %s ~/my-weird-site\n\n' "$LAUNCHER"
  fi
fi

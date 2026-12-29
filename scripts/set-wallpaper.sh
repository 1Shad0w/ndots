#!/usr/bin/env bash
# ndots — Apply wallpaper via awww, regenerate Matugen theme, and update state.json atomically.
# Usage: set-wallpaper.sh [--mode dark|light] [--skip-awww] <image-path>
set -euo pipefail

mode="dark"
skip_awww=0
image_arg=""

usage() {
    cat >&2 <<'EOF'
Usage: set-wallpaper.sh [--mode dark|light] [--skip-awww] <image-path>

Environment overrides:
  AWWW_TRANSITION  Transition type (default: grow)
  AWWW_DURATION    Transition duration in seconds (default: 0.6)
  AWWW_FPS         Transition FPS (default: 60)
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --mode)
            [[ $# -ge 2 ]] || { usage; exit 1; }
            mode="$2"
            shift 2
            ;;
        --skip-awww)
            skip_awww=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        --)
            shift
            break
            ;;
        -*)
            printf 'set-wallpaper: unknown option: %s\n' "$1" >&2
            usage
            exit 1
            ;;
        *)
            if [[ -n "$image_arg" ]]; then
                printf 'set-wallpaper: unexpected extra argument: %s\n' "$1" >&2
                usage
                exit 1
            fi
            image_arg="$1"
            shift
            ;;
    esac
done

if [[ -z "$image_arg" && $# -ge 1 ]]; then
    image_arg="$1"
    shift
fi

if [[ -z "$image_arg" || $# -gt 0 ]]; then
    usage
    exit 1
fi

if [[ "$mode" != "dark" && "$mode" != "light" ]]; then
    printf 'set-wallpaper: --mode must be "dark" or "light" (got: %s)\n' "$mode" >&2
    exit 1
fi

if [[ ! -f "$image_arg" || ! -r "$image_arg" ]]; then
    printf 'set-wallpaper: image file not found or unreadable: %s\n' "$image_arg" >&2
    exit 1
fi

abs_image="$(realpath -e -- "$image_arg")"
cfg_home="${XDG_CONFIG_HOME:-$HOME/.config}"
matugen_cfg="$cfg_home/matugen/config.toml"
state_dir="$cfg_home/ndots"
state_file="$state_dir/state.json"

for cmd in matugen jq; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
        printf 'set-wallpaper: required command not found: %s\n' "$cmd" >&2
        exit 127
    fi
done

if [[ ! -f "$matugen_cfg" ]]; then
    printf 'set-wallpaper: matugen config not found: %s\n' "$matugen_cfg" >&2
    exit 1
fi

# 1. Apply wallpaper via awww (when inside a Wayland session)
if [[ "$skip_awww" -eq 0 ]]; then
    if [[ -z "${WAYLAND_DISPLAY:-}" ]]; then
        printf 'set-wallpaper: WAYLAND_DISPLAY not set; skipping awww\n' >&2
    elif ! command -v awww >/dev/null 2>&1; then
        printf 'set-wallpaper: awww not found; skipping wallpaper display\n' >&2
    else
        if ! awww query >/dev/null 2>&1; then
            if command -v awww-daemon >/dev/null 2>&1; then
                nohup awww-daemon >/dev/null 2>&1 &
                ready=0
                for _ in $(seq 1 20); do
                    if awww query >/dev/null 2>&1; then
                        ready=1
                        break
                    fi
                    sleep 0.1
                done
                if [[ "$ready" -eq 0 ]]; then
                    printf 'set-wallpaper: awww-daemon did not become ready in time\n' >&2
                    exit 1
                fi
            else
                printf 'set-wallpaper: awww-daemon not found\n' >&2
                exit 127
            fi
        fi

        awww img \
            --transition-type "${AWWW_TRANSITION:-grow}" \
            --transition-duration "${AWWW_DURATION:-0.6}" \
            --transition-fps "${AWWW_FPS:-60}" \
            -- "$abs_image"
    fi
fi

# 2. Ensure Matugen output directories exist, then regenerate theme files
mkdir -p \
    "$cfg_home/niri/local" \
    "$cfg_home/ags/styles" \
    "$cfg_home/kitty" \
    "$cfg_home/gtk-4.0"

matugen -c "$matugen_cfg" image "$abs_image" --mode "$mode" --source-color-index 0

# 3. Atomically update ~/.config/ndots/state.json (SPEC.md §2)
mkdir -p "$state_dir"
tmp_state=""
cleanup() {
    if [[ -n "$tmp_state" && -e "$tmp_state" ]]; then
        rm -f -- "$tmp_state"
    fi
}
trap cleanup EXIT

tmp_state="$(mktemp "$state_dir/.state.json.XXXXXX")"

default_state='{
  "schema_version": 1,
  "locale": "en",
  "style": "glass",
  "animation": "snappy",
  "wallpaper": "",
  "gamemode": false,
  "bar": {
    "position": "top",
    "visible": true,
    "autohide": false,
    "modules": {
      "start": ["workspaces", "active_window"],
      "center": ["clock", "mpris"],
      "end": ["hardware", "systray", "quicksettings_btn", "power_btn"]
    }
  },
  "custom_widgets": []
}'

if [[ -f "$state_file" ]]; then
    jq --arg wall "$abs_image" '.wallpaper = $wall' "$state_file" > "$tmp_state"
else
    jq -n --argjson base "$default_state" --arg wall "$abs_image" '$base | .wallpaper = $wall' > "$tmp_state"
fi

mv -f -- "$tmp_state" "$state_file"
tmp_state=""

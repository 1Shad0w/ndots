#!/usr/bin/env bash
# ndots — Arch Linux bootstrap script.
# Ensures build prerequisites and paru are installed, compiles the Rust installer,
# installs ~/.local/bin/ndots atomically, and launches `ndots install` (unless --build-only).
set -euo pipefail

build_only=0
forward_args=()

for arg in "$@"; do
    case "$arg" in
        --build-only)
            build_only=1
            ;;
        -h|--help)
            cat <<'EOF'
Usage: ./bootstrap.sh [--build-only] [ndots args...]

Options:
  --build-only  Build and install ~/.local/bin/ndots without running it.
  -h, --help    Show this help message.
EOF
            exit 0
            ;;
        *)
            forward_args+=("$arg")
            ;;
    esac
done

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

if ! command -v pacman >/dev/null 2>&1; then
    printf 'bootstrap: Arch Linux (pacman) is required\n' >&2
    exit 1
fi

missing_pkgs=()
command -v git >/dev/null 2>&1 || missing_pkgs+=(git)
command -v gcc >/dev/null 2>&1 || missing_pkgs+=(base-devel)
command -v cargo >/dev/null 2>&1 || missing_pkgs+=(rust)

if [[ ${#missing_pkgs[@]} -gt 0 ]]; then
    printf 'bootstrap: installing prerequisites: %s\n' "${missing_pkgs[*]}"
    sudo pacman -S --needed "${missing_pkgs[@]}"
fi

if ! command -v paru >/dev/null 2>&1; then
    printf 'bootstrap: paru not found; building paru-bin from AUR\n'
    tmpdir="$(mktemp -d)"
    trap 'rm -rf "$tmpdir"' EXIT
    git clone https://aur.archlinux.org/paru-bin.git "$tmpdir/paru-bin"
    (cd "$tmpdir/paru-bin" && makepkg -si --needed --noconfirm)
fi

printf 'bootstrap: building ndots installer (release)\n'
cargo build --release --manifest-path "$repo_root/installer/Cargo.toml"

bin_dir="$HOME/.local/bin"
mkdir -p "$bin_dir"
tmp_bin="$(mktemp "$bin_dir/.ndots.XXXXXX")"
trap 'rm -f "${tmp_bin:-}"' EXIT

install -Dm755 "$repo_root/installer/target/release/ndots" "$tmp_bin"
mv -f -- "$tmp_bin" "$bin_dir/ndots"
tmp_bin=""

printf 'bootstrap: installed %s/ndots\n' "$bin_dir"

if [[ "$build_only" -eq 1 ]]; then
    exit 0
fi

if [[ ${#forward_args[@]} -eq 0 ]]; then
    forward_args=(install)
fi

exec "$bin_dir/ndots" "${forward_args[@]}"

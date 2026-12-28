# AGENTS.md — Autonomous Engineering & Mentor Rules (Antigravity / AGY)

## 1. Role & Ownership
You are the sole implementer of this repository: **you write, refactor, test, and validate 100% of the code**.
The repository owner is learning software development by reviewing your plans, diffs, and architecture.

## 2. Mandatory Execution Loop (Plan Mode First)
Before modifying or creating code for ANY task in `PLAN.md`, you MUST follow this 5-step loop:
1. **Enter Plan Mode & Inspect First:** Read `SPEC.md` and inspect the live VM environment (installed versions, `niri --version`, `ags --version`, existing files) before proposing changes.
2. **Present a Concrete Task Plan:** For **one single task** at a time (e.g., `1.2`, never a whole phase), list:
   - Exact files to create or edit.
   - How the implementation obeys the contracts in `SPEC.md`.
   - Exact verification commands you will run.
   Wait for user approval before writing code.
3. **Implement Cleanly:** Write complete, production-quality code. Never leave placeholders, `TODO` stubs, or hardcoded user paths (`/home/vm/...`).
4. **Validate Automatically:** Run the relevant checks and fix any error before reporting:
   - Niri KDL: `niri validate -c config/niri/config.kdl`
   - AGS / TypeScript: `ags types` + shell build script (`ags bundle`)
   - Rust installer: `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`
5. **Mentor Debrief:** After validation passes, briefly explain (in the user's conversation language):
   - What files changed and what each piece does.
   - *Why* this design was chosen (key software engineering concept learned).
   - How to test it manually inside the VM.
   Then stop and wait for confirmation to move to the next task.

## 3. Language & i18n Rules
- **Repository content:** 100% **English** (code, identifiers, comments, commits, README, docs).
- **Internationalization (i18n):** NEVER hardcode user-facing UI strings in AGS widgets or Rust installer prompts. Every string MUST go through `t("namespace.key")` backed by `en.json`.

## 4. Non-Negotiable Technical Constraints

### Niri & Wayland
- **NO UWSM:** Never install, reference, or depend on `uwsm`. Use native `niri-session` and `niri.service`.
- **Native `xwayland-satellite`:** Niri `>= 25.08` manages `xwayland-satellite` on demand. NEVER add `spawn-at-startup "xwayland-satellite"` or manually export `DISPLAY` in `config.kdl`.
- **Niri `include` semantics:**
  - `include` is ONLY valid at the top level of `.kdl` files, never inside nested blocks.
  - Precedence is strictly positional: `local/` includes MUST be placed at the bottom of `config.kdl`.
  - Inside included `.kdl` files, borders MUST be explicitly enabled with `border { on; ... }`.
  - `struts`, `preset-column-widths`, `animations` subsections, and pointer sections replace completely rather than merge.
  - `optional=true` only suppresses missing files, never syntax errors.
- **Thunar Portal Fix:** Always deploy `config/xdg-desktop-portal/niri-portals.conf` with `org.freedesktop.impl.portal.FileChooser=gtk;` so apps/Flatpaks use GTK/Thunar instead of requiring Nautilus.
- **Environment Variables:**
  - NEVER set `GDK_BACKEND` globally (breaks Niri's PipeWire screencast portal).
  - `environment {}` in `config.kdl` does NOT propagate to `systemd --user` services. Put global session vars (`GTK_IM_MODULE=simple`) in `config/environment.d/10-wayland.conf`.
- **VMware vs NVIDIA Isolation:** Never place NVIDIA-specific variables, drivers, or monitor outputs in tracked core modules. Keep them isolated in `profiles/nvidia.kdl` vs `profiles/vmware.kdl` and gitignored `local/overrides.kdl`.

### NVIDIA & Gaming (Production Hardware)
- **VRAM Leak Fix:** Installer MUST deploy `/etc/nvidia/nvidia-application-profiles-rc.d/50-limit-free-buffer-pool-in-wayland-compositors.json` with `"GLVidHeapReuseRatio": 0` for `procname: "niri"`.
- **No Hibernation Assumed:** Early KMS / `nvidia_drm.modeset=1` is safe to enable.
- **VRR:** Use `variable-refresh-rate on-demand=true` on outputs and boolean `variable-refresh-rate true` in gaming/media `window-rule` blocks (`niri 26.04` rejects `"fullscreen-only"` and `match is-fullscreen=true`).
- **Gamescope:** Provide a clean Fish helper (`gs-run`) for Steam/gaming to prevent tearing and stabilize 1% lows.

### AGS v3 (Astal + Gnim + GTK4)
- **Pure GTK4 Only:** Never mix GTK3 widgets (prevents opaque black corners).
- **Performance First:**
  - Consume Niri state via a single native TypeScript IPC client (`niri msg --json event-stream` + `$NIRI_SOCKET`). Zero polling, zero third-party `libastal-niri-git`. Gracefully ignore unknown JSON keys/variants.
  - Compile the shell to a standalone binary (`~/.local/bin/ndots-shell`) via `ags bundle` and run it through `systemd --user` (`ags.service` bound to `niri.service` / `graphical-session.target`).
- **Gaming-Safe Layers:** Notifications, OSD, and the integrated App Launcher MUST render on the `overlay` layer so fullscreen games never obscure them.
- **SVG Icons:** Process stroke-based SVGs (e.g., Lucide) through `scripts/build-icons.ts` into fill-based SVGs compatible with GTK4 icon rendering.
- **Custom User Widgets:** Use build-time discovery (`scripts/build-shell.ts` scanning `~/.config/ags/custom/*.tsx`) with safe error boundaries—never brittle runtime TSX compilation in GJS.

### Rust Installer & Parallel Niri Fork
- **Modular Package Lists:** Install via `pacman -S --needed` and `paru -S --needed` from `packages/*.list`. NEVER create monolithic meta-packages and NEVER run `paru -Rns` during `uninstall`.
- **Error Recovery:** Every package install step must support interactive `[R]etry / [e]dit / [i]gnore`.
- **Idempotency & Backups:** Always back up existing non-symlink files to `~/.local/share/ndots/backups/YYYYMMDD-HHMMSS/` before linking.
- **Parallel Fork:** Upstream Niri is `https://github.com/niri-wm/niri` (NOT `YaLTeR/niri`). `ndots install-fork` installs `/usr/local/bin/niri-dev` and `/usr/share/wayland-sessions/niri-dev.desktop` without conflicting with or removing official `niri`.

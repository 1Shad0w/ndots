# PLAN.md — Incremental Implementation Roadmap

All tasks MUST follow the Plan-Mode-First Mentor Loop in `AGENTS.md` and strictly satisfy the contracts in `SPEC.md`.

## Phase 0: Repository Bootstrap & VM Readiness
- [x] **0.1** Create directory scaffold, `packages/{core,vmware,nvidia}.list`, and verify `.gitignore`.
- [x] **0.2** Create `config/environment.d/10-wayland.conf` (`GTK_IM_MODULE=simple`) and `config/xdg-desktop-portal/niri-portals.conf` (`FileChooser=gtk` for Thunar).
- [x] **0.3** Verify required Arch/AUR packages in VMware (`niri`, `xwayland-satellite`, `aylurs-gtk-shell-git`, explicit `libastal-*-git`, `gtk4-layer-shell`, `awww`, `matugen`, `kitty`, `fish`, `thunar`, `open-vm-tools`).

## Phase 1: Modular Niri Configuration & Presets
- [x] **1.1** Create `config/niri/config.kdl` root index with positional `include` layout per `SPEC.md §1`.
- [x] **1.2** Implement `modules/input.kdl`, `modules/layout.kdl` (rounded corners + explicit `border { on; }`), and `modules/binds.kdl` per `SPEC.md §5`.
- [x] **1.3** Implement `modules/window-rules.kdl` (boolean on-demand VRR for gaming/media, floating dialogs/Steam, privacy rules) and `modules/layer-rules.kdl` (blur hooks and `awww-daemon` backdrop).
- [x] **1.4** Implement style presets (`presets/styles/{glass,flat,floating}.kdl`), animation presets (`presets/animations/{snappy,smooth,minimal}.kdl`), and hardware profiles (`profiles/{vmware,nvidia,generic}.kdl`).
- [x] **1.5** Validate all combinations using `niri validate -c config/niri/config.kdl`.

## Phase 2: Dynamic Theming (`awww` + `matugen`) & Base Apps
- [x] **2.1** Configure `config/matugen/` templates generating Niri `local/theme.kdl`, AGS `_matugen.scss`, Kitty colors, and GTK4 CSS.
- [x] **2.2** Configure `config/kitty/`, `config/thunar/`, and `config/fish/` (prompt + `gs-run` Gamescope wrapper).
- [x] **2.3** Create wallpaper & theme switcher script updating `awww`, `matugen`, and `state.json`.

## Phase 3: AGS v3 Core Architecture (Astal + Gnim + GTK4)
- [x] **3.1** Scaffold `config/ags/` (`ags init`, `ags types`), i18n engine (`i18n/en.json` + `t()`), and `scripts/build-icons.ts` (stroke-to-fill SVG converter).
- [x] **3.2** Build `services/state.ts` (atomic read/write & reactive watch for `~/.config/ndots/state.json`) and `services/theme.ts` (live style/anim/bar/gamemode switcher per `SPEC.md §2`).
- [x] **3.3** Build `services/niri.ts` (native JSON IPC client consuming `niri msg --json event-stream` and dispatching actions via `$NIRI_SOCKET`).
- [x] **3.4** Implement `widgets/registry.ts` and `scripts/build-shell.ts` (build-time discovery for `~/.config/ags/custom/*.tsx` with error boundaries + `ags bundle` to `~/.local/bin/ndots-shell`).
- [ ] **3.5** Create `config/systemd/user/ags.service` bound to `niri.service` (no UWSM) and verify clean startup via `journalctl --user -u ags.service`.

## Phase 4: AGS v3 Modules (end-4 Feature Set)
- [ ] **4.1** **Bar** (`widgets/bar/`): dynamic `top`/`left`/`bottom` layout, hide & auto-hide edge sensor, Workspaces, Active Window, Clock, MPRIS, Systray, and custom widget slots.
- [ ] **4.2** **Integrated App Launcher** (`widgets/launcher/`): fuzzy search on `OVERLAY` layer.
- [ ] **4.3** **Notifications & OSD** (`widgets/notifications/`): Astal Notifd + Volume/Brightness/GamingMode OSD on `OVERLAY` layer.
- [ ] **4.4** **Quick Settings & Calendar** (`widgets/quicksettings/`, `widgets/calendar/`): WirePlumber, Network, Bluetooth, DND, Gaming Mode, live Style/Anim/Bar/Wallpaper switchers, notification history.
- [ ] **4.5** **Integrated Lock Screen, Hardware Monitor & Power Menu** (`widgets/lockscreen/`, `widgets/hardware/`, `widgets/powermenu/`): `gtk4-session-lock` PAM lock screen, CPU/RAM/GPU/VRAM monitor (NVIDIA-ready + DRM fallback), and session actions.

## Phase 5: Interactive Rust Installer (`ndots`)
- [ ] **5.1** Create `bootstrap.sh` and scaffold `installer/` Cargo project with `clap`, `serde`, interactive prompts, and `locales/en.json` i18n helper.
- [ ] **5.2** Implement `hardware.rs` (DRM driver detection `vmwgfx`/`nvidia`/`generic` + active kernel detection for `nvidia-open` vs `nvidia-open-dkms`).
- [ ] **5.3** Implement `prompts.rs` (onboarding menu per `SPEC.md §6` persisting to `~/.config/ndots/installer.json` and initializing `state.json`).
- [ ] **5.4** Implement `packages.rs` (modular `.list` installer via `pacman`/`paru --needed` with interactive `[R]etry / [e]dit / [i]gnore`).
- [ ] **5.5** Implement `deploy.rs` (timestamped backups, granular symlinks, `local/` setup, NVIDIA VRAM JSON deployment, `ags bundle`, `systemd --user` enablement).
- [ ] **5.6** Implement `install`, `update`, `uninstall`, `rebuild-shell`, and `doctor` subcommands + end-to-end test inside VMware.

## Phase 6: Custom Parallel Niri Fork (`install-fork`)
- [ ] **6.1** Create `pkgs/niri-custom/PKGBUILD` tracking user's `niri-wm/niri` fork (`custom` branch), compiling `--release` (preserving user `RUSTFLAGS`), installing `/usr/local/bin/niri-dev` and `niri-dev.desktop` without conflicting with official `niri`.
- [ ] **6.2** Wire `ndots install-fork` in the Rust installer and verify windowed test execution.

## Phase 7: Bare-Metal NVIDIA Migration & Public Release
- [ ] **7.1** Clone repo on bare-metal Arch Linux and run `./bootstrap.sh` (verify automatic `nvidia` profile + VRAM profile deployment).
- [ ] **7.2** Verify Niri VRAM usage (~100 MiB in `nvtop`), configure physical monitors + VRR in `local/overrides.kdl`, and test Steam (`xwayland-satellite`), Gamescope (`gs-run`), Gaming Mode, and PipeWire screen sharing.
- [ ] **7.3** Add Spanish (`es.json`) to validate full i18n coverage across AGS and `ndots`, and write public `README.md` with screenshots.

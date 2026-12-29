use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};

use crate::i18n;
use crate::prompts::InstallerConfig;

pub const NVIDIA_VRAM_PROFILE_PATH: &str = "/etc/nvidia/nvidia-application-profiles-rc.d/50-limit-free-buffer-pool-in-wayland-compositors.json";

pub const NVIDIA_VRAM_PROFILE_JSON: &str = r#"{
  "rules": [
    {
      "pattern": {
        "feature": "procname",
        "matches": "niri"
      },
      "profile": "Limit Free Buffer Pool On Wayland Compositors"
    }
  ],
  "profiles": [
    {
      "name": "Limit Free Buffer Pool On Wayland Compositors",
      "settings": [
        {
          "key": "GLVidHeapReuseRatio",
          "value": 0
        }
      ]
    }
  ]
}
"#;

// Howard Hinnant's civil-from-days algorithm for zero-dependency UTC YYYYMMDD-HHMMSS timestamps.
pub fn format_timestamp_utc(now: SystemTime) -> String {
    let secs = now
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let sod = secs % 86_400;
    let hour = sod / 3_600;
    let minute = (sod % 3_600) / 60;
    let second = sod % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { y + 1 } else { y };

    format!("{year:04}{month:02}{day:02}-{hour:02}{minute:02}{second:02}")
}

pub fn managed_link_specs(repo_root: &Path, cfg_home: &Path) -> Vec<(PathBuf, PathBuf)> {
    const REL_ENTRIES: &[&str] = &[
        "environment.d/10-wayland.conf",
        "xdg-desktop-portal/niri-portals.conf",
        "niri/config.kdl",
        "niri/modules",
        "niri/presets",
        "niri/profiles",
        "matugen/config.toml",
        "matugen/templates",
        "kitty/kitty.conf",
        "thunar/uca.xml",
        "fish/config.fish",
        "fish/functions/fish_prompt.fish",
        "fish/functions/gs-run.fish",
        "systemd/user/ags.service",
    ];

    REL_ENTRIES
        .iter()
        .map(|rel| (repo_root.join("config").join(rel), cfg_home.join(rel)))
        .collect()
}

fn replace_symlink_atomic(source: &Path, target: &Path) -> Result<()> {
    let parent = target
        .parent()
        .context("symlink target must have a parent directory")?;
    fs::create_dir_all(parent).with_context(|| format!("failed to create {}", parent.display()))?;

    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("link");
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_link = parent.join(format!(".{name}.{}.{nanos}.tmp", std::process::id()));

    symlink(source, &tmp_link).with_context(|| {
        format!(
            "failed to create temp symlink {} -> {}",
            tmp_link.display(),
            source.display()
        )
    })?;

    if let Err(err) = fs::rename(&tmp_link, target) {
        let _ = fs::remove_file(&tmp_link);
        return Err(err).with_context(|| {
            format!(
                "failed to replace symlink {} -> {}",
                target.display(),
                source.display()
            )
        });
    }
    Ok(())
}

pub fn link_with_backup(
    source: &Path,
    target: &Path,
    cfg_home: &Path,
    backup_root: &Path,
) -> Result<bool> {
    let mut backed_up = false;

    if let Ok(meta) = fs::symlink_metadata(target) {
        if meta.file_type().is_symlink() {
            if fs::read_link(target).ok().as_deref() == Some(source) {
                return Ok(false);
            }
        } else {
            let rel = target.strip_prefix(cfg_home).unwrap_or(target);
            let backup_dest = backup_root.join(rel);
            if let Some(backup_parent) = backup_dest.parent() {
                fs::create_dir_all(backup_parent)?;
            }
            fs::rename(target, &backup_dest).with_context(|| {
                format!(
                    "failed to back up {} to {}",
                    target.display(),
                    backup_dest.display()
                )
            })?;
            println!(
                "{}",
                i18n::t_args(
                    "deploy.backup_created",
                    &[("path", &backup_dest.display().to_string())]
                )
            );
            backed_up = true;
        }
    }

    replace_symlink_atomic(source, target)?;
    println!(
        "{}",
        i18n::t_args(
            "deploy.linked",
            &[
                ("target", &target.display().to_string()),
                ("source", &source.display().to_string()),
            ]
        )
    );
    Ok(backed_up)
}

pub fn render_overrides_kdl(keyboard_layout: &str) -> String {
    let layout = if keyboard_layout.trim().is_empty() {
        "us"
    } else {
        keyboard_layout.trim()
    };
    format!(
        "// ndots local user overrides (never committed to Git, SPEC.md §1).\n\
// Loaded last by config.kdl so everything here takes highest precedence.\n\n\
input {{\n    keyboard {{\n        xkb {{\n            layout \"{layout}\"\n        }}\n    }}\n}}\n\n\
// Example monitor output (run `niri msg outputs` to list names & modes):\n\
// output \"DP-1\" {{\n\
//     mode \"2560x1440@144.000\"\n\
//     variable-refresh-rate on-demand=true\n\
// }}\n"
    )
}

pub fn deploy_dotfiles(
    repo_root: &Path,
    cfg_home: &Path,
    backup_base: &Path,
    cfg: &InstallerConfig,
) -> Result<Option<PathBuf>> {
    let backup_root = backup_base.join(format_timestamp_utc(SystemTime::now()));
    let mut created_backup = false;

    for (source, target) in managed_link_specs(repo_root, cfg_home) {
        if !source.exists() {
            bail!("missing repo source file/dir: {}", source.display());
        }
        if link_with_backup(&source, &target, cfg_home, &backup_root)? {
            created_backup = true;
        }
    }

    // Ensure real writable runtime directories for Matugen & custom AGS widgets.
    let niri_local = cfg_home.join("niri/local");
    fs::create_dir_all(&niri_local)?;
    fs::create_dir_all(cfg_home.join("ags/styles"))?;
    fs::create_dir_all(cfg_home.join("ags/custom"))?;
    fs::create_dir_all(cfg_home.join("kitty"))?;
    fs::create_dir_all(cfg_home.join("gtk-4.0"))?;

    // Active relative preset symlinks inside ~/.config/niri/local/ (SPEC.md §1).
    let style_target = PathBuf::from(format!("../presets/styles/{}.kdl", cfg.style.as_str()));
    let anim_target = PathBuf::from(format!(
        "../presets/animations/{}.kdl",
        cfg.animation.as_str()
    ));
    let hw_target = PathBuf::from(format!("../profiles/{}.kdl", cfg.gpu_profile.as_str()));

    if link_with_backup(
        &style_target,
        &niri_local.join("style.kdl"),
        cfg_home,
        &backup_root,
    )? {
        created_backup = true;
    }
    if link_with_backup(
        &anim_target,
        &niri_local.join("animation.kdl"),
        cfg_home,
        &backup_root,
    )? {
        created_backup = true;
    }
    if link_with_backup(
        &hw_target,
        &niri_local.join("hardware.kdl"),
        cfg_home,
        &backup_root,
    )? {
        created_backup = true;
    }

    // Seed user-owned overrides.kdl only if absent (never overwrite).
    let overrides = niri_local.join("overrides.kdl");
    if overrides.exists() {
        println!(
            "{}",
            i18n::t_args(
                "deploy.overrides_kept",
                &[("path", &overrides.display().to_string())]
            )
        );
    } else {
        fs::write(&overrides, render_overrides_kdl(&cfg.keyboard_layout))
            .with_context(|| format!("failed to write {}", overrides.display()))?;
        println!(
            "{}",
            i18n::t_args(
                "deploy.overrides_created",
                &[("path", &overrides.display().to_string())]
            )
        );
    }

    Ok(created_backup.then_some(backup_root))
}

pub fn remove_managed_symlinks(repo_root: &Path, cfg_home: &Path) -> Result<usize> {
    let mut removed = 0;

    for (source, target) in managed_link_specs(repo_root, cfg_home) {
        if let Ok(meta) = fs::symlink_metadata(&target)
            && meta.file_type().is_symlink()
            && fs::read_link(&target).ok().as_deref() == Some(source.as_path())
        {
            fs::remove_file(&target)?;
            println!(
                "{}",
                i18n::t_args(
                    "deploy.symlink_removed",
                    &[("path", &target.display().to_string())]
                )
            );
            removed += 1;
        }
    }

    let niri_local = cfg_home.join("niri/local");
    for (name, prefix) in [
        ("style.kdl", "../presets/styles/"),
        ("animation.kdl", "../presets/animations/"),
        ("hardware.kdl", "../profiles/"),
    ] {
        let link = niri_local.join(name);
        if let Ok(meta) = fs::symlink_metadata(&link)
            && meta.file_type().is_symlink()
            && fs::read_link(&link)
                .ok()
                .and_then(|p| p.to_str().map(|s| s.starts_with(prefix)))
                .unwrap_or(false)
        {
            fs::remove_file(&link)?;
            println!(
                "{}",
                i18n::t_args(
                    "deploy.symlink_removed",
                    &[("path", &link.display().to_string())]
                )
            );
            removed += 1;
        }
    }

    Ok(removed)
}

pub fn latest_backup_dir(backup_base: &Path) -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = fs::read_dir(backup_base)
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    dirs.sort();
    dirs.pop()
}

fn restore_recursive(src: &Path, dst: &Path) -> Result<usize> {
    let mut restored = 0;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if from.is_dir() {
            fs::create_dir_all(&to)?;
            restored += restore_recursive(&from, &to)?;
        } else {
            if let Some(parent) = to.parent() {
                fs::create_dir_all(parent)?;
            }
            if to.exists()
                || fs::symlink_metadata(&to)
                    .map(|m| m.file_type().is_symlink())
                    .unwrap_or(false)
            {
                let _ = fs::remove_file(&to);
            }
            fs::copy(&from, &to)?;
            println!(
                "{}",
                i18n::t_args(
                    "deploy.backup_restored",
                    &[("path", &to.display().to_string())]
                )
            );
            restored += 1;
        }
    }
    Ok(restored)
}

pub fn restore_backup(backup_dir: &Path, cfg_home: &Path) -> Result<usize> {
    if !backup_dir.is_dir() {
        bail!("backup directory not found: {}", backup_dir.display());
    }
    restore_recursive(backup_dir, cfg_home)
}

pub fn deploy_nvidia_vram_profile() -> Result<()> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp =
        std::env::temp_dir().join(format!("ndots-nv-vram-{}-{nanos}.json", std::process::id()));
    fs::write(&tmp, NVIDIA_VRAM_PROFILE_JSON)
        .with_context(|| format!("failed to write temp NVIDIA profile {}", tmp.display()))?;

    let status = Command::new("sudo")
        .args(["install", "-Dm644"])
        .arg(&tmp)
        .arg(NVIDIA_VRAM_PROFILE_PATH)
        .status()
        .context("failed to run sudo install for NVIDIA VRAM profile")?;
    let _ = fs::remove_file(&tmp);

    if !status.success() {
        bail!("failed to deploy {NVIDIA_VRAM_PROFILE_PATH}");
    }
    println!(
        "{}",
        i18n::t_args(
            "deploy.nvidia_profile_written",
            &[("path", NVIDIA_VRAM_PROFILE_PATH)]
        )
    );
    Ok(())
}

pub fn rebuild_shell(repo_root: &Path, out_bin: &Path) -> Result<()> {
    let script = repo_root.join("scripts/build-shell.ts");
    let status = Command::new("node")
        .arg(&script)
        .arg("--out")
        .arg(out_bin)
        .status()
        .with_context(|| format!("failed to run {}", script.display()))?;
    if !status.success() {
        bail!("build-shell.ts failed with status {status}");
    }
    println!(
        "{}",
        i18n::t_args(
            "deploy.shell_rebuilt",
            &[("path", &out_bin.display().to_string())]
        )
    );
    Ok(())
}

pub fn enable_ags_service() -> Result<()> {
    let reload = Command::new("systemctl")
        .args(["--user", "daemon-reload"])
        .status();
    let enable = Command::new("systemctl")
        .args(["--user", "enable", "--now", "ags.service"])
        .status();
    if reload.is_ok_and(|s| s.success()) && enable.is_ok_and(|s| s.success()) {
        println!("{}", i18n::t("deploy.service_enabled"));
    } else {
        eprintln!("{}", i18n::t("deploy.service_warning"));
    }
    Ok(())
}

pub fn restart_ags_service() -> Result<()> {
    let reload = Command::new("systemctl")
        .args(["--user", "daemon-reload"])
        .status();
    let restart = Command::new("systemctl")
        .args(["--user", "try-restart", "ags.service"])
        .status();
    if reload.is_ok_and(|s| s.success()) && restart.is_ok_and(|s| s.success()) {
        println!("{}", i18n::t("deploy.service_restarted"));
    } else {
        eprintln!("{}", i18n::t("deploy.service_warning"));
    }
    Ok(())
}

pub fn disable_ags_service() {
    let _ = Command::new("systemctl")
        .args(["--user", "disable", "--now", "ags.service"])
        .status();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hardware::{GpuProfile, HardwareInfo, NvidiaDriverSelection};
    use crate::prompts::default_installer_config;

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock valid")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("ndots-deploy-{label}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn seed_mock_repo(root: &Path) {
        let cfg = root.join("config");
        for dir in [
            "environment.d",
            "xdg-desktop-portal",
            "niri/modules",
            "niri/presets/styles",
            "niri/presets/animations",
            "niri/profiles",
            "matugen/templates",
            "kitty",
            "thunar",
            "fish/functions",
            "systemd/user",
        ] {
            fs::create_dir_all(cfg.join(dir)).unwrap();
        }
        for file in [
            "environment.d/10-wayland.conf",
            "xdg-desktop-portal/niri-portals.conf",
            "niri/config.kdl",
            "niri/presets/styles/glass.kdl",
            "niri/presets/animations/snappy.kdl",
            "niri/profiles/vmware.kdl",
            "matugen/config.toml",
            "kitty/kitty.conf",
            "thunar/uca.xml",
            "fish/config.fish",
            "fish/functions/fish_prompt.fish",
            "fish/functions/gs-run.fish",
            "systemd/user/ags.service",
        ] {
            fs::write(cfg.join(file), format!("# {file}\n")).unwrap();
        }
    }

    #[test]
    fn formats_utc_timestamp_deterministically() {
        assert_eq!(format_timestamp_utc(UNIX_EPOCH), "19700101-000000");
    }

    #[test]
    fn deploys_backups_symlinks_local_and_preserves_overrides() {
        let root = temp_dir("full");
        let repo = root.join("repo");
        let cfg_home = root.join("cfg");
        let backups = root.join("backups");
        seed_mock_repo(&repo);

        // Existing non-symlink kitty.conf must be backed up before linking.
        fs::create_dir_all(cfg_home.join("kitty")).unwrap();
        fs::write(cfg_home.join("kitty/kitty.conf"), "old-kitty").unwrap();

        let hw = HardwareInfo {
            profile: GpuProfile::Vmware,
            drivers: vec!["vmwgfx".to_string()],
            kernel_release: "7.3.11-zen1-2-zen".to_string(),
            nvidia_driver: NvidiaDriverSelection {
                package: "nvidia-open-dkms",
                headers_package: Some("linux-zen-headers"),
            },
            nvidia_drm_modeset: false,
        };
        let mut cfg = default_installer_config(&hw, "en");
        cfg.keyboard_layout = "es".to_string();

        let backup_dir = deploy_dotfiles(&repo, &cfg_home, &backups, &cfg)
            .unwrap()
            .expect("backup dir created");
        assert_eq!(
            fs::read_to_string(backup_dir.join("kitty/kitty.conf")).unwrap(),
            "old-kitty"
        );
        assert_eq!(
            fs::read_link(cfg_home.join("niri/local/style.kdl")).unwrap(),
            PathBuf::from("../presets/styles/glass.kdl")
        );
        assert_eq!(
            fs::read_link(cfg_home.join("niri/local/hardware.kdl")).unwrap(),
            PathBuf::from("../profiles/vmware.kdl")
        );
        let overrides_path = cfg_home.join("niri/local/overrides.kdl");
        assert!(
            fs::read_to_string(&overrides_path)
                .unwrap()
                .contains("layout \"es\"")
        );

        // Customize overrides.kdl and ensure second deploy is idempotent & preserves it.
        fs::write(&overrides_path, "// user custom\n").unwrap();
        let second_backup = deploy_dotfiles(&repo, &cfg_home, &backups, &cfg).unwrap();
        assert!(second_backup.is_none());
        assert_eq!(
            fs::read_to_string(&overrides_path).unwrap(),
            "// user custom\n"
        );

        // Uninstall removes managed symlinks while keeping overrides.kdl intact.
        let removed = remove_managed_symlinks(&repo, &cfg_home).unwrap();
        assert_eq!(removed, 17);
        assert!(overrides_path.exists());

        // Restore latest backup recovers original kitty.conf.
        let latest = latest_backup_dir(&backups).unwrap();
        assert_eq!(restore_backup(&latest, &cfg_home).unwrap(), 1);
        assert_eq!(
            fs::read_to_string(cfg_home.join("kitty/kitty.conf")).unwrap(),
            "old-kitty"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn nvidia_vram_profile_json_matches_contract() {
        let parsed: serde_json::Value =
            serde_json::from_str(NVIDIA_VRAM_PROFILE_JSON).expect("valid JSON");
        assert_eq!(parsed["rules"][0]["pattern"]["matches"], "niri");
        assert_eq!(
            parsed["profiles"][0]["settings"][0]["key"],
            "GLVidHeapReuseRatio"
        );
        assert_eq!(parsed["profiles"][0]["settings"][0]["value"], 0);
    }
}

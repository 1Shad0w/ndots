use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};

use anyhow::{Context, Result};
use dialoguer::Input;

use crate::hardware::{GpuProfile, HardwareInfo};
use crate::i18n;
use crate::prompts::InstallerConfig;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecoveryAction {
    Retry,
    Edit,
    Ignore,
}

pub fn parse_recovery_choice(input: &str) -> Option<RecoveryAction> {
    match input.trim().to_lowercase().as_str() {
        "" | "r" | "retry" => Some(RecoveryAction::Retry),
        "e" | "edit" => Some(RecoveryAction::Edit),
        "i" | "ignore" => Some(RecoveryAction::Ignore),
        _ => None,
    }
}

pub fn dedupe_preserving_order(items: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        if seen.insert(trimmed.to_string()) {
            out.push(trimmed.to_string());
        }
    }
    out
}

pub fn parse_package_list(content: &str) -> Vec<String> {
    let raw = content.lines().filter_map(|line| {
        let without_comment = line.split('#').next().unwrap_or("");
        let pkg = without_comment.trim();
        if pkg.is_empty() {
            None
        } else {
            Some(pkg.to_string())
        }
    });
    dedupe_preserving_order(raw)
}

pub fn load_package_list(path: &Path) -> Result<Vec<String>> {
    let content = fs::read_to_string(path)
        .with_context(|| format!("failed to read package list {}", path.display()))?;
    Ok(parse_package_list(&content))
}

#[allow(dead_code)]
pub fn build_package_plan(
    repo_root: &Path,
    cfg: &InstallerConfig,
    hw: &HardwareInfo,
) -> Result<Vec<String>> {
    let mut all = load_package_list(&repo_root.join("packages/core.list"))?;

    match cfg.gpu_profile {
        GpuProfile::Vmware => {
            all.extend(load_package_list(&repo_root.join("packages/vmware.list"))?);
        }
        GpuProfile::Nvidia if cfg.apply_nvidia_tweaks => {
            all.extend(load_package_list(&repo_root.join("packages/nvidia.list"))?);
            if let Some(headers) = hw.nvidia_driver.headers_package {
                all.push(headers.to_string());
            }
            all.push(hw.nvidia_driver.package.to_string());
        }
        GpuProfile::Nvidia | GpuProfile::Generic => {}
    }

    if let Some(browser) = &cfg.browser {
        all.push(browser.clone());
    }
    if let Some(editor) = &cfg.editor {
        all.push(editor.clone());
    }

    Ok(dedupe_preserving_order(all))
}

pub fn split_repo_and_aur(
    packages: &[String],
    is_repo_pkg: impl Fn(&str) -> bool,
) -> (Vec<String>, Vec<String>) {
    let mut repo = Vec::new();
    let mut aur = Vec::new();
    for pkg in packages {
        if is_repo_pkg(pkg) {
            repo.push(pkg.clone());
        } else {
            aur.push(pkg.clone());
        }
    }
    (repo, aur)
}

fn is_official_repo_package(pkg: &str) -> bool {
    Command::new("pacman")
        .args(["-Si", pkg])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

fn run_install_command(cmd_name: &str, args_prefix: &[&str], packages: &[String]) -> Result<bool> {
    let status = Command::new(cmd_name)
        .args(args_prefix)
        .args(packages)
        .status()
        .with_context(|| format!("failed to launch {cmd_name}"))?;
    Ok(status.success())
}

fn install_batch_with_recovery(
    label: &str,
    cmd_name: &str,
    args_prefix: &[&str],
    initial_packages: &[String],
) -> Result<()> {
    let mut current = dedupe_preserving_order(initial_packages.iter().cloned());
    if current.is_empty() {
        println!(
            "{}",
            i18n::t_args("packages.none_to_install", &[("list", label)])
        );
        return Ok(());
    }

    loop {
        println!(
            "{}",
            i18n::t_args("packages.installing", &[("list", label)])
        );
        if run_install_command(cmd_name, args_prefix, &current)? {
            return Ok(());
        }

        let joined = current.join(" ");
        eprintln!(
            "{}",
            i18n::t_args("packages.failed", &[("packages", &joined)])
        );

        let action = loop {
            let answer: String = Input::new()
                .with_prompt(i18n::t("packages.recovery"))
                .allow_empty(true)
                .interact_text()?;
            if let Some(parsed) = parse_recovery_choice(&answer) {
                break parsed;
            }
            eprintln!("{}", i18n::t("packages.invalid_choice"));
        };

        match action {
            RecoveryAction::Retry => continue,
            RecoveryAction::Edit => {
                let edited: String = Input::new()
                    .with_prompt(i18n::t("packages.edit_prompt"))
                    .with_initial_text(joined)
                    .allow_empty(true)
                    .interact_text()?;
                current =
                    dedupe_preserving_order(edited.split_whitespace().map(ToString::to_string));
                if current.is_empty() {
                    println!(
                        "{}",
                        i18n::t_args("packages.none_to_install", &[("list", label)])
                    );
                    return Ok(());
                }
            }
            RecoveryAction::Ignore => {
                eprintln!("{}", i18n::t_args("packages.ignored", &[("list", label)]));
                return Ok(());
            }
        }
    }
}

#[allow(dead_code)]
pub fn install_packages(repo_root: &Path, cfg: &InstallerConfig, hw: &HardwareInfo) -> Result<()> {
    let plan = build_package_plan(repo_root, cfg, hw)?;
    let (repo_pkgs, aur_pkgs) = split_repo_and_aur(&plan, is_official_repo_package);

    install_batch_with_recovery(
        &i18n::t("packages.repo_step"),
        "sudo",
        &["pacman", "-S", "--needed"],
        &repo_pkgs,
    )?;

    install_batch_with_recovery(
        &i18n::t("packages.aur_step"),
        "paru",
        &["-S", "--needed"],
        &aur_pkgs,
    )?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hardware::NvidiaDriverSelection;
    use crate::prompts::default_installer_config;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_mock_repo() -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock valid")
            .as_nanos();
        let root = std::env::temp_dir().join(format!("ndots-pkgs-{nanos}"));
        let pkg_dir = root.join("packages");
        fs::create_dir_all(&pkg_dir).unwrap();
        fs::write(
            pkg_dir.join("core.list"),
            "niri\nkitty\n# comment\n\nkitty\n",
        )
        .unwrap();
        fs::write(pkg_dir.join("vmware.list"), "open-vm-tools\ngtkmm3\n").unwrap();
        fs::write(pkg_dir.join("nvidia.list"), "nvidia-utils\negl-wayland\n").unwrap();
        root
    }

    fn mock_hw(profile: GpuProfile) -> HardwareInfo {
        HardwareInfo {
            profile,
            drivers: vec![profile.as_str().to_string()],
            kernel_release: "7.3.11-zen1-2-zen".to_string(),
            nvidia_driver: NvidiaDriverSelection {
                package: "nvidia-open-dkms",
                headers_package: Some("linux-zen-headers"),
            },
            nvidia_drm_modeset: false,
        }
    }

    #[test]
    fn parses_and_deduplicates_package_lists() {
        let sample = r#"
# Top comment
niri
  kitty  # inline comment

fish
niri
   # indented comment
"#;
        assert_eq!(parse_package_list(sample), vec!["niri", "kitty", "fish"]);
    }

    #[test]
    fn builds_plan_for_vmware_nvidia_and_generic_profiles() {
        let root = make_mock_repo();

        let vm_hw = mock_hw(GpuProfile::Vmware);
        let vm_cfg = default_installer_config(&vm_hw, "en");
        let vm_plan = build_package_plan(&root, &vm_cfg, &vm_hw).unwrap();
        assert_eq!(
            vm_plan,
            vec![
                "niri",
                "kitty",
                "open-vm-tools",
                "gtkmm3",
                "firefox",
                "neovim"
            ]
        );

        let nv_hw = mock_hw(GpuProfile::Nvidia);
        let mut nv_cfg = default_installer_config(&nv_hw, "en");
        nv_cfg.browser = Some("kitty".to_string()); // tests deduplication
        nv_cfg.editor = None;
        let nv_plan = build_package_plan(&root, &nv_cfg, &nv_hw).unwrap();
        assert_eq!(
            nv_plan,
            vec![
                "niri",
                "kitty",
                "nvidia-utils",
                "egl-wayland",
                "linux-zen-headers",
                "nvidia-open-dkms"
            ]
        );

        nv_cfg.apply_nvidia_tweaks = false;
        let nv_declined = build_package_plan(&root, &nv_cfg, &nv_hw).unwrap();
        assert_eq!(nv_declined, vec!["niri", "kitty"]);

        let gen_hw = mock_hw(GpuProfile::Generic);
        let gen_cfg = default_installer_config(&gen_hw, "en");
        let gen_plan = build_package_plan(&root, &gen_cfg, &gen_hw).unwrap();
        assert_eq!(gen_plan, vec!["niri", "kitty", "firefox", "neovim"]);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn splits_repo_and_aur_packages_preserving_order() {
        let all = vec![
            "niri".to_string(),
            "aylurs-gtk-shell-git".to_string(),
            "kitty".to_string(),
            "libastal-4-git".to_string(),
        ];
        let (repo, aur) = split_repo_and_aur(&all, |pkg| !pkg.ends_with("-git"));
        assert_eq!(repo, vec!["niri", "kitty"]);
        assert_eq!(aur, vec!["aylurs-gtk-shell-git", "libastal-4-git"]);
    }

    #[test]
    fn parses_recovery_choices() {
        assert_eq!(parse_recovery_choice(""), Some(RecoveryAction::Retry));
        assert_eq!(parse_recovery_choice("R"), Some(RecoveryAction::Retry));
        assert_eq!(parse_recovery_choice("retry"), Some(RecoveryAction::Retry));
        assert_eq!(parse_recovery_choice("e"), Some(RecoveryAction::Edit));
        assert_eq!(parse_recovery_choice("Edit"), Some(RecoveryAction::Edit));
        assert_eq!(parse_recovery_choice("i"), Some(RecoveryAction::Ignore));
        assert_eq!(
            parse_recovery_choice("IGNORE"),
            Some(RecoveryAction::Ignore)
        );
        assert_eq!(parse_recovery_choice("x"), None);
    }
}

mod deploy;
mod doctor;
mod hardware;
mod i18n;
mod packages;
mod prompts;

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand};
use dialoguer::Confirm;

use crate::hardware::GpuProfile;
use crate::prompts::InstallerConfig;

#[derive(Debug, Parser)]
#[command(name = "ndots", version, about = "ndots dotfiles installer")]
struct Cli {
    /// UI locale (ISO 639-1, default: en)
    #[arg(long, global = true, default_value = "en")]
    lang: String,

    /// Path to the ndots repository root (also read from NDOTS_REPO)
    #[arg(long, global = true)]
    repo: Option<PathBuf>,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Full interactive onboarding and dotfiles deployment
    Install {
        /// Use detected hardware and safe defaults without prompting
        #[arg(long)]
        non_interactive: bool,
        /// Skip pacman/paru package installation
        #[arg(long)]
        skip_packages: bool,
        /// Preview actions without modifying files or running system commands
        #[arg(long)]
        dry_run: bool,
    },
    /// Re-sync packages, rebuild shell, and verify symlinks
    Update {
        /// Re-run interactive prompts instead of reusing installer.json
        #[arg(long)]
        reconfigure: bool,
        /// Skip pacman/paru package installation
        #[arg(long)]
        skip_packages: bool,
        /// Preview actions without modifying files or running system commands
        #[arg(long)]
        dry_run: bool,
    },
    /// Safely remove symlinks and disable ags.service without purging packages
    Uninstall {
        /// Preview actions without removing symlinks or disabling services
        #[arg(long)]
        dry_run: bool,
        /// Automatically restore the latest timestamped backup without prompting
        #[arg(long, conflicts_with = "no_restore")]
        restore_latest: bool,
        /// Do not restore any backup or prompt
        #[arg(long, conflicts_with = "restore_latest")]
        no_restore: bool,
    },
    /// Build and install parallel niri-dev from pkgs/niri-custom/PKGBUILD
    InstallFork,
    /// Regenerate custom widget manifest, build SVG icons, and bundle ndots-shell
    #[command(visible_alias = "rebuild")]
    RebuildShell {
        /// Preview action without rebuilding or restarting services
        #[arg(long)]
        dry_run: bool,
    },
    /// Validate Niri config, ags.service, portals, GPU profile, and NVIDIA setup
    Doctor,
}

struct AppPaths {
    cfg_home: PathBuf,
    backup_base: PathBuf,
    installer_json: PathBuf,
    state_json: PathBuf,
    shell_bin: PathBuf,
}

impl AppPaths {
    fn resolve() -> Result<Self> {
        let home = env::var_os("HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .context("HOME environment variable is not set")?;

        let cfg_home = env::var_os("XDG_CONFIG_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"));

        let data_home = env::var_os("XDG_DATA_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".local/share"));

        let ndots_cfg = cfg_home.join("ndots");
        Ok(Self {
            backup_base: data_home.join("ndots/backups"),
            installer_json: ndots_cfg.join("installer.json"),
            state_json: ndots_cfg.join("state.json"),
            shell_bin: home.join(".local/bin/ndots-shell"),
            cfg_home,
        })
    }
}

fn is_repo_root(dir: &Path) -> bool {
    dir.join("config/niri/config.kdl").is_file() && dir.join("packages/core.list").is_file()
}

fn search_ancestors(start: &Path) -> Option<PathBuf> {
    start
        .ancestors()
        .find(|dir| is_repo_root(dir))
        .map(Path::to_path_buf)
}

fn find_repo_root(cli_repo: Option<&Path>, saved_repo: Option<&str>) -> Result<PathBuf> {
    if let Some(explicit) = cli_repo {
        if is_repo_root(explicit) {
            return Ok(fs::canonicalize(explicit).unwrap_or_else(|_| explicit.to_path_buf()));
        }
        bail!(
            "{} ({})",
            i18n::t("errors.missing_repo"),
            explicit.display()
        );
    }

    if let Ok(cwd) = env::current_dir()
        && let Some(found) = search_ancestors(&cwd)
    {
        return Ok(fs::canonicalize(&found).unwrap_or(found));
    }

    if let Ok(exe) = env::current_exe()
        && let Some(found) = search_ancestors(&exe)
    {
        return Ok(fs::canonicalize(&found).unwrap_or(found));
    }

    if let Some(saved) = saved_repo {
        let saved_path = Path::new(saved);
        if is_repo_root(saved_path) {
            return Ok(fs::canonicalize(saved_path).unwrap_or_else(|_| saved_path.to_path_buf()));
        }
    }

    bail!("{}", i18n::t("errors.missing_repo"))
}

fn saved_repo_from_disk(installer_json: &Path) -> Option<String> {
    prompts::load_installer_config(installer_json)
        .ok()
        .and_then(|cfg| cfg.repo_root)
}

fn print_dry_run_plan(
    repo_root: &Path,
    paths: &AppPaths,
    cfg: &InstallerConfig,
    hw: &hardware::HardwareInfo,
    skip_packages: bool,
) -> Result<()> {
    println!("{}", i18n::t("cli.dry_run_banner"));
    println!(
        "{}",
        i18n::t_args(
            "cli.dry_run_profile",
            &[
                ("profile", cfg.gpu_profile.as_str()),
                ("kernel", &hw.kernel_release),
            ],
        )
    );

    if !skip_packages {
        let plan = packages::build_package_plan(repo_root, cfg, hw)?;
        let (repo_pkgs, aur_pkgs) =
            packages::split_repo_and_aur(&plan, packages::is_official_repo_package);
        println!(
            "{}",
            i18n::t_args(
                "cli.dry_run_packages",
                &[
                    ("repo", &repo_pkgs.len().to_string()),
                    ("aur", &aur_pkgs.len().to_string()),
                ],
            )
        );
    }

    let link_count = deploy::managed_link_specs(repo_root, &paths.cfg_home).len();
    println!(
        "{}",
        i18n::t_args("cli.dry_run_links", &[("count", &link_count.to_string())])
    );

    if cfg.gpu_profile == GpuProfile::Nvidia && cfg.apply_nvidia_tweaks {
        println!(
            "{}",
            i18n::t_args(
                "cli.dry_run_nvidia",
                &[("path", deploy::NVIDIA_VRAM_PROFILE_PATH)],
            )
        );
    }

    println!(
        "{}",
        i18n::t_args(
            "cli.dry_run_shell",
            &[("path", &paths.shell_bin.display().to_string())],
        )
    );
    Ok(())
}

fn cmd_install(
    cli: &Cli,
    paths: &AppPaths,
    non_interactive: bool,
    skip_packages: bool,
    dry_run: bool,
) -> Result<()> {
    let saved_repo = saved_repo_from_disk(&paths.installer_json);
    let repo_root = find_repo_root(cli.repo.as_deref(), saved_repo.as_deref())?;
    let hw = hardware::detect_system_hardware();

    let mut cfg = if non_interactive {
        prompts::default_installer_config(&hw, &cli.lang)
    } else {
        prompts::run_onboarding_prompts(&hw, &cli.lang)?
    };
    cfg.repo_root = Some(repo_root.display().to_string());

    if dry_run {
        return print_dry_run_plan(&repo_root, paths, &cfg, &hw, skip_packages);
    }

    let existing_state = prompts::load_state(&paths.state_json).ok();
    prompts::save_installer_config(&paths.installer_json, &cfg)?;
    let next_state = prompts::build_initial_state(&cfg, existing_state.as_ref());
    prompts::save_state(&paths.state_json, &next_state)?;

    if !skip_packages {
        packages::install_packages(&repo_root, &cfg, &hw)?;
    }

    deploy::deploy_dotfiles(&repo_root, &paths.cfg_home, &paths.backup_base, &cfg)?;

    if cfg.gpu_profile == GpuProfile::Nvidia && cfg.apply_nvidia_tweaks {
        deploy::deploy_nvidia_vram_profile()?;
        if !hw.nvidia_drm_modeset {
            eprintln!("{}", i18n::t("cli.nvidia_modeset_warning"));
        }
    }

    deploy::rebuild_shell(&repo_root, &paths.shell_bin)?;
    deploy::enable_ags_service()?;
    println!("{}", i18n::t("cli.install_complete"));
    Ok(())
}

fn cmd_update(
    cli: &Cli,
    paths: &AppPaths,
    reconfigure: bool,
    skip_packages: bool,
    dry_run: bool,
) -> Result<()> {
    let hw = hardware::detect_system_hardware();
    let loaded = prompts::load_installer_config(&paths.installer_json).ok();
    let saved_repo = loaded.as_ref().and_then(|c| c.repo_root.as_deref());
    let repo_root = find_repo_root(cli.repo.as_deref(), saved_repo)?;

    let mut cfg = if reconfigure {
        prompts::run_onboarding_prompts(&hw, &cli.lang)?
    } else if let Some(existing) = loaded {
        existing
    } else {
        eprintln!("{}", i18n::t("cli.config_missing_reconfigure"));
        prompts::run_onboarding_prompts(&hw, &cli.lang)?
    };
    cfg.repo_root = Some(repo_root.display().to_string());

    if dry_run {
        return print_dry_run_plan(&repo_root, paths, &cfg, &hw, skip_packages);
    }

    let existing_state = prompts::load_state(&paths.state_json).ok();
    prompts::save_installer_config(&paths.installer_json, &cfg)?;
    let next_state = prompts::build_initial_state(&cfg, existing_state.as_ref());
    prompts::save_state(&paths.state_json, &next_state)?;

    if !skip_packages {
        packages::install_packages(&repo_root, &cfg, &hw)?;
    }

    deploy::deploy_dotfiles(&repo_root, &paths.cfg_home, &paths.backup_base, &cfg)?;

    if cfg.gpu_profile == GpuProfile::Nvidia
        && cfg.apply_nvidia_tweaks
        && !Path::new(deploy::NVIDIA_VRAM_PROFILE_PATH).exists()
    {
        deploy::deploy_nvidia_vram_profile()?;
        if !hw.nvidia_drm_modeset {
            eprintln!("{}", i18n::t("cli.nvidia_modeset_warning"));
        }
    }

    deploy::rebuild_shell(&repo_root, &paths.shell_bin)?;
    deploy::restart_ags_service()?;
    println!("{}", i18n::t("cli.update_complete"));
    Ok(())
}

fn count_managed_symlinks(repo_root: &Path, cfg_home: &Path) -> usize {
    let mut count = 0;
    for (source, target) in deploy::managed_link_specs(repo_root, cfg_home) {
        if let Ok(meta) = fs::symlink_metadata(&target)
            && meta.file_type().is_symlink()
            && fs::read_link(&target).ok().as_deref() == Some(source.as_path())
        {
            count += 1;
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
            count += 1;
        }
    }
    count
}

fn cmd_uninstall(
    cli: &Cli,
    paths: &AppPaths,
    dry_run: bool,
    restore_latest: bool,
    no_restore: bool,
) -> Result<()> {
    let saved_repo = saved_repo_from_disk(&paths.installer_json);
    let repo_root = find_repo_root(cli.repo.as_deref(), saved_repo.as_deref())?;

    if dry_run {
        println!("{}", i18n::t("cli.dry_run_banner"));
        let count = count_managed_symlinks(&repo_root, &paths.cfg_home);
        println!(
            "{}",
            i18n::t_args("cli.dry_run_uninstall", &[("count", &count.to_string())])
        );
        if let Some(latest) = deploy::latest_backup_dir(&paths.backup_base) {
            println!(
                "{}",
                i18n::t_args(
                    "cli.dry_run_backup_available",
                    &[("path", &latest.display().to_string())],
                )
            );
        }
        return Ok(());
    }

    deploy::disable_ags_service();
    let removed = deploy::remove_managed_symlinks(&repo_root, &paths.cfg_home)?;

    if !no_restore {
        if let Some(latest) = deploy::latest_backup_dir(&paths.backup_base) {
            let should_restore = if restore_latest {
                true
            } else {
                Confirm::new()
                    .with_prompt(i18n::t_args(
                        "cli.uninstall_restore_prompt",
                        &[("path", &latest.display().to_string())],
                    ))
                    .default(true)
                    .interact()?
            };
            if should_restore {
                deploy::restore_backup(&latest, &paths.cfg_home)?;
            }
        } else {
            println!("{}", i18n::t("cli.uninstall_no_backup"));
        }
    }

    println!(
        "{}",
        i18n::t_args("cli.uninstall_complete", &[("count", &removed.to_string())])
    );
    Ok(())
}

fn cmd_rebuild_shell(cli: &Cli, paths: &AppPaths, dry_run: bool) -> Result<()> {
    let saved_repo = saved_repo_from_disk(&paths.installer_json);
    let repo_root = find_repo_root(cli.repo.as_deref(), saved_repo.as_deref())?;

    if dry_run {
        println!("{}", i18n::t("cli.dry_run_banner"));
        println!(
            "{}",
            i18n::t_args(
                "cli.dry_run_shell",
                &[("path", &paths.shell_bin.display().to_string())],
            )
        );
        return Ok(());
    }

    deploy::rebuild_shell(&repo_root, &paths.shell_bin)?;
    deploy::restart_ags_service()?;
    Ok(())
}

fn cmd_doctor(cli: &Cli, paths: &AppPaths) -> Result<()> {
    let saved_repo = saved_repo_from_disk(&paths.installer_json);
    let repo_root = find_repo_root(cli.repo.as_deref(), saved_repo.as_deref())?;
    let hw = hardware::detect_system_hardware();
    let report = doctor::run_doctor(&repo_root, &paths.cfg_home, &paths.shell_bin, &hw);
    report.print();
    if report.has_failures() {
        bail!("{}", i18n::t("doctor.failed_summary"));
    }
    Ok(())
}

fn main() -> Result<()> {
    let mut cli = Cli::parse();
    if cli.repo.is_none() {
        cli.repo = env::var_os("NDOTS_REPO")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
    }
    i18n::set_locale(&cli.lang);
    let paths = AppPaths::resolve()?;

    match cli.command {
        Commands::Install {
            non_interactive,
            skip_packages,
            dry_run,
        } => cmd_install(&cli, &paths, non_interactive, skip_packages, dry_run),
        Commands::Update {
            reconfigure,
            skip_packages,
            dry_run,
        } => cmd_update(&cli, &paths, reconfigure, skip_packages, dry_run),
        Commands::Uninstall {
            dry_run,
            restore_latest,
            no_restore,
        } => cmd_uninstall(&cli, &paths, dry_run, restore_latest, no_restore),
        Commands::InstallFork => {
            println!("{}", i18n::t("cli.install_fork_pending"));
            Ok(())
        }
        Commands::RebuildShell { dry_run } => cmd_rebuild_shell(&cli, &paths, dry_run),
        Commands::Doctor => cmd_doctor(&cli, &paths),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn cli_parses_all_six_subcommands_and_rebuild_alias() {
        let install =
            Cli::try_parse_from(["ndots", "install", "--non-interactive", "--dry-run"]).unwrap();
        assert!(matches!(
            install.command,
            Commands::Install {
                non_interactive: true,
                skip_packages: false,
                dry_run: true
            }
        ));

        let update = Cli::try_parse_from(["ndots", "update", "--reconfigure"]).unwrap();
        assert!(matches!(
            update.command,
            Commands::Update {
                reconfigure: true,
                skip_packages: false,
                dry_run: false
            }
        ));

        let rebuild_alias = Cli::try_parse_from(["ndots", "rebuild"]).unwrap();
        assert!(matches!(
            rebuild_alias.command,
            Commands::RebuildShell { dry_run: false }
        ));

        let rebuild_full = Cli::try_parse_from(["ndots", "rebuild-shell", "--dry-run"]).unwrap();
        assert!(matches!(
            rebuild_full.command,
            Commands::RebuildShell { dry_run: true }
        ));

        let uninstall = Cli::try_parse_from(["ndots", "uninstall", "--no-restore"]).unwrap();
        assert!(matches!(
            uninstall.command,
            Commands::Uninstall {
                dry_run: false,
                restore_latest: false,
                no_restore: true
            }
        ));

        let doctor = Cli::try_parse_from(["ndots", "doctor"]).unwrap();
        assert!(matches!(doctor.command, Commands::Doctor));

        let fork = Cli::try_parse_from(["ndots", "install-fork"]).unwrap();
        assert!(matches!(fork.command, Commands::InstallFork));
    }

    #[test]
    fn find_repo_root_accepts_explicit_and_saved_paths() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock valid")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("ndots-repo-find-{nanos}"));
        fs::create_dir_all(dir.join("config/niri")).unwrap();
        fs::create_dir_all(dir.join("packages")).unwrap();
        fs::write(dir.join("config/niri/config.kdl"), "// root\n").unwrap();
        fs::write(dir.join("packages/core.list"), "niri\n").unwrap();

        let explicit = find_repo_root(Some(&dir), None).unwrap();
        assert_eq!(explicit, fs::canonicalize(&dir).unwrap());

        let saved = find_repo_root(None, dir.to_str()).unwrap();
        assert!(is_repo_root(&saved));

        let _ = fs::remove_dir_all(&dir);
    }
}

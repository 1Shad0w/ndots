mod deploy;
mod hardware;
mod i18n;
mod packages;
mod prompts;

use anyhow::Result;
use clap::{Parser, Subcommand};

#[derive(Debug, Parser)]
#[command(name = "ndots", version, about = "ndots dotfiles installer")]
struct Cli {
    /// UI locale (ISO 639-1, default: en)
    #[arg(long, global = true, default_value = "en")]
    lang: String,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Full interactive onboarding and dotfiles deployment
    Install,
    /// Re-sync packages, rebuild shell, and verify symlinks
    Update {
        /// Re-run interactive prompts instead of reusing installer.json
        #[arg(long)]
        reconfigure: bool,
    },
    /// Safely remove symlinks and disable ags.service without purging packages
    Uninstall,
    /// Build and install parallel niri-dev from pkgs/niri-custom/PKGBUILD
    InstallFork,
    /// Regenerate custom widget manifest, build SVG icons, and bundle ndots-shell
    RebuildShell,
    /// Validate Niri config, ags.service, portals, GPU profile, and NVIDIA setup
    Doctor,
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    i18n::set_locale(&cli.lang);

    let command_name = match cli.command {
        Commands::Install => "install",
        Commands::Update { reconfigure: _ } => "update",
        Commands::Uninstall => "uninstall",
        Commands::InstallFork => "install-fork",
        Commands::RebuildShell => "rebuild-shell",
        Commands::Doctor => "doctor",
    };

    println!(
        "{}",
        i18n::t_args("cli.pending_subcommand", &[("command", command_name)])
    );
    Ok(())
}

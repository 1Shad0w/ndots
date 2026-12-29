use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result};
use dialoguer::{Confirm, Input, Select};
use serde::{Deserialize, Serialize};

use crate::hardware::{GpuProfile, HardwareInfo};
use crate::i18n;

pub const SCHEMA_VERSION: u32 = 1;

const BROWSER_CHOICES: &[&str] = &["zen-browser-bin", "firefox", "brave-bin", "chromium"];
const EDITOR_CHOICES: &[&str] = &["neovim", "visual-studio-code-bin", "zed"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StylePreset {
    Glass,
    Flat,
    Floating,
}

impl StylePreset {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Glass => "glass",
            Self::Flat => "flat",
            Self::Floating => "floating",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AnimationPreset {
    Snappy,
    Smooth,
    Minimal,
}

impl AnimationPreset {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Snappy => "snappy",
            Self::Smooth => "smooth",
            Self::Minimal => "minimal",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BarPosition {
    Top,
    Left,
    Bottom,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstallerConfig {
    pub schema_version: u32,
    pub locale: String,
    pub gpu_profile: GpuProfile,
    pub browser: Option<String>,
    pub editor: Option<String>,
    pub style: StylePreset,
    pub animation: AnimationPreset,
    pub bar_position: BarPosition,
    pub keyboard_layout: String,
    pub apply_nvidia_tweaks: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BarModulesState {
    pub start: Vec<String>,
    pub center: Vec<String>,
    pub end: Vec<String>,
}

impl Default for BarModulesState {
    fn default() -> Self {
        Self {
            start: vec!["workspaces".to_string(), "active_window".to_string()],
            center: vec!["clock".to_string(), "mpris".to_string()],
            end: vec![
                "hardware".to_string(),
                "systray".to_string(),
                "quicksettings_btn".to_string(),
                "power_btn".to_string(),
            ],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BarState {
    pub position: BarPosition,
    pub visible: bool,
    pub autohide: bool,
    pub modules: BarModulesState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NdotsState {
    pub schema_version: u32,
    pub locale: String,
    pub style: StylePreset,
    pub animation: AnimationPreset,
    pub wallpaper: String,
    pub gamemode: bool,
    pub bar: BarState,
    pub custom_widgets: Vec<String>,
}

#[allow(dead_code)]
pub fn default_installer_config(hw: &HardwareInfo, locale: &str) -> InstallerConfig {
    InstallerConfig {
        schema_version: SCHEMA_VERSION,
        locale: locale.trim().to_lowercase(),
        gpu_profile: hw.profile,
        browser: Some("firefox".to_string()),
        editor: Some("neovim".to_string()),
        style: StylePreset::Glass,
        animation: AnimationPreset::Snappy,
        bar_position: BarPosition::Top,
        keyboard_layout: "us".to_string(),
        apply_nvidia_tweaks: hw.profile == GpuProfile::Nvidia,
    }
}

#[allow(dead_code)]
pub fn build_initial_state(cfg: &InstallerConfig, existing: Option<&NdotsState>) -> NdotsState {
    if let Some(prev) = existing {
        return NdotsState {
            schema_version: SCHEMA_VERSION,
            locale: cfg.locale.clone(),
            style: cfg.style,
            animation: cfg.animation,
            wallpaper: prev.wallpaper.clone(),
            gamemode: prev.gamemode,
            bar: BarState {
                position: cfg.bar_position,
                visible: prev.bar.visible,
                autohide: prev.bar.autohide,
                modules: prev.bar.modules.clone(),
            },
            custom_widgets: prev.custom_widgets.clone(),
        };
    }

    NdotsState {
        schema_version: SCHEMA_VERSION,
        locale: cfg.locale.clone(),
        style: cfg.style,
        animation: cfg.animation,
        wallpaper: String::new(),
        gamemode: false,
        bar: BarState {
            position: cfg.bar_position,
            visible: true,
            autohide: false,
            modules: BarModulesState::default(),
        },
        custom_widgets: Vec::new(),
    }
}

pub fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    let parent = path
        .parent()
        .context("target JSON path must have a parent directory")?;
    fs::create_dir_all(parent)
        .with_context(|| format!("failed to create directory {}", parent.display()))?;

    let mut payload = serde_json::to_string_pretty(value).context("failed to serialize JSON")?;
    payload.push('\n');

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("config.json");
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = parent.join(format!(".{file_name}.{}.{nanos}.tmp", std::process::id()));

    let write_res = (|| -> Result<()> {
        let mut file = File::create(&tmp_path)
            .with_context(|| format!("failed to create temp file {}", tmp_path.display()))?;
        file.write_all(payload.as_bytes())
            .with_context(|| format!("failed to write temp file {}", tmp_path.display()))?;
        file.sync_all()
            .with_context(|| format!("failed to sync temp file {}", tmp_path.display()))?;
        drop(file);
        fs::rename(&tmp_path, path)
            .with_context(|| format!("failed to replace {}", path.display()))?;
        Ok(())
    })();

    if write_res.is_err() && tmp_path.exists() {
        let _ = fs::remove_file(&tmp_path);
    }

    write_res
}

#[allow(dead_code)]
pub fn save_installer_config(path: &Path, cfg: &InstallerConfig) -> Result<()> {
    write_json_atomic(path, cfg)
}

#[allow(dead_code)]
pub fn load_installer_config(path: &Path) -> Result<InstallerConfig> {
    let text =
        fs::read_to_string(path).with_context(|| format!("failed to read {}", path.display()))?;
    serde_json::from_str(&text).with_context(|| format!("invalid JSON in {}", path.display()))
}

#[allow(dead_code)]
pub fn save_state(path: &Path, state: &NdotsState) -> Result<()> {
    write_json_atomic(path, state)
}

#[allow(dead_code)]
pub fn load_state(path: &Path) -> Result<NdotsState> {
    let text =
        fs::read_to_string(path).with_context(|| format!("failed to read {}", path.display()))?;
    serde_json::from_str(&text).with_context(|| format!("invalid JSON in {}", path.display()))
}

#[allow(dead_code)]
pub fn run_onboarding_prompts(hw: &HardwareInfo, locale: &str) -> Result<InstallerConfig> {
    let none_label = i18n::t("prompts.choice_none");
    let custom_label = i18n::t("prompts.choice_custom");

    let gpu_options = [GpuProfile::Vmware, GpuProfile::Nvidia, GpuProfile::Generic];
    let gpu_labels: Vec<&str> = gpu_options.iter().map(|p| p.as_str()).collect();
    let gpu_default = gpu_options
        .iter()
        .position(|p| *p == hw.profile)
        .unwrap_or(2);
    let gpu_idx = Select::new()
        .with_prompt(i18n::t("prompts.gpu_profile"))
        .items(&gpu_labels)
        .default(gpu_default)
        .interact()?;
    let gpu_profile = gpu_options[gpu_idx];

    let mut browser_items: Vec<String> = BROWSER_CHOICES.iter().map(|s| (*s).to_string()).collect();
    browser_items.push(none_label.clone());
    let browser_idx = Select::new()
        .with_prompt(i18n::t("prompts.browser"))
        .items(&browser_items)
        .default(1)
        .interact()?;
    let browser = if browser_idx < BROWSER_CHOICES.len() {
        Some(BROWSER_CHOICES[browser_idx].to_string())
    } else {
        None
    };

    let mut editor_items: Vec<String> = EDITOR_CHOICES.iter().map(|s| (*s).to_string()).collect();
    editor_items.push(custom_label);
    editor_items.push(none_label);
    let editor_idx = Select::new()
        .with_prompt(i18n::t("prompts.editor"))
        .items(&editor_items)
        .default(0)
        .interact()?;
    let editor = if editor_idx < EDITOR_CHOICES.len() {
        Some(EDITOR_CHOICES[editor_idx].to_string())
    } else if editor_idx == EDITOR_CHOICES.len() {
        let pkg: String = Input::new()
            .with_prompt(i18n::t("prompts.editor_custom"))
            .interact_text()?;
        let trimmed = pkg.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    } else {
        None
    };

    let style_options = [StylePreset::Glass, StylePreset::Flat, StylePreset::Floating];
    let style_labels: Vec<&str> = style_options.iter().map(|s| s.as_str()).collect();
    let style_idx = Select::new()
        .with_prompt(i18n::t("prompts.style"))
        .items(&style_labels)
        .default(0)
        .interact()?;
    let style = style_options[style_idx];

    let anim_options = [
        AnimationPreset::Snappy,
        AnimationPreset::Smooth,
        AnimationPreset::Minimal,
    ];
    let anim_labels: Vec<&str> = anim_options.iter().map(|a| a.as_str()).collect();
    let anim_idx = Select::new()
        .with_prompt(i18n::t("prompts.animation"))
        .items(&anim_labels)
        .default(0)
        .interact()?;
    let animation = anim_options[anim_idx];

    let pos_options = [BarPosition::Top, BarPosition::Left, BarPosition::Bottom];
    let pos_labels = ["top", "left", "bottom"];
    let pos_idx = Select::new()
        .with_prompt(i18n::t("prompts.bar_position"))
        .items(&pos_labels)
        .default(0)
        .interact()?;
    let bar_position = pos_options[pos_idx];

    let keyboard_layout: String = Input::new()
        .with_prompt(i18n::t("prompts.keyboard_layout"))
        .default("us".to_string())
        .interact_text()?;

    let apply_nvidia_tweaks = if gpu_profile == GpuProfile::Nvidia {
        Confirm::new()
            .with_prompt(i18n::t("prompts.nvidia_confirm"))
            .default(true)
            .interact()?
    } else {
        false
    };

    Ok(InstallerConfig {
        schema_version: SCHEMA_VERSION,
        locale: locale.trim().to_lowercase(),
        gpu_profile,
        browser,
        editor,
        style,
        animation,
        bar_position,
        keyboard_layout: keyboard_layout.trim().to_string(),
        apply_nvidia_tweaks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hardware::NvidiaDriverSelection;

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

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock valid")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("ndots-prompts-{label}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn default_config_reflects_hardware_and_safe_defaults() {
        let vm = default_installer_config(&mock_hw(GpuProfile::Vmware), "en");
        assert_eq!(vm.gpu_profile, GpuProfile::Vmware);
        assert_eq!(vm.browser.as_deref(), Some("firefox"));
        assert_eq!(vm.editor.as_deref(), Some("neovim"));
        assert!(!vm.apply_nvidia_tweaks);

        let nv = default_installer_config(&mock_hw(GpuProfile::Nvidia), "en");
        assert!(nv.apply_nvidia_tweaks);
    }

    #[test]
    fn build_initial_state_matches_spec_and_preserves_runtime_fields() {
        let mut cfg = default_installer_config(&mock_hw(GpuProfile::Vmware), "en");
        let fresh = build_initial_state(&cfg, None);
        assert_eq!(fresh.schema_version, 1);
        assert_eq!(fresh.style, StylePreset::Glass);
        assert_eq!(fresh.animation, AnimationPreset::Snappy);
        assert_eq!(fresh.bar.position, BarPosition::Top);
        assert!(fresh.bar.visible);
        assert!(!fresh.bar.autohide);
        assert_eq!(fresh.bar.modules.start, vec!["workspaces", "active_window"]);

        let existing = NdotsState {
            wallpaper: "/wallpapers/forest.png".to_string(),
            gamemode: true,
            bar: BarState {
                position: BarPosition::Top,
                visible: false,
                autohide: true,
                modules: BarModulesState {
                    start: vec!["workspaces".to_string()],
                    center: vec!["clock".to_string()],
                    end: vec!["power_btn".to_string()],
                },
            },
            custom_widgets: vec!["weather".to_string()],
            ..fresh
        };

        cfg.locale = "es".to_string();
        cfg.style = StylePreset::Floating;
        cfg.animation = AnimationPreset::Smooth;
        cfg.bar_position = BarPosition::Left;

        let updated = build_initial_state(&cfg, Some(&existing));
        assert_eq!(updated.locale, "es");
        assert_eq!(updated.style, StylePreset::Floating);
        assert_eq!(updated.animation, AnimationPreset::Smooth);
        assert_eq!(updated.bar.position, BarPosition::Left);
        assert_eq!(updated.wallpaper, "/wallpapers/forest.png");
        assert!(updated.gamemode);
        assert!(!updated.bar.visible);
        assert!(updated.bar.autohide);
        assert_eq!(updated.bar.modules.start, vec!["workspaces"]);
        assert_eq!(updated.custom_widgets, vec!["weather"]);
    }

    #[test]
    fn round_trips_atomic_installer_and_state_json_without_leftovers() {
        let dir = temp_dir("atomic");
        let cfg_path = dir.join("installer.json");
        let state_path = dir.join("state.json");

        let cfg = default_installer_config(&mock_hw(GpuProfile::Vmware), "en");
        let state = build_initial_state(&cfg, None);

        save_installer_config(&cfg_path, &cfg).unwrap();
        save_state(&state_path, &state).unwrap();

        assert_eq!(load_installer_config(&cfg_path).unwrap(), cfg);
        assert_eq!(load_state(&state_path).unwrap(), state);

        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}

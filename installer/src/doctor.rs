use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::Value;

use crate::deploy;
use crate::hardware::{GpuProfile, HardwareInfo};
use crate::i18n;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckStatus {
    Ok,
    Warn,
    Fail,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckResult {
    pub status: CheckStatus,
    pub message: String,
}

#[derive(Debug, Default)]
pub struct DoctorReport {
    pub checks: Vec<CheckResult>,
}

impl DoctorReport {
    pub fn push(&mut self, status: CheckStatus, message: String) {
        self.checks.push(CheckResult { status, message });
    }

    pub fn has_failures(&self) -> bool {
        self.checks.iter().any(|c| c.status == CheckStatus::Fail)
    }

    pub fn print(&self) {
        println!("{}", i18n::t("doctor.header"));
        for check in &self.checks {
            let key = match check.status {
                CheckStatus::Ok => "doctor.ok",
                CheckStatus::Warn => "doctor.warn",
                CheckStatus::Fail => "doctor.fail",
            };
            println!("{}", i18n::t_args(key, &[("check", &check.message)]));
        }
    }
}

pub fn check_portal_config(cfg_home: &Path) -> CheckResult {
    let portal_path = cfg_home.join("xdg-desktop-portal/niri-portals.conf");
    let path_str = portal_path.display().to_string();
    let Ok(content) = fs::read_to_string(&portal_path) else {
        return CheckResult {
            status: CheckStatus::Warn,
            message: i18n::t_args("doctor.portal_missing", &[("path", &path_str)]),
        };
    };

    let has_gtk_chooser = content.lines().any(|line| {
        let trimmed = line.trim();
        !trimmed.starts_with('#') && trimmed == "org.freedesktop.impl.portal.FileChooser=gtk;"
    });

    if has_gtk_chooser {
        CheckResult {
            status: CheckStatus::Ok,
            message: i18n::t_args("doctor.portal_ok", &[("path", &path_str)]),
        }
    } else {
        CheckResult {
            status: CheckStatus::Fail,
            message: i18n::t_args("doctor.portal_invalid", &[("path", &path_str)]),
        }
    }
}

pub fn check_wayland_env(cfg_home: &Path) -> CheckResult {
    let env_path = cfg_home.join("environment.d/10-wayland.conf");
    let path_str = env_path.display().to_string();
    let Ok(content) = fs::read_to_string(&env_path) else {
        return CheckResult {
            status: CheckStatus::Warn,
            message: i18n::t_args("doctor.env_missing", &[("path", &path_str)]),
        };
    };

    let sets_gdk_backend = content.lines().any(|line| {
        let trimmed = line.trim();
        !trimmed.starts_with('#') && trimmed.starts_with("GDK_BACKEND=")
    });

    if sets_gdk_backend {
        CheckResult {
            status: CheckStatus::Fail,
            message: i18n::t_args("doctor.env_gdk_backend", &[("path", &path_str)]),
        }
    } else {
        CheckResult {
            status: CheckStatus::Ok,
            message: i18n::t_args("doctor.env_ok", &[("path", &path_str)]),
        }
    }
}

pub fn check_hardware_symlink(cfg_home: &Path, expected: GpuProfile) -> CheckResult {
    let link = cfg_home.join("niri/local/hardware.kdl");
    let expected_suffix = format!("profiles/{}.kdl", expected.as_str());
    let matches = fs::read_link(&link)
        .ok()
        .and_then(|target| target.to_str().map(|s| s.ends_with(&expected_suffix)))
        .unwrap_or(false);

    if matches {
        CheckResult {
            status: CheckStatus::Ok,
            message: i18n::t_args("doctor.hw_link_ok", &[("profile", expected.as_str())]),
        }
    } else {
        CheckResult {
            status: CheckStatus::Warn,
            message: i18n::t_args("doctor.hw_link_warn", &[("profile", expected.as_str())]),
        }
    }
}

pub fn check_nvidia_vram_json(path: &Path) -> CheckResult {
    let path_str = path.display().to_string();
    let Ok(content) = fs::read_to_string(path) else {
        return CheckResult {
            status: CheckStatus::Fail,
            message: i18n::t_args("doctor.nvidia_vram_missing", &[("path", &path_str)]),
        };
    };

    let Ok(parsed) = serde_json::from_str::<Value>(&content) else {
        return CheckResult {
            status: CheckStatus::Fail,
            message: i18n::t_args("doctor.nvidia_vram_invalid", &[("path", &path_str)]),
        };
    };

    let matches_niri = parsed["rules"]
        .as_array()
        .is_some_and(|rules| rules.iter().any(|r| r["pattern"]["matches"] == "niri"));

    let disables_heap_reuse = parsed["profiles"].as_array().is_some_and(|profiles| {
        profiles.iter().any(|p| {
            p["settings"].as_array().is_some_and(|settings| {
                settings
                    .iter()
                    .any(|s| s["key"] == "GLVidHeapReuseRatio" && s["value"].as_i64() == Some(0))
            })
        })
    });

    if matches_niri && disables_heap_reuse {
        CheckResult {
            status: CheckStatus::Ok,
            message: i18n::t_args("doctor.nvidia_vram_ok", &[("path", &path_str)]),
        }
    } else {
        CheckResult {
            status: CheckStatus::Fail,
            message: i18n::t_args("doctor.nvidia_vram_invalid", &[("path", &path_str)]),
        }
    }
}

fn check_command_ok(cmd: &str, args: &[&str]) -> bool {
    Command::new(cmd)
        .args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn check_niri_config(repo_root: &Path, cfg_home: &Path) -> CheckResult {
    let deployed = cfg_home.join("niri/config.kdl");
    let repo_cfg = repo_root.join("config/niri/config.kdl");

    let (target, is_deployed) = if deployed.exists() {
        (deployed, true)
    } else {
        (repo_cfg, false)
    };
    let path_str = target.display().to_string();

    let status = Command::new("niri")
        .args(["validate", "-c"])
        .arg(&target)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();

    match status {
        Err(_) => CheckResult {
            status: CheckStatus::Fail,
            message: i18n::t("doctor.niri_missing_bin"),
        },
        Ok(s) if s.success() && is_deployed => CheckResult {
            status: CheckStatus::Ok,
            message: i18n::t_args("doctor.niri_deployed_ok", &[("path", &path_str)]),
        },
        Ok(s) if s.success() => CheckResult {
            status: CheckStatus::Warn,
            message: i18n::t_args("doctor.niri_repo_only", &[("path", &path_str)]),
        },
        Ok(_) => CheckResult {
            status: CheckStatus::Fail,
            message: i18n::t_args("doctor.niri_deployed_fail", &[("path", &path_str)]),
        },
    }
}

fn check_shell_binary(shell_bin: &Path) -> CheckResult {
    let path_str = shell_bin.display().to_string();
    let executable = fs::metadata(shell_bin)
        .map(|meta| meta.is_file() && (meta.permissions().mode() & 0o111 != 0))
        .unwrap_or(false);

    if executable {
        CheckResult {
            status: CheckStatus::Ok,
            message: i18n::t_args("doctor.shell_ok", &[("path", &path_str)]),
        }
    } else {
        CheckResult {
            status: CheckStatus::Warn,
            message: i18n::t_args("doctor.shell_missing", &[("path", &path_str)]),
        }
    }
}

pub fn run_doctor(
    repo_root: &Path,
    cfg_home: &Path,
    shell_bin: &Path,
    hw: &HardwareInfo,
) -> DoctorReport {
    let mut report = DoctorReport::default();

    report.checks.push(check_niri_config(repo_root, cfg_home));
    report.checks.push(check_shell_binary(shell_bin));

    let service_ok = check_command_ok("systemctl", &["--user", "is-enabled", "ags.service"])
        || check_command_ok("systemctl", &["--user", "is-active", "ags.service"]);
    report.push(
        if service_ok {
            CheckStatus::Ok
        } else {
            CheckStatus::Warn
        },
        i18n::t(if service_ok {
            "doctor.service_ok"
        } else {
            "doctor.service_inactive"
        }),
    );

    report.checks.push(check_portal_config(cfg_home));

    let portal_pkgs_ok = check_command_ok(
        "pacman",
        &["-Q", "xdg-desktop-portal-gtk", "xdg-desktop-portal-gnome"],
    );
    report.push(
        if portal_pkgs_ok {
            CheckStatus::Ok
        } else {
            CheckStatus::Warn
        },
        i18n::t(if portal_pkgs_ok {
            "doctor.portal_pkgs_ok"
        } else {
            "doctor.portal_pkgs_missing"
        }),
    );

    report.checks.push(check_wayland_env(cfg_home));

    let drivers_text = if hw.drivers.is_empty() {
        "none".to_string()
    } else {
        hw.drivers.join(", ")
    };
    report.push(
        CheckStatus::Ok,
        i18n::t_args(
            "doctor.gpu_summary",
            &[
                ("profile", hw.profile.as_str()),
                ("drivers", &drivers_text),
                ("kernel", &hw.kernel_release),
            ],
        ),
    );
    report
        .checks
        .push(check_hardware_symlink(cfg_home, hw.profile));

    let uwsm_installed = check_command_ok("pacman", &["-Q", "uwsm"]);
    report.push(
        if uwsm_installed {
            CheckStatus::Warn
        } else {
            CheckStatus::Ok
        },
        i18n::t(if uwsm_installed {
            "doctor.uwsm_present"
        } else {
            "doctor.no_uwsm_ok"
        }),
    );

    if hw.profile == GpuProfile::Nvidia {
        report.checks.push(check_nvidia_vram_json(Path::new(
            deploy::NVIDIA_VRAM_PROFILE_PATH,
        )));
        report.push(
            if hw.nvidia_drm_modeset {
                CheckStatus::Ok
            } else {
                CheckStatus::Warn
            },
            i18n::t(if hw.nvidia_drm_modeset {
                "doctor.nvidia_modeset_ok"
            } else {
                "doctor.nvidia_modeset_warn"
            }),
        );
    }

    report
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock valid")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("ndots-doctor-{label}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn portal_config_validates_missing_valid_and_invalid() {
        let dir = temp_dir("portal");
        assert_eq!(check_portal_config(&dir).status, CheckStatus::Warn);

        let portal_file = dir.join("xdg-desktop-portal/niri-portals.conf");
        fs::create_dir_all(portal_file.parent().unwrap()).unwrap();
        fs::write(
            &portal_file,
            "[preferred]\norg.freedesktop.impl.portal.FileChooser=gtk;\n",
        )
        .unwrap();
        assert_eq!(check_portal_config(&dir).status, CheckStatus::Ok);

        fs::write(&portal_file, "[preferred]\ndefault=gnome;\n").unwrap();
        assert_eq!(check_portal_config(&dir).status, CheckStatus::Fail);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn wayland_env_rejects_active_gdk_backend_and_ignores_comments() {
        let dir = temp_dir("env");
        assert_eq!(check_wayland_env(&dir).status, CheckStatus::Warn);

        let env_file = dir.join("environment.d/10-wayland.conf");
        fs::create_dir_all(env_file.parent().unwrap()).unwrap();
        fs::write(&env_file, "# GDK_BACKEND=wayland\nGTK_IM_MODULE=simple\n").unwrap();
        assert_eq!(check_wayland_env(&dir).status, CheckStatus::Ok);

        fs::write(&env_file, "GDK_BACKEND=wayland\n").unwrap();
        assert_eq!(check_wayland_env(&dir).status, CheckStatus::Fail);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nvidia_vram_json_validates_valid_missing_and_malformed() {
        let dir = temp_dir("nv");
        let path = dir.join("50-limit-free-buffer-pool-in-wayland-compositors.json");
        assert_eq!(check_nvidia_vram_json(&path).status, CheckStatus::Fail);

        fs::write(&path, deploy::NVIDIA_VRAM_PROFILE_JSON).unwrap();
        assert_eq!(check_nvidia_vram_json(&path).status, CheckStatus::Ok);

        fs::write(&path, "{ invalid json").unwrap();
        assert_eq!(check_nvidia_vram_json(&path).status, CheckStatus::Fail);

        fs::write(&path, r#"{"rules":[],"profiles":[]}"#).unwrap();
        assert_eq!(check_nvidia_vram_json(&path).status, CheckStatus::Fail);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn hardware_symlink_checks_matching_and_mismatched_profile() {
        let dir = temp_dir("hwlink");
        let local = dir.join("niri/local");
        fs::create_dir_all(&local).unwrap();
        let link = local.join("hardware.kdl");

        assert_eq!(
            check_hardware_symlink(&dir, GpuProfile::Vmware).status,
            CheckStatus::Warn
        );

        symlink("../profiles/vmware.kdl", &link).unwrap();
        assert_eq!(
            check_hardware_symlink(&dir, GpuProfile::Vmware).status,
            CheckStatus::Ok
        );
        assert_eq!(
            check_hardware_symlink(&dir, GpuProfile::Nvidia).status,
            CheckStatus::Warn
        );

        let _ = fs::remove_dir_all(&dir);
    }
}

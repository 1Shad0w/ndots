use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

const DRM_DIR: &str = "/sys/class/drm";
const OSRELEASE_PATH: &str = "/proc/sys/kernel/osrelease";
const CMDLINE_PATH: &str = "/proc/cmdline";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GpuProfile {
    Vmware,
    Nvidia,
    Generic,
}

#[allow(dead_code)]
impl GpuProfile {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Vmware => "vmware",
            Self::Nvidia => "nvidia",
            Self::Generic => "generic",
        }
    }

    pub fn package_list(self) -> Option<&'static str> {
        match self {
            Self::Vmware => Some("packages/vmware.list"),
            Self::Nvidia => Some("packages/nvidia.list"),
            Self::Generic => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NvidiaDriverSelection {
    pub package: &'static str,
    pub headers_package: Option<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
#[allow(dead_code)]
pub struct HardwareInfo {
    pub profile: GpuProfile,
    pub drivers: Vec<String>,
    pub kernel_release: String,
    pub nvidia_driver: NvidiaDriverSelection,
    pub nvidia_drm_modeset: bool,
}

fn is_drm_card_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("card") else {
        return false;
    };
    !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit())
}

pub fn detect_drm_drivers(drm_dir: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(drm_dir) else {
        return Vec::new();
    };

    let mut drivers = BTreeSet::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if !is_drm_card_name(name_str) {
            continue;
        }
        let driver_link = entry.path().join("device").join("driver");
        if let Ok(target) = fs::read_link(&driver_link)
            && let Some(driver_name) = target.file_name().and_then(|n| n.to_str())
        {
            drivers.insert(driver_name.to_lowercase());
        }
    }

    drivers.into_iter().collect()
}

pub fn classify_gpu_profile(drivers: &[String]) -> GpuProfile {
    if drivers
        .iter()
        .any(|d| matches!(d.as_str(), "nvidia" | "nvidia_drm" | "nvidia-drm"))
    {
        GpuProfile::Nvidia
    } else if drivers.iter().any(|d| d == "vmwgfx") {
        GpuProfile::Vmware
    } else {
        GpuProfile::Generic
    }
}

fn is_stock_arch_kernel(release: &str) -> bool {
    let Some(pos) = release.find("-arch") else {
        return false;
    };
    let after = &release[pos + "-arch".len()..];
    after.bytes().next().is_some_and(|b| b.is_ascii_digit())
}

pub fn select_nvidia_driver(kernel_release: &str) -> NvidiaDriverSelection {
    let lower = kernel_release.trim().to_lowercase();
    if is_stock_arch_kernel(&lower) {
        return NvidiaDriverSelection {
            package: "nvidia-open",
            headers_package: None,
        };
    }

    let headers_package = if lower.contains("-zen") {
        Some("linux-zen-headers")
    } else if lower.contains("-lts") {
        Some("linux-lts-headers")
    } else if lower.contains("-hardened") {
        Some("linux-hardened-headers")
    } else {
        None
    };

    NvidiaDriverSelection {
        package: "nvidia-open-dkms",
        headers_package,
    }
}

pub fn has_nvidia_drm_modeset(cmdline: &str) -> bool {
    cmdline
        .split_whitespace()
        .any(|token| token == "nvidia_drm.modeset=1")
}

#[allow(dead_code)]
pub fn detect_system_hardware() -> HardwareInfo {
    let drivers = detect_drm_drivers(Path::new(DRM_DIR));
    let profile = classify_gpu_profile(&drivers);
    let kernel_release = fs::read_to_string(OSRELEASE_PATH)
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let nvidia_driver = select_nvidia_driver(&kernel_release);
    let cmdline = fs::read_to_string(CMDLINE_PATH).unwrap_or_default();
    let nvidia_drm_modeset = has_nvidia_drm_modeset(&cmdline);

    HardwareInfo {
        profile,
        drivers,
        kernel_release,
        nvidia_driver,
        nvidia_drm_modeset,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock valid")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("ndots-hw-{label}-{nanos}"));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn classifies_gpu_profiles_with_nvidia_priority() {
        assert_eq!(classify_gpu_profile(&[]), GpuProfile::Generic);
        assert_eq!(
            classify_gpu_profile(&["amdgpu".to_string()]),
            GpuProfile::Generic
        );
        assert_eq!(
            classify_gpu_profile(&["i915".to_string()]),
            GpuProfile::Generic
        );
        assert_eq!(
            classify_gpu_profile(&["vmwgfx".to_string()]),
            GpuProfile::Vmware
        );
        assert_eq!(
            classify_gpu_profile(&["nvidia".to_string()]),
            GpuProfile::Nvidia
        );
        assert_eq!(
            classify_gpu_profile(&["i915".to_string(), "nvidia".to_string()]),
            GpuProfile::Nvidia
        );
    }

    #[test]
    fn scans_mock_sysfs_drm_cards_and_ignores_connectors() {
        let dir = make_temp_dir("sysfs");
        let card0_dev = dir.join("card0").join("device");
        let card1_dev = dir.join("card1").join("device");
        let conn_dev = dir.join("card0-Virtual-1").join("device");
        fs::create_dir_all(&card0_dev).unwrap();
        fs::create_dir_all(&card1_dev).unwrap();
        fs::create_dir_all(&conn_dev).unwrap();

        symlink("/sys/bus/pci/drivers/vmwgfx", card0_dev.join("driver")).unwrap();
        symlink("/sys/bus/pci/drivers/nvidia", card1_dev.join("driver")).unwrap();
        symlink("/sys/bus/pci/drivers/amdgpu", conn_dev.join("driver")).unwrap();

        let drivers = detect_drm_drivers(&dir);
        assert_eq!(drivers, vec!["nvidia".to_string(), "vmwgfx".to_string()]);
        assert_eq!(classify_gpu_profile(&drivers), GpuProfile::Nvidia);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn selects_nvidia_driver_and_headers_for_kernel_variants() {
        assert_eq!(
            select_nvidia_driver("7.3.11-arch1-1"),
            NvidiaDriverSelection {
                package: "nvidia-open",
                headers_package: None,
            }
        );
        assert_eq!(
            select_nvidia_driver("7.3.11-zen1-2-zen"),
            NvidiaDriverSelection {
                package: "nvidia-open-dkms",
                headers_package: Some("linux-zen-headers"),
            }
        );
        assert_eq!(
            select_nvidia_driver("6.12.10-1-lts"),
            NvidiaDriverSelection {
                package: "nvidia-open-dkms",
                headers_package: Some("linux-lts-headers"),
            }
        );
        assert_eq!(
            select_nvidia_driver("6.12.8-hardened1-1-hardened"),
            NvidiaDriverSelection {
                package: "nvidia-open-dkms",
                headers_package: Some("linux-hardened-headers"),
            }
        );
        assert_eq!(
            select_nvidia_driver("6.13.0-2-cachyos"),
            NvidiaDriverSelection {
                package: "nvidia-open-dkms",
                headers_package: None,
            }
        );
    }

    #[test]
    fn checks_exact_nvidia_drm_modeset_token() {
        assert!(has_nvidia_drm_modeset("quiet nvidia_drm.modeset=1 rw"));
        assert!(!has_nvidia_drm_modeset("quiet nvidia_drm.modeset=0 rw"));
        assert!(!has_nvidia_drm_modeset("quiet nvidia_drm.modeset=10 rw"));
        assert!(!has_nvidia_drm_modeset("rootflags=subvol=@ rw"));
    }

    #[test]
    fn gpu_profile_maps_to_expected_package_lists() {
        assert_eq!(
            GpuProfile::Vmware.package_list(),
            Some("packages/vmware.list")
        );
        assert_eq!(
            GpuProfile::Nvidia.package_list(),
            Some("packages/nvidia.list")
        );
        assert_eq!(GpuProfile::Generic.package_list(), None);
        assert_eq!(
            serde_json::to_string(&GpuProfile::Vmware).unwrap(),
            "\"vmware\""
        );
    }
}

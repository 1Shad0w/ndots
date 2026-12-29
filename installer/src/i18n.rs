use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde_json::Value;

const DEFAULT_LOCALE: &str = "en";
const EN_JSON: &str = include_str!("../locales/en.json");

struct I18nStore {
    active: String,
    catalogs: HashMap<String, Value>,
}

fn store() -> &'static Mutex<I18nStore> {
    static STORE: OnceLock<Mutex<I18nStore>> = OnceLock::new();
    STORE.get_or_init(|| {
        let mut catalogs = HashMap::new();
        let en: Value =
            serde_json::from_str(EN_JSON).expect("embedded locales/en.json must be valid JSON");
        catalogs.insert(DEFAULT_LOCALE.to_string(), en);
        Mutex::new(I18nStore {
            active: DEFAULT_LOCALE.to_string(),
            catalogs,
        })
    })
}

fn lookup<'a>(root: &'a Value, key: &str) -> Option<&'a str> {
    let mut current = root;
    for part in key.split('.') {
        current = current.get(part)?;
    }
    current.as_str()
}

#[allow(dead_code)]
pub fn register_locale(locale: &str, catalog: Value) {
    let normalized = locale.trim().to_lowercase();
    if let Ok(mut guard) = store().lock() {
        guard.catalogs.insert(normalized, catalog);
    }
}

pub fn set_locale(locale: &str) {
    let normalized = locale.trim().to_lowercase();
    if let Ok(mut guard) = store().lock() {
        if guard.catalogs.contains_key(&normalized) {
            guard.active = normalized;
        } else {
            guard.active = DEFAULT_LOCALE.to_string();
        }
    }
}

#[allow(dead_code)]
pub fn get_locale() -> String {
    store()
        .lock()
        .map(|guard| guard.active.clone())
        .unwrap_or_else(|_| DEFAULT_LOCALE.to_string())
}

pub fn t(key: &str) -> String {
    let Ok(guard) = store().lock() else {
        return key.to_string();
    };
    guard
        .catalogs
        .get(&guard.active)
        .and_then(|dict| lookup(dict, key))
        .or_else(|| {
            guard
                .catalogs
                .get(DEFAULT_LOCALE)
                .and_then(|dict| lookup(dict, key))
        })
        .unwrap_or(key)
        .to_string()
}

pub fn t_args(key: &str, args: &[(&str, &str)]) -> String {
    let mut output = t(key);
    for (name, value) in args {
        let placeholder = format!("{{{name}}}");
        output = output.replace(&placeholder, value);
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_default_english_keys() {
        set_locale("en");
        assert_eq!(t("common.done"), "Done");
        assert_eq!(
            t_args("cli.pending_subcommand", &[("command", "doctor")]),
            "Subcommand 'doctor' is scheduled for implementation in Task 5.6."
        );
    }

    #[test]
    fn falls_back_for_missing_keys_and_locales() {
        set_locale("en");
        assert_eq!(t("missing.namespace.key"), "missing.namespace.key");

        let es: Value = serde_json::json!({ "common": { "done": "Hecho" } });
        register_locale("es", es);
        set_locale("es");
        assert_eq!(get_locale(), "es");
        assert_eq!(t("common.done"), "Hecho");
        assert_eq!(t("common.cancel"), "Cancelled");

        set_locale("de");
        assert_eq!(get_locale(), "en");
    }
}

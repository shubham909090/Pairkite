use crate::*;
use regex::Regex;
pub fn quit_shortcut(key: &str) -> bool {
    key.ends_with("+q") && key.split('+').any(|part| part == "cmd")
}
pub fn valid_key(key: &str) -> bool {
    static KEY: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
        Regex::new(r"^(?:(?:ctrl|cmd|alt|shift|option)\+){0,3}(?:[a-z0-9]|f(?:[1-9]|1[0-2])|return|escape|tab|space|backspace|delete|up|down|left|right|home|end|pageup|pagedown)$").unwrap()
    });
    !quit_shortcut(key) && KEY.is_match(key)
}
pub fn validate_batch(r: &V) -> Result<&Vec<V>> {
    let a = r["steps"].as_array().context("Missing steps")?;
    ensure!((1..=12).contains(&a.len()) && r.to_string().len() <= 32768);
    for (i, s) in a.iter().enumerate() {
        ensure!(s.get("force").is_none(), "Force is not supported");
        let id = valid_id(string(&s["windowId"]));
        let reference = string(&s["ref"]);
        let valid_ref = reference
            .strip_prefix('@')
            .and_then(|v| v.rsplit_once(":e"))
            .is_some_and(|(sid, n)| {
                (3..=64).contains(&sid.len())
                    && sid
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                    && (1..=7).contains(&n.len())
                    && n.bytes().all(|b| b.is_ascii_digit())
            });
        let final_read = i + 1 == a.len();
        ensure!(
            match string(&s["op"]) {
                "click" | "rightClick" => valid_ref,
                "setValue" =>
                    valid_ref
                        && s["text"]
                            .as_str()
                            .is_some_and(|v| v.len() <= 131072 && !v.contains('\0')),
                "scroll" =>
                    valid_ref
                        && matches!(string(&s["direction"]), "up" | "down" | "left" | "right")
                        && (1..=30).contains(&s["amount"].as_u64().unwrap_or(0)),
                "window" => id && matches!(string(&s["action"]), "focus" | "restore" | "minimize"),
                "press" => id && valid_key(string(&s["key"])),
                "snapshot" =>
                    id && final_read
                        && s.get("query").is_none_or(|q| q
                            .as_str()
                            .is_some_and(|v| !v.is_empty() && v.chars().count() <= 200)),
                "windows" => final_read,
                _ => false,
            },
            "Invalid batch step {}",
            i + 1
        );
    }
    if let Some(v) = r.get("waitFor") {
        ensure!(
            a.last().unwrap()["op"] == "snapshot"
                && a.last().unwrap().get("query").is_none()
                && a.last().unwrap()["deep"] != true
                && !string(v).trim().is_empty()
                && string(v).len() <= 200
        )
    }
    Ok(a)
}
pub fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
}

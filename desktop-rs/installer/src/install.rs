//! Native install: extract bundled portable Node + cli.js + node_modules
//! into `<APPDATA>/girl-agent/runtime/`, write `<APPDATA>/girl-agent/data/<slug>/config.json`,
//! and persist the slug as the last-used profile.
//!
//! No `npm`, no `npx`, no shell — everything ships inside the installer binary
//! (xz-compressed) and is extracted with pure-Rust code.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;

use anyhow::{anyhow, Context, Result};
use girl_agent_shared::paths;
use serde_json::{json, Value};

use crate::config::WizardData;
use crate::data::{COMMUNICATION_PRESETS, SLEEP_PRESETS};

#[cfg(feature = "embed-runtime")]
const NODE_EXE_XZ: &[u8] = include_bytes!("../runtime/node.exe.xz");
#[cfg(not(feature = "embed-runtime"))]
const NODE_EXE_XZ: &[u8] = &[];

#[cfg(feature = "embed-runtime")]
const RUNTIME_TAR_XZ: &[u8] = include_bytes!("../runtime/runtime.tar.xz");
#[cfg(not(feature = "embed-runtime"))]
const RUNTIME_TAR_XZ: &[u8] = &[];

#[derive(Debug, Clone)]
pub struct InstallProgress {
    pub stage: InstallStage,
    pub fraction: f32,
    pub note: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallStage {
    Start,
    UnpackNode,
    UnpackRuntime,
    WriteConfig,
    Done,
}

#[derive(Debug, Clone)]
pub struct InstallReport {
    pub config_path: PathBuf,
    pub runtime_dir: PathBuf,
    pub node_path: PathBuf,
    pub cli_path: PathBuf,
    pub data_root: PathBuf,
    pub log: String,
}

pub fn run(data: &WizardData, progress: Sender<InstallProgress>) -> Result<InstallReport> {
    let mut log = String::new();
    let final_runtime_dir = paths::runtime_dir();
    let data_root = paths::data_dir();
    let runtime_parent = final_runtime_dir
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| anyhow!("runtime dir has no parent: {}", final_runtime_dir.display()))?;
    fs::create_dir_all(&runtime_parent).with_context(|| format!("create {}", runtime_parent.display()))?;

    let _ = progress.send(InstallProgress {
        stage: InstallStage::Start,
        fraction: 0.02,
        note: "подготовка…".into(),
    });

    log.push_str(&format!("runtime dir: {}\n", final_runtime_dir.display()));
    log.push_str(&format!("data dir:    {}\n", data_root.display()));

    let node_name = if cfg!(target_os = "windows") { "node.exe" } else { "node" };
    let node_path = final_runtime_dir.join(node_name);
    let cli_path = final_runtime_dir.join("dist").join("cli.js");

    if NODE_EXE_XZ.is_empty() {
        log.push_str("[skip] embed-runtime feature off — runtime not extracted\n");
    } else {
        let _ = progress.send(InstallProgress {
            stage: InstallStage::UnpackNode,
            fraction: 0.10,
            note: "распаковка node.exe…".into(),
        });
        let bytes = decompress_xz(NODE_EXE_XZ)?;
        log.push_str(&format!("decompressed node.exe: {} MB\n", bytes.len() / 1_000_000));
        let _ = progress.send(InstallProgress {
            stage: InstallStage::UnpackRuntime,
            fraction: 0.55,
            note: "распаковка cli.js + зависимостей…".into(),
        });
        let tar_bytes = decompress_xz(RUNTIME_TAR_XZ)?;
        log.push_str(&format!("decompressed runtime.tar: {} MB\n", tar_bytes.len() / 1_000_000));
        let temp_runtime_dir = runtime_parent.join(format!(
            "runtime.installing.{}",
            chrono::Utc::now().timestamp_millis()
        ));
        let temp_node_path = temp_runtime_dir.join(node_name);
        fs::create_dir_all(&temp_runtime_dir)
            .with_context(|| format!("create {}", temp_runtime_dir.display()))?;
        fs::write(&temp_node_path, &bytes)
            .with_context(|| format!("write {}", temp_node_path.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut p = fs::metadata(&temp_node_path)?.permissions();
            p.set_mode(0o755);
            fs::set_permissions(&temp_node_path, p)?;
        }
        let cursor = io::Cursor::new(tar_bytes);
        let mut archive = tar::Archive::new(cursor);
        archive.set_overwrite(true);
        archive
            .unpack(&temp_runtime_dir)
            .with_context(|| format!("unpack runtime tar to {}", temp_runtime_dir.display()))?;

        let old_runtime_dir = runtime_parent.join("runtime.old");
        if old_runtime_dir.exists() {
            fs::remove_dir_all(&old_runtime_dir)
                .with_context(|| format!("remove {}", old_runtime_dir.display()))?;
        }
        if final_runtime_dir.exists() {
            fs::rename(&final_runtime_dir, &old_runtime_dir)
                .with_context(|| "failed to move existing runtime to .old (is the bot running?)")?;
        }
        if let Err(err) = fs::rename(&temp_runtime_dir, &final_runtime_dir) {
            if old_runtime_dir.exists() {
                let _ = fs::rename(&old_runtime_dir, &final_runtime_dir);
            }
            return Err(err).with_context(|| "failed to move new runtime to final location");
        }
        if old_runtime_dir.exists() {
            let _ = fs::remove_dir_all(&old_runtime_dir);
        }
        log.push_str("atomic runtime swap successful\n");
    }

    let _ = progress.send(InstallProgress {
        stage: InstallStage::WriteConfig,
        fraction: 0.78,
        note: "создаю папку профиля…".into(),
    });

    if data.slug.is_empty() {
        return Err(anyhow!("слаг профиля пустой — повтори ввод имени"));
    }
    // повторный запуск не должен затирать профиль с тем же именем (ключи, сессия)
    let mut data = data.clone();
    let base = data.slug.clone();
    let mut n = 2;
    while data_root.join(&data.slug).join("config.json").exists() {
        data.slug = format!("{base}-{n}");
        n += 1;
    }
    let cfg = build_config_json(&data);
    let profile_dir = data_root.join(&data.slug);
    fs::create_dir_all(&profile_dir)
        .with_context(|| format!("create {}", profile_dir.display()))?;
    log.push_str(&format!("created profile dir: {}\n", profile_dir.display()));

    let _ = progress.send(InstallProgress {
        stage: InstallStage::WriteConfig,
        fraction: 0.86,
        note: "пишу персону…".into(),
    });

    let config_path = profile_dir.join("config.json");
    fs::write(&config_path, serde_json::to_string_pretty(&cfg)?)?;
    log.push_str(&format!("wrote {}\n", config_path.display()));

    // Sanity-check: make sure `list_profiles()` will pick this up. If the slug
    // is corrupt or the file unreadable we want to fail hard here, not later.
    let read_back = std::fs::read_to_string(&config_path)
        .with_context(|| format!("read back {}", config_path.display()))?;
    let _: serde_json::Value = serde_json::from_str(&read_back)
        .with_context(|| "config.json round-trip failed")?;
    log.push_str("verified config.json round-trip\n");

    let _ = progress.send(InstallProgress {
        stage: InstallStage::WriteConfig,
        fraction: 0.95,
        note: "сохраняю выбор профиля…".into(),
    });

    let mut s = girl_agent_shared::settings::Settings::load();
    s.last_profile = Some(data.slug.clone());
    s.save().with_context(|| "save settings.json")?;
    log.push_str(&format!("saved last_profile = {}\n", data.slug));

    let _ = progress.send(InstallProgress {
        stage: InstallStage::Done,
        fraction: 1.0,
        note: "готово".into(),
    });

    Ok(InstallReport {
        config_path,
        runtime_dir: final_runtime_dir,
        node_path,
        cli_path,
        data_root,
        log,
    })
}

fn decompress_xz(input: &[u8]) -> Result<Vec<u8>> {
    if input.is_empty() {
        return Err(anyhow!("embedded runtime archive is empty"));
    }
    let mut reader = io::Cursor::new(input);
    let mut out = Vec::with_capacity(input.len() * 4);
    lzma_rs::xz_decompress(&mut reader, &mut out)
        .map_err(|e| anyhow!("xz decompress failed: {e}"))?;
    out.flush().ok();
    Ok(out)
}

fn build_config_json(d: &WizardData) -> Value {
    let now = chrono::Utc::now().to_rfc3339();

    let telegram = if d.mode == "bot" {
        json!({ "botToken": d.tg_token.trim() })
    } else {
        json!({})
    };

    let llm = json!({
        "presetId": d.llm_preset,
        "proto": d.current_llm_proto(),
        "baseURL": if d.llm_base_url.is_empty() { Value::Null } else { Value::from(d.llm_base_url.clone()) },
        "apiKey": d.llm_api_key,
        "model": d.llm_model,
    });

    let (sleep_from, sleep_to, wake_chance) = if d.sleep_preset == "custom" {
        (d.sleep_custom_from, d.sleep_custom_to, d.sleep_custom_wake_chance as f64 / 100.0)
    } else {
        let p = SLEEP_PRESETS
            .iter()
            .find(|p| p.id == d.sleep_preset)
            .unwrap_or(&SLEEP_PRESETS[0]);
        (p.from_h, p.to_h, (p.wake_chance as f64 * 100.0).round() / 100.0)
    };
    let communication = COMMUNICATION_PRESETS
        .iter()
        .find(|c| c.id == d.communication)
        .unwrap_or(&COMMUNICATION_PRESETS[0]);

    json!({
        "slug": d.slug,
        "name": d.name,
        "age": d.age,
        "nationality": d.nationality,
        "tz": d.tz,
        "mode": d.mode,
        "stage": d.stage,
        "communication": {
            "notifications": communication.notifications,
            "messageStyle": communication.message_style,
            "initiative": communication.initiative,
            "lifeSharing": communication.life_sharing,
        },
        "sleepFrom": sleep_from,
        "sleepTo": sleep_to,
        "nightWakeChance": wake_chance,
        "privacy": d.privacy,
        "personaNotes": d.persona_notes,
        "createdAt": now,
        "llm": llm,
        "telegram": telegram,
    })
}

#[allow(dead_code)]
pub fn runtime_archives_present() -> bool {
    let dir = installer_runtime_dir();
    dir.join("node.exe.xz").exists() && dir.join("runtime.tar.xz").exists()
}

#[allow(dead_code)]
fn installer_runtime_dir() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            return dir.join("runtime");
        }
    }
    Path::new("runtime").to_path_buf()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_uses_fields_the_cli_reads() {
        let d = WizardData {
            mode: "web".into(),
            sleep_preset: "late".into(),
            communication: "alt".into(),
            ..WizardData::default()
        };
        let cfg = build_config_json(&d);
        assert_eq!(cfg["sleepFrom"], 2);
        assert_eq!(cfg["sleepTo"], 11);
        assert_eq!(cfg["nightWakeChance"], 0.05);
        assert_eq!(cfg["communication"]["messageStyle"], "one-liners");
        assert_eq!(cfg["telegram"], json!({}));
        assert_eq!(cfg["age"], 18);
    }
}

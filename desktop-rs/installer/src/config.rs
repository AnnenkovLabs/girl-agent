//! Wizard form state.

use crate::data::{find_llm_preset, slugify};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NameMode {
    Random,
    Manual,
    Tournament,
}

#[derive(Debug, Clone)]
pub struct WizardData {
    // Telegram
    /// "bot" or "web". "web" = без telegram: бот или аккаунт подключаются в WebUI.
    pub mode: String,
    pub tg_token: String,

    // LLM
    pub llm_preset: String,
    pub llm_model: String,
    pub llm_api_key: String,
    pub llm_base_url: String,

    // Persona basics
    pub nationality: String, // "RU" or "UA"
    pub name_mode: NameMode,
    pub name: String,
    pub age: u8, // 18..=60, default 18
    pub tz: String,
    pub stage: String,
    pub communication: String,
    pub sleep_preset: String,
    /// only used when sleep_preset == "custom"
    pub sleep_custom_from: u8, // 0..=23
    pub sleep_custom_to: u8,   // 0..=23
    pub sleep_custom_wake_chance: u8, // 0..=100 percent
    pub privacy: String,
    pub persona_notes: String,
    pub slug: String,

    // Tournament-mode name picker
    pub tournament_round: u32,        // 0-based
    pub tournament_pair: (String, String),
    pub tournament_qualifiers: Vec<String>,
    pub tournament_seen: Vec<String>,
    pub tournament_pool: Vec<String>,
    pub tournament_phase: TournamentPhase,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TournamentPhase {
    Idle,
    Quals,
    Knockout,
}

impl Default for WizardData {
    fn default() -> Self {
        Self {
            mode: "bot".into(),
            tg_token: String::new(),

            llm_preset: "claudehub".into(),
            llm_model: String::new(),
            llm_api_key: String::new(),
            llm_base_url: String::new(),

            nationality: "RU".into(),
            name_mode: NameMode::Random,
            name: String::new(),
            age: 18,
            tz: "Europe/Moscow".into(),
            stage: "tg-given-cold".into(),
            communication: "normal".into(),
            sleep_preset: "standard".into(),
            sleep_custom_from: 0,
            sleep_custom_to: 9,
            sleep_custom_wake_chance: 5,
            privacy: "owner-only".into(),
            persona_notes: String::new(),
            slug: String::new(),
            tournament_round: 0,
            tournament_pair: (String::new(), String::new()),
            tournament_qualifiers: Vec::new(),
            tournament_seen: Vec::new(),
            tournament_pool: Vec::new(),
            tournament_phase: TournamentPhase::Idle,
        }
    }
}

impl WizardData {
    pub fn refresh_slug(&mut self) {
        self.slug = slugify(&self.name);
    }

    pub fn apply_llm_preset_defaults(&mut self) {
        if let Some(p) = find_llm_preset(&self.llm_preset) {
            if self.llm_model.is_empty() {
                self.llm_model = p.default_model.to_string();
            }
            if self.llm_base_url.is_empty() {
                if let Some(b) = p.base_url {
                    self.llm_base_url = b.to_string();
                }
            }
            if let Some(k) = p.default_api_key {
                if self.llm_api_key.is_empty() {
                    self.llm_api_key = k.to_string();
                }
            }
        }
    }

    pub fn current_llm_proto(&self) -> &str {
        find_llm_preset(&self.llm_preset).map(|p| p.proto).unwrap_or("openai")
    }

    pub fn current_llm_requires_key(&self) -> bool {
        find_llm_preset(&self.llm_preset).map(|p| p.api_key_required).unwrap_or(true)
    }

    pub fn is_llm_valid(&self) -> bool {
        let p = match find_llm_preset(&self.llm_preset) {
            Some(p) => p,
            None => return false,
        };
        if p.api_key_required && self.llm_api_key.trim().is_empty() {
            return false;
        }
        !self.llm_model.trim().is_empty() || !p.default_model.is_empty()
    }
}

use rusqlite::{Connection, params};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub struct Db(Arc<Mutex<Connection>>);

impl Clone for Db {
  fn clone(&self) -> Self {
    Db(self.0.clone())
  }
}

/// Pick the database file. Precedence:
/// 1. `LARRY_DATA_DIR` (test harnesses point this at a scratch folder),
/// 2. portable mode: a `portable.txt` next to the exe puts data in `<exe dir>/LarryData`,
/// 3. the per-user data dir (`%APPDATA%\Larry` on Windows, `$XDG_DATA_HOME/larry` on Linux).
pub fn data_db_path(env_override: Option<String>, exe_dir: Option<PathBuf>, data_dir: Option<PathBuf>) -> Option<PathBuf> {
  if let Some(custom) = env_override.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) {
    return Some(PathBuf::from(custom).join("larry.db"));
  }
  if let Some(dir) = exe_dir
    && dir.join("portable.txt").is_file() {
      return Some(dir.join("LarryData").join("larry.db"));
    }
  data_dir.map(|d| d.join("Larry").join("larry.db"))
}

impl Db {
  pub fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
    self.0.lock().expect("db lock poisoned")
  }

  pub fn open() -> Result<Self, String> {
    let env_override = std::env::var("LARRY_DATA_DIR").ok();
    let exe_dir = std::env::current_exe()
      .ok()
      .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let path = data_db_path(env_override, exe_dir, dirs::data_dir())
      .ok_or_else(|| "could not determine data dir".to_string())?;
    Self::open_at(&path)
  }

  /// Open (or create) a database at an arbitrary path, used by tests so they
  /// never touch the real user data directory.
  pub fn open_at(path: &Path) -> Result<Self, String> {
    if let Some(parent) = path.parent()
      && !parent.as_os_str().is_empty() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
      }
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    Self::migrate(&conn)?;
    Ok(Db(Arc::new(Mutex::new(conn))))
  }

  fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(include_str!("../migrations/001_init.sql")).map_err(|e| e.to_string())?;
    let version: i32 = conn
      .query_row("PRAGMA user_version", [], |r| r.get(0))
      .map_err(|e| e.to_string())?;
    if version < 1 {
      conn.execute_batch("PRAGMA user_version = 1;").map_err(|e| e.to_string())?;
    }
    if version < 2 {
      // 0.1.0 shipped amber (#f5a623) as its default accent. Move that stored default to
      // violet once; an amber picked after this migration has version 2 and is kept.
      conn.execute(
        "UPDATE settings SET value = '#a874ff' WHERE key = 'accent_color' AND lower(value) = '#f5a623'",
        [],
      ).map_err(|e| e.to_string())?;
      conn.execute_batch("PRAGMA user_version = 2;").map_err(|e| e.to_string())?;
    }
    Ok(())
  }
}

/// In-memory database with the real schema, for unit tests.
#[cfg(test)]
pub fn temp_db() -> Connection {
  let conn = Connection::open_in_memory().expect("in-memory db");
  conn.execute_batch(include_str!("../migrations/001_init.sql")).expect("schema");
  conn
}

#[derive(Clone, serde::Serialize)]
pub struct RecentFile {
  pub id: i64,
  pub path: String,
  pub name: String,
  pub hash: Option<String>,
  pub last_opened_at: i64,
  pub last_page: i32,
  pub last_zoom: f64,
  pub dark_mode: i32,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct Settings {
  pub accent_color: String,
  pub panel_font_size: i32,
  pub default_dark_mode: i32,
  pub ai_provider: String,
  pub ai_base_url: String,
  pub ai_model: String,
  pub ai_context_limit: i32,
  /// JSON object of user key-binding overrides, stored as text.
  pub keymap: String,
  /// "dark" | "light" | "system".
  pub ui_theme: String,
  /// Interface scale factor, in [0.8, 1.5].
  pub ui_scale: f64,
  /// Sharper text in dark/sepia pages (no soft, glassy colour fringes). On by default.
  pub sharp_text: bool,
}

impl Default for Settings {
  fn default() -> Self {
    Self {
      accent_color: "#a874ff".into(),
      panel_font_size: 14,
      default_dark_mode: 1,
      ai_provider: "openai".into(),
      ai_base_url: "https://generativelanguage.googleapis.com/v1beta/openai".into(),
      ai_model: "gemini-2.5-flash".into(),
      ai_context_limit: 8192,
      keymap: "{}".into(),
      ui_theme: "dark".into(),
      ui_scale: 1.0,
      sharp_text: true,
    }
  }
}

const ANTHROPIC_BASE_URL: &str = "https://api.anthropic.com";

impl Settings {
  pub fn load(conn: &Connection) -> Result<Self, rusqlite::Error> {
    let mut s = Settings::default();
    let mut stmt = conn.prepare("SELECT key, value FROM settings")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    for row in rows.flatten() {
      match row.0.as_str() {
        "accent_color" => s.accent_color = row.1,
        "panel_font_size" => s.panel_font_size = row.1.parse().unwrap_or(14),
        "default_dark_mode" => s.default_dark_mode = row.1.parse().unwrap_or(0),
        "ai_provider" => s.ai_provider = row.1,
        "ai_base_url" => s.ai_base_url = row.1,
        "ai_model" => s.ai_model = row.1,
        "ai_context_limit" => s.ai_context_limit = row.1.parse().unwrap_or(8192),
        "keymap" => s.keymap = row.1,
        "ui_theme" => s.ui_theme = row.1,
        "ui_scale" => s.ui_scale = row.1.parse().unwrap_or(1.0),
        "sharp_text" => s.sharp_text = row.1 != "0",
        _ => {}
      }
    }
    Ok(s.sanitized())
  }

  /// Never trust stored settings: an earlier build wrote an all-blank set
  /// (font size 0, empty provider...), and a 0 px root font collapses the whole
  /// window. A blank set falls back to defaults; every field is range-checked.
  pub fn sanitized(self) -> Self {
    let d = Settings::default();
    if self.panel_font_size <= 0 && self.ai_provider.trim().is_empty() && self.accent_color.trim().is_empty() {
      return d;
    }
    let hex = |c: &str| {
      let c = c.trim();
      c.starts_with('#') && (c.len() == 7 || c.len() == 4) && c[1..].chars().all(|ch| ch.is_ascii_hexdigit())
    };
    let provider = match self.ai_provider.trim() {
      p @ ("openai" | "anthropic") => p.to_string(),
      _ => d.ai_provider.clone(),
    };
    let provider_changed = provider != self.ai_provider.trim();
    let default_base = if provider == "anthropic" { ANTHROPIC_BASE_URL.to_string() } else { d.ai_base_url.clone() };
    let keymap = match serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(self.keymap.trim()) {
      Ok(_) => self.keymap.trim().to_string(),
      Err(_) => d.keymap.clone(),
    };
    Settings {
      accent_color: if hex(&self.accent_color) { self.accent_color.trim().to_string() } else { d.accent_color },
      panel_font_size: if (11..=22).contains(&self.panel_font_size) { self.panel_font_size } else { d.panel_font_size },
      default_dark_mode: if (0..=2).contains(&self.default_dark_mode) { self.default_dark_mode } else { d.default_dark_mode },
      ai_base_url: if provider_changed || self.ai_base_url.trim().is_empty() { default_base } else { self.ai_base_url.trim().to_string() },
      ai_model: if provider_changed || self.ai_model.trim().is_empty() { d.ai_model } else { self.ai_model.trim().to_string() },
      ai_provider: provider,
      ai_context_limit: if (1024..=200_000).contains(&self.ai_context_limit) { self.ai_context_limit } else { d.ai_context_limit },
      keymap,
      ui_theme: match self.ui_theme.trim() {
        t @ ("dark" | "light" | "system") => t.to_string(),
        _ => d.ui_theme.clone(),
      },
      ui_scale: if self.ui_scale.is_finite() { self.ui_scale.clamp(0.8, 1.5) } else { d.ui_scale },
      sharp_text: self.sharp_text,
    }
  }

  pub fn save(&self, conn: &Connection) -> Result<(), rusqlite::Error> {
    let clean = self.clone().sanitized();
    let s = &clean;
    let pairs: &[(&str, String)] = &[
      ("accent_color", s.accent_color.clone()),
      ("panel_font_size", s.panel_font_size.to_string()),
      ("default_dark_mode", s.default_dark_mode.to_string()),
      ("ai_provider", s.ai_provider.clone()),
      ("ai_base_url", s.ai_base_url.clone()),
      ("ai_model", s.ai_model.clone()),
      ("ai_context_limit", s.ai_context_limit.to_string()),
      ("keymap", s.keymap.clone()),
      ("ui_theme", s.ui_theme.clone()),
      ("ui_scale", s.ui_scale.to_string()),
      ("sharp_text", if s.sharp_text { "1" } else { "0" }.to_string()),
    ];
    for (k, v) in pairs {
      conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![k, v],
      )?;
    }
    Ok(())
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn scratch_dir(name: &str) -> PathBuf {
    std::env::temp_dir().join(format!("larry-{}-{}", name, std::process::id()))
  }

  #[test]
  fn data_db_path_env_override_wins() {
    let exe = scratch_dir("env-exe");
    let got = data_db_path(Some("  D:/scratch  ".into()), Some(exe), Some(PathBuf::from("C:/data")));
    assert_eq!(got, Some(PathBuf::from("D:/scratch").join("larry.db")));
    // A blank override is ignored.
    let got = data_db_path(Some("   ".into()), None, Some(PathBuf::from("C:/data")));
    assert_eq!(got, Some(PathBuf::from("C:/data").join("Larry").join("larry.db")));
  }

  #[test]
  fn data_db_path_portable_when_marker_next_to_exe() {
    let exe_dir = scratch_dir("portable");
    let _ = std::fs::remove_dir_all(&exe_dir);
    std::fs::create_dir_all(&exe_dir).unwrap();
    std::fs::write(exe_dir.join("portable.txt"), "").unwrap();
    let got = data_db_path(None, Some(exe_dir.clone()), Some(PathBuf::from("C:/data")));
    let _ = std::fs::remove_dir_all(&exe_dir);
    assert_eq!(got, Some(exe_dir.join("LarryData").join("larry.db")));
  }

  #[test]
  fn data_db_path_default_without_marker() {
    let exe_dir = scratch_dir("no-marker");
    let _ = std::fs::remove_dir_all(&exe_dir);
    std::fs::create_dir_all(&exe_dir).unwrap();
    let got = data_db_path(None, Some(exe_dir.clone()), Some(PathBuf::from("C:/data")));
    let _ = std::fs::remove_dir_all(&exe_dir);
    assert_eq!(got, Some(PathBuf::from("C:/data").join("Larry").join("larry.db")));
    assert_eq!(data_db_path(None, None, None), None);
  }

  /// Blank or invalid stored settings fall back to defaults, a single bad
  /// field is fixed without discarding the rest, and a fresh DB is version 2.
  #[test]
  fn blank_or_invalid_settings_fall_back_to_defaults() {
    let dir = scratch_dir("settings");
    let _ = std::fs::remove_dir_all(&dir);
    let db = Db::open_at(&dir.join("larry.db")).unwrap();
    {
      let conn = db.conn();
      let v: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
      assert_eq!(v, 2);
      for (k, v) in [("accent_color", ""), ("panel_font_size", "0"), ("default_dark_mode", "0"),
                     ("ai_provider", ""), ("ai_base_url", ""), ("ai_model", ""), ("ai_context_limit", "0"),
                     ("keymap", "[1,2]")] {
        conn.execute("INSERT INTO settings (key, value) VALUES (?1, ?2)", params![k, v]).unwrap();
      }
      let s = Settings::load(&conn).unwrap();
      assert_eq!(s.panel_font_size, 14);
      assert_eq!(s.accent_color, "#a874ff");
      assert_eq!(s.ai_provider, "openai");
      assert_eq!(s.default_dark_mode, 1);
      assert_eq!(s.keymap, "{}");
      conn.execute("UPDATE settings SET value = CASE key WHEN 'panel_font_size' THEN '2' WHEN 'ai_provider' THEN 'anthropic'
                    WHEN 'accent_color' THEN '#ff8800' WHEN 'keymap' THEN '{\"next\":\"j\"}' ELSE value END", []).unwrap();
      let s = Settings::load(&conn).unwrap();
      assert_eq!(s.panel_font_size, 14);
      assert_eq!(s.accent_color, "#ff8800");
      assert_eq!(s.ai_provider, "anthropic");
      assert_eq!(s.ai_base_url, ANTHROPIC_BASE_URL);
      assert_eq!(s.keymap, "{\"next\":\"j\"}");
      // A non-blank set with an invalid keymap: keymap resets, other fields survive.
      conn.execute("UPDATE settings SET value = 'not json' WHERE key = 'keymap'", []).unwrap();
      let s = Settings::load(&conn).unwrap();
      assert_eq!(s.keymap, "{}");
      assert_eq!(s.accent_color, "#ff8800");
      assert_eq!(s.ai_provider, "anthropic");
    }
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn theme_and_scale_are_sanitized() {
    let base = Settings::default();
    assert_eq!(base.ui_theme, "dark");
    assert_eq!(base.ui_scale, 1.0);
    let s = Settings { ui_theme: " light ".into(), ui_scale: 9.0, ..Settings::default() }.sanitized();
    assert_eq!(s.ui_theme, "light");
    assert_eq!(s.ui_scale, 1.5);
    let s = Settings { ui_theme: "neon".into(), ui_scale: 0.1, ..Settings::default() }.sanitized();
    assert_eq!(s.ui_theme, "dark");
    assert_eq!(s.ui_scale, 0.8);
    let s = Settings { ui_theme: "system".into(), ui_scale: f64::NAN, ..Settings::default() }.sanitized();
    assert_eq!(s.ui_theme, "system");
    assert_eq!(s.ui_scale, 1.0);
    let s = Settings { ui_scale: f64::INFINITY, ..Settings::default() }.sanitized();
    assert_eq!(s.ui_scale, 1.0);
  }

  #[test]
  fn new_fields_round_trip_through_storage() {
    let conn = temp_db();
    let s = Settings { ui_theme: "light".into(), ui_scale: 1.25, ..Settings::default() };
    s.save(&conn).unwrap();
    let loaded = Settings::load(&conn).unwrap();
    assert_eq!(loaded.ui_theme, "light");
    assert_eq!(loaded.ui_scale, 1.25);
  }

  #[test]
  fn sharp_text_is_on_by_default_and_can_be_turned_off() {
    let conn = temp_db();
    assert!(Settings::load(&conn).unwrap().sharp_text);
    let s = Settings { sharp_text: false, ..Settings::default() };
    s.save(&conn).unwrap();
    assert!(!Settings::load(&conn).unwrap().sharp_text);
  }

  /// Amber stored by 0.1.0 becomes violet exactly once; amber chosen afterwards stays amber.
  #[test]
  fn accent_migration_runs_once() {
    let conn = temp_db();
    conn.execute("INSERT INTO settings (key, value) VALUES ('accent_color', '#F5A623')", []).unwrap();
    Db::migrate(&conn).unwrap();
    let v: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
    assert_eq!(v, 2);
    assert_eq!(Settings::load(&conn).unwrap().accent_color, "#a874ff");

    // The user now picks amber on purpose: a later open must not rewrite it.
    conn.execute("UPDATE settings SET value = '#f5a623' WHERE key = 'accent_color'", []).unwrap();
    Db::migrate(&conn).unwrap();
    assert_eq!(Settings::load(&conn).unwrap().accent_color, "#f5a623");
  }

  #[test]
  fn accent_migration_leaves_other_colours_alone() {
    let conn = temp_db();
    conn.execute("INSERT INTO settings (key, value) VALUES ('accent_color', '#ff5fa2')", []).unwrap();
    Db::migrate(&conn).unwrap();
    assert_eq!(Settings::load(&conn).unwrap().accent_color, "#ff5fa2");
  }
}

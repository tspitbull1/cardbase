mod offline_cache;
mod pricing;

use rusqlite::{params_from_iter, types::Value as SqlValue, Connection, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::Manager;

static DB_PATH: OnceLock<PathBuf> = OnceLock::new();
static DEFAULT_BACK_DATA_URL: OnceLock<String> = OnceLock::new();
static HAS_BUNDLED_DB: AtomicBool = AtomicBool::new(false);

pub struct DbState(pub Mutex<Option<Connection>>);

impl DbState {
    pub fn new(conn: Option<Connection>) -> Self {
        Self(Mutex::new(conn))
    }

    pub fn with_conn<T>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            *guard = Some(open_db()?);
        }
        f(guard.as_ref().unwrap())
    }

    pub fn reset(&self) {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        *guard = None;
    }
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct DbStatus {
    pub local_db_ready: bool,
    pub local_db_bytes: u64,
    pub db_path: String,
    pub card_count: i64,
}

const CARD_SELECT_COLS: &str = "id, name_en, name_uk, set_id, supertype, hp, types, attacks_json, \
    rules_summary, layout_id, subtype, is_shiny, release_year, release_date, season_era, \
    rarity_name, rarity_rate_pct, price_estimate_2026_usd, price_estimate_2026_uah, set_code, \
    card_number, rarity_percentage, holo_foil_effect, card_subtype, primary_element, \
    market_price_2026, currency, release_period, set_name, origin_event, set_name_en, \
    set_name_ua, origin_event_en, origin_event_ua, card_subtype_en, card_subtype_ua, \
    flavor_text_uk, set_total_cards, rules_fixed, weaknesses_str, resistances_str, \
    retreat_cost, artist, regulation_mark, is_favorite, pokedex_numbers_json, evolves_from, \
    stage, level, variants_json, legalities_json, ancient_trait_json, prices_detailed_json";

const ACE_SPEC_SQL: &str = "(LOWER(COALESCE(rarity_name, '')) LIKE '%ace spec%' \
    OR (supertype IN ('Тренер', 'Trainer', 'Енергія', 'Energy') \
        AND COALESCE(name_en, '') NOT LIKE '%◇%' \
        AND (LOWER(COALESCE(rules_summary, '')) LIKE '%більше 1 карти ace spec%' \
             OR LOWER(COALESCE(rules_summary, '')) LIKE '%більше однієї карти ace spec%' \
             OR (LOWER(COALESCE(rules_summary, '')) LIKE '%більше ніж 1 карт%' \
                 AND LOWER(COALESCE(rules_summary, '')) LIKE '%ace spec%'))))";

const RULE_BOX_SQL: &str = "(\
    (supertype IN ('Покемон', 'Pokémon') AND (\
        LOWER(COALESCE(name_en, '')) LIKE '% ex' \
        OR LOWER(COALESCE(name_en, '')) LIKE '%-ex' \
        OR LOWER(COALESCE(name_en, '')) LIKE '%-gx' \
        OR LOWER(COALESCE(name_en, '')) LIKE '% gx' \
        OR (LOWER(COALESCE(name_en, '')) LIKE '% v' AND LOWER(COALESCE(name_en, '')) NOT LIKE 'unown %') \
        OR LOWER(COALESCE(name_en, '')) LIKE '% vmax' \
        OR LOWER(COALESCE(name_en, '')) LIKE '% vstar' \
        OR LOWER(COALESCE(name_en, '')) LIKE '%tag team%' \
        OR LOWER(COALESCE(name_en, '')) LIKE 'radiant %' \
        OR LOWER(COALESCE(name_en, '')) LIKE '%v-union%' \
        OR LOWER(COALESCE(name_en, '')) LIKE '% legend' \
        OR LOWER(COALESCE(name_en, '')) LIKE '%lv.x%' \
        OR LOWER(COALESCE(name_en, '')) LIKE '% break' \
        OR LOWER(COALESCE(card_subtype_en, '')) IN ('ex', 'gx', 'vmax', 'vstar', 'mega', 'tag team', 'lv.x', 'break', 'v-union', 'legend') \
        OR LOWER(COALESCE(card_subtype_ua, '')) IN ('ex', 'gx', 'vmax', 'vstar', 'mega', 'tag team', 'рівень x (lv.x)', 'break', 'v-union', 'легенда (legend)') \
        OR ((LOWER(COALESCE(card_subtype_en, '')) = 'v' OR LOWER(COALESCE(card_subtype_ua, '')) = 'v') AND LOWER(COALESCE(name_en, '')) NOT LIKE 'unown %') \
        OR stage IN ('VMAX', 'VSTAR', 'Мега-еволюція (MEGA)', 'V-UNION', 'Легенда (LEGEND)', 'Підвищення рівня (LV.X)', 'BREAK-еволюція') \
        OR LOWER(COALESCE(rarity_name, '')) = 'legend'\
    )) \
    OR COALESCE(name_en, '') LIKE '%◇%' \
    OR COALESCE(name_en, '') LIKE '%★%' \
    OR COALESCE(name_en, '') LIKE '%☆%' \
    OR LOWER(COALESCE(rarity_name, '')) LIKE '%ace spec%' \
    OR (supertype IN ('Тренер', 'Trainer', 'Енергія', 'Energy') \
        AND COALESCE(name_en, '') NOT LIKE '%◇%' \
        AND (LOWER(COALESCE(rules_summary, '')) LIKE '%більше 1 карти ace spec%' \
             OR LOWER(COALESCE(rules_summary, '')) LIKE '%більше однієї карти ace spec%' \
             OR (LOWER(COALESCE(rules_summary, '')) LIKE '%більше ніж 1 карт%' \
                 AND LOWER(COALESCE(rules_summary, '')) LIKE '%ace spec%')))\
)";

const SUPPORTER_SQL: &str = "(LOWER(COALESCE(card_subtype_en, '')) = 'supporter' \
    OR LOWER(COALESCE(card_subtype_ua, '')) LIKE '%підтримк%')";

const STADIUM_SQL: &str = "(LOWER(card_subtype_en) = 'stadium')";

const EXPANDED_BANNED_IDS: &[&str] = &[
    "sm12-83",
    "swsh2-22",
    "swsh10tg-TG02",
    "swsh45sv-SV013",
    "swshp-SWSH022",
    "xy7-75",
    "xy7-75a",
    "sm10-178",
    "sm115-60",
    "sm35-45",
    "bw5-62",
    "swsh8-21",
    "swsh8-246",
    "swsh2-165",
    "sm11-206",
    "bw3-67",
    "bw5-110",
    "xy6-77",
    "xy6-106",
    "sm6-83",
    "base6-69",
    "base6-99",
];

const GLC_BANNED_IDS: &[&str] = &[
    "xy4-93",
    "xy7-74",
    "sm7-133",
    "sma-SV85",
    "sm12-194",
    "sm12-265",
    "xy4-99",
    "xy4-118",
    "sm10-165",
    "sm11-205",
    "swsh2-174",
    "swsh2-209",
    "sm5-114",
    "sm35-45",
    "sm12-83",
    "swsh4-50",
    "swsh45-21",
];

const GLC_PRE_BW_SET_IDS: &[&str] = &[
    "base1", "base2", "base3", "base4", "base5", "base6", "basep", "bp", "gym1", "gym2", "neo1",
    "neo2", "neo3", "neo4", "ecard1", "ecard2", "ecard3", "ex1", "ex2", "ex3", "ex4", "ex5",
    "ex6", "ex7", "ex8", "ex9", "ex10", "ex11", "ex12", "ex13", "ex14", "ex15", "ex16", "dp1",
    "dp2", "dp3", "dp4", "dp5", "dp6", "dp7", "dpp", "pl1", "pl2", "pl3", "pl4", "hgss1", "hgss2",
    "hgss3", "hgss4", "hsp", "col1", "pop1", "pop2", "pop3", "pop4", "pop5", "pop6", "pop7",
    "pop8", "pop9", "np", "si1", "ru1", "tk1a", "tk1b", "tk2a", "tk2b", "cel25c", "me55c",
];

fn sql_quote_list(items: &[&str]) -> String {
    items
        .iter()
        .map(|s| format!("'{}'", s.replace('\'', "''")))
        .collect::<Vec<_>>()
        .join(", ")
}

fn canonical_card_name(name_en: &str) -> String {
    let mut s = name_en.trim().to_lowercase();
    while let Some(stripped) = s.strip_suffix(" δ") {
        s = stripped.trim_end().to_string();
    }
    if let Some(stripped) = s.strip_suffix('δ') {
        let trimmed = stripped.trim_end();
        if !trimmed.is_empty() {
            s = trimmed.to_string();
        }
    }
    if s.starts_with("professor's research") {
        return "professor's research".to_string();
    }
    if s.starts_with("boss's orders") {
        return "boss's orders".to_string();
    }
    s
}

fn normalize_evo_name(name: &str) -> String {
    let mut s = name.trim().to_lowercase();
    while let Some(stripped) = s.strip_suffix(" δ") {
        s = stripped.trim_end().to_string();
    }
    if let Some(stripped) = s.strip_suffix('δ') {
        let trimmed = stripped.trim_end();
        if !trimmed.is_empty() {
            s = trimmed.to_string();
        }
    }
    s = s
        .replace("nidoran♂", "nidoran ♂")
        .replace("nidoran♀", "nidoran ♀");
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn uk_elem_to_en_type(elem_uk: &str) -> Option<&'static str> {
    match elem_uk {
        "Вогонь" => Some("Fire"),
        "Вода" => Some("Water"),
        "Трава" => Some("Grass"),
        "Електрика" => Some("Lightning"),
        "Психіка" => Some("Psychic"),
        "Бій" => Some("Fighting"),
        "Темрява" => Some("Darkness"),
        "Метал" => Some("Metal"),
        "Дракон" => Some("Dragon"),
        "Безбарвний" => Some("Colorless"),
        "Фея" => Some("Fairy"),
        _ => None,
    }
}

fn uk_elem_to_basic_energy_en(elem_uk: &str, allow_fairy: bool) -> Option<&'static str> {
    match elem_uk {
        "Вогонь" => Some("fire"),
        "Вода" => Some("water"),
        "Трава" => Some("grass"),
        "Електрика" => Some("lightning"),
        "Психіка" => Some("psychic"),
        "Бій" => Some("fighting"),
        "Темрява" => Some("darkness"),
        "Метал" => Some("metal"),
        "Фея" if allow_fairy => Some("fairy"),
        _ => None,
    }
}

fn en_basic_energy_to_uk(en: &str) -> &'static str {
    match en {
        "fire" => "Вогонь",
        "water" => "Вода",
        "grass" => "Трава",
        "lightning" => "Електрика",
        "psychic" => "Психіка",
        "fighting" => "Бій",
        "darkness" => "Темрява",
        "metal" => "Метал",
        "fairy" => "Фея",
        _ => "Енергія",
    }
}

fn types_contains_en(types_raw: &str, en_type: &str) -> bool {
    let target = en_type.to_lowercase();
    types_raw
        .split([',', '[', ']', '"', '\''])
        .map(str::trim)
        .any(|tok| tok.eq_ignore_ascii_case(&target))
}

fn is_classic_shining_card(id: &str, name_en: &str, rarity_name: &str) -> bool {
    let low_n = name_en.trim().to_lowercase();
    if !low_n.starts_with("shining ") {
        return false;
    }
    let low_r = rarity_name.trim().to_lowercase();
    low_r == "rare shining"
        || id.starts_with("neo3-")
        || id.starts_with("neo4-")
        || id.starts_with("cel25c-66")
        || id == "me55c-106"
}

fn is_legend_card(subtype_en: &str, stage: &str, rarity_name: &str, name_en: &str) -> bool {
    subtype_en.eq_ignore_ascii_case("legend")
        || stage == "Легенда (LEGEND)"
        || rarity_name.eq_ignore_ascii_case("legend")
        || name_en.trim().to_lowercase().ends_with(" legend")
}

fn is_v_union_card(subtype_en: &str, stage: &str, name_en: &str) -> bool {
    subtype_en.eq_ignore_ascii_case("v-union")
        || stage == "V-UNION"
        || name_en.trim().to_lowercase().contains("v-union")
}

fn is_playable_basic_card(
    supertype: &str,
    stage: &str,
    evolves_from: &str,
    subtype_en: &str,
    rarity_name: &str,
    name_en: &str,
) -> bool {
    (supertype == "Покемон" || supertype == "Pokémon")
        && stage == "Базова стадія"
        && evolves_from.trim().is_empty()
        && !is_legend_card(subtype_en, stage, rarity_name, name_en)
        && !is_v_union_card(subtype_en, stage, name_en)
}

fn parse_attack_colored_costs(
    attacks_json: &str,
    allow_fairy: bool,
) -> (HashMap<&'static str, usize>, HashMap<&'static str, usize>) {
    let mut totals: HashMap<&'static str, usize> = HashMap::new();
    let mut max_per_attack: HashMap<&'static str, usize> = HashMap::new();

    let Ok(attacks) = serde_json::from_str::<Vec<serde_json::Value>>(attacks_json) else {
        return (totals, max_per_attack);
    };

    for atk in attacks {
        let Some(cost_arr) = atk.get("cost").and_then(|v| v.as_array()) else {
            continue;
        };
        let mut atk_counts: HashMap<&'static str, usize> = HashMap::new();
        for sym in cost_arr {
            let Some(raw) = sym.as_str() else {
                continue;
            };
            let key: Option<&'static str> = match raw.trim().to_lowercase().as_str() {
                "fire" => Some("fire"),
                "water" => Some("water"),
                "grass" => Some("grass"),
                "lightning" => Some("lightning"),
                "psychic" | "психокинез" => Some("psychic"),
                "fighting" => Some("fighting"),
                "darkness" => Some("darkness"),
                "metal" => Some("metal"),
                "fairy" if allow_fairy => Some("fairy"),
                _ => None,
            };
            if let Some(k) = key {
                *totals.entry(k).or_insert(0) += 1;
                *atk_counts.entry(k).or_insert(0) += 1;
            }
        }
        for (k, cnt) in atk_counts {
            let entry = max_per_attack.entry(k).or_insert(0);
            if cnt > *entry {
                *entry = cnt;
            }
        }
    }

    (totals, max_per_attack)
}

const ABILITY_SQL: &str = "(u_lower(rules_summary) LIKE '%здатність:%' \
    OR u_lower(rules_summary) LIKE '%здібність:%' \
    OR u_lower(rules_summary) LIKE '%поке-здібність:%' \
    OR u_lower(rules_summary) LIKE '%здатність покемона:%' \
    OR u_lower(rules_summary) LIKE '%поке-сила:%' \
    OR u_lower(rules_summary) LIKE '%поке-тіло:%' \
    OR u_lower(rules_summary) LIKE '%сила покемона:%' \
    OR u_lower(rules_summary) LIKE '%тіло покемона:%' \
    OR u_lower(rules_summary) LIKE '%ability:%' \
    OR u_lower(rules_summary) LIKE '%poké-power%' \
    OR u_lower(rules_summary) LIKE '%poké-body%')";

const CARD_NUM_NON_NUMERIC: i64 = 999_999_999;

fn normalize_search_text(s: &str) -> String {
    s.to_lowercase().replace(['’', 'ʼ', 'ʻ', '`'], "'")
}

fn extract_card_num_val(s: &str) -> i64 {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() && !bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i >= bytes.len() {
        return CARD_NUM_NON_NUMERIC;
    }
    let start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    s[start..i].parse::<i64>().unwrap_or(CARD_NUM_NON_NUMERIC)
}

fn register_sqlite_functions(conn: &Connection) -> Result<(), String> {
    let flags = rusqlite::functions::FunctionFlags::SQLITE_UTF8
        | rusqlite::functions::FunctionFlags::SQLITE_DETERMINISTIC;

    conn.create_scalar_function("u_lower", 1, flags, |ctx| {
        let s = match ctx.get_raw(0) {
            rusqlite::types::ValueRef::Null => String::new(),
            rusqlite::types::ValueRef::Text(b) => String::from_utf8_lossy(b).to_lowercase(),
            rusqlite::types::ValueRef::Integer(i) => i.to_string(),
            rusqlite::types::ValueRef::Real(r) => r.to_string(),
            rusqlite::types::ValueRef::Blob(_) => String::new(),
        };
        Ok(s)
    })
    .map_err(|e| e.to_string())?;

    conn.create_scalar_function("norm_text", 1, flags, |ctx| {
        let s = match ctx.get_raw(0) {
            rusqlite::types::ValueRef::Null => String::new(),
            rusqlite::types::ValueRef::Text(b) => {
                normalize_search_text(&String::from_utf8_lossy(b))
            }
            rusqlite::types::ValueRef::Integer(i) => i.to_string(),
            rusqlite::types::ValueRef::Real(r) => r.to_string(),
            rusqlite::types::ValueRef::Blob(_) => String::new(),
        };
        Ok(s)
    })
    .map_err(|e| e.to_string())?;

    conn.create_scalar_function("card_num_val", 1, flags, |ctx| {
        let num = match ctx.get_raw(0) {
            rusqlite::types::ValueRef::Null => CARD_NUM_NON_NUMERIC,
            rusqlite::types::ValueRef::Text(b) => {
                extract_card_num_val(&String::from_utf8_lossy(b))
            }
            rusqlite::types::ValueRef::Integer(i) => i,
            rusqlite::types::ValueRef::Real(r) => r as i64,
            rusqlite::types::ValueRef::Blob(_) => CARD_NUM_NON_NUMERIC,
        };
        Ok(num)
    })
    .map_err(|e| e.to_string())?;

    Ok(())
}

fn persist_favorites_json(db_path: &Path, ids: &[String]) {
    if let Some(parent) = db_path.parent() {
        let _ = fs::create_dir_all(parent);
        let fav_file = parent.join("guppy_favorites.json");
        if let Ok(json) = serde_json::to_string(ids) {
            let _ = fs::write(fav_file, json);
        }
    }
}

fn remove_db_wal_files(db_path: &Path) {
    let _ = fs::remove_file(db_path.with_extension("db-wal"));
    let _ = fs::remove_file(db_path.with_extension("db-shm"));
}

fn compute_db_stamp(db_path: &Path) -> String {
    fs::metadata(db_path)
        .map(|m| {
            let mtime = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            format!("{}-{}-{}", m.len(), mtime, env!("CARGO_PKG_VERSION"))
        })
        .unwrap_or_else(|_| env!("CARGO_PKG_VERSION").to_string())
}

fn evo_lookup_variants(norm_key: &str) -> Vec<String> {
    let mut out = vec![norm_key.to_string(), format!("{} δ", norm_key)];
    if norm_key.contains("nidoran ♂") {
        let compact = norm_key.replace("nidoran ♂", "nidoran♂");
        out.push(format!("{} δ", compact));
        out.push(compact);
    } else if norm_key.contains("nidoran ♀") {
        let compact = norm_key.replace("nidoran ♀", "nidoran♀");
        out.push(format!("{} δ", compact));
        out.push(compact);
    }
    out
}

fn fallback_user_data_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        std::env::var("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| std::env::temp_dir())
            .join("com.guppylm.widget")
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::env::var("HOME")
            .map(|h| PathBuf::from(h).join(".local/share/com.guppylm.widget"))
            .unwrap_or_else(|_| std::env::temp_dir().join("com.guppylm.widget"))
    }
}

fn find_bundled_db(resource_dir: Option<&Path>) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(res_dir) = resource_dir {
        candidates.push(res_dir.join("resources").join("guppylm_cards.db"));
        candidates.push(res_dir.join("guppylm_cards.db"));
    }
    if let Ok(exe_path) = std::env::current_exe()
        && let Some(exe_dir) = exe_path.parent()
    {
        candidates.push(exe_dir.join("resources").join("guppylm_cards.db"));
        candidates.push(exe_dir.join("guppylm_cards.db"));
        candidates.push(exe_dir.join("../lib/GuppyCard Widget/resources/guppylm_cards.db"));
        candidates.push(exe_dir.join("../lib/guppy-widget/resources/guppylm_cards.db"));
        candidates.push(exe_dir.join("../share/GuppyCard Widget/resources/guppylm_cards.db"));
    }
    candidates.push(PathBuf::from("src-tauri/resources/guppylm_cards.db"));
    candidates.push(PathBuf::from("resources/guppylm_cards.db"));

    candidates.into_iter().find(|p| p.is_file())
}

fn read_existing_favorites(db_path: &Path) -> Vec<String> {
    let Ok(conn) = Connection::open(db_path) else {
        return Vec::new();
    };
    let _ = conn.busy_timeout(Duration::from_secs(5));
    let Ok(mut stmt) = conn.prepare("SELECT id FROM cards WHERE is_favorite = 1") else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else {
        return Vec::new();
    };
    rows.flatten().collect()
}

fn restore_favorites(db_path: &Path, fav_ids: &[String]) {
    if fav_ids.is_empty() {
        return;
    }
    let Ok(conn) = Connection::open(db_path) else {
        return;
    };
    let _ = conn.busy_timeout(Duration::from_secs(5));
    ensure_favorite_column(&conn);
    if conn.execute_batch("BEGIN IMMEDIATE;").is_ok() {
        if let Ok(mut stmt) = conn.prepare("UPDATE cards SET is_favorite = 1 WHERE id = ?1") {
            for id in fav_ids {
                let _ = stmt.execute([id]);
            }
        }
        let _ = conn.execute_batch("COMMIT;");
    }
    persist_favorites_json(db_path, fav_ids);
}

fn is_valid_db_file(path: &Path) -> bool {
    path.is_file()
        && fs::metadata(path)
            .map(|m| m.len() > 4096)
            .unwrap_or(false)
}

fn configure_db_once(db_path: &Path) {
    if !is_valid_db_file(db_path) {
        return;
    }
    if let Ok(conn) = Connection::open(db_path) {
        let _ = conn.busy_timeout(Duration::from_secs(5));
        let _ = conn.execute_batch("PRAGMA journal_mode = WAL;");
        ensure_favorite_column(&conn);
    }
}

fn init_db_path(app: &tauri::App) -> PathBuf {
    if let Some(p) = DB_PATH.get() {
        return p.clone();
    }

    let resolved = (|| {
        if let Ok(env_path) = std::env::var("GUPPY_DB_PATH") {
            let p = PathBuf::from(env_path.trim());
            if !p.as_os_str().is_empty() && is_valid_db_file(&p) {
                return p;
            }
        }

        let user_data_dir = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| fallback_user_data_dir());
        let user_db = user_data_dir.join("guppylm_cards.db");
        let stamp_file = user_data_dir.join(".guppy_db_stamp");
        let res_dir = app.path().resource_dir().ok();
        let bundled_db = find_bundled_db(res_dir.as_deref());

        if let Some(ref bdb) = bundled_db {
            HAS_BUNDLED_DB.store(true, Ordering::SeqCst);
            let stamp = compute_db_stamp(bdb);

            if !is_valid_db_file(&user_db) {
                if fs::create_dir_all(&user_data_dir).is_ok() {
                    remove_db_wal_files(&user_db);
                    if fs::copy(bdb, &user_db).is_ok() {
                        let _ = fs::write(&stamp_file, &stamp);
                        return user_db;
                    }
                }
                return bdb.clone();
            }

            let cur_stamp = fs::read_to_string(&stamp_file).unwrap_or_default();
            if cur_stamp.trim() != stamp {
                let favs = read_existing_favorites(&user_db);
                remove_db_wal_files(&user_db);
                if fs::copy(bdb, &user_db).is_ok() {
                    restore_favorites(&user_db, &favs);
                    let _ = fs::write(&stamp_file, &stamp);
                }
            }
            return user_db;
        }

        user_db
    })();

    configure_db_once(&resolved);
    let _ = DB_PATH.set(resolved.clone());
    resolved
}

fn get_db_path() -> PathBuf {
    if let Some(p) = DB_PATH.get() {
        return p.clone();
    }
    if let Ok(env_path) = std::env::var("GUPPY_DB_PATH") {
        let p = PathBuf::from(env_path.trim());
        if !p.as_os_str().is_empty() && is_valid_db_file(&p) {
            return p;
        }
    }
    let user_db = fallback_user_data_dir().join("guppylm_cards.db");
    if is_valid_db_file(&user_db) {
        return user_db;
    }
    find_bundled_db(None).unwrap_or(user_db)
}

fn open_db_at(path: &Path) -> Result<Connection, String> {
    if !is_valid_db_file(path) {
        return Err("LOCAL_DB_NOT_INSTALLED".to_string());
    }
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(|e| e.to_string())?;
    register_sqlite_functions(&conn)?;
    Ok(conn)
}

fn open_db() -> Result<Connection, String> {
    open_db_at(&get_db_path())
}

#[derive(Serialize, Deserialize, Debug)]
pub struct PokemonCard {
    pub id: String,
    pub name_en: Option<String>,
    pub name_uk: Option<String>,
    pub attacks_json: Option<String>,
    pub rules_summary: Option<String>,
    pub image_base64: Option<String>,
    pub back_image_base64: Option<String>,
    pub all_meta: HashMap<String, serde_json::Value>,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct SearchItem {
    pub id: String,
    pub label: String,
}

#[derive(Serialize, Deserialize, Debug, Default, Clone)]
pub struct CardFilter {
    pub date_from: Option<String>, // YYYY-MM
    pub date_to: Option<String>,   // YYYY-MM
    #[serde(default)]
    pub supertypes: Vec<String>,
    pub sets: Vec<String>,
    pub origins: Vec<String>,
    pub eras: Vec<String>,
    pub subtypes: Vec<String>,
    pub elements: Vec<String>,
    pub rarities: Vec<String>,
    pub foils: Vec<String>,
    pub artists: Vec<String>,
    #[serde(default)]
    pub stages: Vec<String>,
    #[serde(default)]
    pub variants: Vec<String>,
    #[serde(default)]
    pub legalities: Vec<String>,
    #[serde(default)]
    pub dex_number: Option<String>,
    #[serde(default)]
    pub game_rules: Vec<String>,
    #[serde(default)]
    pub reg_marks: Vec<String>,
    pub only_favorites: bool,
    pub sort_by: Option<String>, // rarity_asc, rarity_desc, price_asc, price_desc, num_asc, num_desc
}

#[derive(Serialize, Deserialize, Debug)]
pub struct FilterOptions {
    pub supertypes: Vec<String>,
    pub sets: Vec<String>,
    pub origins: Vec<String>,
    pub eras: Vec<String>,
    pub subtypes: Vec<String>,
    pub elements: Vec<String>,
    pub rarities: Vec<String>,
    pub foils: Vec<String>,
    pub artists: Vec<String>,
    pub stages: Vec<String>,
    pub variants: Vec<String>,
    pub legalities: Vec<String>,
    pub game_rules: Vec<String>,
    pub reg_marks: Vec<String>,
    pub min_ym: String,
    pub max_ym: String,
    pub favorites_count: i64,
}

#[derive(Deserialize, Default)]
pub struct DeckGenRequest {
    pub mode_id: String,
    pub element: Option<String>,
    pub year_from: Option<i32>,
    pub year_to: Option<i32>,
    pub archetype: Option<String>,
    pub prefer_favorites: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct DeckEntry {
    pub card_id: String,
    pub count: usize,
    pub name_uk: String,
    pub name_en: String,
    pub category: String, // "pokemon" | "trainer" | "energy"
    pub subtype: String,
    pub element: String,
    pub set_info: String,
}

#[derive(Serialize, Debug)]
pub struct GeneratedDeckResult {
    pub mode_id: String,
    pub total_cards: usize,
    pub pokemon_count: usize,
    pub trainer_count: usize,
    pub energy_count: usize,
    pub chosen_element: String,
    pub entries: Vec<DeckEntry>,
}

fn ensure_favorite_column(conn: &Connection) {
    let _ = conn.execute(
        "ALTER TABLE cards ADD COLUMN is_favorite INTEGER DEFAULT 0",
        [],
    );
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn default_back_data_url() -> String {
    DEFAULT_BACK_DATA_URL
        .get_or_init(|| {
            const DEFAULT_BACK_BYTES: &[u8] = include_bytes!("../assets/backs/card_back.webp");
            format!("data:image/webp;base64,{}", base64_encode(DEFAULT_BACK_BYTES))
        })
        .clone()
}

fn resolve_card_image(card_id: &str, raw_val: Option<&str>) -> Option<String> {
    if let Some(r) = raw_val {
        let clean = r.trim();
        if clean.starts_with("data:image")
            || clean.starts_with("http://")
            || clean.starts_with("https://")
        {
            return Some(clean.to_string());
        }
    }

    if let Ok(img_dir) = std::env::var("GUPPY_IMAGES_DIR") {
        let base = Path::new(img_dir.trim());
        if base.is_dir() {
            for ext in ["png", "webp", "jpg", "jpeg"] {
                let p = base.join(format!("{}.{}", card_id, ext));
                if p.is_file()
                    && let Ok(bytes) = fs::read(&p)
                {
                    let mime = match ext {
                        "jpg" | "jpeg" => "image/jpeg",
                        "webp" => "image/webp",
                        _ => "image/png",
                    };
                    return Some(format!("data:{};base64,{}", mime, base64_encode(&bytes)));
                }
            }
        }
    }

    if let Some(cached) = offline_cache::read_cached_image_data_url(card_id) {
        return Some(cached);
    }

    if let Some((set_code, card_num)) = card_id.rsplit_once('-') {
        let clean_num = card_num.split('/').next().unwrap_or("").trim();
        if !set_code.is_empty() && !clean_num.is_empty() {
            if offline_cache::is_no_scan_set(set_code) {
                return Some(default_back_data_url());
            }
            if offline_cache::direct_tcgdex_set(set_code).is_some()
                && let Some(first) = offline_cache::build_tcgdex_image_candidates(set_code, clean_num)
                    .into_iter()
                    .next()
            {
                return Some(first);
            }
            return Some(format!(
                "https://images.pokemontcg.io/{}/{}_hires.png",
                set_code, clean_num
            ));
        }
    }

    None
}

fn query_card_by_sql(
    conn: &Connection,
    sql: &str,
    params: Vec<SqlValue>,
) -> Result<PokemonCard, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mut rows = stmt
        .query(params_from_iter(params))
        .map_err(|e| e.to_string())?;

    if let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let mut all_meta = HashMap::new();
        let mut blob_img: Option<String> = None;
        let column_count = row.as_ref().column_count();

        for i in 0..column_count {
            let col_name = row
                .as_ref()
                .column_name(i)
                .map_err(|e| e.to_string())?
                .to_string();
            let val_ref = row.get_ref(i).map_err(|e| e.to_string())?;
            let is_heavy_unused = matches!(
                col_name.as_str(),
                "layout_json"
                    | "image_raw"
                    | "image_raw_path"
                    | "image_clean_path"
                    | "image_back_path"
            );

            let json_val = match val_ref {
                rusqlite::types::ValueRef::Null => {
                    if is_heavy_unused {
                        continue;
                    }
                    serde_json::Value::Null
                }
                rusqlite::types::ValueRef::Integer(v) => serde_json::Value::from(v),
                rusqlite::types::ValueRef::Real(v) => serde_json::Value::from(v),
                rusqlite::types::ValueRef::Text(v) => {
                    let s = String::from_utf8_lossy(v).to_string();
                    if is_heavy_unused && s.trim().is_empty() {
                        continue;
                    }
                    serde_json::Value::String(s)
                }
                rusqlite::types::ValueRef::Blob(v) => {
                    let b = format!("data:image/png;base64,{}", base64_encode(v));
                    if col_name == "image_raw" {
                        blob_img = Some(b.clone());
                    }
                    serde_json::Value::String(b)
                }
            };
            all_meta.insert(col_name, json_val);
        }

        let id = all_meta
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let name_en = all_meta
            .get("name_en")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let name_uk = all_meta
            .get("name_uk")
            .or_else(|| all_meta.get("name_ua"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let attacks_json = all_meta
            .get("attacks_json")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let rules_summary = all_meta
            .get("rules_summary")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        let raw_img_val = all_meta
            .get("image_raw")
            .or_else(|| all_meta.get("image_raw_path"))
            .or_else(|| all_meta.get("image_clean_path"))
            .and_then(|v| v.as_str());

        let image_base64 = blob_img.or_else(|| resolve_card_image(&id, raw_img_val));
        let back_image_base64 = Some(default_back_data_url());

        Ok(PokemonCard {
            id,
            name_en,
            name_uk,
            attacks_json,
            rules_summary,
            image_base64,
            back_image_base64,
            all_meta,
        })
    } else {
        Err("За заданими фільтрами карток не знайдено".to_string())
    }
}

fn build_filter_where(filter: &CardFilter) -> (String, Vec<SqlValue>) {
    let mut clauses: Vec<String> = Vec::new();
    let mut params: Vec<SqlValue> = Vec::new();

    if filter.only_favorites {
        clauses.push("is_favorite = 1".to_string());
    }

    if let Some(ref df) = filter.date_from {
        let clean = df.trim().replace('-', "/");
        if !clean.is_empty() {
            let bound = if clean.len() == 7 {
                format!("{}/01", clean)
            } else if clean.len() == 4 {
                format!("{}/01/01", clean)
            } else {
                clean
            };
            clauses.push("release_date >= ?".to_string());
            params.push(SqlValue::Text(bound));
        }
    }

    if let Some(ref dt) = filter.date_to {
        let clean = dt.trim().replace('-', "/");
        if !clean.is_empty() {
            let bound = if clean.len() == 7 {
                format!("{}/31", clean)
            } else if clean.len() == 4 {
                format!("{}/12/31", clean)
            } else {
                clean
            };
            clauses.push("release_date <= ?".to_string());
            params.push(SqlValue::Text(bound));
        }
    }

    let add_in_clause = |col_expr: &str,
                         items: &[String],
                         clauses: &mut Vec<String>,
                         params: &mut Vec<SqlValue>| {
        if !items.is_empty() {
            let placeholders = vec!["?"; items.len()].join(", ");
            clauses.push(format!("{} IN ({})", col_expr, placeholders));
            for it in items {
                params.push(SqlValue::Text(it.clone()));
            }
        }
    };

    add_in_clause("supertype", &filter.supertypes, &mut clauses, &mut params);
    add_in_clause("set_name_ua", &filter.sets, &mut clauses, &mut params);
    add_in_clause(
        "COALESCE(origin_event_ua, origin_event_en)",
        &filter.origins,
        &mut clauses,
        &mut params,
    );
    add_in_clause("season_era", &filter.eras, &mut clauses, &mut params);
    add_in_clause(
        "COALESCE(card_subtype_ua, card_subtype_en)",
        &filter.subtypes,
        &mut clauses,
        &mut params,
    );
    add_in_clause(
        "primary_element",
        &filter.elements,
        &mut clauses,
        &mut params,
    );
    add_in_clause("rarity_name", &filter.rarities, &mut clauses, &mut params);
    add_in_clause("holo_foil_effect", &filter.foils, &mut clauses, &mut params);
    add_in_clause("artist", &filter.artists, &mut clauses, &mut params);
    add_in_clause("stage", &filter.stages, &mut clauses, &mut params);

    if !filter.variants.is_empty() {
        let mut v_clauses = Vec::new();
        for v in &filter.variants {
            let key = match v.as_str() {
                "Normal (Звичайна)" => Some("normal"),
                "Holo (Голографічна)" => Some("holo"),
                "Reverse Holo (Реверс)" => Some("reverse"),
                "1st Edition (1-ше видання)" => Some("firstEdition"),
                _ => None,
            };
            if let Some(k) = key {
                v_clauses.push(format!("variants_json LIKE '%\"{}\": true%'", k));
            }
        }
        if !v_clauses.is_empty() {
            clauses.push(format!("({})", v_clauses.join(" OR ")));
        }
    }

    if !filter.legalities.is_empty() {
        let mut l_clauses = Vec::new();
        for l in &filter.legalities {
            match l.as_str() {
                "Standard (Стандарт)" => {
                    l_clauses.push(
                        "(REPLACE(LOWER(legalities_json), ' ', '') LIKE '%\"standard\":true%' OR REPLACE(LOWER(legalities_json), ' ', '') LIKE '%\"standard\":\"legal\"%')"
                            .to_string(),
                    );
                }
                "Expanded (Розширений)" => {
                    l_clauses.push(format!(
                        "((REPLACE(LOWER(legalities_json), ' ', '') LIKE '%\"expanded\":true%' OR REPLACE(LOWER(legalities_json), ' ', '') LIKE '%\"expanded\":\"legal\"%') AND id NOT IN ({}))",
                        sql_quote_list(EXPANDED_BANNED_IDS)
                    ));
                }
                "Unlimited (Без обмежень)" => {
                    l_clauses.push(
                        "(REPLACE(LOWER(legalities_json), ' ', '') NOT LIKE '%\"unlimited\":false%' AND REPLACE(LOWER(legalities_json), ' ', '') NOT LIKE '%\"unlimited\":\"banned\"%')"
                            .to_string(),
                    );
                }
                _ => {}
            }
        }
        if !l_clauses.is_empty() {
            clauses.push(format!("({})", l_clauses.join(" OR ")));
        }
    }

    if let Some(ref dex) = filter.dex_number {
        let clean_dex = dex.trim().trim_start_matches('#').trim();
        if let Ok(num) = clean_dex.parse::<u32>() {
            let n = num.to_string();
            clauses.push(format!(
                "(pokedex_numbers_json LIKE '%[{}]' OR pokedex_numbers_json LIKE '%[{},%' OR pokedex_numbers_json LIKE '%, {}]' OR pokedex_numbers_json LIKE '%, {},%')",
                n, n, n, n
            ));
        }
    }

    add_in_clause(
        "regulation_mark",
        &filter.reg_marks,
        &mut clauses,
        &mut params,
    );

    if !filter.game_rules.is_empty() {
        let mut r_clauses = Vec::new();
        for rule in &filter.game_rules {
            match rule.as_str() {
                "Формат GLC (без Rule Box)" => {
                    r_clauses.push(format!(
                        "(NOT {} AND id NOT IN ({}) AND LOWER(TRIM(COALESCE(name_en, ''))) NOT LIKE '%double colorless energy%' AND LOWER(TRIM(COALESCE(name_en, ''))) NOT IN ('dimension valley', 'forest of giant plants', 'hiker', 'island challenge amulet', 'lysandre''s trump card', 'chip-chip ice axe', 'pokémon research lab', 'pokemon research lab', 'twin energy'))",
                        RULE_BOX_SQL,
                        sql_quote_list(GLC_BANNED_IDS)
                    ));
                }
                "Звичайні (1 приз, без Rule Box)" => {
                    r_clauses.push(format!(
                        "(supertype IN ('Покемон', 'Pokémon') AND NOT {})",
                        RULE_BOX_SQL
                    ));
                }
                "Мульти-призові (2–3 карти призу: ex/V/GX)"
                | "Багатопризові (EX / GX / V / VMAX / ex)" => {
                    r_clauses.push(
                        "(supertype IN ('Покемон', 'Pokémon') AND (\
                            LOWER(COALESCE(name_en, '')) LIKE '% ex' \
                            OR LOWER(COALESCE(name_en, '')) LIKE '%-ex' \
                            OR LOWER(COALESCE(name_en, '')) LIKE '%-gx' \
                            OR LOWER(COALESCE(name_en, '')) LIKE '% gx' \
                            OR (LOWER(COALESCE(name_en, '')) LIKE '% v' AND LOWER(COALESCE(name_en, '')) NOT LIKE 'unown %') \
                            OR LOWER(COALESCE(name_en, '')) LIKE '% vmax' \
                            OR LOWER(COALESCE(name_en, '')) LIKE '% vstar' \
                            OR LOWER(COALESCE(name_en, '')) LIKE '%tag team%' \
                            OR LOWER(COALESCE(card_subtype_en, '')) IN ('ex', 'gx', 'vmax', 'vstar', 'mega', 'tag team', 'v-union', 'legend') \
                            OR ((LOWER(COALESCE(card_subtype_en, '')) = 'v' OR LOWER(COALESCE(card_subtype_ua, '')) = 'v') AND LOWER(COALESCE(name_en, '')) NOT LIKE 'unown %') \
                            OR stage IN ('VMAX', 'VSTAR', 'Мега-еволюція (MEGA)', 'V-UNION', 'Легенда (LEGEND)')))"
                            .to_string(),
                    );
                }
                "Ліміт 1 на колоду (ACE SPEC / Radiant / Prism)" => {
                    r_clauses.push(format!(
                        "(LOWER(COALESCE(name_en, '')) LIKE 'radiant %' \
                          OR COALESCE(name_en, '') LIKE '%◇%' \
                          OR COALESCE(name_en, '') LIKE '%★%' \
                          OR COALESCE(name_en, '') LIKE '%☆%' \
                          OR {})",
                        ACE_SPEC_SQL
                    ));
                }
                "Покемони зі Здібністю (Ability)" => {
                    r_clauses.push(format!(
                        "(supertype IN ('Покемон', 'Pokémon') AND {})",
                        ABILITY_SQL
                    ));
                }
                "Безкоштовний відступ (Retreat = 0)" => {
                    r_clauses.push(
                        "(supertype IN ('Покемон', 'Pokémon') AND CAST(COALESCE(NULLIF(TRIM(retreat_cost), ''), '-1') AS INTEGER) = 0)"
                            .to_string(),
                    );
                }
                "Тренери: Підтримка (Supporter, 1 за хід)" => {
                    r_clauses.push(format!(
                        "(supertype IN ('Тренер', 'Trainer') AND {})",
                        SUPPORTER_SQL
                    ));
                }
                "Тренери: Предмети та Інструменти (без ліміту)" => {
                    r_clauses.push(format!(
                        "(supertype IN ('Тренер', 'Trainer') AND NOT {} AND NOT {})",
                        SUPPORTER_SQL, STADIUM_SQL
                    ));
                }
                "Тренери: Стадіони (Stadium)" => {
                    r_clauses.push(format!(
                        "(supertype IN ('Тренер', 'Trainer') AND {})",
                        STADIUM_SQL
                    ));
                }
                _ => {}
            }
        }
        if !r_clauses.is_empty() {
            clauses.push(format!("({})", r_clauses.join(" OR ")));
        }
    }

    if clauses.is_empty() {
        ("1=1".to_string(), params)
    } else {
        (clauses.join(" AND "), params)
    }
}

fn build_order_by(sort_by: &Option<String>) -> &'static str {
    match sort_by.as_deref() {
        Some("rarity_asc") => "rarity_rate_pct ASC, id ASC",
        Some("rarity_desc") => "rarity_rate_pct DESC, id ASC",
        Some("price_asc") => "price_estimate_2026_uah ASC",
        Some("price_desc") => "price_estimate_2026_uah DESC",
        Some("num_asc") => "card_num_val(card_number) ASC, card_number ASC, id ASC",
        Some("num_desc") => {
            "CASE WHEN card_num_val(card_number) = 999999999 THEN -1 ELSE card_num_val(card_number) END DESC, card_number DESC, id ASC"
        }
        _ => "RANDOM()",
    }
}

fn distinct_strings(conn: &Connection, sql: &str) -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(mut stmt) = conn.prepare(sql)
        && let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0))
    {
        for r in rows.flatten() {
            let clean = r.trim().to_string();
            if !clean.is_empty() && clean != "None" && clean != "null" {
                out.push(clean);
            }
        }
    }
    out
}

fn search_cards_in_conn(
    conn: &Connection,
    query: &str,
    filter: Option<CardFilter>,
) -> Result<Vec<SearchItem>, String> {
    let q_norm = normalize_search_text(query.trim());
    let active_filter = filter.unwrap_or_default();
    let (filter_where, mut params) = build_filter_where(&active_filter);

    let order_sql = build_order_by(&active_filter.sort_by);
    let final_order = if order_sql == "RANDOM()" {
        "id ASC"
    } else {
        order_sql
    };

    let sql = if q_norm.is_empty() {
        format!(
            "SELECT id, name_en, name_uk, card_number, is_favorite
             FROM cards
             WHERE ({})
             ORDER BY {}
             LIMIT 60",
            filter_where, final_order
        )
    } else {
        for _ in 0..4 {
            params.push(SqlValue::Text(q_norm.clone()));
        }
        format!(
            "SELECT id, name_en, name_uk, card_number, is_favorite
             FROM cards
             WHERE ({})
               AND (INSTR(norm_text(id), ?) > 0
                    OR INSTR(norm_text(name_en), ?) > 0
                    OR INSTR(norm_text(name_uk), ?) > 0
                    OR INSTR(norm_text(card_number), ?) > 0)
             ORDER BY {}
             LIMIT 60",
            filter_where, final_order
        )
    };

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let mut rows = stmt
        .query(params_from_iter(params))
        .map_err(|e| e.to_string())?;

    let mut results = Vec::with_capacity(60);
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let id: String = row.get(0).map_err(|e| e.to_string())?;
        let name_en: Option<String> = row.get(1).map_err(|e| e.to_string())?;
        let title_ua: Option<String> = row.get(2).map_err(|e| e.to_string())?;
        let num: Option<String> = row.get(3).map_err(|e| e.to_string())?;
        let is_fav: i64 = row.get(4).map_err(|e| e.to_string())?;

        let star = if is_fav == 1 { "⭐ " } else { "" };
        let main_title = title_ua
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| name_en.clone().unwrap_or_default());
        let en_sub = match name_en {
            Some(ref en) if en != &main_title => format!(" ({})", en),
            _ => String::new(),
        };
        let num_info = num
            .filter(|n| !n.is_empty() && n != "None")
            .map(|n| format!(" #{}", n))
            .unwrap_or_default();

        results.push(SearchItem {
            id: id.clone(),
            label: format!("{}{}{}{} [{}]", star, main_title, en_sub, num_info, id),
        });
    }
    Ok(results)
}

fn generate_deck_in_conn(
    conn: &Connection,
    req: DeckGenRequest,
) -> Result<GeneratedDeckResult, String> {
    let mode = req.mode_id.to_lowercase();
    let target_total: usize = if mode == "prerelease" { 40 } else { 60 };
    let is_glc = mode == "glc";
    let is_prerelease = mode == "prerelease";
    let allow_fairy_energy = mode != "standard" && !is_prerelease;
    let max_copies_default: usize = if is_glc {
        1
    } else if is_prerelease {
        40
    } else {
        4
    };

    let archetype = req
        .archetype
        .clone()
        .unwrap_or_else(|| "balanced".to_string())
        .to_lowercase();
    let (target_poke, target_trainer, _target_energy): (usize, usize, usize) = if is_prerelease {
        (14, 12, 14)
    } else {
        match archetype.as_str() {
            "aggro" => (18, 28, 14),
            "evolution" => (18, 30, 12),
            _ => (15, 31, 14),
        }
    };

    let mut format_clauses: Vec<String> = Vec::new();
    if mode == "standard" || is_prerelease {
        format_clauses.push(
            "(REPLACE(LOWER(COALESCE(legalities_json, '')), ' ', '') LIKE '%\"standard\":true%' OR REPLACE(LOWER(COALESCE(legalities_json, '')), ' ', '') LIKE '%\"standard\":\"legal\"%')"
                .to_string(),
        );
        format_clauses.push(
            "(COALESCE(regulation_mark, '') IN ('H', 'I', 'J') OR supertype IN ('Тренер', 'Trainer', 'Енергія', 'Energy'))"
                .to_string(),
        );
        format_clauses.push(
            "LOWER(TRIM(COALESCE(name_en, ''))) NOT IN ('fairy energy', 'basic fairy energy')"
                .to_string(),
        );
    } else if mode == "expanded" {
        format_clauses.push(
            "(REPLACE(LOWER(COALESCE(legalities_json, '')), ' ', '') LIKE '%\"expanded\":true%' OR REPLACE(LOWER(COALESCE(legalities_json, '')), ' ', '') LIKE '%\"expanded\":\"legal\"%')"
                .to_string(),
        );
        format_clauses.push(format!(
            "id NOT IN ({})",
            sql_quote_list(EXPANDED_BANNED_IDS)
        ));
    } else if is_glc {
        format_clauses.push(format!(
            "((release_year >= 2011 AND LOWER(set_id) NOT IN ({})) OR (supertype IN ('Енергія', 'Energy', 'Тренер', 'Trainer') AND REPLACE(LOWER(legalities_json), ' ', '') LIKE '%\"expanded\":true%'))",
            sql_quote_list(GLC_PRE_BW_SET_IDS)
        ));
        format_clauses.push(format!("id NOT IN ({})", sql_quote_list(GLC_BANNED_IDS)));
        format_clauses.push(
            "LOWER(TRIM(COALESCE(name_en, ''))) NOT LIKE '%double colorless energy%'".to_string(),
        );
        format_clauses.push(
            "LOWER(TRIM(COALESCE(name_en, ''))) NOT IN ('dimension valley', 'forest of giant plants', 'hiker', 'island challenge amulet', 'lysandre''s trump card', 'chip-chip ice axe', 'pokémon research lab', 'pokemon research lab', 'twin energy')"
                .to_string(),
        );
    }

    let forbid_rule_box = is_glc || archetype == "no_rulebox";
    if forbid_rule_box {
        format_clauses.push(format!("NOT {}", RULE_BOX_SQL));
    }

    let format_where = if format_clauses.is_empty() {
        "1=1".to_string()
    } else {
        format_clauses.join(" AND ")
    };

    let mut common_clauses = format_clauses.clone();
    let mut year_params: Vec<SqlValue> = Vec::new();
    if let Some(yf) = req.year_from
        && yf > 1990
    {
        common_clauses.push("release_year >= ?".into());
        year_params.push(SqlValue::Integer(yf as i64));
    }
    if let Some(yt) = req.year_to
        && yt > 1990
    {
        common_clauses.push("release_year <= ?".into());
        year_params.push(SqlValue::Integer(yt as i64));
    }
    let common_where = if common_clauses.is_empty() {
        "1=1".to_string()
    } else {
        common_clauses.join(" AND ")
    };
    let has_year_filter = !year_params.is_empty();

    let next_rand_usize = || -> usize {
        let sql_rand = conn
            .query_row("SELECT ABS(RANDOM())", [], |r| r.get::<_, i64>(0))
            .unwrap_or(0) as u64;
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as u64;
        let pid = std::process::id() as u64;
        let mixed = sql_rand ^ nanos.rotate_left(17) ^ pid.wrapping_mul(0x9E37_79B9_7F4A_7C15);
        mixed as usize
    };

    let mut chosen_elem = req.element.clone().unwrap_or_default().trim().to_string();
    if chosen_elem.is_empty() || chosen_elem == "auto" {
        let elem_pool = [
            "Вогонь",
            "Вода",
            "Трава",
            "Електрика",
            "Психіка",
            "Бій",
            "Темрява",
            "Метал",
        ];
        chosen_elem = elem_pool[next_rand_usize() % elem_pool.len()].to_string();
    }

    let order_prefix = if req.prefer_favorites {
        "is_favorite DESC, RANDOM()"
    } else {
        "RANDOM()"
    };

    #[derive(Clone)]
    struct RawCandidate {
        id: String,
        name_uk: String,
        name_en: String,
        supertype: String,
        subtype_en: String,
        subtype_ua: String,
        stage: String,
        element: String,
        types: String,
        set_info: String,
        rules_summary: String,
        rarity_name: String,
        evolves_from: String,
        attacks_json: String,
        is_favorite: bool,
    }

    let fetch_candidates = |base_where: &str,
                            base_params: &[SqlValue],
                            extra_where: &str,
                            extra_params: &[SqlValue]|
     -> Vec<RawCandidate> {
        let sql = format!(
            "SELECT id, COALESCE(name_uk, name_en, ''), COALESCE(name_en, ''), \
                    COALESCE(supertype, ''), COALESCE(card_subtype_en, ''), \
                    COALESCE(card_subtype_ua, card_subtype_en, ''), COALESCE(stage, ''), \
                    COALESCE(primary_element, ''), COALESCE(types, ''), \
                    COALESCE(set_name_ua, set_name_en, '') || ' #' || COALESCE(card_number, ''), \
                    COALESCE(rules_summary, ''), COALESCE(rarity_name, ''), \
                    COALESCE(evolves_from, ''), COALESCE(attacks_json, '[]'), \
                    is_favorite \
             FROM cards WHERE ({}) AND ({}) ORDER BY {}",
            base_where, extra_where, order_prefix
        );
        let mut all_params = Vec::with_capacity(base_params.len() + extra_params.len());
        all_params.extend_from_slice(base_params);
        all_params.extend_from_slice(extra_params);

        let mut list = Vec::new();
        if let Ok(mut stmt) = conn.prepare(&sql)
            && let Ok(rows) = stmt.query_map(params_from_iter(all_params), |r| {
                Ok(RawCandidate {
                    id: r.get(0)?,
                    name_uk: r.get(1)?,
                    name_en: r.get(2)?,
                    supertype: r.get(3)?,
                    subtype_en: r.get(4)?,
                    subtype_ua: r.get(5)?,
                    stage: r.get(6)?,
                    element: r.get(7)?,
                    types: r.get(8)?,
                    set_info: r.get(9)?,
                    rules_summary: r.get(10)?,
                    rarity_name: r.get(11)?,
                    evolves_from: r.get(12)?,
                    attacks_json: r.get(13)?,
                    is_favorite: r.get::<_, i64>(14).unwrap_or(0) == 1,
                })
            })
        {
            for item in rows.flatten() {
                list.push(item);
            }
        }
        list
    };

    struct DeckBuildState {
        max_copies_default: usize,
        entries: Vec<DeckEntry>,
        name_counts: HashMap<String, usize>,
        placed_evo_counts: HashMap<String, usize>,
        placed_evo_order: Vec<String>,
        placed_evo_children: HashMap<String, usize>,
        placed_card_meta: HashMap<String, RawCandidate>,
        playable_basic_count: usize,
        ace_spec_used: bool,
        radiant_used: bool,
        gold_star_used: bool,
        prism_used: std::collections::HashSet<String>,
        classic_shining_used: std::collections::HashSet<String>,
    }

    impl DeckBuildState {
        fn new(max_copies_default: usize) -> Self {
            Self {
                max_copies_default,
                entries: Vec::new(),
                name_counts: HashMap::new(),
                placed_evo_counts: HashMap::new(),
                placed_evo_order: Vec::new(),
                placed_evo_children: HashMap::new(),
                placed_card_meta: HashMap::new(),
                playable_basic_count: 0,
                ace_spec_used: false,
                radiant_used: false,
                gold_star_used: false,
                prism_used: std::collections::HashSet::new(),
                classic_shining_used: std::collections::HashSet::new(),
            }
        }

        fn is_one_per_deck(c: &RawCandidate) -> (bool, bool, bool, bool, bool) {
            let low_n = c.name_en.trim().to_lowercase();
            let low_r = c.rules_summary.to_lowercase();
            let low_rar = c.rarity_name.to_lowercase();
            let is_trainer_or_energy = matches!(
                c.supertype.as_str(),
                "Тренер" | "Trainer" | "Енергія" | "Energy"
            );
            let is_prism = c.name_en.contains('◇');
            let is_rad = low_n.starts_with("radiant ");
            let is_ace = low_rar.contains("ace spec")
                || (is_trainer_or_energy
                    && !is_prism
                    && (low_r.contains("більше 1 карти ace spec")
                        || low_r.contains("більше однієї карти ace spec")
                        || (low_r.contains("більше ніж 1 карт") && low_r.contains("ace spec"))));
            let is_gold = c.name_en.contains('★') || c.name_en.contains('☆');
            let is_shining = is_classic_shining_card(&c.id, &c.name_en, &c.rarity_name);
            (is_rad, is_ace, is_prism, is_gold, is_shining)
        }

        fn try_add(&mut self, c: &RawCandidate, desired: usize, cat: &str) -> usize {
            if desired == 0 {
                return 0;
            }
            if cat == "pokemon"
                && (is_legend_card(&c.subtype_en, &c.stage, &c.rarity_name, &c.name_en)
                    || is_v_union_card(&c.subtype_en, &c.stage, &c.name_en))
            {
                return 0;
            }
            let canon = canonical_card_name(&c.name_en);
            if canon.is_empty() {
                return 0;
            }
            let (is_rad, is_ace, is_prism, is_gold, is_shining) = Self::is_one_per_deck(c);
            if is_rad && self.radiant_used {
                return 0;
            }
            if is_ace && self.ace_spec_used {
                return 0;
            }
            if is_gold && self.gold_star_used {
                return 0;
            }
            if is_prism && self.prism_used.contains(&canon) {
                return 0;
            }
            if is_shining && self.classic_shining_used.contains(&canon) {
                return 0;
            }

            let is_single = is_rad || is_ace || is_gold || is_prism || is_shining;
            let cur_cnt = *self.name_counts.get(&canon).unwrap_or(&0);
            let max_for_card = if is_single {
                1
            } else {
                self.max_copies_default
            };
            if cur_cnt >= max_for_card {
                return 0;
            }

            let rem_slot = max_for_card - cur_cnt;
            let take = desired.min(rem_slot);
            if take == 0 {
                return 0;
            }

            if is_rad {
                self.radiant_used = true;
            }
            if is_ace {
                self.ace_spec_used = true;
            }
            if is_gold {
                self.gold_star_used = true;
            }
            if is_prism {
                self.prism_used.insert(canon.clone());
            }
            if is_shining {
                self.classic_shining_used.insert(canon.clone());
            }
            self.name_counts.insert(canon, cur_cnt + take);

            if is_playable_basic_card(
                &c.supertype,
                &c.stage,
                &c.evolves_from,
                &c.subtype_en,
                &c.rarity_name,
                &c.name_en,
            ) {
                self.playable_basic_count += take;
            }

            let evo_key = normalize_evo_name(&c.name_en);
            if !evo_key.is_empty() {
                let entry_cnt = self.placed_evo_counts.entry(evo_key.clone()).or_insert(0);
                if *entry_cnt == 0 && cat == "pokemon" {
                    self.placed_evo_order.push(evo_key);
                }
                *entry_cnt += take;
            }

            self.placed_card_meta
                .entry(c.id.clone())
                .or_insert_with(|| c.clone());

            let entry_subtype = if cat == "trainer" {
                if !c.subtype_ua.is_empty() && c.subtype_ua != "Базова" {
                    c.subtype_ua.clone()
                } else {
                    match c.subtype_en.to_lowercase().as_str() {
                        "supporter" => "Підтримка (Supporter)".to_string(),
                        "stadium" => "Стадіон (Stadium)".to_string(),
                        "pokémon tool" | "pokemon tool" | "tool" => {
                            "Інструмент Покемона (Tool)".to_string()
                        }
                        _ => "Предмет (Item)".to_string(),
                    }
                }
            } else if !c.stage.is_empty() {
                c.stage.clone()
            } else {
                c.subtype_ua.clone()
            };

            if let Some(existing) = self.entries.iter_mut().find(|e| e.card_id == c.id) {
                existing.count += take;
            } else {
                self.entries.push(DeckEntry {
                    card_id: c.id.clone(),
                    count: take,
                    name_uk: c.name_uk.clone(),
                    name_en: c.name_en.clone(),
                    category: cat.to_string(),
                    subtype: entry_subtype,
                    element: c.element.clone(),
                    set_info: c.set_info.clone(),
                });
            }
            take
        }

        fn grow_evolutions(
            &mut self,
            poke_added: &mut usize,
            target_poke: usize,
            copies_poke: usize,
            common_evo_map: &HashMap<String, Vec<RawCandidate>>,
            format_evo_map: &HashMap<String, Vec<RawCandidate>>,
        ) {
            for _depth in 0..3 {
                if *poke_added >= target_poke {
                    break;
                }
                let snapshot: Vec<(String, usize)> = self
                    .placed_evo_order
                    .iter()
                    .filter_map(|k| {
                        self.placed_evo_counts
                            .get(k)
                            .copied()
                            .map(|cnt| (k.clone(), cnt))
                    })
                    .collect();
                let mut grew_any = false;

                for (pre_key, pre_cnt) in snapshot {
                    if *poke_added >= target_poke {
                        break;
                    }
                    let already_children = *self.placed_evo_children.get(&pre_key).unwrap_or(&0);
                    let avail = pre_cnt.saturating_sub(already_children);
                    if avail == 0 {
                        continue;
                    }
                    let rem_poke = target_poke - *poke_added;
                    let desired = copies_poke.min(avail).min(rem_poke);
                    if desired == 0 {
                        continue;
                    }

                    let mut added_for_pre = 0;
                    for map in [common_evo_map, format_evo_map] {
                        if let Some(evos) = map.get(&pre_key) {
                            for evo in evos {
                                let got = self.try_add(evo, desired, "pokemon");
                                if got > 0 {
                                    added_for_pre = got;
                                    break;
                                }
                            }
                        }
                        if added_for_pre > 0 {
                            break;
                        }
                    }

                    if added_for_pre > 0 {
                        *self.placed_evo_children.entry(pre_key).or_insert(0) += added_for_pre;
                        *poke_added += added_for_pre;
                        grew_any = true;
                    }
                }

                if !grew_any {
                    break;
                }
            }
        }

        fn add_trainer_pool(
            &mut self,
            pool: Vec<RawCandidate>,
            needed: usize,
            pref_copies: usize,
        ) -> usize {
            if needed == 0 {
                return 0;
            }
            let mut added = 0;
            for c in pool {
                if added >= needed {
                    break;
                }
                let desired = pref_copies.min(needed - added);
                added += self.try_add(&c, desired, "trainer");
            }
            added
        }
    }

    let mut state = DeckBuildState::new(max_copies_default);

    // 1. ДОБИРАЄМО ПОКЕМОНІВ: СПОЧАТКУ ОБОВ'ЯЗКОВІ БАЗОВІ, ПОТІМ ЗВ'ЯЗНІ ЛІНІЇ ЕВОЛЮЦІЇ
    let no_special_multi_sql = "supertype IN ('Покемон', 'Pokémon') \
        AND LOWER(COALESCE(card_subtype_en, '')) NOT IN ('legend', 'v-union') \
        AND COALESCE(stage, '') NOT IN ('Легенда (LEGEND)', 'V-UNION') \
        AND LOWER(COALESCE(rarity_name, '')) != 'legend'";

    let chosen_en_type = uk_elem_to_en_type(&chosen_elem);
    let (elem_poke_where, elem_poke_params): (String, Vec<SqlValue>) =
        if let Some(en_t) = chosen_en_type {
            (
                format!(
                    "{} AND (primary_element = ? OR COALESCE(types, '') LIKE ?)",
                    no_special_multi_sql
                ),
                vec![
                    SqlValue::Text(chosen_elem.clone()),
                    SqlValue::Text(format!("%{}%", en_t)),
                ],
            )
        } else {
            (
                format!("{} AND primary_element = ?", no_special_multi_sql),
                vec![SqlValue::Text(chosen_elem.clone())],
            )
        };

    let matches_chosen_elem = |c: &RawCandidate| -> bool {
        if c.element == chosen_elem {
            return true;
        }
        if let Some(en_t) = chosen_en_type {
            return types_contains_en(&c.types, en_t);
        }
        false
    };

    let common_elem_poke: Vec<RawCandidate> =
        fetch_candidates(&common_where, &year_params, &elem_poke_where, &elem_poke_params)
            .into_iter()
            .filter(matches_chosen_elem)
            .collect();

    let format_elem_poke: Vec<RawCandidate> = if has_year_filter {
        fetch_candidates(&format_where, &[], &elem_poke_where, &elem_poke_params)
            .into_iter()
            .filter(matches_chosen_elem)
            .collect()
    } else {
        Vec::new()
    };

    let colorless_where = format!(
        "{} AND primary_element = 'Безбарвний'",
        no_special_multi_sql
    );
    let (common_colorless_poke, format_colorless_poke): (Vec<RawCandidate>, Vec<RawCandidate>) =
        if !is_glc && chosen_elem != "Безбарвний" {
            let cc = fetch_candidates(&common_where, &year_params, &colorless_where, &[]);
            let fc = if has_year_filter {
                fetch_candidates(&format_where, &[], &colorless_where, &[])
            } else {
                Vec::new()
            };
            (cc, fc)
        } else {
            (Vec::new(), Vec::new())
        };

    let is_basic_cand = |c: &RawCandidate| -> bool {
        is_playable_basic_card(
            &c.supertype,
            &c.stage,
            &c.evolves_from,
            &c.subtype_en,
            &c.rarity_name,
            &c.name_en,
        )
    };

    let is_evo_cand = |c: &RawCandidate| -> bool {
        !is_basic_cand(c)
            && !is_legend_card(&c.subtype_en, &c.stage, &c.rarity_name, &c.name_en)
            && !is_v_union_card(&c.subtype_en, &c.stage, &c.name_en)
            && !c.evolves_from.trim().is_empty()
    };

    // Індексуємо доступні еволюції за нормалізованим evolves_from
    let mut common_evo_map: HashMap<String, Vec<RawCandidate>> = HashMap::new();
    for c in common_elem_poke.iter().chain(common_colorless_poke.iter()) {
        if is_evo_cand(c) {
            let from_key = normalize_evo_name(&c.evolves_from);
            if !from_key.is_empty() {
                common_evo_map.entry(from_key).or_default().push(c.clone());
            }
        }
    }
    let mut format_evo_map: HashMap<String, Vec<RawCandidate>> = HashMap::new();
    for c in format_elem_poke.iter().chain(format_colorless_poke.iter()) {
        if is_evo_cand(c) {
            let from_key = normalize_evo_name(&c.evolves_from);
            if !from_key.is_empty() {
                format_evo_map.entry(from_key).or_default().push(c.clone());
            }
        }
    }

    let collect_basics = |pool: &[RawCandidate]| -> Vec<RawCandidate> {
        let mut basics: Vec<RawCandidate> =
            pool.iter().filter(|c| is_basic_cand(c)).cloned().collect();
        if archetype == "evolution" {
            basics.sort_by_key(|c| {
                let fav_rank = if req.prefer_favorites && c.is_favorite {
                    0
                } else {
                    1
                };
                let k = normalize_evo_name(&c.name_en);
                let has_evo = common_evo_map.contains_key(&k) || format_evo_map.contains_key(&k);
                (fav_rank, if has_evo { 0 } else { 1 })
            });
        }
        basics
    };

    let common_elem_basics = collect_basics(&common_elem_poke);
    let format_elem_basics = collect_basics(&format_elem_poke);
    let common_colorless_basics = collect_basics(&common_colorless_poke);
    let format_colorless_basics = collect_basics(&format_colorless_poke);

    let total_available_basics = common_elem_basics.len()
        + format_elem_basics.len()
        + common_colorless_basics.len()
        + format_colorless_basics.len();
    if total_available_basics == 0 {
        return Err(
            "За обраними параметрами немає жодного базового покемона для створення легальної колоди."
                .to_string(),
        );
    }

    let copies_poke: usize = if is_glc { 1 } else { 2 };
    let initial_basic_target: usize = if archetype == "aggro" {
        ((target_poke * 2) / 3).max(4)
    } else {
        (target_poke / 2).max(4)
    };
    let min_basics_required: usize = 4.min(total_available_basics * copies_poke).max(1);

    let mut poke_added: usize = 0;

    // Крок 1A: Обов'язкові грабельні Базові Покемони перед будь-якими еволюціями
    let basic_pools: [&Vec<RawCandidate>; 4] = [
        &common_elem_basics,
        &format_elem_basics,
        &common_colorless_basics,
        &format_colorless_basics,
    ];

    for (pool_idx, bpool) in basic_pools.iter().enumerate() {
        let goal = if pool_idx == 0 {
            initial_basic_target
        } else if state.playable_basic_count < min_basics_required {
            min_basics_required.max(initial_basic_target)
        } else {
            initial_basic_target
        };
        if poke_added >= goal {
            break;
        }
        for c in *bpool {
            if poke_added >= goal {
                break;
            }
            let desired = copies_poke.min(goal - poke_added);
            poke_added += state.try_add(c, desired, "pokemon");
        }
    }

    if state.playable_basic_count == 0 {
        return Err(
            "За обраними параметрами немає жодного базового покемона для створення легальної колоди."
                .to_string(),
        );
    }

    // Крок 1B: Вирощування зв'язних ліній еволюції виключно від уже доданих карт
    state.grow_evolutions(
        &mut poke_added,
        target_poke,
        copies_poke,
        &common_evo_map,
        &format_evo_map,
    );

    // Якщо покемонів ще не вистачає — добираємо додаткових Базових та їхні еволюції
    if poke_added < target_poke {
        for bpool in &basic_pools {
            if poke_added >= target_poke {
                break;
            }
            for c in *bpool {
                if poke_added >= target_poke {
                    break;
                }
                let desired = copies_poke.min(target_poke - poke_added);
                let got = state.try_add(c, desired, "pokemon");
                if got > 0 {
                    poke_added += got;
                    if poke_added < target_poke {
                        state.grow_evolutions(
                            &mut poke_added,
                            target_poke,
                            copies_poke,
                            &common_evo_map,
                            &format_evo_map,
                        );
                    }
                }
            }
        }
    }

    // Якщо досі не вистачає покемонів у не-GLC (напр., дуже вузький пул) — збільшуємо копії Базових до max_copies_default
    if poke_added < target_poke && !is_glc {
        for bpool in &basic_pools {
            if poke_added >= target_poke {
                break;
            }
            for c in *bpool {
                if poke_added >= target_poke {
                    break;
                }
                let desired = (target_poke - poke_added).min(max_copies_default);
                let got = state.try_add(c, desired, "pokemon");
                if got > 0 {
                    poke_added += got;
                }
            }
        }
    }

    // 2. ДОБИРАЄМО КАРТИ ТРЕНЕРІВ (суворо в межах формату, без скидання format_where!)
    let copies_trainer: usize = if is_glc { 1 } else { 2 };
    let sup_need = target_trainer / 3;
    let stad_need = (target_trainer / 10).max(1);
    let item_need = target_trainer.saturating_sub(sup_need + stad_need);

    let sup_where = format!("supertype IN ('Тренер', 'Trainer') AND {}", SUPPORTER_SQL);
    let stad_where = format!("supertype IN ('Тренер', 'Trainer') AND {}", STADIUM_SQL);
    let item_where = format!(
        "supertype IN ('Тренер', 'Trainer') AND NOT {} AND NOT {}",
        SUPPORTER_SQL, STADIUM_SQL
    );
    let any_trainer_where = "supertype IN ('Тренер', 'Trainer')";

    let mut tr_added = state.add_trainer_pool(
        fetch_candidates(&common_where, &year_params, &sup_where, &[]),
        sup_need,
        copies_trainer,
    );
    tr_added += state.add_trainer_pool(
        fetch_candidates(&common_where, &year_params, &stad_where, &[]),
        stad_need,
        if is_glc { 1 } else { 2.min(stad_need) },
    );
    tr_added += state.add_trainer_pool(
        fetch_candidates(&common_where, &year_params, &item_where, &[]),
        item_need,
        copies_trainer,
    );
    if tr_added < target_trainer {
        tr_added += state.add_trainer_pool(
            fetch_candidates(&common_where, &year_params, any_trainer_where, &[]),
            target_trainer - tr_added,
            copies_trainer,
        );
    }
    if tr_added < target_trainer && has_year_filter {
        tr_added += state.add_trainer_pool(
            fetch_candidates(&format_where, &[], &sup_where, &[]),
            sup_need
                .saturating_sub(tr_added)
                .min(target_trainer - tr_added),
            copies_trainer,
        );
        if tr_added < target_trainer {
            tr_added += state.add_trainer_pool(
                fetch_candidates(&format_where, &[], any_trainer_where, &[]),
                target_trainer - tr_added,
                copies_trainer,
            );
        }
    }
    if tr_added < target_trainer && !is_glc {
        tr_added += state.add_trainer_pool(
            fetch_candidates(&format_where, &[], any_trainer_where, &[]),
            target_trainer - tr_added,
            max_copies_default.min(4),
        );
    }

    // 3. ДОБИРАЄМО БАЗОВУ ЕНЕРГІЮ НА ОСНОВІ ВАРТОСТІ АТАК ОБРАНИХ ПОКЕМОНІВ
    let current_sum = poke_added + tr_added;
    let energy_need = target_total.saturating_sub(current_sum);

    let mut energy_weights: HashMap<&'static str, usize> = HashMap::new();
    let mut energy_max_req: HashMap<&'static str, usize> = HashMap::new();
    for entry in state.entries.iter().filter(|e| e.category == "pokemon") {
        if let Some(meta) = state.placed_card_meta.get(&entry.card_id) {
            let (totals, max_per_atk) =
                parse_attack_colored_costs(&meta.attacks_json, allow_fairy_energy);
            for (k, v) in totals {
                *energy_weights.entry(k).or_insert(0) += v * entry.count;
            }
            for (k, req_cnt) in max_per_atk {
                let slot = energy_max_req.entry(k).or_insert(0);
                if req_cnt > *slot {
                    *slot = req_cnt;
                }
            }
        }
    }

    let mut en_added = 0;
    if energy_need > 0 {
        let mut plan: Vec<(&'static str, usize)> = Vec::new();
        if !energy_weights.is_empty() {
            let mut ranked: Vec<(&'static str, usize)> = energy_weights.into_iter().collect();
            ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
            if ranked.len() > energy_need {
                ranked.truncate(energy_need);
            }

            let mut alloc: Vec<(&'static str, usize, usize)> =
                ranked.iter().map(|&(k, w)| (k, w, 1usize)).collect();
            let mut used: usize = alloc.len();

            // Гарантуємо мінімальну кількість енергії для оплати атак кожного покемона, якщо дозволяє energy_need
            while used < energy_need {
                let mut best_idx: Option<usize> = None;
                let mut best_deficit: usize = 0;
                for (i, &(k, _w, cur)) in alloc.iter().enumerate() {
                    let req_c = *energy_max_req.get(k).unwrap_or(&1);
                    let deficit = req_c.saturating_sub(cur);
                    if deficit > best_deficit {
                        best_deficit = deficit;
                        best_idx = Some(i);
                    }
                }
                if let Some(idx) = best_idx {
                    alloc[idx].2 += 1;
                    used += 1;
                } else {
                    break;
                }
            }

            // Пропорційний розподіл залишку методом найбільших залишків
            let rem = energy_need.saturating_sub(used);
            if rem > 0 {
                let total_w: usize = alloc.iter().map(|x| x.1).sum::<usize>().max(1);
                let mut remainders: Vec<(usize, usize)> = Vec::with_capacity(alloc.len());
                let mut distributed = 0;
                for (i, item) in alloc.iter_mut().enumerate() {
                    let numer = rem * item.1;
                    let add = numer / total_w;
                    item.2 += add;
                    distributed += add;
                    remainders.push((i, numer % total_w));
                }
                let mut leftover = rem.saturating_sub(distributed);
                remainders.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
                let mut r_idx = 0;
                while leftover > 0 && !remainders.is_empty() {
                    let target_i = remainders[r_idx % remainders.len()].0;
                    alloc[target_i].2 += 1;
                    leftover -= 1;
                    r_idx += 1;
                }
            }

            for (k, _w, cnt) in alloc {
                if cnt > 0 {
                    plan.push((k, cnt));
                }
            }
        } else {
            let fallback_type = uk_elem_to_basic_energy_en(&chosen_elem, allow_fairy_energy)
                .unwrap_or_else(|| {
                    const LEGAL_BASIC_8: [&str; 8] = [
                        "fire",
                        "water",
                        "grass",
                        "lightning",
                        "psychic",
                        "fighting",
                        "darkness",
                        "metal",
                    ];
                    LEGAL_BASIC_8[next_rand_usize() % LEGAL_BASIC_8.len()]
                });
            plan.push((fallback_type, energy_need));
        }

        let query_basic_energy = |en_type: &str| -> Option<(String, String, String, String)> {
            let p_basic = format!("basic {} energy", en_type);
            let p_plain = format!("{} energy", en_type);

            let run_q = |scope_where: &str, scope_params: &[SqlValue]| {
                let sql = format!(
                    "SELECT id, COALESCE(name_uk, name_en, ''), COALESCE(name_en, ''), \
                            COALESCE(set_name_ua, set_name_en, '') || ' #' || COALESCE(card_number, '') \
                     FROM cards \
                     WHERE ({}) \
                       AND supertype IN ('Енергія', 'Energy') \
                       AND LOWER(COALESCE(card_subtype_en, '')) = 'basic' \
                       AND (LOWER(TRIM(name_en)) = ? OR LOWER(TRIM(name_en)) = ?) \
                     ORDER BY CASE WHEN LOWER(TRIM(name_en)) LIKE 'basic %' THEN 0 ELSE 1 END, RANDOM() \
                     LIMIT 1",
                    scope_where
                );
                let mut params = Vec::with_capacity(scope_params.len() + 2);
                params.extend_from_slice(scope_params);
                params.push(SqlValue::Text(p_basic.clone()));
                params.push(SqlValue::Text(p_plain.clone()));
                conn.query_row(&sql, params_from_iter(params), |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })
                .ok()
            };

            if has_year_filter {
                run_q(&common_where, &year_params).or_else(|| run_q(&format_where, &[]))
            } else {
                run_q(&format_where, &[])
            }
        };

        for (en_type, cnt) in plan {
            if let Some((eid, euk, een, eset)) = query_basic_energy(en_type) {
                if let Some(existing) = state.entries.iter_mut().find(|e| e.card_id == eid) {
                    existing.count += cnt;
                } else {
                    state.entries.push(DeckEntry {
                        card_id: eid,
                        count: cnt,
                        name_uk: euk,
                        name_en: een,
                        category: "energy".to_string(),
                        subtype: "Базова Енергія".to_string(),
                        element: en_basic_energy_to_uk(en_type).to_string(),
                        set_info: eset,
                    });
                }
                en_added += cnt;
            }
        }

        // Якщо раптом залишились незаповнені слоти енергії — заповнюємо легальною Базовою Енергією формату
        let rem_en = energy_need.saturating_sub(en_added);
        if rem_en > 0 {
            let fb_sql = format!(
                "SELECT id, COALESCE(name_uk, name_en, ''), COALESCE(name_en, ''), \
                        COALESCE(set_name_ua, set_name_en, '') || ' #' || COALESCE(card_number, '') \
                 FROM cards \
                 WHERE ({}) \
                   AND supertype IN ('Енергія', 'Energy') \
                   AND LOWER(COALESCE(card_subtype_en, '')) = 'basic' \
                 ORDER BY CASE WHEN LOWER(TRIM(name_en)) LIKE 'basic %' THEN 0 ELSE 1 END, RANDOM() \
                 LIMIT 1",
                format_where
            );
            if let Ok((eid, euk, een, eset)) = conn.query_row(&fb_sql, [], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            }) {
                let low_een = een.to_lowercase();
                let inferred_en = [
                    "fire",
                    "water",
                    "grass",
                    "lightning",
                    "psychic",
                    "fighting",
                    "darkness",
                    "metal",
                    "fairy",
                ]
                .into_iter()
                .find(|t| low_een.contains(t))
                .unwrap_or("fire");
                if let Some(existing) = state.entries.iter_mut().find(|e| e.card_id == eid) {
                    existing.count += rem_en;
                } else {
                    state.entries.push(DeckEntry {
                        card_id: eid,
                        count: rem_en,
                        name_uk: euk,
                        name_en: een,
                        category: "energy".to_string(),
                        subtype: "Базова Енергія".to_string(),
                        element: en_basic_energy_to_uk(inferred_en).to_string(),
                        set_info: eset,
                    });
                }
                en_added += rem_en;
            }
        }
    }

    // 4. ФІНАЛЬНА ПЕРЕВІРКА ІНВАРІАНТІВ ЛЕГАЛЬНОСТІ КОЛОДИ
    if state.playable_basic_count == 0 {
        return Err(
            "За обраними параметрами немає жодного базового покемона для створення легальної колоди."
                .to_string(),
        );
    }

    let present_evo_names: std::collections::HashSet<String> = state
        .entries
        .iter()
        .filter(|e| e.category == "pokemon" || e.category == "trainer")
        .map(|e| normalize_evo_name(&e.name_en))
        .collect();

    for entry in state.entries.iter().filter(|e| e.category == "pokemon") {
        if let Some(meta) = state.placed_card_meta.get(&entry.card_id)
            && !is_basic_cand(meta)
        {
            let req_pre = normalize_evo_name(&meta.evolves_from);
            if req_pre.is_empty() || !present_evo_names.contains(&req_pre) {
                return Err(format!(
                    "Порушено інваріант еволюції: {} не має попередньої форми ({})",
                    meta.name_en, meta.evolves_from
                ));
            }
        }
    }

    let total_cards: usize = state.entries.iter().map(|e| e.count).sum();
    if total_cards != target_total {
        return Err(format!(
            "Не вдалося сформувати повну колоду ({} із {} карт) за обраними параметрами.",
            total_cards, target_total
        ));
    }

    Ok(GeneratedDeckResult {
        mode_id: mode,
        total_cards,
        pokemon_count: poke_added,
        trainer_count: tr_added,
        energy_count: en_added,
        chosen_element: chosen_elem,
        entries: state.entries,
    })
}

fn is_variant_evo_name(name_en: &str) -> bool {
    let low = name_en.trim().to_lowercase();
    low.starts_with("dark ")
        || low.starts_with("light ")
        || low.contains("'s ")
        || low.ends_with(" ex")
        || low.ends_with("-ex")
        || low.ends_with("-gx")
        || low.ends_with(" gx")
        || low.ends_with(" break")
        || low.ends_with(" lv.x")
}

fn format_evo_label(en: &str, uk: &str) -> String {
    let clean_en = en.trim();
    let clean_uk = uk.trim();
    if !clean_uk.is_empty() && clean_uk.to_lowercase() != clean_en.to_lowercase() {
        format!("{} ({})", clean_uk, clean_en)
    } else if !clean_uk.is_empty() {
        clean_uk.to_string()
    } else {
        clean_en.to_string()
    }
}

fn get_evolution_chain_in_conn(conn: &Connection, card_id: &str) -> Result<Vec<String>, String> {
    let row: Option<(String, String, String)> = conn
        .query_row(
            "SELECT name_en, name_uk, evolves_from FROM cards WHERE id = ?1 LIMIT 1",
            [card_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok();

    let Some((cur_en, cur_uk, mut prev_en)) = row else {
        return Ok(Vec::new());
    };
    if cur_en.trim().is_empty() {
        return Ok(Vec::new());
    }

    let mut chain: Vec<String> = Vec::new();
    let mut visited = std::collections::HashSet::new();
    let cur_norm = normalize_evo_name(&cur_en);
    visited.insert(cur_norm.clone());

    let mut back_steps = 0;
    while !prev_en.trim().is_empty() && back_steps < 4 {
        let key = normalize_evo_name(&prev_en);
        if key.is_empty() || visited.contains(&key) {
            break;
        }
        visited.insert(key.clone());
        let variants = evo_lookup_variants(&key);
        let placeholders = vec!["?"; variants.len()].join(", ");
        let prev_sql = format!(
            "SELECT name_en, name_uk, evolves_from \
             FROM cards \
             WHERE name_en COLLATE NOCASE IN ({}) \
             ORDER BY CASE WHEN name_en LIKE '%δ%' THEN 1 ELSE 0 END, id ASC \
             LIMIT 1",
            placeholders
        );
        let prev_params: Vec<SqlValue> = variants.into_iter().map(SqlValue::Text).collect();
        let prev_row: Option<(String, String, String)> = conn
            .query_row(&prev_sql, params_from_iter(prev_params), |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .ok();
        if let Some((p_en, p_uk, p_prev)) = prev_row {
            chain.insert(0, format_evo_label(&p_en, &p_uk));
            prev_en = p_prev;
        } else {
            chain.insert(0, prev_en.trim().to_string());
            break;
        }
        back_steps += 1;
    }

    chain.push(format_evo_label(&cur_en, &cur_uk));

    let mut frontier: Vec<String> = vec![cur_norm];
    let mut fwd_steps = 0;
    while !frontier.is_empty() && fwd_steps < 4 {
        let mut raw_branches: Vec<(String, String, String)> = Vec::new();
        let mut seen_step_keys = std::collections::HashSet::new();

        for target in &frontier {
            let variants = evo_lookup_variants(target);
            let placeholders = vec!["?"; variants.len()].join(", ");
            let fwd_sql = format!(
                "SELECT DISTINCT name_en, name_uk \
                 FROM cards \
                 WHERE supertype IN ('Pokémon', 'Покемон') \
                   AND evolves_from COLLATE NOCASE IN ({}) \
                 ORDER BY CASE WHEN name_en LIKE '%δ%' THEN 1 ELSE 0 END, name_en ASC",
                placeholders
            );
            let fwd_params: Vec<SqlValue> = variants.into_iter().map(SqlValue::Text).collect();
            if let Ok(mut stmt) = conn.prepare(&fwd_sql)
                && let Ok(rows) = stmt.query_map(params_from_iter(fwd_params), |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })
            {
                for (n_en, n_uk) in rows.flatten() {
                    let norm = normalize_evo_name(&n_en);
                    if norm.is_empty()
                        || visited.contains(&norm)
                        || !seen_step_keys.insert(norm.clone())
                    {
                        continue;
                    }
                    raw_branches.push((norm, n_en, n_uk));
                }
            }
        }

        if raw_branches.is_empty() {
            break;
        }

        let plain_branches: Vec<(String, String, String)> = raw_branches
            .iter()
            .filter(|(_, en, _)| !is_variant_evo_name(en))
            .cloned()
            .collect();
        let chosen = if !plain_branches.is_empty() {
            plain_branches
        } else {
            raw_branches
        };

        let mut next_frontier = Vec::new();
        let mut labels = Vec::new();
        for (norm, n_en, n_uk) in chosen {
            visited.insert(norm.clone());
            next_frontier.push(norm);
            labels.push(format_evo_label(&n_en, &n_uk));
        }
        chain.push(labels.join(" / "));
        frontier = next_frontier;
        fwd_steps += 1;
    }

    if chain.len() <= 1 {
        return Ok(Vec::new());
    }
    Ok(chain)
}

mod commands {
    use super::*;

    #[tauri::command]
    pub fn get_random_card(
        state: tauri::State<'_, DbState>,
        exclude_ids: Option<Vec<String>>,
    ) -> Result<PokemonCard, String> {
        state.with_conn(|conn| {
            let excl = exclude_ids.unwrap_or_default();
            if !excl.is_empty() {
                let placeholders = vec!["?"; excl.len()].join(", ");
                let sql = format!(
                    "SELECT {} FROM cards WHERE id NOT IN ({}) ORDER BY RANDOM() LIMIT 1",
                    CARD_SELECT_COLS, placeholders
                );
                let params: Vec<SqlValue> = excl.into_iter().map(SqlValue::Text).collect();
                if let Ok(card) = query_card_by_sql(conn, &sql, params) {
                    return Ok(card);
                }
            }
            let sql = format!(
                "SELECT {} FROM cards ORDER BY RANDOM() LIMIT 1",
                CARD_SELECT_COLS
            );
            query_card_by_sql(conn, &sql, Vec::new())
        })
    }

    #[tauri::command]
    pub fn get_filtered_card(
        state: tauri::State<'_, DbState>,
        filter: CardFilter,
        seq_index: usize,
        exclude_ids: Option<Vec<String>>,
    ) -> Result<PokemonCard, String> {
        state.with_conn(|conn| {
            let (where_sql, mut params) = build_filter_where(&filter);
            let order_sql = build_order_by(&filter.sort_by);

            if order_sql == "RANDOM()" {
                let excl = exclude_ids.unwrap_or_default();
                if !excl.is_empty() {
                    let placeholders = vec!["?"; excl.len()].join(", ");
                    let sql_excl = format!(
                        "SELECT {} FROM cards WHERE ({}) AND id NOT IN ({}) ORDER BY RANDOM() LIMIT 1",
                        CARD_SELECT_COLS, where_sql, placeholders
                    );
                    let mut params_excl = params.clone();
                    for eid in excl {
                        params_excl.push(SqlValue::Text(eid));
                    }
                    if let Ok(card) = query_card_by_sql(conn, &sql_excl, params_excl) {
                        return Ok(card);
                    }
                }
                let sql = format!(
                    "SELECT {} FROM cards WHERE {} ORDER BY RANDOM() LIMIT 1",
                    CARD_SELECT_COLS, where_sql
                );
                query_card_by_sql(conn, &sql, params)
            } else {
                let count_sql = format!("SELECT COUNT(*) FROM cards WHERE {}", where_sql);
                let total: usize = conn
                    .query_row(&count_sql, params_from_iter(params.clone()), |row| {
                        row.get::<_, i64>(0)
                    })
                    .map_err(|e| e.to_string())? as usize;

                if total == 0 {
                    return Err("За заданими фільтрами карток не знайдено".to_string());
                }
                let offset = seq_index % total;
                params.push(SqlValue::Integer(offset as i64));
                let sql = format!(
                    "SELECT {} FROM cards WHERE {} ORDER BY {} LIMIT 1 OFFSET ?",
                    CARD_SELECT_COLS, where_sql, order_sql
                );
                query_card_by_sql(conn, &sql, params)
            }
        })
    }

    #[tauri::command]
    pub fn get_card_by_id(
        state: tauri::State<'_, DbState>,
        card_id: String,
    ) -> Result<PokemonCard, String> {
        state.with_conn(|conn| {
            let sql = format!(
                "SELECT {} FROM cards WHERE id = ?1 LIMIT 1",
                CARD_SELECT_COLS
            );
            query_card_by_sql(conn, &sql, vec![SqlValue::Text(card_id)])
        })
    }

    #[tauri::command]
    pub fn toggle_favorite(
        state: tauri::State<'_, DbState>,
        card_id: String,
    ) -> Result<i64, String> {
        let (new_val, all_favs) = state.with_conn(|conn| {
            conn.execute(
                "UPDATE cards SET is_favorite = CASE WHEN is_favorite = 1 THEN 0 ELSE 1 END WHERE id = ?1",
                [&card_id],
            )
            .map_err(|e| e.to_string())?;

            let new_val: i64 = conn
                .query_row(
                    "SELECT is_favorite FROM cards WHERE id = ?1",
                    [&card_id],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;

            let mut stmt = conn
                .prepare("SELECT id FROM cards WHERE is_favorite = 1 ORDER BY id ASC")
                .map_err(|e| e.to_string())?;
            let favs: Vec<String> = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
            Ok((new_val, favs))
        })?;
        persist_favorites_json(&get_db_path(), &all_favs);
        Ok(new_val)
    }

    #[tauri::command]
    pub fn sync_favorites_list(ids: Vec<String>) -> Result<(), String> {
        let db_path = get_db_path();
        let Some(parent) = db_path.parent() else {
            return Ok(());
        };
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        let fav_file = parent.join("guppy_favorites.json");
        let json = serde_json::to_string(&ids).map_err(|e| e.to_string())?;
        fs::write(fav_file, json).map_err(|e| e.to_string())?;
        Ok(())
    }

    #[tauri::command]
    pub fn take_launch_card_id() -> Option<String> {
        let db_path = get_db_path();
        let parent = db_path.parent()?;
        let launch_file = parent.join("launch_card_id.txt");
        let raw = fs::read_to_string(&launch_file).ok()?;
        let _ = fs::remove_file(&launch_file);
        let trimmed = raw.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    }

    #[tauri::command]
    pub fn get_filter_options(state: tauri::State<'_, DbState>) -> Result<FilterOptions, String> {
        state.with_conn(|conn| {
            let supertypes = vec![
                "Покемон".to_string(),
                "Тренер".to_string(),
                "Енергія".to_string(),
            ];
            let sets = distinct_strings(
                conn,
                "SELECT DISTINCT set_name_ua FROM cards WHERE set_name_ua != '' ORDER BY 1 ASC",
            );
            let origins = distinct_strings(
                conn,
                "SELECT DISTINCT COALESCE(origin_event_ua, origin_event_en) FROM cards WHERE origin_event_ua IS NOT NULL ORDER BY 1 ASC",
            );
            let eras = distinct_strings(
                conn,
                "SELECT DISTINCT season_era FROM cards WHERE season_era != '' ORDER BY 1 ASC",
            );
            let subtypes = distinct_strings(
                conn,
                "SELECT DISTINCT COALESCE(card_subtype_ua, card_subtype_en) FROM cards WHERE card_subtype_ua IS NOT NULL ORDER BY 1 ASC",
            );
            let elements = distinct_strings(
                conn,
                "SELECT DISTINCT primary_element FROM cards WHERE primary_element != '' ORDER BY 1 ASC",
            );
            let rarities = distinct_strings(
                conn,
                "SELECT DISTINCT rarity_name FROM cards WHERE rarity_name != '' ORDER BY 1 ASC",
            );
            let foils = distinct_strings(
                conn,
                "SELECT DISTINCT holo_foil_effect FROM cards WHERE holo_foil_effect != '' ORDER BY 1 ASC",
            );
            let artists = distinct_strings(
                conn,
                "SELECT DISTINCT artist FROM cards WHERE artist != '' ORDER BY 1 ASC",
            );
            let stages = distinct_strings(
                conn,
                "SELECT DISTINCT stage FROM cards WHERE stage != '' ORDER BY 1 ASC",
            );
            let variants = vec![
                "Normal (Звичайна)".to_string(),
                "Holo (Голографічна)".to_string(),
                "Reverse Holo (Реверс)".to_string(),
                "1st Edition (1-ше видання)".to_string(),
            ];
            let legalities = vec![
                "Standard (Стандарт)".to_string(),
                "Expanded (Розширений)".to_string(),
                "Unlimited (Без обмежень)".to_string(),
            ];
            let game_rules = vec![
                "Формат GLC (без Rule Box)".to_string(),
                "Звичайні (1 приз, без Rule Box)".to_string(),
                "Мульти-призові (2–3 карти призу: ex/V/GX)".to_string(),
                "Ліміт 1 на колоду (ACE SPEC / Radiant / Prism)".to_string(),
                "Покемони зі Здібністю (Ability)".to_string(),
                "Безкоштовний відступ (Retreat = 0)".to_string(),
                "Тренери: Підтримка (Supporter, 1 за хід)".to_string(),
                "Тренери: Предмети та Інструменти (без ліміту)".to_string(),
                "Тренери: Стадіони (Stadium)".to_string(),
            ];
            let reg_marks = distinct_strings(
                conn,
                "SELECT DISTINCT regulation_mark FROM cards WHERE regulation_mark != '' ORDER BY 1 ASC",
            );

            let (min_ym, max_ym): (String, String) = conn
                .query_row(
                    "SELECT COALESCE(MIN(SUBSTR(REPLACE(release_date, '/', '-'), 1, 7)), '1999-01'),
                            COALESCE(MAX(SUBSTR(REPLACE(release_date, '/', '-'), 1, 7)), '2026-12')
                     FROM cards WHERE release_date != ''",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap_or(("1999-01".to_string(), "2026-12".to_string()));

            let favorites_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM cards WHERE is_favorite = 1",
                    [],
                    |row| row.get(0),
                )
                .unwrap_or(0);

            Ok(FilterOptions {
                supertypes,
                sets,
                origins,
                eras,
                subtypes,
                elements,
                rarities,
                foils,
                artists,
                stages,
                variants,
                legalities,
                game_rules,
                reg_marks,
                min_ym,
                max_ym,
                favorites_count,
            })
        })
    }

    #[tauri::command]
    pub fn search_cards(
        state: tauri::State<'_, DbState>,
        query: String,
        filter: Option<CardFilter>,
    ) -> Result<Vec<SearchItem>, String> {
        state.with_conn(|conn| search_cards_in_conn(conn, &query, filter))
    }

    #[tauri::command]
    pub fn set_window_always_on_top(window: tauri::Window, pinned: bool) -> Result<bool, String> {
        #[cfg(mobile)]
        {
            let _ = (window, pinned);
            return Ok(false);
        }

        #[cfg(desktop)]
        {
            window.set_always_on_top(pinned).map_err(|e| e.to_string())?;

            #[cfg(target_os = "linux")]
            {
                let is_wayland = std::env::var("XDG_SESSION_TYPE")
                    .map(|v| v.eq_ignore_ascii_case("wayland"))
                    .unwrap_or(false);
                let has_display = std::env::var("DISPLAY")
                    .map(|v| !v.trim().is_empty())
                    .unwrap_or(false);

                if !is_wayland && has_display {
                    let action = if pinned { "add,above" } else { "remove,above" };
                    let my_pid = std::process::id().to_string();
                    if let Ok(out) = std::process::Command::new("wmctrl").arg("-lp").output() {
                        let stdout = String::from_utf8_lossy(&out.stdout);
                        for line in stdout.lines() {
                            let parts: Vec<&str> = line.split_whitespace().collect();
                            if parts.len() >= 3 && parts[2] == my_pid {
                                let win_id = parts[0];
                                let _ = std::process::Command::new("wmctrl")
                                    .args(["-i", "-r", win_id, "-b", action])
                                    .output();
                            }
                        }
                    }
                    let _ = std::process::Command::new("wmctrl")
                        .args(["-r", "GuppyCard Widget", "-b", action])
                        .output();
                }
            }

            if pinned {
                let _ = window.set_focus();
            }
            Ok(pinned)
        }
    }

    #[tauri::command]
    pub fn generate_deck(
        state: tauri::State<'_, DbState>,
        req: DeckGenRequest,
    ) -> Result<GeneratedDeckResult, String> {
        state.with_conn(|conn| generate_deck_in_conn(conn, req))
    }

    #[tauri::command]
    pub fn get_evolution_chain(
        state: tauri::State<'_, DbState>,
        card_id: String,
    ) -> Result<Vec<String>, String> {
        state.with_conn(|conn| get_evolution_chain_in_conn(conn, &card_id))
    }

    #[tauri::command]
    pub fn get_db_status() -> DbStatus {
        let db_path = get_db_path();
        let ready = is_valid_db_file(&db_path);
        let bytes = fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
        let card_count = if ready {
            open_db_at(&db_path)
                .ok()
                .and_then(|c| {
                    c.query_row("SELECT COUNT(*) FROM cards", [], |r| r.get::<_, i64>(0))
                        .ok()
                })
                .unwrap_or(0)
        } else {
            0
        };
        DbStatus {
            local_db_ready: ready && card_count > 0,
            local_db_bytes: bytes,
            db_path: db_path.to_string_lossy().to_string(),
            card_count,
        }
    }

    #[tauri::command]
    pub async fn download_local_database(
        state: tauri::State<'_, DbState>,
    ) -> Result<DbStatus, String> {
        let db_path = get_db_path();
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let url = "https://raw.githubusercontent.com/tspitbull1/cardbase/main/src-tauri/resources/guppylm_cards.db.gz";
        let client = reqwest::Client::builder()
            .user_agent("GuppyCardWidget/0.1")
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|e| e.to_string())?;
        let resp = client.get(url).send().await.map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("Помилка завантаження БД: HTTP {}", resp.status()));
        }
        let gz_bytes = resp.bytes().await.map_err(|e| e.to_string())?;
        let tmp_path = db_path.with_extension("db.tmp");
        let existing_favs = if is_valid_db_file(&db_path) {
            read_existing_favorites(&db_path)
        } else {
            Vec::new()
        };

        let tmp_clone = tmp_path.clone();
        tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            use std::io::Read;
            let mut decoder = flate2::read::GzDecoder::new(&gz_bytes[..]);
            let mut out = fs::File::create(&tmp_clone).map_err(|e| e.to_string())?;
            let mut buf = [0u8; 65536];
            loop {
                let n = decoder.read(&mut buf).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                std::io::Write::write_all(&mut out, &buf[..n]).map_err(|e| e.to_string())?;
            }
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;

        state.reset();
        remove_db_wal_files(&db_path);
        fs::rename(&tmp_path, &db_path).map_err(|e| e.to_string())?;
        configure_db_once(&db_path);
        restore_favorites(&db_path, &existing_favs);
        Ok(get_db_status())
    }

    #[tauri::command]
    pub fn delete_local_database(state: tauri::State<'_, DbState>) -> Result<DbStatus, String> {
        if HAS_BUNDLED_DB.load(Ordering::SeqCst) || find_bundled_db(None).is_some() {
            return Err("Вбудовану десктопну базу не потрібно видаляти.".to_string());
        }
        state.reset();
        let db_path = get_db_path();
        let _ = fs::remove_file(&db_path);
        remove_db_wal_files(&db_path);
        if let Some(parent) = db_path.parent() {
            let _ = fs::remove_file(parent.join(".guppy_db_stamp"));
        }
        Ok(get_db_status())
    }

    #[tauri::command]
    pub fn get_offline_cache_stats() -> offline_cache::OfflineCacheStats {
        offline_cache::compute_stats(&get_db_path())
    }
    #[tauri::command]
    pub fn start_offline_download(hd: bool) -> Result<(), String> {
        offline_cache::start_bulk_download(get_db_path(), hd)
    }
    #[tauri::command]
    pub fn stop_offline_download() {
        offline_cache::DOWNLOAD_ACTIVE.store(false, std::sync::atomic::Ordering::SeqCst);
    }
    #[tauri::command]
    pub fn clear_offline_cache() -> Result<(), String> {
        offline_cache::clear_cache()
    }
    #[tauri::command]
    pub fn get_cached_card_image(card_id: String) -> Option<String> {
        offline_cache::read_cached_image_data_url(&card_id)
    }

    #[tauri::command]
    pub fn open_external_url(url: String) -> Result<(), String> {
        let trimmed = url.trim();
        if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
            return Err("Дозволені лише HTTP/HTTPS посилання".to_string());
        }

        #[cfg(target_os = "linux")]
        {
            let candidates = [
                "xdg-open",
                "gio",
                "sensible-browser",
                "google-chrome",
                "chromium",
                "firefox",
            ];
            let mut opened = false;
            for bin in candidates {
                let mut cmd = std::process::Command::new(bin);
                if bin == "gio" {
                    cmd.args(["open", trimmed]);
                } else {
                    cmd.arg(trimmed);
                }
                if cmd.spawn().is_ok() {
                    opened = true;
                    break;
                }
            }
            if !opened {
                return Err("Не вдалося відкрити системний браузер".to_string());
            }
        }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            std::process::Command::new("rundll32")
                .args(["url.dll,FileProtocolHandler", trimmed])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open")
                .arg(trimmed)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        #[cfg(any(target_os = "android", target_os = "ios"))]
        {
            return Err("OPEN_IN_WEBVIEW_FALLBACK".to_string());
        }
        Ok(())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let db_path = init_db_path(app);
            if let Ok(cache_dir) = app.path().app_cache_dir() {
                offline_cache::init_cache_dir(cache_dir.join("cards_cache"));
            }
            let conn = open_db_at(&db_path).ok();
            app.manage(DbState::new(conn));
            if is_valid_db_file(&db_path) {
                pricing::spawn_background_price_sync(db_path);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_random_card,
            commands::open_external_url,
            commands::get_filtered_card,
            commands::get_card_by_id,
            commands::toggle_favorite,
            commands::sync_favorites_list,
            commands::take_launch_card_id,
            commands::get_filter_options,
            commands::search_cards,
            commands::get_evolution_chain,
            commands::generate_deck,
            commands::set_window_always_on_top,
            commands::get_db_status,
            commands::download_local_database,
            commands::delete_local_database,
            commands::get_offline_cache_stats,
            commands::start_offline_download,
            commands::stop_offline_download,
            commands::clear_offline_cache,
            commands::get_cached_card_image
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_db_conn() -> Connection {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("guppylm_cards.db");
        open_db_at(&path).expect("unpacked resources/guppylm_cards.db should exist for tests")
    }

    fn count_matching(conn: &Connection, filter: &CardFilter) -> i64 {
        let (where_sql, params) = build_filter_where(filter);
        let sql = format!("SELECT COUNT(*) FROM cards WHERE {}", where_sql);
        conn.query_row(&sql, params_from_iter(params), |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn test_unicode_search_case_insensitive() {
        let conn = test_db_conn();
        for q in ["пікачу", "Пікачу", "ПІКАЧУ"] {
            let res = search_cards_in_conn(&conn, q, None).unwrap();
            assert_eq!(res.len(), 60, "expected 60 capped results for {}", q);
        }
        let oak_lower = search_cards_in_conn(&conn, "професор дуб", None).unwrap();
        let oak_title = search_cards_in_conn(&conn, "Професор Дуб", None).unwrap();
        assert!(!oak_lower.is_empty());
        assert_eq!(oak_lower.len(), oak_title.len());

        let char_upper = search_cards_in_conn(&conn, "ЧАРІЗ", None).unwrap();
        let char_lower = search_cards_in_conn(&conn, "чаріз", None).unwrap();
        assert!(char_upper.len() >= 19);
        assert_eq!(char_upper.len(), char_lower.len());
    }

    #[test]
    fn test_filter_rules_counts() {
        let conn = test_db_conn();

        let f_ability = CardFilter {
            game_rules: vec!["Покемони зі Здібністю (Ability)".to_string()],
            ..Default::default()
        };
        let ab_cnt = count_matching(&conn, &f_ability);
        assert_eq!(ab_cnt, 3888, "expected exact 3888 ability cards");

        let f_sup = CardFilter {
            game_rules: vec!["Тренери: Підтримка (Supporter, 1 за хід)".to_string()],
            ..Default::default()
        };
        let sup_cnt = count_matching(&conn, &f_sup);
        assert!(sup_cnt > 1000, "expected >1000 supporters, got {}", sup_cnt);

        let f_stad = CardFilter {
            game_rules: vec!["Тренери: Стадіони (Stadium)".to_string()],
            ..Default::default()
        };
        let stad_cnt = count_matching(&conn, &f_stad);
        assert_eq!(stad_cnt, 233, "expected exact 233 stadium cards");

        let f_unlim = CardFilter {
            legalities: vec!["Unlimited (Без обмежень)".to_string()],
            ..Default::default()
        };
        let unlim_cnt = count_matching(&conn, &f_unlim);
        assert_eq!(unlim_cnt, 20635, "all cards should be allowed in Unlimited");

        let f_poke = CardFilter {
            supertypes: vec!["Покемон".to_string()],
            ..Default::default()
        };
        assert_eq!(count_matching(&conn, &f_poke), 17430);
        let f_tr = CardFilter {
            supertypes: vec!["Тренер".to_string()],
            ..Default::default()
        };
        assert_eq!(count_matching(&conn, &f_tr), 2811);
        let f_en = CardFilter {
            supertypes: vec!["Енергія".to_string()],
            ..Default::default()
        };
        assert_eq!(count_matching(&conn, &f_en), 394);
    }

    fn assert_deck_strict_invariants(
        conn: &Connection,
        deck: &GeneratedDeckResult,
        mode: &str,
        expected_total: usize,
        glc_elem_opt: Option<&str>,
    ) {
        assert_eq!(deck.total_cards, expected_total, "mode={} wrong total", mode);
        let sum: usize = deck.entries.iter().map(|e| e.count).sum();
        assert_eq!(sum, expected_total, "mode={} sum mismatch", mode);

        let present_evo_names: std::collections::HashSet<String> = deck
            .entries
            .iter()
            .filter(|e| e.category == "pokemon" || e.category == "trainer")
            .map(|e| normalize_evo_name(&e.name_en))
            .collect();

        let mut playable_basics = 0usize;
        let mut canon_counts: HashMap<String, usize> = HashMap::new();
        let mut ace_spec_count = 0usize;
        let mut gold_star_count = 0usize;
        let mut radiant_count = 0usize;
        let mut prism_counts: HashMap<String, usize> = HashMap::new();
        let mut deck_energy_types: std::collections::HashSet<String> =
            std::collections::HashSet::new();

        for e in &deck.entries {
            let (supertype, subtype_en, stage, rarity, reg_mark, evolves_from, types, legalities, is_rule_box): (
                String,
                String,
                String,
                String,
                String,
                String,
                String,
                String,
                i64,
            ) = conn
                .query_row(
                    &format!(
                        "SELECT COALESCE(supertype, ''), COALESCE(card_subtype_en, ''), \
                                COALESCE(stage, ''), COALESCE(rarity_name, ''), \
                                COALESCE(regulation_mark, ''), COALESCE(evolves_from, ''), \
                                COALESCE(types, ''), COALESCE(legalities_json, ''), \
                                CASE WHEN {} THEN 1 ELSE 0 END \
                         FROM cards WHERE id = ?1",
                        RULE_BOX_SQL
                    ),
                    [&e.card_id],
                    |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get(4)?,
                            r.get(5)?,
                            r.get(6)?,
                            r.get(7)?,
                            r.get(8)?,
                        ))
                    },
                )
                .unwrap_or_else(|err| panic!("missing card {}: {}", e.card_id, err));

            if e.category == "pokemon" {
                assert!(
                    !is_legend_card(&subtype_en, &stage, &rarity, &e.name_en),
                    "LEGEND card must not be placed randomly: {}",
                    e.card_id
                );
                assert!(
                    !is_v_union_card(&subtype_en, &stage, &e.name_en),
                    "V-UNION card must not be placed randomly: {}",
                    e.card_id
                );
                if is_playable_basic_card(
                    &supertype,
                    &stage,
                    &evolves_from,
                    &subtype_en,
                    &rarity,
                    &e.name_en,
                ) {
                    playable_basics += e.count;
                } else {
                    let pre = normalize_evo_name(&evolves_from);
                    assert!(
                        !pre.is_empty() && present_evo_names.contains(&pre),
                        "mode={} orphan evolution {} (evolves_from='{}') not in deck",
                        mode,
                        e.name_en,
                        evolves_from
                    );
                }
                if let Some(glc_elem) = glc_elem_opt {
                    let en_t = uk_elem_to_en_type(glc_elem).unwrap();
                    assert!(
                        e.element == glc_elem || types_contains_en(&types, en_t),
                        "GLC pokemon {} ({} / {}) does not match {}",
                        e.name_en,
                        e.element,
                        types,
                        glc_elem
                    );
                }
            }

            if e.category == "trainer" {
                assert_ne!(
                    e.subtype, "Базова",
                    "Trainer {} must have clean Ukrainian subtype, not Базова",
                    e.name_en
                );
            }

            if e.category == "energy" {
                assert_eq!(
                    subtype_en.to_lowercase(),
                    "basic",
                    "Energy {} must be Basic Energy",
                    e.name_en
                );
                assert_ne!(e.element, "Дракон", "Energy element cannot be Дракон");
                assert_ne!(
                    e.element, "Безбарвний",
                    "Energy element cannot be Безбарвний"
                );
                if mode == "standard" || mode == "prerelease" {
                    assert!(
                        !e.name_en.to_lowercase().contains("fairy"),
                        "Fairy Energy is illegal in {}: {}",
                        mode,
                        e.name_en
                    );
                }
                deck_energy_types.insert(e.element.clone());
            } else {
                let canon = canonical_card_name(&e.name_en);
                *canon_counts.entry(canon.clone()).or_insert(0) += e.count;
                if rarity.to_lowercase().contains("ace spec") {
                    ace_spec_count += e.count;
                }
                if e.name_en.contains('★') || e.name_en.contains('☆') {
                    gold_star_count += e.count;
                }
                if e.name_en.to_lowercase().starts_with("radiant ") {
                    radiant_count += e.count;
                }
                if e.name_en.contains('◇') {
                    *prism_counts.entry(canon).or_insert(0) += e.count;
                }
            }

            if mode == "standard" || mode == "prerelease" {
                let compact_leg = legalities.to_lowercase().replace(' ', "");
                assert!(
                    compact_leg.contains("\"standard\":true"),
                    "Non-standard card in {}: {} ({})",
                    mode,
                    e.card_id,
                    legalities
                );
                if e.category == "pokemon" {
                    assert!(
                        matches!(reg_mark.as_str(), "H" | "I" | "J"),
                        "Rotated Pokémon in {}: {} (mark={})",
                        mode,
                        e.card_id,
                        reg_mark
                    );
                }
            } else if mode == "expanded" {
                assert!(
                    !EXPANDED_BANNED_IDS.contains(&e.card_id.as_str()),
                    "Expanded-banned card leaked: {}",
                    e.card_id
                );
            } else if mode == "glc" {
                assert_eq!(
                    is_rule_box, 0,
                    "Rule Box card leaked into GLC: {} ({})",
                    e.card_id, e.name_en
                );
                assert!(
                    !GLC_BANNED_IDS.contains(&e.card_id.as_str()),
                    "GLC-banned card leaked: {}",
                    e.card_id
                );
                assert!(
                    !e.name_en.to_lowercase().contains("double colorless"),
                    "Double Colorless Energy leaked into GLC: {}",
                    e.card_id
                );
            }
        }

        assert!(
            playable_basics >= 1,
            "mode={} must contain at least 1 playable Basic Pokémon",
            mode
        );
        assert!(
            ace_spec_count <= 1,
            "mode={} exceeded max 1 ACE SPEC ({})",
            mode,
            ace_spec_count
        );
        assert!(
            gold_star_count <= 1,
            "mode={} exceeded max 1 Gold Star ({})",
            mode,
            gold_star_count
        );
        assert!(
            radiant_count <= 1,
            "mode={} exceeded max 1 Radiant ({})",
            mode,
            radiant_count
        );
        for (p_name, p_cnt) in prism_counts {
            assert!(
                p_cnt <= 1,
                "mode={} exceeded max 1 Prism Star for {}",
                mode,
                p_name
            );
        }
        let max_copies = if mode == "glc" {
            1
        } else if mode == "prerelease" {
            40
        } else {
            4
        };
        for (cname, cnt) in canon_counts {
            assert!(
                cnt <= max_copies,
                "mode={} copy limit {} exceeded for canonical name '{}': {}",
                mode,
                max_copies,
                cname,
                cnt
            );
        }
        assert!(
            !deck_energy_types.is_empty() || deck.energy_count == 0,
            "expected energy types when energy_count > 0"
        );
    }

    #[test]
    fn test_canonical_name_and_shining_predicates() {
        assert_eq!(
            canonical_card_name("Professor's Research (Professor Magnolia)"),
            "professor's research"
        );
        assert_eq!(
            canonical_card_name("Professor's Research (Professor Turo)"),
            "professor's research"
        );
        assert_eq!(canonical_card_name("Boss's Orders (Ghetsis)"), "boss's orders");
        assert_eq!(canonical_card_name("Charizard δ"), "charizard");
        assert_eq!(normalize_evo_name("Nidoran♂"), "nidoran ♂");
        assert_eq!(normalize_evo_name("Nidoran♀ δ"), "nidoran ♀");

        assert!(is_classic_shining_card("neo4-109", "Shining Mewtwo", "Rare"));
        assert!(is_classic_shining_card(
            "cel25c-66_A",
            "Shining Magikarp",
            "Rare Shining"
        ));
        assert!(is_classic_shining_card("me55c-106", "Shining Celebi", "Rare"));
        assert!(!is_classic_shining_card("neo4-1", "Dark Ampharos", "Rare Holo"));
        assert!(!is_classic_shining_card(
            "sm35-40",
            "Shining Mew",
            "Ultra Rare"
        ));
        assert!(!is_classic_shining_card(
            "smp-SM70",
            "Shining Ho-Oh",
            "Promo"
        ));
    }

    #[test]
    fn test_rule_box_and_one_per_deck_filters() {
        let conn = test_db_conn();

        // All 46 ACE SPEC cards match ACE_SPEC_SQL and RULE_BOX_SQL
        let ace_cnt: i64 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM cards WHERE {}", ACE_SPEC_SQL),
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(ace_cnt, 46, "expected exact 46 ACE SPEC cards");

        // Zero false positives on Spiritomb, Lisia, Lost March, Wobbuffet, Unown [V], V Guard Energy
        for non_rb_id in [
            "bw11-87",
            "sm7-137",
            "sm7-164",
            "sm8-14",
            "sm8-87",
            "sm8-93",
            "sm12-147",
            "sm12-148",
            "dp6-79",
            "neo4-89",
            "swsh12-169",
            "swsh12-215",
        ] {
            let flagged: i64 = conn
                .query_row(
                    &format!("SELECT CASE WHEN {} THEN 1 ELSE 0 END FROM cards WHERE id = ?1", RULE_BOX_SQL),
                    [non_rb_id],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(flagged, 0, "{} must NOT be flagged as Rule Box", non_rb_id);
        }

        // Gold Stars, SV ACE SPECs, LEGEND, V-UNION MUST be flagged as Rule Box
        for rb_id in [
            "swshp-SWSH144",
            "sv5-152",
            "sv5-153",
            "sv8-191",
            "hgss1-111",
            "swshp-SWSH155",
            "sm6-96",
        ] {
            let flagged: i64 = conn
                .query_row(
                    &format!("SELECT CASE WHEN {} THEN 1 ELSE 0 END FROM cards WHERE id = ?1", RULE_BOX_SQL),
                    [rb_id],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(flagged, 1, "{} MUST be flagged as Rule Box", rb_id);
        }

        // Zero-padded Pokédex #025 / 025 returns exact 214 hits in Rust
        for raw_dex in ["#025", "025", "25"] {
            let f_dex = CardFilter {
                dex_number: Some(raw_dex.to_string()),
                ..Default::default()
            };
            assert_eq!(
                count_matching(&conn, &f_dex),
                214,
                "expected exact 214 Pikachu for {}",
                raw_dex
            );
        }
    }

    #[test]
    fn test_apostrophe_search_and_numeric_sorting() {
        let conn = test_db_conn();

        let ascii_hits = search_cards_in_conn(&conn, "Фарфеч'д", None).unwrap();
        let curly_hits = search_cards_in_conn(&conn, "Фарфеч’д", None).unwrap();
        let modifier_hits = search_cards_in_conn(&conn, "Фарфечʼд", None).unwrap();
        assert_eq!(ascii_hits.len(), 20);
        let ids_ascii: Vec<&str> = ascii_hits.iter().map(|i| i.id.as_str()).collect();
        let ids_curly: Vec<&str> = curly_hits.iter().map(|i| i.id.as_str()).collect();
        let ids_mod: Vec<&str> = modifier_hits.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids_ascii, ids_curly);
        assert_eq!(ids_ascii, ids_mod);

        // Numeric ordering: num_asc places numeric 1..307 before non-numeric (!, ?, A..Z)
        let asc_sql = format!(
            "SELECT card_number, card_num_val(card_number) FROM cards ORDER BY {}",
            build_order_by(&Some("num_asc".to_string()))
        );
        let mut stmt = conn.prepare(&asc_sql).unwrap();
        let asc_rows: Vec<(String, i64)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .flatten()
            .collect();
        assert_eq!(asc_rows.len(), 20635);
        assert_eq!(asc_rows[0].1, 1);
        assert_eq!(asc_rows.last().unwrap().1, CARD_NUM_NON_NUMERIC);
        // Verify strictly monotonic card_num_val in asc
        for w in asc_rows.windows(2) {
            assert!(w[0].1 <= w[1].1, "num_asc out of order: {:?} > {:?}", w[0], w[1]);
        }

        // Numeric ordering: num_desc places max numeric (307) first and non-numeric last
        let desc_sql = format!(
            "SELECT card_number, card_num_val(card_number) FROM cards ORDER BY {}",
            build_order_by(&Some("num_desc".to_string()))
        );
        let mut stmt_d = conn.prepare(&desc_sql).unwrap();
        let desc_rows: Vec<(String, i64)> = stmt_d
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .flatten()
            .collect();
        assert_eq!(desc_rows.len(), 20635);
        assert_eq!(desc_rows[0].1, 307);
        assert_eq!(desc_rows.last().unwrap().1, CARD_NUM_NON_NUMERIC);
        assert_eq!(extract_card_num_val("TG01"), 1);
        assert_eq!(extract_card_num_val("SWSH001"), 1);
        assert_eq!(extract_card_num_val("!"), CARD_NUM_NON_NUMERIC);
    }

    #[test]
    fn test_secondary_indexes_used_in_explain_query_plan() {
        let conn = test_db_conn();

        let assert_uses_index = |sql: &str, expected_idx: &str| {
            let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {}", sql)).unwrap();
            let details: Vec<String> = stmt
                .query_map([], |r| r.get::<_, String>(3))
                .unwrap()
                .flatten()
                .collect();
            let joined = details.join(" | ");
            assert!(
                joined.contains(expected_idx),
                "Expected '{}' in EXPLAIN QUERY PLAN for [{}], got: {}",
                expected_idx,
                sql,
                joined
            );
        };

        assert_uses_index(
            "SELECT id FROM cards WHERE primary_element IN ('Вогонь')",
            "idx_cards_element",
        );
        assert_uses_index(
            "SELECT id FROM cards WHERE set_name_ua IN ('Базовий сет')",
            "idx_cards_set_ua",
        );
        assert_uses_index(
            "SELECT id FROM cards WHERE rarity_name IN ('Rare')",
            "idx_cards_rarity",
        );
        assert_uses_index(
            "SELECT id FROM cards WHERE stage IN ('Базова стадія')",
            "idx_cards_stage",
        );
        assert_uses_index(
            "SELECT COUNT(*) FROM cards WHERE is_favorite = 1",
            "idx_cards_favorite",
        );
        assert_uses_index(
            "SELECT id FROM cards WHERE supertype IN ('Покемон')",
            "idx_cards_supertype",
        );
        assert_uses_index(
            "SELECT id FROM cards WHERE release_date >= '2024/01/01' AND release_date <= '2026/12/31'",
            "idx_cards_release_date",
        );
        assert_uses_index(
            "SELECT id FROM cards ORDER BY price_estimate_2026_uah ASC LIMIT 1",
            "idx_cards_price_uah",
        );
        assert_uses_index(
            "SELECT name_en FROM cards WHERE name_en COLLATE NOCASE IN ('pikachu', 'pikachu δ') LIMIT 1",
            "idx_cards_name_en",
        );
        assert_uses_index(
            "SELECT DISTINCT name_en FROM cards WHERE supertype IN ('Pokémon', 'Покемон') AND evolves_from COLLATE NOCASE IN ('eevee', 'eevee δ')",
            "idx_cards_evolves_from",
        );
    }

    #[test]
    fn test_wal_cleanup_stamp_and_favorites_json_helpers() {
        let tmp_dir = std::env::temp_dir().join(format!("guppy_wal_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp_dir);
        fs::create_dir_all(&tmp_dir).unwrap();

        let db_file = tmp_dir.join("guppylm_cards.db");
        let wal_file = db_file.with_extension("db-wal");
        let shm_file = db_file.with_extension("db-shm");
        fs::write(&db_file, vec![0u8; 8192]).unwrap();
        fs::write(&wal_file, b"stale-wal").unwrap();
        fs::write(&shm_file, b"stale-shm").unwrap();

        let stamp = compute_db_stamp(&db_file);
        let parts: Vec<&str> = stamp.split('-').collect();
        assert_eq!(parts.len(), 3, "stamp should be len-mtime-version: {}", stamp);
        assert_eq!(parts[0], "8192");
        assert!(parts[1].parse::<u64>().unwrap() > 0);
        assert_eq!(parts[2], env!("CARGO_PKG_VERSION"));

        remove_db_wal_files(&db_file);
        assert!(!wal_file.exists(), "db-wal must be removed");
        assert!(!shm_file.exists(), "db-shm must be removed");
        assert!(db_file.exists(), "db file itself must remain");

        let favs = vec!["base1-4".to_string(), "bw10-29".to_string()];
        persist_favorites_json(&db_file, &favs);
        let raw_json = fs::read_to_string(tmp_dir.join("guppy_favorites.json")).unwrap();
        let parsed: Vec<String> = serde_json::from_str(&raw_json).unwrap();
        assert_eq!(parsed, favs);

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_generate_deck_invariants() {
        let conn = test_db_conn();

        // Standard 60 across Fire, Dragon, Colorless, Fairy (falls back to Colorless, 0 Fairy Energy)
        for elem in ["Вогонь", "Дракон", "Безбарвний", "Фея", "auto"] {
            let std_deck = generate_deck_in_conn(
                &conn,
                DeckGenRequest {
                    mode_id: "standard".to_string(),
                    element: Some(elem.to_string()),
                    year_from: Some(2024),
                    year_to: Some(2026),
                    archetype: Some("evolution".to_string()),
                    prefer_favorites: false,
                },
            )
            .unwrap_or_else(|e| panic!("Standard {} failed: {}", elem, e));
            assert_deck_strict_invariants(&conn, &std_deck, "standard", 60, None);
        }

        // Dragon decks match their Pokémon attack costs (not blind 100% Fire)
        let mut saw_non_fire_energy_in_dragon = false;
        for _ in 0..5 {
            let drg_deck = generate_deck_in_conn(
                &conn,
                DeckGenRequest {
                    mode_id: "standard".to_string(),
                    element: Some("Дракон".to_string()),
                    year_from: Some(2024),
                    year_to: Some(2026),
                    archetype: Some("balanced".to_string()),
                    prefer_favorites: false,
                },
            )
            .unwrap();
            assert_deck_strict_invariants(&conn, &drg_deck, "standard", 60, None);
            if drg_deck
                .entries
                .iter()
                .any(|e| e.category == "energy" && e.element != "Вогонь")
            {
                saw_non_fire_energy_in_dragon = true;
            }
        }
        assert!(
            saw_non_fire_energy_in_dragon,
            "Dragon decks should allocate non-Fire attack-matching Basic Energies"
        );

        // Colorless decks should not be hardcoded 100% Fire across repeated runs
        let mut colorless_energy_elems = std::collections::HashSet::new();
        for _ in 0..8 {
            let clr_deck = generate_deck_in_conn(
                &conn,
                DeckGenRequest {
                    mode_id: "standard".to_string(),
                    element: Some("Безбарвний".to_string()),
                    year_from: Some(2024),
                    year_to: Some(2026),
                    archetype: Some("balanced".to_string()),
                    prefer_favorites: false,
                },
            )
            .unwrap();
            assert_deck_strict_invariants(&conn, &clr_deck, "standard", 60, None);
            for e in clr_deck.entries.iter().filter(|e| e.category == "energy") {
                colorless_energy_elems.insert(e.element.clone());
            }
        }
        assert!(
            colorless_energy_elems.len() > 1 || !colorless_energy_elems.contains("Вогонь"),
            "Colorless decks should not blindly default 100% to Fire Energy"
        );

        // Expanded 60
        let exp_deck = generate_deck_in_conn(
            &conn,
            DeckGenRequest {
                mode_id: "expanded".to_string(),
                element: Some("Вода".to_string()),
                year_from: Some(2011),
                year_to: Some(2026),
                archetype: Some("balanced".to_string()),
                prefer_favorites: false,
            },
        )
        .unwrap();
        assert_deck_strict_invariants(&conn, &exp_deck, "expanded", 60, None);

        // GLC 60 mono-element (including dual-type support) singleton, 0 Rule Box, 0 GLC bans
        for glc_elem in ["Вода", "Темрява", "Трава", "Дракон"] {
            let glc_deck = generate_deck_in_conn(
                &conn,
                DeckGenRequest {
                    mode_id: "glc".to_string(),
                    element: Some(glc_elem.to_string()),
                    year_from: Some(2011),
                    year_to: Some(2026),
                    archetype: Some("evolution".to_string()),
                    prefer_favorites: false,
                },
            )
            .unwrap();
            assert_deck_strict_invariants(&conn, &glc_deck, "glc", 60, Some(glc_elem));
        }

        // GLC with impossible element returns Err (never 0-Basic deck!)
        let err_res = generate_deck_in_conn(
            &conn,
            DeckGenRequest {
                mode_id: "glc".to_string(),
                element: Some("НеіснуючийТип".to_string()),
                year_from: Some(2011),
                year_to: Some(2026),
                archetype: Some("balanced".to_string()),
                prefer_favorites: false,
            },
        );
        assert!(
            err_res.is_err(),
            "GLC with 0 playable Basics must return Err"
        );

        // Unlimited 60 (including 2010 HGSS era where LEGEND halves exist)
        let unlim_deck = generate_deck_in_conn(
            &conn,
            DeckGenRequest {
                mode_id: "unlimited".to_string(),
                element: Some("Вогонь".to_string()),
                year_from: Some(2010),
                year_to: Some(2010),
                archetype: Some("balanced".to_string()),
                prefer_favorites: false,
            },
        )
        .unwrap();
        assert_deck_strict_invariants(&conn, &unlim_deck, "unlimited", 60, None);

        // Pre-release 40
        let pre_deck = generate_deck_in_conn(
            &conn,
            DeckGenRequest {
                mode_id: "prerelease".to_string(),
                element: Some("Трава".to_string()),
                year_from: Some(2024),
                year_to: Some(2026),
                archetype: Some("balanced".to_string()),
                prefer_favorites: false,
            },
        )
        .unwrap();
        assert_deck_strict_invariants(&conn, &pre_deck, "prerelease", 40, None);
    }

    #[test]
    fn test_evolution_chains_branching_and_normalization() {
        let conn = test_db_conn();

        // Nidorino -> Nidoran ♂ -> Nidorino -> Nidoking (-> Nidoking BREAK)
        let nido = get_evolution_chain_in_conn(&conn, "base1-37").unwrap();
        assert!(
            nido.len() >= 3,
            "Nidorino chain should have >=3 stages: {:?}",
            nido
        );
        assert!(
            nido[0].contains("Nidoran ♂"),
            "Stage 0 should be Nidoran ♂: {:?}",
            nido
        );
        assert!(
            nido[1].contains("Nidorino"),
            "Stage 1 should be Nidorino: {:?}",
            nido
        );
        assert!(
            nido[2].contains("Nidoking"),
            "Stage 2 should be Nidoking: {:?}",
            nido
        );

        // Nidorina δ -> Nidoran ♀ -> Nidorina δ -> Nidoqueen
        let nido_f = get_evolution_chain_in_conn(&conn, "ex15-34").unwrap();
        assert!(
            nido_f.len() >= 3,
            "Nidorina δ chain should have >=3 stages: {:?}",
            nido_f
        );
        assert!(nido_f[0].contains("Nidoran ♀"));
        assert!(nido_f[2].contains("Nidoqueen"));

        // Eevee -> multiple branching Eeveelutions (-> LV.X)
        let eevee = get_evolution_chain_in_conn(&conn, "base2-51").unwrap();
        assert!(
            eevee.len() >= 2,
            "Eevee chain should have >=2 stages: {:?}",
            eevee
        );
        assert!(eevee[0].contains("Eevee"));
        assert!(eevee[1].contains("Vaporeon"), "missing Vaporeon: {}", eevee[1]);
        assert!(eevee[1].contains("Jolteon"), "missing Jolteon: {}", eevee[1]);
        assert!(eevee[1].contains("Flareon"), "missing Flareon: {}", eevee[1]);
        assert!(eevee[1].contains("Espeon"), "missing Espeon: {}", eevee[1]);
        assert!(eevee[1].contains("Umbreon"), "missing Umbreon: {}", eevee[1]);

        // Tauros (non-evolving) -> empty Vec matching Web
        let tauros = get_evolution_chain_in_conn(&conn, "base2-47").unwrap();
        assert!(
            tauros.is_empty(),
            "Non-evolving Tauros should return empty chain, got {:?}",
            tauros
        );
    }

    #[test]
    fn test_glc_decoupling_dual_type_and_banlists() {
        let conn = test_db_conn();

        // Dual-type Steam Siege Shiftry (Grass,Darkness) matches both Трава and Темрява
        let (shiftry_elem, shiftry_types): (String, String) = conn
            .query_row(
                "SELECT primary_element, types FROM cards WHERE id = 'xy11-11'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(shiftry_elem, "Трава");
        assert!(types_contains_en(&shiftry_types, "Grass"));
        assert!(types_contains_en(&shiftry_types, "Darkness"));

        // GLC card pool filter excludes GLC-banned cards & Double Colorless Energy
        let f_glc = CardFilter {
            game_rules: vec!["Формат GLC (без Rule Box)".to_string()],
            ..Default::default()
        };
        let (glc_where, glc_params) = build_filter_where(&f_glc);
        for banned_id in ["xy4-93", "sm11-205", "swsh45-21", "swsh2-174", "bw4-92"] {
            let cnt: i64 = conn
                .query_row(
                    &format!("SELECT COUNT(*) FROM cards WHERE id = '{}' AND ({})", banned_id, glc_where),
                    params_from_iter(glc_params.clone()),
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(cnt, 0, "GLC-banned {} must be excluded from GLC filter", banned_id);
        }

        // Scoop Up Net (swsh2-165) & Reset Stamp (sm11-206) are legal in GLC despite being banned in Expanded
        for glc_legal_id in ["swsh2-165", "sm11-206"] {
            let cnt: i64 = conn
                .query_row(
                    &format!("SELECT COUNT(*) FROM cards WHERE id = '{}' AND ({})", glc_legal_id, glc_where),
                    params_from_iter(glc_params.clone()),
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(cnt, 1, "GLC-legal {} must remain allowed in GLC", glc_legal_id);
        }

        // Expanded filter blocks Expanded-banned printings
        let f_exp = CardFilter {
            legalities: vec!["Expanded (Розширений)".to_string()],
            ..Default::default()
        };
        let (exp_where, exp_params) = build_filter_where(&f_exp);
        for exp_banned_id in ["swsh8-21", "xy7-75a", "sm115-60", "sm12-83", "base6-69"] {
            let cnt: i64 = conn
                .query_row(
                    &format!("SELECT COUNT(*) FROM cards WHERE id = '{}' AND ({})", exp_banned_id, exp_where),
                    params_from_iter(exp_params.clone()),
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(cnt, 0, "Expanded-banned {} must be excluded", exp_banned_id);
        }
    }

    #[test]
    fn test_offline_cache_extract_set_and_num() {
        assert_eq!(
            offline_cache::extract_set_and_num("bw10-29", "bw10", "29/101"),
            Some(("bw10".to_string(), "29".to_string()))
        );
        assert_eq!(
            offline_cache::extract_set_and_num("zsv10pt5-153", "zsv10pt5", "153/86"),
            Some(("zsv10pt5".to_string(), "153".to_string()))
        );
        assert_eq!(
            offline_cache::extract_set_and_num("sv3pt5-151", "sv3pt5", "151"),
            Some(("sv3pt5".to_string(), "151".to_string()))
        );
    }

    #[test]
    fn test_card_select_cols_and_db_state() {
        let state = DbState::new(Some(test_db_conn()));
        let card = state
            .with_conn(|conn| {
                let sql = format!(
                    "SELECT {} FROM cards WHERE id = ?1 LIMIT 1",
                    CARD_SELECT_COLS
                );
                query_card_by_sql(conn, &sql, vec![SqlValue::Text("base1-4".to_string())])
            })
            .expect("CARD_SELECT_COLS query should succeed on slimmed schema");
        assert_eq!(card.id, "base1-4");
        assert_eq!(card.name_uk.as_deref(), Some("Чарізард"));
        assert!(!card.all_meta.contains_key("name_ua"));
        assert!(!card.all_meta.contains_key("layout_json"));
    }

    #[test]
    fn test_tcgdex_fallback_candidates_and_mime() {
        assert_eq!(offline_cache::direct_tcgdex_set("me1"), Some(("me", "me01")));
        assert_eq!(offline_cache::direct_tcgdex_set("me2"), Some(("me", "me02")));
        assert_eq!(
            resolve_card_image("me1-1", None).as_deref(),
            Some("https://assets.tcgdex.net/en/me/me01/001/high.webp")
        );
        assert_eq!(
            resolve_card_image("me2-5", None).as_deref(),
            Some("https://assets.tcgdex.net/en/me/me02/005/high.webp")
        );

        let me1 = offline_cache::build_tcgdex_image_candidates("me1", "1");
        assert!(me1.iter().any(|u| u == "https://assets.tcgdex.net/en/me/me01/001/high.webp"));
        let me2 = offline_cache::build_tcgdex_image_candidates("me2", "12");
        assert!(me2.iter().any(|u| u == "https://assets.tcgdex.net/en/me/me02/012/high.webp"));
        let swsh10tg = offline_cache::build_tcgdex_image_candidates("swsh10tg", "TG01");
        assert_eq!(
            swsh10tg.first().map(String::as_str),
            Some("https://assets.tcgdex.net/en/swsh/swsh10/TG01/high.webp")
        );
        let cel25 = offline_cache::build_tcgdex_image_candidates("cel25", "1");
        assert!(cel25.iter().any(|u| u == "https://assets.tcgdex.net/en/swsh/cel25/001/high.webp"));
        let cel25c = offline_cache::build_tcgdex_image_candidates("cel25c", "15_A");
        assert!(cel25c.iter().any(|u| u == "https://assets.tcgdex.net/en/swsh/cel25/15_A/high.webp"));
        let gg = offline_cache::build_tcgdex_image_candidates("swsh12pt5gg", "GG01");
        assert!(gg.iter().any(|u| u == "https://assets.tcgdex.net/en/swsh/swsh12.5/GG01/high.webp"));
        let pop1 = offline_cache::build_tcgdex_image_candidates("pop1", "1");
        assert!(pop1.iter().any(|u| u == "https://assets.tcgdex.net/en/pop/pop1/001/high.webp"));
        let si1 = offline_cache::build_tcgdex_image_candidates("si1", "1");
        assert!(si1.iter().any(|u| u == "https://assets.tcgdex.net/en/neo/si1/001/high.webp"));
        let ru1 = offline_cache::build_tcgdex_image_candidates("ru1", "1");
        assert!(ru1.iter().any(|u| u == "https://assets.tcgdex.net/en/pl/ru1/001/high.webp"));

        let sv85 = offline_cache::build_tcgdex_image_candidates("sv8pt5", "15");
        assert!(sv85.iter().any(|u| u == "https://assets.tcgdex.net/en/sv/sv08.5/015/high.webp"));
        let rsv = offline_cache::build_tcgdex_image_candidates("rsv10pt5", "4");
        assert!(rsv.iter().any(|u| u == "https://assets.tcgdex.net/en/sv/sv10.5w/004/high.webp"));

        assert!(offline_cache::is_no_scan_set("me55c"));
        assert!(offline_cache::is_no_scan_set("mcd14"));
        assert!(offline_cache::build_tcgdex_image_candidates("me55c", "1").is_empty());
        let me55 = offline_cache::build_tcgdex_image_candidates("me55", "1");
        assert_eq!(me55.first().map(String::as_str), Some("https://assets.tcgdex.net/en/me/30th/001/high.webp"));
        assert_eq!(
            resolve_card_image("me3-1", None).as_deref(),
            Some("https://assets.tcgdex.net/en/me/me03/001/high.webp")
        );
        assert_eq!(
            resolve_card_image("me55-1", None).as_deref(),
            Some("https://assets.tcgdex.net/en/me/30th/001/high.webp")
        );
        assert!(
            resolve_card_image("me55c-1", None)
                .as_deref()
                .map(|s| s.starts_with("data:image/webp;base64,"))
                .unwrap_or(false)
        );

        assert_eq!(offline_cache::detect_image_mime(b"RIFF\x00\x00\x00\x00WEBP"), "image/webp");
        assert_eq!(offline_cache::detect_image_mime(&[0xFF, 0xD8, 0xFF, 0xE0]), "image/jpeg");
        assert_eq!(offline_cache::detect_image_mime(&[0x89, 0x50, 0x4E, 0x47]), "image/png");
    }
}

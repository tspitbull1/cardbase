mod offline_cache;
mod pricing;

use rusqlite::{Connection, Result, params_from_iter, types::Value as SqlValue};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::hash::Hasher;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::Duration;
use tauri::Manager;

static DB_PATH: OnceLock<PathBuf> = OnceLock::new();
static DB_LIFECYCLE_LOCK: OnceLock<RwLock<()>> = OnceLock::new();
static DEFAULT_BACK_DATA_URL: OnceLock<String> = OnceLock::new();

fn db_lifecycle_lock() -> &'static RwLock<()> {
    DB_LIFECYCLE_LOCK.get_or_init(|| RwLock::new(()))
}

pub(crate) fn db_read_guard() -> Result<RwLockReadGuard<'static, ()>, String> {
    db_lifecycle_lock()
        .read()
        .map_err(|e| format!("DB lifecycle read lock poisoned: {}", e))
}

fn db_write_guard() -> Result<RwLockWriteGuard<'static, ()>, String> {
    db_lifecycle_lock()
        .write()
        .map_err(|e| format!("DB lifecycle write lock poisoned: {}", e))
}

pub struct DbState(pub Mutex<Option<Connection>>);

impl DbState {
    pub fn new(conn: Option<Connection>) -> Self {
        Self(Mutex::new(conn))
    }

    pub fn with_conn<T>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        let _lifecycle = db_read_guard()?;
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            *guard = Some(open_db()?);
        }
        f(guard.as_ref().unwrap())
    }

    pub fn reset(&self) {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(conn) = guard.as_ref() {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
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

const RULE_BOX_SQL: &str = "(LOWER(COALESCE(name_en, '')) LIKE '% ex' \
    OR LOWER(COALESCE(name_en, '')) LIKE '%-ex' \
    OR LOWER(COALESCE(name_en, '')) LIKE '%-gx' \
    OR LOWER(COALESCE(name_en, '')) LIKE '% gx' \
    OR LOWER(COALESCE(name_en, '')) LIKE '% v' \
    OR LOWER(COALESCE(name_en, '')) LIKE '% vmax' \
    OR LOWER(COALESCE(name_en, '')) LIKE '% vstar' \
    OR LOWER(COALESCE(name_en, '')) LIKE '%tag team%' \
    OR LOWER(COALESCE(name_en, '')) LIKE 'radiant %' \
    OR LOWER(COALESCE(name_en, '')) LIKE '%prism star%' \
    OR COALESCE(name_en, '') LIKE '%◇%' \
    OR LOWER(COALESCE(name_en, '')) LIKE '%v-union%' \
    OR LOWER(COALESCE(name_en, '')) LIKE '% break' \
    OR LOWER(COALESCE(card_subtype_ua, '')) IN ('ex', 'gx', 'v', 'vmax', 'vstar', 'mega', 'tag team') \
    OR LOWER(COALESCE(card_subtype_en, '')) IN ('ex', 'gx', 'v', 'vmax', 'vstar', 'mega', 'tag team', 'break', 'v-union', 'ace spec', 'prism star') \
    OR stage IN ('VMAX', 'VSTAR', 'Мега-еволюція (MEGA)', 'V-UNION', 'BREAK-еволюція') \
    OR LOWER(COALESCE(stage, '')) IN ('mega evolution', 'v-union', 'break-evolution')\
)";

const EXPANDED_BAN_SQL: &str = "(\
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'lysandre''s trump card' AND LOWER(COALESCE(set_name_en, '')) LIKE '%phantom forces%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, '') , 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) IN ('99','118')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'archeops' AND ((LOWER(COALESCE(set_name_en, '')) LIKE '%noble victories%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '67') OR (LOWER(COALESCE(set_name_en, '')) LIKE '%dark explorers%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '110'))) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'forest of giant plants' AND LOWER(COALESCE(set_name_en, '')) LIKE '%ancient origins%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '74') OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'ghetsis' AND LOWER(COALESCE(set_name_en, '')) LIKE '%plasma freeze%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) IN ('101','115')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'hex maniac' AND LOWER(COALESCE(set_name_en, '')) LIKE '%ancient origins%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) IN ('75','75a')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'puzzle of time' AND LOWER(COALESCE(set_name_en, '')) LIKE '%breakpoint%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '109') OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'delinquent' AND LOWER(COALESCE(set_name_en, '')) LIKE '%breakpoint%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) IN ('98','98a','98b')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'maxie''s hidden ball trick' AND LOWER(COALESCE(set_name_en, '')) LIKE '%primal clash%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) IN ('133','158')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'unown' AND LOWER(COALESCE(set_name_en, '')) LIKE '%lost thunder%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) IN ('90','91')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'jessie & james' AND LOWER(COALESCE(set_name_en, '')) LIKE '%hidden fates%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) IN ('58','68')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'chip-chip ice axe' AND LOWER(COALESCE(set_name_en, '')) LIKE '%unbroken bonds%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '165') OR \
    (LOWER(REPLACE(TRIM(COALESCE(name_en, '')), 'é', 'e')) = 'flabebe' AND LOWER(COALESCE(set_name_en, '')) LIKE '%forbidden light%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '83') OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'island challenge amulet' AND LOWER(COALESCE(set_name_en, '')) LIKE '%cosmic eclipse%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) IN ('194','265')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'lt. surge''s strategy' AND ((LOWER(COALESCE(set_name_en, '')) LIKE '%unbroken bonds%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '178') OR (LOWER(COALESCE(set_name_en, '')) LIKE '%hidden fates%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '60'))) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'marshadow' AND ((LOWER(COALESCE(set_name_en, '')) LIKE '%shining legends%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '45') OR LOWER(COALESCE(card_number, '')) LIKE 'sm85%')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'mismagius' AND LOWER(COALESCE(set_name_en, '')) LIKE '%unbroken bonds%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '78') OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'red card' AND ((LOWER(TRIM(COALESCE(set_name_en, ''))) = 'xy' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '124') OR (LOWER(COALESCE(set_name_en, '')) LIKE '%generations%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '71'))) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'reset stamp' AND LOWER(COALESCE(set_name_en, '')) LIKE '%unified minds%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) IN ('206','206a','253')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'milotic' AND LOWER(COALESCE(set_name_en, '')) LIKE '%flashfire%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '23') OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'oranguru' AND LOWER(COALESCE(set_name_en, '')) LIKE '%ultra prism%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '114') OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'sableye' AND LOWER(COALESCE(set_name_en, '')) LIKE '%dark explorers%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '62') OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'shaymin-ex' AND LOWER(COALESCE(set_name_en, '')) LIKE '%roaring skies%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) IN ('77','77a','106')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'scoop up net' AND LOWER(COALESCE(set_name_en, '')) LIKE '%rebel clash%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) IN ('165','207')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'duskull' AND LOWER(COALESCE(set_name_en, '')) LIKE '%cosmic eclipse%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '83') OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'flapple' AND ((LOWER(COALESCE(set_name_en, '')) LIKE '%rebel clash%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) = '22') OR (LOWER(COALESCE(set_name_en, '')) LIKE '%shining fates%' AND LOWER(COALESCE(card_number, '')) LIKE 'sv013%') OR (LOWER(COALESCE(set_name_en, '')) LIKE '%astral radiance%' AND LOWER(COALESCE(card_number, '')) LIKE 'tg02%') OR (LOWER(COALESCE(set_name_en, '')) LIKE '%promo%' AND LOWER(COALESCE(card_number, '')) LIKE 'swsh022%'))) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'medicham v' AND LOWER(COALESCE(set_name_en, '')) LIKE '%evolving skies%' AND LOWER(LTRIM(SUBSTR(COALESCE(card_number, ''), 1, INSTR(COALESCE(card_number, '') || '/', '/') - 1), '0')) IN ('83','185','186'))\
)";

const TOURNAMENT_ILLEGAL_SQL: &str = "(\
    LOWER(COALESCE(rules_summary, '')) LIKE '%cannot be used in official tournaments%' OR \
    LOWER(COALESCE(rules_fixed, '')) LIKE '%cannot be used in official tournaments%' OR \
    LOWER(COALESCE(rules_summary, '')) LIKE '%may not be used in official tournaments%' OR \
    LOWER(COALESCE(rules_fixed, '')) LIKE '%may not be used in official tournaments%' OR \
    LOWER(COALESCE(rules_summary, '')) LIKE '%not legal for official tournament play%' OR \
    LOWER(COALESCE(rules_fixed, '')) LIKE '%not legal for official tournament play%' OR \
    LOWER(COALESCE(rules_summary, '')) LIKE '%не можна використовувати в офіційних турнірах%' OR \
    LOWER(COALESCE(rules_fixed, '')) LIKE '%не можна використовувати в офіційних турнірах%'\
)";

const GLC_BAN_SQL: &str = "(\
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'chip-chip ice axe' AND LOWER(COALESCE(set_name_en, '')) LIKE '%unbroken bonds%' AND (card_number = '165' OR card_number LIKE '165/%')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'dimension valley' AND LOWER(COALESCE(set_name_en, '')) LIKE '%phantom forces%' AND (card_number = '93' OR card_number LIKE '93/%')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'double colorless energy') OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'duskull' AND LOWER(COALESCE(set_name_en, '')) LIKE '%cosmic eclipse%' AND (card_number = '83' OR card_number LIKE '83/%')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'forest of giant plants' AND LOWER(COALESCE(set_name_en, '')) LIKE '%ancient origins%' AND (card_number = '74' OR card_number LIKE '74/%')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'hiker' AND ((LOWER(COALESCE(set_name_en, '')) LIKE '%celestial storm%' AND (card_number = '133' OR card_number LIKE '133/%')) OR (LOWER(COALESCE(set_name_en, '')) LIKE '%hidden fates%' AND LOWER(COALESCE(card_number, '')) LIKE 'sv85%'))) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'kyogre' AND LOWER(COALESCE(set_name_en, '')) LIKE '%shining fates%' AND CAST(card_number AS INTEGER) = 21) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'lysandre''s trump card' AND LOWER(COALESCE(set_name_en, '')) LIKE '%phantom forces%' AND (card_number IN ('99', '118') OR card_number LIKE '99/%' OR card_number LIKE '118/%')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'marshadow' AND ((LOWER(COALESCE(set_name_en, '')) LIKE '%shining legends%' AND (card_number = '45' OR card_number LIKE '45/%')) OR LOWER(COALESCE(card_number, '')) LIKE 'sm85%')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'oranguru' AND LOWER(COALESCE(set_name_en, '')) LIKE '%ultra prism%' AND (card_number = '114' OR card_number LIKE '114/%')) OR \
    (LOWER(REPLACE(TRIM(COALESCE(name_en, '')), 'é', 'e')) = 'pokemon research lab' AND LOWER(COALESCE(set_name_en, '')) LIKE '%unified minds%' AND (card_number = '205' OR card_number LIKE '205/%')) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'raikou' AND LOWER(COALESCE(set_name_en, '')) LIKE '%vivid voltage%' AND CAST(card_number AS INTEGER) = 50) OR \
    (LOWER(TRIM(COALESCE(name_en, ''))) = 'twin energy' AND LOWER(COALESCE(set_name_en, '')) LIKE '%rebel clash%' AND (card_number IN ('174', '209') OR card_number LIKE '174/%' OR card_number LIKE '209/%'))\
)";

const SUPPORTER_SQL: &str = "(LOWER(COALESCE(card_subtype_en, '')) LIKE '%supporter%' \
    OR LOWER(COALESCE(card_subtype_ua, '')) LIKE '%підтримк%' \
    OR LOWER(COALESCE(rules_summary, '')) LIKE '%supporter%' \
    OR COALESCE(rules_summary, '') LIKE '%підтримк%' \
    OR COALESCE(rules_summary, '') LIKE '%Підтримк%' \
    OR COALESCE(rules_summary, '') LIKE '%лише 1 карт%' \
    OR COALESCE(rules_summary, '') LIKE '%лише одну карт%')";

const STADIUM_SQL: &str = "(LOWER(COALESCE(card_subtype_en, '')) LIKE '%stadium%' \
    OR LOWER(COALESCE(card_subtype_ua, '')) LIKE '%стадіон%' \
    OR LOWER(COALESCE(rules_summary, '')) LIKE '%stadium%' \
    OR COALESCE(rules_summary, '') LIKE '%стадіон%' \
    OR COALESCE(rules_summary, '') LIKE '%Стадіон%')";

const ABILITY_SQL: &str = "(COALESCE(rules_summary, '') LIKE '%Здатність:%' \
    OR COALESCE(rules_summary, '') LIKE '%здатність:%' \
    OR COALESCE(rules_summary, '') LIKE '%Здібність:%' \
    OR COALESCE(rules_summary, '') LIKE '%здібність:%' \
    OR COALESCE(rules_summary, '') LIKE '%Здатність Покемона:%' \
    OR COALESCE(rules_summary, '') LIKE '%Поке-сила:%' \
    OR COALESCE(rules_summary, '') LIKE '%Поке-здібність:%' \
    OR COALESCE(rules_summary, '') LIKE '%Поке-тіло:%' \
    OR LOWER(COALESCE(rules_summary, '')) LIKE '%ability:%' \
    OR LOWER(COALESCE(rules_summary, '')) LIKE '%poké-power%' \
    OR LOWER(COALESCE(rules_summary, '')) LIKE '%poké-body%')";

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
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join("resources").join("guppylm_cards.db"));
            candidates.push(exe_dir.join("guppylm_cards.db"));
            candidates.push(exe_dir.join("../lib/GuppyCard Widget/resources/guppylm_cards.db"));
            candidates.push(exe_dir.join("../lib/guppy-widget/resources/guppylm_cards.db"));
            candidates.push(exe_dir.join("../share/GuppyCard Widget/resources/guppylm_cards.db"));
        }
    }
    candidates.push(PathBuf::from("src-tauri/resources/guppylm_cards.db"));
    candidates.push(PathBuf::from("resources/guppylm_cards.db"));

    candidates.into_iter().find(|p| p.is_file())
}

fn read_existing_favorites_unlocked(db_path: &Path) -> Vec<String> {
    let Ok(conn) = Connection::open(db_path) else {
        return Vec::new();
    };
    let _ = conn.busy_timeout(Duration::from_secs(5));
    let Ok(mut stmt) = conn.prepare("SELECT id FROM cards WHERE COALESCE(is_favorite, 0) = 1")
    else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else {
        return Vec::new();
    };
    rows.flatten().collect()
}

fn read_existing_favorites(db_path: &Path) -> Vec<String> {
    let Ok(_lifecycle) = db_read_guard() else {
        return Vec::new();
    };
    read_existing_favorites_unlocked(db_path)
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
}

fn is_valid_db_file(path: &Path) -> bool {
    path.is_file() && fs::metadata(path).map(|m| m.len() > 4096).unwrap_or(false)
}

fn validate_sqlite_db(path: &Path) -> Result<(), String> {
    if !is_valid_db_file(path) {
        return Err("Завантажена база даних порожня або замала".to_string());
    }
    let conn =
        Connection::open(path).map_err(|e| format!("Не вдалося відкрити тимчасову БД: {}", e))?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(|e| e.to_string())?;
    let integrity: String = conn
        .query_row("PRAGMA quick_check", [], |row| row.get(0))
        .map_err(|e| format!("SQLite quick_check failed: {}", e))?;
    if integrity.to_lowercase() != "ok" {
        return Err(format!("SQLite integrity check returned: {}", integrity));
    }
    let _: i64 = conn
        .query_row("SELECT COUNT(*) FROM cards", [], |row| row.get(0))
        .map_err(|e| format!("У базі немає коректної таблиці cards: {}", e))?;
    let mut stmt = conn
        .prepare("PRAGMA table_info(cards)")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?;
    let columns: HashSet<String> = rows
        .collect::<Result<HashSet<_>>>()
        .map_err(|e| e.to_string())?;
    for required in [
        "id",
        "name_en",
        "name_uk",
        "supertype",
        "card_subtype_en",
        "regulation_mark",
        "legalities_json",
        "release_date",
        "release_year",
        "types",
        "primary_element",
        "evolves_from",
        "stage",
        "card_number",
        "set_name_en",
        "rules_fixed",
        "rules_summary",
        "attacks_json",
        "ancient_trait_json",
        "hp",
        "retreat_cost",
        "weaknesses_str",
        "resistances_str",
    ] {
        if !columns.contains(required) {
            return Err(format!(
                "У завантаженій БД відсутня обов'язкова колонка: {}",
                required
            ));
        }
    }
    Ok(())
}

fn configure_db_once(db_path: &Path) {
    if !is_valid_db_file(db_path) {
        return;
    }
    if let Ok(conn) = Connection::open(db_path) {
        let _ = conn.busy_timeout(Duration::from_secs(5));
        let _ = conn.execute_batch("PRAGMA journal_mode = WAL;");
        ensure_favorite_column(&conn);
        // Expression indexes keep exact-name reprint/ban checks from degenerating into full scans.
        let _ = conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_cards_normalized_name ON cards(LOWER(TRIM(name_en))); \
             CREATE INDEX IF NOT EXISTS idx_cards_normalized_name_coalesced ON cards(LOWER(TRIM(COALESCE(name_en, '')))); \
             CREATE INDEX IF NOT EXISTS idx_cards_regulation_mark ON cards(regulation_mark); \
             CREATE INDEX IF NOT EXISTS idx_cards_release_date ON cards(release_date); \
             CREATE INDEX IF NOT EXISTS idx_cards_set_card_number ON cards(set_name_en, card_number);"
        );
    }
}

fn checkpoint_db_file(path: &Path) {
    if !path.exists() {
        return;
    }
    if let Ok(conn) = Connection::open(path) {
        let _ = conn.busy_timeout(Duration::from_secs(5));
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
}

fn install_database_copy(
    source: &Path,
    destination: &Path,
    fav_ids: &[String],
) -> Result<(), String> {
    let tmp_path = destination.with_extension("db.tmp");
    let backup_path = destination.with_extension("db.bak");
    let _ = fs::remove_file(&tmp_path);
    let _ = fs::remove_file(&backup_path);
    fs::copy(source, &tmp_path).map_err(|e| format!("Не вдалося скопіювати каталог: {}", e))?;
    validate_sqlite_db(&tmp_path)?;

    let _lifecycle = db_write_guard()?;
    checkpoint_db_file(destination);
    let _ = fs::remove_file(destination.with_extension("db-wal"));
    let _ = fs::remove_file(destination.with_extension("db-shm"));
    let had_existing = destination.exists();
    if had_existing {
        fs::rename(destination, &backup_path)
            .map_err(|e| format!("Не вдалося зберегти попередню БД: {}", e))?;
    }
    if let Err(err) = fs::rename(&tmp_path, destination) {
        if had_existing {
            let _ = fs::rename(&backup_path, destination);
        }
        return Err(format!("Не вдалося встановити нову БД: {}", err));
    }
    if let Err(err) = validate_sqlite_db(destination) {
        let _ = fs::remove_file(destination);
        if had_existing {
            let _ = fs::rename(&backup_path, destination);
        }
        return Err(format!("Встановлена БД не пройшла перевірку: {}", err));
    }
    configure_db_once(destination);
    restore_favorites(destination, fav_ids);
    let _ = fs::remove_file(&backup_path);
    Ok(())
}

fn database_fingerprint(path: &Path) -> String {
    use std::io::Read;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    if let Ok(mut file) = fs::File::open(path) {
        let mut buffer = [0u8; 65536];
        loop {
            match file.read(&mut buffer) {
                Ok(0) => break,
                Ok(n) => hasher.write(&buffer[..n]),
                Err(_) => break,
            }
        }
    }
    format!("{}-{:016x}", env!("CARGO_PKG_VERSION"), hasher.finish())
}

fn init_db_path(app: &tauri::App) -> PathBuf {
    if let Some(p) = DB_PATH.get() {
        return p.clone();
    }

    let resolved = (|| {
        if let Ok(env_path) = std::env::var("GUPPY_DB_PATH") {
            let p = PathBuf::from(env_path.trim());
            if !p.as_os_str().is_empty() && validate_sqlite_db(&p).is_ok() {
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
            let stamp = database_fingerprint(bdb);

            if validate_sqlite_db(&user_db).is_err() {
                let favs = if is_valid_db_file(&user_db) {
                    read_existing_favorites(&user_db)
                } else {
                    Vec::new()
                };
                if fs::create_dir_all(&user_data_dir).is_ok()
                    && install_database_copy(bdb, &user_db, &favs).is_ok()
                {
                    let _ = fs::write(&stamp_file, &stamp);
                    return user_db;
                }
                return bdb.clone();
            }

            let cur_stamp = fs::read_to_string(&stamp_file).unwrap_or_default();
            if cur_stamp.trim() != stamp {
                let favs = read_existing_favorites(&user_db);
                if install_database_copy(bdb, &user_db, &favs).is_ok() {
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
        if !p.as_os_str().is_empty() && validate_sqlite_db(&p).is_ok() {
            return p;
        }
    }
    let user_db = fallback_user_data_dir().join("guppylm_cards.db");
    if validate_sqlite_db(&user_db).is_ok() {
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
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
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
            format!(
                "data:image/webp;base64,{}",
                base64_encode(DEFAULT_BACK_BYTES)
            )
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
                if p.is_file() {
                    if let Ok(bytes) = fs::read(&p) {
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
            if offline_cache::direct_tcgdex_set(set_code).is_some() {
                if let Some(first) =
                    offline_cache::build_tcgdex_image_candidates(set_code, clean_num)
                        .into_iter()
                        .next()
                {
                    return Some(first);
                }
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
        clauses.push("COALESCE(is_favorite, 0) = 1".to_string());
    }

    if let Some(ref df) = filter.date_from {
        let clean = df.trim();
        if !clean.is_empty() {
            clauses.push(
                "SUBSTR(REPLACE(COALESCE(release_date, ''), '/', '-'), 1, 7) >= ?".to_string(),
            );
            params.push(SqlValue::Text(clean.to_string()));
        }
    }

    if let Some(ref dt) = filter.date_to {
        let clean = dt.trim();
        if !clean.is_empty() {
            clauses.push(
                "SUBSTR(REPLACE(COALESCE(release_date, ''), '/', '-'), 1, 7) <= ?".to_string(),
            );
            params.push(SqlValue::Text(clean.to_string()));
        }
    }

    let add_in_clause = |col_expr: &str,
                         items: &Vec<String>,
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

    add_in_clause(
        "COALESCE(set_name_ua, set_name_en)",
        &filter.sets,
        &mut clauses,
        &mut params,
    );
    add_in_clause(
        "COALESCE(origin_event_ua, origin_event_en)",
        &filter.origins,
        &mut clauses,
        &mut params,
    );
    add_in_clause(
        "COALESCE(season_era, '')",
        &filter.eras,
        &mut clauses,
        &mut params,
    );
    add_in_clause(
        "COALESCE(card_subtype_ua, card_subtype_en)",
        &filter.subtypes,
        &mut clauses,
        &mut params,
    );
    if !filter.elements.is_empty() {
        let mut element_clauses = Vec::new();
        for element in &filter.elements {
            element_clauses.push("(LOWER(TRIM(COALESCE(c.primary_element, ''))) = LOWER(?) OR LOWER(TRIM(COALESCE(c.primary_element, ''))) = LOWER(?) OR LOWER(COALESCE(c.types, '')) LIKE ? OR LOWER(COALESCE(c.types, '')) LIKE ?)");
            let display_element = element_ukrainian_name(element);
            let type_name = element_english_name(element)
                .map(|s| s.to_string())
                .unwrap_or_else(|| normalized_card_name(element));
            params.push(SqlValue::Text(display_element.clone()));
            params.push(SqlValue::Text(type_name.to_lowercase()));
            params.push(SqlValue::Text(format!("%{}%", type_name.to_lowercase())));
            params.push(SqlValue::Text(format!(
                "%{}%",
                normalized_card_name(&display_element)
            )));
        }
        clauses.push(format!("({})", element_clauses.join(" OR ")));
    }
    add_in_clause(
        "COALESCE(rarity_name, '')",
        &filter.rarities,
        &mut clauses,
        &mut params,
    );
    add_in_clause(
        "COALESCE(holo_foil_effect, '')",
        &filter.foils,
        &mut clauses,
        &mut params,
    );
    add_in_clause(
        "COALESCE(artist, '')",
        &filter.artists,
        &mut clauses,
        &mut params,
    );
    add_in_clause(
        "COALESCE(stage, '')",
        &filter.stages,
        &mut clauses,
        &mut params,
    );

    if !filter.variants.is_empty() {
        let mut v_clauses = Vec::new();
        for v in &filter.variants {
            let key = match v.as_str() {
                "Normal (Звичайна)" => Some("normal"),
                "Holo (Голографічна)" => Some("holo"),
                "Reverse Holo (Реверс)" => Some("reverse"),
                "1st Edition (1-ше видання)" => Some("firstEdition"),
                "W Promo (Промо W)" => Some("wPromo"),
                _ => None,
            };
            if let Some(k) = key {
                v_clauses.push(format!(
                    "COALESCE(variants_json, '') LIKE '%\"{}\":true%'",
                    k
                ));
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
                    l_clauses.push(format!("({})", format_deck_where("standard")));
                }
                "Expanded (Розширений)" => {
                    l_clauses.push(format!("({})", format_deck_where("expanded")));
                }
                "GLC" | "Gym Leader Challenge" | "GLC (Gym Leader Challenge)" => {
                    l_clauses.push(format!("({})", format_deck_where("glc")));
                }
                "Unlimited (Без обмежень)" => {
                    l_clauses.push(
                        "(LOWER(REPLACE(COALESCE(legalities_json, ''), ' ', '')) NOT LIKE '%\"unlimited\": false%' AND LOWER(REPLACE(COALESCE(legalities_json, ''), ' ', '')) NOT LIKE '%\"unlimited\":\"banned\"%')"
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
        let clean_dex = dex.trim().trim_start_matches('#');
        if !clean_dex.is_empty() && clean_dex.chars().all(|c| c.is_ascii_digit()) {
            clauses.push(format!(
                "(COALESCE(pokedex_numbers_json, '') LIKE '%[{}]' OR COALESCE(pokedex_numbers_json, '') LIKE '%[{},%' OR COALESCE(pokedex_numbers_json, '') LIKE '%, {}]' OR COALESCE(pokedex_numbers_json, '') LIKE '%, {},%')",
                clean_dex, clean_dex, clean_dex, clean_dex
            ));
        }
    }

    add_in_clause(
        "COALESCE(regulation_mark, '')",
        &filter.reg_marks,
        &mut clauses,
        &mut params,
    );

    if !filter.game_rules.is_empty() {
        let mut r_clauses = Vec::new();
        for rule in &filter.game_rules {
            match rule.as_str() {
                "Формат GLC (без Rule Box)" => {
                    r_clauses.push(format!("NOT {}", RULE_BOX_SQL));
                }
                "Звичайні (1 приз, без Rule Box)" => {
                    r_clauses.push(format!(
                        "(supertype IN ('Покемон', 'Pokémon') AND NOT {})",
                        RULE_BOX_SQL
                    ));
                }
                "Мульти-призові (2–3 карти призу: ex/V/GX)" => {
                    r_clauses.push(
                        "(supertype IN ('Покемон', 'Pokémon') AND (LOWER(COALESCE(name_en, '')) LIKE '% ex' OR LOWER(COALESCE(name_en, '')) LIKE '%-ex' OR LOWER(COALESCE(name_en, '')) LIKE '%-gx' OR LOWER(COALESCE(name_en, '')) LIKE '% gx' OR LOWER(COALESCE(name_en, '')) LIKE '% v' OR LOWER(COALESCE(name_en, '')) LIKE '% vmax' OR LOWER(COALESCE(name_en, '')) LIKE '% vstar' OR LOWER(COALESCE(name_en, '')) LIKE '%tag team%' OR LOWER(COALESCE(card_subtype_ua, '')) IN ('ex', 'gx', 'v', 'vmax', 'vstar', 'mega', 'tag team') OR stage IN ('VMAX', 'VSTAR', 'V-UNION', 'Легенда (LEGEND)')))"
                            .to_string(),
                    );
                }
                "Ліміт 1 на колоду (ACE SPEC / Radiant / Prism)" => {
                    r_clauses.push(
                        "(LOWER(COALESCE(name_en, '')) LIKE 'radiant %' OR LOWER(COALESCE(name_en, '')) LIKE '%prism star%' OR COALESCE(name_en, '') LIKE '%◇%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%ace spec%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%prism star%' OR LOWER(COALESCE(rules_summary, '')) LIKE '%ace spec%' OR LOWER(COALESCE(rules_summary, '')) LIKE '%radiant%' OR LOWER(COALESCE(rules_summary, '')) LIKE '%prism star%')"
                            .to_string(),
                    );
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
                "Тренери: Предмети та Інструменти (без ліміту)" =>
                {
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
        Some("rarity_asc") => "CAST(COALESCE(rarity_rate_pct, 100.0) AS REAL) ASC, id ASC",
        Some("rarity_desc") => "CAST(COALESCE(rarity_rate_pct, 0.0) AS REAL) DESC, id ASC",
        Some("price_asc") => "CAST(COALESCE(price_estimate_2026_uah, 0.0) AS REAL) ASC, id ASC",
        Some("price_desc") => "CAST(COALESCE(price_estimate_2026_uah, 0.0) AS REAL) DESC, id ASC",
        Some("num_asc") => "CAST(COALESCE(card_number, 0) AS INTEGER) ASC, card_number ASC, id ASC",
        Some("num_desc") => {
            "CAST(COALESCE(card_number, 0) AS INTEGER) DESC, card_number DESC, id ASC"
        }
        _ => "RANDOM()",
    }
}

fn distinct_strings(conn: &Connection, sql: &str) -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(mut stmt) = conn.prepare(sql) {
        if let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) {
            for r in rows.flatten() {
                let clean = r.trim().to_string();
                if !clean.is_empty() && clean != "None" && clean != "null" {
                    out.push(clean);
                }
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
    let clean = query.trim();
    let q_lower = clean.to_lowercase();
    let active_filter = filter.unwrap_or_default();
    let (filter_where, params) = build_filter_where(&active_filter);

    let order_sql = build_order_by(&active_filter.sort_by);
    let final_order = if order_sql == "RANDOM()" {
        "id ASC"
    } else {
        order_sql
    };

    let sql = if q_lower.is_empty() {
        format!(
            "SELECT id, name_en, COALESCE(name_uk, name_en) as title_ua, card_number, COALESCE(is_favorite, 0)
             FROM cards c
             WHERE ({})
             ORDER BY {}
             LIMIT 60",
            filter_where, final_order
        )
    } else {
        format!(
            "SELECT id, name_en, COALESCE(name_uk, name_en) as title_ua, card_number, COALESCE(is_favorite, 0)
             FROM cards c
             WHERE ({})
             ORDER BY {}",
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

        if !q_lower.is_empty() {
            let hit = id.to_lowercase().contains(&q_lower)
                || name_en
                    .as_deref()
                    .map(|s| s.to_lowercase().contains(&q_lower))
                    .unwrap_or(false)
                || title_ua
                    .as_deref()
                    .map(|s| s.to_lowercase().contains(&q_lower))
                    .unwrap_or(false)
                || num
                    .as_deref()
                    .map(|s| s.to_lowercase().contains(&q_lower))
                    .unwrap_or(false);
            if !hit {
                continue;
            }
        }

        let star = if is_fav == 1 { "⭐ " } else { "" };
        let main_title = title_ua.unwrap_or_else(|| name_en.clone().unwrap_or_default());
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
        if results.len() >= 60 {
            break;
        }
    }
    Ok(results)
}

fn normalized_card_name(value: &str) -> String {
    value
        .trim()
        .to_lowercase()
        .replace('’', "'")
        .replace('‘', "'")
        .replace('é', "e")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn deck_copy_name_key(name: &str) -> String {
    let normalized = normalized_card_name(name);
    if normalized.starts_with("professor's research") {
        return "professor's research".to_string();
    }
    if normalized.starts_with("professor sycamore") {
        return "professor sycamore".to_string();
    }
    if normalized.starts_with("professor juniper") {
        return "professor juniper".to_string();
    }
    if normalized.starts_with("boss's orders") {
        return "boss's orders".to_string();
    }
    normalized
}

fn deck_copy_group(name: &str) -> String {
    let normalized = normalized_card_name(name);
    if normalized.starts_with("professor's research")
        || normalized.starts_with("professor sycamore")
        || normalized.starts_with("professor juniper")
    {
        "errata:professor-research".to_string()
    } else if normalized.starts_with("boss's orders") || normalized == "lysandre" {
        "errata:gust-effect".to_string()
    } else {
        format!("name:{}", normalized)
    }
}

fn expanded_banned_card(name: &str, set_name: &str, card_number: &str) -> bool {
    let name = normalized_card_name(name);
    let set_name = normalized_card_name(set_name);
    let number = card_number
        .trim()
        .split('/')
        .next()
        .unwrap_or("")
        .to_lowercase();
    let number = number.trim_start_matches('0').to_string();
    let is_num = |n: &str| number == n;
    match name.as_str() {
        "lysandre's trump card" => {
            set_name.contains("phantom forces") && (is_num("99") || is_num("118"))
        }
        "archeops" => {
            (set_name.contains("noble victories") && is_num("67"))
                || (set_name.contains("dark explorers") && is_num("110"))
        }
        "forest of giant plants" => set_name.contains("ancient origins") && is_num("74"),
        "ghetsis" => set_name.contains("plasma freeze") && (is_num("101") || is_num("115")),
        "hex maniac" => set_name.contains("ancient origins") && (is_num("75") || is_num("75a")),
        "puzzle of time" => set_name.contains("breakpoint") && is_num("109"),
        "delinquent" => {
            set_name.contains("breakpoint") && (is_num("98") || is_num("98a") || is_num("98b"))
        }
        "maxie's hidden ball trick" => {
            set_name.contains("primal clash") && (is_num("133") || is_num("158"))
        }
        "unown" => set_name.contains("lost thunder") && (is_num("90") || is_num("91")),
        "jessie & james" => set_name.contains("hidden fates") && (is_num("58") || is_num("68")),
        "chip-chip ice axe" => set_name.contains("unbroken bonds") && is_num("165"),
        "flabebe" => set_name.contains("forbidden light") && is_num("83"),
        "island challenge amulet" => {
            set_name.contains("cosmic eclipse") && (is_num("194") || is_num("265"))
        }
        "lt. surge's strategy" => {
            (set_name.contains("unbroken bonds") && is_num("178"))
                || (set_name.contains("hidden fates") && is_num("60"))
        }
        "marshadow" => (set_name.contains("shining legends") && is_num("45")) || number == "sm85",
        "mismagius" => set_name.contains("unbroken bonds") && is_num("78"),
        "red card" => {
            ((set_name == "xy" || set_name.contains("xy")) && is_num("124"))
                || (set_name.contains("generations") && is_num("71"))
        }
        "reset stamp" => {
            set_name.contains("unified minds") && (is_num("206") || is_num("206a") || is_num("253"))
        }
        "milotic" => set_name.contains("flashfire") && is_num("23"),
        "oranguru" => set_name.contains("ultra prism") && is_num("114"),
        "sableye" => set_name.contains("dark explorers") && is_num("62"),
        "shaymin-ex" => {
            set_name.contains("roaring skies") && (is_num("77") || is_num("77a") || is_num("106"))
        }
        "scoop up net" => set_name.contains("rebel clash") && (is_num("165") || is_num("207")),
        "duskull" => set_name.contains("cosmic eclipse") && is_num("83"),
        "flapple" => {
            (set_name.contains("rebel clash") && is_num("22"))
                || (set_name.contains("shining fates") && number == "sv013")
                || (set_name.contains("astral radiance") && number == "tg02")
                || (set_name.contains("promo") && number == "swsh022")
        }
        "medicham v" => {
            set_name.contains("evolving skies") && (is_num("83") || is_num("185") || is_num("186"))
        }
        _ => false,
    }
}

fn glc_banned_card(name: &str, set_name: &str, card_number: &str, _release_date: &str) -> bool {
    let name = normalized_card_name(name);
    let set_name = normalized_card_name(set_name);
    let number = card_number
        .trim()
        .split('/')
        .next()
        .unwrap_or("")
        .to_lowercase();
    let is_num = |n: &str| number.trim_start_matches('0') == n;
    match name.as_str() {
        "chip-chip ice axe" => set_name.contains("unbroken bonds") && is_num("165"),
        "dimension valley" => set_name.contains("phantom forces") && is_num("93"),
        "double colorless energy" => true,
        "duskull" => set_name.contains("cosmic eclipse") && is_num("83"),
        "forest of giant plants" => set_name.contains("ancient origins") && is_num("74"),
        "hiker" => {
            (set_name.contains("celestial storm") && is_num("133"))
                || (set_name.contains("hidden fates") && number == "sv85")
        }
        "kyogre" => set_name.contains("shining fates") && is_num("21"),
        "lysandre's trump card" => {
            set_name.contains("phantom forces") && (is_num("99") || is_num("118"))
        }
        "marshadow" => (set_name.contains("shining legends") && is_num("45")) || number == "sm85",
        "oranguru" => set_name.contains("ultra prism") && is_num("114"),
        "pokemon research lab" => set_name.contains("unified minds") && is_num("205"),
        "raikou" => set_name.contains("vivid voltage") && is_num("50"),
        "twin energy" => set_name.contains("rebel clash") && (is_num("174") || is_num("209")),
        _ => false,
    }
}

fn format_legal_print_sql(mode: &str) -> String {
    match mode {
        "standard" => format!(
            "(( ((UPPER(TRIM(COALESCE(regulation_mark, ''))) IN ('H','I','J')) OR (UPPER(TRIM(COALESCE(regulation_mark, ''))) IN ('','NONE','NULL') AND CAST(COALESCE(NULLIF(SUBSTR(COALESCE(release_date, ''), 1, 4), ''), release_year, '0') AS INTEGER) >= 2024 AND (LOWER(REPLACE(COALESCE(legalities_json, ''), ' ', '')) LIKE '%\"standard\":true%' OR LOWER(REPLACE(COALESCE(legalities_json, ''), ' ', '')) LIKE '%\"standard\":\"legal\"%'))) AND LOWER(REPLACE(COALESCE(legalities_json, ''), ' ', '')) NOT LIKE '%\"standard\":\"banned\"%' ) AND NOT ({}))",
            TOURNAMENT_ILLEGAL_SQL
        ),
        "expanded" => format!(
            "((((UPPER(TRIM(COALESCE(regulation_mark, ''))) IN ('D','E','F','G','H','I','J')) OR (UPPER(TRIM(COALESCE(regulation_mark, ''))) IN ('','NONE','NULL') AND CAST(COALESCE(NULLIF(SUBSTR(COALESCE(release_date, ''), 1, 4), ''), release_year, '0') AS INTEGER) >= 2011 AND (LOWER(REPLACE(COALESCE(legalities_json, ''), ' ', '')) LIKE '%\"expanded\":true%' OR LOWER(REPLACE(COALESCE(legalities_json, ''), ' ', '')) LIKE '%\"expanded\":\"legal\"%'))) AND LOWER(REPLACE(COALESCE(legalities_json, ''), ' ', '')) NOT LIKE '%\"expanded\":\"banned\"%' AND NOT ({}) AND NOT ({})))",
            EXPANDED_BAN_SQL, TOURNAMENT_ILLEGAL_SQL
        ),
        "glc" => format!(
            "(CAST(COALESCE(NULLIF(SUBSTR(COALESCE(release_date, ''), 1, 4), ''), release_year, '0') AS INTEGER) >= 2011 AND NOT ({}) AND NOT ({}) AND NOT ({}))",
            GLC_BAN_SQL, TOURNAMENT_ILLEGAL_SQL, RULE_BOX_SQL
        ),
        _ => "1=1".to_string(),
    }
}

fn reprint_equivalent_sql(legal_print_sql: &str) -> String {
    format!(
        "EXISTS (SELECT 1 FROM cards rp WHERE LOWER(TRIM(COALESCE(rp.name_en, ''))) = LOWER(TRIM(COALESCE(c.name_en, ''))) \
         AND LOWER(TRIM(COALESCE(rp.supertype, ''))) = LOWER(TRIM(COALESCE(c.supertype, ''))) \
         AND (CASE WHEN LOWER(TRIM(COALESCE(rp.supertype, ''))) IN ('trainer','тренер') AND LOWER(TRIM(COALESCE(rp.card_subtype_en, ''))) IN ('item','tool','pokemon tool','pokémon tool') THEN 'trainer-item-tool' ELSE COALESCE(rp.card_subtype_en, '') END) = (CASE WHEN LOWER(TRIM(COALESCE(c.supertype, ''))) IN ('trainer','тренер') AND LOWER(TRIM(COALESCE(c.card_subtype_en, ''))) IN ('item','tool','pokemon tool','pokémon tool') THEN 'trainer-item-tool' ELSE COALESCE(c.card_subtype_en, '') END) \
         AND (CASE WHEN LOWER(TRIM(COALESCE(rp.name_en, ''))) = 'copycat' THEN 'copycat:functionally-identical-effect' ELSE COALESCE(NULLIF(TRIM(rp.rules_fixed), ''), rp.rules_summary, '') END) = (CASE WHEN LOWER(TRIM(COALESCE(c.name_en, ''))) = 'copycat' THEN 'copycat:functionally-identical-effect' ELSE COALESCE(NULLIF(TRIM(c.rules_fixed), ''), c.rules_summary, '') END) \
         AND COALESCE(rp.attacks_json, '') = COALESCE(c.attacks_json, '') \
         AND COALESCE(rp.ancient_trait_json, '') = COALESCE(c.ancient_trait_json, '') \
         AND COALESCE(rp.hp, '') = COALESCE(c.hp, '') \
         AND COALESCE(rp.types, '') = COALESCE(c.types, '') \
         AND COALESCE(rp.retreat_cost, '') = COALESCE(c.retreat_cost, '') \
         AND COALESCE(rp.weaknesses_str, '') = COALESCE(c.weaknesses_str, '') \
         AND COALESCE(rp.resistances_str, '') = COALESCE(c.resistances_str, '') \
         AND (NULLIF(TRIM(COALESCE(NULLIF(TRIM(rp.rules_fixed), ''), rp.rules_summary, '')), '') IS NOT NULL OR NULLIF(TRIM(COALESCE(rp.attacks_json, '')), '') IS NOT NULL OR LOWER(COALESCE(rp.supertype, '')) IN ('енергія', 'energy')) \
         AND ({legal_print_sql}))"
    )
}

fn banned_equivalent_sql(ban_sql: &str) -> String {
    format!(
        "EXISTS (SELECT 1 FROM cards bp WHERE LOWER(TRIM(COALESCE(bp.name_en, ''))) = LOWER(TRIM(COALESCE(c.name_en, ''))) \
         AND LOWER(TRIM(COALESCE(bp.supertype, ''))) = LOWER(TRIM(COALESCE(c.supertype, ''))) \
         AND (CASE WHEN LOWER(TRIM(COALESCE(bp.supertype, ''))) IN ('trainer','тренер') AND LOWER(TRIM(COALESCE(bp.card_subtype_en, ''))) IN ('item','tool','pokemon tool','pokémon tool') THEN 'trainer-item-tool' ELSE COALESCE(bp.card_subtype_en, '') END) = (CASE WHEN LOWER(TRIM(COALESCE(c.supertype, ''))) IN ('trainer','тренер') AND LOWER(TRIM(COALESCE(c.card_subtype_en, ''))) IN ('item','tool','pokemon tool','pokémon tool') THEN 'trainer-item-tool' ELSE COALESCE(c.card_subtype_en, '') END) \
         AND (CASE WHEN LOWER(TRIM(COALESCE(bp.name_en, ''))) = 'copycat' THEN 'copycat:functionally-identical-effect' ELSE COALESCE(NULLIF(TRIM(bp.rules_fixed), ''), bp.rules_summary, '') END) = (CASE WHEN LOWER(TRIM(COALESCE(c.name_en, ''))) = 'copycat' THEN 'copycat:functionally-identical-effect' ELSE COALESCE(NULLIF(TRIM(c.rules_fixed), ''), c.rules_summary, '') END) \
         AND COALESCE(bp.attacks_json, '') = COALESCE(c.attacks_json, '') \
         AND COALESCE(bp.ancient_trait_json, '') = COALESCE(c.ancient_trait_json, '') \
         AND COALESCE(bp.hp, '') = COALESCE(c.hp, '') \
         AND COALESCE(bp.types, '') = COALESCE(c.types, '') \
         AND COALESCE(bp.retreat_cost, '') = COALESCE(c.retreat_cost, '') \
         AND COALESCE(bp.weaknesses_str, '') = COALESCE(c.weaknesses_str, '') \
         AND COALESCE(bp.resistances_str, '') = COALESCE(c.resistances_str, '') \
         AND (NULLIF(TRIM(COALESCE(NULLIF(TRIM(bp.rules_fixed), ''), bp.rules_summary, '')), '') IS NOT NULL OR NULLIF(TRIM(COALESCE(bp.attacks_json, '')), '') IS NOT NULL OR LOWER(COALESCE(bp.supertype, '')) IN ('енергія', 'energy')) \
         AND ({ban_sql}))"
    )
}

fn format_deck_where(mode: &str) -> String {
    let legal_print = format_legal_print_sql(mode);
    if mode == "unlimited" || mode == "prerelease" {
        return if mode == "prerelease" {
            format!("NOT ({})", RULE_BOX_SQL)
        } else {
            "1=1".to_string()
        };
    }
    let reprint = reprint_equivalent_sql(&legal_print);
    if mode == "glc" {
        let combined_ban_sql = format!("({}) OR ({})", GLC_BAN_SQL, TOURNAMENT_ILLEGAL_SQL);
        let banned_equivalent = banned_equivalent_sql(&combined_ban_sql);
        format!(
            "(({}) OR ({})) AND NOT ({}) AND NOT ({}) AND NOT ({}) AND NOT ({})",
            legal_print,
            reprint,
            GLC_BAN_SQL,
            TOURNAMENT_ILLEGAL_SQL,
            banned_equivalent,
            RULE_BOX_SQL
        )
    } else if mode == "expanded" {
        let banned_equivalent = banned_equivalent_sql(EXPANDED_BAN_SQL);
        format!(
            "(({}) OR ({})) AND NOT ({}) AND NOT ({}) AND NOT ({})",
            legal_print, reprint, EXPANDED_BAN_SQL, banned_equivalent, TOURNAMENT_ILLEGAL_SQL
        )
    } else {
        format!(
            "(({}) OR ({})) AND NOT ({})",
            legal_print, reprint, TOURNAMENT_ILLEGAL_SQL
        )
    }
}

fn element_ukrainian_name(element: &str) -> String {
    match normalized_card_name(element).as_str() {
        "fire" | "вогонь" => "Вогонь".to_string(),
        "water" | "вода" => "Вода".to_string(),
        "grass" | "трава" => "Трава".to_string(),
        "lightning" | "electric" | "електрика" => "Електрика".to_string(),
        "psychic" | "психіка" => "Психіка".to_string(),
        "fighting" | "бойовий" | "бій" => "Бойовий".to_string(),
        "darkness" | "темрява" => "Темрява".to_string(),
        "metal" | "метал" => "Метал".to_string(),
        "fairy" | "фея" => "Фея".to_string(),
        "dragon" | "дракон" => "Дракон".to_string(),
        "colorless" | "безбарвний" => "Безбарвний".to_string(),
        _ => element.trim().to_string(),
    }
}

fn distinct_card_elements(conn: &Connection) -> Vec<String> {
    let mut elements: HashSet<String> = HashSet::new();
    let Ok(mut stmt) = conn.prepare(
        "SELECT COALESCE(primary_element, ''), COALESCE(types, '') FROM cards \
         WHERE supertype IN ('Покемон', 'Pokémon')",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }) else {
        return Vec::new();
    };
    for row in rows.flatten() {
        let (primary, types_json) = row;
        if !primary.trim().is_empty() {
            elements.insert(element_ukrainian_name(&primary));
        }
        if let Ok(serde_json::Value::Array(values)) =
            serde_json::from_str::<serde_json::Value>(&types_json)
        {
            for value in values {
                let found = if let Some(text) = value.as_str() {
                    Some(text.to_string())
                } else if let Some(object) = value.as_object() {
                    object
                        .get("type")
                        .or_else(|| object.get("name"))
                        .or_else(|| object.get("element"))
                        .and_then(|item| item.as_str())
                        .map(str::to_string)
                } else {
                    None
                };
                if let Some(element) = found.filter(|element| !element.trim().is_empty()) {
                    elements.insert(element_ukrainian_name(&element));
                }
            }
        }
    }
    let mut result: Vec<String> = elements.into_iter().collect();
    result.sort();
    result
}

fn element_english_name(element: &str) -> Option<&'static str> {
    match normalized_card_name(element).as_str() {
        "вогонь" | "fire" => Some("fire"),
        "вода" | "water" => Some("water"),
        "трава" | "grass" => Some("grass"),
        "електрика" | "lightning" | "electric" => Some("lightning"),
        "психіка" | "psychic" => Some("psychic"),
        "бій" | "бойовий" | "fighting" => Some("fighting"),
        "темрява" | "darkness" => Some("darkness"),
        "метал" | "metal" => Some("metal"),
        "фея" | "fairy" => Some("fairy"),
        "дракон" | "dragon" => Some("dragon"),
        "безбарвний" | "colorless" => Some("colorless"),
        _ => None,
    }
}

fn element_basic_energy_name(element: &str) -> Option<&'static str> {
    match normalized_card_name(element).as_str() {
        "дракон" | "dragon" | "безбарвний" | "colorless" => None,
        _ => element_english_name(element),
    }
}

fn one_per_deck_flags(name_en: &str, subtype: &str, _rules_summary: &str) -> (bool, bool, bool, bool) {
    let low_n = normalized_card_name(name_en);
    let low_s = normalized_card_name(subtype);
    let is_radiant = low_n.starts_with("radiant ");
    let is_ace_spec = low_s.contains("ace spec") || low_n.contains("ace spec");
    let is_prism_star =
        low_s.contains("prism") || low_n.contains("prism star") || low_n.contains('◇');
    let is_gold_star_or_shining = low_n.contains('☆') || low_n.contains('★') || low_n.starts_with("shining ");
    (is_radiant, is_ace_spec, is_prism_star, is_gold_star_or_shining)
}

fn generate_deck_in_conn(
    conn: &Connection,
    req: DeckGenRequest,
) -> Result<GeneratedDeckResult, String> {
    let mode = req.mode_id.trim().to_lowercase();
    if !["standard", "expanded", "glc", "unlimited", "prerelease"].contains(&mode.as_str()) {
        return Err(format!("Невідомий формат колоди: {}", mode));
    }
    let target_total: usize = if mode == "prerelease" { 40 } else { 60 };
    let is_glc = mode == "glc";
    let max_copies_default: usize = if is_glc {
        1
    } else if mode == "prerelease" {
        6
    } else {
        4
    };

    let archetype = req
        .archetype
        .clone()
        .unwrap_or_else(|| "balanced".to_string())
        .to_lowercase();
    let (target_poke, target_trainer): (usize, usize) = if mode == "prerelease" {
        (14, 12)
    } else {
        match archetype.as_str() {
            "aggro" => (18, 28),
            "evolution" => (18, 30),
            _ => (15, 31),
        }
    };

    let forbid_rule_box = is_glc || archetype == "no_rulebox";
    let mut format_where = if mode == "prerelease" {
        format_deck_where("standard")
    } else {
        format_deck_where(&mode)
    };
    if forbid_rule_box && !is_glc {
        format_where = format!("({}) AND NOT ({})", format_where, RULE_BOX_SQL);
    }

    let mut common_clauses = vec![format!("({})", format_where)];
    let mut year_params: Vec<SqlValue> = Vec::new();
    if let Some(yf) = req.year_from {
        if yf > 1990 {
            common_clauses.push(
                "CAST(COALESCE(NULLIF(SUBSTR(COALESCE(release_date, ''), 1, 4), ''), release_year, '2000') AS INTEGER) >= ?".into(),
            );
            year_params.push(SqlValue::Integer(yf as i64));
        }
    }
    if let Some(yt) = req.year_to {
        if yt > 1990 {
            common_clauses.push(
                "CAST(COALESCE(NULLIF(SUBSTR(COALESCE(release_date, ''), 1, 4), ''), release_year, '2000') AS INTEGER) <= ?".into(),
            );
            year_params.push(SqlValue::Integer(yt as i64));
        }
    }
    if let (Some(yf), Some(yt)) = (req.year_from, req.year_to) {
        if yf > 1990 && yt > 1990 && yf > yt {
            return Err("Початковий рік не може бути більшим за кінцевий".to_string());
        }
    }
    let common_where = common_clauses.join(" AND ");

    let mut chosen_elem = req.element.clone().unwrap_or_default().trim().to_string();
    if chosen_elem.is_empty() || chosen_elem.eq_ignore_ascii_case("auto") {
        let type_sql = format!(
            "SELECT c.primary_element, COALESCE(c.types, '') FROM cards c \
             WHERE ({}) AND c.supertype IN ('Покемон', 'Pokémon')",
            common_where
        );
        let mut stmt = conn.prepare(&type_sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params_from_iter(year_params.clone()), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut available_elements: HashSet<String> = HashSet::new();
        for row in rows {
            let (primary, types_json) = row.map_err(|e| e.to_string())?;
            if !primary.trim().is_empty() {
                let canonical = element_english_name(primary.trim()).unwrap_or(primary.trim());
                available_elements.insert(canonical.to_string());
            }
            if let Ok(serde_json::Value::Array(values)) =
                serde_json::from_str::<serde_json::Value>(&types_json)
            {
                for value in values {
                    let found = if let Some(text) = value.as_str() {
                        Some(text.to_string())
                    } else if let Some(object) = value.as_object() {
                        object
                            .get("type")
                            .or_else(|| object.get("name"))
                            .or_else(|| object.get("element"))
                            .and_then(|item| item.as_str())
                            .map(str::to_string)
                    } else {
                        None
                    };
                    if let Some(element) = found.filter(|element| !element.trim().is_empty()) {
                        let canonical =
                            element_english_name(element.trim()).unwrap_or(element.trim());
                        available_elements.insert(canonical.to_string());
                    }
                }
            }
        }
        let mut available_elements: Vec<String> = available_elements.into_iter().collect();
        available_elements.sort();
        if available_elements.is_empty() {
            return Err("Не знайдено тип Pokémon у вибраному форматі/діапазоні".to_string());
        }
        let selects = available_elements
            .iter()
            .enumerate()
            .map(|(index, _)| {
                if index == 0 {
                    format!("SELECT ?{} AS value", index + 1)
                } else {
                    format!("SELECT ?{}", index + 1)
                }
            })
            .collect::<Vec<_>>()
            .join(" UNION ALL ");
        let random_sql = format!("SELECT value FROM ({}) ORDER BY RANDOM() LIMIT 1", selects);
        let type_params: Vec<SqlValue> =
            available_elements.into_iter().map(SqlValue::Text).collect();
        chosen_elem = conn
            .query_row(&random_sql, params_from_iter(type_params), |row| {
                row.get::<_, String>(0)
            })
            .map_err(|e| format!("Не вдалося обрати тип Pokémon: {}", e))?;
    }
    let element_en = element_english_name(&chosen_elem)
        .ok_or_else(|| format!("Невідомий тип Pokémon: {}", chosen_elem))?;
    let elem_params = vec![
        SqlValue::Text(element_ukrainian_name(&chosen_elem)),
        SqlValue::Text(element_en.to_lowercase()),
        SqlValue::Text(format!("%{}%", element_en.to_lowercase())),
        SqlValue::Text(format!(
            "%{}%",
            normalized_card_name(&element_ukrainian_name(&chosen_elem))
        )),
    ];

    let order_prefix = if req.prefer_favorites {
        "COALESCE(is_favorite, 0) DESC, RANDOM()"
    } else {
        "RANDOM()"
    };

    #[derive(Clone)]
    struct RawCandidate {
        id: String,
        name_uk: String,
        name_en: String,
        subtype: String,
        stage: String,
        evolves_from: String,
        element: String,
        set_info: String,
        rules_summary: String,
    }

    let fetch_candidates = |base_where: &str,
                            base_params: &[SqlValue],
                            extra_where: &str,
                            extra_params: &[SqlValue],
                            limit: usize|
     -> Result<Vec<RawCandidate>, String> {
        let sql = format!(
            "SELECT c.id, COALESCE(c.name_uk, c.name_en, ''), COALESCE(c.name_en, ''), \
             COALESCE(c.card_subtype_ua, c.card_subtype_en, ''), COALESCE(c.stage, ''), \
             COALESCE(c.evolves_from, ''), COALESCE(c.primary_element, ''), \
             COALESCE(c.set_name_ua, c.set_name_en, '') || ' #' || COALESCE(c.card_number, ''), \
             COALESCE(c.rules_summary, '') \
             FROM cards c WHERE ({}) AND ({}) ORDER BY {} LIMIT {}",
            base_where, extra_where, order_prefix, limit
        );
        let mut all_params = Vec::with_capacity(base_params.len() + extra_params.len());
        all_params.extend_from_slice(base_params);
        all_params.extend_from_slice(extra_params);

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| format!("Помилка SQL генератора: {}", e))?;
        let rows = stmt
            .query_map(params_from_iter(all_params), |r| {
                Ok(RawCandidate {
                    id: r.get(0)?,
                    name_uk: r.get(1)?,
                    name_en: r.get(2)?,
                    subtype: r.get(3)?,
                    stage: r.get(4)?,
                    evolves_from: r.get(5)?,
                    element: r.get(6)?,
                    set_info: r.get(7)?,
                    rules_summary: r.get(8)?,
                })
            })
            .map_err(|e| format!("Помилка читання кандидатів генератора: {}", e))?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item.map_err(|e| format!("Помилка рядка картки: {}", e))?);
        }
        Ok(list)
    };

    let mut entries: Vec<DeckEntry> = Vec::new();
    let mut name_counts: HashMap<String, usize> = HashMap::new();
    let mut group_counts: HashMap<String, usize> = HashMap::new();
    let mut group_name_choices: HashMap<String, String> = HashMap::new();
    let mut selected_pokemon_names: HashSet<String> = HashSet::new();
    let mut required_trainer_names: HashSet<String> = HashSet::new();
    let sup_need = target_trainer / 3;
    let item_need = target_trainer - sup_need;
    let item_where = format!(
        "supertype IN ('Тренер', 'Trainer') AND NOT {}",
        SUPPORTER_SQL
    );
    let fossil_item_where = format!("({}) AND NOT ({})", item_where, STADIUM_SQL);
    let mut ace_spec_used = false;
    let mut radiant_used = false;
    let mut prism_used = HashSet::new();
    let mut gold_star_used = false;

    let is_one_per_deck = |c: &RawCandidate| -> (bool, bool, bool, bool) {
        one_per_deck_flags(&c.name_en, &c.subtype, &c.rules_summary)
    };

    let mut add_cards_from_pool = |mut pool: Vec<RawCandidate>,
                                   needed: usize,
                                   cat: &str,
                                   preferred_copies: usize|
     -> usize {
        if needed == 0 {
            return 0;
        }
        if cat == "trainer" {
            pool.sort_by_key(|c| {
                let name_en = normalized_card_name(&c.name_en);
                let name_uk = normalized_card_name(&c.name_uk);
                !required_trainer_names.contains(&name_en)
                    && !required_trainer_names.contains(&name_uk)
            });
        }
        let mut added = 0;
        for c in pool {
            if added >= needed {
                break;
            }
            let norm_name = normalized_card_name(&c.name_en);
            if norm_name.is_empty() {
                continue;
            }
            let mut required_parent: Option<String> = None;
            if cat == "pokemon" {
                let parent = normalized_card_name(&c.evolves_from);
                let stage = c.stage.to_lowercase();
                let is_restored = stage.contains("відновлен") || stage.contains("restored");
                let is_evolution = stage.contains("стадія 1")
                    || stage.contains("стадія 2")
                    || stage.contains("stage 1")
                    || stage.contains("stage 2")
                    || stage.contains("vmax")
                    || stage.contains("vstar")
                    || stage.contains("mega")
                    || stage.contains("break")
                    || is_restored;
                if is_evolution && parent.is_empty() {
                    continue;
                }
                if !parent.is_empty() && !selected_pokemon_names.contains(&parent) {
                    if !is_restored
                        || (required_trainer_names.len() >= item_need
                            && !required_trainer_names.contains(&parent))
                    {
                        continue;
                    }
                    let fossil_sql = format!(
                        "SELECT EXISTS(SELECT 1 FROM cards c WHERE (LOWER(REPLACE(TRIM(COALESCE(c.name_en, '')), 'é', 'e')) = ? OR LOWER(REPLACE(TRIM(COALESCE(c.name_uk, '')), 'é', 'e')) = ?) AND ({}) AND ({}))",
                        fossil_item_where, common_where
                    );
                    let mut fossil_params = vec![
                        SqlValue::Text(parent.clone()),
                        SqlValue::Text(parent.clone()),
                    ];
                    fossil_params.extend(year_params.clone());
                    let fossil_exists: i64 = conn
                        .query_row(&fossil_sql, params_from_iter(fossil_params), |row| {
                            row.get(0)
                        })
                        .unwrap_or(0);
                    if fossil_exists == 0 {
                        continue;
                    }
                    required_parent = Some(parent.clone());
                }
            }
            let is_v_union =
                c.stage.to_lowercase().contains("v-union") || norm_name.contains("v-union");
            let is_legend = c.stage.to_lowercase().contains("legend")
                || norm_name.ends_with(" legend")
                || c.subtype.to_lowercase().contains("legend");
            if cat == "pokemon" && (is_v_union || is_legend) {
                continue; // These are multi-card packages; do not generate incomplete halves.
            }
            let (is_rad, is_ace, is_prism, is_gold_star) = is_one_per_deck(&c);
            if is_gold_star && gold_star_used {
                continue;
            }
            if is_rad && radiant_used {
                continue;
            }
            if is_ace && ace_spec_used {
                continue;
            }
            if is_prism && prism_used.contains(&norm_name) {
                continue;
            }

            let is_v_union =
                c.stage.to_lowercase().contains("v-union") || norm_name.contains("v-union");
            let copy_name_key = deck_copy_name_key(&norm_name);
            let group = deck_copy_group(&norm_name);
            if group_name_choices
                .get(&group)
                .is_some_and(|chosen| chosen != &copy_name_key)
            {
                continue;
            }
            let count_key = if is_v_union {
                format!("vunion-part:{}", c.id)
            } else {
                copy_name_key.clone()
            };
            let group_count = *group_counts.get(&group).unwrap_or(&0);
            let cur_cnt = *name_counts.get(&count_key).unwrap_or(&0);
            let is_single = is_rad || is_ace || is_prism || is_gold_star;
            let max_for_card = if is_single || is_v_union {
                1
            } else {
                max_copies_default
            };
            let max_for_group = if is_glc { 1 } else { max_copies_default };
            if cur_cnt >= max_for_card || group_count >= max_for_group {
                continue;
            }

            let rem_slot = (max_for_card - cur_cnt).min(max_for_group - group_count);
            let rem_need = needed - added;
            let take = preferred_copies.min(rem_slot).min(rem_need).max(1);

            if is_rad {
                radiant_used = true;
            }
            if is_ace {
                ace_spec_used = true;
            }
            if is_prism {
                prism_used.insert(norm_name.clone());
            }
            if is_gold_star {
                gold_star_used = true;
            }
            name_counts.insert(count_key, cur_cnt + take);
            group_counts.insert(group.clone(), group_count + take);
            group_name_choices.entry(group).or_insert(copy_name_key);
            if cat == "pokemon" {
                selected_pokemon_names.insert(norm_name);
                let local_name = normalized_card_name(&c.name_uk);
                if !local_name.is_empty() {
                    selected_pokemon_names.insert(local_name);
                }
                if let Some(parent) = required_parent {
                    required_trainer_names.insert(parent);
                }
            }

            if let Some(existing) = entries.iter_mut().find(|e| e.card_id == c.id) {
                existing.count += take;
            } else {
                entries.push(DeckEntry {
                    card_id: c.id.clone(),
                    count: take,
                    name_uk: c.name_uk.clone(),
                    name_en: c.name_en.clone(),
                    category: cat.to_string(),
                    subtype: if !c.stage.is_empty() {
                        c.stage.clone()
                    } else {
                        c.subtype.clone()
                    },
                    element: c.element.clone(),
                    set_info: c.set_info.clone(),
                });
            }
            added += take;
        }
        added
    };

    // 1. Pokémon: primary type OR a printed dual type may match the selected GLC type.
    let basic_where = "supertype IN ('Покемон', 'Pokémon') AND (LOWER(TRIM(COALESCE(primary_element, ''))) = LOWER(?) OR LOWER(TRIM(COALESCE(primary_element, ''))) = LOWER(?) OR LOWER(COALESCE(types, '')) LIKE ? OR LOWER(COALESCE(types, '')) LIKE ?) AND (stage IN ('Базова стадія', 'Basic') OR (TRIM(COALESCE(stage, '')) = '' AND TRIM(COALESCE(evolves_from, '')) = ''))";
    let stage1_where = "supertype IN ('Покемон', 'Pokémon') AND (LOWER(TRIM(COALESCE(primary_element, ''))) = LOWER(?) OR LOWER(TRIM(COALESCE(primary_element, ''))) = LOWER(?) OR LOWER(COALESCE(types, '')) LIKE ? OR LOWER(COALESCE(types, '')) LIKE ?) AND stage IN ('Стадія 1', 'Stage 1')";
    let advanced_where = "supertype IN ('Покемон', 'Pokémon') AND (LOWER(TRIM(COALESCE(primary_element, ''))) = LOWER(?) OR LOWER(TRIM(COALESCE(primary_element, ''))) = LOWER(?) OR LOWER(COALESCE(types, '')) LIKE ? OR LOWER(COALESCE(types, '')) LIKE ?) AND stage IN ('Стадія 2', 'Stage 2', 'VMAX', 'VSTAR', 'Мега-еволюція (MEGA)', 'Mega Evolution')";
    let any_elem_poke_where = "supertype IN ('Покемон', 'Pokémon') AND (LOWER(TRIM(COALESCE(primary_element, ''))) = LOWER(?) OR LOWER(TRIM(COALESCE(primary_element, ''))) = LOWER(?) OR LOWER(COALESCE(types, '')) LIKE ? OR LOWER(COALESCE(types, '')) LIKE ?)";
    let basic_target = if archetype == "aggro" {
        (target_poke * 2) / 3
    } else {
        target_poke / 2
    };
    let copies_poke = if is_glc { 1 } else { 2 };

    let mut poke_added = add_cards_from_pool(
        fetch_candidates(&common_where, &year_params, basic_where, &elem_params, 160)?,
        basic_target,
        "pokemon",
        copies_poke,
    );
    if poke_added < target_poke {
        poke_added += add_cards_from_pool(
            fetch_candidates(&common_where, &year_params, stage1_where, &elem_params, 160)?,
            target_poke - poke_added,
            "pokemon",
            copies_poke,
        );
    }
    if poke_added < target_poke {
        poke_added += add_cards_from_pool(
            fetch_candidates(
                &common_where,
                &year_params,
                advanced_where,
                &elem_params,
                160,
            )?,
            target_poke - poke_added,
            "pokemon",
            copies_poke,
        );
    }
    if poke_added < target_poke {
        poke_added += add_cards_from_pool(
            fetch_candidates(
                &common_where,
                &year_params,
                any_elem_poke_where,
                &elem_params,
                320,
            )?,
            target_poke - poke_added,
            "pokemon",
            copies_poke,
        );
    }

    // Colorless Pokémon may support a non-GLC deck, but never bypass format/year constraints.
    if poke_added < target_poke && !is_glc {
        let colorless_where = "supertype IN ('Покемон', 'Pokémon') AND (primary_element = 'Безбарвний' OR LOWER(COALESCE(types, '')) LIKE '%colorless%')";
        poke_added += add_cards_from_pool(
            fetch_candidates(&common_where, &year_params, colorless_where, &[], 120)?,
            target_poke - poke_added,
            "pokemon",
            copies_poke,
        );
    }

    // 2. Trainers: only candidates inside the selected format and year range.
    let copies_trainer = if is_glc { 1 } else { 2 };
    let sup_where = format!("supertype IN ('Тренер', 'Trainer') AND {}", SUPPORTER_SQL);
    let any_trainer_where = "supertype IN ('Тренер', 'Trainer')";

    let mut tr_added = add_cards_from_pool(
        fetch_candidates(&common_where, &year_params, &sup_where, &[], 180)?,
        sup_need,
        "trainer",
        copies_trainer,
    );
    tr_added += add_cards_from_pool(
        fetch_candidates(&common_where, &year_params, &item_where, &[], 240)?,
        item_need,
        "trainer",
        copies_trainer,
    );
    if tr_added < target_trainer {
        tr_added += add_cards_from_pool(
            fetch_candidates(&common_where, &year_params, any_trainer_where, &[], 320)?,
            target_trainer - tr_added,
            "trainer",
            copies_trainer,
        );
    }

    drop(add_cards_from_pool);

    if poke_added != target_poke {
        return Err(format!(
            "Недостатньо легальних Pokémon обраного типу: {}/{}. Змініть тип або послабте фільтри року.",
            poke_added, target_poke
        ));
    }
    if tr_added != target_trainer {
        return Err(format!(
            "Недостатньо легальних карт Тренерів: {}/{}. Послабте фільтри року.",
            tr_added, target_trainer
        ));
    }
    for required_name in &required_trainer_names {
        if !entries.iter().any(|entry| {
            entry.category == "trainer"
                && (normalized_card_name(&entry.name_en) == *required_name
                    || normalized_card_name(&entry.name_uk) == *required_name)
        }) {
            return Err(format!(
                "Для Restored Pokémon потрібна карта-предмет: {}",
                required_name
            ));
        }
    }

    // 3. Basic Energy: unlimited copies and exempt from the Pokémon/Trainer year window.
    // The printing still has to be legal in the selected format. Dragon and Colorless
    // decks may use any Basic Energy type.
    let current_sum = poke_added + tr_added;
    let energy_need = target_total.saturating_sub(current_sum);
    let mut en_added = 0;
    if energy_need > 0 {
        let all_basic_names = [
            "basic fire energy",
            "fire energy",
            "basic water energy",
            "water energy",
            "basic grass energy",
            "grass energy",
            "basic lightning energy",
            "lightning energy",
            "basic psychic energy",
            "psychic energy",
            "basic fighting energy",
            "fighting energy",
            "basic darkness energy",
            "darkness energy",
            "basic metal energy",
            "metal energy",
            "basic fairy energy",
            "fairy energy",
        ];
        let mut energy_names: Vec<String> =
            if let Some(elem) = element_basic_energy_name(&chosen_elem) {
                vec![format!("basic {} energy", elem), format!("{} energy", elem)]
            } else {
                all_basic_names.iter().map(|s| s.to_string()).collect()
            };

        let query_energy =
            |names: &[String]| -> Result<Option<(String, String, String, String)>, String> {
                if names.is_empty() {
                    return Ok(None);
                }
                let placeholders = vec!["?"; names.len()].join(", ");
                // Basic Energy is legal in every constructed format and is exempt from
                // rotation/year filters. The exact-name allowlist above excludes Special Energy.
                let sql = format!(
                    "SELECT c.id, COALESCE(c.name_uk, c.name_en, ''), COALESCE(c.name_en, ''), \
                 COALESCE(c.set_name_ua, c.set_name_en, '') || ' #' || COALESCE(c.card_number, '') \
                 FROM cards c \
                 WHERE c.supertype IN ('Енергія', 'Energy') \
                   AND LOWER(TRIM(COALESCE(c.name_en, ''))) IN ({}) \
                 ORDER BY CASE WHEN LOWER(TRIM(COALESCE(c.name_en, ''))) LIKE 'basic %' THEN 0 ELSE 1 END, RANDOM() \
                 LIMIT 1",
                    placeholders
                );
                // Do not append year_params: Basic Energy can be an older printing.
                let params: Vec<SqlValue> = names.iter().cloned().map(SqlValue::Text).collect();
                match conn.query_row(&sql, params_from_iter(params), |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                }) {
                    Ok(row) => Ok(Some(row)),
                    Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
                    Err(e) => Err(format!("Помилка добору базової енергії: {}", e)),
                }
            };

        let mut energy_row = query_energy(&energy_names)?;
        if energy_row.is_none() && energy_names.len() != all_basic_names.len() {
            energy_names = all_basic_names.iter().map(|s| s.to_string()).collect();
            energy_row = query_energy(&energy_names)?;
        }

        if let Some((eid, euk, een, eset)) = energy_row {
            entries.push(DeckEntry {
                card_id: eid,
                count: energy_need,
                name_uk: euk,
                name_en: een,
                category: "energy".to_string(),
                subtype: "Базова Енергія".to_string(),
                element: chosen_elem.clone(),
                set_info: eset,
            });
            en_added = energy_need;
        }
    }

    let total_cards = poke_added + tr_added + en_added;
    if total_cards != target_total {
        return Err(format!(
            "Не вдалося зібрати повну колоду: {}/{}. Послабте фільтри року або змініть тип/архетип.",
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
        entries,
    })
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
            if excl.is_empty() {
                let sql = format!(
                    "SELECT {} FROM cards c ORDER BY RANDOM() LIMIT 1",
                    CARD_SELECT_COLS
                );
                return query_card_by_sql(conn, &sql, Vec::new());
            }
            let placeholders = vec!["?"; excl.len()].join(", ");
            let sql = format!(
                "SELECT {} FROM cards c WHERE c.id NOT IN ({}) ORDER BY RANDOM() LIMIT 1",
                CARD_SELECT_COLS, placeholders
            );
            let params: Vec<SqlValue> = excl.into_iter().map(SqlValue::Text).collect();
            query_card_by_sql(conn, &sql, params)
                .map_err(|e| format!("Не залишилося карток після застосування виключень: {}", e))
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
            let (mut where_sql, mut params) = build_filter_where(&filter);
            let order_sql = build_order_by(&filter.sort_by);
            let excl = exclude_ids.unwrap_or_default();
            if !excl.is_empty() {
                let placeholders = vec!["?"; excl.len()].join(", ");
                where_sql = format!("({}) AND c.id NOT IN ({})", where_sql, placeholders);
                for id in excl {
                    params.push(SqlValue::Text(id));
                }
            }

            let count_sql = format!("SELECT COUNT(*) FROM cards c WHERE {}", where_sql);
            let total: usize = conn
                .query_row(&count_sql, params_from_iter(params.clone()), |row| {
                    row.get::<_, i64>(0)
                })
                .map_err(|e| e.to_string())? as usize;
            if total == 0 {
                return Err(
                    "За фільтрами не залишилося карток (можливо, усі виключені)".to_string()
                );
            }

            if order_sql == "RANDOM()" {
                let sql = format!(
                    "SELECT {} FROM cards c WHERE ({}) ORDER BY RANDOM() LIMIT 1",
                    CARD_SELECT_COLS, where_sql
                );
                query_card_by_sql(conn, &sql, params)
            } else {
                let offset = seq_index % total;
                params.push(SqlValue::Integer(offset as i64));
                let sql = format!(
                    "SELECT {} FROM cards c WHERE ({}) ORDER BY {} LIMIT 1 OFFSET ?",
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
        state.with_conn(|conn| {
            conn.execute(
                "UPDATE cards SET is_favorite = CASE WHEN COALESCE(is_favorite, 0) = 1 THEN 0 ELSE 1 END WHERE id = ?1",
                [&card_id],
            )
            .map_err(|e| e.to_string())?;

            let new_val: i64 = conn
                .query_row(
                    "SELECT COALESCE(is_favorite, 0) FROM cards WHERE id = ?1",
                    [&card_id],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            Ok(new_val)
        })
    }

    #[tauri::command]
    pub fn get_filter_options(state: tauri::State<'_, DbState>) -> Result<FilterOptions, String> {
        state.with_conn(|conn| {

        let sets = distinct_strings(
            &conn,
            "SELECT DISTINCT COALESCE(set_name_ua, set_name_en) FROM cards WHERE set_name_ua IS NOT NULL ORDER BY 1 ASC",
        );
        let origins = distinct_strings(
            &conn,
            "SELECT DISTINCT COALESCE(origin_event_ua, origin_event_en) FROM cards WHERE origin_event_ua IS NOT NULL ORDER BY 1 ASC",
        );
        let eras = distinct_strings(
            &conn,
            "SELECT DISTINCT season_era FROM cards WHERE season_era IS NOT NULL ORDER BY 1 ASC",
        );
        let subtypes = distinct_strings(
            &conn,
            "SELECT DISTINCT COALESCE(card_subtype_ua, card_subtype_en) FROM cards WHERE card_subtype_ua IS NOT NULL ORDER BY 1 ASC",
        );
        let elements = distinct_card_elements(&conn);
        let rarities = distinct_strings(
            &conn,
            "SELECT DISTINCT rarity_name FROM cards WHERE rarity_name IS NOT NULL ORDER BY 1 ASC",
        );
        let foils = distinct_strings(
            &conn,
            "SELECT DISTINCT holo_foil_effect FROM cards WHERE holo_foil_effect IS NOT NULL ORDER BY 1 ASC",
        );
        let artists = distinct_strings(
            &conn,
            "SELECT DISTINCT artist FROM cards WHERE artist IS NOT NULL ORDER BY 1 ASC",
        );
        let stages = distinct_strings(
            &conn,
            "SELECT DISTINCT stage FROM cards WHERE stage IS NOT NULL AND TRIM(stage) != '' ORDER BY 1 ASC",
        );
        let variants = vec![
            "Normal (Звичайна)".to_string(),
            "Holo (Голографічна)".to_string(),
            "Reverse Holo (Реверс)".to_string(),
            "1st Edition (1-ше видання)".to_string(),
            "W Promo (Промо W)".to_string(),
        ];
        let legalities = vec![
            "Standard (Стандарт)".to_string(),
            "Expanded (Розширений)".to_string(),
            "GLC (Gym Leader Challenge)".to_string(),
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
            &conn,
            "SELECT DISTINCT regulation_mark FROM cards WHERE regulation_mark IS NOT NULL AND TRIM(regulation_mark) != '' ORDER BY 1 ASC",
        );

        let (min_ym, max_ym): (String, String) = conn
            .query_row(
                "SELECT COALESCE(MIN(SUBSTR(REPLACE(release_date, '/', '-'), 1, 7)), '1999-01'),
                        COALESCE(MAX(SUBSTR(REPLACE(release_date, '/', '-'), 1, 7)), '2026-12')
                 FROM cards WHERE release_date IS NOT NULL AND TRIM(release_date) != ''",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap_or(("1999-01".to_string(), "2026-12".to_string()));

        let favorites_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM cards WHERE COALESCE(is_favorite, 0) = 1",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);

        Ok(FilterOptions {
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
            window
                .set_always_on_top(pinned)
                .map_err(|e| e.to_string())?;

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
        state.with_conn(|conn| {
            let row: Option<(String, String, String)> = conn
                .query_row(
                    "SELECT COALESCE(name_en, ''), COALESCE(name_uk, name_en, ''), COALESCE(evolves_from, '') FROM cards WHERE id = ?1 LIMIT 1",
                    [&card_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .ok();

            let Some((cur_en, cur_uk, mut prev_en)) = row else {
                return Ok(Vec::new());
            };
            if cur_en.is_empty() {
                return Ok(Vec::new());
            }

            let mut chain: Vec<(String, String)> = Vec::new();
            let mut visited = std::collections::HashSet::new();
            visited.insert(cur_en.to_lowercase());

            let mut back_steps = 0;
            while !prev_en.trim().is_empty() && back_steps < 4 {
                let key = prev_en.trim().to_lowercase();
                if visited.contains(&key) {
                    break;
                }
                visited.insert(key);
                let prev_row: Option<(String, String, String)> = conn
                    .query_row(
                        "SELECT COALESCE(name_en, ''), COALESCE(name_uk, name_en, ''), COALESCE(evolves_from, '') FROM cards WHERE LOWER(name_en) = LOWER(?1) LIMIT 1",
                        [prev_en.trim()],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .ok();
                if let Some((p_en, p_uk, p_prev)) = prev_row {
                    chain.insert(0, (p_en, p_uk));
                    prev_en = p_prev;
                } else {
                    chain.insert(0, (prev_en.trim().to_string(), prev_en.trim().to_string()));
                    break;
                }
                back_steps += 1;
            }

            chain.push((cur_en.clone(), cur_uk));

            let mut next_target = cur_en;
            let mut fwd_steps = 0;
            while fwd_steps < 4 {
                let next_row: Option<(String, String)> = conn
                    .query_row(
                        "SELECT COALESCE(name_en, ''), COALESCE(name_uk, name_en, '') FROM cards WHERE LOWER(evolves_from) = LOWER(?1) AND supertype IN ('Pokémon', 'Покемон') LIMIT 1",
                        [next_target.trim()],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .ok();
                if let Some((n_en, n_uk)) = next_row {
                    let key = n_en.trim().to_lowercase();
                    if visited.contains(&key) {
                        break;
                    }
                    visited.insert(key);
                    chain.push((n_en.clone(), n_uk));
                    next_target = n_en;
                } else {
                    break;
                }
                fwd_steps += 1;
            }

            let formatted: Vec<String> = chain
                .into_iter()
                .map(|(en, uk)| {
                    if uk.to_lowercase() != en.to_lowercase() {
                        format!("{} ({})", uk, en)
                    } else {
                        uk
                    }
                })
                .collect();
            Ok(formatted)
        })
    }

    #[tauri::command]
    pub fn get_db_status() -> DbStatus {
        let db_path = get_db_path();
        let ready = is_valid_db_file(&db_path);
        let bytes = fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
        let card_count = if ready {
            if let Ok(_lifecycle) = db_read_guard() {
                open_db_at(&db_path)
                    .ok()
                    .and_then(|c| {
                        c.query_row("SELECT COUNT(*) FROM cards", [], |r| r.get::<_, i64>(0))
                            .ok()
                    })
                    .unwrap_or(0)
            } else {
                0
            }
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
            out.sync_all().map_err(|e| e.to_string())?;
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;

        if let Err(err) = validate_sqlite_db(&tmp_path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Перевірка завантаженої БД не пройдена: {}", err));
        }

        // Exclusive lifecycle lock waits for all shared and background readers to close.
        let _lifecycle = db_write_guard()?;
        let existing_favs = if is_valid_db_file(&db_path) {
            read_existing_favorites_unlocked(&db_path)
        } else {
            Vec::new()
        };
        state.reset();
        checkpoint_db_file(&db_path);
        let _ = fs::remove_file(db_path.with_extension("db-wal"));
        let _ = fs::remove_file(db_path.with_extension("db-shm"));

        let backup_path = db_path.with_extension("db.bak");
        let _ = fs::remove_file(&backup_path);
        let had_existing = db_path.exists();
        if had_existing {
            fs::rename(&db_path, &backup_path)
                .map_err(|e| format!("Не вдалося створити резервну копію БД: {}", e))?;
        }

        if let Err(err) = fs::rename(&tmp_path, &db_path) {
            if had_existing {
                let _ = fs::rename(&backup_path, &db_path);
            }
            return Err(format!("Не вдалося атомарно замінити БД: {}", err));
        }

        if let Err(err) = validate_sqlite_db(&db_path) {
            let _ = fs::remove_file(&db_path);
            if had_existing {
                let _ = fs::rename(&backup_path, &db_path);
            }
            return Err(format!("Нова БД не пройшла повторну перевірку: {}", err));
        }

        configure_db_once(&db_path);
        restore_favorites(&db_path, &existing_favs);
        let _ = fs::remove_file(&backup_path);
        drop(_lifecycle);
        Ok(get_db_status())
    }

    #[tauri::command]
    pub fn delete_local_database(state: tauri::State<'_, DbState>) -> Result<DbStatus, String> {
        let _lifecycle = db_write_guard()?;
        state.reset();
        let db_path = get_db_path();
        checkpoint_db_file(&db_path);
        if db_path.exists() {
            fs::remove_file(&db_path).map_err(|e| format!("Не вдалося видалити БД: {}", e))?;
        }
        let _ = fs::remove_file(db_path.with_extension("db-wal"));
        let _ = fs::remove_file(db_path.with_extension("db-shm"));
        if let Some(parent) = db_path.parent() {
            let _ = fs::remove_file(parent.join(".guppy_db_stamp"));
        }
        drop(_lifecycle);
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
        static INIT_REPRINT_INDEX: std::sync::Once = std::sync::Once::new();
        INIT_REPRINT_INDEX.call_once(|| {
            let conn = Connection::open(&path).expect("test database should open for index setup");
            conn.busy_timeout(Duration::from_secs(30)).unwrap();
            conn.execute_batch(
                "CREATE INDEX IF NOT EXISTS idx_cards_normalized_name_coalesced
                 ON cards(LOWER(TRIM(COALESCE(name_en, ''))));",
            )
            .expect("reprint lookup index should be created");
        });
        open_db_at(&path).expect("unpacked resources/guppylm_cards.db should exist for tests")
    }

    fn count_matching(conn: &Connection, filter: &CardFilter) -> i64 {
        let (where_sql, params) = build_filter_where(filter);
        let sql = format!("SELECT COUNT(*) FROM cards c WHERE {}", where_sql);
        conn.query_row(&sql, params_from_iter(params), |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn test_all_pokemon_types_have_filter_labels() {
        let labels = [
            ("Fire", "Вогонь"),
            ("Water", "Вода"),
            ("Grass", "Трава"),
            ("Lightning", "Електрика"),
            ("Psychic", "Психіка"),
            ("Fighting", "Бойовий"),
            ("Darkness", "Темрява"),
            ("Metal", "Метал"),
            ("Fairy", "Фея"),
            ("Dragon", "Дракон"),
            ("Colorless", "Безбарвний"),
        ];
        for (english, ukrainian) in labels {
            assert_eq!(element_ukrainian_name(english), ukrainian);
        }
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE cards (supertype TEXT, primary_element TEXT, types TEXT);
             INSERT INTO cards VALUES ('Pokémon', 'Вогонь', '[\"Fire\",\"Water\"]');",
        )
        .unwrap();
        let options = distinct_card_elements(&conn);
        assert!(options.contains(&"Вогонь".to_string()));
        assert!(
            options.contains(&"Вода".to_string()),
            "secondary types must be available in filters"
        );
    }

    #[test]
    fn test_errata_copy_groups_treat_alias_names_as_one_name() {
        assert_eq!(
            deck_copy_group("Professor's Research"),
            deck_copy_group("Professor Sycamore")
        );
        assert_eq!(
            deck_copy_group("Professor's Research"),
            deck_copy_group("Professor Juniper")
        );
        assert_eq!(
            deck_copy_group("Professor's Research (Professor Oak)"),
            deck_copy_group("Professor Sycamore")
        );
        assert_eq!(
            deck_copy_group("Boss's Orders (Giovanni)"),
            deck_copy_group("Lysandre")
        );
        assert_eq!(
            deck_copy_group("Boss's Orders"),
            deck_copy_group("Lysandre")
        );
        assert_eq!(
            deck_copy_name_key("Professor's Research (Professor Oak)"),
            "professor's research"
        );
        assert_eq!(
            deck_copy_name_key("Professor Sycamore (variant)"),
            "professor sycamore"
        );
        assert_eq!(
            deck_copy_name_key("Professor Juniper (variant)"),
            "professor juniper"
        );
        assert_eq!(
            deck_copy_name_key("Boss's Orders (Giovanni)"),
            "boss's orders"
        );
        assert_ne!(
            deck_copy_group("Professor's Research"),
            deck_copy_group("Boss's Orders")
        );
        assert_ne!(
            deck_copy_group("Lysandre"),
            deck_copy_group("Lysandre's Trump Card")
        );
    }

    #[test]
    fn test_one_per_deck_special_card_limits() {
        // Gold Star / Shining cards do not have a blanket one-copy deck limit.
        assert_eq!(
            one_per_deck_flags("Charizard ☆", "Pokémon", ""),
            (false, false, false)
        );
        assert_eq!(
            one_per_deck_flags("Shining Charizard", "Pokémon", ""),
            (false, false, false)
        );

        // These special categories remain separately constrained.
        assert_eq!(
            one_per_deck_flags("Radiant Charizard", "Pokémon", ""),
            (true, false, false)
        );
        assert_eq!(
            one_per_deck_flags("Mew", "ACE SPEC", ""),
            (false, true, false)
        );
        assert_eq!(
            one_per_deck_flags("Giratina ◇", "Pokémon", ""),
            (false, false, true)
        );
    }

    #[test]
    fn test_errata_copy_groups_and_constructed_limits() {
        assert_eq!(
            deck_copy_group("Professor's Research"),
            deck_copy_group("Professor Sycamore")
        );
        assert_eq!(
            deck_copy_group("Professor Juniper"),
            deck_copy_group("Professor's Research")
        );
        assert_eq!(
            deck_copy_group("Boss's Orders"),
            deck_copy_group("Lysandre")
        );
        assert_ne!(
            deck_copy_group("Boss's Orders"),
            deck_copy_group("Team Rocket's Handiwork")
        );
    }

    #[test]
    fn test_glc_ban_list_is_print_specific() {
        let banned = [
            (
                "Chip-Chip Ice Axe",
                "Unbroken Bonds",
                "165/214",
                "2019-05-03",
            ),
            ("Dimension Valley", "Phantom Forces", "93/119", "2014-11-05"),
            (
                "Double Colorless Energy",
                "Shining Legends",
                "69/73",
                "2017-10-06",
            ),
            ("Duskull", "Cosmic Eclipse", "83/236", "2019-11-01"),
            (
                "Forest of Giant Plants",
                "Ancient Origins",
                "74/98",
                "2015-08-12",
            ),
            ("Hiker", "Celestial Storm", "133/168", "2018-08-03"),
            ("Hiker", "Hidden Fates", "SV85/SV94", "2019-08-23"),
            ("Kyogre", "Shining Fates", "021/072", "2021-02-19"),
            (
                "Lysandre's Trump Card",
                "Phantom Forces",
                "99/119",
                "2014-11-05",
            ),
            ("Marshadow", "Shining Legends", "45/73", "2017-10-06"),
            ("Marshadow", "SM Black Star Promos", "SM85", "2017-11-03"),
            ("Oranguru", "Ultra Prism", "114/156", "2018-02-02"),
            (
                "Pokémon Research Lab",
                "Unified Minds",
                "205/236",
                "2019-08-02",
            ),
            ("Raikou", "Vivid Voltage", "050/185", "2020-11-13"),
            ("Twin Energy", "Rebel Clash", "174/192", "2020-05-01"),
            ("Twin Energy", "Rebel Clash", "209/192", "2020-05-01"),
        ];
        for (name, set_name, number, date) in banned {
            assert!(
                glc_banned_card(name, set_name, number, date),
                "expected GLC ban: {} {} {}",
                name,
                set_name,
                number
            );
        }

        assert!(!glc_banned_card(
            "Duskull",
            "Burning Shadows",
            "52/147",
            "2017-08-04"
        ));
        assert!(glc_banned_card(
            "Double Colorless Energy",
            "Celebrations",
            "140/159",
            "2021-10-08"
        ));
        assert!(!glc_banned_card(
            "Hiker",
            "Hidden Fates",
            "SV84/SV94",
            "2019-08-23"
        ));
    }

    #[test]
    fn test_expanded_ban_list_is_print_specific() {
        let banned = [
            ("Lysandre's Trump Card", "Phantom Forces", "99/119"),
            ("Lysandre's Trump Card", "Phantom Forces", "118/119"),
            ("Archeops", "Noble Victories", "67/101"),
            ("Archeops", "Dark Explorers", "110/108"),
            ("Forest of Giant Plants", "Ancient Origins", "74/98"),
            ("Ghetsis", "Plasma Freeze", "101/116"),
            ("Ghetsis", "Plasma Freeze", "115/116"),
            ("Hex Maniac", "Ancient Origins", "75a/98"),
            ("Puzzle of Time", "BREAKpoint", "109/122"),
            ("Delinquent", "BREAKpoint", "98b/122"),
            ("Maxie's Hidden Ball Trick", "Primal Clash", "158/160"),
            ("Unown", "Lost Thunder", "90/214"),
            ("Unown", "Lost Thunder", "91/214"),
            ("Jessie & James", "Hidden Fates", "58/68"),
            ("Chip-Chip Ice Axe", "Unbroken Bonds", "165/214"),
            ("Flabébé", "Forbidden Light", "83/131"),
            ("Island Challenge Amulet", "Cosmic Eclipse", "265/236"),
            ("Lt. Surge's Strategy", "Hidden Fates", "60/68"),
            ("Marshadow", "SM Black Star Promos", "SM85"),
            ("Mismagius", "Unbroken Bonds", "78/214"),
            ("Red Card", "XY", "124/146"),
            ("Red Card", "Generations", "71/83"),
            ("Reset Stamp", "Unified Minds", "206a/236"),
            ("Milotic", "Flashfire", "23/106"),
            ("Oranguru", "Ultra Prism", "114/156"),
            ("Sableye", "Dark Explorers", "62/108"),
            ("Shaymin-EX", "Roaring Skies", "77a/108"),
            ("Scoop Up Net", "Rebel Clash", "207/192"),
            ("Duskull", "Cosmic Eclipse", "83/236"),
            ("Flapple", "Shining Fates", "SV013/SV122"),
            ("Flapple", "Astral Radiance", "TG02/TG30"),
            ("Flapple", "SWSH Black Star Promos", "SWSH022"),
            ("Medicham V", "Evolving Skies", "083/203"),
            ("Medicham V", "Evolving Skies", "185/203"),
            ("Medicham V", "Evolving Skies", "186/203"),
        ];
        for (name, set_name, number) in banned {
            assert!(
                expanded_banned_card(name, set_name, number),
                "expected Expanded ban: {} {} {}",
                name,
                set_name,
                number
            );
        }

        assert!(!expanded_banned_card(
            "Archeops",
            "Shining Legends",
            "105/73"
        ));
        assert!(!expanded_banned_card("Flapple", "Delta Reign", "022/141"));
        assert!(!expanded_banned_card(
            "Duskull",
            "Burning Shadows",
            "52/147"
        ));
        assert!(!expanded_banned_card(
            "Double Colorless Energy",
            "Shining Legends",
            "69/73"
        ));
    }

    #[test]
    fn test_format_legality_sql_uses_current_marks_and_separate_glc_pool() {
        let standard = format_legal_print_sql("standard");
        assert!(standard.contains("'H','I','J'"));
        assert!(!standard.contains("'G','H'"));
        let expanded = format_legal_print_sql("expanded");
        assert!(expanded.contains("'D','E','F','G','H','I','J'"));
        assert!(expanded.contains(EXPANDED_BAN_SQL));
        let glc = format_legal_print_sql("glc");
        assert!(glc.contains("2011"));
        assert!(glc.contains(GLC_BAN_SQL));
        assert!(glc.contains(TOURNAMENT_ILLEGAL_SQL));
        assert!(glc.contains(RULE_BOX_SQL));
        assert!(!RULE_BOX_SQL.to_lowercase().contains("lv.x"));
        assert!(!RULE_BOX_SQL.to_lowercase().contains("legend"));

        let conn = test_db_conn();
        for mode in ["standard", "expanded", "glc", "unlimited", "prerelease"] {
            let sql = format!(
                "SELECT COUNT(*) FROM cards c WHERE {}",
                format_deck_where(mode)
            );
            conn.query_row(&sql, [], |row| row.get::<_, i64>(0))
                .unwrap_or_else(|e| panic!("invalid {} legality SQL: {}", mode, e));
        }
        assert_eq!(element_english_name("Дракон"), Some("dragon"));
        assert_eq!(element_english_name("Безбарвний"), Some("colorless"));
        assert_eq!(element_basic_energy_name("Дракон"), None);
        assert_eq!(element_basic_energy_name("Фея"), Some("fairy"));
    }

    #[test]
    fn test_standard_catalog_has_no_unbacked_rotated_legalities() {
        let conn = test_db_conn();
        let legal_print = format_legal_print_sql("standard");
        let reprint = reprint_equivalent_sql(&legal_print);
        let stale_where = format!(
            r#"((UPPER(TRIM(COALESCE(c.regulation_mark, ''))) IN ('A','B','C','D','E','F','G')) OR
               (UPPER(TRIM(COALESCE(c.regulation_mark, ''))) IN ('','NONE','NULL') AND
                CAST(COALESCE(NULLIF(SUBSTR(COALESCE(c.release_date, ''), 1, 4), ''), c.release_year, '0') AS INTEGER) < 2024))
              AND (LOWER(REPLACE(COALESCE(c.legalities_json, ''), ' ', '')) LIKE '%"standard":true%'
                   OR LOWER(REPLACE(COALESCE(c.legalities_json, ''), ' ', '')) LIKE '%"standard":"legal"%')
              AND NOT ({}) AND NOT ({})"#,
            reprint, TOURNAMENT_ILLEGAL_SQL
        );
        // Raw catalog metadata may retain historical labels; they must not leak into
        // the currently legal Standard pool without a qualifying current reprint.
        let standard_pool = format_deck_where("standard");
        let sql = format!(
            "SELECT COUNT(*) FROM cards c WHERE ({}) AND ({})",
            stale_where, standard_pool
        );
        let stale_count: i64 = conn.query_row(&sql, [], |row| row.get(0)).unwrap();
        let stale_ids_sql = format!(
            "SELECT GROUP_CONCAT(id, ',') FROM (SELECT c.id FROM cards c WHERE ({}) AND ({}) LIMIT 30)",
            stale_where, standard_pool
        );
        let stale_ids: String = conn
            .query_row(&stale_ids_sql, [], |row| row.get(0))
            .unwrap_or_default();
        assert_eq!(
            stale_count, 0,
            "catalog contains {} unbacked Standard legality flags (first IDs: {})",
            stale_count, stale_ids
        );
    }

    #[test]
    fn test_expanded_catalog_has_no_unbacked_pre_black_white_legalities() {
        let conn = test_db_conn();
        let reprint = reprint_equivalent_sql(&format_legal_print_sql("expanded"));
        let sql = format!(
            r#"SELECT COUNT(*) FROM cards c
               WHERE CAST(COALESCE(NULLIF(SUBSTR(COALESCE(c.release_date, ''), 1, 4), ''), c.release_year, '0') AS INTEGER) BETWEEN 1900 AND 2010
                 AND (LOWER(REPLACE(COALESCE(c.legalities_json, ''), ' ', '')) LIKE '%"expanded":true%'
                      OR LOWER(REPLACE(COALESCE(c.legalities_json, ''), ' ', '')) LIKE '%"expanded":"legal"%')
                 AND NOT ({}) AND NOT ({})
                 AND ({})"#,
            reprint,
            TOURNAMENT_ILLEGAL_SQL,
            format_deck_where("expanded")
        );
        let stale_count: i64 = conn.query_row(&sql, [], |row| row.get(0)).unwrap();
        assert_eq!(
            stale_count, 0,
            "pre-Black & White prints without a qualifying reprint leaked into the Expanded legal pool: {}",
            stale_count
        );
    }

    #[test]
    fn test_reprint_inheritance_and_format_bans_in_isolated_catalog() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE cards (
                id TEXT PRIMARY KEY, name_en TEXT, supertype TEXT, card_subtype_en TEXT, card_subtype_ua TEXT,
                rules_fixed TEXT, rules_summary TEXT, attacks_json TEXT, ancient_trait_json TEXT,
                hp TEXT, types TEXT, retreat_cost TEXT, weaknesses_str TEXT, resistances_str TEXT,
                regulation_mark TEXT, release_date TEXT, release_year TEXT, legalities_json TEXT,
                set_name_en TEXT, card_number TEXT, stage TEXT, primary_element TEXT
            );"
        ).unwrap();

        let insert = |id: &str,
                      name: &str,
                      mark: &str,
                      date: &str,
                      year: &str,
                      legalities: &str,
                      set_name: &str,
                      number: &str,
                      rules: &str| {
            conn.execute(
                "INSERT INTO cards (
                    id, name_en, supertype, card_subtype_en, rules_fixed, rules_summary,
                    attacks_json, ancient_trait_json, hp, types, retreat_cost,
                    weaknesses_str, resistances_str, regulation_mark, release_date,
                    release_year, legalities_json, set_name_en, card_number, stage, primary_element
                ) VALUES (?1, ?2, 'Trainer', 'Item', ?3, '', '', '', '', '', '', '', '', ?4, ?5, ?6, ?7, ?8, ?9, '', '')",
                rusqlite::params![id, name, rules, mark, date, year, legalities, set_name, number],
            ).unwrap();
        };

        insert(
            "std_old",
            "Example Trainer",
            "G",
            "2023-08-01",
            "2023",
            r#"{"standard":"Legal"}"#,
            "Old Set",
            "001/100",
            "Draw two cards.",
        );
        insert(
            "std_current",
            "Example Trainer",
            "H",
            "2024-03-22",
            "2024",
            r#"{"standard":"Legal"}"#,
            "Current Set",
            "001/100",
            "Draw two cards.",
        );
        insert(
            "std_stale",
            "Stale Trainer",
            "G",
            "2023-08-01",
            "2023",
            r#"{"standard":"Legal"}"#,
            "Old Set",
            "002/100",
            "Different effect.",
        );
        insert(
            "tool_old",
            "Example Tool",
            "G",
            "2023-08-01",
            "2023",
            r#"{"standard":"Legal"}"#,
            "Old Set",
            "003/100",
            "Attach this card to 1 of your Pokémon.",
        );
        insert(
            "tool_current",
            "Example Tool",
            "H",
            "2024-04-05",
            "2024",
            r#"{"standard":"Legal"}"#,
            "Current Set",
            "003/100",
            "Attach this card to 1 of your Pokémon.",
        );
        conn.execute(
            "UPDATE cards SET card_subtype_en = 'Pokémon Tool' WHERE id = 'tool_current'",
            [],
        )
        .unwrap();

        // The Tournament Handbook explicitly treats these two Copycat wordings as equivalent.
        insert(
            "copycat_old",
            "Copycat",
            "",
            "2004-11-01",
            "2004",
            r#"{"expanded":"Legal"}"#,
            "Team Rocket Returns",
            "083/109",
            "Shuffle your hand into your deck. Then, draw a card for each card in your opponent's hand.",
        );
        insert(
            "copycat_current",
            "Copycat",
            "",
            "2018-08-03",
            "2018",
            r#"{"expanded":"Legal"}"#,
            "Celestial Storm",
            "127/168",
            "Shuffle your hand into your deck. Then, draw cards until you have the same number of cards in your hand as your opponent has in theirs.",
        );
        insert(
            "rainbow_old",
            "Rainbow Energy",
            "",
            "2004-11-01",
            "2004",
            r#"{"expanded":"Legal"}"#,
            "Team Rocket",
            "017/109",
            "This card does 10 damage to the Pokémon it is attached to.",
        );
        insert(
            "rainbow_current",
            "Rainbow Energy",
            "",
            "2018-08-03",
            "2018",
            r#"{"expanded":"Legal"}"#,
            "Celestial Storm",
            "151/168",
            "Put 1 damage counter on the Pokémon this card is attached to.",
        );
        conn.execute(
            "UPDATE cards SET supertype = 'Energy', card_subtype_en = 'Special Energy' WHERE id IN ('rainbow_old', 'rainbow_current')",
            [],
        ).unwrap();

        insert(
            "exp_old",
            "Classic Item",
            "",
            "2009-01-01",
            "2009",
            r#"{"expanded":"Legal"}"#,
            "Diamond & Pearl",
            "001/100",
            "Search your deck.",
        );
        insert(
            "exp_bw",
            "Classic Item",
            "D",
            "2011-11-01",
            "2011",
            r#"{"expanded":"Legal"}"#,
            "Black & White",
            "001/100",
            "Search your deck.",
        );
        insert(
            "exp_stale",
            "Legacy Only Item",
            "",
            "2009-01-01",
            "2009",
            r#"{"expanded":"Legal"}"#,
            "Diamond & Pearl",
            "002/100",
            "Different old effect.",
        );
        insert(
            "exp_forest_banned",
            "Forest of Giant Plants",
            "",
            "2015-08-12",
            "2015",
            r#"{"expanded":"Legal"}"#,
            "Ancient Origins",
            "74/98",
            "Once during each player's turn.",
        );
        insert(
            "exp_forest_reprint",
            "Forest of Giant Plants",
            "D",
            "2020-08-01",
            "2020",
            r#"{"expanded":"Legal"}"#,
            "Different Set",
            "001/100",
            "Once during each player's turn.",
        );
        insert(
            "exp_forest_other_effect",
            "Forest of Giant Plants",
            "D",
            "2020-08-01",
            "2020",
            r#"{"expanded":"Legal"}"#,
            "Different Set",
            "002/100",
            "A different card effect.",
        );
        insert(
            "exp_flapple_other",
            "Flapple",
            "D",
            "2020-08-01",
            "2020",
            r#"{"expanded":"Legal"}"#,
            "Different Set",
            "001/100",
            "A different Flapple card effect.",
        );

        insert(
            "glc_duskull_banned",
            "Duskull",
            "",
            "2019-11-01",
            "2019",
            r#"{}"#,
            "Cosmic Eclipse",
            "83/236",
            "A duskull ability effect.",
        );
        insert(
            "glc_duskull_reprint",
            "Duskull",
            "H",
            "2024-01-01",
            "2024",
            r#"{}"#,
            "Different Set",
            "001/100",
            "A duskull ability effect.",
        );
        insert(
            "glc_duskull_other",
            "Duskull",
            "H",
            "2024-01-01",
            "2024",
            r#"{}"#,
            "Different Set",
            "002/100",
            "A different Duskull effect.",
        );

        let standard_sql = format!(
            "SELECT id FROM cards c WHERE {}",
            format_deck_where("standard")
        );
        let mut standard_stmt = conn.prepare(&standard_sql).unwrap();
        let standard_ids: HashSet<String> = standard_stmt
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<HashSet<_>>>()
            .unwrap();
        assert!(
            standard_ids.contains("std_old"),
            "old Standard print should inherit current reprint legality"
        );
        assert!(standard_ids.contains("std_current"));
        assert!(
            standard_ids.contains("tool_old"),
            "pre-SV Item print of a Pokémon Tool must inherit legality from its current Tool reprint"
        );
        assert!(standard_ids.contains("tool_current"));
        assert!(
            !standard_ids.contains("copycat_old"),
            "Copycat's historical reprint example is Expanded-only, not Standard"
        );
        assert!(!standard_ids.contains("copycat_current"));
        assert!(
            !standard_ids.contains("std_stale"),
            "rotated print without equivalent reprint must be illegal"
        );

        let expanded_sql = format!(
            "SELECT id FROM cards c WHERE {}",
            format_deck_where("expanded")
        );
        let mut expanded_stmt = conn.prepare(&expanded_sql).unwrap();
        let expanded_ids: HashSet<String> = expanded_stmt
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<HashSet<_>>>()
            .unwrap();
        assert!(
            expanded_ids.contains("exp_old"),
            "pre-BW print should inherit legality from identical BW+ reprint"
        );
        assert!(expanded_ids.contains("exp_bw"));
        assert!(
            expanded_ids.contains("copycat_old"),
            "officially recognized functionally identical Copycat wording must inherit Expanded legality"
        );
        assert!(expanded_ids.contains("copycat_current"));
        assert!(
            !expanded_ids.contains("rainbow_old"),
            "Rainbow Energy wording with a changed effect must not inherit legality"
        );
        assert!(expanded_ids.contains("rainbow_current"));
        assert!(
            !expanded_ids.contains("exp_stale"),
            "pre-BW card without BW+ reprint must be illegal"
        );
        assert!(
            !expanded_ids.contains("exp_forest_banned"),
            "specific Expanded banned printing must be excluded"
        );
        assert!(
            !expanded_ids.contains("exp_forest_reprint"),
            "functionally identical reprint of a banned card must also be excluded"
        );
        assert!(
            expanded_ids.contains("exp_forest_other_effect"),
            "same name with a different effect must not be banned by name alone"
        );
        assert!(
            expanded_ids.contains("exp_flapple_other"),
            "different Flapple printing must not be banned by name alone"
        );

        let glc_sql = format!("SELECT id FROM cards c WHERE {}", format_deck_where("glc"));
        let mut glc_stmt = conn.prepare(&glc_sql).unwrap();
        let glc_ids: HashSet<String> = glc_stmt
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<HashSet<_>>>()
            .unwrap();
        assert!(!glc_ids.contains("glc_duskull_banned"));
        assert!(
            !glc_ids.contains("glc_duskull_reprint"),
            "functionally identical GLC-banned reprint must also be excluded"
        );
        assert!(
            glc_ids.contains("glc_duskull_other"),
            "different Duskull effect must not be banned by name alone"
        );
    }

    #[test]
    fn test_db_state_serializes_concurrent_writes_without_losing_rows() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE concurrent_writes (id INTEGER PRIMARY KEY);")
            .unwrap();
        let state = std::sync::Arc::new(DbState::new(Some(conn)));
        let mut workers = Vec::new();
        for worker in 0..8 {
            let state = std::sync::Arc::clone(&state);
            workers.push(std::thread::spawn(move || {
                for n in 0..100 {
                    let id = worker * 100 + n;
                    state
                        .with_conn(|conn| {
                            conn.execute("INSERT INTO concurrent_writes (id) VALUES (?1)", [id])
                                .map(|_| ())
                                .map_err(|e| e.to_string())
                        })
                        .unwrap();
                }
            }));
        }
        for worker in workers {
            worker.join().unwrap();
        }
        let count = state
            .with_conn(|conn| {
                conn.query_row("SELECT COUNT(*) FROM concurrent_writes", [], |row| {
                    row.get::<_, i64>(0)
                })
                .map_err(|e| e.to_string())
            })
            .unwrap();
        assert_eq!(count, 800);
    }

    #[test]
    fn test_wal_allows_concurrent_independent_connections() {
        let path =
            std::env::temp_dir().join(format!("cardbase-concurrency-{}.db", std::process::id()));
        let _ = fs::remove_file(&path);
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "PRAGMA journal_mode=WAL; CREATE TABLE writes (id INTEGER PRIMARY KEY);",
        )
        .unwrap();
        drop(conn);

        let mut workers = Vec::new();
        for worker in 0..8 {
            let path = path.clone();
            workers.push(std::thread::spawn(move || {
                let _lifecycle = db_read_guard().unwrap();
                let conn = Connection::open(path).unwrap();
                conn.busy_timeout(Duration::from_secs(5)).unwrap();
                for n in 0..50 {
                    let id = worker * 50 + n;
                    conn.execute("INSERT INTO writes (id) VALUES (?1)", [id])
                        .unwrap();
                }
            }));
        }
        for worker in workers {
            worker.join().unwrap();
        }

        let conn = Connection::open(&path).unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM writes", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 400);
        drop(conn);
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("db-wal"));
        let _ = fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn test_db_lifecycle_writer_waits_for_active_reader() {
        let reader = db_read_guard().unwrap();
        let (started_tx, started_rx) = std::sync::mpsc::channel();
        let (acquired_tx, acquired_rx) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            started_tx.send(()).unwrap();
            let _writer = db_write_guard().unwrap();
            acquired_tx.send(()).unwrap();
        });
        started_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        std::thread::sleep(Duration::from_millis(25));
        assert!(
            acquired_rx.try_recv().is_err(),
            "exclusive lifecycle lock must wait while a reader is active"
        );
        drop(reader);
        acquired_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        worker.join().unwrap();
    }

    #[test]
    fn test_glc_excludes_tournament_prohibited_cards_not_merely_lv_x() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE cards (
                id TEXT PRIMARY KEY, name_en TEXT, supertype TEXT, card_subtype_en TEXT, card_subtype_ua TEXT,
                rules_fixed TEXT, rules_summary TEXT, attacks_json TEXT, ancient_trait_json TEXT,
                hp TEXT, types TEXT, retreat_cost TEXT, weaknesses_str TEXT, resistances_str TEXT,
                regulation_mark TEXT, release_date TEXT, release_year TEXT, legalities_json TEXT,
                set_name_en TEXT, card_number TEXT, stage TEXT, primary_element TEXT
            );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO cards (
                id, name_en, supertype, card_subtype_en, rules_fixed, rules_summary,
                attacks_json, ancient_trait_json, hp, types, retreat_cost,
                weaknesses_str, resistances_str, regulation_mark, release_date,
                release_year, legalities_json, set_name_en, card_number, stage, primary_element
            ) VALUES (
                'zacian_lvx', 'Zacian LV.X', 'Pokémon', 'LV.X',
                'This card cannot be used in official tournaments.', '',
                '', '', '100', '[\"Metal\"]', '', '', '', 'H', '2023-11-01',
                '2023', '{\"standard\":\"Legal\",\"expanded\":\"Legal\"}', 'Pokémon TCG Classic', '001', 'LV.X', 'Метал'
            )",
            [],
        ).unwrap();

        let is_rule_box: i64 = conn
            .query_row(
                &format!(
                    "SELECT CASE WHEN {} THEN 1 ELSE 0 END FROM cards WHERE id = 'zacian_lvx'",
                    RULE_BOX_SQL
                ),
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(is_rule_box, 0, "LV.X is not automatically a Rule Box card");

        let is_tournament_illegal: i64 = conn
            .query_row(
                &format!(
                    "SELECT CASE WHEN {} THEN 1 ELSE 0 END FROM cards WHERE id = 'zacian_lvx'",
                    TOURNAMENT_ILLEGAL_SQL
                ),
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(is_tournament_illegal, 1);

        let glc_sql = format!(
            "SELECT COUNT(*) FROM cards c WHERE {}",
            format_deck_where("glc")
        );
        let count: i64 = conn.query_row(&glc_sql, [], |row| row.get(0)).unwrap();
        assert_eq!(
            count, 0,
            "tournament-prohibited Zacian LV.X must not enter GLC"
        );
        for format in ["standard", "expanded"] {
            let sql = format!(
                "SELECT COUNT(*) FROM cards c WHERE {}",
                format_deck_where(format)
            );
            let count: i64 = conn.query_row(&sql, [], |row| row.get(0)).unwrap();
            assert_eq!(
                count, 0,
                "tournament-prohibited card must not enter {}",
                format
            );
        }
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

        let mut f_ability = CardFilter::default();
        f_ability.game_rules = vec!["Покемони зі Здібністю (Ability)".to_string()];
        let ab_cnt = count_matching(&conn, &f_ability);
        assert!(
            ab_cnt > 2500,
            "expected >2500 ability cards, got {}",
            ab_cnt
        );

        let mut f_sup = CardFilter::default();
        f_sup.game_rules = vec!["Тренери: Підтримка (Supporter, 1 за хід)".to_string()];
        let sup_cnt = count_matching(&conn, &f_sup);
        assert!(sup_cnt > 1000, "expected >1000 supporters, got {}", sup_cnt);

        let mut f_stad = CardFilter::default();
        f_stad.game_rules = vec!["Тренери: Стадіони (Stadium)".to_string()];
        let stad_cnt = count_matching(&conn, &f_stad);
        assert!(stad_cnt > 80, "expected >80 stadiums, got {}", stad_cnt);

        let mut f_unlim = CardFilter::default();
        f_unlim.legalities = vec!["Unlimited (Без обмежень)".to_string()];
        let unlim_cnt = count_matching(&conn, &f_unlim);
        assert_eq!(unlim_cnt, 20635, "all cards should be allowed in Unlimited");
    }

    #[test]
    fn test_generate_deck_invariants() {
        let conn = test_db_conn();
        let assert_evolution_prerequisites = |deck: &GeneratedDeckResult| {
            for entry in deck
                .entries
                .iter()
                .filter(|entry| entry.category == "pokemon")
            {
                let parent: String = conn
                    .query_row(
                        "SELECT COALESCE(evolves_from, '') FROM cards WHERE id = ?1",
                        [&entry.card_id],
                        |row| row.get(0),
                    )
                    .unwrap();
                if parent.trim().is_empty() {
                    continue;
                }
                let parent_key = normalized_card_name(&parent);
                let parent_supertype: String = conn.query_row(
                    "SELECT COALESCE((SELECT supertype FROM cards WHERE LOWER(REPLACE(TRIM(name_en), 'é', 'e')) = ?1 OR LOWER(REPLACE(TRIM(name_uk), 'é', 'e')) = ?1 LIMIT 1), '')",
                    [&parent_key],
                    |row| row.get(0),
                ).unwrap();
                if parent_supertype.to_lowercase().contains("trainer")
                    || parent_supertype.to_lowercase().contains("тренер")
                {
                    assert!(
                        deck.entries
                            .iter()
                            .any(|candidate| candidate.category == "trainer"
                                && (normalized_card_name(&candidate.name_en) == parent_key
                                    || normalized_card_name(&candidate.name_uk) == parent_key)),
                        "Restored Pokémon {} is missing fossil prerequisite {}",
                        entry.name_en,
                        parent
                    );
                } else {
                    assert!(
                        deck.entries
                            .iter()
                            .any(|candidate| candidate.category == "pokemon"
                                && (normalized_card_name(&candidate.name_en) == parent_key
                                    || normalized_card_name(&candidate.name_uk) == parent_key)),
                        "Evolution {} is missing parent Pokémon {}",
                        entry.name_en,
                        parent
                    );
                }
            }
        };

        // Standard 60
        let std_deck = generate_deck_in_conn(
            &conn,
            DeckGenRequest {
                mode_id: "standard".to_string(),
                element: Some("Вогонь".to_string()),
                year_from: Some(2024),
                year_to: Some(2026),
                archetype: Some("balanced".to_string()),
                prefer_favorites: false,
            },
        )
        .unwrap();
        assert_eq!(std_deck.total_cards, 60);
        assert_eq!(
            std_deck.energy_count, 14,
            "balanced Standard deck should fill its remaining slots with Basic Energy"
        );
        assert!(
            std_deck
                .entries
                .iter()
                .any(|entry| entry.category == "energy" && entry.count == 14),
            "Basic Energy must be selectable even when its printing predates the Pokémon/Trainer year filter"
        );
        assert_evolution_prerequisites(&std_deck);
        assert!(
            std_deck.entries.iter().all(|e| {
                let name = e.name_en.to_lowercase();
                !name.contains("v-union") && !name.ends_with(" legend")
            }),
            "generator must not emit incomplete V-UNION or LEGEND card packages"
        );
        let std_sum: usize = std_deck.entries.iter().map(|e| e.count).sum();
        assert_eq!(std_sum, 60);
        let mut standard_groups: HashMap<String, usize> = HashMap::new();
        let mut standard_group_names: HashMap<String, String> = HashMap::new();
        for e in std_deck.entries.iter().filter(|e| e.category != "energy") {
            assert!(
                e.count <= 4,
                "Standard copy limit exceeded for {}",
                e.name_en
            );
            let group = deck_copy_group(&e.name_en);
            let name_key = deck_copy_name_key(&e.name_en);
            if let Some(chosen) = standard_group_names.get(&group) {
                assert_eq!(
                    chosen, &name_key,
                    "Standard deck mixed mutually exclusive errata names in {}",
                    group
                );
            } else {
                standard_group_names.insert(group.clone(), name_key);
            }
            *standard_groups.entry(group).or_default() += e.count;
        }
        for (group, count) in standard_groups {
            assert!(
                count <= 4,
                "Standard errata/name group {} has {} copies",
                group,
                count
            );
        }

        // Expanded: Black & White onward, current Expanded ban list, 60 cards.
        let expanded_deck = generate_deck_in_conn(
            &conn,
            DeckGenRequest {
                mode_id: "expanded".to_string(),
                element: Some("Вогонь".to_string()),
                year_from: Some(2011),
                year_to: Some(2026),
                archetype: Some("balanced".to_string()),
                prefer_favorites: false,
            },
        )
        .unwrap();
        assert_eq!(expanded_deck.total_cards, 60);
        assert_evolution_prerequisites(&expanded_deck);
        let mut expanded_groups: HashMap<String, usize> = HashMap::new();
        let mut expanded_group_names: HashMap<String, String> = HashMap::new();
        for entry in expanded_deck
            .entries
            .iter()
            .filter(|entry| entry.category != "energy")
        {
            let group = deck_copy_group(&entry.name_en);
            let name_key = deck_copy_name_key(&entry.name_en);
            if let Some(chosen) = expanded_group_names.get(&group) {
                assert_eq!(
                    chosen, &name_key,
                    "Expanded deck mixed mutually exclusive errata names in {}",
                    group
                );
            } else {
                expanded_group_names.insert(group.clone(), name_key);
            }
            *expanded_groups.entry(group.clone()).or_default() += entry.count;
            assert!(
                expanded_groups[&group] <= 4,
                "Expanded copy group limit exceeded in {}",
                group
            );
        }
        for e in expanded_deck
            .entries
            .iter()
            .filter(|e| e.category != "energy")
        {
            assert_eq!(
                e.count <= 4,
                true,
                "Expanded copy limit exceeded for {}",
                e.name_en
            );
            let (set_name, number) = conn.query_row(
                "SELECT COALESCE(set_name_en, ''), COALESCE(card_number, '') FROM cards WHERE id = ?1",
                [&e.card_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            ).unwrap();
            assert!(
                !expanded_banned_card(&e.name_en, &set_name, &number),
                "Expanded deck included banned print {} {} {}",
                e.name_en,
                set_name,
                number
            );
        }

        // GLC 60 mono-element singleton, 0 Rule Box
        let glc_deck = generate_deck_in_conn(
            &conn,
            DeckGenRequest {
                mode_id: "glc".to_string(),
                element: Some("Вода".to_string()),
                year_from: Some(2011),
                year_to: Some(2026),
                archetype: Some("balanced".to_string()),
                prefer_favorites: false,
            },
        )
        .unwrap();
        assert_eq!(glc_deck.total_cards, 60);
        assert_evolution_prerequisites(&glc_deck);
        let mut glc_groups: HashMap<String, usize> = HashMap::new();
        let mut glc_group_names: HashMap<String, String> = HashMap::new();
        for e in glc_deck.entries.iter().filter(|e| e.category != "energy") {
            assert_eq!(e.count, 1, "GLC must be singleton for {}", e.name_en);
            let group = deck_copy_group(&e.name_en);
            let name_key = deck_copy_name_key(&e.name_en);
            if let Some(chosen) = glc_group_names.get(&group) {
                assert_eq!(
                    chosen, &name_key,
                    "GLC deck mixed mutually exclusive errata names in {}",
                    group
                );
            } else {
                glc_group_names.insert(group.clone(), name_key);
            }
            *glc_groups.entry(group).or_default() += e.count;
            let (set_name, number, release_date, primary, types) = conn.query_row(
                "SELECT COALESCE(set_name_en, ''), COALESCE(card_number, ''), COALESCE(release_date, ''), COALESCE(primary_element, ''), COALESCE(types, '') FROM cards WHERE id = ?1",
                [&e.card_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?, row.get::<_, String>(4)?)),
            ).unwrap();
            assert!(
                !glc_banned_card(&e.name_en, &set_name, &number, &release_date),
                "GLC deck included banned print {} {} {}",
                e.name_en,
                set_name,
                number
            );
            let is_rule_box: i64 = conn
                .query_row(
                    &format!(
                        "SELECT CASE WHEN {} THEN 1 ELSE 0 END FROM cards WHERE id = ?1",
                        RULE_BOX_SQL
                    ),
                    [&e.card_id],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(
                is_rule_box, 0,
                "GLC deck included Rule Box card {}",
                e.name_en
            );
            if e.category == "pokemon" {
                let type_data = format!("{} {}", primary, types).to_lowercase();
                assert!(
                    type_data.contains("вода") || type_data.contains("water"),
                    "GLC Pokémon must match Water type: {} ({})",
                    e.name_en,
                    type_data
                );
            }
        }
        for (group, count) in glc_groups {
            assert!(
                count <= 1,
                "GLC errata/name group {} has {} copies",
                group,
                count
            );
        }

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
        assert_eq!(pre_deck.total_cards, 40);

        // Dragon uses real Basic Energy, NOT Double Colorless Energy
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
        assert_eq!(drg_deck.total_cards, 60);
        for e in drg_deck.entries.iter().filter(|e| e.category == "energy") {
            assert!(
                !e.name_en.to_lowercase().contains("double colorless"),
                "Dragon deck must use real Basic Energy, got {}",
                e.name_en
            );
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
        let me1 = offline_cache::build_tcgdex_image_candidates("me1", "1");
        assert!(
            me1.iter()
                .any(|u| u == "https://assets.tcgdex.net/en/me/me01/001/high.webp")
        );
        let sv85 = offline_cache::build_tcgdex_image_candidates("sv8pt5", "15");
        assert!(
            sv85.iter()
                .any(|u| u == "https://assets.tcgdex.net/en/sv/sv08.5/015/high.webp")
        );
        let rsv = offline_cache::build_tcgdex_image_candidates("rsv10pt5", "4");
        assert!(
            rsv.iter()
                .any(|u| u == "https://assets.tcgdex.net/en/sv/sv10.5w/004/high.webp")
        );

        assert!(offline_cache::is_no_scan_set("me55c"));
        assert!(offline_cache::is_no_scan_set("mcd14"));
        assert!(offline_cache::build_tcgdex_image_candidates("me55c", "1").is_empty());
        let me55 = offline_cache::build_tcgdex_image_candidates("me55", "1");
        assert_eq!(
            me55.first().map(String::as_str),
            Some("https://assets.tcgdex.net/en/me/30th/001/high.webp")
        );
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

        assert_eq!(
            offline_cache::detect_image_mime(b"RIFF\x00\x00\x00\x00WEBP"),
            "image/webp"
        );
        assert_eq!(
            offline_cache::detect_image_mime(&[0xFF, 0xD8, 0xFF, 0xE0]),
            "image/jpeg"
        );
        assert_eq!(
            offline_cache::detect_image_mime(&[0x89, 0x50, 0x4E, 0x47]),
            "image/png"
        );
    }
}

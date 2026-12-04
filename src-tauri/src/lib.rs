mod pricing;
mod offline_cache;
use rusqlite::{params_from_iter, types::Value as SqlValue, Connection, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::Path;

fn get_db_path() -> std::path::PathBuf {
    // 1. Локальний шлях розробника (Ubuntu)
    let dev_path = std::path::PathBuf::from("/home/bromidze/pokemon_pipeline/db/guppylm_cards.db");
    if dev_path.exists() {
        return dev_path;
    }

    // Визначаємо системну папку даних користувача (AppData на Windows / .local/share на Linux)
    let user_data_dir = {
        #[cfg(target_os = "windows")]
        {
            std::env::var("APPDATA")
                .map(std::path::PathBuf::from)
                .unwrap_or_else(|_| std::env::temp_dir())
                .join("com.guppylm.widget")
        }
        #[cfg(not(target_os = "windows"))]
        {
            std::env::var("HOME")
                .map(|h| std::path::PathBuf::from(h).join(".local/share/com.guppylm.widget"))
                .unwrap_or_else(|_| std::env::temp_dir().join("com.guppylm.widget"))
        }
    };

    let user_db = user_data_dir.join("guppylm_cards.db");
    if user_db.exists() {
        return user_db;
    }

    // 2. Шукаємо вбудовану базу в ресурсах інсталятора поруч з виконуваним файлом
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let candidates = [
                exe_dir.join("resources").join("guppylm_cards.db"),
                exe_dir.join("guppylm_cards.db"),
                exe_dir.join("../lib/guppy-widget/resources/guppylm_cards.db"),
                exe_dir.join("../share/guppy-widget/resources/guppylm_cards.db"),
            ];
            for res_db in candidates {
                if res_db.exists() {
                    // Копіюємо в user_data_dir, щоб база була відкрита для запису (Обране ⭐) навіть з Program Files
                    if fs::create_dir_all(&user_data_dir).is_ok() {
                        if fs::copy(&res_db, &user_db).is_ok() {
                            return user_db;
                        }
                    }
                    return res_db;
                }
            }
        }
    }

    dev_path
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
    pub sort_by: Option<String>,   // rarity_asc, rarity_desc, price_asc, price_desc, num_asc, num_desc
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

fn resolve_card_image(card_id: &str, raw_val: Option<&str>) -> Option<String> {
    let base = "/home/bromidze/pokemon_pipeline";
    let mut candidates = Vec::new();

    if let Some(r) = raw_val {
        let clean = r.trim().trim_start_matches("/");
        if !clean.is_empty() && clean != "None" && clean != "null" {
            if clean.starts_with("data:image") || clean.starts_with("http") {
                return Some(clean.to_string());
            }
            candidates.push(clean.to_string());
            candidates.push(format!("{}/{}", base, clean));
            candidates.push(format!("{}/images/{}", base, clean));
            candidates.push(format!("{}/images/raw/{}", base, clean));
            candidates.push(format!("{}/images/clean/{}", base, clean));
        }
    }

    candidates.push(format!("{}/images/raw/{}.png", base, card_id));
    candidates.push(format!("{}/images/clean/{}.png", base, card_id));
    candidates.push(format!("{}/images/translated/batch_v2/{}.png", base, card_id));
    candidates.push(format!("{}/images/{}.png", base, card_id));
    candidates.push(format!("{}/images/raw/{}.jpg", base, card_id));

    for path_str in candidates {
        let p = Path::new(&path_str);
        if p.is_file() {
            if let Ok(bytes) = fs::read(p) {
                let mime = if path_str.ends_with(".jpg") || path_str.ends_with(".jpeg") {
                    "image/jpeg"
                } else if path_str.ends_with(".webp") {
                    "image/webp"
                } else {
                    "image/png"
                };
                return Some(format!("data:{};base64,{}", mime, base64_encode(&bytes)));
            }
        }
    }

    // Кросплатформний CDN-фолбек для Windows/нових інсталяцій без локального архіву PNG:
    // Формат card_id зазвичай "sv3pt5-151" або "base1-4" -> https://images.pokemontcg.io/sv3pt5/151_hires.png
    if let Some((set_code, card_num)) = card_id.rsplit_once('-') {
        if !set_code.is_empty() && !card_num.is_empty() {
            return Some(format!("https://images.pokemontcg.io/{}/{}_hires.png", set_code, card_num));
        }
    }

    None
}

fn query_card_by_sql(conn: &Connection, sql: &str, params: Vec<SqlValue>) -> Result<PokemonCard, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mut rows = stmt.query(params_from_iter(params)).map_err(|e| e.to_string())?;

    if let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let mut all_meta = HashMap::new();
        let mut blob_img: Option<String> = None;
        let column_count = row.as_ref().column_count();

        for i in 0..column_count {
            let col_name = row.as_ref().column_name(i).map_err(|e| e.to_string())?.to_string();
            let val_ref = row.get_ref(i).map_err(|e| e.to_string())?;
            let json_val = match val_ref {
                rusqlite::types::ValueRef::Null => serde_json::Value::Null,
                rusqlite::types::ValueRef::Integer(v) => serde_json::Value::from(v),
                rusqlite::types::ValueRef::Real(v) => serde_json::Value::from(v),
                rusqlite::types::ValueRef::Text(v) => {
                    let s = String::from_utf8_lossy(v).to_string();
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

        let id = all_meta.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let name_en = all_meta.get("name_en").and_then(|v| v.as_str()).map(|s| s.to_string());
        let name_uk = all_meta.get("name_uk").or_else(|| all_meta.get("name_ua")).and_then(|v| v.as_str()).map(|s| s.to_string());
        let attacks_json = all_meta.get("attacks_json").and_then(|v| v.as_str()).map(|s| s.to_string());
        let rules_summary = all_meta.get("rules_summary").and_then(|v| v.as_str()).map(|s| s.to_string());

        let raw_img_val = all_meta.get("image_raw")
            .or_else(|| all_meta.get("image_raw_path"))
            .or_else(|| all_meta.get("image_clean_path"))
            .and_then(|v| v.as_str());

        let image_base64 = blob_img.or_else(|| resolve_card_image(&id, raw_img_val));

        let back_path_val = all_meta.get("image_back_path").and_then(|v| v.as_str());
        let back_image_base64 = resolve_card_image("back", back_path_val)
            .or_else(|| resolve_card_image("bw_era_back", Some("images/backs/bw_era_back.png")))
            .or_else(|| {
                const DEFAULT_BACK_BYTES: &[u8] = include_bytes!("../assets/backs/bw_era_back.png");
                Some(format!("data:image/png;base64,{}", base64_encode(DEFAULT_BACK_BYTES)))
            });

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
            clauses.push("SUBSTR(REPLACE(COALESCE(release_date, ''), '/', '-'), 1, 7) >= ?".to_string());
            params.push(SqlValue::Text(clean.to_string()));
        }
    }

    if let Some(ref dt) = filter.date_to {
        let clean = dt.trim();
        if !clean.is_empty() {
            clauses.push("SUBSTR(REPLACE(COALESCE(release_date, ''), '/', '-'), 1, 7) <= ?".to_string());
            params.push(SqlValue::Text(clean.to_string()));
        }
    }

    let add_in_clause = |col_expr: &str, items: &Vec<String>, clauses: &mut Vec<String>, params: &mut Vec<SqlValue>| {
        if !items.is_empty() {
            let placeholders = vec!["?"; items.len()].join(", ");
            clauses.push(format!("{} IN ({})", col_expr, placeholders));
            for it in items {
                params.push(SqlValue::Text(it.clone()));
            }
        }
    };

    add_in_clause("COALESCE(set_name_ua, set_name_en)", &filter.sets, &mut clauses, &mut params);
    add_in_clause("COALESCE(origin_event_ua, origin_event_en)", &filter.origins, &mut clauses, &mut params);
    add_in_clause("COALESCE(season_era, '')", &filter.eras, &mut clauses, &mut params);
    add_in_clause("COALESCE(card_subtype_ua, card_subtype_en)", &filter.subtypes, &mut clauses, &mut params);
    add_in_clause("COALESCE(primary_element, '')", &filter.elements, &mut clauses, &mut params);
    add_in_clause("COALESCE(rarity_name, '')", &filter.rarities, &mut clauses, &mut params);
    add_in_clause("COALESCE(holo_foil_effect, '')", &filter.foils, &mut clauses, &mut params);
    add_in_clause("COALESCE(artist, '')", &filter.artists, &mut clauses, &mut params);
    add_in_clause("COALESCE(stage, '')", &filter.stages, &mut clauses, &mut params);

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
                v_clauses.push(format!("COALESCE(variants_json, '') LIKE '%\"{}\": true%'", k));
            }
        }
        if !v_clauses.is_empty() {
            clauses.push(format!("({})", v_clauses.join(" OR ")));
        }
    }

    if !filter.legalities.is_empty() {
        let mut l_clauses = Vec::new();
        for l in &filter.legalities {
            let key = match l.as_str() {
                "Standard (Стандарт)" => Some("standard"),
                "Expanded (Розширений)" => Some("expanded"),
                "Unlimited (Без обмежень)" => Some("unlimited"),
                _ => None,
            };
            if let Some(k) = key {
                l_clauses.push(format!(
                    "(LOWER(COALESCE(legalities_json, '')) LIKE '%\"{}\": true%' OR LOWER(COALESCE(legalities_json, '')) LIKE '%\"{}\": \"legal\"%')",
                    k, k
                ));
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

    add_in_clause("COALESCE(regulation_mark, '')", &filter.reg_marks, &mut clauses, &mut params);

    if !filter.game_rules.is_empty() {
        let mut r_clauses = Vec::new();
        let rule_box_cond = "(LOWER(COALESCE(name_en, '')) LIKE '% ex' OR LOWER(COALESCE(name_en, '')) LIKE '%-ex' OR LOWER(COALESCE(name_en, '')) LIKE '%-gx' OR LOWER(COALESCE(name_en, '')) LIKE '% v' OR LOWER(COALESCE(name_en, '')) LIKE '% vmax' OR LOWER(COALESCE(name_en, '')) LIKE '% vstar' OR LOWER(COALESCE(name_en, '')) LIKE '%tag team%' OR LOWER(COALESCE(name_en, '')) LIKE 'radiant %' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%ace spec%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%prism star%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%vmax%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%vstar%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%gx%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%ex%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%mega%')";

        for rule in &filter.game_rules {
            match rule.as_str() {
                "Формат GLC (без Rule Box)" => {
                    r_clauses.push(format!("NOT {}", rule_box_cond));
                }
                "Звичайні (1 приз, без Rule Box)" => {
                    r_clauses.push(format!("(supertype IN ('Покемон', 'Pokémon') AND NOT {})", rule_box_cond));
                }
                "Мульти-призові (2–3 карти призу: ex/V/GX)" => {
                    r_clauses.push("(LOWER(COALESCE(name_en, '')) LIKE '% ex' OR LOWER(COALESCE(name_en, '')) LIKE '%-ex' OR LOWER(COALESCE(name_en, '')) LIKE '%-gx' OR LOWER(COALESCE(name_en, '')) LIKE '% v' OR LOWER(COALESCE(name_en, '')) LIKE '% vmax' OR LOWER(COALESCE(name_en, '')) LIKE '% vstar' OR LOWER(COALESCE(name_en, '')) LIKE '%tag team%' OR LOWER(COALESCE(card_subtype_en, '')) IN ('ex', 'EX', 'GX', 'V', 'VMAX', 'VSTAR', 'MEGA', 'TAG TEAM'))".to_string());
                }
                "Ліміт 1 на колоду (ACE SPEC / Radiant / Prism)" => {
                    r_clauses.push("(LOWER(COALESCE(name_en, '')) LIKE 'radiant %' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%ace spec%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%prism star%' OR LOWER(COALESCE(rules_summary, '')) LIKE '%ace spec%' OR LOWER(COALESCE(rules_summary, '')) LIKE '%radiant%' OR LOWER(COALESCE(rules_summary, '')) LIKE '%prism star%')".to_string());
                }
                "Покемони зі Здібністю (Ability)" => {
                    r_clauses.push("(supertype IN ('Покемон', 'Pokémon') AND (LOWER(COALESCE(rules_summary, '')) LIKE '%здатність:%' OR LOWER(COALESCE(rules_summary, '')) LIKE '%ability:%' OR LOWER(COALESCE(rules_summary, '')) LIKE '%poké-power%' OR LOWER(COALESCE(rules_summary, '')) LIKE '%poké-body%'))".to_string());
                }
                "Безкоштовний відступ (Retreat = 0)" => {
                    r_clauses.push("(supertype IN ('Покемон', 'Pokémon') AND CAST(COALESCE(NULLIF(TRIM(retreat_cost), ''), '-1') AS INTEGER) = 0)".to_string());
                }
                "Тренери: Підтримка (Supporter, 1 за хід)" => {
                    r_clauses.push("(LOWER(COALESCE(card_subtype_en, '')) LIKE '%supporter%' OR LOWER(COALESCE(card_subtype_ua, '')) LIKE '%підтримка%')".to_string());
                }
                "Тренери: Предмети та Інструменти (без ліміту)" => {
                    r_clauses.push("(LOWER(COALESCE(card_subtype_en, '')) LIKE '%item%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%tool%' OR LOWER(COALESCE(card_subtype_ua, '')) LIKE '%предмет%' OR LOWER(COALESCE(card_subtype_ua, '')) LIKE '%інструмент%')".to_string());
                }
                "Тренери: Стадіони (Stadium)" => {
                    r_clauses.push("(LOWER(COALESCE(card_subtype_en, '')) LIKE '%stadium%' OR LOWER(COALESCE(card_subtype_ua, '')) LIKE '%стадіон%')".to_string());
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
        // Від рідкісного (менший %) до звичайного (більший %)
        Some("rarity_asc") => "CAST(COALESCE(rarity_rate_pct, 100.0) AS REAL) ASC, id ASC",
        // Від звичайного до рідкісного
        Some("rarity_desc") => "CAST(COALESCE(rarity_rate_pct, 0.0) AS REAL) DESC, id ASC",
        // Ціна від низької до високої
        Some("price_asc") => "CAST(COALESCE(price_estimate_2026_uah, 0.0) AS REAL) ASC, id ASC",
        // Ціна від високої до низької
        Some("price_desc") => "CAST(COALESCE(price_estimate_2026_uah, 0.0) AS REAL) DESC, id ASC",
        // Номер у сеті від низького до високого
        Some("num_asc") => "CAST(COALESCE(card_number, 0) AS INTEGER) ASC, card_number ASC, id ASC",
        // Номер у сеті від високого до низького
        Some("num_desc") => "CAST(COALESCE(card_number, 0) AS INTEGER) DESC, card_number DESC, id ASC",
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

mod commands {
    use super::*;

    #[tauri::command]
    pub fn get_random_card(exclude_ids: Option<Vec<String>>) -> Result<PokemonCard, String> {
        let conn = Connection::open(get_db_path()).map_err(|e| e.to_string())?;
        ensure_favorite_column(&conn);
        let excl = exclude_ids.unwrap_or_default();
        if !excl.is_empty() {
            let placeholders = vec!["?"; excl.len()].join(", ");
            let sql = format!("SELECT * FROM cards WHERE id NOT IN ({}) ORDER BY RANDOM() LIMIT 1", placeholders);
            let params: Vec<SqlValue> = excl.into_iter().map(SqlValue::Text).collect();
            if let Ok(card) = query_card_by_sql(&conn, &sql, params) {
                return Ok(card);
            }
        }
        query_card_by_sql(&conn, "SELECT * FROM cards ORDER BY RANDOM() LIMIT 1", Vec::new())
    }

    #[tauri::command]
    pub fn get_filtered_card(filter: CardFilter, seq_index: usize, exclude_ids: Option<Vec<String>>) -> Result<PokemonCard, String> {
        let conn = Connection::open(get_db_path()).map_err(|e| e.to_string())?;
        ensure_favorite_column(&conn);

        let (where_sql, mut params) = build_filter_where(&filter);
        let order_sql = build_order_by(&filter.sort_by);

        if order_sql == "RANDOM()" {
            let excl = exclude_ids.unwrap_or_default();
            if !excl.is_empty() {
                let placeholders = vec!["?"; excl.len()].join(", ");
                let sql_excl = format!(
                    "SELECT * FROM cards WHERE ({}) AND id NOT IN ({}) ORDER BY RANDOM() LIMIT 1",
                    where_sql, placeholders
                );
                let mut params_excl = params.clone();
                for eid in excl {
                    params_excl.push(SqlValue::Text(eid));
                }
                if let Ok(card) = query_card_by_sql(&conn, &sql_excl, params_excl) {
                    return Ok(card);
                }
            }
            let sql = format!("SELECT * FROM cards WHERE {} ORDER BY RANDOM() LIMIT 1", where_sql);
            query_card_by_sql(&conn, &sql, params)
        } else {
            let count_sql = format!("SELECT COUNT(*) FROM cards WHERE {}", where_sql);
            let total: usize = conn
                .query_row(&count_sql, params_from_iter(params.clone()), |row| row.get::<_, i64>(0))
                .map_err(|e| e.to_string())? as usize;

            if total == 0 {
                return Err("За заданими фільтрами карток не знайдено".to_string());
            }
            let offset = seq_index % total;
            params.push(SqlValue::Integer(offset as i64));
            let sql = format!("SELECT * FROM cards WHERE {} ORDER BY {} LIMIT 1 OFFSET ?", where_sql, order_sql);
            query_card_by_sql(&conn, &sql, params)
        }
    }

    #[tauri::command]
    pub fn get_card_by_id(card_id: String) -> Result<PokemonCard, String> {
        let conn = Connection::open(get_db_path()).map_err(|e| e.to_string())?;
        ensure_favorite_column(&conn);
        query_card_by_sql(&conn, "SELECT * FROM cards WHERE id = ?1 LIMIT 1", vec![SqlValue::Text(card_id)])
    }

    #[tauri::command]
    pub fn toggle_favorite(card_id: String) -> Result<i64, String> {
        let conn = Connection::open(get_db_path()).map_err(|e| e.to_string())?;
        ensure_favorite_column(&conn);
        conn.execute(
            "UPDATE cards SET is_favorite = CASE WHEN COALESCE(is_favorite, 0) = 1 THEN 0 ELSE 1 END WHERE id = ?1",
            [&card_id],
        )
        .map_err(|e| e.to_string())?;

        let new_val: i64 = conn
            .query_row("SELECT COALESCE(is_favorite, 0) FROM cards WHERE id = ?1", [&card_id], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        Ok(new_val)
    }

    #[tauri::command]
    pub fn get_filter_options() -> Result<FilterOptions, String> {
        let conn = Connection::open(get_db_path()).map_err(|e| e.to_string())?;
        ensure_favorite_column(&conn);

        let sets = distinct_strings(&conn, "SELECT DISTINCT COALESCE(set_name_ua, set_name_en) FROM cards WHERE set_name_ua IS NOT NULL ORDER BY 1 ASC");
        let origins = distinct_strings(&conn, "SELECT DISTINCT COALESCE(origin_event_ua, origin_event_en) FROM cards WHERE origin_event_ua IS NOT NULL ORDER BY 1 ASC");
        let eras = distinct_strings(&conn, "SELECT DISTINCT season_era FROM cards WHERE season_era IS NOT NULL ORDER BY 1 ASC");
        let subtypes = distinct_strings(&conn, "SELECT DISTINCT COALESCE(card_subtype_ua, card_subtype_en) FROM cards WHERE card_subtype_ua IS NOT NULL ORDER BY 1 ASC");
        let elements = distinct_strings(&conn, "SELECT DISTINCT primary_element FROM cards WHERE primary_element IS NOT NULL ORDER BY 1 ASC");
        let rarities = distinct_strings(&conn, "SELECT DISTINCT rarity_name FROM cards WHERE rarity_name IS NOT NULL ORDER BY 1 ASC");
        let foils = distinct_strings(&conn, "SELECT DISTINCT holo_foil_effect FROM cards WHERE holo_foil_effect IS NOT NULL ORDER BY 1 ASC");
        let artists = distinct_strings(&conn, "SELECT DISTINCT artist FROM cards WHERE artist IS NOT NULL ORDER BY 1 ASC");
        let stages = distinct_strings(&conn, "SELECT DISTINCT stage FROM cards WHERE stage IS NOT NULL AND TRIM(stage) != '' ORDER BY 1 ASC");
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
        let reg_marks = distinct_strings(&conn, "SELECT DISTINCT regulation_mark FROM cards WHERE regulation_mark IS NOT NULL AND TRIM(regulation_mark) != '' ORDER BY 1 ASC");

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
            .query_row("SELECT COUNT(*) FROM cards WHERE COALESCE(is_favorite, 0) = 1", [], |row| row.get(0))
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
    }

    #[tauri::command]
    pub fn search_cards(query: String, filter: Option<CardFilter>) -> Result<Vec<SearchItem>, String> {
        let conn = Connection::open(get_db_path()).map_err(|e| e.to_string())?;
        ensure_favorite_column(&conn);

        let clean = query.trim();
        let active_filter = filter.unwrap_or_default();
        let (filter_where, mut params) = build_filter_where(&active_filter);

        let mut text_clause = "1=1".to_string();
        if !clean.is_empty() {
            let q_orig = format!("%{}%", clean);
            let q_lower = format!("%{}%", clean.to_lowercase());
            let mut chars = clean.chars();
            let q_cap = match chars.next() {
                None => q_orig.clone(),
                Some(f) => format!("%{}{}%", f.to_uppercase(), chars.as_str()),
            };

            text_clause = "(id LIKE ? OR id LIKE ? OR name_en LIKE ? OR name_en LIKE ? OR name_en LIKE ? OR name_uk LIKE ? OR name_uk LIKE ? OR name_uk LIKE ? OR card_number LIKE ?)".to_string();
            params.push(SqlValue::Text(q_orig.clone()));
            params.push(SqlValue::Text(q_lower.clone()));
            params.push(SqlValue::Text(q_orig.clone()));
            params.push(SqlValue::Text(q_lower.clone()));
            params.push(SqlValue::Text(q_cap.clone()));
            params.push(SqlValue::Text(q_orig.clone()));
            params.push(SqlValue::Text(q_lower));
            params.push(SqlValue::Text(q_cap));
            params.push(SqlValue::Text(q_orig));
        }

        let order_sql = build_order_by(&active_filter.sort_by);
        let final_order = if order_sql == "RANDOM()" { "id ASC" } else { order_sql };

        let sql = format!(
            "SELECT id, name_en, COALESCE(name_uk, name_ua, name_en) as title_ua, card_number, COALESCE(is_favorite, 0)
             FROM cards
             WHERE ({}) AND ({})
             ORDER BY {}
             LIMIT 60",
            filter_where, text_clause, final_order
        );

        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let card_iter = stmt
            .query_map(params_from_iter(params), |row| {
                let id: String = row.get(0)?;
                let name_en: Option<String> = row.get(1)?;
                let title_ua: Option<String> = row.get(2)?;
                let num: Option<String> = row.get(3)?;
                let is_fav: i64 = row.get(4)?;

                let star = if is_fav == 1 { "⭐ " } else { "" };
                let main_title = title_ua.unwrap_or_else(|| name_en.clone().unwrap_or_default());
                let en_sub = match name_en {
                    Some(ref en) if en != &main_title => format!(" ({})", en),
                    _ => String::new(),
                };
                let num_info = num.filter(|n| n != "None").map(|n| format!(" #{}", n)).unwrap_or_default();

                Ok(SearchItem {
                    id: id.clone(),
                    label: format!("{}{}{}{} [{}]", star, main_title, en_sub, num_info, id),
                })
            })
            .map_err(|e| e.to_string())?;

        let mut results = Vec::new();
        for card in card_iter.flatten() {
            results.push(card);
        }
        Ok(results)
    }


    #[derive(serde::Deserialize)]
    pub struct DeckGenRequest {
        pub mode_id: String,
        pub element: Option<String>,
        pub year_from: Option<i32>,
        pub year_to: Option<i32>,
        pub archetype: Option<String>,
        pub prefer_favorites: bool,
    }

    #[derive(serde::Serialize, Clone)]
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

    #[derive(serde::Serialize)]
    pub struct GeneratedDeckResult {
        pub mode_id: String,
        pub total_cards: usize,
        pub pokemon_count: usize,
        pub trainer_count: usize,
        pub energy_count: usize,
        pub chosen_element: String,
        pub entries: Vec<DeckEntry>,
    }


    #[tauri::command]
    pub fn set_window_always_on_top(window: tauri::Window, pinned: bool) -> Result<bool, String> {
        window.set_always_on_top(pinned).map_err(|e| e.to_string())?;

        #[cfg(target_os = "linux")]
        {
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

        if pinned {
            let _ = window.set_focus();
        }
        Ok(pinned)
    }

    #[tauri::command]
    pub fn generate_deck(req: DeckGenRequest) -> Result<GeneratedDeckResult, String> {
        let conn = Connection::open(get_db_path()).map_err(|e| e.to_string())?;
        let mode = req.mode_id.as_str();
        let target_total: usize = if mode == "prerelease" { 40 } else { 60 };
        let is_glc = mode == "glc";
        let max_copies_default: usize = if is_glc { 1 } else if mode == "prerelease" { 6 } else { 4 };

        let archetype = req.archetype.clone().unwrap_or_else(|| "balanced".to_string());
        let (target_poke, target_trainer, target_energy): (usize, usize, usize) = if mode == "prerelease" {
            (14, 12, 14)
        } else {
            match archetype.as_str() {
                "aggro" => (18, 28, 14),
                "evolution" => (18, 30, 12),
                _ => (15, 31, 14),
            }
        };

        let mut base_clauses: Vec<String> = Vec::new();
        if mode == "standard" || mode == "prerelease" {
            base_clauses.push("(LOWER(COALESCE(legalities_json, '')) LIKE '%\"standard\": true%' OR LOWER(COALESCE(legalities_json, '')) LIKE '%\"standard\": \"legal\"%')".to_string());
        } else if mode == "expanded" || mode == "glc" {
            base_clauses.push("(LOWER(COALESCE(legalities_json, '')) LIKE '%\"expanded\": true%' OR LOWER(COALESCE(legalities_json, '')) LIKE '%\"expanded\": \"legal\"%')".to_string());
        }

        let rule_box_sql = "(LOWER(COALESCE(name_en, '')) LIKE '% ex' OR LOWER(COALESCE(name_en, '')) LIKE '%-ex' OR LOWER(COALESCE(name_en, '')) LIKE '%-gx' OR LOWER(COALESCE(name_en, '')) LIKE '% v' OR LOWER(COALESCE(name_en, '')) LIKE '% vmax' OR LOWER(COALESCE(name_en, '')) LIKE '% vstar' OR LOWER(COALESCE(name_en, '')) LIKE '%tag team%' OR LOWER(COALESCE(name_en, '')) LIKE 'radiant %' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%ace spec%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%prism star%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%vmax%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%vstar%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%gx%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%ex%' OR LOWER(COALESCE(card_subtype_en, '')) LIKE '%mega%')";

        if is_glc || archetype == "no_rulebox" || mode == "prerelease" {
            base_clauses.push(format!("NOT {}", rule_box_sql));
        }

        if let Some(yf) = req.year_from {
            if yf > 1990 {
                base_clauses.push(format!("CAST(SUBSTR(COALESCE(release_date, '2000'), 1, 4) AS INTEGER) >= {}", yf));
            }
        }
        if let Some(yt) = req.year_to {
            if yt > 1990 {
                base_clauses.push(format!("CAST(SUBSTR(COALESCE(release_date, '2026'), 1, 4) AS INTEGER) <= {}", yt));
            }
        }

        let common_where = if base_clauses.is_empty() {
            "1=1".to_string()
        } else {
            base_clauses.join(" AND ")
        };

        let mut chosen_elem = req.element.clone().unwrap_or_default().trim().to_string();
        if chosen_elem.is_empty() || chosen_elem == "auto" {
            let elem_pool = ["Вогонь", "Вода", "Трава", "Електрика", "Психіка", "Бій", "Темрява", "Метал"];
            let idx = (std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .subsec_nanos() as usize)
                % elem_pool.len();
            chosen_elem = elem_pool[idx].to_string();
        }

        let order_prefix = if req.prefer_favorites {
            "COALESCE(is_favorite, 0) DESC, RANDOM()"
        } else {
            "RANDOM()"
        };

        #[derive(Clone)]
        #[allow(dead_code)]
        struct RawCandidate {
            id: String,
            name_uk: String,
            name_en: String,
            supertype: String,
            subtype: String,
            stage: String,
            element: String,
            set_info: String,
        }

        let fetch_candidates = |extra_where: &str, limit: usize| -> Vec<RawCandidate> {
            let sql = format!(
                "SELECT id, COALESCE(name_uk, name_en, ''), COALESCE(name_en, ''), COALESCE(supertype, ''), COALESCE(card_subtype_ua, card_subtype_en, ''), COALESCE(stage, ''), COALESCE(primary_element, ''), COALESCE(set_name_ua, set_name_en, '') || ' #' || COALESCE(card_number, '') FROM cards WHERE ({}) AND ({}) ORDER BY {} LIMIT {}",
                common_where, extra_where, order_prefix, limit
            );
            let mut list = Vec::new();
            if let Ok(mut stmt) = conn.prepare(&sql) {
                if let Ok(rows) = stmt.query_map([], |r| {
                    Ok(RawCandidate {
                        id: r.get(0)?,
                        name_uk: r.get(1)?,
                        name_en: r.get(2)?,
                        supertype: r.get(3)?,
                        subtype: r.get(4)?,
                        stage: r.get(5)?,
                        element: r.get(6)?,
                        set_info: r.get(7)?,
                    })
                }) {
                    for item in rows.flatten() {
                        list.push(item);
                    }
                }
            }
            list
        };

        let mut entries: Vec<DeckEntry> = Vec::new();
        let mut name_counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        let mut ace_spec_used = false;
        let mut radiant_used = false;

        let is_one_per_deck = |c: &RawCandidate| -> (bool, bool) {
            let low_n = c.name_en.to_lowercase();
            let low_s = c.subtype.to_lowercase();
            let is_rad = low_n.starts_with("radiant ");
            let is_ace = low_s.contains("ace spec") || low_s.contains("prism");
            (is_rad, is_ace)
        };

        let mut add_cards_from_pool = |pool: Vec<RawCandidate>, needed: usize, cat: &str, preferred_copies: usize| -> usize {
            let mut added = 0;
            for c in pool {
                if added >= needed {
                    break;
                }
                let norm_name = c.name_en.trim().to_lowercase();
                if norm_name.is_empty() {
                    continue;
                }
                let (is_rad, is_ace) = is_one_per_deck(&c);
                if is_rad && radiant_used {
                    continue;
                }
                if is_ace && ace_spec_used {
                    continue;
                }

                let cur_cnt = *name_counts.get(&norm_name).unwrap_or(&0);
                let max_for_card = if is_rad || is_ace { 1 } else { max_copies_default };
                if cur_cnt >= max_for_card {
                    continue;
                }

                let rem_slot = max_for_card - cur_cnt;
                let rem_need = needed - added;
                let take = preferred_copies.min(rem_slot).min(rem_need).max(1);

                if is_rad {
                    radiant_used = true;
                }
                if is_ace {
                    ace_spec_used = true;
                }
                name_counts.insert(norm_name, cur_cnt + take);

                if let Some(existing) = entries.iter_mut().find(|e| e.card_id == c.id) {
                    existing.count += take;
                } else {
                    entries.push(DeckEntry {
                        card_id: c.id.clone(),
                        count: take,
                        name_uk: c.name_uk.clone(),
                        name_en: c.name_en.clone(),
                        category: cat.to_string(),
                        subtype: if !c.stage.is_empty() { c.stage.clone() } else { c.subtype.clone() },
                        element: c.element.clone(),
                        set_info: c.set_info.clone(),
                    });
                }
                added += take;
            }
            added
        };

        // 1. ДОБИРАЄМО ПОКЕМОНІВ
        let elem_escaped = chosen_elem.replace('\'', "''");
        let basic_where = format!(
            "supertype IN ('Покемон', 'Pokémon') AND primary_element = '{}' AND (stage = 'Базова стадія' OR LOWER(card_subtype_en) LIKE '%basic%')",
            elem_escaped
        );
        let evo_where = format!(
            "supertype IN ('Покемон', 'Pokémon') AND primary_element = '{}' AND stage IN ('Стадія 1', 'Стадія 2', 'VMAX', 'VSTAR', 'Мега-еволюція (MEGA)')",
            elem_escaped
        );
        let any_elem_poke_where = format!(
            "supertype IN ('Покемон', 'Pokémon') AND primary_element = '{}'",
            elem_escaped
        );

        let basic_target = if archetype == "aggro" { (target_poke * 2) / 3 } else { target_poke / 2 };
        let copies_poke = if is_glc { 1 } else { 2 };

        let mut poke_added = add_cards_from_pool(fetch_candidates(&basic_where, 80), basic_target, "pokemon", copies_poke);
        if poke_added < target_poke {
            poke_added += add_cards_from_pool(fetch_candidates(&evo_where, 80), target_poke - poke_added, "pokemon", copies_poke);
        }
        if poke_added < target_poke {
            poke_added += add_cards_from_pool(fetch_candidates(&any_elem_poke_where, 100), target_poke - poke_added, "pokemon", copies_poke);
        }
        // Якщо для вузького діапазону років не вистачило Покемонів однієї стихії (і це не GLC) — добираємо Безбарвних
        if poke_added < target_poke && !is_glc {
            let colorless_where = "supertype IN ('Покемон', 'Pokémon') AND primary_element = 'Безбарвний'";
            poke_added += add_cards_from_pool(fetch_candidates(colorless_where, 60), target_poke - poke_added, "pokemon", copies_poke);
        }

        // 2. ДОБИРАЄМО КАРТИ ТРЕНЕРІВ (Supporter, Item, Tool, Stadium)
        let copies_trainer = if is_glc { 1 } else { 2 };
        let sup_need = target_trainer / 3;
        let item_need = target_trainer - sup_need;

        let sup_where = "supertype IN ('Тренер', 'Trainer') AND (LOWER(card_subtype_en) LIKE '%supporter%' OR LOWER(card_subtype_ua) LIKE '%підтримка%')";
        let item_where = "supertype IN ('Тренер', 'Trainer') AND (LOWER(card_subtype_en) LIKE '%item%' OR LOWER(card_subtype_en) LIKE '%tool%' OR LOWER(card_subtype_en) LIKE '%stadium%' OR LOWER(card_subtype_ua) LIKE '%предмет%' OR LOWER(card_subtype_ua) LIKE '%інструмент%' OR LOWER(card_subtype_ua) LIKE '%стадіон%')";
        let any_trainer_where = "supertype IN ('Тренер', 'Trainer')";

        let mut tr_added = add_cards_from_pool(fetch_candidates(sup_where, 80), sup_need, "trainer", copies_trainer);
        tr_added += add_cards_from_pool(fetch_candidates(item_where, 120), item_need, "trainer", copies_trainer);
        if tr_added < target_trainer {
            tr_added += add_cards_from_pool(fetch_candidates(any_trainer_where, 120), target_trainer - tr_added, "trainer", copies_trainer);
        }
        // Резервний добір базових Тренерів з усієї бази (якщо обрано дуже вузькі роки)
        if tr_added < target_trainer {
            let fallback_sql = format!(
                "SELECT id, COALESCE(name_uk, name_en, ''), COALESCE(name_en, ''), COALESCE(supertype, ''), COALESCE(card_subtype_ua, card_subtype_en, ''), COALESCE(stage, ''), COALESCE(primary_element, ''), COALESCE(set_name_ua, set_name_en, '') || ' #' || COALESCE(card_number, '') FROM cards WHERE supertype IN ('Тренер', 'Trainer') ORDER BY {} LIMIT 100",
                order_prefix
            );
            let mut fb_pool = Vec::new();
            if let Ok(mut stmt) = conn.prepare(&fallback_sql) {
                if let Ok(rows) = stmt.query_map([], |r| {
                    Ok(RawCandidate {
                        id: r.get(0)?,
                        name_uk: r.get(1)?,
                        name_en: r.get(2)?,
                        supertype: r.get(3)?,
                        subtype: r.get(4)?,
                        stage: r.get(5)?,
                        element: r.get(6)?,
                        set_info: r.get(7)?,
                    })
                }) {
                    for item in rows.flatten() {
                        fb_pool.push(item);
                    }
                }
            }
            tr_added += add_cards_from_pool(fb_pool, target_trainer - tr_added, "trainer", copies_trainer);
        }

        // 3. ДОБИРАЄМО КАРТИ ЕНЕРГІЇ (до точної кількості 60 або 40 карток)
        let current_sum = poke_added + tr_added;
        let energy_need = if target_total > current_sum { target_total - current_sum } else { target_energy };

        let elem_en_map = match chosen_elem.as_str() {
            "Вогонь" => "Fire",
            "Вода" => "Water",
            "Трава" => "Grass",
            "Електрика" => "Lightning",
            "Психіка" => "Psychic",
            "Бій" => "Fighting",
            "Темрява" => "Darkness",
            "Метал" => "Metal",
            _ => "Colorless",
        };

        let basic_energy_sql = format!(
            "SELECT id, COALESCE(name_uk, name_en, ''), COALESCE(name_en, ''), COALESCE(supertype, ''), COALESCE(card_subtype_ua, card_subtype_en, ''), COALESCE(stage, ''), COALESCE(primary_element, ''), COALESCE(set_name_ua, set_name_en, '') || ' #' || COALESCE(card_number, '') FROM cards WHERE supertype IN ('Енергія', 'Energy') AND (LOWER(name_en) LIKE '%{} energy%' OR primary_element = '{}') ORDER BY CASE WHEN LOWER(name_en) LIKE 'basic %' THEN 0 ELSE 1 END, RANDOM() LIMIT 5",
            elem_en_map.to_lowercase(),
            elem_escaped
        );

        let mut en_added = 0;
        if let Ok(mut stmt) = conn.prepare(&basic_energy_sql) {
            if let Ok(rows) = stmt.query_map([], |r| {
                Ok(RawCandidate {
                    id: r.get(0)?,
                    name_uk: r.get(1)?,
                    name_en: r.get(2)?,
                    supertype: r.get(3)?,
                    subtype: r.get(4)?,
                    stage: r.get(5)?,
                    element: r.get(6)?,
                    set_info: r.get(7)?,
                })
            }) {
                if let Some(Ok(primary_en)) = rows.into_iter().next() {
                    entries.push(DeckEntry {
                        card_id: primary_en.id,
                        count: energy_need,
                        name_uk: primary_en.name_uk,
                        name_en: primary_en.name_en,
                        category: "energy".to_string(),
                        subtype: "Базова Енергія".to_string(),
                        element: chosen_elem.clone(),
                        set_info: primary_en.set_info,
                    });
                    en_added = energy_need;
                }
            }
        }

        // Якщо не знайшлося профільної енергії (наприклад, для Дракона), ставимо базову Енергію з бази
        if en_added < energy_need {
            let rem_en = energy_need - en_added;
            if let Ok((eid, euk, een, eset)) = conn.query_row(
                "SELECT id, COALESCE(name_uk, name_en, ''), COALESCE(name_en, ''), COALESCE(set_name_ua, set_name_en, '') || ' #' || COALESCE(card_number, '') FROM cards WHERE supertype IN ('Енергія', 'Energy') ORDER BY RANDOM() LIMIT 1",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)),
            ) {
                entries.push(DeckEntry {
                    card_id: eid,
                    count: rem_en,
                    name_uk: euk,
                    name_en: een,
                    category: "energy".to_string(),
                    subtype: "Енергія".to_string(),
                    element: chosen_elem.clone(),
                    set_info: eset,
                });
                en_added += rem_en;
            }
        }

        let total_cards = poke_added + tr_added + en_added;
        Ok(GeneratedDeckResult {
            mode_id: req.mode_id,
            total_cards,
            pokemon_count: poke_added,
            trainer_count: tr_added,
            energy_count: en_added,
            chosen_element: chosen_elem,
            entries,
        })
    }

    #[tauri::command]
    pub fn get_evolution_chain(card_id: String) -> Result<Vec<String>, String> {
        let conn = Connection::open(get_db_path()).map_err(|e| e.to_string())?;
        let row: Option<(String, String, String)> = conn
            .query_row(
                "SELECT COALESCE(name_en, ''), COALESCE(name_uk, name_ua, name_en, ''), COALESCE(evolves_from, '') FROM cards WHERE id = ?1 LIMIT 1",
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

        // 1. Йдемо назад по еволюції (evolves_from)
        let mut back_steps = 0;
        while !prev_en.trim().is_empty() && back_steps < 4 {
            let key = prev_en.trim().to_lowercase();
            if visited.contains(&key) {
                break;
            }
            visited.insert(key);
            let prev_row: Option<(String, String, String)> = conn
                .query_row(
                    "SELECT COALESCE(name_en, ''), COALESCE(name_uk, name_ua, name_en, ''), COALESCE(evolves_from, '') FROM cards WHERE LOWER(name_en) = LOWER(?1) LIMIT 1",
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

        // Поточний покемон
        chain.push((cur_en.clone(), cur_uk));

        // 2. Йдемо вперед по еволюції (хто еволюціонує з поточного)
        let mut next_target = cur_en;
        let mut fwd_steps = 0;
        while fwd_steps < 4 {
            let next_row: Option<(String, String)> = conn
                .query_row(
                    "SELECT COALESCE(name_en, ''), COALESCE(name_uk, name_ua, name_en, '') FROM cards WHERE LOWER(evolves_from) = LOWER(?1) AND supertype IN ('Pokémon', 'Покемон') LIMIT 1",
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
        #[cfg(target_os = "linux")]
        {
            let candidates = ["xdg-open", "gio", "sensible-browser", "google-chrome", "chromium", "firefox"];
            let mut opened = false;
            for bin in candidates {
                let mut cmd = std::process::Command::new(bin);
                if bin == "gio" {
                    cmd.args(["open", &url]);
                } else {
                    cmd.arg(&url);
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
            std::process::Command::new("cmd")
                .args(["/C", "start", "", &url])
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open")
                .arg(&url)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    pricing::spawn_background_price_sync(get_db_path());
    tauri::Builder::default()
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
            commands::get_offline_cache_stats,
            commands::start_offline_download,
            commands::stop_offline_download,
            commands::clear_offline_cache,
            commands::get_cached_card_image
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

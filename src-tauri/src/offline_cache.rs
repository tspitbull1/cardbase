use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

pub static DOWNLOAD_ACTIVE: AtomicBool = AtomicBool::new(false);
pub static CACHE_EPOCH: AtomicU64 = AtomicU64::new(0);
pub static LAST_STATUS: Mutex<String> = Mutex::new(String::new());
static CACHE_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn init_cache_dir(dir: PathBuf) {
    let _ = fs::create_dir_all(&dir);
    let _ = CACHE_DIR.set(dir);
}

pub fn get_cache_dir() -> PathBuf {
    if let Some(dir) = CACHE_DIR.get() {
        let _ = fs::create_dir_all(dir);
        return dir.clone();
    }
    let base = dirs_next_fallback();
    let dir = base.join("cards_cache");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn dirs_next_fallback() -> PathBuf {
    #[cfg(target_os = "windows")]
    if let Ok(appdata) = std::env::var("APPDATA") {
        return PathBuf::from(appdata).join("com.guppylm.widget");
    }
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home).join(".local/share/com.guppylm.widget");
    }
    std::env::temp_dir().join("com.guppylm.widget")
}

/// Resolves `(set_code, card_number)` safely, preferring `id.rsplit_once('-')`
/// and stripping any trailing `/total` suffix from `card_number`.
pub fn extract_set_and_num(id: &str, set_id: &str, card_num: &str) -> Option<(String, String)> {
    if let Some((a, b)) = id.trim().rsplit_once('-') {
        let s = a.trim();
        let n = b.split('/').next().unwrap_or("").trim();
        if !s.is_empty() && !n.is_empty() {
            return Some((s.to_string(), n.to_string()));
        }
    }
    let s = set_id.trim();
    let n = card_num.split('/').next().unwrap_or("").trim();
    if !s.is_empty() && !n.is_empty() {
        return Some((s.to_string(), n.to_string()));
    }
    None
}

#[derive(Serialize, Clone)]
pub struct OfflineCacheStats {
    pub total_cards: usize,
    pub cached_count: usize,
    pub used_bytes: u64,
    pub est_std_bytes: u64,
    pub est_hd_bytes: u64,
    pub is_downloading: bool,
    pub cache_path: String,
    pub status_msg: String,
}

pub fn compute_stats(db_path: &Path) -> OfflineCacheStats {
    let dir = get_cache_dir();
    let mut cached_count = 0usize;
    let mut used_bytes = 0u64;
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata()
                && meta.is_file()
            {
                cached_count += 1;
                used_bytes += meta.len();
            }
        }
    }
    let total_cards = rusqlite::Connection::open(db_path)
        .and_then(|c| {
            let _ = c.busy_timeout(Duration::from_secs(5));
            c.query_row("SELECT COUNT(*) FROM cards", [], |r| r.get::<_, usize>(0))
        })
        .unwrap_or(20635);

    OfflineCacheStats {
        total_cards,
        cached_count,
        used_bytes,
        est_std_bytes: (total_cards as u64) * 185 * 1024,
        est_hd_bytes: (total_cards as u64) * 425 * 1024,
        is_downloading: DOWNLOAD_ACTIVE.load(Ordering::SeqCst),
        cache_path: dir.to_string_lossy().to_string(),
        status_msg: LAST_STATUS.lock().map(|s| s.clone()).unwrap_or_default(),
    }
}

pub fn is_no_scan_set(set_code: &str) -> bool {
    matches!(
        set_code.trim().to_lowercase().as_str(),
        "me55c" | "mcd14" | "mcd15" | "mcd17" | "mcd18"
    )
}

pub fn direct_tcgdex_set(set_code: &str) -> Option<(&'static str, &'static str)> {
    match set_code.trim().to_lowercase().as_str() {
        "me1" => Some(("me", "me01")),
        "me2" => Some(("me", "me02")),
        "me2pt5" => Some(("me", "me02.5")),
        "me3" => Some(("me", "me03")),
        "me4" => Some(("me", "me04")),
        "me5" => Some(("me", "me05")),
        "me6" => Some(("me", "me06")),
        "me55" => Some(("me", "30th")),
        _ => None,
    }
}

fn explicit_tcgdex_fallback_set(raw_set: &str) -> Option<(&'static str, &'static str)> {
    match raw_set {
        "swsh9tg" => Some(("swsh", "swsh9")),
        "swsh10tg" => Some(("swsh", "swsh10")),
        "swsh11tg" => Some(("swsh", "swsh11")),
        "swsh12tg" => Some(("swsh", "swsh12")),
        "swsh12pt5gg" => Some(("swsh", "swsh12.5")),
        "swsh45sv" => Some(("swsh", "swsh4.5")),
        "sm35" => Some(("sm", "sm3.5")),
        "sm75" => Some(("sm", "sm7.5")),
        "sm115" => Some(("sm", "sm11.5")),
        "sma" => Some(("sm", "sma")),
        "cel25" | "cel25c" => Some(("swsh", "cel25")),
        "pgo" => Some(("swsh", "pgo")),
        "det1" => Some(("sm", "det1")),
        "g1" => Some(("xy", "g1")),
        "dc1" => Some(("xy", "dc1")),
        "dv1" => Some(("bw", "dv1")),
        "col1" => Some(("col", "col1")),
        "pop1" => Some(("pop", "pop1")),
        "pop2" => Some(("pop", "pop2")),
        "pop3" => Some(("pop", "pop3")),
        "pop4" => Some(("pop", "pop4")),
        "pop5" => Some(("pop", "pop5")),
        "pop6" => Some(("pop", "pop6")),
        "pop7" => Some(("pop", "pop7")),
        "pop8" => Some(("pop", "pop8")),
        "pop9" => Some(("pop", "pop9")),
        "np" => Some(("pop", "np")),
        "si1" => Some(("neo", "si1")),
        "ru1" => Some(("pl", "ru1")),
        _ => None,
    }
}

pub fn build_tcgdex_image_candidates(set_code: &str, card_num: &str) -> Vec<String> {
    let raw_set = set_code.trim().to_lowercase();
    let raw_num = card_num.split('/').next().unwrap_or("").trim();
    if raw_set.is_empty() || raw_num.is_empty() || is_no_scan_set(&raw_set) {
        return Vec::new();
    }

    let mut set_pairs: Vec<(&'static str, String)> = Vec::new();
    if let Some((serie, t_set)) = direct_tcgdex_set(&raw_set) {
        set_pairs.push((serie, t_set.to_string()));
    } else if let Some((serie, t_set)) = explicit_tcgdex_fallback_set(&raw_set) {
        set_pairs.push((serie, t_set.to_string()));
    } else if raw_set == "rsv10pt5" {
        set_pairs.push(("sv", "sv10.5w".to_string()));
        set_pairs.push(("sv", "sv10.5b".to_string()));
    } else if raw_set == "zsv10pt5" {
        set_pairs.push(("sv", "sv10.5b".to_string()));
        set_pairs.push(("sv", "sv10.5w".to_string()));
    } else if let Some(rest) = raw_set.strip_prefix("me") {
        let normalized = rest.replace("pt", ".");
        let first_part = normalized.split('.').next().unwrap_or("");
        if first_part.len() == 1 && first_part.chars().all(|c| c.is_ascii_digit()) {
            set_pairs.push(("me", format!("me0{}", normalized)));
        }
        set_pairs.push(("me", format!("me{}", normalized)));
    } else if let Some(rest) = raw_set.strip_prefix("sv") {
        let normalized = rest.replace("pt", ".");
        let first_part = normalized.split('.').next().unwrap_or("");
        if first_part.len() == 1 && first_part.chars().all(|c| c.is_ascii_digit()) {
            set_pairs.push(("sv", format!("sv0{}", normalized)));
        }
        set_pairs.push(("sv", format!("sv{}", normalized)));
    } else {
        let prefixes: &[(&str, &str)] = &[
            ("swsh", "swsh"),
            ("hgss", "hgss"),
            ("ecard", "ecard"),
            ("base", "base"),
            ("gym", "gym"),
            ("neo", "neo"),
            ("sm", "sm"),
            ("xy", "xy"),
            ("bw", "bw"),
            ("pl", "pl"),
            ("dp", "dp"),
            ("ex", "ex"),
        ];
        let normalized = raw_set.replace("pt", ".");
        for (pref, serie) in prefixes {
            if raw_set.starts_with(pref) {
                set_pairs.push((serie, normalized.clone()));
                break;
            }
        }
    }

    let mut num_variants: Vec<String> = Vec::new();
    if raw_num.chars().all(|c| c.is_ascii_digit()) && raw_num.len() < 3 {
        num_variants.push(format!("{:0>3}", raw_num));
    }
    num_variants.push(raw_num.to_string());

    let mut urls = Vec::new();
    for (serie, t_set) in &set_pairs {
        for num in &num_variants {
            let u = format!(
                "https://assets.tcgdex.net/en/{}/{}/{}/high.webp",
                serie, t_set, num
            );
            if !urls.contains(&u) {
                urls.push(u);
            }
        }
    }
    urls
}

pub fn detect_image_mime(bytes: &[u8]) -> &'static str {
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        "image/jpeg"
    } else {
        "image/png"
    }
}

pub fn read_cached_image_data_url(card_id: &str) -> Option<String> {
    let safe_id: String = card_id
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if safe_id.is_empty() {
        return None;
    }
    let dir = get_cache_dir();
    let bytes = fs::read(dir.join(format!("{}_hd.png", safe_id)))
        .or_else(|_| fs::read(dir.join(format!("{}.png", safe_id))))
        .or_else(|_| fs::read(dir.join(format!("{}.webp", safe_id))))
        .ok()?;
    if bytes.is_empty() {
        return None;
    }
    let mime = detect_image_mime(&bytes);
    Some(format!("data:{};base64,{}", mime, STANDARD.encode(&bytes)))
}

pub fn start_bulk_download(db_path: PathBuf, hd: bool) -> Result<(), String> {
    if DOWNLOAD_ACTIVE.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let epoch = CACHE_EPOCH.load(Ordering::SeqCst);
    if let Ok(mut s) = LAST_STATUS.lock() {
        *s = "Підготовка списку карток (4 потоки)...".to_string();
    }

    tauri::async_runtime::spawn(async move {
        let client = match reqwest::Client::builder()
            .user_agent("GuppyCardWidget/0.1")
            .pool_max_idle_per_host(8)
            .timeout(Duration::from_secs(20))
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                if CACHE_EPOCH.load(Ordering::SeqCst) == epoch
                    && let Ok(mut s) = LAST_STATUS.lock()
                {
                    *s = format!("Помилка HTTP: {}", e);
                }
                DOWNLOAD_ACTIVE.store(false, Ordering::SeqCst);
                return;
            }
        };

        let cards: Vec<(String, String, String)> = match rusqlite::Connection::open(&db_path) {
            Ok(conn) => {
                let _ = conn.busy_timeout(Duration::from_secs(5));
                let mut stmt = match conn
                    .prepare("SELECT id, COALESCE(set_id,''), COALESCE(card_number,'') FROM cards")
                {
                    Ok(st) => st,
                    Err(e) => {
                        if CACHE_EPOCH.load(Ordering::SeqCst) == epoch
                            && let Ok(mut s) = LAST_STATUS.lock()
                        {
                            *s = format!("Помилка БД: {}", e);
                        }
                        DOWNLOAD_ACTIVE.store(false, Ordering::SeqCst);
                        return;
                    }
                };
                let rows = stmt.query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                });
                match rows {
                    Ok(r) => r.flatten().collect(),
                    Err(_) => Vec::new(),
                }
            }
            Err(e) => {
                if CACHE_EPOCH.load(Ordering::SeqCst) == epoch
                    && let Ok(mut s) = LAST_STATUS.lock()
                {
                    *s = format!("Не відкрито БД: {}", e);
                }
                DOWNLOAD_ACTIVE.store(false, Ordering::SeqCst);
                return;
            }
        };

        let dir = Arc::new(get_cache_dir());
        let suffix = if hd { "_hires.png" } else { ".png" };
        let semaphore = Arc::new(tokio::sync::Semaphore::new(4));

        for (id, set_id, card_num) in cards {
            if !DOWNLOAD_ACTIVE.load(Ordering::SeqCst) || CACHE_EPOCH.load(Ordering::SeqCst) != epoch
            {
                break;
            }

            let safe_id: String = id
                .chars()
                .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_')
                .collect();
            if safe_id.is_empty() {
                continue;
            }
            let hd_path = dir.join(format!("{}_hd.png", safe_id));
            let sd_path = dir.join(format!("{}.png", safe_id));
            let out_path = if hd { hd_path.clone() } else { sd_path.clone() };
            if hd {
                if hd_path.exists() {
                    continue;
                }
            } else if hd_path.exists() || sd_path.exists() {
                continue;
            }

            let Some((s_part, n_part)) = extract_set_and_num(&id, &set_id, &card_num) else {
                continue;
            };
            if is_no_scan_set(&s_part) {
                continue;
            }

            let permit = match Arc::clone(&semaphore).acquire_owned().await {
                Ok(p) => p,
                Err(_) => break,
            };

            if !DOWNLOAD_ACTIVE.load(Ordering::SeqCst) || CACHE_EPOCH.load(Ordering::SeqCst) != epoch
            {
                drop(permit);
                break;
            }

            let client_cl = client.clone();
            let id_cl = id.clone();

            tauri::async_runtime::spawn(async move {
                let _permit = permit;
                if !DOWNLOAD_ACTIVE.load(Ordering::SeqCst)
                    || CACHE_EPOCH.load(Ordering::SeqCst) != epoch
                {
                    return;
                }

                let mut candidates = Vec::new();
                if direct_tcgdex_set(&s_part).is_some() {
                    candidates.extend(build_tcgdex_image_candidates(&s_part, &n_part));
                } else {
                    candidates.push(format!(
                        "https://images.pokemontcg.io/{}/{}{}",
                        s_part, n_part, suffix
                    ));
                    if hd {
                        candidates.push(format!(
                            "https://images.pokemontcg.io/{}/{}.png",
                            s_part, n_part
                        ));
                    }
                    candidates.extend(build_tcgdex_image_candidates(&s_part, &n_part));
                }

                if DOWNLOAD_ACTIVE.load(Ordering::SeqCst)
                    && CACHE_EPOCH.load(Ordering::SeqCst) == epoch
                    && let Ok(mut s) = LAST_STATUS.lock()
                {
                    *s = format!("Завантаження (4x): {}", id_cl);
                }

                for url in candidates {
                    if !DOWNLOAD_ACTIVE.load(Ordering::SeqCst)
                        || CACHE_EPOCH.load(Ordering::SeqCst) != epoch
                    {
                        break;
                    }
                    if let Ok(resp) = client_cl.get(&url).send().await
                        && resp.status().is_success()
                        && let Ok(bytes) = resp.bytes().await
                        && bytes.len() > 512
                    {
                        if DOWNLOAD_ACTIVE.load(Ordering::SeqCst)
                            && CACHE_EPOCH.load(Ordering::SeqCst) == epoch
                            && fs::write(&out_path, &bytes).is_ok()
                        {
                            if CACHE_EPOCH.load(Ordering::SeqCst) != epoch {
                                let _ = fs::remove_file(&out_path);
                            } else if hd {
                                let _ = fs::remove_file(&sd_path);
                            }
                        }
                        break;
                    }
                }
            });
        }

        let _ = semaphore.acquire_many(4).await;

        let was_stopped = !DOWNLOAD_ACTIVE.swap(false, Ordering::SeqCst);
        if CACHE_EPOCH.load(Ordering::SeqCst) == epoch
            && let Ok(mut s) = LAST_STATUS.lock()
        {
            *s = if was_stopped {
                "Зупинено користувачем".to_string()
            } else {
                "Завершено!".to_string()
            };
        }
    });
    Ok(())
}

pub fn clear_cache() -> Result<(), String> {
    CACHE_EPOCH.fetch_add(1, Ordering::SeqCst);
    DOWNLOAD_ACTIVE.store(false, Ordering::SeqCst);
    let dir = get_cache_dir();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let _ = fs::remove_file(entry.path());
        }
    }
    if let Ok(mut s) = LAST_STATUS.lock() {
        *s = "Кеш очищено".to_string();
    }
    Ok(())
}

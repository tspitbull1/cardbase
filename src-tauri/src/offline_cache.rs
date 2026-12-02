use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

pub static DOWNLOAD_ACTIVE: AtomicBool = AtomicBool::new(false);

pub fn get_cache_dir() -> PathBuf {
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

#[derive(Serialize, Clone)]
pub struct OfflineCacheStats {
    pub total_cards: usize,
    pub cached_count: usize,
    pub used_bytes: u64,
    pub est_std_bytes: u64,
    pub est_hd_bytes: u64,
    pub is_downloading: bool,
    pub cache_path: String,
}

pub fn compute_stats(db_path: &PathBuf) -> OfflineCacheStats {
    let dir = get_cache_dir();
    let mut cached_count = 0usize;
    let mut used_bytes = 0u64;
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    cached_count += 1;
                    used_bytes += meta.len();
                }
            }
        }
    }
    let total_cards = rusqlite::Connection::open(db_path)
        .and_then(|c| c.query_row("SELECT COUNT(*) FROM cards", [], |r| r.get::<_, usize>(0)))
        .unwrap_or(20635);

    OfflineCacheStats {
        total_cards,
        cached_count,
        used_bytes,
        est_std_bytes: (total_cards as u64) * 185 * 1024, // ~185 КБ на картку (~3.8 ГБ)
        est_hd_bytes: (total_cards as u64) * 425 * 1024,  // ~425 КБ на HD картку (~8.6 ГБ)
        is_downloading: DOWNLOAD_ACTIVE.load(Ordering::SeqCst),
        cache_path: dir.to_string_lossy().to_string(),
    }
}

pub fn read_cached_image_data_url(card_id: &str) -> Option<String> {
    let safe_id: String = card_id.chars().filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_').collect();
    if safe_id.is_empty() { return None; }
    let path = get_cache_dir().join(format!("{}.png", safe_id));
    let bytes = fs::read(&path).ok()?;
    if bytes.is_empty() { return None; }
    Some(format!("data:image/png;base64,{}", STANDARD.encode(&bytes)))
}

pub fn start_bulk_download(db_path: PathBuf, hd: bool) -> Result<(), String> {
    if DOWNLOAD_ACTIVE.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    std::thread::spawn(move || {
        let client = match reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .build()
        {
            Ok(c) => c,
            Err(_) => {
                DOWNLOAD_ACTIVE.store(false, Ordering::SeqCst);
                return;
            }
        };

        let cards: Vec<(String, String)> = rusqlite::Connection::open(&db_path)
            .and_then(|conn| {
                let mut stmt = conn.prepare("SELECT id, raw_json FROM cards")?;
                let rows = stmt.query_map([], |row| {
                    let id: String = row.get(0)?;
                    let raw: String = row.get(1)?;
                    Ok((id, raw))
                })?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();

        let dir = get_cache_dir();
        for (id, raw) in cards {
            if !DOWNLOAD_ACTIVE.load(Ordering::SeqCst) {
                break;
            }
            let safe_id: String = id.chars().filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_').collect();
            if safe_id.is_empty() { continue; }
            let out_path = dir.join(format!("{}.png", safe_id));
            if out_path.exists() { continue; }

            let url = extract_image_url(&id, &raw, hd);
            if let Ok(resp) = client.get(&url).send() {
                if resp.status().is_success() {
                    if let Ok(bytes) = resp.bytes() {
                        if bytes.len() > 512 {
                            let _ = fs::write(&out_path, &bytes);
                        }
                    }
                }
            }
        }
        DOWNLOAD_ACTIVE.store(false, Ordering::SeqCst);
    });
    Ok(())
}

fn extract_image_url(id: &str, raw_json: &str, hd: bool) -> String {
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(raw_json) {
        if let Some(u) = val.get("image_url").and_then(|v| v.as_str()) {
            if u.starts_with("http") {
                return if hd && !u.contains("_hires") && u.ends_with(".png") {
                    u.replacen(".png", "_hires.png", 1)
                } else {
                    u.to_string()
                };
            }
        }
    }
    if let Some((set_id, num)) = id.split_once('-') {
        let suffix = if hd { "_hires.png" } else { ".png" };
        return format!("https://images.pokemontcg.io/{}/{}{}", set_id, num, suffix);
    }
    String::new()
}

pub fn clear_cache() -> Result<(), String> {
    DOWNLOAD_ACTIVE.store(false, Ordering::SeqCst);
    let dir = get_cache_dir();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let _ = fs::remove_file(entry.path());
        }
    }
    Ok(())
}

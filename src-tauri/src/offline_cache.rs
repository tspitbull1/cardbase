use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub static DOWNLOAD_ACTIVE: AtomicBool = AtomicBool::new(false);
pub static LAST_STATUS: Mutex<String> = Mutex::new(String::new());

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

pub fn read_cached_image_data_url(card_id: &str) -> Option<String> {
    let safe_id: String = card_id
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if safe_id.is_empty() {
        return None;
    }
    let path = get_cache_dir().join(format!("{}.png", safe_id));
    let bytes = fs::read(&path).ok()?;
    if bytes.is_empty() {
        return None;
    }
    Some(format!("data:image/png;base64,{}", STANDARD.encode(&bytes)))
}

pub fn start_bulk_download(db_path: PathBuf, hd: bool) -> Result<(), String> {
    if DOWNLOAD_ACTIVE.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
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
                if let Ok(mut s) = LAST_STATUS.lock() {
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
                        if let Ok(mut s) = LAST_STATUS.lock() {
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
                if let Ok(mut s) = LAST_STATUS.lock() {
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
            if !DOWNLOAD_ACTIVE.load(Ordering::SeqCst) {
                break;
            }

            let safe_id: String = id
                .chars()
                .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_')
                .collect();
            if safe_id.is_empty() {
                continue;
            }
            let out_path = dir.join(format!("{}.png", safe_id));
            if out_path.exists() {
                continue;
            }

            let Some((s_part, n_part)) = extract_set_and_num(&id, &set_id, &card_num) else {
                continue;
            };

            let permit = match Arc::clone(&semaphore).acquire_owned().await {
                Ok(p) => p,
                Err(_) => break,
            };

            if !DOWNLOAD_ACTIVE.load(Ordering::SeqCst) {
                drop(permit);
                break;
            }

            let client_cl = client.clone();
            let id_cl = id.clone();

            tauri::async_runtime::spawn(async move {
                let _permit = permit;
                if !DOWNLOAD_ACTIVE.load(Ordering::SeqCst) {
                    return;
                }

                let url = format!("https://images.pokemontcg.io/{}/{}{}", s_part, n_part, suffix);
                if let Ok(mut s) = LAST_STATUS.lock() {
                    *s = format!("Завантаження (4x): {}", id_cl);
                }

                match client_cl.get(&url).send().await {
                    Ok(resp) if resp.status().is_success() => {
                        if let Ok(bytes) = resp.bytes().await {
                            if bytes.len() > 512 {
                                let _ = fs::write(&out_path, &bytes);
                            }
                        }
                    }
                    Ok(resp) if hd && resp.status().as_u16() == 404 => {
                        let fallback_url =
                            format!("https://images.pokemontcg.io/{}/{}.png", s_part, n_part);
                        if let Ok(r2) = client_cl.get(&fallback_url).send().await {
                            if r2.status().is_success() {
                                if let Ok(bytes) = r2.bytes().await {
                                    if bytes.len() > 512 {
                                        let _ = fs::write(&out_path, &bytes);
                                    }
                                }
                            }
                        }
                    }
                    _ => {}
                }
            });
        }

        let _ = semaphore.acquire_many(4).await;

        let was_stopped = !DOWNLOAD_ACTIVE.swap(false, Ordering::SeqCst);
        if let Ok(mut s) = LAST_STATUS.lock() {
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

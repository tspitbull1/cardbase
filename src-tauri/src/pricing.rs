use rusqlite::{params, Connection};
use serde::Deserialize;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const SYNC_INTERVAL_SECS: u64 = 86_400; // 24 години

#[derive(Deserialize)]
struct NbuRate {
    cc: String,
    rate: f64,
}

fn current_unix_ts() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// Запускає фоновий потік синхронізації офіційного курсу НБУ (раз на 24 години)
pub fn spawn_background_price_sync(db_path: PathBuf) {
    std::thread::spawn(move || {
        // Невелика пауза після старту вікна, щоб UI завантажився без жодної затримки
        std::thread::sleep(Duration::from_secs(3));
        if let Err(err) = run_sync_cycle(&db_path) {
            eprintln!(
                "[pricing] Фонове оновлення пропущено або відкладено: {}",
                err
            );
        }
    });
}

fn ensure_pricing_meta(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_pricing_meta (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            last_sync_ts INTEGER NOT NULL DEFAULT 0,
            usd_uah REAL NOT NULL DEFAULT 41.5,
            eur_uah REAL NOT NULL DEFAULT 45.0,
            last_set_cursor INTEGER NOT NULL DEFAULT 0
        );
        INSERT OR IGNORE INTO app_pricing_meta (id, last_sync_ts, usd_uah, eur_uah, last_set_cursor)
        VALUES (1, 0, 41.5, 45.0, 0);",
    )
    .map_err(|e| e.to_string())
}

fn run_sync_cycle(db_path: &PathBuf) -> Result<(), String> {
    // Read metadata under a shared lifecycle lock, then close the connection before network I/O.
    let last_sync: u64 = {
        let _lifecycle = crate::db_read_guard()?;
        let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
        conn.busy_timeout(Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        ensure_pricing_meta(&conn)?;
        conn.query_row(
            "SELECT last_sync_ts FROM app_pricing_meta WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?
    };

    let now = current_unix_ts();
    if now.saturating_sub(last_sync) < SYNC_INTERVAL_SECS {
        return Ok(());
    }

    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(6))
        .user_agent("GuppyCardWidget/0.1.0")
        .build()
        .map_err(|e| e.to_string())?;
    let Some((usd_uah, eur_uah)) = fetch_nbu_rates(&client) else {
        return Err("Немає підключення до НБУ".into());
    };

    // Re-open after the network call: if the DB was replaced meanwhile, update the new file.
    // Keep the shared lifecycle lock through the short write transaction so replacement waits.
    let _lifecycle = crate::db_read_guard()?;
    let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(|e| e.to_string())?;
    ensure_pricing_meta(&conn)?;
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| e.to_string())?;

    let update_res = (|| -> Result<(), rusqlite::Error> {
        conn.execute(
            "UPDATE cards
             SET price_estimate_2026_uah = ROUND(price_estimate_2026_usd * ?1, 2)
             WHERE price_estimate_2026_usd IS NOT NULL AND price_estimate_2026_usd > 0",
            params![usd_uah],
        )?;
        conn.execute(
            "UPDATE app_pricing_meta
             SET last_sync_ts = ?1, usd_uah = ?2, eur_uah = ?3
             WHERE id = 1",
            params![now, usd_uah, eur_uah],
        )?;
        Ok(())
    })();

    match update_res {
        Ok(()) => conn.execute_batch("COMMIT;").map_err(|e| e.to_string())?,
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            return Err(e.to_string());
        }
    }

    println!(
        "[pricing] Синхронізовано курс НБУ (1 USD = {:.2} UAH, 1 EUR = {:.2} UAH).",
        usd_uah, eur_uah
    );
    Ok(())
}

fn fetch_nbu_rates(client: &reqwest::blocking::Client) -> Option<(f64, f64)> {
    let resp = client
        .get("https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json")
        .send()
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body = resp.text().ok()?;
    let rates: Vec<NbuRate> = serde_json::from_str(&body).ok()?;

    let mut usd = None;
    let mut eur = None;
    for r in rates {
        match r.cc.as_str() {
            "USD" if r.rate > 0.0 => usd = Some(r.rate),
            "EUR" if r.rate > 0.0 => eur = Some(r.rate),
            _ => {}
        }
    }
    let usd_rate = usd?;
    Some((usd_rate, eur.unwrap_or(usd_rate * 1.08)))
}

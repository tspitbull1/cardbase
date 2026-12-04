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

#[derive(Deserialize)]
struct TcgDexSetResponse {
    cards: Option<Vec<TcgDexCardBrief>>,
}

#[derive(Deserialize)]
struct TcgDexCardBrief {
    id: String,
    pricing: Option<TcgDexPricing>,
}

#[derive(Deserialize)]
struct TcgDexPricing {
    tcgplayer: Option<TcgPlayerPricing>,
    cardmarket: Option<CardmarketPricing>,
}

#[derive(Deserialize)]
struct TcgPlayerPricing {
    normal: Option<TcgPricePoint>,
    holofoil: Option<TcgPricePoint>,
    #[serde(rename = "reverse-holofoil")]
    reverse_holofoil: Option<TcgPricePoint>,
}

#[derive(Deserialize)]
struct TcgPricePoint {
    #[serde(rename = "marketPrice")]
    market_price: Option<f64>,
    #[serde(rename = "midPrice")]
    mid_price: Option<f64>,
}

#[derive(Deserialize)]
struct CardmarketPricing {
    avg: Option<f64>,
    trend: Option<f64>,
}

fn current_unix_ts() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// Запускає фоновий потік буферного оновлення курсу НБУ та ринкових цін (раз на 24 години)
pub fn spawn_background_price_sync(db_path: PathBuf) {
    std::thread::spawn(move || {
        // Невелика пауза після старту вікна, щоб UI завантажився без жодної затримки
        std::thread::sleep(Duration::from_secs(3));
        if let Err(err) = run_sync_cycle(&db_path) {
            eprintln!("[pricing] Фонове оновлення пропущено або відкладено: {}", err);
        }
    });
}

fn run_sync_cycle(db_path: &PathBuf) -> Result<(), String> {
    let mut conn = Connection::open(db_path).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(|e| e.to_string())?;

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
    .map_err(|e| e.to_string())?;

    let now = current_unix_ts();
    let (last_sync, prev_usd, prev_eur, set_cursor): (u64, f64, f64, usize) = conn
        .query_row(
            "SELECT last_sync_ts, usd_uah, eur_uah, last_set_cursor FROM app_pricing_meta WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .map_err(|e| e.to_string())?;

    // Буферний інтервал: якщо не минуло 24 години — виходимо без мережевих запитів
    if now.saturating_sub(last_sync) < SYNC_INTERVAL_SECS {
        return Ok(());
    }

    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(6))
        .user_agent("GuppyCardWidget/0.1.0")
        .build()
        .map_err(|e| e.to_string())?;

    // 1. Отримуємо актуальний офіційний курс НБУ (USD та EUR -> UAH)
    let (usd_uah, eur_uah) = fetch_nbu_rates(&client).unwrap_or((prev_usd, prev_eur));

    // Якщо мережі немає і навіть курс НБУ не відповів — не оновлюємо мітку часу, спробуємо при наступному запуску
    if (usd_uah - prev_usd).abs() < f64::EPSILON && last_sync == 0 {
        if client.head("https://bank.gov.ua").send().is_err() {
            return Err("Немає підключення до інтернету".into());
        }
    }

    // 2. Буферне оновлення ринкових цін по частині сетів (по 15 сетів за сесію, щоб не вантажити канал)
    let all_sets: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT DISTINCT set_id FROM cards WHERE set_id IS NOT NULL AND set_id != '' ORDER BY release_year DESC, set_id ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let batch_size = 15;
    let total_sets = all_sets.len();
    let next_cursor = if total_sets > 0 {
        let start = set_cursor % total_sets;
        let batch: Vec<String> = all_sets
            .iter()
            .cycle()
            .skip(start)
            .take(batch_size.min(total_sets))
            .cloned()
            .collect();

        update_sets_prices_batch(&mut conn, &client, &batch, usd_uah, eur_uah);
        (start + batch.len()) % total_sets
    } else {
        0
    };

    // 3. Однією миттєвою SQL-транзакцією перераховуємо гривневі ціни для всієї бази за актуальним курсом НБУ
    conn.execute(
        "UPDATE cards
         SET price_estimate_2026_uah = ROUND(price_estimate_2026_usd * ?1, 2)
         WHERE price_estimate_2026_usd IS NOT NULL AND price_estimate_2026_usd > 0",
        params![usd_uah],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "UPDATE app_pricing_meta
         SET last_sync_ts = ?1, usd_uah = ?2, eur_uah = ?3, last_set_cursor = ?4
         WHERE id = 1",
        params![now, usd_uah, eur_uah, next_cursor],
    )
    .map_err(|e| e.to_string())?;

    println!(
        "[pricing] Синхронізовано курс НБУ (1 USD = {:.2} UAH) та буфер сетів.",
        usd_uah
    );
    Ok(())
}

fn fetch_nbu_rates(client: &reqwest::blocking::Client) -> Option<(f64, f64)> {
    let resp = client
        .get("https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json")
        .send()
        .ok()?;
    let body = resp.text().ok()?;
    let rates: Vec<NbuRate> = serde_json::from_str(&body).ok()?;

    let mut usd = None;
    let mut eur = None;
    for r in rates {
        match r.cc.as_str() {
            "USD" => usd = Some(r.rate),
            "EUR" => eur = Some(r.rate),
            _ => {}
        }
    }
    Some((usd?, eur.unwrap_or(usd? * 1.08)))
}

fn update_sets_prices_batch(
    conn: &mut Connection,
    client: &reqwest::blocking::Client,
    sets: &[String],
    usd_uah: f64,
    eur_uah: f64,
) {
    for set_id in sets {
        let url = format!("https://api.tcgdex.net/v2/en/sets/{}", set_id);
        let Ok(resp) = client.get(&url).send() else {
            continue;
        };
        let Ok(body) = resp.text() else { continue; };
        let Ok(parsed) = serde_json::from_str::<TcgDexSetResponse>(&body) else {
            continue;
        };
        let Some(cards) = parsed.cards else {
            continue;
        };

        let Ok(tx) = conn.transaction() else {
            continue;
        };
        {
            let Ok(mut stmt) = tx.prepare(
                "UPDATE cards
                 SET price_estimate_2026_usd = ?1,
                     market_price_2026 = ?1,
                     price_estimate_2026_uah = ?2
                 WHERE id = ?3",
            ) else {
                continue;
            };

            for c in cards {
                if let Some((usd, uah)) = extract_best_price_usd_uah(&c.pricing, usd_uah, eur_uah) {
                    let _ = stmt.execute(params![usd, uah, c.id]);
                }
            }
        }
        let _ = tx.commit();
        // Коротка пауза між сетами, щоб не навантажувати мережу та CPU
        std::thread::sleep(Duration::from_millis(120));
    }
}

fn extract_best_price_usd_uah(
    pricing: &Option<TcgDexPricing>,
    usd_uah: f64,
    eur_uah: f64,
) -> Option<(f64, f64)> {
    let p = pricing.as_ref()?;

    if let Some(tcg) = &p.tcgplayer {
        let usd = tcg
            .normal
            .as_ref()
            .and_then(|x| x.market_price.or(x.mid_price))
            .or_else(|| {
                tcg.holofoil
                    .as_ref()
                    .and_then(|x| x.market_price.or(x.mid_price))
            })
            .or_else(|| {
                tcg.reverse_holofoil
                    .as_ref()
                    .and_then(|x| x.market_price.or(x.mid_price))
            });

        if let Some(val_usd) = usd {
            if val_usd > 0.0 {
                let uah = (val_usd * usd_uah * 100.0).round() / 100.0;
                let usd_clean = (val_usd * 100.0).round() / 100.0;
                return Some((usd_clean, uah));
            }
        }
    }

    if let Some(cm) = &p.cardmarket {
        if let Some(val_eur) = cm.trend.or(cm.avg) {
            if val_eur > 0.0 {
                let uah = (val_eur * eur_uah * 100.0).round() / 100.0;
                let usd_equiv = ((uah / usd_uah) * 100.0).round() / 100.0;
                return Some((usd_equiv, uah));
            }
        }
    }

    None
}

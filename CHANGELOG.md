# Changelog

Усі помітні зміни в **GuppyCard Widget (cardbase)** задокументовано у цьому файлі.

## [0.1.0 — Full TCG Rules, Filters, Database & Cross-Platform Remediation] — 2026-12-30

### Етап 1 — База даних SQLite, ETL-конвеєр та веб-каталог (`guppylm_cards.db.gz`, `public/cards_web.json.gz`, `scripts/repair_catalog.py`)
- **Підтипи та стадії (`card_subtype_ua` / `card_subtype_en` / `stage`):** замінено узагальнену мітку `'Базова'` (17 688 рядків) на 19 точних українських підтипів (`Стадія 1`, `Стадія 2`, `Підтримка`, `Предмет`, `Інструмент Покемона`, `Стадіон`, `Спеціальна Енергія` тощо); виправлено класифікацію SV/SM/ME Tools, Stadiums та Items (у т.ч. 63 Стадіони та 15 Інструментів, помилково позначених як `Item`), 4 помилкові V-картки (`dp6-79`, `neo4-89`, `swsh12-169`, `swsh12-215`), усі 20 половинок `LEGEND` (`stage = 'Легенда (LEGEND)'`) і 24 частини `V-UNION` (`stage = 'V-UNION'`).
- **Рідкість, фойл та ціни:** перераховано `rarity_rate_pct` детерміновано 1:1 із нормалізованого `rarity_name` (виправлено `base2-52` *Exeggcute* `2.0 → 33.0`, `base1-1` *Alakazam* `33.0 → 10.0`, 29/29 Gold Stars `★` → `'Rare Holo Star'`, 46/46 ACE SPEC → `'ACE SPEC Rare'`, усунено дублікати міток рідкості й фойлу); скориговано цінові викиди (`neo4-109` *Shining Mewtwo* `$553.00`, `ecard3-10` *Gengar* `$687.49`, `mcd15-3` *Torchic* `$103.54`, `pl4-AR9` `$38.50 / 1 597.75 ₴`; 0 рядків `< 1.0 ₴`).
- **Еволюції, енергії та легальність форматів:** виправлено всі 31+ битих і закільцьованих зв'язків `evolves_from`/`stage` (0 битих посилань, 0 самопетель); нормалізовано всі 394 карти Енергій (`primary_element = 'Енергія'`); перегенеровано `legalities_json` під актуальний **2026 Standard (`H/I/J`, 3 539 карт)** без ротованих `D/E/F/G` і `Fairy Energy` та **Expanded (15 122 карти)** із виключенням усіх 22 офіційно забанених принтів (включно з `swsh8-21`/`swsh8-246` *Tsareena V*) зі збереженням легальних принтів (`bw10-54`, `bw4-5`, `sm6-84`).
- **Якість перекладів та гігієна репозиторію:** замінено 3 567 російських токенів `'Психокинез'` у `attacks_json[].cost` на `'Psychic'`, очищено витоки LLM-промптів/коментарів (`ex15-62`, `ex6-78`, `hgss3-32`, `neo4-41`), сторонні символи (Tamil/Katakana/Hiragana/CJK/`🐾`) та 37 колізій `name_uk`; видалено службовий файл `grok-test.txt`; підтверджено 100% 1:1 паритет 20 635 рядків × 53 колонки (`PRAGMA integrity_check = ok`, 0 SQL `NULL`) між SQLite і `cards_web.json.gz`.

### Етап 2 — Правила Pokémon TCG та генератори колод Rust і Web (`src-tauri/src/lib.rs`, `src/tauriBridge.ts`)
- **Верифіковано 1 200/1 200 симульованих колод із 0 порушень (600 Rust + 600 Web у всіх 5 форматах: `standard`, `expanded`, `unlimited`, `glc`, `prerelease`):**
  - Побудова зв'язаних лінійок еволюцій за `evolves_from` (0 «сирітських» еволюцій замість ~86%) та обов'язковий інваріант `>= 1` ігрового базового Покемона (із коректним українським повідомленням про помилку для порожніх пулів).
  - Пропорційний підбір базових Енергій за фактичною вартістю атак у `attacks_json[].cost` (виправлено `Дракон`, `Безбарвний` та 140 Tera/type-shifted Покемонів: 50/50 драконячих колод отримують відповідні не-вогняні Енергії).
  - Суворе обмеження 1-на-колоду для всіх 46 `ACE SPEC` (включно з 6 пропущеними SV `sv5-152..154`, `sv8-162/186/191`), `Gold Star ★` у всіх форматах, `Radiant`, `Prism Star ◇` і класичних Neo `Shining` без хибних блокувань `Spiritomb`/Lost March/`Lisia`/`V Guard Energy`/`Unown [V]`; виключення розрізнених половинок `LEGEND` і частин `V-UNION`.
  - Канонічна нормалізація імен при контролі ліміту копій (`Professor's Research (...)`, `Boss's Orders (...)`, Delta `δ`), незалежні бани **Expanded** і **GLC** (у т.ч. `Scoop Up Net`/`Reset Stamp` дозволені в GLC, підтримка двостихійних `xy11` Покемонів у GLC) та оновлений режим **Pre-release (40)**.
  - Паритет `get_evolution_chain` (повні гілки еволюцій `Eevee`/`Koffing`, `[]` для не-еволюціонуючих Покемонів), підтипів Тренерів у складі колоди та стійкості веб-кешу (`WEB_CATALOG_VERSION = "2026-12-30-v3"`, скидання `webCardsLoading` при помилці, безпечний `clear_offline_cache` без видалення оболонки `guppycard-pwa-*`).

### Етап 3 — Фільтри, пошук, сортування, індекси SQLite, Web/Desktop UI та Rust Clippy (`src-tauri/src/`, `src/main.ts`, `src/tauriBridge.ts`, `vite.config.ts`, `public/sw.js`)
- **1:1 паритет Rust SQLite та Web JS на всіх 20 635 картках:** фільтр Здібностей (`3 888 / 3 888`), Стадіонів (`233 / 233`, строго `card_subtype_en = 'Stadium'`), Покедекс із початковими нулями (`#025` / `025` / `25` → `214 / 214`), нормалізація апострофів (`Фарфеч'д` == `Фарфеч’д`, `20 / 20`), новий фільтр категорій `supertypes` (`Покемон` / `Тренер` / `Енергія`), прибрано порожній `W Promo`, 100% позиційний збіг сортування `num_asc`/`num_desc` (`20 635 / 20 635`).
- **Активація індексів SQLite (`EXPLAIN QUERY PLAN`):** прибрано зайві `COALESCE`/`CAST`/`LOWER` на не-NULL індексованих колонках і переведено порівняння на `COLLATE NOCASE` — запити використовують `idx_cards_*` та покривний `idx_cards_favorite`.
- **Веб / Десктоп UI та безпека:** додано `escapeHtml()` для всіх інтерполяцій даних каталогу в `innerHTML`, пріоритет `primary_element` й українські мітки вартості атак, єдиний regex очищення заголовків `rules_summary`, скидання 3D-перевороту картки (`isFlipped = false`), індикатор і кнопку виходу з режиму перегляду колоди (`exitDeckBrowseMode`), синхронізацію `prefetchQueue` при зміні «Обраного», очищення бейджа ігрового режиму, стихію `Фея` у конструкторі колод та збереження Тренерів/Енергій у «Лише фільтр пулу карт».
- **Десктоп Tauri, кеш і перевірки якості:** видалення `.db-wal`/`.db-shm` перед оновленням локальної БД, захист `delete_local_database` і приховування `#local-sqlite-box` на Desktop Tauri, окремий суфікс `_hd.png` та `CACHE_EPOCH`-захист у `offline_cache.rs`, розширені мапінги TCGdex (`me1`/`me2` і субсети), міст синхронізації з Android-віджетом (`sync_favorites_list`, `take_launch_card_id`), динамічний `outDir` у `vite.config.ts`, Service Worker `guppycard-pwa-v7`, тести `cargo test` (**13/13 PASS**), `scripts/test_web_bridge.mjs` і нуль попереджень `cargo clippy --all-targets -- -D warnings`.

### Етап 4 — Android Native / Tauri, iOS Native та CI/CD (`mobile/android-native/`, `mobile/tauri-android-extras/`, `mobile/ios-native/`, `.github/workflows/`)
- **Android Native та Tauri Android (Варіанти A & B):**
  - Додано `ReentrantReadWriteLock` для `SQLiteDatabase` у `CardRepository.kt` (усунено гонку use-after-close при завантаженні/видаленні локальної БД).
  - Усунено розсинхронізацію між Tauri Android і нативним віджетом/живими шпалерами: спільний `guppy_favorites.json`, автоперемикання на локальну SQLite (`shouldUseLocalSqlite`), вибір режиму даних у `WidgetConfigActivity`, перевикористання кешу `cards_cache/` та передача `card_id` при натисканні на віджет у `MainActivity` через `inject_widget_and_wallpaper.py`.
  - Переведено декодування карток у `ImageCacheManager.kt` на `Bitmap.Config.ARGB_8888` (усунено чорні заокруглені кути), прибрано 200-рядкове обрізання офлайн-пошуку, виправлено `sampleCardsForFilter` із `searchQuery`, додано нормалізацію апострофів, `Locale.ROOT`, пошук за `cardNumber`, підтримку `Енергія/Тренер + Стихія`, форматування цін `< 1 ₴` (`0.83 ₴`), оновлений `cleanRulesSummary`, мапінги TCGdex (`me1`/`me2`/субсети), каталог `cards_web_v3.json.gz` із 24-годинним оновленням, обробник `BOOT_COMPLETED` у `GuppyCardWidgetProvider` і розширені JUnit-тести `CardLogicTest.kt`.
- **iOS Native (`mobile/ios-native/`):**
  - Усунено мережеві запити в офлайн-режимі SQLite та повернення застарілої картки при 0 збігах фільтра (`fetchRandomCard` повертає `nil` і очищає `widget_pool`), додано оновлення віджета з `.onSubmit` у `ContentView.swift` і синхронізацію `GetNextCardWallpaperIntent`/`NextCardWidgetIntent` із `GuppyTimelineProvider` (`guppy_intent_picked_at_v1`), щоб шпалери й віджет завжди показували ту саму картку.
  - Прибрано 200-рядкове обрізання в `querySqliteRandom`, додано `cards_web_v3.json.gz` із 24-годинним оновленням, нормалізацію апострофів і пошук за `cardNumber`, підтримку `Енергія/Тренер + Стихія`, форматування `< 1 ₴`, оновлений `cleanRulesSummary`, мапінги TCGdex і нові XCTest у `CardCoreTests.swift`.
- **CI/CD (`.github/workflows/build-installers.yml`, `.github/workflows/build-mobile.yml`):**
  - У `build-installers.yml` додано `'scripts/**'` у `paths-ignore`, обов'язкову перевірку **`Run Rust Clippy`** (`cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`) та динамічне визначення тегу релізу з `src-tauri/tauri.conf.json` замість зашитого `v0.1.0`.
  - У `build-mobile.yml` додано `'public/cards_web.json.gz'` у тригери та Android-фільтр змін, переведено checkout `changes` на `fetch-depth: 0` із дифом повного діапазону `${{ github.event.before }}..HEAD` для багатокомітних пушів, і замінено всі зашиті `gh release upload v0.1.0` (Android Native, Android Tauri, iOS Native) на динамічний тег із `src-tauri/tauri.conf.json`.

---

## [0.1.0 — Store Compliance, Security Hardening, Social Preview & Privacy Audit] — 2026-12-22

### Додано та оформлено для маркетів (Google Play & Apple App Store)
- **Візуальне оформлення та SEO:** згенеровано широкоформатний банер проєкту для GitHub Social Preview (`docs/assets/social-preview.png`, `1280×640`), Open Graph / Twitter / Google Search (`public/og-preview.png`, `1200×630`) та Google Play Feature Graphic (`docs/assets/play-feature-graphic.png`, `1024×500`); додано повні Open Graph, Twitter Card та JSON-LD теги в `index.html` і клікабельну обкладинку в `README.md`.
- **Android безпека та Google Play (`.aab`):** додано строгий `network_security_config.xml` (`cleartextTrafficPermitted="false"`, лише системні CA), `data_extraction_rules.xml` і `backup_rules.xml` (виключено 68 МБ SQLite та кеш зображень з Auto Backup), адаптивні іконки (`mipmap-anydpi-v26` + `mdpi–xxxhdpi`) для Native Android, вбудоване посилання на Політику конфіденційності та збірку підписаних Google Play `.aab` поруч із `.apk` + автоматичні перевірки `aapt2`/`apksigner` у CI.
- **iOS безпека та App Store Connect:** додано обов'язковий `PrivacyInfo.xcprivacy` у **обидва** таргети (`GuppyCardApp` і `GuppyCardWidgets`: `NSPrivacyTracking=false`, `UserDefaults` `CA92.1`/`1C8F.1`, `FileTimestamp` `C617.1`), непрозору іконку `AppIcon-1024.png` (`1024×1024` RGB без альфа-каналу), `ITSAppUsesNonExemptEncryption=false`, строгий `NSAppTransportSecurity` (`NSAllowsArbitraryLoads=false`), орієнтації iPhone/iPad та CI-валідацію `plutil`/`sips`.
- **Політика конфіденційності та чекліст подачі:** додано двомовну `PRIVACY_POLICY.md` + живу HTTPS-сторінку `public/privacy.html` (GitHub Pages) і повний пакет подачі `docs/STORE_SUBMISSION.md` (Data Safety, FGS `specialUse`, Privacy Nutrition Label, App Review Notes, описи UA/EN).
- **iOS виправлення на основі уроків Android + iOS Simulator QA:**
  - Захист від OOM у 30 МБ WidgetKit: `CardDatabaseService` зберігає компактний пул `widget_pool_v1.json` (~20 КБ, до 60 карток за фільтром) у App Group, тож розширення віджета ніколи не розпаковує 48 МБ JSON у пам'яті.
  - Типізований `Codable`-парсер (`RawCatalogCard`) усунув баг `"HP <null>"` на 3 159 картках Тренерів/Енергій, зменшив споживання RAM і додав форматований список атак (`attacksText`).
  - Виправлено потенційний use-after-free у `sqlite3_bind_text` (перехід із `nil`/`SQLITE_STATIC` на `SQLITE_TRANSIENT`), додано повноцінний Unicode-пошук кирилицею в офлайн SQLite та `isExcludedFromBackup = true` (вимога Apple Guideline 2.23).
  - Додано обов'язковий для iOS 17+ `.containerBackground(for: .widget)`, вертикальний портретний макет для великого віджета `.systemLarge` та швидке автоперемикання `1 / 2 / 5 / 10 с` (`⏱️ Авто`) у `ContentView.swift`.
  - Додано набір XCTest (`CardCoreTests.swift`) та живий запуск на **iOS Simulator** у `build-mobile.yml` зі скріншотом.
- **Веб/PWA буфер наперед, LRU-кеш текстур і нуль 404 при швидкому перемиканні:**
  - Додано 4-картковий look-ahead буфер (`LOOKAHEAD_BUFFER_SIZE = 4`) із автоматичним скиданням при зміні фільтра/колоди — наступні 4 картки завантажуються й декодуються у фоні (`decoding="async"`), а атомарна заміна спрайта з `renderGeneration`-захистом прибирає миготіння й очікування навіть у слайдшоу `1 с`.
  - Додано обмежений LRU-кеш текстур PixiJS (`MAX_TEXTURE_CACHE = 12`, ~5–8 МБ RAM/GPU) із коректним `destroy(true)` найстаріших текстур та очищенням старих `Sprite`/`Graphics` без витоків пам'яті, а також ліміт кешу зображень у Service Worker (`MAX_IMG_CACHE_ENTRIES = 120`, `guppycard-pwa-v4`).
  - Додано пряму маршрутизацію 2025–2026 сетів (`me2pt5`, `me3`, `me4`, `me5`, `me6`, `me55`) на `assets.tcgdex.net` та коректний fallback сорочки для сетів без сканів на обох CDN (`me55c`, `mcd14`, `mcd15`, `mcd17`, `mcd18`) — 0 помилок 404 у консолі по всій базі зі 176 сетів.
- **Розумне автовизначення ОС у веб-версії (`src/appInstallPrompt.ts`):**
  - Веб-версія автоматично визначає систему відвідувача (**Windows → `.exe`/`.msi`**, **Linux → `.AppImage`/`.deb`/`.rpm`**, **Android → Native APK / Tauri 3D APK**, **iPhone/iPad → інструкція «На екран «Додому»» + `.ipa`**) та показує ненав’язливу плашку завантаження (із запам’ятовуванням закриття на 14 днів і приховуванням у Tauri та встановленому PWA).
  - Додано модальне вікно **«⬇️ Завантажити додаток»** (також доступне з `ℹ️ Інфо`), яке підсвічує систему користувача першою, підтримує `beforeinstallprompt` (PWA) та автоматично підтягує посилання з останнього GitHub Release.
- **Виправлено прокручування тексту картки у веб- та мобільному браузері (`src/style.css`, `src/main.ts`):**
  - Правила `overflow: visible` / `min-height: fit-content` для режиму `🔒 Текст` тепер діють лише у десктопному Tauri (де можна розтягнути вікно ОС); у веб- і мобільному браузері панель залишається в межах `visualViewport` із плавним вертикальним прокручуванням (`min-height: 0`, `overflow-y: auto`, `touch-action: pan-y`, `overscroll-behavior: contain`) та урахуванням висоти нижньої плашки завантаження.
- **Повна сумісність веб/PWA на iOS (iPhone / iPad Safari та Home Screen PWA):**
  - Додано pure-JS fallback `fflate` (`gunzipSync`) у `src/tauriBridge.ts` для розпакування `cards_web.json.gz` на будь-яких версіях iOS Safari / WebView без `DecompressionStream`.
  - Виправлено краш `requestFullscreen()` на iPhone Safari (додано перевірку `webkitRequestFullscreen` + коректний fallback перемикання панелі).
  - Додано `viewport-fit=cover`, `apple-mobile-web-app-capable`, `apple-mobile-web-app-status-bar-style="black-translucent"`, відступи `env(safe-area-inset-top/bottom)` під Dynamic Island / Notch / Home Indicator, `-webkit-backdrop-filter`, захист від автозуму Safari на полях вводу (`font-size: 16px` на iOS), детекцію iPadOS 13+ і перерахунок позиції при `orientationchange` та анімації адресної панелі Safari.
- **Усунено накладання тексту на картку на всіх платформах (`src/main.ts`, `src/style.css`, `widget_medium.xml`, `GuppyCardWidgets.swift`):**
  - У веб/Tauri плашка перекладу тепер **завжди** починається строго під нижнім краєм картки (`cardBottomY + 8px`) без перекриття: у режимі **`📜 Текст`** екран фіксований із внутрішнім скролом плашки, а в режимі **`🔒 Текст`** у браузері весь текст розгортається **повністю без внутрішньої прокрутки на всю сторінку сайту** (скролиться сама сторінка вниз разом із карткою).
  - В Android (`widget_medium.xml` для Native і Tauri) та iOS (`GuppyCardWidgets.swift` `.systemSmall`) замінено `FrameLayout`/`ZStack`-накладання підпису на вертикальні `LinearLayout`/`VStack`, тож підпис і кнопки завжди під карткою й не закривають арт.
- **Сертифікація, підпис коду та криптографічна верифікація (`CODE_SIGNING_POLICY.md`, `build-installers.yml`, `build-mobile.yml`):**
  - Створено `CODE_SIGNING_POLICY.md` (відповідно до вимог безкоштовної програми **SignPath Foundation**) та додано посилання `Code signing policy` у `README.md` й вікно завантажень `index.html`.
  - Додано криптографічні **GitHub SLSA Build Provenance Attestations** (`actions/attest-build-provenance@v2`) і файли **`SHA256SUMS-*.txt`** для всіх десктопних і мобільних інсталяторів (`.exe`, `.msi`, `.AppImage`, `.deb`, `.rpm`, `.apk`, `.aab`, `.ipa`), а також готову авто-інтеграцію підпису Windows через **SignPath Foundation** та **Certum/PFX**.
  - Створено покроковий довідник безкоштовної сертифікації та подачі на перевірку SmartScreen/F-Droid: `docs/FREE_CERTIFICATES_AND_SIGNING_GUIDE.md`.
- **Покрокова інструкція встановлення на iPhone (`public/iphone-install.html`, `docs/IPHONE_INSTALL_GUIDE.md`):**
  - Створено мобільну сторінку з покроковою інструкцією для iPhone / iPad (Safari PWA за 10 с, Sideloadly `.ipa` з поясненням куди покласти файл і які 2 перемикачі увімкнути на iPhone, SideStore без ПК, віджети та автозміна шпалер) і прикріплено її прямо біля завантаження на iPhone у веб-інтерфейсі (разом із вбудованою шпаргалкою) та в `README.md`.
- **Аудит усіх платформ та стабілізація iOS CI (Web/PWA, Desktop, Android, iOS):**
  - **iOS CI (`build-mobile.yml`):** перенесено `ios-native` із перевантаженого `macos-latest` (`macos-26`, де GitHub скасовував джоби з 0 кроків через нестачу macOS arm64-раннерів) на `macos-15` (із вибором раннера `inputs.ios_runner` при ручному запуску), додано `timeout-minutes: 30`, path-фільтрацію `changes` (веб-коміти більше не тригерять зайвий білд iOS), швидкий Homebrew (`HOMEBREW_NO_AUTO_UPDATE=1`) та 120-секундний watchdog для `simctl bootstatus`.
  - **iOS Native (`CardCore.swift`, `ContentView.swift`, `GuppyCardWidgets.swift`, `CardCoreTests.swift`):** прибрано попередження компілятора `try` у `GzipDecompressor.gunzip`, додано `cleanRulesSummary` (без дублювання атак), пряму маршрутизацію `me2pt5..me6`/`me55` на `assets.tcgdex.net` і пропуск `NO_SCAN_SETS`, `NSLock` для кешу каталогу, 100 МБ LRU-обрізку дискового кешу зображень, `persistCurrent` для таймлайну віджета, кешоване зображення в `getSnapshot`, заглушки віджетів/прев'ю замість нескінченного `ProgressView`, `loadGeneration`-захист від гонок, `.onSubmit` для пошуку та нові XCTest.
  - **Android Native / Tauri (`CardModel.kt`, `MainActivity.kt`, `CardLogicTest.kt`):** синхронізовано `cleanRulesSummary`, `NO_SCAN_SETS` і `TCGDEX_DIRECT_SETS` (без 404 на `pokemontcg.io`), додано `loadGeneration`-захист і скидання стану при порожньому фільтрі, розширено JUnit-тести.
  - **Desktop Tauri / Rust (`offline_cache.rs`, `lib.rs`, `vite.config.ts`):** додано `is_no_scan_set` і `direct_tcgdex_set` у `resolve_card_image` і масове завантаження, виключено `iphone-install.html` із Tauri-бандлів, додано Rust-тести.
  - **Web / PWA (`index.html`, `src/style.css`, `src/main.ts`, `public/sw.js`, `public/iphone-install.html`):** замінено Unicode-кнопки `🗕/🗖` на inline SVG (усунено «квадратики» `▯` на Android), приховано `#btn-maximize` у мобільному Tauri, прибрано дубльований обробник GitHub-посилання (2–3 вкладки), захищено `setSize` через `isDesktopTauri`, оптимізовано `resetToCenter()` до 1 WebGL-ресайзу, додано `searchGeneration` і `click` для мобільного скролу пошуку, спільний lock перевороту та паузу слайдшоу у фоновій вкладці, оновлено Service Worker (`guppycard-pwa-v6`) із обходом сторонніх API та безпечним `503 Response`, замінено `innerHTML` на `textContent` у `iphone-install.html`.
- **Аудит приватності та описів:** видалено особисті/платіжні реквізити з `README.md` та локальний шлях розробника з `CHANGELOG.md`; очищено службові метадані PNG, виправлено дублікати й одруківки.
- **SEO, довіра, підготовка до каталогів і Promo Kit (2026-12-28):**
  - Додано `public/robots.txt`, `public/sitemap.xml`, розширено `Schema.org` (`SoftwareApplication` на головній + `HowTo` на `iphone-install.html`), Open Graph / Twitter Cards на `iphone-install.html` і `privacy.html`, а також `screenshots` і `shortcuts` у `public/manifest.json` (Rich PWA Install UI).
  - Додано `SECURITY.md` (активує вкладку GitHub Security Policy та інструкцію перевірки SLSA/SHA-256) і стандартні метадані `fastlane/metadata/android/` (`uk`, `en-US`, іконка, Feature Graphic) для F-Droid, IzzyOnDroid та Google Play.
  - Оновлено `vite.config.ts` (виключення `robots.txt`/`sitemap.xml` із Tauri-бандлів), `build-installers.yml` (`paths-ignore` для SEO/док-файлів), `docs/FREE_CERTIFICATES_AND_SIGNING_GUIDE.md` (Microsoft Store, IzzyOnDroid, iOS таблиця, Flathub) і створено `docs/PROMOTION_AND_LAUNCH_PLAN.md` із готовими текстами постів (DOU, Telegram, Reddit, Product Hunt, TikTok/Reels).
  - Переведено GitHub Release `v0.1.0` зі статусу `Pre-release` у повноцінний `Latest` із актуальними примітками.

---

## [0.1.0 — Mobile Fixes: Віджети 1×1→Full, швидке перемикання 1–10 с, Tauri Android & CI Emulator QA] — 2026-12-22

### Виправлено — Android Native (Варіант B) та iOS
- **Адаптивні 4-рівневі макети віджета:** додано окремий вертикальний портретний макет (`widget_expanded_portrait.xml`) для великих/повноекранних віджетів замість 2-колонкового спліту з порожнім місцем; `widget_medium.xml` переведено на `FrameLayout` на всю висоту з компактною панеллю; у `widget_compact_1x1.xml` прибрано зайвий підпис на малих комірках; додано орієнтаційно-залежний розрахунок розмірів (`OPTION_APPWIDGET_MAX_HEIGHT` у портреті) і вищу роздільну здатність бітмапів.
- **Швидке перемикання 1 / 2 / 5 / 10 с:** додано `WidgetFastSwitchService` (Foreground Service `specialUse` із паузою при вимкненому екрані та попереднім підзавантаженням наступної картки), кнопку швидкого таймера `⏱️` прямо на віджеті, кнопку `⏱️ Авто` всередині застосунку та prefetching у `GuppyLiveWallpaperService`.
- **Точні назви стихій з SQLite:** виправлено фільтри стихій на Android (`MainActivity`, `WidgetConfigActivity`, `GuppyLiveWallpaperService`) та iOS (`ContentView.swift`): `Електрика`, `Психіка`, `Бій`, `Фея` (замість `Блискавка`/`Психо`/`Боротьба`).
- **Потоковий парсер каталогу (`JsonReader`) проти OOM:** `CardRepository.loadOnlineCards()` переведено з `readText() + JSONArray` (~134 МБ буфер і краш `OutOfMemoryError` на Android 14 із лімітом heap 192 МБ) на потоковий `android.util.JsonReader` прямо з `GZIPInputStream` з інтернуванням повторюваних рядків (`supertype`, `element`, `setNameUa`, `rarity`, `seasonEra`) та пропуском ~26 невикористаних полів.

### Виправлено — Android Tauri v2 (Варіант A) & CI
- **R8/ProGuard-захист для Room/WorkManager/Startup:** додано keep-правила для `androidx.room.RoomDatabase`, `androidx.work.**`, `androidx.startup.**`, `androidx.sqlite.**` і `@JavascriptInterface` в `inject_widget_and_wallpaper.py` та `mobile/android-native/app/proguard-rules.pro` (усуває миттєвий краш `NoSuchMethodException: WorkDatabase_Impl.<init>` на старті Tauri Android).
- Увімкнено `useHttpsScheme: true` в `src-tauri/tauri.android.conf.json` та розширено `security.csp` у `tauri.conf.json` (`https://ipc.localhost`, `http/https://tauri.localhost`, `blob:`, `data:`).
- `vite.config.ts` тепер залишає `cards_web.json.gz` (4.65 МБ) у мобільних Tauri-збірках (онлайн/офлайн старт без падіння), продовжуючи вирізати його з десктопних інсталяторів.
- Приховано десктопні елементи вікна, `.resize-handle` і виклики `setSize`/`alwaysOnTop` у мобільному Tauri; додано safe-area відступ під статус-бар, безпечний fallback ініціалізації PixiJS WebGL і видиме повідомлення про помилки старту.
- Зафіксовано **`compileSdk 36` / `targetSdk 35`** (вимога `:tauri-android` 2.12.5) та **NDK 27/28** замість preview API 37 / NDK 30, додано дзеркало Google Maven Central для `:buildSrc`, `armv7` поруч із `aarch64`, а також `zipalign -P 16` для 16 KB page size.
- Додано автоматичний job **`android-emulator-test`** (Android 14, API 34, `/dev/kvm`) у `build-mobile.yml` для перевірки обох APK зі скріншотами, `dumpsys meminfo` й `logcat`.

---

## [0.1.0 — Mobile: Android (Native & Tauri) + iOS SwiftUI/WidgetKit] — 2026-12-21

### Додано — Android та iPhone (Віджети Home/Lock + Живі шпалери + Онлайн/Офлайн БД)
- **Варіант B — Android Native Kotlin (`mobile/android-native/`, `1.8 МБ` R8 Release APK):**
  - Масштабований віджет для **робочого столу й екрана блокування** (`1×1 → на весь екран`, `widgetCategory="home_screen|keyguard"`, 3 адаптивні макети, індивідуальна конфігурація кожного віджета, `WorkManager`).
  - Анімовані **живі шпалери** (`GuppyLiveWallpaperService`, Home + Lock Screen) зі спільним фільтром і таймером віджета, 3D-переворотом, голографічним відблиском, паралаксом та **0% CPU при вимкненому екрані**.
  - Перемикач **Онлайн (4.65 МБ)** / **1-клік завантаження локальної SQLite БД (7.84 → 68 МБ)** + LRU-кеш зображень (`RGB_565` + `inSampleSize`) з фолбеком на TCGdex CDN + JUnit-тести.
- **Варіант A — Android Tauri v2 Mobile (`src-tauri/`, `mobile/tauri-android-extras/`):**
  - Повний 3D PixiJS-інтерфейс + 15+ фільтрів + Конструктор колод + команди `get_db_status` / `download_local_database` / `delete_local_database` (легкий APK без вбудованої 68 МБ БД, онлайн-старт + 1-клік завантаження SQLite).
  - Автоматична ін'єкція того ж нативного Home/Lock віджета та живих шпалер `WallpaperService` у Tauri Android APK.
- **iPhone / iPad (`mobile/ios-native/`, SwiftUI + `WidgetKit` + `AppIntents`):**
  - Онлайн (`cards_web.json.gz`) та 1-клік локальна SQLite (`libsqlite3` в App Group) + віджети робочого столу (`Small`/`Medium`/`Large`) й екрана блокування (`Circular`/`Rectangular`/`Inline`) + `GetNextCardWallpaperIntent` для автошпалер у Apple Shortcuts + експорт у Фото для Photo Shuffle.
- **CI/CD та підпис (`build-mobile.yml`, `docs/MOBILE_SIGNING_AND_INSTALL.md`):**
  - Автоматична збірка й підпис усіх 3 мобільних артефактів (підтримка GitHub Secrets для Android Release Keystore + інструкції для Google Play, Apple Developer/TestFlight та AltStore/SideStore).

---

## [0.1.0 — Performance & Build Optimization] — 2026-12-21

### Прискорення Web/PWA та зменшення трафіку
- **Стиснутий веб-каталог (`public/cards_web.json.gz`)**: зменшено з `45.17 МБ` до **`4.65 МБ`** (−90%). У `src/tauriBridge.ts` додано розпакування через `DecompressionStream('gzip')`, кешування каталогу в **IndexedDB** (`guppycard-catalog`) для миттєвого повторного старту та неблокуюче оновлення курсу НБУ.
- **Service Worker (`guppycard-pwa-v3`)**: додано стратегію cache-first для версіонованого `cards_web.json.gz?v=...` і stale-while-revalidate для зображень обох CDN.
- **Фолбек зображень на TCGdex CDN/API**: у `src/main.ts` (`loadTexture`) додано багаторівневий фолбек `images.pokemontcg.io (_hires.png → .png)` → `assets.tcgdex.net (.../high.webp)` → `api.tcgdex.net` для новітніх сетів 2025–2026 рр.

### Прискорення Desktop (Rust + Tauri v2) та безпека
- **Кероване з'єднання SQLite (`DbState`)**: усі IPC-команди повторно використовують одне відкрите з'єднання через `Mutex<Option<Connection>>` у Tauri state замість повторного відкриття БД на кожен клік.
- **Явний перелік колонок (`CARD_SELECT_COLS`)**: замінено всі `SELECT * FROM cards` на явну вибірку 53 робочих колонок.
- **Схуднення схеми SQLite**: видалено 7 дубльованих/порожніх колонок (`name_ua`, `flavor_text_ua`, `layout_json`, `image_raw`, `image_raw_path`, `image_clean_path`, `image_back_path`), виконано `VACUUM`: `guppylm_cards.db` **73.38 → 68.46 МБ**, `.db.gz` **8.10 → 7.84 МБ**.
- **TCGdex-фолбек у завантажувачі офлайн-кешу (`offline_cache.rs`)** + автовизначення MIME (`WebP`/`JPEG`/`PNG`) за сигнатурою байтів.
- **Content Security Policy (`tauri.conf.json`)**: замінено `csp: null` на явну політику безпеки; перенесено реєстрацію Service Worker з `index.html` у `src/main.ts`.
- Додано ще 2 модульні тести Rust (`cargo test`: **6/6 PASS**).

### CI/CD та спільнота GitHub
- Додано **`Swatinem/rust-cache@v2`** у `build-installers.yml` для прискорення збірок Windows/Linux.
- Оновлено GitHub Actions до версій без попереджень про Node.js 20 (`actions/checkout@v7`, `actions/setup-node@v7`, `actions/upload-artifact@v7`, `configure-pages@v6`, `upload-pages-artifact@v5`, `deploy-pages@v5`).
- Очищено історію Git від архівних бінарників `releases/` (`~600 МБ → ~35 МБ`).
- Увімкнено **GitHub Discussions**, додано `CONTRIBUTING.md` та шаблони Issue (`.github/ISSUE_TEMPLATE/`).

---

## [0.1.0] — 2026-12-21 (Повний аудит Web, Desktop, SQLite DB, іконок та CI)

### Виправлено — Десктоп (Linux та Windows / Rust + Tauri v2)
- **Критично (Linux `.deb` / `.rpm` / `.AppImage`)**: переведено пошук SQLite-бази на штатний API Tauri v2 (`resource_dir()` / `app_data_dir()`) із резервними шляхами для `GuppyCard Widget`. Раніше застосунок шукав `../lib/guppy-widget/resources/` замість `../lib/GuppyCard Widget/resources/` і падав на зашитому шляху розробника.
- **Оновлення бази зі збереженням «Обраного»**: додано механізм `.guppy_db_stamp`, який оновлює користувацьку копію БД при оновленні застосунку, зберігаючи всі позначені зірочкою картки.
- **Tauri v2 ACL**: додано відсутній дозвіл `core:window:allow-unmaximize` у `src-tauri/capabilities/default.json`.
- **Конкурентність SQLite**: увімкнено `WAL`-режим, `busy_timeout(5s)` для всіх з'єднань та перенесено `ensure_favorite_column` на одноразовий запуск при старті.
- **Пошук українською**: замінено регістрозалежний для кирилиці SQLite `LIKE` у `search_cards` на повноцінний Unicode case-insensitive пошук у Rust (`"пікачу"`, `"Пікачу"`, `"ПІКАЧУ"`, `"ЧАРІЗ"`, `"професор дуб"`).
- **Фільтри та генератор колод (`lib.rs`)**:
  - Виправлено `RULE_BOX_SQL` (додано 157 пропущених Rule Box карток: `LV.X`, `BREAK`, `ex δ`, `V-UNION`, `LEGEND`).
  - Виправлено фільтри `Supporter`, `Item/Tool`, `Stadium` (раніше повертали `0` карток).
  - Виправлено фільтр «Покемони зі Здібністю» (`4 → 3 164+` карток).
  - Виправлено фільтр `Unlimited` (`4 060 → 20 635` карток).
  - Виправлено `basic_where`, параметризовано запити за стихією та виправлено підбір базової Енергії (Драконам більше не підставляється `14× Double Colorless Energy`).
- **Кеш зображень та мережа (`offline_cache.rs`, `pricing.rs`)**:
  - Виправлено генерацію URL для 10 карток зі слешем у `card_number` (`bw10-29`, `zsv10pt5-153..161`).
  - Прибрано зашитий локальний шлях розробника (`pokemon_pipeline`, залишено опціональну змінну `GUPPY_IMAGES_DIR`).
  - Тильну сторону картки переведено на кешований 60 КБ WebP замість повторного Base64-кодування 900 КБ PNG на кожному кліку.
  - Виправлено фоновий синк НБУ (не оновлює `last_sync_ts` в офлайні) і прибрано неробочий цикл запитів до TCGdex `/v2/en/sets/{set_id}`.
- **Безпека та платформи**: перевірка схеми `http://`/`https://` у `open_external_url`, заміна `cmd.exe` на Windows на `rundll32` + `CREATE_NO_WINDOW`, пропуск `wmctrl` у Wayland-сесіях Linux.
- Додано модульні тести Rust (`cargo test`): 4/4 PASS.

### Виправлено — Веб / PWA версія (`tspitbull1.github.io/cardbase`)
- Повністю переписано веб-генератор колод (`buildWebDeck` у `src/tauriBridge.ts`): тепер повертає `entries` (замість `cards`), підтримує формати **Standard**, **Expanded**, **Unlimited**, **GLC** (моно-стихія, Singleton ×1, без Rule Box) і **Pre-release (40)**, ліміти 4 копій та ACE SPEC / Radiant / Prism Star / Gold Star.
- Замінено фіксовану `506px`-панель на адаптивний `#hud-shell`, який коректно перебудовується у 2 рядки на мобільних (`360px` / `375px`) без перекриттів та горизонтального скролу; Tauri-only кнопки приховуються у вебі.
- Полагоджено `isFilterActive`, точний пошук за номером Покедексу, `game_rules`, `Unlimited`, панель статистики PWA-кешу, циклічний alias у `vite.config.ts` та дублювання контролерів вікна/зуму.
- Оновлено Service Worker (`sw.js`) до `guppycard-pwa-v2` (network-first для оболонки застосунку).
- Прибрано бейдж `0 HP` на картах Тренерів та Енергій, полагоджено парсинг `tcgdex_pricing` у вікні «Інфо», додано фолбек `_hires.png → .png`, видалено мертвий код gizmo/AI-інспектора.
- Додано `favicon` (`icon-512.png`) та виправлено дублювання номера `29/101/101 → 29/101`.

### Виправлено та оптимізовано — База даних SQLite і веб-каталог
- Виправлено `me55c-69` (`Erika's Jigglypuff` → `Покемон`) і 107 помилково класифікованих карт Тренерів у `Енергія`.
- Прибрано 2 заздалегідь позначені «Обрані» картки, очищено `hp = '0'` (3 159 рядків), замінено помилковий префікс `Покемон:` на `Тренер:`/`Енергія:` (2 840 рядків), виправлено слеші в `card_number` (10), розбіжність ціни `pl4-AR9` (1).
- Уніфіковано 29 непослідовних назв Покемонів (`Чарлідар`/`Чарлідзар`/`Чарліджар`/`Чаррізар` → `Чарізард`, `Геракс` → `Генесект`, `Даклетт` → `Даклет`, `-ЕХ` → `-EX`, `Решірам та Чар-` → `Решірам та Чарізард-GX`), виправлено `Гнав` → `Гризти` (131 атака + 128 правил + `gym1-82`) та 9 записів із російськими літерами.
- Заповнено `card_subtype_en` для всіх 20 635 карток, очищено зашиті локальні шляхи, видалено невикористані таблиці/блоби (`layout_json`, `card_extended_knowledge` тощо), додано 10 індексів SQLite і виконано `VACUUM`.
- Перегенеровано компактний `public/cards_web.json` із доданими котируваннями `tcgdex_pricing`.

### Метрики розміру (До → Після)
| Артефакт | До | Після |
| :--- | ---: | ---: |
| `guppylm_cards.db` (розпакована SQLite) | 105.19 МБ | **73.38 МБ** (−30%) |
| `guppylm_cards.db.gz` (у репозиторії) | 10.06 МБ | **8.10 МБ** (−19%) |
| `public/cards_web.json` (з доданим `tcgdex_pricing`) | 48.37 МБ | **45.17 МБ** (−7%) |
| Ресурс сорочки у Rust-бінарнику | 900 КБ PNG | **60 КБ WebP** (−93%) |
| Іконки PWA/Tauri (PNG 32–512) | 104 Б заглушки | Справжні 32–512 px |

### Інфраструктура, іконки та прибирання репозиторію
- Згенеровано повноцінні іконки Покебола для всіх розмірів PWA та Tauri (`512×512` PNG + 7-розмірний `icon.ico`).
- Оновлено метадані `Cargo.toml` і `tauri.conf.json` (`category: Game`, `alwaysOnTop: false` за замовчуванням).
- Оновлено `.github/workflows/build-installers.yml`: Node 22, запуск `cargo test`, RPM-артефакт, `paths-ignore` для `docs/**` і `CHANGELOG.md`, видалено `commit-to-code` (більше не роздуває Git-історію бінарниками `.exe`/`.deb` та не дублює завантаження у Release).
- Видалено застарілі скрипти й дублікати (`fix_inspector.py`, `save_style_endpoint.py`, `start-widget.sh`, `src/main.ts.bak`, `src/styles.css`, старі PNG-сорочки та `releases/*.exe/.deb`).

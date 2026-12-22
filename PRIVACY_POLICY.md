# Політика конфіденційності / Privacy Policy — GuppyCard Widget

**Останнє оновлення / Last updated:** 2026-12-22  
**Публічна HTTPS-адреса (для Google Play та App Store):** `https://tspitbull1.github.io/cardbase/privacy.html`

---

## 🇺🇦 Українська версія

### 1. Загальні положення
**GuppyCard Widget** (веб-версія/PWA, десктопні застосунки Windows/Linux, мобільні застосунки Android Native, Android Tauri та iOS/WidgetKit) є відкритим некомерційним фан-проєктом для перегляду каталогу карток Pokémon TCG українською мовою.

### 2. Які дані ми збираємо
**Ми не збираємо, не зберігаємо на сторонніх серверах, не продаємо і не передаємо третім особам жодних персональних даних користувачів.**
- У застосунку немає реєстрації, акаунтів, рекламних SDK, аналітики, телеметрії чи трекерів.
- Усі налаштування фільтрів, список «Обране ⭐», кеш зображень та опціональна локальна база даних SQLite зберігаються **виключно локально на вашому пристрої** (`SharedPreferences` / `UserDefaults` App Group / `IndexedDB` / локальне сховище застосунку).

### 3. Мережеві запити (лише HTTPS / TLS 1.2+)
Застосунок виконує виключно зашифровані `HTTPS`-запити лише для завантаження публічного каталогу, зображень карток та офіційного курсу валют:
- `https://tspitbull1.github.io/cardbase/` — публічний стиснутий каталог карток (`cards_web.json.gz`).
- `https://raw.githubusercontent.com/tspitbull1/cardbase/` — опціональне завантаження офлайн-бази SQLite (`guppylm_cards.db.gz`) за запитом користувача.
- `https://images.pokemontcg.io/` та `https://assets.tcgdex.net/` / `https://api.tcgdex.net/` — публічні зображення та метадані карток.
- `https://bank.gov.ua/` — офіційний курс USD → UAH Національного банку України (веб/десктоп).

### 4. Дозволи пристрою та їх призначення
- **Android — `INTERNET`, `ACCESS_NETWORK_STATE`:** завантаження публічного каталогу та зображень карток по HTTPS.
- **Android — `FOREGROUND_SERVICE_SPECIAL_USE`, `POST_NOTIFICATIONS` (Android 13+):** опціональний режим швидкого слайд-шоу віджета (`1 / 2 / 5 / 10 с`) із тихим сповіщенням для миттєвої зупинки; автоматично стає на паузу при вимкненому екрані.
- **Android — `RECEIVE_BOOT_COMPLETED`:** відновлення запланованого розкладу оновлення віджета (`WorkManager`) після перезавантаження пристрою.
- **iOS — `NSPhotoLibraryAddUsageDescription` (лише додавання `addOnly`):** збереження обраних користувачем карток у «Фото» виключно за натисканням кнопки експорту для системної функції Photo Shuffle; застосунок **не читає** вашу медіатеку.

### 5. Безпека та видалення даних
- Усі мережеві з'єднання захищені `HTTPS` (`cleartextTrafficPermitted="false"` на Android, `NSAllowsArbitraryLoads=false` на iOS).
- Щоб повністю видалити всі локальні дані, достатньо очистити кеш у налаштуваннях застосунку або видалити сам застосунок.

### 6. Дисклеймер щодо торгових марок
GuppyCard Widget є неофіційним відкритим фан-проєктом і **не пов'язаний** із The Pokémon Company, Nintendo, Creatures Inc. чи GAME FREAK Inc. Усі назви, зображення та торгові марки належать їхнім законним власникам.

### 7. Контакти та підтримка
З питань конфіденційності або повідомлень про проблеми звертайтеся через публічний трекер репозиторію:  
https://github.com/tspitbull1/cardbase/issues

---

## 🇬🇧 English Version

### 1. Overview
**GuppyCard Widget** (Web/PWA, Windows/Linux desktop apps, Android Native, Android Tauri, and iOS/WidgetKit apps) is an open-source, non-commercial fan catalog for browsing Pokémon TCG cards in Ukrainian.

### 2. Data Collection
**We do not collect, transmit, store on external servers, sell, or share any personal data.**
- There are no user accounts, no advertising SDKs, no analytics, no telemetry, and no cross-app tracking (`NSPrivacyTracking = false`).
- Filter preferences, favorites, cached card images, and the optional offline SQLite catalog are stored **strictly locally on your device**.

### 3. Network Requests (Strict HTTPS / TLS 1.2+)
The apps only perform encrypted `HTTPS` read-only requests to fetch public card catalog data, card artwork, and official exchange rates:
- `https://tspitbull1.github.io/cardbase/` (public catalog `cards_web.json.gz`)
- `https://raw.githubusercontent.com/tspitbull1/cardbase/` (optional user-initiated offline SQLite download)
- `https://images.pokemontcg.io/` and `https://assets.tcgdex.net/` / `https://api.tcgdex.net/` (public card artwork & metadata)
- `https://bank.gov.ua/` (National Bank of Ukraine public USD/UAH exchange rate)

### 4. Device Permissions
- **Android (`INTERNET`, `ACCESS_NETWORK_STATE`):** download public catalog and card images over HTTPS.
- **Android (`FOREGROUND_SERVICE_SPECIAL_USE`, `POST_NOTIFICATIONS`):** optional user-enabled fast widget slideshow (`1–10 s`) with a silent notification and Stop action; automatically pauses when the screen is off.
- **Android (`RECEIVE_BOOT_COMPLETED`):** restore scheduled `WorkManager` widget refresh after device reboot.
- **iOS (`NSPhotoLibraryAddUsageDescription`, add-only):** save user-selected card images to Photos for iOS Photo Shuffle wallpapers only when explicitly tapped; the app never reads existing photos.

### 5. Data Deletion
All preferences and cached files live exclusively on your device. Clearing app storage or uninstalling the app removes all data immediately.

### 6. Trademark Notice
GuppyCard Widget is an unofficial, non-commercial fan project and is **not affiliated with, endorsed by, or sponsored by** The Pokémon Company, Nintendo, Creatures Inc., or GAME FREAK Inc.

### 7. Contact
For privacy inquiries or support, please open an issue at:  
https://github.com/tspitbull1/cardbase/issues

# 📱 Мобільні версії GuppyCard (Android та iPhone): Встановлення, Ліцензії та Порівняння

У репозиторії зібрано **два Android-варіанти** (їх можна встановити **поруч на одному телефоні** — різні `applicationId`) та **нативний iOS-додаток** для iPhone:

| Версія | Файл у Release `v0.1.0` | Package / Bundle ID | Особливості |
| :--- | :--- | :--- | :--- |
| **Варіант B — Android Native Kotlin** | `GuppyCard-Native-Android-v0.1.0.apk` (+ `.aab` в CI) | `com.guppylm.cardbase.nativeapp` | Ультралегкий (**2.09 MiB APK**, `57.3 МБ PSS` в Android 14 емуляторі), 4-рівневий масштабований віджет Home/Lock (`1×1 → Full`), швидкий таймер `1–10 с`, живі шпалери (0% CPU при вимкненому екрані). |
| **Варіант A — Android Tauri v2** | `GuppyCard-Tauri-Android-v0.1.0.apk` (+ `.aab` в CI) | `com.guppylm.widget` | Повний 3D-інтерфейс PixiJS (**25.43 MiB**, `83.3 МБ PSS` в емуляторі) + 15+ фільтрів + Конструктор колод + `aarch64/armv7` + вбудований `cards_web.json.gz` **+ ті самі нативні віджет і живі шпалери**. |
| **iPhone / iPad (iOS 16+)** | `GuppyCard-iOS-v0.1.0-unsigned.ipa` | `com.guppylm.cardbase.ios` | Нативний SwiftUI + `WidgetKit` (**0.43 MiB**, Home `Small/Medium/Large` + Lock `Circular/Rectangular/Inline`) + `PrivacyInfo.xcprivacy` + `AppIntents` для автошпалер у Shortcuts + Photo Shuffle. |

---

## 🌐 Режим бази даних: Онлайн чи Локально на телефон

Усі мобільні версії **не роздувають інсталятор 68 МБ базою** — при першому запуску вони стартують у легкому **Онлайн-режимі**:
- **🌐 Онлайн-режим:** завантажує стиснутий каталог `cards_web.json.gz` (**4.65 МБ**) із GitHub Pages (потоково через `JsonReader` без OOM) + підвантажує картинки карток із кешем на диску (`pokemontcg.io` → `assets.tcgdex.net`).
- **💾 Локальна SQLite БД (1 клік у додатку):** завантажує `guppylm_cards.db.gz` (**7.84 МБ**) і розпаковує повноцінну індексовану SQLite-базу (**68.46 МБ**) прямо на телефон — працює **100% офлайн** разом із кешованими картинками. У будь-який момент локальну БД можна видалити в 1 клік і повернутися в Онлайн-режим.

---

## 🖼️ Як увімкнути віджети (Home + Lock Screen) та Живі шпалери

### Android (Варіант A та Варіант B)
1. **Віджет (1×1 → на весь екран):**
   - У додатку натисніть **«🧩 Додати віджет на робочий стіл»** (або затисніть екран → *Віджети* → *GuppyCard*).
   - Затисніть доданий віджет і потягніть рамку від **1×1 комірки до повного екрана** — макет автоматично перемикається між 4 рівнями: компактним (`1×1`), середнім (`2×2`/`2×3`), вертикальним портретним (`widget_expanded_portrait`) та горизонтальним розширеним (картка + український текст + `⏱️`/`🎲`/`⭐`/`⚙️`).
   - На Android 15+/16 (та пристроях із підтримкою Lock Screen Widgets / Good Lock) цей самий віджет доступний на **екрані блокування** (`widgetCategory="home_screen|keyguard"`).
2. **Анімовані живі шпалери (Home + Lock Screen):**
   - Натисніть **«🖼️ Встановити анімовані шпалери»** → оберіть **«Головний екран і екран блокування»**.
   - Шпалери автоматично читають фільтр і затримку перемикання (`1с`, `2с`, `5с`, `10с`, `30с`, `1хв`, `5хв`, `15хв`, `1год` або *вручну*) і зупиняють рендер при вимкненому екрані (**0% CPU**).

### iPhone / iPad (iOS 16+)
1. **Віджети робочого столу й екрана блокування:** додайте віджет **GuppyCard Pokémon TCG** на екран блокування (*Circular / Rectangular / Inline*) або робочий стіл (*Small / Medium / Large*).
2. **Автозміна шпалер (обмеження Apple iOS):** Apple не дозволяє стороннім додаткам фонові Live Wallpapers, тому підтримуються два офіційні способи:
   - **Apple Shortcuts (таймер):** у додатку *«Швидкі команди» → Автоматизація* створіть дію за часом/фокусом: `Отримати наступну картку GuppyCard для шпалер` → `Змінити шпалери` (Екран блокування + Початковий екран).
   - **Photo Shuffle:** натисніть у GuppyCard *«📸 Зберегти 10 карток за фільтром у Фото»* та оберіть їх у системному *«Перемішуванні фото»*.

---

## 🔐 Встановлення, підпис та подача на маркети

- **Android (тестові APK із Release):** CI підписує тестові збірки тимчасовим ключем (`ci-test`), тому перед оновленням на нову CI-збірку видаліть старий APK. Для постійного підпису (оновлення без перевстановлення) та завантаження `.aab` у **Google Play** додайте 4 секрети Keystore у GitHub Actions — покрокові команди й усі відповіді для Google Play Console зібрано в [docs/STORE_SUBMISSION.md](STORE_SUBMISSION.md).
- **iPhone / iPad (`.ipa`):**
  - *Особисте тестування (безкоштовно, оновлення раз на 7 днів):* підпишіть `GuppyCard-iOS-v0.1.0-unsigned.ipa` через **AltStore / SideStore / Sideloadly** або відкрийте `mobile/ios-native/` у **Xcode** (`xcodegen generate && open GuppyCardiOS.xcodeproj`), оберіть свій Personal Team і натисніть **Run**.
  - *Офіційна публікація (TestFlight / App Store):* інструкція щодо сертифікатів *Apple Distribution*, Provisioning Profiles (`group.com.guppylm.cardbase`), `PrivacyInfo.xcprivacy` і App Review Notes — у [docs/STORE_SUBMISSION.md](STORE_SUBMISSION.md).
- **Політика конфіденційності (HTTPS):** [https://tspitbull1.github.io/cardbase/privacy.html](https://tspitbull1.github.io/cardbase/privacy.html) ([PRIVACY_POLICY.md](../PRIVACY_POLICY.md)).

# 📱 Мобільні версії GuppyCard (Android та iPhone): Встановлення, Ліцензії та Порівняння

У репозиторії зібрано **два Android-варіанти** (їх можна встановити **поруч на одному телефоні** — різні `applicationId`) та **нативний iOS-додаток** для iPhone:

| Версія | Файл у Release `v0.1.0` | Package / Bundle ID | Особливості |
| :--- | :--- | :--- | :--- |
| **Варіант B — Android Native Kotlin** | `GuppyCard-Native-Android-v0.1.0.apk` | `com.guppylm.cardbase.nativeapp` | Ультралегкий (~2–3 МБ APK), **~5–15 МБ RAM** для віджета, **~20–40 МБ RAM / 0% CPU при вимкненому екрані** для живих шпалер. |
| **Варіант A — Android Tauri v2** | `GuppyCard-Tauri-Android-v0.1.0.apk` | `com.guppylm.widget` | Повний 3D-інтерфейс PixiJS + 15+ фільтрів + Конструктор колод (Standard / Expanded / GLC / Pre-release) **+ ті самі нативні віджет і живі шпалери**. |
| **iPhone / iPad (iOS 16+)** | `GuppyCard-iOS-v0.1.0-unsigned.ipa` | `com.guppylm.cardbase.ios` | Нативний SwiftUI + `WidgetKit` (Home Screen `Small/Medium/Large` + Lock Screen `Circular/Rectangular/Inline`) + `AppIntents` для автошпалер у Shortcuts + експорт у Фото для Photo Shuffle. |

---

## 🌐 Режим бази даних: Онлайн чи Локально на телефон

Усі мобільні версії **не роздувають інсталятор 68 МБ базою** — при першому запуску вони стартують у легкому **Онлайн-режимі**:
- **🌐 Онлайн-режим:** завантажує стиснутий каталог `cards_web.json.gz` (**4.65 МБ**) із GitHub Pages + підвантажує картинки карток із кешем на диску (`pokemontcg.io` → `assets.tcgdex.net`).
- **💾 Локальна SQLite БД (1 клік у додатку):** завантажує `guppylm_cards.db.gz` (**7.84 МБ**) і розпаковує повноцінну індексовану SQLite-базу (**68.46 МБ**) прямо на телефон — працює **100% офлайн** разом із кешованими картинками. У будь-який момент локальну БД можна видалити в 1 клік і повернутися в Онлайн-режим.

---

## 🖼️ Як увімкнути віджети (Home + Lock Screen) та Живі шпалери

### Android (Варіант A та Варіант B)
1. **Віджет (1×1 → на весь екран):**
   - У додатку натисніть **«🧩 Додати віджет на робочий стіл»** (або затисніть екран → *Віджети* → *GuppyCard*).
   - Затисніть доданий віджет і потягніть рамку від **1×1 комірки до повного екрана** — макет автоматично перемикається між компактним (`1×1`), середнім (`2×2`/`2×3`) та розширеним (картка + український текст + `🎲`/`⭐`/`⚙️`).
   - На Android 15+/16 (та пристроях із підтримкою Lock Screen Widgets / Good Lock) цей самий віджет доступний на **екрані блокування** (`widgetCategory="home_screen|keyguard"`).
2. **Анімовані живі шпалери (Home + Lock Screen):**
   - Натисніть **«🖼️ Встановити анімовані шпалери»** → оберіть **«Головний екран і екран блокування»**.
   - Шпалери автоматично читають фільтр і затримку перемикання (`10с`, `30с`, `1хв`, `5хв`, `15хв`, `1год` або *при розблокуванні*) і зупиняють рендер при вимкненому екрані (**0% CPU**).

### iPhone / iPad (iOS 16+)
1. **Віджети робочого столу й екрана блокування:** додайте віджет **GuppyCard Pokémon TCG** на екран блокування (*Circular / Rectangular / Inline*) або робочий стіл (*Small / Medium / Large*).
2. **Автозміна шпалер (обмеження Apple iOS):** Apple не дозволяє стороннім додаткам фонові Live Wallpapers, тому підтримуються два офіційні способи:
   - **Apple Shortcuts (таймер):** у додатку *«Швидкі команди» → Автоматизація* створіть дію за часом/фокусом: `Отримати наступну картку GuppyCard для шпалер` → `Змінити шпалери` (Екран блокування + Початковий екран).
   - **Photo Shuffle:** натисніть у GuppyCard *«📸 Зберегти 10 карток за фільтром у Фото»* та оберіть їх у системному *«Перемішуванні фото»*.

---

## 🔐 Ліцензії та підпис для безпечного встановлення

### 1. Android — Постійний Release Keystore (для Google Play та оновлень без перевстановлення)

За замовчуванням CI підписує тестові APK тимчасовим ключем (`ci-test`), щоб ви могли одразу встановити й протестувати обидва варіанти. Для продакшн-підпису та публікації в **Google Play** (одноразовий внесок $25):

```bash
keytool -genkeypair -v -keystore guppycard-release.jks -storetype PKCS12 \
  -alias guppycard -keyalg RSA -keysize 2048 -validity 10000 \
  -dname "CN=GuppyCard, OU=Cardbase, O=tspitbull1, C=UA"

base64 -w 0 guppycard-release.jks > keystore.b64
```

Додайте **4 секрети** в `GitHub → Settings → Secrets and variables → Actions`:
- `ANDROID_KEYSTORE_BASE64` — вміст `keystore.b64`
- `ANDROID_KEYSTORE_PASSWORD` — пароль сховища
- `ANDROID_KEY_ALIAS` — `guppycard`
- `ANDROID_KEY_PASSWORD` — пароль ключа

> ⚠️ **Ніколи не комітьте `.jks` у Git!** Після додавання секретів `build-mobile.yml` автоматично підписуватиме обидва APK вашим офіційним ключем.

### 2. iPhone / iOS — Підпис Apple та встановлення `.ipa`

Apple вимагає цифровий підпис для запуску будь-якого `.ipa` на реальному iPhone:
- **Безкоштовно (для особистого тестування, оновлення раз на 7 днів):**
  - Встановіть `GuppyCard-iOS-v0.1.0-unsigned.ipa` через **AltStore / SideStore / Sideloadly** (зі своїм Apple ID) або відкрийте `mobile/ios-native/` у **Xcode** (`xcodegen generate && open GuppyCardiOS.xcodeproj`), оберіть свій Personal Team і натисніть **Run** на підключеному iPhone.
- **Офіційно для всіх користувачів (TestFlight / App Store):**
  - Потрібен акаунт **Apple Developer Program ($99/рік)** із сертифікатом *Apple Distribution* (`.p12`) та Provisioning Profiles для `com.guppylm.cardbase.ios` і `com.guppylm.cardbase.ios.widgets` (з увімкненим App Group `group.com.guppylm.cardbase`).

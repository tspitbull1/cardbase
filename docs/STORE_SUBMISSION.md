# 🏪 Подача GuppyCard в Google Play та Apple App Store (Безпека, Сертифікати та Чекліст)

Цей документ містить готові відповіді для **Google Play Console** та **Apple App Store Connect**, зведену матрицю перевірки безпекових протоколів і сертифікатів, а також тексти для карток застосунків українською й англійською мовами.

---

## 1. Матриця відповідності безпеці та протоколам

| Вимога маркету | Android Native (Варіант B) | Android Tauri v2 (Варіант A) | iOS Native + WidgetKit |
| :--- | :---: | :---: | :---: |
| **Лише HTTPS / TLS 1.2+** | ✅ `usesCleartextTraffic="false"` + `network_security_config.xml` (лише системні CA) | ✅ `useHttpsScheme: true` + `usesCleartextTraffic="false"` + `network_security_config.xml` + CSP | ✅ `NSAppTransportSecurity: NSAllowsArbitraryLoads = false` (App + Widget) |
| **Target SDK / OS** | ✅ `compileSdk 35`, `targetSdk 35`, `minSdk 26` | ✅ `compileSdk 36`, `targetSdk 35`, `minSdk 26` | ✅ `iOS 16.0+` (Xcode 16 SDK) |
| **64-бітна архітектура** | ✅ Pure Kotlin/DEX (незалежний від ABI) | ✅ `arm64-v8a` (`aarch64`) + `armeabi-v7a` (`armv7`), `zipalign -P 16` (16 KB pages) | ✅ `arm64` |
| **Формат пакета для маркету** | ✅ Підписаний **`.aab`** (`bundleRelease`) + `.apk` | ✅ Підписаний **`.aab`** (`--aab`) + `.apk` | ✅ `GuppyCardApp.app` + `GuppyCardWidgets.appex` (`.ipa` / `.xcarchive`) |
| **Release-збірка без debug-прапорців** | ✅ `isMinifyEnabled = true`, R8 + перевірка `aapt2` у CI | ✅ R8 Release + ProGuard keep-правила + перевірка `aapt2` у CI | ✅ `Release` configuration + `CODE_SIGNING` для Archive |
| **Privacy Manifest / Backup Rules** | ✅ `data_extraction_rules.xml` + `backup_rules.xml` (виключено SQLite/кеш) | ✅ Ін'єкція `data_extraction_rules.xml` + `backup_rules.xml` | ✅ `PrivacyInfo.xcprivacy` у **обох** таргетах (`CA92.1`, `1C8F.1`, `C617.1`, `NSPrivacyTracking=false`) |
| **Export Compliance (Шифрування)** | — | — | ✅ `ITSAppUsesNonExemptEncryption = false` (лише стандартний OS TLS) |
| **Іконки та графіка** | ✅ Adaptive Icon (`mipmap-anydpi-v26` + `mdpi–xxxhdpi`) + Feature Graphic `1024×500` | ✅ Adaptive Icon (`mipmap-anydpi-v26` + `mdpi–xxxhdpi`) + Feature Graphic `1024×500` | ✅ `AppIcon-1024.png` (`1024×1024` RGB **без альфа-каналу**, проходить `ITMS-90717`) |
| **PendingIntent / Permissions** | ✅ Усі `PendingIntent` із `FLAG_IMMUTABLE`, мінімальні права | ✅ Усі `PendingIntent` із `FLAG_IMMUTABLE`, `useHttpsScheme: true` | ✅ `NSPhotoLibraryAddUsageDescription` (лише `addOnly`), App Group `group.com.guppylm.cardbase` |
| **Політика конфіденційності (HTTPS)** | ✅ Вбудована кнопка у додатку → `https://tspitbull1.github.io/cardbase/privacy.html` | ✅ Посилання на `privacy.html` | ✅ Вбудоване посилання у `ContentView` → `https://tspitbull1.github.io/cardbase/privacy.html` |

---

## 2. Google Play Console — Покрокова подача (Android)

### 2.1. Сертифікати та підпис (Play App Signing)
1. Згенеруйте постійний **Upload Keystore** (зберігайте резервну копію в надійному менеджері паролів, **ніколи не комітьте у Git**):
   ```bash
   keytool -genkeypair -v -keystore guppycard-upload.jks -storetype PKCS12 \
     -alias guppycard-upload -keyalg RSA -keysize 4096 -validity 10000 \
     -dname "CN=GuppyCard, OU=Mobile, O=GuppyCard Project, C=UA"
   base64 -w 0 guppycard-upload.jks > keystore.b64
   ```
2. Додайте 4 секрети в `GitHub → Settings → Secrets and variables → Actions`:
   - `ANDROID_KEYSTORE_BASE64`
   - `ANDROID_KEYSTORE_PASSWORD`
   - `ANDROID_KEY_ALIAS` (`guppycard-upload`)
   - `ANDROID_KEY_PASSWORD`
3. Запустіть workflow `Build Mobile Apps` → завантажте артефакт **`GuppyCard-Native-Android-AAB`** (`GuppyCard-Native-Android-v0.1.0.aab`) або **`GuppyCard-Tauri-Android-AAB`** (`GuppyCard-Tauri-Android-v0.1.0.aab`).
4. У Google Play Console увімкніть **Play App Signing** (рекомендовано Google) та завантажте підписаний `.aab`.

### 2.2. Обов'язкові поля Google Play Console
- **Privacy Policy URL:** `https://tspitbull1.github.io/cardbase/privacy.html`
- **App Access:** *All functionality is available without special access* (реєстрація та логін відсутні).
- **Ads:** *No, my app does not contain ads.*
- **Data Safety (Безпека даних):**
  - *Does your app collect or share any of the required user data types?* → **No**.
  - *Is all of the user data collected by your app encrypted in transit?* → **Yes** (лише HTTPS/TLS).
- **Content Rating (IARC):** категорія *Reference / Entertainment*, немає насильства, азартних ігор на реальні гроші, користувацького чату чи покупок → очікуваний рейтинг **PEGI 3 / Everyone**.
- **Target Audience:** `13+` (рекомендовано, щоб уникнути додаткової сертифікації *Designed for Families*, оскільки додаток є довідником/каталогом).
- **Foreground Service (`FOREGROUND_SERVICE_SPECIAL_USE`) Declaration:**
  - *Причина використання:* «Користувач може добровільно ввімкнути режим швидкого слайд-шоу (1, 2, 5 або 10 секунд) для віджета на робочому столі; стандартний `WorkManager` в Android обмежений мінімумом 15 хвилин. Сервіс показує постійне тихе сповіщення з кнопкою негайної зупинки та автоматично ставить таймер на паузу при вимкненому екрані (`ACTION_SCREEN_OFF`).»
  - *Порада:* Google Play Console може попросити коротке (15–30 с) відео екрана, де видно вибір таймера `5 с`, появу сповіщення та перемикання картки на віджеті.
- **Графіка Google Play:**
  - **App Icon (`512×512` PNG):** `public/icon-512.png`
  - **Feature Graphic (`1024×500` PNG):** `docs/assets/play-feature-graphic.png`
  - **Скріншоти телефону:** мінімум 2 скріншоти у форматі PNG/JPEG (можна взяти з CI артефакту `Emulator-QA-Screenshots-And-Logs` або з реального пристрою).

---

## 3. Apple App Store Connect — Покрокова подача (iPhone / iPad)

### 3.1. Сертифікати та Provisioning Profiles
Потрібен акаунт **Apple Developer Program** ($99/рік):
1. У [developer.apple.com/account](https://developer.apple.com/account) → **Identifiers**:
   - Створіть App Group: `group.com.guppylm.cardbase`
   - Зареєструйте App ID #1: `com.guppylm.cardbase.ios` (увімкніть capability **App Groups** → прив'яжіть `group.com.guppylm.cardbase`).
   - Зареєструйте App ID #2: `com.guppylm.cardbase.ios.widgets` (увімкніть capability **App Groups** → прив'яжіть `group.com.guppylm.cardbase`).
2. Створіть сертифікат **Apple Distribution** та два **App Store Provisioning Profiles** (для App і Widgets).
3. На Mac зберіть і завантажте архів через Xcode:
   ```bash
   cd mobile/ios-native
   xcodegen generate
   open GuppyCardiOS.xcodeproj
   ```
   У Xcode оберіть свою Team для обох таргетів (`GuppyCardApp` та `GuppyCardWidgets`) → **Product → Archive** → **Distribute App → App Store Connect**.

### 3.2. Обов'язкові поля App Store Connect
- **Privacy Policy URL:** `https://tspitbull1.github.io/cardbase/privacy.html`
- **Support URL:** `https://github.com/tspitbull1/cardbase/issues`
- **App Privacy (Nutrition Label):** оберіть **Data Not Collected** (відповідає `PrivacyInfo.xcprivacy` у обох таргетах).
- **Export Compliance:** автоматично заповнюється як *No* завдяки `ITSAppUsesNonExemptEncryption = false` у `Info.plist`.
- **App Review Notes (вставити в поле для рев'юера Apple):**
  ```text
  GuppyCard is an unofficial, non-commercial, open-source Ukrainian reference catalog for collectible trading cards.
  - No login or account is required.
  - Data Privacy: Zero user tracking, zero analytics, zero ads. PrivacyInfo.xcprivacy is bundled in both GuppyCardApp and GuppyCardWidgets.
  - Photo Library Add-Only permission (NSPhotoLibraryAddUsageDescription) is only requested when the user explicitly taps "Save 10 cards to Photos" to create an album for iOS Lock Screen Photo Shuffle.
  - App Group (group.com.guppylm.cardbase) is used solely to share local filter preferences and optional offline SQLite catalog between the app and its WidgetKit extension.
  - AppIntents (GetNextCardWallpaperIntent) integrates with Apple Shortcuts for user-initiated wallpaper updates.
  - Trademark disclaimer is shown inside the app and Privacy Policy: not affiliated with or endorsed by The Pokémon Company / Nintendo / Creatures / GAME FREAK.
  ```

---

## 4. Готові тексти для карток у маркетах (UA + EN)

### 🇺🇦 Українська
- **Назва (до 30 симв.):** `GuppyCard — Каталог TCG UA`
- **Короткий опис (до 80 симв.):** `Каталог 20 635+ карток українською, віджети 1×1→Full, шпалери та офлайн-база.`
- **Повний опис:**
  > GuppyCard — швидкий відкритий довідник і віджет для колекціонерів та гравців Pokémon TCG українською мовою.
  >
  > • 20 635+ карток з українським перекладом назв, атак, здібностей і правил.
  > • Адаптивні віджети для робочого столу й екрана блокування (від 1×1 до повного екрана) з фільтрами за стихією, типом, пошуком та «Обраним».
  > • Швидке автоперемикання карток (1 / 2 / 5 / 10 с, 15 хв+) із паузою при вимкненому екрані.
  > • Живі шпалери (Android) та інтеграція з Apple Shortcuts / Photo Shuffle (iOS).
  > • Легкий онлайн-режим (4.65 МБ) або 1-клік завантаження офлайн SQLite-бази на пристрій.
  > • Без реклами, без реєстрації та без збору персональних даних.
  >
  > Дисклеймер: GuppyCard є неофіційним некомерційним фан-проєктом і не пов'язаний із The Pokémon Company, Nintendo, Creatures Inc. чи GAME FREAK Inc.

### 🇬🇧 English
- **Title (≤30 chars):** `GuppyCard — TCG Catalog UA`
- **Short Description (≤80 chars):** `20,635+ TCG cards in Ukrainian with resizable widgets, wallpapers & offline DB.`
- **Full Description:**
  > GuppyCard is a lightweight, open-source Ukrainian reference catalog and home/lock screen widget for trading card collectors and players.
  >
  > • 20,635+ cards with Ukrainian translations of names, attacks, abilities, and rules.
  > • Adaptive resizable widgets (1×1 up to full-screen portrait/landscape) with element, card type, search, and favorites filters.
  > • Flexible card slideshow intervals with automatic screen-off pause to preserve battery.
  > • Animated Live Wallpaper on Android; Apple Shortcuts AppIntents & Photo Shuffle export on iOS.
  > • Lightweight Online mode (4.65 MB) or one-tap full offline SQLite catalog download.
  > • Zero ads, zero accounts, zero tracking.
  >
  > Disclaimer: GuppyCard is an unofficial, non-commercial open-source fan project and is not affiliated with, endorsed by, or sponsored by The Pokémon Company, Nintendo, Creatures Inc., or GAME FREAK Inc.

> ⚠️ **Важливо щодо прав інтелектуальної власності (IP Review):** для публікації в Google Play та Apple App Store використовуйте нейтральну власну графіку (як `docs/assets/play-feature-graphic.png` та `public/icon-512.png`), не використовуйте слово «Pokémon» як перше слово назви застосунку та завжди залишайте дисклеймер про неофіційний фан-проєкт.

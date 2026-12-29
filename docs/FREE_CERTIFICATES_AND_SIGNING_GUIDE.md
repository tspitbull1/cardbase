# Безкоштовна сертифікація та зняття попереджень безпеки (покрокова інструкція)

Цей посібник містить **усі безкоштовні офіційні способи** прибрати або звести до нуля застереження Windows SmartScreen, Microsoft Defender, Android Play Protect та браузерів для **GuppyCard Widget (`tspitbull1/cardbase`)**.

Уся технічна підготовка в репозиторії **вже виконана**:
- Створено обов’язковий [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md) із посиланнями в `README.md` та веб-версії.
- У CI додано криптографічні **GitHub SLSA Build Provenance Attestations** (`actions/attest-build-provenance@v2`) та файли **`SHA256SUMS-*.txt`** для всіх інсталяторів.
- У [`.github/workflows/build-installers.yml`](../.github/workflows/build-installers.yml) уже вбудовано автоматичний підпис Windows `.exe`/`.msi` через **SignPath Foundation** (активується одразу після додавання 3 секретів, без правки коду).

---

## 1. Windows — Безкоштовний сертифікат підпису коду в SignPath Foundation (головний крок для ПК!)

**SignPath Foundation** (офіційно рекомендований Microsoft Learn) видає **безкоштовні OV-сертифікати підпису Windows** для некомерційних Open Source проєктів із ліцензією MIT. Після підпису Windows перестає показувати *«Невідомий видавець»* і прибирає застереження SmartScreen.

### Перед подачею (1 хвилина)
1. Переконайтеся, що на вашому акаунті GitHub (`tspitbull1`) увімкнена **двофакторна автентифікація (2FA)**:  
   https://github.com/settings/security
2. Переконайтеся, що посилання відкриваються:
   - Репозиторій: `https://github.com/tspitbull1/cardbase`
   - Політика підпису: `https://github.com/tspitbull1/cardbase/blob/main/CODE_SIGNING_POLICY.md`
   - Політика конфіденційності: `https://tspitbull1.github.io/cardbase/privacy.html`

### Крок за кроком: заповнення заявки
1. Відкрийте сторінку подачі: **https://signpath.org/apply** (або https://signpath.org/ → кнопка **Apply for Free Code Signing**).
2. Заповніть форму (можна копіювати готовий текст англійською нижче):

| Поле форми | Що вставити |
|---|---|
| **Project Name** | `GuppyCard Widget (cardbase)` |
| **Project Website / Download Page** | `https://tspitbull1.github.io/cardbase/` |
| **Source Code Repository URL** | `https://github.com/tspitbull1/cardbase` |
| **Open Source License** | `MIT License` (`https://github.com/tspitbull1/cardbase/blob/main/LICENSE`) |
| **Code Signing Policy URL** | `https://github.com/tspitbull1/cardbase/blob/main/CODE_SIGNING_POLICY.md` |
| **Privacy Policy URL** | `https://tspitbull1.github.io/cardbase/privacy.html` |
| **Build System** | `GitHub Actions (GitHub-hosted runners only)` |
| **Artifacts to Sign** | `Windows NSIS installer (.exe) and MSI package (.msi) built by .github/workflows/build-installers.yml` |
| **Project Description** | `Open-source (MIT) non-commercial Ukrainian Pokémon TCG card knowledge base, deck builder, and 3D desktop widget built with Rust/Tauri v2 and TypeScript. Zero telemetry, zero ads, no proprietary components. Built exclusively on GitHub-hosted runners with SLSA build provenance attestations.` |

3. Надішліть заявку. Розгляд зазвичай триває від кількох днів до 2 тижнів (SignPath перевіряє саме відкритий репозиторій, паспорт/оплата не потрібні).

### Що зробити після схвалення SignPath (5 хвилин)
1. Встановіть GitHub App **SignPath** на репозиторій `tspitbull1/cardbase` (за посиланням із листа SignPath).
2. У кабінеті SignPath створіть проєкт (наприклад, `cardbase`), політику `release-signing` та API-токен для GitHub Actions.
3. Відкрийте **https://github.com/tspitbull1/cardbase/settings/secrets/actions** → **New repository secret** і додайте 3 секрети:
   - `SIGNPATH_API_TOKEN` — ваш API-токен із SignPath
   - `SIGNPATH_ORGANIZATION_ID` — ID вашої організації в SignPath
   - `SIGNPATH_PROJECT_SLUG` — slug проєкту в SignPath (наприклад, `cardbase`)
   - *(Опціонально)* `SIGNPATH_SIGNING_POLICY_SLUG` — якщо назва політики інша, ніж `release-signing`
   - *(Опціонально)* `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` — якщо назва конфігурації артефакта інша, ніж `default`
4. Запустіть вручну workflow **Build Cross-Platform Installers** у вкладці **Actions** → усі нові `.exe` та `.msi` почнуть підписуватись автоматично!

---

## 2. Windows — Подача файлів на перевірку в Microsoft Defender / SmartScreen (WDSI, безкоштовно)

Цей крок варто зробити **після кожного великого релізу** (а особливо після першої підписаної збірки SignPath), щоб зняти хибне спрацьовування Defender і прискорити накопичення довіри SmartScreen.

1. Скачайте актуальні файли зі сторінки релізу:  
   **https://github.com/tspitbull1/cardbase/releases/tag/v0.1.0**
   - `GuppyCard.Widget_0.1.0_x64-setup.exe`
   - `GuppyCard.Widget_0.1.0_x64_en-US.msi`
2. Відкрийте портал Microsoft Security Intelligence (режим розробника):  
   **https://www.microsoft.com/en-us/wdsi/filesubmission?persona=SoftwareDeveloper**
3. Увійдіть у свій безкоштовний акаунт Microsoft.
4. Заповніть форму (окремо для `.exe`, потім для `.msi`):
   - **Select the Microsoft security product:** оберіть **`Microsoft Defender SmartScreen`** (можна також продублювати з **`Microsoft Defender Antivirus`**).
   - **File to submit:** завантажте `GuppyCard.Widget_0.1.0_x64-setup.exe` (або `.msi`).
   - **What do you believe this file is?:** оберіть **`Incorrectly detected as malware/malicious`** / **`Should not be blocked`**.
   - **Company / Developer name:** `GuppyCard Open Source (tspitbull1)`
   - **Additional information (вставте готовий текст):**
     ```text
     Legitimate open-source (MIT) Tauri v2 / Rust desktop application: GuppyCard Widget (cardbase) — Ukrainian Pokémon TCG card catalog and 3D card viewer.
     Public source code: https://github.com/tspitbull1/cardbase
     Built automatically on GitHub-hosted Actions runners with GitHub SLSA Build Provenance attestations and public SHA-256 checksums.
     Contains zero telemetry, zero ads, and no malicious behavior. Please review and clear SmartScreen / Defender false-positive warnings.
     ```
5. Натисніть **Submit** — статус перевірки прийде на пошту (зазвичай 1–5 днів).

---

## 3. VirusTotal — Публічна перевірка репутації (безкоштовно, 2 хвилини)

Завантаження релізних файлів на VirusTotal підтверджує `0/70` чистоту для користувачів і пришвидшує обмін даними між антивірусами:
1. Відкрийте **https://www.virustotal.com/gui/home/upload**
2. Завантажте `GuppyCard.Widget_0.1.0_x64-setup.exe`, `GuppyCard.Widget_0.1.0_x64_en-US.msi` та `GuppyCard-Native-Android-v0.1.0.apk`.
3. Збережіть посилання на чисті звіти — їх можна додати в опис релізу GitHub.

---

## 4. Windows Winget — Безкоштовна публікація у стандартний менеджер пакетів Microsoft

Після того як реліз буде підписаний (або вже зараз для `.msi`/`.exe`), можна додати застосунок у **Microsoft Winget** (https://github.com/microsoft/winget-pkgs) — тоді на будь-якому Windows 10/11 програма ставиться однією командою без браузерних попереджень:

```powershell
winget install tspitbull1.GuppyCardWidget
```

Інструмент для створення PR за 1 хвилину: https://github.com/microsoft/winget-create (`wingetcreate new https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard.Widget_0.1.0_x64-setup.exe`).

---

## 5. Android — Постійний ключ підпису + безкоштовна публікація в F-Droid

### А. Створіть постійний ключ підпису Android (один раз, безкоштовно)
Зараз без секрету CI створює новий тимчасовий ключ на кожній збірці, через що Android і Play Protect щоразу бачать «новий невідомий додаток». Щоб закріпити **одного постійного видавця**:

1. Виконайте локально на ПК (потрібен Java `keytool`):
   ```bash
   keytool -genkeypair -v -keystore guppy-release.jks -storetype PKCS12 \
     -alias guppycard-release -keyalg RSA -keysize 2048 -validity 10000 \
     -dname "CN=GuppyCard UA, OU=Cardbase, O=tspitbull1, C=UA"
   ```
   *(Збережіть файл `guppy-release.jks` і пароль у надійному менеджері паролів! У репозиторій його НЕ додавайте!)*
2. Закодуйте файл у Base64:
   - Linux/macOS: `base64 -w 0 guppy-release.jks`
   - Windows PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("guppy-release.jks"))`
3. Додайте 4 секрети в **https://github.com/tspitbull1/cardbase/settings/secrets/actions**:
   - `ANDROID_KEYSTORE_BASE64` — рядок Base64 з кроку 2
   - `ANDROID_KEYSTORE_PASSWORD` — пароль сховища
   - `ANDROID_KEY_ALIAS` — `guppycard-release`
   - `ANDROID_KEY_PASSWORD` — пароль ключа

### Б. Безкоштовні каталоги IzzyOnDroid та F-Droid (0 попереджень для Open Source Android!)
Метадані магазинів (`fastlane/metadata/android/uk` і `en-US` з іконкою та Feature Graphic) **уже додані в репозиторій**.

1. **IzzyOnDroid (найшвидший — розгляд за 1–3 дні, 0 грн):**
   - Спочатку додайте постійний Android Keystore у GitHub Secrets (крок А вище), щоб підпис APK не змінювався.
   - Відкрийте **https://gitlab.com/IzzyOnDroid/repo/-/issues/new** → оберіть шаблон *App inclusion* → вкажіть `https://github.com/tspitbull1/cardbase` і файл `GuppyCard-Native-Android-v0.1.0.apk`.
2. **F-Droid (офіційний open-source каталог Android, сам збирає й підписує APK довіреним ключем F-Droid, 0 грн):**
   - Відкрийте **https://gitlab.com/fdroid/rfp/-/issues/new** (Request for Packaging).
   - Вкажіть:
     - **App Name:** `GuppyCard — Pokémon Картки UA`
     - **Source URL:** `https://github.com/tspitbull1/cardbase` (модуль `mobile/android-native`)
     - **License:** `MIT`
     - **Description:** `Ukrainian Pokémon TCG card knowledge base (20,635+ cards), Home Screen widgets (1x1 to full screen, 1-10s switching), and Live Wallpaper. Pure Kotlin, zero trackers, zero proprietary SDKs.`

---

## 6. iPhone / iPad (iOS) — Які є варіанти сертифікатів

На відміну від Windows і Android, Apple дозволяє ставити нативні `.ipa`-додатки без 7-денного перепідписання **лише через офіційний сертифікат Apple**:

| Спосіб для iPhone | Ціна | Попередження Apple / обмеження | Підходить коли |
| :--- | :---: | :--- | :--- |
| **Safari PWA** (`tspitbull1.github.io/cardbase`) | **0 грн** | **0 попереджень**, працює офлайн, без 7-денного ліміту *(але без нативних WidgetKit-віджетів)* | Найкраще для масових користувачів вже сьогодні |
| **Sideloadly / SideStore** (`.ipa`) | **0 грн** | Безкоштовний Apple ID підписує на 7 днів; потрібен 1-разовий «Довіряти розробнику» в Налаштуваннях *(SideStore оновлює підпис по Wi-Fi)* | Для ентузіастів, яким потрібні віджети безкоштовно |
| **Apple Developer Program (App Store / TestFlight)** | **\$99 / рік** | **0 попереджень**, офіційний підпис Apple, автооновлення, повний WidgetKit + AppIntents | Коли хочете повноцінний реліз в App Store (усі технічні вимоги вже пройдені — див. [STORE_SUBMISSION.md](STORE_SUBMISSION.md)) |

---

## 7. Миттєве встановлення на ПК, Android та iPhone БЕЗ жодних попереджень уже сьогодні (PWA)

Оскільки сайт працює на офіційному HTTPS-домені GitHub Pages (**https://tspitbull1.github.io/cardbase/**):
- **Windows / Linux (Chrome або Edge):** натисніть значок **«Встановити»** у правому кінці адресного рядка → програма встановиться як окремий додаток на робочий стіл **без SmartScreen і без антивірусних попереджень**.
- **iPhone / iPad (Safari):** натисніть **Поділитися (`⬆️`) → На екран «Додому»** → працює офлайн як нативний додаток **без App Store і без попереджень Apple**.
- **Android (Chrome):** меню `⋮` → **Додати на головний екран / Встановити додаток**.

---

## 8. Офіційні магазини та платні сертифікати (повне зняття попереджень)

- **Microsoft Store (Windows, безкоштовно для фізосіб у підтримуваних країнах або ~\$19 разово):** Microsoft підписує пакет власним довіреним сертифікатом — SmartScreen зникає з першого дня і програма з’являється в пошуку Windows! Реєстрація: https://partner.microsoft.com/dashboard.
- **Certum Open Source Code Signing (Windows, ~€25–49/рік, доступно з України):** найдешевший персональний OV-сертифікат для open-source ([certum.store](https://certum.store/open-source-code-signing-code.html)). Автопідпис уже вбудовано в `build-installers.yml` через секрети `WINDOWS_CERT_BASE64` та `WINDOWS_CERT_PASSWORD`.
- **Google Play Console (Android, \$25 разово):** Google Play App Signing повністю прибирає попередження «Невідомі джерела» та Play Protect. Підписані `.aab`-пакети вже збираються в CI; готовий чекліст заповнення — у [STORE_SUBMISSION.md](STORE_SUBMISSION.md).
- **Apple Developer Program (iOS App Store, \$99/рік):** єдиний офіційний сертифікат Apple для iPhone/iPad без 7-денного ліміту. Усі технічні вимоги (`PrivacyInfo.xcprivacy`, ATS, непрозора `1024×1024` іконка) вже перевіряються в CI.
- **Linux Flathub (0 грн):** офіційний каталог Linux-додатків (https://docs.flathub.org/docs/for-app-authors/submission), який автоматично підписує пакети GPG-ключем Flathub.


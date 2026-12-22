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

### Б. Безкоштовний каталог F-Droid (0 попереджень для Open Source Android!)
Якщо ви не хочете платити \$25 за Google Play, **F-Droid** публікує open-source Android-додатки **абсолютно безкоштовно**, сам збирає APK із вашого коду й підписує своїм довіреним ключем F-Droid:
1. Відкрийте **https://gitlab.com/fdroid/rfp/-/issues/new** (Request for Packaging).
2. Вкажіть:
   - **App Name:** `GuppyCard — Pokémon Картки UA`
   - **Source URL:** `https://github.com/tspitbull1/cardbase` (модуль `mobile/android-native`)
   - **License:** `MIT`
   - **Description:** `Ukrainian Pokémon TCG card knowledge base (20,635+ cards), Home Screen widgets (1x1 to full screen, 1-10s switching), and Live Wallpaper. Pure Kotlin, zero trackers, zero proprietary SDKs.`

---

## 6. Миттєве встановлення на ПК, Android та iPhone БЕЗ жодних попереджень уже сьогодні (PWA)

Оскільки сайт працює на офіційному HTTPS-домені GitHub Pages (**https://tspitbull1.github.io/cardbase/**):
- **Windows / Linux (Chrome або Edge):** натисніть значок **«Встановити»** у правому кінці адресного рядка → програма встановиться як окремий додаток на робочий стіл **без SmartScreen і без антивірусних попереджень**.
- **iPhone / iPad (Safari):** натисніть **Поділитися (`⬆️`) → На екран «Додому»** → працює офлайн як нативний додаток **без App Store і без попереджень Apple**.
- **Android (Chrome):** меню `⋮` → **Додати на головний екран / Встановити додаток**.

---

## 7. Платні альтернативи (якщо колись захочете власне ім’я видавця в усіх маркетах)

- **Windows персональний сертифікат із України:** [Certum Open Source Code Signing](https://certum.store/open-source-code-signing-code.html) (~€49/рік, підтримка додана в `build-installers.yml` через секрети `WINDOWS_CERT_BASE64` і `WINDOWS_CERT_PASSWORD`).
- **Google Play Console:** \$25 разово (підписані `.aab` пакети вже автоматично збираються в CI; готовий чекліст заповнення — у [STORE_SUBMISSION.md](STORE_SUBMISSION.md)).
- **Apple Developer Program (App Store iPhone/iPad):** \$99/рік (усі вимоги Apple — `PrivacyInfo.xcprivacy`, ATS, непрозора `1024×1024` іконка — уже пройдені й перевіряються в CI).

<div align="center">

<a href="https://tspitbull1.github.io/cardbase/">
  <img src="docs/assets/social-preview.png" alt="Pokémon Картки українською — база знань 20 635+ оригінальних карток TCG, ціни, правила, 3D-віджет для Web, Windows, Linux, Android та iOS" width="100%" />
</a>

# 🃏 Pokémon Картки українською — База знань та 3D-віджет (`cardbase`)

**Величезна база знань (20 635+ оригінальних фізичних друкованих карток Pokémon TCG): повний український переклад, ринкові ціни, правила гри, конструктор колод, 3D анімований віджет і живі шпалери — для Web/PWA, Windows, Linux, Android та iPhone (iOS) із сертифікатами безпеки**

*Ukrainian Pokémon TCG knowledge base (20,635+ original printed cards): full UA translation, market prices, rules, deck builder, animated 3D widget & live wallpapers across Web/PWA, Windows, Linux, Android & iOS (HTTPS/TLS, Zero-Tracking, PrivacyInfo, Play AAB & App Store ready).*

[![Build Mobile Apps](https://github.com/tspitbull1/cardbase/actions/workflows/build-mobile.yml/badge.svg)](https://github.com/tspitbull1/cardbase/actions/workflows/build-mobile.yml)
[![Build Installers](https://github.com/tspitbull1/cardbase/actions/workflows/build-installers.yml/badge.svg)](https://github.com/tspitbull1/cardbase/actions/workflows/build-installers.yml)
[![Deploy Web & PWA](https://github.com/tspitbull1/cardbase/actions/workflows/deploy-pages.yml/badge.svg)](https://github.com/tspitbull1/cardbase/actions/workflows/deploy-pages.yml)
![Platform](https://img.shields.io/badge/Platform-Web%20%7C%20Windows%20%7C%20Linux%20%7C%20Android%20%7C%20iOS-0284c7?style=flat-square)
![Tauri](https://img.shields.io/badge/Tauri-v2-FFC131?style=flat-square&logo=tauri&logoColor=black)
![Rust](https://img.shields.io/badge/Backend-Rust%20%2B%20SQLite-DEA584?style=flat-square&logo=rust&logoColor=black)
![License](https://img.shields.io/badge/License-MIT-10b981?style=flat-square)

<p>
  <a href="https://tspitbull1.github.io/cardbase/"><strong>🌐 Відкрити Web / PWA онлайн</strong></a>
  &nbsp;•&nbsp;
  <a href="https://github.com/tspitbull1/cardbase/releases/latest"><strong>⬇️ Завантажити v0.1.0</strong></a>
  &nbsp;•&nbsp;
  <a href="docs/FREE_CERTIFICATES_AND_SIGNING_GUIDE.md"><strong>🔐 Сертифікати та підпис</strong></a>
  &nbsp;•&nbsp;
  <a href="docs/STORE_SUBMISSION.md"><strong>🏪 Google Play &amp; App Store</strong></a>
  &nbsp;•&nbsp;
  <a href="docs/PROMOTION_AND_LAUNCH_PLAN.md"><strong>🚀 План запуску / Promo Kit</strong></a>
  &nbsp;•&nbsp;
  <a href="SECURITY.md"><strong>🛡️ Безпека</strong></a>
  &nbsp;•&nbsp;
  <a href="PRIVACY_POLICY.md"><strong>🔒 Конфіденційність</strong></a>
</p>

</div>

---

## 🌐 Веб-версія (Web / PWA)

Працює миттєво на комп'ютерах і смартфонах за посиланням **[tspitbull1.github.io/cardbase](https://tspitbull1.github.io/cardbase/)**:
- Встановлюється як окремий додаток через **«Встановити додаток» / «На екран»** у Chrome, Edge або Safari (Service Worker `guppycard-pwa-v6` + кеш каталогу в **IndexedDB**).
- Завантажує стиснутий каталог `cards_web.json.gz` (**4.65 МБ**, −90% трафіку), підтягує курс USD → UAH від **НБУ** та зберігає «Обране ⭐» локально.

---

## 📱 Мобільні версії: Android та iPhone (Віджети + Живі шпалери)

Обидва Android-варіанти мають різні `applicationId` (встановлюються **одночасно** для порівняння), працюють у легкому **Онлайн-режимі (4.65 МБ)** або дозволяють у **1 клік завантажити локальну SQLite БД (7.84 МБ → 68.46 МБ)** прямо на смартфон:

| Версія | Платформа | Можливості та перевірка | Завантажити |
| :--- | :--- | :--- | :--- |
| **⚡ Варіант B — Native Kotlin** | Android 8+ (`API 26–35`) | Ультралегкий APK (**2.09 MiB**, `57.3 МБ PSS` в Android 14 емуляторі), 4-рівневий масштабований віджет Home/Lock (`1×1 → Full`, окремий портретний макет), швидке перемикання `1 / 2 / 5 / 10 с`, живі шпалери (0% CPU при вимкненому екрані) | [`GuppyCard-Native-Android-v0.1.0.apk`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard-Native-Android-v0.1.0.apk) |
| **🃏 Варіант A — Tauri v2 Mobile** | Android 8+ (`aarch64` + `armv7`) | Повний 3D PixiJS (**25.43 MiB**, `83.3 МБ PSS` в емуляторі) + 15+ фільтрів + Конструктор колод + вбудований каталог `cards_web.json.gz` + нативні віджет і живі шпалери | [`GuppyCard-Tauri-Android-v0.1.0.apk`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard-Tauri-Android-v0.1.0.apk) |
| **🍎 Native SwiftUI + WidgetKit** | iPhone / iPad (`iOS 16+`) | Home + Lock Screen віджети (**0.52 MiB**, `Small/Medium/Large` + `Circular/Rectangular/Inline`), `PrivacyInfo.xcprivacy`, Apple Shortcuts `AppIntent` для автошпалер та експорт у Photo Shuffle | [`GuppyCard-iOS-v0.1.0-unsigned.ipa`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard-iOS-v0.1.0-unsigned.ipa)<br>[📖 Покрокова інструкція iPhone](docs/IPHONE_INSTALL_GUIDE.md) • [🌐 Веб-гайд](https://tspitbull1.github.io/cardbase/iphone-install.html) |

🍎 **Покрокова інструкція встановлення на iPhone (Safari PWA / Sideloadly / SideStore):** [docs/IPHONE_INSTALL_GUIDE.md](docs/IPHONE_INSTALL_GUIDE.md) • [https://tspitbull1.github.io/cardbase/iphone-install.html](https://tspitbull1.github.io/cardbase/iphone-install.html)  
📘 **Встановлення, підпис і шпалери (Android + iOS):** [docs/MOBILE_SIGNING_AND_INSTALL.md](docs/MOBILE_SIGNING_AND_INSTALL.md)  
🏪 **Безпека, сертифікати, `.aab` та чекліст подачі в Google Play і App Store:** [docs/STORE_SUBMISSION.md](docs/STORE_SUBMISSION.md)

---

## ⬇️ Десктопні версії (Windows та Linux — v0.1.0)

Усі пакети автоматично збираються в GitHub Actions із вбудованою офлайн SQLite-базою та публікуються у [GitHub Releases](https://github.com/tspitbull1/cardbase/releases/tag/v0.1.0):

| Платформа | Формат | Розмір | Посилання |
| :--- | :--- | ---: | :--- |
| **🪟 Windows (64-bit)** | NSIS інсталятор `.exe` | 6.70 MiB | [`GuppyCard.Widget_0.1.0_x64-setup.exe`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard.Widget_0.1.0_x64-setup.exe) |
| **🪟 Windows (64-bit)** | MSI пакет `.msi` | 12.15 MiB | [`GuppyCard.Widget_0.1.0_x64_en-US.msi`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard.Widget_0.1.0_x64_en-US.msi) |
| **🐧 Linux (Ubuntu / Debian)** | Пакет `.deb` | 12.15 MiB | [`GuppyCard.Widget_0.1.0_amd64.deb`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard.Widget_0.1.0_amd64.deb) |
| **🐧 Linux (Fedora / RHEL)** | Пакет `.rpm` | 12.15 MiB | [`GuppyCard.Widget-0.1.0-1.x86_64.rpm`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard.Widget-0.1.0-1.x86_64.rpm) |
| **🐧 Linux (Portable)** | `.AppImage` | 86.10 MiB | [`GuppyCard.Widget_0.1.0_amd64.AppImage`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard.Widget_0.1.0_amd64.AppImage) |

> **💡 Windows:** якщо SmartScreen покаже попередження для непідписаного білду, натисніть **«Докладніше» (More info)** → **«Виконати в будь-якому разі» (Run anyway)**.

---

## ✨ Можливості

- **🇺🇦 Повна база 20 635 карток українською** — назви, атаки, здібності, правила, еволюції, сети, ілюстратори та текст із Покедексу.
- **🃏 Конструктор колод за офіційними правилами** — генерація колод для **Standard (60)**, **Expanded (60)**, **Unlimited (60)**, **GLC / Gym Leader Challenge (60, 1 стихія, Singleton ×1, без Rule Box)** та **Pre-release (40)** із контролем 4 копій і лімітів ACE SPEC / Radiant / Prism Star / Gold Star.
- **🔍 Миттєвий Unicode-пошук та 15+ фільтрів** — регістронезалежний пошук українською й англійською (`пікачу`, `ПІКАЧУ`, `чаріз`, `професор дуб`, ID, номер), фільтри за сетами, ерами, стихією, рідкістю, фойлом, стадією, Покедексом, регуляцією та легальністю.
- **💱 Ринкові ціни та курс НБУ** — ціни в UAH (синхронізація за курсом НБУ раз на 24 години) та котирування **TCGplayer / Cardmarket**.
- **🎴 Інтерактивна 3D-картка (PixiJS + GSAP)** — плавний переворот по кліку, голографічний відблиск, слайд-шоу (`1 / 2 / 5 / 10 с`) і масштабування (`25% – 200%`).
- **🔒 Приватність та безпека** — 0 реклами, 0 трекерів, 0 збору даних; строгий HTTPS (`cleartextTrafficPermitted="false"` на Android, `NSAllowsArbitraryLoads=false` та `PrivacyInfo.xcprivacy` на iOS, посилений CSP у Tauri).

---

## 🧭 Інтерфейс та керування

<details>
<summary><b>📸 Переглянути скріншот і гайд по елементах інтерфейсу</b></summary>

<p align="center">
  <img src="docs/widget-preview.png" alt="Приклад 3D-картки у GuppyCard Widget" width="360" />
</p>

![Гайд по інтерфейсу GuppyCard Widget](docs/ui-guide.jpg)

</details>

| Елемент панелі | Дія |
| :--- | :--- |
| **Покебол (зліва)** | Згорнути / розгорнути верхню панель |
| **Замок (`🔒` — лише десктоп)** | Закріпити вікно поверх усіх вікон (*Always on Top*) |
| **Пошук (`🔍 Пошук...`)** | Швидкий пошук українською / англійською / за ID чи номером |
| **Фільтр (`🌪️`)** | Розширені фільтри, сортування та колекція «Обране» |
| **Формати (кольоровий Покебол)** | Правила форматів Pokémon TCG та генератор колод |
| **Текст (`📜` / `🔒 Текст`)** | 3 режими панелі перекладу: звичайний → розгорнутий → прихований |
| **Інфо (`ℹ️ Інфо`)** | Повні метадані, еволюція, бойова матриця, ціни, керування офлайн-кешем |
| **Кубик (`🎲` або `Space`)** | Випадкова картка (або наступна картка зі згенерованої колоди) |
| **Зум (`🔍 100%`)** | Масштаб 3D-картки (`25% – 200%`) |
| **Таймер (`⏱️`)** | Слайд-шоу: вимк. / 1 с / 2 с / 5 с / 10 с |
| **Кнопки вікна (`🗕` / `🗖` / `✕`)** | Згорнути, на весь екран / відновити, закрити (десктоп) |

**Перевернути картку:** лівий клік / дотик по картці.

---

## 🏗️ Архітектура та оптимізація

- **Frontend:** TypeScript, Vite 8, PixiJS 8, GSAP, адаптивний `#hud-shell` (360px+), стиснутий каталог (`cards_web.json.gz` + `DecompressionStream` + IndexedDB), PWA Service Worker (`guppycard-pwa-v6`), фолбек зображень **Pokémon TCG CDN → TCGdex CDN/API**.
- **Desktop Backend:** Tauri v2 (із посиленим CSP), Rust (edition 2024), `rusqlite` (`DbState` + WAL + `busy_timeout` + 10 індексів + явні 53 колонки без `SELECT *`), `reqwest` (`rustls`), `tokio`.
- **Mobile:** Android Native (Kotlin + `JsonReader` + `WorkManager` + `WidgetFastSwitchService` + `WallpaperService`), Android Tauri v2 (`aarch64` + `armv7` + `.aab`), iOS Native (SwiftUI + `WidgetKit` + `AppIntents` + `libsqlite3`).
- **CI/CD:** GitHub Actions — автодеплой Web/PWA, збірки Windows/Linux (`cargo test`), Android `.apk` + `.aab`, iOS `.ipa`, автоматична перевірка безпекових маніфестів і живий тест обох Android APK на **Android 14 (API 34 KVM)** емуляторі.
- **Спільнота:** обговорення й Q&A у [GitHub Discussions](https://github.com/tspitbull1/cardbase/discussions), правила участі у [CONTRIBUTING.md](CONTRIBUTING.md).

| Ресурс | Розмір після оптимізації |
| :--- | ---: |
| `guppylm_cards.db` (розпакована SQLite, 53 колонки) | **68.46 МБ** *(було 105.19 МБ, −35%)* |
| `guppylm_cards.db.gz` (у репозиторії) | **7.84 МБ** *(було 10.06 МБ, −22%)* |
| `public/cards_web.json.gz` (20 635 карток + `tcgdex_pricing`) | **4.65 МБ** *(було 48.37 МБ JSON, −90%)* |
| Сорочка картки (`card_back.webp`) | **60 КБ** *(було 900 КБ PNG, −93%)* |

---

## 📂 Структура проєкту

```text
cardbase/
├── src/                         # Фронтенд 3D-переглядача (TypeScript, PixiJS, GSAP, веб-міст)
├── public/                      # Web/PWA ресурси (cards_web.json.gz, sw.js, manifest.json, robots.txt, sitemap.xml, og-preview.png, iphone-install.html, privacy.html)
├── src-tauri/                   # Rust-бекенд Tauri v2, SQLite-база (guppylm_cards.db.gz), CSP та іконки
├── mobile/
│   ├── android-native/          # Варіант B: нативний Kotlin-додаток, 4-рівневі віджети (1×1→Full), живі шпалери
│   ├── tauri-android-extras/    # Скрипт ін'єкції віджетів, шпалер, R8 та network_security_config у Tauri Android
│   └── ios-native/              # iPhone/iPad: SwiftUI + WidgetKit + AppIntents + PrivacyInfo.xcprivacy
├── fastlane/metadata/android/   # Локалізовані метадані (uk, en-US), іконка та Feature Graphic для F-Droid / IzzyOnDroid / Google Play
├── docs/                        # Документація (PROMOTION_AND_LAUNCH_PLAN.md, FREE_CERTIFICATES_AND_SIGNING_GUIDE.md, IPHONE_INSTALL_GUIDE.md, STORE_SUBMISSION.md) та банери
├── .github/                     # CI/CD workflows (Web/PWA, Windows/Linux, Android/iOS + Emulator QA) та шаблони Issue
├── SECURITY.md                  # Політика безпеки та SLSA-верифікація релізів
├── CODE_SIGNING_POLICY.md       # Політика підпису коду (SignPath Foundation + SLSA + SHA-256)
├── PRIVACY_POLICY.md            # Двомовна політика конфіденційності (UK/EN)
├── CHANGELOG.md                 # Історія змін і метрики оптимізації
└── CONTRIBUTING.md              # Правила внеску та стандарти перекладу
```

---

## 🛠️ Локальна збірка та тести

```bash
git clone https://github.com/tspitbull1/cardbase.git
cd cardbase
npm install
gunzip -kf src-tauri/resources/guppylm_cards.db.gz

# Фронтенд і TypeScript
npm run build

# Модульні тести Rust-бекенду (Linux: libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev)
cargo test --manifest-path src-tauri/Cargo.toml

# Модульні тести та Release-збірка Android Native
gradle -p mobile/android-native testDebugUnitTest assembleRelease bundleRelease --no-daemon

# Запуск десктопної dev-версії
npm run tauri dev
```

### Шляхи локальних даних (десктоп)
- **Windows:** `%APPDATA%\com.guppylm.widget\guppylm_cards.db`
- **Linux:** `~/.local/share/com.guppylm.widget/guppylm_cards.db`
- Опціональні змінні середовища: `GUPPY_DB_PATH` (власний шлях до SQLite БД), `GUPPY_IMAGES_DIR` (локальна папка зображень `{card_id}.png/.webp/.jpg`).

---

## 🔒 Конфіденційність, дисклеймер та ліцензія

- **Політика конфіденційності:** [PRIVACY_POLICY.md](PRIVACY_POLICY.md) • [https://tspitbull1.github.io/cardbase/privacy.html](https://tspitbull1.github.io/cardbase/privacy.html)
- **Code signing policy:** [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md) — криптографічні **GitHub SLSA Build Provenance Attestations** + `SHA256SUMS` для всіх релізів; підготовлено безкоштовний підпис Windows через [SignPath.io](https://signpath.io/) / [SignPath Foundation](https://signpath.org/) (інструкція налаштування: [docs/FREE_CERTIFICATES_AND_SIGNING_GUIDE.md](docs/FREE_CERTIFICATES_AND_SIGNING_GUIDE.md)).
- **Дисклеймер:** GuppyCard Widget є неофіційним відкритим некомерційним фан-проєктом і не пов'язаний із The Pokémon Company, Nintendo, Creatures Inc. чи GAME FREAK Inc. Усі назви та зображення карток належать їхнім законним власникам.
- **Ліцензія:** код проєкту поширюється під ліцензією [MIT](LICENSE).

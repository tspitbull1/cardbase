<div align="center">

# 🃏 GuppyCard Widget (cardbase)

**3D-переглядач, український переклад 20 635+ карток Pokémon TCG та конструктор колод — у браузері (PWA), на Windows і Linux**

*Cross-platform 3D Pokémon TCG card viewer, Ukrainian translation database (20,635+ cards), and rule-compliant deck builder built with Tauri v2, Rust, SQLite, PixiJS & TypeScript.*

[![Build Installers](https://github.com/tspitbull1/cardbase/actions/workflows/build-installers.yml/badge.svg)](https://github.com/tspitbull1/cardbase/actions/workflows/build-installers.yml)
[![Deploy Web & PWA](https://github.com/tspitbull1/cardbase/actions/workflows/deploy-pages.yml/badge.svg)](https://github.com/tspitbull1/cardbase/actions/workflows/deploy-pages.yml)
![Platform](https://img.shields.io/badge/Platform-Web%20%7C%20Windows%20%7C%20Linux-0284c7?style=flat-square)
![Tauri](https://img.shields.io/badge/Tauri-v2-FFC131?style=flat-square&logo=tauri&logoColor=black)
![Rust](https://img.shields.io/badge/Backend-Rust%20%2B%20SQLite-DEA584?style=flat-square&logo=rust&logoColor=black)
![License](https://img.shields.io/badge/License-MIT-10b981?style=flat-square)
[![Підтримати автора](https://img.shields.io/badge/☕_Підтримати_автора-Monobank-111827?style=flat-square&logo=buymeacoffee&logoColor=white)](https://send.monobank.ua/jar/7ZLZQoxhi9)

<p>
  <a href="https://tspitbull1.github.io/cardbase/"><strong>🌐 Відкрити Web / PWA онлайн</strong></a>
  &nbsp;•&nbsp;
  <a href="https://github.com/tspitbull1/cardbase/releases/tag/v0.1.0"><strong>⬇️ Завантажити інсталятори v0.1.0</strong></a>
  &nbsp;•&nbsp;
  <a href="CHANGELOG.md"><strong>📋 Changelog</strong></a>
</p>

<img src="docs/widget-preview.png" alt="GuppyCard Widget — 3D Pokémon TCG Card Viewer українською" width="420" />

</div>

---

## 🌐 Запустити онлайн (Web / PWA)

👉 **[https://tspitbull1.github.io/cardbase/](https://tspitbull1.github.io/cardbase/)**

- Працює на комп'ютерах та смартфонах без встановлення.
- Підтримує встановлення як окремого додатку через **«Встановити додаток» / «На екран»** у Chrome, Edge або Safari.
- Автоматично підтягує актуальний курс USD → UAH від **НБУ** та зберігає колекцію «Обране ⭐» локально.

---

## ⬇️ Завантаження десктопної версії (v0.1.0)

Усі білди автоматично збираються в GitHub Actions і публікуються у [GitHub Releases](https://github.com/tspitbull1/cardbase/releases/tag/v0.1.0):

| Платформа | Формат | Посилання |
| :--- | :--- | :--- |
| **🪟 Windows (64-bit)** | NSIS інсталятор `.exe` | [`GuppyCard.Widget_0.1.0_x64-setup.exe`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard.Widget_0.1.0_x64-setup.exe) |
| **🪟 Windows (64-bit)** | MSI пакет `.msi` | [`GuppyCard.Widget_0.1.0_x64_en-US.msi`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard.Widget_0.1.0_x64_en-US.msi) |
| **🐧 Linux (Ubuntu / Debian)** | Пакет `.deb` | [`GuppyCard.Widget_0.1.0_amd64.deb`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard.Widget_0.1.0_amd64.deb) |
| **🐧 Linux (Portable)** | `.AppImage` | [`GuppyCard.Widget_0.1.0_amd64.AppImage`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard.Widget_0.1.0_amd64.AppImage) |
| **🐧 Linux (Fedora / RHEL)** | Пакет `.rpm` | [`GuppyCard.Widget-0.1.0-1.x86_64.rpm`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard.Widget-0.1.0-1.x86_64.rpm) |

> **💡 Підказка для Windows:** Якщо SmartScreen покаже попередження, натисніть **«Докладніше» (More info)** → **«Виконати в будь-якому разі» (Run anyway)**.

---

## 📱 Мобільні версії: Android та iPhone (Віджети + Живі шпалери)

Обидва Android-варіанти мають різні ідентифікатори пакетів і можуть встановлюватися **одночасно** для порівняння. Підтримують **Онлайн-режим (4.65 МБ)** або **1-клік завантаження локальної SQLite БД (7.84 МБ → 68 МБ)** прямо на смартфон:

| Версія | Платформа | Можливості | Посилання |
| :--- | :--- | :--- | :--- |
| **⚡ Варіант B — Native Kotlin** | Android 8+ | Ультралегкий APK (~2–3 МБ), масштабований віджет Home/Lock (`1×1 → Full`), живі шпалери `WallpaperService` (0% CPU при вимкненому екрані) | [`GuppyCard-Native-Android-v0.1.0.apk`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard-Native-Android-v0.1.0.apk) |
| **🃏 Варіант A — Tauri v2 Mobile** | Android 8+ | Повний 3D PixiJS + 15+ фільтрів + Конструктор колод + нативні віджет і живі шпалери | [`GuppyCard-Tauri-Android-v0.1.0.apk`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard-Tauri-Android-v0.1.0.apk) |
| **🍎 Native SwiftUI + WidgetKit** | iPhone / iPad (iOS 16+) | Home + Lock Screen віджети (`Small/Medium/Large` + `Circular/Rectangular/Inline`), Shortcuts `AppIntent` для автошпалер та Photo Shuffle | [`GuppyCard-iOS-v0.1.0-unsigned.ipa`](https://github.com/tspitbull1/cardbase/releases/download/v0.1.0/GuppyCard-iOS-v0.1.0-unsigned.ipa) |

📘 **Детальна інструкція з підпису (Google Play Keystore / Apple Developer / AltStore) та налаштування шпалер:** [docs/MOBILE_SIGNING_AND_INSTALL.md](docs/MOBILE_SIGNING_AND_INSTALL.md)

---

## ✨ Можливості

- **🇺🇦 Повна база 20 635 карток українською** — назви, атаки, здібності, описи правил, еволюційні ланцюжки, сети, ілюстратори та текст із Покедексу.
- **🃏 Конструктор колод за офіційними правилами** — генерація колод для форматів **Standard (60)**, **Expanded (60)**, **Unlimited (60)**, **GLC / Gym Leader Challenge (60, 1 стихія, Singleton ×1, без Rule Box)** та **Pre-release (40)** з урахуванням ліміту 4 копій, ACE SPEC / Radiant / Prism Star / Gold Star і пріоритету обраних карток.
- **🔍 Миттєвий Unicode-пошук та 15+ фільтрів** — регістронезалежний пошук українською й англійською (`пікачу`, `ПІКАЧУ`, `чаріз`, `професор дуб`, ID, номер), фільтрація за сетами, ерами, стихією, рідкістю, фойлом, стадією, варіантом друку, номером Покедексу, маркуванням регуляції, легальністю та ігровими правилами.
- **💱 Ринкові ціни та курс НБУ (Offline-First)** — ціни в UAH (синхронізуються за курсом НБУ раз на 24 години) та котирування **TCGplayer / Cardmarket** за варіантами друку.
- **🎴 Інтерактивна 3D-картка (PixiJS + GSAP)** — плавний переворот по кліку, ефект відблиску, слайд-шоу (1 / 2 / 5 / 10 с) і незалежне масштабування картки та тексту (`25% – 200%`).
- **💾 Офлайн-робота** — вбудована індексована SQLite-база на десктопі + опціональне 4-потокове завантаження зображень на диск; Service Worker (PWA) кеш у веб-версії.

---

## 🧭 Інтерфейс та керування

![Гайд по інтерфейсу GuppyCard Widget](docs/ui-guide.jpg)

| Елемент панелі | Дія |
| :--- | :--- |
| **Покебол (зліва)** | Згорнути / розгорнути верхню панель |
| **Замок (`🔒` — лише десктоп)** | Закріпити вікно поверх усіх вікон (*Always on Top*) |
| **Пошук (`🔍 Пошук...`)** | Швидкий пошук українською / англійською / за ID чи номером |
| **Фільтр (`🌪️`)** | Розширене вікно фільтрів, сортування та колекції «Обране» |
| **Формати (кольоровий Покебол)** | Правила форматів Pokémon TCG та генератор колод |
| **Текст (`📜` / `🔒 Текст`)** | 3 режими панелі перекладу: звичайний → розгорнутий → прихований |
| **Інфо (`ℹ️ Інфо`)** | Повні метадані, еволюція, бойова матриця, TCGplayer/Cardmarket ціни, керування офлайн-кешем |
| **Кубик (`🎲` або `Space`)** | Випадкова картка (або наступна картка зі згенерованої колоди) |
| **Зум (`🔍 100%`)** | Масштаб 3D-картки (`25% – 200%`) |
| **Таймер (`⏱️`)** | Слайд-шоу: вимк. / 1 с / 2 с / 5 с / 10 с |
| **Кнопки вікна (`🗕` / `🗖` / `✕`)** | Згорнути, на весь екран / відновити, закрити |

**Перевернути картку:** лівий клік по картці.

---

## 🏗️ Стек технологій та оптимізація

- **Frontend:** TypeScript, Vite 8, PixiJS 8, GSAP, адаптивний CSS (`#hud-shell`, 360px+), стиснутий веб-каталог (`cards_web.json.gz` + `DecompressionStream` + IndexedDB), PWA Service Worker (`guppycard-pwa-v3`), фолбек зображень **Pokémon TCG CDN → TCGdex CDN/API**.
- **Desktop Backend:** Tauri v2 (із посиленим CSP), Rust (edition 2024), `rusqlite` (кероване з'єднання `DbState` + WAL + `busy_timeout` + 10 індексів + явні колонки без `SELECT *`), `reqwest` (rustls), `tokio`.
- **CI/CD:** GitHub Actions (v7/v6/v5 + `Swatinem/rust-cache@v2`) — автодеплой Web/PWA на GitHub Pages, кросплатформна збірка Windows (`.exe`, `.msi`) та Linux (`.deb`, `.rpm`, `.AppImage`) + запуск `cargo test`.
- **Спільнота:** обговорення й Q&A у [GitHub Discussions](https://github.com/tspitbull1/cardbase/discussions), правила участі у [CONTRIBUTING.md](CONTRIBUTING.md).

| Ресурс | Розмір (після повної оптимізації) |
| :--- | ---: |
| `guppylm_cards.db` (розпакована SQLite, 53 колонки) | **68.46 МБ** *(було 105.19 МБ, −35%)* |
| `guppylm_cards.db.gz` (у репозиторії) | **7.84 МБ** *(було 10.06 МБ, −22%)* |
| `public/cards_web.json.gz` (20 635 карток + `tcgdex_pricing`) | **4.65 МБ** *(було 48.37 МБ JSON, −90%)* |
| Сорочка картки (`card_back.webp`) | **60 КБ** *(було 900 КБ PNG, −93%)* |

---

## 🛠️ Локальна збірка та тести

```bash
git clone https://github.com/tspitbull1/cardbase.git
cd cardbase
npm install
gunzip -kf src-tauri/resources/guppylm_cards.db.gz

# Перевірка фронтенду та production-збірка
npm run build

# Модульні тести Rust-бекенду (Linux: потрібні libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev)
cargo test --manifest-path src-tauri/Cargo.toml

# Запуск десктопної dev-версії
npm run tauri dev
```

### Шляхи зберігання даних
Після першого запуску база розгортається у профіль користувача та автоматично оновлюється при нових версіях із збереженням списку **Обраного ⭐**:
- **Windows:** `%APPDATA%\com.guppylm.widget\guppylm_cards.db`
- **Linux:** `~/.local/share/com.guppylm.widget/guppylm_cards.db`
- Опціональні змінні середовища: `GUPPY_DB_PATH` (власний шлях до SQLite БД), `GUPPY_IMAGES_DIR` (власна локальна папка з зображеннями `{card_id}.png/.webp/.jpg`).

---

<details>
<summary><b>☕ Підтримати розвиток українського проєкту (Банка Monobank та реквізити)</b></summary>

* 🔗 **Посилання на Банку:** [send.monobank.ua/jar/7ZLZQoxhi9](https://send.monobank.ua/jar/7ZLZQoxhi9)
* 💳 **Номер картки Банки:** `4874 1000 3558 2223`
* 🏦 **IBAN («УКРАЇНСЬКИЙ КОНТЕНТ»):** `UA163220010000026200386699606`
* 🆔 **ІПН / ЄДРПОУ:** `3403609419`
* 📝 **Призначення платежу:** `Поповнення рахунку Банки`

</details>

## 📄 Ліцензія

Проєкт поширюється під ліцензією [MIT](LICENSE).

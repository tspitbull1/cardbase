# 🚀 План просування, запуску та Promo Kit — Pokémon Картки UA (`GuppyCard`)

Цей документ — покроковий безкоштовний план просування **GuppyCard Widget (`tspitbull1/cardbase`)** в Україні та світі з готовими текстами, які можна копіювати й публікувати одразу.

---

## 1. Що вже зроблено автоматично в репозиторії (технічна база для росту)

- **Google / Bing SEO:** додано `public/robots.txt`, `public/sitemap.xml`, `canonical`-посилання, розширену мікророзмітку `Schema.org` (`SoftwareApplication` на головній, `HowTo` на `iphone-install.html`).
- **Красиві картки-прев’ю у Telegram, Viber, Discord, X та Facebook:** Open Graph + Twitter Cards + банер `1200×630` (`og-preview.png`) підключено на **всіх** сторінках (`/`, `/iphone-install.html`, `/privacy.html`).
- **Rich PWA Install UI:** оновлено `public/manifest.json` (категорії, скріншот `1200×630`, швидкий ярлик на інструкцію iPhone) — Chrome/Edge на ПК та Android показують презентаційну картку встановлення.
- **Довіра та відкритість:** додано `SECURITY.md`, `CODE_SIGNING_POLICY.md`, `PRIVACY_POLICY.md`, `SHA256SUMS-*.txt` та **GitHub SLSA Build Provenance Attestations** на всіх релізних файлах; реліз `v0.1.0` переведено зі статусу `Pre-release` у повноцінний **`Latest`**.
- **Готовність до Android-каталогів (F-Droid / IzzyOnDroid / Google Play):** створено `fastlane/metadata/android/uk/` та `fastlane/metadata/android/en-US/` з описами, чейнджлогом, іконкою та Feature Graphic.

---

## 2. Покроковий план дій для власника проєкту (по порядку пріоритетності)

### Тиждень 1 — Індексація в Google + перші живі користувачі (0 грн, ~40 хв)

1. **Додати сайт у Google Search Console (10 хв, обов’язково!):**
   - Відкрийте https://search.google.com/search-console → **Додати ресурс → Префікс URL** → введіть `https://tspitbull1.github.io/cardbase/`.
   - Оберіть спосіб підтвердження **HTML-тег (`<meta name="google-site-verification" ...>`)** — скопіюйте цей рядок і передайте його в чат (або додайте в `index.html`), щоб сайт пройшов верифікацію.
   - Після підтвердження відкрийте розділ **Файли Sitemap** → введіть `sitemap.xml` → **Надіслати**.
   - У рядку пошуку зверху перевірте головну сторінку та `/iphone-install.html` і натисніть **«Надіслати запит на індексування»**.
2. **Додати сайт у Bing Webmaster Tools (3 хв):**
   - Відкрийте https://www.bing.com/webmasters → імпортуйте сайт в 1 клік із Google Search Console (автоматично підтягне `sitemap.xml`).
3. **Опублікувати пост на DOU.ua (головний безкоштовний трафік в Україні!):**
   - Розділ **«Форум → Пет-проєкти»** або **«Топіки»** (текст нижче). Обов’язково прикріпіть `docs/assets/social-preview.png` або коротку GIF/відео 3D-картки.
4. **Поділитися в українських Pokémon / TCG / геймінг-спільнотах Telegram та Discord** (текст нижче — спершу запитайте дозвіл у адмінів, якщо в чаті заборонені посилання).
5. **Опублікувати коротке вертикальне відео (15–25 с) у TikTok / Instagram Reels / YouTube Shorts** (сценарій нижче).

### Тиждень 2 — Каталоги програм і міжнародна спільнота (0 грн, ~1 год)

6. **IzzyOnDroid (найшвидший безкоштовний Android-каталог, 1–3 дні):**
   - *Умова:* спершу налаштуйте постійний Android Keystore у GitHub Secrets (див. `docs/FREE_CERTIFICATES_AND_SIGNING_GUIDE.md`, розділ 5), щоб підпис APK не змінювався між оновленнями.
   - Подайте заявку: https://gitlab.com/IzzyOnDroid/repo/-/issues/new (шаблон *App inclusion*). Fastlane-метадані в `fastlane/metadata/android/` вже готові!
7. **F-Droid (офіційний open-source магазин Android):**
   - Подайте RFP: https://gitlab.com/fdroid/rfp/-/issues/new (готові поля є в `docs/FREE_CERTIFICATES_AND_SIGNING_GUIDE.md`).
8. **AlternativeTo (безкоштовний SEO-беклінк + органічний трафік):**
   - https://alternativeto.net/manage-apps/ → додайте `GuppyCard Widget` як альтернативу *TCGplayer*, *Pokellector*, *Dex — for Pokémon TCG* (категорія: Open Source, Free, Web/Windows/Linux/Android/iOS).
9. **Reddit (англійською, акцент на технологіях або локалізації):**
   - `r/tauri` (як приклад кросплатформного Tauri v2 + PixiJS + SQLite + нативних Android/iOS віджетів)
   - `r/opensource` або `r/SideProject`
   - `r/PokemonTCG` *(лише у дні/треди, дозволені правилами сабреддіту для фан-проєктів — без комерції!)*
10. **Product Hunt:**
    - https://www.producthunt.com/posts/new — публікуйте у вівторок–четвер о 10:01 за Києвом (00:01 PT).

### Паралельно — Сертифікати та зняття попереджень (див. також `docs/FREE_CERTIFICATES_AND_SIGNING_GUIDE.md`)

- **Windows:** подати заявку в **SignPath Foundation** (`https://signpath.org/apply`, 0 грн) + **Microsoft Defender WDSI** + за бажанням **Microsoft Store** (Microsoft підписує MSIX власним сертифікатом).
- **Android:** додати 4 секрети `ANDROID_KEYSTORE_*` у GitHub Secrets → подати в **IzzyOnDroid / F-Droid** (0 грн) або **Google Play** (\$25 разово).
- **iPhone:** просувати **Safari PWA** (0 грн, 0 попереджень за 10 с) + за бажанням **Apple Developer Program** (\$99/рік) для App Store.

---

## 3. Готові тексти для публікацій (копіюй і вставляй)

### 🇺🇦 Пост для DOU.ua (Пет-проєкти)

**Заголовок:** `Зробив безкоштовну базу 20 635+ карток Pokémon TCG українською з 3D-віджетом, конструктором колод і додатками під 5 платформ`

**Текст:**
> Привіт, спільното! Хочу поділитися своїм відкритим некомерційним пет-проєктом **GuppyCard Widget (Pokémon Картки UA)**.
>
> **Що це таке:**
> Повна база **20 635+ оригінальних фізичних карток Pokémon TCG** із повним українським перекладом назв, атак, здібностей, правил і сетів, ринковими цінами (TCGplayer / Cardmarket у гривнях за офіційним курсом НБУ), генератором колод за офіційними форматами (*Standard, Expanded, Unlimited, GLC, Pre-release*) та інтерактивною 3D-карткою з голографією.
>
> **Стек і архітектура:**
> - **Web / PWA:** TypeScript, Vite, PixiJS 8, GSAP, Service Worker + стиснутий каталог `cards_web.json.gz` (4.65 МБ) з кешуванням у IndexedDB.
> - **Windows / Linux Desktop:** Tauri v2 + Rust (`rusqlite` із WAL та 10 індексами, офлайн SQLite-база).
> - **Android (2 варіанти):** легкий Native Kotlin APK (~2.1 МБ, 4-рівневі віджети `1×1 → Full`, живі шпалери) та Tauri v2 Mobile з повним 3D.
> - **iPhone / iPad:** SwiftUI + WidgetKit (віджети робочого столу й екрана блокування) + Apple Shortcuts `AppIntent` для автошпалер.
> - **Приватність:** 0 реклами, 0 трекерів, 0 акаунтів, відкритий код (MIT), CI-атестації GitHub SLSA + SHA-256.
>
> **Спробувати прямо в браузері (без встановлення):**
> https://tspitbull1.github.io/cardbase/
>
> **Код і релізи на GitHub:**
> https://github.com/tspitbull1/cardbase
>
> Буду дуже вдячний за фідбек щодо UX, перекладу карток або ідеї, що покращити далі! Якщо проєкт сподобався — зірочка на GitHub дуже допоможе 🙌

---

### 🇺🇦 Пост для Telegram-каналів і чатів про Pokémon / ігри

> 🃏 **База всіх 20 635+ карток Pokémon TCG українською — тепер онлайн і на будь-якому пристрої!**
>
> Зробив безкоштовний фан-додаток **Pokémon Картки UA (GuppyCard)**:
> • Переклад українською кожної картки: атаки, здібності, правила, еволюції та сети
> • Актуальні ринкові ціни у **гривнях** (за курсом НБУ) + TCGplayer / Cardmarket
> • Конструктор і генератор колод (Standard, Expanded, GLC, Pre-release)
> • 3D-перегляд із голографічним відблиском + живі шпалери й віджети для Android та iPhone
> • Без реклами, реєстрації та збору даних (open-source)
>
> 🌐 **Відкрити в браузері (працює й офлайн як PWA):**
> https://tspitbull1.github.io/cardbase/
>
> 🍎 **Інструкція для iPhone (за 10 секунд через Safari або .ipa з віджетами):**
> https://tspitbull1.github.io/cardbase/iphone-install.html
>
> 📦 **Завантажити для Windows / Linux / Android / iOS:**
> https://github.com/tspitbull1/cardbase/releases/latest
>
> Напишіть, яку вашу улюблену картку перевірили першою 👇

---

### 🎬 Сценарій відео для TikTok / Instagram Reels / YouTube Shorts (18–22 с)

- **0–3 с (хук):** Покажіть екран телефону/ПК із красивою рідкісною 3D-карткою (наприклад, Charizard або Pikachu), поверніть її в 3D, щоб засяяв голографічний блиск. Текст на екрані: *«Усі 20 635 карток Pokémon українською — безкоштовно»*.
- **3–8 с (пошук + переклад):** Введіть у пошук `пікачу` → відкрийте картку → покажіть український переклад атак і ціну в гривнях.
- **8–13 с (генератор колод):** Натисніть іконку Покебола → оберіть формат (Standard або GLC) → згенеруйте колоду в 1 клік.
- **13–18 с (віджет / живі шпалери):** Покажіть віджет на робочому столі телефону або ПК поверх вікон.
- **18–22 с (CTA):** На екрані напис: *«Працює в браузері, на iPhone, Android, Windows і Linux. Посилання в описі / профілі (0 реклами)»*.
- **Хештеги:** `#покемон #pokemon #pokemontcg #україна #ігриукраїнською #петпроєкт #колекція`

---

### 🇬🇧 Пост для Reddit (`r/tauri` / `r/opensource` / `r/SideProject`)

**Title:** `I built an open-source 20,635-card Pokémon TCG knowledge base & 3D widget in Tauri v2 + Rust + PixiJS + native Android/iOS widgets (MIT, zero tracking)`

**Body:**
> Hey everyone! I've been working on **GuppyCard Widget (`cardbase`)**, an open-source (MIT) non-commercial Pokémon TCG reference catalog translated into Ukrainian, running across 5 platforms from a single repo:
>
> - **Web / PWA:** TypeScript + PixiJS 8 + GSAP 3D card flip/holo effects, gzipped 4.65 MB catalog cached in IndexedDB, offline Service Worker.
> - **Windows & Linux Desktop:** Tauri v2 + Rust (`rusqlite` with WAL & 10 indexes, bundled offline SQLite DB), always-on-top floating card widget, GitHub SLSA Build Provenance attestations.
> - **Android:** Both a Tauri v2 mobile build and a tiny (~2.1 MB) native Kotlin app with 4-tier resizable home/lock widgets and a Live Wallpaper service.
> - **iOS:** Native SwiftUI + WidgetKit home/lock widgets + Apple Shortcuts `AppIntent` for wallpaper automation.
> - **Features:** Instant Unicode search (UK/EN), 15+ filters, deck builder/generator (Standard, Expanded, Unlimited, GLC, Pre-release), market prices (TCGplayer/Cardmarket + live UAH exchange rate), zero ads, zero telemetry.
>
> - Live Web/PWA demo: https://tspitbull1.github.io/cardbase/
> - Source & Releases: https://github.com/tspitbull1/cardbase
>
> Happy to answer any questions about Tauri v2 packaging, mobile widgets, or Rust/SQLite optimizations!

---

### 🇬🇧 Product Hunt (поля форми)

- **Name:** `GuppyCard Widget`
- **Tagline (≤60 chars):** `20,635+ Pokémon TCG cards in Ukrainian, 3D widget & decks`
- **Topics:** `Open Source`, `Games`, `Productivity`, `Web App`, `Android`
- **Links:** Website `https://tspitbull1.github.io/cardbase/`, GitHub `https://github.com/tspitbull1/cardbase`
- **Gallery images:** `docs/assets/social-preview.png`, `docs/widget-preview.png`, `docs/ui-guide.jpg`
- **Maker first comment:** використайте адаптований текст із Reddit-поста вище + додайте, що проєкт безкоштовний, open-source (MIT) і працює прямо в браузері без логіну.

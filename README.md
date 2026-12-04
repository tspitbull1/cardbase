<div align="center">

# 🃏 GuppyCard Widget

**Інтерактивний кросплатформний десктоп-віджет для колекціонування, перекладу та побудови колод Pokémon TCG**

[![Build Installers](https://github.com/tspitbull1/cardbase/actions/workflows/build-installers.yml/badge.svg)](https://github.com/tspitbull1/cardbase/actions/workflows/build-installers.yml)
![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Linux-0284c7?style=flat-square)
![Tauri](https://img.shields.io/badge/Tauri-v2-FFC131?style=flat-square&logo=tauri&logoColor=black)
![Rust](https://img.shields.io/badge/Backend-Rust%20%2B%20SQLite-DEA584?style=flat-square&logo=rust&logoColor=black)
![License](https://img.shields.io/badge/License-MIT-10b981?style=flat-square)
[![Підтримати автора](https://img.shields.io/badge/☕_Підтримати_автора-Monobank-111827?style=flat-square&logo=buymeacoffee&logoColor=white)](https://send.monobank.ua/jar/7ZLZQoxhi9)

</div>

<details>
<summary><b>☕ Підтримати розвиток українського проєкту (Банка Monobank та реквізити)</b></summary>

* 🔗 **Посилання на Банку:** [send.monobank.ua/jar/7ZLZQoxhi9](https://send.monobank.ua/jar/7ZLZQoxhi9)
* 💳 **Номер картки Банки:** `4874 1000 3558 2223`
* 🏦 **IBAN («УКРАЇНСЬКИЙ КОНТЕНТ»):** `UA163220010000026200386699606`
* 🆔 **ІПН / ЄДРПОУ:** `3403609419`
* 📝 **Призначення платежу:** `Поповнення рахунку Банки`

</details>

---

## ⬇️ Швидке завантаження (v0.1.0)

| Операційна система | Формат | Пряме посилання |
| :--- | :--- | :--- |
| **🪟 Windows (64-bit)** | Інсталятор `.exe` | [**Завантажити `GuppyCard Widget_0.1.0_x64-setup.exe`**](https://github.com/tspitbull1/cardbase/raw/main/releases/GuppyCard%20Widget_0.1.0_x64-setup.exe) |
| **🐧 Linux (Ubuntu / Debian)** | Пакет `.deb` | [**Завантажити `GuppyCard Widget_0.1.0_amd64.deb`**](https://github.com/tspitbull1/cardbase/raw/main/releases/GuppyCard%20Widget_0.1.0_amd64.deb) |

> **💡 Для Windows:** Якщо SmartScreen покаже попередження при запуску, натисніть **«Докладніше» (More info)** → **«Виконати в будь-якому разі» (Run anyway)**.

---

## ✨ Основні можливості

- 💱 **Автоматичне оновлення цін та курсу НБУ (Offline-First):** миттєвий запуск із локальної SQLite-бази без затримок інтерфейсу; за наявності інтернету віджет раз на 24 години у фоновому буферному потоці синхронізує актуальний курс валют НБУ (USD/EUR → UAH) та оновлює ринкову вартість карток у гривні.

* **💾 Опціональне завантаження зображень на диск:** Можливість завантажити всі 20 635+ карток для повної роботи без інтернету з контролем місця на диску (~3.8 ГБ Стандарт або ~8.6 ГБ HD).
* **🇺🇦 Офлайн-база на 20 635+ карток з українським перекладом:** Пошук за назвою, сетом, типом, рідкістю, HP та текстом атак і здібностей.
* **✨ Інтерактивна 3D-картка та голографія:** Паралакс, переливання фольги та переворот на тильну сторону по кліку.
* **🎲 Генератор 60-карткових колод:** Автоматична збірка колод під формати **Standard** та **Expanded**.
* **🔍 Масштабування (25% – 200%):** Окреме регулювання розміру картки та шрифту перекладу.
* **📌 Always-on-Top:** Закріплення поверх усіх вікон (Win32 API на Windows, `wmctrl` на Linux).

---

## ⌨️ Керування

| Дія | Керування |
| :--- | :--- |
| **Перевернути картку** | Лівий клік по картці |
| **Випадкова картка** | Клавіша `Space` або кнопка **🎲** |
| **Масштаб картки (25% – 200%)** | Кнопка **🔍** на верхній панелі |
| **Закріпити поверх вікон** | Іконка замка **🔒** |

---

## 🛠️ Локальна збірка

    git clone [https://github.com/tspitbull1/cardbase.git](https://github.com/tspitbull1/cardbase.git)
    cd cardbase && npm install
    gunzip -kf src-tauri/resources/guppylm_cards.db.gz
    npm run tauri dev

## 📄 Ліцензія

Проєкт поширюється під ліцензією [MIT](LICENSE).

## 📁 Шляхи зберігання даних

Після першого запуску база даних автоматично розгортається у профіль користувача:

* **Windows:** `%APPDATA%\com.guppylm.widget\guppylm_cards.db`
* **Linux:** `~/.local/share/com.guppylm.widget/guppylm_cards.db`

## 📸 Прев'ю

<p align="center">
  <img src="docs/widget-preview.png" alt="GuppyCard Widget" width="420" />
</p>

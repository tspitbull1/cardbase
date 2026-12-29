# Політика безпеки / Security Policy

## Підтримувані версії / Supported Versions

Оновлення безпеки виходять для актуальної гілки `main` та останнього публічного релізу:

| Версія / Version | Підтримка / Supported |
| :--- | :---: |
| `main` / `v0.1.x` (Latest) | ✅ Так / Yes |
| Старіші збірки / Older builds | ❌ Ні / No |

## Як повідомити про вразливість / Reporting a Vulnerability

Якщо ви виявили проблему безпеки в **GuppyCard Widget (`tspitbull1/cardbase`)** (веб-версія, Tauri-бекенд на Rust, Android або iOS):

1. **Не публікуйте деталі експлойту у публічних Issues.**
2. Використовуйте **GitHub Private Vulnerability Reporting**: перейдіть у вкладку **Security → Advisories → Report a vulnerability** на https://github.com/tspitbull1/cardbase/security/advisories/new.
3. Якщо приватний звіт недоступний, створіть Issue без чутливих деталей із позначкою `[security]` і проханням про приватний контакт.
4. Ми намагаємося відповісти протягом **72 годин** і випустити виправлення у найближчому релізі.

## Гарантії безпеки та перевірка релізів / Integrity & Verification

- **Лише HTTPS / TLS 1.2+:** `usesCleartextTraffic="false"` + `network_security_config.xml` (Android), `NSAllowsArbitraryLoads=false` (iOS), посилений CSP (Tauri Desktop/Mobile).
- **Нульова телеметрія:** у додатку немає трекерів, реклами, акаунтів чи збору персональних даних (див. [PRIVACY_POLICY.md](PRIVACY_POLICY.md)).
- **Публічна збірка в CI:** усі бінарники (`.exe`, `.msi`, `.deb`, `.rpm`, `.AppImage`, `.apk`, `.aab`, `.ipa`) збираються виключно на серверах GitHub Actions із відкритого коду цього репозиторію.
- **Перевірка автентичності файлів:** кожен файл у [GitHub Releases](https://github.com/tspitbull1/cardbase/releases) супроводжується файлом `SHA256SUMS-*.txt` та криптографічною атестацією **GitHub SLSA Build Provenance** (див. [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md)):

```bash
# Перевірити походження файлу через GitHub CLI (SLSA Attestation)
gh attestation verify <downloaded-file> --owner tspitbull1
```

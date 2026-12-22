# Code signing policy

> **Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/)** *(Windows installer signing activates automatically once the SignPath Foundation certificate is issued; all release artifacts also carry cryptographic GitHub SLSA Build Provenance Attestations and SHA-256 checksums).*

---

## Project & License Compliance

- **Project:** GuppyCard Widget (`cardbase`) — Ukrainian Pokémon TCG card knowledge base, 3D desktop widget, and mobile widgets/live wallpapers
- **Repository:** https://github.com/tspitbull1/cardbase
- **Download page:** https://tspitbull1.github.io/cardbase/ and https://github.com/tspitbull1/cardbase/releases
- **License:** 100% OSI-approved [MIT License](LICENSE) with no proprietary components and no commercial dual-licensing
- **Build environment:** All official binaries (`.exe`, `.msi`, `.AppImage`, `.deb`, `.rpm`, `.apk`, `.aab`, `.ipa`) are built exclusively on GitHub-hosted runners from public source code in this repository via GitHub Actions. No local/untracked binaries are submitted for signing.

## Code Signing Team Roles

All maintainers enforce multi-factor authentication (2FA) on GitHub and signing platforms:

- **Authors / Committers:** `@tspitbull1` — maintains source code, release tags, and CI workflows.
- **Reviewers:** `@tspitbull1` — reviews all external pull requests before merging into `main`.
- **Approvers:** `@tspitbull1` — reviews and approves release signing requests prior to publishing signed installers.

## Privacy Policy & Network Activity

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

Full privacy policy:
- Online: https://tspitbull1.github.io/cardbase/privacy.html
- Repository: [PRIVACY_POLICY.md](PRIVACY_POLICY.md)

The application contains **zero telemetry, zero analytics, zero ads, and zero user accounts**. Read-only HTTPS requests are made solely to display card data requested by the user:
- Card artwork CDNs: `https://images.pokemontcg.io` and `https://assets.tcgdex.net`
- Official National Bank of Ukraine USD/UAH exchange rate: `https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json`
- Optional catalog/database/release updates from this repository: `https://tspitbull1.github.io/cardbase/` and `https://github.com/tspitbull1/cardbase/releases`

## Artifact Integrity & Verification (SLSA + SHA-256)

Every binary produced by GitHub Actions in this repository is cryptographically attested via **GitHub Artifact Attestations (Sigstore / SLSA Build Provenance)** and accompanied by `SHA256SUMS-*.txt` files in the GitHub Release.

You can verify that any downloaded installer was genuinely built from this exact open-source repository:

```bash
gh attestation verify GuppyCard.Widget_0.1.0_x64-setup.exe --owner tspitbull1
```

Or verify SHA-256 checksums locally:

```powershell
# Windows (PowerShell)
Get-FileHash .\GuppyCard.Widget_0.1.0_x64-setup.exe -Algorithm SHA256
```

```bash
# Linux / macOS
sha256sum -c SHA256SUMS-linux.txt
```

---

## Політика підпису коду (Українською)

- **Ліцензія:** повністю відкритий код під ліцензією [MIT](LICENSE) без пропрієтарних модулів, реклами чи телеметрії.
- **Збірка:** усі офіційні файли (`.exe`, `.msi`, `.AppImage`, `.deb`, `.rpm`, `.apk`, `.aab`, `.ipa`) збираються виключно на серверах GitHub Actions із відкритого коду цього репозиторію та проходять криптографічну атестацію **GitHub SLSA Build Provenance** + перевірку **SHA-256**.
- **Підпис Windows:** підготовлено безкоштовну інтеграцію з **SignPath Foundation / SignPath.io** (після схвалення заявки кожен `.exe`/`.msi` підписуватиметься автоматично в CI).
- **Конфіденційність:** програма не передає жодних персональних даних третім сторонам — детальніше в [PRIVACY_POLICY.md](PRIVACY_POLICY.md).

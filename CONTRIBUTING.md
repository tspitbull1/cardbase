# Внесок у GuppyCard Widget (Contributing Guide)

Дякуємо за інтерес до **GuppyCard Widget (`cardbase`)**! Будь-які покращення перекладу карток, виправлення багів, нові фічі для Web/PWA, Windows, Linux чи мобільної версії вітаються.

## Як долучитися

1. **Питання та ідеї** — пишіть у [GitHub Discussions](https://github.com/tspitbull1/cardbase/discussions) (розділ Q&A допомагає всій спільноті).
2. **Баги та пропозиції** — відкривайте [Issue](https://github.com/tspitbull1/cardbase/issues/new/choose) за відповідним шаблоном.
3. **Pull Request** — зробіть форк або окрему гілку, перевірте збірку та тести й відкрийте PR до `main`.

## Локальна перевірка перед PR

```bash
npm install
gunzip -kf src-tauri/resources/guppylm_cards.db.gz

# Фронтенд + TypeScript
npm run build

# Модульні тести Rust-бекенду
cargo test --manifest-path src-tauri/Cargo.toml
```

## Спільна робота над комітами (Co-authored commits)

Якщо ви працюєте над зміною у парі з іншим розробником, додайте в кінці опису коміту:

```text
Co-authored-by: Ім'я Співавтора <email@users.noreply.github.com>
```

## Стандарти перекладу

- Єдина українська термінологія для назв покемонів, атак і типів (наприклад: `Чарізард`, `Гризти` для `Gnaw`, `EX` латиницею).
- Не комітити бінарні інсталятори (`*.exe`, `*.msi`, `*.deb`, `*.rpm`, `*.AppImage`) і розпаковану `guppylm_cards.db` у Git — для релізів використовується GitHub Actions.

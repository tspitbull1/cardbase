import SwiftUI
import WidgetKit
import Photos

struct ContentView: View {
    @State private var currentCard: CardRecord?
    @State private var cardImage: UIImage?
    @State private var filter: FilterConfig = SharedStore.loadFilter()
    @State private var dataMode: CardDataMode = SharedStore.loadDataMode()
    @State private var isLoading = false
    @State private var statusMessage = ""
    @State private var isFavorite = false

    private let elements = [
        ("Всі стихії", ""), ("🔥 Вогонь", "Вогонь"), ("💧 Вода", "Вода"),
        ("🌿 Трава", "Трава"), ("⚡ Електрика", "Електрика"), ("🔮 Психіка", "Психіка"),
        ("🥊 Бій", "Бій"), ("🌑 Темрява", "Темрява"), ("⚙️ Метал", "Метал"),
        ("🐉 Дракон", "Дракон"), ("🧚 Фея", "Фея"), ("⭐ Безбарвний", "Безбарвний")
    ]

    private let supertypes = [
        ("Усі типи", ""), ("Покемон", "Покемон"), ("Тренер", "Тренер"), ("Енергія", "Енергія")
    ]

    private let intervals = [15, 30, 60, 180]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    cardPreviewSection
                    filterSection
                    databaseSection
                    wallpaperShortcutsSection
                    legalSection
                }
                .padding()
            }
            .background(Color(red: 0.04, green: 0.07, blue: 0.13).ignoresSafeArea())
            .navigationTitle("GuppyCard iOS")
        }
        .task {
            await loadNextCard()
        }
    }

    private var cardPreviewSection: some View {
        VStack(spacing: 10) {
            if let img = cardImage {
                Image(uiImage: img)
                    .resizable()
                    .scaledToFit()
                    .frame(maxHeight: 360)
                    .clipShape(RoundedRectangle(cornerRadius: 16))
                    .shadow(color: .cyan.opacity(0.35), radius: 12)
                    .onTapGesture {
                        Task { await loadNextCard() }
                    }
            } else {
                RoundedRectangle(cornerRadius: 16)
                    .fill(Color.white.opacity(0.06))
                    .frame(height: 280)
                    .overlay(ProgressView("Завантаження картки..."))
            }

            if let card = currentCard {
                Text(card.displayTitle)
                    .font(.title3.bold())
                    .multilineTextAlignment(.center)
                if !card.subtitleLine.isEmpty {
                    Text(card.subtitleLine)
                        .font(.caption)
                        .foregroundStyle(.cyan)
                }
                if !card.rulesSummary.isEmpty {
                    Text(card.rulesSummary)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }

            HStack(spacing: 12) {
                Button("🎲 Наступна") {
                    Task { await loadNextCard() }
                }
                .buttonStyle(.borderedProminent)

                Button(isFavorite ? "★ В обраному" : "☆ В обране") {
                    if let id = currentCard?.id {
                        isFavorite = SharedStore.toggleFavorite(id)
                        WidgetCenter.shared.reloadAllTimelines()
                    }
                }
                .buttonStyle(.bordered)
            }
        }
        .padding()
        .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 18))
    }

    private var filterSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("🎛️ Фільтр віджетів (Home + Lock) та Шпалер")
                .font(.headline)
                .foregroundStyle(.cyan)

            Picker("Стихія", selection: $filter.element) {
                ForEach(elements, id: \.1) { item in
                    Text(item.0).tag(item.1)
                }
            }

            Picker("Тип картки", selection: $filter.supertype) {
                ForEach(supertypes, id: \.1) { item in
                    Text(item.0).tag(item.1)
                }
            }

            TextField("Пошук (напр. пікачу, чарізард)", text: $filter.searchQuery)
                .textFieldStyle(.roundedBorder)

            Picker("Інтервал автозміни віджета", selection: $filter.switchIntervalMinutes) {
                ForEach(intervals, id: \.self) { m in
                    Text("Кожні \(m) хв").tag(m)
                }
            }

            Toggle("⭐ Лише обрані картки", isOn: $filter.onlyFavorites)
            Toggle("Показувати український підпис", isOn: $filter.showOverlay)

            Button("💾 Застосувати до віджетів Home & Lock") {
                SharedStore.saveFilter(filter)
                WidgetCenter.shared.reloadAllTimelines()
                statusMessage = "Фільтр збережено та оновлено у WidgetKit"
                Task { await loadNextCard() }
            }
            .buttonStyle(.borderedProminent)
            .frame(maxWidth: .infinity)
        }
        .padding()
        .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 18))
    }

    private var databaseSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("💾 База даних: Онлайн або Локально")
                .font(.headline)
                .foregroundStyle(.cyan)

            let localMb = Double(CardDatabaseService.shared.localSqliteBytes) / (1024 * 1024)
            Text(
                dataMode == .offlineSQLite && CardDatabaseService.shared.isLocalSqliteInstalled
                ? String(format: "Режим: 💾 Локальна SQLite (%.1f МБ, 100%% офлайн)", localMb)
                : "Режим: 🌐 Онлайн-каталог (4.65 МБ, без 68 МБ SQLite)"
            )
            .font(.footnote)
            .foregroundStyle(.secondary)

            HStack(spacing: 10) {
                Button("⬇️ Скачати SQLite (7.8 МБ)") {
                    Task {
                        isLoading = true
                        statusMessage = "Завантаження guppylm_cards.db.gz..."
                        do {
                            let bytes = try await CardDatabaseService.shared.downloadLocalSqlite()
                            dataMode = .offlineSQLite
                            statusMessage = "✅ Локальну SQLite БД встановлено (\(bytes / (1024 * 1024)) МБ)"
                            WidgetCenter.shared.reloadAllTimelines()
                        } catch {
                            statusMessage = "❌ Помилка: \(error.localizedDescription)"
                        }
                        isLoading = false
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(isLoading)

                Button("🌐 Онлайн") {
                    CardDatabaseService.shared.deleteLocalSqlite()
                    dataMode = .online
                    statusMessage = "Перемкнуто на онлайн-режим (SQLite видалено)"
                    WidgetCenter.shared.reloadAllTimelines()
                }
                .buttonStyle(.bordered)
            }

            if !statusMessage.isEmpty {
                Text(statusMessage)
                    .font(.caption)
                    .foregroundStyle(.cyan)
            }
        }
        .padding()
        .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 18))
    }

    private var wallpaperShortcutsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("🖼️ Автозміна шпалер на iPhone (Lock + Home)")
                .font(.headline)
                .foregroundStyle(.cyan)
            Text("iOS не дозволяє стороннім додаткам запускати фонові Live Wallpapers, тому GuppyCard підтримує два офіційні способи Apple:\n1) Експорт добірки карток за фільтром у Фото для «Перемішування фото» на екрані блокування.\n2) Готова дія «Отримати наступну картку GuppyCard» у додатку «Швидкі команди» (Shortcuts) → «Змінити шпалери» за таймером.")
                .font(.caption)
                .foregroundStyle(.secondary)

            Button("📸 Зберегти 10 карток за фільтром у Фото") {
                Task { await exportFilteredCardsToPhotos() }
            }
            .buttonStyle(.bordered)
            .frame(maxWidth: .infinity)
        }
        .padding()
        .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 18))
    }

    private var legalSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("🔒 Конфіденційність та про проєкт")
                .font(.headline)
                .foregroundStyle(.cyan)
            Text("GuppyCard не збирає персональні дані, не містить реклами та трекерів. Неофіційний фан-каталог; Pokémon та Pokémon TCG є торговими марками Nintendo / Creatures / GAME FREAK.")
                .font(.caption)
                .foregroundStyle(.secondary)
            if let privacyUrl = URL(string: "https://tspitbull1.github.io/cardbase/privacy.html") {
                Link("📄 Політика конфіденційності (HTTPS)", destination: privacyUrl)
                    .font(.caption.bold())
            }
        }
        .padding()
        .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 18))
    }

    private func loadNextCard() async {
        isLoading = true
        defer { isLoading = false }
        if let card = await CardDatabaseService.shared.fetchRandomCard(filter: filter, excludeId: currentCard?.id) {
            currentCard = card
            isFavorite = SharedStore.loadFavorites().contains(card.id)
            cardImage = await CardDatabaseService.shared.loadCardImage(cardId: card.id, maxPixelSize: 640)
        }
    }

    private func exportFilteredCardsToPhotos() async {
        let auth = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard auth == .authorized || auth == .limited else {
            statusMessage = "Надайте доступ до Фото для збереження шпалер"
            return
        }
        statusMessage = "Збереження 10 карток за фільтром..."
        let sample = await CardDatabaseService.shared.fetchSampleCards(filter: filter, limit: 10)
        var saved = 0
        for card in sample {
            if let img = await CardDatabaseService.shared.loadCardImage(cardId: card.id, maxPixelSize: 1024) {
                try? await PHPhotoLibrary.shared().performChanges {
                    PHAssetChangeRequest.creationRequestForAsset(from: img)
                }
                saved += 1
            }
        }
        statusMessage = "✅ Збережено \(saved) карток у Фото — оберіть їх у «Шпалери → Перемішування фото»"
    }
}

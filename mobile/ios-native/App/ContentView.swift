import SwiftUI
import WidgetKit
import Photos

struct ContentView: View {
    @State private var currentCard: CardRecord?
    @State private var cardImage: UIImage?
    @State private var filter: FilterConfig = SharedStore.loadFilter()
    @State private var dataMode: CardDataMode = SharedStore.loadDataMode()
    @State private var isLoadingCard = false
    @State private var isDownloadingDb = false
    @State private var loadGeneration = 0
    @State private var statusMessage = ""
    @State private var isFavorite = false
    @State private var inAppAutoSec = 0
    @State private var autoTask: Task<Void, Never>?

    private let quickAutoIntervals = [0, 1, 2, 5, 10]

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
            await CardDatabaseService.shared.refreshWidgetPool(filter: filter)
        }
        .onDisappear {
            autoTask?.cancel()
            autoTask = nil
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
            } else if isLoadingCard {
                RoundedRectangle(cornerRadius: 16)
                    .fill(Color.white.opacity(0.06))
                    .frame(height: 280)
                    .overlay(ProgressView("Завантаження картки..."))
            } else {
                RoundedRectangle(cornerRadius: 16)
                    .fill(Color.white.opacity(0.06))
                    .frame(height: 280)
                    .overlay(
                        VStack(spacing: 8) {
                            Text("🃏")
                                .font(.largeTitle)
                            Text(currentCard?.displayTitle ?? "Карток не знайдено")
                                .font(.headline)
                                .foregroundStyle(.white)
                                .multilineTextAlignment(.center)
                            Text("Натисніть, щоб показати наступну")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .padding()
                    )
                    .onTapGesture {
                        Task { await loadNextCard() }
                    }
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
                if !card.attacksText.isEmpty {
                    Text(card.attacksText)
                        .font(.footnote)
                        .foregroundStyle(.white.opacity(0.9))
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                let cleanedRules = card.cleanRulesSummary
                if !cleanedRules.isEmpty {
                    Text(cleanedRules)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }

            HStack(spacing: 8) {
                Button("🎲 Далі") {
                    Task { await loadNextCard() }
                }
                .buttonStyle(.borderedProminent)

                Button(inAppAutoSec == 0 ? "⏱️ Авто" : "⏱️ \(inAppAutoSec)с") {
                    cycleInAppAutoSwitch()
                }
                .buttonStyle(.bordered)

                Button(isFavorite ? "★ Обране" : "☆ В обране") {
                    if let id = currentCard?.id {
                        isFavorite = SharedStore.toggleFavorite(id)
                        Task {
                            await CardDatabaseService.shared.refreshWidgetPool(filter: filter)
                            WidgetCenter.shared.reloadAllTimelines()
                        }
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
                .onSubmit {
                    let submittedFilter = filter
                    SharedStore.saveFilter(submittedFilter)
                    Task {
                        await loadNextCard()
                        await CardDatabaseService.shared.refreshWidgetPool(filter: submittedFilter)
                        WidgetCenter.shared.reloadAllTimelines()
                    }
                }

            Picker("Інтервал автозміни віджета (WidgetKit)", selection: $filter.switchIntervalMinutes) {
                ForEach(intervals, id: \.self) { m in
                    Text("Кожні \(m) хв").tag(m)
                }
            }

            Toggle("⭐ Лише обрані картки", isOn: $filter.onlyFavorites)
            Toggle("Показувати український підпис", isOn: $filter.showOverlay)

            Button("💾 Застосувати до віджетів Home & Lock") {
                SharedStore.saveFilter(filter)
                statusMessage = "Оновлення пулу карток для WidgetKit..."
                Task {
                    await CardDatabaseService.shared.refreshWidgetPool(filter: filter)
                    WidgetCenter.shared.reloadAllTimelines()
                    statusMessage = "✅ Фільтр збережено та оновлено у WidgetKit"
                    await loadNextCard()
                }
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
                        isDownloadingDb = true
                        statusMessage = "Завантаження guppylm_cards.db.gz..."
                        do {
                            let bytes = try await CardDatabaseService.shared.downloadLocalSqlite()
                            dataMode = .offlineSQLite
                            statusMessage = "✅ Локальну SQLite БД встановлено (\(bytes / (1024 * 1024)) МБ)"
                            WidgetCenter.shared.reloadAllTimelines()
                        } catch {
                            statusMessage = "❌ Помилка: \(error.localizedDescription)"
                        }
                        isDownloadingDb = false
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(isDownloadingDb)

                Button("🌐 Онлайн") {
                    CardDatabaseService.shared.deleteLocalSqlite()
                    dataMode = .online
                    statusMessage = "Перемкнуто на онлайн-режим (SQLite видалено)"
                    Task {
                        await CardDatabaseService.shared.refreshWidgetPool(filter: filter)
                        WidgetCenter.shared.reloadAllTimelines()
                    }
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

    private func cycleInAppAutoSwitch() {
        autoTask?.cancel()
        autoTask = nil
        let idx = quickAutoIntervals.firstIndex(of: inAppAutoSec) ?? 0
        inAppAutoSec = quickAutoIntervals[(idx + 1) % quickAutoIntervals.count]
        guard inAppAutoSec > 0 else { return }
        let sec = inAppAutoSec
        autoTask = Task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: UInt64(sec) * 1_000_000_000)
                if Task.isCancelled { break }
                await loadNextCard()
            }
        }
    }

    private func loadNextCard() async {
        loadGeneration += 1
        let gen = loadGeneration
        isLoadingCard = true
        defer {
            if gen == loadGeneration {
                isLoadingCard = false
            }
        }
        if let card = await CardDatabaseService.shared.fetchRandomCard(filter: filter, excludeId: currentCard?.id) {
            guard gen == loadGeneration else { return }
            currentCard = card
            isFavorite = SharedStore.loadFavorites().contains(card.id)
            let img = await CardDatabaseService.shared.loadCardImage(cardId: card.id, maxPixelSize: 640)
            guard gen == loadGeneration else { return }
            cardImage = img
        } else {
            guard gen == loadGeneration else { return }
            currentCard = nil
            cardImage = nil
            isFavorite = false
            statusMessage = "Карток за цим фільтром не знайдено"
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

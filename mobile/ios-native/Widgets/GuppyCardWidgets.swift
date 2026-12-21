import WidgetKit
import SwiftUI
import AppIntents
import UniformTypeIdentifiers

struct CardWidgetEntry: TimelineEntry {
    let date: Date
    let card: CardRecord?
    let image: UIImage?
    let showOverlay: Bool
}

@available(iOS 16.0, *)
struct GetNextCardWallpaperIntent: AppIntent {
    static var title: LocalizedStringResource = "Отримати наступну картку GuppyCard для шпалер"
    static var description = IntentDescription("Повертає зображення наступної картки Pokémon TCG за активним фільтром GuppyCard для автоматичної зміни шпалер у Shortcuts.")

    func perform() async throws -> some IntentResult & ReturnsValue<IntentFile?> {
        let filter = SharedStore.loadFilter()
        guard let card = await CardDatabaseService.shared.fetchRandomCard(filter: filter, excludeId: SharedStore.loadCurrentCard()?.id),
              let img = await CardDatabaseService.shared.loadCardImage(cardId: card.id, maxPixelSize: 1080),
              let pngData = img.pngData() else {
            return .result(value: nil)
        }
        WidgetCenter.shared.reloadAllTimelines()
        let file = IntentFile(data: pngData, filename: "\(card.id).png", type: .png)
        return .result(value: file)
    }
}

@available(iOS 17.0, *)
struct NextCardWidgetIntent: AppIntent {
    static var title: LocalizedStringResource = "Наступна картка GuppyCard"

    func perform() async throws -> some IntentResult {
        let filter = SharedStore.loadFilter()
        _ = await CardDatabaseService.shared.fetchRandomCard(filter: filter, excludeId: SharedStore.loadCurrentCard()?.id)
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}

struct GuppyCardTimelineProvider: TimelineProvider {
    func placeholder(in context: Context) -> CardWidgetEntry {
        CardWidgetEntry(
            date: Date(),
            card: CardRecord(
                id: "base1-4",
                nameEn: "Charizard",
                nameUk: "Чарізард",
                supertype: "Покемон",
                element: "Вогонь",
                hp: "120",
                setNameUa: "Базовий сет",
                cardNumber: "4",
                rarity: "Rare Holo",
                priceUah: 41000,
                priceUsd: 1000,
                rulesSummary: "Покемон-картка українською"
            ),
            image: nil,
            showOverlay: true
        )
    }

    func getSnapshot(in context: Context, completion: @escaping (CardWidgetEntry) -> Void) {
        let cached = SharedStore.loadCurrentCard()
        completion(CardWidgetEntry(date: Date(), card: cached, image: nil, showOverlay: SharedStore.loadFilter().showOverlay))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<CardWidgetEntry>) -> Void) {
        Task {
            let filter = SharedStore.loadFilter()
            let stepMinutes = max(15, filter.switchIntervalMinutes)
            let isLockScreen = context.family == .accessoryCircular || context.family == .accessoryRectangular || context.family == .accessoryInline
            let maxPx: CGFloat = isLockScreen ? 160 : (context.family == .systemLarge ? 560 : 340)

            var entries: [CardWidgetEntry] = []
            let now = Date()
            var lastId = SharedStore.loadCurrentCard()?.id
            let count = isLockScreen ? 6 : 4

            for idx in 0..<count {
                let entryDate = Calendar.current.date(byAdding: .minute, value: idx * stepMinutes, to: now) ?? now
                let card = await CardDatabaseService.shared.fetchRandomCard(filter: filter, excludeId: lastId)
                lastId = card?.id
                let img = isLockScreen ? nil : (card != nil ? await CardDatabaseService.shared.loadCardImage(cardId: card!.id, maxPixelSize: maxPx) : nil)
                entries.append(CardWidgetEntry(date: entryDate, card: card, image: img, showOverlay: filter.showOverlay))
            }

            let refreshDate = Calendar.current.date(byAdding: .minute, value: count * stepMinutes, to: now) ?? now.addingTimeInterval(3600)
            completion(Timeline(entries: entries, policy: .after(refreshDate)))
        }
    }
}

struct GuppyCardWidgetEntryView: View {
    @Environment(\.widgetFamily) var family
    var entry: CardWidgetEntry

    var body: some View {
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 2) {
                    Text("🃏").font(.caption)
                    Text(entry.card?.hp.isEmpty == false && entry.card?.hp != "0" ? "\(entry.card!.hp)" : "TCG")
                        .font(.caption2.bold())
                }
            }
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.card?.displayTitle ?? "GuppyCard")
                    .font(.headline)
                    .lineLimit(1)
                Text(entry.card?.subtitleLine ?? "Pokémon TCG UA")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        case .accessoryInline:
            Text("🃏 \(entry.card?.displayTitle ?? "GuppyCard")")
        case .systemSmall:
            ZStack(alignment: .bottom) {
                Color(red: 0.06, green: 0.09, blue: 0.16)
                if let img = entry.image {
                    Image(uiImage: img)
                        .resizable()
                        .scaledToFit()
                        .padding(4)
                }
                if entry.showOverlay, let card = entry.card {
                    Text(card.displayTitle)
                        .font(.caption2.bold())
                        .foregroundStyle(.white)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 3)
                        .background(Color.black.opacity(0.72))
                }
            }
        default:
            HStack(spacing: 10) {
                if let img = entry.image {
                    Image(uiImage: img)
                        .resizable()
                        .scaledToFit()
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(entry.card?.displayTitle ?? "GuppyCard")
                        .font(.headline)
                        .foregroundStyle(.white)
                        .lineLimit(2)
                    if let sub = entry.card?.subtitleLine, !sub.isEmpty {
                        Text(sub)
                            .font(.caption2)
                            .foregroundStyle(.cyan)
                            .lineLimit(2)
                    }
                    if family == .systemLarge, let rules = entry.card?.rulesSummary, !rules.isEmpty {
                        Text(rules)
                            .font(.caption2)
                            .foregroundStyle(.gray)
                            .lineLimit(6)
                    }
                    Spacer(minLength: 0)
                    if #available(iOS 17.0, *) {
                        Button(intent: NextCardWidgetIntent()) {
                            Text("🎲 Далі")
                                .font(.caption2.bold())
                        }
                        .buttonStyle(.borderedProminent)
                    }
                }
            }
            .padding(10)
            .background(Color(red: 0.06, green: 0.09, blue: 0.16))
        }
    }
}

@main
struct GuppyCardWidgetsBundle: WidgetBundle {
    var body: some Widget {
        GuppyCardHomeAndLockWidget()
    }
}

struct GuppyCardHomeAndLockWidget: Widget {
    let kind = "GuppyCardHomeAndLockWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: GuppyCardTimelineProvider()) { entry in
            GuppyCardWidgetEntryView(entry: entry)
        }
        .configurationDisplayName("GuppyCard Pokémon TCG")
        .description("Картки Pokémon TCG українською на робочому столі та екрані блокування з фільтром і автозміною.")
        .supportedFamilies([
            .systemSmall,
            .systemMedium,
            .systemLarge,
            .accessoryCircular,
            .accessoryRectangular,
            .accessoryInline
        ])
    }
}

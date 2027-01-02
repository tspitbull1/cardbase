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
        guard let card = await CardDatabaseService.shared.fetchRandomCard(filter: filter, excludeId: SharedStore.loadCurrentCard()?.id, persistCurrent: true),
              let img = await CardDatabaseService.shared.loadCardImage(cardId: card.id, maxPixelSize: 1080),
              let pngData = img.pngData() else {
            return .result(value: nil)
        }
        SharedStore.saveIntentPickedAt(Date())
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
        if await CardDatabaseService.shared.fetchRandomCard(filter: filter, excludeId: SharedStore.loadCurrentCard()?.id, persistCurrent: true) != nil {
            SharedStore.saveIntentPickedAt(Date())
        }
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
                rulesSummary: "Покемон-картка українською",
                attacksText: "⚔️ Вогняний оберт (100)"
            ),
            image: nil,
            showOverlay: true
        )
    }

    func getSnapshot(in context: Context, completion: @escaping (CardWidgetEntry) -> Void) {
        let cached = SharedStore.loadCurrentCard() ?? placeholder(in: context).card
        let cachedImg = cached.flatMap { CardDatabaseService.shared.loadCachedCardImage(cardId: $0.id, maxPixelSize: 340) }
        completion(CardWidgetEntry(date: Date(), card: cached, image: cachedImg, showOverlay: SharedStore.loadFilter().showOverlay))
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
            let recentIntentCard: CardRecord? = {
                guard let pickedAt = SharedStore.loadIntentPickedAt() else { return nil }
                let elapsed = now.timeIntervalSince(pickedAt)
                guard elapsed >= -1.0 && elapsed < 10.0,
                      let current = SharedStore.loadCurrentCard() else {
                    return nil
                }
                return current
            }()

            for idx in 0..<count {
                let entryDate = Calendar.current.date(byAdding: .minute, value: idx * stepMinutes, to: now) ?? now
                let card: CardRecord?
                if idx == 0, let pinned = recentIntentCard {
                    card = pinned
                } else {
                    card = await CardDatabaseService.shared.fetchRandomCard(filter: filter, excludeId: lastId, persistCurrent: idx == 0)
                }
                lastId = card?.id
                let img = isLockScreen ? nil : (card != nil ? await CardDatabaseService.shared.loadCardImage(cardId: card!.id, maxPixelSize: maxPx) : nil)
                entries.append(CardWidgetEntry(date: entryDate, card: card, image: img, showOverlay: filter.showOverlay))
            }

            let refreshDate = Calendar.current.date(byAdding: .minute, value: count * stepMinutes, to: now) ?? now.addingTimeInterval(3600)
            completion(Timeline(entries: entries, policy: .after(refreshDate)))
        }
    }
}

private struct GuppyWidgetBackgroundModifier: ViewModifier {
    let color: Color
    let isAccessory: Bool

    func body(content: Content) -> some View {
        if #available(iOS 17.0, *) {
            if isAccessory {
                content.containerBackground(.clear, for: .widget)
            } else {
                content.containerBackground(color, for: .widget)
            }
        } else {
            if isAccessory {
                content
            } else {
                content.background(color)
            }
        }
    }
}

struct GuppyCardWidgetEntryView: View {
    @Environment(\.widgetFamily) var family
    var entry: CardWidgetEntry

    private let widgetBg = Color(red: 0.06, green: 0.09, blue: 0.16)

    private var isAccessory: Bool {
        family == .accessoryCircular || family == .accessoryRectangular || family == .accessoryInline
    }

    var body: some View {
        contentView
            .modifier(GuppyWidgetBackgroundModifier(color: widgetBg, isAccessory: isAccessory))
    }

    @ViewBuilder
    private var contentView: some View {
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 2) {
                    Text("🃏").font(.caption)
                    Text(entry.card?.cleanHp.isEmpty == false ? "\(entry.card!.cleanHp)" : "TCG")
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
            VStack(spacing: 3) {
                if let img = entry.image {
                    Image(uiImage: img)
                        .resizable()
                        .scaledToFit()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                } else {
                    Text("🃏\n\(entry.card?.displayTitle ?? "GuppyCard")")
                        .font(.caption.bold())
                        .multilineTextAlignment(.center)
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                if entry.showOverlay, let card = entry.card {
                    Text(card.displayTitle)
                        .font(.caption2.bold())
                        .foregroundStyle(.white)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 2)
                        .padding(.horizontal, 5)
                        .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 6))
                }
            }
        case .systemLarge:
            // Portrait vertical layout (same lesson as Android widget_expanded_portrait.xml: big card on top, info below)
            VStack(spacing: 8) {
                if let img = entry.image {
                    Image(uiImage: img)
                        .resizable()
                        .scaledToFit()
                        .frame(maxHeight: 215)
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                } else {
                    RoundedRectangle(cornerRadius: 12)
                        .fill(Color.white.opacity(0.08))
                        .frame(maxWidth: .infinity, maxHeight: 215)
                        .overlay(Text("🃏").font(.largeTitle))
                }
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .center, spacing: 6) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(entry.card?.displayTitle ?? "GuppyCard")
                                .font(.headline)
                                .foregroundStyle(.white)
                                .lineLimit(1)
                            if let sub = entry.card?.subtitleLine, !sub.isEmpty {
                                Text(sub)
                                    .font(.caption2)
                                    .foregroundStyle(.cyan)
                                    .lineLimit(1)
                            }
                        }
                        Spacer(minLength: 4)
                        if #available(iOS 17.0, *) {
                            Button(intent: NextCardWidgetIntent()) {
                                Text("🎲 Далі")
                                    .font(.caption2.bold())
                            }
                            .buttonStyle(.borderedProminent)
                        }
                    }
                    let detailText = (entry.card?.attacksText.isEmpty == false ? entry.card!.attacksText : entry.card?.cleanRulesSummary) ?? ""
                    if !detailText.isEmpty {
                        Text(detailText)
                            .font(.caption2)
                            .foregroundStyle(.gray)
                            .lineLimit(3)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .padding(8)
                .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 10))
            }
        default:
            // .systemMedium — horizontal split (card left, info + button right)
            HStack(spacing: 10) {
                if let img = entry.image {
                    Image(uiImage: img)
                        .resizable()
                        .scaledToFit()
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                } else {
                    RoundedRectangle(cornerRadius: 10)
                        .fill(Color.white.opacity(0.08))
                        .frame(width: 90)
                        .overlay(Text("🃏").font(.title))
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

import Foundation
import SQLite3
import UIKit
import ImageIO
import zlib

private let SQLITE_TRANSIENT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

public enum CardDataMode: String, Codable, CaseIterable {
    case online = "ONLINE"
    case offlineSQLite = "OFFLINE_SQLITE"
}

public struct CardRecord: Codable, Identifiable, Equatable {
    public let id: String
    public let nameEn: String
    public let nameUk: String
    public let supertype: String
    public let element: String
    public let hp: String
    public let setNameUa: String
    public let cardNumber: String
    public let rarity: String
    public let priceUah: Double
    public let priceUsd: Double
    public let rulesSummary: String
    public let attacksText: String

    public init(
        id: String,
        nameEn: String,
        nameUk: String,
        supertype: String,
        element: String,
        hp: String,
        setNameUa: String,
        cardNumber: String,
        rarity: String,
        priceUah: Double,
        priceUsd: Double,
        rulesSummary: String,
        attacksText: String = ""
    ) {
        self.id = id
        self.nameEn = nameEn
        self.nameUk = nameUk
        self.supertype = supertype
        self.element = element
        self.hp = hp
        self.setNameUa = setNameUa
        self.cardNumber = cardNumber
        self.rarity = rarity
        self.priceUah = priceUah
        self.priceUsd = priceUsd
        self.rulesSummary = rulesSummary
        self.attacksText = attacksText
    }

    public var displayTitle: String {
        if !nameUk.isEmpty { return nameUk }
        if !nameEn.isEmpty { return nameEn }
        return id
    }

    public var cleanHp: String {
        let t = hp.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty || t == "0" || t.lowercased() == "null" || t == "<null>" {
            return ""
        }
        return t
    }

    public var priceBadge: String {
        guard priceUah > 0 else { return "" }
        if priceUah < 1 {
            return String(format: "%.2f ₴", locale: Locale(identifier: "en_US_POSIX"), priceUah)
        }
        return "\(Int(priceUah)) ₴"
    }

    public var subtitleLine: String {
        var parts: [String] = []
        if !cleanHp.isEmpty { parts.append("HP \(cleanHp)") }
        if !element.isEmpty { parts.append(element) }
        if !setNameUa.isEmpty { parts.append(setNameUa) }
        let badge = priceBadge
        if !badge.isEmpty { parts.append(badge) }
        return parts.joined(separator: " • ")
    }

    public var cleanRulesSummary: String {
        var s = rulesSummary.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return "" }
        s = s.replacingOccurrences(
            of: "^(?:Покемон|Тренер|Енергія):\\s*[^.]+?(?:\\([^)]*HP:[^)]*\\))?\\.\\s*",
            with: "",
            options: [.regularExpression, .caseInsensitive]
        )
        if !attacksText.isEmpty {
            s = s.replacingOccurrences(
                of: "Атака\\s*\\[[^\\]]+\\][\\s\\S]*$",
                with: "",
                options: [.regularExpression, .caseInsensitive]
            )
            s = s.trimmingCharacters(in: CharacterSet(charactersIn: ". ").union(.whitespacesAndNewlines))
        } else {
            s = s.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return s
    }
}

public struct FilterConfig: Codable, Equatable {
    public var element: String = ""
    public var supertype: String = ""
    public var searchQuery: String = ""
    public var onlyFavorites: Bool = false
    public var switchIntervalMinutes: Int = 30
    public var showOverlay: Bool = true

    public init() {}
}

public enum SharedPaths {
    public static let appGroupId = "group.com.guppylm.cardbase"

    public static var isRunningInExtension: Bool {
        Bundle.main.bundlePath.hasSuffix(".appex")
    }

    public static var containerURL: URL {
        if let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId) {
            return url
        }
        return FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
    }

    public static var userDefaults: UserDefaults {
        UserDefaults(suiteName: appGroupId) ?? .standard
    }

    public static var localSqliteURL: URL {
        containerURL.appendingPathComponent("guppylm_cards.db")
    }

    public static var onlineCatalogGzURL: URL {
        containerURL.appendingPathComponent("cards_web_v3.json.gz")
    }

    public static var legacyOnlineCatalogGzURL: URL {
        containerURL.appendingPathComponent("cards_web_v2.json.gz")
    }

    /// Tiny pre-filtered pool (~20 KB) shared with WidgetKit so the 30 MB extension NEVER gunzips the 48 MB JSON.
    public static var widgetPoolURL: URL {
        containerURL.appendingPathComponent("widget_pool_v1.json")
    }

    public static var imageCacheDir: URL {
        let dir = containerURL.appendingPathComponent("card_images", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        excludeFromBackup(dir)
        return dir
    }

    /// Apple App Store Guideline 2.23: large re-downloadable caches/databases must be excluded from iCloud Backup.
    public static func excludeFromBackup(_ url: URL) {
        var mutableUrl = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? mutableUrl.setResourceValues(values)
    }
}

public enum SharedStore {
    private static let filterKey = "guppy_filter_v1"
    private static let modeKey = "guppy_data_mode_v1"
    private static let favsKey = "guppy_favorites_v1"
    private static let currentCardKey = "guppy_current_card_v1"
    private static let intentPickedAtKey = "guppy_intent_picked_at_v1"

    public static func loadFilter() -> FilterConfig {
        guard let data = SharedPaths.userDefaults.data(forKey: filterKey),
              let cfg = try? JSONDecoder().decode(FilterConfig.self, from: data) else {
            return FilterConfig()
        }
        return cfg
    }

    public static func saveFilter(_ cfg: FilterConfig) {
        if let data = try? JSONEncoder().encode(cfg) {
            SharedPaths.userDefaults.set(data, forKey: filterKey)
        }
    }

    public static func loadDataMode() -> CardDataMode {
        let raw = SharedPaths.userDefaults.string(forKey: modeKey) ?? CardDataMode.online.rawValue
        return CardDataMode(rawValue: raw) ?? .online
    }

    public static func saveDataMode(_ mode: CardDataMode) {
        SharedPaths.userDefaults.set(mode.rawValue, forKey: modeKey)
    }

    public static func loadFavorites() -> Set<String> {
        let arr = SharedPaths.userDefaults.stringArray(forKey: favsKey) ?? []
        return Set(arr)
    }

    public static func toggleFavorite(_ cardId: String) -> Bool {
        var set = loadFavorites()
        let isFav: Bool
        if set.contains(cardId) {
            set.remove(cardId)
            isFav = false
        } else {
            set.insert(cardId)
            isFav = true
        }
        SharedPaths.userDefaults.set(Array(set), forKey: favsKey)
        return isFav
    }

    public static func saveCurrentCard(_ card: CardRecord) {
        if let data = try? JSONEncoder().encode(card) {
            SharedPaths.userDefaults.set(data, forKey: currentCardKey)
        }
    }

    public static func loadCurrentCard() -> CardRecord? {
        guard let data = SharedPaths.userDefaults.data(forKey: currentCardKey),
              let card = try? JSONDecoder().decode(CardRecord.self, from: data) else {
            return nil
        }
        return card
    }

    public static func saveIntentPickedAt(_ date: Date) {
        SharedPaths.userDefaults.set(date.timeIntervalSince1970, forKey: intentPickedAtKey)
    }

    public static func loadIntentPickedAt() -> Date? {
        guard let num = SharedPaths.userDefaults.object(forKey: intentPickedAtKey) as? NSNumber else {
            return nil
        }
        return Date(timeIntervalSince1970: num.doubleValue)
    }

    public static func saveWidgetPool(_ cards: [CardRecord]) {
        guard let data = try? JSONEncoder().encode(cards) else { return }
        try? data.write(to: SharedPaths.widgetPoolURL, options: .atomic)
        SharedPaths.excludeFromBackup(SharedPaths.widgetPoolURL)
    }

    public static func loadWidgetPool() -> [CardRecord] {
        guard let data = try? Data(contentsOf: SharedPaths.widgetPoolURL),
              let cards = try? JSONDecoder().decode([CardRecord].self, from: data) else {
            return []
        }
        return cards
    }
}

/// Typed Codable representation of cards_web.json.gz — skips ~26 unused fields and decodes JSON null HP cleanly.
struct RawCatalogCard: Decodable {
    let id: String?
    let name_en: String?
    let name_uk: String?
    let supertype: String?
    let primary_element: String?
    let hp: FlexibleString?
    let set_name_ua: String?
    let set_name_en: String?
    let card_number: FlexibleString?
    let rarity_name: String?
    let price_estimate_2026_uah: Double?
    let price_estimate_2026_usd: Double?
    let rules_summary: String?
    let attacks_json: String?
}

struct FlexibleString: Decodable {
    let value: String
    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            value = ""
        } else if let s = try? container.decode(String.self) {
            value = s
        } else if let i = try? container.decode(Int.self) {
            value = String(i)
        } else if let d = try? container.decode(Double.self) {
            value = String(d)
        } else {
            value = ""
        }
    }
}

struct RawAttack: Decodable {
    let name: String?
    let name_uk: String?
    let damage: FlexibleString?
    let text: String?
    let text_uk: String?
}

public enum CardCatalogParser {
    public static func formatAttacks(_ rawJson: String) -> String {
        let trimmed = rawJson.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty || trimmed == "[]" { return "" }
        guard let data = trimmed.data(using: .utf8),
              let attacks = try? JSONDecoder().decode([RawAttack].self, from: data) else {
            return ""
        }
        return attacks.compactMap { a -> String? in
            let name = (a.name_uk?.isEmpty == false ? a.name_uk! : (a.name ?? "")).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !name.isEmpty else { return nil }
            let dmg = (a.damage?.value ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let text = (a.text_uk?.isEmpty == false ? a.text_uk! : (a.text ?? "")).trimmingCharacters(in: .whitespacesAndNewlines)
            let header = dmg.isEmpty ? "⚔️ \(name)" : "⚔️ \(name) (\(dmg))"
            return text.isEmpty ? header : "\(header): \(text)"
        }.joined(separator: "\n")
    }

    public static func decodeCatalogJSON(_ jsonData: Data) throws -> [CardRecord] {
        let raw = try JSONDecoder().decode([RawCatalogCard].self, from: jsonData)
        var result: [CardRecord] = []
        result.reserveCapacity(raw.count)
        for o in raw {
            guard let id = o.id, !id.isEmpty else { continue }
            let setUa = o.set_name_ua?.isEmpty == false ? o.set_name_ua! : (o.set_name_en ?? "")
            result.append(
                CardRecord(
                    id: id,
                    nameEn: o.name_en ?? "",
                    nameUk: o.name_uk ?? "",
                    supertype: o.supertype ?? "",
                    element: o.primary_element ?? "",
                    hp: o.hp?.value ?? "",
                    setNameUa: setUa,
                    cardNumber: o.card_number?.value ?? "",
                    rarity: o.rarity_name ?? "",
                    priceUah: o.price_estimate_2026_uah ?? 0,
                    priceUsd: o.price_estimate_2026_usd ?? 0,
                    rulesSummary: o.rules_summary ?? "",
                    attacksText: formatAttacks(o.attacks_json ?? "")
                )
            )
        }
        return result
    }

    public static func normalizeSearchText(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !trimmed.isEmpty else { return "" }
        return trimmed
            .replacingOccurrences(of: "\u{2019}", with: "'")
            .replacingOccurrences(of: "\u{2018}", with: "'")
            .replacingOccurrences(of: "\u{02BC}", with: "'")
            .replacingOccurrences(of: "\u{02BB}", with: "'")
            .replacingOccurrences(of: "`", with: "'")
    }

    public static func energyKeyword(for element: String) -> String? {
        switch element {
        case "Вогонь": return "fire energy"
        case "Вода": return "water energy"
        case "Трава": return "grass energy"
        case "Електрика": return "lightning energy"
        case "Психіка": return "psychic energy"
        case "Бій": return "fighting energy"
        case "Темрява": return "darkness energy"
        case "Метал": return "metal energy"
        case "Фея": return "fairy energy"
        case "Дракон": return "dragon energy"
        case "Безбарвний": return "colorless energy"
        default: return nil
        }
    }

    public static func filterCards(_ all: [CardRecord], filter: FilterConfig, favorites: Set<String>) -> [CardRecord] {
        let q = normalizeSearchText(filter.searchQuery)
        let energyKw = (filter.supertype == "Енергія" && !filter.element.isEmpty)
            ? energyKeyword(for: filter.element)
            : nil
        return all.filter { c in
            if filter.onlyFavorites && !favorites.contains(c.id) { return false }
            if !filter.supertype.isEmpty && c.supertype != filter.supertype { return false }
            if !filter.element.isEmpty {
                if filter.supertype == "Тренер" {
                    // Trainers store primary_element == "Тренер"; ignore element filter so Trainer + Element works.
                } else if let kw = energyKw {
                    if !c.nameEn.lowercased().contains(kw) { return false }
                } else if c.element != filter.element {
                    return false
                }
            }
            if !q.isEmpty {
                let hit = normalizeSearchText(c.id).contains(q) ||
                    normalizeSearchText(c.nameUk).contains(q) ||
                    normalizeSearchText(c.nameEn).contains(q) ||
                    normalizeSearchText(c.cardNumber).contains(q)
                if !hit { return false }
            }
            return true
        }
    }
}

public enum TcgdexUrlResolver {
    private static let noScanSets: Set<String> = ["me55c", "mcd14", "mcd15", "mcd17", "mcd18"]

    private static let tcgdexDirectSets: [String: (String, String)] = [
        "me1": ("me", "me01"),
        "me2": ("me", "me02"),
        "me2pt5": ("me", "me02.5"),
        "me3": ("me", "me03"),
        "me4": ("me", "me04"),
        "me5": ("me", "me05"),
        "me6": ("me", "me06"),
        "me55": ("me", "30th")
    ]

    private static let tcgdexExplicitFallbackSets: [String: (String, String)] = [
        "swsh9tg": ("swsh", "swsh9"),
        "swsh10tg": ("swsh", "swsh10"),
        "swsh11tg": ("swsh", "swsh11"),
        "swsh12tg": ("swsh", "swsh12"),
        "swsh12pt5gg": ("swsh", "swsh12.5"),
        "swsh45sv": ("swsh", "swsh4.5"),
        "sm35": ("sm", "sm3.5"),
        "sm75": ("sm", "sm7.5"),
        "sm115": ("sm", "sm11.5"),
        "sma": ("sm", "sma"),
        "cel25": ("swsh", "cel25"),
        "cel25c": ("swsh", "cel25"),
        "pgo": ("swsh", "pgo"),
        "det1": ("sm", "det1"),
        "g1": ("xy", "g1"),
        "dc1": ("xy", "dc1"),
        "dv1": ("bw", "dv1"),
        "col1": ("col", "col1"),
        "pop1": ("pop", "pop1"),
        "pop2": ("pop", "pop2"),
        "pop3": ("pop", "pop3"),
        "pop4": ("pop", "pop4"),
        "pop5": ("pop", "pop5"),
        "pop6": ("pop", "pop6"),
        "pop7": ("pop", "pop7"),
        "pop8": ("pop", "pop8"),
        "pop9": ("pop", "pop9"),
        "np": ("pop", "np"),
        "si1": ("neo", "si1"),
        "ru1": ("pl", "ru1")
    ]

    private static let prefixes: [(String, String)] = [
        ("swsh", "swsh"), ("hgss", "hgss"), ("ecard", "ecard"), ("base", "base"),
        ("gym", "gym"), ("neo", "neo"), ("sm", "sm"), ("xy", "xy"),
        ("bw", "bw"), ("pl", "pl"), ("dp", "dp"), ("ex", "ex")
    ]

    public static func candidateUrls(for cardId: String, preferHiRes: Bool = true) -> [URL] {
        let trimmed = cardId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let dash = trimmed.lastIndex(of: "-") else { return [] }
        let rawSet = String(trimmed[..<dash])
        let rawNum = String(trimmed[trimmed.index(after: dash)...]).components(separatedBy: "/").first ?? ""
        guard !rawSet.isEmpty, !rawNum.isEmpty else { return [] }

        let lowSet = rawSet.lowercased()
        if noScanSets.contains(lowSet) {
            return []
        }

        var nums: [String] = []
        if Int(rawNum) != nil && rawNum.count < 3 {
            nums.append(String(repeating: "0", count: 3 - rawNum.count) + rawNum)
        }
        nums.append(rawNum)

        if let direct = tcgdexDirectSets[lowSet] {
            var directList: [String] = []
            for n in nums {
                directList.append("https://assets.tcgdex.net/en/\(direct.0)/\(direct.1)/\(n)/high.webp")
                directList.append("https://assets.tcgdex.net/en/\(direct.0)/\(direct.1)/\(n)/high.png")
            }
            return directList.compactMap { URL(string: $0) }
        }

        var list: [String] = []
        if preferHiRes {
            list.append("https://images.pokemontcg.io/\(rawSet)/\(rawNum)_hires.png")
        }
        list.append("https://images.pokemontcg.io/\(rawSet)/\(rawNum).png")

        var setPairs: [(String, String)] = []
        if let explicit = tcgdexExplicitFallbackSets[lowSet] {
            setPairs = [explicit]
        } else if lowSet == "rsv10pt5" {
            setPairs = [("sv", "sv10.5w"), ("sv", "sv10.5b")]
        } else if lowSet == "zsv10pt5" {
            setPairs = [("sv", "sv10.5b"), ("sv", "sv10.5w")]
        } else if lowSet == "me55" {
            setPairs = [("me", "30th")]
        } else if lowSet.hasPrefix("me") {
            let rest = String(lowSet.dropFirst(2)).replacingOccurrences(of: "pt", with: ".")
            let first = rest.components(separatedBy: ".").first ?? ""
            if first.count == 1, Int(first) != nil { setPairs.append(("me", "me0\(rest)")) }
            setPairs.append(("me", "me\(rest)"))
        } else if lowSet.hasPrefix("sv") {
            let rest = String(lowSet.dropFirst(2)).replacingOccurrences(of: "pt", with: ".")
            let first = rest.components(separatedBy: ".").first ?? ""
            if first.count == 1, Int(first) != nil { setPairs.append(("sv", "sv0\(rest)")) }
            setPairs.append(("sv", "sv\(rest)"))
        } else {
            let norm = lowSet.replacingOccurrences(of: "pt", with: ".")
            for (pref, serie) in prefixes where lowSet.hasPrefix(pref) {
                setPairs.append((serie, norm))
                break
            }
        }

        for (serie, tSet) in setPairs {
            for n in nums {
                list.append("https://assets.tcgdex.net/en/\(serie)/\(tSet)/\(n)/high.png")
                list.append("https://assets.tcgdex.net/en/\(serie)/\(tSet)/\(n)/high.webp")
            }
        }
        return list.compactMap { URL(string: $0) }
    }
}

public enum GzipDecompressor {
    public static func gunzip(_ data: Data) throws -> Data {
        guard data.count >= 2 else { return data }
        let bytes = [UInt8](data.prefix(2))
        if !(bytes[0] == 0x1f && bytes[1] == 0x8b) {
            return data
        }
        var stream = z_stream()
        var status = inflateInit2_(&stream, 15 + 32, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard status == Z_OK else {
            throw NSError(domain: "Gzip", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "inflateInit2 failed"])
        }
        defer { inflateEnd(&stream) }

        var output = Data(capacity: data.count * 4)
        let chunkSize = 65536
        var buffer = [UInt8](repeating: 0, count: chunkSize)

        data.withUnsafeBytes { rawBuf in
            guard let basePtr = rawBuf.bindMemory(to: Bytef.self).baseAddress else { return }
            stream.next_in = UnsafeMutablePointer<Bytef>(mutating: basePtr)
            stream.avail_in = uInt(data.count)

            repeat {
                let produced: Int = buffer.withUnsafeMutableBytes { outBuf in
                    stream.next_out = outBuf.bindMemory(to: Bytef.self).baseAddress
                    stream.avail_out = uInt(chunkSize)
                    status = inflate(&stream, Z_NO_FLUSH)
                    return chunkSize - Int(stream.avail_out)
                }
                if produced > 0 {
                    output.append(buffer, count: produced)
                }
            } while status == Z_OK
        }

        guard status == Z_STREAM_END else {
            throw NSError(domain: "Gzip", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "gzip stream incomplete"])
        }
        return output
    }
}

public final class CardDatabaseService {
    public static let shared = CardDatabaseService()
    private static let onlineURL = URL(string: "https://tspitbull1.github.io/cardbase/cards_web.json.gz?v=2026-12-30-v3")!
    private static let sqliteGzURL = URL(string: "https://raw.githubusercontent.com/tspitbull1/cardbase/main/src-tauri/resources/guppylm_cards.db.gz")!
    private static let maxImageCacheBytes: Int64 = 100 * 1024 * 1024
    private static let catalogRefreshIntervalSeconds: TimeInterval = 86_400
    private static let staleRefreshRetryCooldownSeconds: TimeInterval = 300

    private let memoryLock = NSLock()
    private var onlineMemoryCache: [CardRecord]?
    private var lastRefreshAttemptAt: Date?

    private func getCachedCatalog() -> [CardRecord]? {
        memoryLock.lock()
        defer { memoryLock.unlock() }
        return onlineMemoryCache
    }

    private func setCachedCatalog(_ cards: [CardRecord]) {
        memoryLock.lock()
        defer { memoryLock.unlock() }
        onlineMemoryCache = cards
    }

    private func getLastRefreshAttemptAt() -> Date? {
        memoryLock.lock()
        defer { memoryLock.unlock() }
        return lastRefreshAttemptAt
    }

    private func setLastRefreshAttemptAt(_ date: Date?) {
        memoryLock.lock()
        defer { memoryLock.unlock() }
        lastRefreshAttemptAt = date
    }

    private func cleanupLegacyOnlineCatalogIfNeeded() {
        let legacy = SharedPaths.legacyOnlineCatalogGzURL
        if FileManager.default.fileExists(atPath: legacy.path) {
            try? FileManager.default.removeItem(at: legacy)
        }
    }

    public var isLocalSqliteInstalled: Bool {
        let attrs = try? FileManager.default.attributesOfItem(atPath: SharedPaths.localSqliteURL.path)
        let sz = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        return sz > 100_000
    }

    public var localSqliteBytes: Int64 {
        let attrs = try? FileManager.default.attributesOfItem(atPath: SharedPaths.localSqliteURL.path)
        return (attrs?[.size] as? NSNumber)?.int64Value ?? 0
    }

    public func downloadLocalSqlite() async throws -> Int64 {
        let (data, resp) = try await URLSession.shared.data(from: Self.sqliteGzURL)
        guard let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw NSError(domain: "GuppyDB", code: 1, userInfo: [NSLocalizedDescriptionKey: "Помилка завантаження SQLite БД"])
        }
        let unpacked = try GzipDecompressor.gunzip(data)
        guard unpacked.count > 100_000 else {
            throw NSError(domain: "GuppyDB", code: 2, userInfo: [NSLocalizedDescriptionKey: "Пошкоджений архів SQLite БД"])
        }
        try unpacked.write(to: SharedPaths.localSqliteURL, options: .atomic)
        SharedPaths.excludeFromBackup(SharedPaths.localSqliteURL)
        SharedStore.saveDataMode(.offlineSQLite)
        return Int64(unpacked.count)
    }

    public func deleteLocalSqlite() {
        try? FileManager.default.removeItem(at: SharedPaths.localSqliteURL)
        SharedStore.saveDataMode(.online)
    }

    /// Populates a compact 60-card filtered pool (~20 KB) for the 30 MB WidgetKit extension.
    public func refreshWidgetPool(filter: FilterConfig) async {
        guard !SharedPaths.isRunningInExtension else { return }
        if SharedStore.loadDataMode() == .offlineSQLite && isLocalSqliteInstalled {
            return
        }
        if let all = try? await loadOnlineCatalog() {
            let favs = filter.onlyFavorites ? SharedStore.loadFavorites() : []
            let matching = CardCatalogParser.filterCards(all, filter: filter, favorites: favs)
            let sample = Array(matching.shuffled().prefix(60))
            SharedStore.saveWidgetPool(sample)
        }
    }

    public func fetchRandomCard(filter: FilterConfig, excludeId: String? = nil, persistCurrent: Bool = true) async -> CardRecord? {
        // 1. Offline SQLite works safely in BOTH Main App and 30 MB WidgetKit extension (<2 MB RAM).
        // Never fall through to network/online catalog when offline SQLite is active.
        if SharedStore.loadDataMode() == .offlineSQLite && isLocalSqliteInstalled {
            if let card = querySqliteRandom(at: SharedPaths.localSqliteURL.path, filter: filter, favorites: SharedStore.loadFavorites(), excludeId: excludeId) {
                if persistCurrent { SharedStore.saveCurrentCard(card) }
                return card
            }
            return nil
        }

        // 2. Inside WidgetKit extension (30 MB Jetsam ceiling): NEVER gunzip the 48 MB JSON; read tiny widget_pool_v1.json!
        if SharedPaths.isRunningInExtension {
            let favs = filter.onlyFavorites ? SharedStore.loadFavorites() : []
            let cachedPool = SharedStore.loadWidgetPool()
            let matching = CardCatalogParser.filterCards(cachedPool, filter: filter, favorites: favs)
            guard !matching.isEmpty else {
                return nil
            }
            let pool = (excludeId != nil && matching.count > 1) ? matching.filter { $0.id != excludeId } : matching
            if let picked = pool.randomElement() {
                if persistCurrent { SharedStore.saveCurrentCard(picked) }
                return picked
            }
            return nil
        }

        // 3. Main App online mode: decode Codable catalog and keep widget_pool_v1.json warm for WidgetKit.
        if let all = try? await loadOnlineCatalog() {
            let favs = filter.onlyFavorites ? SharedStore.loadFavorites() : []
            let matching = CardCatalogParser.filterCards(all, filter: filter, favorites: favs)
            if matching.isEmpty {
                SharedStore.saveWidgetPool([])
                return nil
            }
            if SharedStore.loadWidgetPool().isEmpty {
                SharedStore.saveWidgetPool(Array(matching.shuffled().prefix(60)))
            }
            let pool = (excludeId != nil && matching.count > 1) ? matching.filter { $0.id != excludeId } : matching
            if let picked = pool.randomElement() {
                if persistCurrent { SharedStore.saveCurrentCard(picked) }
                return picked
            }
            return nil
        }

        if let current = SharedStore.loadCurrentCard() {
            let favs = filter.onlyFavorites ? SharedStore.loadFavorites() : []
            if !CardCatalogParser.filterCards([current], filter: filter, favorites: favs).isEmpty {
                return current
            }
        }
        return nil
    }

    public func fetchSampleCards(filter: FilterConfig, limit: Int = 12) async -> [CardRecord] {
        var result: [CardRecord] = []
        var seen = Set<String>()
        for _ in 0..<(limit * 2) {
            if result.count >= limit { break }
            if let card = await fetchRandomCard(filter: filter, excludeId: result.last?.id), !seen.contains(card.id) {
                seen.insert(card.id)
                result.append(card)
            }
        }
        return result
    }

    public func loadOnlineCatalog(forceRefresh: Bool = false) async throws -> [CardRecord] {
        cleanupLegacyOnlineCatalogIfNeeded()

        let fm = FileManager.default
        let cacheURL = SharedPaths.onlineCatalogGzURL
        let attrs = try? fm.attributesOfItem(atPath: cacheURL.path)
        let modDate = attrs?[.modificationDate] as? Date
        let isCacheStale: Bool = {
            guard let modDate else { return false }
            return Date().timeIntervalSince(modDate) > Self.catalogRefreshIntervalSeconds
        }()
        let withinRetryCooldown: Bool = {
            guard let lastAttempt = getLastRefreshAttemptAt() else { return false }
            return Date().timeIntervalSince(lastAttempt) < Self.staleRefreshRetryCooldownSeconds
        }()

        if !forceRefresh, (!isCacheStale || withinRetryCooldown), let cached = getCachedCatalog(), !cached.isEmpty {
            return cached
        }

        let diskExists = fm.fileExists(atPath: cacheURL.path)
        let existingDiskData: Data? = diskExists ? (try? Data(contentsOf: cacheURL)) : nil
        let hasValidDiskCache = (existingDiskData?.count ?? 0) > 100_000

        let gzData: Data
        let usedDiskCache: Bool
        if forceRefresh {
            gzData = try await downloadOnlineCatalogGz()
            setLastRefreshAttemptAt(nil)
            usedDiskCache = false
        } else if hasValidDiskCache && !isCacheStale, let disk = existingDiskData {
            gzData = disk
            usedDiskCache = true
        } else if hasValidDiskCache && isCacheStale, let disk = existingDiskData {
            if !withinRetryCooldown, let fresh = try? await downloadOnlineCatalogGz() {
                gzData = fresh
                setLastRefreshAttemptAt(nil)
                usedDiskCache = false
            } else {
                if !withinRetryCooldown {
                    setLastRefreshAttemptAt(Date())
                }
                gzData = disk
                usedDiskCache = true
            }
        } else {
            gzData = try await downloadOnlineCatalogGz()
            setLastRefreshAttemptAt(nil)
            usedDiskCache = false
        }

        do {
            let cards = try autoreleasepool {
                let jsonData = try GzipDecompressor.gunzip(gzData)
                return try CardCatalogParser.decodeCatalogJSON(jsonData)
            }
            setCachedCatalog(cards)
            return cards
        } catch {
            // Auto-recover once if cached .gz was truncated/corrupted (parity with Android CardRepository)
            if usedDiskCache {
                try? fm.removeItem(at: cacheURL)
                let freshGz = try await downloadOnlineCatalogGz()
                setLastRefreshAttemptAt(nil)
                let cards = try autoreleasepool {
                    let jsonData = try GzipDecompressor.gunzip(freshGz)
                    return try CardCatalogParser.decodeCatalogJSON(jsonData)
                }
                setCachedCatalog(cards)
                return cards
            }
            throw error
        }
    }

    private func downloadOnlineCatalogGz() async throws -> Data {
        cleanupLegacyOnlineCatalogIfNeeded()
        let (downloaded, resp) = try await URLSession.shared.data(from: Self.onlineURL)
        guard let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode), downloaded.count > 100_000 else {
            throw NSError(domain: "GuppyDB", code: 3, userInfo: [NSLocalizedDescriptionKey: "Не вдалося завантажити онлайн-каталог"])
        }
        try? downloaded.write(to: SharedPaths.onlineCatalogGzURL, options: .atomic)
        SharedPaths.excludeFromBackup(SharedPaths.onlineCatalogGzURL)
        return downloaded
    }

    public func querySqliteRandom(
        at dbPath: String,
        filter: FilterConfig,
        favorites: Set<String>,
        excludeId: String?
    ) -> CardRecord? {
        var db: OpaquePointer?
        guard sqlite3_open_v2(dbPath, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK,
              let dbPtr = db else {
            return nil
        }
        defer { sqlite3_close(dbPtr) }

        var clauses: [String] = []
        var bindings: [String] = []
        if !filter.supertype.isEmpty {
            clauses.append("supertype = ?")
            bindings.append(filter.supertype)
        }
        if !filter.element.isEmpty {
            if filter.supertype == "Тренер" {
                // Trainers store primary_element == "Тренер"; ignore element filter so Trainer + Element works.
            } else if filter.supertype == "Енергія",
                      let kw = CardCatalogParser.energyKeyword(for: filter.element) {
                clauses.append("LOWER(COALESCE(name_en,'')) LIKE ?")
                bindings.append("%\(kw)%")
            } else {
                clauses.append("primary_element = ?")
                bindings.append(filter.element)
            }
        }
        if filter.onlyFavorites {
            let favs = Array(favorites)
            if favs.isEmpty { return nil }
            let ph = favs.map { _ in "?" }.joined(separator: ",")
            clauses.append("id IN (\(ph))")
            bindings.append(contentsOf: favs)
        }

        let q = CardCatalogParser.normalizeSearchText(filter.searchQuery)
        if q.isEmpty, let excl = excludeId, !excl.isEmpty {
            clauses.append("id != ?")
            bindings.append(excl)
        }

        let whereSql = clauses.isEmpty ? "1=1" : clauses.joined(separator: " AND ")
        let limitSql = q.isEmpty ? "ORDER BY RANDOM() LIMIT 1" : ""
        let sql = """
        SELECT id, COALESCE(name_en,''), COALESCE(name_uk,''), COALESCE(supertype,''),
               COALESCE(primary_element,''), COALESCE(hp,''), COALESCE(set_name_ua, set_name_en, ''),
               COALESCE(card_number,''), COALESCE(rarity_name,''), COALESCE(price_estimate_2026_uah, 0),
               COALESCE(price_estimate_2026_usd, 0), COALESCE(rules_summary,''), COALESCE(attacks_json,'')
        FROM cards WHERE \(whereSql) \(limitSql)
        """

        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(dbPtr, sql, -1, &stmt, nil) == SQLITE_OK, let s = stmt else {
            return nil
        }
        defer { sqlite3_finalize(s) }

        for (idx, val) in bindings.enumerated() {
            sqlite3_bind_text(s, Int32(idx + 1), (val as NSString).utf8String, -1, SQLITE_TRANSIENT)
        }

        func col(_ i: Int32) -> String {
            guard let cStr = sqlite3_column_text(s, i) else { return "" }
            return String(cString: cStr)
        }

        func readRow() -> CardRecord {
            CardRecord(
                id: col(0),
                nameEn: col(1),
                nameUk: col(2),
                supertype: col(3),
                element: col(4),
                hp: col(5),
                setNameUa: col(6),
                cardNumber: col(7),
                rarity: col(8),
                priceUah: sqlite3_column_double(s, 9),
                priceUsd: sqlite3_column_double(s, 10),
                rulesSummary: col(11),
                attacksText: CardCatalogParser.formatAttacks(col(12))
            )
        }

        if q.isEmpty {
            if sqlite3_step(s) == SQLITE_ROW {
                return readRow()
            }
            if excludeId != nil {
                return querySqliteRandom(at: dbPath, filter: filter, favorites: favorites, excludeId: nil)
            }
            return nil
        } else {
            // Unicode case-insensitive Cyrillic/Latin search across ALL matching rows (reservoir sampling keeps RAM tiny for WidgetKit)
            var chosen: CardRecord?
            var chosenCount = 0
            var excludedFallback: CardRecord?
            while sqlite3_step(s) == SQLITE_ROW {
                let id = col(0)
                let en = col(1)
                let uk = col(2)
                let num = col(7)
                if CardCatalogParser.normalizeSearchText(id).contains(q) ||
                    CardCatalogParser.normalizeSearchText(en).contains(q) ||
                    CardCatalogParser.normalizeSearchText(uk).contains(q) ||
                    CardCatalogParser.normalizeSearchText(num).contains(q) {
                    if let excl = excludeId, !excl.isEmpty, id == excl {
                        if excludedFallback == nil {
                            excludedFallback = readRow()
                        }
                    } else {
                        chosenCount += 1
                        if Int.random(in: 0..<chosenCount) == 0 {
                            chosen = readRow()
                        }
                    }
                }
            }
            return chosen ?? excludedFallback
        }
    }

    public func loadCachedCardImage(cardId: String, maxPixelSize: CGFloat = 340) -> UIImage? {
        let safe = cardId.replacingOccurrences(of: "/", with: "_")
        let cachedURL = SharedPaths.imageCacheDir.appendingPathComponent("\(safe).img")
        guard FileManager.default.fileExists(atPath: cachedURL.path) else { return nil }
        return Self.downsampledImage(at: cachedURL, maxPixelSize: maxPixelSize)
    }

    public func loadCardImage(cardId: String, maxPixelSize: CGFloat = 520) async -> UIImage? {
        let safe = cardId.replacingOccurrences(of: "/", with: "_")
        let cachedURL = SharedPaths.imageCacheDir.appendingPathComponent("\(safe).img")
        if FileManager.default.fileExists(atPath: cachedURL.path),
           let img = Self.downsampledImage(at: cachedURL, maxPixelSize: maxPixelSize) {
            try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: cachedURL.path)
            return img
        }
        for url in TcgdexUrlResolver.candidateUrls(for: cardId, preferHiRes: maxPixelSize >= 500) {
            if let (data, resp) = try? await URLSession.shared.data(from: url),
               let http = resp as? HTTPURLResponse,
               (200...299).contains(http.statusCode),
               data.count > 512 {
                try? data.write(to: cachedURL, options: .atomic)
                SharedPaths.excludeFromBackup(cachedURL)
                trimImageCacheIfNeeded()
                if let img = Self.downsampledImage(at: cachedURL, maxPixelSize: maxPixelSize) {
                    return img
                }
            }
        }
        return nil
    }

    private func trimImageCacheIfNeeded() {
        let fm = FileManager.default
        let dir = SharedPaths.imageCacheDir
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
        guard let urls = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles]) else {
            return
        }
        var items: [(url: URL, size: Int64, date: Date)] = []
        var total: Int64 = 0
        for u in urls where u.pathExtension == "img" {
            let vals = try? u.resourceValues(forKeys: Set(keys))
            let sz = Int64(vals?.fileSize ?? 0)
            let dt = vals?.contentModificationDate ?? Date.distantPast
            items.append((u, sz, dt))
            total += sz
        }
        guard total > Self.maxImageCacheBytes else { return }
        let targetBytes: Int64 = 80 * 1024 * 1024
        for entry in items.sorted(by: { $0.date < $1.date }) {
            try? fm.removeItem(at: entry.url)
            total -= entry.size
            if total <= targetBytes { break }
        }
    }

    public static func downsampledImage(at url: URL, maxPixelSize: CGFloat) -> UIImage? {
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let src = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary) else { return nil }
        let thumbOpts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary) else { return nil }
        return UIImage(cgImage: cg)
    }
}

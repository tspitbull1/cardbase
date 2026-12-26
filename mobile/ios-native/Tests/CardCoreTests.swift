import XCTest
import SQLite3
@testable import GuppyCardApp

final class CardCoreTests: XCTestCase {

    func testNullHpAndAttacksDecodeCleanly() throws {
        let sampleJson = """
        [
          {
            "id": "base1-4",
            "name_en": "Charizard",
            "name_uk": "Чарізард",
            "supertype": "Покемон",
            "primary_element": "Вогонь",
            "hp": "120",
            "set_name_ua": "Базовий сет",
            "card_number": "4",
            "rarity_name": "Rare Holo",
            "price_estimate_2026_uah": 41000.0,
            "price_estimate_2026_usd": 1000.0,
            "rules_summary": "Покемон: Чарізард",
            "attacks_json": "[{\\"name\\":\\"Вогняний оберт\\",\\"damage\\":\\"100\\",\\"text\\":\\"Скиньте 2 енергії\\"}]"
          },
          {
            "id": "base1-88",
            "name_en": "Professor Oak",
            "name_uk": "Професор Дуб",
            "supertype": "Тренер",
            "primary_element": "Тренер",
            "hp": null,
            "set_name_ua": "Базовий сет",
            "card_number": "88",
            "rarity_name": "Uncommon",
            "price_estimate_2026_uah": 55.0,
            "price_estimate_2026_usd": 1.3,
            "rules_summary": "Тренер: Професор Дуб",
            "attacks_json": null
          }
        ]
        """.data(using: .utf8)!

        let cards = try CardCatalogParser.decodeCatalogJSON(sampleJson)
        XCTAssertEqual(cards.count, 2)

        let charizard = cards[0]
        XCTAssertEqual(charizard.cleanHp, "120")
        XCTAssertTrue(charizard.subtitleLine.contains("HP 120"))
        XCTAssertTrue(charizard.attacksText.contains("⚔️ Вогняний оберт (100)"))

        let oak = cards[1]
        XCTAssertEqual(oak.cleanHp, "")
        XCTAssertFalse(oak.subtitleLine.contains("<null>"))
        XCTAssertFalse(oak.subtitleLine.contains("HP"))
        XCTAssertEqual(oak.attacksText, "")
    }

    func testTcgdexUrlResolverHandlesClassicModernAndSlashCards() {
        let classic = TcgdexUrlResolver.candidateUrls(for: "base1-4", preferHiRes: true).map(\.absoluteString)
        XCTAssertTrue(classic.contains("https://images.pokemontcg.io/base1/4_hires.png"))
        XCTAssertTrue(classic.contains("https://assets.tcgdex.net/en/base/base1/004/high.png"))

        let sv = TcgdexUrlResolver.candidateUrls(for: "sv3pt5-199", preferHiRes: true).map(\.absoluteString)
        XCTAssertTrue(sv.contains("https://assets.tcgdex.net/en/sv/sv03.5/199/high.webp"))

        let slash = TcgdexUrlResolver.candidateUrls(for: "bw10-29/101", preferHiRes: false).map(\.absoluteString)
        XCTAssertTrue(slash.contains("https://images.pokemontcg.io/bw10/29.png"))
    }

    func testUnicodeFilterAndWidgetPoolPersistence() {
        let cards = [
            CardRecord(id: "base1-58", nameEn: "Pikachu", nameUk: "Пікачу", supertype: "Покемон", element: "Електрика", hp: "40", setNameUa: "Базовий сет", cardNumber: "58", rarity: "Common", priceUah: 40, priceUsd: 1, rulesSummary: ""),
            CardRecord(id: "base1-4", nameEn: "Charizard", nameUk: "Чарізард", supertype: "Покемон", element: "Вогонь", hp: "120", setNameUa: "Базовий сет", cardNumber: "4", rarity: "Rare Holo", priceUah: 41000, priceUsd: 1000, rulesSummary: "")
        ]
        var f = FilterConfig()
        f.searchQuery = "пікачу"
        f.element = "Електрика"
        let matched = CardCatalogParser.filterCards(cards, filter: f, favorites: [])
        XCTAssertEqual(matched.map(\.id), ["base1-58"])

        SharedStore.saveWidgetPool(cards)
        let loaded = SharedStore.loadWidgetPool()
        XCTAssertEqual(loaded.count, 2)
    }

    func testSqliteTransientAndUnicodeSearch() throws {
        let tmpPath = NSTemporaryDirectory() + "guppy_ios_test_\(UUID().uuidString).db"
        defer { try? FileManager.default.removeItem(atPath: tmpPath) }

        var db: OpaquePointer?
        XCTAssertEqual(sqlite3_open(tmpPath, &db), SQLITE_OK)
        defer { sqlite3_close(db) }

        let createSql = """
        CREATE TABLE cards (
            id TEXT PRIMARY KEY, name_en TEXT, name_uk TEXT, supertype TEXT,
            primary_element TEXT, hp TEXT, set_name_ua TEXT, set_name_en TEXT,
            card_number TEXT, rarity_name TEXT, price_estimate_2026_uah REAL,
            price_estimate_2026_usd REAL, rules_summary TEXT, attacks_json TEXT
        );
        INSERT INTO cards VALUES ('base1-58','Pikachu','Пікачу','Покемон','Електрика','40','Базовий сет','Base Set','58','Common',40.0,1.0,'Електричний покемон','[]');
        INSERT INTO cards VALUES ('base1-4','Charizard','Чарізард','Покемон','Вогонь','120','Базовий сет','Base Set','4','Rare Holo',41000.0,1000.0,'Вогняний дракон','[]');
        """
        XCTAssertEqual(sqlite3_exec(db, createSql, nil, nil, nil), SQLITE_OK)

        var filter = FilterConfig()
        filter.element = "Електрика"
        filter.searchQuery = "пікачу"
        let found = CardDatabaseService.shared.querySqliteRandom(at: tmpPath, filter: filter, favorites: [], excludeId: nil)
        XCTAssertEqual(found?.id, "base1-58")
        XCTAssertEqual(found?.nameUk, "Пікачу")
    }

    func testNoScanAndDirectTcgdexSets() {
        XCTAssertTrue(TcgdexUrlResolver.candidateUrls(for: "me55c-1").isEmpty)
        XCTAssertTrue(TcgdexUrlResolver.candidateUrls(for: "mcd14-1").isEmpty)

        let me55 = TcgdexUrlResolver.candidateUrls(for: "me55-1").map(\.absoluteString)
        XCTAssertEqual(me55.first, "https://assets.tcgdex.net/en/me/30th/001/high.webp")
        XCTAssertFalse(me55.contains { $0.contains("pokemontcg.io") })

        let me25 = TcgdexUrlResolver.candidateUrls(for: "me2pt5-12").map(\.absoluteString)
        XCTAssertEqual(me25.first, "https://assets.tcgdex.net/en/me/me02.5/012/high.webp")
        XCTAssertFalse(me25.contains { $0.contains("pokemontcg.io") })
    }

    func testCleanRulesSummaryDeduplicatesAttacks() {
        let pokemon = CardRecord(
            id: "dp6-15",
            nameEn: "Regigigas",
            nameUk: "Регігігас",
            supertype: "Покемон",
            element: "Безбарвний",
            hp: "120",
            setNameUa: "Пробудження Легенд",
            cardNumber: "15",
            rarity: "Rare",
            priceUah: 656,
            priceUsd: 16,
            rulesSummary: "Покемон: Регігігас (HP: 120, Тип: Colorless). [Поке-здібність: Повільний старт] Не може атакувати. Атака [Стискаючий Хват] (Шкода: 120): 40 замість 120.",
            attacksText: "⚔️ Стискаючий Хват (120): 40 замість 120."
        )
        XCTAssertEqual(pokemon.cleanRulesSummary, "[Поке-здібність: Повільний старт] Не може атакувати")
        XCTAssertFalse(pokemon.cleanRulesSummary.contains("Атака ["))
        XCTAssertFalse(pokemon.cleanRulesSummary.contains("HP: 120"))

        let trainer = CardRecord(
            id: "xy6-107",
            nameEn: "Wally",
            nameUk: "Валлі",
            supertype: "Тренер",
            element: "Тренер",
            hp: "",
            setNameUa: "Ревучі небеса",
            cardNumber: "107",
            rarity: "Ultra Rare",
            priceUah: 698,
            priceUsd: 17,
            rulesSummary: "Покемон: Валлі. Шукай у колоді еволюцію.",
            attacksText: ""
        )
        XCTAssertEqual(trainer.cleanRulesSummary, "Шукай у колоді еволюцію.")
    }
}

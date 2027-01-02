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

    func testCleanRulesSummaryStripsTrainerEnergyAndZeroAttackHeaders() {
        let realTrainer = CardRecord(
            id: "base1-88",
            nameEn: "Professor Oak",
            nameUk: "Професор Дуб",
            supertype: "Тренер",
            element: "Тренер",
            hp: "",
            setNameUa: "Базовий сет",
            cardNumber: "88",
            rarity: "Uncommon",
            priceUah: 55,
            priceUsd: 1.3,
            rulesSummary: "Тренер: Професор Дуб. Скиньте руку та візьміть 7 карт.",
            attacksText: ""
        )
        XCTAssertEqual(realTrainer.cleanRulesSummary, "Скиньте руку та візьміть 7 карт.")

        let energy = CardRecord(
            id: "sv1-257",
            nameEn: "Basic Fire Energy",
            nameUk: "Базова Вогняна Енергія",
            supertype: "Енергія",
            element: "Енергія",
            hp: "",
            setNameUa: "Скарлет і Вайолет",
            cardNumber: "257",
            rarity: "Hyper Rare",
            priceUah: 120,
            priceUsd: 3,
            rulesSummary: "Енергія: Базова Вогняна Енергія. Надає 1 Вогняну енергію.",
            attacksText: ""
        )
        XCTAssertEqual(energy.cleanRulesSummary, "Надає 1 Вогняну енергію.")

        let zeroAttackPokemon = CardRecord(
            id: "sv3pt5-11",
            nameEn: "Metapod",
            nameUk: "Метапод",
            supertype: "Покемон",
            element: "Трава",
            hp: "70",
            setNameUa: "151",
            cardNumber: "11",
            rarity: "Common",
            priceUah: 10,
            priceUsd: 0.25,
            rulesSummary: "Покемон: Метапод (HP: 70, Тип: Grass). [Здібність: Панцир] Отримує на 20 менше шкоди.",
            attacksText: ""
        )
        XCTAssertEqual(zeroAttackPokemon.cleanRulesSummary, "[Здібність: Панцир] Отримує на 20 менше шкоди.")

        let noHpPokemon = CardRecord(
            id: "base1-58",
            nameEn: "Pikachu",
            nameUk: "Пікачу",
            supertype: "Покемон",
            element: "Електрика",
            hp: "40",
            setNameUa: "Базовий сет",
            cardNumber: "58",
            rarity: "Common",
            priceUah: 40,
            priceUsd: 1,
            rulesSummary: "Покемон: Пікачу. [Здібність: Статика] Паралізує суперника. Атака [Удар] (Шкода: 20): Киньте монету.",
            attacksText: "⚔️ Удар (20): Киньте монету."
        )
        XCTAssertEqual(noHpPokemon.cleanRulesSummary, "[Здібність: Статика] Паралізує суперника")
    }

    func testSubOneUahPriceFormatting() {
        let cheap = CardRecord(
            id: "neo4-109",
            nameEn: "Shining Mewtwo",
            nameUk: "Сяючий М'юту",
            supertype: "Покемон",
            element: "Психіка",
            hp: "70",
            setNameUa: "Нео Доля",
            cardNumber: "109",
            rarity: "Rare Shining",
            priceUah: 0.83,
            priceUsd: 0.02,
            rulesSummary: ""
        )
        XCTAssertEqual(cheap.priceBadge, "0.83 ₴")
        XCTAssertTrue(cheap.subtitleLine.contains("0.83 ₴"))
        XCTAssertFalse(cheap.subtitleLine.contains("0 ₴"))

        let regular = CardRecord(
            id: "base1-58",
            nameEn: "Pikachu",
            nameUk: "Пікачу",
            supertype: "Покемон",
            element: "Електрика",
            hp: "40",
            setNameUa: "Базовий сет",
            cardNumber: "58",
            rarity: "Common",
            priceUah: 42.9,
            priceUsd: 1,
            rulesSummary: ""
        )
        XCTAssertEqual(regular.priceBadge, "42 ₴")
    }

    func testApostropheNormalizationAndCardNumberSearch() throws {
        XCTAssertEqual(
            CardCatalogParser.normalizeSearchText("Фарфеч'д"),
            CardCatalogParser.normalizeSearchText("Фарфеч\u{2019}д")
        )
        XCTAssertEqual(
            CardCatalogParser.normalizeSearchText("Фарфеч\u{02BC}д"),
            CardCatalogParser.normalizeSearchText("Фарфеч`д")
        )

        let cards = [
            CardRecord(
                id: "base1-27",
                nameEn: "Farfetch'd",
                nameUk: "Фарфеч'д",
                supertype: "Покемон",
                element: "Безбарвний",
                hp: "50",
                setNameUa: "Базовий сет",
                cardNumber: "27",
                rarity: "Uncommon",
                priceUah: 30,
                priceUsd: 0.7,
                rulesSummary: ""
            ),
            CardRecord(
                id: "swsh10tg-TG01",
                nameEn: "Abomasnow",
                nameUk: "Абомасноу",
                supertype: "Покемон",
                element: "Трава",
                hp: "140",
                setNameUa: "Астральне сяйво",
                cardNumber: "TG01",
                rarity: "Trainer Gallery",
                priceUah: 65,
                priceUsd: 1.5,
                rulesSummary: ""
            )
        ]

        var curlyFilter = FilterConfig()
        curlyFilter.searchQuery = "Фарфеч\u{2019}д"
        XCTAssertEqual(CardCatalogParser.filterCards(cards, filter: curlyFilter, favorites: []).map(\.id), ["base1-27"])

        var numFilter = FilterConfig()
        numFilter.searchQuery = "tg01"
        XCTAssertEqual(CardCatalogParser.filterCards(cards, filter: numFilter, favorites: []).map(\.id), ["swsh10tg-TG01"])

        // Verify SQLite path also normalizes apostrophes and matches card_number
        let tmpPath = NSTemporaryDirectory() + "guppy_ios_apostrophe_\(UUID().uuidString).db"
        defer { try? FileManager.default.removeItem(atPath: tmpPath) }

        var db: OpaquePointer?
        XCTAssertEqual(sqlite3_open(tmpPath, &db), SQLITE_OK)
        defer { sqlite3_close(db) }

        let sql = """
        CREATE TABLE cards (
            id TEXT PRIMARY KEY, name_en TEXT, name_uk TEXT, supertype TEXT,
            primary_element TEXT, hp TEXT, set_name_ua TEXT, set_name_en TEXT,
            card_number TEXT, rarity_name TEXT, price_estimate_2026_uah REAL,
            price_estimate_2026_usd REAL, rules_summary TEXT, attacks_json TEXT
        );
        INSERT INTO cards VALUES ('base1-27','Farfetch''d','Фарфеч''д','Покемон','Безбарвний','50','Базовий сет','Base Set','27','Uncommon',30.0,0.7,'','[]');
        INSERT INTO cards VALUES ('swsh10tg-TG01','Abomasnow','Абомасноу','Покемон','Трава','140','Астральне сяйво','Astral Radiance','TG01','Trainer Gallery',65.0,1.5,'','[]');
        """
        XCTAssertEqual(sqlite3_exec(db, sql, nil, nil, nil), SQLITE_OK)

        let foundApostrophe = CardDatabaseService.shared.querySqliteRandom(at: tmpPath, filter: curlyFilter, favorites: [], excludeId: nil)
        XCTAssertEqual(foundApostrophe?.id, "base1-27")

        let foundNumber = CardDatabaseService.shared.querySqliteRandom(at: tmpPath, filter: numFilter, favorites: [], excludeId: nil)
        XCTAssertEqual(foundNumber?.id, "swsh10tg-TG01")
    }

    func testEnergyAndTrainerWithElementFiltering() throws {
        let cards = [
            CardRecord(id: "base1-98", nameEn: "Fire Energy", nameUk: "Вогняна Енергія", supertype: "Енергія", element: "Енергія", hp: "", setNameUa: "Базовий сет", cardNumber: "98", rarity: "Common", priceUah: 5, priceUsd: 0.1, rulesSummary: ""),
            CardRecord(id: "base1-102", nameEn: "Water Energy", nameUk: "Водна Енергія", supertype: "Енергія", element: "Енергія", hp: "", setNameUa: "Базовий сет", cardNumber: "102", rarity: "Common", priceUah: 5, priceUsd: 0.1, rulesSummary: ""),
            CardRecord(id: "base1-88", nameEn: "Professor Oak", nameUk: "Професор Дуб", supertype: "Тренер", element: "Тренер", hp: "", setNameUa: "Базовий сет", cardNumber: "88", rarity: "Uncommon", priceUah: 55, priceUsd: 1.3, rulesSummary: "")
        ]

        var fireEnergyFilter = FilterConfig()
        fireEnergyFilter.supertype = "Енергія"
        fireEnergyFilter.element = "Вогонь"
        XCTAssertEqual(CardCatalogParser.filterCards(cards, filter: fireEnergyFilter, favorites: []).map(\.id), ["base1-98"])

        var trainerWithElementFilter = FilterConfig()
        trainerWithElementFilter.supertype = "Тренер"
        trainerWithElementFilter.element = "Вогонь"
        XCTAssertEqual(CardCatalogParser.filterCards(cards, filter: trainerWithElementFilter, favorites: []).map(\.id), ["base1-88"])

        // Verify parity in SQLite querySqliteRandom
        let tmpPath = NSTemporaryDirectory() + "guppy_ios_energy_trainer_\(UUID().uuidString).db"
        defer { try? FileManager.default.removeItem(atPath: tmpPath) }

        var db: OpaquePointer?
        XCTAssertEqual(sqlite3_open(tmpPath, &db), SQLITE_OK)
        defer { sqlite3_close(db) }

        let sql = """
        CREATE TABLE cards (
            id TEXT PRIMARY KEY, name_en TEXT, name_uk TEXT, supertype TEXT,
            primary_element TEXT, hp TEXT, set_name_ua TEXT, set_name_en TEXT,
            card_number TEXT, rarity_name TEXT, price_estimate_2026_uah REAL,
            price_estimate_2026_usd REAL, rules_summary TEXT, attacks_json TEXT
        );
        INSERT INTO cards VALUES ('base1-98','Fire Energy','Вогняна Енергія','Енергія','Енергія','','Базовий сет','Base Set','98','Common',5.0,0.1,'','[]');
        INSERT INTO cards VALUES ('base1-102','Water Energy','Водна Енергія','Енергія','Енергія','','Базовий сет','Base Set','102','Common',5.0,0.1,'','[]');
        INSERT INTO cards VALUES ('base1-88','Professor Oak','Професор Дуб','Тренер','Тренер','','Базовий сет','Base Set','88','Uncommon',55.0,1.3,'','[]');
        """
        XCTAssertEqual(sqlite3_exec(db, sql, nil, nil, nil), SQLITE_OK)

        let sqliteFireEnergy = CardDatabaseService.shared.querySqliteRandom(at: tmpPath, filter: fireEnergyFilter, favorites: [], excludeId: nil)
        XCTAssertEqual(sqliteFireEnergy?.id, "base1-98")

        let sqliteTrainer = CardDatabaseService.shared.querySqliteRandom(at: tmpPath, filter: trainerWithElementFilter, favorites: [], excludeId: nil)
        XCTAssertEqual(sqliteTrainer?.id, "base1-88")
    }

    func testTcgdexStage3DirectAndFallbackSets() {
        let me1 = TcgdexUrlResolver.candidateUrls(for: "me1-5").map(\.absoluteString)
        XCTAssertEqual(me1.first, "https://assets.tcgdex.net/en/me/me01/005/high.webp")
        XCTAssertFalse(me1.contains { $0.contains("pokemontcg.io") })

        let me2 = TcgdexUrlResolver.candidateUrls(for: "me2-18").map(\.absoluteString)
        XCTAssertEqual(me2.first, "https://assets.tcgdex.net/en/me/me02/018/high.webp")
        XCTAssertFalse(me2.contains { $0.contains("pokemontcg.io") })

        let tg = TcgdexUrlResolver.candidateUrls(for: "swsh10tg-TG01").map(\.absoluteString)
        XCTAssertTrue(tg.contains("https://assets.tcgdex.net/en/swsh/swsh10/TG01/high.webp"))
        XCTAssertFalse(tg.contains { $0.contains("assets.tcgdex.net") && $0.contains("/swsh10tg/") })

        let cel25 = TcgdexUrlResolver.candidateUrls(for: "cel25-1").map(\.absoluteString)
        XCTAssertTrue(cel25.contains("https://assets.tcgdex.net/en/swsh/cel25/001/high.webp"))

        let gg = TcgdexUrlResolver.candidateUrls(for: "swsh12pt5gg-GG01").map(\.absoluteString)
        XCTAssertTrue(gg.contains("https://assets.tcgdex.net/en/swsh/swsh12.5/GG01/high.webp"))

        let pop1 = TcgdexUrlResolver.candidateUrls(for: "pop1-1").map(\.absoluteString)
        XCTAssertTrue(pop1.contains("https://assets.tcgdex.net/en/pop/pop1/001/high.webp"))
    }

    func testIntentPickedAtRoundTripAndV3CatalogPath() {
        let sampleDate = Date(timeIntervalSince1970: 1_767_225_600.25)
        SharedStore.saveIntentPickedAt(sampleDate)
        let loaded = SharedStore.loadIntentPickedAt()
        XCTAssertNotNil(loaded)
        if let loaded {
            XCTAssertEqual(loaded.timeIntervalSince1970, sampleDate.timeIntervalSince1970, accuracy: 0.001)
        }
        XCTAssertEqual(SharedPaths.onlineCatalogGzURL.lastPathComponent, "cards_web_v3.json.gz")
    }

    func testSqliteSearchDoesNotTruncateAt200Rows() throws {
        let tmpPath = NSTemporaryDirectory() + "guppy_ios_over200_\(UUID().uuidString).db"
        defer { try? FileManager.default.removeItem(atPath: tmpPath) }

        var db: OpaquePointer?
        XCTAssertEqual(sqlite3_open(tmpPath, &db), SQLITE_OK)
        defer { sqlite3_close(db) }

        var sql = """
        BEGIN TRANSACTION;
        CREATE TABLE cards (
            id TEXT PRIMARY KEY, name_en TEXT, name_uk TEXT, supertype TEXT,
            primary_element TEXT, hp TEXT, set_name_ua TEXT, set_name_en TEXT,
            card_number TEXT, rarity_name TEXT, price_estimate_2026_uah REAL,
            price_estimate_2026_usd REAL, rules_summary TEXT, attacks_json TEXT
        );
        """
        for i in 1...400 {
            sql += "INSERT INTO cards VALUES ('set-\(i)','Pikachu \(i)','Пікачу \(i)','Покемон','Електрика','60','Сет','Set','\(i)','Common',10.0,0.25,'','[]');\n"
        }
        sql += "COMMIT;"
        XCTAssertEqual(sqlite3_exec(db, sql, nil, nil, nil), SQLITE_OK)

        var filter = FilterConfig()
        filter.searchQuery = "пікачу"
        var sawBeyond200 = false
        for _ in 0..<40 {
            if let card = CardDatabaseService.shared.querySqliteRandom(at: tmpPath, filter: filter, favorites: [], excludeId: nil),
               let num = Int(card.cardNumber), num > 200 {
                sawBeyond200 = true
                break
            }
        }
        XCTAssertTrue(sawBeyond200, "SQLite search must sample across all matching rows beyond index 200")
    }
}

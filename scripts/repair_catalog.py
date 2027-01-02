#!/usr/bin/env python3
"""Deterministic, idempotent ETL repair & web-export pipeline for Cardbase.

Usage:
    python3 scripts/repair_catalog.py           # Repair DB archive and export web catalog
    python3 scripts/repair_catalog.py --verify  # Read-only invariant verification on both .gz files
"""

from __future__ import annotations

import argparse
import gzip
import json
import os
import re
import sqlite3
import sys
import tempfile
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DB_GZ_PATH = REPO_ROOT / "src-tauri" / "resources" / "guppylm_cards.db.gz"
WEB_GZ_PATH = REPO_ROOT / "public" / "cards_web.json.gz"
EXPECTED_ROW_COUNT = 20_635
MAX_WEB_GZ_BYTES = int(6.5 * 1024 * 1024)
EUR_TO_USD = 1.08
USD_TO_UAH = 41.5

WEB_KEYS = [
    "ancient_trait_json",
    "artist",
    "attacks_json",
    "card_number",
    "card_subtype_en",
    "card_subtype_ua",
    "evolves_from",
    "flavor_text_uk",
    "holo_foil_effect",
    "hp",
    "id",
    "is_shiny",
    "legalities_json",
    "level",
    "market_price_2026",
    "name_en",
    "name_uk",
    "origin_event_en",
    "origin_event_ua",
    "pokedex_numbers_json",
    "price_estimate_2026_uah",
    "price_estimate_2026_usd",
    "prices_detailed_json",
    "primary_element",
    "rarity_name",
    "rarity_percentage",
    "rarity_rate_pct",
    "regulation_mark",
    "release_date",
    "release_year",
    "resistances_str",
    "retreat_cost",
    "rules_summary",
    "season_era",
    "set_id",
    "set_name_en",
    "set_name_ua",
    "set_total_cards",
    "stage",
    "supertype",
    "types",
    "variants_json",
    "weaknesses_str",
]

OMIT_IF_EQUAL: dict[str, Any] = {
    "ancient_trait_json": "{}",
    "attacks_json": "[]",
    "evolves_from": "",
    "flavor_text_uk": "",
    "hp": "",
    "is_shiny": 0,
    "legalities_json": "{}",
    "level": "",
    "pokedex_numbers_json": "[]",
    "stage": "",
}

SUPPORTER_RULE_RE = re.compile(
    r"лише (?:1|одну) карт(?:у|ку)(?:[\s\-]+(?:прихильника|підтримки|підтримувача|помічника|супортера|сапортера|тренера-підтримувача))"
    r"|лише 1 карт(?:у|ку)[\s\-]+\"?підтримки\"?"
    r"|you may play only 1 supporter"
)
TOOL_RULE_RE = re.compile(
    r"покемон[^.]*до якого прикріплен"
    r"|покемон[^.]*до якого приєднан"
    r"|картка етапу 1, до якої прикріплено"
    r"|прикріплювати будь-яку кількість карток інструментів"
    r"|прикріплювати будь-яку кількість карток покемон-інструмент"
    r"|прикріпіть іншу картку інструменту"
    r"|attach a pokémon tool"
)
STADIUM_RULE_RE = re.compile(
    r"лише (?:1|одну) карт(?:у|ку) стаді(?:уму|ону|он)"
    r"|залишається (?:в|у) грі, коли"
    r"|інша карта стадіону потрапляє"
    r"|ефекти тих карт не діють на цю карту стадіону"
)
ITEM_RULE_RE = re.compile(r"будь-яку кількість карт(?:ок)? предметів")

FOREIGN_SCRIPT_RE = re.compile(r"[\u0B80-\u0BFF\u30A0-\u30FF\u3040-\u309F\u4E00-\u9FFF]")
LLM_PROMPT_RE = re.compile(
    r"відповідай тільки|заборонено залишати|переклади українською|у цьому перекладі|як мовний|ось переклад|як ші|i'm sorry|as an ai|here is the translation",
    re.IGNORECASE,
)

# Verified Trainer/non-V/LV.X subtype overrides where rule text or upstream metadata was ambiguous/corrupted.
EXPLICIT_SUBTYPE_OVERRIDES: dict[str, tuple[str, str]] = {
    "dp6-79": ("Basic", "Базова"),  # Unown [V]
    "neo4-89": ("Basic", "Базова"),  # Unown [V]
    "bp-4": ("Stage 1", "Стадія 1"),  # Rocket's Scizor
    "swsh12-169": ("Special", "Спеціальна Енергія"),  # V Guard Energy
    "swsh12-215": ("Special", "Спеціальна Енергія"),  # V Guard Energy
    "swshp-SWSH135": ("LV.X", "Рівень X (LV.X)"),  # Zacian LV.X
    # Keep classic Pokémon Center Item printings as Item (not Stadium)
    "base1-85": ("Item", "Предмет (Item)"),
    "base4-114": ("Item", "Предмет (Item)"),
    "basep-40": ("Item", "Предмет (Item)"),
    # Misclassified Stadiums
    "sv6-149": ("Stadium", "Стадіон (Stadium)"),  # Festival Grounds
    "sv8pt5-108": ("Stadium", "Стадіон (Stadium)"),  # Festival Grounds
    "sv10-166": ("Stadium", "Стадіон (Stadium)"),  # Granite Cave
    "sm9-134": ("Stadium", "Стадіон (Stadium)"),  # Black Market ◇
    "me4-114": ("Stadium", "Стадіон (Stadium)"),  # Surfing Beach
    "swsh10-213": ("Stadium", "Стадіон (Stadium)"),  # Path to the Peak
    "swsh8-282": ("Stadium", "Стадіон (Stadium)"),  # Training Court
    # Misclassified Items (previously Stadium/Supporter)
    "sv6-163": ("Item", "Предмет (Item)"),  # Secret Box
    "me2-86": ("Item", "Предмет (Item)"),  # Blowtorch
    "me2-117": ("Item", "Предмет (Item)"),  # Blowtorch
    "swsh11-162": ("Item", "Предмет (Item)"),  # Lost Vacuum
    "swsh11-217": ("Item", "Предмет (Item)"),  # Lost Vacuum
    "swsh12pt5-135": ("Item", "Предмет (Item)"),  # Lost Vacuum
    "np-27": ("Item", "Предмет (Item)"),  # Tropical Tidal Wave
    "np-36": ("Item", "Предмет (Item)"),  # Tropical Tidal Wave
    "hsp-HGSS18": ("Item", "Предмет (Item)"),  # Tropical Tidal Wave
    "bw3-96": ("Item", "Предмет (Item)"),  # Xtransceiver
    "bw5-99": ("Item", "Предмет (Item)"),  # Random Receiver
    "bw8-138": ("Item", "Предмет (Item)"),  # Random Receiver
    "xy10-109": ("Item", "Предмет (Item)"),  # Random Receiver
    "dp2-113": ("Item", "Предмет (Item)"),  # Night Maintenance
    "dp3-120": ("Item", "Предмет (Item)"),  # Night Maintenance
    "pop8-9": ("Item", "Предмет (Item)"),  # Night Maintenance
    "ex11-98": ("Item", "Предмет (Item)"),  # Holon Transceiver
    "ex6-100": ("Item", "Предмет (Item)"),  # VS Seeker
    "pl3-140": ("Item", "Предмет (Item)"),  # VS Seeker
    "swsh8-231": ("Item", "Предмет (Item)"),  # Crossceiver
    # Misclassified Pokémon Tools (previously Supporter/Item)
    "sv8-163": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Babiri Berry
    "swsh12-160": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Leafy Camo Poncho
    "swsh12-214": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Leafy Camo Poncho
    "me2pt5-211": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Thick Scale
    "pl4-84": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Buffer Piece
    "pl4-87": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Expert Belt
    "sv1-174": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Exp. Share
    "xy4-98": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Jamming Net Team Flare Hyper Gear
    "ecard2-128": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Memory Berry
    "ex14-80": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Memory Berry
    "ex3-82": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Balloon Berry
    "ex8-84": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Balloon Berry
    "ex8-85": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Crystal Shard
    "ex9-80": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Oran Berry
    "me4-74": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Adversity Policy
    "me5-104": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Brave Bangle
    "me5-82": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Tremendous Bomb
    "me5-113": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Tremendous Bomb
    "dp4-97": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Amulet Coin
    "ecard2-125": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Healing Berry
    "ex4-76": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Team Aqua Belt
    "ex4-81": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Team Magma Belt
    "me5-74": ("Pokémon Tool", "Інструмент Покемона (Tool)"),  # Backtrack Badge
}

GENUINE_SUPPORTERS_GUARD = [
    "me1-132",
    "pl4-85",
    "ecard1-145",
    "ecard2-137",
    "ex14-72",
    "ex3-87",
    "g1-73",
    "sm10-188",
    "ecard2-123",
    "xy3-95",
    "xy3-111",
]

ACE_SPEC_IDS = {
    "bw7-137",
    "bw7-138",
    "bw7-139",
    "bw7-140",
    "bw8-128",
    "bw8-129",
    "bw8-130",
    "bw9-107",
    "bw9-108",
    "bw10-92",
    "bw10-93",
    "bw10-94",
    "bw10-95",
    "sv6-152",
    "sv6-162",
    "sv6-164",
}

RARITY_STATS: dict[str, tuple[float, str]] = {
    "Common": (33.0, "Звичайна (~33% у пакунку)"),
    "One Diamond": (33.0, "Звичайна (~33% у пакунку)"),
    "Uncommon": (15.0, "Незвичайна (~15% у пакунку)"),
    "Uncommon Trainer": (15.0, "Незвичайна (~15% у пакунку)"),
    "Two Diamond": (15.0, "Незвичайна (~15% у пакунку)"),
    "Rare": (10.0, "Рідкісна (~10% у пакунку)"),
    "Three Diamond": (10.0, "Рідкісна (~10% у пакунку)"),
    "One Star": (10.0, "Рідкісна (~10% у пакунку)"),
    "Rare Holo": (8.0, "Голографічна рідкісна (~8% у пакунку)"),
    "Promo": (8.0, "Голографічна рідкісна (~8% у пакунку)"),
    "Shiny rare": (8.0, "Голографічна рідкісна (~8% у пакунку)"),
    "Pikachu Rare": (8.0, "Голографічна рідкісна (~8% у пакунку)"),
    "RGB Rare": (8.0, "Голографічна рідкісна (~8% у пакунку)"),
    "Double rare": (5.0, "Подвійна рідкісна (~5% у пакунку)"),
    "Holo Rare V": (5.0, "Подвійна рідкісна (~5% у пакунку)"),
    "Shiny rare V": (5.0, "Подвійна рідкісна (~5% у пакунку)"),
    "Four Diamond": (5.0, "Подвійна рідкісна (~5% у пакунку)"),
    "Illustration rare": (3.5, "Ілюстраційна / Особлива рідкісна (~3.5% у пакунку)"),
    "Amazing Rare": (3.5, "Ілюстраційна / Особлива рідкісна (~3.5% у пакунку)"),
    "Radiant Rare": (3.5, "Ілюстраційна / Особлива рідкісна (~3.5% у пакунку)"),
    "LEGEND": (3.5, "Ілюстраційна / Особлива рідкісна (~3.5% у пакунку)"),
    "Rare PRIME": (3.5, "Ілюстраційна / Особлива рідкісна (~3.5% у пакунку)"),
    "Rare Holo LV.X": (3.5, "Ілюстраційна / Особлива рідкісна (~3.5% у пакунку)"),
    "Rare Holo (Arceus Subset)": (3.5, "Ілюстраційна / Особлива рідкісна (~3.5% у пакунку)"),
    "Ultra Rare": (2.0, "Ультрарідкісна (~2% у пакунку)"),
    "Ultra Rare ex": (2.0, "Ультрарідкісна (~2% у пакунку)"),
    "Holo Rare VMAX": (2.0, "Ультрарідкісна (~2% у пакунку)"),
    "Holo Rare VSTAR": (2.0, "Ультрарідкісна (~2% у пакунку)"),
    "Shiny rare VMAX": (2.0, "Ультрарідкісна (~2% у пакунку)"),
    "Full Art Trainer": (2.0, "Ультрарідкісна (~2% у пакунку)"),
    "ACE SPEC Rare": (2.0, "Ультрарідкісна (~2% у пакунку)"),
    "Shiny Ultra Rare": (2.0, "Ультрарідкісна (~2% у пакунку)"),
    "Mega Attack Rare": (2.0, "Ультрарідкісна (~2% у пакунку)"),
    "Futuristic Rare": (2.0, "Ультрарідкісна (~2% у пакунку)"),
    "Special illustration rare": (1.0, "Секретна / Спеціальна ілюстраційна (~1% у пакунку)"),
    "Secret Rare": (1.0, "Секретна / Спеціальна ілюстраційна (~1% у пакунку)"),
    "Black White Rare": (1.0, "Секретна / Спеціальна ілюстраційна (~1% у пакунку)"),
    "Rare Shining": (1.0, "Секретна / Спеціальна ілюстраційна (~1% у пакунку)"),
    "Hyper rare": (0.5, "Гіперрідкісна / Gold Star (~0.5% у пакунку)"),
    "Mega Hyper Rare": (0.5, "Гіперрідкісна / Gold Star (~0.5% у пакунку)"),
    "Rare Holo Star": (0.5, "Гіперрідкісна / Gold Star (~0.5% у пакунку)"),
}

PRE_BW_SET_PREFIXES = ("base", "gym", "neo", "ecard", "ex", "dp", "pl", "hgss", "pop")
PRE_BW_SET_EXACT = {"col1", "np", "si1", "ru1", "hsp", "tk1a", "tk1b", "tk2a", "tk2b", "bp"}

LEGAL_BASIC_ENERGIES_NO_FAIRY = {
    "basic fire energy",
    "basic water energy",
    "basic grass energy",
    "basic lightning energy",
    "basic psychic energy",
    "basic fighting energy",
    "basic darkness energy",
    "basic metal energy",
    "fire energy",
    "water energy",
    "grass energy",
    "lightning energy",
    "psychic energy",
    "fighting energy",
    "darkness energy",
    "metal energy",
}
ALL_BASIC_ENERGIES = LEGAL_BASIC_ENERGIES_NO_FAIRY | {"fairy energy", "basic fairy energy"}

EXPANDED_BANNED_IDS = {
    "base6-69",
    "base6-99",
    "sm12-83",
    "swsh2-22",
    "swsh10tg-TG02",
    "swsh45sv-SV013",
    "swshp-SWSH022",
    "xy7-75",
    "xy7-75a",
    "sm10-178",
    "sm115-60",
    "sm35-45",
    "bw5-62",
    "swsh8-21",
    "swsh8-246",
    "swsh2-165",
    "sm11-206",
    "bw3-67",
    "bw5-110",
    "xy6-77",
    "xy6-106",
    "sm6-83",
}

ME55C_EXPANDED_OVERRIDES = {
    "me55c-106p": False,  # Palkia LV.X (DP era)
    "me55c-106m": True,  # M Gardevoir-EX (XY era)
    "me55c-89": True,  # Solgaleo-GX (SM era)
    "me55c-33": True,  # Pikachu & Zekrom-GX (SM era)
}

# Disambiguate all 36 name_uk collisions + corrupted foreign/emoji names cleanly.
NAME_UK_BY_EN: dict[str, str] = {
    # Foreign script & emoji fixes
    "Nidoqueen": "Нідоквін",
    "Dark Dragonite": "Темний Драгонайт",
    "Meowth": "Мяут",
    "Alolan Meowth": "Алоланський Мяут",
    "Team Rocket's Meowth": "Мяут команди «Ракета»",
    # Collision fixes (all 36)
    "Aerodactyl-GX": "Аеродактиль-GX",
    "Energy Retrieval": "Повернення енергії",
    "Whimsicott ex": "Вімзікотт ex",
    "Whimsicott V": "Вімзікотт V",
    "Team Rocket's Giovanni": "Джованні команди «Ракета»",
    "Prof. Oak's Research": "Дослідження проф. Оука",
    "Camerupt Spirit Link": "Духовний зв'язок Камерупта",
    "Lucario Spirit Link": "Духовний зв'язок Лукаріо",
    "Iron Boulder": "Залізний Валун",
    "Iron Boulder ex": "Залізний Валун ex",
    "Power Charge": "Заряд сили",
    "Weakness Guard Energy": "Енергія захисту від слабкості",
    "Team Aqua's Cacnea": "Какнеа команди «Аква»",
    "Rocky Fighting Energy": "Скельна бойова енергія",
    "Camerupt G": "Камерупт G",
    "Camerupt-EX": "Камерупт-EX",
    "Castform Rain Form": "Кастформ (форма дощу)",
    "Castform Rainy Form": "Кастформ (дощова форма)",
    "Team Aqua's Corphish": "Корпіш команди «Аква»",
    "Stark Mountain": "Гора Старк",
    "Twist Mountain": "Крута гора",
    "Darkrai & Cresselia LEGEND": "Даркрай і Кресселія ЛЕГЕНДА",
    "Raikou & Suicune LEGEND": "Райкоу і Суїкун ЛЕГЕНДА",
    "Rayquaza & Deoxys LEGEND": "Рейкваза і Деоксіс ЛЕГЕНДА",
    "Lt. Surge": "Лейтенант Сердж",
    "Lt. Surge's Eevee": "Іві лейтенанта Серджа",
    "Lt. Surge's Electrode": "Електрод лейтенанта Серджа",
    "Lt. Surge's Jolteon": "Джолтеон лейтенанта Серджа",
    "Lt. Surge's Raichu": "Райчу лейтенанта Серджа",
    "Lt. Surge's Voltorb": "Волторб лейтенанта Серджа",
    "M Diancie-EX": "Мега Діансі-EX",
    "M Houndoom-EX": "Мега Хаундум-EX",
    "Magneton": "Магнетон",
    "Magnezone": "Магнезон",
    "Cornerstone Mask Ogerpon": "Огерпон у масці наріжного каменю",
    "Cornerstone Mask Ogerpon ex": "Огерпон у масці наріжного каменю ex",
    "Morpeko V-UNION": "Морпеко V-UNION",
    "M Mewtwo-EX": "Мега Мьюту-EX",
    "Team Rocket's Mimikyu": "Мімікію команди «Ракета»",
    "Nidorino": "Нідоріно",
    "Team Rocket's Nidorino": "Нідоріно команди «Ракета»",
    "Orbeetle V": "Орбітл V",
    "Fearow": "Фіроу",
    "Fearow δ": "Фіроу δ",
    "Poliwhirl": "Полівірл",
    "Poliwrath": "Полірат",
    "Pikachu V-UNION": "Пікачу V-UNION",
    "Team Rocket's Rattata": "Раттата команди «Ракета»",
    "Rose": "Роуз",
    "Sunflora": "Санфлора",
    "Sunkern": "Санкерн",
    "Radiant Jirachi": "Променистий Джирачі",
    "Radiant Charizard": "Променистий Чарізард",
    "Team Rocket's Tyranitar": "Тиранітар команди «Ракета»",
    "Tyranitar": "Тиранітар",
    "Flareon-EX": "Флареон-EX",
    "Flygon-EX": "Флайгон-EX",
    "Chi-Yu ex": "Чі-Ю ex",
}

TEXT_REPLACEMENTS: list[tuple[str, str]] = [
    (
        "Покемон: Переклади українською мовою ігрове правило Pokémon TCG (coin -> монета, heads -> орел, tails -> решка, damage -> шкода). Відповідай ТІЛЬКИ перекладом:\nСел δ (HP: 40, Тип: Colorless).",
        "Покемон: Сел δ (HP: 40, Тип: Colorless).",
    ),
    (
        "Покемон: Переклади українською мовою ігрове правило Pokémon TCG (coin -> монета, heads -> орел, tails -> решка, damage -> шкода). Відповідай ТІЛЬКИ перекладом:\nСел (HP: 50, Тип: Water).",
        "Покемон: Сіл (HP: 50, Тип: Water).",
    ),
    (
        "Переклади українською мовою опис картки Pokémon TCG повністю. Заборонено залишати англійські фрази. Відповідай ТІЛЬКИ перекладом:\n",
        "",
    ),
    (
        "\nУ цьому перекладі я зберіг значення та контекст оригінального опису картки Pokémon TCG, не використовуючи жодних англійських фраз. ",
        "",
    ),
    (
        "\nУ цьому перекладі я зберіг значення та контекст оригінального опису картки Pokémon TCG, не використовуючи жодних англійських фраз.",
        "",
    ),
    ("Нідоквіーン", "Нідоквін"),
    ("Темний Драгонைட்", "Темний Драгонайт"),
    ("Драгонைட்", "Драгонайт"),
    ("Магнемைட்", "Магнемайт"),
    ("платиш менше Колоレス, щоб", "платиш менше Безколірної енергії, щоб"),
    ("платить більше Колоレス, щоб", "платить більше Безколірної енергії, щоб"),
    ("сплачує ще Колоレス, щоб", "сплачує ще 1 Безколірну енергію, щоб"),
    ("особливому液体(екідо) що огортає", "особливій рідині, що огортає"),
]


def canonical_en_name(name_en: str) -> str:
    s = (name_en or "").strip().lower()
    s = re.sub(r" \((?:professor |ghetsis|cyrus|lysandre|giovanni)[^)]*\)$", "", s)
    s = re.sub(r" δ$", "", s)
    return s


def is_pre_bw_set(set_id: str) -> bool:
    return set_id.startswith(PRE_BW_SET_PREFIXES) or set_id in PRE_BW_SET_EXACT


def derive_subtype_ua(supertype: str, subtype_en: str, current_ua: str) -> str:
    if supertype == "Енергія":
        if subtype_en == "Basic":
            return "Базова Енергія"
        if subtype_en == "Special":
            return "Спеціальна Енергія"
        return current_ua
    if supertype == "Тренер":
        return {
            "Supporter": "Підтримка (Supporter)",
            "Item": "Предмет (Item)",
            "Pokémon Tool": "Інструмент Покемона (Tool)",
            "Stadium": "Стадіон (Stadium)",
        }.get(subtype_en, "Тренер")
    if supertype == "Покемон":
        return {
            "Basic": "Базова",
            "Stage 1": "Стадія 1",
            "Stage 2": "Стадія 2",
            "LV.X": "Рівень X (LV.X)",
            "BREAK": "BREAK",
            "LEGEND": "ЛЕГЕНДА (LEGEND)",
            "V-UNION": "V-UNION",
            "Mega": "Мега (MEGA)",
            "TAG TEAM": "TAG TEAM",
            "ex": "ex",
            "EX": "EX",
            "GX": "GX",
            "V": "V",
            "VMAX": "VMAX",
            "VSTAR": "VSTAR",
        }.get(subtype_en, current_ua)
    return current_ua


def clean_uk_text(text: str) -> str:
    out = text or ""
    for old, new in TEXT_REPLACEMENTS:
        if old in out:
            out = out.replace(old, new)
    return out


def extract_market_reference(prices_detailed_json: str) -> float | None:
    if not prices_detailed_json:
        return None
    try:
        data = json.loads(prices_detailed_json)
    except json.JSONDecodeError:
        return None
    tp = data.get("tcgdex_pricing") or data
    tcg_markets: list[float] = []
    tcg = tp.get("tcgplayer")
    if isinstance(tcg, dict):
        for variant in tcg.values():
            if isinstance(variant, dict):
                mv = variant.get("marketPrice")
                if not isinstance(mv, (int, float)):
                    mv = variant.get("market")
                if isinstance(mv, (int, float)) and mv > 0:
                    tcg_markets.append(float(mv))
    if tcg_markets:
        return round(max(tcg_markets), 2)

    cm = tp.get("cardmarket")
    if isinstance(cm, dict):
        for key in ("avg", "trend", "avg30", "avg7"):
            val = cm.get(key)
            if isinstance(val, (int, float)) and val > 0.03:
                return round(float(val) * EUR_TO_USD, 2)
        for key in ("avg", "trend"):
            val = cm.get(key)
            if isinstance(val, (int, float)) and val > 0:
                return round(float(val) * EUR_TO_USD, 2)
    return None


def slim_prices_detailed_json(prices_detailed_json: str) -> str:
    if not prices_detailed_json:
        return ""
    try:
        data = json.loads(prices_detailed_json)
    except json.JSONDecodeError:
        return ""
    tp = data.get("tcgdex_pricing") or data
    slim: dict[str, Any] = {}

    tcg = tp.get("tcgplayer")
    if isinstance(tcg, dict):
        slim_tcg: dict[str, dict[str, float]] = {}
        for variant_name, variant_data in tcg.items():
            if isinstance(variant_data, dict):
                mv = variant_data.get("marketPrice")
                if not isinstance(mv, (int, float)):
                    mv = variant_data.get("market")
                if isinstance(mv, (int, float)):
                    slim_tcg[variant_name] = {"market": float(mv)}
        if slim_tcg:
            slim["tcgplayer"] = slim_tcg

    cm = tp.get("cardmarket")
    if isinstance(cm, dict):
        avg = cm.get("avg")
        trend = cm.get("trend")
        slim_cm: dict[str, float] = {}
        if isinstance(avg, (int, float)):
            slim_cm["avg"] = float(avg)
        if isinstance(trend, (int, float)):
            slim_cm["trend"] = float(trend)
        if slim_cm:
            slim["cardmarket"] = slim_cm

    if not slim:
        return ""
    return json.dumps(slim, ensure_ascii=False, separators=(",", ":"))


def write_gzip_deterministic(src_bytes: bytes, dest_path: Path) -> None:
    tmp_path = dest_path.with_suffix(dest_path.suffix + ".tmp")
    with open(tmp_path, "wb") as raw_out:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw_out, compresslevel=9, mtime=0) as gz:
            gz.write(src_bytes)
    os.replace(tmp_path, dest_path)


def unpack_db(db_gz_path: Path, dest_db_path: Path) -> None:
    with gzip.open(db_gz_path, "rb") as gz, open(dest_db_path, "wb") as out:
        while True:
            chunk = gz.read(1024 * 1024)
            if not chunk:
                break
            out.write(chunk)


def export_web_json_bytes(conn: sqlite3.Connection) -> bytes:
    cur = conn.execute(f"SELECT {', '.join(WEB_KEYS)} FROM cards ORDER BY id")
    records: list[dict[str, Any]] = []
    for row in cur:
        rec: dict[str, Any] = {}
        for idx, key in enumerate(WEB_KEYS):
            val = row[idx]
            if key == "prices_detailed_json":
                slim = slim_prices_detailed_json(val)
                if slim:
                    rec[key] = slim
                continue
            if key in OMIT_IF_EQUAL and val == OMIT_IF_EQUAL[key]:
                continue
            rec[key] = val
        records.append(rec)
    return json.dumps(records, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def apply_repairs(conn: sqlite3.Connection) -> dict[str, int]:
    stats: dict[str, int] = defaultdict(int)
    conn.row_factory = sqlite3.Row
    rows = [dict(r) for r in conn.execute("SELECT * FROM cards ORDER BY id")]
    if len(rows) != EXPECTED_ROW_COUNT:
        raise RuntimeError(f"Expected {EXPECTED_ROW_COUNT} rows, got {len(rows)}")

    # Pre-pass reference sets for Trainer subtype reclassification
    name_subtypes: dict[str, set[str]] = defaultdict(set)
    name_has_supporter_rule: set[str] = set()
    for r in rows:
        if r["supertype"] == "Тренер":
            nm = r["name_en"].lower()
            name_subtypes[nm].add(r["card_subtype_en"])
            if SUPPORTER_RULE_RE.search((r["rules_summary"] or "").lower()):
                name_has_supporter_rule.add(nm)

    known_tools = {
        nm for nm, subs in name_subtypes.items() if "Pokémon Tool" in subs and nm not in name_has_supporter_rule
    }
    known_stadiums = {
        nm for nm, subs in name_subtypes.items() if "Stadium" in subs and nm not in name_has_supporter_rule
    }
    known_items = {
        nm for nm, subs in name_subtypes.items() if "Item" in subs and nm not in name_has_supporter_rule
    }

    # Pre-pass reference sets for Standard (H/I/J) and Expanded (BW+) reprints
    hij_trainer_energy_names: set[str] = set()
    bw_plus_trainer_energy_names: set[str] = set()
    for r in rows:
        if r["supertype"] not in ("Тренер", "Енергія"):
            continue
        canon = canonical_en_name(r["name_en"])
        if r["regulation_mark"] in ("H", "I", "J"):
            hij_trainer_energy_names.add(canon)
        if r["release_year"] >= 2011 and not is_pre_bw_set(r["set_id"]) and r["set_id"] not in ("cel25c", "me55c"):
            try:
                old_lj = json.loads(r["legalities_json"] or "{}")
            except json.JSONDecodeError:
                old_lj = {}
            old_exp = old_lj.get("expanded")
            is_banned_or_false = (
                r["id"] in EXPANDED_BANNED_IDS
                or old_exp is False
                or str(old_exp).lower() == "banned"
            )
            if not is_banned_or_false:
                bw_plus_trainer_energy_names.add(canon)

    price_samples: dict[str, tuple[float, float, float, float]] = {}
    tracked_price_ids = {"neo4-109", "ex13-15", "ex15-12", "sm75-7", "ecard3-10", "mcd15-3"}

    updates: list[tuple[Any, ...]] = []
    for r in rows:
        cid = r["id"]
        name_en = r["name_en"]
        name_en_lower = name_en.lower()
        supertype = r["supertype"]
        subtype_en = r["card_subtype_en"]
        subtype_ua = r["card_subtype_ua"]
        stage = r["stage"]
        evolves_from = r["evolves_from"]
        primary_element = r["primary_element"]
        types_str = r["types"]
        rarity_name = r["rarity_name"]
        rarity_rate_pct = r["rarity_rate_pct"]
        rarity_percentage = r["rarity_percentage"]
        holo_foil_effect = r["holo_foil_effect"]
        name_uk = r["name_uk"]
        rules_summary = r["rules_summary"]
        flavor_text_uk = r["flavor_text_uk"]
        attacks_json = r["attacks_json"]
        legalities_json = r["legalities_json"]
        price_usd = r["price_estimate_2026_usd"]
        market_usd = r["market_price_2026"]
        price_uah = r["price_estimate_2026_uah"]

        # 1. C1 & A6 — Subtype Reclassification & Stage for LEGEND/V-UNION
        old_subtype_en = subtype_en
        if cid in EXPLICIT_SUBTYPE_OVERRIDES:
            subtype_en, subtype_ua = EXPLICIT_SUBTYPE_OVERRIDES[cid]
        elif rarity_name == "LEGEND" or name_en.endswith(" LEGEND"):
            subtype_en = "LEGEND"
            stage = "Легенда (LEGEND)"
        elif name_en.endswith(" V-UNION"):
            subtype_en = "V-UNION"
            stage = "V-UNION"
        elif supertype == "Тренер" and subtype_en == "Supporter":
            rs_low = (rules_summary or "").lower()
            if not SUPPORTER_RULE_RE.search(rs_low):
                if name_en_lower in known_stadiums or STADIUM_RULE_RE.search(rs_low):
                    subtype_en = "Stadium"
                elif name_en_lower in known_tools or TOOL_RULE_RE.search(rs_low):
                    subtype_en = "Pokémon Tool"
                elif name_en_lower in known_items or ITEM_RULE_RE.search(rs_low):
                    subtype_en = "Item"
        elif supertype == "Тренер" and subtype_en == "Item":
            rs_low = (rules_summary or "").lower()
            if STADIUM_RULE_RE.search(rs_low):
                subtype_en = "Stadium"

        if subtype_en != old_subtype_en:
            stats[f"subtype_en:{old_subtype_en}->{subtype_en}"] += 1

        new_subtype_ua = derive_subtype_ua(supertype, subtype_en, subtype_ua)
        if new_subtype_ua != r["card_subtype_ua"]:
            stats["subtype_ua_updated"] += 1
        subtype_ua = new_subtype_ua

        # 2. C2 — Rarity Normalization & Deterministic Rates
        old_rarity = rarity_name
        if "★" in name_en or "☆" in name_en:
            rarity_name = "Rare Holo Star"
        elif ("LV.X" in name_en or subtype_en == "LV.X") and rarity_name == "Common":
            rarity_name = "Rare Holo LV.X"
        elif cid in ACE_SPEC_IDS or (
            supertype in ("Тренер", "Енергія")
            and "ace spec" in (rules_summary or "").lower()
            and rarity_name in ("Uncommon Trainer", "Common", "Rare")
        ):
            rarity_name = "ACE SPEC Rare"
        elif cid == "bwp-BW96":
            rarity_name = "Promo"
        elif name_en.startswith("Shining ") and rarity_name == "Common":
            rarity_name = "Rare Shining"
        elif name_en.startswith("Radiant ") and rarity_name == "Common":
            rarity_name = "Radiant Rare"
        elif rarity_name == "Illustration Rare":
            rarity_name = "Illustration rare"
        elif rarity_name == "Holo Rare":
            rarity_name = "Rare Holo"

        if rarity_name != old_rarity:
            stats["rarity_name_updated"] += 1

        if rarity_name not in RARITY_STATS:
            raise RuntimeError(f"Unmapped rarity_name {rarity_name!r} on {cid}")
        new_rate, new_pct_text = RARITY_STATS[rarity_name]
        if rarity_rate_pct != new_rate or rarity_percentage != new_pct_text:
            stats["rarity_stats_updated"] += 1
            rarity_rate_pct = new_rate
            rarity_percentage = new_pct_text

        if holo_foil_effect == "Standard Holo / Reverse Holo available":
            holo_foil_effect = "Standard / Reverse Holo"
            stats["holo_foil_updated"] += 1

        # 3. C3 — Broken evolves_from & stage rows
        old_ef = evolves_from
        old_stage = stage
        if evolves_from == "Nidoran♂":
            evolves_from = "Nidoran ♂"
        elif evolves_from == "Nidoran♀":
            evolves_from = "Nidoran ♀"
        elif evolves_from == "Nidoran?":
            if name_en_lower.startswith("nidorina"):
                evolves_from = "Nidoran ♀"
            elif name_en_lower.startswith("nidorino"):
                evolves_from = "Nidoran ♂"
        elif evolves_from == "Antiuqe Plume Fossil":
            evolves_from = "Antique Plume Fossil"

        if cid == "me55-96":
            evolves_from = "Zorua"
        elif cid == "me55c-69":
            stage = "Базова стадія"
        elif cid in ("mcd18-12", "me55-44", "swsh11-71"):
            evolves_from = ""
        elif cid in ("ex3-89", "ex3-90", "ex3-91", "ex3-92"):
            stage = "Стадія 2"
        elif cid in ("ex3-95", "ex3-96"):
            stage = "Стадія 1"
        elif cid == "bp-4":
            stage = "Стадія 1"
            evolves_from = "Rocket's Scyther"
        elif cid == "swshp-SWSH135":
            stage = "Підвищення рівня (LV.X)"

        if evolves_from != old_ef:
            stats["evolves_from_updated"] += 1
        if stage != old_stage:
            stats["stage_updated"] += 1

        # 4. B3 — DB Energy Normalization
        if supertype == "Енергія":
            if primary_element != "Енергія" or types_str != '["Без типу"]':
                primary_element = "Енергія"
                types_str = '["Без типу"]'
                stats["energy_normalized"] += 1

        # 5. C4 — Translation Cleanups
        old_name_uk = name_uk
        if name_en in NAME_UK_BY_EN:
            name_uk = NAME_UK_BY_EN[name_en]
        elif "🐾" in name_uk or "\n" in name_uk:
            name_uk = name_uk.replace("Мев🐾", "Мяут").replace("🐾", "").replace("\n", " ").strip()
        name_uk = clean_uk_text(name_uk)
        if name_uk != old_name_uk:
            stats["name_uk_updated"] += 1

        new_rules = clean_uk_text(rules_summary)
        if new_rules != rules_summary:
            stats["rules_summary_cleaned"] += 1
            rules_summary = new_rules

        new_flavor = clean_uk_text(flavor_text_uk)
        if new_flavor != flavor_text_uk:
            stats["flavor_text_cleaned"] += 1
            flavor_text_uk = new_flavor

        if attacks_json and attacks_json != "[]":
            attacks = json.loads(attacks_json)
            atk_changed = False
            for atk in attacks:
                cost = atk.get("cost")
                if isinstance(cost, list):
                    for i, token in enumerate(cost):
                        if token == "Психокинез":
                            cost[i] = "Psychic"
                            atk_changed = True
                            stats["attack_cost_psychic_replaced"] += 1
                for field in ("name", "text"):
                    if isinstance(atk.get(field), str):
                        cleaned = clean_uk_text(atk[field])
                        if cleaned != atk[field]:
                            atk[field] = cleaned
                            atk_changed = True
                            stats["attack_text_cleaned"] += 1
            if atk_changed:
                attacks_json = json.dumps(attacks, ensure_ascii=False)

        # 6. A4 & A9 — Uniform legalities_json
        canon = canonical_en_name(name_en)
        is_std = (r["regulation_mark"] in ("H", "I", "J")) or (
            supertype in ("Тренер", "Енергія")
            and (canon in hij_trainer_energy_names or canon in LEGAL_BASIC_ENERGIES_NO_FAIRY)
        )
        try:
            old_lj = json.loads(legalities_json or "{}")
        except json.JSONDecodeError:
            old_lj = {}
        old_exp = old_lj.get("expanded")

        if cid in EXPANDED_BANNED_IDS:
            is_exp = False
        elif cid in ME55C_EXPANDED_OVERRIDES:
            is_exp = ME55C_EXPANDED_OVERRIDES[cid]
        elif r["set_id"] in ("cel25c", "me55c"):
            is_exp = old_exp is True or str(old_exp).lower() == "legal"
        elif r["release_year"] >= 2011 and not is_pre_bw_set(r["set_id"]):
            if r["regulation_mark"] in ("H", "I", "J"):
                is_exp = True
            elif old_exp is False or str(old_exp).lower() == "banned":
                is_exp = False
            else:
                is_exp = True
        else:
            is_exp = supertype in ("Тренер", "Енергія") and (
                canon in ALL_BASIC_ENERGIES or canon in bw_plus_trainer_energy_names
            )

        new_lj = json.dumps(
            {"standard": bool(is_std), "expanded": bool(is_exp), "unlimited": True},
            separators=(",", ":"),
        )
        if new_lj != legalities_json:
            stats["legalities_updated"] += 1
            legalities_json = new_lj

        # 7. C6 — Reconcile extreme price outliers
        old_usd = float(price_usd)
        old_uah = float(price_uah)
        ref = extract_market_reference(r["prices_detailed_json"])
        new_usd = old_usd
        if old_usd <= 0.03:
            if ref is not None and ref >= 0.05:
                new_usd = round(ref, 2)
            else:
                new_usd = 0.05
        elif old_usd > 500.0 and ref is not None and ref > 0:
            if old_usd / ref > 5.0 or ref / old_usd > 5.0:
                new_usd = round(ref, 2)

        new_uah = round(new_usd * USD_TO_UAH, 2)
        if new_usd != old_usd or float(market_usd) != new_usd or abs(old_uah - new_uah) > 0.001:
            if new_usd != old_usd:
                stats["price_outliers_reconciled"] += 1
            if abs(old_uah - new_uah) > 0.001:
                stats["price_uah_recomputed"] += 1
            price_usd = new_usd
            market_usd = new_usd
            price_uah = new_uah

        if cid in tracked_price_ids:
            price_samples[cid] = (old_usd, new_usd, old_uah, new_uah)

        # Only queue row update if any column actually changed
        new_tuple = (
            subtype_en,
            subtype_ua,
            stage,
            evolves_from,
            primary_element,
            types_str,
            rarity_name,
            rarity_rate_pct,
            rarity_percentage,
            holo_foil_effect,
            name_uk,
            rules_summary,
            flavor_text_uk,
            attacks_json,
            legalities_json,
            price_usd,
            market_usd,
            price_uah,
            cid,
        )
        old_tuple = (
            r["card_subtype_en"],
            r["card_subtype_ua"],
            r["stage"],
            r["evolves_from"],
            r["primary_element"],
            r["types"],
            r["rarity_name"],
            r["rarity_rate_pct"],
            r["rarity_percentage"],
            r["holo_foil_effect"],
            r["name_uk"],
            r["rules_summary"],
            r["flavor_text_uk"],
            r["attacks_json"],
            r["legalities_json"],
            r["price_estimate_2026_usd"],
            r["market_price_2026"],
            r["price_estimate_2026_uah"],
            cid,
        )
        if new_tuple != old_tuple:
            updates.append(new_tuple)
            stats["rows_modified"] += 1

    if updates:
        with conn:
            conn.executemany(
                """
                UPDATE cards SET
                    card_subtype_en = ?,
                    card_subtype_ua = ?,
                    stage = ?,
                    evolves_from = ?,
                    primary_element = ?,
                    types = ?,
                    rarity_name = ?,
                    rarity_rate_pct = ?,
                    rarity_percentage = ?,
                    holo_foil_effect = ?,
                    name_uk = ?,
                    rules_summary = ?,
                    flavor_text_uk = ?,
                    attacks_json = ?,
                    legalities_json = ?,
                    price_estimate_2026_usd = ?,
                    market_price_2026 = ?,
                    price_estimate_2026_uah = ?
                WHERE id = ?
                """,
                updates,
            )

    if price_samples:
        print("Tracked price before/after:")
        for cid in sorted(price_samples):
            ou, nu, ouah, nuah = price_samples[cid]
            print(f"  {cid}: ${ou:.2f} ({ouah:.2f} UAH) -> ${nu:.2f} ({nuah:.2f} UAH)")

    return dict(stats)


def verify_db(conn: sqlite3.Connection) -> None:
    conn.row_factory = sqlite3.Row
    integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
    assert integrity == "ok", f"PRAGMA integrity_check failed: {integrity}"

    count = conn.execute("SELECT COUNT(*) FROM cards").fetchone()[0]
    assert count == EXPECTED_ROW_COUNT, f"Expected {EXPECTED_ROW_COUNT} rows, got {count}"

    # Check 0 NULLs across all columns
    cols = [r[1] for r in conn.execute("PRAGMA table_info(cards)")]
    for col in cols:
        nulls = conn.execute(f"SELECT COUNT(*) FROM cards WHERE {col} IS NULL").fetchone()[0]
        assert nulls == 0, f"Found {nulls} NULLs in column {col}"

    # C1 & A6 checks
    for cid, (exp_en, exp_ua) in EXPLICIT_SUBTYPE_OVERRIDES.items():
        row = conn.execute("SELECT card_subtype_en, card_subtype_ua FROM cards WHERE id=?", (cid,)).fetchone()
        assert row is not None, f"Missing {cid}"
        assert (row["card_subtype_en"], row["card_subtype_ua"]) == (exp_en, exp_ua), (
            f"{cid}: expected {(exp_en, exp_ua)}, got {(row['card_subtype_en'], row['card_subtype_ua'])}"
        )

    for cid in GENUINE_SUPPORTERS_GUARD:
        row = conn.execute("SELECT card_subtype_en, card_subtype_ua FROM cards WHERE id=?", (cid,)).fetchone()
        assert row["card_subtype_en"] == "Supporter", f"Genuine supporter {cid} changed to {row['card_subtype_en']}"
        assert row["card_subtype_ua"] == "Підтримка (Supporter)", f"Genuine supporter {cid} ua={row['card_subtype_ua']}"

    bad_legend = conn.execute(
        "SELECT COUNT(*) FROM cards WHERE (rarity_name='LEGEND' OR name_en LIKE '% LEGEND') AND (card_subtype_en!='LEGEND' OR stage!='Легенда (LEGEND)' OR card_subtype_ua!='ЛЕГЕНДА (LEGEND)')"
    ).fetchone()[0]
    assert bad_legend == 0, f"{bad_legend} LEGEND rows misconfigured"

    bad_vunion = conn.execute(
        "SELECT COUNT(*) FROM cards WHERE name_en LIKE '% V-UNION' AND (card_subtype_en!='V-UNION' OR stage!='V-UNION' OR card_subtype_ua!='V-UNION')"
    ).fetchone()[0]
    assert bad_vunion == 0, f"{bad_vunion} V-UNION rows misconfigured"

    bad_lvx_stage = conn.execute(
        "SELECT COUNT(*) FROM cards WHERE card_subtype_en='LV.X' AND stage!='Підвищення рівня (LV.X)'"
    ).fetchone()[0]
    assert bad_lvx_stage == 0, f"{bad_lvx_stage} LV.X rows have wrong stage"

    bad_collapsed_ua = conn.execute(
        "SELECT COUNT(*) FROM cards WHERE card_subtype_ua='Базова' AND (stage IN ('Стадія 1','Стадія 2') OR supertype='Тренер' OR (supertype='Енергія' AND card_subtype_en='Special'))"
    ).fetchone()[0]
    assert bad_collapsed_ua == 0, f"{bad_collapsed_ua} evolved/Trainer/Special Energy rows still have card_subtype_ua='Базова'"

    bad_item_stadiums = [
        (r["id"], r["name_en"])
        for r in conn.execute("SELECT id, name_en, rules_summary FROM cards WHERE supertype='Тренер' AND card_subtype_en='Item'")
        if STADIUM_RULE_RE.search((r["rules_summary"] or "").lower())
    ]
    assert not bad_item_stadiums, f"Items with Stadium rule text remain: {bad_item_stadiums}"

    # C1 check: no Supporter trainer without Supporter rule text left accidentally as Tool/Stadium/Item
    bad_supporters = []
    for r in conn.execute("SELECT id, name_en, rules_summary FROM cards WHERE supertype='Тренер' AND card_subtype_en='Supporter'"):
        rs = (r["rules_summary"] or "").lower()
        if not SUPPORTER_RULE_RE.search(rs):
            bad_supporters.append((r["id"], r["name_en"]))
    assert not bad_supporters, f"Supporters without Supporter rule text remain: {bad_supporters}"

    # Verify card_subtype_ua matches deterministic mapping for every row
    for r in conn.execute("SELECT id, supertype, card_subtype_en, card_subtype_ua FROM cards"):
        expected_ua = derive_subtype_ua(r["supertype"], r["card_subtype_en"], r["card_subtype_ua"])
        assert r["card_subtype_ua"] == expected_ua, (
            f"{r['id']}: card_subtype_ua={r['card_subtype_ua']!r} != {expected_ua!r}"
        )

    # C2 rarity checks
    bad_gs = conn.execute(
        "SELECT COUNT(*) FROM cards WHERE (name_en LIKE '%★%' OR name_en LIKE '%☆%') AND rarity_name!='Rare Holo Star'"
    ).fetchone()[0]
    assert bad_gs == 0, f"{bad_gs} Gold Star rows not Rare Holo Star"

    bad_lvx = conn.execute(
        "SELECT COUNT(*) FROM cards WHERE (name_en LIKE '%LV.X%' OR card_subtype_en='LV.X') AND rarity_name='Common'"
    ).fetchone()[0]
    assert bad_lvx == 0, f"{bad_lvx} LV.X rows still Common"

    for cid in ACE_SPEC_IDS:
        rn = conn.execute("SELECT rarity_name FROM cards WHERE id=?", (cid,)).fetchone()[0]
        assert rn == "ACE SPEC Rare", f"{cid} rarity={rn!r}, expected 'ACE SPEC Rare'"

    assert conn.execute("SELECT rarity_name FROM cards WHERE id='bwp-BW96'").fetchone()[0] == "Promo"
    assert conn.execute("SELECT rarity_name FROM cards WHERE id='cel25c-66_A'").fetchone()[0] == "Rare Shining"

    for dup in ("Illustration Rare", "Holo Rare"):
        c = conn.execute("SELECT COUNT(*) FROM cards WHERE rarity_name=?", (dup,)).fetchone()[0]
        assert c == 0, f"Duplicate rarity {dup!r} still has {c} rows"
    assert conn.execute("SELECT COUNT(*) FROM cards WHERE holo_foil_effect='Standard Holo / Reverse Holo available'").fetchone()[0] == 0

    for r in conn.execute("SELECT id, rarity_name, rarity_rate_pct, rarity_percentage FROM cards"):
        assert r["rarity_name"] in RARITY_STATS, f"Unmapped rarity {r['rarity_name']!r}"
        er, ep = RARITY_STATS[r["rarity_name"]]
        assert r["rarity_rate_pct"] == er and r["rarity_percentage"] == ep, (
            f"{r['id']}: rarity mismatch {r['rarity_rate_pct']}/{r['rarity_percentage']} != {er}/{ep}"
        )

    # C3 evolves_from & stage checks
    all_names_lower = {r[0].lower() for r in conn.execute("SELECT name_en FROM cards")}
    broken_ef = [
        (r["id"], r["name_en"], r["evolves_from"])
        for r in conn.execute("SELECT id, name_en, evolves_from FROM cards WHERE evolves_from != ''")
        if r["evolves_from"].lower() not in all_names_lower
    ]
    assert not broken_ef, f"Broken evolves_from links: {broken_ef}"
    assert conn.execute("SELECT evolves_from FROM cards WHERE id='me55-96'").fetchone()[0] == "Zorua"
    assert conn.execute("SELECT stage FROM cards WHERE id='me55c-69'").fetchone()[0] == "Базова стадія"
    for cid in ("mcd18-12", "me55-44", "swsh11-71"):
        assert conn.execute("SELECT evolves_from FROM cards WHERE id=?", (cid,)).fetchone()[0] == ""
    for cid in ("ex3-89", "ex3-90", "ex3-91", "ex3-92"):
        assert conn.execute("SELECT stage FROM cards WHERE id=?", (cid,)).fetchone()[0] == "Стадія 2"
    for cid in ("ex3-95", "ex3-96", "bp-4"):
        assert conn.execute("SELECT stage FROM cards WHERE id=?", (cid,)).fetchone()[0] == "Стадія 1"
    for cid in (
        "base2-6", "base2-11", "base2-22", "base2-27", "base2-60", "base3-39",
        "gym1-6", "gym1-11", "gym1-25", "gym1-27", "gym1-33", "gym1-37",
        "gym1-59", "gym1-81", "gym1-94",
    ):
        assert conn.execute("SELECT stage FROM cards WHERE id=?", (cid,)).fetchone()[0] == "Базова стадія"

    # B3 Energy check
    bad_energy = conn.execute(
        "SELECT COUNT(*) FROM cards WHERE supertype='Енергія' AND (primary_element!='Енергія' OR types!='[\"Без типу\"]')"
    ).fetchone()[0]
    assert bad_energy == 0, f"{bad_energy} unnormalized Energy rows"

    # C4 Translation checks
    psychic_ru = 0
    for r in conn.execute("SELECT id, name_uk, rules_summary, flavor_text_uk, attacks_json FROM cards"):
        for col in ("name_uk", "rules_summary", "flavor_text_uk", "attacks_json"):
            val = r[col] or ""
            assert not FOREIGN_SCRIPT_RE.search(val), f"Foreign script leak in {r['id']}.{col}: {val!r}"
            assert not LLM_PROMPT_RE.search(val), f"LLM prompt leak in {r['id']}.{col}: {val!r}"
        assert "🐾" not in (r["name_uk"] or ""), f"Paw emoji in {r['id']}"
        assert "\n" not in (r["name_uk"] or ""), f"Newline in {r['id']}.name_uk"
        if r["attacks_json"] and r["attacks_json"] != "[]":
            for atk in json.loads(r["attacks_json"]):
                for tok in atk.get("cost") or []:
                    if tok == "Психокинез":
                        psychic_ru += 1
    assert psychic_ru == 0, f"Found {psychic_ru} 'Психокинез' tokens in attacks_json"

    by_uk: dict[str, set[str]] = defaultdict(set)
    for r in conn.execute("SELECT name_en, name_uk FROM cards"):
        by_uk[r["name_uk"]].add(r["name_en"].lower())
    collisions = {uk: sorted(ens) for uk, ens in by_uk.items() if len(ens) > 1}
    assert not collisions, f"Remaining name_uk collisions: {collisions}"

    # A4 & A9 Legalities checks
    for r in conn.execute("SELECT id, name_en, supertype, regulation_mark, legalities_json FROM cards"):
        lj = json.loads(r["legalities_json"])
        assert set(lj.keys()) == {"standard", "expanded", "unlimited"}, f"Bad legalities keys on {r['id']}: {lj}"
        assert type(lj["standard"]) is bool and type(lj["expanded"]) is bool and lj["unlimited"] is True, (
            f"Bad legalities types on {r['id']}: {lj}"
        )
        if r["regulation_mark"] in ("H", "I", "J"):
            assert lj["standard"] is True, f"H/I/J card {r['id']} not Standard legal"
        if r["supertype"] == "Покемон" and r["regulation_mark"] in ("D", "E", "F", "G"):
            assert lj["standard"] is False, f"Rotated Pokémon {r['id']} marked Standard legal"
        if canonical_en_name(r["name_en"]) in ("fairy energy", "basic fairy energy"):
            assert lj["standard"] is False, f"Fairy Energy {r['id']} marked Standard legal"
        if r["id"] in EXPANDED_BANNED_IDS:
            assert lj["expanded"] is False, f"Banned card {r['id']} marked Expanded legal"
        if r["id"] in ("bw10-54", "bw4-5", "bw4-94", "bw11-RC21", "sm6-84"):
            assert lj["expanded"] is True, f"Legal printing {r['id']} marked Expanded illegal"

    # C6 Pricing checks
    bad_low = conn.execute("SELECT COUNT(*) FROM cards WHERE price_estimate_2026_usd <= 0.03").fetchone()[0]
    assert bad_low == 0, f"{bad_low} cards still <= $0.03"
    for r in conn.execute("SELECT id, price_estimate_2026_usd, market_price_2026, price_estimate_2026_uah, prices_detailed_json FROM cards"):
        usd = float(r["price_estimate_2026_usd"])
        assert usd == float(r["market_price_2026"]), f"{r['id']} usd != market_price"
        exp_uah = round(usd * USD_TO_UAH, 2)
        assert abs(float(r["price_estimate_2026_uah"]) - exp_uah) <= 0.01, (
            f"{r['id']} uah={r['price_estimate_2026_uah']} != {exp_uah}"
        )
        if usd > 500.0:
            ref = extract_market_reference(r["prices_detailed_json"])
            if ref is not None and ref > 0:
                assert usd / ref <= 5.0 and ref / usd <= 5.0, (
                    f"{r['id']} extreme outlier: usd={usd} vs ref={ref}"
                )


def verify_web_gz(conn: sqlite3.Connection, web_gz_path: Path) -> int:
    size = web_gz_path.stat().st_size
    assert size <= MAX_WEB_GZ_BYTES, f"{web_gz_path} is {size} bytes (> {MAX_WEB_GZ_BYTES})"
    with gzip.open(web_gz_path, "rb") as f:
        web = json.loads(f.read().decode("utf-8"))
    assert len(web) == EXPECTED_ROW_COUNT, f"Web catalog has {len(web)} rows, expected {EXPECTED_ROW_COUNT}"

    web_keys_seen: set[str] = set()
    string_json_fields = (
        "attacks_json",
        "legalities_json",
        "variants_json",
        "pokedex_numbers_json",
        "ancient_trait_json",
        "prices_detailed_json",
    )
    web_by_id: dict[str, dict[str, Any]] = {}
    for c in web:
        web_keys_seen.update(c.keys())
        for jf in string_json_fields:
            if jf in c:
                assert isinstance(c[jf], str), f"{c['id']}.{jf} is {type(c[jf]).__name__}, must be str"
        for k, default_val in OMIT_IF_EQUAL.items():
            if k in c:
                assert c[k] != default_val, f"{c['id']}.{k} should be omitted when equal to {default_val!r}"
        assert c["id"] not in web_by_id, f"Duplicate web id {c['id']}"
        web_by_id[c["id"]] = c

    assert web_keys_seen == set(WEB_KEYS), (
        f"Web keys mismatch: extra={web_keys_seen - set(WEB_KEYS)}, missing={set(WEB_KEYS) - web_keys_seen}"
    )

    # Verify exact parity with DB across all rows & non-prices keys
    conn.row_factory = sqlite3.Row
    db_ids = set()
    for r in conn.execute(f"SELECT {', '.join(WEB_KEYS)} FROM cards ORDER BY id"):
        cid = r["id"]
        db_ids.add(cid)
        wc = web_by_id[cid]
        for key in WEB_KEYS:
            if key == "prices_detailed_json":
                exp_slim = slim_prices_detailed_json(r[key])
                assert wc.get(key, "") == exp_slim, f"Parity mismatch {cid}.{key}"
            elif key in OMIT_IF_EQUAL and r[key] == OMIT_IF_EQUAL[key]:
                assert key not in wc, f"Expected omitted {cid}.{key}"
            else:
                assert wc.get(key) == r[key], f"Parity mismatch {cid}.{key}: {wc.get(key)!r} != {r[key]!r}"
    assert db_ids == set(web_by_id.keys()), "DB and web IDs mismatch"
    return size


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true", help="Verify .gz archives read-only")
    args = parser.parse_args()

    with tempfile.TemporaryDirectory(prefix="cardbase_repair_") as td:
        db_path = Path(td) / "guppylm_cards.db"
        unpack_db(DB_GZ_PATH, db_path)
        conn = sqlite3.connect(str(db_path))
        try:
            if args.verify:
                verify_db(conn)
                web_size = verify_web_gz(conn, WEB_GZ_PATH)
                db_size = DB_GZ_PATH.stat().st_size
                print(
                    f"[verify OK] rows={EXPECTED_ROW_COUNT}, db_gz={db_size:,} B, web_gz={web_size:,} B"
                )
                return 0

            stats = apply_repairs(conn)
            rows_modified = stats.get("rows_modified", 0)
            if rows_modified:
                conn.execute("VACUUM")
                conn.execute("ANALYZE")
            verify_db(conn)
            web_bytes = export_web_json_bytes(conn)
        finally:
            conn.close()

        if rows_modified:
            db_bytes = db_path.read_bytes()
            write_gzip_deterministic(db_bytes, DB_GZ_PATH)
            write_gzip_deterministic(web_bytes, WEB_GZ_PATH)
        else:
            existing_web_bytes = gzip.decompress(WEB_GZ_PATH.read_bytes()) if WEB_GZ_PATH.exists() else b""
            if existing_web_bytes != web_bytes:
                write_gzip_deterministic(web_bytes, WEB_GZ_PATH)

        # Confirm written archives pass verification
        verify_db_path = Path(td) / "verify.db"
        unpack_db(DB_GZ_PATH, verify_db_path)
        vconn = sqlite3.connect(str(verify_db_path))
        try:
            web_size = verify_web_gz(vconn, WEB_GZ_PATH)
        finally:
            vconn.close()

        print("Repair summary:")
        for k in sorted(stats):
            print(f"  {k}: {stats[k]}")
        print(f"Rows modified: {rows_modified}")
        print(f"DB gz size:  {DB_GZ_PATH.stat().st_size:,} B")
        print(f"Web gz size: {web_size:,} B")
    return 0


if __name__ == "__main__":
    sys.exit(main())

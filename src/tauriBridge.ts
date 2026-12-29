import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import {
  getCurrentWindow as tauriGetCurrentWindow,
  LogicalSize,
} from "@tauri-apps/api/window";
import { gunzipSync } from "fflate";

export { LogicalSize };

export const isTauriEnv =
  typeof window !== "undefined" &&
  Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);

const WEB_CATALOG_VERSION = "2026-12-21-v2";
const IDB_NAME = "guppycard-catalog";
const IDB_STORE = "meta";

function openCatalogIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readCatalogFromIdb(): Promise<any[] | null> {
  const db = await openCatalogIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get("cards");
      req.onsuccess = () => {
        const val = req.result;
        db.close();
        if (val && val.version === WEB_CATALOG_VERSION && Array.isArray(val.cards) && val.cards.length > 0) {
          resolve(val.cards);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function writeCatalogToIdb(cards: any[]): Promise<void> {
  const db = await openCatalogIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put({ version: WEB_CATALOG_VERSION, cards }, "cards");
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function decodeCatalogResponse(resp: Response): Promise<any[]> {
  const buf = new Uint8Array(await resp.arrayBuffer());
  const isGzip = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  let parsed: unknown;
  if (isGzip) {
    let decompressed = false;
    if (typeof DecompressionStream !== "undefined") {
      try {
        const ds = new DecompressionStream("gzip");
        const stream = new Blob([buf]).stream().pipeThrough(ds);
        parsed = await new Response(stream).json();
        decompressed = true;
      } catch {
        // Fallback на pure-JS fflate для старих iOS Safari / WebKit
      }
    }
    if (!decompressed) {
      const unzipped = gunzipSync(buf);
      parsed = JSON.parse(new TextDecoder("utf-8").decode(unzipped));
    }
  } else {
    parsed = JSON.parse(new TextDecoder("utf-8").decode(buf));
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("Каталог карток порожній або пошкоджений");
  }
  return parsed;
}

let webCardsCache: any[] | null = null;
let webCardsLoading: Promise<any[]> | null = null;

async function refreshNbuPricesInPlace(cards: any[]): Promise<void> {
  try {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 3000) : null;
    const nbuResp = await fetch(
      "https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json",
      controller ? { signal: controller.signal } : undefined
    );
    if (timer) clearTimeout(timer);
    if (nbuResp.ok) {
      const rates: Array<{ cc: string; rate: number }> = await nbuResp.json();
      const usdRate = rates.find((r) => r.cc === "USD")?.rate;
      if (usdRate && usdRate > 0) {
        for (const c of cards) {
          const usd = Number(c.price_estimate_2026_usd || 0);
          if (usd > 0) {
            c.price_estimate_2026_uah = Math.round(usd * usdRate * 100) / 100;
          }
        }
      }
    }
  } catch {
    // Якщо офлайн або таймаут — залишаємо ціни з бази
  }
}

async function loadWebCards(): Promise<any[]> {
  if (webCardsCache) return webCardsCache;
  if (webCardsLoading) return webCardsLoading;

  webCardsLoading = (async (): Promise<any[]> => {
    let cards: any[];
    const cached = await readCatalogFromIdb();

    if (cached) {
      cards = cached;
    } else {
      const base = (import.meta as any).env?.BASE_URL || "./";
      const candidates = [
        `${base}cards_web.json.gz?v=${WEB_CATALOG_VERSION}`,
        `https://tspitbull1.github.io/cardbase/cards_web.json.gz?v=${WEB_CATALOG_VERSION}`,
      ];
      let loaded: any[] | null = null;
      const errors: string[] = [];
      for (const url of candidates) {
        try {
          const gzResp = await fetch(url);
          if (gzResp.ok) {
            loaded = await decodeCatalogResponse(gzResp);
            break;
          }
          errors.push(`${url} -> HTTP ${gzResp.status}`);
        } catch (err) {
          errors.push(`${url} -> ${String(err)}`);
        }
      }
      if (!loaded) {
        const plainUrl = `${base}cards_web.json?v=${WEB_CATALOG_VERSION}`;
        const plainResp = await fetch(plainUrl).catch((err) => {
          errors.push(`${plainUrl} -> ${String(err)}`);
          return null;
        });
        if (!plainResp || !plainResp.ok) {
          const detail = errors.join(" | ");
          console.error("Failed to load web catalog:", detail);
          throw new Error(`Не вдалося завантажити веб-каталог карток (${detail})`);
        }
        const plainCards: any[] = await plainResp.json();
        if (!Array.isArray(plainCards) || plainCards.length === 0) {
          throw new Error("Некоректний формат cards_web.json");
        }
        cards = plainCards;
      } else {
        cards = loaded;
      }
      // Зберігаємо розпакований каталог в IndexedDB для миттєвого повторного старту
      writeCatalogToIdb(cards).catch(() => {});
    }

    webCardsCache = cards;
    // Оновлюємо курс НБУ у фоні, не блокуючи перше відображення картки
    refreshNbuPricesInPlace(cards).catch(() => {});
    return cards;
  })();

  return webCardsLoading;
}

function getFavoritesSet(): Set<string> {
  try {
    const raw = localStorage.getItem("guppy_web_favorites");
    return new Set(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set();
  }
}

function saveFavoritesSet(favs: Set<string>) {
  localStorage.setItem("guppy_web_favorites", JSON.stringify(Array.from(favs)));
}

const TCGDEX_DIRECT_SETS: Record<string, [string, string]> = {
  me2pt5: ["me", "me02.5"],
  me3: ["me", "me03"],
  me4: ["me", "me04"],
  me5: ["me", "me05"],
  me6: ["me", "me06"],
  me55: ["me", "30th"],
};

// Сети, для яких скани відсутні на обох CDN (pokemontcg.io і tcgdex.net) — показуємо сорочку без 404
const NO_SCAN_SETS = new Set<string>(["me55c", "mcd14", "mcd15", "mcd17", "mcd18"]);

function resolveCardImageUrl(cardId: string): string {
  const idx = cardId.lastIndexOf("-");
  if (idx > 0 && idx < cardId.length - 1) {
    const rawSet = cardId.slice(0, idx).trim();
    const lowSet = rawSet.toLowerCase();
    const cardNum = cardId.slice(idx + 1).split("/")[0].trim();
    if (!rawSet || !cardNum) return "./icon-512.png";

    if (NO_SCAN_SETS.has(lowSet)) {
      return new URL("card_back.webp", document.baseURI).href;
    }
    const direct = TCGDEX_DIRECT_SETS[lowSet];
    if (direct) {
      const padded = /^\d{1,2}$/.test(cardNum) ? cardNum.padStart(3, "0") : cardNum;
      return `https://assets.tcgdex.net/en/${direct[0]}/${direct[1]}/${padded}/high.webp`;
    }
    return `https://images.pokemontcg.io/${rawSet}/${cardNum}_hires.png`;
  }
  return "./icon-512.png";
}

function toPokemonCard(row: any, favs: Set<string>) {
  if (!row) return null;
  const isFav = favs.has(row.id) ? 1 : 0;
  const meta = {
    ...row,
    is_favorite: isFav,
  };
  return {
    id: row.id,
    name_en: row.name_en ?? null,
    name_uk: row.name_uk ?? row.name_ua ?? null,
    attacks_json: row.attacks_json ?? null,
    rules_summary: row.rules_summary ?? null,
    image_base64: resolveCardImageUrl(row.id),
    back_image_base64: new URL("card_back.webp", document.baseURI).href,
    all_meta: meta,
  };
}

function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (!raw) return fallback;
  if (typeof raw === "object") return raw as T;
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
}

function isPokemonCard(c: any): boolean {
  return c.supertype === "Покемон" || c.supertype === "Pokémon";
}

function isTrainerCard(c: any): boolean {
  return c.supertype === "Тренер" || c.supertype === "Trainer";
}

function isEnergyCard(c: any): boolean {
  return c.supertype === "Енергія" || c.supertype === "Energy";
}

function isLegalityAllowed(c: any, format: "standard" | "expanded" | "unlimited"): boolean {
  const leg = safeParseJson<Record<string, any>>(c.legalities_json, {});
  const isTruthy = (v: any) => v === true || String(v).toLowerCase() === "legal";
  if (format === "unlimited") {
    if ("unlimited" in leg) {
      return isTruthy(leg.unlimited);
    }
    // Вінтажні карти (Base Set тощо) без ключа "unlimited" у JSON легальні в Unlimited
    return true;
  }
  return isTruthy(leg[format]);
}

const STANDARD_REGULATION_MARKS = new Set(["H", "I", "J"]);
const EXPANDED_REGULATION_MARKS = new Set(["D", "E", "F", "G", "H", "I", "J"]);

function normalizedCardName(value: unknown): string {
  return String(value || "")
    .normalize("NFKC")
    .replace(/[’‘]/g, "'")
    .replace(/é/g, "e")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function deckCopyGroup(name: unknown): string {
  const normalized = normalizedCardName(name);
  if (["professor's research", "professor sycamore", "professor juniper"].includes(normalized)) {
    return "errata:professor-research";
  }
  if (["boss's orders", "lysandre"].includes(normalized)) {
    return "errata:gust-effect";
  }
  return "name:" + normalized;
}

function sameFunctionalCardText(a: any, b: any): boolean {
  if (normalizedCardName(a?.name_en) !== normalizedCardName(b?.name_en)) return false;
  if (normalizedCardName(a?.supertype) !== normalizedCardName(b?.supertype)) return false;
  const fields = [
    "card_subtype_en", "attacks_json", "ancient_trait_json", "hp",
    "types", "retreat_cost", "weaknesses_str", "resistances_str",
  ];
  const rulesA = String(a?.rules_fixed || a?.rules_summary || "").replace(/\s+/g, " ").trim().toLowerCase();
  const rulesB = String(b?.rules_fixed || b?.rules_summary || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (rulesA !== rulesB) return false;
  let hasComparableText = Boolean(rulesA);
  for (const field of fields) {
    const av = String(a?.[field] ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    const bv = String(b?.[field] ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    if (av || bv) hasComparableText = true;
    if (av !== bv) return false;
  }
  return hasComparableText;
}

function cardSetName(c: any): string {
  return normalizedCardName(c?.set_name_en || c?.set_name_ua || c?.set_id);
}

function cardCollectorNumber(c: any): string {
  return String(c?.card_number || "").trim().split("/")[0].toLowerCase();
}

function isExpandedBannedCard(c: any): boolean {
  const name = normalizedCardName(c?.name_en);
  const set = cardSetName(c);
  const number = cardCollectorNumber(c).replace(/^0+/, "");
  const n = (value: string) => number === value;
  if (name === "lysandre's trump card") return set.includes("phantom forces") && (n("99") || n("118"));
  if (name === "archeops") return (set.includes("noble victories") && n("67")) || (set.includes("dark explorers") && n("110"));
  if (name === "forest of giant plants") return set.includes("ancient origins") && n("74");
  if (name === "ghetsis") return set.includes("plasma freeze") && (n("101") || n("115"));
  if (name === "hex maniac") return set.includes("ancient origins") && (n("75") || n("75a"));
  if (name === "puzzle of time") return set.includes("breakpoint") && n("109");
  if (name === "delinquent") return set.includes("breakpoint") && (n("98") || n("98a") || n("98b"));
  if (name === "maxie's hidden ball trick") return set.includes("primal clash") && (n("133") || n("158"));
  if (name === "unown") return set.includes("lost thunder") && (n("90") || n("91"));
  if (name === "jessie & james") return set.includes("hidden fates") && (n("58") || n("68"));
  if (name === "chip-chip ice axe") return set.includes("unbroken bonds") && n("165");
  if (name === "flabebe") return set.includes("forbidden light") && n("83");
  if (name === "island challenge amulet") return set.includes("cosmic eclipse") && (n("194") || n("265"));
  if (name === "lt. surge's strategy") return (set.includes("unbroken bonds") && n("178")) || (set.includes("hidden fates") && n("60"));
  if (name === "marshadow") return (set.includes("shining legends") && n("45")) || number === "sm85";
  if (name === "mismagius") return set.includes("unbroken bonds") && n("78");
  if (name === "red card") return (set.includes("xy") && n("124")) || (set.includes("generations") && n("71"));
  if (name === "reset stamp") return set.includes("unified minds") && (n("206") || n("206a") || n("253"));
  if (name === "milotic") return set.includes("flashfire") && n("23");
  if (name === "oranguru") return set.includes("ultra prism") && n("114");
  if (name === "sableye") return set.includes("dark explorers") && n("62");
  if (name === "shaymin-ex") return set.includes("roaring skies") && (n("77") || n("77a") || n("106"));
  if (name === "scoop up net") return set.includes("rebel clash") && (n("165") || n("207"));
  if (name === "duskull") return set.includes("cosmic eclipse") && n("83");
  if (name === "flapple") return (set.includes("rebel clash") && n("22")) ||
    (set.includes("shining fates") && number === "sv013") ||
    (set.includes("astral radiance") && number === "tg02") ||
    (set.includes("promo") && number === "swsh022");
  if (name === "medicham v") return set.includes("evolving skies") && (n("83") || n("185") || n("186"));
  return false;
}

function isGlcBannedCard(c: any): boolean {
  const name = normalizedCardName(c?.name_en);
  const set = cardSetName(c);
  const number = cardCollectorNumber(c);
  const startsNumber = (n: string) => number === n || number.startsWith(n + " ");
  if (name === "chip-chip ice axe") return set.includes("unbroken bonds") && startsNumber("165");
  if (name === "dimension valley") return set.includes("phantom forces") && startsNumber("93");
  if (name === "double colorless energy") {
    return true;
  }
  if (name === "duskull") return set.includes("cosmic eclipse") && startsNumber("83");
  if (name === "forest of giant plants") return set.includes("ancient origins") && startsNumber("74");
  if (name === "hiker") {
    return (set.includes("celestial storm") && startsNumber("133")) ||
      (set.includes("hidden fates") && (number === "sv85" || number.startsWith("sv85/")));
  }
  if (name === "kyogre") return set.includes("shining fates") && Number(number.split("/")[0]) === 21;
  if (name === "lysandre's trump card") {
    return set.includes("phantom forces") && (startsNumber("99") || startsNumber("118"));
  }
  if (name === "marshadow") {
    return (set.includes("shining legends") && startsNumber("45")) ||
      number === "sm85" || number.startsWith("sm85/");
  }
  if (name === "oranguru") return set.includes("ultra prism") && startsNumber("114");
  if (name === "pokemon research lab") return set.includes("unified minds") && startsNumber("205");
  if (name === "raikou") return set.includes("vivid voltage") && Number(number.split("/")[0]) === 50;
  if (name === "twin energy") return set.includes("rebel clash") && (startsNumber("174") || startsNumber("209"));
  return false;
}

function isGlcPoolPrint(c: any): boolean {
  return getCardYear(c) >= 2011 && !isGlcBannedCard(c) && !isRuleBoxCard(c);
}

function isFormatLegal(c: any, format: "standard" | "expanded" | "glc", allCards: any[]): boolean {
  if (format === "glc") {
    if (isGlcBannedCard(c) || isRuleBoxCard(c)) return false;
    if (allCards.some((other) => isGlcBannedCard(other) && sameFunctionalCardText(c, other))) return false;
    return isGlcPoolPrint(c) || allCards.some((other) =>
      isGlcPoolPrint(other) && sameFunctionalCardText(c, other)
    );
  }
  if (format === "expanded") {
    if (isExpandedBannedCard(c) || allCards.some((other) =>
      isExpandedBannedCard(other) && sameFunctionalCardText(c, other)
    )) return false;
  }
  const legalMarks = format === "standard" ? STANDARD_REGULATION_MARKS : EXPANDED_REGULATION_MARKS;
  const hasLegalPrint = (card: any): boolean => {
    if (format === "expanded" && isExpandedBannedCard(card)) return false;
    const mark = String(card?.regulation_mark || "").trim().toUpperCase();
    // Якщо друк має позначку ротації, вона має пріоритет над застарілим legalities_json.
    if (mark && mark !== "NONE" && mark !== "NULL") return legalMarks.has(mark);
    if (format === "expanded" && getCardYear(card) < 2011) return false;
    return isLegalityAllowed(card, format);
  };
  if (hasLegalPrint(c)) return true;
  return allCards.some((other) =>
    hasLegalPrint(other) && sameFunctionalCardText(c, other)
  );
}

function canonicalElement(value: unknown): string {
  const v = normalizedCardName(value);
  const aliases: Record<string, string> = {
    fire: "вогонь", "вогонь": "вогонь",
    water: "вода", "вода": "вода",
    grass: "трава", "трава": "трава",
    lightning: "електрика", electric: "електрика", "електрика": "електрика",
    psychic: "психіка", "психіка": "психіка",
    fighting: "бій", "бій": "бій",
    darkness: "темрява", dark: "темрява", "темрява": "темрява",
    metal: "метал", steel: "метал", "метал": "метал",
    fairy: "фея", "фея": "фея",
    dragon: "дракон", "дракон": "дракон",
    colorless: "безбарвний", "безбарвний": "безбарвний",
  };
  return aliases[v] || v;
}

function cardHasElement(c: any, element: string): boolean {
  const target = canonicalElement(element);
  if (canonicalElement(c?.primary_element) === target) return true;
  const raw = safeParseJson<any>(c?.types, []);
  const types = Array.isArray(raw) ? raw : String(c?.types || "").split(/[;,|]/);
  return types.some((t: any) =>
    canonicalElement(typeof t === "string" ? t : t?.type || t?.name) === target
  );
}

function isBasicEnergyCard(c: any): boolean {
  if (!isEnergyCard(c)) return false;
  return /^(basic\s+)?(fire|water|grass|lightning|psychic|fighting|darkness|metal|fairy)\s+energy$/i
    .test(String(c?.name_en || "").trim());
}

function isRuleBoxCard(c: any): boolean {
  const nameEn = String(c.name_en || "").trim().toLowerCase();
  const subUa = String(c.card_subtype_ua || "").trim().toLowerCase();
  const subEn = String(c.card_subtype_en || "").trim().toLowerCase();
  const stage = String(c.stage || "").trim().toLowerCase();
  const rules = String(c.rules_summary || "").toLowerCase();

  if (
    nameEn.endsWith(" ex") ||
    nameEn.endsWith("-ex") ||
    nameEn.endsWith("-gx") ||
    nameEn.endsWith(" gx") ||
    nameEn.endsWith(" v") ||
    nameEn.endsWith(" vmax") ||
    nameEn.endsWith(" vstar") ||
    nameEn.includes("tag team") ||
    nameEn.startsWith("radiant ") ||
    nameEn.includes("prism star") ||
    nameEn.includes("◇") ||
    nameEn.includes("v-union") ||
    nameEn.includes("lv.x") ||
    nameEn.includes(" break")
  ) {
    return true;
  }

  if (["ex", "gx", "v", "vmax", "vstar", "mega", "tag team"].includes(subUa)) {
    return true;
  }

  if (
    subEn.includes("ace spec") ||
    subEn.includes("prism star") ||
    subEn.includes("vmax") ||
    subEn.includes("vstar") ||
    subEn.includes("gx") ||
    subEn.includes("mega")
  ) {
    return true;
  }

  if (
    stage.includes("vmax") ||
    stage.includes("vstar") ||
    stage.includes("mega") ||
    stage.includes("lv.x") ||
    stage.includes("break") ||
    stage.includes("v-union")
  ) {
    return true;
  }

  if (
    rules.includes("ace spec") ||
    rules.includes("prism star") ||
    rules.includes("radiant")
  ) {
    return true;
  }

  return false;
}

function isMultiPrizeCard(c: any): boolean {
  if (!isPokemonCard(c)) return false;
  const nameEn = String(c.name_en || "").trim().toLowerCase();
  const subUa = String(c.card_subtype_ua || "").trim().toLowerCase();
  const stage = String(c.stage || "").trim().toLowerCase();
  return (
    nameEn.endsWith(" ex") ||
    nameEn.endsWith("-ex") ||
    nameEn.endsWith("-gx") ||
    nameEn.endsWith(" gx") ||
    nameEn.endsWith(" v") ||
    nameEn.endsWith(" vmax") ||
    nameEn.endsWith(" vstar") ||
    nameEn.includes("tag team") ||
    ["ex", "gx", "v", "vmax", "vstar", "mega", "tag team"].includes(subUa) ||
    stage.includes("vmax") ||
    stage.includes("vstar") ||
    stage.includes("v-union")
  );
}

function isOnePerDeckFlags(c: any): { isRadiant: boolean; isAceSpec: boolean; isPrism: boolean; isGoldStar: boolean } {
  const nameEn = String(c.name_en || "").trim().toLowerCase();
  const subEn = String(c.card_subtype_en || "").trim().toLowerCase();
  const subUa = String(c.card_subtype_ua || "").trim().toLowerCase();
  const rules = String(c.rules_summary || "").toLowerCase();

  const isRadiant = nameEn.startsWith("radiant ") || rules.includes("radiant");
  const isAceSpec = subEn.includes("ace spec") || subUa.includes("ace spec") || rules.includes("ace spec");
  const isPrism = subEn.includes("prism star") || nameEn.includes("◇") || nameEn.includes("prism star") || rules.includes("prism star");
  const isGoldStar = nameEn.includes("☆") || nameEn.includes("★") || nameEn.startsWith("shining ");
  return { isRadiant, isAceSpec, isPrism, isGoldStar };
}

function isSupporterTrainer(c: any): boolean {
  if (!isTrainerCard(c)) return false;
  const sub = `${c.card_subtype_en || ""} ${c.card_subtype_ua || ""}`.toLowerCase();
  const rules = String(c.rules_summary || "").toLowerCase();
  return (
    sub.includes("supporter") ||
    sub.includes("підтримк") ||
    rules.includes("supporter") ||
    rules.includes("підтримк") ||
    rules.includes("лише 1 карт") ||
    rules.includes("лише одну карт")
  );
}

function isStadiumTrainer(c: any): boolean {
  if (!isTrainerCard(c)) return false;
  const sub = `${c.card_subtype_en || ""} ${c.card_subtype_ua || ""}`.toLowerCase();
  const rules = String(c.rules_summary || "").toLowerCase();
  return (
    sub.includes("stadium") ||
    sub.includes("стадіон") ||
    rules.includes("stadium") ||
    rules.includes("стадіон")
  );
}

function isToolOrItemTrainer(c: any): boolean {
  if (!isTrainerCard(c)) return false;
  if (isSupporterTrainer(c) || isStadiumTrainer(c)) return false;
  return true;
}

function matchesGameRule(c: any, rule: string): boolean {
  const rules = String(c.rules_summary || "").toLowerCase();
  switch (rule) {
    case "Формат GLC (без Rule Box)":
      return !isRuleBoxCard(c);
    case "Звичайні (1 приз, без Rule Box)":
      return isPokemonCard(c) && !isRuleBoxCard(c);
    case "Мульти-призові (2–3 карти призу: ex/V/GX)":
      return isMultiPrizeCard(c);
    case "Ліміт 1 на колоду (ACE SPEC / Radiant / Prism)": {
      const f = isOnePerDeckFlags(c);
      return f.isRadiant || f.isAceSpec || f.isPrism;
    }
    case "Покемони зі Здібністю (Ability)":
      return (
        isPokemonCard(c) &&
        (rules.includes("здатність:") ||
          rules.includes("здібність:") ||
          rules.includes("ability:") ||
          rules.includes("poké-power") ||
          rules.includes("poké-body"))
      );
    case "Безкоштовний відступ (Retreat = 0)": {
      if (!isPokemonCard(c)) return false;
      const r = String(c.retreat_cost ?? "").trim();
      return r !== "" && Number(r) === 0;
    }
    case "Тренери: Підтримка (Supporter, 1 за хід)":
      return isSupporterTrainer(c);
    case "Тренери: Предмети та Інструменти (без ліміту)":
      return isToolOrItemTrainer(c);
    case "Тренери: Стадіони (Stadium)":
      return isStadiumTrainer(c);
    default:
      return true;
  }
}

function matchesFilter(c: any, filter: any, favs: Set<string>, allCards: any[] = []): boolean {
  if (!filter) return true;
  if (filter.only_favorites && !favs.has(c.id)) return false;

  const ym = String(c.release_date || "").replace(/\//g, "-").slice(0, 7);
  if (filter.date_from && (!ym || ym < filter.date_from)) return false;
  if (filter.date_to && (!ym || ym > filter.date_to)) return false;

  if (filter.sets?.length) {
    const s = c.set_name_ua || c.set_name_en || "";
    if (!filter.sets.includes(s)) return false;
  }
  if (filter.origins?.length) {
    const o = c.origin_event_ua || c.origin_event_en || "";
    if (!filter.origins.includes(o)) return false;
  }
  if (filter.eras?.length && !filter.eras.includes(c.season_era || "")) return false;
  if (filter.subtypes?.length) {
    const st = c.card_subtype_ua || c.card_subtype_en || "";
    if (!filter.subtypes.includes(st)) return false;
  }
  if (filter.elements?.length && !filter.elements.includes(c.primary_element || "")) return false;
  if (filter.rarities?.length && !filter.rarities.includes(c.rarity_name || "")) return false;
  if (filter.foils?.length && !filter.foils.includes(c.holo_foil_effect || "")) return false;
  if (filter.artists?.length && !filter.artists.includes(c.artist || "")) return false;
  if (filter.stages?.length && !filter.stages.includes(c.stage || "")) return false;
  if (filter.reg_marks?.length && !filter.reg_marks.includes(c.regulation_mark || "")) return false;

  if (filter.dex_number) {
    const cleanDex = String(filter.dex_number).trim().replace(/^#/, "");
    if (cleanDex && /^\d+$/.test(cleanDex)) {
      const targetNum = Number(cleanDex);
      const dexArr = safeParseJson<number[]>(c.pokedex_numbers_json, []);
      if (!Array.isArray(dexArr) || !dexArr.includes(targetNum)) return false;
    }
  }

  if (filter.variants?.length) {
    const vars = safeParseJson<Record<string, any>>(c.variants_json, {});
    const map: Record<string, string> = {
      "Normal (Звичайна)": "normal",
      "Holo (Голографічна)": "holo",
      "Reverse Holo (Реверс)": "reverse",
      "1st Edition (1-ше видання)": "firstEdition",
      "W Promo (Промо W)": "wPromo",
    };
    const ok = filter.variants.some((v: string) => {
      const key = map[v];
      return Boolean(key && vars[key] === true);
    });
    if (!ok) return false;
  }

  if (filter.legalities?.length) {
    const map: Record<string, "standard" | "expanded" | "unlimited"> = {
      "Standard (Стандарт)": "standard",
      "Expanded (Розширений)": "expanded",
      "Unlimited (Без обмежень)": "unlimited",
    };
    const ok = filter.legalities.some((l: string) => {
      const key = map[l];
      if (key === "standard" || key === "expanded") return isFormatLegal(c, key, allCards);
      if (key === "unlimited") return true;
      return false;
    });
    if (!ok) return false;
  }

  if (filter.game_rules?.length) {
    const ok = filter.game_rules.some((rule: string) => matchesGameRule(c, rule));
    if (!ok) return false;
  }

  return true;
}

function sortCards(list: any[], sortBy?: string | null): any[] {
  if (!sortBy) return list;
  const copy = [...list];
  switch (sortBy) {
    case "rarity_asc":
      return copy.sort((a, b) => Number(a.rarity_rate_pct ?? 100) - Number(b.rarity_rate_pct ?? 100));
    case "rarity_desc":
      return copy.sort((a, b) => Number(b.rarity_rate_pct ?? 0) - Number(a.rarity_rate_pct ?? 0));
    case "price_asc":
      return copy.sort((a, b) => Number(a.price_estimate_2026_uah ?? 0) - Number(b.price_estimate_2026_uah ?? 0));
    case "price_desc":
      return copy.sort((a, b) => Number(b.price_estimate_2026_uah ?? 0) - Number(a.price_estimate_2026_uah ?? 0));
    case "num_asc":
      return copy.sort((a, b) => (parseInt(a.card_number, 10) || 0) - (parseInt(b.card_number, 10) || 0));
    case "num_desc":
      return copy.sort((a, b) => (parseInt(b.card_number, 10) || 0) - (parseInt(a.card_number, 10) || 0));
    default:
      return copy;
  }
}

function shuffleInPlace<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function orderCandidates(pool: any[], favs: Set<string>, preferFavorites: boolean): any[] {
  if (!preferFavorites || favs.size === 0) {
    return shuffleInPlace([...pool]);
  }
  const favItems: any[] = [];
  const otherItems: any[] = [];
  for (const c of pool) {
    if (favs.has(c.id)) favItems.push(c);
    else otherItems.push(c);
  }
  shuffleInPlace(favItems);
  shuffleInPlace(otherItems);
  return [...favItems, ...otherItems];
}

function getCardYear(c: any): number {
  const rd = String(c.release_date || "").slice(0, 4);
  const parsed = parseInt(rd, 10);
  if (parsed > 1990) return parsed;
  const ry = Number(c.release_year || 0);
  return ry > 1990 ? ry : 2000;
}

function formatSetInfo(c: any): string {
  const setName = c.set_name_ua || c.set_name_en || c.set_id || "";
  const num = c.card_number ? `#${c.card_number}` : "";
  return [setName, num].filter(Boolean).join(" ").trim() || c.id;
}

export interface DeckGenRequest {
  mode_id?: string;
  element?: string;
  elements?: string[];
  year_from?: number | null;
  year_to?: number | null;
  archetype?: string;
  prefer_favorites?: boolean;
}

export interface DeckEntry {
  card_id: string;
  count: number;
  name_uk: string;
  name_en: string;
  category: "pokemon" | "trainer" | "energy";
  subtype: string;
  element: string;
  set_info: string;
}

export interface GeneratedDeckResult {
  mode_id: string;
  total_cards: number;
  pokemon_count: number;
  trainer_count: number;
  energy_count: number;
  chosen_element: string;
  entries: DeckEntry[];
}

export function buildWebDeck(
  cards: any[],
  req: DeckGenRequest,
  favs: Set<string>
): GeneratedDeckResult {
  const mode = String(req.mode_id || "standard").toLowerCase();
  const targetTotal = mode === "prerelease" ? 40 : 60;
  const isGlc = mode === "glc";
  const maxCopiesDefault = isGlc ? 1 : mode === "prerelease" ? 6 : 4;
  const archetype = String(req.archetype || "balanced").toLowerCase();
  const preferFavorites = Boolean(req.prefer_favorites);

  let targetPoke = 15;
  let targetTrainer = 31;
  if (mode === "prerelease") {
    targetPoke = 14;
    targetTrainer = 12;
  } else if (archetype === "aggro") {
    targetPoke = 18;
    targetTrainer = 28;
  } else if (archetype === "evolution") {
    targetPoke = 18;
    targetTrainer = 30;
  }

  const availableElements = Array.from(new Set(
    cards.filter(isPokemonCard)
      .map((c) => String(c.primary_element || "").trim())
      .filter(Boolean)
  ));
  const requestedElements = Array.isArray(req.elements) ? req.elements.filter(Boolean) : [];
  let chosenElem = String(req.element || "").trim();
  if (!chosenElem || chosenElem.toLowerCase() === "auto") {
    const pool = requestedElements.length ? requestedElements : availableElements;
    if (!pool.length) throw new Error("У каталозі немає типів Pokémon для генерації колоди");
    chosenElem = pool[Math.floor(Math.random() * pool.length)];
  }
  if (!availableElements.some((e) => canonicalElement(e) === canonicalElement(chosenElem))) {
    throw new Error("Обраний тип Pokémon відсутній у каталозі");
  }

  const forbidRuleBox = isGlc || archetype === "no_rulebox" || mode === "prerelease";
  const yearFrom = req.year_from && req.year_from > 1990 ? Number(req.year_from) : null;
  const yearTo = req.year_to && req.year_to > 1990 ? Number(req.year_to) : null;
  if (yearFrom && yearTo && yearFrom > yearTo) {
    throw new Error("Початковий рік не може бути більшим за кінцевий");
  }

  if (!["standard", "expanded", "glc", "unlimited", "prerelease"].includes(mode)) {
    throw new Error("Невідомий формат колоди: " + mode);
  }
  const matchesFormat = (c: any): boolean => {
    if (mode === "standard") return isFormatLegal(c, "standard", cards);
    if (mode === "expanded") return isFormatLegal(c, "expanded", cards);
    if (mode === "glc") return isFormatLegal(c, "glc", cards);
    if (mode === "prerelease") return isLegalityAllowed(c, "standard") && !isRuleBoxCard(c);
    return true;
  };

  const matchesYear = (c: any): boolean => {
    const y = getCardYear(c);
    if (yearFrom && y < yearFrom) return false;
    if (yearTo && y > yearTo) return false;
    return true;
  };

  const formatPool = cards.filter(matchesFormat);
  const commonPool = formatPool.filter(matchesYear);

  const entries: DeckEntry[] = [];
  const nameCounts = new Map<string, number>();
  const groupCounts = new Map<string, number>();
  const selectedPokemonNames = new Set<string>();
  let aceSpecUsed = false;
  let radiantUsed = false;
  const prismUsed = new Set<string>();

  const addCardsFromPool = (
    pool: any[],
    needed: number,
    category: "pokemon" | "trainer" | "energy",
    preferredCopies: number
  ): number => {
    if (needed <= 0 || pool.length === 0) return 0;
    let added = 0;
    const ordered = orderCandidates(pool, favs, preferFavorites);

    for (const c of ordered) {
      if (added >= needed) break;
      const normName = normalizedCardName(c.name_en || c.name_uk || "");
      if (!normName) continue;
      if (category === "pokemon") {
        const stage = String(c.stage || "").trim().toLowerCase();
        const parent = normalizedCardName(c.evolves_from || "");
        const isEvolution = ["стадія 1", "стадія 2", "vmax", "vstar", "мега-еволюція (mega)"].includes(stage);
        if (isEvolution && !parent) continue;
        if (parent && !selectedPokemonNames.has(parent)) continue;
      }

      const flags = isOnePerDeckFlags(c);
      if (flags.isRadiant && radiantUsed) continue;
      if (flags.isAceSpec && aceSpecUsed) continue;
      if (flags.isPrism && prismUsed.has(normName)) continue;

      const group = deckCopyGroup(normName);
      const groupCount = groupCounts.get(group) || 0;
      const curCnt = nameCounts.get(normName) || 0;
      const isSingleLimit = flags.isRadiant || flags.isAceSpec || flags.isPrism;
      const maxForCard = isSingleLimit ? 1 : maxCopiesDefault;
      const maxForGroup = isGlc ? 1 : maxCopiesDefault;
      if (curCnt >= maxForCard || groupCount >= maxForGroup) continue;

      const remSlot = Math.min(maxForCard - curCnt, maxForGroup - groupCount);
      const remNeed = needed - added;
      const take = Math.max(1, Math.min(preferredCopies, remSlot, remNeed));

      if (flags.isRadiant) radiantUsed = true;
      if (flags.isAceSpec) aceSpecUsed = true;
      if (flags.isPrism) prismUsed.add(normName);

      nameCounts.set(normName, curCnt + take);
      groupCounts.set(group, groupCount + take);
      if (category === "pokemon") {
        selectedPokemonNames.add(normName);
        const localName = normalizedCardName(c.name_uk || c.name_ua || "");
        if (localName) selectedPokemonNames.add(localName);
      }

      const existing = entries.find((e) => e.card_id === c.id);
      if (existing) {
        existing.count += take;
      } else {
        const fallbackSubtype =
          category === "trainer"
            ? isSupporterTrainer(c)
              ? "Підтримка (Supporter)"
              : isStadiumTrainer(c)
                ? "Стадіон (Stadium)"
                : "Предмет / Інструмент"
            : String(c.stage || c.card_subtype_ua || c.card_subtype_en || "Базова");
        entries.push({
          card_id: c.id,
          count: take,
          name_uk: c.name_uk || c.name_ua || c.name_en || c.id,
          name_en: c.name_en || c.id,
          category,
          subtype: fallbackSubtype,
          element: c.primary_element || chosenElem,
          set_info: formatSetInfo(c),
        });
      }
      added += take;
    }

    return added;
  };

  // 1. ДОБИРАЄМО ПОКЕМОНІВ
  const isBasicStage = (c: any) =>
    c.stage === "Базова стадія" || (!c.stage && !c.evolves_from);
  const evoStages = new Set([
    "Стадія 1",
    "Стадія 2",
    "VMAX",
    "VSTAR",
    "Мега-еволюція (MEGA)",
  ]);

  const basicTarget =
    archetype === "aggro"
      ? Math.floor((targetPoke * 2) / 3)
      : Math.floor(targetPoke / 2);
  const copiesPoke = isGlc ? 1 : 2;

  const elemPokemon = commonPool.filter(
    (c) => isPokemonCard(c) && cardHasElement(c, chosenElem)
  );
  const basicPool = elemPokemon.filter(isBasicStage);
  const stage1Pool = elemPokemon.filter((c) => c.stage === "Стадія 1");
  const advancedPool = elemPokemon.filter((c) => evoStages.has(c.stage) && c.stage !== "Стадія 1");

  let pokeAdded = addCardsFromPool(basicPool, basicTarget, "pokemon", copiesPoke);
  if (pokeAdded < targetPoke) {
    pokeAdded += addCardsFromPool(stage1Pool, targetPoke - pokeAdded, "pokemon", copiesPoke);
  }
  if (pokeAdded < targetPoke) {
    pokeAdded += addCardsFromPool(advancedPool, targetPoke - pokeAdded, "pokemon", copiesPoke);
  }
  if (pokeAdded < targetPoke) {
    pokeAdded += addCardsFromPool(elemPokemon, targetPoke - pokeAdded, "pokemon", copiesPoke);
  }
  // Усі Pokémon залишаються в межах формату, типу та року, а еволюції мають наявного попередника.
  if (pokeAdded !== targetPoke) {
    throw new Error(`Недостатньо легальних Pokémon обраного типу: ${pokeAdded}/${targetPoke}. Змініть тип або послабте фільтри року.`);
  }

  // 2. ДОБИРАЄМО КАРТИ ТРЕНЕРІВ (Supporter, Item, Tool, Stadium)
  const copiesTrainer = isGlc ? 1 : 2;
  const supNeed = Math.floor(targetTrainer / 3);
  const itemNeed = targetTrainer - supNeed;

  const commonTrainers = commonPool.filter(isTrainerCard);
  let trAdded = addCardsFromPool(
    commonTrainers.filter(isSupporterTrainer),
    supNeed,
    "trainer",
    copiesTrainer
  );
  trAdded += addCardsFromPool(
    commonTrainers.filter((c) => !isSupporterTrainer(c)),
    itemNeed,
    "trainer",
    copiesTrainer
  );
  if (trAdded < targetTrainer) {
    trAdded += addCardsFromPool(
      commonTrainers,
      targetTrainer - trAdded,
      "trainer",
      copiesTrainer
    );
  }
  // Фільтри року та формату суворі: генератор не додає картки з іншого пулу.
  if (trAdded !== targetTrainer) {
    throw new Error(`Недостатньо легальних карт Тренерів: ${trAdded}/${targetTrainer}. Послабте фільтри року.`);
  }

  // 3. ДОБИРАЄМО БАЗОВУ ЕНЕРГІЮ (рівно до 60 або 40 карток — базові Енергії без ліміту 4 копій)
  const energyNeed = Math.max(0, targetTotal - (pokeAdded + trAdded));
  const elemToEn: Record<string, string> = {
    "вогонь": "fire",
    "вода": "water",
    "трава": "grass",
    "електрика": "lightning",
    "психіка": "psychic",
    "бій": "fighting",
    "темрява": "darkness",
    "метал": "metal",
    "фея": "fairy",
  };
  const elemEn = elemToEn[canonicalElement(chosenElem)];
  const exactBasicRegex = elemEn
    ? new RegExp(`^(basic\\s+)?${elemEn}\\s+energyimport { invoke as tauriInvoke } from "@tauri-apps/api/core";
import {
  getCurrentWindow as tauriGetCurrentWindow,
  LogicalSize,
} from "@tauri-apps/api/window";
import { gunzipSync } from "fflate";

export { LogicalSize };

export const isTauriEnv =
  typeof window !== "undefined" &&
  Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);

const WEB_CATALOG_VERSION = "2026-12-21-v2";
const IDB_NAME = "guppycard-catalog";
const IDB_STORE = "meta";

function openCatalogIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readCatalogFromIdb(): Promise<any[] | null> {
  const db = await openCatalogIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get("cards");
      req.onsuccess = () => {
        const val = req.result;
        db.close();
        if (val && val.version === WEB_CATALOG_VERSION && Array.isArray(val.cards) && val.cards.length > 0) {
          resolve(val.cards);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function writeCatalogToIdb(cards: any[]): Promise<void> {
  const db = await openCatalogIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put({ version: WEB_CATALOG_VERSION, cards }, "cards");
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function decodeCatalogResponse(resp: Response): Promise<any[]> {
  const buf = new Uint8Array(await resp.arrayBuffer());
  const isGzip = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  let parsed: unknown;
  if (isGzip) {
    let decompressed = false;
    if (typeof DecompressionStream !== "undefined") {
      try {
        const ds = new DecompressionStream("gzip");
        const stream = new Blob([buf]).stream().pipeThrough(ds);
        parsed = await new Response(stream).json();
        decompressed = true;
      } catch {
        // Fallback на pure-JS fflate для старих iOS Safari / WebKit
      }
    }
    if (!decompressed) {
      const unzipped = gunzipSync(buf);
      parsed = JSON.parse(new TextDecoder("utf-8").decode(unzipped));
    }
  } else {
    parsed = JSON.parse(new TextDecoder("utf-8").decode(buf));
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("Каталог карток порожній або пошкоджений");
  }
  return parsed;
}

let webCardsCache: any[] | null = null;
let webCardsLoading: Promise<any[]> | null = null;

async function refreshNbuPricesInPlace(cards: any[]): Promise<void> {
  try {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 3000) : null;
    const nbuResp = await fetch(
      "https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json",
      controller ? { signal: controller.signal } : undefined
    );
    if (timer) clearTimeout(timer);
    if (nbuResp.ok) {
      const rates: Array<{ cc: string; rate: number }> = await nbuResp.json();
      const usdRate = rates.find((r) => r.cc === "USD")?.rate;
      if (usdRate && usdRate > 0) {
        for (const c of cards) {
          const usd = Number(c.price_estimate_2026_usd || 0);
          if (usd > 0) {
            c.price_estimate_2026_uah = Math.round(usd * usdRate * 100) / 100;
          }
        }
      }
    }
  } catch {
    // Якщо офлайн або таймаут — залишаємо ціни з бази
  }
}

async function loadWebCards(): Promise<any[]> {
  if (webCardsCache) return webCardsCache;
  if (webCardsLoading) return webCardsLoading;

  webCardsLoading = (async (): Promise<any[]> => {
    let cards: any[];
    const cached = await readCatalogFromIdb();

    if (cached) {
      cards = cached;
    } else {
      const base = (import.meta as any).env?.BASE_URL || "./";
      const candidates = [
        `${base}cards_web.json.gz?v=${WEB_CATALOG_VERSION}`,
        `https://tspitbull1.github.io/cardbase/cards_web.json.gz?v=${WEB_CATALOG_VERSION}`,
      ];
      let loaded: any[] | null = null;
      const errors: string[] = [];
      for (const url of candidates) {
        try {
          const gzResp = await fetch(url);
          if (gzResp.ok) {
            loaded = await decodeCatalogResponse(gzResp);
            break;
          }
          errors.push(`${url} -> HTTP ${gzResp.status}`);
        } catch (err) {
          errors.push(`${url} -> ${String(err)}`);
        }
      }
      if (!loaded) {
        const plainUrl = `${base}cards_web.json?v=${WEB_CATALOG_VERSION}`;
        const plainResp = await fetch(plainUrl).catch((err) => {
          errors.push(`${plainUrl} -> ${String(err)}`);
          return null;
        });
        if (!plainResp || !plainResp.ok) {
          const detail = errors.join(" | ");
          console.error("Failed to load web catalog:", detail);
          throw new Error(`Не вдалося завантажити веб-каталог карток (${detail})`);
        }
        const plainCards: any[] = await plainResp.json();
        if (!Array.isArray(plainCards) || plainCards.length === 0) {
          throw new Error("Некоректний формат cards_web.json");
        }
        cards = plainCards;
      } else {
        cards = loaded;
      }
      // Зберігаємо розпакований каталог в IndexedDB для миттєвого повторного старту
      writeCatalogToIdb(cards).catch(() => {});
    }

    webCardsCache = cards;
    // Оновлюємо курс НБУ у фоні, не блокуючи перше відображення картки
    refreshNbuPricesInPlace(cards).catch(() => {});
    return cards;
  })();

  return webCardsLoading;
}

function getFavoritesSet(): Set<string> {
  try {
    const raw = localStorage.getItem("guppy_web_favorites");
    return new Set(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set();
  }
}

function saveFavoritesSet(favs: Set<string>) {
  localStorage.setItem("guppy_web_favorites", JSON.stringify(Array.from(favs)));
}

const TCGDEX_DIRECT_SETS: Record<string, [string, string]> = {
  me2pt5: ["me", "me02.5"],
  me3: ["me", "me03"],
  me4: ["me", "me04"],
  me5: ["me", "me05"],
  me6: ["me", "me06"],
  me55: ["me", "30th"],
};

// Сети, для яких скани відсутні на обох CDN (pokemontcg.io і tcgdex.net) — показуємо сорочку без 404
const NO_SCAN_SETS = new Set<string>(["me55c", "mcd14", "mcd15", "mcd17", "mcd18"]);

function resolveCardImageUrl(cardId: string): string {
  const idx = cardId.lastIndexOf("-");
  if (idx > 0 && idx < cardId.length - 1) {
    const rawSet = cardId.slice(0, idx).trim();
    const lowSet = rawSet.toLowerCase();
    const cardNum = cardId.slice(idx + 1).split("/")[0].trim();
    if (!rawSet || !cardNum) return "./icon-512.png";

    if (NO_SCAN_SETS.has(lowSet)) {
      return new URL("card_back.webp", document.baseURI).href;
    }
    const direct = TCGDEX_DIRECT_SETS[lowSet];
    if (direct) {
      const padded = /^\d{1,2}$/.test(cardNum) ? cardNum.padStart(3, "0") : cardNum;
      return `https://assets.tcgdex.net/en/${direct[0]}/${direct[1]}/${padded}/high.webp`;
    }
    return `https://images.pokemontcg.io/${rawSet}/${cardNum}_hires.png`;
  }
  return "./icon-512.png";
}

function toPokemonCard(row: any, favs: Set<string>) {
  if (!row) return null;
  const isFav = favs.has(row.id) ? 1 : 0;
  const meta = {
    ...row,
    is_favorite: isFav,
  };
  return {
    id: row.id,
    name_en: row.name_en ?? null,
    name_uk: row.name_uk ?? row.name_ua ?? null,
    attacks_json: row.attacks_json ?? null,
    rules_summary: row.rules_summary ?? null,
    image_base64: resolveCardImageUrl(row.id),
    back_image_base64: new URL("card_back.webp", document.baseURI).href,
    all_meta: meta,
  };
}

function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (!raw) return fallback;
  if (typeof raw === "object") return raw as T;
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
}

function isPokemonCard(c: any): boolean {
  return c.supertype === "Покемон" || c.supertype === "Pokémon";
}

function isTrainerCard(c: any): boolean {
  return c.supertype === "Тренер" || c.supertype === "Trainer";
}

function isEnergyCard(c: any): boolean {
  return c.supertype === "Енергія" || c.supertype === "Energy";
}

function isLegalityAllowed(c: any, format: "standard" | "expanded" | "unlimited"): boolean {
  const leg = safeParseJson<Record<string, any>>(c.legalities_json, {});
  const isTruthy = (v: any) => v === true || String(v).toLowerCase() === "legal";
  if (format === "unlimited") {
    if ("unlimited" in leg) {
      return isTruthy(leg.unlimited);
    }
    // Вінтажні карти (Base Set тощо) без ключа "unlimited" у JSON легальні в Unlimited
    return true;
  }
  return isTruthy(leg[format]);
}

const STANDARD_REGULATION_MARKS = new Set(["H", "I", "J"]);
const EXPANDED_REGULATION_MARKS = new Set(["D", "E", "F", "G", "H", "I", "J"]);

function normalizedCardName(value: unknown): string {
  return String(value || "")
    .normalize("NFKC")
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function deckCopyGroup(name: unknown): string {
  const normalized = normalizedCardName(name);
  if (["professor's research", "professor sycamore", "professor juniper"].includes(normalized)) {
    return "errata:professor-research";
  }
  if (["boss's orders", "lysandre"].includes(normalized)) {
    return "errata:gust-effect";
  }
  return "name:" + normalized;
}

function sameFunctionalCardText(a: any, b: any): boolean {
  if (normalizedCardName(a?.name_en) !== normalizedCardName(b?.name_en)) return false;
  if (normalizedCardName(a?.supertype) !== normalizedCardName(b?.supertype)) return false;
  const fields = [
    "card_subtype_en", "rules_summary", "rules_fixed", "attacks_json",
    "ancient_trait_json", "hp", "types", "retreat_cost",
    "weaknesses_str", "resistances_str",
  ];
  let hasComparableText = false;
  for (const field of fields) {
    const av = String(a?.[field] ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    const bv = String(b?.[field] ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    if (av || bv) hasComparableText = true;
    if (av !== bv) return false;
  }
  return hasComparableText;
}

function cardSetName(c: any): string {
  return normalizedCardName(c?.set_name_en || c?.set_name_ua || c?.set_id);
}

function cardCollectorNumber(c: any): string {
  return String(c?.card_number || "").trim().split("/")[0].toLowerCase();
}

function isGlcBannedCard(c: any): boolean {
  const name = normalizedCardName(c?.name_en);
  const set = cardSetName(c);
  const number = cardCollectorNumber(c);
  const startsNumber = (n: string) => number === n || number.startsWith(n + " ");
  if (name === "chip-chip ice axe") return set.includes("unbroken bonds") && startsNumber("165");
  if (name === "dimension valley") return set.includes("phantom forces") && startsNumber("93");
  if (name === "double colorless energy") {
    const release = String(c?.release_date || "");
    return set.includes("shining legends") ? startsNumber("69") : Boolean(release && release <= "2017-10-06");
  }
  if (name === "duskull") return set.includes("cosmic eclipse") && startsNumber("83");
  if (name === "forest of giant plants") return set.includes("ancient origins") && startsNumber("74");
  if (name === "hiker") {
    return (set.includes("celestial storm") && startsNumber("133")) ||
      (set.includes("hidden fates") && (number === "sv85" || number.startsWith("sv85/")));
  }
  if (name === "kyogre") return set.includes("shining fates") && startsNumber("21");
  if (name === "lysandre's trump card") {
    return set.includes("phantom forces") && (startsNumber("99") || startsNumber("118"));
  }
  if (name === "marshadow") {
    return (set.includes("shining legends") && startsNumber("45")) ||
      number === "sm85" || number.startsWith("sm85/");
  }
  if (name === "oranguru") return set.includes("ultra prism") && startsNumber("114");
  if (name === "pokemon research lab") return set.includes("unified minds") && startsNumber("205");
  if (name === "raikou") return set.includes("vivid voltage") && startsNumber("50");
  if (name === "twin energy") return set.includes("rebel clash") && (startsNumber("174") || startsNumber("209"));
  return false;
}

function isGlcPoolPrint(c: any): boolean {
  return getCardYear(c) >= 2011 && !isGlcBannedCard(c) && !isRuleBoxCard(c);
}

function isFormatLegal(c: any, format: "standard" | "expanded" | "glc", allCards: any[]): boolean {
  if (format === "glc") {
    if (isGlcBannedCard(c) || isRuleBoxCard(c)) return false;
    return isGlcPoolPrint(c) || allCards.some((other) =>
      isGlcPoolPrint(other) && sameFunctionalCardText(c, other)
    );
  }
  const legalMarks = format === "standard" ? STANDARD_REGULATION_MARKS : EXPANDED_REGULATION_MARKS;
  const hasLegalPrint = (card: any): boolean => {
    const mark = String(card?.regulation_mark || "").trim().toUpperCase();
    // Якщо друк має позначку ротації, вона має пріоритет над застарілим legalities_json.
    if (mark && mark !== "NONE" && mark !== "NULL") return legalMarks.has(mark);
    return isLegalityAllowed(card, format);
  };
  if (hasLegalPrint(c)) return true;
  return allCards.some((other) =>
    hasLegalPrint(other) && sameFunctionalCardText(c, other)
  );
}

function canonicalElement(value: unknown): string {
  const v = normalizedCardName(value);
  const aliases: Record<string, string> = {
    fire: "вогонь", "вогонь": "вогонь",
    water: "вода", "вода": "вода",
    grass: "трава", "трава": "трава",
    lightning: "електрика", electric: "електрика", "електрика": "електрика",
    psychic: "психіка", "психіка": "психіка",
    fighting: "бій", "бій": "бій",
    darkness: "темрява", dark: "темрява", "темрява": "темрява",
    metal: "метал", steel: "метал", "метал": "метал",
    fairy: "фея", "фея": "фея",
    dragon: "дракон", "дракон": "дракон",
    colorless: "безбарвний", "безбарвний": "безбарвний",
  };
  return aliases[v] || v;
}

function cardHasElement(c: any, element: string): boolean {
  const target = canonicalElement(element);
  if (canonicalElement(c?.primary_element) === target) return true;
  const raw = safeParseJson<any>(c?.types, []);
  const types = Array.isArray(raw) ? raw : String(c?.types || "").split(/[;,|]/);
  return types.some((t: any) =>
    canonicalElement(typeof t === "string" ? t : t?.type || t?.name) === target
  );
}

function isBasicEnergyCard(c: any): boolean {
  if (!isEnergyCard(c)) return false;
  return /^(basic\s+)?(fire|water|grass|lightning|psychic|fighting|darkness|metal|fairy)\s+energy$/i
    .test(String(c?.name_en || "").trim());
}

function isRuleBoxCard(c: any): boolean {
  const nameEn = String(c.name_en || "").trim().toLowerCase();
  const subUa = String(c.card_subtype_ua || "").trim().toLowerCase();
  const subEn = String(c.card_subtype_en || "").trim().toLowerCase();
  const stage = String(c.stage || "").trim().toLowerCase();
  const rules = String(c.rules_summary || "").toLowerCase();

  if (
    nameEn.endsWith(" ex") ||
    nameEn.endsWith("-ex") ||
    nameEn.endsWith("-gx") ||
    nameEn.endsWith(" gx") ||
    nameEn.endsWith(" v") ||
    nameEn.endsWith(" vmax") ||
    nameEn.endsWith(" vstar") ||
    nameEn.includes("tag team") ||
    nameEn.startsWith("radiant ") ||
    nameEn.includes("prism star") ||
    nameEn.includes("◇") ||
    nameEn.includes("v-union") ||
    nameEn.includes("lv.x") ||
    nameEn.includes(" break")
  ) {
    return true;
  }

  if (["ex", "gx", "v", "vmax", "vstar", "mega", "tag team"].includes(subUa)) {
    return true;
  }

  if (
    subEn.includes("ace spec") ||
    subEn.includes("prism star") ||
    subEn.includes("vmax") ||
    subEn.includes("vstar") ||
    subEn.includes("gx") ||
    subEn.includes("mega")
  ) {
    return true;
  }

  if (
    stage.includes("vmax") ||
    stage.includes("vstar") ||
    stage.includes("mega") ||
    stage.includes("lv.x") ||
    stage.includes("break") ||
    stage.includes("v-union") ||
    stage.includes("legend")
  ) {
    return true;
  }

  if (
    rules.includes("ace spec") ||
    rules.includes("prism star") ||
    rules.includes("radiant")
  ) {
    return true;
  }

  return false;
}

function isMultiPrizeCard(c: any): boolean {
  if (!isPokemonCard(c)) return false;
  const nameEn = String(c.name_en || "").trim().toLowerCase();
  const subUa = String(c.card_subtype_ua || "").trim().toLowerCase();
  const stage = String(c.stage || "").trim().toLowerCase();
  return (
    nameEn.endsWith(" ex") ||
    nameEn.endsWith("-ex") ||
    nameEn.endsWith("-gx") ||
    nameEn.endsWith(" gx") ||
    nameEn.endsWith(" v") ||
    nameEn.endsWith(" vmax") ||
    nameEn.endsWith(" vstar") ||
    nameEn.includes("tag team") ||
    ["ex", "gx", "v", "vmax", "vstar", "mega", "tag team"].includes(subUa) ||
    stage.includes("vmax") ||
    stage.includes("vstar") ||
    stage.includes("v-union") ||
    stage.includes("legend")
  );
}

function isOnePerDeckFlags(c: any): { isRadiant: boolean; isAceSpec: boolean; isPrism: boolean; isGoldStar: boolean } {
  const nameEn = String(c.name_en || "").trim().toLowerCase();
  const subEn = String(c.card_subtype_en || "").trim().toLowerCase();
  const subUa = String(c.card_subtype_ua || "").trim().toLowerCase();
  const rules = String(c.rules_summary || "").toLowerCase();

  const isRadiant = nameEn.startsWith("radiant ") || rules.includes("radiant");
  const isAceSpec = subEn.includes("ace spec") || subUa.includes("ace spec") || rules.includes("ace spec");
  const isPrism = subEn.includes("prism star") || nameEn.includes("◇") || nameEn.includes("prism star") || rules.includes("prism star");
  const isGoldStar = nameEn.includes("☆") || nameEn.includes("★") || nameEn.startsWith("shining ");
  return { isRadiant, isAceSpec, isPrism, isGoldStar };
}

function isSupporterTrainer(c: any): boolean {
  if (!isTrainerCard(c)) return false;
  const sub = `${c.card_subtype_en || ""} ${c.card_subtype_ua || ""}`.toLowerCase();
  const rules = String(c.rules_summary || "").toLowerCase();
  return (
    sub.includes("supporter") ||
    sub.includes("підтримк") ||
    rules.includes("supporter") ||
    rules.includes("підтримк") ||
    rules.includes("лише 1 карт") ||
    rules.includes("лише одну карт")
  );
}

function isStadiumTrainer(c: any): boolean {
  if (!isTrainerCard(c)) return false;
  const sub = `${c.card_subtype_en || ""} ${c.card_subtype_ua || ""}`.toLowerCase();
  const rules = String(c.rules_summary || "").toLowerCase();
  return (
    sub.includes("stadium") ||
    sub.includes("стадіон") ||
    rules.includes("stadium") ||
    rules.includes("стадіон")
  );
}

function isToolOrItemTrainer(c: any): boolean {
  if (!isTrainerCard(c)) return false;
  if (isSupporterTrainer(c) || isStadiumTrainer(c)) return false;
  return true;
}

function matchesGameRule(c: any, rule: string): boolean {
  const rules = String(c.rules_summary || "").toLowerCase();
  switch (rule) {
    case "Формат GLC (без Rule Box)":
      return !isRuleBoxCard(c);
    case "Звичайні (1 приз, без Rule Box)":
      return isPokemonCard(c) && !isRuleBoxCard(c);
    case "Мульти-призові (2–3 карти призу: ex/V/GX)":
      return isMultiPrizeCard(c);
    case "Ліміт 1 на колоду (ACE SPEC / Radiant / Prism)": {
      const f = isOnePerDeckFlags(c);
      return f.isRadiant || f.isAceSpec || f.isPrism;
    }
    case "Покемони зі Здібністю (Ability)":
      return (
        isPokemonCard(c) &&
        (rules.includes("здатність:") ||
          rules.includes("здібність:") ||
          rules.includes("ability:") ||
          rules.includes("poké-power") ||
          rules.includes("poké-body"))
      );
    case "Безкоштовний відступ (Retreat = 0)": {
      if (!isPokemonCard(c)) return false;
      const r = String(c.retreat_cost ?? "").trim();
      return r !== "" && Number(r) === 0;
    }
    case "Тренери: Підтримка (Supporter, 1 за хід)":
      return isSupporterTrainer(c);
    case "Тренери: Предмети та Інструменти (без ліміту)":
      return isToolOrItemTrainer(c);
    case "Тренери: Стадіони (Stadium)":
      return isStadiumTrainer(c);
    default:
      return true;
  }
}

function matchesFilter(c: any, filter: any, favs: Set<string>): boolean {
  if (!filter) return true;
  if (filter.only_favorites && !favs.has(c.id)) return false;

  const ym = String(c.release_date || "").replace(/\//g, "-").slice(0, 7);
  if (filter.date_from && (!ym || ym < filter.date_from)) return false;
  if (filter.date_to && (!ym || ym > filter.date_to)) return false;

  if (filter.sets?.length) {
    const s = c.set_name_ua || c.set_name_en || "";
    if (!filter.sets.includes(s)) return false;
  }
  if (filter.origins?.length) {
    const o = c.origin_event_ua || c.origin_event_en || "";
    if (!filter.origins.includes(o)) return false;
  }
  if (filter.eras?.length && !filter.eras.includes(c.season_era || "")) return false;
  if (filter.subtypes?.length) {
    const st = c.card_subtype_ua || c.card_subtype_en || "";
    if (!filter.subtypes.includes(st)) return false;
  }
  if (filter.elements?.length && !filter.elements.includes(c.primary_element || "")) return false;
  if (filter.rarities?.length && !filter.rarities.includes(c.rarity_name || "")) return false;
  if (filter.foils?.length && !filter.foils.includes(c.holo_foil_effect || "")) return false;
  if (filter.artists?.length && !filter.artists.includes(c.artist || "")) return false;
  if (filter.stages?.length && !filter.stages.includes(c.stage || "")) return false;
  if (filter.reg_marks?.length && !filter.reg_marks.includes(c.regulation_mark || "")) return false;

  if (filter.dex_number) {
    const cleanDex = String(filter.dex_number).trim().replace(/^#/, "");
    if (cleanDex && /^\d+$/.test(cleanDex)) {
      const targetNum = Number(cleanDex);
      const dexArr = safeParseJson<number[]>(c.pokedex_numbers_json, []);
      if (!Array.isArray(dexArr) || !dexArr.includes(targetNum)) return false;
    }
  }

  if (filter.variants?.length) {
    const vars = safeParseJson<Record<string, any>>(c.variants_json, {});
    const map: Record<string, string> = {
      "Normal (Звичайна)": "normal",
      "Holo (Голографічна)": "holo",
      "Reverse Holo (Реверс)": "reverse",
      "1st Edition (1-ше видання)": "firstEdition",
      "W Promo (Промо W)": "wPromo",
    };
    const ok = filter.variants.some((v: string) => {
      const key = map[v];
      return Boolean(key && vars[key] === true);
    });
    if (!ok) return false;
  }

  if (filter.legalities?.length) {
    const map: Record<string, "standard" | "expanded" | "unlimited"> = {
      "Standard (Стандарт)": "standard",
      "Expanded (Розширений)": "expanded",
      "Unlimited (Без обмежень)": "unlimited",
    };
    const ok = filter.legalities.some((l: string) => {
      const key = map[l];
      return Boolean(key && isLegalityAllowed(c, key));
    });
    if (!ok) return false;
  }

  if (filter.game_rules?.length) {
    const ok = filter.game_rules.some((rule: string) => matchesGameRule(c, rule));
    if (!ok) return false;
  }

  return true;
}

function sortCards(list: any[], sortBy?: string | null): any[] {
  if (!sortBy) return list;
  const copy = [...list];
  switch (sortBy) {
    case "rarity_asc":
      return copy.sort((a, b) => Number(a.rarity_rate_pct ?? 100) - Number(b.rarity_rate_pct ?? 100));
    case "rarity_desc":
      return copy.sort((a, b) => Number(b.rarity_rate_pct ?? 0) - Number(a.rarity_rate_pct ?? 0));
    case "price_asc":
      return copy.sort((a, b) => Number(a.price_estimate_2026_uah ?? 0) - Number(b.price_estimate_2026_uah ?? 0));
    case "price_desc":
      return copy.sort((a, b) => Number(b.price_estimate_2026_uah ?? 0) - Number(a.price_estimate_2026_uah ?? 0));
    case "num_asc":
      return copy.sort((a, b) => (parseInt(a.card_number, 10) || 0) - (parseInt(b.card_number, 10) || 0));
    case "num_desc":
      return copy.sort((a, b) => (parseInt(b.card_number, 10) || 0) - (parseInt(a.card_number, 10) || 0));
    default:
      return copy;
  }
}

function shuffleInPlace<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function orderCandidates(pool: any[], favs: Set<string>, preferFavorites: boolean): any[] {
  if (!preferFavorites || favs.size === 0) {
    return shuffleInPlace([...pool]);
  }
  const favItems: any[] = [];
  const otherItems: any[] = [];
  for (const c of pool) {
    if (favs.has(c.id)) favItems.push(c);
    else otherItems.push(c);
  }
  shuffleInPlace(favItems);
  shuffleInPlace(otherItems);
  return [...favItems, ...otherItems];
}

function getCardYear(c: any): number {
  const rd = String(c.release_date || "").slice(0, 4);
  const parsed = parseInt(rd, 10);
  if (parsed > 1990) return parsed;
  const ry = Number(c.release_year || 0);
  return ry > 1990 ? ry : 2000;
}

function formatSetInfo(c: any): string {
  const setName = c.set_name_ua || c.set_name_en || c.set_id || "";
  const num = c.card_number ? `#${c.card_number}` : "";
  return [setName, num].filter(Boolean).join(" ").trim() || c.id;
}

export interface DeckGenRequest {
  mode_id?: string;
  element?: string;
  elements?: string[];
  year_from?: number | null;
  year_to?: number | null;
  archetype?: string;
  prefer_favorites?: boolean;
}

export interface DeckEntry {
  card_id: string;
  count: number;
  name_uk: string;
  name_en: string;
  category: "pokemon" | "trainer" | "energy";
  subtype: string;
  element: string;
  set_info: string;
}

export interface GeneratedDeckResult {
  mode_id: string;
  total_cards: number;
  pokemon_count: number;
  trainer_count: number;
  energy_count: number;
  chosen_element: string;
  entries: DeckEntry[];
}

export function buildWebDeck(
  cards: any[],
  req: DeckGenRequest,
  favs: Set<string>
): GeneratedDeckResult {
  const mode = String(req.mode_id || "standard").toLowerCase();
  const targetTotal = mode === "prerelease" ? 40 : 60;
  const isGlc = mode === "glc";
  const maxCopiesDefault = isGlc ? 1 : mode === "prerelease" ? 6 : 4;
  const archetype = String(req.archetype || "balanced").toLowerCase();
  const preferFavorites = Boolean(req.prefer_favorites);

  let targetPoke = 15;
  let targetTrainer = 31;
  if (mode === "prerelease") {
    targetPoke = 14;
    targetTrainer = 12;
  } else if (archetype === "aggro") {
    targetPoke = 18;
    targetTrainer = 28;
  } else if (archetype === "evolution") {
    targetPoke = 18;
    targetTrainer = 30;
  }

  const availableElements = Array.from(new Set(
    cards.filter(isPokemonCard)
      .map((c) => String(c.primary_element || "").trim())
      .filter(Boolean)
  ));
  const requestedElements = Array.isArray(req.elements) ? req.elements.filter(Boolean) : [];
  let chosenElem = String(req.element || "").trim();
  if (!chosenElem || chosenElem.toLowerCase() === "auto") {
    const pool = requestedElements.length ? requestedElements : availableElements;
    if (!pool.length) throw new Error("У каталозі немає типів Pokémon для генерації колоди");
    chosenElem = pool[Math.floor(Math.random() * pool.length)];
  }
  if (!availableElements.some((e) => canonicalElement(e) === canonicalElement(chosenElem))) {
    throw new Error("Обраний тип Pokémon відсутній у каталозі");
  }

  const forbidRuleBox = isGlc || archetype === "no_rulebox" || mode === "prerelease";
  const yearFrom = req.year_from && req.year_from > 1990 ? Number(req.year_from) : null;
  const yearTo = req.year_to && req.year_to > 1990 ? Number(req.year_to) : null;
  if (yearFrom && yearTo && yearFrom > yearTo) {
    throw new Error("Початковий рік не може бути більшим за кінцевий");
  }

  if (!["standard", "expanded", "glc", "unlimited", "prerelease"].includes(mode)) {
    throw new Error("Невідомий формат колоди: " + mode);
  }
  const matchesFormat = (c: any): boolean => {
    if (mode === "standard") return isFormatLegal(c, "standard", cards);
    if (mode === "expanded") return isFormatLegal(c, "expanded", cards);
    if (mode === "glc") return isFormatLegal(c, "glc", cards);
    if (mode === "prerelease") return isLegalityAllowed(c, "standard") && !isRuleBoxCard(c);
    return true;
  };

  const matchesYear = (c: any): boolean => {
    const y = getCardYear(c);
    if (yearFrom && y < yearFrom) return false;
    if (yearTo && y > yearTo) return false;
    return true;
  };

  const formatPool = cards.filter(matchesFormat);
  const commonPool = formatPool.filter(matchesYear);

  const entries: DeckEntry[] = [];
  const nameCounts = new Map<string, number>();
  const groupCounts = new Map<string, number>();
  let aceSpecUsed = false;
  let radiantUsed = false;
  const prismUsed = new Set<string>();

  const addCardsFromPool = (
    pool: any[],
    needed: number,
    category: "pokemon" | "trainer" | "energy",
    preferredCopies: number
  ): number => {
    if (needed <= 0 || pool.length === 0) return 0;
    let added = 0;
    const ordered = orderCandidates(pool, favs, preferFavorites);

    for (const c of ordered) {
      if (added >= needed) break;
      const normName = String(c.name_en || c.name_uk || "").trim().toLowerCase();
      if (!normName) continue;

      const flags = isOnePerDeckFlags(c);
      if (flags.isRadiant && radiantUsed) continue;
      if (flags.isAceSpec && aceSpecUsed) continue;
      if (flags.isPrism && prismUsed.has(normName)) continue;

      const group = deckCopyGroup(normName);
      const groupCount = groupCounts.get(group) || 0;
      const curCnt = nameCounts.get(normName) || 0;
      const isSingleLimit = flags.isRadiant || flags.isAceSpec || flags.isPrism;
      const maxForCard = isSingleLimit ? 1 : maxCopiesDefault;
      const maxForGroup = isGlc ? 1 : maxCopiesDefault;
      if (curCnt >= maxForCard || groupCount >= maxForGroup) continue;

      const remSlot = Math.min(maxForCard - curCnt, maxForGroup - groupCount);
      const remNeed = needed - added;
      const take = Math.max(1, Math.min(preferredCopies, remSlot, remNeed));

      if (flags.isRadiant) radiantUsed = true;
      if (flags.isAceSpec) aceSpecUsed = true;
      if (flags.isPrism) prismUsed.add(normName);

      nameCounts.set(normName, curCnt + take);
      groupCounts.set(group, groupCount + take);

      const existing = entries.find((e) => e.card_id === c.id);
      if (existing) {
        existing.count += take;
      } else {
        const fallbackSubtype =
          category === "trainer"
            ? isSupporterTrainer(c)
              ? "Підтримка (Supporter)"
              : isStadiumTrainer(c)
                ? "Стадіон (Stadium)"
                : "Предмет / Інструмент"
            : String(c.stage || c.card_subtype_ua || c.card_subtype_en || "Базова");
        entries.push({
          card_id: c.id,
          count: take,
          name_uk: c.name_uk || c.name_ua || c.name_en || c.id,
          name_en: c.name_en || c.id,
          category,
          subtype: fallbackSubtype,
          element: c.primary_element || chosenElem,
          set_info: formatSetInfo(c),
        });
      }
      added += take;
    }

    return added;
  };

  // 1. ДОБИРАЄМО ПОКЕМОНІВ
  const isBasicStage = (c: any) =>
    c.stage === "Базова стадія" || (!c.stage && !c.evolves_from);
  const evoStages = new Set([
    "Стадія 1",
    "Стадія 2",
    "VMAX",
    "VSTAR",
    "Мега-еволюція (MEGA)",
  ]);

  const basicTarget =
    archetype === "aggro"
      ? Math.floor((targetPoke * 2) / 3)
      : Math.floor(targetPoke / 2);
  const copiesPoke = isGlc ? 1 : 2;

  const elemPokemon = commonPool.filter(
    (c) => isPokemonCard(c) && cardHasElement(c, chosenElem)
  );
  const basicPool = elemPokemon.filter(isBasicStage);
  const evoPool = elemPokemon.filter((c) => evoStages.has(c.stage));

  let pokeAdded = addCardsFromPool(basicPool, basicTarget, "pokemon", copiesPoke);
  if (pokeAdded < targetPoke) {
    pokeAdded += addCardsFromPool(evoPool, targetPoke - pokeAdded, "pokemon", copiesPoke);
  }
  if (pokeAdded < targetPoke) {
    pokeAdded += addCardsFromPool(elemPokemon, targetPoke - pokeAdded, "pokemon", copiesPoke);
  }
  // Усі Pokémon мають залишатися в межах вибраного формату, типу та року.
  // Не підміняємо фільтри прихованим fallback на ширший пул.

  // 2. ДОБИРАЄМО КАРТИ ТРЕНЕРІВ (Supporter, Item, Tool, Stadium)
  const copiesTrainer = isGlc ? 1 : 2;
  const supNeed = Math.floor(targetTrainer / 3);
  const itemNeed = targetTrainer - supNeed;

  const commonTrainers = commonPool.filter(isTrainerCard);
  let trAdded = addCardsFromPool(
    commonTrainers.filter(isSupporterTrainer),
    supNeed,
    "trainer",
    copiesTrainer
  );
  trAdded += addCardsFromPool(
    commonTrainers.filter((c) => !isSupporterTrainer(c)),
    itemNeed,
    "trainer",
    copiesTrainer
  );
  if (trAdded < targetTrainer) {
    trAdded += addCardsFromPool(
      commonTrainers,
      targetTrainer - trAdded,
      "trainer",
      copiesTrainer
    );
  }
  // Фільтри року та формату суворі: генератор не додає картки з іншого пулу.

  // 3. ДОБИРАЄМО БАЗОВУ ЕНЕРГІЮ (рівно до 60 або 40 карток — базові Енергії без ліміту 4 копій)
  const energyNeed = Math.max(0, targetTotal - (pokeAdded + trAdded));
  const elemToEn: Record<string, string> = {
    "Вогонь": "fire",
    "Вода": "water",
    "Трава": "grass",
    "Електрика": "lightning",
    "Психіка": "psychic",
    "Бій": "fighting",
    "Темрява": "darkness",
    "Метал": "metal",
    "Фея": "fairy",
  };
, "i")
    : /$a/;
  const anyBasicRegex = /^(basic\s+)?(fire|water|grass|lightning|psychic|fighting|darkness|metal|fairy)\s+energy$/i;

  const pickBasicEnergy = (pool: any[], regex: RegExp): any | null => {
    const matches = pool.filter(
      (c) => isBasicEnergyCard(c) && regex.test(String(c.name_en || "").trim())
    );
    if (matches.length === 0) return null;
    const prefBasic = matches.filter((c) =>
      String(c.name_en || "").trim().toLowerCase().startsWith("basic ")
    );
    const src = prefBasic.length > 0 ? prefBasic : matches;
    return src[Math.floor(Math.random() * src.length)];
  };

  let enAdded = 0;
  if (energyNeed > 0) {
    const primaryEnergy =
      pickBasicEnergy(commonPool, exactBasicRegex) ||
      pickBasicEnergy(commonPool, anyBasicRegex);

    if (primaryEnergy) {
      entries.push({
        card_id: primaryEnergy.id,
        count: energyNeed,
        name_uk: primaryEnergy.name_uk || primaryEnergy.name_ua || primaryEnergy.name_en || "Базова Енергія",
        name_en: primaryEnergy.name_en || "Basic Energy",
        category: "energy",
        subtype: "Базова Енергія",
        element: chosenElem,
        set_info: formatSetInfo(primaryEnergy),
      });
      enAdded = energyNeed;
    }
  }

  const totalCards = pokeAdded + trAdded + enAdded;
  if (totalCards !== targetTotal) {
    throw new Error(
      \`Не вдалося зібрати повну колоду: \${totalCards}/\${targetTotal}. Послабте фільтри року або змініть тип/архетип.\`
    );
  }

  return {
    mode_id: mode,
    total_cards: totalCards,
    pokemon_count: pokeAdded,
    trainer_count: trAdded,
    energy_count: enAdded,
    chosen_element: chosenElem,
    entries,
  };
}

export async function invoke<T = any>(cmd: string, args: Record<string, any> = {}): Promise<T> {
  if (isTauriEnv) {
    try {
      return await tauriInvoke<T>(cmd, args);
    } catch (err: any) {
      const msg = String(err?.message || err || "");
      if (!msg.includes("LOCAL_DB_NOT_INSTALLED")) {
        throw err;
      }
      // У Tauri Mobile в онлайн-режимі (поки локальна SQLite не завантажена) працюємо через стиснутий веб-каталог
    }
  }

  const cards = await loadWebCards();
  const favs = getFavoritesSet();

  switch (cmd) {
    case "get_random_card": {
      const exclude = new Set<string>(args.excludeIds || args.exclude_ids || []);
      const pool = cards.filter((c) => !exclude.has(c.id));
      const src = pool.length > 0 ? pool : cards;
      const picked = src[Math.floor(Math.random() * src.length)];
      return toPokemonCard(picked, favs) as T;
    }

    case "get_filtered_card": {
      const filter = args.filter || {};
      const exclude = new Set<string>(args.excludeIds || args.exclude_ids || []);
      let list = cards.filter((c) => matchesFilter(c, filter, favs, cards));
      if (list.length === 0) throw new Error("За заданими фільтрами карток не знайдено");

      if (filter.sort_by) {
        list = sortCards(list, filter.sort_by);
        const seq = Number(args.seqIndex ?? args.seq_index ?? 0);
        return toPokemonCard(list[seq % list.length], favs) as T;
      } else {
        const pool = list.filter((c) => !exclude.has(c.id));
        const src = pool.length > 0 ? pool : list;
        return toPokemonCard(src[Math.floor(Math.random() * src.length)], favs) as T;
      }
    }

    case "get_card_by_id": {
      const id = args.cardId || args.card_id || args.id;
      const found = cards.find((c) => c.id === id) || cards[0];
      return toPokemonCard(found, favs) as T;
    }

    case "toggle_favorite": {
      const id = args.cardId || args.card_id || args.id;
      let nextVal = 0;
      if (favs.has(id)) {
        favs.delete(id);
        nextVal = 0;
      } else {
        favs.add(id);
        nextVal = 1;
      }
      saveFavoritesSet(favs);
      return nextVal as unknown as T;
    }

    case "search_cards": {
      const q = String(args.query || "").trim().toLowerCase();
      const filter = args.filter || null;
      if (!q && !filter) return [] as unknown as T;

      let matched = cards.filter((c) => {
        if (filter && !matchesFilter(c, filter, favs)) return false;
        if (!q) return true;
        const ua = String(c.name_uk || c.name_ua || "").toLowerCase();
        const en = String(c.name_en || "").toLowerCase();
        const id = String(c.id || "").toLowerCase();
        const num = String(c.card_number || "").toLowerCase();
        return ua.includes(q) || en.includes(q) || id.includes(q) || num.includes(q);
      });

      if (filter?.sort_by) {
        matched = sortCards(matched, filter.sort_by);
      }

      const hits = matched.slice(0, 60).map((c) => {
        const star = favs.has(c.id) ? "⭐ " : "";
        const ua = c.name_uk || c.name_ua || c.name_en || c.id;
        const en = c.name_en && c.name_en !== ua ? ` (${c.name_en})` : "";
        const num = c.card_number && c.card_number !== "None" ? ` #${c.card_number}` : "";
        return {
          id: c.id,
          label: `${star}${ua}${en}${num} [${c.id}]`,
        };
      });
      return hits as unknown as T;
    }

    case "get_filter_options": {
      const uniq = (arr: any[]) =>
        Array.from(
          new Set(
            arr
              .map((v) => String(v || "").trim())
              .filter((v) => v && v !== "None" && v !== "null")
          )
        ).sort((a, b) => a.localeCompare(b, "uk"));

      const yms = cards
        .map((c) => String(c.release_date || "").replace(/\//g, "-").slice(0, 7))
        .filter((s) => /^\d{4}-\d{2}$/.test(s))
        .sort();

      return {
        sets: uniq(cards.map((c) => c.set_name_ua || c.set_name_en)),
        origins: uniq(cards.map((c) => c.origin_event_ua || c.origin_event_en)),
        eras: uniq(cards.map((c) => c.season_era)),
        subtypes: uniq(cards.map((c) => c.card_subtype_ua || c.card_subtype_en)),
        elements: uniq(cards.map((c) => c.primary_element)),
        rarities: uniq(cards.map((c) => c.rarity_name)),
        foils: uniq(cards.map((c) => c.holo_foil_effect)),
        artists: uniq(cards.map((c) => c.artist)),
        stages: uniq(cards.map((c) => c.stage)),
        variants: [
          "Normal (Звичайна)",
          "Holo (Голографічна)",
          "Reverse Holo (Реверс)",
          "1st Edition (1-ше видання)",
          "W Promo (Промо W)",
        ],
        legalities: [
          "Standard (Стандарт)",
          "Expanded (Розширений)",
          "Unlimited (Без обмежень)",
        ],
        game_rules: [
          "Формат GLC (без Rule Box)",
          "Звичайні (1 приз, без Rule Box)",
          "Мульти-призові (2–3 карти призу: ex/V/GX)",
          "Ліміт 1 на колоду (ACE SPEC / Radiant / Prism)",
          "Покемони зі Здібністю (Ability)",
          "Безкоштовний відступ (Retreat = 0)",
          "Тренери: Підтримка (Supporter, 1 за хід)",
          "Тренери: Предмети та Інструменти (без ліміту)",
          "Тренери: Стадіони (Stadium)",
        ],
        reg_marks: uniq(cards.map((c) => c.regulation_mark)),
        min_ym: yms[0] || "1999-01",
        max_ym: yms[yms.length - 1] || "2026-12",
        favorites_count: favs.size,
      } as unknown as T;
    }

    case "get_evolution_chain": {
      const id = args.cardId || args.card_id || args.id;
      const cur = cards.find((c) => c.id === id);
      if (!cur || !cur.name_en) return [] as unknown as T;

      const formatEvo = (card: any) => {
        const uk = card.name_uk || card.name_ua || card.name_en;
        const en = card.name_en || "";
        return en && uk.toLowerCase() !== en.toLowerCase() ? `${uk} (${en})` : uk;
      };

      const names: string[] = [];
      let prevName = cur.evolves_from;
      const visited = new Set<string>([String(cur.name_en).toLowerCase()]);

      let backSteps = 0;
      while (prevName && backSteps < 4) {
        const key = String(prevName).trim().toLowerCase();
        if (!key || visited.has(key)) break;
        visited.add(key);
        const prevCard = cards.find(
          (c) => String(c.name_en || "").toLowerCase() === key
        );
        names.unshift(prevCard ? formatEvo(prevCard) : String(prevName).trim());
        prevName = prevCard?.evolves_from || null;
        backSteps += 1;
      }

      names.push(formatEvo(cur));

      let nextTarget = String(cur.name_en).toLowerCase();
      let fwdSteps = 0;
      while (fwdSteps < 4) {
        const nextCard = cards.find(
          (c) =>
            isPokemonCard(c) &&
            String(c.evolves_from || "").trim().toLowerCase() === nextTarget &&
            !visited.has(String(c.name_en || "").toLowerCase())
        );
        if (!nextCard) break;
        const key = String(nextCard.name_en).toLowerCase();
        visited.add(key);
        names.push(formatEvo(nextCard));
        nextTarget = key;
        fwdSteps += 1;
      }

      return (names.length > 1 ? names : []) as unknown as T;
    }

    case "generate_deck": {
      const req: DeckGenRequest = args.req || args || {};
      return buildWebDeck(cards, req, favs) as unknown as T;
    }

    case "open_external_url": {
      if (args.url) window.open(args.url, "_blank", "noopener,noreferrer");
      return undefined as T;
    }

    case "get_offline_cache_stats": {
      let usedBytes = 0;
      try {
        if (navigator.storage?.estimate) {
          const est = await navigator.storage.estimate();
          usedBytes = est.usage || 0;
        }
      } catch {}
      return {
        cached_count: cards.length,
        total_cards: cards.length,
        total_count: cards.length,
        used_bytes: usedBytes,
        est_std_bytes: Math.round(cards.length * 190 * 1024),
        est_hd_bytes: Math.round(cards.length * 430 * 1024),
        is_downloading: false,
        status_msg: "Веб-версія: каталог у браузері (PWA-кеш), зображення підвантажуються автоматично",
        cache_path: "PWA CacheStorage (для повного офлайн-архіву на диск — десктопна версія)",
      } as unknown as T;
    }

    case "start_offline_download":
    case "stop_offline_download":
      return undefined as T;

    case "clear_offline_cache": {
      try {
        if ("caches" in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
      } catch {}
      return undefined as T;
    }

    case "get_cached_card_image":
      return null as unknown as T;

    default:
      return undefined as T;
  }
}

export function getCurrentWindow() {
  if (isTauriEnv) {
    return tauriGetCurrentWindow();
  }
  return {
    startResizeDragging: async () => {},
    startDragging: async () => {},
    setSize: async (_size?: any) => {
      setTimeout(() => (window as any).resetToCenter?.(), 0);
    },
    setAlwaysOnTop: async (_pinned?: boolean) => {},
    minimize: async () => {},
    isMaximized: async () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement || document.body.classList.contains("toolbar-is-hidden"));
    },
    maximize: async () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
      if (doc.fullscreenElement || doc.webkitFullscreenElement) return;
      if (typeof el.requestFullscreen === "function") {
        await Promise.resolve(el.requestFullscreen()).catch(() => {});
      } else if (typeof el.webkitRequestFullscreen === "function") {
        try {
          await Promise.resolve(el.webkitRequestFullscreen());
        } catch {}
      } else {
        // iPhone Safari не підтримує Fullscreen API для сторінки — акуратно ховаємо панель
        document.getElementById("green-bar-toggle")?.click();
      }
    },
    unmaximize: async () => {
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
        webkitExitFullscreen?: () => Promise<void> | void;
      };
      if (doc.fullscreenElement && typeof doc.exitFullscreen === "function") {
        await Promise.resolve(doc.exitFullscreen()).catch(() => {});
      } else if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === "function") {
        try {
          await Promise.resolve(doc.webkitExitFullscreen());
        } catch {}
      } else if (document.body.classList.contains("toolbar-is-hidden")) {
        document.getElementById("green-bar-toggle")?.click();
      }
    },
    toggleMaximize: async () => {
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
        webkitExitFullscreen?: () => Promise<void> | void;
      };
      const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
      if (doc.fullscreenElement && typeof doc.exitFullscreen === "function") {
        await Promise.resolve(doc.exitFullscreen()).catch(() => {});
      } else if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === "function") {
        try {
          await Promise.resolve(doc.webkitExitFullscreen());
        } catch {}
      } else if (typeof el.requestFullscreen === "function") {
        await Promise.resolve(el.requestFullscreen()).catch(() => {});
      } else if (typeof el.webkitRequestFullscreen === "function") {
        try {
          await Promise.resolve(el.webkitRequestFullscreen());
        } catch {}
      } else {
        document.getElementById("green-bar-toggle")?.click();
      }
    },
    close: async () => {
      window.close();
    },
  };
}


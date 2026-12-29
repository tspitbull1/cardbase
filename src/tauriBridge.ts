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
  return String(value || "").normalize("NFKC").replace(/[’‘]/g, "'")
    .replace(/é/g, "e").replace(/\s+/g, " ").trim().toLowerCase();
}

function deckCopyNameKey(name: unknown): string {
  const normalized = normalizedCardName(name);
  if (normalized.startsWith("professor's research")) return "professor's research";
  if (normalized.startsWith("professor sycamore")) return "professor sycamore";
  if (normalized.startsWith("professor juniper")) return "professor juniper";
  if (normalized.startsWith("boss's orders")) return "boss's orders";
  return normalized;
}

function deckCopyGroup(name: unknown): string {
  const normalized = normalizedCardName(name);
  if (normalized.startsWith("professor's research") || normalized.startsWith("professor sycamore") || normalized.startsWith("professor juniper")) return "errata:professor-research";
  if (normalized.startsWith("boss's orders") || normalized === "lysandre") return "errata:gust-effect";
  return "name:" + normalized;
}

function functionalCardSignature(c: any): string | null {
  const name = normalizedCardName(c?.name_en);
  const supertype = normalizedCardName(c?.supertype);
  if (!name || !supertype) return null;
  const rules = (String(c?.rules_fixed || "").trim() || String(c?.rules_summary || "").trim())
    .replace(/\s+/g, " ").toLowerCase();
  const fields = ["card_subtype_en", "attacks_json", "ancient_trait_json", "hp", "types",
    "retreat_cost", "weaknesses_str", "resistances_str"];
  const values = fields.map((field) => String(c?.[field] ?? "").replace(/\s+/g, " ").trim().toLowerCase());
  const hasComparableText = Boolean(rules) ||
    fields.some((field, i) => field !== "card_subtype_en" && Boolean(values[i])) ||
    supertype === "energy" || supertype === "енергія";
  if (!hasComparableText) return null;
  return JSON.stringify([name, supertype, rules, ...values]);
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
  const n = (value: string) => number.replace(/^0+/, "") === value;
  if (name === "chip-chip ice axe") return set.includes("unbroken bonds") && n("165");
  if (name === "dimension valley") return set.includes("phantom forces") && n("93");
  if (name === "double colorless energy") return true;
  if (name === "duskull") return set.includes("cosmic eclipse") && n("83");
  if (name === "forest of giant plants") return set.includes("ancient origins") && n("74");
  if (name === "hiker") return (set.includes("celestial storm") && n("133")) ||
    (set.includes("hidden fates") && number === "sv85");
  if (name === "kyogre") return set.includes("shining fates") && Number(number.split("/")[0]) === 21;
  if (name === "lysandre's trump card") return set.includes("phantom forces") && (n("99") || n("118"));
  if (name === "marshadow") return (set.includes("shining legends") && n("45")) || number === "sm85";
  if (name === "oranguru") return set.includes("ultra prism") && n("114");
  if (name === "pokemon research lab") return set.includes("unified minds") && n("205");
  if (name === "raikou") return set.includes("vivid voltage") && Number(number.split("/")[0]) === 50;
  if (name === "twin energy") return set.includes("rebel clash") && (n("174") || n("209"));
  return false;
}

function isTournamentIllegalCard(c: any): boolean {
  const rules = `${String(c?.rules_fixed || "")} ${String(c?.rules_summary || "")}`.toLowerCase();
  return /cannot be used in official tournaments|may not be used in official tournaments|not legal for official tournament play|не можна використовувати в офіційних турнірах/.test(rules);
}

function isGlcPoolPrint(c: any): boolean {
  return getCardYear(c) >= 2011 && !isGlcBannedCard(c) && !isRuleBoxCard(c) && !isTournamentIllegalCard(c);
}

type FormatLegalityIndex = { legal: Set<string>; banned: Set<string> };
const formatLegalityCache = new WeakMap<any[], Map<string, FormatLegalityIndex>>();

function hasLegalFormatPrint(card: any, format: "standard" | "expanded" | "glc"): boolean {
  if (isTournamentIllegalCard(card)) return false;
  if (format === "glc") return isGlcPoolPrint(card);
  if (format === "expanded" && isExpandedBannedCard(card)) return false;
  const legalities = safeParseJson<Record<string, any>>(card?.legalities_json, {});
  if (String(legalities?.[format] || "").toLowerCase() === "banned") return false;
  const mark = String(card?.regulation_mark || "").trim().toUpperCase();
  const marks = format === "standard" ? STANDARD_REGULATION_MARKS : EXPANDED_REGULATION_MARKS;
  if (mark && mark !== "NONE" && mark !== "NULL") return marks.has(mark);
  if (format === "expanded" && getCardYear(card) < 2011) return false;
  if (format === "standard" && getCardYear(card) < 2024) return false;
  return isLegalityAllowed(card, format);
}

function getFormatLegalityIndex(allCards: any[], format: "standard" | "expanded" | "glc"): FormatLegalityIndex {
  let byFormat = formatLegalityCache.get(allCards);
  if (!byFormat) {
    byFormat = new Map<string, FormatLegalityIndex>();
    formatLegalityCache.set(allCards, byFormat);
  }
  const cached = byFormat.get(format);
  if (cached) return cached;

  const legal = new Set<string>();
  const banned = new Set<string>();
  for (const card of allCards) {
    const signature = functionalCardSignature(card);
    if (!signature) continue;
    if (isTournamentIllegalCard(card)) {
      banned.add(signature);
    } else if (format === "glc") {
      if (isGlcBannedCard(card)) banned.add(signature);
      else if (isGlcPoolPrint(card)) legal.add(signature);
    } else if (format === "expanded") {
      if (isExpandedBannedCard(card)) banned.add(signature);
      else if (hasLegalFormatPrint(card, format)) legal.add(signature);
    } else if (hasLegalFormatPrint(card, format)) {
      legal.add(signature);
    }
  }
  const index = { legal, banned };
  byFormat.set(format, index);
  return index;
}

function isFormatLegal(c: any, format: "standard" | "expanded" | "glc", allCards: any[]): boolean {
  if (isTournamentIllegalCard(c)) return false;
  const signature = functionalCardSignature(c);
  const index = getFormatLegalityIndex(allCards, format);
  if (format === "glc") {
    if (isGlcBannedCard(c) || isRuleBoxCard(c)) return false;
    if (signature && index.banned.has(signature)) return false;
    return isGlcPoolPrint(c) || Boolean(signature && index.legal.has(signature));
  }
  if (format === "expanded" && isExpandedBannedCard(c)) return false;
  if (signature && index.banned.has(signature)) return false;
  return hasLegalFormatPrint(c, format) || Boolean(signature && index.legal.has(signature));
}

function canonicalElement(value: unknown): string {
  const v = normalizedCardName(value);
  const aliases: Record<string, string> = {
    fire: "вогонь", "вогонь": "вогонь", water: "вода", "вода": "вода",
    grass: "трава", "трава": "трава", lightning: "електрика", electric: "електрика", "електрика": "електрика",
    psychic: "психіка", "психіка": "психіка", fighting: "бій", "бій": "бій", "бойовий": "бій",
    darkness: "темрява", dark: "темрява", "темрява": "темрява", metal: "метал", steel: "метал", "метал": "метал",
    fairy: "фея", "фея": "фея", dragon: "дракон", "дракон": "дракон",
    colorless: "безбарвний", "безбарвний": "безбарвний",
  };
  return aliases[v] || v;
}

function cardHasElement(c: any, element: string): boolean {
  const target = canonicalElement(element);
  if (canonicalElement(c?.primary_element) === target) return true;
  const raw = safeParseJson<any>(c?.types, []);
  const types = Array.isArray(raw) ? raw : String(c?.types || "").split(/[;,|]/);
  return types.some((t: any) => canonicalElement(typeof t === "string" ? t : t?.type || t?.name) === target);
}

function isBasicEnergyCard(c: any): boolean {
  if (!isEnergyCard(c)) return false;
  return /^(basic\s+)?(fire|water|grass|lightning|psychic|fighting|darkness|metal|fairy)\s+energy$/i.test(String(c?.name_en || "").trim());
}

function isRuleBoxCard(c: any): boolean {
  const nameEn = String(c.name_en || "").trim().toLowerCase();
  const subUa = String(c.card_subtype_ua || "").trim().toLowerCase();
  const subEn = String(c.card_subtype_en || "").trim().toLowerCase();
  const stage = String(c.stage || "").trim().toLowerCase();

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
    stage.includes("break") ||
    stage.includes("v-union")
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
  const isRadiant = isPokemonCard(c) && nameEn.startsWith("radiant ");
  const isAceSpec = subEn.includes("ace spec") || subUa.includes("ace spec") || nameEn.includes("ace spec");
  const isPrism = subEn.includes("prism star") || nameEn.includes("◇") || nameEn.includes("prism star");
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
  if (filter.elements?.length && !filter.elements.some((element: string) => cardHasElement(c, element))) return false;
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
    const map: Record<string, "standard" | "expanded" | "glc" | "unlimited"> = {
      "Standard (Стандарт)": "standard",
      "Expanded (Розширений)": "expanded",
      "GLC": "glc",
      "Gym Leader Challenge": "glc",
      "GLC (Gym Leader Challenge)": "glc",
      "Unlimited (Без обмежень)": "unlimited",
    };
    const ok = filter.legalities.some((l: string) => {
      const key = map[l];
      if (key === "standard" || key === "expanded" || key === "glc") return isFormatLegal(c, key, allCards);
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

function isBasicStage(c: any): boolean {
  const stage = String(c?.stage || "").trim().toLowerCase();
  const parent = String(c?.evolves_from || "").trim();
  return stage === "базова стадія" || stage === "basic" || (!stage && !parent);
}

export function buildWebDeck(
  cards: any[],
  req: DeckGenRequest,
  favs: Set<string>
): GeneratedDeckResult {
  const mode = String(req.mode_id || "standard").toLowerCase();
  if (!["standard", "expanded", "glc", "unlimited", "prerelease"].includes(mode)) {
    throw new Error("Невідомий формат колоди: " + mode);
  }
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

  const forbidRuleBox = isGlc || archetype === "no_rulebox";
  const supNeed = Math.floor(targetTrainer / 3);
  const itemNeed = targetTrainer - supNeed;
  const yearFrom = req.year_from && req.year_from > 1990 ? Number(req.year_from) : null;
  const yearTo = req.year_to && req.year_to > 1990 ? Number(req.year_to) : null;
  if (yearFrom && yearTo && yearFrom > yearTo) throw new Error("Початковий рік не може бути більшим за кінцевий");

  const matchesFormat = (c: any): boolean => {
    let legal = true;
    if (mode === "standard") legal = isFormatLegal(c, "standard", cards);
    else if (mode === "expanded") legal = isFormatLegal(c, "expanded", cards);
    else if (mode === "glc") legal = isFormatLegal(c, "glc", cards);
    else if (mode === "prerelease") legal = isLegalityAllowed(c, "standard") && !isTournamentIllegalCard(c);
    if (!legal) return false;
    if (forbidRuleBox && !isGlc && isRuleBoxCard(c)) return false;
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
  const availableElementMap = new Map<string, string>();
  for (const card of commonPool.filter(isPokemonCard)) {
    const raw = safeParseJson<any>(card.types, []);
    const types = Array.isArray(raw) ? raw : [];
    const printed = types.map((value: any) =>
      typeof value === "string" ? value : value?.type || value?.name || value?.element
    ).filter(Boolean);
    for (const value of [card.primary_element, ...printed]) {
      const display = String(value || "").trim();
      if (!display) continue;
      const key = canonicalElement(display);
      if (!availableElementMap.has(key)) availableElementMap.set(key, display);
    }
  }
  const availableElements = Array.from(availableElementMap.values());
  const requestedElements = Array.isArray(req.elements) ? req.elements.filter(Boolean) : [];
  const requestedPool = requestedElements.length
    ? availableElements.filter((e) => requestedElements.some((r) => canonicalElement(r) === canonicalElement(e)))
    : availableElements;
  let chosenElem = String(req.element || "").trim();
  if (!chosenElem || chosenElem.toLowerCase() === "auto") {
    const pool = requestedPool.length ? requestedPool : availableElements;
    if (!pool.length) throw new Error("У вибраному форматі та діапазоні років немає Pokémon для генерації");
    chosenElem = pool[Math.floor(Math.random() * pool.length)];
  }
  if (!availableElements.some((e) => canonicalElement(e) === canonicalElement(chosenElem))) {
    throw new Error("Обраний тип Pokémon відсутній у легальному пулі формату/років");
  }

  const entries: DeckEntry[] = [];
  const nameCounts = new Map<string, number>();
  const groupCounts = new Map<string, number>();
  const groupNameChoices = new Map<string, string>();
  const requiredTrainerNames = new Set<string>();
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
    if (category === "trainer") {
      const isRequired = (candidate: any) => [candidate.name_en, candidate.name_uk, candidate.name_ua]
        .some((name) => requiredTrainerNames.has(normalizedCardName(name || "")));
      ordered.sort((a, b) => Number(isRequired(b)) - Number(isRequired(a)));
    }

    for (const c of ordered) {
      if (added >= needed) break;
      const normName = normalizedCardName(c.name_en || c.name_uk || c.name_ua || "");
      if (!normName) continue;

      let requiredParent: string | null = null;
      if (category === "pokemon") {
        const stage = String(c.stage || "").trim().toLowerCase();
        const parent = normalizedCardName(c.evolves_from || "");
        const isRestored = stage.includes("restored") || stage.includes("відновлен");
        const isEvolution = /stage 1|stage 2|стадія 1|стадія 2|vmax|vstar|mega|break/.test(stage) || isRestored;
        if (isEvolution && !parent) continue;
        if (parent && !selectedPokemonNames.has(parent)) {
          if (!isRestored || (!requiredTrainerNames.has(parent) && requiredTrainerNames.size >= itemNeed)) continue;
          const fossilExists = commonPool.some((candidate) =>
            isTrainerCard(candidate) && !isSupporterTrainer(candidate) && !isStadiumTrainer(candidate) &&
            [candidate.name_en, candidate.name_uk, candidate.name_ua].some((name) => normalizedCardName(name || "") === parent)
          );
          if (!fossilExists) continue;
          requiredParent = parent;
        }
      }

      const isVUnion = String(c.stage || "").toLowerCase().includes("v-union") || normName.includes("v-union");
      const isLegend = String(c.stage || "").toLowerCase().includes("legend") || normName.endsWith(" legend")
        || String(c.card_subtype_en || c.subtype || "").toLowerCase().includes("legend");
      if (category === "pokemon" && (isVUnion || isLegend)) continue; // Do not generate incomplete multi-card packages.

      const flags = isOnePerDeckFlags(c);
      if (flags.isRadiant && radiantUsed) continue;
      if (flags.isAceSpec && aceSpecUsed) continue;
      if (flags.isPrism && prismUsed.has(normName)) continue;

      const copyNameKey = deckCopyNameKey(normName);
      const group = deckCopyGroup(normName);
      const chosenGroupName = groupNameChoices.get(group);
      if (chosenGroupName && chosenGroupName !== copyNameKey) continue;
      const countKey = isVUnion ? "vunion-part:" + String(c.id) : copyNameKey;
      const groupCount = groupCounts.get(group) || 0;
      const curCnt = nameCounts.get(countKey) || 0;
      const isSingleLimit = flags.isRadiant || flags.isAceSpec || flags.isPrism;
      const maxForCard = isSingleLimit || isVUnion ? 1 : maxCopiesDefault;
      const maxForGroup = isGlc ? 1 : maxCopiesDefault;
      if (curCnt >= maxForCard || groupCount >= maxForGroup) continue;

      const remSlot = Math.min(maxForCard - curCnt, maxForGroup - groupCount);
      const take = Math.max(1, Math.min(preferredCopies, remSlot, needed - added));
      if (flags.isRadiant) radiantUsed = true;
      if (flags.isAceSpec) aceSpecUsed = true;
      if (flags.isPrism) prismUsed.add(normName);
      nameCounts.set(countKey, curCnt + take);
      groupCounts.set(group, groupCount + take);
      if (!groupNameChoices.has(group)) groupNameChoices.set(group, copyNameKey);

      if (category === "pokemon") {
        selectedPokemonNames.add(normName);
        const localName = normalizedCardName(c.name_uk || c.name_ua || "");
        if (localName) selectedPokemonNames.add(localName);
        if (requiredParent) requiredTrainerNames.add(requiredParent);
      }

      const existing = entries.find((e) => e.card_id === c.id);
      if (existing) existing.count += take;
      else {
        const fallbackSubtype = category === "trainer"
          ? isSupporterTrainer(c) ? "Підтримка (Supporter)"
            : isStadiumTrainer(c) ? "Стадіон (Stadium)" : "Предмет / Інструмент"
          : String(c.stage || c.card_subtype_ua || c.card_subtype_en || "Базова");
        entries.push({
          card_id: c.id,
          count: take,
          name_uk: c.name_uk || c.name_ua || c.name_en || c.id,
          name_en: c.name_en || "",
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

  const elemPokemon = commonPool.filter((c) => isPokemonCard(c) && cardHasElement(c, chosenElem));
  const basicPool = elemPokemon.filter(isBasicStage);
  const stage1Pool = elemPokemon.filter((c) => ["стадія 1", "stage 1"].includes(String(c.stage || "").toLowerCase()));
  const advancedPool = elemPokemon.filter((c) => ["стадія 2", "stage 2", "vmax", "vstar", "мега-еволюція (mega)", "mega evolution"].includes(String(c.stage || "").toLowerCase()));

  const basicTarget = archetype === "aggro" ? Math.floor(targetPoke * 2 / 3) : Math.floor(targetPoke / 2);
  const copiesPoke = isGlc ? 1 : 2;
  let pokeAdded = addCardsFromPool(basicPool, basicTarget, "pokemon", copiesPoke);
  if (pokeAdded < targetPoke) pokeAdded += addCardsFromPool(stage1Pool, targetPoke - pokeAdded, "pokemon", copiesPoke);
  if (pokeAdded < targetPoke) pokeAdded += addCardsFromPool(advancedPool, targetPoke - pokeAdded, "pokemon", copiesPoke);
  if (pokeAdded < targetPoke) pokeAdded += addCardsFromPool(elemPokemon, targetPoke - pokeAdded, "pokemon", copiesPoke);

  if (pokeAdded < targetPoke && !isGlc) {
    const colorlessPool = commonPool.filter((c) => isPokemonCard(c) && cardHasElement(c, "Безбарвний"));
    pokeAdded += addCardsFromPool(colorlessPool, targetPoke - pokeAdded, "pokemon", copiesPoke);
  }
  if (pokeAdded !== targetPoke) {
    throw new Error(`Недостатньо легальних Pokémon обраного типу: ${pokeAdded}/${targetPoke}. Змініть тип або послабте фільтри року.`);
  }

  const copiesTrainer = isGlc ? 1 : 2;
  const commonTrainers = commonPool.filter(isTrainerCard);
  let trAdded = addCardsFromPool(commonTrainers.filter(isSupporterTrainer), supNeed, "trainer", copiesTrainer);
  trAdded += addCardsFromPool(commonTrainers.filter((c) => !isSupporterTrainer(c)), itemNeed, "trainer", copiesTrainer);
  if (trAdded < targetTrainer) trAdded += addCardsFromPool(commonTrainers, targetTrainer - trAdded, "trainer", copiesTrainer);
  if (trAdded !== targetTrainer) {
    throw new Error(`Недостатньо легальних карт Тренерів: ${trAdded}/${targetTrainer}. Послабте фільтри року.`);
  }

  for (const requiredName of requiredTrainerNames) {
    if (!entries.some((entry) => entry.category === "trainer" && [entry.name_en, entry.name_uk].some((name) => normalizedCardName(name || "") === requiredName))) {
      throw new Error(`Для Restored Pokémon потрібна карта-предмет: ${requiredName}`);
    }
  }

  const energyNeed = targetTotal - (pokeAdded + trAdded);
  const elemToEn: Record<string, string> = {
    "вогонь": "fire", "вода": "water", "трава": "grass", "електрика": "lightning",
    "психіка": "psychic", "бій": "fighting", "темрява": "darkness", "метал": "metal", "фея": "fairy",
  };
  const elemEn = elemToEn[canonicalElement(chosenElem)];
  const exactBasicRegex = elemEn ? new RegExp(`^(basic\\s+)?${elemEn}\\s+energyimport { invoke as tauriInvoke } from "@tauri-apps/api/core";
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
  return String(value || "").normalize("NFKC").replace(/[’‘]/g, "'")
    .replace(/é/g, "e").replace(/\s+/g, " ").trim().toLowerCase();
}

function deckCopyNameKey(name: unknown): string {
  const normalized = normalizedCardName(name);
  if (normalized.startsWith("professor's research")) return "professor's research";
  if (normalized.startsWith("professor sycamore")) return "professor sycamore";
  if (normalized.startsWith("professor juniper")) return "professor juniper";
  if (normalized.startsWith("boss's orders")) return "boss's orders";
  return normalized;
}

function deckCopyGroup(name: unknown): string {
  const normalized = normalizedCardName(name);
  if (normalized.startsWith("professor's research") || normalized.startsWith("professor sycamore") || normalized.startsWith("professor juniper")) return "errata:professor-research";
  if (normalized.startsWith("boss's orders") || normalized === "lysandre") return "errata:gust-effect";
  return "name:" + normalized;
}

function functionalCardSignature(c: any): string | null {
  const name = normalizedCardName(c?.name_en);
  const supertype = normalizedCardName(c?.supertype);
  if (!name || !supertype) return null;
  const rules = (String(c?.rules_fixed || "").trim() || String(c?.rules_summary || "").trim())
    .replace(/\s+/g, " ").toLowerCase();
  const fields = ["card_subtype_en", "attacks_json", "ancient_trait_json", "hp", "types",
    "retreat_cost", "weaknesses_str", "resistances_str"];
  const values = fields.map((field) => String(c?.[field] ?? "").replace(/\s+/g, " ").trim().toLowerCase());
  const hasComparableText = Boolean(rules) ||
    fields.some((field, i) => field !== "card_subtype_en" && Boolean(values[i])) ||
    supertype === "energy" || supertype === "енергія";
  if (!hasComparableText) return null;
  return JSON.stringify([name, supertype, rules, ...values]);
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
  const n = (value: string) => number.replace(/^0+/, "") === value;
  if (name === "chip-chip ice axe") return set.includes("unbroken bonds") && n("165");
  if (name === "dimension valley") return set.includes("phantom forces") && n("93");
  if (name === "double colorless energy") return true;
  if (name === "duskull") return set.includes("cosmic eclipse") && n("83");
  if (name === "forest of giant plants") return set.includes("ancient origins") && n("74");
  if (name === "hiker") return (set.includes("celestial storm") && n("133")) ||
    (set.includes("hidden fates") && number === "sv85");
  if (name === "kyogre") return set.includes("shining fates") && Number(number.split("/")[0]) === 21;
  if (name === "lysandre's trump card") return set.includes("phantom forces") && (n("99") || n("118"));
  if (name === "marshadow") return (set.includes("shining legends") && n("45")) || number === "sm85";
  if (name === "oranguru") return set.includes("ultra prism") && n("114");
  if (name === "pokemon research lab") return set.includes("unified minds") && n("205");
  if (name === "raikou") return set.includes("vivid voltage") && Number(number.split("/")[0]) === 50;
  if (name === "twin energy") return set.includes("rebel clash") && (n("174") || n("209"));
  return false;
}

function isTournamentIllegalCard(c: any): boolean {
  const rules = `${String(c?.rules_fixed || "")} ${String(c?.rules_summary || "")}`.toLowerCase();
  return /cannot be used in official tournaments|may not be used in official tournaments|not legal for official tournament play|не можна використовувати в офіційних турнірах/.test(rules);
}

function isGlcPoolPrint(c: any): boolean {
  return getCardYear(c) >= 2011 && !isGlcBannedCard(c) && !isRuleBoxCard(c) && !isTournamentIllegalCard(c);
}

type FormatLegalityIndex = { legal: Set<string>; banned: Set<string> };
const formatLegalityCache = new WeakMap<any[], Map<string, FormatLegalityIndex>>();

function hasLegalFormatPrint(card: any, format: "standard" | "expanded" | "glc"): boolean {
  if (isTournamentIllegalCard(card)) return false;
  if (format === "glc") return isGlcPoolPrint(card);
  if (format === "expanded" && isExpandedBannedCard(card)) return false;
  const legalities = safeParseJson<Record<string, any>>(card?.legalities_json, {});
  if (String(legalities?.[format] || "").toLowerCase() === "banned") return false;
  const mark = String(card?.regulation_mark || "").trim().toUpperCase();
  const marks = format === "standard" ? STANDARD_REGULATION_MARKS : EXPANDED_REGULATION_MARKS;
  if (mark && mark !== "NONE" && mark !== "NULL") return marks.has(mark);
  if (format === "expanded" && getCardYear(card) < 2011) return false;
  if (format === "standard" && getCardYear(card) < 2024) return false;
  return isLegalityAllowed(card, format);
}

function getFormatLegalityIndex(allCards: any[], format: "standard" | "expanded" | "glc"): FormatLegalityIndex {
  let byFormat = formatLegalityCache.get(allCards);
  if (!byFormat) {
    byFormat = new Map<string, FormatLegalityIndex>();
    formatLegalityCache.set(allCards, byFormat);
  }
  const cached = byFormat.get(format);
  if (cached) return cached;

  const legal = new Set<string>();
  const banned = new Set<string>();
  for (const card of allCards) {
    const signature = functionalCardSignature(card);
    if (!signature) continue;
    if (isTournamentIllegalCard(card)) {
      banned.add(signature);
    } else if (format === "glc") {
      if (isGlcBannedCard(card)) banned.add(signature);
      else if (isGlcPoolPrint(card)) legal.add(signature);
    } else if (format === "expanded") {
      if (isExpandedBannedCard(card)) banned.add(signature);
      else if (hasLegalFormatPrint(card, format)) legal.add(signature);
    } else if (hasLegalFormatPrint(card, format)) {
      legal.add(signature);
    }
  }
  const index = { legal, banned };
  byFormat.set(format, index);
  return index;
}

function isFormatLegal(c: any, format: "standard" | "expanded" | "glc", allCards: any[]): boolean {
  if (isTournamentIllegalCard(c)) return false;
  const signature = functionalCardSignature(c);
  const index = getFormatLegalityIndex(allCards, format);
  if (format === "glc") {
    if (isGlcBannedCard(c) || isRuleBoxCard(c)) return false;
    if (signature && index.banned.has(signature)) return false;
    return isGlcPoolPrint(c) || Boolean(signature && index.legal.has(signature));
  }
  if (format === "expanded" && isExpandedBannedCard(c)) return false;
  if (signature && index.banned.has(signature)) return false;
  return hasLegalFormatPrint(c, format) || Boolean(signature && index.legal.has(signature));
}

function canonicalElement(value: unknown): string {
  const v = normalizedCardName(value);
  const aliases: Record<string, string> = {
    fire: "вогонь", "вогонь": "вогонь", water: "вода", "вода": "вода",
    grass: "трава", "трава": "трава", lightning: "електрика", electric: "електрика", "електрика": "електрика",
    psychic: "психіка", "психіка": "психіка", fighting: "бій", "бій": "бій", "бойовий": "бій",
    darkness: "темрява", dark: "темрява", "темрява": "темрява", metal: "метал", steel: "метал", "метал": "метал",
    fairy: "фея", "фея": "фея", dragon: "дракон", "дракон": "дракон",
    colorless: "безбарвний", "безбарвний": "безбарвний",
  };
  return aliases[v] || v;
}

function cardHasElement(c: any, element: string): boolean {
  const target = canonicalElement(element);
  if (canonicalElement(c?.primary_element) === target) return true;
  const raw = safeParseJson<any>(c?.types, []);
  const types = Array.isArray(raw) ? raw : String(c?.types || "").split(/[;,|]/);
  return types.some((t: any) => canonicalElement(typeof t === "string" ? t : t?.type || t?.name) === target);
}

function isBasicEnergyCard(c: any): boolean {
  if (!isEnergyCard(c)) return false;
  return /^(basic\s+)?(fire|water|grass|lightning|psychic|fighting|darkness|metal|fairy)\s+energy$/i.test(String(c?.name_en || "").trim());
}

function isRuleBoxCard(c: any): boolean {
  const nameEn = String(c.name_en || "").trim().toLowerCase();
  const subUa = String(c.card_subtype_ua || "").trim().toLowerCase();
  const subEn = String(c.card_subtype_en || "").trim().toLowerCase();
  const stage = String(c.stage || "").trim().toLowerCase();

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
    stage.includes("break") ||
    stage.includes("v-union")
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
  const isRadiant = isPokemonCard(c) && nameEn.startsWith("radiant ");
  const isAceSpec = subEn.includes("ace spec") || subUa.includes("ace spec") || nameEn.includes("ace spec");
  const isPrism = subEn.includes("prism star") || nameEn.includes("◇") || nameEn.includes("prism star");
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
  if (filter.elements?.length && !filter.elements.some((element: string) => cardHasElement(c, element))) return false;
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
    const map: Record<string, "standard" | "expanded" | "glc" | "unlimited"> = {
      "Standard (Стандарт)": "standard",
      "Expanded (Розширений)": "expanded",
      "GLC": "glc",
      "Gym Leader Challenge": "glc",
      "GLC (Gym Leader Challenge)": "glc",
      "Unlimited (Без обмежень)": "unlimited",
    };
    const ok = filter.legalities.some((l: string) => {
      const key = map[l];
      if (key === "standard" || key === "expanded" || key === "glc") return isFormatLegal(c, key, allCards);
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

function isBasicStage(c: any): boolean {
  const stage = String(c?.stage || "").trim().toLowerCase();
  const parent = String(c?.evolves_from || "").trim();
  return stage === "базова стадія" || stage === "basic" || (!stage && !parent);
}

export function buildWebDeck(
  cards: any[],
  req: DeckGenRequest,
  favs: Set<string>
): GeneratedDeckResult {
  const mode = String(req.mode_id || "standard").toLowerCase();
  if (!["standard", "expanded", "glc", "unlimited", "prerelease"].includes(mode)) {
    throw new Error("Невідомий формат колоди: " + mode);
  }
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

  const forbidRuleBox = isGlc || archetype === "no_rulebox";
  const supNeed = Math.floor(targetTrainer / 3);
  const itemNeed = targetTrainer - supNeed;
  const yearFrom = req.year_from && req.year_from > 1990 ? Number(req.year_from) : null;
  const yearTo = req.year_to && req.year_to > 1990 ? Number(req.year_to) : null;
  if (yearFrom && yearTo && yearFrom > yearTo) throw new Error("Початковий рік не може бути більшим за кінцевий");

  const matchesFormat = (c: any): boolean => {
    let legal = true;
    if (mode === "standard") legal = isFormatLegal(c, "standard", cards);
    else if (mode === "expanded") legal = isFormatLegal(c, "expanded", cards);
    else if (mode === "glc") legal = isFormatLegal(c, "glc", cards);
    else if (mode === "prerelease") legal = isLegalityAllowed(c, "standard") && !isTournamentIllegalCard(c);
    if (!legal) return false;
    if (forbidRuleBox && !isGlc && isRuleBoxCard(c)) return false;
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
  const availableElementMap = new Map<string, string>();
  for (const card of commonPool.filter(isPokemonCard)) {
    const raw = safeParseJson<any>(card.types, []);
    const types = Array.isArray(raw) ? raw : [];
    const printed = types.map((value: any) =>
      typeof value === "string" ? value : value?.type || value?.name || value?.element
    ).filter(Boolean);
    for (const value of [card.primary_element, ...printed]) {
      const display = String(value || "").trim();
      if (!display) continue;
      const key = canonicalElement(display);
      if (!availableElementMap.has(key)) availableElementMap.set(key, display);
    }
  }
  const availableElements = Array.from(availableElementMap.values());
  const requestedElements = Array.isArray(req.elements) ? req.elements.filter(Boolean) : [];
  const requestedPool = requestedElements.length
    ? availableElements.filter((e) => requestedElements.some((r) => canonicalElement(r) === canonicalElement(e)))
    : availableElements;
  let chosenElem = String(req.element || "").trim();
  if (!chosenElem || chosenElem.toLowerCase() === "auto") {
    const pool = requestedPool.length ? requestedPool : availableElements;
    if (!pool.length) throw new Error("У вибраному форматі та діапазоні років немає Pokémon для генерації");
    chosenElem = pool[Math.floor(Math.random() * pool.length)];
  }
  if (!availableElements.some((e) => canonicalElement(e) === canonicalElement(chosenElem))) {
    throw new Error("Обраний тип Pokémon відсутній у легальному пулі формату/років");
  }

  const entries: DeckEntry[] = [];
  const nameCounts = new Map<string, number>();
  const groupCounts = new Map<string, number>();
  const groupNameChoices = new Map<string, string>();
  const requiredTrainerNames = new Set<string>();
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
    if (category === "trainer") {
      const isRequired = (candidate: any) => [candidate.name_en, candidate.name_uk, candidate.name_ua]
        .some((name) => requiredTrainerNames.has(normalizedCardName(name || "")));
      ordered.sort((a, b) => Number(isRequired(b)) - Number(isRequired(a)));
    }

    for (const c of ordered) {
      if (added >= needed) break;
      const normName = normalizedCardName(c.name_en || c.name_uk || c.name_ua || "");
      if (!normName) continue;

      let requiredParent: string | null = null;
      if (category === "pokemon") {
        const stage = String(c.stage || "").trim().toLowerCase();
        const parent = normalizedCardName(c.evolves_from || "");
        const isRestored = stage.includes("restored") || stage.includes("відновлен");
        const isEvolution = /stage 1|stage 2|стадія 1|стадія 2|vmax|vstar|mega|break/.test(stage) || isRestored;
        if (isEvolution && !parent) continue;
        if (parent && !selectedPokemonNames.has(parent)) {
          if (!isRestored || (!requiredTrainerNames.has(parent) && requiredTrainerNames.size >= itemNeed)) continue;
          const fossilExists = commonPool.some((candidate) =>
            isTrainerCard(candidate) && !isSupporterTrainer(candidate) && !isStadiumTrainer(candidate) &&
            [candidate.name_en, candidate.name_uk, candidate.name_ua].some((name) => normalizedCardName(name || "") === parent)
          );
          if (!fossilExists) continue;
          requiredParent = parent;
        }
      }

      const isVUnion = String(c.stage || "").toLowerCase().includes("v-union") || normName.includes("v-union");
      const isLegend = String(c.stage || "").toLowerCase().includes("legend") || normName.endsWith(" legend")
        || String(c.card_subtype_en || c.subtype || "").toLowerCase().includes("legend");
      if (category === "pokemon" && (isVUnion || isLegend)) continue; // Do not generate incomplete multi-card packages.

      const flags = isOnePerDeckFlags(c);
      if (flags.isRadiant && radiantUsed) continue;
      if (flags.isAceSpec && aceSpecUsed) continue;
      if (flags.isPrism && prismUsed.has(normName)) continue;

      const copyNameKey = deckCopyNameKey(normName);
      const group = deckCopyGroup(normName);
      const chosenGroupName = groupNameChoices.get(group);
      if (chosenGroupName && chosenGroupName !== copyNameKey) continue;
      const countKey = isVUnion ? "vunion-part:" + String(c.id) : copyNameKey;
      const groupCount = groupCounts.get(group) || 0;
      const curCnt = nameCounts.get(countKey) || 0;
      const isSingleLimit = flags.isRadiant || flags.isAceSpec || flags.isPrism;
      const maxForCard = isSingleLimit || isVUnion ? 1 : maxCopiesDefault;
      const maxForGroup = isGlc ? 1 : maxCopiesDefault;
      if (curCnt >= maxForCard || groupCount >= maxForGroup) continue;

      const remSlot = Math.min(maxForCard - curCnt, maxForGroup - groupCount);
      const take = Math.max(1, Math.min(preferredCopies, remSlot, needed - added));
      if (flags.isRadiant) radiantUsed = true;
      if (flags.isAceSpec) aceSpecUsed = true;
      if (flags.isPrism) prismUsed.add(normName);
      nameCounts.set(countKey, curCnt + take);
      groupCounts.set(group, groupCount + take);
      if (!groupNameChoices.has(group)) groupNameChoices.set(group, copyNameKey);

      if (category === "pokemon") {
        selectedPokemonNames.add(normName);
        const localName = normalizedCardName(c.name_uk || c.name_ua || "");
        if (localName) selectedPokemonNames.add(localName);
        if (requiredParent) requiredTrainerNames.add(requiredParent);
      }

      const existing = entries.find((e) => e.card_id === c.id);
      if (existing) existing.count += take;
      else {
        const fallbackSubtype = category === "trainer"
          ? isSupporterTrainer(c) ? "Підтримка (Supporter)"
            : isStadiumTrainer(c) ? "Стадіон (Stadium)" : "Предмет / Інструмент"
          : String(c.stage || c.card_subtype_ua || c.card_subtype_en || "Базова");
        entries.push({
          card_id: c.id,
          count: take,
          name_uk: c.name_uk || c.name_ua || c.name_en || c.id,
          name_en: c.name_en || "",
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

  const elemPokemon = commonPool.filter((c) => isPokemonCard(c) && cardHasElement(c, chosenElem));
  const basicPool = elemPokemon.filter(isBasicStage);
  const stage1Pool = elemPokemon.filter((c) => ["стадія 1", "stage 1"].includes(String(c.stage || "").toLowerCase()));
  const advancedPool = elemPokemon.filter((c) => ["стадія 2", "stage 2", "vmax", "vstar", "мега-еволюція (mega)", "mega evolution"].includes(String(c.stage || "").toLowerCase()));

  const basicTarget = archetype === "aggro" ? Math.floor(targetPoke * 2 / 3) : Math.floor(targetPoke / 2);
  const copiesPoke = isGlc ? 1 : 2;
  let pokeAdded = addCardsFromPool(basicPool, basicTarget, "pokemon", copiesPoke);
  if (pokeAdded < targetPoke) pokeAdded += addCardsFromPool(stage1Pool, targetPoke - pokeAdded, "pokemon", copiesPoke);
  if (pokeAdded < targetPoke) pokeAdded += addCardsFromPool(advancedPool, targetPoke - pokeAdded, "pokemon", copiesPoke);
  if (pokeAdded < targetPoke) pokeAdded += addCardsFromPool(elemPokemon, targetPoke - pokeAdded, "pokemon", copiesPoke);

  if (pokeAdded < targetPoke && !isGlc) {
    const colorlessPool = commonPool.filter((c) => isPokemonCard(c) && cardHasElement(c, "Безбарвний"));
    pokeAdded += addCardsFromPool(colorlessPool, targetPoke - pokeAdded, "pokemon", copiesPoke);
  }
  if (pokeAdded !== targetPoke) {
    throw new Error(`Недостатньо легальних Pokémon обраного типу: ${pokeAdded}/${targetPoke}. Змініть тип або послабте фільтри року.`);
  }

  const copiesTrainer = isGlc ? 1 : 2;
  const commonTrainers = commonPool.filter(isTrainerCard);
  let trAdded = addCardsFromPool(commonTrainers.filter(isSupporterTrainer), supNeed, "trainer", copiesTrainer);
  trAdded += addCardsFromPool(commonTrainers.filter((c) => !isSupporterTrainer(c)), itemNeed, "trainer", copiesTrainer);
  if (trAdded < targetTrainer) trAdded += addCardsFromPool(commonTrainers, targetTrainer - trAdded, "trainer", copiesTrainer);
  if (trAdded !== targetTrainer) {
    throw new Error(`Недостатньо легальних карт Тренерів: ${trAdded}/${targetTrainer}. Послабте фільтри року.`);
  }

  for (const requiredName of requiredTrainerNames) {
    if (!entries.some((entry) => entry.category === "trainer" && [entry.name_en, entry.name_uk].some((name) => normalizedCardName(name || "") === requiredName))) {
      throw new Error(`Для Restored Pokémon потрібна карта-предмет: ${requiredName}`);
    }
  }

  const energyNeed = targetTotal - (pokeAdded + trAdded);
  const elemToEn: Record<string, string> = {
    "вогонь": "fire", "вода": "water", "трава": "grass", "електрика": "lightning",
    "психіка": "psychic", "бій": "fighting", "темрява": "darkness", "метал": "metal", "фея": "fairy",
  };
  const elemEn = elemToEn[canonicalElement(chosenElem)];
  const exactBasicRegex = elemEn ? , "i") : /$a/;
  const anyBasicRegex = /^(basic\s+)?(fire|water|grass|lightning|psychic|fighting|darkness|metal|fairy)\s+energy$/i;
  const pickBasicEnergy = (pool: any[], regex: RegExp): any | null => {
    const matches = pool.filter((card) => isBasicEnergyCard(card) && regex.test(String(card.name_en || "").trim()));
    if (!matches.length) return null;
    const preferred = matches.filter((card) => String(card.name_en || "").trim().toLowerCase().startsWith("basic "));
    const source = preferred.length ? preferred : matches;
    return source[Math.floor(Math.random() * source.length)];
  };
  const primaryEnergy = pickBasicEnergy(commonPool, exactBasicRegex) || pickBasicEnergy(commonPool, anyBasicRegex);
  if (!primaryEnergy && energyNeed > 0) {
    throw new Error("У вибраному форматі та діапазоні років немає легальної базової Енергії");
  }
  if (primaryEnergy && energyNeed > 0) {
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
  }

  const totalCards = pokeAdded + trAdded + energyNeed;
  if (totalCards !== targetTotal) throw new Error(`Не вдалося зібрати повну колоду: ${totalCards}/${targetTotal}.`);
  return {
    mode_id: mode,
    total_cards: totalCards,
    pokemon_count: pokeAdded,
    trainer_count: trAdded,
    energy_count: energyNeed,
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
      if (pool.length === 0) throw new Error("Усі картки вже виключені з випадкового добору");
      const picked = pool[Math.floor(Math.random() * pool.length)];
      return toPokemonCard(picked, favs) as T;
    }

    case "get_filtered_card": {
      const filter = args.filter || {};
      const exclude = new Set<string>(args.excludeIds || args.exclude_ids || []);
      let list = cards.filter((c) => matchesFilter(c, filter, favs, cards));
      if (list.length === 0) throw new Error("За заданими фільтрами карток не знайдено");
      list = list.filter((c) => !exclude.has(c.id));
      if (list.length === 0) throw new Error("Усі картки, що відповідають фільтрам, уже виключені");
      if (filter.sort_by) {
        list = sortCards(list, filter.sort_by);
        const seq = Math.abs(Number(args.seqIndex ?? args.seq_index ?? 0)) || 0;
        return toPokemonCard(list[seq % list.length], favs) as T;
      }
      return toPokemonCard(list[Math.floor(Math.random() * list.length)], favs) as T;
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
        if (filter && !matchesFilter(c, filter, favs, cards)) return false;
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


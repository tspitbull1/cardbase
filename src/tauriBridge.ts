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

export const WEB_CATALOG_VERSION = "2026-12-30-v3";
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

let idbWriteInFlight: Promise<void> | null = null;

async function writeCatalogToIdb(cards: any[]): Promise<void> {
  if (isTauriEnv) return;
  if (idbWriteInFlight) {
    await idbWriteInFlight.catch(() => {});
  }
  const run = (async () => {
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
  })();
  idbWriteInFlight = run;
  try {
    await run;
  } finally {
    if (idbWriteInFlight === run) {
      idbWriteInFlight = null;
    }
  }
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

async function refreshNbuPricesInPlace(cards: any[], persistAfterUpdate = true): Promise<boolean> {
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
        // Зберігаємо оновлені ціни НБУ назад у IndexedDB, щоб кеш залишався актуальним
        if (persistAfterUpdate) {
          writeCatalogToIdb(cards).catch(() => {});
        }
        return true;
      }
    }
  } catch {
    // Якщо офлайн або таймаут — залишаємо ціни з бази
  }
  return false;
}

async function loadWebCards(): Promise<any[]> {
  if (webCardsCache) return webCardsCache;
  if (webCardsLoading) return webCardsLoading;

  webCardsLoading = (async (): Promise<any[]> => {
    let cards: any[];
    // У Tauri Mobile каталог cards_web.json.gz уже вшитий локально в APK;
    // дублювати ~50 МБ об'єктів у WebView IndexedDB зайве і перевантажує RAM рендерера Android.
    const cached = isTauriEnv ? null : await readCatalogFromIdb();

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
    }

    webCardsCache = cards;
    // Оновлюємо курс НБУ у фоні, не блокуючи перше відображення картки.
    // На холодному старті Веб/PWA пишемо в IndexedDB лише ОДИН раз (після NBU), без накладання двох 50 МБ записів.
    if (cached) {
      refreshNbuPricesInPlace(cards, true).catch(() => {});
    } else {
      refreshNbuPricesInPlace(cards, false)
        .finally(() => {
          writeCatalogToIdb(cards).catch(() => {});
        })
        .catch(() => {});
    }
    return cards;
  })().catch((err) => {
    webCardsLoading = null;
    throw err;
  });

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
  const ids = Array.from(favs);
  localStorage.setItem("guppy_web_favorites", JSON.stringify(ids));
  if (isTauriEnv) {
    tauriInvoke("sync_favorites_list", { ids }).catch(() => {});
  }
}

export const TCGDEX_DIRECT_SETS: Record<string, [string, string]> = {
  me1: ["me", "me01"],
  me2: ["me", "me02"],
  me2pt5: ["me", "me02.5"],
  me3: ["me", "me03"],
  me4: ["me", "me04"],
  me5: ["me", "me05"],
  me6: ["me", "me06"],
  me55: ["me", "30th"],
};

const TCGDEX_EXPLICIT_FALLBACK_SETS: Record<string, [string, string]> = {
  swsh9tg: ["swsh", "swsh9"],
  swsh10tg: ["swsh", "swsh10"],
  swsh11tg: ["swsh", "swsh11"],
  swsh12tg: ["swsh", "swsh12"],
  swsh12pt5gg: ["swsh", "swsh12.5"],
  swsh45sv: ["swsh", "swsh4.5"],
  sm35: ["sm", "sm3.5"],
  sm75: ["sm", "sm7.5"],
  sm115: ["sm", "sm11.5"],
  sma: ["sm", "sma"],
  cel25: ["swsh", "cel25"],
  cel25c: ["swsh", "cel25"],
  pgo: ["swsh", "pgo"],
  det1: ["sm", "det1"],
  g1: ["xy", "g1"],
  dc1: ["xy", "dc1"],
  dv1: ["bw", "dv1"],
  col1: ["col", "col1"],
  pop1: ["pop", "pop1"],
  pop2: ["pop", "pop2"],
  pop3: ["pop", "pop3"],
  pop4: ["pop", "pop4"],
  pop5: ["pop", "pop5"],
  pop6: ["pop", "pop6"],
  pop7: ["pop", "pop7"],
  pop8: ["pop", "pop8"],
  pop9: ["pop", "pop9"],
  np: ["pop", "np"],
  si1: ["neo", "si1"],
  ru1: ["pl", "ru1"],
};

// Сети, для яких скани відсутні на обох CDN (pokemontcg.io і tcgdex.net) — показуємо сорочку без 404
const NO_SCAN_SETS = new Set<string>(["me55c", "mcd14", "mcd15", "mcd17", "mcd18"]);

export function buildTcgdexImageCandidates(setCodeOrCardId: string, cardNum?: string): string[] {
  let rawSet = "";
  let rawNum = "";
  if (cardNum === undefined) {
    const idx = String(setCodeOrCardId || "").lastIndexOf("-");
    if (idx <= 0 || idx >= setCodeOrCardId.length - 1) return [];
    rawSet = setCodeOrCardId.slice(0, idx).trim().toLowerCase();
    rawNum = setCodeOrCardId.slice(idx + 1).split("/")[0].trim();
  } else {
    rawSet = String(setCodeOrCardId || "").trim().toLowerCase();
    rawNum = String(cardNum || "").split("/")[0].trim();
  }
  if (!rawSet || !rawNum || NO_SCAN_SETS.has(rawSet)) return [];

  const setPairs: Array<[string, string]> = [];
  if (TCGDEX_DIRECT_SETS[rawSet]) {
    setPairs.push(TCGDEX_DIRECT_SETS[rawSet]);
  } else if (TCGDEX_EXPLICIT_FALLBACK_SETS[rawSet]) {
    setPairs.push(TCGDEX_EXPLICIT_FALLBACK_SETS[rawSet]);
  } else if (rawSet === "rsv10pt5") {
    setPairs.push(["sv", "sv10.5w"], ["sv", "sv10.5b"]);
  } else if (rawSet === "zsv10pt5") {
    setPairs.push(["sv", "sv10.5b"], ["sv", "sv10.5w"]);
  } else if (rawSet.startsWith("me")) {
    const normalized = rawSet.slice(2).replace(/pt/g, ".");
    const firstPart = normalized.split(".")[0] || "";
    if (/^\d$/.test(firstPart)) setPairs.push(["me", `me0${normalized}`]);
    setPairs.push(["me", `me${normalized}`]);
  } else if (rawSet.startsWith("sv")) {
    const normalized = rawSet.slice(2).replace(/pt/g, ".");
    const firstPart = normalized.split(".")[0] || "";
    if (/^\d$/.test(firstPart)) setPairs.push(["sv", `sv0${normalized}`]);
    setPairs.push(["sv", `sv${normalized}`]);
  } else {
    const prefixes: Array<[string, string]> = [
      ["swsh", "swsh"],
      ["hgss", "hgss"],
      ["ecard", "ecard"],
      ["base", "base"],
      ["gym", "gym"],
      ["neo", "neo"],
      ["sm", "sm"],
      ["xy", "xy"],
      ["bw", "bw"],
      ["pl", "pl"],
      ["dp", "dp"],
      ["ex", "ex"],
    ];
    const normalized = rawSet.replace(/pt/g, ".");
    for (const [pref, serie] of prefixes) {
      if (rawSet.startsWith(pref)) {
        setPairs.push([serie, normalized]);
        break;
      }
    }
  }

  const numVariants: string[] = [];
  if (/^\d{1,2}$/.test(rawNum)) {
    numVariants.push(rawNum.padStart(3, "0"));
  }
  numVariants.push(rawNum);

  const urls: string[] = [];
  for (const [serie, tSet] of setPairs) {
    for (const num of numVariants) {
      const u = `https://assets.tcgdex.net/en/${serie}/${tSet}/${num}/high.webp`;
      if (!urls.includes(u)) urls.push(u);
    }
  }
  return urls;
}

export function resolveCardImageUrl(cardId: string): string {
  const idx = cardId.lastIndexOf("-");
  if (idx > 0 && idx < cardId.length - 1) {
    const rawSet = cardId.slice(0, idx).trim();
    const lowSet = rawSet.toLowerCase();
    const cardNum = cardId.slice(idx + 1).split("/")[0].trim();
    if (!rawSet || !cardNum) return "./icon-512.png";

    if (NO_SCAN_SETS.has(lowSet)) {
      return typeof document !== "undefined"
        ? new URL("card_back.webp", document.baseURI).href
        : "./card_back.webp";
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

export function canonicalCardName(nameEn: string): string {
  let s = String(nameEn || "")
    .trim()
    .toLowerCase()
    .replace(/[’ʼʻ`]/g, "'");
  if (s.endsWith(" δ")) {
    s = s.slice(0, -" δ".length).trim();
  } else if (s.endsWith("δ") && !s.startsWith("δ")) {
    s = s.slice(0, -1).trim();
  }
  if (s.startsWith("professor's research")) return "professor's research";
  if (s.startsWith("boss's orders")) return "boss's orders";
  return s;
}

export function normalizeEvoName(nameEn: string): string {
  return canonicalCardName(nameEn)
    .replace(/\bnidoran\s*([♀♂])/g, "nidoran $1")
    .replace(/\s+/g, " ")
    .trim();
}

export const EXPANDED_BANNED_IDS = new Set<string>([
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
  "smp-SM85",
  "bw5-62",
  "swsh8-21",
  "swsh8-246",
  "swsh2-165",
  "swsh2-207",
  "sm11-206",
  "sm11-206a",
  "sm11-253",
  "bw3-67",
  "bw5-110",
  "xy6-77",
  "xy6-77a",
  "xy6-106",
  "sm6-83",
  "base6-69",
  "base6-99",
]);

export const GLC_BANNED_IDS = new Set<string>([
  "xy4-93", // Dimension Valley
  "xy7-74", // Forest of Giant Plants
  "sm7-133", // Hiker
  "sma-SV85", // Hiker
  "sm12-194", // Island Challenge Amulet
  "sm12-265", // Island Challenge Amulet
  "xy4-99", // Lysandre's Trump Card
  "xy4-118", // Lysandre's Trump Card
  "sm10-165", // Chip-Chip Ice Axe
  "sm11-205", // Pokémon Research Lab
  "swsh2-174", // Twin Energy
  "swsh2-209", // Twin Energy
  "sm5-114", // Oranguru (Resource Management)
  "sm35-45", // Marshadow (Let Loose)
  "smp-SM85", // Marshadow (Let Loose promo)
  "sm12-83", // Duskull (Spiritborne Evolution)
  "swsh4-50", // Raikou (Amazing Rare)
  "swsh45-21", // Kyogre (Amazing Rare)
]);

const GLC_BANNED_NAMES = new Set<string>(["double colorless energy"]);

const PRE_BW_SET_PREFIX_RE = /^(base|gym|neo|ecard|ex\d|dp\d|dpp|pl\d|hgss|hsp|col1|pop\d|np|si1|ru1|bp|tk\d)/i;

const UK_TO_EN_TYPE: Record<string, string> = {
  "Трава": "Grass",
  "Вогонь": "Fire",
  "Вода": "Water",
  "Електрика": "Lightning",
  "Психіка": "Psychic",
  "Бій": "Fighting",
  "Темрява": "Darkness",
  "Метал": "Metal",
  "Фея": "Fairy",
  "Дракон": "Dragon",
  "Безбарвний": "Colorless",
};

const EN_ENERGY_TO_UK: Record<string, string> = {
  Fire: "Вогонь",
  Water: "Вода",
  Grass: "Трава",
  Lightning: "Електрика",
  Psychic: "Психіка",
  Fighting: "Бій",
  Darkness: "Темрява",
  Metal: "Метал",
  Fairy: "Фея",
};

const STANDARD_BASIC_ENERGY_COLORS = [
  "Fire",
  "Water",
  "Grass",
  "Lightning",
  "Psychic",
  "Fighting",
  "Darkness",
  "Metal",
] as const;

function isPokemonCard(c: any): boolean {
  return c.supertype === "Покемон" || c.supertype === "Pokémon";
}

function isTrainerCard(c: any): boolean {
  return c.supertype === "Тренер" || c.supertype === "Trainer";
}

function isEnergyCard(c: any): boolean {
  return c.supertype === "Енергія" || c.supertype === "Energy";
}

export function isBasicEnergyCard(c: any): boolean {
  return (
    isEnergyCard(c) &&
    String(c.card_subtype_en || "").trim().toLowerCase() === "basic"
  );
}

export function isLegendCard(c: any): boolean {
  const subEn = String(c.card_subtype_en || "").trim().toLowerCase();
  const stage = String(c.stage || "").trim().toLowerCase();
  const rarity = String(c.rarity_name || "").trim().toLowerCase();
  const nameEn = String(c.name_en || "").trim().toLowerCase();
  return (
    subEn === "legend" ||
    stage.includes("legend") ||
    rarity === "legend" ||
    nameEn.endsWith(" legend")
  );
}

export function isVUnionCard(c: any): boolean {
  const subEn = String(c.card_subtype_en || "").trim().toLowerCase();
  const stage = String(c.stage || "").trim().toLowerCase();
  const nameEn = String(c.name_en || "").trim().toLowerCase();
  return (
    subEn === "v-union" ||
    stage.includes("v-union") ||
    nameEn.includes("v-union")
  );
}

export function isPlayableBasic(c: any): boolean {
  return (
    isPokemonCard(c) &&
    c.stage === "Базова стадія" &&
    !isLegendCard(c) &&
    !isVUnionCard(c)
  );
}

export function isPrismStarCard(c: any): boolean {
  const nameEn = String(c.name_en || "");
  const subEn = String(c.card_subtype_en || "").trim().toLowerCase();
  return nameEn.includes("◇") || subEn.includes("prism star");
}

export function isAceSpecCard(c: any): boolean {
  if (isPrismStarCard(c)) return false;
  const rarity = String(c.rarity_name || "").trim().toLowerCase();
  const subEn = String(c.card_subtype_en || "").trim().toLowerCase();
  const subUa = String(c.card_subtype_ua || "").trim().toLowerCase();
  if (
    rarity.includes("ace spec") ||
    subEn.includes("ace spec") ||
    subUa.includes("ace spec")
  ) {
    return true;
  }
  if (isTrainerCard(c) || isEnergyCard(c)) {
    const rules = String(c.rules_summary || "").toLowerCase();
    if (
      rules.includes("більше 1 карти ace spec") ||
      rules.includes("більше однієї карти ace spec") ||
      rules.includes("більше ніж 1 карт") ||
      rules.includes("you can't have more than 1 ace spec")
    ) {
      return true;
    }
  }
  return false;
}

export function isRadiantCard(c: any): boolean {
  const lowName = String(c.name_en || "").trim().toLowerCase();
  return isPokemonCard(c) && lowName.startsWith("radiant ");
}

export function isGoldStarCard(c: any): boolean {
  const nameEn = String(c.name_en || "");
  const rarity = String(c.rarity_name || "").trim().toLowerCase();
  return nameEn.includes("★") || nameEn.includes("☆") || rarity === "rare holo star";
}

export function isClassicShiningCard(c: any): boolean {
  const lowName = String(c.name_en || "").trim().toLowerCase();
  if (!lowName.startsWith("shining ")) return false;
  const id = String(c.id || "");
  const rarity = String(c.rarity_name || "").trim().toLowerCase();
  return (
    rarity === "rare shining" ||
    id.startsWith("neo3-") ||
    id.startsWith("neo4-") ||
    id.startsWith("cel25c-66") ||
    id.startsWith("me55c-106")
  );
}

export function isExpandedBanned(c: any): boolean {
  return EXPANDED_BANNED_IDS.has(String(c.id || ""));
}

export function isGlcBanned(c: any): boolean {
  if (GLC_BANNED_IDS.has(String(c.id || ""))) return true;
  const canon = canonicalCardName(c.name_en || "");
  return GLC_BANNED_NAMES.has(canon);
}

const legalitiesCache = new WeakMap<object, Record<string, any>>();

function getParsedLegalities(c: any): Record<string, any> {
  if (!c || typeof c !== "object") return {};
  const raw = c.legalities_json;
  if (raw && typeof raw === "object") return raw as Record<string, any>;
  let cached = legalitiesCache.get(c);
  if (!cached) {
    cached = safeParseJson<Record<string, any>>(raw, {});
    legalitiesCache.set(c, cached);
  }
  return cached;
}

export function isLegalityAllowed(c: any, format: "standard" | "expanded" | "unlimited"): boolean {
  const leg = getParsedLegalities(c);
  const isTruthy = (v: any) => v === true || String(v).toLowerCase() === "legal";
  if (format === "unlimited") {
    if ("unlimited" in leg) {
      return isTruthy(leg.unlimited);
    }
    // Вінтажні карти (Base Set тощо) без ключа "unlimited" у JSON легальні в Unlimited
    return true;
  }
  if (format === "standard") {
    if (isEnergyCard(c) && String(c.name_en || "").toLowerCase().includes("fairy")) {
      return false;
    }
    return isTruthy(leg.standard);
  }
  if (format === "expanded") {
    if (isExpandedBanned(c)) return false;
    return isTruthy(leg.expanded);
  }
  return false;
}

export function isBwOrLaterForGlc(c: any): boolean {
  const setId = String(c.set_id || "").trim().toLowerCase();
  const id = String(c.id || "");
  if (id === "base6-69" || id === "base6-99") return false;

  // Classic Collection репринти — дозволяємо лише ті, що є BW+ репринтами (expanded === true у базі)
  if (setId === "cel25c" || setId === "me55c") {
    const leg = getParsedLegalities(c);
    return leg.expanded === true || String(leg.expanded).toLowerCase() === "legal";
  }

  const isPreBw = PRE_BW_SET_PREFIX_RE.test(setId);
  if (isPreBw) {
    // Для до-BW сетів дозволяємо лише базові Енергії та Тренерів, що мають легальний BW+ репринт
    if (isBasicEnergyCard(c)) return true;
    if (isTrainerCard(c)) {
      const leg = getParsedLegalities(c);
      return leg.expanded === true || String(leg.expanded).toLowerCase() === "legal";
    }
    return false;
  }

  return getCardYear(c) >= 2011;
}

export function isGlcLegal(c: any): boolean {
  if (!isBwOrLaterForGlc(c)) return false;
  if (isRuleBoxCard(c)) return false;
  if (isGlcBanned(c)) return false;
  return true;
}

export function isRuleBoxCard(c: any): boolean {
  const isPoke = isPokemonCard(c);
  const nameEn = String(c.name_en || "").trim().toLowerCase();
  const subUa = String(c.card_subtype_ua || "").trim().toLowerCase();
  const subEn = String(c.card_subtype_en || "").trim().toLowerCase();
  const stage = String(c.stage || "").trim().toLowerCase();
  const isUnown = nameEn.startsWith("unown ");

  if (
    isAceSpecCard(c) ||
    isPrismStarCard(c) ||
    isRadiantCard(c) ||
    isGoldStarCard(c) ||
    isLegendCard(c) ||
    isVUnionCard(c)
  ) {
    return true;
  }

  if (isPoke) {
    if (
      nameEn.endsWith(" ex") ||
      nameEn.endsWith("-ex") ||
      nameEn.endsWith("-gx") ||
      nameEn.endsWith(" gx") ||
      (!isUnown && nameEn.endsWith(" v")) ||
      nameEn.endsWith(" vmax") ||
      nameEn.endsWith(" vstar") ||
      nameEn.includes("tag team") ||
      nameEn.includes("lv.x") ||
      nameEn.endsWith(" break")
    ) {
      return true;
    }

    if (
      ["ex", "gx", "vmax", "vstar", "mega", "tag team", "lv.x", "break"].includes(subEn) ||
      ["ex", "gx", "vmax", "vstar", "mega", "tag team", "рівень x (lv.x)", "break"].includes(subUa) ||
      (!isUnown && (subEn === "v" || subUa === "v"))
    ) {
      return true;
    }

    if (
      stage.includes("vmax") ||
      stage.includes("vstar") ||
      stage.includes("mega") ||
      stage.includes("lv.x") ||
      stage.includes("break")
    ) {
      return true;
    }
  }

  return false;
}

export function isMultiPrizeCard(c: any): boolean {
  if (!isPokemonCard(c)) return false;
  const nameEn = String(c.name_en || "").trim().toLowerCase();
  const subUa = String(c.card_subtype_ua || "").trim().toLowerCase();
  const subEn = String(c.card_subtype_en || "").trim().toLowerCase();
  const stage = String(c.stage || "").trim().toLowerCase();
  const isUnown = nameEn.startsWith("unown ");
  return (
    nameEn.endsWith(" ex") ||
    nameEn.endsWith("-ex") ||
    nameEn.endsWith("-gx") ||
    nameEn.endsWith(" gx") ||
    (!isUnown && nameEn.endsWith(" v")) ||
    nameEn.endsWith(" vmax") ||
    nameEn.endsWith(" vstar") ||
    nameEn.includes("tag team") ||
    isLegendCard(c) ||
    isVUnionCard(c) ||
    ["ex", "gx", "vmax", "vstar", "mega", "tag team"].includes(subUa) ||
    ["ex", "gx", "vmax", "vstar", "mega", "tag team"].includes(subEn) ||
    (!isUnown && (subUa === "v" || subEn === "v")) ||
    stage.includes("vmax") ||
    stage.includes("vstar") ||
    stage.includes("mega")
  );
}

export function isOnePerDeckFlags(c: any): {
  isRadiant: boolean;
  isAceSpec: boolean;
  isPrism: boolean;
  isGoldStar: boolean;
  isClassicShining: boolean;
  isLegend: boolean;
  isVUnion: boolean;
} {
  return {
    isRadiant: isRadiantCard(c),
    isAceSpec: isAceSpecCard(c),
    isPrism: isPrismStarCard(c),
    isGoldStar: isGoldStarCard(c),
    isClassicShining: isClassicShiningCard(c),
    isLegend: isLegendCard(c),
    isVUnion: isVUnionCard(c),
  };
}

function isSupporterTrainer(c: any): boolean {
  if (!isTrainerCard(c)) return false;
  const subEn = String(c.card_subtype_en || "").trim().toLowerCase();
  const subUa = String(c.card_subtype_ua || "").trim().toLowerCase();
  return subEn === "supporter" || subUa.includes("підтримк");
}

function isStadiumTrainer(c: any): boolean {
  if (!isTrainerCard(c)) return false;
  return String(c.card_subtype_en || "").trim().toLowerCase() === "stadium";
}

function isToolOrItemTrainer(c: any): boolean {
  if (!isTrainerCard(c)) return false;
  if (isSupporterTrainer(c) || isStadiumTrainer(c)) return false;
  return true;
}

export const ABILITY_MARKERS = [
  "здатність:",
  "здібність:",
  "поке-здібність:",
  "здатність покемона:",
  "поке-сила:",
  "поке-тіло:",
  "сила покемона:",
  "тіло покемона:",
  "ability:",
  "poké-power",
  "poké-body",
] as const;

export function matchesGameRule(c: any, rule: string): boolean {
  const rules = String(c.rules_summary || "").toLowerCase();
  switch (rule) {
    case "Формат GLC (без Rule Box)":
      return isGlcLegal(c);
    case "Звичайні (1 приз, без Rule Box)":
      return isPokemonCard(c) && !isRuleBoxCard(c);
    case "Мульти-призові (2–3 карти призу: ex/V/GX)":
    case "Багатопризові (EX / GX / V / VMAX / ex)":
      return isMultiPrizeCard(c);
    case "Ліміт 1 на колоду (ACE SPEC / Radiant / Prism)": {
      const f = isOnePerDeckFlags(c);
      return f.isRadiant || f.isAceSpec || f.isPrism || f.isGoldStar || f.isClassicShining;
    }
    case "Покемони зі Здібністю (Ability)":
      return isPokemonCard(c) && ABILITY_MARKERS.some((m) => rules.includes(m));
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

export function matchesFilter(c: any, filter: any, favs: Set<string>): boolean {
  if (!filter) return true;
  if (filter.only_favorites && !favs.has(c.id)) return false;

  const ym = String(c.release_date || "").replace(/\//g, "-").slice(0, 7);
  if (filter.date_from && (!ym || ym < filter.date_from)) return false;
  if (filter.date_to && (!ym || ym > filter.date_to)) return false;

  if (filter.supertypes?.length && !filter.supertypes.includes(c.supertype || "")) return false;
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
    const cleanDex = String(filter.dex_number).trim().replace(/^#/, "").trim();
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

const CARD_NUM_NON_NUMERIC = 999_999_999;

export function cardNumVal(cardNumber: unknown): number {
  const m = String(cardNumber ?? "").match(/[0-9]+/);
  return m ? parseInt(m[0], 10) : CARD_NUM_NON_NUMERIC;
}

function cmpBinary(a: unknown, b: unknown): number {
  const sa = String(a ?? "");
  const sb = String(b ?? "");
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

export function sortCards(list: any[], sortBy?: string | null): any[] {
  if (!sortBy) return list;
  const copy = [...list];
  switch (sortBy) {
    case "rarity_asc":
      return copy.sort(
        (a, b) =>
          Number(a.rarity_rate_pct ?? 100) - Number(b.rarity_rate_pct ?? 100) ||
          cmpBinary(a.id, b.id)
      );
    case "rarity_desc":
      return copy.sort(
        (a, b) =>
          Number(b.rarity_rate_pct ?? 0) - Number(a.rarity_rate_pct ?? 0) ||
          cmpBinary(a.id, b.id)
      );
    case "price_asc":
      return copy.sort(
        (a, b) =>
          Number(a.price_estimate_2026_uah ?? 0) - Number(b.price_estimate_2026_uah ?? 0) ||
          cmpBinary(a.id, b.id)
      );
    case "price_desc":
      return copy.sort(
        (a, b) =>
          Number(b.price_estimate_2026_uah ?? 0) - Number(a.price_estimate_2026_uah ?? 0) ||
          cmpBinary(a.id, b.id)
      );
    case "num_asc":
      return copy.sort(
        (a, b) =>
          cardNumVal(a.card_number) - cardNumVal(b.card_number) ||
          cmpBinary(a.card_number, b.card_number) ||
          cmpBinary(a.id, b.id)
      );
    case "num_desc":
      return copy.sort((a, b) => {
        const va = cardNumVal(a.card_number);
        const vb = cardNumVal(b.card_number);
        const da = va === CARD_NUM_NON_NUMERIC ? -1 : va;
        const db = vb === CARD_NUM_NON_NUMERIC ? -1 : vb;
        return db - da || cmpBinary(b.card_number, a.card_number) || cmpBinary(a.id, b.id);
      });
    default:
      return copy;
  }
}

export const sortWebCards = sortCards;

export function normalizeSearchText(s: unknown): string {
  return String(s ?? "")
    .toLowerCase()
    .replace(/[’ʼʻ`]/g, "'");
}

export function searchWebCards(
  cards: any[],
  query: string,
  filter: any = null,
  favs: Set<string> = new Set()
): Array<{ id: string; label: string }> {
  const q = normalizeSearchText(String(query || "").trim());
  if (!q && !filter) return [];

  let matched = cards.filter((c) => {
    if (filter && !matchesFilter(c, filter, favs)) return false;
    if (!q) return true;
    const ua = normalizeSearchText(c.name_uk || c.name_ua);
    const en = normalizeSearchText(c.name_en);
    const id = normalizeSearchText(c.id);
    const num = normalizeSearchText(c.card_number);
    return ua.includes(q) || en.includes(q) || id.includes(q) || num.includes(q);
  });

  if (filter?.sort_by) {
    matched = sortCards(matched, filter.sort_by);
  }

  return matched.slice(0, 60).map((c) => {
    const star = favs.has(c.id) ? "⭐ " : "";
    const ua = c.name_uk || c.name_ua || c.name_en || c.id;
    const en = c.name_en && c.name_en !== ua ? ` (${c.name_en})` : "";
    const num = c.card_number && c.card_number !== "None" ? ` #${c.card_number}` : "";
    return {
      id: c.id,
      label: `${star}${ua}${en}${num} [${c.id}]`,
    };
  });
}

export function getWebEvolutionChain(cards: any[], cardId: string): string[] {
  const cur = cards.find((c) => c.id === cardId);
  if (!cur || !cur.name_en) return [];

  const formatEvo = (card: any) => {
    const uk = card.name_uk || card.name_ua || card.name_en;
    const en = card.name_en || "";
    return en && uk.toLowerCase() !== en.toLowerCase() ? `${uk} (${en})` : uk;
  };

  const findRepresentative = (normKey: string): any | null => {
    let fallback: any = null;
    for (const c of cards) {
      if (normalizeEvoName(c.name_en || "") !== normKey) continue;
      if (!String(c.name_en || "").includes("δ")) return c;
      if (!fallback) fallback = c;
    }
    return fallback;
  };

  const curKey = normalizeEvoName(cur.name_en);
  const visited = new Set<string>([curKey]);
  const names: string[] = [];

  // 1. Зворотний прохід (прееволюції)
  let prevName = cur.evolves_from;
  let backSteps = 0;
  while (prevName && backSteps < 4) {
    const key = normalizeEvoName(prevName);
    if (!key || visited.has(key)) break;
    visited.add(key);
    const prevCard = findRepresentative(key);
    names.unshift(prevCard ? formatEvo(prevCard) : String(prevName).trim());
    prevName = prevCard?.evolves_from || null;
    backSteps += 1;
  }

  names.push(formatEvo(cur));

  // 2. Прямий прохід (всі розгалужені наступні еволюції рівень за рівнем)
  let frontier: string[] = [curKey];
  for (let fwdSteps = 0; fwdSteps < 4 && frontier.length > 0; fwdSteps++) {
    const frontierSet = new Set(frontier);
    const tierMap = new Map<string, any>();

    for (const c of cards) {
      if (!isPokemonCard(c)) continue;
      const fromKey = normalizeEvoName(c.evolves_from || "");
      if (!fromKey || !frontierSet.has(fromKey)) continue;
      const childKey = normalizeEvoName(c.name_en || "");
      if (!childKey || visited.has(childKey)) continue;

      const existing = tierMap.get(childKey);
      if (!existing || (String(existing.name_en || "").includes("δ") && !String(c.name_en || "").includes("δ"))) {
        tierMap.set(childKey, c);
      }
    }

    if (tierMap.size === 0) break;

    const nextFrontier: string[] = [];
    for (const childKey of tierMap.keys()) {
      visited.add(childKey);
      nextFrontier.push(childKey);
    }

    // Прибираємо дублюючі ex/GX суфікси у відображенні, якщо базова назва вже є на цьому ж рівні
    const displayEntries: Array<[string, any]> = [];
    for (const [k, card] of tierMap.entries()) {
      const stripped = k.replace(/(?:\s+ex|-ex|\s+gx|-gx)$/i, "").trim();
      if (stripped !== k && tierMap.has(stripped)) continue;
      displayEntries.push([k, card]);
    }
    displayEntries.sort((a, b) => a[0].localeCompare(b[0], "en"));

    const labels = Array.from(new Set(displayEntries.map(([, card]) => formatEvo(card))));
    if (labels.length > 0) {
      names.push(labels.join(" / "));
    }

    frontier = nextFrontier;
  }

  return names.length > 1 ? names : [];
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

function matchesPokemonElement(c: any, chosenElem: string, allowDualType: boolean): boolean {
  if (!isPokemonCard(c)) return false;
  if (c.primary_element === chosenElem) return true;
  if (!allowDualType) return false;
  const enType = UK_TO_EN_TYPE[chosenElem];
  if (!enType || !c.types) return false;
  const tokens = String(c.types)
    .split(/[,[\]"'\s]+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  return tokens.includes(enType.toLowerCase());
}

function normalizeEnergyToken(raw: unknown, allowFairy: boolean): string | null {
  const t = String(raw || "").trim().toLowerCase();
  if (!t || t === "colorless" || t === "free" || t === "безбарвний") return null;
  if (t === "psychic" || t === "психокинез" || t === "психіка") return "Psychic";
  if (t === "fire" || t === "вогонь") return "Fire";
  if (t === "water" || t === "вода") return "Water";
  if (t === "grass" || t === "трава") return "Grass";
  if (t === "lightning" || t === "електрика") return "Lightning";
  if (t === "fighting" || t === "бій") return "Fighting";
  if (t === "darkness" || t === "темрява") return "Darkness";
  if (t === "metal" || t === "метал") return "Metal";
  if (t === "fairy" || t === "фея") return allowFairy ? "Fairy" : null;
  return null;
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
  const maxCopiesDefault = isGlc ? 1 : mode === "prerelease" ? 40 : 4;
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

  let chosenElem = String(req.element || req.elements?.[0] || "").trim();
  if (!chosenElem || chosenElem === "auto") {
    const elemPool = [
      "Вогонь",
      "Вода",
      "Трава",
      "Електрика",
      "Психіка",
      "Бій",
      "Темрява",
      "Метал",
    ];
    chosenElem = elemPool[Math.floor(Math.random() * elemPool.length)];
  }

  // Pre-release (Limited) дозволяє Rule Box та не має обмеження на 4 копії
  const forbidRuleBox = isGlc || archetype === "no_rulebox";
  const yearFrom = req.year_from && req.year_from > 1990 ? Number(req.year_from) : null;
  const yearTo = req.year_to && req.year_to > 1990 ? Number(req.year_to) : null;

  const matchesFormat = (c: any): boolean => {
    if (mode === "standard" || mode === "prerelease") {
      if (!isLegalityAllowed(c, "standard")) return false;
    } else if (mode === "expanded") {
      if (!isLegalityAllowed(c, "expanded")) return false;
    } else if (mode === "glc") {
      if (!isGlcLegal(c)) return false;
    } else {
      if (!isLegalityAllowed(c, "unlimited")) return false;
    }
    if (forbidRuleBox && isRuleBoxCard(c)) return false;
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
  const cardById = new Map<string, any>();
  const nameCounts = new Map<string, number>();
  let aceSpecUsed = false;
  let radiantUsed = false;
  let goldStarUsed = false;
  const prismUsed = new Set<string>();
  const classicShiningUsed = new Set<string>();

  const tryAddCard = (
    c: any,
    category: "pokemon" | "trainer" | "energy",
    desiredCopies: number
  ): number => {
    if (desiredCopies <= 0) return 0;
    // LEGEND та V-UNION заборонено додавати одиночними шматками
    if (category === "pokemon" && (isLegendCard(c) || isVUnionCard(c))) return 0;

    const normName = canonicalCardName(c.name_en || c.name_uk || "");
    if (!normName) return 0;

    const flags = isOnePerDeckFlags(c);
    if (flags.isRadiant && radiantUsed) return 0;
    if (flags.isAceSpec && aceSpecUsed) return 0;
    if (flags.isPrism && prismUsed.has(normName)) return 0;
    if (flags.isGoldStar && goldStarUsed) return 0;
    if (flags.isClassicShining && classicShiningUsed.has(normName)) return 0;

    const isSingleLimit =
      flags.isRadiant ||
      flags.isAceSpec ||
      flags.isPrism ||
      flags.isGoldStar ||
      flags.isClassicShining;
    const maxForCard = isSingleLimit ? 1 : maxCopiesDefault;
    const curCnt = nameCounts.get(normName) || 0;
    if (curCnt >= maxForCard) return 0;

    const remSlot = maxForCard - curCnt;
    const take = Math.min(desiredCopies, remSlot);
    if (take <= 0) return 0;

    if (flags.isRadiant) radiantUsed = true;
    if (flags.isAceSpec) aceSpecUsed = true;
    if (flags.isPrism) prismUsed.add(normName);
    if (flags.isGoldStar) goldStarUsed = true;
    if (flags.isClassicShining) classicShiningUsed.add(normName);

    nameCounts.set(normName, curCnt + take);
    cardById.set(c.id, c);

    const existing = entries.find((e) => e.card_id === c.id);
    if (existing) {
      existing.count += take;
    } else {
      const subtypeLabel =
        category === "trainer"
          ? String(
              c.card_subtype_ua ||
                (isSupporterTrainer(c)
                  ? "Підтримка (Supporter)"
                  : isStadiumTrainer(c)
                    ? "Стадіон (Stadium)"
                    : "Предмет (Item)")
            )
          : String(c.stage || c.card_subtype_ua || c.card_subtype_en || "Базова");
      entries.push({
        card_id: c.id,
        count: take,
        name_uk: c.name_uk || c.name_ua || c.name_en || c.id,
        name_en: c.name_en || c.id,
        category,
        subtype: subtypeLabel,
        element: c.primary_element || chosenElem,
        set_info: formatSetInfo(c),
      });
    }

    return take;
  };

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
      const take = tryAddCard(c, category, Math.min(preferredCopies, needed - added));
      added += take;
    }

    return added;
  };

  // 1. ДОБИРАЄМО ПОКЕМОНІВ: СПОЧАТКУ БАЗОВІ (STEP 1A), ПОТІМ ПОВ'ЯЗАНІ ЛІНІЇ ЕВОЛЮЦІЇ (STEP 1B)
  const copiesPoke = isGlc ? 1 : 2;
  const basicTarget =
    archetype === "aggro"
      ? Math.floor((targetPoke * 2) / 3)
      : archetype === "evolution"
        ? Math.max(4, Math.floor(targetPoke * 0.45))
        : Math.floor(targetPoke / 2);

  const isEligibleEvo = (c: any): boolean =>
    isPokemonCard(c) &&
    !isPlayableBasic(c) &&
    !isLegendCard(c) &&
    !isVUnionCard(c) &&
    c.stage !== "Малюк (Baby)" &&
    Boolean(String(c.evolves_from || "").trim()) &&
    (!isGlc || matchesPokemonElement(c, chosenElem, true));

  const commonElemBasics = commonPool.filter(
    (c) => isPlayableBasic(c) && matchesPokemonElement(c, chosenElem, isGlc)
  );
  const formatElemBasics = formatPool.filter(
    (c) => isPlayableBasic(c) && matchesPokemonElement(c, chosenElem, isGlc)
  );
  const commonColorlessBasics = isGlc
    ? []
    : commonPool.filter((c) => isPlayableBasic(c) && c.primary_element === "Безбарвний");
  const formatColorlessBasics = isGlc
    ? []
    : formatPool.filter((c) => isPlayableBasic(c) && c.primary_element === "Безбарвний");

  const totalAvailableBasics =
    formatElemBasics.length + (!isGlc ? formatColorlessBasics.length : 0);
  if (totalAvailableBasics === 0) {
    throw new Error(
      "За обраними параметрами немає жодного базового покемона для створення легальної колоди."
    );
  }

  // Підготуємо пул допустимих еволюцій для зв'язної побудови ліній
  const commonEvosAll = commonPool.filter(isEligibleEvo);
  const formatEvosAll = formatPool.filter(isEligibleEvo);
  const evoParentKeys = new Set<string>();
  for (const e of formatEvosAll) {
    const k = normalizeEvoName(e.evolves_from || "");
    if (k) evoParentKeys.add(k);
  }

  const orderBasicsForArchetype = (pool: any[]): any[] => {
    if (archetype !== "evolution" || pool.length === 0) {
      return orderCandidates(pool, favs, preferFavorites);
    }
    const evolvable: any[] = [];
    const standalone: any[] = [];
    for (const b of pool) {
      if (evoParentKeys.has(normalizeEvoName(b.name_en || ""))) {
        evolvable.push(b);
      } else {
        standalone.push(b);
      }
    }
    return [
      ...orderCandidates(evolvable, favs, preferFavorites),
      ...orderCandidates(standalone, favs, preferFavorites),
    ];
  };

  const addBasicsOrdered = (pool: any[], needed: number): number => {
    if (needed <= 0 || pool.length === 0) return 0;
    let added = 0;
    const ordered = orderBasicsForArchetype(pool);
    for (const c of ordered) {
      if (added >= needed) break;
      const take = tryAddCard(c, "pokemon", Math.min(copiesPoke, needed - added));
      added += take;
    }
    return added;
  };

  const countPlayableBasicsInEntries = (): number => {
    let total = 0;
    for (const e of entries) {
      if (e.category !== "pokemon") continue;
      const card = cardById.get(e.card_id);
      if (card && isPlayableBasic(card)) total += e.count;
    }
    return total;
  };

  // Step 1A: Обов'язкові ігрові Базові покемони (мінімум min(4, available) перед еволюціями)
  const minBasicsBeforeEvo = Math.min(4, totalAvailableBasics, targetPoke);
  let pokeAdded = 0;
  pokeAdded += addBasicsOrdered(commonElemBasics, basicTarget);
  if (pokeAdded < basicTarget) {
    pokeAdded += addBasicsOrdered(formatElemBasics, basicTarget - pokeAdded);
  }
  if ((countPlayableBasicsInEntries() < minBasicsBeforeEvo || pokeAdded < basicTarget) && !isGlc) {
    pokeAdded += addBasicsOrdered(commonColorlessBasics, basicTarget - pokeAdded);
    if (pokeAdded < basicTarget) {
      pokeAdded += addBasicsOrdered(formatColorlessBasics, basicTarget - pokeAdded);
    }
  }

  if (countPlayableBasicsInEntries() < 1) {
    throw new Error(
      "За обраними параметрами немає жодного базового покемона для створення легальної колоди."
    );
  }

  // Step 1B: Нарощуємо ВИКЛЮЧНО пов'язані лінії еволюцій від уже доданих карт
  const evoPoolsPriority: any[][] = isGlc
    ? [commonEvosAll, formatEvosAll]
    : [
        commonEvosAll.filter((c) => matchesPokemonElement(c, chosenElem, false)),
        commonEvosAll,
        formatEvosAll.filter((c) => matchesPokemonElement(c, chosenElem, false)),
        formatEvosAll,
      ];

  const getPlacedCountsByEvoName = (): Map<string, number> => {
    const map = new Map<string, number>();
    for (const e of entries) {
      if (e.category !== "pokemon" && e.category !== "trainer") continue;
      const key = normalizeEvoName(e.name_en);
      if (!key) continue;
      map.set(key, (map.get(key) || 0) + e.count);
    }
    return map;
  };

  const getDirectEvoAssignedByParent = (): Map<string, number> => {
    const map = new Map<string, number>();
    for (const e of entries) {
      if (e.category !== "pokemon") continue;
      const card = cardById.get(e.card_id);
      if (!card || isPlayableBasic(card)) continue;
      const parentKey = normalizeEvoName(card.evolves_from || "");
      if (!parentKey) continue;
      map.set(parentKey, (map.get(parentKey) || 0) + e.count);
    }
    return map;
  };

  const growConnectedEvolutions = (): void => {
    for (let pass = 0; pass < 3 && pokeAdded < targetPoke; pass++) {
      let addedInPass = 0;
      const placedCounts = getPlacedCountsByEvoName();
      const assignedForParent = getDirectEvoAssignedByParent();

      for (const evoPool of evoPoolsPriority) {
        if (pokeAdded >= targetPoke) break;
        const eligible = evoPool.filter((e) => {
          const parentKey = normalizeEvoName(e.evolves_from || "");
          if (!parentKey) return false;
          const parentCnt = placedCounts.get(parentKey) || 0;
          const alreadyAssigned = assignedForParent.get(parentKey) || 0;
          return parentCnt > alreadyAssigned;
        });
        if (eligible.length === 0) continue;

        const ordered = orderCandidates(eligible, favs, preferFavorites);
        for (const evo of ordered) {
          if (pokeAdded >= targetPoke) break;
          const parentKey = normalizeEvoName(evo.evolves_from || "");
          const parentCnt = placedCounts.get(parentKey) || 0;
          const alreadyAssigned = assignedForParent.get(parentKey) || 0;
          const remParentCap = parentCnt - alreadyAssigned;
          if (remParentCap <= 0) continue;

          const desired = Math.min(copiesPoke, remParentCap, targetPoke - pokeAdded);
          const take = tryAddCard(evo, "pokemon", desired);
          if (take > 0) {
            pokeAdded += take;
            addedInPass += take;
            assignedForParent.set(parentKey, alreadyAssigned + take);
          }
        }
      }

      if (addedInPass === 0) break;
    }
  };

  growConnectedEvolutions();

  // Step 1C: Якщо слоти Покемонів ще не заповнені — добираємо ДОДАТКОВИХ Базових (ніколи сирітських еволюцій!)
  if (pokeAdded < targetPoke) {
    const beforeMoreBasics = pokeAdded;
    pokeAdded += addBasicsOrdered(commonElemBasics, targetPoke - pokeAdded);
    if (pokeAdded < targetPoke) {
      pokeAdded += addBasicsOrdered(formatElemBasics, targetPoke - pokeAdded);
    }
    if (pokeAdded < targetPoke && !isGlc) {
      pokeAdded += addBasicsOrdered(commonColorlessBasics, targetPoke - pokeAdded);
      if (pokeAdded < targetPoke) {
        pokeAdded += addBasicsOrdered(formatColorlessBasics, targetPoke - pokeAdded);
      }
    }
    // Якщо додали нових Базових і ще є місце — можемо доростити їхні зв'язні еволюції
    if (pokeAdded > beforeMoreBasics && pokeAdded < targetPoke) {
      growConnectedEvolutions();
    }
  }

  // 2. ДОБИРАЄМО КАРТИ ТРЕНЕРІВ (Supporter, Item, Tool, Stadium) — строго в межах formatPool!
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
  // Резерв у межах формату (якщо обрано дуже вузькі роки — без витоку нелегальних Тренерів!)
  if (trAdded < targetTrainer) {
    const formatTrainers = formatPool.filter(isTrainerCard);
    trAdded += addCardsFromPool(
      formatTrainers,
      targetTrainer - trAdded,
      "trainer",
      copiesTrainer
    );
  }

  // Фінальна перевірка інваріантів покемонів перед розрахунком енергій:
  // Кожен не-базовий Покемон повинен мати свою прееволюцію в entries
  const finalPlacedNames = getPlacedCountsByEvoName();
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.category !== "pokemon") continue;
    const card = cardById.get(e.card_id);
    if (!card || isPlayableBasic(card)) continue;
    const parentKey = normalizeEvoName(card.evolves_from || "");
    if (!parentKey || !finalPlacedNames.has(parentKey)) {
      pokeAdded -= e.count;
      entries.splice(i, 1);
    }
  }
  if (countPlayableBasicsInEntries() < 1) {
    throw new Error(
      "За обраними параметрами немає жодного базового покемона для створення легальної колоди."
    );
  }

  // 3. ДОБИРАЄМО БАЗОВУ ЕНЕРГІЮ ЗА ВАРТІСТЮ АТАК (attacks_json)
  const energyNeed = Math.max(0, targetTotal - (pokeAdded + trAdded));
  const allowFairyEnergy = mode !== "standard" && mode !== "prerelease";

  const pickBasicEnergyByColor = (enColor: string): any | null => {
    if (!allowFairyEnergy && enColor === "Fairy") return null;
    const exactRegex = new RegExp(`^(basic\\s+)?${enColor}\\s+energy$`, "i");
    const pickFrom = (pool: any[]): any | null => {
      const matches = pool.filter(
        (c) => isBasicEnergyCard(c) && exactRegex.test(String(c.name_en || "").trim())
      );
      if (matches.length === 0) return null;
      const prefBasic = matches.filter((c) =>
        String(c.name_en || "").trim().toLowerCase().startsWith("basic ")
      );
      const src = prefBasic.length > 0 ? prefBasic : matches;
      return src[Math.floor(Math.random() * src.length)];
    };

    const formatStrictPool =
      mode === "standard" || mode === "prerelease"
        ? cards.filter((c) => isBasicEnergyCard(c) && isLegalityAllowed(c, "standard"))
        : cards.filter(isBasicEnergyCard);

    return (
      pickFrom(commonPool) ||
      pickFrom(formatPool) ||
      pickFrom(formatStrictPool)
    );
  };

  // Аналізуємо attacks_json усіх доданих Покемонів (зважено за entry.count)
  const energyDemand = new Map<string, number>();
  const maxSingleAttackReq = new Map<string, number>();
  for (const e of entries) {
    if (e.category !== "pokemon") continue;
    const card = cardById.get(e.card_id);
    if (!card) continue;
    const attacks = safeParseJson<any[]>(card.attacks_json, []);
    if (!Array.isArray(attacks)) continue;

    for (const atk of attacks) {
      if (!Array.isArray(atk?.cost)) continue;
      const perAtk = new Map<string, number>();
      for (const rawSym of atk.cost) {
        const normSym = normalizeEnergyToken(rawSym, allowFairyEnergy);
        if (!normSym) continue;
        perAtk.set(normSym, (perAtk.get(normSym) || 0) + 1);
        energyDemand.set(normSym, (energyDemand.get(normSym) || 0) + e.count);
      }
      for (const [sym, cnt] of perAtk.entries()) {
        maxSingleAttackReq.set(sym, Math.max(maxSingleAttackReq.get(sym) || 0, cnt));
      }
    }
  }

  let enAdded = 0;
  if (energyNeed > 0) {
    const validDemandEntries = Array.from(energyDemand.entries())
      .filter(([color]) => pickBasicEnergyByColor(color) !== null)
      .sort((a, b) => b[1] - a[1]);

    if (validDemandEntries.length > 0) {
      const selected = validDemandEntries.slice(0, energyNeed);
      const totalWeight = selected.reduce((acc, [, w]) => acc + w, 0);

      const alloc = new Map<string, number>();
      const rawScores = new Map<string, number>();
      let allocated = 0;

      for (const [color, weight] of selected) {
        const raw = (weight / totalWeight) * energyNeed;
        rawScores.set(color, raw);
        const initCount = Math.max(1, Math.floor(raw));
        alloc.set(color, initCount);
        allocated += initCount;
      }

      // Підганяємо суму рівно до energyNeed
      while (allocated > energyNeed) {
        let bestColor: string | null = null;
        let maxCnt = 1;
        for (const [color, cnt] of alloc.entries()) {
          if (cnt > maxCnt) {
            maxCnt = cnt;
            bestColor = color;
          }
        }
        if (!bestColor) break;
        alloc.set(bestColor, maxCnt - 1);
        allocated -= 1;
      }
      while (allocated < energyNeed) {
        let bestColor = selected[0][0];
        let bestFrac = -1;
        for (const [color] of selected) {
          const raw = rawScores.get(color) || 0;
          const frac = raw - Math.floor(raw);
          if (frac > bestFrac) {
            bestFrac = frac;
            bestColor = color;
          }
        }
        alloc.set(bestColor, (alloc.get(bestColor) || 0) + 1);
        rawScores.set(bestColor, Math.floor(rawScores.get(bestColor) || 0));
        allocated += 1;
      }

      // Балансування, щоб кожна атака з 2–3 символами одного кольору (напр. Tera Eiscue ex) могла бути оплачена
      for (const [color] of selected) {
        const minReq = maxSingleAttackReq.get(color) || 1;
        while ((alloc.get(color) || 0) < minReq) {
          let donor: string | null = null;
          let maxSurplus = 0;
          for (const [otherColor, otherCnt] of alloc.entries()) {
            if (otherColor === color) continue;
            const otherMin = maxSingleAttackReq.get(otherColor) || 1;
            const surplus = otherCnt - otherMin;
            if (surplus > maxSurplus) {
              maxSurplus = surplus;
              donor = otherColor;
            }
          }
          if (!donor) break;
          alloc.set(donor, (alloc.get(donor) || 0) - 1);
          alloc.set(color, (alloc.get(color) || 0) + 1);
        }
      }

      for (const [enColor, cnt] of alloc.entries()) {
        if (cnt <= 0) continue;
        const energyCard = pickBasicEnergyByColor(enColor);
        if (!energyCard) continue;
        entries.push({
          card_id: energyCard.id,
          count: cnt,
          name_uk: energyCard.name_uk || energyCard.name_ua || energyCard.name_en || "Базова Енергія",
          name_en: energyCard.name_en || `Basic ${enColor} Energy`,
          category: "energy",
          subtype: "Базова Енергія",
          element: EN_ENERGY_TO_UK[enColor] || "Вогонь",
          set_info: formatSetInfo(energyCard),
        });
        enAdded += cnt;
      }
    }

    // Якщо покемони мають лише Безбарвні атаки (або Фея в Стандарті) — беремо легальну Базову Енергію
    if (enAdded < energyNeed) {
      const remEnergy = energyNeed - enAdded;
      const mappedChosen = UK_TO_EN_TYPE[chosenElem];
      const preferredColor =
        mappedChosen &&
        EN_ENERGY_TO_UK[mappedChosen] &&
        (allowFairyEnergy || mappedChosen !== "Fairy")
          ? mappedChosen
          : STANDARD_BASIC_ENERGY_COLORS[
              Math.floor(Math.random() * STANDARD_BASIC_ENERGY_COLORS.length)
            ];

      const candidateColors = [
        preferredColor,
        ...STANDARD_BASIC_ENERGY_COLORS.filter((c) => c !== preferredColor),
      ];

      for (const enColor of candidateColors) {
        const energyCard = pickBasicEnergyByColor(enColor);
        if (!energyCard) continue;
        entries.push({
          card_id: energyCard.id,
          count: remEnergy,
          name_uk: energyCard.name_uk || energyCard.name_ua || energyCard.name_en || "Базова Енергія",
          name_en: energyCard.name_en || `Basic ${enColor} Energy`,
          category: "energy",
          subtype: "Базова Енергія",
          element: EN_ENERGY_TO_UK[enColor] || "Вогонь",
          set_info: formatSetInfo(energyCard),
        });
        enAdded += remEnergy;
        break;
      }
    }
  }

  return {
    mode_id: mode,
    total_cards: pokeAdded + trAdded + enAdded,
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

  if (cmd === "take_launch_card_id") {
    return null as unknown as T;
  }
  if (cmd === "sync_favorites_list") {
    return undefined as T;
  }

  if (cmd === "clear_offline_cache") {
    try {
      if (typeof window !== "undefined" && "caches" in window) {
        await caches.delete("guppycard-images-v1");
      }
    } catch {}
    try {
      if (typeof indexedDB !== "undefined") {
        await new Promise<void>((resolve) => {
          try {
            const req = indexedDB.deleteDatabase(IDB_NAME);
            req.onsuccess = () => resolve();
            req.onerror = () => resolve();
            req.onblocked = () => resolve();
          } catch {
            resolve();
          }
        });
      }
    } catch {}
    webCardsCache = null;
    webCardsLoading = null;
    return undefined as T;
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
      let list = cards.filter((c) => matchesFilter(c, filter, favs));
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
      return searchWebCards(cards, String(args.query || ""), args.filter || null, favs) as unknown as T;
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
        supertypes: ["Покемон", "Тренер", "Енергія"],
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
      const id = String(args.cardId || args.card_id || args.id || "");
      return getWebEvolutionChain(cards, id) as unknown as T;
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


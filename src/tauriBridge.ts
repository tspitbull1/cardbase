import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { getCurrentWindow as tauriGetCurrentWindow } from "@tauri-apps/api/window";

const isTauriEnv =
  typeof window !== "undefined" &&
  Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);

let webCardsCache: any[] | null = null;
let webCardsLoading: Promise<any[]> | null = null;

async function loadWebCards(): Promise<any[]> {
  if (webCardsCache) return webCardsCache;
  if (webCardsLoading) return webCardsLoading;

  webCardsLoading = (async () => {
    const base = (import.meta as any).env?.BASE_URL || "./";
    const resp = await fetch(`${base}cards_web.json`);
    if (!resp.ok) throw new Error("Не вдалося завантажити веб-каталог карток");
    const cards: any[] = await resp.json();

    // Підтягуємо актуальний курс НБУ прямо у браузері
    try {
      const nbuResp = await fetch(
        "https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json"
      );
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
      // Якщо офлайн — залишаємо ціни з бази
    }

    webCardsCache = cards;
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

function resolveCardImageUrl(cardId: string): string {
  const idx = cardId.lastIndexOf("-");
  if (idx > 0 && idx < cardId.length - 1) {
    const setCode = cardId.slice(0, idx);
    const cardNum = cardId.slice(idx + 1);
    return `https://images.pokemontcg.io/${setCode}/${cardNum}_hires.png`;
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

function matchesFilter(c: any, filter: any, favs: Set<string>): boolean {
  if (!filter) return true;
  if (filter.only_favorites && !favs.has(c.id)) return false;

  const ym = String(c.release_date || "").replace(/\//g, "-").slice(0, 7);
  if (filter.date_from && ym && ym < filter.date_from) return false;
  if (filter.date_to && ym && ym > filter.date_to) return false;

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
    if (cleanDex) {
      const dexStr = String(c.pokedex_numbers_json || "");
      if (!dexStr.includes(cleanDex)) return false;
    }
  }

  if (filter.variants?.length) {
    const vJson = String(c.variants_json || "");
    const map: Record<string, string> = {
      "Normal (Звичайна)": "normal",
      "Holo (Голографічна)": "holo",
      "Reverse Holo (Реверс)": "reverse",
      "1st Edition (1-ше видання)": "firstEdition",
      "W Promo (Промо W)": "wPromo",
    };
    const ok = filter.variants.some((v: string) => {
      const key = map[v];
      return key && vJson.includes(`"${key}": true`);
    });
    if (!ok) return false;
  }

  if (filter.legalities?.length) {
    const lJson = String(c.legalities_json || "").toLowerCase();
    const map: Record<string, string> = {
      "Standard (Стандарт)": "standard",
      "Expanded (Розширений)": "expanded",
      "Unlimited (Без обмежень)": "unlimited",
    };
    const ok = filter.legalities.some((l: string) => {
      const key = map[l];
      return key && (lJson.includes(`"${key}": true`) || lJson.includes(`"${key}": "legal"`));
    });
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

export async function invoke<T = any>(cmd: string, args: Record<string, any> = {}): Promise<T> {
  if (isTauriEnv) {
    return tauriInvoke<T>(cmd, args);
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
      const q = String(args.query || "").trim().toLowerCase();
      const filter = args.filter || null;
      if (!q) return [] as unknown as T;
      const hits = cards
        .filter((c) => {
          if (filter && !matchesFilter(c, filter, favs)) return false;
          const ua = (c.name_uk || c.name_ua || "").toLowerCase();
          const en = (c.name_en || "").toLowerCase();
          const id = (c.id || "").toLowerCase();
          const num = String(c.card_number || "").toLowerCase();
          return ua.includes(q) || en.includes(q) || id.includes(q) || num === q;
        })
        .slice(0, 50)
        .map((c) => {
          const ua = c.name_uk || c.name_ua || c.name_en || c.id;
          const en = c.name_en ? ` (${c.name_en})` : "";
          const set = c.set_name_ua || c.set_name_en || c.set_id || "";
          return {
            id: c.id,
            label: `${ua}${en} — ${set} [${c.id}]`,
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

      const names: string[] = [];
      let prevName = cur.evolves_from;
      const visited = new Set<string>([cur.name_en]);

      while (prevName && !visited.has(prevName)) {
        visited.add(prevName);
        const prevCard = cards.find((c) => c.name_en === prevName);
        const label = prevCard ? `${prevCard.name_uk || prevCard.name_ua || prevCard.name_en} (${prevCard.name_en})` : prevName;
        names.unshift(label);
        prevName = prevCard?.evolves_from || null;
      }

      names.push(`${cur.name_uk || cur.name_ua || cur.name_en} (${cur.name_en})`);

      let nextCard = cards.find((c) => c.evolves_from === cur.name_en && !visited.has(c.name_en));
      while (nextCard) {
        visited.add(nextCard.name_en);
        names.push(`${nextCard.name_uk || nextCard.name_ua || nextCard.name_en} (${nextCard.name_en})`);
        nextCard = cards.find((c) => c.evolves_from === nextCard.name_en && !visited.has(c.name_en));
      }

      return (names.length > 1 ? names : []) as unknown as T;
    }

    case "generate_deck": {
      const req = args.req || args;
      const elements: string[] = req.elements || [];
      const pokemons = cards.filter(
        (c) =>
          (c.supertype === "Покемон" || c.supertype === "Pokémon") &&
          (elements.length === 0 || elements.includes(c.primary_element))
      );
      const trainers = cards.filter(
        (c) => c.supertype === "Тренер" || c.supertype === "Trainer"
      );
      const energies = cards.filter(
        (c) =>
          (c.supertype === "Енергія" || c.supertype === "Energy") &&
          (elements.length === 0 || elements.includes(c.primary_element))
      );

      const pick = (pool: any[], n: number) => {
        const res: any[] = [];
        const src = pool.length > 0 ? pool : cards;
        for (let i = 0; i < n; i++) {
          const item = src[Math.floor(Math.random() * src.length)];
          res.push({
            id: item.id,
            name_uk: item.name_uk || item.name_ua || item.name_en,
            name_en: item.name_en,
            supertype: item.supertype,
            count: 1,
            price_uah: Number(item.price_estimate_2026_uah || 0),
          });
        }
        return res;
      };

      const deckCards = [
        ...pick(pokemons, 20),
        ...pick(trainers, 26),
        ...pick(energies, 14),
      ];
      const totalPriceUah = Math.round(
        deckCards.reduce((sum, x) => sum + x.price_uah, 0) * 100
      ) / 100;

      return {
        title: `Веб-колода (${elements.join(", ") || "Змішана"})`,
        cards: deckCards,
        total_cards: deckCards.length,
        total_price_uah: totalPriceUah,
        strategy_notes: "Зібрано автоматично у веб-версії GuppyCard Widget.",
      } as unknown as T;
    }

    case "open_external_url": {
      if (args.url) window.open(args.url, "_blank", "noopener,noreferrer");
      return undefined as T;
    }

    case "get_offline_cache_stats":
      return {
        cached_count: cards.length,
        total_count: cards.length,
        is_downloading: false,
      } as unknown as T;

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
    isMaximized: async () => Boolean(document.fullscreenElement),
    maximize: async () => {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen().catch(() => {});
      }
    },
    unmaximize: async () => {
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
    },
    close: async () => {
      window.close();
    },
  };
}


export class LogicalSize {
  width: number;
  height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
}

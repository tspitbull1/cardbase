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

    // Пробуємо оновити курс НБУ прямо у браузері (неблокуюче)
    try {
      const nbuResp = await fetch(
        "https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json"
      );
      if (nbuResp.ok) {
        const rates: Array<{ cc: string; rate: number }> = await nbuResp.json();
        const usdRate = rates.find((r) => r.cc === "USD")?.rate;
        if (usdRate && usdRate > 0) {
          for (const c of cards) {
            if (c.price_estimate_2026_usd > 0) {
              c.price_estimate_2026_uah =
                Math.round(c.price_estimate_2026_usd * usdRate * 100) / 100;
            }
          }
        }
      }
    } catch {
      // Офлайн або CORS — використовуємо ціни з індексу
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

function enrichCard(card: any, favs: Set<string>) {
  if (!card) return null;
  return {
    ...card,
    is_favorite: favs.has(card.id) ? 1 : 0,
  };
}

function filterAndSortCards(cards: any[], filter: any, favs: Set<string>): any[] {
  let list = cards;
  if (!filter) return list;

  if (filter.only_favorites || filter.onlyFavorites) {
    list = list.filter((c) => favs.has(c.id));
  }
  if (filter.set_id || filter.setId) {
    const sid = filter.set_id || filter.setId;
    list = list.filter((c) => c.set_id === sid);
  }
  if (filter.supertype) {
    list = list.filter((c) => c.supertype === filter.supertype);
  }
  if (filter.pokemon_type || filter.pokemonType) {
    const pt = filter.pokemon_type || filter.pokemonType;
    list = list.filter(
      (c) =>
        c.primary_element === pt ||
        (typeof c.types === "string" && c.types.includes(pt))
    );
  }
  if (filter.rarity) {
    list = list.filter((c) => c.rarity_name === filter.rarity);
  }
  if (filter.era || filter.season_era) {
    const era = filter.era || filter.season_era;
    list = list.filter((c) => c.season_era === era);
  }

  const sortBy = filter.sort_by || filter.sortBy;
  if (sortBy) {
    list = [...list];
    if (sortBy === "price_desc") {
      list.sort(
        (a, b) => (b.price_estimate_2026_uah || 0) - (a.price_estimate_2026_uah || 0)
      );
    } else if (sortBy === "price_asc") {
      list.sort(
        (a, b) => (a.price_estimate_2026_uah || 0) - (b.price_estimate_2026_uah || 0)
      );
    } else if (sortBy === "rarity_desc") {
      list.sort((a, b) => (a.rarity_rate_pct || 100) - (b.rarity_rate_pct || 100));
    } else if (sortBy === "rarity_asc") {
      list.sort((a, b) => (b.rarity_rate_pct || 0) - (a.rarity_rate_pct || 0));
    } else if (sortBy === "num_desc") {
      list.sort((a, b) => String(b.id).localeCompare(String(a.id)));
    } else if (sortBy === "num_asc") {
      list.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    }
  }

  return list;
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
      return enrichCard(picked, favs) as T;
    }

    case "get_filtered_card": {
      const filter = args.filter || args;
      const list = filterAndSortCards(cards, filter, favs);
      if (list.length === 0) throw new Error("Карток не знайдено");
      const seq = args.seqIndex ?? args.seq_index;
      const picked =
        typeof seq === "number"
          ? list[seq % list.length]
          : list[Math.floor(Math.random() * list.length)];
      return enrichCard(picked, favs) as T;
    }

    case "get_card_by_id": {
      const id = args.id || args.cardId || args.card_id;
      const found = cards.find((c) => c.id === id) || cards[0];
      return enrichCard(found, favs) as T;
    }

    case "toggle_favorite": {
      const id = args.id || args.cardId || args.card_id;
      if (favs.has(id)) favs.delete(id);
      else favs.add(id);
      saveFavoritesSet(favs);
      return favs.has(id) as unknown as T;
    }

    case "search_cards": {
      const q = String(args.query || "").trim().toLowerCase();
      if (!q) return [] as unknown as T;
      const hits = cards
        .filter(
          (c) =>
            (c.name_ua && c.name_ua.toLowerCase().includes(q)) ||
            (c.name_en && c.name_en.toLowerCase().includes(q)) ||
            (c.id && c.id.toLowerCase().includes(q))
        )
        .slice(0, 40)
        .map((c) => ({
          id: c.id,
          label: `${c.name_ua || c.name_en} (${c.set_code || c.set_id} #${c.card_number || ""})`,
        }));
      return hits as unknown as T;
    }

    case "get_filter_options": {
      const setsMap = new Map<string, string>();
      const types = new Set<string>();
      const rarities = new Set<string>();
      const eras = new Set<string>();
      for (const c of cards) {
        if (c.set_id) setsMap.set(c.set_id, c.set_name_ua || c.set_name_en || c.set_id);
        if (c.primary_element) types.add(c.primary_element);
        if (c.rarity_name) rarities.add(c.rarity_name);
        if (c.season_era) eras.add(c.season_era);
      }
      return {
        sets: Array.from(setsMap.entries()).map(([id, name]) => ({ id, name })),
        types: Array.from(types),
        rarities: Array.from(rarities),
        eras: Array.from(eras),
      } as unknown as T;
    }

    case "get_evolution_chain": {
      const id = args.id || args.cardId;
      const cur = cards.find((c) => c.id === id);
      if (!cur) return [] as unknown as T;
      const related = cards
        .filter(
          (c) =>
            c.id === cur.id ||
            (cur.evolves_from && c.name_en === cur.evolves_from) ||
            (c.evolves_from && c.evolves_from === cur.name_en)
        )
        .slice(0, 12)
        .map((c) => enrichCard(c, favs));
      return related as unknown as T;
    }

    case "generate_deck": {
      const deck: any[] = [];
      for (let i = 0; i < 60 && cards.length > 0; i++) {
        deck.push(enrichCard(cards[Math.floor(Math.random() * cards.length)], favs));
      }
      return deck as unknown as T;
    }

    case "open_external_url": {
      if (args.url) window.open(args.url, "_blank", "noopener,noreferrer");
      return undefined as T;
    }

    case "get_offline_cache_stats":
      return { cached_count: cards.length, total_count: cards.length, is_downloading: false } as unknown as T;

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
  // Заглушка керування вікном для режиму браузера / PWA
  return {
    startResizeDragging: async () => {},
    startDragging: async () => {},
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

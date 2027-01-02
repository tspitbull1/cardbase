(window as any).currentCardZoom = 1.0;
import { Application, Container, Graphics, Sprite, Texture } from "pixi.js";
import gsap from "gsap";
import { getCurrentWindow, invoke, isTauriEnv, LogicalSize } from "./tauriBridge";
import { initOsAppInstallPrompt } from "./appInstallPrompt";

interface SearchItem {
  id: string;
  label: string;
}

function escapeHtml(val: unknown): string {
  if (val === null || val === undefined) return "";
  return String(val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const ENERGY_COST_UA: Record<string, string> = {
  fire: "Вогонь",
  water: "Вода",
  grass: "Трава",
  lightning: "Електрика",
  psychic: "Психіка",
  "психокинез": "Психіка",
  fighting: "Бій",
  darkness: "Темрява",
  metal: "Метал",
  fairy: "Фея",
  dragon: "Дракон",
  colorless: "Безбарвна",
  free: "Безкоштовно",
};

function formatEnergyCostToken(tok: unknown): string {
  const raw = String(tok ?? "").trim();
  if (!raw) return "";
  return ENERGY_COST_UA[raw.toLowerCase()] || raw;
}

const RULES_SUMMARY_HEADER_RE = /^(?:Покемон|Тренер|Енергія):\s*[^.]+?(?:\([^)]*HP:[^)]*\))?\.\s*/i;

const isMobileDevice =
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isDesktopTauri = isTauriEnv && !isMobileDevice;
const isMobileTauri = isTauriEnv && isMobileDevice;

async function initGuppyViewer() {
  document.body.classList.toggle("tauri-app", isDesktopTauri);
  document.body.classList.toggle("mobile-tauri", isMobileTauri);
  if (!isTauriEnv && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
  initOsAppInstallPrompt(isTauriEnv);
  document.getElementById("foil-variant-bar")?.remove();
  const container = document.getElementById("canvas-container")!;
  const appWindow = getCurrentWindow();

  // Ресайз вікна
  if (isDesktopTauri) {
    document.querySelectorAll(".resize-handle").forEach((handle) => {
      handle.addEventListener("mousedown", async (e) => {
        const mouseEvent = e as MouseEvent;
        if (mouseEvent.buttons === 1) {
          const direction = handle.getAttribute("data-direction");
          if (direction) {
            e.preventDefault();
            e.stopPropagation();
            await (appWindow as any).startResizeDragging(direction);
          }
        }
      });
    });

    // Переміщення вікна
    document.getElementById("window-drag-region")?.addEventListener("mousedown", async (e) => {
      if ((e as MouseEvent).buttons === 1) {
        e.preventDefault();
        await appWindow.startDragging();
      }
    });
  }

  document.getElementById("btn-minimize")?.addEventListener("click", () => appWindow.minimize());
  document.getElementById("btn-maximize")?.addEventListener("click", async () => {
    if (await appWindow.isMaximized()) await appWindow.unmaximize();
    else await appWindow.maximize();
  });
  document.getElementById("btn-close")?.addEventListener("click", () => appWindow.close());

  // Керування кнопкою-колодкою "Поверх усіх вікон" (Always-on-Top)
  const initAlwaysOnTopPin = async () => {
    if (!isDesktopTauri) return;
    const pinBtn = document.getElementById("pin-always-on-top");
    if (!pinBtn) return;
    const lockOpenIcon = pinBtn.querySelector(".lock-open") as HTMLElement | null;
    const lockClosedIcon = pinBtn.querySelector(".lock-closed") as HTMLElement | null;

    let isPinned = localStorage.getItem("guppy_always_on_top") === "1";

    const applyPinState = async (pinned: boolean) => {
      isPinned = pinned;
      localStorage.setItem("guppy_always_on_top", pinned ? "1" : "0");
      pinBtn.classList.toggle("pinned", pinned);
      if (lockOpenIcon) lockOpenIcon.style.display = pinned ? "none" : "block";
      if (lockClosedIcon) lockClosedIcon.style.display = pinned ? "block" : "none";
      pinBtn.title = pinned
        ? "🔒 Режим поверх усіх вікон: УВІМКНЕНО (натисніть, щоб відкріпити)"
        : "🔓 Режим поверх усіх вікон: ВИМКНЕНО (натисніть, щоб закріпити поверх усіх вікон)";
      try {
        await invoke("set_window_always_on_top", { pinned });
      } catch (e1) {
        try {
          await appWindow.setAlwaysOnTop(pinned);
        } catch (e2) {
          console.warn("Помилка setAlwaysOnTop:", e1, e2);
        }
      }
    };

    await applyPinState(isPinned);

    pinBtn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      await applyPinState(!isPinned);
    });
  };
  initAlwaysOnTopPin();


  // PixiJS
  const app = new Application();
  const preferredResolution = isMobileDevice
    ? Math.min(window.devicePixelRatio || 1, 2)
    : Math.max(window.devicePixelRatio || 1, 2);
  try {
    await app.init({
      resizeTo: window,
      backgroundAlpha: 0,
      antialias: !isMobileDevice,
      resolution: preferredResolution,
      autoDensity: true,
    });
  } catch (pixiErr) {
    console.warn("PixiJS primary init failed, retrying safe WebGL mode:", pixiErr);
    await app.init({
      resizeTo: window,
      backgroundAlpha: 0,
      antialias: false,
      preference: "webgl",
      resolution: 1,
      autoDensity: true,
    });
  }
  container.appendChild(app.canvas);

  const CARD_W = 330;
  const CARD_H = 460;
  const RADIUS = 18;

  const cardRoot = new Container();
  cardRoot.eventMode = "static";
  cardRoot.cursor = "pointer";
  app.stage.addChild(cardRoot);

  const frontContainer = new Container();
  const frontBg = new Graphics()
    .roundRect(-CARD_W / 2, -CARD_H / 2, CARD_W, CARD_H, RADIUS)
    .fill({ color: 0x111827 })
    .stroke({ width: 2, color: 0x38bdf8 });
  const frontSpriteContainer = new Container();

  const glare = new Graphics()
    .poly([-180, -CARD_H, -90, -CARD_H, 140, CARD_H, 50, CARD_H])
    .fill({ color: 0x38bdf8, alpha: 0.28 })
    .poly([-70, -CARD_H, -20, -CARD_H, 220, CARD_H, 170, CARD_H])
    .fill({ color: 0xf43f5e, alpha: 0.22 });
  const mask = new Graphics().roundRect(-CARD_W / 2, -CARD_H / 2, CARD_W, CARD_H, RADIUS).fill(0xffffff);
  glare.mask = mask;
  glare.x = -CARD_W * 2;

  frontContainer.addChild(frontBg, frontSpriteContainer, mask, glare);

  const backContainer = new Container();
  backContainer.visible = false;
  const backBg = new Graphics()
    .roundRect(-CARD_W / 2, -CARD_H / 2, CARD_W, CARD_H, RADIUS)
    .fill({ color: 0x0f172a })
    .stroke({ width: 2, color: 0xf59e0b });
  const backSpriteContainer = new Container();
  backContainer.addChild(backBg, backSpriteContainer);

  cardRoot.addChild(frontContainer, backContainer);

  const transOverlay = document.getElementById("card-translation-overlay")!;
  let manualOverlayH: number | null = Number(localStorage.getItem("guppy_overlay_h") || 0) || null;
  let manualOverlayW: number | null = Number(localStorage.getItem("guppy_overlay_w") || 0) || null;

  const getInstallBannerClearance = (): number => {
    const bannerEl = document.getElementById("os-install-banner");
    const bannerVisible = Boolean(bannerEl && !bannerEl.classList.contains("hidden"));
    return bannerVisible ? Math.ceil(bannerEl!.getBoundingClientRect().height) + 18 : 12;
  };

  const syncExpandedPageHeight = (panel: HTMLElement, topY: number, bannerClearance: number) => {
    requestAnimationFrame(() => {
      if (!document.documentElement.classList.contains("web-expanded-page")) {
        document.body.style.minHeight = "";
        return;
      }
      const panelH = Math.ceil(panel.getBoundingClientRect().height || panel.scrollHeight || 0);
      const totalH = Math.max(window.innerHeight, Math.ceil(topY + panelH + bannerClearance + 24));
      document.body.style.minHeight = `${totalH}px`;
    });
  };

  const alignTranslationUnderCard = () => {
    const tBody = document.getElementById("trans-body");
    const panel = (tBody?.parentElement || document.getElementById("card-translation-overlay") || document.getElementById("info-panel")) as HTMLElement | null;
    if (!panel) return;
    const viewportH = Math.round(window.visualViewport?.height || window.innerHeight);
    const viewportW = Math.round(window.visualViewport?.width || window.innerWidth);
    const cardBottomY = cardRoot.y + (CARD_H * cardRoot.scale.y) / 2;
    const zoomPct = Number(localStorage.getItem("guppy_trans_zoom") || 100);
    const zScale = Math.max(0.25, zoomPct / 100);

    const baseWidth = Math.max(zoomPct < 100 ? 120 : 320, Math.round(CARD_W * cardRoot.scale.x));
    const autoWidth = Math.round(baseWidth * (1 + (zScale - 1) * 0.75));
    const bannerClearance = getInstallBannerClearance();
    const isExpandedWeb = !isDesktopTauri && panel.classList.contains("is-expanded-locked");

    // У режимі 🔒 Текст у браузері показуємо повний текст на всю ширину/висоту сторінки без внутрішнього скролу
    const expandedWidth = viewportW <= 640 ? viewportW - 16 : Math.min(580, viewportW - 32);
    const scaledWidth = isExpandedWeb
      ? Math.min(viewportW - 16, Math.max(autoWidth, expandedWidth))
      : Math.min(viewportW - 16, manualOverlayW ? Math.max(autoWidth, manualOverlayW) : autoWidth);

    // ЗАВЖДИ розміщуємо текст строго під нижнім краєм картки (+8px) — ніколи не накладаємося на картку
    const finalTop = Math.round(cardBottomY + 8);

    if (isExpandedWeb) {
      panel.style.position = "absolute";
      panel.style.setProperty("top", `${finalTop}px`, "important");
      panel.style.setProperty("bottom", "auto", "important");
      panel.style.bottom = "auto";
      panel.style.left = "50%";
      panel.style.transform = "translateX(-50%)";
      panel.style.width = `${scaledWidth}px`;
      panel.style.setProperty("max-height", "none", "important");
      panel.style.height = "auto";
      panel.style.paddingBottom = "14px";
      panel.style.overflow = "visible";
      panel.style.zIndex = "50";
      syncExpandedPageHeight(panel, finalTop, bannerClearance);
      return;
    }

    document.body.style.minHeight = "";
    const availBelow = Math.max(88, viewportH - finalTop - bannerClearance);
    const targetMaxH = manualOverlayH ? Math.min(availBelow, Math.max(120, manualOverlayH)) : availBelow;

    panel.style.position = "fixed";
    panel.style.setProperty("top", `${finalTop}px`, "important");
    panel.style.setProperty("bottom", "auto", "important");
    panel.style.bottom = "auto";
    panel.style.left = "50%";
    panel.style.transform = "translateX(-50%)";
    panel.style.width = `${scaledWidth}px`;
    panel.style.setProperty("max-height", `${targetMaxH}px`, "important");
    if (manualOverlayH) {
      panel.style.height = `${targetMaxH}px`;
    } else {
      panel.style.height = "auto";
    }
    panel.style.paddingBottom = "max(10px, env(safe-area-inset-bottom))";
    panel.style.overflow = "hidden";
    panel.style.zIndex = "50";
  };

  window.visualViewport?.addEventListener("resize", () => (window as any).resetToCenter?.());
  window.visualViewport?.addEventListener("scroll", () => {
    if (!document.documentElement.classList.contains("web-expanded-page")) {
      alignTranslationUnderCard();
    }
  });
  window.addEventListener("orientationchange", () => {
    window.setTimeout(() => {
      (window as any).resetToCenter?.();
    }, 180);
  });
  window.addEventListener("guppy-banner-layout", () => (window as any).resetToCenter?.());

  // Ініціалізація ручок ручного розтягування нижньої плашки
  const initOverlayResizers = () => {
    const tBody = document.getElementById("trans-body");
    const panel = (tBody?.parentElement || document.getElementById("card-translation-overlay")) as HTMLElement | null;
    if (!panel || panel.querySelector(".trans-resize-bottom")) return;

    const bottomHandle = document.createElement("div");
    bottomHandle.className = "trans-resize-bottom";
    bottomHandle.title = "Потягніть вниз, щоб збільшити висоту вікна";

    const cornerHandle = document.createElement("div");
    cornerHandle.className = "trans-resize-corner";
    cornerHandle.title = "Потягніть, щоб змінити ширину та висоту";

    panel.appendChild(bottomHandle);
    panel.appendChild(cornerHandle);

    let resizingMode: "v" | "both" | null = null;
    let startX = 0;
    let startY = 0;
    let startW = 0;
    let startH = 0;

    const startDrag = (mode: "v" | "both", e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      resizingMode = mode;
      startX = e.clientX;
      startY = e.clientY;
      const rect = panel.getBoundingClientRect();
      startW = rect.width;
      startH = rect.height;
    };

    bottomHandle.addEventListener("mousedown", (e) => startDrag("v", e));
    cornerHandle.addEventListener("mousedown", (e) => startDrag("both", e));

    window.addEventListener("mousemove", async (e) => {
      if (!resizingMode) return;
      const dy = e.clientY - startY;
      const dx = e.clientX - startX;

      const newH = Math.max(120, Math.round(startH + dy));
      manualOverlayH = newH;
      localStorage.setItem("guppy_overlay_h", String(newH));

      if (resizingMode === "both") {
        const newW = Math.max(330, Math.round(startW + dx * 2));
        manualOverlayW = newW;
        localStorage.setItem("guppy_overlay_w", String(newW));
      }

      // Якщо плашка впирається в низ вікна Tauri — автоматично розширюємо вікно вниз
      const neededWinH = Math.round(panel.getBoundingClientRect().top + newH + 14);
      const neededWinW = resizingMode === "both" ? Math.max(window.innerWidth, (manualOverlayW || 340) + 24) : window.innerWidth;
      if (isDesktopTauri && (neededWinH > window.innerHeight || neededWinW > window.innerWidth)) {
        try {
          const maxScreenH = Math.min(1000, (window.screen?.availHeight || 960) - 30);
          const maxScreenW = Math.min(1000, (window.screen?.availWidth || 1280) - 30);
          await appWindow.setSize(
            new LogicalSize(Math.min(maxScreenW, neededWinW), Math.min(maxScreenH, neededWinH))
          );
        } catch {}
      }

      alignTranslationUnderCard();
    });

    window.addEventListener("mouseup", () => {
      resizingMode = null;
    });
  };
  initOverlayResizers();

  (window as any).gsap = gsap;
  (window as any).cardRoot = cardRoot;
  const resetToCenter = () => {
    const viewportW = Math.round(window.visualViewport?.width || window.innerWidth);
    const viewportH = Math.round(window.visualViewport?.height || window.innerHeight);
    const zoom = (window as any).currentCardZoom || 1.0;

    const hudEl = document.getElementById("hud-shell");
    const hudBottom = hudEl ? Math.ceil(hudEl.getBoundingClientRect().bottom) : 44;
    const topOffset = Math.max(46, hudBottom + 10);

    const bannerClearance = getInstallBannerClearance();
    const textVisible = !transOverlay.classList.contains("hidden");
    const isExpandedWeb = !isDesktopTauri && transOverlay.classList.contains("is-expanded-locked");

    // У режимі 🔒 Текст (веб) скролиться вся сторінка, тож картка лишається великою й чіткою, а текст розгортається під нею на весь сайт
    let reserveBelow = bannerClearance + 8;
    if (textVisible && !isExpandedWeb) {
      const textReserve = Math.min(230, Math.max(155, Math.round(viewportH * 0.25)));
      reserveBelow = bannerClearance + textReserve;
    } else if (isExpandedWeb) {
      reserveBelow = Math.min(180, Math.max(120, Math.round(viewportH * 0.2)));
    }

    const widthScale = (viewportW - 28) / CARD_W;
    const availH = Math.max(145, viewportH - topOffset - reserveBelow);
    const heightScale = availH / CARD_H;
    const baseScale = Math.max(0.30, Math.min(widthScale, heightScale, 0.72));
    let finalScale = baseScale * zoom;
    let targetCanvasH = window.innerHeight;

    // У звичайному 1-екранному режимі (📜 Текст) при великому зумі лишаємо місце під прокручувану плашку без накладання
    if (!isDesktopTauri && textVisible && !isExpandedWeb) {
      const maxCardHWithText = Math.max(145, viewportH - topOffset - bannerClearance - 116);
      const maxScaleByHeight = maxCardHWithText / CARD_H;
      const maxScaleByWidth = (viewportW - 12) / CARD_W;
      finalScale = Math.min(finalScale, Math.max(baseScale, Math.min(maxScaleByHeight, maxScaleByWidth)));
      container.style.height = "";
    } else if (isExpandedWeb) {
      // У повноекранному режимі 🔒 Текст картка може масштабуватися по ширині екрана, а текст просто зсувається нижче по сторінці
      const maxScaleByWidth = (viewportW - 12) / CARD_W;
      finalScale = Math.min(finalScale, Math.max(baseScale, maxScaleByWidth));
      targetCanvasH = Math.max(window.innerHeight, Math.ceil(topOffset + CARD_H * finalScale + 24));
      container.style.height = `${targetCanvasH}px`;
    } else {
      container.style.height = "";
    }

    app.renderer.resize(window.innerWidth, targetCanvasH);
    cardRoot.scale.set(finalScale);
    cardRoot.x = viewportW / 2;
    cardRoot.y = topOffset + (CARD_H * finalScale) / 2;
    alignTranslationUnderCard();
  };
  (window as any).resetToCenter = resetToCenter;

  window.addEventListener("resize", () => {
    app.renderer.resize(window.innerWidth, window.innerHeight);
    resetToCenter();
  });

  let currentCard: any = null;
  let isFlipped = false;

  const tcgdexApiCache = new Map<string, string | null>();
  const noScanSets = new Set<string>(["me55c", "mcd14", "mcd15", "mcd17", "mcd18"]);
  const failedPtcgSets = new Set<string>(["me2pt5", "me3", "me4", "me5", "me6", "me55", ...noScanSets]);
  const MAX_TEXTURE_CACHE = 12; // ~5–8 МБ RAM/GPU максимум (захист від витоку пам'яті в браузері)
  const textureLruCache = new Map<string, Texture>();
  const inFlightTextureLoads = new Map<string, Promise<Texture>>();
  const protectedTextureKeys = new Set<string>();
  let activeFrontTextureKey: string | null = null;
  let cachedBackTexture: Texture | null = null;
  let cachedBackSrc: string | null = null;

  const isTextureUsable = (tex: Texture | null | undefined): tex is Texture => {
    return Boolean(tex && tex !== Texture.EMPTY && !tex.destroyed && tex.source && !tex.source.destroyed);
  };

  const touchTextureLru = (key: string, tex: Texture) => {
    if (textureLruCache.has(key)) {
      textureLruCache.delete(key);
    }
    textureLruCache.set(key, tex);
    // Витісняємо найстаріші текстури, не чіпаючи активну на екрані, буфер наперед і сорочку картки
    for (const [oldKey, oldTex] of textureLruCache) {
      if (textureLruCache.size <= MAX_TEXTURE_CACHE) break;
      if (
        oldKey === activeFrontTextureKey ||
        oldKey === key ||
        protectedTextureKeys.has(oldKey) ||
        oldTex === cachedBackTexture
      ) {
        continue;
      }
      textureLruCache.delete(oldKey);
      try {
        if (oldTex && oldTex !== Texture.EMPTY && !oldTex.destroyed) {
          oldTex.destroy(true);
        }
      } catch {
        // ignore already-destroyed texture
      }
    }
  };

  const getCardSetCode = (cardId?: string): string => {
    if (!cardId) return "";
    const dash = cardId.lastIndexOf("-");
    return dash > 0 ? cardId.slice(0, dash).trim().toLowerCase() : "";
  };

  const buildTcgdexImageCandidates = (cardId?: string): string[] => {
    if (!cardId) return [];
    const dash = cardId.lastIndexOf("-");
    if (dash <= 0 || dash >= cardId.length - 1) return [];
    const rawSet = cardId.slice(0, dash).trim().toLowerCase();
    const rawNum = cardId.slice(dash + 1).split("/")[0].trim();
    if (!rawSet || !rawNum) return [];

    if (noScanSets.has(rawSet)) {
      // Для цих сетів на обох CDN немає опублікованих сканів — не генеруємо завідомо 404 URL
      return [];
    }

    const setPairs: Array<[string, string]> = [];
    if (rawSet === "rsv10pt5") {
      setPairs.push(["sv", "sv10.5w"], ["sv", "sv10.5b"]);
    } else if (rawSet === "zsv10pt5") {
      setPairs.push(["sv", "sv10.5b"], ["sv", "sv10.5w"]);
    } else if (rawSet === "me55") {
      setPairs.push(["me", "30th"]);
    } else if (rawSet.startsWith("me")) {
      const rest = rawSet.slice(2).replace("pt", ".");
      const first = rest.split(".")[0];
      if (/^\d$/.test(first)) setPairs.push(["me", `me0${rest}`]);
      setPairs.push(["me", `me${rest}`]);
    } else if (rawSet.startsWith("sv")) {
      const rest = rawSet.slice(2).replace("pt", ".");
      const first = rest.split(".")[0];
      if (/^\d$/.test(first)) setPairs.push(["sv", `sv0${rest}`]);
      setPairs.push(["sv", `sv${rest}`]);
    } else {
      const prefixes = ["swsh", "hgss", "ecard", "base", "gym", "neo", "sm", "xy", "bw", "pl", "dp", "ex"];
      const norm = rawSet.replace("pt", ".");
      for (const p of prefixes) {
        if (rawSet.startsWith(p)) {
          setPairs.push([p, norm]);
          break;
        }
      }
    }

    const nums = /^\d{1,2}$/.test(rawNum) ? [rawNum.padStart(3, "0"), rawNum] : [rawNum];
    const urls: string[] = [];
    for (const [serie, tSet] of setPairs) {
      for (const num of nums) {
        const u = `https://assets.tcgdex.net/en/${serie}/${tSet}/${num}/high.webp`;
        if (!urls.includes(u)) urls.push(u);
      }
    }
    return urls;
  };

  const lookupTcgdexApiImage = async (cardId?: string, nameEn?: string): Promise<string | null> => {
    const key = `${cardId || ""}|${nameEn || ""}`;
    if (tcgdexApiCache.has(key)) return tcgdexApiCache.get(key) ?? null;
    if (!nameEn) return null;
    try {
      const rawNum = cardId && cardId.includes("-") ? cardId.slice(cardId.lastIndexOf("-") + 1).split("/")[0].trim() : "";
      const params = new URLSearchParams({ name: nameEn });
      if (rawNum && !noScanSets.has(getCardSetCode(cardId))) params.set("localId", rawNum);
      const resp = await fetch(`https://api.tcgdex.net/v2/en/cards?${params.toString()}`);
      if (resp.ok) {
        const list = await resp.json();
        if (Array.isArray(list)) {
          const hit = list.find((it: any) => it && typeof it.image === "string" && it.image.startsWith("http"));
          if (hit) {
            const url = `${hit.image}/high.webp`;
            tcgdexApiCache.set(key, url);
            return url;
          }
        }
      }
    } catch {
      // ignore offline / API failure
    }
    tcgdexApiCache.set(key, null);
    return null;
  };

  const getTextureCacheKey = (src: string, metaHint?: { cardId?: string; nameEn?: string }): string => {
    if (metaHint?.cardId) return `card:${metaHint.cardId}`;
    return `src:${src.trim()}`;
  };

  const loadTexture = (src: string, metaHint?: { cardId?: string; nameEn?: string }): Promise<Texture> => {
    const cacheKey = getTextureCacheKey(src, metaHint);
    const cached = textureLruCache.get(cacheKey);
    if (isTextureUsable(cached)) {
      touchTextureLru(cacheKey, cached);
      return Promise.resolve(cached);
    } else if (cached) {
      textureLruCache.delete(cacheKey);
    }
    const pending = inFlightTextureLoads.get(cacheKey);
    if (pending) return pending;

    const task = new Promise<Texture>((resolve) => {
      let finalSrc = src.trim();
      if (
        !finalSrc.startsWith("data:") &&
        !finalSrc.startsWith("http") &&
        !finalSrc.startsWith("/") &&
        !finalSrc.startsWith("./") &&
        !finalSrc.startsWith("asset:")
      ) {
        finalSrc = `data:image/png;base64,${finalSrc}`;
      }

      const setCode = getCardSetCode(metaHint?.cardId);
      const isPtcgUrl = finalSrc.includes("images.pokemontcg.io/");
      const skipPtcg = Boolean(setCode && isPtcgUrl && failedPtcgSets.has(setCode));
      const candidates: string[] = [];

      if (setCode && noScanSets.has(setCode) && isPtcgUrl) {
        candidates.push(new URL("card_back.webp", document.baseURI).href);
      } else {
        if (!skipPtcg) {
          candidates.push(finalSrc);
          if (finalSrc.includes("_hires.png")) {
            candidates.push(finalSrc.replace("_hires.png", ".png"));
          }
        }
        if (finalSrc.startsWith("http") && metaHint?.cardId) {
          for (const u of buildTcgdexImageCandidates(metaHint.cardId)) {
            if (!candidates.includes(u)) candidates.push(u);
          }
        }
      }
      if (candidates.length === 0) {
        candidates.push(finalSrc);
      }

      let idx = 0;
      let triedApi = false;
      let ptcgFailed = false;

      const finish = (tex: Texture, shouldCache: boolean) => {
        inFlightTextureLoads.delete(cacheKey);
        if (shouldCache && isTextureUsable(tex)) {
          touchTextureLru(cacheKey, tex);
        }
        resolve(tex);
      };

      const tryLoad = (url: string) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.decoding = "async";
        img.onload = () => {
          if (ptcgFailed && setCode && url.includes("assets.tcgdex.net/")) {
            failedPtcgSets.add(setCode);
          }
          const tex = Texture.from(img);
          tex.source.scaleMode = "linear";
          finish(tex, true);
        };
        img.onerror = async () => {
          if (url.includes("images.pokemontcg.io/")) {
            ptcgFailed = true;
          }
          idx += 1;
          if (idx < candidates.length) {
            tryLoad(candidates[idx]);
            return;
          }
          if (!triedApi && finalSrc.startsWith("http") && metaHint?.nameEn && !noScanSets.has(setCode)) {
            triedApi = true;
            const apiUrl = await lookupTcgdexApiImage(metaHint.cardId, metaHint.nameEn);
            if (apiUrl && !candidates.includes(apiUrl)) {
              candidates.push(apiUrl);
              tryLoad(apiUrl);
              return;
            }
          }
          finish(isTextureUsable(cachedBackTexture) ? cachedBackTexture : Texture.EMPTY, false);
        };
        img.src = url;
      };
      tryLoad(candidates[0]);
    });

    inFlightTextureLoads.set(cacheKey, task);
    return task;
  };

  let renderGeneration = 0;

  const renderCardData = async (card: any, preloadedTex?: Texture) => {
    const myGen = ++renderGeneration;
    const prevCardId = currentCard?.id ? String(currentCard.id) : "";
    const nextCardId = card?.id ? String(card.id) : "";
    if (prevCardId !== nextCardId) {
      const w = window as any;
      if (!w.__guppySlideshowAnimating) {
        gsap.killTweensOf(cardRoot.scale);
        w.__guppyIsFlipping = false;
        cardRoot.scale.x = Math.abs(cardRoot.scale.y || cardRoot.scale.x || 1);
      }
      isFlipped = false;
      frontContainer.visible = true;
      backContainer.visible = false;
    }
    currentCard = card;
    const c = card;
    const meta = c.all_meta || c.allMeta || {};

    const cleanVal = (v: unknown) => {
      if (v === null || v === undefined) return "";
      const s = String(v).trim();
      return (!s || s === "None" || s === "null" || s === "undefined") ? "" : s;
    };

    const mainTitle = cleanVal(c.name_uk || c.nameUk || c.name_en || c.nameEn);
    const enTitle = cleanVal(c.name_en || c.nameEn);
    const subTitle = (enTitle && mainTitle && enTitle !== mainTitle) ? ` (${enTitle})` : "";

    // 1. Назва сету + Походження / івент українською, в дужках англійською + номер 77/165
    const setUa = cleanVal(meta["set_name_ua"]);
    const setEn = cleanVal(meta["set_name_en"]);
    const origUa = cleanVal(meta["origin_event_ua"]);
    const origEn = cleanVal(meta["origin_event_en"]);

    const uaParts = [setUa, origUa].filter(Boolean);
    const enParts = [setEn, origEn].filter(Boolean);
    const uaStr = uaParts.join(" • ");
    const enStr = (enParts.length > 0 && enParts.join(" • ") !== uaStr) ? ` (${enParts.join(" • ")})` : "";

    const cardNum = cleanVal(meta["card_number"]);
    const setTotal = cleanVal(meta["set_total_cards"]);
    const numFraction = cardNum
      ? (cardNum.includes("/") ? cardNum : (setTotal ? `${cardNum}/${setTotal}` : `#${cardNum}`))
      : "";
    const setFullLine = [uaStr + enStr, numFraction].filter(Boolean).join(" ").trim();

    const transTitle = document.getElementById("trans-title");
    if (transTitle) {
      transTitle.innerHTML = `
        <div class="trans-title-wrap">
          <div>${escapeHtml(mainTitle)}${escapeHtml(subTitle)}</div>
          ${setFullLine ? `<div class="trans-set-line">${escapeHtml(setFullLine)}</div>` : ""}
        </div>
      `;
    }

    // 4. Окремі бейджі: здоров'я (HP), стихія (primary_element/types) та підтип (card_subtype_ua)
    const hpRaw = cleanVal(meta["hp"]);
    const typesRaw = cleanVal(meta["primary_element"] || meta["types"]).replace(/[\[\]"']/g, "");
    const subtypeUa = cleanVal(meta["card_subtype_ua"]);

    let badgesHtml = "";
    if (hpRaw && hpRaw !== "0") badgesHtml += `<span class="stat-badge hp">${escapeHtml(hpRaw)} HP</span>`;
    if (typesRaw) badgesHtml += `<span class="stat-badge type">${escapeHtml(typesRaw)}</span>`;
    if (subtypeUa) badgesHtml += `<span class="stat-badge subtype">${escapeHtml(subtypeUa)}</span>`;

    const transBadge = document.getElementById("trans-badge");
    if (transBadge) {
      transBadge.className = "trans-badges-group";
      transBadge.innerHTML = badgesHtml || `<span class="stat-badge subtype">${escapeHtml(c.id)}</span>`;
    }

    const transBody = document.getElementById("trans-body");
    if (transBody) {
      let attacksHtml = "";

      const attacksRaw = c.attacks_json || c.attacksJson || meta["attacks_json"] || "";
      let parsedAttacks: any[] = [];
      if (attacksRaw && attacksRaw.trim() !== "[]" && attacksRaw.trim() !== "") {
        try {
          parsedAttacks = JSON.parse(attacksRaw);
        } catch {}
      }

      // Панель бойових характеристик: Слабкість, Опір, Відступ, Артист
      const weakStr = cleanVal(meta["weaknesses_str"]);
      const resistStr = cleanVal(meta["resistances_str"]);
      const retreatRaw = meta["retreat_cost"];
      const retreatStr = (retreatRaw !== null && retreatRaw !== undefined && String(retreatRaw) !== "" && String(retreatRaw) !== "None")
        ? String(retreatRaw)
        : "";
      const artistStr = cleanVal(meta["artist"]);
      const regMarkStr = cleanVal(meta["regulation_mark"]);

      let battleBarHtml = "";
      const battlePills: string[] = [];
      if (weakStr) battlePills.push(`<span class="battle-pill weak">💥 Слабкість: ${escapeHtml(weakStr)}</span>`);
      if (resistStr) battlePills.push(`<span class="battle-pill resist">🛡️ Опір: ${escapeHtml(resistStr)}</span>`);
      if (retreatStr) battlePills.push(`<span class="battle-pill retreat">🏃 Відступ: ${escapeHtml(retreatStr)}</span>`);
      if (regMarkStr) battlePills.push(`<span class="battle-pill">🏷️ Рег.: ${escapeHtml(regMarkStr)}</span>`);
      if (artistStr) battlePills.push(`<span class="battle-pill">🎨 Ілюстратор: ${escapeHtml(artistStr)}</span>`);
      if (battlePills.length > 0) {
        battleBarHtml = `<div class="trans-battle-bar">${battlePills.join("")}</div>`;
      }

      if (parsedAttacks.length > 0) {
        parsedAttacks.forEach((a) => {
          const dmgVal = cleanVal(a.damage);
          const dmgBadge = (dmgVal && dmgVal !== "0")
            ? `[Шкода: <strong>${escapeHtml(dmgVal)}</strong>]`
            : `[<strong>Ефект</strong>]`;
          const costArr = (Array.isArray(a.cost) ? a.cost : [])
            .map(formatEnergyCostToken)
            .filter(Boolean);
          const costBadge = costArr.length > 0 ? `<span class="attack-cost-tag">(${escapeHtml(costArr.join(", "))})</span>` : "";

          attacksHtml += `
            <div class="trans-attack">
              <strong>⚔️ ${escapeHtml(a.name || "Атака")}</strong> ${costBadge} ${dmgBadge}<br/>
              <span>${escapeHtml(a.text || "Без додаткового ефекту")}</span>
            </div>
          `;
        });
      }
      attacksHtml = battleBarHtml + attacksHtml;

      let descText = cleanVal(c.rules_summary || c.rulesSummary || meta["rules_summary"]);
      if (descText.length > 0) {
        // Вирізаємо дубльовану шапку "Покемон:/Тренер:/Енергія: ..." навіть для карт із 0 атак
        descText = descText.replace(RULES_SUMMARY_HEADER_RE, "").trim();
        if (parsedAttacks.length > 0) {
          // Вирізаємо перелік атак, які вже виведені вище
          descText = descText
            .replace(/Атака\s*\[[^\]]+\][\s\S]*$/i, "")
            .replace(/^[.\s]+|[.\s]+$/g, "")
            .trim();
        }
      }
      let bottomHtml = "";
      if (descText.length > 0) {
        const label = parsedAttacks.length > 0 ? "📜 Опис / Правило:" : "📜 Текст карти:";
        bottomHtml = `<div class="trans-bottom-desc"><strong>${label}</strong><br/><span>${escapeHtml(descText)}</span></div>`;
      }

      // Опис з Покедексу (flavor_text_uk)
      const flavorUk = cleanVal(meta["flavor_text_uk"] || meta["flavor_text_ua"]);
      const flavorHtml = flavorUk ? `<div class="trans-flavor-text">📖 ${escapeHtml(flavorUk)}</div>` : "";

      // 2. Ціна в гривнях перед USD
      const usdVal = cleanVal(meta["market_price_2026"] ?? meta["price_estimate_2026_usd"]);
      const uahVal = cleanVal(meta["price_estimate_2026_uah"]);
      const currVal = cleanVal(meta["currency"]) || "USD";
      const priceParts: string[] = [];
      if (uahVal) priceParts.push(`${uahVal} грн`);
      if (usdVal) priceParts.push(`${usdVal} ${currVal}`);
      const priceStr = priceParts.length > 0 ? `💰 ${priceParts.join(" • ")}` : "💰 —";

      // 5. Українська рідкість + відсоток у пакунку + фольгування / Shiny
      const rarityMapUa: Record<string, [string, string]> = {
        "common": ["Звичайна", "~33% у пакунку"],
        "uncommon": ["Незвичайна", "~15% у пакунку"],
        "rare": ["Рідкісна", "~10% у пакунку"],
        "rare holo": ["Рідкісна Голо", "~8% у пакунку"],
        "double rare": ["Подвійна рідкісна", "~4% у пакунку"],
        "ultra rare": ["Ультрарідкісна", "~2% у пакунку"],
        "illustration rare": ["Ілюстраційна рідкісна", "~3% у пакунку"],
        "special illustration rare": ["Особлива ілюстраційна рідкісна", "~1% у пакунку"],
        "hyper rare": ["Гіперрідкісна", "~0.5% у пакунку"],
        "promo": ["Промо", "Спецвипуск"],
        "secret rare": ["Секретна рідкісна", "~0.5% у пакунку"],
      };

      const rawRarityName = cleanVal(meta["rarity_name"]);
      const rawRarityPerc = cleanVal(meta["rarity_percentage"]);
      const rKey = rawRarityName.toLowerCase();

      let rarityLabel = "";
      if (rKey in rarityMapUa) {
        const [uaRar, uaPct] = rarityMapUa[rKey];
        rarityLabel = `${uaRar} (${uaPct})`;
      } else if (rawRarityName) {
        const pctMatch = rawRarityPerc.match(/\(([^)]+)\)/);
        rarityLabel = pctMatch ? `${rawRarityName} (${pctMatch[1]})` : rawRarityName;
      } else {
        rarityLabel = rawRarityPerc || "Звичайна";
      }

      const foilRaw = cleanVal(meta["holo_foil_effect"]);
      const isShiny = Number(meta["is_shiny"] || 0) === 1;
      const foilParts: string[] = [];
      if (foilRaw) foilParts.push(foilRaw);
      if (isShiny) foilParts.push("✨ Shiny");
      const foilStr = foilParts.length > 0 ? `✨ ${foilParts.join(" • ")}` : "";

      // 3. Правильна дата з release_date
      const relDate = cleanVal(meta["release_date"] || meta["release_year"]);
      const dateStr = relDate ? `📅 ${relDate}` : "";

      const zoomLevels = [25, 50, 75, 100, 110, 125, 150, 175, 200];
      let savedZoom = Number(localStorage.getItem("guppy_trans_zoom") || 100);
      if (!zoomLevels.includes(savedZoom)) savedZoom = 100;

      const miniStatsHtml = `<div class="trans-bottom-grid">
        <div class="trans-mini-box price-box">${escapeHtml(priceStr)}</div>
        <div class="trans-mini-box">💎 ${escapeHtml(rarityLabel)}</div>
        ${foilStr ? `<div class="trans-mini-box foil-box">${escapeHtml(foilStr)}</div>` : ""}
        ${dateStr ? `<div class="trans-mini-box">${escapeHtml(dateStr)}</div>` : ""}
        <button id="trans-zoom-btn" class="trans-zoom-btn" type="button" title="Змінити розмір шрифту (25% - 200%)">🔍 ${savedZoom}%</button>
      </div>`;

      transBody.innerHTML = (attacksHtml + bottomHtml + flavorHtml + miniStatsHtml) || `<div class="trans-rule">Немає додаткового опису.</div>`;

      const applyPopupZoom = (pct: number) => {
        const scale = pct / 100;
        const overlay = document.querySelector(".translation-overlay") as HTMLElement | null;
        if (overlay) {
          overlay.setAttribute("data-scaled", pct !== 100 ? "true" : "false");
        }
        const rules: Array<[string, number]> = [
          [".trans-title", 11.5],
          [".trans-set-line", 10],
          [".stat-badge", 9.5],
          [".battle-pill", 9.5],
          [".trans-body", 11],
          [".trans-bottom-desc", 11],
          [".trans-flavor-text", 10.5],
          [".trans-mini-box", 10.5],
          [".trans-zoom-btn", 10.5],
        ];
        rules.forEach(([sel, basePx]) => {
          document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
            el.style.fontSize = `${(basePx * scale).toFixed(2)}px`;
          });
        });
        const btn = document.getElementById("trans-zoom-btn");
        if (btn) btn.innerText = `🔍 ${pct}%`;
        (async () => {
          if (isDesktopTauri) {
            try {
              if (!(window as any).__baseWinSize) {
                (window as any).__baseWinSize = { w: window.innerWidth, h: window.innerHeight };
              }
              const base = (window as any).__baseWinSize;
              const zScale = pct / 100;
              const maxW = Math.min(900, (window.screen?.availWidth || 1280) - 40);
              const maxH = Math.min(940, (window.screen?.availHeight || 900) - 40);
              if (localStorage.getItem("guppy_text_mode") !== "expanded") {
                const targetW = pct === 100 ? base.w : Math.min(maxW, Math.round(base.w * (1 + (zScale - 1) * 0.45)));
                const targetH = pct === 100 ? base.h : Math.min(maxH, Math.round(base.h + 150 * (zScale - 1)));
                await appWindow.setSize(new LogicalSize(targetW, targetH));
              }
            } catch {}
          }
          alignTranslationUnderCard();
          if (typeof (window as any).__syncTextOverlayMode === "function") {
            (window as any).__syncTextOverlayMode();
          }
        })();
      };

      applyPopupZoom(savedZoom);
      if (typeof (window as any).__syncTextOverlayMode === "function") {
        (window as any).__syncTextOverlayMode();
      }

      const zoomBtn = document.getElementById("trans-zoom-btn");
      if (zoomBtn) {
        zoomBtn.onclick = (ev) => {
          ev.stopPropagation();
          const curIdx = zoomLevels.indexOf(savedZoom);
          savedZoom = zoomLevels[(curIdx + 1) % zoomLevels.length];
          localStorage.setItem("guppy_trans_zoom", String(savedZoom));
          applyPopupZoom(savedZoom);
        };
      }
    }

    let rawImg = c.image_base64 || c.imageBase64 || meta["image_base64"] || meta["image_path"] || meta["image_url"] || "";
    const resolvedCardId = String(c.id || meta["id"] || "");
    const frontCacheKey = getTextureCacheKey(rawImg, { cardId: resolvedCardId, nameEn: enTitle });

    let frontTex: Texture | null = isTextureUsable(preloadedTex) ? preloadedTex : null;
    if (!frontTex) {
      try {
        if (resolvedCardId && isTauriEnv) {
          const cachedDataUrl = await invoke<string | null>("get_cached_card_image", { cardId: resolvedCardId });
          if (cachedDataUrl) rawImg = cachedDataUrl;
        }
      } catch (_) {}
      if (myGen !== renderGeneration) return;
      if (rawImg && rawImg !== "None") {
        try {
          frontTex = await loadTexture(rawImg, { cardId: resolvedCardId, nameEn: enTitle });
        } catch (err) {
          console.error("Не вдалося завантажити текстуру картки:", err);
        }
      }
    }
    if (myGen !== renderGeneration) return;

    if (frontTex) {
      try {
        const oldFront = frontSpriteContainer.removeChildren();
        for (const child of oldFront) {
          try {
            child.destroy({ children: true, texture: false, textureSource: false });
          } catch {}
        }
        activeFrontTextureKey = frontCacheKey;
        if (isTextureUsable(frontTex)) {
          touchTextureLru(frontCacheKey, frontTex);
        }
        const sprite = new Sprite(frontTex);
        sprite.anchor.set(0.5);
        sprite.width = CARD_W;
        sprite.height = CARD_H;

        const imgMask = new Graphics().roundRect(-CARD_W / 2, -CARD_H / 2, CARD_W, CARD_H, RADIUS).fill(0xffffff);
        sprite.mask = imgMask;
        frontSpriteContainer.addChild(imgMask, sprite);
      } catch (err) {
        console.error("Не вдалося відрендерити спрайт:", err);
      }
    }

    const backImg = c.back_image_base64 || c.backImageBase64;
    if (backImg && (cachedBackSrc !== backImg || !isTextureUsable(cachedBackTexture) || backSpriteContainer.children.length === 0)) {
      const backTex = await loadTexture(backImg);
      if (myGen !== renderGeneration) return;
      cachedBackTexture = backTex;
      cachedBackSrc = backImg;
      const oldBack = backSpriteContainer.removeChildren();
      for (const child of oldBack) {
        try {
          child.destroy({ children: true, texture: false, textureSource: false });
        } catch {}
      }
      const backSprite = new Sprite(backTex);
      backSprite.anchor.set(0.5);
      backSprite.width = CARD_W;
      backSprite.height = CARD_H;
      const bMask = new Graphics().roundRect(-CARD_W / 2, -CARD_H / 2, CARD_W, CARD_H, RADIUS).fill(0xffffff);
      backSprite.mask = bMask;
      backSpriteContainer.addChild(bMask, backSprite);
    }

    glare.x = -CARD_W * 2;
    gsap.to(glare, { x: CARD_W * 2, duration: 0.65, ease: "power2.out" });
    alignTranslationUnderCard();
  };

  interface CardFilterState {
    date_from: string;
    date_to: string;
    sets: string[];
    origins: string[];
    eras: string[];
    supertypes: string[];
    subtypes: string[];
    elements: string[];
    rarities: string[];
    foils: string[];
    artists: string[];
    stages: string[];
    variants: string[];
    legalities: string[];
    dex_number: string;
    game_rules: string[];
    reg_marks: string[];
    only_favorites: boolean;
    sort_by: string;
  }

  const defaultFilterState = (): CardFilterState => ({
    date_from: "",
    date_to: "",
    sets: [],
    origins: [],
    eras: [],
    supertypes: [],
    subtypes: [],
    elements: [],
    rarities: [],
    foils: [],
    artists: [],
    stages: [],
    variants: [],
    legalities: [],
    dex_number: "",
    game_rules: [],
    reg_marks: [],
    only_favorites: false,
    sort_by: "",
  });

  let activeFilter: CardFilterState = (() => {
    try {
      const raw = localStorage.getItem("guppy_card_filter");
      if (raw) return { ...defaultFilterState(), ...JSON.parse(raw) };
    } catch {}
    return defaultFilterState();
  })();

  let filterSeqIndex = 0;
  let recentShownIds: string[] = [];
  let activeDeckBrowseIds: string[] = [];
  let activeDeckBrowseIdx = 0;

  const isFilterActive = (f: CardFilterState): boolean => {
    return Boolean(
      f.date_from || f.date_to || f.only_favorites || f.sort_by || f.dex_number ||
      f.sets.length || f.origins.length || f.eras.length || f.supertypes.length || f.subtypes.length ||
      f.elements.length || f.rarities.length || f.foils.length || f.artists.length ||
      f.stages.length || f.variants.length || f.legalities.length ||
      f.game_rules.length || f.reg_marks.length
    );
  };

  const updateFilterIndicator = () => {
    const dot = document.getElementById("filter-active-dot");
    const btn = document.getElementById("btn-open-filter");
    const active = isFilterActive(activeFilter);
    if (dot) dot.classList.toggle("hidden", !active);
    if (btn) btn.style.borderColor = active ? "#38bdf8" : "";
  };
  updateFilterIndicator();

  // Додаємо кнопку зірочки в праву частину шапки вікна "Текст" (після "Базова")
  const transHeader = document.querySelector(".translation-header");
  let favBtn = document.getElementById("btn-toggle-fav") as HTMLButtonElement | null;
  if (transHeader && !favBtn) {
    favBtn = document.createElement("button");
    favBtn.id = "btn-toggle-fav";
    favBtn.type = "button";
    favBtn.className = "fav-star-btn";
    favBtn.style.marginLeft = "auto";
    favBtn.title = "Додати / прибрати з колекції";
    favBtn.innerText = "☆";
    transHeader.appendChild(favBtn);

    favBtn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      if (!currentCard?.id) return;
      try {
        const toggledId = String(currentCard.id);
        const res = await invoke<number>("toggle_favorite", { cardId: toggledId });
        const isFav = res === 1;
        if (currentCard.all_meta) currentCard.all_meta.is_favorite = res;
        if (currentCard.allMeta) currentCard.allMeta.is_favorite = res;
        currentCard.is_favorite = res;
        favBtn!.innerText = isFav ? "⭐" : "☆";
        favBtn!.classList.toggle("is-fav", isFav);

        // Синхронізуємо is_favorite у буфері наперед і прибираємо видалені з колекції картки
        for (const entry of prefetchQueue) {
          if (String(entry.card?.id || "") === toggledId) {
            if (entry.card.all_meta) entry.card.all_meta.is_favorite = res;
            if (entry.card.allMeta) entry.card.allMeta.is_favorite = res;
            entry.card.is_favorite = res;
          }
        }
        if (activeFilter.only_favorites && !isFav) {
          prefetchQueue = prefetchQueue.filter((entry) => {
            const entryId = String(entry.card?.id || "");
            const meta = entry.card?.all_meta || entry.card?.allMeta || {};
            const entryFav = Number(meta.is_favorite ?? entry.card?.is_favorite ?? 0) === 1;
            return entryId !== toggledId && entryFav;
          });
          syncProtectedKeys();
          schedulePrefetchTopUp(20);
        }
      } catch (err) {
        console.error("Помилка toggle_favorite:", err);
      }
    });
  }

  // Синхронізація стану зірочки при рендері будь-якої картки
  const syncFavoriteStar = () => {
    if (!favBtn || !currentCard) return;
    const headerEl = document.querySelector(".translation-header");
    const badgesWrap = headerEl?.querySelector(".trans-badges-wrap") || headerEl?.lastElementChild;
    if (badgesWrap && badgesWrap.classList?.contains("trans-badges-wrap")) {
      badgesWrap.appendChild(favBtn);
      favBtn.style.marginLeft = "2px";
    } else if (headerEl) {
      headerEl.appendChild(favBtn);
    }
    const meta = currentCard.all_meta || currentCard.allMeta || {};
    const isFav = Number(meta.is_favorite ?? currentCard.is_favorite ?? 0) === 1;
    favBtn.innerText = isFav ? "⭐" : "☆";
    favBtn.classList.toggle("is-fav", isFav);
  };

  const LOOKAHEAD_BUFFER_SIZE = 4; // Тримаємо 4 наступні картки завантаженими й декодованими наперед
  type PrefetchMode = "deck" | "filter" | "random";
  interface PrefetchEntry {
    card: any;
    cacheKey: string;
    signature: string;
    mode: PrefetchMode;
    deckIdx?: number;
    texPromise: Promise<Texture>;
  }

  let prefetchQueue: PrefetchEntry[] = [];
  let prefetchSignature = "";
  let prefetching = false;
  let prefetchTimer: number | null = null;

  const syncProtectedKeys = () => {
    protectedTextureKeys.clear();
    for (const item of prefetchQueue) {
      if (item.cacheKey) protectedTextureKeys.add(item.cacheKey);
    }
  };

  const clearPrefetchQueue = () => {
    prefetchQueue = [];
    protectedTextureKeys.clear();
  };

  const getFilterSignature = (): string => {
    if (activeDeckBrowseIds.length > 0) {
      return `deck:${activeDeckBrowseIds.join(",")}`;
    }
    if (isFilterActive(activeFilter)) {
      return `filter:${JSON.stringify(activeFilter)}`;
    }
    return "all";
  };

  const ensureDeckBrowseBadge = (): HTMLButtonElement | null => {
    let pill = document.getElementById("deck-browse-pill") as HTMLButtonElement | null;
    if (pill) return pill;
    const host = document.querySelector(".search-box") || document.getElementById("hud-shell");
    if (!host) return null;
    pill = document.createElement("button");
    pill.id = "deck-browse-pill";
    pill.type = "button";
    pill.className = "action-btn";
    pill.style.cssText =
      "display:none; padding:0 7px; height:26px; font-size:10.5px; font-weight:600; border-color:rgba(250,204,21,0.65); background:rgba(250,204,21,0.16); color:#fde047; flex-shrink:0;";
    pill.title = "Активний режим перегляду колоди — натисніть ✕, щоб вийти";
    pill.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      exitDeckBrowseMode();
    });
    host.appendChild(pill);
    return pill;
  };

  const updateDeckBrowseBadge = () => {
    const pill = ensureDeckBrowseBadge();
    if (!pill) return;
    const wasVisible = pill.style.display !== "none";
    if (activeDeckBrowseIds.length > 0) {
      pill.textContent = `🎴 Колода (${activeDeckBrowseIds.length}) ✕`;
      pill.style.display = "inline-flex";
    } else {
      pill.style.display = "none";
    }
    const nowVisible = pill.style.display !== "none";
    if (wasVisible !== nowVisible) {
      resetToCenter();
    }
  };

  const exitDeckBrowseMode = () => {
    const hadDeck = activeDeckBrowseIds.length > 0;
    activeDeckBrowseIds = [];
    activeDeckBrowseIdx = 0;
    if (hadDeck) {
      clearPrefetchQueue();
      prefetchSignature = getFilterSignature();
      schedulePrefetchTopUp(20);
    }
    updateDeckBrowseBadge();
  };

  const getCardPreviewMeta = (card: any) => {
    const meta = card?.all_meta || card?.allMeta || {};
    const rawImg = card?.image_base64 || card?.imageBase64 || meta["image_base64"] || meta["image_path"] || meta["image_url"] || "";
    const resolvedCardId = String(card?.id || meta["id"] || "");
    const enTitle = String(card?.name_en || card?.nameEn || "").trim();
    const cacheKey = getTextureCacheKey(rawImg, { cardId: resolvedCardId, nameEn: enTitle });
    return { rawImg, resolvedCardId, enTitle, cacheKey };
  };

  const preloadCardTexture = async (card: any): Promise<Texture> => {
    try {
      let { rawImg, resolvedCardId, enTitle } = getCardPreviewMeta(card);
      if (resolvedCardId && isTauriEnv) {
        try {
          const cachedDataUrl = await invoke<string | null>("get_cached_card_image", { cardId: resolvedCardId });
          if (cachedDataUrl) rawImg = cachedDataUrl;
        } catch {}
      }
      if (!rawImg || rawImg === "None") return Texture.EMPTY;
      return await loadTexture(rawImg, { cardId: resolvedCardId, nameEn: enTitle });
    } catch {
      return Texture.EMPTY;
    }
  };

  const topUpPrefetchQueue = async () => {
    if (prefetching) return;
    prefetching = true;
    const sig = getFilterSignature();
    try {
      if (sig !== prefetchSignature) {
        clearPrefetchQueue();
        prefetchSignature = sig;
      }

      const mode: PrefetchMode =
        activeDeckBrowseIds.length > 0 ? "deck" : isFilterActive(activeFilter) ? "filter" : "random";
      const targetSize =
        mode === "deck" ? Math.min(LOOKAHEAD_BUFFER_SIZE, activeDeckBrowseIds.length) : LOOKAHEAD_BUFFER_SIZE;

      while (prefetchQueue.length < targetSize) {
        if (getFilterSignature() !== sig) break;

        let card: any = null;
        let deckIdx: number | undefined;

        if (mode === "deck") {
          deckIdx = (activeDeckBrowseIdx + prefetchQueue.length) % activeDeckBrowseIds.length;
          const nextId = activeDeckBrowseIds[deckIdx];
          card = await invoke<any>("get_card_by_id", { cardId: nextId });
        } else {
          const excludeSet = new Set<string>(recentShownIds);
          if (currentCard?.id) excludeSet.add(String(currentCard.id));
          for (const item of prefetchQueue) {
            if (item.card?.id) excludeSet.add(String(item.card.id));
          }
          const excludeIds = Array.from(excludeSet);

          if (mode === "filter") {
            const seqIdx = filterSeqIndex + prefetchQueue.length;
            try {
              card = await invoke<any>("get_filtered_card", {
                filter: activeFilter,
                seqIndex: seqIdx,
                excludeIds,
              });
            } catch {
              const minimalExclude = prefetchQueue.length > 0
                ? prefetchQueue.map((item) => String(item.card?.id || "")).filter(Boolean)
                : currentCard?.id
                  ? [String(currentCard.id)]
                  : [];
              try {
                card = await invoke<any>("get_filtered_card", {
                  filter: activeFilter,
                  seqIndex: seqIdx,
                  excludeIds: minimalExclude,
                });
              } catch {
                break;
              }
            }
          } else {
            card = await invoke<any>("get_random_card", { excludeIds });
          }
        }

        if (!card || getFilterSignature() !== sig) break;

        const { cacheKey } = getCardPreviewMeta(card);
        const texPromise = preloadCardTexture(card);
        prefetchQueue.push({ card, cacheKey, signature: sig, mode, deckIdx, texPromise });
        syncProtectedKeys();
      }
    } catch {
      // Фоновий буфер не повинен переривати основний UI
    } finally {
      prefetching = false;
      if (getFilterSignature() !== sig) {
        schedulePrefetchTopUp(20);
      }
    }
  };

  const schedulePrefetchTopUp = (delayMs = 35) => {
    if (prefetchTimer !== null) {
      window.clearTimeout(prefetchTimer);
    }
    prefetchTimer = window.setTimeout(() => {
      prefetchTimer = null;
      void topUpPrefetchQueue();
    }, delayMs);
  };

  (window as any).__guppyPrefetchStatus = () => ({
    buffered: prefetchQueue.length,
    texturesCached: textureLruCache.size,
    maxTextures: MAX_TEXTURE_CACHE,
    lookahead: LOOKAHEAD_BUFFER_SIZE,
  });

  const origRender = renderCardData;
  const renderWithFav = async (c: any, preloadedTex?: Texture) => {
    await origRender(c, preloadedTex);
    syncFavoriteStar();
    if (document.documentElement.classList.contains("web-expanded-page") && window.scrollY > 0) {
      window.scrollTo(0, 0);
    }
    schedulePrefetchTopUp();
  };

  let loadRandomGeneration = 0;

  const loadRandom = async () => {
    const myLoadGen = ++loadRandomGeneration;
    try {
      const sig = getFilterSignature();
      if (sig !== prefetchSignature) {
        clearPrefetchQueue();
        prefetchSignature = sig;
      }

      if (prefetchQueue.length > 0) {
        const nextEntry = prefetchQueue.shift()!;
        syncProtectedKeys();

        const deckAligned =
          nextEntry.mode !== "deck" ||
          (activeDeckBrowseIds.length > 0 &&
            nextEntry.deckIdx === activeDeckBrowseIdx % activeDeckBrowseIds.length);

        if (nextEntry.signature === sig && deckAligned && nextEntry.card) {
          if (nextEntry.mode === "deck") {
            activeDeckBrowseIdx = (activeDeckBrowseIdx + 1) % activeDeckBrowseIds.length;
          } else {
            if (currentCard?.id && !recentShownIds.includes(currentCard.id)) {
              recentShownIds.push(currentCard.id);
            }
            if (nextEntry.mode === "filter") {
              filterSeqIndex += 1;
            }
            if (nextEntry.card?.id && !recentShownIds.includes(nextEntry.card.id)) {
              recentShownIds.push(nextEntry.card.id);
            }
            if (recentShownIds.length > 60) {
              recentShownIds = recentShownIds.slice(-60);
            }
          }

          const preloadedTex = await nextEntry.texPromise;
          if (myLoadGen !== loadRandomGeneration) return;
          await renderWithFav(nextEntry.card, preloadedTex);
          return;
        }
      }

      if (activeDeckBrowseIds.length > 0) {
        const nextId = activeDeckBrowseIds[activeDeckBrowseIdx % activeDeckBrowseIds.length];
        activeDeckBrowseIdx = (activeDeckBrowseIdx + 1) % activeDeckBrowseIds.length;
        const card = await invoke<any>("get_card_by_id", { cardId: nextId });
        await renderWithFav(card);
        return;
      }

      if (currentCard?.id && !recentShownIds.includes(currentCard.id)) {
        recentShownIds.push(currentCard.id);
      }
      if (recentShownIds.length > 60) {
        recentShownIds = recentShownIds.slice(-60);
      }

      if (isFilterActive(activeFilter)) {
        let card: any;
        try {
          card = await invoke<any>("get_filtered_card", {
            filter: activeFilter,
            seqIndex: filterSeqIndex,
            excludeIds: recentShownIds,
          });
        } catch {
          // Усі картки з цього фільтра вже показали по колу — починаємо нове коло без поточної
          const lastId = currentCard?.id ? [currentCard.id] : [];
          recentShownIds = [...lastId];
          card = await invoke<any>("get_filtered_card", {
            filter: activeFilter,
            seqIndex: filterSeqIndex,
            excludeIds: lastId,
          });
        }
        filterSeqIndex += 1;
        if (card?.id) recentShownIds.push(card.id);
        await renderWithFav(card);
      } else {
        const card = await invoke<any>("get_random_card", {
          excludeIds: recentShownIds,
        });
        if (card?.id) recentShownIds.push(card.id);
        await renderWithFav(card);
      }
    } catch (e) {
      console.warn("Фільтр не знайшов карток або помилка:", e);
      const tTitle = document.getElementById("trans-title");
      const tBody = document.getElementById("trans-body");
      if (tTitle) tTitle.innerText = "Карток не знайдено";
      if (tBody) tBody.innerHTML = `<div class="trans-rule">За обраними фільтрами немає карток. Натисніть 🌪️ і очистіть фільтри.</div>`;
    }
  };

  document.getElementById("btn-next-card")?.addEventListener("click", loadRandom);

  // 3-режимний стан вікна перекладу: "normal" -> "expanded" (🔒) -> "hidden"
  type TextOverlayMode = "normal" | "expanded" | "hidden";
  let textOverlayMode: TextOverlayMode = (localStorage.getItem("guppy_text_mode") as TextOverlayMode) || "normal";

  const setWebExpandedPageMode = (enabled: boolean) => {
    const active = Boolean(enabled && !isDesktopTauri);
    const wasActive = document.documentElement.classList.contains("web-expanded-page");
    document.documentElement.classList.toggle("web-expanded-page", active);
    document.body.classList.toggle("web-expanded-page", active);
    if (!active) {
      document.body.style.minHeight = "";
      if (wasActive && window.scrollY > 0) {
        window.scrollTo(0, 0);
      }
    }
  };

  const adjustWindowForTextMode = async () => {
    const btn = document.getElementById("btn-toggle-info");
    if (textOverlayMode === "hidden") {
      transOverlay.classList.add("hidden");
      transOverlay.classList.remove("is-expanded-locked");
      setWebExpandedPageMode(false);
      if (btn) {
        btn.innerHTML = "📜 Текст";
        btn.classList.remove("is-pinned");
        btn.title = "Режим 1/3: Показати текст (звичайний)";
      }
      if (isDesktopTauri) {
        try {
          const base = (window as any).__baseWinSize;
          if (base) {
            await appWindow.setSize(new LogicalSize(base.w, base.h));
          }
        } catch {}
      }
      resetToCenter();
      return;
    }

    transOverlay.classList.remove("hidden");

    if (textOverlayMode === "normal") {
      transOverlay.classList.remove("is-expanded-locked");
      setWebExpandedPageMode(false);
      if (btn) {
        btn.innerHTML = "📜 Текст";
        btn.classList.remove("is-pinned");
        btn.title = "Режим 2/3: Розгорнути весь текст на всю сторінку без прокручування в вікні";
      }
      if (isDesktopTauri) {
        try {
          const base = (window as any).__baseWinSize;
          if (base) {
            await appWindow.setSize(new LogicalSize(base.w, base.h));
          }
        } catch {}
      }
      resetToCenter();
      return;
    }

    // Режим "expanded" (🔒 Текст): розгортаємо весь текст без внутрішнього скролу на всю сторінку сайту
    transOverlay.classList.add("is-expanded-locked");
    setWebExpandedPageMode(true);
    if (btn) {
      btn.innerHTML = "🔒 Текст";
      btn.classList.add("is-pinned");
      btn.title = "Режим 3/3: Приховати вікно тексту";
    }
    resetToCenter();

    const fitExpandedWindow = async () => {
      if (textOverlayMode !== "expanded") return;
      alignTranslationUnderCard();
      if (!isDesktopTauri) return;
      try {
        if (!(window as any).__baseWinSize) {
          (window as any).__baseWinSize = { w: window.innerWidth, h: window.innerHeight };
        }
        const rect = transOverlay.getBoundingClientRect();
        const fullOverlayHeight = Math.max(rect.height, transOverlay.scrollHeight, transOverlay.offsetHeight);
        const neededWinH = Math.ceil(rect.top + fullOverlayHeight + 22);
        const maxScreenH = (window.screen?.availHeight || 1080) - 16;
        const targetW = Math.max((window as any).__baseWinSize.w, Math.ceil(rect.right + 16), window.innerWidth);
        const targetH = Math.max((window as any).__baseWinSize.h, Math.min(maxScreenH, neededWinH));
        await appWindow.setSize(new LogicalSize(targetW, targetH));
      } catch {}
    };

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        fitExpandedWindow();
      });
    });
    setTimeout(fitExpandedWindow, 80);
  };


  if (isDesktopTauri && !(window as any).__transResizeObserver) {
    const ro = new ResizeObserver(() => {
      if (localStorage.getItem("guppy_text_mode") === "expanded" && typeof (window as any).__syncTextOverlayMode === "function") {
        (window as any).__syncTextOverlayMode();
      }
    });
    ro.observe(transOverlay);
    (window as any).__transResizeObserver = ro;
  }

  (window as any).__syncTextOverlayMode = adjustWindowForTextMode;

  document.getElementById("btn-toggle-info")?.addEventListener("click", () => {
    if (textOverlayMode === "normal") {
      textOverlayMode = "expanded";
    } else if (textOverlayMode === "expanded") {
      textOverlayMode = "hidden";
    } else {
      textOverlayMode = "normal";
    }
    localStorage.setItem("guppy_text_mode", textOverlayMode);
    adjustWindowForTextMode();
  });

  // Застосовуємо збережений режим при старті
  setTimeout(() => adjustWindowForTextMode(), 150);

  // ==========================================
  // КНОПКА ℹ️ ІНФО (МОДАЛЬНЕ ВІКНО)
  // ==========================================
  const modal = document.getElementById("full-info-modal")!;
  const modalTitle = document.getElementById("modal-card-title")!;
  const modalContent = document.getElementById("modal-content")!;
  document.getElementById("btn-close-modal")?.addEventListener("click", () => modal.classList.add("hidden"));
  modal.addEventListener("click", (e) => { if (e.target === modal) modal.classList.add("hidden"); });

  const TYPE_EFFECTIVENESS: Record<string, { strong: string; weak: string }> = {
    "Трава": { strong: "💧 Вода, 🥊 Бій / Земля", weak: "🔥 Вогонь" },
    "Grass": { strong: "💧 Вода, 🥊 Бій / Земля", weak: "🔥 Вогонь" },
    "Вогонь": { strong: "🌿 Трава, ⚙️ Метал", weak: "💧 Вода" },
    "Fire": { strong: "🌿 Трава, ⚙️ Метал", weak: "💧 Вода" },
    "Вода": { strong: "🔥 Вогонь, 🥊 Бій / Земля", weak: "⚡ Електрика, 🌿 Трава" },
    "Water": { strong: "🔥 Вогонь, 🥊 Бій / Земля", weak: "⚡ Електрика, 🌿 Трава" },
    "Електрика": { strong: "💧 Вода, 🕊️ Безбарвні / Літаючі", weak: "🥊 Бій / Земля" },
    "Lightning": { strong: "💧 Вода, 🕊️ Безбарвні / Літаючі", weak: "🥊 Бій / Земля" },
    "Психіка": { strong: "🥊 Бій, ☠️ Отруйні", weak: "🌑 Темрява, 🔮 Психіка" },
    "Psychic": { strong: "🥊 Бій, ☠️ Отруйні", weak: "🌑 Темрява, 🔮 Психіка" },
    "Бій": { strong: "⭐ Безбарвні, 🌑 Темрява, ⚡ Електрика", weak: "🔮 Психіка, 🌿 Трава" },
    "Fighting": { strong: "⭐ Безбарвні, 🌑 Темрява, ⚡ Електрика", weak: "🔮 Психіка, 🌿 Трава" },
    "Темрява": { strong: "🔮 Психіка", weak: "🌿 Трава / Жуки, 🥊 Бій" },
    "Darkness": { strong: "🔮 Психіка", weak: "🌿 Трава / Жуки, 🥊 Бій" },
    "Метал": { strong: "💧 Вода / Лід, ✨ Фея", weak: "🔥 Вогонь" },
    "Metal": { strong: "💧 Вода / Лід, ✨ Фея", weak: "🔥 Вогонь" },
    "Фея": { strong: "🐉 Дракон, 🌑 Темрява, 🥊 Бій", weak: "⚙️ Метал" },
    "Fairy": { strong: "🐉 Дракон, 🌑 Темрява, 🥊 Бій", weak: "⚙️ Метал" },
    "Дракон": { strong: "🐉 Дракон", weak: "✨ Фея, 🐉 Дракон" },
    "Dragon": { strong: "🐉 Дракон", weak: "✨ Фея, 🐉 Дракон" },
    "Безбарвний": { strong: "Універсальна атака (без бонусу ×2)", weak: "🥊 Бій або ⚡ Електрика" },
    "Colorless": { strong: "Універсальна атака (без бонусу ×2)", weak: "🥊 Бій або ⚡ Електрика" },
  };

  document.getElementById("btn-full-modal")?.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!currentCard) return;

    const c = currentCard;
    const meta = c.all_meta || c.allMeta || {};
    const name = c.name_uk || c.nameUk || c.name_en || c.nameEn || c.id;
    modalTitle.innerText = `Метадані • ${c.id} (${name})`;

    const modalHeader = modalTitle.parentElement;
    if (modalHeader) {
      let actionsWrap = modalHeader.querySelector(".modal-header-actions") as HTMLElement | null;
      const closeBtn = document.getElementById("btn-close-modal");
      if (!actionsWrap && closeBtn) {
        actionsWrap = document.createElement("div");
        actionsWrap.className = "modal-header-actions";
        closeBtn.parentNode?.insertBefore(actionsWrap, closeBtn);
        actionsWrap.appendChild(closeBtn);
      }

      let mZoomBtn = document.getElementById("modal-zoom-btn") as HTMLButtonElement | null;
      if (!mZoomBtn && actionsWrap && closeBtn) {
        mZoomBtn = document.createElement("button");
        mZoomBtn.id = "modal-zoom-btn";
        mZoomBtn.type = "button";
        mZoomBtn.className = "modal-zoom-btn";
        mZoomBtn.title = "Змінити розмір шрифту (25% - 200%)";
        actionsWrap.insertBefore(mZoomBtn, closeBtn);
      }

      const zoomLevels = [25, 50, 75, 100, 110, 125, 150, 175, 200];
      let mZoom = Number(localStorage.getItem("guppy_modal_zoom") || localStorage.getItem("guppy_trans_zoom") || 100);
      if (!zoomLevels.includes(mZoom)) mZoom = 100;

      const resizeTauriWindowForZoom = async (pct: number) => {
        if (!isDesktopTauri) return;
        try {
          if (!(window as any).__baseWinSize) {
            (window as any).__baseWinSize = { w: window.innerWidth, h: window.innerHeight };
          }
          const base = (window as any).__baseWinSize;
          const scale = pct / 100;
          const maxW = Math.min(960, (window.screen?.availWidth || 1280) - 40);
          const maxH = Math.min(920, (window.screen?.availHeight || 900) - 40);
          const newW = pct === 100 ? base.w : (pct < 100 ? Math.max(220, Math.round(base.w * scale)) : Math.min(maxW, Math.max(base.w, Math.round(520 * scale + 40))));
          const newH = pct === 100 ? base.h : (pct < 100 ? Math.max(180, Math.round(base.h * scale)) : Math.min(maxH, Math.max(base.h, Math.round(base.h * (1 + (scale - 1) * 0.35)))));
          await appWindow.setSize(new LogicalSize(newW, newH));
        } catch (err) {
          console.warn("Не вдалося змінити розмір вікна:", err);
        }
      };

      const applyModalZoom = async (pct: number) => {
        await resizeTauriWindowForZoom(pct);
        const scale = pct / 100;
        const modalCard = modal.querySelector(".modal-card") as HTMLElement | null;
        if (modalCard) {
          const targetW = Math.min(Math.round(window.innerWidth * 0.96), Math.round(520 * scale));
          const targetMaxH = pct > 100 ? "94vh" : "86vh";
          modalCard.style.maxWidth = `${targetW}px`;
          modalCard.style.width = `${targetW}px`;
          modalCard.style.maxHeight = targetMaxH;
        }
        const gridEl = modalContent.querySelector(".meta-grid") as HTMLElement | null;
        if (gridEl) {
          gridEl.style.gridTemplateColumns = (pct >= 150 || window.innerWidth <= 640) ? "1fr" : "1fr 1fr";
          gridEl.style.gap = `${Math.round(8 * scale)}px`;
        }
        modalTitle.style.fontSize = `${(13 * scale).toFixed(2)}px`;
        modalContent.style.fontSize = `${(11.5 * scale).toFixed(2)}px`;
        modalContent.style.padding = `${Math.round(14 * Math.min(scale, 1.4))}px`;
        modalContent.querySelectorAll<HTMLElement>(".meta-item").forEach((el) => {
          el.style.padding = `${Math.round(7 * scale)}px ${Math.round(10 * scale)}px`;
        });
        modalContent.querySelectorAll<HTMLElement>(".meta-label").forEach((el) => {
          el.style.fontSize = `${(10 * scale).toFixed(2)}px`;
        });
        modalContent.querySelectorAll<HTMLElement>(".meta-value").forEach((el) => {
          el.style.fontSize = `${(11.5 * scale).toFixed(2)}px`;
        });
        if (mZoomBtn) mZoomBtn.innerText = `🔍 ${pct}%`;
      };

      if (mZoomBtn) {
        mZoomBtn.onclick = (ev) => {
          ev.stopPropagation();
          const idx = zoomLevels.indexOf(mZoom);
          mZoom = zoomLevels[(idx + 1) % zoomLevels.length];
          localStorage.setItem("guppy_modal_zoom", String(mZoom));
          applyModalZoom(mZoom);
        };
      }

      const fieldLabels: Array<[string, string, boolean?]> = [
        ["name_uk", "Назва (укр.)"],
        ["name_en", "Назва (англ.)"],
        ["set_name_ua", "Сет (укр.)"],
        ["set_name_en", "Сет (англ.)"],
        ["origin_event_ua", "Походження / Івент"],
        ["card_number", "Номер у сеті"],
        ["set_total_cards", "Всього карток у сеті"],
        ["supertype", "Категорія"],
        ["card_subtype_ua", "Підтип"],
        ["hp", "Здоров'я (HP)"],
        ["primary_element", "Стихія"],
        ["weaknesses_str", "Слабкість"],
        ["resistances_str", "Опір"],
        ["retreat_cost", "Вартість відступу"],
        ["regulation_mark", "Маркування регуляції"],
        ["artist", "Ілюстратор"],
        ["price_estimate_2026_uah", "Ціна (грн)"],
        ["market_price_2026", "Ринкова ціна (USD)"],
        ["rarity_name", "Рідкість"],
        ["rarity_percentage", "Шанс випадіння"],
        ["holo_foil_effect", "Фольгування"],
        ["release_date", "Дата випуску"],
        ["season_era", "Ера / Сезон"],
        ["rules_summary", "Правила та здібності", true],
        ["flavor_text_uk", "Опис з Покедексу", true],
      ];


      const uaElemMap: Record<string, string> = {
        Grass: "Трава", Fire: "Вогонь", Water: "Вода", Lightning: "Електрика",
        Psychic: "Психіка", Fighting: "Бій", Darkness: "Темрява", Metal: "Метал",
        Fairy: "Фея", Dragon: "Дракон", Colorless: "Безбарвний",
        "Pokémon": "Покемон", "Trainer": "Тренер", "Energy": "Енергія"
      };
      const translateMetaVal = (s: string) =>
        s.replace(/\b(Grass|Fire|Water|Lightning|Psychic|Fighting|Darkness|Metal|Fairy|Dragon|Colorless|Pokémon|Trainer|Energy)\b/g, (m) => uaElemMap[m] || m);

      let itemsHtml = "";
      for (const [key, label, fullWidth] of fieldLabels) {
        let val = meta[key] ?? c[key];
        if (val === null || val === undefined) continue;
        let strVal = String(val).trim();
        if (!strVal || strVal === "None" || strVal === "null") continue;
        if (key === "rules_summary") {
          strVal = strVal.replace(RULES_SUMMARY_HEADER_RE, "").trim();
          if (!strVal) continue;
        }
        if (key === "price_estimate_2026_uah") strVal = `${strVal} грн`;
        if (key === "market_price_2026") strVal = `${strVal} USD`;
        strVal = translateMetaVal(strVal);

        itemsHtml += `
          <div class="meta-item${fullWidth ? " full-width" : ""}">
            <div class="meta-label">${escapeHtml(label)}</div>
            <div class="meta-value">${escapeHtml(strVal)}</div>
          </div>
        `;
      }

      if (Number(meta["is_shiny"] || 0) === 1) {
        itemsHtml += `
          <div class="meta-item">
            <div class="meta-label">Особливість</div>
            <div class="meta-value"><span class="badge-highlight">✨ Shiny</span></div>
          </div>
        `;
      }

      // Отримуємо еволюційний ланцюжок із бази
      let evoChain: string[] = [];
      try {
        evoChain = await invoke<string[]>("get_evolution_chain", { cardId: c.id });
      } catch {}

      let extraKnowledgeHtml = "";

      // 1. Еволюція (наприклад: Еволюція 2/3: Бульбазавр → Івізавр → Венузавр)
      const stageVal = String(meta["stage"] || c["stage"] || "").trim();
      const levelVal = String(meta["level"] || c["level"] || "").trim();
      if (evoChain.length > 1) {
        const curNameUk = String(meta["name_uk"] || c["name_uk"] || "").toLowerCase();
        const curNameEn = String(meta["name_en"] || c["name_en"] || "").toLowerCase();
        let posIdx = evoChain.findIndex((item) => {
          const low = item.toLowerCase();
          return (curNameUk && low.includes(curNameUk)) || (curNameEn && low.includes(curNameEn));
        });
        if (posIdx === -1) posIdx = 0;
        const highlightedChain = evoChain
          .map((step, idx) => (idx === posIdx ? `<strong style="color:#fde047;">${escapeHtml(step)}</strong>` : escapeHtml(step)))
          .join(" → ");
        extraKnowledgeHtml += `
          <div class="meta-item full-width" style="border-left: 3px solid #38bdf8;">
            <div class="meta-label">🧬 Еволюція (${posIdx + 1}/${evoChain.length})${stageVal ? ` • ${escapeHtml(stageVal)}` : ""}${levelVal ? ` • Рівень ${escapeHtml(levelVal)}` : ""}</div>
            <div class="meta-value">${highlightedChain}</div>
          </div>
        `;
      } else if (stageVal || levelVal) {
        extraKnowledgeHtml += `
          <div class="meta-item">
            <div class="meta-label">🧬 Стадія / Рівень</div>
            <div class="meta-value">${escapeHtml([stageVal, levelVal ? `LV.${levelVal}` : ""].filter(Boolean).join(" • "))}</div>
          </div>
        `;
      }

      // 2. Бойова ефективність та вразливість стихії
      const elem = String(meta["primary_element"] || c["primary_element"] || "").trim();
      const weakCard = String(meta["weaknesses_str"] || c["weaknesses_str"] || "").trim();
      const resistCard = String(meta["resistances_str"] || c["resistances_str"] || "").trim();
      const effInfo = TYPE_EFFECTIVENESS[elem];
      if (effInfo || (weakCard && weakCard !== "Немає")) {
        const strongTxt = effInfo ? effInfo.strong : "Залежить від типу атаки";
        const weakTxt = weakCard && weakCard !== "Немає" ? `${weakCard}${effInfo ? ` (типова для стихії: ${effInfo.weak})` : ""}` : (effInfo ? effInfo.weak : "Немає");
        const resistTxt = resistCard && resistCard !== "Немає" ? resistCard : "Немає";
        extraKnowledgeHtml += `
          <div class="meta-item full-width" style="border-left: 3px solid #f97316;">
            <div class="meta-label">⚔️ Бойова матриця стихії (${escapeHtml(elem || "Не вказано")})</div>
            <div class="meta-value" style="line-height:1.5;">
              <div>🟢 <strong>Ефективний проти:</strong> ${escapeHtml(strongTxt)}</div>
              <div>🔴 <strong>Вразливий проти:</strong> ${escapeHtml(weakTxt)}</div>
              <div>🔵 <strong>Опір (стійкість):</strong> ${escapeHtml(resistTxt)}</div>
            </div>
          </div>
        `;
      }

      // 3. Номер Національного Покедексу
      try {
        const dexArr = JSON.parse(String(meta["pokedex_numbers_json"] || "[]"));
        if (Array.isArray(dexArr) && dexArr.length > 0) {
          extraKnowledgeHtml += `
            <div class="meta-item">
              <div class="meta-label">📖 Національний Покедекс</div>
              <div class="meta-value">${escapeHtml(dexArr.map((n: number) => `#${String(n).padStart(3, "0")}`).join(", "))}</div>
            </div>
          `;
        }
      } catch {}

      // 4. Варіанти друку (Normal, Holo, Reverse, 1st Edition, W Promo)
      try {
        const vars = JSON.parse(String(meta["variants_json"] || "{}"));
        const varLabels: string[] = [];
        if (vars.normal) varLabels.push("Звичайна (Normal)");
        if (vars.holo) varLabels.push("Голографічна (Holo)");
        if (vars.reverse) varLabels.push("Реверс-голо (Reverse)");
        if (vars.firstEdition) varLabels.push("1-ше видання (1st Edition)");
        if (vars.wPromo) varLabels.push("Промо W (W-Stamp)");
        if (varLabels.length > 0) {
          extraKnowledgeHtml += `
            <div class="meta-item full-width">
              <div class="meta-label">🖨️ Доступні варіанти друку</div>
              <div class="meta-value">${escapeHtml(varLabels.join(" • "))}</div>
            </div>
          `;
        }
      } catch {}

      // 5. Легальність у форматах (Standard, Expanded, Unlimited)
      try {
        const leg = JSON.parse(String(meta["legalities_json"] || "{}"));
        const legParts: string[] = [];
        const checkLeg = (v: any) => v === true || String(v).toLowerCase() === "legal";
        if ("standard" in leg) legParts.push(`Standard: ${checkLeg(leg.standard) ? "✅ Дозволена в турнірах" : "🕰️ Поза ротацією"}`);
        if ("expanded" in leg) legParts.push(`Expanded: ${checkLeg(leg.expanded) ? "✅ Дозволена в турнірах" : "🕰️ Поза ротацією"}`);
        if ("unlimited" in leg) legParts.push(`Unlimited: ${checkLeg(leg.unlimited) ? "✅ Дозволена в турнірах" : "🕰️ Поза ротацією"}`);
        if (legParts.length > 0) {
          extraKnowledgeHtml += `
            <div class="meta-item full-width">
              <div class="meta-label">⚖️ Турнірна легальність</div>
              <div class="meta-value">${escapeHtml(legParts.join("  |  "))}</div>
            </div>
          `;
        }
      } catch {}

      // 6. Древня риса (Ancient Trait)
      try {
        const anc = JSON.parse(String(meta["ancient_trait_json"] || "{}"));
        if (anc && anc.name) {
          extraKnowledgeHtml += `
            <div class="meta-item full-width" style="border-left: 3px solid #a855f7;">
              <div class="meta-label">🏛️ Древня риса (${escapeHtml(anc.name)})</div>
              <div class="meta-value">${escapeHtml(anc.text || "")}</div>
            </div>
          `;
        }
      } catch {}

      // 7. Деталізовані ринкові ціни по варіантах друку
      try {
        const prc = JSON.parse(String(meta["prices_detailed_json"] || "{}"));
        const root = prc.tcgdex_pricing || prc;
        const priceLines: string[] = [];
        if (root.tcgplayer && typeof root.tcgplayer === "object") {
          for (const [vKey, vObj] of Object.entries(root.tcgplayer as Record<string, any>)) {
            const mkt =
              vObj?.market ??
              vObj?.marketPrice ??
              vObj?.mid ??
              vObj?.midPrice ??
              vObj?.low ??
              vObj?.lowPrice;
            if (mkt && Number(mkt) > 0) {
              priceLines.push(`TCGplayer (${vKey}): $${Number(mkt).toFixed(2)}`);
            }
          }
        }
        if (root.cardmarket && typeof root.cardmarket === "object") {
          const avg = root.cardmarket.averageSellPrice ?? root.cardmarket.avg;
          const trend = root.cardmarket.trendPrice ?? root.cardmarket.trend;
          if (avg && Number(avg) > 0) {
            priceLines.push(`Cardmarket (середня): €${Number(avg).toFixed(2)}`);
          } else if (trend && Number(trend) > 0) {
            priceLines.push(`Cardmarket (тренд): €${Number(trend).toFixed(2)}`);
          }
        }
        if (priceLines.length > 0) {
          extraKnowledgeHtml += `
            <div class="meta-item full-width">
              <div class="meta-label">📈 Ринкові котирування за варіантами друку</div>
              <div class="meta-value">${escapeHtml(priceLines.join(" • "))}</div>
            </div>
          `;
        }
      } catch {}

      modalContent.innerHTML = `<div class="meta-grid">${extraKnowledgeHtml}${itemsHtml || "<p>Метадані відсутні</p>"}</div>`;
      applyModalZoom(mZoom);
    }

    modal.classList.remove("hidden");
  });

  // Переворот картки по кліку
  cardRoot.on("pointerdown", () => {
    const w = window as any;
    if (w.__guppyIsFlipping) return;
    w.__guppyIsFlipping = true;
    gsap.to(cardRoot.scale, {
      x: 0,
      duration: 0.16,
      onComplete: () => {
        isFlipped = !isFlipped;
        frontContainer.visible = !isFlipped;
        backContainer.visible = isFlipped;
        gsap.to(cardRoot.scale, {
          x: cardRoot.scale.y,
          duration: 0.22,
          ease: "back.out(1.4)",
          onComplete: () => {
            w.__guppyIsFlipping = false;
            alignTranslationUnderCard();
          },
        });
      },
    });
  });

  // ==========================================
  // ПОШУК КАРТОК (БЕЗВІДМОВНИЙ)
  // ==========================================
  const searchInput = document.getElementById("search-input") as HTMLInputElement;
  const searchDropdown = document.getElementById("search-results") as HTMLDivElement;
  let searchGeneration = 0;

  const handleSearch = async () => {
    const myGen = ++searchGeneration;
    const val = searchInput.value.trim();
    if (val.length < 1 && !isFilterActive(activeFilter)) {
      searchDropdown.classList.add("hidden");
      searchDropdown.innerHTML = "";
      return;
    }

    try {
      const results = await invoke<SearchItem[]>("search_cards", {
        query: val,
        filter: isFilterActive(activeFilter) ? activeFilter : null,
      });
      if (myGen !== searchGeneration) return;
      if (!results || results.length === 0) {
        searchDropdown.innerHTML = `<div class="search-item">Нічого не знайдено</div>`;
        searchDropdown.classList.remove("hidden");
        return;
      }

      searchDropdown.innerHTML = "";
      results.forEach((item) => {
        const div = document.createElement("div");
        div.className = "search-item";
        div.innerText = item.label;
        div.addEventListener("click", async (e) => {
          e.preventDefault();
          e.stopPropagation();
          searchDropdown.classList.add("hidden");
          searchInput.value = "";
          exitDeckBrowseMode();
          try {
            const card = await invoke<any>("get_card_by_id", { cardId: item.id });
            await renderWithFav(card);
          } catch (err) {
            console.error("Помилка завантаження картки:", err);
          }
        });
        searchDropdown.appendChild(div);
      });
      searchDropdown.classList.remove("hidden");
    } catch (err) {
      if (myGen !== searchGeneration) return;
      console.error("Помилка search_cards:", err);
    }
  };

  searchInput.addEventListener("input", handleSearch);
  searchInput.addEventListener("focus", handleSearch);
  document.addEventListener("click", (e) => {
    if (!(e.target as HTMLElement).closest(".search-box")) {
      searchDropdown.classList.add("hidden");
    }
  });

  window.addEventListener("keydown", (e) => {
    if (e.code === "Space" && (document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA")) {
      loadRandom();
    }
  });

  // ==========================================
  // МОДАЛЬНЕ ВІКНО ФІЛЬТРІВ ТА СОРТУВАННЯ
  // ==========================================
  const filterModal = document.getElementById("filter-modal")!;
  const filterBody = document.getElementById("filter-modal-body")!;
  document.getElementById("btn-close-filter")?.addEventListener("click", () => filterModal.classList.add("hidden"));
  filterModal.addEventListener("click", (e) => { if (e.target === filterModal) filterModal.classList.add("hidden"); });

  const renderChecklistSection = (id: string, title: string, items: string[], selected: string[], withSearch = false) => {
    const selSet = new Set(selected);
    const safeId = escapeHtml(id);
    const itemsHtml = items
      .map(
        (it) => `<label class="filter-check-item" data-label="${escapeHtml(it.toLowerCase())}">
          <input type="checkbox" data-group="${safeId}" value="${escapeHtml(it)}" ${selSet.has(it) ? "checked" : ""} />
          <span>${escapeHtml(it)}</span>
        </label>`
      )
      .join("");

    return `
      <div class="filter-section">
        <div class="filter-section-title">
          <span>${escapeHtml(title)}</span>
          <span style="color:#94a3b8; font-weight:400;">(${items.length})</span>
        </div>
        ${withSearch ? `<input type="text" class="filter-mini-search" data-search-target="${safeId}" placeholder="Швидкий фільтр у списку..." />` : ""}
        <div class="filter-checklist" id="chk-list-${safeId}">${itemsHtml}</div>
      </div>
    `;
  };

  document.getElementById("btn-open-filter")?.addEventListener("click", async (e) => {
    e.stopPropagation();
    filterModal.classList.remove("hidden");
    try {
      const opts = await invoke<any>("get_filter_options");
      const sortOpts: Array<[string, string]> = [
        ["rarity_asc", "💎 Шанс випадіння: від рідкісного до звичайного"],
        ["rarity_desc", "💎 Шанс випадіння: від звичайного до рідкісного"],
        ["price_asc", "💰 Ціна: від низької до високої"],
        ["price_desc", "💰 Ціна: від високої до низької"],
        ["num_asc", "🔢 Номер у сеті: від низького до високого"],
        ["num_desc", "🔢 Номер у сеті: від високого до низького"],
      ];

      const sortHtml = sortOpts
        .map(
          ([val, label]) => `<label class="filter-check-item">
            <input type="checkbox" class="filter-sort-chk" value="${escapeHtml(val)}" ${activeFilter.sort_by === val ? "checked" : ""} />
            <span>${escapeHtml(label)}</span>
          </label>`
        )
        .join("");

      filterBody.innerHTML = `
        <div class="filter-section" style="border-color: rgba(250, 204, 21, 0.45);">
          <label class="filter-check-item" style="font-size:12px; font-weight:700; color:#fde047;">
            <input type="checkbox" id="flt-only-fav" ${activeFilter.only_favorites ? "checked" : ""} />
            <span>⭐ Колекція (показувати лише картки з моєї колекції: ${Number(opts.favorites_count || 0)})</span>
          </label>
        </div>

        <div class="filter-section">
          <div class="filter-section-title"><span>📅 Дата випуску (Місяць та Рік)</span></div>
          <div class="filter-date-row">
            <span>Від:</span>
            <input type="month" id="flt-date-from" value="${escapeHtml(activeFilter.date_from)}" min="${escapeHtml(opts.min_ym)}" max="${escapeHtml(opts.max_ym)}" />
            <span>До:</span>
            <input type="month" id="flt-date-to" value="${escapeHtml(activeFilter.date_to)}" min="${escapeHtml(opts.min_ym)}" max="${escapeHtml(opts.max_ym)}" />
          </div>
        </div>

        <div class="filter-section">
          <div class="filter-section-title"><span>⇅ Порядок випадіння (Рандом / Автооновлення / Пошук)</span></div>
          <div class="filter-sort-grid">${sortHtml}</div>
        </div>

        ${renderChecklistSection("sets", "📦 Сет", opts.sets || [], activeFilter.sets, true)}
        ${renderChecklistSection("origins", "🏷️ Походження / Івент", opts.origins || [], activeFilter.origins, false)}
        ${renderChecklistSection("eras", "🕰️ Ера / Сезон", opts.eras || [], activeFilter.eras, false)}
        ${renderChecklistSection("supertypes", "📂 Категорія", opts.supertypes || ["Покемон", "Тренер", "Енергія"], activeFilter.supertypes || [], false)}
        ${renderChecklistSection("subtypes", "🃏 Підтип", opts.subtypes || [], activeFilter.subtypes, false)}
        ${renderChecklistSection("elements", "⚡ Стихія", opts.elements || [], activeFilter.elements, false)}
        ${renderChecklistSection("rarities", "💎 Рідкість", opts.rarities || [], activeFilter.rarities, false)}
        ${renderChecklistSection("foils", "✨ Фольгування", opts.foils || [], activeFilter.foils, false)}
        ${renderChecklistSection("stages", "🧬 Стадія еволюції", opts.stages || [], activeFilter.stages || [], false)}
        ${renderChecklistSection("variants", "🖨️ Варіант друку", opts.variants || [], activeFilter.variants || [], false)}
        ${renderChecklistSection("game_rules", "🎲 Ігрові правила та декбілдинг", opts.game_rules || [], activeFilter.game_rules || [], false)}
        ${renderChecklistSection("legalities", "⚖️ Легальність у форматах", opts.legalities || [], activeFilter.legalities || [], false)}
        ${renderChecklistSection("reg_marks", "🏷️ Маркування регуляції (ротація)", opts.reg_marks || [], activeFilter.reg_marks || [], false)}
        <div class="filter-section">
          <div class="filter-section-title"><span>📖 Номер Національного Покедексу (наприклад: 25 або 6)</span></div>
          <input type="text" id="flt-dex-number" class="filter-mini-search" placeholder="Введіть номер Покедексу..." value="${escapeHtml(activeFilter.dex_number || "")}" />
        </div>
        ${renderChecklistSection("artists", "🎨 Ілюстратор", opts.artists || [], activeFilter.artists, true)}
      `;

      // Взаємовиключний вибір галочки сортування (можна зняти повторним кліком)
      filterBody.querySelectorAll<HTMLInputElement>(".filter-sort-chk").forEach((chk) => {
        chk.addEventListener("change", () => {
          if (chk.checked) {
            filterBody.querySelectorAll<HTMLInputElement>(".filter-sort-chk").forEach((other) => {
              if (other !== chk) other.checked = false;
            });
          }
        });
      });

      // Швидкий фільтр всередині списків сетів та ілюстраторів
      filterBody.querySelectorAll<HTMLInputElement>(".filter-mini-search").forEach((inp) => {
        inp.addEventListener("input", () => {
          const targetId = inp.getAttribute("data-search-target");
          const q = inp.value.trim().toLowerCase();
          const box = document.getElementById(`chk-list-${targetId}`);
          box?.querySelectorAll<HTMLElement>(".filter-check-item").forEach((row) => {
            const lbl = row.getAttribute("data-label") || "";
            row.style.display = !q || lbl.includes(q) ? "flex" : "none";
          });
        });
      });
    } catch (err) {
      filterBody.innerHTML = `<p style="color:#f87171;">Помилка завантаження фільтрів: ${escapeHtml(err)}</p>`;
    }
  });

  const collectChecked = (group: string): string[] => {
    const arr: string[] = [];
    filterBody.querySelectorAll<HTMLInputElement>(`input[type="checkbox"][data-group="${group}"]:checked`).forEach((el) => {
      arr.push(el.value);
    });
    return arr;
  };

  document.getElementById("btn-apply-filters")?.addEventListener("click", async () => {
    const checkedSort = filterBody.querySelector<HTMLInputElement>(".filter-sort-chk:checked");
    activeFilter = {
      date_from: (document.getElementById("flt-date-from") as HTMLInputElement)?.value || "",
      date_to: (document.getElementById("flt-date-to") as HTMLInputElement)?.value || "",
      only_favorites: Boolean((document.getElementById("flt-only-fav") as HTMLInputElement)?.checked),
      sort_by: checkedSort ? checkedSort.value : "",
      sets: collectChecked("sets"),
      origins: collectChecked("origins"),
      eras: collectChecked("eras"),
      supertypes: collectChecked("supertypes"),
      subtypes: collectChecked("subtypes"),
      elements: collectChecked("elements"),
      rarities: collectChecked("rarities"),
      foils: collectChecked("foils"),
      artists: collectChecked("artists"),
      stages: collectChecked("stages"),
      variants: collectChecked("variants"),
      legalities: collectChecked("legalities"),
      dex_number: (document.getElementById("flt-dex-number") as HTMLInputElement)?.value?.trim() || "",
      game_rules: collectChecked("game_rules"),
      reg_marks: collectChecked("reg_marks"),
    };
    filterSeqIndex = 0;
    recentShownIds = [];
    exitDeckBrowseMode();
    activeAppliedGameModeId = null;
    localStorage.removeItem("guppy_applied_game_mode");
    updateGameModeIndicator();
    localStorage.setItem("guppy_card_filter", JSON.stringify(activeFilter));
    updateFilterIndicator();
    filterModal.classList.add("hidden");
    await loadRandom();
  });

  document.getElementById("btn-clear-filters")?.addEventListener("click", async () => {
    activeFilter = defaultFilterState();
    filterSeqIndex = 0;
    recentShownIds = [];
    exitDeckBrowseMode();
    localStorage.removeItem("guppy_card_filter");
    activeAppliedGameModeId = null;
    localStorage.removeItem("guppy_applied_game_mode");
    updateGameModeIndicator();
    updateFilterIndicator();
    filterModal.classList.add("hidden");
    await loadRandom();
  });


  // ==========================================
  // ФОРМАТИ, ПРАВИЛА ТА ГЕНЕРАТОР КОЛОД POKÉMON TCG
  // ==========================================
  interface GameModeSpec {
    id: string;
    icon: string;
    shortTitle: string;
    fullTitle: string;
    tagline: string;
    deckSize: string;
    prizes: string;
    allowedCards: string;
    rulesHtml: string;
    applyPreset: () => void;
  }

  interface DeckEntry {
    card_id: string;
    count: number;
    name_uk: string;
    name_en: string;
    category: string;
    subtype: string;
    element: string;
    set_info: string;
  }

  interface GeneratedDeckResult {
    mode_id: string;
    total_cards: number;
    pokemon_count: number;
    trainer_count: number;
    energy_count: number;
    chosen_element: string;
    entries: DeckEntry[];
  }

  const GAME_MODES: GameModeSpec[] = [
    {
      id: "standard",
      icon: "🏆",
      shortTitle: "Standard",
      fullTitle: "Standard (Стандартний турнірний формат)",
      tagline: "Офіційний формат чемпіонатів світу та ліг Pokémon TCG.",
      deckSize: "60 карток (до 4 копій; максимум 1 ACE SPEC на колоду)",
      prizes: "6 карт призу",
      allowedCards: "Лише актуальні літери регуляції (H, I, J) з останніх років випуску.",
      rulesHtml: `
        <p><strong>🎯 Правила матчу:</strong> 60 карток у колоді, 1 Активний Покемон + до 5 на Лаві запасних, <strong>6 карт призу</strong>. Перемагає той, хто першим забере всі 6 призів або нокаутує всіх Покемонів суперника.</p>
        <ul>
          <li><strong>Ліміт копій:</strong> максимум <strong>4 карти</strong> з однаковою назвою (крім базових Енергій — без ліміту). Максимум <strong>1 ACE SPEC</strong> на колоду.</li>
          <li><strong>Перший хід:</strong> гравець, що ходить першим, не може грати <em>Supporter</em> і не може атакувати на 1-му ході.</li>
          <li><strong>Призи за нокаут:</strong> звичайний Покемон = 1 приз, <em>ex / V / GX</em> = 2 призи, <em>VMAX / TAG TEAM</em> = 3 призи.</li>
        </ul>
      `,
      applyPreset: () => {
        activeFilter = defaultFilterState();
        activeFilter.legalities = ["Standard (Стандарт)"];
      },
    },
    {
      id: "expanded",
      icon: "🌌",
      shortTitle: "Expanded",
      fullTitle: "Expanded (Розширений формат)",
      tagline: "Потужний комбо-формат із усіма випусками від епохи Black & White (2011).",
      deckSize: "60 карток (до 4 копій; ACE SPEC / Radiant / Prism Star — по 1 на колоду)",
      prizes: "6 карт призу",
      allowedCards: "Усі сети від Black & White (2011) до сьогодні (окрім офіційного бану).",
      rulesHtml: `
        <p><strong>🎯 Особливість формату:</strong> поєднує механіки <em>EX, GX, Prism Star, TAG TEAM</em> із сучасними <em>V, VSTAR та ex</em>.</p>
        <ul>
          <li><strong>Побудова колоди:</strong> рівно 60 карток, до 4 копій однієї назви (базові Енергії — без обмежень).</li>
          <li><strong>Унікальні карти:</strong> у колоді дозволено лише 1 <em>ACE SPEC</em>, 1 <em>Radiant</em> та по 1 копії кожної карти <em>Prism Star (◊)</em>.</li>
          <li><strong>Бій:</strong> 6 карт призу, стандартне правило першого ходу.</li>
        </ul>
      `,
      applyPreset: () => {
        activeFilter = defaultFilterState();
        activeFilter.legalities = ["Expanded (Розширений)"];
      },
    },
    {
      id: "unlimited",
      icon: "♾️",
      shortTitle: "Unlimited",
      fullTitle: "Unlimited (Без обмежень / Вільний формат)",
      tagline: "Будь-які картки від Base Set 1996–1999 років до найновіших випусків без ротації.",
      deckSize: "60 карток (до 4 копій; ліміт 1 на колоду для Gold Star / ACE SPEC)",
      prizes: "6 карт призу",
      allowedCards: "Усі 20 635 карток з усіх епох Pokémon TCG без обмежень за роком.",
      rulesHtml: `
        <p><strong>🎯 Повна свобода епох:</strong> дозволяє поєднувати вінтажні карти <em>Wizards of the Coast (1999–2003)</em> із сучасними випусками.</p>
        <ul>
          <li><strong>Колода:</strong> 60 карток, максимум 4 копії однієї назви (базові Енергії — без ліміту).</li>
          <li><strong>Колекційні ліміти:</strong> карти <em>Pokémon ☆ (Gold Star)</em>, класичні <em>Shining</em> та <em>ACE SPEC</em> — по 1 на колоду.</li>
        </ul>
      `,
      applyPreset: () => {
        activeFilter = defaultFilterState();
        activeFilter.legalities = ["Unlimited (Без обмежень)"];
      },
    },
    {
      id: "glc",
      icon: "🏅",
      shortTitle: "GLC",
      fullTitle: "GLC — Gym Leader Challenge (Виклик Лідера Стадіону)",
      tagline: "1 стихія, 0 дублів (Singleton), повна заборона карт із Rule Box!",
      deckSize: "60 карток • Суворо 1 стихія • Макс. 1 копія кожної карти",
      prizes: "6 карт призу (завжди по 1 призу за нокаут)",
      allowedCards: "Від Black & White до сьогодні • 1 тип • БЕЗ ex, GX, V, VMAX, Radiant, ACE SPEC.",
      rulesHtml: `
        <p><strong>🎯 Суворі правила GLC:</strong></p>
        <ul>
          <li><strong>Моно-стихія (1 тип):</strong> усі Покемони в колоді мають належати до <strong>однієї вибраної стихії</strong>.</li>
          <li><strong>Singleton (Без повторів):</strong> максимум <strong>1 копія</strong> кожної картки з однаковою назвою (крім базових Енергій).</li>
          <li><strong>Заборона Rule Box:</strong> повністю заборонені <em>ex, EX, GX, V, VMAX, VSTAR, TAG TEAM, Radiant, ACE SPEC, Prism Star, BREAK, LV.X</em>.</li>
        </ul>
      `,
      applyPreset: () => {
        activeFilter = defaultFilterState();
        activeFilter.game_rules = ["Формат GLC (без Rule Box)"];
        activeFilter.legalities = ["Expanded (Розширений)"];
      },
    },
    {
      id: "prerelease",
      icon: "📦",
      shortTitle: "Pre-release (40)",
      fullTitle: "Pre-release / Limited (Швидкий формат на 40 карток)",
      tagline: "Швидкі партії на 4 карти призу з колодою на 40 карток без ліміту на 4 копії.",
      deckSize: "40 карток • Без обмеження на 4 копії однакових карт",
      prizes: "4 карти призу",
      allowedCards: "Сучасні картки (без важких VMAX / TAG TEAM).",
      rulesHtml: `
        <p><strong>🎯 Правила швидкого формату (40 карток):</strong></p>
        <ul>
          <li><strong>Колода на 40 карток:</strong> приблизно 14 Покемонів, 12 Тренерів та 14 Енергій.</li>
          <li><strong>Без ліміту на 4 копії:</strong> можна класти у колоду більше 4 однакових карток, якщо вони випали в наборі.</li>
          <li><strong>4 карти призу:</strong> швидка гра до 4 нокаутів.</li>
        </ul>
      `,
      applyPreset: () => {
        activeFilter = defaultFilterState();
        activeFilter.legalities = ["Standard (Стандарт)"];
      },
    },
  ];

  let selectedGameModeId = localStorage.getItem("guppy_selected_game_mode") || "standard";
  let activeAppliedGameModeId: string | null = localStorage.getItem("guppy_applied_game_mode") || null;
  let lastGeneratedDeck: GeneratedDeckResult | null = null;

  const updateGameModeIndicator = () => {
    const dot = document.getElementById("game-mode-dot");
    const btn = document.getElementById("btn-game-modes");
    if (dot) dot.style.display = activeAppliedGameModeId ? "block" : "none";
    if (btn) {
      const activeMode = GAME_MODES.find((m) => m.id === activeAppliedGameModeId);
      btn.title = activeMode
        ? `Активний режим гри: ${activeMode.fullTitle}`
        : "Формати, правила та генератор колод Pokémon TCG";
    }
  };
  updateGameModeIndicator();

  let gameModesModal = document.getElementById("game-modes-modal");
  if (!gameModesModal) {
    gameModesModal = document.createElement("div");
    gameModesModal.id = "game-modes-modal";
    gameModesModal.className = "modal-backdrop hidden";
    gameModesModal.innerHTML = `
      <div class="modal-card" style="max-width: 680px; width: 95%; max-height: 90vh; display: flex; flex-direction: column;">
        <div class="modal-header" style="display:flex; justify-content:space-between; align-items:center;">
          <span id="gm-modal-title" style="font-weight:700; color:#38bdf8;">⚡ Формати гри та Конструктор колод Pokémon TCG</span>
          <button id="btn-close-gm-modal" class="modal-close-btn" type="button">✕</button>
        </div>
        <div id="gm-tabs-bar" class="gm-tabs-bar"></div>
        <div id="gm-modal-body" class="modal-body" style="flex:1; overflow-y:auto; padding:12px 14px;"></div>
        <div class="gm-modal-footer">
          <button id="btn-reset-gm-filter" type="button" class="gm-btn-secondary">Скинути</button>
          <button id="btn-apply-gm-filter" type="button" class="gm-btn-outline">🔍 Лише фільтр пулу карт</button>
          <button id="btn-generate-deck" type="button" class="gm-btn-primary">🃏 Згенерувати колоду за правилами</button>
        </div>
      </div>
    `;
    document.body.appendChild(gameModesModal);
  }

  const renderDeckEntriesHtml = (deck: GeneratedDeckResult) => {
    const groups: Array<{ key: string; title: string }> = [
      { key: "pokemon", title: `🐾 Покемони (${deck.pokemon_count})` },
      { key: "trainer", title: `🎒 Карти Тренерів (${deck.trainer_count})` },
      { key: "energy", title: `⚡ Карти Енергії (${deck.energy_count})` },
    ];

    const groupsHtml = groups
      .map((g) => {
        const items = deck.entries.filter((e) => e.category === g.key);
        if (items.length === 0) return "";
        const rowsHtml = items
          .map(
            (item) => `
            <div class="deck-card-row" data-card-id="${escapeHtml(item.card_id)}" title="Натисніть, щоб переглянути картку на 3D-віджеті">
              <span class="deck-count-badge">×${escapeHtml(item.count)}</span>
              <div class="deck-card-info">
                <div class="deck-card-name">${escapeHtml(item.name_uk)} <span style="color:#94a3b8; font-weight:400;">(${escapeHtml(item.name_en)})</span></div>
                <div class="deck-card-meta">${escapeHtml(item.subtype)} • ${escapeHtml(item.set_info)}</div>
              </div>
              <span style="color:#38bdf8; font-size:11px;">👁️</span>
            </div>`
          )
          .join("");
        return `
          <div class="deck-group">
            <div class="deck-group-title">${escapeHtml(g.title)}</div>
            ${rowsHtml}
          </div>
        `;
      })
      .join("");

    return `
      <div class="deck-result-box">
        <div class="deck-result-header">
          <div>
            <strong style="color:#fde047; font-size:13px;">✅ Готова колода: ${escapeHtml(deck.total_cards)} карток</strong>
            <div style="font-size:11px; color:#cbd5e1; margin-top:2px;">
              Стихія: <strong>${escapeHtml(deck.chosen_element)}</strong> • Покемони: <strong>${escapeHtml(deck.pokemon_count)}</strong> • Тренери: <strong>${escapeHtml(deck.trainer_count)}</strong> • Енергія: <strong>${escapeHtml(deck.energy_count)}</strong>
            </div>
          </div>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <button type="button" id="btn-copy-decklist" class="gm-mini-btn">📋 Копіювати список</button>
            <button type="button" id="btn-browse-deck-3d" class="gm-mini-btn accent">🎴 Гортати колоду у віджеті</button>
          </div>
        </div>
        <div class="deck-groups-list">${groupsHtml}</div>
      </div>
    `;
  };

  let deckFormState = {
    element: "auto",
    archetype: "balanced",
    yearFrom: "",
    yearTo: "2026",
    preferFavorites: false,
  };

  const attachDeckEvents = () => {
    document.querySelectorAll<HTMLElement>(".deck-card-row").forEach((row) => {
      row.onclick = async () => {
        const cid = row.getAttribute("data-card-id");
        if (!cid) return;
        try {
          const card = await invoke<any>("get_card_by_id", { cardId: cid });
          if (card) {
            await renderWithFav(card);
            gameModesModal!.classList.add("hidden");
          }
        } catch (err) {
          console.error(err);
        }
      };
    });

    document.getElementById("btn-copy-decklist")?.addEventListener("click", () => {
      if (!lastGeneratedDeck) return;
      const lines = [
        `=== Колода Pokémon TCG (${lastGeneratedDeck.mode_id.toUpperCase()} • ${lastGeneratedDeck.total_cards} карток • Стихія: ${lastGeneratedDeck.chosen_element}) ===`,
        "",
        ...lastGeneratedDeck.entries.map(
          (e) => `${e.count}x ${e.name_uk} (${e.name_en}) [${e.set_info}]`
        ),
      ];
      navigator.clipboard?.writeText(lines.join("\n")).catch(() => {});
      const btn = document.getElementById("btn-copy-decklist");
      if (btn) btn.textContent = "✅ Скопійовано!";
    });

    document.getElementById("btn-browse-deck-3d")?.addEventListener("click", async () => {
      if (!lastGeneratedDeck || lastGeneratedDeck.entries.length === 0) return;
      activeDeckBrowseIds = lastGeneratedDeck.entries.map((e) => e.card_id);
      activeDeckBrowseIdx = 1 % activeDeckBrowseIds.length;
      clearPrefetchQueue();
      prefetchSignature = getFilterSignature();
      updateDeckBrowseBadge();
      const firstId = activeDeckBrowseIds[0];
      try {
        const card = await invoke<any>("get_card_by_id", { cardId: firstId });
        if (card) {
          await renderWithFav(card);
          gameModesModal!.classList.add("hidden");
        }
      } catch {}
    });
  };

  const renderGameModeDetails = (modeId: string, preserveForm = false) => {
    const modeChanged = selectedGameModeId !== modeId;
    selectedGameModeId = modeId;
    localStorage.setItem("guppy_selected_game_mode", modeId);
    const mode = GAME_MODES.find((m) => m.id === modeId) || GAME_MODES[0];

    const tabsBar = document.getElementById("gm-tabs-bar");
    if (tabsBar) {
      tabsBar.innerHTML = GAME_MODES.map(
        (m) => `
        <button type="button" class="gm-tab-btn${m.id === mode.id ? " active" : ""}" data-gm-id="${escapeHtml(m.id)}">
          <span>${m.icon} ${escapeHtml(m.shortTitle)}</span>
        </button>`
      ).join("");

      tabsBar.querySelectorAll<HTMLButtonElement>(".gm-tab-btn").forEach((b) => {
        b.onclick = () => {
          const id = b.getAttribute("data-gm-id") || "standard";
          renderGameModeDetails(id, false);
        };
      });
    }

    const body = document.getElementById("gm-modal-body");
    if (body) {
      const isApplied = activeAppliedGameModeId === mode.id;
      const defaultYearFrom = mode.id === "standard" || mode.id === "prerelease" ? "2024" : mode.id === "expanded" || mode.id === "glc" ? "2011" : "1999";
      const curYearFrom = preserveForm && !modeChanged && deckFormState.yearFrom ? deckFormState.yearFrom : defaultYearFrom;
      const curYearTo = preserveForm && !modeChanged && deckFormState.yearTo ? deckFormState.yearTo : "2026";
      const curElem = preserveForm ? deckFormState.element : "auto";
      const curArch = preserveForm ? deckFormState.archetype : "balanced";
      const curFav = preserveForm ? deckFormState.preferFavorites : false;
      const deckBlock = lastGeneratedDeck && lastGeneratedDeck.mode_id === mode.id ? renderDeckEntriesHtml(lastGeneratedDeck) : `<div id="deck-output-slot"></div>`;

      body.innerHTML = `
        <div class="gm-hero-box">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <h3 style="margin:0; font-size:14.5px; color:#fde047;">${mode.icon} ${escapeHtml(mode.fullTitle)}</h3>
            ${isApplied ? '<span class="gm-active-badge">● Активний</span>' : ""}
          </div>
          <p style="margin:5px 0 0 0; font-size:11.5px; color:#cbd5e1;">${escapeHtml(mode.tagline)}</p>
        </div>

        <!-- ПАРАМЕТРИ ГЕНЕРАТОРА КОЛОДИ ПІД ЦЕЙ РЕЖИМ -->
        <div class="deck-builder-panel">
          <div class="deck-builder-title">⚙️ Налаштування генерації колоди (${mode.id === "prerelease" ? "40 карток" : "60 карток"})</div>
          <div class="deck-builder-grid">
            <div class="db-field">
              <label>⚡ Основна стихія</label>
              <select id="db-element">
                <option value="auto">🎲 Випадкова стихія</option>
                <option value="Вогонь">🔥 Вогонь (Fire)</option>
                <option value="Вода">💧 Вода (Water)</option>
                <option value="Трава">🌿 Трава (Grass)</option>
                <option value="Електрика">⚡ Електрика (Lightning)</option>
                <option value="Психіка">🔮 Психіка (Psychic)</option>
                <option value="Бій">🥊 Бій (Fighting)</option>
                <option value="Темрява">🌑 Темрява (Darkness)</option>
                <option value="Метал">⚙️ Метал (Metal)</option>
                <option value="Фея">✨ Фея (Fairy)</option>
                <option value="Дракон">🐉 Дракон (Dragon)</option>
                <option value="Безбарвний">⭐ Безбарвний (Colorless)</option>
              </select>
            </div>

            <div class="db-field">
              <label>🎯 Стиль / Архетип колоди</label>
              <select id="db-archetype">
                <option value="balanced">⚖️ Збалансована (Класика)</option>
                <option value="aggro">⚔️ Агресивна (Швидкі Базові)</option>
                <option value="evolution">🧬 Еволюційна (Stage 1 / 2)</option>
                <option value="no_rulebox">🛡️ Без Rule Box (1 приз)</option>
              </select>
            </div>

            <div class="db-field">
              <label>📅 Рік випуску (Від — До)</label>
              <div style="display:flex; gap:6px; align-items:center;">
                <input type="number" id="db-year-from" min="1996" max="2026" value="${escapeHtml(curYearFrom)}" class="db-num-input" />
                <span style="color:#94a3b8;">—</span>
                <input type="number" id="db-year-to" min="1996" max="2026" value="${escapeHtml(curYearTo)}" class="db-num-input" />
              </div>
            </div>

            <div class="db-field" style="justify-content:flex-end;">
              <label class="db-chk-label">
                <input type="checkbox" id="db-prefer-fav" ${curFav ? "checked" : ""} />
                <span>⭐ Пріоритет моїх улюблених карток</span>
              </label>
            </div>
          </div>
        </div>

        ${deckBlock}

        <details class="gm-rules-spoiler" ${!lastGeneratedDeck || lastGeneratedDeck.mode_id !== mode.id ? "open" : ""}>
          <summary>📖 Повні правила та ліміти режиму «${escapeHtml(mode.shortTitle)}»</summary>
          <div class="gm-specs-grid" style="margin-top:8px;">
            <div class="gm-spec-card">
              <div class="gm-spec-lbl">🃏 Розмір та ліміти колоди</div>
              <div class="gm-spec-val">${escapeHtml(mode.deckSize)}</div>
            </div>
            <div class="gm-spec-card">
              <div class="gm-spec-lbl">🏆 Карти призу</div>
              <div class="gm-spec-val">${escapeHtml(mode.prizes)}</div>
            </div>
            <div class="gm-spec-card" style="grid-column: 1 / -1;">
              <div class="gm-spec-lbl">📋 Дозволений пул карток</div>
              <div class="gm-spec-val">${escapeHtml(mode.allowedCards)}</div>
            </div>
          </div>
          <div class="gm-rules-content">${mode.rulesHtml}</div>
        </details>
      `;

      const elemSel = document.getElementById("db-element") as HTMLSelectElement | null;
      if (elemSel) elemSel.value = curElem;
      const archSel = document.getElementById("db-archetype") as HTMLSelectElement | null;
      if (archSel) archSel.value = curArch;

      attachDeckEvents();
    }
  };

  document.getElementById("btn-game-modes")?.addEventListener("click", (e) => {
    e.stopPropagation();
    renderGameModeDetails(activeAppliedGameModeId || selectedGameModeId || "standard", true);
    gameModesModal!.classList.remove("hidden");
  });

  document.getElementById("btn-close-gm-modal")?.addEventListener("click", () => {
    gameModesModal!.classList.add("hidden");
  });

  gameModesModal.addEventListener("click", (e) => {
    if (e.target === gameModesModal) gameModesModal!.classList.add("hidden");
  });

  document.getElementById("btn-generate-deck")?.addEventListener("click", async () => {
    const btn = document.getElementById("btn-generate-deck") as HTMLButtonElement | null;
    const elemVal = (document.getElementById("db-element") as HTMLSelectElement)?.value || "auto";
    const archVal = (document.getElementById("db-archetype") as HTMLSelectElement)?.value || "balanced";
    const yFromRaw = (document.getElementById("db-year-from") as HTMLInputElement)?.value || "";
    const yToRaw = (document.getElementById("db-year-to") as HTMLInputElement)?.value || "";
    const yFrom = Number(yFromRaw || 0) || null;
    const yTo = Number(yToRaw || 0) || null;
    const prefFav = Boolean((document.getElementById("db-prefer-fav") as HTMLInputElement)?.checked);

    deckFormState = {
      element: elemVal,
      archetype: archVal,
      yearFrom: yFromRaw,
      yearTo: yToRaw,
      preferFavorites: prefFav,
    };

    if (btn) {
      btn.disabled = true;
      btn.textContent = "⏳ Формування колоди...";
    }

    try {
      const result = await invoke<GeneratedDeckResult>("generate_deck", {
        req: {
          mode_id: selectedGameModeId,
          element: elemVal,
          year_from: yFrom,
          year_to: yTo,
          archetype: archVal,
          prefer_favorites: prefFav,
        },
      });
      if (!result || !Array.isArray(result.entries)) {
        throw new Error("Некоректна відповідь генератора колоди");
      }
      exitDeckBrowseMode();
      lastGeneratedDeck = result;
      renderGameModeDetails(selectedGameModeId, true);
    } catch (err) {
      alert("Помилка генерації колоди: " + err);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "🃏 Згенерувати колоду за правилами";
      }
    }
  });

  document.getElementById("btn-apply-gm-filter")?.addEventListener("click", async () => {
    const mode = GAME_MODES.find((m) => m.id === selectedGameModeId) || GAME_MODES[0];
    mode.applyPreset();

    const yFrom = (document.getElementById("db-year-from") as HTMLInputElement)?.value?.trim();
    const yTo = (document.getElementById("db-year-to") as HTMLInputElement)?.value?.trim();
    const elemVal = (document.getElementById("db-element") as HTMLSelectElement)?.value || "auto";
    if (yFrom) activeFilter.date_from = `${yFrom}-01`;
    if (yTo) activeFilter.date_to = `${yTo}-12`;
    if (elemVal && elemVal !== "auto") activeFilter.elements = [elemVal, "Тренер", "Енергія"];

    activeAppliedGameModeId = mode.id;
    exitDeckBrowseMode();
    localStorage.setItem("guppy_applied_game_mode", activeAppliedGameModeId);
    localStorage.setItem("guppy_card_filter", JSON.stringify(activeFilter));
    filterSeqIndex = 0;
    recentShownIds = [];
    updateFilterIndicator();
    updateGameModeIndicator();
    gameModesModal!.classList.add("hidden");
    await loadRandom();
  });

  document.getElementById("btn-reset-gm-filter")?.addEventListener("click", async () => {
    activeAppliedGameModeId = null;
    lastGeneratedDeck = null;
    exitDeckBrowseMode();
    localStorage.removeItem("guppy_applied_game_mode");
    activeFilter = defaultFilterState();
    localStorage.removeItem("guppy_card_filter");
    filterSeqIndex = 0;
    recentShownIds = [];
    updateFilterIndicator();
    updateGameModeIndicator();
    gameModesModal!.classList.add("hidden");
    await loadRandom();
  });

  // Зум виключно для 3D-картки (тулбар завжди залишається 1:1)
  const bZoom = document.getElementById("btn-zoom");
  const valZoom = document.getElementById("zoom-val");
  const zoomSteps = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
  let curZIdx = 3; // старт зі 100%

  bZoom?.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    curZIdx = (curZIdx + 1) % zoomSteps.length;
    const targetScale = zoomSteps[curZIdx];
    if (valZoom) valZoom.textContent = `${Math.round(targetScale * 100)}%`;

    (window as any).currentCardZoom = targetScale;

    if (isDesktopTauri) {
      try {
        const cardDisplayW = Math.round(330 * targetScale);
        const cardDisplayH = Math.round(460 * targetScale);
        const newW = Math.max(390, cardDisplayW + 36);
        const newH = Math.max(360, Math.min(window.screen.availHeight - 40, cardDisplayH + 240));
        await appWindow.setSize(new LogicalSize(newW, newH));
      } catch {}
    }

    resetToCenter();
  });

  // Старт
  resetToCenter();

  try {
    let launchCardId: string | null = null;
    if (isTauriEnv) {
      launchCardId = await invoke<string | null>("take_launch_card_id").catch(() => null);
    }
    if (launchCardId && launchCardId.trim()) {
      const launched = await invoke<any>("get_card_by_id", { cardId: launchCardId.trim() });
      await renderWithFav(launched);
    } else if (isFilterActive(activeFilter)) {
      await loadRandom();
    } else {
      const def = await invoke<any>("get_card_by_id", { cardId: "bw10-29" });
      await renderWithFav(def);
    }
  } catch (err) {
    console.warn("Initial card load failed, trying random:", err);
    try {
      await loadRandom();
    } catch (err2) {
      const titleEl = document.getElementById("trans-title");
      const bodyEl = document.getElementById("trans-body");
      if (titleEl) titleEl.textContent = "Помилка завантаження каталогу";
      if (bodyEl) bodyEl.textContent = String(err2 || err || "Невідома помилка");
    }
  }
}

initGuppyViewer().catch((err) => {
  console.error("GuppyViewer fatal startup error:", err);
  const titleEl = document.getElementById("trans-title");
  const bodyEl = document.getElementById("trans-body");
  if (titleEl) titleEl.textContent = "Помилка запуску інтерфейсу";
  if (bodyEl) bodyEl.textContent = String(err);
});

// === ПЕРЕМИКАННЯ ВИДИМОСТІ ТУЛБАРА ПО ПОКЕБОЛУ ===
(() => {
  const bindGreenBtn = () => {
    const btn = document.getElementById("green-bar-toggle");
    const header = document.querySelector("header") as HTMLElement | null;
    if (!btn || !header) {
      setTimeout(bindGreenBtn, 200);
      return;
    }

    // Запобігаємо повторній привʼязці
    if ((btn as any)._bound) return;
    (btn as any)._bound = true;

    let isHidden = false;
    const toggleFn = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      isHidden = !isHidden;
      if (isHidden) {
        header.setAttribute("data-bar-hidden", "true");
        header.classList.add("bar-hidden");
        document.body.classList.add("toolbar-is-hidden");
      } else {
        header.removeAttribute("data-bar-hidden");
        header.classList.remove("bar-hidden");
        document.body.classList.remove("toolbar-is-hidden");
      }
      requestAnimationFrame(() => (window as any).resetToCenter?.());
    };

    btn.addEventListener("click", toggleFn, true);
    btn.addEventListener("pointerdown", (e) => e.stopPropagation(), true);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindGreenBtn);
  } else {
    bindGreenBtn();
  }
})();

// === АВТОПЕРЕМИКАННЯ КАРТОК (СЛАЙД-ШОУ) ===
(() => {
  const initSlideshow = () => {
    const btn = document.getElementById("btn-slideshow");
    const valEl = document.getElementById("slideshow-val");
    const nextBtn = document.getElementById("btn-next-card");
    if (!btn || !nextBtn) {
      setTimeout(initSlideshow, 200);
      return;
    }

    if ((btn as any)._slideBound) return;
    (btn as any)._slideBound = true;

    const intervals = [0, 1, 2, 5, 10]; // секунди (0 = вимкнено)
    let idx = 0;
    let timerId: any = null;

    const triggerAnimatedNext = () => {
      if (document.hidden) return;
      // Якщо доступні gsap і cardRoot у глобальній або локальній області — анімуємо переворот
      const w = window as any;
      if (w.gsap && w.cardRoot && !w.__guppyIsFlipping) {
        w.__guppyIsFlipping = true;
        w.__guppySlideshowAnimating = true;
        const targetScaleY = w.cardRoot.scale.y || 0.72;
        w.gsap.to(w.cardRoot.scale, {
          x: 0,
          duration: 0.16,
          onComplete: () => {
            nextBtn.click();
            w.gsap.to(w.cardRoot.scale, {
              x: targetScaleY,
              duration: 0.24,
              ease: "back.out(1.4)",
              onComplete: () => {
                w.__guppyIsFlipping = false;
                w.__guppySlideshowAnimating = false;
              }
            });
          }
        });
      } else if (!w.__guppyIsFlipping) {
        nextBtn.click();
      }
    };

    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();

      idx = (idx + 1) % intervals.length;
      const sec = intervals[idx];

      if (timerId) {
        clearInterval(timerId);
        timerId = null;
      }

      if (sec === 0) {
        if (valEl) valEl.textContent = "";
        btn.style.boxShadow = "none";
        btn.style.borderColor = "";
      } else {
        if (valEl) valEl.textContent = ` ${sec}с`;
        btn.style.boxShadow = "0 0 8px rgba(251, 191, 36, 0.5)";
        btn.style.borderColor = "#fbbf24";
        timerId = setInterval(triggerAnimatedNext, sec * 1000);
      }
    });
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initSlideshow);
  } else {
    initSlideshow();
  }
})();


// Надійне відкриття посилання на GitHub проєкту (у веб-версії працює нативний <a target="_blank">)
document.addEventListener("click", async (e) => {
  const target = (e.target as HTMLElement | null)?.closest("#btn-about-project");
  if (!target || !isTauriEnv) return;
  e.preventDefault();
  e.stopPropagation();
  try {
    await invoke("open_external_url", { url: "https://github.com/tspitbull1/cardbase" });
  } catch (err) {
    console.warn("open_external_url error:", err);
    window.open("https://github.com/tspitbull1/cardbase", "_blank", "noopener,noreferrer");
  }
});

// Менеджер офлайн-бази (диск у Tauri / PWA-кеш у веб-версії)
(() => {
  const fmtBytes = (b: number) => {
    const num = Number(b || 0);
    if (num >= 1024 ** 3) return (num / 1024 ** 3).toFixed(2) + " ГБ";
    if (num >= 1024 ** 2) return (num / 1024 ** 2).toFixed(1) + " МБ";
    return Math.round(num / 1024) + " КБ";
  };

  let pollTimer: number | null = null;

  const ensurePanel = () => {
    let panel = document.getElementById("offline-db-panel");
    if (panel) return panel;
    const modalContent = document.getElementById("modal-content");
    if (!modalContent) return null;

    panel = document.createElement("div");
    panel.id = "offline-db-panel";
    panel.style.cssText = "margin-bottom:12px; padding:12px; border-radius:10px; background:rgba(15,23,42,0.85); border:1px solid rgba(56,189,248,0.35); font-size:12px; color:#e2e8f0;";
    panel.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
        <strong style="color:#38bdf8;">${isTauriEnv ? "💾 База даних та офлайн-кеш зображень" : "💾 Офлайн-кеш веб-версії (PWA)"}</strong>
        <button type="button" id="offline-panel-close" style="background:none; border:none; color:#94a3b8; cursor:pointer; font-size:13px;">✕</button>
      </div>
      ${isMobileTauri ? `
      <div id="local-sqlite-box" style="margin-bottom:10px; padding:8px 10px; border-radius:8px; background:rgba(30,41,59,0.7); border:1px solid rgba(148,163,184,0.2);">
        <div id="local-sqlite-status" style="margin-bottom:6px; color:#e2e8f0;">Перевірка режиму бази...</div>
        <div style="display:flex; flex-wrap:wrap; gap:6px;">
          <button type="button" id="btn-download-sqlite" class="filter-btn-primary" style="padding:5px 10px; font-size:11.5px; cursor:pointer;">⬇️ Скачати БД на пристрій (7.8 МБ)</button>
          <button type="button" id="btn-delete-sqlite" style="padding:5px 10px; font-size:11.5px; cursor:pointer; border-radius:6px; border:1px solid rgba(245,158,11,0.4); background:rgba(120,53,15,0.35); color:#fde68a; display:none;">🌐 Видалити БД (Онлайн-режим)</button>
        </div>
      </div>` : ""}
      <div id="offline-stats-text" style="color:#cbd5e1; line-height:1.45; margin-bottom:8px;">Завантаження статистики...</div>
      <div style="width:100%; height:7px; background:rgba(51,65,85,0.8); border-radius:4px; overflow:hidden; margin-bottom:10px;">
        <div id="offline-progress-bar" style="width:0%; height:100%; background:linear-gradient(90deg,#0284c7,#38bdf8); transition:width 0.3s;"></div>
      </div>
      <div style="display:flex; flex-wrap:wrap; align-items:center; gap:8px;">
        ${isTauriEnv ? `<label style="display:inline-flex; align-items:center; gap:4px; cursor:pointer; font-size:11.5px; color:#94a3b8;">
          <input type="checkbox" id="offline-hd-toggle" /> HD якість (~8.6 ГБ замість ~3.8 ГБ)
        </label>` : ""}
        <div style="margin-left:auto; display:flex; gap:6px;">
          ${isTauriEnv ? `<button type="button" id="offline-start-btn" class="filter-btn-primary" style="padding:5px 10px; font-size:11.5px; cursor:pointer;">⬇️ Завантажити картинки</button>
          <button type="button" id="offline-stop-btn" style="padding:5px 10px; font-size:11.5px; cursor:pointer; border-radius:6px; border:1px solid rgba(245,158,11,0.4); background:rgba(120,53,15,0.4); color:#fcd34d; display:none;">⏸️ Зупинити</button>` : ""}
          <button type="button" id="offline-clear-btn" style="padding:5px 10px; font-size:11.5px; cursor:pointer; border-radius:6px; border:1px solid rgba(239,68,68,0.4); background:rgba(127,29,29,0.4); color:#fca5a5;">🗑️ Очистити кеш</button>
        </div>
      </div>
    `;
    modalContent.prepend(panel);

    panel.querySelector("#offline-panel-close")?.addEventListener("click", () => panel?.remove());
    panel.querySelector("#btn-download-sqlite")?.addEventListener("click", async () => {
      const stEl = document.getElementById("local-sqlite-status");
      const dlBtn = document.getElementById("btn-download-sqlite") as HTMLButtonElement | null;
      if (stEl) stEl.textContent = "⏳ Завантаження та розпакування guppylm_cards.db.gz (7.8 МБ)...";
      if (dlBtn) dlBtn.disabled = true;
      try {
        await invoke("download_local_database");
      } catch (err) {
        if (stEl) stEl.textContent = `❌ Помилка: ${err}`;
      } finally {
        if (dlBtn) dlBtn.disabled = false;
        refreshStats();
      }
    });
    panel.querySelector("#btn-delete-sqlite")?.addEventListener("click", async () => {
      try {
        await invoke("delete_local_database");
      } finally {
        refreshStats();
      }
    });
    panel.querySelector("#offline-start-btn")?.addEventListener("click", async () => {
      const hd = (document.getElementById("offline-hd-toggle") as HTMLInputElement)?.checked || false;
      await invoke("start_offline_download", { hd });
      refreshStats();
    });
    panel.querySelector("#offline-stop-btn")?.addEventListener("click", async () => {
      await invoke("stop_offline_download");
      refreshStats();
    });
    panel.querySelector("#offline-clear-btn")?.addEventListener("click", async () => {
      await invoke("clear_offline_cache");
      refreshStats();
    });
    return panel;
  };

  const refreshStats = async () => {
    try {
      if (isMobileTauri) {
        try {
          const dbSt = await invoke<any>("get_db_status");
          const stEl = document.getElementById("local-sqlite-status");
          const dlBtn = document.getElementById("btn-download-sqlite") as HTMLButtonElement | null;
          const delBtn = document.getElementById("btn-delete-sqlite") as HTMLButtonElement | null;
          if (stEl && dbSt) {
            if (dbSt.local_db_ready) {
              stEl.innerHTML = `Режим БД: <b style="color:#34d399;">💾 Локальна SQLite</b> (${fmtBytes(dbSt.local_db_bytes)}, ${Number(dbSt.card_count || 0).toLocaleString("uk-UA")} карток)`;
              if (dlBtn) dlBtn.textContent = "🔄 Оновити локальну БД";
              if (delBtn) delBtn.style.display = "inline-block";
            } else {
              stEl.innerHTML = `Режим БД: <b style="color:#38bdf8;">🌐 Онлайн-каталог</b> (4.65 МБ, локальна SQLite не встановлена)`;
              if (dlBtn) dlBtn.textContent = "⬇️ Скачати БД на пристрій (7.8 МБ)";
              if (delBtn) delBtn.style.display = "none";
            }
          }
        } catch {}
      }

      const s = await invoke<any>("get_offline_cache_stats");
      const cachedCount = Number(s?.cached_count ?? 0);
      const totalCards = Number(s?.total_cards ?? s?.total_count ?? 0);
      const usedBytes = Number(s?.used_bytes ?? 0);
      const estStdBytes = Number(s?.est_std_bytes ?? 0);
      const estHdBytes = Number(s?.est_hd_bytes ?? 0);
      const statusMsg = String(s?.status_msg ?? "");
      const cachePath = String(s?.cache_path ?? "");

      const btn = document.getElementById("btn-offline-db");
      if (btn) {
        btn.textContent = usedBytes > 0 ? `📥 Офлайн (${fmtBytes(usedBytes)})` : "📥 Офлайн-база";
      }
      const statsEl = document.getElementById("offline-stats-text");
      const barEl = document.getElementById("offline-progress-bar");
      const startBtn = document.getElementById("offline-start-btn") as HTMLButtonElement | null;
      const stopBtn = document.getElementById("offline-stop-btn") as HTMLButtonElement | null;

      if (statsEl && barEl) {
        const pct = totalCards > 0 ? Math.min(100, (cachedCount / totalCards) * 100) : 0;
        barEl.style.width = pct.toFixed(1) + "%";
        statsEl.innerHTML = `
          Завантажено: <b>${cachedCount.toLocaleString("uk-UA")}</b> з <b>${totalCards.toLocaleString("uk-UA")}</b> карток (${pct.toFixed(1)}%)<br/>
          Зайнято: <b style="color:#38bdf8;">${fmtBytes(usedBytes)}</b>${estStdBytes > 0 ? ` • Повна база зображень: <b>~${fmtBytes(estStdBytes)}</b> (Стандарт) або <b>~${fmtBytes(estHdBytes)}</b> (HD)` : ""}<br/>
          <span style="font-size:10.5px; color:#38bdf8;">${statusMsg ? escapeHtml(statusMsg) + " • " : ""}</span><span style="font-size:10.5px; color:#64748b;">${cachePath ? "Сховище: " + escapeHtml(cachePath) : ""}</span>
        `;
      }
      if (startBtn && stopBtn) {
        startBtn.style.display = s?.is_downloading ? "none" : "inline-block";
        stopBtn.style.display = s?.is_downloading ? "inline-block" : "none";
      }
    } catch (e) {
      console.warn("offline stats error:", e);
    }
  };

  document.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest("#btn-offline-db");
    if (!btn) return;
    e.preventDefault();
    const existing = document.getElementById("offline-db-panel");
    if (existing) {
      existing.remove();
      return;
    }
    ensurePanel();
    refreshStats();
    if (!pollTimer) {
      pollTimer = window.setInterval(() => {
        if (document.getElementById("offline-db-panel")) refreshStats();
      }, 1500);
    }
  });
})();


export type VisitorPlatform = "windows" | "linux" | "android" | "ios" | "macos" | "other";

interface ReleaseAssets {
  tag: string;
  releasePageUrl: string;
  windowsExe: string;
  windowsMsi: string;
  linuxAppImage: string;
  linuxDeb: string;
  linuxRpm: string;
  androidNativeApk: string;
  androidTauriApk: string;
  iosIpa: string;
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const REPO_SLUG = "tspitbull1/cardbase";
const FALLBACK_TAG = "v0.1.0";
const FALLBACK_BASE = `https://github.com/${REPO_SLUG}/releases/download/${FALLBACK_TAG}`;
const DISMISS_SESSION_KEY = "guppy_install_banner_minimized_session_v2";
const LEGACY_DISMISS_KEY = "guppy_install_banner_dismissed_at_v1";
const RELEASE_CACHE_KEY = "guppy_latest_release_assets_v1";

const DEFAULT_ASSETS: ReleaseAssets = {
  tag: FALLBACK_TAG,
  releasePageUrl: `https://github.com/${REPO_SLUG}/releases/tag/${FALLBACK_TAG}`,
  windowsExe: `${FALLBACK_BASE}/GuppyCard.Widget_0.1.0_x64-setup.exe`,
  windowsMsi: `${FALLBACK_BASE}/GuppyCard.Widget_0.1.0_x64_en-US.msi`,
  linuxAppImage: `${FALLBACK_BASE}/GuppyCard.Widget_0.1.0_amd64.AppImage`,
  linuxDeb: `${FALLBACK_BASE}/GuppyCard.Widget_0.1.0_amd64.deb`,
  linuxRpm: `${FALLBACK_BASE}/GuppyCard.Widget-0.1.0-1.x86_64.rpm`,
  androidNativeApk: `${FALLBACK_BASE}/GuppyCard-Native-Android-v0.1.0.apk`,
  androidTauriApk: `${FALLBACK_BASE}/GuppyCard-Tauri-Android-v0.1.0.apk`,
  iosIpa: `${FALLBACK_BASE}/GuppyCard-iOS-v0.1.0-unsigned.ipa`,
};

function isSafeReleaseUrl(url: unknown): url is string {
  return (
    typeof url === "string" &&
    (url.startsWith(`https://github.com/${REPO_SLUG}/releases/`) ||
      url.startsWith("https://objects.githubusercontent.com/"))
  );
}

export function detectVisitorPlatform(): VisitorPlatform {
  try {
    const params = new URLSearchParams(window.location.search);
    const forced = (params.get("os") || "").trim().toLowerCase();
    if (forced === "windows" || forced === "win") return "windows";
    if (forced === "linux") return "linux";
    if (forced === "android") return "android";
    if (forced === "ios" || forced === "iphone" || forced === "ipad") return "ios";
    if (forced === "macos" || forced === "mac") return "macos";
  } catch {
    // ignore URL parse error
  }

  const ua = navigator.userAgent || "";
  const uaDataPlatform = (
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || ""
  ).toLowerCase();
  const legacyPlatform = (navigator.platform || "").toLowerCase();

  if (/android/i.test(ua) || uaDataPlatform === "android") return "android";
  if (
    /iphone|ipad|ipod/i.test(ua) ||
    uaDataPlatform === "ios" ||
    (legacyPlatform === "macintel" && navigator.maxTouchPoints > 1)
  ) {
    return "ios";
  }
  if (/windows|win32|win64|wow64/i.test(ua) || uaDataPlatform.includes("win") || legacyPlatform.includes("win")) {
    return "windows";
  }
  if (/macintosh|mac os x/i.test(ua) || uaDataPlatform.includes("mac") || legacyPlatform.includes("mac")) {
    return "macos";
  }
  if (/linux|x11|cros/i.test(ua) || uaDataPlatform.includes("linux") || legacyPlatform.includes("linux")) {
    return "linux";
  }
  return "other";
}

function isStandalonePwa(): boolean {
  try {
    if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) return true;
    if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
  } catch {
    // ignore
  }
  return false;
}

function isBannerMinimizedForSession(): boolean {
  try {
    localStorage.removeItem(LEGACY_DISMISS_KEY);
    const params = new URLSearchParams(window.location.search);
    if (params.has("os")) return false; // При явному прев'ю ?os=... завжди показуємо повний банер
    return sessionStorage.getItem(DISMISS_SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

function markBannerMinimizedForSession(): void {
  try {
    sessionStorage.setItem(DISMISS_SESSION_KEY, "1");
  } catch {
    // ignore
  }
}

function getMiniPillLabel(platform: VisitorPlatform): string {
  switch (platform) {
    case "windows":
      return "🪟 ⬇️ .exe";
    case "linux":
      return "🐧 ⬇️ Linux";
    case "android":
      return "🤖 ⬇️ APK";
    case "ios":
      return "🍎 📲 iPhone";
    case "macos":
      return "💻 ⬇️ Додаток";
    default:
      return "⬇️ Додаток";
  }
}

async function resolveLatestReleaseAssets(): Promise<ReleaseAssets> {
  try {
    const cachedRaw = sessionStorage.getItem(RELEASE_CACHE_KEY);
    if (cachedRaw) {
      const parsed = JSON.parse(cachedRaw) as ReleaseAssets;
      if (parsed && parsed.tag && isSafeReleaseUrl(parsed.windowsExe)) {
        return parsed;
      }
    }
  } catch {
    // ignore cache error
  }

  try {
    const resp = await fetch(`https://api.github.com/repos/${REPO_SLUG}/releases?per_page=1`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!resp.ok) return DEFAULT_ASSETS;
    const list = await resp.json();
    const rel = Array.isArray(list) ? list[0] : null;
    if (!rel || !Array.isArray(rel.assets)) return DEFAULT_ASSETS;

    const findUrl = (pred: (name: string) => boolean, fallback: string): string => {
      const hit = rel.assets.find(
        (a: { name?: string; browser_download_url?: string }) =>
          typeof a?.name === "string" && pred(a.name.toLowerCase()) && isSafeReleaseUrl(a.browser_download_url)
      );
      return hit ? hit.browser_download_url : fallback;
    };

    const resolved: ReleaseAssets = {
      tag: typeof rel.tag_name === "string" && rel.tag_name ? rel.tag_name : DEFAULT_ASSETS.tag,
      releasePageUrl: isSafeReleaseUrl(rel.html_url) ? rel.html_url : DEFAULT_ASSETS.releasePageUrl,
      windowsExe: findUrl((n) => n.endsWith(".exe"), DEFAULT_ASSETS.windowsExe),
      windowsMsi: findUrl((n) => n.endsWith(".msi"), DEFAULT_ASSETS.windowsMsi),
      linuxAppImage: findUrl((n) => n.endsWith(".appimage"), DEFAULT_ASSETS.linuxAppImage),
      linuxDeb: findUrl((n) => n.endsWith(".deb"), DEFAULT_ASSETS.linuxDeb),
      linuxRpm: findUrl((n) => n.endsWith(".rpm"), DEFAULT_ASSETS.linuxRpm),
      androidNativeApk: findUrl(
        (n) => n.endsWith(".apk") && n.includes("native"),
        DEFAULT_ASSETS.androidNativeApk
      ),
      androidTauriApk: findUrl(
        (n) => n.endsWith(".apk") && n.includes("tauri"),
        DEFAULT_ASSETS.androidTauriApk
      ),
      iosIpa: findUrl((n) => n.endsWith(".ipa"), DEFAULT_ASSETS.iosIpa),
    };

    try {
      sessionStorage.setItem(RELEASE_CACHE_KEY, JSON.stringify(resolved));
    } catch {
      // ignore
    }
    return resolved;
  } catch {
    return DEFAULT_ASSETS;
  }
}

interface BannerConfig {
  icon: string;
  title: string;
  subtitle: string;
  primaryLabel: string;
  primaryHref?: string;
  opensModal?: boolean;
  triggersPwa?: boolean;
}

function getBannerConfig(
  platform: VisitorPlatform,
  assets: ReleaseAssets,
  hasPwaPrompt: boolean
): BannerConfig {
  switch (platform) {
    case "windows":
      return {
        icon: "🪟",
        title: "Доступна версія для Windows",
        subtitle: "3D-віджет поверх усіх вікон + офлайн-база 20 635 карток",
        primaryLabel: "⬇️ Скачати .exe",
        primaryHref: assets.windowsExe,
      };
    case "linux":
      return {
        icon: "🐧",
        title: "Доступна версія для Linux",
        subtitle: "AppImage, .deb (Ubuntu/Debian) та .rpm (Fedora)",
        primaryLabel: "⬇️ Скачати .AppImage",
        primaryHref: assets.linuxAppImage,
      };
    case "android":
      return {
        icon: "🤖",
        title: "Додаток для Android",
        subtitle: "Віджети 1×1→весь екран, 1–10 с і живі шпалери",
        primaryLabel: "⬇️ Скачати APK",
        primaryHref: assets.androidNativeApk,
      };
    case "ios":
      return {
        icon: "🍎",
        title: "Встановити на iPhone / iPad",
        subtitle: "Веб-додаток за 10 с у Safari або нативний .ipa з віджетами",
        primaryLabel: "📲 Як встановити",
        opensModal: true,
      };
    case "macos":
      return {
        icon: "💻",
        title: "Встановити Pokémon Картки UA",
        subtitle: hasPwaPrompt
          ? "Офлайн веб-додаток (PWA) або завантаження для інших систем"
          : "Працює офлайн як PWA + збірки для Windows, Linux, Android, iOS",
        primaryLabel: hasPwaPrompt ? "📲 Встановити PWA" : "⬇️ Усі платформи",
        triggersPwa: hasPwaPrompt,
        opensModal: !hasPwaPrompt,
      };
    default:
      return {
        icon: "⬇️",
        title: "Завантажити додаток",
        subtitle: "Windows, Linux, Android (віджети + шпалери) та iPhone",
        primaryLabel: hasPwaPrompt ? "📲 Встановити PWA" : "⬇️ Обрати платформу",
        triggersPwa: hasPwaPrompt,
        opensModal: !hasPwaPrompt,
      };
  }
}

interface PlatformCardItem {
  id: VisitorPlatform;
  icon: string;
  name: string;
  desc: string;
  links: Array<{ label: string; href: string; primary?: boolean }>;
  note?: string;
  quickStepsHtml?: string;
}

function getIphoneGuideUrl(): string {
  try {
    return new URL("iphone-install.html", document.baseURI).href;
  } catch {
    return "https://tspitbull1.github.io/cardbase/iphone-install.html";
  }
}

function buildPlatformCards(assets: ReleaseAssets): PlatformCardItem[] {
  const iphoneGuideUrl = getIphoneGuideUrl();
  return [
    {
      id: "windows",
      icon: "🪟",
      name: "Windows (64-bit)",
      desc: "Десктопний 3D-віджет поверх усіх вікон, офлайн SQLite-база 20 635 карток, слайдшоу 1–10 с.",
      links: [
        { label: "⬇️ Інсталятор .exe", href: assets.windowsExe, primary: true },
        { label: "📦 Пакет .msi", href: assets.windowsMsi },
      ],
    },
    {
      id: "linux",
      icon: "🐧",
      name: "Linux (x86_64)",
      desc: "Портативний AppImage без встановлення або системні пакети для Ubuntu/Debian та Fedora.",
      links: [
        { label: "⬇️ .AppImage", href: assets.linuxAppImage, primary: true },
        { label: "📦 .deb", href: assets.linuxDeb },
        { label: "📦 .rpm", href: assets.linuxRpm },
      ],
    },
    {
      id: "android",
      icon: "🤖",
      name: "Android (8.0+)",
      desc: "Native-додаток із віджетами від 1×1 до повного екрана, 1–10 с перемиканням і живими шпалерами. Або 3D-версія Tauri.",
      links: [
        { label: "⬇️ Native APK (віджети + шпалери)", href: assets.androidNativeApk, primary: true },
        { label: "🎮 Tauri 3D APK", href: assets.androidTauriApk },
      ],
    },
    {
      id: "ios",
      icon: "🍎",
      name: "iPhone / iPad (iOS 16+)",
      desc: "Спосіб 1 (10 с, без ПК): у Safari натисніть «Поділитися» (⬆️) → «На екран «Додому»». Спосіб 2 (із віджетами): встановіть .ipa через Sideloadly або SideStore.",
      links: [
        { label: "📖 Покрокова інструкція для iPhone", href: iphoneGuideUrl, primary: true },
        { label: "⬇️ Скачати .ipa (Sideloadly / SideStore)", href: assets.iosIpa },
      ],
      note: "Safari на iOS не дозволяє ставити .ipa напряму — відкрийте покрокову інструкцію вище або розгорніть швидку шпаргалку нижче.",
      quickStepsHtml: `
        <details class="dl-ios-quick-guide">
          <summary>📋 Швидка покрокова шпаргалка (що куди і що натискати)</summary>
          <div class="dl-ios-quick-body">
            <div><strong>⚡ Без ПК (Safari, 10 секунд):</strong></div>
            <ol>
              <li>Відкрийте сайт у <b>Safari</b> → натисніть унизу <b>«Поділитися» (⬆️)</b>.</li>
              <li>Оберіть <b>«На екран «Додому»»</b> → <b>«Додати»</b>.</li>
            </ol>
            <div style="margin-top:6px;"><strong>🧩 Нативний .ipa з віджетами (через Sideloadly):</strong></div>
            <ol>
              <li>На ПК скачайте <b>GuppyCard-iOS-v0.1.0-unsigned.ipa</b> та <b>Sideloadly</b> (sideloadly.io).</li>
              <li>Підключіть iPhone кабелем → перетягніть <b>.ipa</b> у вікно <b>IPA</b> в Sideloadly → введіть Apple ID → <b>Start</b>.</li>
              <li>На iPhone: <b>Налаштування → Основні → VPN і керування пристроєм</b> → <b>Довіряти</b> своєму Apple ID.</li>
              <li>На iPhone (iOS 16+): <b>Налаштування → Приватність і безпека → Режим розробника</b> → <b>Увімкнути</b>.</li>
            </ol>
            <div style="margin-top:6px;"><strong>📲 Через SideStore (без ПК після налаштування):</strong> збережіть <b>.ipa</b> у <b>Файли → Завантаження</b> → відкрийте <b>SideStore → My Apps → «+»</b> → виберіть файл.</div>
          </div>
        </details>
      `,
    },
  ];
}

export function initOsAppInstallPrompt(isTauriEnv: boolean): void {
  if (isTauriEnv) return; // У десктопному/мобільному Tauri пропозиція скачати не потрібна

  const platform = detectVisitorPlatform();
  let currentAssets: ReleaseAssets = DEFAULT_ASSETS;
  let deferredPwaPrompt: BeforeInstallPromptEvent | null = null;

  const bannerEl = document.getElementById("os-install-banner");
  const miniPillEl = document.getElementById("os-install-mini-pill") as HTMLButtonElement | null;
  const modalEl = document.getElementById("app-download-modal");
  const modalBodyEl = document.getElementById("app-download-modal-body");
  const modalSubtitleEl = document.getElementById("app-download-modal-subtitle");
  const modalReleaseLinkEl = document.getElementById("app-download-release-link") as HTMLAnchorElement | null;
  const openFromInfoBtn = document.getElementById("btn-open-app-downloads");

  if (!bannerEl || !modalEl || !modalBodyEl) return;

  if (miniPillEl) {
    miniPillEl.textContent = getMiniPillLabel(platform);
  }

  const triggerPwaInstall = async () => {
    if (!deferredPwaPrompt) return;
    try {
      await deferredPwaPrompt.prompt();
      const res = await deferredPwaPrompt.userChoice;
      if (res.outcome === "accepted") {
        deferredPwaPrompt = null;
        bannerEl.classList.add("hidden");
        renderModal();
      }
    } catch {
      // ignore prompt failure
    }
  };

  const openModal = () => {
    renderModal();
    modalEl.classList.remove("hidden");
  };

  const closeModal = () => {
    modalEl.classList.add("hidden");
  };

  const renderModal = () => {
    const cards = buildPlatformCards(currentAssets);
    // Піднімаємо визначену ОС користувача на перше місце
    const sorted = [...cards].sort((a, b) => {
      if (a.id === platform) return -1;
      if (b.id === platform) return 1;
      return 0;
    });

    if (modalSubtitleEl) {
      const names: Record<VisitorPlatform, string> = {
        windows: "Windows",
        linux: "Linux",
        android: "Android",
        ios: "iPhone / iPad",
        macos: "macOS",
        other: "вашого пристрою",
      };
      modalSubtitleEl.textContent = `Визначено систему: ${names[platform]} • Реліз ${currentAssets.tag} • HTTPS / 0 трекерів`;
    }
    if (modalReleaseLinkEl) {
      modalReleaseLinkEl.href = currentAssets.releasePageUrl;
    }

    modalBodyEl.innerHTML = "";

    if (deferredPwaPrompt) {
      const pwaCard = document.createElement("div");
      pwaCard.className = "dl-platform-card dl-pwa-card";
      pwaCard.innerHTML = `
        <div class="dl-card-head">
          <span class="dl-card-icon">⚡</span>
          <div class="dl-card-titles">
            <div class="dl-card-name">Швидке встановлення Web / PWA</div>
            <div class="dl-card-desc">Додає іконку на робочий стіл без завантаження інсталятора, працює офлайн.</div>
          </div>
        </div>
        <div class="dl-card-actions">
          <button type="button" class="dl-btn dl-btn-primary" id="btn-modal-pwa-install">📲 Встановити як додаток зараз</button>
        </div>
      `;
      pwaCard.querySelector("#btn-modal-pwa-install")?.addEventListener("click", triggerPwaInstall);
      modalBodyEl.appendChild(pwaCard);
    }

    for (const item of sorted) {
      const isCurrent = item.id === platform;
      const card = document.createElement("div");
      card.className = `dl-platform-card${isCurrent ? " is-detected" : ""}`;

      const badgeHtml = isCurrent ? `<span class="dl-detected-badge">Ваша система</span>` : "";
      const noteHtml = item.note ? `<div class="dl-card-note">💡 ${item.note}</div>` : "";
      const quickStepsHtml = item.quickStepsHtml || "";
      const linksHtml = item.links
        .map(
          (lnk) =>
            `<a class="dl-btn${lnk.primary ? " dl-btn-primary" : ""}" href="${lnk.href}" target="_blank" rel="noopener noreferrer">${lnk.label}</a>`
        )
        .join("");

      card.innerHTML = `
        <div class="dl-card-head">
          <span class="dl-card-icon">${item.icon}</span>
          <div class="dl-card-titles">
            <div class="dl-card-name">${item.name} ${badgeHtml}</div>
            <div class="dl-card-desc">${item.desc}</div>
          </div>
        </div>
        ${noteHtml}
        <div class="dl-card-actions">${linksHtml}</div>
        ${quickStepsHtml}
      `;
      modalBodyEl.appendChild(card);
    }
  };

  const renderBanner = () => {
    const cfg = getBannerConfig(platform, currentAssets, Boolean(deferredPwaPrompt));
    bannerEl.innerHTML = "";

    const iconSpan = document.createElement("span");
    iconSpan.className = "os-banner-icon";
    iconSpan.textContent = cfg.icon;

    const textWrap = document.createElement("div");
    textWrap.className = "os-banner-text";
    const titleEl = document.createElement("div");
    titleEl.className = "os-banner-title";
    titleEl.textContent = cfg.title;
    const subEl = document.createElement("div");
    subEl.className = "os-banner-sub";
    subEl.textContent = cfg.subtitle;
    textWrap.append(titleEl, subEl);

    const actionsWrap = document.createElement("div");
    actionsWrap.className = "os-banner-actions";

    if (cfg.primaryHref) {
      const primaryLink = document.createElement("a");
      primaryLink.id = "btn-os-primary-download";
      primaryLink.className = "os-banner-primary";
      primaryLink.href = cfg.primaryHref;
      primaryLink.target = "_blank";
      primaryLink.rel = "noopener noreferrer";
      primaryLink.textContent = cfg.primaryLabel;
      actionsWrap.appendChild(primaryLink);
    } else {
      const primaryBtn = document.createElement("button");
      primaryBtn.id = "btn-os-primary-download";
      primaryBtn.type = "button";
      primaryBtn.className = "os-banner-primary";
      primaryBtn.textContent = cfg.primaryLabel;
      primaryBtn.addEventListener("click", () => {
        if (cfg.triggersPwa) {
          void triggerPwaInstall();
        } else {
          openModal();
        }
      });
      actionsWrap.appendChild(primaryBtn);
    }

    if (platform === "ios") {
      const guideLink = document.createElement("a");
      guideLink.id = "btn-os-ios-guide";
      guideLink.className = "os-banner-secondary";
      guideLink.href = getIphoneGuideUrl();
      guideLink.target = "_blank";
      guideLink.rel = "noopener noreferrer";
      guideLink.textContent = "📖 Інструкція";
      guideLink.style.textDecoration = "none";
      guideLink.title = "Покрокова інструкція встановлення на iPhone";
      actionsWrap.appendChild(guideLink);
    } else if (!cfg.opensModal) {
      const allBtn = document.createElement("button");
      allBtn.id = "btn-os-all-platforms";
      allBtn.type = "button";
      allBtn.className = "os-banner-secondary";
      allBtn.textContent = "Усі ОС";
      allBtn.title = "Показати версії для Windows, Linux, Android та iPhone";
      allBtn.addEventListener("click", openModal);
      actionsWrap.appendChild(allBtn);
    }

    const closeBtn = document.createElement("button");
    closeBtn.id = "btn-os-banner-close";
    closeBtn.type = "button";
    closeBtn.className = "os-banner-close";
    closeBtn.title = "Згорнути підказку в компактну кнопку";
    closeBtn.setAttribute("aria-label", "Згорнути підказку");
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", () => {
      markBannerMinimizedForSession();
      bannerEl.classList.add("hidden");
      if (!isStandalonePwa()) {
        miniPillEl?.classList.remove("hidden");
      }
      window.dispatchEvent(new Event("guppy-banner-layout"));
    });
    actionsWrap.appendChild(closeBtn);

    bannerEl.append(iconSpan, textWrap, actionsWrap);
  };

  miniPillEl?.addEventListener("click", openModal);

  document.getElementById("btn-close-app-download")?.addEventListener("click", closeModal);
  modalEl.addEventListener("click", (ev) => {
    if (ev.target === modalEl) closeModal();
  });
  openFromInfoBtn?.addEventListener("click", () => {
    document.getElementById("full-info-modal")?.classList.add("hidden");
    openModal();
  });

  window.addEventListener("beforeinstallprompt", (ev) => {
    ev.preventDefault();
    deferredPwaPrompt = ev as BeforeInstallPromptEvent;
    renderBanner();
    if (!modalEl.classList.contains("hidden")) {
      renderModal();
    }
  });

  window.addEventListener("appinstalled", () => {
    deferredPwaPrompt = null;
    bannerEl.classList.add("hidden");
    miniPillEl?.classList.add("hidden");
    window.dispatchEvent(new Event("guppy-banner-layout"));
  });

  renderBanner();
  if (!isStandalonePwa()) {
    if (isBannerMinimizedForSession()) {
      miniPillEl?.classList.remove("hidden");
    } else {
      window.setTimeout(() => {
        if (!isStandalonePwa() && !isBannerMinimizedForSession()) {
          miniPillEl?.classList.add("hidden");
          bannerEl.classList.remove("hidden");
          window.dispatchEvent(new Event("guppy-banner-layout"));
        }
      }, 700);
    }
  }

  void resolveLatestReleaseAssets().then((latest) => {
    currentAssets = latest;
    renderBanner();
    if (!modalEl.classList.contains("hidden")) {
      renderModal();
    }
  });
}

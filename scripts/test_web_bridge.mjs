#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import ts from "typescript";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

async function loadTauriBridgeModule() {
  const srcPath = path.join(repoRoot, "src", "tauriBridge.ts");
  const source = fs.readFileSync(srcPath, "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
    fileName: srcPath,
  }).outputText;

  // Rewrite bare package imports to resolved file URLs so the temp ESM file works from os.tmpdir()
  const rewritten = transpiled.replace(
    /from\s+["'](@tauri-apps\/api\/core|@tauri-apps\/api\/window|fflate)["']/g,
    (_m, spec) => `from ${JSON.stringify(import.meta.resolve(spec))}`
  );

  const tmpPath = path.join(
    os.tmpdir(),
    `guppy_tauri_bridge_${process.pid}_${Date.now()}.mjs`
  );
  fs.writeFileSync(tmpPath, rewritten, "utf8");
  try {
    return await import(pathToFileURL(tmpPath).href);
  } finally {
    try {
      fs.unlinkSync(tmpPath);
    } catch {}
  }
}

function loadWebCatalog() {
  const gzPath = path.join(repoRoot, "public", "cards_web.json.gz");
  const raw = gunzipSync(fs.readFileSync(gzPath));
  const cards = JSON.parse(raw.toString("utf8"));
  assert.ok(Array.isArray(cards) && cards.length === 20635, `Expected 20635 cards, got ${cards.length}`);
  return cards;
}

async function main() {
  const bridge = await loadTauriBridgeModule();
  const cards = loadWebCatalog();
  const emptyFavs = new Set();

  // 1. Filter parity tests: Ability, Stadium, #025 Pokédex, supertypes, W Promo removal
  const abilityCards = cards.filter((c) =>
    bridge.matchesFilter(c, { game_rules: ["Покемони зі Здібністю (Ability)"] }, emptyFavs)
  );
  assert.equal(abilityCards.length, 3888, `Expected 3888 Ability cards, got ${abilityCards.length}`);

  const stadiumCards = cards.filter((c) =>
    bridge.matchesFilter(c, { game_rules: ["Тренери: Стадіони (Stadium)"] }, emptyFavs)
  );
  assert.equal(stadiumCards.length, 233, `Expected 233 Stadium cards, got ${stadiumCards.length}`);

  for (const dex of ["#025", "025", "25"]) {
    const dexCards = cards.filter((c) =>
      bridge.matchesFilter(c, { dex_number: dex }, emptyFavs)
    );
    assert.equal(dexCards.length, 214, `Expected 214 Pikachu for ${dex}, got ${dexCards.length}`);
  }

  assert.equal(
    cards.filter((c) => bridge.matchesFilter(c, { supertypes: ["Покемон"] }, emptyFavs)).length,
    17430
  );
  assert.equal(
    cards.filter((c) => bridge.matchesFilter(c, { supertypes: ["Тренер"] }, emptyFavs)).length,
    2811
  );
  assert.equal(
    cards.filter((c) => bridge.matchesFilter(c, { supertypes: ["Енергія"] }, emptyFavs)).length,
    394
  );

  // Dead W Promo must match 0 cards
  assert.equal(
    cards.filter((c) => bridge.matchesFilter(c, { variants: ["W Promo (Промо W)"] }, emptyFavs)).length,
    0
  );

  // 2. Apostrophe-normalized search parity
  const hitsAscii = bridge.searchWebCards(cards, "Фарфеч'д", null, emptyFavs);
  const hitsCurly = bridge.searchWebCards(cards, "Фарфеч’д", null, emptyFavs);
  const hitsMod = bridge.searchWebCards(cards, "Фарфечʼд", null, emptyFavs);
  assert.equal(hitsAscii.length, 20, `Expected 20 Farfetch'd hits, got ${hitsAscii.length}`);
  assert.deepEqual(
    hitsAscii.map((h) => h.id),
    hitsCurly.map((h) => h.id),
    "ASCII and curly apostrophe search must return identical IDs"
  );
  assert.deepEqual(
    hitsAscii.map((h) => h.id),
    hitsMod.map((h) => h.id),
    "ASCII and modifier apostrophe search must return identical IDs"
  );

  // 3. Numeric sorting (num_asc & num_desc) with BINARY tie-breaking
  assert.equal(bridge.cardNumVal("TG01"), 1);
  assert.equal(bridge.cardNumVal("SWSH001"), 1);
  assert.equal(bridge.cardNumVal("!"), 999_999_999);

  const asc = bridge.sortCards(cards, "num_asc");
  assert.equal(asc.length, 20635);
  assert.equal(bridge.cardNumVal(asc[0].card_number), 1);
  assert.equal(bridge.cardNumVal(asc[asc.length - 1].card_number), 999_999_999);
  for (let i = 1; i < asc.length; i++) {
    const prev = bridge.cardNumVal(asc[i - 1].card_number);
    const cur = bridge.cardNumVal(asc[i].card_number);
    assert.ok(prev <= cur, `num_asc order broken at ${i}: ${prev} > ${cur}`);
  }

  const desc = bridge.sortCards(cards, "num_desc");
  assert.equal(desc.length, 20635);
  assert.equal(bridge.cardNumVal(desc[0].card_number), 307);
  assert.equal(bridge.cardNumVal(desc[desc.length - 1].card_number), 999_999_999);
  for (let i = 1; i < desc.length; i++) {
    const pv = bridge.cardNumVal(desc[i - 1].card_number);
    const cv = bridge.cardNumVal(desc[i].card_number);
    const pd = pv === 999_999_999 ? -1 : pv;
    const cd = cv === 999_999_999 ? -1 : cv;
    assert.ok(pd >= cd, `num_desc order broken at ${i}: ${pd} < ${cd}`);
  }

  // 4. Evolution chains (Nidoran spacing, Delta Species, Eevee branching, standalone empty)
  const nido = bridge.getWebEvolutionChain(cards, "base1-37");
  assert.ok(nido.length >= 3, `Expected >=3 stages for base1-37, got ${JSON.stringify(nido)}`);
  assert.ok(nido[0].includes("Nidoran ♂"));
  assert.ok(nido[1].includes("Nidorino"));
  assert.ok(nido[2].includes("Nidoking"));

  const nidoF = bridge.getWebEvolutionChain(cards, "ex15-34");
  assert.ok(nidoF.length >= 3);
  assert.ok(nidoF[0].includes("Nidoran ♀"));
  assert.ok(nidoF[2].includes("Nidoqueen"));

  const eevee = bridge.getWebEvolutionChain(cards, "base2-51");
  assert.ok(eevee.length >= 2);
  assert.ok(eevee[0].includes("Eevee"));
  for (const evoName of ["Vaporeon", "Jolteon", "Flareon", "Espeon", "Umbreon"]) {
    assert.ok(eevee[1].includes(evoName), `Eevee branch missing ${evoName}: ${eevee[1]}`);
  }

  assert.deepEqual(bridge.getWebEvolutionChain(cards, "base2-47"), []);

  // 5. Artwork TCGdex direct & explicit fallback mappings (C6)
  assert.equal(
    bridge.resolveCardImageUrl("me1-1"),
    "https://assets.tcgdex.net/en/me/me01/001/high.webp"
  );
  assert.equal(
    bridge.resolveCardImageUrl("me2-5"),
    "https://assets.tcgdex.net/en/me/me02/005/high.webp"
  );
  assert.ok(
    bridge
      .buildTcgdexImageCandidates("swsh10tg", "TG01")
      .includes("https://assets.tcgdex.net/en/swsh/swsh10/TG01/high.webp")
  );
  assert.ok(
    bridge
      .buildTcgdexImageCandidates("swsh12pt5gg", "GG01")
      .includes("https://assets.tcgdex.net/en/swsh/swsh12.5/GG01/high.webp")
  );
  assert.ok(
    bridge
      .buildTcgdexImageCandidates("cel25", "1")
      .includes("https://assets.tcgdex.net/en/swsh/cel25/001/high.webp")
  );
  assert.ok(
    bridge
      .buildTcgdexImageCandidates("cel25c", "15_A")
      .includes("https://assets.tcgdex.net/en/swsh/cel25/15_A/high.webp")
  );
  assert.ok(
    bridge
      .buildTcgdexImageCandidates("pgo", "1")
      .includes("https://assets.tcgdex.net/en/swsh/pgo/001/high.webp")
  );
  assert.ok(
    bridge
      .buildTcgdexImageCandidates("pop1", "1")
      .includes("https://assets.tcgdex.net/en/pop/pop1/001/high.webp")
  );
  assert.ok(
    bridge
      .buildTcgdexImageCandidates("si1", "1")
      .includes("https://assets.tcgdex.net/en/neo/si1/001/high.webp")
  );
  assert.ok(
    bridge
      .buildTcgdexImageCandidates("ru1", "1")
      .includes("https://assets.tcgdex.net/en/pl/ru1/001/high.webp")
  );
  assert.deepEqual(bridge.buildTcgdexImageCandidates("me55c", "1"), []);

  // 6. Web fallback invoke commands for D1 hooks
  assert.equal(await bridge.invoke("take_launch_card_id"), null);
  assert.equal(await bridge.invoke("sync_favorites_list", { ids: ["base1-4"] }), undefined);

  // 7. buildWebDeck across all 5 formats
  const byId = new Map(cards.map((c) => [c.id, c]));
  const scenarios = [
    { mode_id: "standard", element: "Вогонь", archetype: "evolution", expectedTotal: 60 },
    { mode_id: "standard", element: "Дракон", archetype: "balanced", expectedTotal: 60 },
    { mode_id: "standard", element: "Безбарвний", archetype: "balanced", expectedTotal: 60 },
    { mode_id: "expanded", element: "Вода", archetype: "balanced", expectedTotal: 60 },
    { mode_id: "unlimited", element: "Вогонь", year_from: 2010, year_to: 2010, expectedTotal: 60 },
    { mode_id: "glc", element: "Темрява", archetype: "evolution", expectedTotal: 60 },
    { mode_id: "prerelease", element: "Трава", archetype: "balanced", expectedTotal: 40 },
  ];

  for (const sc of scenarios) {
    const deck = bridge.buildWebDeck(cards, sc, emptyFavs);
    assert.equal(deck.total_cards, sc.expectedTotal, `${sc.mode_id}/${sc.element} wrong total`);
    const sum = deck.entries.reduce((acc, e) => acc + e.count, 0);
    assert.equal(sum, sc.expectedTotal);

    const presentEvoNames = new Set(
      deck.entries
        .filter((e) => e.category === "pokemon" || e.category === "trainer")
        .map((e) => bridge.normalizeEvoName(e.name_en))
    );
    let playableBasics = 0;
    let aceSpecs = 0;
    let goldStars = 0;
    let radiants = 0;
    const canonCounts = new Map();

    for (const e of deck.entries) {
      const c = byId.get(e.card_id);
      assert.ok(c, `Missing card ${e.card_id}`);

      if (e.category === "pokemon") {
        assert.ok(!bridge.isLegendCard(c));
        assert.ok(!bridge.isVUnionCard(c));
        if (bridge.isPlayableBasic(c)) {
          playableBasics += e.count;
        } else {
          const pre = bridge.normalizeEvoName(c.evolves_from || "");
          assert.ok(
            pre && presentEvoNames.has(pre),
            `${sc.mode_id}: orphan evolution ${c.name_en} (needs ${c.evolves_from})`
          );
        }
      }

      if (e.category === "energy") {
        assert.ok(bridge.isBasicEnergyCard(c), `Non-basic energy in deck: ${c.id}`);
        assert.notEqual(e.element, "Дракон");
        assert.notEqual(e.element, "Безбарвний");
        if (sc.mode_id === "standard" || sc.mode_id === "prerelease") {
          assert.ok(!String(c.name_en || "").toLowerCase().includes("fairy"));
        }
      } else {
        const canon = bridge.canonicalCardName(c.name_en || "");
        canonCounts.set(canon, (canonCounts.get(canon) || 0) + e.count);
        if (bridge.isAceSpecCard(c)) aceSpecs += e.count;
        if (bridge.isGoldStarCard(c)) goldStars += e.count;
        if (bridge.isRadiantCard(c)) radiants += e.count;
      }

      if (sc.mode_id === "standard" || sc.mode_id === "prerelease") {
        assert.ok(bridge.isLegalityAllowed(c, "standard"), `Non-standard card ${c.id}`);
      } else if (sc.mode_id === "expanded") {
        assert.ok(!bridge.isExpandedBanned(c), `Expanded-banned card ${c.id}`);
      } else if (sc.mode_id === "glc") {
        assert.ok(!bridge.isRuleBoxCard(c), `Rule Box in GLC: ${c.id}`);
        assert.ok(!bridge.isGlcBanned(c), `GLC-banned card: ${c.id}`);
      }
    }

    assert.ok(playableBasics >= 1, `${sc.mode_id}: must have >= 1 playable Basic`);
    assert.ok(aceSpecs <= 1, `${sc.mode_id}: >1 ACE SPEC`);
    assert.ok(goldStars <= 1, `${sc.mode_id}: >1 Gold Star`);
    assert.ok(radiants <= 1, `${sc.mode_id}: >1 Radiant`);
    const maxCopies = sc.mode_id === "glc" ? 1 : sc.mode_id === "prerelease" ? 40 : 4;
    for (const [canon, cnt] of canonCounts.entries()) {
      assert.ok(cnt <= maxCopies, `${sc.mode_id}: copy limit exceeded for ${canon} (${cnt})`);
    }
  }

  console.log(
    "test_web_bridge.mjs: ALL CHECKS PASSED (Ability=3888, Stadium=233, #025=214, Farfetch'd=20, num_asc/num_desc=20635, evo chains, TCGdex mappings, 5 deck formats)"
  );
}

main().catch((err) => {
  console.error("test_web_bridge.mjs FAILED:", err);
  process.exit(1);
});

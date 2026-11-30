import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const {
  PRESETS,
  SUITE_SARIF_RULES,
  SUITE_PRESETS,
  PROFILE_DIFF_PRESETS,
  BOOTSTRAP_SEED,
  parseSamples,
  percentileSorted,
  summarize,
  mannWhitneyUPvalue,
  bootstrapSpeedupCi,
  compareSamples,
  evaluateGate,
  buildCliCommand,
  renderPlotSvg,
  globMatch,
  parseSuiteToml,
  evaluateSuite,
  buildSuiteCliCommand,
  renderSuiteText,
  renderSuiteJson,
  renderSuiteSarif,
  parseFoldedStacks,
  compareProfiles,
  buildProfileDiffCliCommand,
  renderProfileDiffSvg,
  renderProfileDiffText,
  renderProfileDiffJson,
} = require("../assets/oa-stats-demo.js");

function presetById(id) {
  const found = PRESETS.find((p) => p.id === id);
  assert.ok(found, `missing preset ${id}`);
  return found;
}

test("sample parser accepts comma/space/newline/ms lists and rejects invalid values", () => {
  assert.deepEqual(parseSamples("10.5, 11.2; 9.8\n10.1ms").samples, [10.5, 11.2, 9.8, 10.1]);
  assert.deepEqual(parseSamples([12, 13.5]).samples, [12, 13.5]);

  for (const bad of ["", "   ", "10, -2", "10, 0", "10, abc", "NaN, 12", [10, 0], [10, Number.POSITIVE_INFINITY]]) {
    const parsed = parseSamples(bad);
    assert.ok(parsed.error, `expected parse error for ${JSON.stringify(bad)}`);
  }
});

test("summarize and percentileSorted match oa/src/stats.rs", () => {
  assert.equal(percentileSorted([], 0.5), 0);
  assert.equal(percentileSorted([42], 0.5), 42);
  assert.equal(percentileSorted([10, 20, 30, 40], 0.5), 25);
  assert.equal(percentileSorted([10, 20, 30, 40], 0.25), 17.5);
  assert.equal(percentileSorted([10, 20, 30, 40], 0.75), 32.5);

  const s = summarize([10, 20, 30, 40]);
  assert.equal(s.count, 4);
  assert.equal(s.minMs, 10);
  assert.equal(s.medianMs, 25);
  assert.equal(s.meanMs, 25);
  assert.equal(s.maxMs, 40);
  assert.equal(s.iqrMs, 15);
  assert.equal(s.madMs, 10);
  assert.ok(Math.abs(s.cvPct - (Math.sqrt(500 / 3) / 25) * 100) < 1e-9);

  const empty = summarize([]);
  assert.equal(empty.count, 0);
  assert.equal(empty.cvPct, 0);
});

test("Mann-Whitney U handles separation, symmetry, ties, and constant series", () => {
  const fast = [10.0, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9];
  const slow = [20.0, 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7, 20.8, 20.9];

  const pSep = mannWhitneyUPvalue(slow, fast);
  assert.ok(pSep < 0.001 && pSep > 0, `expected small p-value, got ${pSep}`);
  assert.equal(pSep, mannWhitneyUPvalue(fast, slow), "two-sided Mann-Whitney U must be symmetric");

  // Identical distributions and all-tied constant distributions yield p = 1.0
  assert.equal(mannWhitneyUPvalue(fast, fast), 1.0);
  assert.equal(mannWhitneyUPvalue([5, 5, 5, 5], [5, 5, 5, 5]), 1.0);
  assert.equal(mannWhitneyUPvalue([], fast), 1.0);

  // Tied values apply tie correction without NaN and tighten variance vs untied equivalent ranks
  const tiedA = [10, 10, 10, 12, 12, 14, 14, 14];
  const tiedB = [14, 16, 16, 16, 18, 18, 20, 20];
  const pTied = mannWhitneyUPvalue(tiedA, tiedB);
  assert.ok(Number.isFinite(pTied) && pTied > 0 && pTied < 0.005, `unexpected tied p-value ${pTied}`);
});

test("seeded Xorshift64 bootstrap 95% CI matches oa/src/stats.rs invariants", () => {
  assert.equal(BOOTSTRAP_SEED, 0x0a5eed2026112601n);
  assert.deepEqual(bootstrapSpeedupCi([], [1.0], 2000), [1.0, 1.0]);
  assert.deepEqual(bootstrapSpeedupCi([1.0], [], 2000), [1.0, 1.0]);
  assert.deepEqual(bootstrapSpeedupCi([10.0], [5.0], 0), [1.0, 1.0]);
  assert.deepEqual(bootstrapSpeedupCi([12.5, 12.5, 12.5, 12.5], [12.5, 12.5, 12.5, 12.5], 2000), [1.0, 1.0]);
  assert.deepEqual(bootstrapSpeedupCi([0, 0, 0, 0], [0, 0, 0, 0], 2000), [1.0, 1.0]);

  const [slo, shi] = bootstrapSpeedupCi([20.0], [10.0], 500);
  assert.ok(Math.abs(slo - 2.0) < 1e-12 && Math.abs(shi - 2.0) < 1e-12);

  const [ulo, uhi] = bootstrapSpeedupCi([30, 30, 30], [15, 15, 15, 15, 15], 500);
  assert.ok(Math.abs(ulo - 2.0) < 1e-12 && Math.abs(uhi - 2.0) < 1e-12);

  // Deterministic and outlier-resistant (exact test vector from oa/src/stats.rs)
  const base = [10.0, 10.2, 9.8, 10.1, 9.9, 10.3, 10.0, 9500.0];
  const cand = [5.0, 5.1, 4.9, 5.05, 4.95, 5.2, 5.0, 5.1];
  const first = bootstrapSpeedupCi(base, cand, 2000);
  const second = bootstrapSpeedupCi(base, cand, 2000);
  assert.deepEqual(first, second, "bootstrap CI must be deterministic");
  assert.ok(first[0] > 1.8 && first[1] < 2.2 && first[0] <= first[1]);

  // Unpaired non-constant samples remain deterministic and ordered
  const u1 = bootstrapSpeedupCi([10.0, 11.0, 12.0, 9.5], [5.0, 5.5, 4.8], 1000);
  const u2 = bootstrapSpeedupCi([10.0, 11.0, 12.0, 9.5], [5.0, 5.5, 4.8], 1000);
  assert.deepEqual(u1, u2);
  assert.ok(Number.isFinite(u1[0]) && Number.isFinite(u1[1]) && u1[0] <= u1[1]);

  // Invalid min_speedup boundaries never flip a regression into Faster
  const bReg = [50.0, 50.5, 49.5, 50.2, 49.8, 50.1, 49.9, 50.4, 49.6, 50.3];
  const cReg = [80.0, 81.0, 79.0, 80.5, 79.5, 80.2, 79.8, 80.6, 79.4, 80.1];
  for (const bad of [0, -2, 0.5, 1.0, Number.NaN, Number.POSITIVE_INFINITY]) {
    const cmp = compareSamples(bReg, cReg, bad, 0.01);
    assert.equal(cmp.verdict, "Slower", `bad threshold ${bad} must still classify Slower`);
    assert.ok(cmp.ci95Low <= cmp.ci95High);
  }
});

test("all 5 presets and Pareto + equivalence gate verdicts behave accurately", () => {
  assert.equal(PRESETS.length, 5);
  const expectedVerdicts = {
    "real-speedup": { verdict: "Faster", passed: true, tone: "ok" },
    "thermal-noise": { verdict: "Noise", passed: false, tone: "warn" },
    "pareto-rss": { verdict: "ParetoWarning", passed: false, tone: "warn" },
    "equivalence-fail": { verdict: "EquivalenceFailed", passed: false, tone: "block" },
    "perf-regression": { verdict: "Regression", passed: false, tone: "block" },
  };

  const seen = new Set();
  for (const preset of PRESETS) {
    assert.ok(!seen.has(preset.id), `duplicate preset id ${preset.id}`);
    seen.add(preset.id);
    const res = evaluateGate(preset);
    assert.equal(res.error, undefined, `preset ${preset.id} errored: ${res.error}`);
    const exp = expectedVerdicts[preset.id];
    assert.equal(res.verdict, exp.verdict, `preset ${preset.id} verdict`);
    assert.equal(res.passed, exp.passed, `preset ${preset.id} passed`);
    assert.equal(res.tone, exp.tone, `preset ${preset.id} tone`);
    assert.ok(buildCliCommand(res).startsWith("oa evaluate --metric pareto"));
  }

  // Exact numerical checks on flagship presets
  const fastRes = evaluateGate(presetById("real-speedup"));
  assert.ok(fastRes.stats.speedupMedian > 1.4 && fastRes.stats.speedupMedian < 1.44);
  assert.ok(fastRes.stats.mannWhitneyP < 0.001);

  const noiseRes = evaluateGate(presetById("thermal-noise"));
  assert.ok(noiseRes.stats.mannWhitneyP > 0.3 && noiseRes.stats.mannWhitneyP < 0.5);
  assert.ok(noiseRes.stats.ci95Low < 1.0 && noiseRes.stats.ci95High > 1.0);

  const paretoRes = evaluateGate(presetById("pareto-rss"));
  assert.ok(paretoRes.rssDeltaPct > 47 && paretoRes.rssDeltaPct < 49);
  // Relaxing --max-rss-regression to 50% turns ParetoWarning into Faster
  assert.equal(
    evaluateGate({ ...presetById("pareto-rss"), maxRssRegressionPct: 50 }).verdict,
    "Faster"
  );

  // Turning --equivalent on flips equivalence-fail from EquivalenceFailed to Faster
  assert.equal(
    evaluateGate({ ...presetById("equivalence-fail"), equivalent: true }).verdict,
    "Faster"
  );

  // Raising --threshold above CI low rejects real-speedup as Noise
  assert.equal(
    evaluateGate({ ...presetById("real-speedup"), thresholdPct: 50 }).verdict,
    "Noise"
  );

  // Regression preset shows significant slowdown (p < 0.01)
  const regRes = evaluateGate(presetById("perf-regression"));
  assert.ok(regRes.wallDeltaPct > 16 && regRes.wallDeltaPct < 20);
  assert.ok(regRes.stats.mannWhitneyP < 0.01);

  // Fewer than 2 samples returns clean validation error
  assert.ok(evaluateGate({ baselineMs: "100", candidateMs: "90, 91" }).error);
});

test("inline SVG plot renders cleanly with zero inline style attributes and valid geometry", () => {
  for (const preset of PRESETS) {
    const res = evaluateGate(preset);
    const svg = renderPlotSvg(res);
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(svg.endsWith("</svg>"));
    assert.ok(!/\bstyle=/i.test(svg), `inline style attribute found in SVG for ${preset.id}`);
    assert.ok(svg.includes('role="img"'));
    assert.ok(svg.includes("Baseline"));
    assert.ok(svg.includes("Candidate"));
    assert.ok(svg.includes(`oa-svg-ci-${res.tone}`));
    // 10 baseline dots + 10 candidate dots + 1 CI point = 21 circles
    const circles = svg.match(/<circle\b/g) || [];
    assert.equal(circles.length, preset.baselineMs.length + preset.candidateMs.length + 1);
  }
});

test("oa suite (oa.toml): TOML parser, tag/filter selection, OA001..OA005 budgets, Text/JSON/SARIF", () => {
  assert.deepEqual(
    SUITE_SARIF_RULES.map((r) => r.id),
    ["OA001", "OA002", "OA003", "OA004", "OA005"]
  );
  assert.equal(SUITE_PRESETS.length, 3);
  assert.equal(globMatch("json_*", "json_to_toml"), true);
  assert.equal(globMatch("csv_?tream", "csv_stream"), true);
  assert.equal(globMatch("json_*", "yaml_parse"), false);

  // Parser validation errors
  assert.ok(parseSuiteToml("[defaults]\nruns = 5\n").error);
  assert.ok(parseSuiteToml("[unknown]\nx = 1\n").error);
  assert.ok(parseSuiteToml('[[bench]]\nname = "a"\n[[bench]]\nname = "a"\n').error);
  assert.ok(parseSuiteToml('[[bench]]\nname = "a"\nmax_wall_ms = "bad"\n').error);

  const pAll = SUITE_PRESETS.find((p) => p.id === "suite-all-pass");
  const pWall = SUITE_PRESETS.find((p) => p.id === "suite-wall-budget");
  const pRss = SUITE_PRESETS.find((p) => p.id === "suite-rss-tags");

  // 1. All Pass
  const rAll = evaluateSuite(pAll.toml, { configPath: "oa.toml" });
  assert.equal(rAll.error, null);
  assert.equal(rAll.passed, true);
  assert.equal(rAll.exitCode, 0);
  assert.equal(rAll.selectedBenches, 3);
  assert.deepEqual(rAll.sarifRuleIds, []);
  const sarifAll = JSON.parse(renderSuiteSarif(rAll));
  assert.equal(sarifAll.runs[0].tool.driver.rules.length, 5);
  assert.equal(sarifAll.runs[0].results.length, 0);

  // 2. Wall Budget Breach (OA005)
  const rWall = evaluateSuite(pWall.toml, { configPath: "oa.toml" });
  assert.equal(rWall.passed, false);
  assert.equal(rWall.exitCode, 1);
  assert.equal(rWall.budgetExceededCount, 1);
  assert.deepEqual(rWall.sarifRuleIds, ["OA005"]);
  const yamlRow = rWall.results.find((r) => r.name === "yaml_parse");
  assert.equal(yamlRow.status, "budget_exceeded");
  assert.equal(yamlRow.wallBudgetExceeded, true);
  const sarifWall = JSON.parse(renderSuiteSarif(rWall));
  assert.equal(sarifWall.runs[0].results.length, 1);
  assert.equal(sarifWall.runs[0].results[0].ruleId, "OA005");
  assert.ok(renderSuiteText(rWall).includes("OA005"));
  assert.equal(JSON.parse(renderSuiteJson(rWall)).budget_exceeded_count, 1);

  // 3. RSS Regression + Tag Filter: fails unfiltered (OA002 + OA005), passes with --tag fast or --filter elf_*
  const rRssAll = evaluateSuite(pRss.toml, { configPath: "oa.toml" });
  assert.equal(rRssAll.passed, false);
  assert.deepEqual(rRssAll.sarifRuleIds, ["OA002", "OA005"]);
  const rRssFast = evaluateSuite(pRss.toml, { configPath: "oa.toml", tag: "fast" });
  assert.equal(rRssFast.passed, true);
  assert.equal(rRssFast.selectedBenches, 2);
  assert.equal(rRssFast.totalBenches, 3);
  assert.equal(
    buildSuiteCliCommand(rRssFast, "sarif"),
    "oa suite oa.toml --tag fast --format sarif"
  );
  const rRssGlob = evaluateSuite(pRss.toml, { configPath: "oa.toml", filter: "elf_*" });
  assert.equal(rRssGlob.passed, true);
  assert.equal(rRssGlob.selectedBenches, 1);
  assert.equal(rRssGlob.results[0].name, "elf_scan_text");

  // 4. Equivalence failure triggers OA003
  const rEq = evaluateSuite(
    '[[bench]]\nname = "eq_test"\nbase_ms = 20\ncand_ms = 10\noutputs_identical = false\n',
    {}
  );
  assert.equal(rEq.passed, false);
  assert.deepEqual(rEq.sarifRuleIds, ["OA003"]);
  assert.equal(rEq.outputMismatchCount, 1);
});

test("oa profile-diff: folded-stack parsing, recursive inclusive dedup, delta math, and zero-inline-style diverging SVG", () => {
  assert.equal(PROFILE_DIFF_PRESETS.length, 3);

  // Parser validation errors
  assert.ok(parseFoldedStacks("", "empty.folded").error);
  assert.ok(parseFoldedStacks("no_count_here", "bad.folded").error);
  assert.ok(parseFoldedStacks("a;b -5", "neg.folded").error);

  // Recursive frame deduplication: eval_expr appears 3 times in one stack of 600 samples -> inclusive MUST stay 600 (60%)
  const parsedRec = parseFoldedStacks(
    "main;eval_expr;eval_expr;eval_expr;eval_leaf 600\nmain;other 400\n",
    "rec.folded"
  );
  assert.equal(parsedRec.error, null);
  assert.equal(parsedRec.totalSamples, 1000);
  assert.equal(parsedRec.functions.eval_expr.selfSamples, 0);
  assert.equal(parsedRec.functions.eval_expr.inclusiveSamples, 600);
  assert.equal(parsedRec.functions.eval_leaf.selfSamples, 600);
  assert.equal(parsedRec.functions.eval_leaf.inclusiveSamples, 600);

  // Preset 1: O(N^2) Parser Fix
  const pFix = PROFILE_DIFF_PRESETS.find((p) => p.id === "pdiff-parser-fix");
  const dFix = compareProfiles(pFix.baseFolded, pFix.candFolded, {
    baseLabel: pFix.baseLabel,
    candLabel: pFix.candLabel,
    inclusive: false,
    minDeltaPp: 0.5,
  });
  assert.equal(dFix.error, null);
  assert.equal(dFix.baseTotalSamples, 1000);
  assert.equal(dFix.candTotalSamples, 300);
  const parseStr = dFix.entries.find((e) => e.function === "JsonParser::parse_string");
  assert.equal(parseStr.status, "improved");
  assert.ok(parseStr.deltaPp < -35 && parseStr.deltaPp > -38);
  assert.equal(
    buildProfileDiffCliCommand(dFix, "text"),
    "oa profile-diff before.folded after.folded"
  );

  // Preset 2: Regression + Added hotspot
  const pReg = PROFILE_DIFF_PRESETS.find((p) => p.id === "pdiff-regression");
  const dReg = compareProfiles(pReg.baseFolded, pReg.candFolded, {
    baseLabel: pReg.baseLabel,
    candLabel: pReg.candLabel,
    inclusive: false,
  });
  assert.ok(dReg.regressedCount >= 1);
  assert.equal(dReg.addedCount, 1);
  assert.equal(
    dReg.entries.find((e) => e.function === "alloc::vec::grow").status,
    "added"
  );
  assert.equal(
    dReg.entries.find((e) => e.function === "regex::dfa::compile").status,
    "regressed"
  );

  // Preset 3: Recursive stack in inclusive mode vs self mode
  const pRec = PROFILE_DIFF_PRESETS.find((p) => p.id === "pdiff-recursive");
  const dRecIncl = compareProfiles(pRec.baseFolded, pRec.candFolded, {
    baseLabel: pRec.baseLabel,
    candLabel: pRec.candLabel,
    inclusive: true,
  });
  const evalExpr = dRecIncl.entries.find((e) => e.function === "eval_expr");
  assert.ok(evalExpr, "expected eval_expr in inclusive diff");
  assert.equal(evalExpr.basePct, 85);
  assert.ok(Math.abs(evalExpr.candPct - (400 / 600) * 100) < 1e-6);
  assert.equal(evalExpr.status, "improved");
  assert.ok(buildProfileDiffCliCommand(dRecIncl, "json").includes("--inclusive"));
  assert.ok(buildProfileDiffCliCommand(dRecIncl, "json").includes("--format json"));

  // Text, JSON, and zero-inline-style diverging SVG output
  for (const rep of [dFix, dReg, dRecIncl]) {
    const txt = renderProfileDiffText(rep);
    assert.ok(txt.includes("oa profile-diff"));
    const js = JSON.parse(renderProfileDiffJson(rep));
    assert.equal(js.entries.length, rep.entries.length);
    const svg = renderProfileDiffSvg(rep);
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(!/\bstyle=/i.test(svg), "diverging profile diff SVG must not contain inline style=");
    assert.ok(svg.includes("<rect "));
    assert.ok(svg.includes("oa-svg-pdiff-zero"));
  }
});

test("browser DOM initialization wires 3-tab role=tablist keyboard a11y, Compare Gate, Suite Budgets, Profile Diff, and index.html IDs", () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  for (const id of [
    "oa-stats-sim",
    "oa-mode-tabs",
    "oa-tab-compare",
    "oa-tab-suite",
    "oa-tab-pdiff",
    "oa-panel-compare",
    "oa-panel-suite",
    "oa-panel-pdiff",
    "oa-presets",
    "oa-base-samples",
    "oa-cand-samples",
    "oa-base-rss",
    "oa-cand-rss",
    "oa-max-rss",
    "oa-threshold",
    "oa-alpha",
    "oa-equivalent",
    "oa-status",
    "oa-plot",
    "oa-result",
    "oa-verdict",
    "oa-speedup",
    "oa-ci",
    "oa-pvalue",
    "oa-base-stats",
    "oa-cand-stats",
    "oa-rss-stats",
    "oa-cli-cmd",
    "oa-s-presets",
    "oa-s-tag",
    "oa-s-filter",
    "oa-s-toml",
    "oa-s-table-body",
    "oa-s-verdict",
    "oa-s-rules",
    "oa-s-cli-cmd",
    "oa-s-format-group",
    "oa-s-output",
    "oa-s-output-code",
    "oa-p-presets",
    "oa-p-min-delta",
    "oa-p-inclusive",
    "oa-p-base",
    "oa-p-cand",
    "oa-p-chart",
    "oa-p-summary",
    "oa-p-cli-cmd",
    "oa-p-format-group",
    "oa-p-output",
    "oa-p-output-code",
  ]) {
    assert.ok(indexHtml.includes(`id="${id}"`), `index.html missing id="${id}"`);
  }

  function makeEl(tag, initial = {}) {
    const listeners = {};
    const attrs = Object.assign({}, initial.attrs || {});
    let text = "";
    let focused = 0;
    return {
      tagName: tag.toUpperCase(),
      type: initial.type || "",
      className: initial.className || "",
      value: initial.value ?? "",
      checked: Boolean(initial.checked),
      hidden: Boolean(initial.hidden),
      title: "",
      children: [],
      get focusCount() {
        return focused;
      },
      focus() {
        focused += 1;
      },
      get textContent() {
        return text;
      },
      set textContent(v) {
        text = String(v);
        this.children = [];
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      setAttribute(k, v) {
        attrs[k] = String(v);
      },
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
      },
      addEventListener(evt, fn) {
        (listeners[evt] ||= []).push(fn);
      },
      dispatch(evt, evObj) {
        for (const fn of listeners[evt] || []) fn(evObj);
      },
      querySelectorAll(sel) {
        if (sel === ".preset-btn") {
          return this.children.filter((c) => c.className.split(/\s+/).includes("preset-btn"));
        }
        if (sel === "[data-oa-suite-format]") {
          return this.children.filter((c) => c.getAttribute("data-oa-suite-format") !== null);
        }
        if (sel === "[data-oa-pdiff-format]") {
          return this.children.filter((c) => c.getAttribute("data-oa-pdiff-format") !== null);
        }
        return [];
      },
    };
  }

  const sFmtText = makeEl("button", { attrs: { "data-oa-suite-format": "text", "aria-pressed": "true" } });
  const sFmtJson = makeEl("button", { attrs: { "data-oa-suite-format": "json", "aria-pressed": "false" } });
  const sFmtSarif = makeEl("button", { attrs: { "data-oa-suite-format": "sarif", "aria-pressed": "false" } });
  const sFmtGroup = makeEl("div");
  sFmtGroup.appendChild(sFmtText);
  sFmtGroup.appendChild(sFmtJson);
  sFmtGroup.appendChild(sFmtSarif);

  const pFmtText = makeEl("button", { attrs: { "data-oa-pdiff-format": "text", "aria-pressed": "true" } });
  const pFmtJson = makeEl("button", { attrs: { "data-oa-pdiff-format": "json", "aria-pressed": "false" } });
  const pFmtGroup = makeEl("div");
  pFmtGroup.appendChild(pFmtText);
  pFmtGroup.appendChild(pFmtJson);

  const elements = {
    "oa-tab-compare": makeEl("button", { attrs: { "aria-selected": "true", tabindex: "0" } }),
    "oa-tab-suite": makeEl("button", { attrs: { "aria-selected": "false", tabindex: "-1" } }),
    "oa-tab-pdiff": makeEl("button", { attrs: { "aria-selected": "false", tabindex: "-1" } }),
    "oa-panel-compare": makeEl("div", { hidden: false }),
    "oa-panel-suite": makeEl("div", { hidden: true }),
    "oa-panel-pdiff": makeEl("div", { hidden: true }),
    "oa-presets": makeEl("div"),
    "oa-base-samples": makeEl("textarea"),
    "oa-cand-samples": makeEl("textarea"),
    "oa-base-rss": makeEl("input", { value: "64.0" }),
    "oa-cand-rss": makeEl("input", { value: "62.8" }),
    "oa-max-rss": makeEl("input", { value: "10" }),
    "oa-threshold": makeEl("input", { value: "3" }),
    "oa-alpha": makeEl("input", { value: "0.01" }),
    "oa-equivalent": makeEl("input", { checked: true }),
    "oa-status": makeEl("div", { hidden: true }),
    "oa-plot": makeEl("div"),
    "oa-result": makeEl("dl"),
    "oa-verdict": makeEl("dd"),
    "oa-speedup": makeEl("dd"),
    "oa-ci": makeEl("dd"),
    "oa-pvalue": makeEl("dd"),
    "oa-base-stats": makeEl("dd"),
    "oa-cand-stats": makeEl("dd"),
    "oa-rss-stats": makeEl("dd"),
    "oa-cli-cmd": makeEl("dd"),
    "oa-s-presets": makeEl("div"),
    "oa-s-tag": makeEl("input", { value: "" }),
    "oa-s-filter": makeEl("input", { value: "" }),
    "oa-s-toml": makeEl("textarea", { value: "" }),
    "oa-s-table-body": makeEl("tbody"),
    "oa-s-verdict": makeEl("dd"),
    "oa-s-rules": makeEl("dd"),
    "oa-s-cli-cmd": makeEl("dd"),
    "oa-s-format-group": sFmtGroup,
    "oa-s-output-code": makeEl("code"),
    "oa-p-presets": makeEl("div"),
    "oa-p-min-delta": makeEl("input", { value: "0.5" }),
    "oa-p-inclusive": makeEl("input", { checked: false }),
    "oa-p-base": makeEl("textarea", { value: "" }),
    "oa-p-cand": makeEl("textarea", { value: "" }),
    "oa-p-chart": makeEl("div"),
    "oa-p-summary": makeEl("dd"),
    "oa-p-cli-cmd": makeEl("dd"),
    "oa-p-format-group": pFmtGroup,
    "oa-p-output-code": makeEl("code"),
  };

  let onReady = null;
  const mockDoc = {
    addEventListener(evt, fn) {
      if (evt === "DOMContentLoaded") onReady = fn;
    },
    getElementById(id) {
      return elements[id] || null;
    },
    createElement(tag) {
      return makeEl(tag);
    },
    createElementNS(_ns, tag) {
      return makeEl(tag);
    },
  };

  const src = fs.readFileSync(path.join(__dirname, "..", "assets", "oa-stats-demo.js"), "utf8");
  vm.runInNewContext(src, { document: mockDoc });
  assert.ok(onReady);
  onReady();

  // --- Tablist roving tabindex & keyboard navigation ---
  let prevented = false;
  elements["oa-tab-compare"].dispatch("keydown", {
    key: "ArrowRight",
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, true);
  assert.equal(elements["oa-tab-suite"].getAttribute("aria-selected"), "true");
  assert.equal(elements["oa-tab-suite"].getAttribute("tabindex"), "0");
  assert.equal(elements["oa-tab-compare"].getAttribute("tabindex"), "-1");
  assert.equal(elements["oa-panel-suite"].hidden, false);
  assert.equal(elements["oa-panel-compare"].hidden, true);
  assert.equal(elements["oa-tab-suite"].focusCount, 1);

  elements["oa-tab-suite"].dispatch("keydown", { key: "End" });
  assert.equal(elements["oa-tab-pdiff"].getAttribute("aria-selected"), "true");
  assert.equal(elements["oa-panel-pdiff"].hidden, false);

  elements["oa-tab-pdiff"].dispatch("keydown", { key: "ArrowLeft" });
  assert.equal(elements["oa-tab-suite"].getAttribute("aria-selected"), "true");

  elements["oa-tab-suite"].dispatch("keydown", { key: "Home" });
  assert.equal(elements["oa-tab-compare"].getAttribute("aria-selected"), "true");
  assert.equal(elements["oa-panel-compare"].hidden, false);

  // --- Tab 1: Compare Gate ---
  const presetBtns = elements["oa-presets"].children;
  assert.equal(presetBtns.length, 5);
  assert.ok(elements["oa-verdict"].textContent.startsWith("Faster:"));
  assert.equal(elements["oa-verdict"].className, "policy-ok");
  assert.equal(elements["oa-plot"].children.length, 1);
  assert.equal(elements["oa-plot"].children[0].tagName, "SVG");

  presetBtns[2].dispatch("click");
  assert.ok(elements["oa-verdict"].textContent.startsWith("ParetoWarning:"));
  assert.equal(elements["oa-verdict"].className, "policy-warn");

  elements["oa-max-rss"].value = "50";
  elements["oa-max-rss"].dispatch("input");
  assert.ok(elements["oa-verdict"].textContent.startsWith("Faster:"));

  elements["oa-equivalent"].checked = false;
  elements["oa-equivalent"].dispatch("change");
  assert.ok(elements["oa-verdict"].textContent.startsWith("EquivalenceFailed:"));
  assert.equal(elements["oa-verdict"].className, "policy-block");

  elements["oa-base-samples"].value = "abc, 10";
  elements["oa-base-samples"].dispatch("input");
  assert.equal(elements["oa-status"].hidden, false);
  assert.equal(elements["oa-result"].hidden, true);
  assert.equal(elements["oa-plot"].hidden, true);

  // --- Tab 2: Suite Budgets (oa.toml) ---
  elements["oa-tab-suite"].dispatch("click");
  const sBtns = elements["oa-s-presets"].children;
  assert.equal(sBtns.length, 3);
  assert.ok(elements["oa-s-verdict"].textContent.startsWith("PASS (exit 0)"));
  assert.equal(elements["oa-s-table-body"].children.length, 3);

  // Click Wall Budget Breach (OA005) -> SARIF 2.1.0 output
  sBtns[1].dispatch("click");
  assert.ok(elements["oa-s-verdict"].textContent.startsWith("FAIL (exit 1)"));
  assert.equal(elements["oa-s-rules"].textContent, "OA005");
  sFmtSarif.dispatch("click");
  const sarif = JSON.parse(elements["oa-s-output-code"].textContent);
  assert.equal(sarif.runs[0].results[0].ruleId, "OA005");
  assert.equal(elements["oa-s-cli-cmd"].textContent, "oa suite oa.toml --format sarif");

  // Click RSS Regression + Tag Filter -> --tag fast turns FAIL into PASS
  sBtns[2].dispatch("click");
  assert.ok(elements["oa-s-verdict"].textContent.startsWith("FAIL (exit 1)"));
  elements["oa-s-tag"].value = "fast";
  elements["oa-s-tag"].dispatch("input");
  assert.ok(elements["oa-s-verdict"].textContent.startsWith("PASS (exit 0)"));
  assert.equal(elements["oa-s-table-body"].children.length, 2);
  assert.ok(elements["oa-s-cli-cmd"].textContent.includes("--tag fast"));

  // --- Tab 3: Profile Diff ---
  elements["oa-tab-pdiff"].dispatch("click");
  const pBtns = elements["oa-p-presets"].children;
  assert.equal(pBtns.length, 3);
  assert.equal(elements["oa-p-chart"].children.length, 1);
  assert.equal(elements["oa-p-chart"].children[0].tagName, "SVG");
  assert.equal(elements["oa-p-cli-cmd"].textContent, "oa profile-diff before.folded after.folded");

  // Click Recursive Stack preset (--inclusive enabled) -> switch to JSON
  pBtns[2].dispatch("click");
  assert.equal(elements["oa-p-inclusive"].checked, true);
  pFmtJson.dispatch("click");
  const pdJson = JSON.parse(elements["oa-p-output-code"].textContent);
  assert.equal(pdJson.inclusive, true);
  assert.ok(elements["oa-p-cli-cmd"].textContent.includes("--inclusive --format json"));

  // Malformed folded stack reports clean parse error and hides chart
  elements["oa-p-cand"].value = "invalid_line";
  elements["oa-p-cand"].dispatch("input");
  assert.ok(elements["oa-p-summary"].textContent.includes("Parse error"));
  assert.equal(elements["oa-p-chart"].hidden, true);
});

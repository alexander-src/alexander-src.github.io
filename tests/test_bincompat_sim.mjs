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
  DISTRO_BASELINES,
  CHECK_SARIF_RULES,
  PRESETS,
  parseVersion,
  compareVersions,
  parseVersionTag,
  parseX86IsaLevel,
  normalizeMachine,
  gnuPropertiesX86IsaLevel,
  gnuPropertiesHasCet,
  gnuPropertiesLabel,
  validateAllowSymbolSpec,
  wildcardMatch,
  symbolRuleMatches,
  lookupDistro,
  lookupTarget,
  sonameMatches,
  evaluatePolicy,
  buildCliCommand,
  renderCheckText,
  renderCheckJson,
  renderCheckSarif,
  summarizeProfile,
} = require("../assets/bincompat-sim.js");

function presetById(id) {
  const found = PRESETS.find((p) => p.id === id);
  assert.ok(found, `missing preset ${id}`);
  return found;
}

function ruleIds(res) {
  return res.violations.map((v) => v.ruleId);
}

test("numeric version parsing and comparison edge cases", () => {
  assert.equal(compareVersions("2.9", "2.28"), -1);
  assert.equal(compareVersions("2.28", "2.9"), 1);
  assert.equal(compareVersions("2.4", "2.34"), -1);
  assert.equal(compareVersions("2.2.5", "2.3"), -1);
  assert.equal(compareVersions("2.3", "2.3.0"), 0);
  assert.equal(compareVersions("2.34", "2.34.0.0"), 0);
  assert.equal(compareVersions("3.4.9", "3.4.32"), -1);
  assert.equal(compareVersions("3.4.32", "3.4.32"), 0);

  for (const bad of ["", ".", ".1", "1.", "1..2", "+1.2", "-1.2", "1.2a", " 1.2", "4294967296"]) {
    assert.equal(parseVersion(bad), null, `expected invalid version for ${JSON.stringify(bad)}`);
  }

  assert.deepEqual(parseVersionTag("GLIBC_2.38"), {
    kind: "versioned",
    family: "GLIBC",
    version: "2.38",
    parts: [2, 38],
  });
  assert.deepEqual(parseVersionTag("GLIBC_ABI_DT_RELR"), {
    kind: "abi_tag",
    raw: "GLIBC_ABI_DT_RELR",
  });
});

test("distro baselines, aliases, and full BC001..BC016 SARIF rule catalog", () => {
  assert.equal(DISTRO_BASELINES.length, 14);
  assert.equal(CHECK_SARIF_RULES.length, 16);
  assert.deepEqual(
    CHECK_SARIF_RULES.map((r) => r.id),
    [
      "BC001", "BC002", "BC003", "BC004",
      "BC005", "BC006", "BC007", "BC008",
      "BC009", "BC010", "BC011", "BC012",
      "BC013", "BC014", "BC015", "BC016",
    ]
  );
  assert.equal(CHECK_SARIF_RULES[12].name, "MissingCet");
  assert.equal(CHECK_SARIF_RULES[13].name, "MissingBti");
  assert.equal(CHECK_SARIF_RULES[14].name, "MissingPac");
  assert.equal(CHECK_SARIF_RULES[15].name, "X86IsaNoteExceeded");

  assert.equal(lookupDistro("rhel8").id, "rhel-8");
  assert.equal(lookupDistro("manylinux_2_28").id, "rhel-8");
  assert.equal(lookupDistro("manylinux2014").id, "centos-7");
  assert.equal(lookupDistro("focal").id, "ubuntu-20.04");
  assert.equal(lookupDistro("bullseye").id, "debian-11");
  assert.equal(lookupDistro("jammy").id, "ubuntu-22.04");
  assert.equal(lookupDistro("noble").id, "ubuntu-24.04");
  assert.equal(lookupTarget("alpine").libc, "musl");
  assert.equal(lookupTarget("musl").id, "alpine");
  assert.equal(lookupTarget("unknown-distro"), null);
});

test("SONAME exact and unversioned .so prefix matching", () => {
  assert.equal(sonameMatches("libssl.so.3", "libssl.so.3"), true);
  assert.equal(sonameMatches("libssl.so.3", "libssl.so"), true);
  assert.equal(sonameMatches("libssl.so.1.1", "libssl.so"), true);
  assert.equal(sonameMatches("libssl3.so", "libssl.so"), false);
  assert.equal(sonameMatches("libc.so.60", "libc.so.6"), false);
});

test("BC001..BC012 compatibility, hardening, libc, and DT_NEEDED rules", () => {
  const ubuntu24 = presetById("ubuntu24-cpp");
  const staticMusl = presetById("static-rust-musl");
  const legacy = presetById("legacy-unhardened");
  const wheel = presetById("manylinux-wheel");
  const alpineDyn = presetById("alpine-dynamic-musl");

  // BC001 (GLIBC + GLIBCXX exceeded) and BC002 (GLIBC_ABI_DT_RELR) on RHEL 8
  const r1 = evaluatePolicy(ubuntu24, { target: "rhel-8" });
  assert.equal(r1.passed, false);
  assert.equal(r1.exitCode, 1);
  assert.deepEqual(
    r1.violations.map((v) => `${v.ruleId}:${v.family || v.tag}`),
    ["BC001:GLIBC", "BC002:GLIBC_ABI_DT_RELR", "BC001:GLIBCXX"]
  );

  // Same Ubuntu 24.04 binary passes ubuntu-24.04 with full hardening + CET + v3
  const r2 = evaluatePolicy(ubuntu24, {
    target: "ubuntu-24.04",
    requirePie: true,
    minRelro: "full",
    requireNx: true,
    requireCanary: true,
    requireFortify: true,
    forbidRpath: true,
    forbidTextrel: true,
    requireCet: true,
    maxX86Isa: "v3",
  });
  assert.equal(r2.passed, true);
  assert.equal(r2.exitCode, 0);

  // BC002 via SHT_DYNAMIC DT_RELR fallback (without GLIBC_ABI_DT_RELR version tag)
  const dtRelrOnly = { ...wheel, hasDtRelr: true };
  const rRelr = evaluatePolicy(dtRelrOnly, { target: "rhel-8" });
  assert.deepEqual(ruleIds(rRelr), ["BC002"]);
  assert.equal(rRelr.violations[0].tag, "DT_RELR");

  // BC003..BC007, BC011, BC012 on legacy-unhardened
  const rLegacy = evaluatePolicy(legacy, {
    target: "rhel-8",
    forbidRpath: true,
    requirePie: true,
    minRelro: "full",
    requireNx: true,
    requireCanary: true,
    requireFortify: true,
    forbidTextrel: true,
  });
  assert.equal(rLegacy.passed, false);
  assert.equal(rLegacy.exitCode, 1);
  assert.deepEqual(ruleIds(rLegacy), [
    "BC003",
    "BC004",
    "BC005",
    "BC006",
    "BC007",
    "BC011",
    "BC012",
  ]);

  // Partial RELRO satisfies minRelro="partial"
  assert.equal(evaluatePolicy(legacy, { target: "rhel-8", minRelro: "partial" }).passed, true);

  // BC003 catches DT_RUNPATH
  const withRunpath = { ...wheel, runpath: "$ORIGIN/../lib" };
  const rRunpath = evaluatePolicy(withRunpath, { target: "rhel-8", forbidRpath: true });
  assert.deepEqual(ruleIds(rRunpath), ["BC003"]);
  assert.equal(rRunpath.violations[0].entry, "DT_RUNPATH");

  // BC008: musl dynamic binary on glibc target, and glibc binary on alpine/musl target
  const rMuslOnDebian = evaluatePolicy(alpineDyn, { target: "debian-12" });
  assert.deepEqual(ruleIds(rMuslOnDebian), ["BC008"]);
  assert.equal(rMuslOnDebian.violations[0].detected, "musl");
  assert.equal(rMuslOnDebian.violations[0].expected, "glibc");

  const rMuslOnAlpine = evaluatePolicy(alpineDyn, {
    target: "alpine",
    requirePie: true,
    minRelro: "full",
    requireNx: true,
    requireCanary: true,
    requireFortify: true,
  });
  assert.equal(rMuslOnAlpine.passed, true);

  const rGlibcOnAlpine = evaluatePolicy(wheel, { target: "alpine" });
  assert.deepEqual(ruleIds(rGlibcOnAlpine), ["BC008"]);
  assert.equal(rGlibcOnAlpine.violations[0].detected, "glibc");
  assert.equal(rGlibcOnAlpine.violations[0].expected, "musl");

  // Static-PIE Rust musl binary passes glibc and alpine targets
  for (const target of ["centos-7", "rhel-8", "ubuntu-24.04", "alpine"]) {
    const rStatic = evaluatePolicy(staticMusl, {
      target,
      requirePie: true,
      minRelro: "full",
      requireNx: true,
      requireCanary: true,
      requireFortify: true,
      forbidRpath: true,
      forbidTextrel: true,
      maxX86Isa: "v1",
    });
    assert.equal(rStatic.passed, true, `static-pie musl should pass ${target}`);
  }

  // BC009 and BC010
  const rNeeded = evaluatePolicy(ubuntu24, {
    target: "ubuntu-24.04",
    forbidNeeded: "libssl.so, libstdc++.so.6",
    allowNeeded: "libc.so.6",
  });
  assert.deepEqual(ruleIds(rNeeded), ["BC009", "BC009", "BC010"]);
  assert.equal(rNeeded.violations[0].library, "libstdc++.so.6");
  assert.equal(rNeeded.violations[1].library, "libssl.so.3");
  assert.equal(rNeeded.violations[2].library, "libm.so.6");
});

test("PT_GNU_PROPERTY helpers and BC013..BC016 rules with architecture gating", () => {
  // parseX86IsaLevel parity with bincompat/src/policy.rs
  assert.equal(parseX86IsaLevel("v1"), 1);
  assert.equal(parseX86IsaLevel("V2"), 2);
  assert.equal(parseX86IsaLevel("x86-64-v3"), 3);
  assert.equal(parseX86IsaLevel("X86-64-V4"), 4);
  assert.equal(parseX86IsaLevel(2), 2);
  for (const bad of ["", "v0", "v5", "avx2", 0, 5]) {
    assert.equal(parseX86IsaLevel(bad), null, `expected null for ${JSON.stringify(bad)}`);
  }

  assert.equal(gnuPropertiesX86IsaLevel({ x86IsaNeeded: 0x1 }), 1);
  assert.equal(gnuPropertiesX86IsaLevel({ x86IsaNeeded: 0x3 }), 2);
  assert.equal(gnuPropertiesX86IsaLevel({ x86IsaNeeded: 0x7 }), 3);
  assert.equal(gnuPropertiesX86IsaLevel({ x86IsaNeeded: 0xf }), 4);
  assert.equal(gnuPropertiesX86IsaLevel({ x86IsaNeeded: 0x0 }), null);
  assert.equal(gnuPropertiesX86IsaLevel({ x86IsaNeeded: null }), null);

  assert.equal(gnuPropertiesHasCet({ cetIbt: true, cetShstk: true }), true);
  assert.equal(gnuPropertiesHasCet({ cetIbt: true, cetShstk: false }), false);
  assert.equal(gnuPropertiesHasCet({ cetIbt: false, cetShstk: true }), false);
  assert.equal(
    gnuPropertiesLabel({ cetIbt: true, cetShstk: true, x86IsaNeeded: 0x7 }),
    "CET=IBT+SHSTK, x86-64-v3"
  );
  assert.equal(
    gnuPropertiesLabel({ aarch64Bti: true, aarch64Pac: true }),
    "BTI=yes, PAC=yes"
  );
  assert.equal(gnuPropertiesLabel({}), null);

  const x86V3NoCet = presetById("x86-v3-no-cet");
  const armHardened = presetById("aarch64-bti-pac");
  const armLegacy = presetById("aarch64-no-bti-pac");
  const wheel = presetById("manylinux-wheel");

  // BC013 (IBT without SHSTK) + BC016 (v3 exceeds v2); BTI/PAC ignored on x86-64
  const rX86 = evaluatePolicy(x86V3NoCet, {
    target: "rhel-8",
    requireCet: true,
    requireBti: true,
    requirePac: true,
    maxX86Isa: "v2",
  });
  assert.equal(rX86.passed, false);
  assert.deepEqual(ruleIds(rX86), ["BC013", "BC016"]);
  assert.equal(rX86.violations[0].kind, "missing_cet");
  assert.equal(rX86.violations[1].kind, "x86_isa_note_exceeded");
  assert.equal(rX86.violations[1].found, 3);
  assert.equal(rX86.violations[1].max, 2);

  // Same x86-64-v3 binary passes --max-x86-isa v3 when --require-cet is off
  assert.equal(evaluatePolicy(x86V3NoCet, { target: "rhel-8", maxX86Isa: "v3" }).passed, true);

  // Full CET + v2 wheel passes --require-cet and --max-x86-isa v2, fails v1 with BC016
  assert.equal(
    evaluatePolicy(wheel, { target: "rhel-8", requireCet: true, maxX86Isa: "v2" }).passed,
    true
  );
  const rWheelV1 = evaluatePolicy(wheel, { target: "rhel-8", maxX86Isa: "v1" });
  assert.deepEqual(ruleIds(rWheelV1), ["BC016"]);
  assert.equal(rWheelV1.violations[0].found, 2);
  assert.equal(rWheelV1.violations[0].max, 1);

  // ARM64 BTI+PAC binary passes BTI, PAC, and ignores x86-64 CET and x86 ISA ceiling
  const rArmOk = evaluatePolicy(armHardened, {
    target: "rhel-9",
    requireCet: true,
    requireBti: true,
    requirePac: true,
    maxX86Isa: "v1",
  });
  assert.equal(rArmOk.passed, true);

  // ARM64 unprotected binary fails BC014 (BTI) and BC015 (PAC), ignores BC013 (CET)
  const rArmFail = evaluatePolicy(armLegacy, {
    target: "rhel-8",
    requireCet: true,
    requireBti: true,
    requirePac: true,
    maxX86Isa: "v1",
  });
  assert.equal(rArmFail.passed, false);
  assert.deepEqual(ruleIds(rArmFail), ["BC014", "BC015"]);
  assert.equal(rArmFail.violations[0].kind, "missing_bti");
  assert.equal(rArmFail.violations[1].kind, "missing_pac");

  // Single-bit ARM64 cases: BTI-only fails BC015; PAC-only fails BC014
  const btiOnly = {
    ...armLegacy,
    gnuProperties: { cetIbt: false, cetShstk: false, aarch64Bti: true, aarch64Pac: false, x86IsaNeeded: null },
  };
  assert.deepEqual(
    ruleIds(evaluatePolicy(btiOnly, { target: "rhel-8", requireBti: true, requirePac: true })),
    ["BC015"]
  );
  const pacOnly = {
    ...armLegacy,
    gnuProperties: { cetIbt: false, cetShstk: false, aarch64Bti: false, aarch64Pac: true, x86IsaNeeded: null },
  };
  assert.deepEqual(
    ruleIds(evaluatePolicy(pacOnly, { target: "rhel-8", requireBti: true, requirePac: true })),
    ["BC014"]
  );

  // Invalid --max-x86-isa throws
  assert.throws(
    () => evaluatePolicy(x86V3NoCet, { target: "rhel-8", maxX86Isa: "v5" }),
    /Invalid --max-x86-isa/
  );
});

test("symbol suppression validation, wildcard globs, weak symbols, and non-suppression of GLIBC_ABI_DT_RELR", () => {
  // validateAllowSymbolSpec parity
  assert.equal(validateAllowSymbolSpec("arc4random"), true);
  assert.equal(validateAllowSymbolSpec("arc4random@GLIBC_2.36"), true);
  assert.equal(validateAllowSymbolSpec("pthread_*@GLIBC_2.*"), true);
  assert.equal(validateAllowSymbolSpec(""), false);
  assert.equal(validateAllowSymbolSpec("@GLIBC_2.36"), false);
  assert.equal(validateAllowSymbolSpec("arc4random@"), false);

  // wildcardMatch and symbolRuleMatches parity with bincompat/src/policy.rs
  assert.equal(wildcardMatch("pthread_*", "pthread_create"), true);
  assert.equal(wildcardMatch("__isoc2?_strtol", "__isoc23_strtol"), true);
  assert.equal(wildcardMatch("__isoc2?_strtol", "__isoc234_strtol"), false);
  assert.equal(symbolRuleMatches("arc4random", "arc4random", "GLIBC_2.36"), true);
  assert.equal(symbolRuleMatches("arc4random", "arc4random_buf", "GLIBC_2.36"), false);
  assert.equal(symbolRuleMatches("arc4random@GLIBC_2.36", "arc4random", "GLIBC_2.36"), true);
  assert.equal(symbolRuleMatches("arc4random@GLIBC_2.36", "arc4random", "GLIBC_2.38"), false);
  assert.equal(symbolRuleMatches("__isoc2?_strtol@GLIBC_2.3*", "__isoc23_strtol", "GLIBC_2.38"), true);
  assert.equal(symbolRuleMatches("__isoc2?_strtol@GLIBC_2.3*", "__isoc23_strtol", "GLIBC_2.28"), false);

  const probe = presetById("weak-symbol-probe");
  const wheel = presetById("manylinux-wheel");

  // Without suppressions on rhel-8: 2 BC001 violations + 1 BC002 (GLIBC_ABI_DT_RELR)
  const rRaw = evaluatePolicy(probe, { target: "rhel-8" });
  assert.equal(rRaw.passed, false);
  assert.deepEqual(ruleIds(rRaw), ["BC001", "BC001", "BC002"]);
  assert.deepEqual(rRaw.suppressedSymbols, []);

  // --ignore-weak-symbols waives arc4random@GLIBC_2.36 and dlopen@GLIBC_2.34,
  // drops GLIBC_2.36 violation, keeps strong pthread_create@GLIBC_2.34 + BC002
  const rWeak = evaluatePolicy(probe, { target: "rhel-8", ignoreWeakSymbols: true });
  assert.equal(rWeak.passed, false);
  assert.deepEqual(ruleIds(rWeak), ["BC001", "BC002"]);
  assert.deepEqual(rWeak.suppressedSymbols, [
    "arc4random@GLIBC_2.36",
    "dlopen@GLIBC_2.34",
  ]);
  assert.equal(rWeak.violations[0].rawTag, "GLIBC_2.34");
  assert.deepEqual(
    rWeak.violations[0].symbols.map((s) => s.name),
    ["pthread_create"]
  );
  assert.equal(rWeak.violations[1].tag, "GLIBC_ABI_DT_RELR");

  // Adding --allow-symbol pthread_*@GLIBC_2.34 waives all BC001 symbols,
  // yet GLIBC_ABI_DT_RELR (BC002) STILL cannot be suppressed!
  const rBoth = evaluatePolicy(probe, {
    target: "rhel-8",
    ignoreWeakSymbols: true,
    allowSymbols: "pthread_*@GLIBC_2.34, *@GLIBC_ABI_DT_RELR, *",
  });
  assert.equal(rBoth.passed, false);
  assert.deepEqual(ruleIds(rBoth), ["BC002"]);
  assert.equal(rBoth.violations[0].tag, "GLIBC_ABI_DT_RELR");
  assert.deepEqual(rBoth.suppressedSymbols, [
    "arc4random@GLIBC_2.36",
    "dlopen@GLIBC_2.34",
    "pthread_create@GLIBC_2.34",
  ]);

  // Even a synthetic weak symbol attached to GLIBC_ABI_DT_RELR must NOT be suppressed
  const syntheticRelrWeak = {
    ...wheel,
    hasDtRelr: true,
    requirements: [
      {
        library: "libc.so.6",
        rawTag: "GLIBC_ABI_DT_RELR",
        symbols: [{ name: "__relr_hook", weak: true, hidden: false }],
      },
    ],
  };
  const rSyntheticRelr = evaluatePolicy(syntheticRelrWeak, {
    target: "rhel-8",
    ignoreWeakSymbols: true,
    allowSymbols: ["*", "*@GLIBC_ABI_DT_RELR"],
  });
  assert.equal(rSyntheticRelr.passed, false);
  assert.deepEqual(ruleIds(rSyntheticRelr), ["BC002"]);
  assert.deepEqual(rSyntheticRelr.suppressedSymbols, []);

  // Tag-only versioned requirement (empty dynsym symbols) cannot be suppressed
  const tagOnlyVer = {
    ...wheel,
    requirements: [{ library: "libc.so.6", rawTag: "GLIBC_2.38", symbols: [] }],
  };
  const rTagOnly = evaluatePolicy(tagOnlyVer, {
    target: "rhel-8",
    ignoreWeakSymbols: true,
    allowSymbols: "*",
  });
  assert.deepEqual(ruleIds(rTagOnly), ["BC001"]);
  assert.deepEqual(rTagOnly.suppressedSymbols, []);

  // Suppressing all violating symbols flips FAIL -> PASS when no ABI tag fails
  const rWheelWaived = evaluatePolicy(wheel, {
    target: "centos-7",
    allowSymbols: "fcntl*, stat?",
  });
  assert.equal(rWheelWaived.passed, true);
  assert.equal(rWheelWaived.exitCode, 0);
  assert.deepEqual(rWheelWaived.suppressedSymbols, [
    "fcntl64@GLIBC_2.28",
    "statx@GLIBC_2.28",
  ]);

  // Symbols within ceiling are NOT reported as suppressed
  const rNoExceed = evaluatePolicy(probe, {
    target: "ubuntu-24.04",
    ignoreWeakSymbols: true,
    allowSymbols: "arc4random, pthread_*",
  });
  assert.equal(rNoExceed.passed, true);
  assert.deepEqual(rNoExceed.suppressedSymbols, []);

  // Malformed --allow-symbol entries are recorded without throwing
  const rMalformed = evaluatePolicy(probe, {
    target: "rhel-8",
    allowSymbols: "arc4random@, @GLIBC_2.34, pthread_*",
  });
  assert.deepEqual(rMalformed.invalidAllowSymbols, ["arc4random@", "@GLIBC_2.34"]);
  assert.deepEqual(rMalformed.suppressedSymbols, ["pthread_create@GLIBC_2.34"]);
});

test("CLI preview, Text, JSON, and SARIF 2.1.0 formatting parity", () => {
  const probe = presetById("weak-symbol-probe");
  const x86V3NoCet = presetById("x86-v3-no-cet");

  const resSuppressed = evaluatePolicy(probe, {
    target: "rhel-8",
    ignoreWeakSymbols: true,
    allowSymbols: "pthread_*@GLIBC_2.34",
    requirePie: true,
    minRelro: "full",
    requireNx: true,
    requireCanary: true,
    forbidRpath: true,
    forbidTextrel: true,
    requireCet: true,
    maxX86Isa: "v2",
  });

  // CLI command quotes glob patterns and emits exact bincompat flags
  const cliText = buildCliCommand(resSuppressed, "text");
  assert.ok(cliText.startsWith("bincompat check --target rhel-8 "));
  assert.ok(cliText.includes("--ignore-weak-symbols"));
  assert.ok(cliText.includes("--allow-symbol 'pthread_*@GLIBC_2.34'"));
  assert.ok(cliText.includes("--require-cet"));
  assert.ok(cliText.includes("--max-x86-isa v2"));
  assert.ok(!cliText.includes("--format "));
  assert.ok(cliText.endsWith(" build/release/tls-agent"));

  const cliSarif = buildCliCommand(resSuppressed, "sarif");
  assert.ok(cliSarif.includes("--format sarif"));

  // Text output includes gnu-property line and Suppressed Symbols block
  const text = renderCheckText(resSuppressed);
  assert.ok(text.includes("gnu-property  : CET=IBT+SHSTK, x86-64-v2"));
  assert.ok(text.includes("Policy Status: FAIL (exit 1"));
  assert.ok(text.includes("suppressed: 3"));
  assert.ok(text.includes("Suppressed Symbols (3):"));
  assert.ok(text.includes("  - arc4random@GLIBC_2.36"));
  assert.ok(text.includes("  - dlopen@GLIBC_2.34"));
  assert.ok(text.includes("  - pthread_create@GLIBC_2.34"));

  // JSON output includes suppressed_symbols, machine, and gnu_properties
  const jsonObj = JSON.parse(renderCheckJson(resSuppressed));
  assert.equal(jsonObj.schema_version, "1");
  assert.equal(jsonObj.command, "check");
  assert.equal(jsonObj.machine, "x86-64");
  assert.deepEqual(jsonObj.suppressed_symbols, [
    "arc4random@GLIBC_2.36",
    "dlopen@GLIBC_2.34",
    "pthread_create@GLIBC_2.34",
  ]);
  assert.deepEqual(jsonObj.gnu_properties, {
    cet_ibt: true,
    cet_shstk: true,
    aarch64_bti: false,
    aarch64_pac: false,
    x86_isa_needed: 3,
    x86_isa_level: 2,
  });

  // SARIF 2.1.0 includes all 16 rules and run properties.suppressedSymbols when non-empty
  const sarifSuppressed = JSON.parse(renderCheckSarif(resSuppressed));
  assert.equal(sarifSuppressed.version, "2.1.0");
  assert.equal(sarifSuppressed.runs[0].tool.driver.rules.length, 16);
  assert.deepEqual(sarifSuppressed.runs[0].properties, {
    command: "check",
    suppressedSymbols: [
      "arc4random@GLIBC_2.36",
      "dlopen@GLIBC_2.34",
      "pthread_create@GLIBC_2.34",
    ],
  });

  // SARIF omits runs[0].properties when suppressedSymbols is empty and maps BC013/BC016 indices
  const resIsa = evaluatePolicy(x86V3NoCet, {
    target: "rhel-8",
    requireCet: true,
    maxX86Isa: "v2",
  });
  const sarifIsa = JSON.parse(renderCheckSarif(resIsa));
  assert.equal(sarifIsa.runs[0].properties, undefined);
  assert.equal(sarifIsa.runs[0].results.length, 2);
  assert.equal(sarifIsa.runs[0].results[0].ruleId, "BC013");
  assert.equal(sarifIsa.runs[0].results[0].ruleIndex, 12);
  assert.equal(sarifIsa.runs[0].results[1].ruleId, "BC016");
  assert.equal(sarifIsa.runs[0].results[1].ruleIndex, 15);
  for (const item of sarifIsa.runs[0].results) {
    const rule = sarifIsa.runs[0].tool.driver.rules[item.ruleIndex];
    assert.equal(rule.id, item.ruleId);
    assert.equal(item.level, "error");
    assert.ok(item.locations[0].physicalLocation.artifactLocation.uri.length > 0);
  }

  // JSON for BC016 includes found/max fields
  const jsonIsa = JSON.parse(renderCheckJson(resIsa));
  const bc016 = jsonIsa.violations.find((v) => v.rule_id === "BC016");
  assert.equal(bc016.kind, "x86_isa_note_exceeded");
  assert.equal(bc016.found, 3);
  assert.equal(bc016.max, 2);
});

test("preset invariants and index.html DOM control IDs stay in sync", () => {
  assert.ok(PRESETS.length >= 7, `expected at least 7 presets, got ${PRESETS.length}`);
  const seenIds = new Set();
  for (const preset of PRESETS) {
    assert.ok(!seenIds.has(preset.id), `duplicate preset id: ${preset.id}`);
    seenIds.add(preset.id);
    assert.ok(preset.label.length > 0);
    assert.ok(preset.note.length > 0);
    assert.ok(preset.path.length > 0);
    assert.ok(
      normalizeMachine(preset.machine) === "x86-64" || normalizeMachine(preset.machine) === "aarch64",
      `unexpected preset machine for ${preset.id}: ${preset.machine}`
    );
    assert.ok(preset.gnuProperties && typeof preset.gnuProperties === "object");
    assert.ok(summarizeProfile(preset).includes(preset.path));

    // Every preset evaluates cleanly against every supported target baseline
    for (const target of [...DISTRO_BASELINES.map((d) => d.id), "alpine"]) {
      const res = evaluatePolicy(preset, {
        target,
        requirePie: true,
        minRelro: "full",
        requireNx: true,
        requireCanary: true,
        forbidRpath: true,
        requireFortify: true,
        forbidTextrel: true,
        requireCet: true,
        requireBti: true,
        requirePac: true,
        maxX86Isa: "v2",
        ignoreWeakSymbols: true,
      });
      const sarif = JSON.parse(renderCheckSarif(res));
      for (const item of sarif.runs[0].results) {
        assert.equal(sarif.runs[0].tool.driver.rules[item.ruleIndex].id, item.ruleId);
      }
    }
  }

  // Verify every DOM element ID referenced by bincompat-sim.js exists in index.html
  const indexHtml = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const requiredIds = [
    "bincompat-sim",
    "bc-presets",
    "bc-target-select",
    "bc-max-x86-isa",
    "bc-forbid-needed",
    "bc-allow-needed",
    "bc-allow-symbol",
    "bc-req-pie",
    "bc-req-relro",
    "bc-req-nx",
    "bc-req-canary",
    "bc-forbid-rpath",
    "bc-req-fortify",
    "bc-forbid-textrel",
    "bc-req-cet",
    "bc-req-bti",
    "bc-req-pac",
    "bc-ignore-weak",
    "bc-format-group",
    "bc-binary",
    "bc-verdict",
    "bc-diagnostics",
    "bc-suppressed",
    "bc-cli-cmd",
    "bc-output",
    "bc-output-code",
  ];
  for (const id of requiredIds) {
    assert.ok(
      indexHtml.includes(`id="${id}"`),
      `index.html is missing required simulator control id="${id}"`
    );
  }
});

test("browser DOM initialization wires presets, GNU properties, suppressions, CLI preview, and formats", () => {
  function makeEl(tag, initial = {}) {
    const listeners = {};
    const attrs = Object.assign({}, initial.attrs || {});
    const el = {
      tagName: tag.toUpperCase(),
      type: initial.type || "",
      className: initial.className || "",
      value: initial.value ?? "",
      checked: Boolean(initial.checked),
      textContent: "",
      title: "",
      children: [],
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
      dispatch(evt) {
        for (const fn of listeners[evt] || []) fn();
      },
      querySelectorAll(sel) {
        if (sel === ".preset-btn") {
          return this.children.filter((c) => c.className.split(/\s+/).includes("preset-btn"));
        }
        if (sel === "[data-bc-format]") {
          return this.children.filter((c) => c.getAttribute("data-bc-format") !== null);
        }
        return [];
      },
    };
    return el;
  }

  const fmtText = makeEl("button", { attrs: { "data-bc-format": "text", "aria-pressed": "true" } });
  const fmtJson = makeEl("button", { attrs: { "data-bc-format": "json", "aria-pressed": "false" } });
  const fmtSarif = makeEl("button", { attrs: { "data-bc-format": "sarif", "aria-pressed": "false" } });
  const formatGroup = makeEl("div");
  formatGroup.appendChild(fmtText);
  formatGroup.appendChild(fmtJson);
  formatGroup.appendChild(fmtSarif);

  const elements = {
    "bc-presets": makeEl("div"),
    "bc-target-select": makeEl("select", { value: "rhel-8" }),
    "bc-max-x86-isa": makeEl("select", { value: "" }),
    "bc-forbid-needed": makeEl("input", { value: "" }),
    "bc-allow-needed": makeEl("input", { value: "" }),
    "bc-allow-symbol": makeEl("input", { value: "" }),
    "bc-req-pie": makeEl("input", { checked: true }),
    "bc-req-relro": makeEl("input", { checked: true }),
    "bc-req-nx": makeEl("input", { checked: true }),
    "bc-req-canary": makeEl("input", { checked: true }),
    "bc-forbid-rpath": makeEl("input", { checked: true }),
    "bc-req-fortify": makeEl("input", { checked: false }),
    "bc-forbid-textrel": makeEl("input", { checked: true }),
    "bc-req-cet": makeEl("input", { checked: false }),
    "bc-req-bti": makeEl("input", { checked: false }),
    "bc-req-pac": makeEl("input", { checked: false }),
    "bc-ignore-weak": makeEl("input", { checked: false }),
    "bc-format-group": formatGroup,
    "bc-binary": makeEl("dd"),
    "bc-verdict": makeEl("dd"),
    "bc-diagnostics": makeEl("dd"),
    "bc-suppressed": makeEl("dd"),
    "bc-cli-cmd": makeEl("dd"),
    "bc-output-code": makeEl("code"),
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
  };

  const src = fs.readFileSync(path.join(__dirname, "..", "assets", "bincompat-sim.js"), "utf8");
  vm.runInNewContext(src, { document: mockDoc });
  assert.ok(onReady, "expected DOMContentLoaded listener");
  onReady();

  // All presets rendered as buttons
  const presetBtns = elements["bc-presets"].children;
  assert.equal(presetBtns.length, PRESETS.length);
  assert.ok(elements["bc-cli-cmd"].textContent.startsWith("bincompat check --target rhel-8"));

  // Click x86-64-v3 AVX2 Build (IBT only), enable --require-cet and --max-x86-isa v2
  const idxV3 = PRESETS.findIndex((p) => p.id === "x86-v3-no-cet");
  presetBtns[idxV3].dispatch("click");
  elements["bc-req-cet"].checked = true;
  elements["bc-req-cet"].dispatch("change");
  elements["bc-max-x86-isa"].value = "v2";
  elements["bc-max-x86-isa"].dispatch("change");
  assert.ok(elements["bc-diagnostics"].textContent.includes("BC013"));
  assert.ok(elements["bc-diagnostics"].textContent.includes("BC016"));
  assert.ok(elements["bc-cli-cmd"].textContent.includes("--require-cet"));
  assert.ok(elements["bc-cli-cmd"].textContent.includes("--max-x86-isa v2"));

  // Click ARM64 Unprotected (No BTI/PAC), enable --require-bti and --require-pac
  const idxArm = PRESETS.findIndex((p) => p.id === "aarch64-no-bti-pac");
  presetBtns[idxArm].dispatch("click");
  elements["bc-req-bti"].checked = true;
  elements["bc-req-bti"].dispatch("change");
  elements["bc-req-pac"].checked = true;
  elements["bc-req-pac"].dispatch("change");
  assert.ok(elements["bc-diagnostics"].textContent.includes("BC014"));
  assert.ok(elements["bc-diagnostics"].textContent.includes("BC015"));
  assert.ok(!elements["bc-diagnostics"].textContent.includes("BC013"));

  // Click Weak glibc Probe + DT_RELR, enable --ignore-weak-symbols + --allow-symbol, check SARIF
  const idxWeak = PRESETS.findIndex((p) => p.id === "weak-symbol-probe");
  presetBtns[idxWeak].dispatch("click");
  elements["bc-ignore-weak"].checked = true;
  elements["bc-ignore-weak"].dispatch("change");
  elements["bc-allow-symbol"].value = "pthread_*@GLIBC_2.34";
  elements["bc-allow-symbol"].dispatch("input");
  assert.ok(elements["bc-suppressed"].textContent.includes("3 waived:"));
  assert.ok(elements["bc-diagnostics"].textContent.includes("BC002"));
  assert.ok(!elements["bc-diagnostics"].textContent.includes("BC001"));

  fmtSarif.dispatch("click");
  assert.ok(elements["bc-cli-cmd"].textContent.includes("--format sarif"));
  const sarif = JSON.parse(elements["bc-output-code"].textContent);
  assert.equal(sarif.runs[0].tool.driver.rules.length, 16);
  assert.equal(sarif.runs[0].properties.suppressedSymbols.length, 3);
  assert.deepEqual(
    sarif.runs[0].results.map((r) => r.ruleId),
    ["BC002"]
  );
});

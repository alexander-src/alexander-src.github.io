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
  EXPORT_DIFF_RULES,
  PRESETS,
  TREE_PRESETS,
  EXPORTS_DIFF_PRESETS,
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
  normalizePosixPath,
  originDirFor,
  libDirToken,
  expandElfTokens,
  rebaseUnderSysroot,
  expandSearchList,
  defaultSystemDirs,
  resolveDependencyTree,
  buildTreeCliCommand,
  renderTreeText,
  renderTreeJson,
  formatQualifiedExport,
  parseExportsSpec,
  diffExportedAbi,
  buildExportsDiffCliCommand,
  renderExportsDiffText,
  renderExportsDiffJson,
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
  assert.equal(jsonObj.tool_version, "0.10.0");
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
  assert.equal(sarifSuppressed.runs[0].tool.driver.version, "0.10.0");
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
    "bc-mode-tabs",
    "bc-tab-policy",
    "bc-tab-tree",
    "bc-tab-exports",
    "bc-panel-policy",
    "bc-panel-tree",
    "bc-panel-exports",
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
    "bc-t-presets",
    "bc-t-rpath",
    "bc-t-runpath",
    "bc-t-search-path",
    "bc-t-sysroot",
    "bc-t-no-default",
    "bc-t-hint",
    "bc-t-status",
    "bc-t-floor",
    "bc-t-cli-cmd",
    "bc-t-format-group",
    "bc-t-output",
    "bc-t-output-code",
    "bc-e-presets",
    "bc-e-old",
    "bc-e-new",
    "bc-e-verdict",
    "bc-e-rules",
    "bc-e-cli-cmd",
    "bc-e-format-group",
    "bc-e-output",
    "bc-e-output-code",
  ];
  for (const id of requiredIds) {
    assert.ok(
      indexHtml.includes(`id="${id}"`),
      `index.html is missing required simulator control id="${id}"`
    );
  }
});

test("bincompat tree: $ORIGIN/$LIB expansion, RPATH vs RUNPATH precedence, cycles, missing libs, sysroot, and transitive floor", () => {
  // Token expansion and POSIX normalization parity with bincompat/src/tree.rs
  assert.equal(normalizePosixPath("/opt/acme/bin/../lib/./"), "/opt/acme/lib");
  assert.equal(originDirFor("/opt/acme/bin/worker"), "/opt/acme/bin");
  assert.equal(libDirToken("x86-64"), "lib64");
  assert.equal(libDirToken("aarch64"), "lib64");
  assert.equal(expandElfTokens("$ORIGIN/../$LIB:$ORIGIN_KEEP:${ORIGIN}/sub:${LIB}", "/opt/bin", "lib64"), "/opt/bin/../lib64:$ORIGIN_KEEP:/opt/bin/sub:lib64");
  assert.equal(rebaseUnderSysroot("/srv/sysroot", "/lib/x86_64-linux-gnu"), "/srv/sysroot/lib/x86_64-linux-gnu");
  assert.deepEqual(
    expandSearchList("$ORIGIN/../lib:/opt/vendor/lib:", "/opt/acme/bin", "lib64", "/srv/sysroot"),
    ["/opt/acme/lib", "/srv/sysroot/opt/vendor/lib", "."]
  );
  assert.equal(defaultSystemDirs("x86-64", "/srv/sysroot")[0], "/srv/sysroot/lib/x86_64-linux-gnu");

  assert.equal(TREE_PRESETS.length, 3);
  const originPreset = TREE_PRESETS.find((p) => p.id === "origin-relocatable");
  const missingPreset = TREE_PRESETS.find((p) => p.id === "missing-bundled");
  const cyclePreset = TREE_PRESETS.find((p) => p.id === "circular-cycle");
  assert.ok(originPreset && missingPreset && cyclePreset);

  // 1. Relocatable $ORIGIN app resolves via DT_RUNPATH and computes transitive GLIBC 2.34 + GLIBCXX 3.4.30
  const tOrigin = resolveDependencyTree(originPreset, {});
  assert.equal(tOrigin.passed, true);
  assert.equal(tOrigin.exitCode, 0);
  assert.equal(tOrigin.summary.uniqueResolved, 5);
  assert.equal(tOrigin.summary.missingCount, 0);
  assert.equal(tOrigin.summary.cycleCount, 0);
  assert.deepEqual(tOrigin.summary.maxVersions, { GLIBC: "2.34", GLIBCXX: "3.4.30" });
  assert.equal(tOrigin.summary.minCompatibleDistro, "ubuntu-22.04");
  assert.equal(tOrigin.rootChildren[0].source, "runpath");
  assert.equal(tOrigin.rootChildren[0].resolvedPath, "/opt/acme/lib/libacme_core.so.1");
  assert.equal(tOrigin.rootChildren[0].children[0].resolvedPath, "/opt/acme/lib/libacme_crypto.so.2");
  // Deduplicated libc.so.6 appears as [seen] after first expansion
  assert.equal(tOrigin.rootChildren[2].status, "seen");

  // --sysroot /srv/sysroot rebases system libs while $ORIGIN still resolves bundled libs
  const tSysroot = resolveDependencyTree(originPreset, { sysroot: "/srv/sysroot" });
  assert.equal(tSysroot.passed, true);
  assert.ok(
    tSysroot.resolvedLibraries.some((l) => l.path === "/srv/sysroot/lib/x86_64-linux-gnu/libc.so.6")
  );
  assert.ok(buildTreeCliCommand(tSysroot, "text").includes("--sysroot /srv/sysroot"));

  // --no-default-paths causes system libs to become missing (exit 1)
  const tNoDef = resolveDependencyTree(originPreset, { noDefaultPaths: true });
  assert.equal(tNoDef.passed, false);
  assert.equal(tNoDef.exitCode, 1);
  assert.ok(tNoDef.summary.missingLibraries.includes("libc.so.6"));
  assert.ok(buildTreeCliCommand(tNoDef, "json").includes("--no-default-paths"));
  assert.ok(buildTreeCliCommand(tNoDef, "json").includes("--format json"));

  // --max-depth 1 triggers depth-limit on libraries with transitive deps
  const tDepth = resolveDependencyTree(originPreset, { maxDepth: 1 });
  assert.equal(tDepth.summary.depthLimitedCount, 2);
  assert.equal(tDepth.rootChildren[0].status, "depth-limit");
  assert.ok(buildTreeCliCommand(tDepth, "text").includes("--max-depth 1"));

  // 2. Missing bundled library starts at exit 1; --search-path /app/vendor fixes it and raises GLIBC -> 2.35
  const tMissing = resolveDependencyTree(missingPreset, {});
  assert.equal(tMissing.passed, false);
  assert.equal(tMissing.exitCode, 1);
  assert.deepEqual(tMissing.summary.missingLibraries, ["libplugin_codec.so.4"]);
  assert.equal(tMissing.summary.maxVersions.GLIBC, "2.31");

  const tFixedSearch = resolveDependencyTree(missingPreset, { searchPaths: "/app/vendor" });
  assert.equal(tFixedSearch.passed, true);
  assert.equal(tFixedSearch.exitCode, 0);
  assert.equal(tFixedSearch.rootChildren[0].source, "search-path");
  assert.equal(tFixedSearch.summary.maxVersions.GLIBC, "2.35");
  assert.equal(tFixedSearch.summary.minCompatibleDistro, "ubuntu-22.04");
  assert.ok(buildTreeCliCommand(tFixedSearch, "text").includes("--search-path /app/vendor"));

  // 3. Circular DT_NEEDED cycle with inherited DT_RPATH vs non-inherited DT_RUNPATH
  const tCycleRpath = resolveDependencyTree(cyclePreset, {});
  assert.equal(tCycleRpath.passed, true);
  assert.equal(tCycleRpath.exitCode, 0);
  assert.equal(tCycleRpath.summary.cycleCount, 1);
  assert.equal(tCycleRpath.rootChildren[0].source, "rpath");
  assert.equal(tCycleRpath.rootChildren[0].children[0].source, "rpath");
  assert.equal(tCycleRpath.rootChildren[0].children[0].children[0].status, "cycle");

  // Moving $ORIGIN/../lib from DT_RPATH to DT_RUNPATH prevents inheritance into libalpha -> libbeta MISSING!
  const tCycleRunpath = resolveDependencyTree(cyclePreset, {
    rpathOverride: "",
    runpathOverride: "$ORIGIN/../lib",
  });
  assert.equal(tCycleRunpath.passed, false);
  assert.equal(tCycleRunpath.exitCode, 1);
  assert.equal(tCycleRunpath.rootChildren[0].source, "runpath");
  assert.equal(tCycleRunpath.rootChildren[0].children[0].status, "missing");
  assert.deepEqual(tCycleRunpath.summary.missingLibraries, ["libbeta.so.1"]);

  // Search-path precedence: RPATH beats --search-path, but --search-path beats RUNPATH
  const precedenceScenario = {
    rootPath: "/app/bin/app",
    rootElf: {
      machine: "x86-64",
      needed: ["libfoo.so.1"],
      rpath: "/rpath",
      runpath: null,
      maxVersions: {},
    },
    files: {
      "/rpath/libfoo.so.1": { machine: "x86-64", needed: [], maxVersions: { GLIBC: "2.28" } },
      "/cli/libfoo.so.1": { machine: "x86-64", needed: [], maxVersions: { GLIBC: "2.31" } },
      "/runpath/libfoo.so.1": { machine: "x86-64", needed: [], maxVersions: { GLIBC: "2.34" } },
      "/wrongarch/libfoo.so.1": { machine: "aarch64", needed: [], maxVersions: { GLIBC: "2.17" } },
    },
  };
  const precRpath = resolveDependencyTree(precedenceScenario, { searchPaths: "/cli" });
  assert.equal(precRpath.rootChildren[0].source, "rpath");
  assert.equal(precRpath.rootChildren[0].resolvedPath, "/rpath/libfoo.so.1");

  const precRunpathVsSearch = resolveDependencyTree(precedenceScenario, {
    rpathOverride: "/rpath",
    runpathOverride: "/runpath",
    searchPaths: "/cli",
  });
  // When DT_RUNPATH is present, DT_RPATH is ignored and --search-path beats DT_RUNPATH
  assert.equal(precRunpathVsSearch.rootChildren[0].source, "search-path");
  assert.equal(precRunpathVsSearch.rootChildren[0].resolvedPath, "/cli/libfoo.so.1");

  // Architecture mismatch in first search dir is skipped cleanly
  const precArchSkip = resolveDependencyTree(precedenceScenario, {
    rpathOverride: "",
    runpathOverride: "/runpath",
    searchPaths: "/wrongarch",
  });
  assert.equal(precArchSkip.rootChildren[0].source, "runpath");
  assert.equal(precArchSkip.rootChildren[0].resolvedPath, "/runpath/libfoo.so.1");

  // Text & JSON renderers
  const treeText = renderTreeText(tCycleRpath);
  assert.ok(treeText.includes("Dependency Tree:"));
  assert.ok(treeText.includes("[cycle]"));
  assert.ok(treeText.includes("Merged Max Versions: GLIBC_2.34"));
  const treeJson = JSON.parse(renderTreeJson(tCycleRpath));
  assert.equal(treeJson.command, "tree");
  assert.equal(treeJson.summary.cycle_count, 1);
  assert.equal(treeJson.summary.max_versions.GLIBC, "2.34");
});

test("bincompat exports & ABI diff: DT_VERDEF parsing, BC201, BC202, BC203, safe additions, Text and JSON", () => {
  assert.deepEqual(
    EXPORT_DIFF_RULES.map((r) => r.id),
    ["BC201", "BC202", "BC203"]
  );
  assert.equal(EXPORTS_DIFF_PRESETS.length, 3);

  assert.equal(
    formatQualifiedExport({ name: "foo", version: "LIB_1.0", isDefaultVersion: true }),
    "foo@@LIB_1.0"
  );
  assert.equal(
    formatQualifiedExport({ name: "foo", version: "LIB_0.9", isDefaultVersion: false }),
    "foo@LIB_0.9"
  );
  assert.equal(
    formatQualifiedExport({ name: "bar", version: null, isDefaultVersion: true }),
    "bar"
  );

  // Parser error cases
  assert.ok(parseExportsSpec("UNKNOWN: foo").error);
  assert.ok(parseExportsSpec("SYM: foo@@LIB_1.0 BADTYPE GLOBAL DEFAULT 0").error);
  assert.ok(parseExportsSpec("SYM: foo@@LIB_1.0 FUNC GLOBAL BADVIS 0").error);
  assert.ok(parseExportsSpec("SYM: foo@@LIB_1.0 FUNC GLOBAL DEFAULT -5").error);

  const safePreset = EXPORTS_DIFF_PRESETS.find((p) => p.id === "safe-minor");
  const removePreset = EXPORTS_DIFF_PRESETS.find((p) => p.id === "breaking-removal");
  const demotePreset = EXPORTS_DIFF_PRESETS.find((p) => p.id === "default-demotion-type-flip");

  // 1. Safe minor release: PASS (exit 0), +1 verdef, +2 exports
  const dSafe = diffExportedAbi(safePreset.baselineSpec, safePreset.candidateSpec, {
    baselinePath: safePreset.baselinePath,
    candidatePath: safePreset.candidatePath,
  });
  assert.equal(dSafe.error, null);
  assert.equal(dSafe.passed, true);
  assert.equal(dSafe.exitCode, 0);
  assert.deepEqual(dSafe.regressions, []);
  assert.deepEqual(dSafe.improvements.addedVerdefs, ["LIBCODEC_1.1"]);
  assert.deepEqual(dSafe.improvements.addedExports, [
    "codec_decode_batch@@LIBCODEC_1.1",
    "codec_set_threads@@LIBCODEC_1.1",
  ]);
  assert.equal(
    buildExportsDiffCliCommand(dSafe, "text"),
    "bincompat diff --check-exports dist/libcodec.so.1.0 dist/libcodec.so.1.1"
  );

  // 2. Breaking removal: BC201 (removed exports) + BC202 (removed node + changed parent chain)
  const dRemove = diffExportedAbi(removePreset.baselineSpec, removePreset.candidateSpec, {
    baselinePath: removePreset.baselinePath,
    candidatePath: removePreset.candidatePath,
  });
  assert.equal(dRemove.passed, false);
  assert.equal(dRemove.exitCode, 1);
  assert.deepEqual(
    dRemove.regressions.map((r) => r.ruleId),
    ["BC202", "BC202", "BC201", "BC201"]
  );
  assert.ok(
    dRemove.regressions.some(
      (r) => r.ruleId === "BC202" && r.version === "LIBCODEC_1.1" && r.detail.includes("removed")
    )
  );
  assert.ok(
    dRemove.regressions.some(
      (r) => r.ruleId === "BC202" && r.version === "LIBCODEC_1.2" && r.detail.includes("LIBCODEC_1.1 -> LIBCODEC_1.0")
    )
  );
  assert.ok(
    dRemove.regressions.some(
      (r) => r.ruleId === "BC201" && r.symbol === "codec_legacy_parse@LIBCODEC_1.0"
    )
  );

  // 3. Default demotion, type flip, and visibility change: all 3 BC203 cases
  const dDemote = diffExportedAbi(demotePreset.baselineSpec, demotePreset.candidateSpec, {
    baselinePath: demotePreset.baselinePath,
    candidatePath: demotePreset.candidatePath,
  });
  assert.equal(dDemote.passed, false);
  assert.equal(dDemote.exitCode, 1);
  assert.deepEqual(
    dDemote.regressions.map((r) => r.ruleId),
    ["BC203", "BC203", "BC203"]
  );
  assert.ok(dDemote.regressions.some((r) => r.detail.includes("demoted to hidden")));
  assert.ok(dDemote.regressions.some((r) => r.detail.includes("OBJECT -> FUNC")));
  assert.ok(dDemote.regressions.some((r) => r.detail.includes("DEFAULT -> PROTECTED")));
  assert.deepEqual(dDemote.improvements.addedExports, ["codec_decode@@LIBCODEC_1.2"]);

  // Text & JSON rendering parity
  const expText = renderExportsDiffText(dDemote);
  assert.ok(expText.includes("Diff Status: FAIL (regressions: 3)"));
  assert.ok(expText.includes("[BC203]"));
  assert.ok(expText.includes("Candidate Version Definitions (DT_VERDEF):"));
  const expJson = JSON.parse(renderExportsDiffJson(dDemote));
  assert.equal(expJson.command, "diff");
  assert.equal(expJson.check_exports, true);
  assert.equal(expJson.passed, false);
  assert.equal(expJson.regressions.length, 3);
  assert.equal(expJson.regressions[0].rule_id, "BC203");
  assert.equal(
    buildExportsDiffCliCommand(dDemote, "json"),
    "bincompat diff --check-exports --format json dist/libcodec.so.1.1 dist/libcodec.so.1.2"
  );
});

test("browser DOM initialization wires role=tablist keyboard a11y, Policy Gate, Dependency Tree, and DSO Exports", () => {
  function makeEl(tag, initial = {}) {
    const listeners = {};
    const attrs = Object.assign({}, initial.attrs || {});
    let focused = 0;
    const el = {
      tagName: tag.toUpperCase(),
      type: initial.type || "",
      className: initial.className || "",
      value: initial.value ?? "",
      checked: Boolean(initial.checked),
      hidden: Boolean(initial.hidden),
      textContent: "",
      title: "",
      children: [],
      get focusCount() {
        return focused;
      },
      focus() {
        focused += 1;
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
        if (sel === "[data-bc-format]") {
          return this.children.filter((c) => c.getAttribute("data-bc-format") !== null);
        }
        if (sel === "[data-bc-tree-format]") {
          return this.children.filter((c) => c.getAttribute("data-bc-tree-format") !== null);
        }
        if (sel === "[data-bc-exp-format]") {
          return this.children.filter((c) => c.getAttribute("data-bc-exp-format") !== null);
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

  const treeFmtText = makeEl("button", { attrs: { "data-bc-tree-format": "text", "aria-pressed": "true" } });
  const treeFmtJson = makeEl("button", { attrs: { "data-bc-tree-format": "json", "aria-pressed": "false" } });
  const treeFormatGroup = makeEl("div");
  treeFormatGroup.appendChild(treeFmtText);
  treeFormatGroup.appendChild(treeFmtJson);

  const expFmtText = makeEl("button", { attrs: { "data-bc-exp-format": "text", "aria-pressed": "true" } });
  const expFmtJson = makeEl("button", { attrs: { "data-bc-exp-format": "json", "aria-pressed": "false" } });
  const expFormatGroup = makeEl("div");
  expFormatGroup.appendChild(expFmtText);
  expFormatGroup.appendChild(expFmtJson);

  const elements = {
    "bc-tab-policy": makeEl("button", { attrs: { "aria-selected": "true", tabindex: "0" } }),
    "bc-tab-tree": makeEl("button", { attrs: { "aria-selected": "false", tabindex: "-1" } }),
    "bc-tab-exports": makeEl("button", { attrs: { "aria-selected": "false", tabindex: "-1" } }),
    "bc-panel-policy": makeEl("div", { hidden: false }),
    "bc-panel-tree": makeEl("div", { hidden: true }),
    "bc-panel-exports": makeEl("div", { hidden: true }),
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
    "bc-t-presets": makeEl("div"),
    "bc-t-rpath": makeEl("input", { value: "" }),
    "bc-t-runpath": makeEl("input", { value: "" }),
    "bc-t-search-path": makeEl("input", { value: "" }),
    "bc-t-sysroot": makeEl("input", { value: "" }),
    "bc-t-no-default": makeEl("input", { checked: false }),
    "bc-t-hint": makeEl("p"),
    "bc-t-status": makeEl("dd"),
    "bc-t-floor": makeEl("dd"),
    "bc-t-cli-cmd": makeEl("dd"),
    "bc-t-format-group": treeFormatGroup,
    "bc-t-output-code": makeEl("code"),
    "bc-e-presets": makeEl("div"),
    "bc-e-old": makeEl("textarea", { value: "" }),
    "bc-e-new": makeEl("textarea", { value: "" }),
    "bc-e-verdict": makeEl("dd"),
    "bc-e-rules": makeEl("dd"),
    "bc-e-cli-cmd": makeEl("dd"),
    "bc-e-format-group": expFormatGroup,
    "bc-e-output-code": makeEl("code"),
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

  // --- Tablist ARIA + roving tabindex keyboard navigation ---
  let prevented = false;
  elements["bc-tab-policy"].dispatch("keydown", {
    key: "ArrowRight",
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, true);
  assert.equal(elements["bc-tab-tree"].getAttribute("aria-selected"), "true");
  assert.equal(elements["bc-tab-tree"].getAttribute("tabindex"), "0");
  assert.equal(elements["bc-tab-policy"].getAttribute("tabindex"), "-1");
  assert.equal(elements["bc-panel-tree"].hidden, false);
  assert.equal(elements["bc-panel-policy"].hidden, true);
  assert.equal(elements["bc-tab-tree"].focusCount, 1);

  elements["bc-tab-tree"].dispatch("keydown", { key: "End" });
  assert.equal(elements["bc-tab-exports"].getAttribute("aria-selected"), "true");
  assert.equal(elements["bc-panel-exports"].hidden, false);

  elements["bc-tab-exports"].dispatch("keydown", { key: "ArrowLeft" });
  assert.equal(elements["bc-tab-tree"].getAttribute("aria-selected"), "true");

  elements["bc-tab-tree"].dispatch("keydown", { key: "Home" });
  assert.equal(elements["bc-tab-policy"].getAttribute("aria-selected"), "true");
  assert.equal(elements["bc-panel-policy"].hidden, false);

  // --- Policy Gate assertions ---
  const presetBtns = elements["bc-presets"].children;
  assert.equal(presetBtns.length, PRESETS.length);
  assert.ok(elements["bc-cli-cmd"].textContent.startsWith("bincompat check --target rhel-8"));

  const idxV3 = PRESETS.findIndex((p) => p.id === "x86-v3-no-cet");
  presetBtns[idxV3].dispatch("click");
  elements["bc-req-cet"].checked = true;
  elements["bc-req-cet"].dispatch("change");
  elements["bc-max-x86-isa"].value = "v2";
  elements["bc-max-x86-isa"].dispatch("change");
  assert.ok(elements["bc-diagnostics"].textContent.includes("BC013"));
  assert.ok(elements["bc-diagnostics"].textContent.includes("BC016"));

  const idxArm = PRESETS.findIndex((p) => p.id === "aarch64-no-bti-pac");
  presetBtns[idxArm].dispatch("click");
  elements["bc-req-bti"].checked = true;
  elements["bc-req-bti"].dispatch("change");
  elements["bc-req-pac"].checked = true;
  elements["bc-req-pac"].dispatch("change");
  assert.ok(elements["bc-diagnostics"].textContent.includes("BC014"));
  assert.ok(elements["bc-diagnostics"].textContent.includes("BC015"));
  assert.ok(!elements["bc-diagnostics"].textContent.includes("BC013"));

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

  // --- Dependency Tree tab interactions ---
  elements["bc-tab-tree"].dispatch("click");
  assert.equal(elements["bc-panel-tree"].hidden, false);
  const treeBtns = elements["bc-t-presets"].children;
  assert.equal(treeBtns.length, TREE_PRESETS.length);
  assert.ok(elements["bc-t-status"].textContent.startsWith("PASS (exit 0): 5 resolved"));
  assert.ok(elements["bc-t-floor"].textContent.includes("GLIBC_2.34"));

  // Click Missing Bundled Lib -> FAIL exit 1, then set --search-path /app/vendor -> PASS exit 0
  treeBtns[1].dispatch("click");
  assert.ok(elements["bc-t-status"].textContent.startsWith("FAIL (exit 1): 1 missing"));
  assert.equal(elements["bc-t-status"].className, "policy-block");
  elements["bc-t-search-path"].value = "/app/vendor";
  elements["bc-t-search-path"].dispatch("input");
  assert.ok(elements["bc-t-status"].textContent.startsWith("PASS (exit 0)"));
  assert.equal(elements["bc-t-status"].className, "policy-ok");
  assert.ok(elements["bc-t-cli-cmd"].textContent.includes("--search-path /app/vendor"));

  // Click Circular Cycle -> JSON format
  treeBtns[2].dispatch("click");
  assert.equal(elements["bc-t-status"].className, "policy-warn");
  treeFmtJson.dispatch("click");
  const parsedTreeJson = JSON.parse(elements["bc-t-output-code"].textContent);
  assert.equal(parsedTreeJson.command, "tree");
  assert.equal(parsedTreeJson.summary.cycle_count, 1);
  assert.ok(elements["bc-t-cli-cmd"].textContent.includes("--format json"));

  // --- DSO Exports & ABI Diff tab interactions ---
  elements["bc-tab-exports"].dispatch("click");
  assert.equal(elements["bc-panel-exports"].hidden, false);
  const expBtns = elements["bc-e-presets"].children;
  assert.equal(expBtns.length, EXPORTS_DIFF_PRESETS.length);
  assert.ok(elements["bc-e-verdict"].textContent.startsWith("PASS (exit 0)"));
  assert.equal(elements["bc-e-verdict"].className, "policy-ok");

  // Click Breaking Removal (BC201/BC202)
  expBtns[1].dispatch("click");
  assert.ok(elements["bc-e-verdict"].textContent.startsWith("FAIL (exit 1)"));
  assert.ok(elements["bc-e-rules"].textContent.includes("BC201"));
  assert.ok(elements["bc-e-rules"].textContent.includes("BC202"));

  // Click Default Demotion & Type Flip (BC203) -> JSON format
  expBtns[2].dispatch("click");
  assert.ok(elements["bc-e-rules"].textContent.includes("BC203"));
  expFmtJson.dispatch("click");
  const parsedExpJson = JSON.parse(elements["bc-e-output-code"].textContent);
  assert.equal(parsedExpJson.command, "diff");
  assert.equal(parsedExpJson.regressions.length, 3);
  assert.ok(elements["bc-e-cli-cmd"].textContent.includes("bincompat diff --check-exports --format json"));

  // Live syntax error feedback in textarea
  elements["bc-e-new"].value = "BADLINE";
  elements["bc-e-new"].dispatch("input");
  assert.ok(elements["bc-e-verdict"].textContent.includes("Parse error"));
  assert.equal(elements["bc-e-verdict"].className, "policy-block");
});

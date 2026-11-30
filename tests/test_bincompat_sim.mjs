import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  DISTRO_BASELINES,
  CHECK_SARIF_RULES,
  PRESETS,
  parseVersion,
  compareVersions,
  parseVersionTag,
  lookupDistro,
  lookupTarget,
  sonameMatches,
  evaluatePolicy,
  renderCheckText,
  renderCheckJson,
  renderCheckSarif,
} = require("../assets/bincompat-sim.js");

function presetById(id) {
  const found = PRESETS.find((p) => p.id === id);
  assert.ok(found, `missing preset ${id}`);
  return found;
}

function ruleIds(res) {
  return res.violations.map((v) => v.ruleId);
}

// 1. Numeric version comparison edge cases (never lexicographical)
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

// 2. Distro baselines & aliases parity
assert.equal(DISTRO_BASELINES.length, 14);
assert.equal(CHECK_SARIF_RULES.length, 12);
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

// 3. SONAME matching parity (exact + unversioned .so prefix)
assert.equal(sonameMatches("libssl.so.3", "libssl.so.3"), true);
assert.equal(sonameMatches("libssl.so.3", "libssl.so"), true);
assert.equal(sonameMatches("libssl.so.1.1", "libssl.so"), true);
assert.equal(sonameMatches("libssl3.so", "libssl.so"), false);
assert.equal(sonameMatches("libc.so.60", "libc.so.6"), false);

// 4. Every BC001..BC012 rule individually and in combination
{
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

  // Same Ubuntu 24.04 binary passes ubuntu-24.04 with full hardening
  const r2 = evaluatePolicy(ubuntu24, {
    target: "ubuntu-24.04",
    requirePie: true,
    minRelro: "full",
    requireNx: true,
    requireCanary: true,
    requireFortify: true,
    forbidRpath: true,
    forbidTextrel: true,
  });
  assert.equal(r2.passed, true);
  assert.equal(r2.exitCode, 0);

  // BC002 via SHT_DYNAMIC DT_RELR fallback (without GLIBC_ABI_DT_RELR version tag)
  const dtRelrOnly = { ...wheel, hasDtRelr: true };
  const rRelr = evaluatePolicy(dtRelrOnly, { target: "rhel-8" });
  assert.deepEqual(ruleIds(rRelr), ["BC002"]);
  assert.equal(rRelr.violations[0].tag, "DT_RELR");

  // BC003 (RPATH), BC004 (PIE), BC005 (RELRO), BC006 (NX), BC007 (Canary), BC011 (Fortify), BC012 (TEXTREL)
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
  const rPartial = evaluatePolicy(legacy, { target: "rhel-8", minRelro: "partial" });
  assert.equal(rPartial.passed, true);

  // BC003 also catches DT_RUNPATH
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

  // Static-PIE Rust musl binary passes both oldest glibc (centos-7) and alpine with full hardening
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
    });
    assert.equal(rStatic.passed, true, `static-pie musl should pass ${target}`);
  }

  // BC009 (forbidden DT_NEEDED) and BC010 (non-allowlisted DT_NEEDED)
  const rNeeded = evaluatePolicy(ubuntu24, {
    target: "ubuntu-24.04",
    forbidNeeded: "libssl.so, libstdc++.so.6",
    allowNeeded: "libc.so.6",
  });
  assert.deepEqual(ruleIds(rNeeded), ["BC009", "BC009", "BC010"]);
  assert.equal(rNeeded.violations[0].library, "libstdc++.so.6");
  assert.equal(rNeeded.violations[1].library, "libssl.so.3");
  assert.equal(rNeeded.violations[2].library, "libm.so.6");

  // Portable manylinux_2_28 wheel passes rhel-8 with allowlist, fails centos-7 with BC001
  const rWheelOk = evaluatePolicy(wheel, {
    target: "manylinux_2_28",
    allowNeeded: "libc.so.6, libm.so.6",
    requirePie: true,
    minRelro: "full",
    requireNx: true,
    requireCanary: true,
    requireFortify: true,
    forbidRpath: true,
    forbidTextrel: true,
  });
  assert.equal(rWheelOk.passed, true);
  assert.deepEqual(ruleIds(evaluatePolicy(wheel, { target: "centos-7" })), ["BC001"]);

  // 5. Text, JSON, and SARIF 2.1.0 output validation
  const textPass = renderCheckText(r2);
  assert.ok(textPass.includes("Policy Status: PASS (exit 0"));

  const textFail = renderCheckText(rLegacy);
  assert.ok(textFail.includes("Policy Status: FAIL (exit 1"));
  assert.ok(textFail.includes("[BC003]") && textFail.includes("[BC012]"));

  const jsonObj = JSON.parse(renderCheckJson(rLegacy));
  assert.equal(jsonObj.schema_version, "1");
  assert.equal(jsonObj.command, "check");
  assert.equal(jsonObj.passed, false);
  assert.equal(jsonObj.exit_code, 1);
  assert.equal(jsonObj.violations.length, 7);
  assert.equal(jsonObj.violations[0].rule_id, "BC003");
  assert.equal(jsonObj.violations[6].rule_id, "BC012");

  const sarifObj = JSON.parse(renderCheckSarif(rLegacy));
  assert.equal(sarifObj.version, "2.1.0");
  assert.equal(sarifObj.runs.length, 1);
  assert.equal(sarifObj.runs[0].tool.driver.name, "bincompat");
  assert.equal(sarifObj.runs[0].tool.driver.rules.length, 12);
  assert.equal(sarifObj.runs[0].results.length, 7);
  for (const resItem of sarifObj.runs[0].results) {
    const rule = sarifObj.runs[0].tool.driver.rules[resItem.ruleIndex];
    assert.equal(rule.id, resItem.ruleId);
    assert.equal(resItem.level, "error");
    assert.ok(resItem.locations[0].physicalLocation.artifactLocation.uri.length > 0);
  }
}

console.log(
  `bincompat simulator tests PASSED (${PRESETS.length} presets, ${DISTRO_BASELINES.length} glibc baselines + alpine/musl, all 12 BC001..BC012 rules, Text/JSON/SARIF 2.1.0).`
);

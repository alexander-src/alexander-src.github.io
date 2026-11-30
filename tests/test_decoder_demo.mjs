import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  PRESETS,
  TARGET_PROFILES,
  decodeX86,
  parseHexInput,
  evaluatePolicy,
} = require("../assets/decoder-demo.js");

const ALL_TARGETS = ["x86-64-v1", "x86-64-v2", "avx-no-fma", "x86-64-v3", "x86-64-v4"];

function decodeHex(hex) {
  const parsed = parseHexInput(hex);
  assert.equal(parsed.error, undefined, `unexpected parse error for "${hex}": ${parsed.error}`);
  const res = decodeX86(parsed.bytes);
  assert.equal(res.error, undefined, `unexpected decode error for "${hex}": ${res.error}`);
  return res;
}

// 1. All presets decode cleanly with accurate feature, length, and byte breakdown
assert.equal(Object.keys(TARGET_PROFILES).length, 5);
assert.ok(PRESETS.length >= 10, `expected at least 10 presets, got ${PRESETS.length}`);

const expectedPresets = {
  vfmadd213ps: { feature: "FMA3", length: 5, prefixes: "C4 E2 75", opcode: "A8", modrm: "C2" },
  vaddps: { feature: "AVX", length: 4, prefixes: "C5 F4", opcode: "58", modrm: "C2" },
  "vpaddd (ymm)": { feature: "AVX2", length: 4, prefixes: "C5 F5", opcode: "FE", modrm: "C2" },
  "vmovdqa64 (zmm)": {
    feature: "AVX-512F",
    length: 10,
    prefixes: "62 71 FD 48",
    opcode: "6F",
    modrm: "2D 8E 14 02 00",
  },
  "tzcnt (rep bsf)": {
    feature: "Baseline (x86-64-v1)",
    length: 4,
    prefixes: "F3",
    opcode: "0F BC",
    modrm: "C0",
  },
  andn: { feature: "BMI1", length: 5, prefixes: "C4 E2 70", opcode: "F2", modrm: "C2" },
  popcnt: { feature: "POPCNT", length: 4, prefixes: "F3", opcode: "0F B8", modrm: "C0" },
  aesenc: { feature: "AES-NI", length: 5, prefixes: "66", opcode: "0F 38 DC", modrm: "C1" },
  rdrand: { feature: "RDRAND", length: 3, prefixes: "none", opcode: "0F C7", modrm: "F0" },
  rdseed: { feature: "RDSEED", length: 3, prefixes: "none", opcode: "0F C7", modrm: "F8" },
};

for (const preset of PRESETS) {
  const res = decodeHex(preset.hex);
  const exp = expectedPresets[preset.label];
  assert.ok(exp, `missing test expectation for preset "${preset.label}"`);
  assert.equal(res.feature, exp.feature, `preset ${preset.label} feature`);
  assert.equal(res.length, exp.length, `preset ${preset.label} length`);
  assert.equal(res.breakdown.prefixes, exp.prefixes, `preset ${preset.label} prefixes`);
  assert.equal(res.breakdown.opcode, exp.opcode, `preset ${preset.label} opcode`);
  assert.equal(res.breakdown.modrm, exp.modrm, `preset ${preset.label} modrm`);
  assert.ok(res.breakdownText.includes(exp.opcode), `preset ${preset.label} breakdownText`);
}

// 2. Policy matrix parity with isa-audit TargetProfile::allowed_features()
const policyMatrix = {
  "Baseline (x86-64-v1)": [true, true, true, true, true],
  POPCNT: [false, true, true, true, true],
  "AES-NI": [false, false, true, true, true],
  AVX: [false, false, true, true, true],
  AVX2: [false, false, false, true, true],
  FMA3: [false, false, false, true, true],
  BMI1: [false, false, false, true, true],
  LZCNT: [false, false, false, true, true],
  "AVX-512F": [false, false, false, false, true],
  "AVX-512VL": [false, false, false, false, true],
  // Standalone extensions remain outside x86-64-v1..v4 per x86-64 psABI
  RDRAND: [false, false, false, false, false],
  RDSEED: [false, false, false, false, false],
  RDPID: [false, false, false, false, false],
};

for (const [feature, expectedPerTarget] of Object.entries(policyMatrix)) {
  ALL_TARGETS.forEach((target, idx) => {
    const verdict = evaluatePolicy(feature, target);
    assert.equal(verdict.target, target);
    assert.equal(
      verdict.allowed,
      expectedPerTarget[idx],
      `policy mismatch for ${feature} under ${target}`
    );
    assert.ok(verdict.reason.includes(target), `reason missing target ${target}`);
  });
}

// 3. Extra instruction encodings & disambiguation edge cases
{
  // REX.W 64-bit RDRAND / RDSEED
  const rdrand64 = decodeHex("48 0f c7 f0");
  assert.equal(rdrand64.feature, "RDRAND");
  assert.equal(rdrand64.length, 4);
  assert.equal(rdrand64.breakdown.prefixes, "48");

  const rdseed64 = decodeHex("48 0f c7 f8");
  assert.equal(rdseed64.feature, "RDSEED");
  assert.equal(rdseed64.length, 4);

  // Memory-operand 0F C7 /6 (mod != 3) is NOT RDRAND
  const memC7 = decodeHex("0f c7 30");
  assert.equal(memC7.feature, "Baseline (x86-64-v1)");

  // F3 0F C7 /7 is RDPID, not RDSEED
  const rdpid = decodeHex("f3 0f c7 f8");
  assert.equal(rdpid.feature, "RDPID");
  assert.equal(rdpid.mnemonic, "rdpid");

  // AESKEYGENASSIST (0F 3A DF + imm8)
  const aesKey = decodeHex("66 0f 3a df c1 01");
  assert.equal(aesKey.feature, "AES-NI");
  assert.equal(aesKey.mnemonic, "aeskeygenassist");
  assert.equal(aesKey.length, 6);
  assert.equal(aesKey.breakdown.imm, "01");

  // vzeroupper takes no ModRM
  const vzero = decodeHex("c5 f8 77");
  assert.equal(vzero.feature, "AVX");
  assert.equal(vzero.mnemonic, "vzeroupper");
  assert.equal(vzero.length, 3);
  assert.equal(vzero.breakdown.modrm, "none");

  // F3 0F BD is LZCNT (v3+), unlike baseline F3 0F BC (tzcnt / rep bsf)
  const lzcnt = decodeHex("f3 0f bd c0");
  assert.equal(lzcnt.feature, "LZCNT");
  assert.equal(evaluatePolicy(lzcnt.feature, "x86-64-v2").allowed, false);
  assert.equal(evaluatePolicy(lzcnt.feature, "x86-64-v3").allowed, true);
}

// 4. Hex input parsing & truncated/malformed VEX/EVEX/legacy error handling
{
  const withPrefix = parseHexInput("0xC4, 0xE2; 0x75 0xa8 0xc2");
  assert.deepEqual(withPrefix.bytes, [0xc4, 0xe2, 0x75, 0xa8, 0xc2]);

  assert.ok(parseHexInput("zz 01").error, "non-hex should error");
  assert.ok(parseHexInput("f 01").error, "odd-length hex token should error");
  assert.ok(decodeX86([]).error, "empty bytes should error");

  const invalidCases = [
    ["prefix only", "66 f3"],
    ["REX only", "48"],
    ["truncated VEX2", "c5 f4"],
    ["truncated VEX3", "c4 e2 75"],
    ["invalid VEX map 0", "c4 e0 75 a8 c2"],
    ["invalid VEX map 4", "c4 e4 75 a8 c2"],
    ["truncated ModRM after VEX", "c5 f4 58"],
    ["truncated SIB after VEX", "c5 f4 58 04"],
    ["conflicting legacy prefix before VEX", "66 c5 f4 58 c2"],
    ["conflicting legacy prefix before EVEX", "f3 62 71 fd 48 6f c0"],
    ["truncated EVEX prefix", "62 71 fd 48"],
    ["malformed EVEX P1 bit 2 clear", "62 71 f9 48 6f c0"],
    ["malformed EVEX P0 bit 3 set", "62 79 fd 48 6f c0"],
    ["invalid EVEX map 4", "62 74 fd 48 6f c0"],
    ["truncated EVEX displacement", "62 71 fd 48 6f 2d 8e 14"],
    ["truncated 0F escape", "0f"],
    ["truncated 0F 38", "66 0f 38"],
    ["truncated 0F 3A imm8", "66 0f 3a df c1"],
    ["truncated ModRM after 0F C7", "0f c7"],
  ];

  for (const [label, hex] of invalidCases) {
    const parsed = parseHexInput(hex);
    assert.equal(parsed.error, undefined, `parse should succeed for ${label}`);
    const res = decodeX86(parsed.bytes);
    assert.ok(res.error, `expected decode error for ${label} ("${hex}"), got ${JSON.stringify(res)}`);
  }
}

console.log(
  `Decoder demo tests PASSED (${PRESETS.length} presets, ${ALL_TARGETS.length} target policies, ` +
    `${Object.keys(policyMatrix).length} ISA matrix rows, 19 invalid/truncated cases).`
);

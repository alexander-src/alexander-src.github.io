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
  AARCH64_PRESETS,
  RISCV64_PRESETS,
  X86_FEATURES,
  AARCH64_FEATURES,
  RISCV64_FEATURES,
  RV32_OPCODE_HAS_EXT,
  ARCH_PROFILES,
  TARGET_PROFILES,
  decodeX86,
  decodeAarch64One,
  decodeAarch64,
  decodeRiscv64One,
  decodeRiscv64,
  decodeForArch,
  buildDecoderCliCommand,
  parseHexInput,
  resolveProfile,
  inferMinProfile,
  evaluatePolicy,
} = require("../assets/decoder-demo.js");

const X86_TARGETS = ARCH_PROFILES["x86-64"];
const ARM_TARGETS = ARCH_PROFILES.aarch64;
const RISCV_TARGETS = ARCH_PROFILES.riscv64;

function decodeHex(hex) {
  const parsed = parseHexInput(hex);
  assert.equal(parsed.error, undefined, `unexpected parse error for "${hex}": ${parsed.error}`);
  const res = decodeX86(parsed.bytes);
  assert.equal(res.error, undefined, `unexpected decode error for "${hex}": ${res.error}`);
  return res;
}

test("all x86-64 presets decode cleanly with accurate feature, length, and byte breakdown", () => {
  assert.equal(X86_FEATURES.length, 44);
  assert.equal(AARCH64_FEATURES.length, 17);
  assert.equal(RISCV64_FEATURES.length, 12);
  assert.equal(X86_TARGETS.length, 9);
  assert.equal(ARM_TARGETS.length, 6);
  assert.equal(RISCV_TARGETS.length, 4);
  assert.equal(Object.keys(TARGET_PROFILES).length, 19);
  assert.ok(PRESETS.length >= 12, `expected at least 12 x86-64 presets, got ${PRESETS.length}`);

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
    "vpshldw (VBMI2)": {
      feature: "AVX-512VBMI2",
      length: 7,
      prefixes: "62 F3 F5 08",
      opcode: "70",
      modrm: "C2",
      imm: "01",
    },
    "vaddph (FP16)": {
      feature: "AVX-512FP16",
      length: 6,
      prefixes: "62 F5 74 48",
      opcode: "58",
      modrm: "C2",
    },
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
    if (exp.imm) {
      assert.equal(res.breakdown.imm, exp.imm, `preset ${preset.label} imm`);
    }
    assert.ok(res.breakdownText.includes(exp.opcode), `preset ${preset.label} breakdownText`);
  }
});

test("x86-64 9-profile strict ascending hierarchy, Zen 5 / Turin boundaries, and min profile inference", () => {
  // Strictly ascending feature sets across x86-64-v1..sapphirerapids
  for (let i = 0; i + 1 < X86_TARGETS.length; i++) {
    const prev = TARGET_PROFILES[X86_TARGETS[i]].allowed;
    const next = TARGET_PROFILES[X86_TARGETS[i + 1]].allowed;
    assert.ok(prev.length < next.length, `${X86_TARGETS[i]} must be smaller than ${X86_TARGETS[i + 1]}`);
    for (const f of prev) {
      assert.ok(next.includes(f), `${X86_TARGETS[i + 1]} missing ${f} from ${X86_TARGETS[i]}`);
    }
  }

  // Alias resolution matches isa-audit/src/isa.rs
  assert.equal(resolveProfile("turin").id, "zen5");
  assert.equal(resolveProfile("genoa").id, "zen4");
  assert.equal(resolveProfile("icelake-server").id, "icelake");
  assert.equal(resolveProfile("emeraldrapids").id, "sapphirerapids");
  assert.equal(resolveProfile("sandybridge").id, "avx-no-fma");

  // Exact policy matrix across all 9 x86-64 profiles:
  // [v1, v2, avx-no-fma, v3, v4, icelake, zen4, zen5, sapphirerapids]
  const policyMatrix = {
    "Baseline (x86-64-v1)": [true, true, true, true, true, true, true, true, true],
    POPCNT: [false, true, true, true, true, true, true, true, true],
    CMPXCHG16B: [false, true, true, true, true, true, true, true, true],
    "AES-NI": [false, false, true, true, true, true, true, true, true],
    AVX: [false, false, true, true, true, true, true, true, true],
    AVX2: [false, false, false, true, true, true, true, true, true],
    FMA3: [false, false, false, true, true, true, true, true, true],
    BMI1: [false, false, false, true, true, true, true, true, true],
    LZCNT: [false, false, false, true, true, true, true, true, true],
    "AVX-512F": [false, false, false, false, true, true, true, true, true],
    "AVX-512VL": [false, false, false, false, true, true, true, true, true],
    "AVX-512CD": [false, false, false, false, true, true, true, true, true],
    // Standalone / Ice Lake+ extensions stay outside x86-64-v1..v4 per psABI
    RDRAND: [false, false, false, false, false, true, true, true, true],
    RDSEED: [false, false, false, false, false, true, true, true, true],
    RDPID: [false, false, false, false, false, true, true, true, true],
    FSGSBASE: [false, false, false, false, false, true, true, true, true],
    "AVX-512VBMI2": [false, false, false, false, false, true, true, true, true],
    // Zen 4 adds BF16; Zen 5 adds AVX-VNNI (omitting FP16); Sapphire Rapids adds FP16
    "AVX-512BF16": [false, false, false, false, false, false, true, true, true],
    "AVX-VNNI": [false, false, false, false, false, false, false, true, true],
    "AVX-512FP16": [false, false, false, false, false, false, false, false, true],
    // Post-SPR VEX extensions infer "custom"
    "AVX-IFMA": [false, false, false, false, false, false, false, false, false],
    "AVX-VNNI-INT8": [false, false, false, false, false, false, false, false, false],
    "AVX-NE-CONVERT": [false, false, false, false, false, false, false, false, false],
    SHA512: [false, false, false, false, false, false, false, false, false],
  };

  for (const [feature, expectedPerTarget] of Object.entries(policyMatrix)) {
    X86_TARGETS.forEach((target, idx) => {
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

  // Min profile inference parity with isa-audit/src/isa.rs
  assert.equal(inferMinProfile(["Baseline (x86-64-v1)"], "x86-64"), "x86-64-v1");
  assert.equal(inferMinProfile(["CMPXCHG16B"], "x86-64"), "x86-64-v2");
  assert.equal(inferMinProfile(["AVX", "AES-NI"], "x86-64"), "avx-no-fma");
  assert.equal(inferMinProfile(["AVX", "FMA3"], "x86-64"), "x86-64-v3");
  assert.equal(inferMinProfile(["AVX-512CD"], "x86-64"), "x86-64-v4");
  assert.equal(inferMinProfile(["FSGSBASE", "AVX-512VBMI2"], "x86-64"), "icelake");
  assert.equal(inferMinProfile(["AVX-512BF16"], "x86-64"), "zen4");
  assert.equal(inferMinProfile(["AVX2", "AVX-VNNI"], "x86-64"), "zen5");
  assert.equal(inferMinProfile(["AVX-512FP16"], "x86-64"), "sapphirerapids");
  for (const customFeat of ["AVX-IFMA", "AVX-VNNI-INT8", "AVX-NE-CONVERT", "SHA512"]) {
    assert.equal(inferMinProfile([customFeat], "x86-64"), "custom");
  }
});

test("Round 3 x86-64 extensions (CD, VBMI2, FP16, IFMA, VNNI-INT8, NE-CONVERT, SHA512, CX16, FSGSBASE) and contrasts", () => {
  const vectors = [
    // AVX-512CD
    ["vplzcntd xmm", "62 f2 7d 08 44 c1", "AVX-512CD", "vplzcntd", 6],
    ["vplzcntq zmm", "62 f2 fd 48 44 c1", "AVX-512CD", "vplzcntq", 6],
    ["vpconflictd xmm", "62 f2 7d 08 c4 c1", "AVX-512CD", "vpconflictd", 6],
    ["vpconflictq zmm", "62 f2 fd 48 c4 c1", "AVX-512CD", "vpconflictq", 6],
    // AVX-512VBMI2 (map 2 and map 3)
    ["vpexpandb xmm", "62 f2 7d 08 62 c1", "AVX-512VBMI2", "vpexpandb", 6],
    ["vpcompressw zmm", "62 f2 fd 48 63 c1", "AVX-512VBMI2", "vpcompressw", 6],
    ["vpshldvw xmm", "62 f2 f5 08 70 c2", "AVX-512VBMI2", "vpshldvw", 6],
    ["vpshrdvq zmm", "62 f2 f5 48 73 c2", "AVX-512VBMI2", "vpshrdvq", 6],
    ["vpshldw xmm (map3)", "62 f3 f5 08 70 c2 01", "AVX-512VBMI2", "vpshldw", 7],
    ["vpshrdq zmm (map3)", "62 f3 f5 48 73 c2 01", "AVX-512VBMI2", "vpshrdq", 7],
    // AVX-512FP16 (map 5 vector+scalar, map 6 vector+scalar, map 3 pp=0 and pp=2)
    ["vaddph zmm (map5)", "62 f5 74 48 58 c2", "AVX-512FP16", "avx512fp16", 6],
    ["vaddsh xmm (map5)", "62 f5 76 08 58 c2", "AVX-512FP16", "avx512fp16", 6],
    ["vmovsh mem (map5)", "62 f5 7e 08 11 0f", "AVX-512FP16", "avx512fp16", 6],
    ["vfmadd213ph zmm (map6)", "62 f6 75 48 a8 c2", "AVX-512FP16", "avx512fp16", 6],
    ["vfmadd213sh xmm (map6)", "62 f6 75 08 a9 c2", "AVX-512FP16", "avx512fp16", 6],
    ["vfpclassph zmm (map3)", "62 f3 7c 48 66 c9 01", "AVX-512FP16", "avx512fp16", 7],
    ["vrndscalesh xmm (pp=0)", "62 f3 74 08 0a c2 00", "AVX-512FP16", "avx512fp16", 7],
    ["vgetmantsh xmm (pp=2)", "62 f3 76 08 27 c2 00", "AVX-512FP16", "avx512fp16", 7],
    ["vreducesh xmm (pp=2)", "62 f3 76 08 57 c2 00", "AVX-512FP16", "avx512fp16", 7],
    ["vcmpsh xmm (pp=2)", "62 f3 76 08 c2 ca 00", "AVX-512FP16", "avx512fp16", 7],
    // AVX-VNNI (Zen 5 separator)
    ["vpdpbusd xmm (VEX)", "c4 e2 71 50 c2", "AVX-VNNI", "vpdpbusd", 5],
    // AVX-IFMA
    ["vpmadd52luq ymm", "c4 e2 f5 b4 c2", "AVX-IFMA", "vpmadd52luq", 5],
    ["vpmadd52huq xmm", "c4 e2 f1 b5 c2", "AVX-IFMA", "vpmadd52huq", 5],
    // AVX-VNNI-INT8
    ["vpdpbssd xmm", "c4 e2 73 50 c2", "AVX-VNNI-INT8", "vpdpbssd", 5],
    ["vpdpbsud ymm", "c4 e2 76 50 c2", "AVX-VNNI-INT8", "vpdpbsud", 5],
    ["vpdpbuuds ymm", "c4 e2 74 51 c2", "AVX-VNNI-INT8", "vpdpbuuds", 5],
    // AVX-NE-CONVERT
    ["vcvtneps2bf16 ymm (VEX)", "c4 e2 7e 72 c1", "AVX-NE-CONVERT", "vcvtneps2bf16", 5],
    ["vbcstnebf162ps ymm", "c4 e2 7e b1 07", "AVX-NE-CONVERT", "vbcstnebf162ps", 5],
    ["vcvtneeph2ps ymm", "c4 e2 7d b0 07", "AVX-NE-CONVERT", "vcvtneeph2ps", 5],
    ["vcvtneobf162ps ymm", "c4 e2 7f b0 07", "AVX-NE-CONVERT", "vcvtneobf162ps", 5],
    // SHA512
    ["vsha512rnds2 ymm", "c4 e2 77 cb c2", "SHA512", "vsha512rnds2", 5],
    ["vsha512msg1 ymm", "c4 e2 7f cc c1", "SHA512", "vsha512msg1", 5],
    ["vsha512msg2 ymm", "c4 e2 7f cd c1", "SHA512", "vsha512msg2", 5],
    // CMPXCHG16B vs CMPXCHG8B
    ["lock cmpxchg16b [rdi]", "f0 48 0f c7 0f", "CMPXCHG16B", "cmpxchg16b", 5],
    ["cmpxchg16b [rdi]", "48 0f c7 0f", "CMPXCHG16B", "cmpxchg16b", 4],
    ["cmpxchg8b [rdi] contrast", "0f c7 0f", "Baseline (x86-64-v1)", "x86-0f", 3],
    // FSGSBASE vs non-FSGSBASE 0F AE
    ["rdfsbase eax", "f3 0f ae c0", "FSGSBASE", "rdfsbase", 4],
    ["rdgsbase rax", "f3 48 0f ae c8", "FSGSBASE", "rdgsbase", 5],
    ["wrfsbase rax", "f3 48 0f ae d0", "FSGSBASE", "wrfsbase", 5],
    ["wrgsbase rax", "f3 48 0f ae d8", "FSGSBASE", "wrgsbase", 5],
    ["clflush [rdi] contrast", "0f ae 3f", "Baseline (x86-64-v1)", "x86-0f", 3],
    ["lfence contrast", "0f ae e8", "Baseline (x86-64-v1)", "x86-0f", 3],
    ["incsspd contrast (F3 0F AE /5)", "f3 0f ae e8", "Baseline (x86-64-v1)", "x86-0f", 4],
    // Existing disambiguation edge cases
    ["rdrand64", "48 0f c7 f0", "RDRAND", "rdrand", 4],
    ["rdseed64", "48 0f c7 f8", "RDSEED", "rdseed", 4],
    ["mem 0F C7 /6 contrast", "0f c7 30", "Baseline (x86-64-v1)", "x86-0f", 3],
    ["rdpid", "f3 0f c7 f8", "RDPID", "rdpid", 4],
    ["aeskeygenassist", "66 0f 3a df c1 01", "AES-NI", "aeskeygenassist", 6],
    ["vzeroupper", "c5 f8 77", "AVX", "vzeroupper", 3],
    ["lzcnt", "f3 0f bd c0", "LZCNT", "lzcnt", 4],
  ];

  for (const [name, hex, expectedFeat, expectedMnem, expectedLen] of vectors) {
    const res = decodeHex(hex);
    assert.equal(res.feature, expectedFeat, `${name}: wrong feature`);
    assert.equal(res.mnemonic, expectedMnem, `${name}: wrong mnemonic`);
    assert.equal(res.length, expectedLen, `${name}: wrong length`);
  }
});

test("hex parsing and invalid/truncated x86-64 error handling", () => {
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
});

test("AArch64 decoder classifies all 17 ARMv8/ARMv9 classes and baseline contrasts (llvm-mc verified)", () => {
  // Exact llvm-mc verified 4-byte LE vectors from isa-audit/tests/decoder_aarch64.rs
  const cases = [
    // 1. armv8-base (including baseline NEON, FP16 converts, 8-bit PMULL, exclusive atomics)
    ["nop", [0x1f, 0x20, 0x03, 0xd5], "armv8-base"],
    ["ret", [0xc0, 0x03, 0x5f, 0xd6], "armv8-base"],
    ["add x0,x1,x2", [0x20, 0x00, 0x02, 0x8b], "armv8-base"],
    ["ldr x0,[x1,#8]", [0x20, 0x04, 0x40, 0xf9], "armv8-base"],
    ["fadd s0,s1,s2", [0x20, 0x28, 0x22, 0x1e], "armv8-base"],
    ["fadd v0.4s", [0x20, 0xd4, 0x22, 0x4e], "armv8-base"],
    ["sqrdmulh v0.4s", [0x20, 0xb4, 0xa2, 0x6e], "armv8-base"],
    ["sqrdmulh v0.4s idx", [0x20, 0xd0, 0x82, 0x4f], "armv8-base"],
    ["fmla v0.4s idx", [0x20, 0x10, 0x82, 0x4f], "armv8-base"],
    ["ldaxr x0,[x1]", [0x20, 0xfc, 0x5f, 0xc8], "armv8-base"],
    ["stlxr w2,x0,[x1]", [0x20, 0xfc, 0x02, 0xc8], "armv8-base"],
    ["fcvt h0,s0", [0x00, 0xc0, 0x23, 0x1e], "armv8-base"],
    ["fcvt s0,h0", [0x00, 0x40, 0xe2, 0x1e], "armv8-base"],
    ["fcvt d0,h0", [0x00, 0xc0, 0xe2, 0x1e], "armv8-base"],
    ["fcvtn v0.4h,v1.4s", [0x20, 0x68, 0x21, 0x0e], "armv8-base"],
    ["pmull v0.8h (8-bit)", [0x20, 0xe0, 0x22, 0x0e], "armv8-base"],
    ["pmull2 v0.8h (8-bit)", [0x20, 0xe0, 0x22, 0x4e], "armv8-base"],
    // 2. arm-crc32
    ["crc32b", [0x20, 0x40, 0xc2, 0x1a], "arm-crc32"],
    ["crc32x", [0x20, 0x4c, 0xc2, 0x9a], "arm-crc32"],
    ["crc32cw", [0x20, 0x58, 0xc2, 0x1a], "arm-crc32"],
    ["crc32cx", [0x20, 0x5c, 0xc2, 0x9a], "arm-crc32"],
    // 3. arm-lse
    ["casal x", [0x41, 0xfc, 0xe0, 0xc8], "arm-lse"],
    ["caspal x", [0x82, 0xfc, 0x60, 0x48], "arm-lse"],
    ["ldaddal x", [0x41, 0x00, 0xe0, 0xf8], "arm-lse"],
    ["ldclr x", [0x41, 0x10, 0x20, 0xf8], "arm-lse"],
    ["swpal x", [0x41, 0x80, 0xe0, 0xf8], "arm-lse"],
    // 4. arm-rdm
    ["sqrdmlah v0.4s", [0x20, 0x84, 0x82, 0x6e], "arm-rdm"],
    ["sqrdmlsh s0", [0x20, 0x8c, 0x82, 0x7e], "arm-rdm"],
    ["sqrdmlah v0.4s idx", [0x20, 0xd0, 0x82, 0x6f], "arm-rdm"],
    ["sqrdmlsh h0 idx", [0x20, 0xf0, 0x42, 0x7f], "arm-rdm"],
    // 5. arm-aes
    ["aese", [0x20, 0x48, 0x28, 0x4e], "arm-aes"],
    ["aesd", [0x20, 0x58, 0x28, 0x4e], "arm-aes"],
    ["aesmc", [0x20, 0x68, 0x28, 0x4e], "arm-aes"],
    ["aesimc", [0x20, 0x78, 0x28, 0x4e], "arm-aes"],
    // 6. arm-pmull
    ["pmull v0.1q", [0x20, 0xe0, 0xe2, 0x0e], "arm-pmull"],
    ["pmull2 v0.1q", [0x20, 0xe0, 0xe2, 0x4e], "arm-pmull"],
    // 7. arm-sha2
    ["sha1c", [0x20, 0x00, 0x02, 0x5e], "arm-sha2"],
    ["sha1h", [0x20, 0x08, 0x28, 0x5e], "arm-sha2"],
    ["sha256h", [0x20, 0x40, 0x02, 0x5e], "arm-sha2"],
    ["sha512h", [0x20, 0x80, 0x62, 0xce], "arm-sha2"],
    ["sha512su0", [0x20, 0x80, 0xc0, 0xce], "arm-sha2"],
    // 8. arm-sha3
    ["eor3", [0x20, 0x0c, 0x02, 0xce], "arm-sha3"],
    ["bcax", [0x20, 0x0c, 0x22, 0xce], "arm-sha3"],
    ["rax1", [0x20, 0x8c, 0x62, 0xce], "arm-sha3"],
    ["xar", [0x20, 0x0c, 0x82, 0xce], "arm-sha3"],
    // 9. arm-fp16
    ["fadd h0,h1,h2", [0x20, 0x28, 0xe2, 0x1e], "arm-fp16"],
    ["fmadd h0,h1,h2,h3", [0x20, 0x0c, 0xc2, 0x1f], "arm-fp16"],
    ["fadd v0.8h", [0x20, 0x14, 0x42, 0x4e], "arm-fp16"],
    ["fmla v0.8h idx", [0x20, 0x10, 0x02, 0x4f], "arm-fp16"],
    ["fsqrt v0.8h", [0x20, 0xf8, 0xf9, 0x6e], "arm-fp16"],
    // 10. arm-dotprod
    ["sdot v0.4s", [0x20, 0x94, 0x82, 0x4e], "arm-dotprod"],
    ["udot v0.4s", [0x20, 0x94, 0x82, 0x6e], "arm-dotprod"],
    ["sdot idx", [0x20, 0xe0, 0x82, 0x4f], "arm-dotprod"],
    ["udot idx", [0x20, 0xe0, 0xa2, 0x6f], "arm-dotprod"],
    // 11. arm-rcpc
    ["ldaprb", [0x20, 0xc0, 0xbf, 0x38], "arm-rcpc"],
    ["ldapr x", [0x20, 0xc0, 0xbf, 0xf8], "arm-rcpc"],
    // 12. arm-pauth
    ["pacia", [0x20, 0x00, 0xc1, 0xda], "arm-pauth"],
    ["paciasp", [0x3f, 0x23, 0x03, 0xd5], "arm-pauth"],
    ["autiasp", [0xbf, 0x23, 0x03, 0xd5], "arm-pauth"],
    ["xpaci x0", [0xe0, 0x43, 0xc1, 0xda], "arm-pauth"],
    ["xpaclri", [0xff, 0x20, 0x03, 0xd5], "arm-pauth"],
    ["pacga", [0x20, 0x30, 0xc2, 0x9a], "arm-pauth"],
    ["retaa", [0xff, 0x0b, 0x5f, 0xd6], "arm-pauth"],
    ["braa", [0x01, 0x08, 0x1f, 0xd7], "arm-pauth"],
    ["braaz", [0x1f, 0x08, 0x1f, 0xd6], "arm-pauth"],
    ["ldraa", [0x20, 0x14, 0x20, 0xf8], "arm-pauth"],
    // 13. arm-bti
    ["bti", [0x1f, 0x24, 0x03, 0xd5], "arm-bti"],
    ["bti c", [0x5f, 0x24, 0x03, 0xd5], "arm-bti"],
    ["bti j", [0x9f, 0x24, 0x03, 0xd5], "arm-bti"],
    ["bti jc", [0xdf, 0x24, 0x03, 0xd5], "arm-bti"],
    // 14. arm-bf16
    ["bfdot v0.4s", [0x20, 0xfc, 0x42, 0x6e], "arm-bf16"],
    ["bfdot idx", [0x20, 0xf0, 0x42, 0x4f], "arm-bf16"],
    ["bfmmla", [0x20, 0xec, 0x42, 0x6e], "arm-bf16"],
    ["bfmlalt", [0x20, 0xfc, 0xc2, 0x6e], "arm-bf16"],
    ["bfcvt", [0x20, 0x40, 0x63, 0x1e], "arm-bf16"],
    ["bfcvtn2", [0x20, 0x68, 0xa1, 0x4e], "arm-bf16"],
    // 15. arm-i8mm
    ["smmla", [0x20, 0xa4, 0x82, 0x4e], "arm-i8mm"],
    ["ummla", [0x20, 0xa4, 0x82, 0x6e], "arm-i8mm"],
    ["usmmla", [0x20, 0xac, 0x82, 0x4e], "arm-i8mm"],
    ["usdot", [0x20, 0x9c, 0x82, 0x4e], "arm-i8mm"],
    ["sudot idx", [0x20, 0xf0, 0x02, 0x4f], "arm-i8mm"],
    // 16. arm-sve
    ["sve add", [0x20, 0x00, 0xa2, 0x04], "arm-sve"],
    ["sve fadd", [0x20, 0x00, 0x82, 0x65], "arm-sve"],
    ["sve whilelt", [0x00, 0x14, 0xa1, 0x25], "arm-sve"],
    ["sve ld1w", [0x20, 0xa0, 0x40, 0xa5], "arm-sve"],
    ["sve1 sdot", [0x20, 0x00, 0x82, 0x44], "arm-sve"],
    // 17. arm-sve2
    ["sve2 addp", [0x20, 0xa0, 0x91, 0x44], "arm-sve2"],
    ["sve2 eor3", [0x40, 0x38, 0x21, 0x04], "arm-sve2"],
    ["sve2 xar #1", [0x20, 0x34, 0xff, 0x04], "arm-sve2"],
    ["sve2 bcax", [0x40, 0x38, 0x61, 0x04], "arm-sve2"],
    ["sve2 bsl", [0x40, 0x3c, 0x21, 0x04], "arm-sve2"],
    ["sve2 mul unpred", [0x20, 0x60, 0xa2, 0x04], "arm-sve2"],
    ["sve2 whilewr", [0x00, 0x30, 0xa1, 0x25], "arm-sve2"],
    ["sve2 whilerw", [0x10, 0x30, 0xa1, 0x25], "arm-sve2"],
  ];

  const covered = new Set();
  for (const [name, raw, expectedId] of cases) {
    const insn = decodeAarch64One(raw, 0);
    assert.equal(insn.invalid, false, `${name} decoded as invalid`);
    assert.equal(insn.len, 4, `${name} wrong length`);
    assert.equal(insn.featureId, expectedId, `${name} (${insn.hexWord}) misclassified as ${insn.featureId} (${insn.mnemonic})`);
    covered.add(insn.featureId);
  }
  assert.equal(covered.size, 17, "expected all 17 AArch64 feature classes covered");
});

test("AArch64 6 strictly ascending profiles, aliases, presets, and short-tail safety", () => {
  // Strictly ascending feature sets across armv8.0-a..neoverse-v2
  for (let i = 0; i + 1 < ARM_TARGETS.length; i++) {
    const prev = TARGET_PROFILES[ARM_TARGETS[i]].allowed;
    const next = TARGET_PROFILES[ARM_TARGETS[i + 1]].allowed;
    assert.ok(prev.length < next.length, `${ARM_TARGETS[i]} must be smaller than ${ARM_TARGETS[i + 1]}`);
    for (const f of prev) {
      assert.ok(next.includes(f), `${ARM_TARGETS[i + 1]} missing ${f} from ${ARM_TARGETS[i]}`);
    }
  }
  assert.equal(TARGET_PROFILES["neoverse-v2"].allowed.length, 17);

  // Aliases
  assert.equal(resolveProfile("cortex-a53", "aarch64").id, "armv8.0-a");
  assert.equal(resolveProfile("graviton2", "aarch64").id, "armv8.2-a");
  assert.equal(resolveProfile("neoverse-n1", "aarch64").id, "armv8.2-a");
  assert.equal(resolveProfile("graviton3", "aarch64").id, "neoverse-v1");
  assert.equal(resolveProfile("graviton4", "aarch64").id, "neoverse-v2");

  // Profile inference across all 6 ARM tiers
  assert.equal(inferMinProfile(["armv8-base"], "aarch64"), "armv8.0-a");
  assert.equal(inferMinProfile(["arm-lse", "arm-crc32"], "aarch64"), "armv8.1-a");
  assert.equal(inferMinProfile(["arm-dotprod", "arm-fp16"], "aarch64"), "armv8.2-a");
  assert.equal(inferMinProfile(["arm-sha3", "arm-pauth"], "aarch64"), "armv8.4-a");
  assert.equal(inferMinProfile(["arm-sve", "arm-bf16", "arm-i8mm"], "aarch64"), "neoverse-v1");
  assert.equal(inferMinProfile(["arm-bti", "arm-sve2"], "aarch64"), "neoverse-v2");

  // All 4 AArch64 presets decode cleanly and match their expected min profiles
  assert.ok(AARCH64_PRESETS.length >= 3);
  const expectedArmPresets = [
    ["ARMv8.0-A NEON (fadd)", "armv8.0-a", ["ARMv8.0-A (Base/NEON)"]],
    ["Graviton2 (LSE + CRC32 + DotProd)", "armv8.2-a", ["ARM-LSE", "ARM-CRC32", "ARM-DOTPROD"]],
    ["Graviton3 (SVE + BF16 + I8MM + PAUTH)", "neoverse-v1", ["ARM-SVE", "ARM-BF16", "ARM-I8MM", "ARM-PAUTH"]],
    ["Graviton4 (BTI + SVE2)", "neoverse-v2", ["ARM-BTI", "ARM-SVE2"]],
  ];
  for (let i = 0; i < expectedArmPresets.length; i++) {
    const [label, expMin, expFeats] = expectedArmPresets[i];
    const preset = AARCH64_PRESETS.find((p) => p.label === label);
    assert.ok(preset, `missing AArch64 preset ${label}`);
    const parsed = parseHexInput(preset.hex);
    assert.equal(parsed.error, undefined);
    const decoded = decodeForArch("aarch64", parsed.bytes);
    assert.equal(decoded.error, undefined);
    assert.equal(decoded.minProfile, expMin, `wrong minProfile for ${label}`);
    assert.deepEqual(decoded.features, expFeats, `wrong features for ${label}`);

    // Allowed on expMin and above, blocked below
    const minIdx = ARM_TARGETS.indexOf(expMin);
    ARM_TARGETS.forEach((profId, idx) => {
      const verdict = evaluatePolicy(decoded.features, profId);
      assert.equal(verdict.allowed, idx >= minIdx, `${label} under ${profId}`);
    });
  }

  // Short-tail safety matching isa-audit/tests/decoder_aarch64.rs
  for (const shortBytes of [[], [0x1f], [0x1f, 0x20], [0x1f, 0x20, 0x03]]) {
    const one = decodeAarch64One(shortBytes, 0);
    assert.equal(one.invalid, true);
    assert.equal(one.len, shortBytes.length);
    assert.equal(one.featureId, "armv8-base");
    assert.equal(one.mnemonic, "<tail>");

    const stream = decodeAarch64(shortBytes);
    assert.ok(stream.error, `expected error for ${shortBytes.length}-byte AArch64 input`);
  }

  // Multi-instruction stream with trailing 2-byte short tail skips tail cleanly without crashing
  const withTail = decodeAarch64([0x20, 0x94, 0x82, 0x4e, 0x1f, 0x20]);
  assert.equal(withTail.error, undefined);
  assert.equal(withTail.length, 4);
  assert.equal(withTail.truncatedTail, 2);
  assert.equal(withTail.featureId, "arm-dotprod");
});

test("RISC-V 64 decoder classifies all 12 feature classes, scalar FP non-false-positives, and RVC 16-bit Zcb (llvm-mc verified)", () => {
  // Exact 12 of 128 major opcodes marked in RV32_OPCODE_HAS_EXT
  assert.equal(RV32_OPCODE_HAS_EXT.length, 128);
  assert.equal(RV32_OPCODE_HAS_EXT.filter(Boolean).length, 12);
  for (const baseOp of [0x03, 0x0f, 0x17, 0x23, 0x2f, 0x37, 0x63, 0x67, 0x6f, 0x73]) {
    assert.equal(RV32_OPCODE_HAS_EXT[baseOp], false, `baseline opcode 0x${baseOp.toString(16)} should be false`);
  }

  // Exhaustive 65,536-halfword scan for 16-bit RVC / Zcb prefilter parity
  let zcbHits = 0;
  for (let hw = 0; hw <= 0xffff; hw++) {
    if ((hw & 0x03) === 0x03) continue;
    const decoded = decodeRiscv64One([hw & 0xff, (hw >>> 8) & 0xff], 0);
    assert.equal(decoded.len, 2);
    assert.equal(decoded.invalid, false);
    const skipped = (hw & 0xe003) !== 0x8000 && (hw & 0xfc03) !== 0x9c01;
    if (skipped) {
      assert.equal(decoded.featureId, "rv64-base", `prefilter dropped 0x${hw.toString(16)}`);
    } else if (decoded.featureId === "rv-zcb") {
      zcbHits += 1;
    }
  }
  assert.ok(zcbHits > 0, "expected exhaustive 16-bit scan to find Zcb encodings");

  // Verbatim LLVM 23 llvm-mc vectors from isa-audit/tests/decoder_riscv64.rs
  const cases = [
    // 1. rv64-base (including scalar FP flw/fld/fsw/fsd/fadd/fmadd/fcvt and baseline RVC c.subw/c.addw)
    ["c.nop", [0x01, 0x00], "rv64-base"],
    ["c.jr ra", [0x82, 0x80], "rv64-base"],
    ["add x1, x2, x3", [0xb3, 0x00, 0x31, 0x00], "rv64-base"],
    ["sub x1, x2, x3", [0xb3, 0x00, 0x31, 0x40], "rv64-base"],
    ["mul x1, x2, x3", [0xb3, 0x00, 0x31, 0x02], "rv64-base"],
    ["amoadd.d", [0xaf, 0x30, 0x31, 0x00], "rv64-base"],
    ["flw f1, 0(x2) (scalar FP contrast)", [0x87, 0x20, 0x01, 0x00], "rv64-base"],
    ["fld f1, 8(x3) (scalar FP contrast)", [0x87, 0xb0, 0x81, 0x00], "rv64-base"],
    ["fsw f1, 0(x2) (scalar FP contrast)", [0x27, 0x20, 0x11, 0x00], "rv64-base"],
    ["fsd f1, 8(x3) (scalar FP contrast)", [0x27, 0xb4, 0x11, 0x00], "rv64-base"],
    ["fadd.s", [0xd3, 0x70, 0x31, 0x00], "rv64-base"],
    ["fadd.d", [0xd3, 0x70, 0x31, 0x02], "rv64-base"],
    ["fmadd.s", [0xc3, 0x70, 0x31, 0x20], "rv64-base"],
    ["fmadd.d", [0xc3, 0x70, 0x31, 0x22], "rv64-base"],
    ["fcvt.s.d", [0xd3, 0x70, 0x11, 0x40], "rv64-base"],
    ["fcvt.d.s", [0xd3, 0x00, 0x01, 0x42], "rv64-base"],
    ["c.addi x8, 4", [0x11, 0x04], "rv64-base"],
    ["c.subw x8, x9", [0x05, 0x9c], "rv64-base"],
    ["c.addw x8, x9", [0x25, 0x9c], "rv64-base"],
    // 2. rv-zba
    ["add.uw", [0xbb, 0x00, 0x31, 0x08], "rv-zba"],
    ["sh1add", [0xb3, 0x20, 0x31, 0x20], "rv-zba"],
    ["sh2add", [0xb3, 0x40, 0x31, 0x20], "rv-zba"],
    ["sh3add", [0xb3, 0x60, 0x31, 0x20], "rv-zba"],
    ["sh1add.uw", [0xbb, 0x20, 0x31, 0x20], "rv-zba"],
    ["sh2add.uw", [0xbb, 0x40, 0x31, 0x20], "rv-zba"],
    ["sh3add.uw", [0xbb, 0x60, 0x31, 0x20], "rv-zba"],
    ["slli.uw (5)", [0x9b, 0x10, 0x51, 0x08], "rv-zba"],
    ["slli.uw (33)", [0x9b, 0x10, 0x11, 0x0a], "rv-zba"],
    // 3. rv-zbb
    ["andn", [0xb3, 0x70, 0x31, 0x40], "rv-zbb"],
    ["orn", [0xb3, 0x60, 0x31, 0x40], "rv-zbb"],
    ["xnor", [0xb3, 0x40, 0x31, 0x40], "rv-zbb"],
    ["clz", [0x93, 0x10, 0x01, 0x60], "rv-zbb"],
    ["clzw", [0x9b, 0x10, 0x01, 0x60], "rv-zbb"],
    ["ctz", [0x93, 0x10, 0x11, 0x60], "rv-zbb"],
    ["ctzw", [0x9b, 0x10, 0x11, 0x60], "rv-zbb"],
    ["cpop", [0x93, 0x10, 0x21, 0x60], "rv-zbb"],
    ["cpopw", [0x9b, 0x10, 0x21, 0x60], "rv-zbb"],
    ["max", [0xb3, 0x60, 0x31, 0x0a], "rv-zbb"],
    ["maxu", [0xb3, 0x70, 0x31, 0x0a], "rv-zbb"],
    ["min", [0xb3, 0x40, 0x31, 0x0a], "rv-zbb"],
    ["minu", [0xb3, 0x50, 0x31, 0x0a], "rv-zbb"],
    ["sext.b", [0x93, 0x10, 0x41, 0x60], "rv-zbb"],
    ["sext.h", [0x93, 0x10, 0x51, 0x60], "rv-zbb"],
    ["zext.h", [0xbb, 0x40, 0x01, 0x08], "rv-zbb"],
    ["rol", [0xb3, 0x10, 0x31, 0x60], "rv-zbb"],
    ["rolw", [0xbb, 0x10, 0x31, 0x60], "rv-zbb"],
    ["ror", [0xb3, 0x50, 0x31, 0x60], "rv-zbb"],
    ["rorw", [0xbb, 0x50, 0x31, 0x60], "rv-zbb"],
    ["rori (5)", [0x93, 0x50, 0x51, 0x60], "rv-zbb"],
    ["rori (33)", [0x93, 0x50, 0x11, 0x62], "rv-zbb"],
    ["roriw", [0x9b, 0x50, 0x51, 0x60], "rv-zbb"],
    ["orc.b", [0x93, 0x50, 0x71, 0x28], "rv-zbb"],
    ["rev8", [0x93, 0x50, 0x81, 0x6b], "rv-zbb"],
    // 4. rv-zbc
    ["clmul", [0xb3, 0x10, 0x31, 0x0a], "rv-zbc"],
    ["clmulh", [0xb3, 0x30, 0x31, 0x0a], "rv-zbc"],
    ["clmulr", [0xb3, 0x20, 0x31, 0x0a], "rv-zbc"],
    // 5. rv-zbs
    ["bclr", [0xb3, 0x10, 0x31, 0x48], "rv-zbs"],
    ["bclri (5)", [0x93, 0x10, 0x51, 0x48], "rv-zbs"],
    ["bclri (37)", [0x93, 0x10, 0x51, 0x4a], "rv-zbs"],
    ["bext", [0xb3, 0x50, 0x31, 0x48], "rv-zbs"],
    ["bexti (5)", [0x93, 0x50, 0x51, 0x48], "rv-zbs"],
    ["bexti (37)", [0x93, 0x50, 0x51, 0x4a], "rv-zbs"],
    ["binv", [0xb3, 0x10, 0x31, 0x68], "rv-zbs"],
    ["binvi (37)", [0x93, 0x10, 0x51, 0x6a], "rv-zbs"],
    ["bset", [0xb3, 0x10, 0x31, 0x28], "rv-zbs"],
    ["bseti (37)", [0x93, 0x10, 0x51, 0x2a], "rv-zbs"],
    // 6. rv-zfh
    ["flh", [0x87, 0x10, 0x01, 0x00], "rv-zfh"],
    ["fsh", [0x27, 0x10, 0x11, 0x00], "rv-zfh"],
    ["fadd.h", [0xd3, 0x70, 0x31, 0x04], "rv-zfh"],
    ["fmadd.h", [0xc3, 0x70, 0x31, 0x24], "rv-zfh"],
    ["fmsub.h", [0xc7, 0x70, 0x31, 0x24], "rv-zfh"],
    ["fnmsub.h", [0xcb, 0x70, 0x31, 0x24], "rv-zfh"],
    ["fnmadd.h", [0xcf, 0x70, 0x31, 0x24], "rv-zfh"],
    ["fcvt.h.s", [0xd3, 0x70, 0x01, 0x44], "rv-zfh"],
    ["fcvt.s.h", [0xd3, 0x00, 0x21, 0x40], "rv-zfh"],
    ["fcvt.d.h", [0xd3, 0x00, 0x21, 0x42], "rv-zfh"],
    ["fmv.x.h", [0xd3, 0x00, 0x01, 0xe4], "rv-zfh"],
    // 7. rv-v (RVV 1.0)
    ["vsetvli", [0xd7, 0x70, 0x01, 0x0d], "rv-v"],
    ["vsetivli", [0xd7, 0x70, 0x92, 0xcd], "rv-v"],
    ["vsetvl", [0xd7, 0x70, 0x31, 0x80], "rv-v"],
    ["vadd.vv", [0xd7, 0x80, 0x21, 0x02], "rv-v"],
    ["vfmacc.vv", [0xd7, 0x10, 0x31, 0xb2], "rv-v"],
    ["vle8.v", [0x87, 0x00, 0x01, 0x02], "rv-v"],
    ["vle16.v", [0x87, 0x50, 0x01, 0x02], "rv-v"],
    ["vle32.v", [0x87, 0x60, 0x01, 0x02], "rv-v"],
    ["vle64.v", [0x87, 0x70, 0x01, 0x02], "rv-v"],
    ["vse8.v", [0xa7, 0x00, 0x01, 0x02], "rv-v"],
    ["vse16.v", [0xa7, 0x50, 0x01, 0x02], "rv-v"],
    ["vse32.v", [0xa7, 0x60, 0x01, 0x02], "rv-v"],
    ["vse64.v", [0xa7, 0x70, 0x01, 0x02], "rv-v"],
    // 8. rv-zknd
    ["aes64ds", [0xb3, 0x00, 0x31, 0x3a], "rv-zknd"],
    ["aes64dsm", [0xb3, 0x00, 0x31, 0x3e], "rv-zknd"],
    ["aes64im", [0x93, 0x10, 0x01, 0x30], "rv-zknd"],
    // 9. rv-zkne
    ["aes64es", [0xb3, 0x00, 0x31, 0x32], "rv-zkne"],
    ["aes64esm", [0xb3, 0x00, 0x31, 0x36], "rv-zkne"],
    ["aes64ks1i", [0x93, 0x10, 0x31, 0x31], "rv-zkne"],
    ["aes64ks2", [0xb3, 0x00, 0x31, 0x7e], "rv-zkne"],
    // 10. rv-zknh
    ["sha256sig0", [0x93, 0x10, 0x21, 0x10], "rv-zknh"],
    ["sha256sig1", [0x93, 0x10, 0x31, 0x10], "rv-zknh"],
    ["sha256sum0", [0x93, 0x10, 0x01, 0x10], "rv-zknh"],
    ["sha256sum1", [0x93, 0x10, 0x11, 0x10], "rv-zknh"],
    ["sha512sig0", [0x93, 0x10, 0x61, 0x10], "rv-zknh"],
    ["sha512sig1", [0x93, 0x10, 0x71, 0x10], "rv-zknh"],
    ["sha512sum0", [0x93, 0x10, 0x41, 0x10], "rv-zknh"],
    ["sha512sum1", [0x93, 0x10, 0x51, 0x10], "rv-zknh"],
    // 11. rv-zicond
    ["czero.eqz", [0xb3, 0x50, 0x31, 0x0e], "rv-zicond"],
    ["czero.nez", [0xb3, 0x70, 0x31, 0x0e], "rv-zicond"],
    // 12. rv-zcb (all 12 RV64 16-bit compressed instructions)
    ["c.lbu", [0x80, 0x80], "rv-zcb"],
    ["c.lhu", [0x80, 0x84], "rv-zcb"],
    ["c.lh", [0xc0, 0x84], "rv-zcb"],
    ["c.sb", [0x80, 0x88], "rv-zcb"],
    ["c.sh", [0x80, 0x8c], "rv-zcb"],
    ["c.zext.b", [0x61, 0x9c], "rv-zcb"],
    ["c.sext.b", [0x65, 0x9c], "rv-zcb"],
    ["c.zext.h", [0x69, 0x9c], "rv-zcb"],
    ["c.sext.h", [0x6d, 0x9c], "rv-zcb"],
    ["c.zext.w", [0x71, 0x9c], "rv-zcb"],
    ["c.not", [0x75, 0x9c], "rv-zcb"],
    ["c.mul", [0x45, 0x9c], "rv-zcb"],
  ];

  const covered = new Set();
  for (const [name, raw, expectedId] of cases) {
    const insn = decodeRiscv64One(raw, 0);
    assert.equal(insn.invalid, false, `${name} decoded as invalid`);
    assert.equal(insn.len, raw.length, `${name} wrong length`);
    assert.equal(insn.featureId, expectedId, `${name} misclassified as ${insn.featureId} (${insn.mnemonic})`);
    covered.add(insn.featureId);
  }
  assert.equal(covered.size, 12, "expected all 12 RISC-V 64 feature classes covered");
});

test("RISC-V 64 4 profiles, presets, mixed 16/32-bit streams, 48/64-bit lengths, short-tail safety, and CLI command", () => {
  // Profile hierarchy (rv64gc == rva20u64 subset of rva22u64 subset of rva23u64)
  for (let i = 0; i + 1 < RISCV_TARGETS.length; i++) {
    const prev = TARGET_PROFILES[RISCV_TARGETS[i]].allowed;
    const next = TARGET_PROFILES[RISCV_TARGETS[i + 1]].allowed;
    assert.ok(prev.length <= next.length);
    for (const f of prev) {
      assert.ok(next.includes(f), `${RISCV_TARGETS[i + 1]} missing ${f}`);
    }
  }
  assert.equal(TARGET_PROFILES.rva22u64.allowed.length, 5);
  assert.equal(TARGET_PROFILES.rva23u64.allowed.length, 8);

  // Aliases
  assert.equal(resolveProfile("rv64imafdc", "riscv64").id, "rv64gc");
  assert.equal(resolveProfile("rva20", "riscv64").id, "rva20u64");
  assert.equal(resolveProfile("rva22", "riscv64").id, "rva22u64");
  assert.equal(resolveProfile("rva23", "riscv64").id, "rva23u64");

  // Min profile inference (including optional crypto/Zbc -> custom)
  assert.equal(inferMinProfile(["rv64-base"], "riscv64"), "rv64gc");
  assert.equal(inferMinProfile(["rv-zba", "rv-zbb", "rv-zbs", "rv-zfh"], "riscv64"), "rva22u64");
  assert.equal(inferMinProfile(["rv-v", "rv-zicond", "rv-zcb"], "riscv64"), "rva23u64");
  for (const opt of ["rv-zbc", "rv-zknd", "rv-zkne", "rv-zknh"]) {
    assert.equal(inferMinProfile([opt], "riscv64"), "custom", `${opt} should infer custom`);
    for (const prof of RISCV_TARGETS) {
      assert.equal(evaluatePolicy(opt, prof).allowed, false, `${opt} should be blocked on ${prof}`);
    }
  }

  // All 6 RISC-V 64 presets decode cleanly and match their expected profiles
  assert.equal(RISCV64_PRESETS.length, 6);
  const expectedRvPresets = [
    ["RV64 Zba (sh2add)", "rva22u64", ["RV-Zba"], 4],
    ["RV64 RVV (vadd.vv)", "rva23u64", ["RV-V"], 4],
    ["RV64 Zfh (flh)", "rva22u64", ["RV-Zfh"], 4],
    ["RV64 Zknd (aes64ds)", "custom", ["RV-Zknd"], 4],
    ["RV64 Zcb (c.mul, 16-bit)", "rva23u64", ["RV-Zcb"], 2],
    ["RV64GC Base (flw + c.nop)", "rv64gc", ["RV64GC (Base)"], 6],
  ];
  for (const [label, expMin, expFeats, expLen] of expectedRvPresets) {
    const preset = RISCV64_PRESETS.find((p) => p.label === label);
    assert.ok(preset, `missing RISC-V 64 preset ${label}`);
    const parsed = parseHexInput(preset.hex);
    assert.equal(parsed.error, undefined);
    const decoded = decodeForArch("riscv64", parsed.bytes);
    assert.equal(decoded.error, undefined);
    assert.equal(decoded.length, expLen, `wrong length for ${label}`);
    assert.equal(decoded.minProfile, expMin, `wrong minProfile for ${label}`);
    assert.deepEqual(decoded.features, expFeats, `wrong features for ${label}`);
  }

  // Mixed 16-bit + 32-bit unaligned stream
  const mixed = [
    0x11, 0x04, // c.addi (2B, base)
    0xb3, 0x40, 0x31, 0x20, // sh2add (4B, Zba)
    0x45, 0x9c, // c.mul (2B, Zcb)
    0xb3, 0x50, 0x31, 0x0e, // czero.eqz (4B, Zicond)
    0xd7, 0x70, 0x01, 0x0d, // vsetvli (4B, V)
    0x05, 0x9c, // c.subw (2B, base)
  ];
  const mixedDec = decodeRiscv64(mixed);
  assert.equal(mixedDec.error, undefined);
  assert.equal(mixedDec.length, 18);
  assert.equal(mixedDec.instructions.length, 6);
  assert.deepEqual(mixedDec.features, ["RV-Zba", "RV-Zcb", "RV-Zicond", "RV-V"]);
  assert.equal(mixedDec.minProfile, "rva23u64");

  // 48-bit (0x1f), 64-bit (0x3f), invalid 0x7f, and short-tail safety
  assert.equal(decodeRiscv64One([0x1f, 0, 0, 0, 0, 0], 0).len, 6);
  assert.equal(decodeRiscv64One([0x1f, 0, 0, 0, 0], 0).invalid, true);
  assert.equal(decodeRiscv64One([0x3f, 0, 0, 0, 0, 0, 0, 0], 0).len, 8);
  assert.equal(decodeRiscv64One([0x3f, 0, 0, 0, 0, 0, 0], 0).invalid, true);
  const inv7f = decodeRiscv64One([0xff, 0xff], 0);
  assert.equal(inv7f.invalid, true);
  assert.equal(inv7f.len, 2);
  assert.equal(inv7f.mnemonic, "<invalid>");
  assert.ok(decodeRiscv64([0xff, 0xff]).error);
  assert.ok(decodeRiscv64([]).error);
  assert.ok(decodeRiscv64([0xb3]).error);
  assert.ok(decodeRiscv64([0xb3, 0x40, 0x31]).error);

  // Trailing 1-byte short tail skips cleanly after valid instruction
  const rvTailStream = decodeRiscv64([0x45, 0x9c, 0xb3]);
  assert.equal(rvTailStream.error, undefined);
  assert.equal(rvTailStream.length, 2);
  assert.equal(rvTailStream.truncatedTail, 1);
  assert.equal(rvTailStream.featureId, "rv-zcb");

  // CLI command preview helper across all 3 architectures
  assert.equal(
    buildDecoderCliCommand("x86-64", "zen5"),
    "isa-audit check --target zen5 ./target/release/app"
  );
  assert.equal(
    buildDecoderCliCommand("aarch64", "graviton4"),
    "isa-audit check --target neoverse-v2 ./app-arm64"
  );
  assert.equal(
    buildDecoderCliCommand("riscv64", "rva23"),
    "isa-audit check --target rva23u64 ./app-riscv64"
  );
});

test("browser DOM initialization wires x86-64, AArch64, and RISC-V 64 switching, CLI preview, and index.html IDs", () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  for (const id of [
    "decoder-arch-group",
    "decoder-presets",
    "hex-input-label",
    "hex-input",
    "policy-select",
    "decoder-status",
    "decoder-result",
    "dec-feature",
    "dec-min-profile",
    "dec-encoding",
    "dec-breakdown",
    "dec-length",
    "dec-policy",
    "dec-cli-cmd",
  ]) {
    assert.ok(indexHtml.includes(`id="${id}"`), `index.html missing id="${id}"`);
  }
  assert.ok(indexHtml.includes('data-dec-arch="riscv64"'), "index.html missing riscv64 arch button");

  function makeEl(tag, initial = {}) {
    const listeners = {};
    const attrs = Object.assign({}, initial.attrs || {});
    let text = "";
    const el = {
      tagName: tag.toUpperCase(),
      type: initial.type || "",
      className: initial.className || "",
      value: initial.value ?? "",
      hidden: Boolean(initial.hidden),
      selected: false,
      title: "",
      children: [],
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
      dispatch(evt) {
        for (const fn of listeners[evt] || []) fn();
      },
      querySelectorAll(sel) {
        if (sel === ".preset-btn") {
          return this.children.filter((c) => c.className.split(/\s+/).includes("preset-btn"));
        }
        if (sel === "[data-dec-arch]") {
          return this.children.filter((c) => c.getAttribute("data-dec-arch") !== null);
        }
        return [];
      },
    };
    return el;
  }

  const btnX86 = makeEl("button", { attrs: { "data-dec-arch": "x86-64", "aria-pressed": "true" } });
  const btnArm = makeEl("button", { attrs: { "data-dec-arch": "aarch64", "aria-pressed": "false" } });
  const btnRiscv = makeEl("button", { attrs: { "data-dec-arch": "riscv64", "aria-pressed": "false" } });
  const archGroup = makeEl("div");
  archGroup.appendChild(btnX86);
  archGroup.appendChild(btnArm);
  archGroup.appendChild(btnRiscv);

  const elements = {
    "decoder-arch-group": archGroup,
    "decoder-presets": makeEl("div"),
    "hex-input-label": makeEl("label"),
    "hex-input": makeEl("input"),
    "policy-select": makeEl("select", { value: "avx-no-fma" }),
    "decoder-status": makeEl("div", { hidden: true }),
    "decoder-result": makeEl("dl"),
    "dec-feature": makeEl("dd"),
    "dec-min-profile": makeEl("dd"),
    "dec-encoding": makeEl("dd"),
    "dec-breakdown": makeEl("dd"),
    "dec-length": makeEl("dd"),
    "dec-policy": makeEl("dd"),
    "dec-cli-cmd": makeEl("dd"),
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

  const src = fs.readFileSync(path.join(__dirname, "..", "assets", "decoder-demo.js"), "utf8");
  vm.runInNewContext(src, { document: mockDoc });
  assert.ok(onReady);
  onReady();

  // Initial x86-64 state: 12 presets, 9 profiles, CLI command updated
  assert.equal(elements["decoder-presets"].children.length, PRESETS.length);
  assert.equal(elements["policy-select"].children.length, 9);
  assert.equal(elements["dec-min-profile"].textContent, "x86-64-v3");
  assert.equal(
    elements["dec-cli-cmd"].textContent,
    "isa-audit check --target avx-no-fma ./target/release/app"
  );

  // Select Zen 5 and click vaddph (FP16) -> blocked on zen5, allowed on sapphirerapids
  const fp16Idx = PRESETS.findIndex((p) => p.label === "vaddph (FP16)");
  elements["decoder-presets"].children[fp16Idx].dispatch("click");
  elements["policy-select"].value = "zen5";
  elements["policy-select"].dispatch("change");
  assert.equal(elements["dec-min-profile"].textContent, "sapphirerapids");
  assert.equal(elements["dec-policy"].className, "policy-block");
  elements["policy-select"].value = "sapphirerapids";
  elements["policy-select"].dispatch("change");
  assert.equal(elements["dec-policy"].className, "policy-ok");

  // Switch to AArch64: 4 presets, 6 profiles, Graviton2 preset active -> allowed on armv8.2-a
  btnArm.dispatch("click");
  assert.equal(elements["decoder-presets"].children.length, AARCH64_PRESETS.length);
  assert.equal(elements["policy-select"].children.length, 6);
  assert.equal(elements["dec-min-profile"].textContent, "armv8.2-a");
  assert.equal(elements["dec-policy"].className, "policy-ok");
  assert.equal(
    elements["dec-cli-cmd"].textContent,
    "isa-audit check --target armv8.2-a ./app-arm64"
  );

  // Click Graviton3 preset -> blocked on armv8.2-a, allowed on neoverse-v1
  const g3Idx = AARCH64_PRESETS.findIndex((p) => p.label.startsWith("Graviton3"));
  elements["decoder-presets"].children[g3Idx].dispatch("click");
  assert.equal(elements["dec-min-profile"].textContent, "neoverse-v1");
  assert.equal(elements["dec-policy"].className, "policy-block");
  elements["policy-select"].value = "neoverse-v1";
  elements["policy-select"].dispatch("change");
  assert.equal(elements["dec-policy"].className, "policy-ok");

  // Switch to RISC-V 64: 6 presets, 4 profiles, default Zba sh2add allowed on rva22u64
  btnRiscv.dispatch("click");
  assert.equal(btnRiscv.getAttribute("aria-pressed"), "true");
  assert.equal(btnArm.getAttribute("aria-pressed"), "false");
  assert.equal(elements["decoder-presets"].children.length, RISCV64_PRESETS.length);
  assert.equal(elements["policy-select"].children.length, 4);
  assert.equal(elements["hex-input-label"].textContent, "Hex instruction bytes (RISC-V 64, 16/32-bit LE)");
  assert.equal(elements["dec-feature"].textContent, "RV-Zba (sh2add)");
  assert.equal(elements["dec-min-profile"].textContent, "rva22u64");
  assert.equal(elements["dec-policy"].className, "policy-ok");
  assert.equal(
    elements["dec-cli-cmd"].textContent,
    "isa-audit check --target rva22u64 ./app-riscv64"
  );

  // Switch profile to rva20u64 -> Zba blocked
  elements["policy-select"].value = "rva20u64";
  elements["policy-select"].dispatch("change");
  assert.equal(elements["dec-policy"].className, "policy-block");

  // Click RV64 RVV (vadd.vv) -> blocked on rva20u64, allowed on rva23u64
  const rvvIdx = RISCV64_PRESETS.findIndex((p) => p.label === "RV64 RVV (vadd.vv)");
  elements["decoder-presets"].children[rvvIdx].dispatch("click");
  assert.equal(elements["dec-min-profile"].textContent, "rva23u64");
  assert.equal(elements["dec-policy"].className, "policy-block");
  elements["policy-select"].value = "rva23u64";
  elements["policy-select"].dispatch("change");
  assert.equal(elements["dec-policy"].className, "policy-ok");
  assert.equal(
    elements["dec-cli-cmd"].textContent,
    "isa-audit check --target rva23u64 ./app-riscv64"
  );

  // Click RV64 Zcb (c.mul, 16-bit) -> 2 bytes, RV-Zcb, allowed on rva23u64
  const zcbIdx = RISCV64_PRESETS.findIndex((p) => p.label === "RV64 Zcb (c.mul, 16-bit)");
  elements["decoder-presets"].children[zcbIdx].dispatch("click");
  assert.equal(elements["dec-feature"].textContent, "RV-Zcb (c.mul)");
  assert.equal(elements["dec-length"].textContent, "2 bytes");
  assert.equal(elements["dec-policy"].className, "policy-ok");

  // Click RV64 Zknd (aes64ds) -> optional crypto, minProfile custom, blocked even on rva23u64
  const zkndIdx = RISCV64_PRESETS.findIndex((p) => p.label === "RV64 Zknd (aes64ds)");
  elements["decoder-presets"].children[zkndIdx].dispatch("click");
  assert.equal(elements["dec-min-profile"].textContent, "custom");
  assert.equal(elements["dec-policy"].className, "policy-block");

  // Click RV64GC Base (flw + c.nop) -> mixed 32+16-bit = 6 bytes, allowed on rv64gc
  const baseIdx = RISCV64_PRESETS.findIndex((p) => p.label === "RV64GC Base (flw + c.nop)");
  elements["decoder-presets"].children[baseIdx].dispatch("click");
  elements["policy-select"].value = "rv64gc";
  elements["policy-select"].dispatch("change");
  assert.equal(elements["dec-length"].textContent, "6 bytes");
  assert.equal(elements["dec-min-profile"].textContent, "rv64gc");
  assert.equal(elements["dec-policy"].className, "policy-ok");
});

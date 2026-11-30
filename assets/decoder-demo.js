/**
 * Lightweight browser x86-64, AArch64, and RISC-V 64 instruction decoder mirroring
 * isa-audit's Rust src/isa.rs, src/decoder.rs, src/decoder_aarch64.rs, and
 * src/decoder_riscv64.rs for live inspection.
 * Supports 44 x86-64 features across 9 profiles (x86-64-v1 through zen5/turin and
 * sapphirerapids), 17 ARMv8/ARMv9 AArch64 feature classes across 6 profiles
 * (armv8.0-a through neoverse-v2/graviton4), and 12 RISC-V 64 feature classes
 * across 4 profiles (rv64gc through rva23u64).
 */
(function () {
  "use strict";

  const BASELINE_FEATURE = "Baseline (x86-64-v1)";
  const ARMV8_BASE_FEATURE = "ARMv8.0-A (Base/NEON)";
  const RISCV_BASE_FEATURE = "RV64GC (Base)";

  const PRESETS = [
    {
      label: "vfmadd213ps",
      hex: "c4 e2 75 a8 c2",
      note: "256-bit fused multiply-add (FMA3, from GCC -mavx -mfma)",
    },
    {
      label: "vaddps",
      hex: "c5 f4 58 c2",
      note: "256-bit baseline AVX floating-point add",
    },
    {
      label: "vpaddd (ymm)",
      hex: "c5 f5 fe c2",
      note: "256-bit integer SIMD add (requires AVX2)",
    },
    {
      label: "vmovdqa64 (zmm)",
      hex: "62 71 fd 48 6f 2d 8e 14 02 00",
      note: "512-bit EVEX load observed in /usr/bin/ls (AVX-512F)",
    },
    {
      label: "tzcnt (rep bsf)",
      hex: "f3 0f bc c0",
      note: "Baseline-safe encoding emitted by rustc and LLVM",
    },
    {
      label: "andn",
      hex: "c4 e2 70 f2 c2",
      note: "VEX-encoded BMI1 bitwise and-not",
    },
    {
      label: "popcnt",
      hex: "f3 0f b8 c0",
      note: "Population count (POPCNT, x86-64-v2)",
    },
    {
      label: "aesenc",
      hex: "66 0f 38 dc c1",
      note: "AES round encryption (AES-NI, allowed under avx-no-fma and v3+)",
    },
    {
      label: "rdrand",
      hex: "0f c7 f0",
      note: "Hardware RNG read (0F C7 /6, outside v1..v4, allowed in icelake/zen4/zen5+)",
    },
    {
      label: "rdseed",
      hex: "0f c7 f8",
      note: "Hardware seed read (0F C7 /7, outside v1..v4, allowed in icelake/zen4/zen5+)",
    },
    {
      label: "vpshldw (VBMI2)",
      hex: "62 f3 f5 08 70 c2 01",
      note: "EVEX map 3 concatenate-and-shift (AVX-512VBMI2, icelake/zen4/zen5+)",
    },
    {
      label: "vaddph (FP16)",
      hex: "62 f5 74 48 58 c2",
      note: "512-bit half-precision add (AVX-512FP16, blocked on zen5, allowed on sapphirerapids)",
    },
  ];

  const AARCH64_PRESETS = [
    {
      label: "ARMv8.0-A NEON (fadd)",
      hex: "20 d4 22 4e",
      note: "Baseline ARMv8.0-A 128-bit NEON fadd v0.4s (allowed on all ARM profiles)",
    },
    {
      label: "Graviton2 (LSE + CRC32 + DotProd)",
      hex: "41 00 e0 f8 20 4c c2 9a 20 94 82 4e",
      note: "ldaddal x, crc32x, and sdot v0.4s (min profile: armv8.2-a / graviton2)",
    },
    {
      label: "Graviton3 (SVE + BF16 + I8MM + PAUTH)",
      hex: "20 00 a2 04 20 ec 42 6e 20 a4 82 4e 3f 23 03 d5",
      note: "sve add, bfmmla, smmla, and paciasp (min profile: neoverse-v1 / graviton3)",
    },
    {
      label: "Graviton4 (BTI + SVE2)",
      hex: "5f 24 03 d5 40 38 21 04",
      note: "bti c and sve2 eor3 (min profile: neoverse-v2 / graviton4)",
    },
  ];

  // Every 16-bit and 32-bit RISC-V 64 preset verified against LLVM 23 llvm-mc (--triple=riscv64)
  const RISCV64_PRESETS = [
    {
      label: "RV64 Zba (sh2add)",
      hex: "b3 40 31 20",
      note: "Address-generation shift-and-add sh2add x1, x2, x3 (RV-Zba, min profile: rva22u64)",
    },
    {
      label: "RV64 RVV (vadd.vv)",
      hex: "d7 80 21 02",
      note: "RVV 1.0 vector integer add vadd.vv v1, v2, v3 (RV-V, min profile: rva23u64)",
    },
    {
      label: "RV64 Zfh (flh)",
      hex: "87 10 01 00",
      note: "Half-precision FP load flh f1, 0(x2) (width=1 -> RV-Zfh, unlike baseline flw width=2)",
    },
    {
      label: "RV64 Zknd (aes64ds)",
      hex: "b3 00 31 3a",
      note: "Scalar AES-64 decrypt final round aes64ds x1, x2, x3 (RV-Zknd, optional crypto outside rva23u64)",
    },
    {
      label: "RV64 Zcb (c.mul, 16-bit)",
      hex: "45 9c",
      note: "16-bit compressed multiply c.mul x8, x9 (RV-Zcb, min profile: rva23u64)",
    },
    {
      label: "RV64GC Base (flw + c.nop)",
      hex: "87 20 01 00 01 00",
      note: "Mixed 32-bit scalar FP flw (width=2) + 16-bit compressed c.nop (allowed on all RV64 profiles)",
    },
  ];

  const X86_FEATURES = [
    { id: "baseline", label: BASELINE_FEATURE },
    { id: "sse3", label: "SSE3" },
    { id: "ssse3", label: "SSSE3" },
    { id: "sse4.1", label: "SSE4.1" },
    { id: "sse4.2", label: "SSE4.2" },
    { id: "popcnt", label: "POPCNT" },
    { id: "cmpxchg16b", label: "CMPXCHG16B" },
    { id: "pclmulqdq", label: "PCLMULQDQ" },
    { id: "aes", label: "AES-NI" },
    { id: "vaes", label: "VAES" },
    { id: "vpclmulqdq", label: "VPCLMULQDQ" },
    { id: "gfni", label: "GFNI" },
    { id: "movbe", label: "MOVBE" },
    { id: "lzcnt", label: "LZCNT" },
    { id: "bmi1", label: "BMI1" },
    { id: "bmi2", label: "BMI2" },
    { id: "adx", label: "ADX" },
    { id: "fsgsbase", label: "FSGSBASE" },
    { id: "sha", label: "SHA" },
    { id: "sha512", label: "SHA512" },
    { id: "rdrand", label: "RDRAND" },
    { id: "rdseed", label: "RDSEED" },
    { id: "rdpid", label: "RDPID" },
    { id: "f16c", label: "F16C" },
    { id: "avx", label: "AVX" },
    { id: "avx2", label: "AVX2" },
    { id: "fma3", label: "FMA3" },
    { id: "avxvnni", label: "AVX-VNNI" },
    { id: "avxvnniint8", label: "AVX-VNNI-INT8" },
    { id: "avxifma", label: "AVX-IFMA" },
    { id: "avxneconvert", label: "AVX-NE-CONVERT" },
    { id: "avx512f", label: "AVX-512F" },
    { id: "avx512vl", label: "AVX-512VL" },
    { id: "avx512bw", label: "AVX-512BW" },
    { id: "avx512dq", label: "AVX-512DQ" },
    { id: "avx512cd", label: "AVX-512CD" },
    { id: "avx512vnni", label: "AVX-512VNNI" },
    { id: "avx512vbmi", label: "AVX-512VBMI" },
    { id: "avx512vbmi2", label: "AVX-512VBMI2" },
    { id: "avx512bitalg", label: "AVX-512BITALG" },
    { id: "avx512vpopcntdq", label: "AVX-512VPOPCNTDQ" },
    { id: "avx512ifma", label: "AVX-512IFMA" },
    { id: "avx512bf16", label: "AVX-512BF16" },
    { id: "avx512fp16", label: "AVX-512FP16" },
  ];

  const AARCH64_FEATURES = [
    { id: "armv8-base", label: ARMV8_BASE_FEATURE },
    { id: "arm-crc32", label: "ARM-CRC32" },
    { id: "arm-lse", label: "ARM-LSE" },
    { id: "arm-rdm", label: "ARM-RDM" },
    { id: "arm-aes", label: "ARM-AES" },
    { id: "arm-pmull", label: "ARM-PMULL" },
    { id: "arm-sha2", label: "ARM-SHA2" },
    { id: "arm-sha3", label: "ARM-SHA3" },
    { id: "arm-fp16", label: "ARM-FP16" },
    { id: "arm-dotprod", label: "ARM-DOTPROD" },
    { id: "arm-rcpc", label: "ARM-RCPC" },
    { id: "arm-pauth", label: "ARM-PAUTH" },
    { id: "arm-bti", label: "ARM-BTI" },
    { id: "arm-bf16", label: "ARM-BF16" },
    { id: "arm-i8mm", label: "ARM-I8MM" },
    { id: "arm-sve", label: "ARM-SVE" },
    { id: "arm-sve2", label: "ARM-SVE2" },
  ];

  const RISCV64_FEATURES = [
    { id: "rv64-base", label: RISCV_BASE_FEATURE },
    { id: "rv-zba", label: "RV-Zba" },
    { id: "rv-zbb", label: "RV-Zbb" },
    { id: "rv-zbc", label: "RV-Zbc" },
    { id: "rv-zbs", label: "RV-Zbs" },
    { id: "rv-zfh", label: "RV-Zfh" },
    { id: "rv-v", label: "RV-V" },
    { id: "rv-zknd", label: "RV-Zknd" },
    { id: "rv-zkne", label: "RV-Zkne" },
    { id: "rv-zknh", label: "RV-Zknh" },
    { id: "rv-zicond", label: "RV-Zicond" },
    { id: "rv-zcb", label: "RV-Zcb" },
  ];

  const FEATURE_BY_ID = {};
  const FEATURE_ID_BY_LABEL = {};
  X86_FEATURES.concat(AARCH64_FEATURES, RISCV64_FEATURES).forEach(function (f) {
    FEATURE_BY_ID[f.id] = f;
    FEATURE_ID_BY_LABEL[f.label.toLowerCase()] = f.id;
  });

  // x86-64 ascending profile sets (exact parity with isa-audit/src/isa.rs)
  const V1_ALLOWED = [BASELINE_FEATURE];
  const V2_ALLOWED = V1_ALLOWED.concat([
    "SSE3",
    "SSSE3",
    "SSE4.1",
    "SSE4.2",
    "POPCNT",
    "CMPXCHG16B",
  ]);
  const AVX_NO_FMA_ALLOWED = V2_ALLOWED.concat(["AVX", "AES-NI", "PCLMULQDQ"]);
  const V3_ALLOWED = V2_ALLOWED.concat([
    "AVX",
    "AVX2",
    "FMA3",
    "BMI1",
    "BMI2",
    "F16C",
    "LZCNT",
    "MOVBE",
    "AES-NI",
    "PCLMULQDQ",
  ]);
  const V4_ALLOWED = V3_ALLOWED.concat([
    "AVX-512F",
    "AVX-512VL",
    "AVX-512BW",
    "AVX-512DQ",
    "AVX-512CD",
  ]);
  const ICELAKE_ALLOWED = V4_ALLOWED.concat([
    "VAES",
    "VPCLMULQDQ",
    "SHA",
    "RDPID",
    "RDRAND",
    "RDSEED",
    "ADX",
    "FSGSBASE",
    "GFNI",
    "AVX-512VNNI",
    "AVX-512VBMI",
    "AVX-512VBMI2",
    "AVX-512BITALG",
    "AVX-512VPOPCNTDQ",
    "AVX-512IFMA",
  ]);
  const ZEN4_ALLOWED = ICELAKE_ALLOWED.concat(["AVX-512BF16"]);
  const ZEN5_ALLOWED = ZEN4_ALLOWED.concat(["AVX-VNNI"]);
  const SAPPHIRE_RAPIDS_ALLOWED = ZEN5_ALLOWED.concat(["AVX-512FP16"]);

  // AArch64 strictly ascending profile sets (exact parity with isa-audit/src/isa.rs)
  const ARMV80_ALLOWED = [ARMV8_BASE_FEATURE];
  const ARMV81_ALLOWED = ARMV80_ALLOWED.concat(["ARM-CRC32", "ARM-LSE", "ARM-RDM"]);
  const ARMV82_ALLOWED = ARMV81_ALLOWED.concat([
    "ARM-AES",
    "ARM-PMULL",
    "ARM-SHA2",
    "ARM-FP16",
    "ARM-DOTPROD",
    "ARM-RCPC",
  ]);
  const ARMV84_ALLOWED = ARMV82_ALLOWED.concat(["ARM-SHA3", "ARM-PAUTH"]);
  const NEOVERSE_V1_ALLOWED = ARMV84_ALLOWED.concat(["ARM-BF16", "ARM-I8MM", "ARM-SVE"]);
  const NEOVERSE_V2_ALLOWED = NEOVERSE_V1_ALLOWED.concat(["ARM-BTI", "ARM-SVE2"]);

  // RISC-V 64 ascending profile sets (exact parity with isa-audit/src/isa.rs)
  const RV64GC_ALLOWED = [RISCV_BASE_FEATURE];
  const RVA20U64_ALLOWED = [RISCV_BASE_FEATURE];
  const RVA22U64_ALLOWED = RVA20U64_ALLOWED.concat(["RV-Zba", "RV-Zbb", "RV-Zbs", "RV-Zfh"]);
  const RVA23U64_ALLOWED = RVA22U64_ALLOWED.concat(["RV-V", "RV-Zicond", "RV-Zcb"]);

  const TARGET_PROFILES = {
    "x86-64-v1": {
      id: "x86-64-v1",
      arch: "x86-64",
      label: "x86-64-v1 (Baseline)",
      description: "Baseline x86-64 (SSE/SSE2)",
      aliases: ["x86-64", "v1", "baseline"],
      allowed: V1_ALLOWED,
    },
    "x86-64-v2": {
      id: "x86-64-v2",
      arch: "x86-64",
      label: "x86-64-v2 (+ SSE4.2, POPCNT, CX16)",
      description: "v1 + SSE3, SSSE3, SSE4.1, SSE4.2, POPCNT, CMPXCHG16B",
      aliases: ["v2"],
      allowed: V2_ALLOWED,
    },
    "avx-no-fma": {
      id: "avx-no-fma",
      arch: "x86-64",
      label: "avx-no-fma (v2 + AVX, AES-NI)",
      description: "v2 + AVX, AES-NI, PCLMULQDQ (forbids FMA3/AVX2/AVX-512)",
      aliases: ["avx", "sandybridge"],
      allowed: AVX_NO_FMA_ALLOWED,
    },
    "x86-64-v3": {
      id: "x86-64-v3",
      arch: "x86-64",
      label: "x86-64-v3 (+ AVX2, FMA3, BMI)",
      description: "v2 + AVX, AVX2, FMA3, BMI1, BMI2, F16C, LZCNT, MOVBE",
      aliases: ["v3"],
      allowed: V3_ALLOWED,
    },
    "x86-64-v4": {
      id: "x86-64-v4",
      arch: "x86-64",
      label: "x86-64-v4 (+ AVX-512F/VL/BW/DQ/CD)",
      description: "v3 + AVX-512F/VL/BW/DQ/CD",
      aliases: ["v4"],
      allowed: V4_ALLOWED,
    },
    icelake: {
      id: "icelake",
      arch: "x86-64",
      label: "icelake (+ VNNI, VBMI2, GFNI, SHA)",
      description:
        "v4 + VAES, VPCLMULQDQ, SHA, RDPID, RDRAND, RDSEED, ADX, FSGSBASE, GFNI, AVX-512 VNNI/VBMI/VBMI2/BITALG/VPOPCNTDQ/IFMA",
      aliases: ["icelake-server"],
      allowed: ICELAKE_ALLOWED,
    },
    zen4: {
      id: "zen4",
      arch: "x86-64",
      label: "zen4 / genoa (+ AVX-512BF16)",
      description: "icelake + AVX-512BF16",
      aliases: ["genoa"],
      allowed: ZEN4_ALLOWED,
    },
    zen5: {
      id: "zen5",
      arch: "x86-64",
      label: "zen5 / turin (+ AVX-VNNI)",
      description: "zen4 + AVX-VNNI",
      aliases: ["turin"],
      allowed: ZEN5_ALLOWED,
    },
    sapphirerapids: {
      id: "sapphirerapids",
      arch: "x86-64",
      label: "sapphirerapids (+ AVX-512FP16)",
      description: "zen5 + AVX-512FP16",
      aliases: ["sapphire-rapids", "emeraldrapids", "emerald-rapids"],
      allowed: SAPPHIRE_RAPIDS_ALLOWED,
    },
    "armv8.0-a": {
      id: "armv8.0-a",
      arch: "aarch64",
      label: "armv8.0-a (Baseline NEON/FP)",
      description: "Baseline ARMv8.0-A (NEON/FP)",
      aliases: ["armv8-a", "armv8a", "cortex-a53"],
      allowed: ARMV80_ALLOWED,
    },
    "armv8.1-a": {
      id: "armv8.1-a",
      arch: "aarch64",
      label: "armv8.1-a (+ CRC32, LSE, RDM)",
      description: "armv8.0-a + CRC32, LSE, RDM",
      aliases: ["armv81a"],
      allowed: ARMV81_ALLOWED,
    },
    "armv8.2-a": {
      id: "armv8.2-a",
      arch: "aarch64",
      label: "armv8.2-a / graviton2 (+ DotProd, FP16, AES)",
      description: "armv8.1-a + AES, PMULL, SHA2, FP16, DOTPROD, RCPC",
      aliases: ["armv82a", "neoverse-n1", "graviton2"],
      allowed: ARMV82_ALLOWED,
    },
    "armv8.4-a": {
      id: "armv8.4-a",
      arch: "aarch64",
      label: "armv8.4-a (+ SHA3, PAUTH)",
      description: "armv8.2-a + SHA3, PAUTH",
      aliases: ["armv84a"],
      allowed: ARMV84_ALLOWED,
    },
    "neoverse-v1": {
      id: "neoverse-v1",
      arch: "aarch64",
      label: "neoverse-v1 / graviton3 (+ BF16, I8MM, SVE)",
      description: "armv8.4-a + BF16, I8MM, SVE",
      aliases: ["graviton3"],
      allowed: NEOVERSE_V1_ALLOWED,
    },
    "neoverse-v2": {
      id: "neoverse-v2",
      arch: "aarch64",
      label: "neoverse-v2 / graviton4 (+ BTI, SVE2)",
      description: "neoverse-v1 + BTI, SVE2",
      aliases: ["graviton4"],
      allowed: NEOVERSE_V2_ALLOWED,
    },
    rv64gc: {
      id: "rv64gc",
      arch: "riscv64",
      label: "rv64gc (Baseline I+M+A+F+D+C)",
      description: "Baseline RV64GC (I+M+A+F+D+C)",
      aliases: ["rv64imafdc"],
      allowed: RV64GC_ALLOWED,
    },
    rva20u64: {
      id: "rva20u64",
      arch: "riscv64",
      label: "rva20u64 (RVA20U64 baseline)",
      description: "RVA20U64 user-mode profile (RV64GC baseline)",
      aliases: ["rva20"],
      allowed: RVA20U64_ALLOWED,
    },
    rva22u64: {
      id: "rva22u64",
      arch: "riscv64",
      label: "rva22u64 (+ Zba, Zbb, Zbs, Zfh)",
      description: "rva20u64 + Zba, Zbb, Zbs, Zfh/Zfhmin",
      aliases: ["rva22"],
      allowed: RVA22U64_ALLOWED,
    },
    rva23u64: {
      id: "rva23u64",
      arch: "riscv64",
      label: "rva23u64 (+ RVV 1.0, Zicond, Zcb)",
      description: "rva22u64 + V (RVV 1.0), Zicond, Zcb",
      aliases: ["rva23"],
      allowed: RVA23U64_ALLOWED,
    },
  };

  const ARCH_PROFILES = {
    "x86-64": [
      "x86-64-v1",
      "x86-64-v2",
      "avx-no-fma",
      "x86-64-v3",
      "x86-64-v4",
      "icelake",
      "zen4",
      "zen5",
      "sapphirerapids",
    ],
    aarch64: [
      "armv8.0-a",
      "armv8.1-a",
      "armv8.2-a",
      "armv8.4-a",
      "neoverse-v1",
      "neoverse-v2",
    ],
    riscv64: ["rv64gc", "rva20u64", "rva22u64", "rva23u64"],
  };

  const PROFILE_ALIASES = {};
  Object.keys(TARGET_PROFILES).forEach(function (id) {
    PROFILE_ALIASES[id] = id;
    TARGET_PROFILES[id].aliases.forEach(function (alias) {
      PROFILE_ALIASES[alias] = id;
    });
  });

  const FEATURE_ALIASES = {
    baseline: BASELINE_FEATURE,
    "baseline (x86-64-v1)": BASELINE_FEATURE,
    "x86-64 (sse/sse2)": BASELINE_FEATURE,
    sse2: BASELINE_FEATURE,
    sse3: "SSE3",
    ssse3: "SSSE3",
    "sse4.1": "SSE4.1",
    sse41: "SSE4.1",
    "sse4.2": "SSE4.2",
    sse42: "SSE4.2",
    popcnt: "POPCNT",
    cmpxchg16b: "CMPXCHG16B",
    cx16: "CMPXCHG16B",
    pclmulqdq: "PCLMULQDQ",
    pclmul: "PCLMULQDQ",
    aes: "AES-NI",
    aesni: "AES-NI",
    "aes-ni": "AES-NI",
    vaes: "VAES",
    vpclmulqdq: "VPCLMULQDQ",
    vpclmul: "VPCLMULQDQ",
    gfni: "GFNI",
    movbe: "MOVBE",
    lzcnt: "LZCNT",
    abm: "LZCNT",
    bmi1: "BMI1",
    bmi2: "BMI2",
    adx: "ADX",
    fsgsbase: "FSGSBASE",
    sha: "SHA",
    sha512: "SHA512",
    "sha-512": "SHA512",
    rdrand: "RDRAND",
    rdrnd: "RDRAND",
    rdseed: "RDSEED",
    rdpid: "RDPID",
    f16c: "F16C",
    avx: "AVX",
    avx2: "AVX2",
    fma: "FMA3",
    fma3: "FMA3",
    avxvnni: "AVX-VNNI",
    "avx-vnni": "AVX-VNNI",
    avxvnniint8: "AVX-VNNI-INT8",
    "avx-vnni-int8": "AVX-VNNI-INT8",
    avxifma: "AVX-IFMA",
    "avx-ifma": "AVX-IFMA",
    avxneconvert: "AVX-NE-CONVERT",
    "avx-ne-convert": "AVX-NE-CONVERT",
    avx512f: "AVX-512F",
    "avx-512f": "AVX-512F",
    avx512vl: "AVX-512VL",
    "avx-512vl": "AVX-512VL",
    avx512bw: "AVX-512BW",
    "avx-512bw": "AVX-512BW",
    avx512dq: "AVX-512DQ",
    "avx-512dq": "AVX-512DQ",
    avx512cd: "AVX-512CD",
    "avx-512cd": "AVX-512CD",
    avx512vnni: "AVX-512VNNI",
    "avx-512vnni": "AVX-512VNNI",
    avx512vbmi: "AVX-512VBMI",
    "avx-512vbmi": "AVX-512VBMI",
    avx512vbmi2: "AVX-512VBMI2",
    "avx-512vbmi2": "AVX-512VBMI2",
    avx512bitalg: "AVX-512BITALG",
    "avx-512bitalg": "AVX-512BITALG",
    avx512vpopcntdq: "AVX-512VPOPCNTDQ",
    "avx-512vpopcntdq": "AVX-512VPOPCNTDQ",
    avx512ifma: "AVX-512IFMA",
    "avx-512ifma": "AVX-512IFMA",
    avx512bf16: "AVX-512BF16",
    "avx-512bf16": "AVX-512BF16",
    avx512fp16: "AVX-512FP16",
    "avx-512fp16": "AVX-512FP16",
    "armv8-base": ARMV8_BASE_FEATURE,
    "armv8.0-a (base/neon)": ARMV8_BASE_FEATURE,
    "arm-crc32": "ARM-CRC32",
    crc32: "ARM-CRC32",
    "arm-lse": "ARM-LSE",
    lse: "ARM-LSE",
    "arm-rdm": "ARM-RDM",
    rdm: "ARM-RDM",
    "arm-aes": "ARM-AES",
    "arm-pmull": "ARM-PMULL",
    pmull: "ARM-PMULL",
    "arm-sha2": "ARM-SHA2",
    sha2: "ARM-SHA2",
    "arm-sha3": "ARM-SHA3",
    sha3: "ARM-SHA3",
    "arm-fp16": "ARM-FP16",
    fp16: "ARM-FP16",
    "arm-dotprod": "ARM-DOTPROD",
    dotprod: "ARM-DOTPROD",
    "arm-rcpc": "ARM-RCPC",
    rcpc: "ARM-RCPC",
    "arm-pauth": "ARM-PAUTH",
    pauth: "ARM-PAUTH",
    "arm-bti": "ARM-BTI",
    bti: "ARM-BTI",
    "arm-bf16": "ARM-BF16",
    bf16: "ARM-BF16",
    "arm-i8mm": "ARM-I8MM",
    i8mm: "ARM-I8MM",
    "arm-sve": "ARM-SVE",
    sve: "ARM-SVE",
    "arm-sve2": "ARM-SVE2",
    sve2: "ARM-SVE2",
    "rv64-base": RISCV_BASE_FEATURE,
    "rv64gc (base)": RISCV_BASE_FEATURE,
    "rv-zba": "RV-Zba",
    zba: "RV-Zba",
    "rv-zbb": "RV-Zbb",
    zbb: "RV-Zbb",
    "rv-zbc": "RV-Zbc",
    zbc: "RV-Zbc",
    "rv-zbs": "RV-Zbs",
    zbs: "RV-Zbs",
    "rv-zfh": "RV-Zfh",
    zfh: "RV-Zfh",
    zfhmin: "RV-Zfh",
    "rv-v": "RV-V",
    rvv: "RV-V",
    "rv-zknd": "RV-Zknd",
    zknd: "RV-Zknd",
    "rv-zkne": "RV-Zkne",
    zkne: "RV-Zkne",
    "rv-zknh": "RV-Zknh",
    zknh: "RV-Zknh",
    "rv-zicond": "RV-Zicond",
    zicond: "RV-Zicond",
    "rv-zcb": "RV-Zcb",
    zcb: "RV-Zcb",
  };

  const STANDALONE_V4_OUTSIDE = [
    "RDRAND",
    "RDSEED",
    "RDPID",
    "SHA",
    "ADX",
    "FSGSBASE",
    "VAES",
    "VPCLMULQDQ",
    "GFNI",
    "SHA512",
    "AVX-VNNI-INT8",
    "AVX-IFMA",
    "AVX-NE-CONVERT",
  ];

  function normalizeFeature(feature) {
    const key = String(feature || "").trim().toLowerCase();
    return FEATURE_ALIASES[key] || String(feature || BASELINE_FEATURE);
  }

  function featureToId(feature) {
    const label = normalizeFeature(feature);
    return FEATURE_ID_BY_LABEL[label.toLowerCase()] || String(feature || "").toLowerCase();
  }

  function featureArch(feature) {
    const id = featureToId(feature);
    if (id === "armv8-base" || id.startsWith("arm-")) return "aarch64";
    if (id === "rv64-base" || id.startsWith("rv-")) return "riscv64";
    return "x86-64";
  }

  function resolveProfile(spec, fallbackArch) {
    const key = String(spec || "").trim().toLowerCase();
    const canonical = PROFILE_ALIASES[key];
    if (canonical && TARGET_PROFILES[canonical]) {
      return TARGET_PROFILES[canonical];
    }
    if (fallbackArch === "aarch64") return TARGET_PROFILES["armv8.2-a"];
    if (fallbackArch === "riscv64") return TARGET_PROFILES.rva22u64;
    return TARGET_PROFILES["avx-no-fma"];
  }

  function inferMinProfile(features, arch) {
    const list = Array.isArray(features) ? features : features ? [features] : [];
    const normalized = list.map(normalizeFeature);
    const resolvedArch =
      arch === "aarch64" || arch === "x86-64" || arch === "riscv64"
        ? arch
        : normalized.length
          ? featureArch(normalized[0])
          : "x86-64";
    const order = ARCH_PROFILES[resolvedArch] || ARCH_PROFILES["x86-64"];
    for (let i = 0; i < order.length; i++) {
      const profile = TARGET_PROFILES[order[i]];
      let ok = true;
      for (let j = 0; j < normalized.length; j++) {
        if (profile.allowed.indexOf(normalized[j]) === -1) {
          ok = false;
          break;
        }
      }
      if (ok) return profile.id;
    }
    return "custom";
  }

  function evaluatePolicy(featureOrFeatures, target) {
    const isList = Array.isArray(featureOrFeatures);
    const rawList = isList ? featureOrFeatures : [featureOrFeatures];
    const normalizedList = [];
    rawList.forEach(function (item) {
      const n = normalizeFeature(item);
      if (normalizedList.indexOf(n) === -1) normalizedList.push(n);
    });
    const arch = normalizedList.length ? featureArch(normalizedList[0]) : "x86-64";
    const profile = resolveProfile(target, arch);
    const profileId = profile.id;
    const minProfile = inferMinProfile(normalizedList, profile.arch);

    const forbidden = normalizedList.filter(function (f) {
      return profile.allowed.indexOf(f) === -1;
    });
    const allowed = forbidden.length === 0;
    const primary =
      normalizedList[0] ||
      (arch === "aarch64"
        ? ARMV8_BASE_FEATURE
        : arch === "riscv64"
          ? RISCV_BASE_FEATURE
          : BASELINE_FEATURE);

    let reason;
    if (normalizedList.length === 1) {
      if (
        primary === BASELINE_FEATURE ||
        primary === ARMV8_BASE_FEATURE ||
        primary === RISCV_BASE_FEATURE
      ) {
        reason =
          "Allowed under " +
          profileId +
          " (baseline " +
          profile.arch +
          "; safe on all " +
          profile.arch +
          " targets).";
      } else if (allowed) {
        reason = "Allowed under " + profileId + " (" + primary + " is included in this profile).";
      } else if (
        profile.arch === "x86-64" &&
        ["x86-64-v1", "x86-64-v2", "avx-no-fma", "x86-64-v3", "x86-64-v4"].indexOf(profileId) !== -1 &&
        STANDALONE_V4_OUTSIDE.indexOf(primary) !== -1
      ) {
        reason =
          "Blocked under " +
          profileId +
          " (" +
          primary +
          " is outside x86-64-v1..v4 profiles; requires " +
          minProfile +
          " or runtime CPUID dispatch).";
      } else {
        reason =
          "Blocked under " +
          profileId +
          " (requires " +
          primary +
          "; min profile: " +
          minProfile +
          "; would raise SIGILL on hosts matching only " +
          profileId +
          ").";
      }
    } else if (allowed) {
      reason =
        "Allowed under " +
        profileId +
        " (all " +
        normalizedList.length +
        " observed features permitted; min profile: " +
        minProfile +
        ").";
    } else {
      reason =
        "Blocked under " +
        profileId +
        " (forbidden: " +
        forbidden.join(", ") +
        "; min profile: " +
        minProfile +
        ").";
    }

    return {
      arch: profile.arch,
      target: profileId,
      feature: primary,
      features: normalizedList,
      forbidden: forbidden,
      minProfile: minProfile,
      allowed: allowed,
      reason: reason,
    };
  }

  function fmtHexSlice(bytes, start, end) {
    if (end <= start) return "none";
    const parts = [];
    for (let i = start; i < end; i++) {
      parts.push(bytes[i].toString(16).toUpperCase().padStart(2, "0"));
    }
    return parts.join(" ");
  }

  function buildBreakdown(bytes, prefixEnd, opcodeEnd, modrmEnd, totalEnd) {
    const prefixes = fmtHexSlice(bytes, 0, prefixEnd);
    const opcode = fmtHexSlice(bytes, prefixEnd, opcodeEnd);
    const modrm = fmtHexSlice(bytes, opcodeEnd, modrmEnd);
    const imm = totalEnd > modrmEnd ? fmtHexSlice(bytes, modrmEnd, totalEnd) : "";
    let text = "Prefixes: " + prefixes + " \u00b7 Opcode: " + opcode + " \u00b7 ModRM: " + modrm;
    if (imm) {
      text += " \u00b7 Imm: " + imm;
    }
    return {
      breakdown: {
        prefixes: prefixes,
        opcode: opcode,
        modrm: modrm,
        imm: imm,
      },
      breakdownText: text,
    };
  }

  function makeResult(fields, bytes, prefixEnd, opcodeEnd, modrmEnd, totalEnd) {
    const policy = evaluatePolicy(fields.feature, "avx-no-fma");
    const bd = buildBreakdown(bytes, prefixEnd, opcodeEnd, modrmEnd, totalEnd);
    const featureId = featureToId(fields.feature);
    return {
      arch: "x86-64",
      encoding: fields.encoding,
      length: totalEnd,
      feature: fields.feature,
      featureId: featureId,
      features: [fields.feature],
      minProfile: inferMinProfile([fields.feature], "x86-64"),
      mnemonic: fields.mnemonic,
      avxNoFmaAllowed: policy.allowed,
      reason: fields.reason || policy.reason,
      breakdown: bd.breakdown,
      breakdownText: bd.breakdownText,
    };
  }

  function modrmLength(bytes, pos) {
    if (pos >= bytes.length) return null;
    const modrm = bytes[pos];
    const mod = modrm >> 6;
    const rm = modrm & 7;
    let extra = 1;
    if (mod === 0) {
      if (rm === 4) {
        if (pos + 1 >= bytes.length) return null;
        extra += 1;
        if ((bytes[pos + 1] & 7) === 5) extra += 4;
      } else if (rm === 5) {
        extra += 4;
      }
    } else if (mod === 1) {
      extra += rm === 4 ? 2 : 1;
    } else if (mod === 2) {
      extra += rm === 4 ? 5 : 4;
    }
    return pos + extra <= bytes.length ? extra : null;
  }

  function classifyVexOpmaskMap1(w, l256, pp, opcode) {
    if ((opcode === 0x41 || opcode === 0x42 || opcode === 0x45 || opcode === 0x46 || opcode === 0x47) && l256 && pp <= 1) {
      const feat = w ? "AVX-512BW" : pp === 1 ? "AVX-512DQ" : "AVX-512F";
      const names = { 0x41: "kand", 0x42: "kandn", 0x45: "kor", 0x46: "kxnor", 0x47: "kxor" };
      return [feat, names[opcode]];
    }
    if (opcode === 0x44 && !l256 && pp <= 1) {
      return [w ? "AVX-512BW" : pp === 1 ? "AVX-512DQ" : "AVX-512F", "knot"];
    }
    if (opcode === 0x4a && l256 && pp <= 1) {
      return [w ? "AVX-512BW" : "AVX-512DQ", "kadd"];
    }
    if (opcode === 0x4b && l256) {
      if (!w && pp === 1) return ["AVX-512F", "kunpckbw"];
      if (pp === 0) return ["AVX-512BW", "kunpckwd/dq"];
      return null;
    }
    if ((opcode === 0x90 || opcode === 0x91) && !l256 && pp <= 1) {
      return [w ? "AVX-512BW" : pp === 1 ? "AVX-512DQ" : "AVX-512F", "kmov"];
    }
    if ((opcode === 0x92 || opcode === 0x93) && !l256) {
      if (!w && pp === 0) return ["AVX-512F", "kmovw"];
      if (!w && pp === 1) return ["AVX-512DQ", "kmovb"];
      if (pp === 3) return ["AVX-512BW", "kmovd/q"];
      return null;
    }
    if (opcode === 0x98 && !l256 && pp <= 1) {
      return [w ? "AVX-512BW" : pp === 1 ? "AVX-512DQ" : "AVX-512F", "kortest"];
    }
    if (opcode === 0x99 && !l256 && pp <= 1) {
      return [w ? "AVX-512BW" : "AVX-512DQ", "ktest"];
    }
    return null;
  }

  function classifyVex(map, w, l256, pp, opcode, modBits, reg) {
    if (map === 1) {
      const opmask = classifyVexOpmaskMap1(w, l256, pp, opcode);
      if (opmask) return opmask;
      if (l256 && opcode === 0x70) {
        if (pp === 2) return ["AVX2", "vpshufhw"];
        if (pp === 3) return ["AVX2", "vpshuflw"];
      }
      if (
        l256 &&
        pp === 1 &&
        ((opcode >= 0x60 && opcode <= 0x6e) ||
          (opcode >= 0x70 && opcode <= 0x76) ||
          (opcode >= 0xd1 && opcode <= 0xd5) ||
          (opcode >= 0xd7 && opcode <= 0xdf) ||
          (opcode >= 0xe0 && opcode <= 0xe5) ||
          (opcode >= 0xe8 && opcode <= 0xef) ||
          (opcode >= 0xf1 && opcode <= 0xf6) ||
          (opcode >= 0xf8 && opcode <= 0xfe))
      ) {
        return ["AVX2", "avx2-int-256"];
      }
      if (opcode === 0x58) return ["AVX", "vaddps / vaddpd"];
      if (opcode === 0x28 || opcode === 0x29) return ["AVX", "vmovaps / vmovapd"];
      if (opcode === 0x10 || opcode === 0x11) return ["AVX", "vmovups/d"];
      if (opcode === 0x59) return ["AVX", "vmulp/s"];
      if (opcode === 0x5c) return ["AVX", "vsubp/s"];
      if (opcode === 0x5e) return ["AVX", "vdivp/s"];
      if (opcode === 0x6f || opcode === 0x7f) return ["AVX", "vmovdqa/u"];
      return ["AVX", "avx-0f"];
    }

    if (map === 2) {
      // FMA3
      if (
        pp === 1 &&
        ((opcode >= 0x96 && opcode <= 0x9f) ||
          (opcode >= 0xa6 && opcode <= 0xaf) ||
          (opcode >= 0xb6 && opcode <= 0xbf))
      ) {
        const fmaName =
          opcode === 0x96 || opcode === 0xa6 || opcode === 0xb6
            ? "vfmaddsub"
            : opcode === 0x97 || opcode === 0xa7 || opcode === 0xb7
              ? "vfmsubadd"
              : opcode === 0x98 || opcode === 0x99 || opcode === 0xa8 || opcode === 0xa9 || opcode === 0xb8 || opcode === 0xb9
                ? "vfmadd"
                : opcode === 0x9a || opcode === 0x9b || opcode === 0xaa || opcode === 0xab || opcode === 0xba || opcode === 0xbb
                  ? "vfmsub"
                  : opcode === 0x9c || opcode === 0x9d || opcode === 0xac || opcode === 0xad || opcode === 0xbc || opcode === 0xbd
                    ? "vfnmadd"
                    : "vfnmsub";
        return ["FMA3", fmaName];
      }
      // F16C
      if (pp === 1 && opcode === 0x13) return ["F16C", "vcvtph2ps"];
      // BMI1 & bzhi
      if (pp === 0) {
        if (opcode === 0xf2) return ["BMI1", "andn"];
        if (opcode === 0xf3) {
          return ["BMI1", reg === 1 ? "blsr" : reg === 2 ? "blsmsk" : reg === 3 ? "blsi" : "bmi1-f3"];
        }
        if (opcode === 0xf7) return ["BMI1", "bextr"];
        if (opcode === 0xf5) return ["BMI2", "bzhi"];
      }
      // BMI2
      if (pp === 3 && opcode === 0xf5) return ["BMI2", "pdep"];
      if (pp === 2 && opcode === 0xf5) return ["BMI2", "pext"];
      if (pp === 3 && opcode === 0xf6) return ["BMI2", "mulx"];
      if (pp === 1 && opcode === 0xf7) return ["BMI2", "shlx"];
      if (pp === 2 && opcode === 0xf7) return ["BMI2", "sarx"];
      if (pp === 3 && opcode === 0xf7) return ["BMI2", "shrx"];

      // AES-NI / VAES
      if (pp === 1) {
        if (opcode === 0xdb) return ["AES-NI", "vaesimc"];
        if (opcode >= 0xdc && opcode <= 0xdf) {
          return l256 ? ["VAES", "vaes-256"] : ["AES-NI", "vaes-128"];
        }
      }
      // AVX-VNNI
      if (pp === 1 && !w && opcode >= 0x50 && opcode <= 0x53) {
        const vnniNames = { 0x50: "vpdpbusd", 0x51: "vpdpbusds", 0x52: "vpdpwssd", 0x53: "vpdpwssds" };
        return ["AVX-VNNI", vnniNames[opcode]];
      }
      // AVX-VNNI-INT8
      if (!w && (pp === 0 || pp === 2 || pp === 3) && (opcode === 0x50 || opcode === 0x51)) {
        const int8Map = {
          "0:80": "vpdpbuud",
          "0:81": "vpdpbuuds",
          "2:80": "vpdpbsud",
          "2:81": "vpdpbsuds",
          "3:80": "vpdpbssd",
          "3:81": "vpdpbssds",
        };
        return ["AVX-VNNI-INT8", int8Map[pp + ":" + opcode]];
      }
      // AVX-IFMA
      if (pp === 1 && w && (opcode === 0xb4 || opcode === 0xb5)) {
        return ["AVX-IFMA", opcode === 0xb4 ? "vpmadd52luq" : "vpmadd52huq"];
      }
      // AVX-NE-CONVERT
      if (!w) {
        if (pp === 2 && opcode === 0x72) return ["AVX-NE-CONVERT", "vcvtneps2bf16"];
        if (opcode === 0xb0) {
          const neNames = {
            0: "vcvtneoph2ps",
            1: "vcvtneeph2ps",
            2: "vcvtneebf162ps",
            3: "vcvtneobf162ps",
          };
          return ["AVX-NE-CONVERT", neNames[pp]];
        }
        if (opcode === 0xb1 && (pp === 1 || pp === 2)) {
          return ["AVX-NE-CONVERT", pp === 1 ? "vbcstnesh2ps" : "vbcstnebf162ps"];
        }
      }
      // SHA512
      if (l256 && pp === 3 && !w && opcode >= 0xcb && opcode <= 0xcd) {
        const shaNames = { 0xcb: "vsha512rnds2", 0xcc: "vsha512msg1", 0xcd: "vsha512msg2" };
        return ["SHA512", shaNames[opcode]];
      }
      // GFNI
      if (pp === 1 && !w && opcode === 0xcf) return ["GFNI", "vgf2p8mulb"];

      // AVX2
      if (pp === 1) {
        if (opcode === 0x16) return ["AVX2", "vpermps"];
        if (opcode === 0x36) return ["AVX2", "vpermd"];
        if ((opcode === 0x18 || opcode === 0x19) && modBits === 3) return ["AVX2", "vbroadcasts-reg"];
        if (opcode >= 0x45 && opcode <= 0x47) return ["AVX2", "vpshiftv"];
        if (opcode === 0x58 || opcode === 0x59 || opcode === 0x78 || opcode === 0x79) {
          return ["AVX2", "vpbroadcast"];
        }
        if (opcode === 0x5a) return ["AVX2", "vbroadcasti128"];
        if (opcode === 0x8c || opcode === 0x8e) return ["AVX2", "vpmaskmov"];
        if (opcode >= 0x90 && opcode <= 0x93) return ["AVX2", "vgather"];
        if (
          l256 &&
          ((opcode >= 0x00 && opcode <= 0x0b) ||
            (opcode >= 0x1c && opcode <= 0x25) ||
            (opcode >= 0x28 && opcode <= 0x2b) ||
            (opcode >= 0x30 && opcode <= 0x35) ||
            (opcode >= 0x37 && opcode <= 0x41))
        ) {
          return ["AVX2", "avx2-0f38-256"];
        }
      }
      return ["AVX", "avx-0f38"];
    }

    if (map === 3) {
      if (!l256 && pp === 1) {
        if (opcode === 0x30) return w ? ["AVX-512F", "kshiftrw"] : ["AVX-512DQ", "kshiftrb"];
        if (opcode === 0x31) return ["AVX-512BW", "kshiftrd/q"];
        if (opcode === 0x32) return w ? ["AVX-512F", "kshiftlw"] : ["AVX-512DQ", "kshiftlb"];
        if (opcode === 0x33) return ["AVX-512BW", "kshiftld/q"];
      }
      if (pp === 3 && opcode === 0xf0) return ["BMI2", "rorx"];
      if (pp === 1 && opcode === 0x1d) return ["F16C", "vcvtps2ph"];
      if (pp === 1 && opcode === 0xdf) return ["AES-NI", "vaeskeygenassist"];
      if (pp === 1 && opcode === 0x44) {
        return l256 ? ["VPCLMULQDQ", "vpclmulqdq-256"] : ["PCLMULQDQ", "vpclmulqdq-128"];
      }
      if (pp === 1 && w) {
        if (opcode === 0xce) return ["GFNI", "vgf2p8affineqb"];
        if (opcode === 0xcf) return ["GFNI", "vgf2p8affineinvqb"];
      }
      if (pp === 1) {
        if (opcode === 0x00) return ["AVX2", "vpermq"];
        if (opcode === 0x01) return ["AVX2", "vpermpd"];
        if (opcode === 0x02) return ["AVX2", "vpblendd"];
        if (opcode === 0x38) return ["AVX2", "vinserti128"];
        if (opcode === 0x39) return ["AVX2", "vextracti128"];
        if (opcode === 0x46) return ["AVX2", "vperm2i128"];
        if (l256 && (opcode === 0x0e || opcode === 0x0f || opcode === 0x42)) {
          return ["AVX2", "avx2-0f3a-256"];
        }
        if (l256 && opcode === 0x4c) return ["AVX2", "vpblendvb"];
      }
      return ["AVX", "avx-0f3a"];
    }
    return ["AVX", "avx"];
  }

  function isEvexScalarAvx512f(map, w, pp, ll, opcode) {
    if (map === 1) {
      if (
        (pp === 2 || pp === 3) &&
        [
          0x10, 0x11, 0x2a, 0x2c, 0x2d, 0x51, 0x58, 0x59, 0x5a, 0x5c, 0x5d, 0x5e, 0x5f, 0x78,
          0x79, 0x7b, 0xc2,
        ].indexOf(opcode) !== -1
      ) {
        return true;
      }
      if ((pp === 0 || pp === 1) && (opcode === 0x2e || opcode === 0x2f)) return true;
      return (
        ll === 0 &&
        ((pp === 0 && (opcode === 0x12 || opcode === 0x16)) ||
          (pp === 1 && (opcode === 0x6e || opcode === 0x7e || opcode === 0xd6)) ||
          (pp === 2 && w && opcode === 0x7e))
      );
    }
    if (map === 2) {
      return (
        pp === 1 &&
        [
          0x2d, 0x43, 0x4d, 0x4f, 0x99, 0x9b, 0x9d, 0x9f, 0xa9, 0xab, 0xad, 0xaf, 0xb9, 0xbb,
          0xbd, 0xbf,
        ].indexOf(opcode) !== -1
      );
    }
    if (map === 3) {
      return pp === 1 && [0x0a, 0x0b, 0x27, 0x55].indexOf(opcode) !== -1;
    }
    return false;
  }

  function isEvex512Bw(map, w, pp, opcode, reg) {
    if (map === 1) {
      if (pp === 1) {
        return (
          [
            0x60, 0x61, 0x63, 0x64, 0x65, 0x67, 0x68, 0x69, 0x6b, 0x71, 0x74, 0x75, 0xd1, 0xd5,
            0xd8, 0xd9, 0xda, 0xdc, 0xdd, 0xde, 0xe0, 0xe1, 0xe3, 0xe4, 0xe5, 0xe8, 0xe9, 0xea,
            0xec, 0xed, 0xee, 0xf1, 0xf5, 0xf6, 0xf8, 0xf9, 0xfc, 0xfd,
          ].indexOf(opcode) !== -1 ||
          (opcode === 0x73 && (reg === 3 || reg === 7))
        );
      }
      if (pp === 2) return opcode === 0x70;
      if (pp === 3) return opcode === 0x6f || opcode === 0x70 || opcode === 0x7f;
      return false;
    }
    if (map === 2) {
      if (pp === 1) {
        return (
          [
            0x00, 0x04, 0x0b, 0x1c, 0x1d, 0x20, 0x26, 0x2b, 0x30, 0x38, 0x3a, 0x3c, 0x3e, 0x66,
            0x78, 0x79, 0x7a, 0x7b,
          ].indexOf(opcode) !== -1 ||
          (w && [0x10, 0x11, 0x12, 0x75, 0x7d, 0x8d].indexOf(opcode) !== -1)
        );
      }
      if (pp === 2) {
        return (
          opcode === 0x26 ||
          opcode === 0x28 ||
          opcode === 0x29 ||
          (!w && (opcode === 0x10 || opcode === 0x20 || opcode === 0x30))
        );
      }
      return false;
    }
    if (map === 3) {
      return pp === 1 && [0x0f, 0x3e, 0x3f, 0x42].indexOf(opcode) !== -1;
    }
    return false;
  }

  function isEvex512Dq(map, w, pp, opcode) {
    if (map === 1) {
      return (
        ((pp === 0 || pp === 1) && opcode >= 0x54 && opcode <= 0x57) ||
        (pp === 0 && w && opcode === 0x5b) ||
        (pp === 1 && opcode >= 0x78 && opcode <= 0x7b) ||
        ((pp === 2 || pp === 3) && w && opcode === 0x7a) ||
        (pp === 2 && w && opcode === 0xe6)
      );
    }
    if (map === 2) {
      if (pp === 1) return (!w && (opcode === 0x19 || opcode === 0x59)) || (w && opcode === 0x40);
      if (pp === 2) return opcode === 0x38 || opcode === 0x39;
      return false;
    }
    if (map === 3) {
      return (
        pp === 1 &&
        ((w && [0x18, 0x19, 0x38, 0x39].indexOf(opcode) !== -1) ||
          (!w && [0x1a, 0x1b, 0x3a, 0x3b].indexOf(opcode) !== -1) ||
          [0x50, 0x56, 0x66].indexOf(opcode) !== -1)
      );
    }
    return false;
  }

  function classifyEvex(p0, p1, p2, opcode, modrm) {
    const map = p0 & 7;
    const w = (p1 & 0x80) !== 0;
    const pp = p1 & 3;
    const ll = (p2 >> 5) & 3;
    const b = (p2 & 0x10) !== 0;
    const modBits = modrm >> 6;
    const reg = (modrm >> 3) & 7;

    // AVX-512FP16: EVEX map 5, map 6, and map 3 FP16 compare/class/round ops
    if (map === 5 || map === 6) {
      return ["AVX-512FP16", "avx512fp16"];
    }
    if (
      map === 3 &&
      !w &&
      ((pp === 0 && [0x08, 0x0a, 0x26, 0x27, 0x56, 0x57, 0x66, 0x67, 0xc2].indexOf(opcode) !== -1) ||
        (pp === 2 && [0x0a, 0x27, 0x57, 0x67, 0xc2].indexOf(opcode) !== -1))
    ) {
      return ["AVX-512FP16", "avx512fp16"];
    }

    if (map === 2 && pp === 1 && opcode >= 0xdc && opcode <= 0xdf) {
      return ["VAES", "vaes-evex"];
    }
    if (map === 3 && pp === 1 && opcode === 0x44) {
      return ["VPCLMULQDQ", "vpclmulqdq-evex"];
    }

    // GFNI (EVEX)
    if (map === 2 && pp === 1 && !w && opcode === 0xcf) return ["GFNI", "vgf2p8mulb"];
    if (map === 3 && pp === 1 && w) {
      if (opcode === 0xce) return ["GFNI", "vgf2p8affineqb"];
      if (opcode === 0xcf) return ["GFNI", "vgf2p8affineinvqb"];
    }

    // AVX-512VBMI2 (EVEX map 3)
    if (map === 3 && pp === 1) {
      if (w && opcode === 0x70) return ["AVX-512VBMI2", "vpshldw"];
      if (!w && opcode === 0x71) return ["AVX-512VBMI2", "vpshldd"];
      if (w && opcode === 0x71) return ["AVX-512VBMI2", "vpshldq"];
      if (w && opcode === 0x72) return ["AVX-512VBMI2", "vpshrdw"];
      if (!w && opcode === 0x73) return ["AVX-512VBMI2", "vpshrdd"];
      if (w && opcode === 0x73) return ["AVX-512VBMI2", "vpshrdq"];
    }

    // AVX-512CD and post-v4 AVX-512 extensions on EVEX map 2
    if (map === 2) {
      if (!w) {
        if (pp === 1 && opcode === 0x50) return ["AVX-512VNNI", "vpdpbusd"];
        if (pp === 1 && opcode === 0x51) return ["AVX-512VNNI", "vpdpbusds"];
        if (pp === 1 && opcode === 0x52) return ["AVX-512VNNI", "vpdpwssd"];
        if (pp === 1 && opcode === 0x53) return ["AVX-512VNNI", "vpdpwssds"];
        if (pp === 2 && opcode === 0x52) return ["AVX-512BF16", "vdpbf16ps"];
        if (pp === 2 && opcode === 0x72) return ["AVX-512BF16", "vcvtneps2bf16"];
        if (pp === 3 && opcode === 0x72) return ["AVX-512BF16", "vcvtne2ps2bf16"];
        if (pp === 1 && opcode === 0x75) return ["AVX-512VBMI", "vpermi2b"];
        if (pp === 1 && opcode === 0x7d) return ["AVX-512VBMI", "vpermt2b"];
        if (pp === 1 && opcode === 0x8d) return ["AVX-512VBMI", "vpermb"];
        if (pp === 1 && opcode === 0x8f) return ["AVX-512BITALG", "vpshufbitqmb"];
      } else if (pp === 1) {
        if (opcode === 0x70) return ["AVX-512VBMI2", "vpshldvw"];
        if (opcode === 0x72) return ["AVX-512VBMI2", "vpshrdvw"];
        if (opcode === 0x83) return ["AVX-512VBMI", "vpmultishiftqb"];
        if (opcode === 0xb4) return ["AVX-512IFMA", "vpmadd52luq"];
        if (opcode === 0xb5) return ["AVX-512IFMA", "vpmadd52huq"];
      }

      if (pp === 1) {
        if (opcode === 0x44) return ["AVX-512CD", w ? "vplzcntq" : "vplzcntd"];
        if (opcode === 0x54) return ["AVX-512BITALG", w ? "vpopcntw" : "vpopcntb"];
        if (opcode === 0x55) return ["AVX-512VPOPCNTDQ", w ? "vpopcntq" : "vpopcntd"];
        if (opcode === 0x62) return ["AVX-512VBMI2", w ? "vpexpandw" : "vpexpandb"];
        if (opcode === 0x63) return ["AVX-512VBMI2", w ? "vpcompressw" : "vpcompressb"];
        if (opcode === 0x71) return ["AVX-512VBMI2", w ? "vpshldvq" : "vpshldvd"];
        if (opcode === 0x73) return ["AVX-512VBMI2", w ? "vpshrdvq" : "vpshrdvd"];
        if (opcode === 0xc4) return ["AVX-512CD", w ? "vpconflictq" : "vpconflictd"];
      }
    }

    if (map === 3 && pp === 1 && (opcode === 0x51 || opcode === 0x57 || opcode === 0x67)) {
      return ["AVX-512DQ", "avx512dq-scalar"];
    }
    if (ll === 0) {
      if (
        (map === 1 && pp === 1 && (opcode === 0xc4 || opcode === 0xc5)) ||
        (map === 3 && pp === 1 && (opcode === 0x14 || opcode === 0x15 || opcode === 0x20))
      ) {
        return ["AVX-512BW", "avx512bw"];
      }
      if (map === 3 && pp === 1 && (opcode === 0x16 || opcode === 0x22)) {
        return ["AVX-512DQ", "avx512dq"];
      }
    }
    if (isEvexScalarAvx512f(map, w, pp, ll, opcode)) {
      return ["AVX-512F", "avx512f-scalar"];
    }

    const isEmbeddedRounding = b && modBits === 3;
    if ((ll === 0 || ll === 1) && !isEmbeddedRounding) {
      return ["AVX-512VL", "avx512vl"];
    }
    if (isEvex512Bw(map, w, pp, opcode, reg)) {
      return ["AVX-512BW", "avx512bw"];
    }
    if (isEvex512Dq(map, w, pp, opcode)) {
      return ["AVX-512DQ", "avx512dq"];
    }
    return ["AVX-512F", "avx512f"];
  }

  function decodeX86(bytes) {
    if (!bytes || !bytes.length) {
      return { error: "Enter at least one hex byte (for example: c4 e2 75 a8 c2)." };
    }

    let pos = 0;
    let has66 = false;
    let hasF0 = false;
    let hasF2 = false;
    let hasF3 = false;
    let lastRep = 0;

    while (pos < bytes.length && pos < 14) {
      const b = bytes[pos];
      if (b === 0x26 || b === 0x2e || b === 0x36 || b === 0x3e || b === 0x64 || b === 0x65 || b === 0x67) {
        pos += 1;
      } else if (b === 0x66) {
        has66 = true;
        pos += 1;
      } else if (b === 0xf0) {
        hasF0 = true;
        pos += 1;
      } else if (b === 0xf2) {
        hasF2 = true;
        lastRep = 0xf2;
        pos += 1;
      } else if (b === 0xf3) {
        hasF3 = true;
        lastRep = 0xf3;
        pos += 1;
      } else {
        break;
      }
    }

    if (pos >= bytes.length) {
      return { error: "Input ends after legacy prefixes with no opcode byte." };
    }

    const conflicting = has66 || hasF0 || hasF2 || hasF3;
    const b0 = bytes[pos];

    if (conflicting && (b0 === 0xc5 || b0 === 0xc4 || b0 === 0x62)) {
      return { error: "Invalid VEX/EVEX encoding combined with legacy 66/F0/F2/F3 prefix." };
    }

    // VEX2 (0xC5) or VEX3 (0xC4)
    if (b0 === 0xc5 || b0 === 0xc4) {
      const isVex2 = b0 === 0xc5;
      if (isVex2 && pos + 2 >= bytes.length) {
        return { error: "Truncated 2-byte VEX instruction." };
      }
      if (!isVex2 && pos + 3 >= bytes.length) {
        return { error: "Truncated 3-byte VEX instruction." };
      }

      const map = isVex2 ? 1 : bytes[pos + 1] & 0x1f;
      if (map < 1 || map > 3) {
        return { error: "Invalid VEX escape map (" + map + "); rejected as non-instruction bytes." };
      }
      const b2 = isVex2 ? bytes[pos + 1] : bytes[pos + 2];
      const opcodePos = isVex2 ? pos + 2 : pos + 3;
      const opcode = bytes[opcodePos];
      const bodyPos = opcodePos + 1;
      const w = isVex2 ? false : (b2 & 0x80) !== 0;
      const l256 = ((b2 >> 2) & 1) !== 0;
      const pp = b2 & 3;
      const mapLabel = map === 1 ? "0F" : map === 2 ? "0F38" : "0F3A";
      const ppLabel = pp === 0 ? "none" : pp === 1 ? "66" : pp === 2 ? "F3" : "F2";
      const widthLabel = l256 ? "256-bit" : "128-bit";

      if (map === 1 && opcode === 0x77) {
        return makeResult(
          {
            encoding: (isVex2 ? "2-byte VEX" : "3-byte VEX") + " (map 0F, " + widthLabel + ")",
            feature: "AVX",
            mnemonic: l256 ? "vzeroall" : "vzeroupper",
          },
          bytes,
          opcodePos,
          bodyPos,
          bodyPos,
          bodyPos
        );
      }

      const mLen = modrmLength(bytes, bodyPos);
      if (mLen === null) {
        return { error: "Truncated ModRM, SIB, or displacement bytes after VEX opcode." };
      }
      const modrm = bytes[bodyPos];
      const modBits = modrm >> 6;
      const reg = (modrm >> 3) & 7;
      const imm =
        map === 3 ||
        (map === 1 && [0x70, 0x71, 0x72, 0x73, 0xc2, 0xc4, 0xc5, 0xc6].indexOf(opcode) !== -1)
          ? 1
          : 0;
      const modrmEnd = bodyPos + mLen;
      const total = modrmEnd + imm;
      if (total > bytes.length || total > 15) {
        return {
          error: "Instruction requires " + total + " bytes, but only " + bytes.length + " were provided.",
        };
      }

      const classified = classifyVex(map, w, l256, pp, opcode, modBits, reg);
      return makeResult(
        {
          encoding:
            (isVex2 ? "2-byte VEX" : "3-byte VEX") +
            " (map " +
            mapLabel +
            ", pp " +
            ppLabel +
            ", " +
            widthLabel +
            ")",
          feature: classified[0],
          mnemonic: classified[1],
        },
        bytes,
        opcodePos,
        bodyPos,
        modrmEnd,
        total
      );
    }

    // EVEX (0x62)
    if (b0 === 0x62) {
      if (pos + 4 >= bytes.length) {
        return { error: "Truncated 4-byte EVEX prefix." };
      }
      const p0 = bytes[pos + 1];
      const p1 = bytes[pos + 2];
      const p2 = bytes[pos + 3];
      const opcodePos = pos + 4;
      const opcode = bytes[opcodePos];
      const map = p0 & 7;
      if ((p1 & 4) === 0 || (p0 & 8) !== 0 || [1, 2, 3, 5, 6].indexOf(map) === -1) {
        return { error: "Malformed EVEX bits (P1 bit 2 must be 1, P0 bit 3 must be 0); rejected." };
      }
      const bodyPos = opcodePos + 1;
      const mLen = modrmLength(bytes, bodyPos);
      if (mLen === null) {
        return { error: "Truncated ModRM or displacement bytes after EVEX opcode." };
      }
      const imm =
        map === 3 ||
        (map === 1 && [0x70, 0x71, 0x72, 0x73, 0xc2, 0xc4, 0xc5, 0xc6].indexOf(opcode) !== -1) ||
        (map === 5 && opcode === 0xc2)
          ? 1
          : 0;
      const modrmEnd = bodyPos + mLen;
      const total = modrmEnd + imm;
      if (total > bytes.length || total > 15) {
        return { error: "EVEX instruction needs " + total + " bytes, got " + bytes.length + "." };
      }
      const ll = (p2 >> 5) & 3;
      const width = ll === 0 ? "128-bit" : ll === 1 ? "256-bit" : "512-bit";
      const classified = classifyEvex(p0, p1, p2, opcode, bytes[bodyPos]);
      return makeResult(
        {
          encoding:
            "4-byte EVEX (map " +
            map +
            ", opcode 0x" +
            opcode.toString(16).padStart(2, "0") +
            ", " +
            width +
            ")",
          feature: classified[0],
          mnemonic: classified[1],
        },
        bytes,
        opcodePos,
        bodyPos,
        modrmEnd,
        total
      );
    }

    // Optional REX
    let rex = 0;
    if (bytes[pos] >= 0x40 && bytes[pos] <= 0x4f) {
      rex = bytes[pos];
      pos += 1;
      if (pos >= bytes.length) return { error: "Truncated instruction after REX prefix." };
    }
    const rexW = (rex & 0x08) !== 0;

    const opcodeStart = pos;
    const op = bytes[pos];
    pos += 1;

    if (op === 0x0f) {
      if (pos >= bytes.length) return { error: "Truncated 0F escape opcode." };
      const op2 = bytes[pos];
      pos += 1;
      if (op2 === 0x38 || op2 === 0x3a) {
        if (pos >= bytes.length) {
          return { error: "Truncated 3-byte 0F " + op2.toString(16).toUpperCase() + " opcode." };
        }
        const op3 = bytes[pos];
        pos += 1;
        const opcodeEnd = pos;
        const mLen = modrmLength(bytes, pos);
        if (mLen === null) return { error: "Truncated ModRM bytes." };
        const modrmEnd = pos + mLen;
        const imm = op2 === 0x3a ? 1 : 0;
        const total = modrmEnd + imm;
        if (total > bytes.length || total > 15) {
          return { error: "Need " + total + " bytes, got " + bytes.length + "." };
        }

        const modBits = bytes[pos] >> 6;
        let feature = BASELINE_FEATURE;
        let mnemonic = op2 === 0x38 ? "x86-0f38" : "x86-0f3a";

        if (op2 === 0x38) {
          if ((op3 >= 0x00 && op3 <= 0x0b) || (op3 >= 0x1c && op3 <= 0x1e)) {
            feature = "SSSE3";
            mnemonic = "ssse3";
          } else if (
            [0x10, 0x14, 0x15, 0x17].indexOf(op3) !== -1 ||
            (op3 >= 0x20 && op3 <= 0x25) ||
            (op3 >= 0x28 && op3 <= 0x2b) ||
            (op3 >= 0x30 && op3 <= 0x35) ||
            (op3 >= 0x38 && op3 <= 0x41)
          ) {
            feature = "SSE4.1";
            mnemonic = "sse4.1";
          } else if (op3 === 0x37) {
            feature = "SSE4.2";
            mnemonic = "pcmpgtq";
          } else if ((op3 === 0xf0 || op3 === 0xf1) && lastRep === 0xf2) {
            feature = "SSE4.2";
            mnemonic = "crc32";
          } else if ((op3 === 0xf0 || op3 === 0xf1) && !hasF2 && !hasF3 && modBits !== 3) {
            feature = "MOVBE";
            mnemonic = "movbe";
          } else if (op3 === 0xf6 && has66 && !hasF2 && !hasF3) {
            feature = "ADX";
            mnemonic = "adcx";
          } else if (op3 === 0xf6 && hasF3 && !has66 && !hasF2) {
            feature = "ADX";
            mnemonic = "adox";
          } else if (op3 >= 0xdb && op3 <= 0xdf && has66) {
            const aesNames = {
              0xdb: "aesimc",
              0xdc: "aesenc",
              0xdd: "aesenclast",
              0xde: "aesdec",
              0xdf: "aesdeclast",
            };
            feature = "AES-NI";
            mnemonic = aesNames[op3];
          } else if (op3 >= 0xc8 && op3 <= 0xcd && !has66 && lastRep === 0) {
            const shaNames = {
              0xc8: "sha1nexte",
              0xc9: "sha1msg1",
              0xca: "sha1msg2",
              0xcb: "sha256rnds2",
              0xcc: "sha256msg1",
              0xcd: "sha256msg2",
            };
            feature = "SHA";
            mnemonic = shaNames[op3];
          } else if (op3 === 0xcf && has66 && !hasF2 && !hasF3) {
            feature = "GFNI";
            mnemonic = "gf2p8mulb";
          }
        } else {
          if (op3 === 0x0f) {
            feature = "SSSE3";
            mnemonic = "palignr";
          } else if (
            (op3 >= 0x08 && op3 <= 0x0e) ||
            (op3 >= 0x14 && op3 <= 0x17) ||
            (op3 >= 0x20 && op3 <= 0x22) ||
            (op3 >= 0x40 && op3 <= 0x42)
          ) {
            feature = "SSE4.1";
            mnemonic = "sse4.1";
          } else if (op3 === 0x44 && has66) {
            feature = "PCLMULQDQ";
            mnemonic = "pclmulqdq";
          } else if (op3 >= 0x60 && op3 <= 0x63 && has66) {
            feature = "SSE4.2";
            mnemonic = "pcmpstr";
          } else if (op3 === 0xcc && !has66 && lastRep === 0) {
            feature = "SHA";
            mnemonic = "sha1rnds4";
          } else if (op3 === 0xce && has66 && !hasF2 && !hasF3) {
            feature = "GFNI";
            mnemonic = "gf2p8affineqb";
          } else if (op3 === 0xcf && has66 && !hasF2 && !hasF3) {
            feature = "GFNI";
            mnemonic = "gf2p8affineinvqb";
          } else if (op3 === 0xdf && has66) {
            feature = "AES-NI";
            mnemonic = "aeskeygenassist";
          }
        }

        return makeResult(
          {
            encoding: "Legacy 3-byte (0F " + op2.toString(16).toUpperCase() + ")",
            feature: feature,
            mnemonic: mnemonic,
          },
          bytes,
          opcodeStart,
          opcodeEnd,
          modrmEnd,
          total
        );
      }

      const opcodeEnd = pos;
      const mLen = modrmLength(bytes, pos);
      if (mLen === null) return { error: "Truncated ModRM after 0F opcode." };
      const imm =
        [0x70, 0x71, 0x72, 0x73, 0xa4, 0xac, 0xba, 0xc2, 0xc4, 0xc5, 0xc6].indexOf(op2) !== -1
          ? 1
          : 0;
      const modrmEnd = pos + mLen;
      const total = modrmEnd + imm;
      if (total > bytes.length || total > 15) {
        return { error: "Need " + total + " bytes, got " + bytes.length + "." };
      }

      const modrm = bytes[pos];
      const modBits = modrm >> 6;
      const reg = (modrm >> 3) & 7;

      if (op2 === 0xae && modBits === 3 && lastRep === 0xf3 && !has66 && !hasF2 && reg <= 3) {
        const fsgsNames = ["rdfsbase", "rdgsbase", "wrfsbase", "wrgsbase"];
        return makeResult(
          {
            encoding: (rex ? "F3 + REX + " : "Legacy F3 ") + "0F AE /" + reg,
            feature: "FSGSBASE",
            mnemonic: fsgsNames[reg],
          },
          bytes,
          opcodeStart,
          opcodeEnd,
          modrmEnd,
          total
        );
      }
      if (op2 === 0xbc && lastRep === 0xf3) {
        return makeResult(
          {
            encoding: "Legacy F3 0F BC (rep bsf)",
            feature: BASELINE_FEATURE,
            mnemonic: "tzcnt / rep bsf",
            reason: "Safe on pre-BMI1 CPUs (executes as rep bsf without raising SIGILL).",
          },
          bytes,
          opcodeStart,
          opcodeEnd,
          modrmEnd,
          total
        );
      }
      if (op2 === 0xb8 && lastRep === 0xf3) {
        return makeResult(
          {
            encoding: "Legacy F3 0F B8",
            feature: "POPCNT",
            mnemonic: "popcnt",
          },
          bytes,
          opcodeStart,
          opcodeEnd,
          modrmEnd,
          total
        );
      }
      if (op2 === 0xbd && lastRep === 0xf3) {
        return makeResult(
          {
            encoding: "Legacy F3 0F BD",
            feature: "LZCNT",
            mnemonic: "lzcnt",
          },
          bytes,
          opcodeStart,
          opcodeEnd,
          modrmEnd,
          total
        );
      }
      if (op2 === 0xc7 && modBits === 3) {
        if (reg === 6 && !hasF2 && !hasF3) {
          return makeResult(
            {
              encoding: (rex ? "REX + " : "") + "Legacy 0F C7 /6",
              feature: "RDRAND",
              mnemonic: "rdrand",
            },
            bytes,
            opcodeStart,
            opcodeEnd,
            modrmEnd,
            total
          );
        }
        if (reg === 7 && !hasF2 && !hasF3) {
          return makeResult(
            {
              encoding: (rex ? "REX + " : "") + "Legacy 0F C7 /7",
              feature: "RDSEED",
              mnemonic: "rdseed",
            },
            bytes,
            opcodeStart,
            opcodeEnd,
            modrmEnd,
            total
          );
        }
        if (reg === 7 && lastRep === 0xf3) {
          return makeResult(
            {
              encoding: "Legacy F3 0F C7 /7",
              feature: "RDPID",
              mnemonic: "rdpid",
            },
            bytes,
            opcodeStart,
            opcodeEnd,
            modrmEnd,
            total
          );
        }
      }
      if (op2 === 0xc7 && modBits !== 3 && reg === 1 && rexW && !has66 && !hasF2 && !hasF3) {
        return makeResult(
          {
            encoding: (hasF0 ? "LOCK + " : "") + "REX.W 0F C7 /1",
            feature: "CMPXCHG16B",
            mnemonic: "cmpxchg16b",
          },
          bytes,
          opcodeStart,
          opcodeEnd,
          modrmEnd,
          total
        );
      }
      if (
        (op2 === 0x12 && (lastRep === 0xf3 || lastRep === 0xf2)) ||
        (op2 === 0x16 && lastRep === 0xf3) ||
        ((op2 === 0x7c || op2 === 0x7d || op2 === 0xd0) && (has66 || lastRep === 0xf2)) ||
        (op2 === 0xf0 && lastRep === 0xf2)
      ) {
        const sse3Name =
          op2 === 0x12
            ? "movs/ddup"
            : op2 === 0x16
              ? "movshdup"
              : op2 === 0xf0
                ? "lddqu"
                : "hadd/hsub/addsub";
        return makeResult(
          {
            encoding: "Legacy 2-byte (0F " + op2.toString(16).toUpperCase().padStart(2, "0") + ")",
            feature: "SSE3",
            mnemonic: sse3Name,
          },
          bytes,
          opcodeStart,
          opcodeEnd,
          modrmEnd,
          total
        );
      }

      return makeResult(
        {
          encoding: "Legacy 2-byte (0F " + op2.toString(16).toUpperCase().padStart(2, "0") + ")",
          feature: BASELINE_FEATURE,
          mnemonic: "x86-0f",
        },
        bytes,
        opcodeStart,
        opcodeEnd,
        modrmEnd,
        total
      );
    }

    // Simple baseline 1-byte fallback (ret, nop, push/pop, mov)
    const noModrm = op === 0xc3 || op === 0x90 || (op >= 0x50 && op <= 0x5f);
    const mLen = noModrm ? 0 : modrmLength(bytes, pos) || 0;
    const total = Math.min(bytes.length, pos + mLen);
    return makeResult(
      {
        encoding: rex ? "REX + 1-byte legacy" : "1-byte legacy",
        feature: BASELINE_FEATURE,
        mnemonic: op === 0xc3 ? "ret" : op === 0x90 ? "nop" : "x86",
      },
      bytes,
      opcodeStart,
      pos,
      total,
      total
    );
  }

  // =========================================================================
  // AArch64 (A64) fixed-width 32-bit little-endian decoder
  // Direct 1:1 port of isa-audit/src/decoder_aarch64.rs
  // =========================================================================

  function maskEq(word, mask, expected) {
    return ((word & mask) >>> 0) === (expected >>> 0);
  }

  function a64Insn(featureId, mnemonic, word, rawBytes, offset) {
    const feat = FEATURE_BY_ID[featureId] || FEATURE_BY_ID["armv8-base"];
    return {
      len: 4,
      feature: feat.label,
      featureId: feat.id,
      mnemonic: mnemonic,
      invalid: false,
      word: word,
      hexWord: "0x" + word.toString(16).toUpperCase().padStart(8, "0"),
      rawHex: fmtHexSlice(rawBytes, offset, offset + 4),
    };
  }

  function classifySve(w, bytes, offset) {
    // SVE2 primary encoding block (0x44 / 0x45), keeping SVE1 SDOT/UDOT in arm-sve.
    if (maskEq(w, 0xfe000000, 0x44000000)) {
      if (maskEq(w, 0xff80f800, 0x44800000) || maskEq(w, 0xffa0f800, 0x44a00000)) {
        return a64Insn("arm-sve", "sve-dot", w, bytes, offset);
      }
      return a64Insn("arm-sve2", "sve2", w, bytes, offset);
    }

    // SVE2 bitwise ternary (EOR3, BCAX, BSL*, XAR) and unpredicated MUL/SMULH/UMULH in 0x04.
    if (
      maskEq(w, 0xff20fc00, 0x04203800) ||
      maskEq(w, 0xff20fc00, 0x04203c00) ||
      maskEq(w, 0xff00fc00, 0x04003400)
    ) {
      return a64Insn("arm-sve2", "sve2-bit", w, bytes, offset);
    }
    if (maskEq(w, 0xff20e000, 0x04206000)) {
      return a64Insn("arm-sve2", "sve2-mul", w, bytes, offset);
    }

    // SVE2 WHILEWR / WHILERW in 0x25.
    if (maskEq(w, 0xff20fc00, 0x25203000)) {
      return a64Insn("arm-sve2", "sve2-while", w, bytes, offset);
    }

    return a64Insn("arm-sve", "sve", w, bytes, offset);
  }

  function decodeAarch64One(bytes, offset) {
    const off = offset || 0;
    const avail = bytes ? bytes.length - off : 0;
    if (avail < 4) {
      return {
        len: Math.max(0, avail),
        feature: ARMV8_BASE_FEATURE,
        featureId: "armv8-base",
        mnemonic: "<tail>",
        invalid: true,
        word: null,
        hexWord: null,
        rawHex: avail > 0 ? fmtHexSlice(bytes, off, bytes.length) : "none",
      };
    }

    const w =
      (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;

    // 1. SVE / SVE2 exclusive top-level encoding space (op0 = bits[28:25] == 0b0010).
    if (maskEq(w, 0x1e000000, 0x04000000)) {
      return classifySve(w, bytes, off);
    }

    // 2. HINT space: BTI and PAUTH hint-encoded instructions.
    if (maskEq(w, 0xfffff01f, 0xd503201f)) {
      const imm7 = (w >>> 5) & 0x7f;
      if (imm7 === 32 || imm7 === 34 || imm7 === 36 || imm7 === 38) {
        return a64Insn("arm-bti", "bti", w, bytes, off);
      }
      if (
        imm7 === 7 ||
        imm7 === 8 ||
        imm7 === 10 ||
        imm7 === 12 ||
        imm7 === 14 ||
        (imm7 >= 24 && imm7 <= 31)
      ) {
        return a64Insn("arm-pauth", "pauth-hint", w, bytes, off);
      }
      return a64Insn("armv8-base", "hint", w, bytes, off);
    }

    // 3. Pointer Authentication (PAUTH) branches, 1-source PAC/AUT/XPAC, PACGA, and LDRAA/LDRAB.
    if (maskEq(w, 0xfe1f0000, 0xd61f0000)) {
      if (w === 0xd65f0bff || w === 0xd65f0fff || w === 0xd69f0bff || w === 0xd69f0fff) {
        return a64Insn("arm-pauth", "retaa/b", w, bytes, off);
      }
      if (maskEq(w, 0xffdffb1f, 0xd61f081f)) {
        return a64Insn("arm-pauth", "braaz/blraaz", w, bytes, off);
      }
      if (maskEq(w, 0xffdffc00, 0xd71f0800)) {
        return a64Insn("arm-pauth", "braa/blraa", w, bytes, off);
      }
      return a64Insn("armv8-base", "br/ret", w, bytes, off);
    }

    if (maskEq(w, 0xffff8000, 0xdac10000)) {
      const op5 = (w >>> 10) & 0x1f;
      const rn = (w >>> 5) & 0x1f;
      if (op5 <= 7) {
        return a64Insn("arm-pauth", op5 < 4 ? "pac" : "aut", w, bytes, off);
      }
      if (op5 >= 8 && op5 <= 15 && rn === 31) {
        return a64Insn("arm-pauth", op5 < 12 ? "pacz" : "autz", w, bytes, off);
      }
      if ((op5 === 16 || op5 === 17) && rn === 31) {
        return a64Insn("arm-pauth", "xpac", w, bytes, off);
      }
    }

    if (maskEq(w, 0xffe0fc00, 0x9ac03000)) {
      return a64Insn("arm-pauth", "pacga", w, bytes, off);
    }

    // 4. CRC32 / CRC32C (Data-processing 2-source).
    if (maskEq(w, 0x7fe0e000, 0x1ac04000)) {
      const sf = (w >>> 31) & 1;
      const sz = (w >>> 10) & 3;
      if ((sf === 0 && sz <= 2) || (sf === 1 && sz === 3)) {
        const isC = ((w >>> 12) & 1) !== 0;
        return a64Insn("arm-crc32", isC ? "crc32c" : "crc32", w, bytes, off);
      }
    }

    // 5. LSE atomics (CAS, CASP, LDADD..LDUMIN, SWP), RCPC (LDAPR*), and PAUTH (LDRAA/LDRAB).
    if (maskEq(w, 0x3fa07c00, 0x08a07c00)) {
      return a64Insn("arm-lse", "cas", w, bytes, off);
    }
    if (maskEq(w, 0xbfa07c00, 0x08207c00)) {
      return a64Insn("arm-lse", "casp", w, bytes, off);
    }
    if (maskEq(w, 0x3ffffc00, 0x38bfc000)) {
      return a64Insn("arm-rcpc", "ldapr", w, bytes, off);
    }
    if (maskEq(w, 0x3f208c00, 0x38200000)) {
      return a64Insn("arm-lse", "ldatomic", w, bytes, off);
    }
    if (maskEq(w, 0x3f20fc00, 0x38208000)) {
      return a64Insn("arm-lse", "swp", w, bytes, off);
    }
    if (maskEq(w, 0xff200400, 0xf8200400)) {
      return a64Insn("arm-pauth", "ldraa/b", w, bytes, off);
    }

    // 6. Cryptographic extensions: AES, 64-bit PMULL, SHA1/SHA256/SHA512, SHA3.
    if (maskEq(w, 0xffffcc00, 0x4e284800)) {
      const aesNames = ["aese", "aesd", "aesmc", "aesimc"];
      return a64Insn("arm-aes", aesNames[(w >>> 12) & 3], w, bytes, off);
    }
    if (maskEq(w, 0xbfe0fc00, 0x0ee0e000)) {
      return a64Insn("arm-pmull", "pmull", w, bytes, off);
    }
    if (maskEq(w, 0xffe08c00, 0x5e000000) && ((w >>> 12) & 7) <= 6) {
      return a64Insn("arm-sha2", "sha1/256", w, bytes, off);
    }
    if (maskEq(w, 0xffffcc00, 0x5e280800) && ((w >>> 12) & 3) <= 2) {
      return a64Insn("arm-sha2", "sha1/256", w, bytes, off);
    }
    if (maskEq(w, 0xffe0f000, 0xce608000) && ((w >>> 10) & 3) <= 2) {
      return a64Insn("arm-sha2", "sha512", w, bytes, off);
    }
    if (maskEq(w, 0xfffffc00, 0xcec08000)) {
      return a64Insn("arm-sha2", "sha512su0", w, bytes, off);
    }
    if (maskEq(w, 0xffe08000, 0xce000000)) {
      return a64Insn("arm-sha3", "eor3", w, bytes, off);
    }
    if (maskEq(w, 0xffe08000, 0xce200000)) {
      return a64Insn("arm-sha3", "bcax", w, bytes, off);
    }
    if (maskEq(w, 0xffe0fc00, 0xce608c00)) {
      return a64Insn("arm-sha3", "rax1", w, bytes, off);
    }
    if (maskEq(w, 0xffe00000, 0xce800000)) {
      return a64Insn("arm-sha3", "xar", w, bytes, off);
    }

    // 7. BFloat16 (BF16): BFDOT, BFMMLA, BFMLALB/T, BFCVT, BFCVTN/2.
    if (maskEq(w, 0xfffffc00, 0x1e634000)) {
      return a64Insn("arm-bf16", "bfcvt", w, bytes, off);
    }
    if (maskEq(w, 0xbffffc00, 0x0ea16800)) {
      return a64Insn("arm-bf16", "bfcvtn", w, bytes, off);
    }
    if (maskEq(w, 0xbfe0fc00, 0x2e40fc00) || maskEq(w, 0xbfc0f400, 0x0f40f000)) {
      return a64Insn("arm-bf16", "bfdot", w, bytes, off);
    }
    if (maskEq(w, 0xffe0fc00, 0x6e40ec00)) {
      return a64Insn("arm-bf16", "bfmmla", w, bytes, off);
    }
    if (maskEq(w, 0xbfe0fc00, 0x2ec0fc00) || maskEq(w, 0xbfc0f400, 0x0fc0f000)) {
      return a64Insn("arm-bf16", "bfmlal", w, bytes, off);
    }

    // 8. Int8 Matrix Multiply (I8MM): SMMLA, UMMLA, USMMLA, USDOT, SUDOT.
    if (maskEq(w, 0xffe0fc00, 0x4e80a400)) {
      return a64Insn("arm-i8mm", "smmla", w, bytes, off);
    }
    if (maskEq(w, 0xffe0fc00, 0x6e80a400)) {
      return a64Insn("arm-i8mm", "ummla", w, bytes, off);
    }
    if (maskEq(w, 0xffe0fc00, 0x4e80ac00)) {
      return a64Insn("arm-i8mm", "usmmla", w, bytes, off);
    }
    if (maskEq(w, 0xbfe0fc00, 0x0e809c00) || maskEq(w, 0xbfc0f400, 0x0f80f000)) {
      return a64Insn("arm-i8mm", "usdot", w, bytes, off);
    }
    if (maskEq(w, 0xbfc0f400, 0x0f00f000)) {
      return a64Insn("arm-i8mm", "sudot", w, bytes, off);
    }

    // 9. Dot Product (DOTPROD): SDOT, UDOT (vector and indexed).
    if (maskEq(w, 0x9fe0fc00, 0x0e809400) || maskEq(w, 0x9fc0f400, 0x0f80e000)) {
      const isU = ((w >>> 29) & 1) !== 0;
      return a64Insn("arm-dotprod", isU ? "udot" : "sdot", w, bytes, off);
    }

    // 10. Rounding Double Multiply-Accumulate (RDM): SQRDMLAH / SQRDMLSH.
    const size = (w >>> 22) & 3;
    if (size === 1 || size === 2) {
      if (maskEq(w, 0xbf20f400, 0x2e008400) || maskEq(w, 0xff20f400, 0x7e008400)) {
        const isSub = ((w >>> 11) & 1) !== 0;
        return a64Insn("arm-rdm", isSub ? "sqrdmlsh" : "sqrdmlah", w, bytes, off);
      }
      if (maskEq(w, 0xbf00d400, 0x2f00d000) || maskEq(w, 0xff00d400, 0x7f00d000)) {
        const isSub = ((w >>> 13) & 1) !== 0;
        return a64Insn("arm-rdm", isSub ? "sqrdmlsh" : "sqrdmlah", w, bytes, off);
      }
    }

    // 11. Half-Precision Floating-Point Arithmetic (FEAT_FP16), excluding baseline FCVT S/D<-H.
    if (
      maskEq(w, 0x7fc00000, 0x1ec00000) &&
      !maskEq(w, 0xfffffc00, 0x1ee24000) &&
      !maskEq(w, 0xfffffc00, 0x1ee2c000)
    ) {
      return a64Insn("arm-fp16", "fp16-scalar", w, bytes, off);
    }
    if (maskEq(w, 0xffc00000, 0x1fc00000)) {
      return a64Insn("arm-fp16", "fmadd-h", w, bytes, off);
    }
    if (maskEq(w, 0x9f60c400, 0x0e400400) || maskEq(w, 0xdf60c400, 0x5e400400)) {
      return a64Insn("arm-fp16", "fp16-vec", w, bytes, off);
    }
    if (maskEq(w, 0x9f7e0c00, 0x0e780800) || maskEq(w, 0xdf7e0c00, 0x5e780800)) {
      return a64Insn("arm-fp16", "fp16-misc", w, bytes, off);
    }
    const fp16Op = (w >>> 12) & 0xf;
    if (
      (maskEq(w, 0xbfc07400, 0x0f001000) && (fp16Op === 1 || fp16Op === 5 || fp16Op === 9)) ||
      maskEq(w, 0xbfc0f400, 0x2f009000) ||
      (maskEq(w, 0xffc07400, 0x5f001000) && (fp16Op === 1 || fp16Op === 5 || fp16Op === 9)) ||
      maskEq(w, 0xffc0f400, 0x7f009000)
    ) {
      return a64Insn("arm-fp16", "fp16-idx", w, bytes, off);
    }

    return a64Insn("armv8-base", "a64", w, bytes, off);
  }

  function decodeAarch64(bytes) {
    if (!bytes || !bytes.length) {
      return {
        error: "Enter at least 4 hex bytes (one 32-bit little-endian A64 instruction, e.g. 20 94 82 4e).",
      };
    }
    if (bytes.length < 4) {
      return {
        error:
          "Short AArch64 tail (" +
          bytes.length +
          (bytes.length === 1 ? " byte" : " bytes") +
          "); A64 instructions are fixed 4-byte little-endian words.",
        invalid: true,
        length: bytes.length,
        feature: ARMV8_BASE_FEATURE,
        featureId: "armv8-base",
        mnemonic: "<tail>",
      };
    }

    const instructions = [];
    const features = [];
    const featureIds = [];
    let truncatedTail = 0;

    for (let off = 0; off < bytes.length; off += 4) {
      if (bytes.length - off < 4) {
        truncatedTail = bytes.length - off;
        break;
      }
      const insn = decodeAarch64One(bytes, off);
      instructions.push(insn);
      if (features.indexOf(insn.feature) === -1) {
        features.push(insn.feature);
        featureIds.push(insn.featureId);
      }
    }

    const minProfile = inferMinProfile(features, "aarch64");
    const nonBase = features.filter(function (f) { return f !== ARMV8_BASE_FEATURE; });
    const displayFeatures = nonBase.length ? nonBase : [ARMV8_BASE_FEATURE];
    const primary = displayFeatures[0];

    let encoding;
    let breakdownText;
    if (instructions.length === 1 && truncatedTail === 0) {
      const insn = instructions[0];
      const op0 = ((insn.word >>> 25) & 0xf).toString(2).padStart(4, "0");
      encoding = "A64 fixed 32-bit LE (word " + insn.hexWord + ")";
      breakdownText =
        "Bytes (LE): " + insn.rawHex + " \u00b7 Word: " + insn.hexWord + " \u00b7 op0[28:25]=0b" + op0;
    } else {
      encoding =
        "A64 fixed 32-bit LE (" +
        instructions.length +
        (instructions.length === 1 ? " instruction" : " instructions") +
        (truncatedTail ? ", +" + truncatedTail + "B tail skipped" : "") +
        ")";
      breakdownText = instructions
        .map(function (insn) {
          return insn.hexWord + " (" + insn.mnemonic + " -> " + insn.featureId + ")";
        })
        .join(" \u00b7 ");
      if (truncatedTail) {
        breakdownText += " \u00b7 <tail: " + fmtHexSlice(bytes, bytes.length - truncatedTail, bytes.length) + ">";
      }
    }

    return {
      arch: "aarch64",
      encoding: encoding,
      length: instructions.length * 4,
      truncatedTail: truncatedTail,
      feature: primary,
      featureId: featureToId(primary),
      features: displayFeatures,
      allFeatures: features,
      minProfile: minProfile,
      mnemonic:
        instructions.length === 1
          ? instructions[0].mnemonic
          : instructions.map(function (i) { return i.mnemonic; }).join(", "),
      instructions: instructions,
      breakdownText: breakdownText,
    };
  }

  // =========================================================================
  // RISC-V 64 (RV64GC + extensions) variable-length 16/32-bit LE decoder
  // Direct 1:1 port of isa-audit/src/decoder_riscv64.rs
  // =========================================================================

  const RV32_OPCODE_HAS_EXT = (function () {
    const t = new Array(128).fill(false);
    [0x07, 0x13, 0x1b, 0x27, 0x33, 0x3b, 0x43, 0x47, 0x4b, 0x4f, 0x53, 0x57].forEach(function (op) {
      t[op] = true;
    });
    return t;
  })();

  function rvInsn(len, featureId, mnemonic, word, rawBytes, offset) {
    const feat = FEATURE_BY_ID[featureId] || FEATURE_BY_ID["rv64-base"];
    let hexWord = null;
    if (word !== null && word !== undefined) {
      hexWord =
        len === 2
          ? "0x" + (word >>> 0).toString(16).toUpperCase().padStart(4, "0")
          : "0x" + (word >>> 0).toString(16).toUpperCase().padStart(8, "0");
    }
    return {
      len: len,
      feature: feat.label,
      featureId: feat.id,
      mnemonic: mnemonic,
      invalid: false,
      word: word === undefined ? null : word,
      hexWord: hexWord,
      rawHex: fmtHexSlice(rawBytes, offset, offset + len),
    };
  }

  function rvTail(len, mnemonic, rawBytes, offset) {
    return {
      len: len,
      feature: RISCV_BASE_FEATURE,
      featureId: "rv64-base",
      mnemonic: mnemonic,
      invalid: true,
      word: null,
      hexWord: null,
      rawHex: len > 0 ? fmtHexSlice(rawBytes, offset, offset + len) : "none",
    };
  }

  function classifyRvc16(hw, bytes, offset) {
    // Zcb Quadrant 00 loads/stores: funct3 == 0b100 (previously reserved in C).
    if ((hw & 0xe003) === 0x8000) {
      const sub = (hw >>> 10) & 0x7;
      if (sub === 0) return rvInsn(2, "rv-zcb", "c.lbu", hw, bytes, offset);
      if (sub === 1) {
        return rvInsn(2, "rv-zcb", (hw & 0x0040) === 0 ? "c.lhu" : "c.lh", hw, bytes, offset);
      }
      if (sub === 2) return rvInsn(2, "rv-zcb", "c.sb", hw, bytes, offset);
      if (sub === 3 && (hw & 0x0040) === 0) return rvInsn(2, "rv-zcb", "c.sh", hw, bytes, offset);
      return rvInsn(2, "rv64-base", "rvc", hw, bytes, offset);
    }

    // Zcb Quadrant 01 register-register/unary ops: bits[15:10] == 0b100111, q == 0b01.
    // Note: bits[6:5] == 0b00 is baseline c.subw, bits[6:5] == 0b01 is baseline c.addw.
    if ((hw & 0xfc03) === 0x9c01) {
      const op2 = (hw >>> 5) & 0x3;
      if (op2 === 2) {
        return rvInsn(2, "rv-zcb", "c.mul", hw, bytes, offset);
      }
      if (op2 === 3) {
        const unary = (hw >>> 2) & 0x7;
        if (unary === 0) return rvInsn(2, "rv-zcb", "c.zext.b", hw, bytes, offset);
        if (unary === 1) return rvInsn(2, "rv-zcb", "c.sext.b", hw, bytes, offset);
        if (unary === 2) return rvInsn(2, "rv-zcb", "c.zext.h", hw, bytes, offset);
        if (unary === 3) return rvInsn(2, "rv-zcb", "c.sext.h", hw, bytes, offset);
        if (unary === 4) return rvInsn(2, "rv-zcb", "c.zext.w", hw, bytes, offset);
        if (unary === 5) return rvInsn(2, "rv-zcb", "c.not", hw, bytes, offset);
        return rvInsn(2, "rv64-base", "rvc", hw, bytes, offset);
      }
    }

    return rvInsn(2, "rv64-base", "rvc", hw, bytes, offset);
  }

  function classifyRv32(op, w, bytes, offset) {
    const funct3 = (w >>> 12) & 0x7;
    const rs2 = (w >>> 20) & 0x1f;
    const funct7 = (w >>> 25) & 0x7f;
    const funct6 = (w >>> 26) & 0x3f;
    const imm12 = (w >>> 20) & 0xfff;

    switch (op) {
      // LOAD-FP (0x07) and STORE-FP (0x27):
      //   width 001 -> Zfh (flh / fsh)
      //   width 010/011/100 -> baseline scalar flw/fld/flq and fsw/fsd/fsq
      //   width 000/101/110/111 -> RVV 1.0 vector loads/stores
      case 0x07:
        if (funct3 === 1) return rvInsn(4, "rv-zfh", "flh", w, bytes, offset);
        if (funct3 === 0 || funct3 === 5 || funct3 === 6 || funct3 === 7) {
          return rvInsn(4, "rv-v", "vload", w, bytes, offset);
        }
        return rvInsn(4, "rv64-base", "fload", w, bytes, offset);

      case 0x27:
        if (funct3 === 1) return rvInsn(4, "rv-zfh", "fsh", w, bytes, offset);
        if (funct3 === 0 || funct3 === 5 || funct3 === 6 || funct3 === 7) {
          return rvInsn(4, "rv-v", "vstore", w, bytes, offset);
        }
        return rvInsn(4, "rv64-base", "fstore", w, bytes, offset);

      // OP-IMM (0x13)
      case 0x13:
        if (funct3 === 1) {
          switch (imm12) {
            case 0x600: return rvInsn(4, "rv-zbb", "clz", w, bytes, offset);
            case 0x601: return rvInsn(4, "rv-zbb", "ctz", w, bytes, offset);
            case 0x602: return rvInsn(4, "rv-zbb", "cpop", w, bytes, offset);
            case 0x604: return rvInsn(4, "rv-zbb", "sext.b", w, bytes, offset);
            case 0x605: return rvInsn(4, "rv-zbb", "sext.h", w, bytes, offset);
            case 0x300: return rvInsn(4, "rv-zknd", "aes64im", w, bytes, offset);
            case 0x100: return rvInsn(4, "rv-zknh", "sha256sum0", w, bytes, offset);
            case 0x101: return rvInsn(4, "rv-zknh", "sha256sum1", w, bytes, offset);
            case 0x102: return rvInsn(4, "rv-zknh", "sha256sig0", w, bytes, offset);
            case 0x103: return rvInsn(4, "rv-zknh", "sha256sig1", w, bytes, offset);
            case 0x104: return rvInsn(4, "rv-zknh", "sha512sum0", w, bytes, offset);
            case 0x105: return rvInsn(4, "rv-zknh", "sha512sum1", w, bytes, offset);
            case 0x106: return rvInsn(4, "rv-zknh", "sha512sig0", w, bytes, offset);
            case 0x107: return rvInsn(4, "rv-zknh", "sha512sig1", w, bytes, offset);
            default:
              if ((imm12 & 0xff0) === 0x310 && (imm12 & 0x00f) <= 0xa) {
                return rvInsn(4, "rv-zkne", "aes64ks1i", w, bytes, offset);
              }
              if (funct6 === 0x0a) return rvInsn(4, "rv-zbs", "bseti", w, bytes, offset);
              if (funct6 === 0x12) return rvInsn(4, "rv-zbs", "bclri", w, bytes, offset);
              if (funct6 === 0x1a) return rvInsn(4, "rv-zbs", "binvi", w, bytes, offset);
              return rvInsn(4, "rv64-base", "op-imm", w, bytes, offset);
          }
        }
        if (funct3 === 5) {
          if (imm12 === 0x287) return rvInsn(4, "rv-zbb", "orc.b", w, bytes, offset);
          if (imm12 === 0x6b8) return rvInsn(4, "rv-zbb", "rev8", w, bytes, offset);
          if (funct6 === 0x18) return rvInsn(4, "rv-zbb", "rori", w, bytes, offset);
          if (funct6 === 0x12) return rvInsn(4, "rv-zbs", "bexti", w, bytes, offset);
          return rvInsn(4, "rv64-base", "op-imm", w, bytes, offset);
        }
        return rvInsn(4, "rv64-base", "op-imm", w, bytes, offset);

      // OP-IMM-32 (0x1B)
      case 0x1b:
        if (funct3 === 1) {
          if (imm12 === 0x600) return rvInsn(4, "rv-zbb", "clzw", w, bytes, offset);
          if (imm12 === 0x601) return rvInsn(4, "rv-zbb", "ctzw", w, bytes, offset);
          if (imm12 === 0x602) return rvInsn(4, "rv-zbb", "cpopw", w, bytes, offset);
          if (funct6 === 0x02) return rvInsn(4, "rv-zba", "slli.uw", w, bytes, offset);
          return rvInsn(4, "rv64-base", "op-imm-32", w, bytes, offset);
        }
        if (funct3 === 5 && funct7 === 0x30) {
          return rvInsn(4, "rv-zbb", "roriw", w, bytes, offset);
        }
        return rvInsn(4, "rv64-base", "op-imm-32", w, bytes, offset);

      // OP (0x33)
      case 0x33:
        if (funct7 === 0x10) {
          if (funct3 === 2) return rvInsn(4, "rv-zba", "sh1add", w, bytes, offset);
          if (funct3 === 4) return rvInsn(4, "rv-zba", "sh2add", w, bytes, offset);
          if (funct3 === 6) return rvInsn(4, "rv-zba", "sh3add", w, bytes, offset);
        } else if (funct7 === 0x20) {
          if (funct3 === 4) return rvInsn(4, "rv-zbb", "xnor", w, bytes, offset);
          if (funct3 === 6) return rvInsn(4, "rv-zbb", "orn", w, bytes, offset);
          if (funct3 === 7) return rvInsn(4, "rv-zbb", "andn", w, bytes, offset);
        } else if (funct7 === 0x05) {
          if (funct3 === 1) return rvInsn(4, "rv-zbc", "clmul", w, bytes, offset);
          if (funct3 === 2) return rvInsn(4, "rv-zbc", "clmulr", w, bytes, offset);
          if (funct3 === 3) return rvInsn(4, "rv-zbc", "clmulh", w, bytes, offset);
          if (funct3 === 4) return rvInsn(4, "rv-zbb", "min", w, bytes, offset);
          if (funct3 === 5) return rvInsn(4, "rv-zbb", "minu", w, bytes, offset);
          if (funct3 === 6) return rvInsn(4, "rv-zbb", "max", w, bytes, offset);
          if (funct3 === 7) return rvInsn(4, "rv-zbb", "maxu", w, bytes, offset);
        } else if (funct7 === 0x30) {
          if (funct3 === 1) return rvInsn(4, "rv-zbb", "rol", w, bytes, offset);
          if (funct3 === 5) return rvInsn(4, "rv-zbb", "ror", w, bytes, offset);
        } else if (funct7 === 0x24) {
          if (funct3 === 1) return rvInsn(4, "rv-zbs", "bclr", w, bytes, offset);
          if (funct3 === 5) return rvInsn(4, "rv-zbs", "bext", w, bytes, offset);
        } else if (funct7 === 0x34 && funct3 === 1) {
          return rvInsn(4, "rv-zbs", "binv", w, bytes, offset);
        } else if (funct7 === 0x14 && funct3 === 1) {
          return rvInsn(4, "rv-zbs", "bset", w, bytes, offset);
        } else if (funct7 === 0x07) {
          if (funct3 === 5) return rvInsn(4, "rv-zicond", "czero.eqz", w, bytes, offset);
          if (funct3 === 7) return rvInsn(4, "rv-zicond", "czero.nez", w, bytes, offset);
        } else if (funct3 === 0) {
          if (funct7 === 0x1d) return rvInsn(4, "rv-zknd", "aes64ds", w, bytes, offset);
          if (funct7 === 0x1f) return rvInsn(4, "rv-zknd", "aes64dsm", w, bytes, offset);
          if (funct7 === 0x19) return rvInsn(4, "rv-zkne", "aes64es", w, bytes, offset);
          if (funct7 === 0x1b) return rvInsn(4, "rv-zkne", "aes64esm", w, bytes, offset);
          if (funct7 === 0x3f) return rvInsn(4, "rv-zkne", "aes64ks2", w, bytes, offset);
        }
        return rvInsn(4, "rv64-base", "op", w, bytes, offset);

      // OP-32 (0x3B)
      case 0x3b:
        if (funct7 === 0x04 && funct3 === 0) return rvInsn(4, "rv-zba", "add.uw", w, bytes, offset);
        if (funct7 === 0x04 && funct3 === 4 && rs2 === 0) {
          return rvInsn(4, "rv-zbb", "zext.h", w, bytes, offset);
        }
        if (funct7 === 0x10) {
          if (funct3 === 2) return rvInsn(4, "rv-zba", "sh1add.uw", w, bytes, offset);
          if (funct3 === 4) return rvInsn(4, "rv-zba", "sh2add.uw", w, bytes, offset);
          if (funct3 === 6) return rvInsn(4, "rv-zba", "sh3add.uw", w, bytes, offset);
        }
        if (funct7 === 0x30) {
          if (funct3 === 1) return rvInsn(4, "rv-zbb", "rolw", w, bytes, offset);
          if (funct3 === 5) return rvInsn(4, "rv-zbb", "rorw", w, bytes, offset);
        }
        return rvInsn(4, "rv64-base", "op-32", w, bytes, offset);

      // Fused FP multiply-add: MADD (0x43), MSUB (0x47), NMSUB (0x4B), NMADD (0x4F)
      case 0x43:
      case 0x47:
      case 0x4b:
      case 0x4f: {
        const fmt = (w >>> 25) & 0x3;
        if (fmt === 2) {
          const mnem =
            op === 0x43
              ? "fmadd.h"
              : op === 0x47
                ? "fmsub.h"
                : op === 0x4b
                  ? "fnmsub.h"
                  : "fnmadd.h";
          return rvInsn(4, "rv-zfh", mnem, w, bytes, offset);
        }
        return rvInsn(4, "rv64-base", "fmadd", w, bytes, offset);
      }

      // OP-FP (0x53): fmt == 0b10 (H), OR fcvt.{s,d,q}.h (funct5 == 0b01000 && rs2 == 0b00010)
      case 0x53: {
        const fmt = (w >>> 25) & 0x3;
        const funct5 = (w >>> 27) & 0x1f;
        if (fmt === 2) return rvInsn(4, "rv-zfh", "op-fp.h", w, bytes, offset);
        if (funct5 === 0x08 && rs2 === 2) return rvInsn(4, "rv-zfh", "fcvt.h", w, bytes, offset);
        return rvInsn(4, "rv64-base", "op-fp", w, bytes, offset);
      }

      // OP-V (0x57): exclusively RVV 1.0 vector config and arithmetic/mask/permute instructions
      case 0x57:
        return rvInsn(4, "rv-v", funct3 === 7 ? "vsetvl" : "rvv", w, bytes, offset);

      default:
        return rvInsn(4, "rv64-base", "rv64", w, bytes, offset);
    }
  }

  function decodeRiscv64One(bytes, offset) {
    const off = offset || 0;
    const avail = bytes ? bytes.length - off : 0;
    if (avail < 2) {
      return rvTail(Math.max(0, avail), "<tail>", bytes || [], off);
    }

    const b0 = bytes[off];
    // 16-bit compressed instruction (quadrants 00, 01, 10: lowest two bits != 0b11).
    if ((b0 & 0x03) !== 0x03) {
      const hw = (b0 | (bytes[off + 1] << 8)) & 0xffff;
      return classifyRvc16(hw, bytes, off);
    }

    // Standard 32-bit instruction: bits[1:0] == 0b11 and bits[4:2] != 0b111.
    if ((b0 & 0x1f) !== 0x1f) {
      if (avail < 4) {
        return rvTail(avail, "<tail>", bytes, off);
      }
      const op = b0 & 0x7f;
      const w =
        (b0 | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
      if (!RV32_OPCODE_HAS_EXT[op]) {
        return rvInsn(4, "rv64-base", "rv64", w, bytes, off);
      }
      return classifyRv32(op, w, bytes, off);
    }

    // Longer RISC-V encoding formats per Unprivileged ISA Spec Section 1.5:
    //   bits[5:0] == 0b011111 -> 48-bit (6 bytes)
    //   bits[6:0] == 0b0111111 -> 64-bit (8 bytes)
    //   bits[6:0] == 0b1111111 -> >= 80-bit or 0xFFFF data; step 2 bytes to preserve alignment.
    if ((b0 & 0x3f) === 0x1f) {
      if (avail < 6) {
        return rvTail(avail, "<tail>", bytes, off);
      }
      return rvInsn(6, "rv64-base", "rv48", null, bytes, off);
    }
    if ((b0 & 0x7f) === 0x3f) {
      if (avail < 8) {
        return rvTail(avail, "<tail>", bytes, off);
      }
      return rvInsn(8, "rv64-base", "rv64-long", null, bytes, off);
    }
    return rvTail(2, "<invalid>", bytes, off);
  }

  function decodeRiscv64(bytes) {
    if (!bytes || !bytes.length) {
      return {
        error:
          "Enter at least 2 hex bytes (a 16-bit RVC or 32-bit little-endian RV64 instruction, e.g. b3 40 31 20).",
      };
    }

    const instructions = [];
    const features = [];
    let decodedBytes = 0;
    let truncatedTail = 0;
    let validCount = 0;

    for (let off = 0; off < bytes.length; ) {
      const insn = decodeRiscv64One(bytes, off);
      if (insn.invalid && insn.mnemonic === "<tail>") {
        if (instructions.length === 0) {
          return {
            error:
              "Short RISC-V 64 tail (" +
              insn.len +
              (insn.len === 1 ? " byte" : " bytes") +
              "); expected a complete 16-bit (2B), 32-bit (4B), 48-bit (6B), or 64-bit (8B) little-endian instruction.",
            invalid: true,
            length: insn.len,
            feature: RISCV_BASE_FEATURE,
            featureId: "rv64-base",
            mnemonic: "<tail>",
          };
        }
        truncatedTail = bytes.length - off;
        break;
      }
      if (!insn.invalid) {
        validCount += 1;
        if (features.indexOf(insn.feature) === -1) {
          features.push(insn.feature);
        }
      }
      instructions.push(insn);
      decodedBytes += insn.len;
      off += insn.len;
    }

    if (validCount === 0) {
      return {
        error:
          "Invalid or reserved RISC-V encoding (low 7 bits 0x7F in " +
          fmtHexSlice(bytes, 0, Math.min(2, bytes.length)) +
          ").",
        invalid: true,
        length: decodedBytes,
        feature: RISCV_BASE_FEATURE,
        featureId: "rv64-base",
        mnemonic: "<invalid>",
      };
    }

    const minProfile = inferMinProfile(features, "riscv64");
    const nonBase = features.filter(function (f) {
      return f !== RISCV_BASE_FEATURE;
    });
    const displayFeatures = nonBase.length ? nonBase : [RISCV_BASE_FEATURE];
    const primary = displayFeatures[0];

    let encoding;
    let breakdownText;
    if (instructions.length === 1 && truncatedTail === 0) {
      const insn = instructions[0];
      if (insn.len === 2) {
        const quad = (insn.word & 0x3).toString(2).padStart(2, "0");
        encoding = "RV64C 16-bit LE (halfword " + insn.hexWord + ")";
        breakdownText =
          "Bytes (LE): " +
          insn.rawHex +
          " \u00b7 Halfword: " +
          insn.hexWord +
          " \u00b7 quadrant=0b" +
          quad;
      } else if (insn.len === 4) {
        const op = (insn.word & 0x7f).toString(16).toUpperCase().padStart(2, "0");
        const funct3 = (insn.word >>> 12) & 0x7;
        encoding = "RV64 32-bit LE (word " + insn.hexWord + ")";
        breakdownText =
          "Bytes (LE): " +
          insn.rawHex +
          " \u00b7 Word: " +
          insn.hexWord +
          " \u00b7 opcode=0x" +
          op +
          " \u00b7 funct3=" +
          funct3;
      } else {
        encoding = "RV64 " + insn.len * 8 + "-bit LE (" + insn.mnemonic + ")";
        breakdownText = "Bytes (LE): " + insn.rawHex + " \u00b7 " + insn.mnemonic;
      }
    } else {
      encoding =
        "RV64 variable-length 16/32-bit LE (" +
        instructions.length +
        (instructions.length === 1 ? " instruction" : " instructions") +
        (truncatedTail ? ", +" + truncatedTail + "B tail skipped" : "") +
        ")";
      breakdownText = instructions
        .map(function (insn) {
          const head = insn.hexWord || insn.rawHex;
          return (
            head +
            " [" +
            insn.len * 8 +
            "b] (" +
            insn.mnemonic +
            " -> " +
            insn.featureId +
            ")"
          );
        })
        .join(" \u00b7 ");
      if (truncatedTail) {
        breakdownText +=
          " \u00b7 <tail: " + fmtHexSlice(bytes, bytes.length - truncatedTail, bytes.length) + ">";
      }
    }

    return {
      arch: "riscv64",
      encoding: encoding,
      length: decodedBytes,
      truncatedTail: truncatedTail,
      feature: primary,
      featureId: featureToId(primary),
      features: displayFeatures,
      allFeatures: features,
      minProfile: minProfile,
      mnemonic:
        instructions.length === 1
          ? instructions[0].mnemonic
          : instructions
              .map(function (i) {
                return i.mnemonic;
              })
              .join(", "),
      instructions: instructions,
      breakdownText: breakdownText,
    };
  }

  function decodeForArch(arch, bytes) {
    if (arch === "aarch64") return decodeAarch64(bytes);
    if (arch === "riscv64") return decodeRiscv64(bytes);
    return decodeX86(bytes);
  }

  function buildDecoderCliCommand(arch, target) {
    const profile = resolveProfile(target, arch);
    const binPath =
      profile.arch === "riscv64"
        ? "./app-riscv64"
        : profile.arch === "aarch64"
          ? "./app-arm64"
          : "./target/release/app";
    return "isa-audit check --target " + profile.id + " " + binPath;
  }

  function parseHexInput(raw) {
    const cleaned = String(raw || "")
      .trim()
      .replace(/0x/gi, "")
      .replace(/[,;]/g, " ");
    if (!cleaned) return { bytes: [] };
    const tokens = cleaned.split(/\s+/);
    const bytes = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!/^[0-9a-fA-F]+$/.test(tok)) {
        return { error: "Invalid hex token '" + tok + "'. Use hexadecimal byte pairs like c4 e2 75 a8 c2." };
      }
      if (tok.length % 2 !== 0) {
        return { error: "Odd-length hex token '" + tok + "'. Pad single digits (for example 0f)." };
      }
      for (let j = 0; j < tok.length; j += 2) {
        bytes.push(parseInt(tok.slice(j, j + 2), 16));
      }
    }
    return { bytes: bytes };
  }

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", function () {
      const archGroup = document.getElementById("decoder-arch-group");
      const input = document.getElementById("hex-input");
      const inputLabel = document.getElementById("hex-input-label");
      const policySelect = document.getElementById("policy-select");
      const presetsEl = document.getElementById("decoder-presets");
      const statusEl = document.getElementById("decoder-status");
      const resultEl = document.getElementById("decoder-result");
      const outFeature = document.getElementById("dec-feature");
      const outMinProfile = document.getElementById("dec-min-profile");
      const outEncoding = document.getElementById("dec-encoding");
      const outBreakdown = document.getElementById("dec-breakdown");
      const outLength = document.getElementById("dec-length");
      const outPolicy = document.getElementById("dec-policy");
      const outCliCmd = document.getElementById("dec-cli-cmd");

      if (!input || !presetsEl || !statusEl || !resultEl) return;

      let activeArch = "x86-64";
      const lastHexByArch = {
        "x86-64": PRESETS[0].hex,
        aarch64: AARCH64_PRESETS[1].hex,
        riscv64: RISCV64_PRESETS[0].hex,
      };
      const lastProfileByArch = {
        "x86-64": policySelect ? policySelect.value : "avx-no-fma",
        aarch64: "armv8.2-a",
        riscv64: "rva22u64",
      };

      function currentTarget() {
        return policySelect ? policySelect.value : lastProfileByArch[activeArch];
      }

      function populateProfiles(arch) {
        if (!policySelect) return;
        const ids = ARCH_PROFILES[arch] || ARCH_PROFILES["x86-64"];
        const chosen = lastProfileByArch[arch] || ids[0];
        policySelect.textContent = "";
        ids.forEach(function (id) {
          const prof = TARGET_PROFILES[id];
          const opt = document.createElement("option");
          opt.value = prof.id;
          opt.textContent = prof.label;
          if (prof.id === chosen) opt.selected = true;
          policySelect.appendChild(opt);
        });
        policySelect.value = chosen;
      }

      function renderPresets(arch) {
        const list =
          arch === "aarch64"
            ? AARCH64_PRESETS
            : arch === "riscv64"
              ? RISCV64_PRESETS
              : PRESETS;
        presetsEl.textContent = "";
        list.forEach(function (preset) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "preset-btn";
          btn.textContent = preset.label;
          btn.title = preset.note;
          btn.setAttribute("aria-pressed", input.value.trim().toLowerCase() === preset.hex ? "true" : "false");
          btn.addEventListener("click", function () {
            input.value = preset.hex;
            lastHexByArch[activeArch] = preset.hex;
            presetsEl.querySelectorAll(".preset-btn").forEach(function (b) {
              b.setAttribute("aria-pressed", b === btn ? "true" : "false");
            });
            runDecode(preset.hex);
          });
          presetsEl.appendChild(btn);
        });
      }

      function runDecode(hexStr) {
        const parsed = parseHexInput(hexStr);
        if (parsed.error) {
          resultEl.hidden = true;
          statusEl.hidden = false;
          statusEl.className = "decoder-status is-error";
          statusEl.textContent = parsed.error;
          return;
        }
        const res = decodeForArch(activeArch, parsed.bytes);
        if (res.error) {
          resultEl.hidden = true;
          statusEl.hidden = false;
          statusEl.className = "decoder-status is-error";
          statusEl.textContent = res.error;
          return;
        }
        const target = currentTarget();
        const verdict = evaluatePolicy(
          res.features && res.features.length > 1 ? res.features : res.feature,
          target
        );
        statusEl.hidden = true;
        resultEl.hidden = false;
        outFeature.textContent =
          res.features && res.features.length > 1
            ? res.features.join(", ") + " (" + res.mnemonic + ")"
            : res.feature + " (" + res.mnemonic + ")";
        if (outMinProfile) {
          outMinProfile.textContent = res.minProfile;
        }
        outEncoding.textContent = res.encoding;
        if (outBreakdown) {
          outBreakdown.textContent = res.breakdownText;
        }
        outLength.textContent =
          res.truncatedTail
            ? res.length + " bytes decoded (+" + res.truncatedTail + "B short tail)"
            : res.length + (res.length === 1 ? " byte" : " bytes");
        outPolicy.textContent =
          res.mnemonic === "tzcnt / rep bsf"
            ? "Allowed under " +
              verdict.target +
              " (executes safely as rep bsf on pre-BMI1 CPUs without SIGILL)."
            : verdict.reason;
        outPolicy.className = verdict.allowed ? "policy-ok" : "policy-block";
        if (outCliCmd) {
          outCliCmd.textContent = buildDecoderCliCommand(activeArch, verdict.target);
        }
      }

      function switchArch(arch) {
        activeArch = arch === "aarch64" ? "aarch64" : arch === "riscv64" ? "riscv64" : "x86-64";
        if (archGroup) {
          archGroup.querySelectorAll("[data-dec-arch]").forEach(function (btn) {
            btn.setAttribute(
              "aria-pressed",
              btn.getAttribute("data-dec-arch") === activeArch ? "true" : "false"
            );
          });
        }
        if (inputLabel) {
          inputLabel.textContent =
            activeArch === "aarch64"
              ? "Hex instruction bytes (AArch64, 32-bit LE)"
              : activeArch === "riscv64"
                ? "Hex instruction bytes (RISC-V 64, 16/32-bit LE)"
                : "Hex instruction bytes (x86-64)";
        }
        populateProfiles(activeArch);
        input.value = lastHexByArch[activeArch];
        renderPresets(activeArch);
        runDecode(input.value);
      }

      if (archGroup) {
        archGroup.querySelectorAll("[data-dec-arch]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            switchArch(btn.getAttribute("data-dec-arch"));
          });
        });
      }

      input.addEventListener("input", function () {
        lastHexByArch[activeArch] = input.value;
        presetsEl.querySelectorAll(".preset-btn").forEach(function (b) {
          b.setAttribute("aria-pressed", "false");
        });
        runDecode(input.value);
      });

      if (policySelect) {
        policySelect.addEventListener("change", function () {
          lastProfileByArch[activeArch] = policySelect.value;
          runDecode(input.value);
        });
      }

      switchArch("x86-64");
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      PRESETS: PRESETS,
      AARCH64_PRESETS: AARCH64_PRESETS,
      RISCV64_PRESETS: RISCV64_PRESETS,
      X86_FEATURES: X86_FEATURES,
      AARCH64_FEATURES: AARCH64_FEATURES,
      RISCV64_FEATURES: RISCV64_FEATURES,
      RV32_OPCODE_HAS_EXT: RV32_OPCODE_HAS_EXT,
      ARCH_PROFILES: ARCH_PROFILES,
      TARGET_PROFILES: TARGET_PROFILES,
      PROFILE_ALIASES: PROFILE_ALIASES,
      decodeX86: decodeX86,
      decodeAarch64One: decodeAarch64One,
      decodeAarch64: decodeAarch64,
      decodeRiscv64One: decodeRiscv64One,
      decodeRiscv64: decodeRiscv64,
      decodeForArch: decodeForArch,
      buildDecoderCliCommand: buildDecoderCliCommand,
      parseHexInput: parseHexInput,
      resolveProfile: resolveProfile,
      inferMinProfile: inferMinProfile,
      evaluatePolicy: evaluatePolicy,
    };
  }
})();

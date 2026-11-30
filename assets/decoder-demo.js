/**
 * Lightweight browser x86-64 instruction decoder mirroring isa-audit's Rust
 * src/decoder.rs and src/isa.rs logic for live homepage inspection.
 * Parses legacy prefixes, REX, VEX2 (0xC5), VEX3 (0xC4), EVEX (0x62), ModRM/SIB,
 * and evaluates all five isa-audit target policies in real time.
 */
(function () {
  "use strict";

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
      note: "Hardware RNG read (0F C7 /6, standalone extension outside v1..v4)",
    },
    {
      label: "rdseed",
      hex: "0f c7 f8",
      note: "Hardware seed read (0F C7 /7, standalone extension outside v1..v4)",
    },
  ];

  const BASELINE_FEATURE = "Baseline (x86-64-v1)";

  const V1_ALLOWED = [BASELINE_FEATURE];
  const V2_ALLOWED = V1_ALLOWED.concat(["SSE3", "SSSE3", "SSE4.1", "SSE4.2", "POPCNT"]);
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
  const V4_ALLOWED = V3_ALLOWED.concat(["AVX-512F", "AVX-512VL", "AVX-512BW", "AVX-512DQ"]);

  const TARGET_PROFILES = {
    "x86-64-v1": {
      id: "x86-64-v1",
      description: "Baseline x86-64 (SSE/SSE2)",
      allowed: V1_ALLOWED,
    },
    "x86-64-v2": {
      id: "x86-64-v2",
      description: "v1 + SSE3, SSSE3, SSE4.1, SSE4.2, POPCNT",
      allowed: V2_ALLOWED,
    },
    "avx-no-fma": {
      id: "avx-no-fma",
      description: "v2 + AVX, AES-NI, PCLMULQDQ (forbids FMA3/AVX2/AVX-512)",
      allowed: AVX_NO_FMA_ALLOWED,
    },
    "x86-64-v3": {
      id: "x86-64-v3",
      description: "v2 + AVX, AVX2, FMA3, BMI1, BMI2, F16C, LZCNT, MOVBE, AES-NI",
      allowed: V3_ALLOWED,
    },
    "x86-64-v4": {
      id: "x86-64-v4",
      description: "v3 + AVX-512F/VL/BW/DQ",
      allowed: V4_ALLOWED,
    },
  };

  const FEATURE_ALIASES = {
    baseline: BASELINE_FEATURE,
    "baseline (x86-64-v1)": BASELINE_FEATURE,
    sse2: BASELINE_FEATURE,
    sse3: "SSE3",
    ssse3: "SSSE3",
    "sse4.1": "SSE4.1",
    "sse4.2": "SSE4.2",
    popcnt: "POPCNT",
    pclmulqdq: "PCLMULQDQ",
    aes: "AES-NI",
    "aes-ni": "AES-NI",
    avx: "AVX",
    avx2: "AVX2",
    fma3: "FMA3",
    bmi1: "BMI1",
    bmi2: "BMI2",
    f16c: "F16C",
    lzcnt: "LZCNT",
    movbe: "MOVBE",
    rdrand: "RDRAND",
    rdseed: "RDSEED",
    rdpid: "RDPID",
    sha: "SHA",
    adx: "ADX",
    vaes: "VAES",
    vpclmulqdq: "VPCLMULQDQ",
    "avx-512f": "AVX-512F",
    "avx-512vl": "AVX-512VL",
    "avx-512bw": "AVX-512BW",
    "avx-512dq": "AVX-512DQ",
  };

  const STANDALONE_EXTENSIONS = ["RDRAND", "RDSEED", "RDPID", "SHA", "ADX", "VAES", "VPCLMULQDQ"];

  function normalizeFeature(feature) {
    const key = String(feature || "").trim().toLowerCase();
    return FEATURE_ALIASES[key] || String(feature || BASELINE_FEATURE);
  }

  function evaluatePolicy(feature, target) {
    const profileId = Object.prototype.hasOwnProperty.call(TARGET_PROFILES, target)
      ? target
      : "avx-no-fma";
    const profile = TARGET_PROFILES[profileId];
    const normalized = normalizeFeature(feature);
    const allowed = profile.allowed.indexOf(normalized) !== -1;

    let reason;
    if (normalized === BASELINE_FEATURE) {
      reason = "Allowed under " + profileId + " (baseline x86-64; safe on all targets).";
    } else if (allowed) {
      reason = "Allowed under " + profileId + " (" + normalized + " is included in this profile).";
    } else if (STANDALONE_EXTENSIONS.indexOf(normalized) !== -1) {
      reason =
        "Blocked under " +
        profileId +
        " (" +
        normalized +
        " is a standalone extension outside x86-64-v1..v4 profiles; requires runtime CPUID dispatch).";
    } else {
      reason =
        "Blocked under " +
        profileId +
        " (requires " +
        normalized +
        "; would raise SIGILL on hosts matching only " +
        profileId +
        ").";
    }

    return {
      target: profileId,
      feature: normalized,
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
    return {
      encoding: fields.encoding,
      length: totalEnd,
      feature: fields.feature,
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

      let feature = "AVX";
      let mnemonic = "avx-op";

      if (
        map === 2 &&
        pp === 1 &&
        ((opcode >= 0x96 && opcode <= 0x9f) ||
          (opcode >= 0xa6 && opcode <= 0xaf) ||
          (opcode >= 0xb6 && opcode <= 0xbf))
      ) {
        feature = "FMA3";
        mnemonic = "vfmadd / vfmsub";
      } else if (map === 2 && pp === 0 && (opcode === 0xf2 || opcode === 0xf3 || opcode === 0xf7)) {
        feature = "BMI1";
        mnemonic =
          opcode === 0xf2
            ? "andn"
            : opcode === 0xf7
              ? "bextr"
              : reg === 1
                ? "blsr"
                : reg === 2
                  ? "blsmsk"
                  : "blsi";
      } else if (
        (map === 2 && (opcode === 0xf5 || opcode === 0xf6 || (opcode === 0xf7 && pp !== 0))) ||
        (map === 3 && pp === 3 && opcode === 0xf0)
      ) {
        feature = "BMI2";
        mnemonic = opcode === 0xf0 ? "rorx" : opcode === 0xf6 ? "mulx" : "bmi2-bitop";
      } else if (
        map === 1 &&
        l256 &&
        pp === 1 &&
        ((opcode >= 0x60 && opcode <= 0x6e) ||
          (opcode >= 0x70 && opcode <= 0x76) ||
          (opcode >= 0xd1 &&
            opcode <= 0xfe &&
            opcode !== 0xd6 &&
            opcode !== 0xe6 &&
            opcode !== 0xe7 &&
            opcode !== 0xf7))
      ) {
        feature = "AVX2";
        mnemonic = "256-bit integer SIMD";
      } else if (
        map === 2 &&
        pp === 1 &&
        ([
          0x16, 0x36, 0x45, 0x46, 0x47, 0x58, 0x59, 0x5a, 0x78, 0x79, 0x8c, 0x8e, 0x90, 0x91, 0x92,
          0x93,
        ].indexOf(opcode) !== -1 ||
          (l256 && opcode <= 0x41))
      ) {
        feature = "AVX2";
        mnemonic = "avx2-0f38";
      } else if (map === 3 && pp === 1 && [0x00, 0x01, 0x02, 0x38, 0x39, 0x46].indexOf(opcode) !== -1) {
        feature = "AVX2";
        mnemonic = "avx2-permute";
      } else if (map === 2 && pp === 1 && opcode >= 0xdc && opcode <= 0xdf) {
        feature = l256 ? "VAES" : "AES-NI";
        mnemonic = l256 ? "vaes" : "vaes-128";
      } else if (map === 1 && opcode === 0x58) {
        mnemonic = "vaddps / vaddpd";
      } else if (map === 1 && (opcode === 0x28 || opcode === 0x29)) {
        mnemonic = "vmovaps / vmovapd";
      }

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
          feature: feature,
          mnemonic: mnemonic,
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
      const feature = ll === 0 || ll === 1 ? "AVX-512VL" : "AVX-512F";
      const width = ll === 0 ? "128-bit" : ll === 1 ? "256-bit" : "512-bit";
      return makeResult(
        {
          encoding: "4-byte EVEX (opcode 0x" + opcode.toString(16).padStart(2, "0") + ", " + width + ")",
          feature: feature,
          mnemonic: "evex vector op",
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
        let feature = "SSE4.1";
        let mnemonic = "simd-3byte";

        if (op2 === 0x38 && op3 >= 0xdb && op3 <= 0xdf && has66) {
          const aesNames = {
            0xdb: "aesimc",
            0xdc: "aesenc",
            0xdd: "aesenclast",
            0xde: "aesdec",
            0xdf: "aesdeclast",
          };
          feature = "AES-NI";
          mnemonic = aesNames[op3];
        } else if (op2 === 0x3a && op3 === 0xdf && has66) {
          feature = "AES-NI";
          mnemonic = "aeskeygenassist";
        } else if (op2 === 0x3a && op3 === 0x44 && has66) {
          feature = "PCLMULQDQ";
          mnemonic = "pclmulqdq";
        } else if (op2 === 0x38 && (op3 <= 0x0b || (op3 >= 0x1c && op3 <= 0x1e))) {
          feature = "SSSE3";
          mnemonic = "ssse3";
        } else if (op2 === 0x3a && op3 === 0x0f) {
          feature = "SSSE3";
          mnemonic = "palignr";
        } else if (op2 === 0x38 && (op3 === 0xf0 || op3 === 0xf1) && lastRep === 0xf2) {
          feature = "SSE4.2";
          mnemonic = "crc32";
        } else if (op2 === 0x38 && (op3 === 0xf0 || op3 === 0xf1) && !hasF2 && !hasF3 && modBits !== 3) {
          feature = "MOVBE";
          mnemonic = "movbe";
        } else if (op2 === 0x3a && op3 >= 0x60 && op3 <= 0x63 && has66) {
          feature = "SSE4.2";
          mnemonic = "pcmpstr";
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
      const input = document.getElementById("hex-input");
      const policySelect = document.getElementById("policy-select");
      const presetsEl = document.getElementById("decoder-presets");
      const statusEl = document.getElementById("decoder-status");
      const resultEl = document.getElementById("decoder-result");
      const outFeature = document.getElementById("dec-feature");
      const outEncoding = document.getElementById("dec-encoding");
      const outBreakdown = document.getElementById("dec-breakdown");
      const outLength = document.getElementById("dec-length");
      const outPolicy = document.getElementById("dec-policy");

      if (!input || !presetsEl || !statusEl || !resultEl) return;

      function currentTarget() {
        return policySelect ? policySelect.value : "avx-no-fma";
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
        const res = decodeX86(parsed.bytes);
        if (res.error) {
          resultEl.hidden = true;
          statusEl.hidden = false;
          statusEl.className = "decoder-status is-error";
          statusEl.textContent = res.error;
          return;
        }
        const verdict = evaluatePolicy(res.feature, currentTarget());
        statusEl.hidden = true;
        resultEl.hidden = false;
        outFeature.textContent = res.feature + " (" + res.mnemonic + ")";
        outEncoding.textContent = res.encoding;
        if (outBreakdown) {
          outBreakdown.textContent = res.breakdownText;
        }
        outLength.textContent = res.length + " bytes";
        outPolicy.textContent =
          res.mnemonic === "tzcnt / rep bsf"
            ? "Allowed under " +
              verdict.target +
              " (executes safely as rep bsf on pre-BMI1 CPUs without SIGILL)."
            : verdict.reason;
        outPolicy.className = verdict.allowed ? "policy-ok" : "policy-block";
      }

      PRESETS.forEach(function (preset, idx) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "preset-btn";
        btn.textContent = preset.label;
        btn.title = preset.note;
        btn.setAttribute("aria-pressed", idx === 0 ? "true" : "false");
        btn.addEventListener("click", function () {
          presetsEl.querySelectorAll(".preset-btn").forEach(function (b) {
            b.setAttribute("aria-pressed", b === btn ? "true" : "false");
          });
          input.value = preset.hex;
          runDecode(preset.hex);
        });
        presetsEl.appendChild(btn);
      });

      input.addEventListener("input", function () {
        presetsEl.querySelectorAll(".preset-btn").forEach(function (b) {
          b.setAttribute("aria-pressed", "false");
        });
        runDecode(input.value);
      });

      if (policySelect) {
        policySelect.addEventListener("change", function () {
          runDecode(input.value);
        });
      }

      input.value = PRESETS[0].hex;
      runDecode(PRESETS[0].hex);
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      PRESETS: PRESETS,
      TARGET_PROFILES: TARGET_PROFILES,
      decodeX86: decodeX86,
      parseHexInput: parseHexInput,
      evaluatePolicy: evaluatePolicy,
    };
  }
})();

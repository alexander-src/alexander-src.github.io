/**
 * Client-side bincompat ELF64 policy gate, dependency tree, and DSO exports simulator.
 * Mirrors bincompat's Rust src/elf.rs, src/version.rs, src/distro.rs, src/policy.rs,
 * src/tree.rs, src/exports.rs, src/diff.rs, and src/report.rs:
 * - Policy Gate: BC001..BC016 rules, PT_GNU_PROPERTY CET/BTI/PAC/x86-64 ISA notes,
 *   symbol suppressions, 14 glibc baselines + alpine/musl, Text/JSON/SARIF 2.1.0.
 * - Dependency Tree (bincompat tree): DT_NEEDED, DT_RPATH vs DT_RUNPATH precedence,
 *   $ORIGIN/$LIB expansion, --search-path, --sysroot, cycles, missing libs, and
 *   transitive max GLIBC/GLIBCXX floor aggregation.
 * - DSO Exports & ABI Diff (bincompat exports / diff --check-exports): DT_VERDEF
 *   version definitions, @@VER / @VER symbols, BC201..BC203 checks in Text and JSON.
 */
(function () {
  "use strict";

  const TOOL_VERSION = "0.10.0";
  const TOOL_INFO_URI = "https://github.com/alexander-src/bincompat";
  const SARIF_SCHEMA_URI = "https://json.schemastore.org/sarif-2.1.0.json";
  const U32_MAX = 4294967295;
  const SAMPLE_SYMBOL_LIMIT = 6;

  const DISTRO_BASELINES = [
    {
      id: "centos-7",
      displayName: "CentOS / RHEL 7 (manylinux2014)",
      glibc: "2.17",
      glibcxx: "3.4.19",
      supportsDtRelr: false,
    },
    {
      id: "amazon-linux-2",
      displayName: "Amazon Linux 2",
      glibc: "2.26",
      glibcxx: "3.4.24",
      supportsDtRelr: false,
    },
    {
      id: "rhel-8",
      displayName: "RHEL / Rocky 8 (manylinux_2_28)",
      glibc: "2.28",
      glibcxx: "3.4.25",
      supportsDtRelr: false,
    },
    {
      id: "ubuntu-20.04",
      displayName: "Ubuntu 20.04 LTS",
      glibc: "2.31",
      glibcxx: "3.4.28",
      supportsDtRelr: false,
    },
    {
      id: "debian-11",
      displayName: "Debian 11",
      glibc: "2.31",
      glibcxx: "3.4.28",
      supportsDtRelr: false,
    },
    {
      id: "rhel-9",
      displayName: "RHEL / Rocky 9 (manylinux_2_34)",
      glibc: "2.34",
      glibcxx: "3.4.29",
      supportsDtRelr: false,
    },
    {
      id: "amazon-linux-2023",
      displayName: "Amazon Linux 2023",
      glibc: "2.34",
      glibcxx: "3.4.29",
      supportsDtRelr: false,
    },
    {
      id: "ubuntu-22.04",
      displayName: "Ubuntu 22.04 LTS (manylinux_2_35)",
      glibc: "2.35",
      glibcxx: "3.4.30",
      supportsDtRelr: false,
    },
    {
      id: "debian-12",
      displayName: "Debian 12 (manylinux_2_36)",
      glibc: "2.36",
      glibcxx: "3.4.30",
      supportsDtRelr: true,
    },
    {
      id: "ubuntu-24.04",
      displayName: "Ubuntu 24.04 LTS",
      glibc: "2.39",
      glibcxx: "3.4.32",
      supportsDtRelr: true,
    },
    {
      id: "rhel-10",
      displayName: "RHEL / Rocky 10 (manylinux_2_39)",
      glibc: "2.39",
      glibcxx: "3.4.33",
      supportsDtRelr: true,
    },
    {
      id: "debian-13",
      displayName: "Debian 13",
      glibc: "2.41",
      glibcxx: "3.4.33",
      supportsDtRelr: true,
    },
    {
      id: "fedora-42",
      displayName: "Fedora 42",
      glibc: "2.41",
      glibcxx: "3.4.34",
      supportsDtRelr: true,
    },
    {
      id: "ubuntu-26.04",
      displayName: "Ubuntu 26.04 LTS",
      glibc: "2.43",
      glibcxx: "3.4.34",
      supportsDtRelr: true,
    },
  ];

  const DISTRO_ALIASES = {
    "centos-7": "centos-7",
    centos7: "centos-7",
    "rhel-7": "centos-7",
    rhel7: "centos-7",
    el7: "centos-7",
    manylinux2014: "centos-7",
    "manylinux-2-17": "centos-7",
    "amazon-linux-2": "amazon-linux-2",
    al2: "amazon-linux-2",
    amzn2: "amazon-linux-2",
    "rhel-8": "rhel-8",
    rhel8: "rhel-8",
    "rocky-8": "rhel-8",
    rocky8: "rhel-8",
    "alma-8": "rhel-8",
    el8: "rhel-8",
    "manylinux-2-28": "rhel-8",
    "rhel-9": "rhel-9",
    rhel9: "rhel-9",
    "rocky-9": "rhel-9",
    rocky9: "rhel-9",
    "alma-9": "rhel-9",
    el9: "rhel-9",
    "manylinux-2-34": "rhel-9",
    "amazon-linux-2023": "amazon-linux-2023",
    al2023: "amazon-linux-2023",
    amzn2023: "amazon-linux-2023",
    "rhel-10": "rhel-10",
    rhel10: "rhel-10",
    "rocky-10": "rhel-10",
    rocky10: "rhel-10",
    "alma-10": "rhel-10",
    el10: "rhel-10",
    "manylinux-2-39": "rhel-10",
    "ubuntu-20.04": "ubuntu-20.04",
    "ubuntu20.04": "ubuntu-20.04",
    focal: "ubuntu-20.04",
    "ubuntu-22.04": "ubuntu-22.04",
    "ubuntu22.04": "ubuntu-22.04",
    jammy: "ubuntu-22.04",
    "manylinux-2-35": "ubuntu-22.04",
    "ubuntu-24.04": "ubuntu-24.04",
    "ubuntu24.04": "ubuntu-24.04",
    noble: "ubuntu-24.04",
    "ubuntu-26.04": "ubuntu-26.04",
    "ubuntu26.04": "ubuntu-26.04",
    resolute: "ubuntu-26.04",
    "debian-11": "debian-11",
    debian11: "debian-11",
    bullseye: "debian-11",
    "debian-12": "debian-12",
    debian12: "debian-12",
    bookworm: "debian-12",
    "manylinux-2-36": "debian-12",
    "debian-13": "debian-13",
    debian13: "debian-13",
    trixie: "debian-13",
    "fedora-42": "fedora-42",
    fedora42: "fedora-42",
    f42: "fedora-42",
  };

  const CHECK_SARIF_RULES = [
    {
      id: "BC001",
      name: "SymbolVersionExceeded",
      shortDescription: "Binary imports a versioned symbol newer than the configured floor.",
    },
    {
      id: "BC002",
      name: "ForbiddenAbiTag",
      shortDescription: "Binary requires a forbidden linker ABI tag in .gnu.version_r.",
    },
    {
      id: "BC003",
      name: "ForbiddenRpath",
      shortDescription: "Binary contains a forbidden DT_RPATH or DT_RUNPATH entry.",
    },
    {
      id: "BC004",
      name: "MissingPie",
      shortDescription: "Binary is not compiled as a position-independent executable or DSO.",
    },
    {
      id: "BC005",
      name: "InsufficientRelro",
      shortDescription: "Binary does not meet the required RELRO protection level.",
    },
    {
      id: "BC006",
      name: "MissingNx",
      shortDescription: "Binary lacks a non-executable PT_GNU_STACK segment.",
    },
    {
      id: "BC007",
      name: "MissingStackCanary",
      shortDescription: "Binary has no stack canary symbol reference.",
    },
    {
      id: "BC008",
      name: "IncompatibleLibc",
      shortDescription: "Binary dynamically links against a C library incompatible with the target distribution.",
    },
    {
      id: "BC009",
      name: "ForbiddenNeededLibrary",
      shortDescription: "Binary declares a forbidden DT_NEEDED shared library dependency.",
    },
    {
      id: "BC010",
      name: "DisallowedNeededLibrary",
      shortDescription: "Binary declares a DT_NEEDED shared library outside the configured allowlist.",
    },
    {
      id: "BC011",
      name: "MissingFortify",
      shortDescription: "Dynamic glibc binary imports no _FORTIFY_SOURCE __*_chk symbols.",
    },
    {
      id: "BC012",
      name: "ForbiddenTextrel",
      shortDescription: "Binary contains text relocations (DT_TEXTREL or DF_TEXTREL), requiring writable executable code at load time.",
    },
    {
      id: "BC013",
      name: "MissingCet",
      shortDescription: "x86-64 binary lacks Intel CET (IBT and SHSTK) GNU property flags.",
    },
    {
      id: "BC014",
      name: "MissingBti",
      shortDescription: "AArch64 binary lacks ARM64 BTI GNU property flag.",
    },
    {
      id: "BC015",
      name: "MissingPac",
      shortDescription: "AArch64 binary lacks ARM64 PAC GNU property flag.",
    },
    {
      id: "BC016",
      name: "X86IsaNoteExceeded",
      shortDescription: "Binary GNU_PROPERTY_X86_ISA_1_NEEDED level exceeds the configured x86-64 ISA ceiling.",
    },
  ];

  const PRESETS = [
    {
      id: "ubuntu24-cpp",
      label: "Ubuntu 24.04 C++ Release",
      note: "glibc 2.38, GLIBCXX 3.4.32, DT_RELR, libssl.so.3, CET IBT+SHSTK, x86-64-v3",
      path: "build/release/engine",
      elfType: "ET_DYN",
      machine: "x86-64",
      isDynamic: true,
      interpreter: "/lib64/ld-linux-x86-64.so.2",
      needed: ["libc.so.6", "libstdc++.so.6", "libssl.so.3", "libm.so.6"],
      requirements: [
        {
          library: "libc.so.6",
          rawTag: "GLIBC_2.38",
          symbols: ["__isoc23_strtol", "__isoc23_sscanf"],
        },
        {
          library: "libc.so.6",
          rawTag: "GLIBC_ABI_DT_RELR",
          symbols: [],
        },
        {
          library: "libstdc++.so.6",
          rawTag: "GLIBCXX_3.4.32",
          symbols: ["_ZSt21__glibcxx_assert_failPKciS0_S0_"],
        },
      ],
      hasDtRelr: true,
      hasTextrel: false,
      rpath: null,
      runpath: null,
      hardening: {
        pie: "pie",
        relro: "full",
        nx: "enabled",
        stackCanary: true,
        fortifySymbols: ["__memcpy_chk", "__snprintf_chk"],
      },
      gnuProperties: {
        cetIbt: true,
        cetShstk: true,
        aarch64Bti: false,
        aarch64Pac: false,
        x86IsaNeeded: 0x7,
      },
    },
    {
      id: "static-rust-musl",
      label: "Static-PIE Rust (musl)",
      note: "Static PIE binary (x86-64-v1) compatible with all glibc and Alpine targets",
      path: "target/x86_64-unknown-linux-musl/release/tool",
      elfType: "ET_DYN",
      machine: "x86-64",
      isDynamic: false,
      interpreter: null,
      needed: [],
      requirements: [],
      hasDtRelr: false,
      hasTextrel: false,
      rpath: null,
      runpath: null,
      hardening: {
        pie: "static-pie",
        relro: "full",
        nx: "enabled",
        stackCanary: true,
        fortifySymbols: [],
      },
      gnuProperties: {
        cetIbt: false,
        cetShstk: false,
        aarch64Bti: false,
        aarch64Pac: false,
        x86IsaNeeded: 0x1,
      },
    },
    {
      id: "legacy-unhardened",
      label: "Legacy Build (RPATH + Exec Stack + TEXTREL)",
      note: "Non-PIE, partial RELRO, RWE stack, RPATH=., no canary, no fortify, DT_TEXTREL, no CET",
      path: "dist/legacy_worker",
      elfType: "ET_EXEC",
      machine: "x86-64",
      isDynamic: true,
      interpreter: "/lib64/ld-linux-x86-64.so.2",
      needed: ["libc.so.6", "libssl.so.1.1"],
      requirements: [
        {
          library: "libc.so.6",
          rawTag: "GLIBC_2.28",
          symbols: ["fcntl64"],
        },
      ],
      hasDtRelr: false,
      hasTextrel: true,
      rpath: ".:/opt/vendor/lib",
      runpath: null,
      hardening: {
        pie: "no-pie",
        relro: "partial",
        nx: "disabled",
        stackCanary: false,
        fortifySymbols: [],
      },
      gnuProperties: {
        cetIbt: false,
        cetShstk: false,
        aarch64Bti: false,
        aarch64Pac: false,
        x86IsaNeeded: null,
      },
    },
    {
      id: "manylinux-wheel",
      label: "manylinux_2_28 Wheel Extension",
      note: "Portable Python C extension targeting glibc 2.28 (RHEL 8+), CET IBT+SHSTK, x86-64-v2",
      path: "pkg/_native.cpython-312-x86_64-linux-gnu.so",
      elfType: "ET_DYN",
      machine: "x86-64",
      isDynamic: true,
      interpreter: null,
      needed: ["libc.so.6", "libm.so.6"],
      requirements: [
        {
          library: "libc.so.6",
          rawTag: "GLIBC_2.28",
          symbols: ["fcntl64", "statx"],
        },
      ],
      hasDtRelr: false,
      hasTextrel: false,
      rpath: null,
      runpath: null,
      hardening: {
        pie: "dso",
        relro: "full",
        nx: "enabled",
        stackCanary: true,
        fortifySymbols: ["__fprintf_chk", "__memmove_chk"],
      },
      gnuProperties: {
        cetIbt: true,
        cetShstk: true,
        aarch64Bti: false,
        aarch64Pac: false,
        x86IsaNeeded: 0x3,
      },
    },
    {
      id: "alpine-dynamic-musl",
      label: "Alpine Dynamic musl Binary",
      note: "Links ld-musl-x86_64.so.1; passes Alpine, fails glibc targets (BC008)",
      path: "usr/local/bin/edge-proxy",
      elfType: "ET_DYN",
      machine: "x86-64",
      isDynamic: true,
      interpreter: "/lib/ld-musl-x86_64.so.1",
      needed: ["libc.musl-x86_64.so.1", "libcrypto.so.3"],
      requirements: [],
      hasDtRelr: false,
      hasTextrel: false,
      rpath: null,
      runpath: null,
      hardening: {
        pie: "pie",
        relro: "full",
        nx: "enabled",
        stackCanary: true,
        fortifySymbols: [],
      },
      gnuProperties: {
        cetIbt: false,
        cetShstk: false,
        aarch64Bti: false,
        aarch64Pac: false,
        x86IsaNeeded: null,
      },
    },
    {
      id: "x86-v3-no-cet",
      label: "x86-64-v3 AVX2 Build (IBT only)",
      note: "x86-64-v3 GNU property note with IBT only (missing SHSTK); triggers BC013 and BC016",
      path: "build/avx2/simd-worker",
      elfType: "ET_DYN",
      machine: "x86-64",
      isDynamic: true,
      interpreter: "/lib64/ld-linux-x86-64.so.2",
      needed: ["libc.so.6", "libm.so.6"],
      requirements: [
        {
          library: "libc.so.6",
          rawTag: "GLIBC_2.28",
          symbols: ["fcntl64", "statx"],
        },
      ],
      hasDtRelr: false,
      hasTextrel: false,
      rpath: null,
      runpath: null,
      hardening: {
        pie: "pie",
        relro: "full",
        nx: "enabled",
        stackCanary: true,
        fortifySymbols: ["__memcpy_chk"],
      },
      gnuProperties: {
        cetIbt: true,
        cetShstk: false,
        aarch64Bti: false,
        aarch64Pac: false,
        x86IsaNeeded: 0x7,
      },
    },
    {
      id: "aarch64-bti-pac",
      label: "ARM64 BTI+PAC Service",
      note: "AArch64 binary with BTI and PAC GNU properties; passes --require-bti and --require-pac",
      path: "build/arm64/grpc-gateway",
      elfType: "ET_DYN",
      machine: "aarch64",
      isDynamic: true,
      interpreter: "/lib/ld-linux-aarch64.so.1",
      needed: ["libc.so.6", "libm.so.6"],
      requirements: [
        {
          library: "libc.so.6",
          rawTag: "GLIBC_2.34",
          symbols: ["pthread_create", "dlopen"],
        },
      ],
      hasDtRelr: false,
      hasTextrel: false,
      rpath: null,
      runpath: null,
      hardening: {
        pie: "pie",
        relro: "full",
        nx: "enabled",
        stackCanary: true,
        fortifySymbols: ["__memcpy_chk", "__snprintf_chk"],
      },
      gnuProperties: {
        cetIbt: false,
        cetShstk: false,
        aarch64Bti: true,
        aarch64Pac: true,
        x86IsaNeeded: null,
      },
    },
    {
      id: "aarch64-no-bti-pac",
      label: "ARM64 Unprotected (No BTI/PAC)",
      note: "AArch64 binary lacking BTI and PAC GNU properties; triggers BC014 and BC015",
      path: "dist/arm64/legacy-agent",
      elfType: "ET_DYN",
      machine: "aarch64",
      isDynamic: true,
      interpreter: "/lib/ld-linux-aarch64.so.1",
      needed: ["libc.so.6"],
      requirements: [
        {
          library: "libc.so.6",
          rawTag: "GLIBC_2.28",
          symbols: ["fcntl64"],
        },
      ],
      hasDtRelr: false,
      hasTextrel: false,
      rpath: null,
      runpath: null,
      hardening: {
        pie: "pie",
        relro: "full",
        nx: "enabled",
        stackCanary: true,
        fortifySymbols: ["__snprintf_chk"],
      },
      gnuProperties: {
        cetIbt: false,
        cetShstk: false,
        aarch64Bti: false,
        aarch64Pac: false,
        x86IsaNeeded: null,
      },
    },
    {
      id: "weak-symbol-probe",
      label: "Weak glibc Probe + DT_RELR",
      note: "Weak arc4random@GLIBC_2.36 + dlopen@GLIBC_2.34, strong pthread_create@GLIBC_2.34, and non-suppressible GLIBC_ABI_DT_RELR",
      path: "build/release/tls-agent",
      elfType: "ET_DYN",
      machine: "x86-64",
      isDynamic: true,
      interpreter: "/lib64/ld-linux-x86-64.so.2",
      needed: ["libc.so.6", "libm.so.6"],
      requirements: [
        {
          library: "libc.so.6",
          rawTag: "GLIBC_2.36",
          symbols: [{ name: "arc4random", weak: true, hidden: false }],
        },
        {
          library: "libc.so.6",
          rawTag: "GLIBC_2.34",
          symbols: [
            { name: "pthread_create", weak: false, hidden: false },
            { name: "dlopen", weak: true, hidden: false },
          ],
        },
        {
          library: "libc.so.6",
          rawTag: "GLIBC_ABI_DT_RELR",
          symbols: [],
        },
      ],
      hasDtRelr: true,
      hasTextrel: false,
      rpath: null,
      runpath: null,
      hardening: {
        pie: "pie",
        relro: "full",
        nx: "enabled",
        stackCanary: true,
        fortifySymbols: ["__memcpy_chk", "__snprintf_chk"],
      },
      gnuProperties: {
        cetIbt: true,
        cetShstk: true,
        aarch64Bti: false,
        aarch64Pac: false,
        x86IsaNeeded: 0x3,
      },
    },
  ];

  const RELRO_RANK = { none: 0, partial: 1, full: 2 };

  function parseVersion(input) {
    if (typeof input !== "string" || !input.length) return null;
    const rawParts = input.split(".");
    const parts = [];
    for (let i = 0; i < rawParts.length; i++) {
      const seg = rawParts[i];
      if (!seg.length || !/^[0-9]+$/.test(seg)) return null;
      const val = Number(seg);
      if (!Number.isSafeInteger(val) || val < 0 || val > U32_MAX) return null;
      parts.push(val);
    }
    return parts.length ? parts : null;
  }

  function compareVersions(lhs, rhs) {
    const a = Array.isArray(lhs) ? lhs : parseVersion(lhs);
    const b = Array.isArray(rhs) ? rhs : parseVersion(rhs);
    if (!a || !b) {
      throw new Error("Invalid version string in compareVersions");
    }
    const maxLen = Math.max(a.length, b.length);
    for (let i = 0; i < maxLen; i++) {
      const av = i < a.length ? a[i] : 0;
      const bv = i < b.length ? b[i] : 0;
      if (av < bv) return -1;
      if (av > bv) return 1;
    }
    return 0;
  }

  function parseVersionTag(raw) {
    const idx = String(raw || "").lastIndexOf("_");
    if (idx > 0) {
      const family = raw.slice(0, idx);
      const suffix = raw.slice(idx + 1);
      const parsed = parseVersion(suffix);
      if (parsed) {
        return { kind: "versioned", family: family, version: suffix, parts: parsed };
      }
    }
    return { kind: "abi_tag", raw: String(raw || "") };
  }

  function parseX86IsaLevel(spec) {
    if (typeof spec === "number") {
      return Number.isInteger(spec) && spec >= 1 && spec <= 4 ? spec : null;
    }
    if (typeof spec !== "string") return null;
    const norm = spec.trim().toLowerCase();
    if (norm === "v1" || norm === "x86-64-v1") return 1;
    if (norm === "v2" || norm === "x86-64-v2") return 2;
    if (norm === "v3" || norm === "x86-64-v3") return 3;
    if (norm === "v4" || norm === "x86-64-v4") return 4;
    return null;
  }

  function normalizeMachine(machine) {
    const m = String(machine || "").trim().toLowerCase();
    if (m === "x86-64" || m === "x86_64" || m === "amd64") return "x86-64";
    if (m === "aarch64" || m === "arm64") return "aarch64";
    return String(machine || "");
  }

  function normalizeGnuProperties(raw) {
    const p = raw || {};
    const x86Needed =
      typeof p.x86IsaNeeded === "number"
        ? p.x86IsaNeeded
        : typeof p.x86_isa_needed === "number"
        ? p.x86_isa_needed
        : null;
    return {
      cetIbt: Boolean(p.cetIbt || p.cet_ibt),
      cetShstk: Boolean(p.cetShstk || p.cet_shstk),
      aarch64Bti: Boolean(p.aarch64Bti || p.aarch64_bti),
      aarch64Pac: Boolean(p.aarch64Pac || p.aarch64_pac),
      x86IsaNeeded: x86Needed,
    };
  }

  function gnuPropertiesX86IsaLevel(raw) {
    const p = normalizeGnuProperties(raw);
    if (typeof p.x86IsaNeeded !== "number") return null;
    const bits = p.x86IsaNeeded;
    if ((bits & 0x8) !== 0) return 4;
    if ((bits & 0x4) !== 0) return 3;
    if ((bits & 0x2) !== 0) return 2;
    if ((bits & 0x1) !== 0) return 1;
    return null;
  }

  function gnuPropertiesHasCet(raw) {
    const p = normalizeGnuProperties(raw);
    return p.cetIbt && p.cetShstk;
  }

  function gnuPropertiesLabel(raw) {
    const p = normalizeGnuProperties(raw);
    const parts = [];
    if (p.cetIbt || p.cetShstk) {
      const cet = [];
      if (p.cetIbt) cet.push("IBT");
      if (p.cetShstk) cet.push("SHSTK");
      parts.push("CET=" + cet.join("+"));
    }
    if (p.aarch64Bti) parts.push("BTI=yes");
    if (p.aarch64Pac) parts.push("PAC=yes");
    const lvl = gnuPropertiesX86IsaLevel(p);
    if (lvl !== null) parts.push("x86-64-v" + lvl);
    return parts.length ? parts.join(", ") : null;
  }

  function normalizeSymbol(sym) {
    if (typeof sym === "string") {
      return { name: sym, weak: false, hidden: false };
    }
    return {
      name: String((sym && sym.name) || ""),
      weak: Boolean(sym && (sym.weak || sym.is_weak)),
      hidden: Boolean(sym && (sym.hidden || sym.is_hidden)),
    };
  }

  function validateAllowSymbolSpec(spec) {
    if (typeof spec !== "string" || !spec.length) return false;
    const at = spec.indexOf("@");
    if (at !== -1) {
      const sym = spec.slice(0, at);
      const tag = spec.slice(at + 1);
      if (!sym.length || !tag.length) return false;
    }
    return true;
  }

  function wildcardMatch(pattern, text) {
    const pat = Array.from(String(pattern || ""));
    const txt = Array.from(String(text || ""));
    let pi = 0;
    let ti = 0;
    let starPi = -1;
    let starTi = 0;

    while (ti < txt.length) {
      if (pi < pat.length && (pat[pi] === "?" || pat[pi] === txt[ti])) {
        pi += 1;
        ti += 1;
      } else if (pi < pat.length && pat[pi] === "*") {
        starPi = pi;
        pi += 1;
        starTi = ti;
      } else if (starPi !== -1) {
        pi = starPi + 1;
        starTi += 1;
        ti = starTi;
      } else {
        return false;
      }
    }
    while (pi < pat.length && pat[pi] === "*") {
      pi += 1;
    }
    return pi === pat.length;
  }

  function symbolRuleMatches(rule, symbol, rawTag) {
    const str = String(rule || "");
    const at = str.indexOf("@");
    if (at !== -1) {
      const symPat = str.slice(0, at);
      const tagPat = str.slice(at + 1);
      return wildcardMatch(symPat, symbol) && wildcardMatch(tagPat, rawTag);
    }
    return wildcardMatch(str, symbol);
  }

  function isMuslTargetSpec(spec) {
    const norm = String(spec || "").trim().toLowerCase().replace(/_/g, "-");
    return norm === "alpine" || norm === "musl" || norm === "alpine-linux";
  }

  function lookupDistro(spec) {
    const norm = String(spec || "").trim().toLowerCase().replace(/_/g, "-");
    const canonical = DISTRO_ALIASES[norm] || norm;
    for (let i = 0; i < DISTRO_BASELINES.length; i++) {
      if (DISTRO_BASELINES[i].id === canonical) {
        return DISTRO_BASELINES[i];
      }
    }
    return null;
  }

  function lookupTarget(spec) {
    if (isMuslTargetSpec(spec)) {
      return { id: "alpine", displayName: "Alpine Linux (musl)", libc: "musl", baseline: null };
    }
    const baseline = lookupDistro(spec);
    if (!baseline) return null;
    return {
      id: baseline.id,
      displayName: baseline.displayName,
      libc: "glibc",
      baseline: baseline,
    };
  }

  function sonameMatches(soname, rule) {
    if (soname === rule) return true;
    if (rule.endsWith(".so") && soname.startsWith(rule) && soname.charAt(rule.length) === ".") {
      return true;
    }
    return false;
  }

  function basename(pathStr) {
    const idx = pathStr.lastIndexOf("/");
    return idx === -1 ? pathStr : pathStr.slice(idx + 1);
  }

  function detectDynamicMusl(profile) {
    if (profile.interpreter) {
      const base = basename(profile.interpreter);
      if (base.startsWith("ld-musl-")) {
        return "PT_INTERP " + profile.interpreter;
      }
    }
    if (profile.isDynamic && Array.isArray(profile.needed)) {
      for (let i = 0; i < profile.needed.length; i++) {
        const lib = profile.needed[i];
        if (basename(lib).startsWith("libc.musl-")) {
          return "DT_NEEDED " + lib;
        }
      }
    }
    return null;
  }

  function detectGlibcDependency(profile) {
    if (profile.interpreter) {
      const base = basename(profile.interpreter);
      if (base.startsWith("ld-linux") || base.startsWith("ld64.so")) {
        return "PT_INTERP " + profile.interpreter;
      }
    }
    if (profile.isDynamic && Array.isArray(profile.needed)) {
      for (let i = 0; i < profile.needed.length; i++) {
        const lib = profile.needed[i];
        const base = basename(lib);
        if (base === "libc.so.6" || base.startsWith("libc.so.6.")) {
          return "DT_NEEDED " + lib;
        }
      }
    }
    const reqs = Array.isArray(profile.requirements) ? profile.requirements : [];
    for (let i = 0; i < reqs.length; i++) {
      const parsed = parseVersionTag(reqs[i].rawTag);
      if (parsed.kind === "versioned" && (parsed.family === "GLIBC" || parsed.family === "GLIBCXX")) {
        return parsed.family + "_" + parsed.version + " symbol version requirement";
      }
    }
    return null;
  }

  function isDynamicGlibc(profile) {
    if (!profile.isDynamic || detectDynamicMusl(profile)) return false;
    const reqs = Array.isArray(profile.requirements) ? profile.requirements : [];
    for (let i = 0; i < reqs.length; i++) {
      const parsed = parseVersionTag(reqs[i].rawTag);
      if (parsed.kind === "versioned" && parsed.family === "GLIBC") return true;
    }
    const needed = Array.isArray(profile.needed) ? profile.needed : [];
    for (let i = 0; i < needed.length; i++) {
      const base = basename(needed[i]);
      if (base === "libc.so.6" || base.startsWith("libc.so.6.")) return true;
    }
    return false;
  }

  function parseListInput(raw) {
    if (Array.isArray(raw)) {
      return raw.map(function (s) { return String(s).trim(); }).filter(Boolean);
    }
    return String(raw || "")
      .split(/[\s,;]+/)
      .map(function (s) { return s.trim(); })
      .filter(Boolean);
  }

  function parseAllowSymbols(raw) {
    const tokens = parseListInput(raw);
    const validSet = new Set();
    const invalid = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (validateAllowSymbolSpec(tok)) {
        validSet.add(tok);
      } else {
        invalid.push(tok);
      }
    }
    return {
      rules: Array.from(validSet).sort(),
      invalid: invalid,
    };
  }

  function formatSymbolPreview(symbols) {
    if (!symbols || !symbols.length) return "(tag-only)";
    const shown = symbols.slice(0, SAMPLE_SYMBOL_LIMIT).map(function (raw) {
      const s = normalizeSymbol(raw);
      return s.weak ? s.name + " (weak)" : s.name;
    });
    if (symbols.length > SAMPLE_SYMBOL_LIMIT) {
      return shown.join(", ") + ", +" + (symbols.length - SAMPLE_SYMBOL_LIMIT) + " more";
    }
    return shown.join(", ");
  }

  function relroHint(required) {
    return required === "full" ? "-Wl,-z,relro,-z,now" : "-Wl,-z,relro";
  }

  function normalizeSarifUri(pathLabel) {
    let trimmed = String(pathLabel || "binary").replace(/\\/g, "/");
    while (trimmed.length > 2 && trimmed.startsWith("./")) {
      trimmed = trimmed.slice(2);
    }
    trimmed = trimmed.replace(/^\/+/, "");
    return trimmed
      .split("/")
      .map(function (seg) {
        return encodeURIComponent(seg).replace(/[!*'()]/g, function (c) {
          return "%" + c.charCodeAt(0).toString(16).toUpperCase();
        });
      })
      .join("/");
  }

  function shellQuote(arg) {
    const s = String(arg);
    if (/^[A-Za-z0-9_./:@=+-]+$/.test(s)) return s;
    return "'" + s.replace(/'/g, "'\\''") + "'";
  }

  function evaluatePolicy(profile, options) {
    const opts = options || {};
    const targetInfo = opts.target ? lookupTarget(opts.target) : null;
    if (opts.target && !targetInfo) {
      throw new Error("Unknown target baseline: " + opts.target);
    }

    let maxX86Isa = null;
    if (opts.maxX86Isa !== undefined && opts.maxX86Isa !== null && opts.maxX86Isa !== "" && opts.maxX86Isa !== "none") {
      maxX86Isa = parseX86IsaLevel(opts.maxX86Isa);
      if (maxX86Isa === null) {
        throw new Error("Invalid --max-x86-isa level: " + opts.maxX86Isa);
      }
    }

    const maxVersions = Object.assign({}, opts.maxVersions || {});
    const forbidAbiTags = new Set(opts.forbidAbiTags || []);
    let targetLibc = opts.targetLibc || null;

    const rules = [];

    if (targetInfo) {
      rules.push("target=" + targetInfo.id);
      if (targetInfo.libc === "musl") {
        targetLibc = "musl";
      } else {
        targetLibc = "glibc";
        const b = targetInfo.baseline;
        if (!maxVersions.GLIBC || compareVersions(b.glibc, maxVersions.GLIBC) < 0) {
          maxVersions.GLIBC = b.glibc;
        }
        if (!maxVersions.GLIBCXX || compareVersions(b.glibcxx, maxVersions.GLIBCXX) < 0) {
          maxVersions.GLIBCXX = b.glibcxx;
        }
        if (!b.supportsDtRelr) {
          forbidAbiTags.add("GLIBC_ABI_DT_RELR");
        }
      }
    }

    Object.keys(maxVersions).sort().forEach(function (fam) {
      rules.push("max-" + fam.toLowerCase() + "=" + maxVersions[fam]);
    });
    Array.from(forbidAbiTags).sort().forEach(function (tag) {
      rules.push("forbid-abi-tag=" + tag);
    });

    const forbidNeeded = parseListInput(opts.forbidNeeded);
    const allowNeeded = parseListInput(opts.allowNeeded);
    forbidNeeded.forEach(function (lib) { rules.push("forbid-needed=" + lib); });
    allowNeeded.forEach(function (lib) { rules.push("allow-needed=" + lib); });

    const ignoreWeakSymbols = Boolean(opts.ignoreWeakSymbols);
    const parsedAllowSymbols = parseAllowSymbols(
      opts.allowSymbols !== undefined ? opts.allowSymbols : opts.allowSymbol
    );
    const allowSymbols = parsedAllowSymbols.rules;
    const invalidAllowSymbols = parsedAllowSymbols.invalid;

    if (ignoreWeakSymbols) rules.push("ignore-weak-symbols");
    allowSymbols.forEach(function (sym) { rules.push("allow-symbol=" + sym); });

    const forbidRpath = Boolean(opts.forbidRpath);
    const requirePie = Boolean(opts.requirePie);
    const minRelro = opts.minRelro || (opts.requireRelro ? "full" : null);
    const requireNx = Boolean(opts.requireNx);
    const requireCanary = Boolean(opts.requireCanary);
    const requireFortify = Boolean(opts.requireFortify);
    const forbidTextrel = Boolean(opts.forbidTextrel);
    const requireCet = Boolean(opts.requireCet);
    const requireBti = Boolean(opts.requireBti);
    const requirePac = Boolean(opts.requirePac);

    if (forbidRpath) rules.push("forbid-rpath");
    if (forbidTextrel) rules.push("forbid-textrel");
    if (requirePie) rules.push("require-pie");
    if (minRelro) rules.push("require-relro=" + minRelro);
    if (requireNx) rules.push("require-nx");
    if (requireCanary) rules.push("require-canary");
    if (requireFortify) rules.push("require-fortify");
    if (requireCet) rules.push("require-cet");
    if (requireBti) rules.push("require-bti");
    if (requirePac) rules.push("require-pac");
    if (maxX86Isa !== null) rules.push("max-x86-isa=v" + maxX86Isa);

    const violations = [];
    const suppressedSet = new Set();
    let reportedDtRelr = false;

    // BC008: libc compatibility check
    if (targetLibc === "glibc") {
      const detail = detectDynamicMusl(profile);
      if (detail) {
        violations.push({
          ruleId: "BC008",
          kind: "incompatible_libc",
          detected: "musl",
          expected: "glibc",
          detail: detail,
          message: "dynamic musl binary (" + detail + ") is incompatible with glibc target",
        });
      }
    } else if (targetLibc === "musl") {
      const detail = detectGlibcDependency(profile);
      if (detail) {
        violations.push({
          ruleId: "BC008",
          kind: "incompatible_libc",
          detected: "glibc",
          expected: "musl",
          detail: detail,
          message: "dynamic glibc binary (" + detail + ") is incompatible with musl target",
        });
      }
    }

    // BC001 (SymbolVersionExceeded) & BC002 (ForbiddenAbiTag)
    const reqs = Array.isArray(profile.requirements) ? profile.requirements : [];
    for (let i = 0; i < reqs.length; i++) {
      const req = reqs[i];
      const parsed = parseVersionTag(req.rawTag);
      const syms = Array.isArray(req.symbols) ? req.symbols.map(normalizeSymbol) : [];
      if (parsed.kind === "versioned") {
        const maxAllowed = maxVersions[parsed.family];
        if (maxAllowed && compareVersions(parsed.parts, maxAllowed) > 0) {
          if (syms.length === 0) {
            violations.push({
              ruleId: "BC001",
              kind: "version_exceeded",
              library: req.library,
              family: parsed.family,
              rawTag: req.rawTag,
              required: parsed.version,
              maxAllowed: maxAllowed,
              symbols: [],
              message:
                req.rawTag +
                " (" +
                req.library +
                ") exceeds max " +
                parsed.family +
                " " +
                maxAllowed +
                " (found " +
                parsed.version +
                "; symbols: " +
                formatSymbolPreview([]) +
                ")",
            });
          } else {
            const remaining = [];
            for (let j = 0; j < syms.length; j++) {
              const sym = syms[j];
              const suppressedWeak = ignoreWeakSymbols && sym.weak;
              const suppressedAllow = allowSymbols.some(function (rule) {
                return symbolRuleMatches(rule, sym.name, req.rawTag);
              });
              if (suppressedWeak || suppressedAllow) {
                suppressedSet.add(sym.name + "@" + req.rawTag);
              } else {
                remaining.push(sym);
              }
            }
            if (remaining.length > 0) {
              violations.push({
                ruleId: "BC001",
                kind: "version_exceeded",
                library: req.library,
                family: parsed.family,
                rawTag: req.rawTag,
                required: parsed.version,
                maxAllowed: maxAllowed,
                symbols: remaining,
                message:
                  req.rawTag +
                  " (" +
                  req.library +
                  ") exceeds max " +
                  parsed.family +
                  " " +
                  maxAllowed +
                  " (found " +
                  parsed.version +
                  "; symbols: " +
                  formatSymbolPreview(remaining) +
                  ")",
              });
            }
          }
        }
      } else if (forbidAbiTags.has(parsed.raw)) {
        if (parsed.raw === "GLIBC_ABI_DT_RELR") {
          reportedDtRelr = true;
        }
        violations.push({
          ruleId: "BC002",
          kind: "forbidden_abi_tag",
          library: req.library,
          tag: parsed.raw,
          symbols: syms,
          message:
            "forbidden ABI tag " +
            parsed.raw +
            " required by " +
            req.library +
            " (" +
            formatSymbolPreview(syms) +
            ")",
        });
      }
    }

    if (
      profile.hasDtRelr &&
      !reportedDtRelr &&
      (forbidAbiTags.has("GLIBC_ABI_DT_RELR") || forbidAbiTags.has("DT_RELR"))
    ) {
      violations.push({
        ruleId: "BC002",
        kind: "forbidden_abi_tag",
        library: "SHT_DYNAMIC",
        tag: "DT_RELR",
        symbols: [],
        message: "forbidden ABI tag DT_RELR required by SHT_DYNAMIC ((tag-only))",
      });
    }

    // BC009 (ForbiddenNeeded) & BC010 (DisallowedNeeded)
    if (forbidNeeded.length || allowNeeded.length) {
      const seen = new Set();
      const needed = Array.isArray(profile.needed) ? profile.needed : [];
      for (let i = 0; i < needed.length; i++) {
        const lib = needed[i];
        if (seen.has(lib)) continue;
        seen.add(lib);
        if (forbidNeeded.some(function (rule) { return sonameMatches(lib, rule); })) {
          violations.push({
            ruleId: "BC009",
            kind: "forbidden_needed",
            library: lib,
            message: "forbidden DT_NEEDED library present: " + lib,
          });
          continue;
        }
        if (
          allowNeeded.length &&
          !allowNeeded.some(function (rule) { return sonameMatches(lib, rule); })
        ) {
          violations.push({
            ruleId: "BC010",
            kind: "disallowed_needed",
            library: lib,
            message: "DT_NEEDED library not in allowlist: " + lib,
          });
        }
      }
    }

    // BC003 (ForbiddenRpath)
    if (forbidRpath) {
      if (profile.rpath) {
        violations.push({
          ruleId: "BC003",
          kind: "forbidden_rpath",
          entry: "DT_RPATH",
          value: profile.rpath,
          message: "forbidden DT_RPATH entry present: " + profile.rpath,
        });
      }
      if (profile.runpath) {
        violations.push({
          ruleId: "BC003",
          kind: "forbidden_rpath",
          entry: "DT_RUNPATH",
          value: profile.runpath,
          message: "forbidden DT_RUNPATH entry present: " + profile.runpath,
        });
      }
    }

    const h = profile.hardening || {};

    // BC004 (MissingPie)
    const isPie = h.pie === "pie" || h.pie === "static-pie" || h.pie === "dso";
    if (requirePie && !isPie) {
      violations.push({
        ruleId: "BC004",
        kind: "missing_pie",
        actual: h.pie || "no-pie",
        message: "PIE required, found " + (h.pie || "no-pie") + " (compile with -fPIE -pie)",
      });
    }

    // BC005 (InsufficientRelro)
    if (minRelro) {
      const actualRelro = h.relro || "none";
      if ((RELRO_RANK[actualRelro] || 0) < (RELRO_RANK[minRelro] || 0)) {
        violations.push({
          ruleId: "BC005",
          kind: "insufficient_relro",
          actual: actualRelro,
          required: minRelro,
          message:
            "RELRO=" +
            minRelro +
            " required, found " +
            actualRelro +
            " (link with " +
            relroHint(minRelro) +
            ")",
        });
      }
    }

    // BC006 (MissingNx)
    if (requireNx && h.nx !== "enabled") {
      violations.push({
        ruleId: "BC006",
        kind: "missing_nx",
        actual: h.nx || "disabled",
        message: "NX stack required, found " + (h.nx || "disabled") + " (link with -Wl,-z,noexecstack)",
      });
    }

    // BC007 (MissingStackCanary)
    if (requireCanary && !h.stackCanary) {
      violations.push({
        ruleId: "BC007",
        kind: "missing_stack_canary",
        message:
          "stack canary required, no __stack_chk_fail/__stack_chk_guard reference found (compile with -fstack-protector-strong)",
      });
    }

    // BC011 (MissingFortify)
    const fortifySyms = Array.isArray(h.fortifySymbols) ? h.fortifySymbols : [];
    if (requireFortify && isDynamicGlibc(profile) && fortifySyms.length === 0) {
      violations.push({
        ruleId: "BC011",
        kind: "missing_fortify",
        message:
          "_FORTIFY_SOURCE required, no __*_chk dynamic symbol found (compile with -O2 -D_FORTIFY_SOURCE=2)",
      });
    }

    // BC012 (ForbiddenTextrel)
    if (forbidTextrel && profile.hasTextrel) {
      violations.push({
        ruleId: "BC012",
        kind: "forbidden_textrel",
        message:
          "text relocations forbidden, found DT_TEXTREL/DF_TEXTREL (recompile objects with -fPIC/-fPIE)",
      });
    }

    const machine = normalizeMachine(profile.machine);
    const gnuProps = normalizeGnuProperties(profile.gnuProperties || profile.gnu_properties);

    // BC013 (MissingCet)
    if (requireCet && machine === "x86-64" && !gnuPropertiesHasCet(gnuProps)) {
      violations.push({
        ruleId: "BC013",
        kind: "missing_cet",
        message:
          "Intel CET (IBT + SHSTK) required on x86-64, missing from PT_GNU_PROPERTY/.note.gnu.property (compile with -fcf-protection=full)",
      });
    }

    // BC014 (MissingBti)
    if (requireBti && machine === "aarch64" && !gnuProps.aarch64Bti) {
      violations.push({
        ruleId: "BC014",
        kind: "missing_bti",
        message:
          "ARM64 BTI required on aarch64, missing from PT_GNU_PROPERTY/.note.gnu.property (compile with -mbranch-protection=bti or standard)",
      });
    }

    // BC015 (MissingPac)
    if (requirePac && machine === "aarch64" && !gnuProps.aarch64Pac) {
      violations.push({
        ruleId: "BC015",
        kind: "missing_pac",
        message:
          "ARM64 PAC required on aarch64, missing from PT_GNU_PROPERTY/.note.gnu.property (compile with -mbranch-protection=pac-ret or standard)",
      });
    }

    // BC016 (X86IsaNoteExceeded)
    if (maxX86Isa !== null) {
      const foundLevel = gnuPropertiesX86IsaLevel(gnuProps);
      if (foundLevel !== null && foundLevel > maxX86Isa) {
        violations.push({
          ruleId: "BC016",
          kind: "x86_isa_note_exceeded",
          found: foundLevel,
          max: maxX86Isa,
          message:
            "GNU_PROPERTY_X86_ISA_1_NEEDED requires x86-64-v" +
            foundLevel +
            ", exceeding max x86-64-v" +
            maxX86Isa,
        });
      }
    }

    const suppressedSymbols = Array.from(suppressedSet).sort();
    const passed = violations.length === 0;
    return {
      passed: passed,
      exitCode: passed ? 0 : 1,
      target: targetInfo ? targetInfo.id : null,
      rules: rules,
      violations: violations,
      suppressedSymbols: suppressedSymbols,
      invalidAllowSymbols: invalidAllowSymbols,
      profile: profile,
      options: {
        target: targetInfo ? targetInfo.id : null,
        forbidNeeded: forbidNeeded,
        allowNeeded: allowNeeded,
        ignoreWeakSymbols: ignoreWeakSymbols,
        allowSymbols: allowSymbols,
        forbidRpath: forbidRpath,
        forbidTextrel: forbidTextrel,
        requirePie: requirePie,
        minRelro: minRelro,
        requireNx: requireNx,
        requireCanary: requireCanary,
        requireFortify: requireFortify,
        requireCet: requireCet,
        requireBti: requireBti,
        requirePac: requirePac,
        maxX86Isa: maxX86Isa,
      },
    };
  }

  function buildCliCommand(result, format) {
    const o = result.options || {};
    const args = ["bincompat", "check"];
    if (o.target) {
      args.push("--target", shellQuote(o.target));
    }
    (o.forbidNeeded || []).forEach(function (lib) {
      args.push("--forbid-needed", shellQuote(lib));
    });
    (o.allowNeeded || []).forEach(function (lib) {
      args.push("--allow-needed", shellQuote(lib));
    });
    if (o.ignoreWeakSymbols) {
      args.push("--ignore-weak-symbols");
    }
    (o.allowSymbols || []).forEach(function (sym) {
      args.push("--allow-symbol", shellQuote(sym));
    });
    if (o.requirePie) args.push("--require-pie");
    if (o.minRelro) args.push("--require-relro", shellQuote(o.minRelro));
    if (o.requireNx) args.push("--require-nx");
    if (o.requireCanary) args.push("--require-canary");
    if (o.forbidRpath) args.push("--forbid-rpath");
    if (o.requireFortify) args.push("--require-fortify");
    if (o.forbidTextrel) args.push("--forbid-textrel");
    if (o.requireCet) args.push("--require-cet");
    if (o.requireBti) args.push("--require-bti");
    if (o.requirePac) args.push("--require-pac");
    if (o.maxX86Isa !== null && o.maxX86Isa !== undefined) {
      args.push("--max-x86-isa", "v" + o.maxX86Isa);
    }
    if (format === "json" || format === "sarif") {
      args.push("--format", format);
    }
    args.push(shellQuote((result.profile && result.profile.path) || "binary"));
    return args.join(" ");
  }

  function renderCheckText(result) {
    const p = result.profile;
    const h = p.hardening || {};
    const machine = normalizeMachine(p.machine);
    const gnuProps = normalizeGnuProperties(p.gnuProperties || p.gnu_properties);
    const gnuLabel = gnuPropertiesLabel(gnuProps);
    const lines = [];
    lines.push("bincompat check: " + p.path);
    lines.push("  elf           : " + p.elfType + " (" + machine + ", ELF64-LE)");
    lines.push("  linking       : " + (p.isDynamic ? "dynamic" : "static"));
    lines.push(
      "  hardening     : PIE=" +
        (h.pie || "no-pie") +
        ", RELRO=" +
        (h.relro || "none") +
        ", NX=" +
        (h.nx || "disabled") +
        ", canary=" +
        (h.stackCanary ? "present" : "absent")
    );
    lines.push(
      "  fortify       : " +
        (h.fortifySymbols && h.fortifySymbols.length
          ? "present (" + h.fortifySymbols.length + ": " + h.fortifySymbols.slice(0, SAMPLE_SYMBOL_LIMIT).join(", ") + ")"
          : "none")
    );
    if (gnuLabel) {
      lines.push("  gnu-property  : " + gnuLabel);
    }
    if (p.interpreter) {
      lines.push("  interpreter   : " + p.interpreter);
    }
    if (p.rpath) {
      lines.push("  rpath         : " + p.rpath);
    }
    if (p.runpath) {
      lines.push("  runpath       : " + p.runpath);
    }
    if (p.needed && p.needed.length) {
      lines.push("  needed        : " + p.needed.join(", "));
    }
    if (p.hasDtRelr) {
      lines.push("  dt-relr       : present (SHT_DYNAMIC)");
    }
    if (p.hasTextrel) {
      lines.push("  textrel       : present (DT_TEXTREL/DF_TEXTREL)");
    }
    lines.push("");
    const rulesStr = result.rules.length ? result.rules.join(", ") : "(none)";
    const suppressed = result.suppressedSymbols || [];
    const suppressedSuffix = suppressed.length ? "; suppressed: " + suppressed.length : "";
    if (result.passed) {
      lines.push("Policy Status: PASS (exit 0; rules: " + rulesStr + suppressedSuffix + ")");
    } else {
      lines.push(
        "Policy Status: FAIL (exit 1; violations: " +
          result.violations.length +
          "; rules: " +
          rulesStr +
          suppressedSuffix +
          ")"
      );
      lines.push("");
      lines.push("Violations:");
      result.violations.forEach(function (v) {
        lines.push("  [" + v.ruleId + "] " + v.message);
      });
    }
    if (suppressed.length) {
      lines.push("");
      lines.push("Suppressed Symbols (" + suppressed.length + "):");
      suppressed.forEach(function (sym) {
        lines.push("  - " + sym);
      });
    }
    return lines.join("\n");
  }

  function renderCheckJson(result) {
    const p = result.profile;
    const h = p.hardening || {};
    const gnuProps = normalizeGnuProperties(p.gnuProperties || p.gnu_properties);
    const payload = {
      schema_version: "1",
      tool_version: TOOL_VERSION,
      command: "check",
      path: p.path,
      passed: result.passed,
      exit_code: result.exitCode,
      rules: result.rules,
      violations: result.violations.map(function (v) {
        const out = { rule_id: v.ruleId, kind: v.kind, message: v.message };
        if (v.library !== undefined) out.library = v.library;
        if (v.family !== undefined) out.family = v.family;
        if (v.rawTag !== undefined) out.raw_tag = v.rawTag;
        if (v.required !== undefined) out.required = v.required;
        if (v.maxAllowed !== undefined) out.max_allowed = v.maxAllowed;
        if (v.tag !== undefined) out.tag = v.tag;
        if (v.entry !== undefined) out.entry = v.entry;
        if (v.value !== undefined) out.value = v.value;
        if (v.actual !== undefined) out.actual = v.actual;
        if (v.detected !== undefined) out.detected = v.detected;
        if (v.expected !== undefined) out.expected = v.expected;
        if (v.detail !== undefined) out.detail = v.detail;
        if (v.found !== undefined) out.found = v.found;
        if (v.max !== undefined) out.max = v.max;
        if (v.symbols !== undefined) out.symbols = v.symbols;
        return out;
      }),
      suppressed_symbols: result.suppressedSymbols || [],
      machine: normalizeMachine(p.machine),
      hardening: {
        pie: h.pie || "no-pie",
        relro: h.relro || "none",
        nx: h.nx || "disabled",
        stack_canary: Boolean(h.stackCanary),
        has_fortify_symbols: Boolean(h.fortifySymbols && h.fortifySymbols.length),
        has_textrel: Boolean(p.hasTextrel),
        has_dt_relr: Boolean(p.hasDtRelr),
      },
      gnu_properties: {
        cet_ibt: gnuProps.cetIbt,
        cet_shstk: gnuProps.cetShstk,
        aarch64_bti: gnuProps.aarch64Bti,
        aarch64_pac: gnuProps.aarch64Pac,
        x86_isa_needed: gnuProps.x86IsaNeeded,
        x86_isa_level: gnuPropertiesX86IsaLevel(gnuProps),
      },
      needed: p.needed || [],
    };
    return JSON.stringify(payload, null, 2);
  }

  function renderCheckSarif(result) {
    const p = result.profile;
    const uri = normalizeSarifUri(p.path || "binary");
    const ruleIndexById = {};
    CHECK_SARIF_RULES.forEach(function (r, idx) {
      ruleIndexById[r.id] = idx;
    });

    const run = {
      tool: {
        driver: {
          name: "bincompat",
          version: TOOL_VERSION,
          informationUri: TOOL_INFO_URI,
          rules: CHECK_SARIF_RULES.map(function (r) {
            return {
              id: r.id,
              name: r.name,
              shortDescription: { text: r.shortDescription },
            };
          }),
        },
      },
      invocations: [{ executionSuccessful: true }],
      results: result.violations.map(function (v) {
        return {
          ruleId: v.ruleId,
          ruleIndex: ruleIndexById[v.ruleId],
          level: "error",
          message: { text: v.message },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: uri },
              },
            },
          ],
        };
      }),
    };

    const suppressed = result.suppressedSymbols || [];
    if (suppressed.length > 0) {
      run.properties = {
        command: "check",
        suppressedSymbols: suppressed.slice(),
      };
    }

    const sarif = {
      $schema: SARIF_SCHEMA_URI,
      version: "2.1.0",
      runs: [run],
    };
    return JSON.stringify(sarif, null, 2);
  }

  function summarizeProfile(p) {
    const parts = [p.path, normalizeMachine(p.machine), p.isDynamic ? "dynamic" : "static", p.hardening.pie];
    const gnuLabel = gnuPropertiesLabel(p.gnuProperties || p.gnu_properties);
    if (gnuLabel) {
      parts.push(gnuLabel);
    }
    if (p.interpreter && basename(p.interpreter).startsWith("ld-musl-")) {
      parts.push("musl");
    } else if (p.requirements && p.requirements.length) {
      parts.push(
        p.requirements
          .map(function (r) {
            const hasWeak =
              Array.isArray(r.symbols) &&
              r.symbols.some(function (s) { return normalizeSymbol(s).weak; });
            return hasWeak ? r.rawTag + " (weak)" : r.rawTag;
          })
          .join(", ")
      );
    }
    return parts.join(" \u00b7 ");
  }

  // =========================================================================
  // Dependency Tree Simulator (bincompat tree)
  // 1:1 port of bincompat/src/tree.rs loader search-path resolution & summary
  // =========================================================================

  const DEFAULT_TREE_MAX_DEPTH = 32;

  const TREE_PRESETS = [
    {
      id: "origin-relocatable",
      label: "Relocatable $ORIGIN App",
      note: "DT_RUNPATH=$ORIGIN/../lib resolves bundled libs; transitive libacme_crypto raises GLIBC to 2.34 and GLIBCXX to 3.4.30",
      rootPath: "/opt/acme/bin/worker",
      defaultSearchPath: "",
      defaultSysroot: "",
      defaultNoDefaultPaths: false,
      defaultMaxDepth: 32,
      hint: "Try setting --sysroot to /srv/sysroot (glibc 2.28 sysroot) or clearing DT_RUNPATH to see bundled libs go missing.",
      rootElf: {
        elfType: "ET_DYN",
        machine: "x86-64",
        isDynamic: true,
        interpreter: "/lib64/ld-linux-x86-64.so.2",
        rpath: null,
        runpath: "$ORIGIN/../lib",
        needed: ["libacme_core.so.1", "libstdc++.so.6", "libc.so.6"],
        maxVersions: { GLIBC: "2.28" },
        hasDtRelr: false,
        abiTags: [],
      },
      files: {
        "/opt/acme/lib/libacme_core.so.1": {
          elfType: "ET_DYN",
          machine: "x86-64",
          soname: "libacme_core.so.1",
          rpath: null,
          runpath: "$ORIGIN",
          needed: ["libacme_crypto.so.2", "libc.so.6"],
          maxVersions: { GLIBC: "2.32" },
          hasDtRelr: false,
          abiTags: [],
        },
        "/opt/acme/lib/libacme_crypto.so.2": {
          elfType: "ET_DYN",
          machine: "x86-64",
          soname: "libacme_crypto.so.2",
          rpath: null,
          runpath: null,
          needed: ["libc.so.6"],
          maxVersions: { GLIBC: "2.34", GLIBCXX: "3.4.30" },
          hasDtRelr: false,
          abiTags: [],
        },
        "/lib/x86_64-linux-gnu/libstdc++.so.6": {
          elfType: "ET_DYN",
          machine: "x86-64",
          soname: "libstdc++.so.6",
          rpath: null,
          runpath: null,
          needed: ["libm.so.6", "libc.so.6"],
          maxVersions: { GLIBC: "2.32", GLIBCXX: "3.4.30" },
          hasDtRelr: false,
          abiTags: [],
        },
        "/lib/x86_64-linux-gnu/libm.so.6": {
          elfType: "ET_DYN",
          machine: "x86-64",
          soname: "libm.so.6",
          rpath: null,
          runpath: null,
          needed: ["libc.so.6"],
          maxVersions: { GLIBC: "2.29" },
          hasDtRelr: false,
          abiTags: [],
        },
        "/lib/x86_64-linux-gnu/libc.so.6": {
          elfType: "ET_DYN",
          machine: "x86-64",
          soname: "libc.so.6",
          rpath: null,
          runpath: null,
          needed: [],
          maxVersions: { GLIBC: "2.34" },
          hasDtRelr: false,
          abiTags: [],
        },
        "/srv/sysroot/lib/x86_64-linux-gnu/libstdc++.so.6": {
          elfType: "ET_DYN",
          machine: "x86-64",
          soname: "libstdc++.so.6",
          rpath: null,
          runpath: null,
          needed: ["libm.so.6", "libc.so.6"],
          maxVersions: { GLIBC: "2.28", GLIBCXX: "3.4.25" },
          hasDtRelr: false,
          abiTags: [],
        },
        "/srv/sysroot/lib/x86_64-linux-gnu/libm.so.6": {
          elfType: "ET_DYN",
          machine: "x86-64",
          soname: "libm.so.6",
          rpath: null,
          runpath: null,
          needed: ["libc.so.6"],
          maxVersions: { GLIBC: "2.28" },
          hasDtRelr: false,
          abiTags: [],
        },
        "/srv/sysroot/lib/x86_64-linux-gnu/libc.so.6": {
          elfType: "ET_DYN",
          machine: "x86-64",
          soname: "libc.so.6",
          rpath: null,
          runpath: null,
          needed: [],
          maxVersions: { GLIBC: "2.28" },
          hasDtRelr: false,
          abiTags: [],
        },
      },
    },
    {
      id: "missing-bundled",
      label: "Missing Bundled Lib (exit 1)",
      note: "libplugin_codec.so.4 lives in /app/vendor without RPATH/RUNPATH; add --search-path /app/vendor or DT_RUNPATH=$ORIGIN/../vendor to fix",
      rootPath: "/app/bin/ingest",
      defaultSearchPath: "",
      defaultSysroot: "",
      defaultNoDefaultPaths: false,
      defaultMaxDepth: 32,
      hint: "libplugin_codec.so.4 sits in /app/vendor. Add /app/vendor to --search-path or set DT_RUNPATH to $ORIGIN/../vendor to resolve it.",
      rootElf: {
        elfType: "ET_DYN",
        machine: "x86-64",
        isDynamic: true,
        interpreter: "/lib64/ld-linux-x86-64.so.2",
        rpath: null,
        runpath: null,
        needed: ["libplugin_codec.so.4", "libz.so.1", "libc.so.6"],
        maxVersions: { GLIBC: "2.31" },
        hasDtRelr: false,
        abiTags: [],
      },
      files: {
        "/app/vendor/libplugin_codec.so.4": {
          elfType: "ET_DYN",
          machine: "x86-64",
          soname: "libplugin_codec.so.4",
          rpath: null,
          runpath: null,
          needed: ["libz.so.1", "libc.so.6"],
          maxVersions: { GLIBC: "2.35" },
          hasDtRelr: false,
          abiTags: [],
        },
        "/lib/x86_64-linux-gnu/libz.so.1": {
          elfType: "ET_DYN",
          machine: "x86-64",
          soname: "libz.so.1",
          rpath: null,
          runpath: null,
          needed: ["libc.so.6"],
          maxVersions: { GLIBC: "2.17" },
          hasDtRelr: false,
          abiTags: [],
        },
        "/lib/x86_64-linux-gnu/libc.so.6": {
          elfType: "ET_DYN",
          machine: "x86-64",
          soname: "libc.so.6",
          rpath: null,
          runpath: null,
          needed: [],
          maxVersions: { GLIBC: "2.31" },
          hasDtRelr: false,
          abiTags: [],
        },
      },
    },
    {
      id: "circular-cycle",
      label: "Circular DT_NEEDED Cycle",
      note: "Inherited DT_RPATH=$ORIGIN/../lib resolves libalpha <-> libbeta cycle cleanly; moving it to DT_RUNPATH breaks libbeta (non-inherited)",
      rootPath: "/opt/graph/bin/runner",
      defaultSearchPath: "",
      defaultSysroot: "",
      defaultNoDefaultPaths: false,
      defaultMaxDepth: 32,
      hint: "DT_RPATH is inherited by libalpha.so.1 when resolving libbeta.so.1. Move $ORIGIN/../lib into DT_RUNPATH to see ld.so non-inheritance.",
      rootElf: {
        elfType: "ET_DYN",
        machine: "x86-64",
        isDynamic: true,
        interpreter: "/lib64/ld-linux-x86-64.so.2",
        rpath: "$ORIGIN/../lib",
        runpath: null,
        needed: ["libalpha.so.1", "libc.so.6"],
        maxVersions: { GLIBC: "2.28" },
        hasDtRelr: false,
        abiTags: [],
      },
      files: {
        "/opt/graph/lib/libalpha.so.1": {
          elfType: "ET_DYN",
          machine: "x86-64",
          soname: "libalpha.so.1",
          rpath: null,
          runpath: null,
          needed: ["libbeta.so.1", "libc.so.6"],
          maxVersions: { GLIBC: "2.31" },
          hasDtRelr: false,
          abiTags: [],
        },
        "/opt/graph/lib/libbeta.so.1": {
          elfType: "ET_DYN",
          machine: "x86-64",
          soname: "libbeta.so.1",
          rpath: null,
          runpath: null,
          needed: ["libalpha.so.1", "libc.so.6"],
          maxVersions: { GLIBC: "2.34" },
          hasDtRelr: false,
          abiTags: [],
        },
        "/lib/x86_64-linux-gnu/libc.so.6": {
          elfType: "ET_DYN",
          machine: "x86-64",
          soname: "libc.so.6",
          rpath: null,
          runpath: null,
          needed: [],
          maxVersions: { GLIBC: "2.34" },
          hasDtRelr: false,
          abiTags: [],
        },
      },
    },
  ];

  function resolveDotSegments(segments, isAbs) {
    const stack = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (stack.length && stack[stack.length - 1] !== "..") {
          stack.pop();
        } else if (!isAbs) {
          stack.push("..");
        }
      } else {
        stack.push(seg);
      }
    }
    return stack;
  }

  function normalizePosixPath(raw) {
    const str = String(raw || "");
    const isAbs = str.startsWith("/");
    const stack = resolveDotSegments(str.split("/"), isAbs);
    if (isAbs) {
      return "/" + stack.join("/");
    }
    return stack.length ? stack.join("/") : ".";
  }

  function joinPosixPath(dir, name) {
    if (!dir || dir === ".") return normalizePosixPath(name);
    if (dir === "/") return normalizePosixPath("/" + name);
    return normalizePosixPath(dir + "/" + name);
  }

  function originDirFor(filePath) {
    const norm = normalizePosixPath(filePath);
    const idx = norm.lastIndexOf("/");
    if (idx < 0) return ".";
    if (idx === 0) return "/";
    return norm.slice(0, idx);
  }

  function libDirToken(machine) {
    const m = normalizeMachine(machine);
    if (
      m === "x86-64" ||
      m === "aarch64" ||
      m === "powerpc64" ||
      m === "s390x" ||
      m === "riscv" ||
      m === "loongarch"
    ) {
      return "lib64";
    }
    return "lib";
  }

  function isTokenWordChar(ch) {
    return /^[A-Za-z0-9_]$/.test(ch);
  }

  function expandElfTokens(entry, originDir, libToken) {
    const str = String(entry || "");
    const origin = String(originDir || ".");
    const lib = String(libToken || "lib64");
    let out = "";
    let i = 0;
    while (i < str.length) {
      if (str[i] === "$") {
        const rest = str.slice(i + 1);
        if (rest.startsWith("{ORIGIN}")) {
          out += origin;
          i += 9;
          continue;
        }
        if (rest.startsWith("ORIGIN") && (rest.length === 6 || !isTokenWordChar(rest[6]))) {
          out += origin;
          i += 7;
          continue;
        }
        if (rest.startsWith("{LIB}")) {
          out += lib;
          i += 6;
          continue;
        }
        if (rest.startsWith("LIB") && (rest.length === 3 || !isTokenWordChar(rest[3]))) {
          out += lib;
          i += 4;
          continue;
        }
      }
      out += str[i];
      i += 1;
    }
    return out;
  }

  function rebaseUnderSysroot(sysroot, absPosixPath) {
    const root = normalizePosixPath(sysroot);
    const segments = resolveDotSegments(String(absPosixPath || "").split("/"), true);
    if (!segments.length) return root;
    if (root === "/") return "/" + segments.join("/");
    return normalizePosixPath(root + "/" + segments.join("/"));
  }

  function expandSearchList(raw, originDir, libToken, sysroot) {
    const out = [];
    const parts = String(raw || "").split(":");
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part.length) {
        out.push(".");
        continue;
      }
      const startedWithSlash = part.startsWith("/");
      const expanded = expandElfTokens(part, originDir, libToken);
      if (startedWithSlash && sysroot) {
        out.push(rebaseUnderSysroot(sysroot, expanded));
      } else {
        out.push(normalizePosixPath(expanded));
      }
    }
    return out;
  }

  function defaultSystemDirs(machine, sysroot) {
    const m = normalizeMachine(machine);
    const raw = [];
    if (m === "x86-64") {
      raw.push("/lib/x86_64-linux-gnu", "/usr/lib/x86_64-linux-gnu");
    } else if (m === "aarch64") {
      raw.push("/lib/aarch64-linux-gnu", "/usr/lib/aarch64-linux-gnu");
    } else if (m === "riscv") {
      raw.push("/lib/riscv64-linux-gnu", "/usr/lib/riscv64-linux-gnu");
    }
    raw.push("/lib64", "/usr/lib64", "/lib", "/usr/lib", "/usr/local/lib64", "/usr/local/lib");
    return raw.map(function (dir) {
      return sysroot ? rebaseUnderSysroot(sysroot, dir) : dir;
    });
  }

  function parseSearchPathList(raw) {
    if (Array.isArray(raw)) {
      return raw
        .map(function (s) { return String(s || "").trim(); })
        .filter(Boolean);
    }
    return String(raw || "")
      .split(/[,:]/)
      .map(function (s) { return s.trim(); })
      .filter(Boolean);
  }

  function sortedVersionsObject(map) {
    const out = {};
    Object.keys(map || {})
      .sort()
      .forEach(function (k) {
        out[k] = map[k];
      });
    return out;
  }

  function formatVersionsInline(versions) {
    const keys = Object.keys(versions || {}).sort();
    return keys
      .map(function (k) { return k + "_" + versions[k]; })
      .join(", ");
  }

  function mergeVersionsInto(target, source) {
    Object.keys(source || {}).forEach(function (family) {
      const ver = source[family];
      if (!parseVersion(ver)) return;
      if (!target[family] || compareVersions(ver, target[family]) > 0) {
        target[family] = ver;
      }
    });
  }

  function evaluateDistroMatrix(mergedMaxVersions, mergedHasDtRelr) {
    return DISTRO_BASELINES.map(function (baseline) {
      const reasons = [];
      if (mergedMaxVersions.GLIBC && compareVersions(mergedMaxVersions.GLIBC, baseline.glibc) > 0) {
        reasons.push("GLIBC " + mergedMaxVersions.GLIBC + " > " + baseline.glibc);
      }
      if (
        mergedMaxVersions.GLIBCXX &&
        compareVersions(mergedMaxVersions.GLIBCXX, baseline.glibcxx) > 0
      ) {
        reasons.push("GLIBCXX " + mergedMaxVersions.GLIBCXX + " > " + baseline.glibcxx);
      }
      if (mergedHasDtRelr && !baseline.supportsDtRelr) {
        reasons.push("requires DT_RELR");
      }
      return {
        baseline: baseline,
        compatible: reasons.length === 0,
        reasons: reasons,
      };
    });
  }

  function resolveDependencyTree(scenario, opts) {
    const o = opts || {};
    const rootPath = normalizePosixPath(scenario.rootPath || "/app/bin/app");
    const baseRoot = scenario.rootElf || {};
    const rootRpath =
      o.rpathOverride !== undefined
        ? String(o.rpathOverride || "").trim() || null
        : baseRoot.rpath || null;
    const rootRunpath =
      o.runpathOverride !== undefined
        ? String(o.runpathOverride || "").trim() || null
        : baseRoot.runpath || null;
    const rootElf = {
      elfType: baseRoot.elfType || "ET_DYN",
      machine: normalizeMachine(baseRoot.machine || "x86-64"),
      isDynamic: baseRoot.isDynamic !== false,
      interpreter: baseRoot.interpreter || null,
      rpath: rootRpath,
      runpath: rootRunpath,
      needed: Array.isArray(baseRoot.needed) ? baseRoot.needed.slice() : [],
      maxVersions: Object.assign({}, baseRoot.maxVersions || {}),
      hasDtRelr: Boolean(baseRoot.hasDtRelr),
      abiTags: Array.isArray(baseRoot.abiTags) ? baseRoot.abiTags.slice() : [],
    };

    const sysrootRaw = String(o.sysroot || "").trim();
    const sysroot = sysrootRaw ? normalizePosixPath(sysrootRaw) : null;
    const noDefaultPaths = Boolean(o.noDefaultPaths);
    const parsedDepth = Number(o.maxDepth);
    const maxDepth =
      o.maxDepth !== undefined && o.maxDepth !== "" && Number.isInteger(parsedDepth) && parsedDepth >= 0
        ? Math.min(parsedDepth, DEFAULT_TREE_MAX_DEPTH)
        : DEFAULT_TREE_MAX_DEPTH;
    const searchPathsRaw = parseSearchPathList(o.searchPaths);
    const searchPaths = searchPathsRaw.map(function (p) {
      return normalizePosixPath(p);
    });

    const files = {};
    Object.keys(scenario.files || {}).forEach(function (k) {
      files[normalizePosixPath(k)] = scenario.files[k];
    });

    const libToken = libDirToken(rootElf.machine);
    const defaultPaths = noDefaultPaths ? [] : defaultSystemDirs(rootElf.machine, sysroot);

    const activeStack = [rootPath];
    const inheritedRpaths = [];
    if (!rootElf.runpath && rootElf.rpath) {
      inheritedRpaths.push(
        expandSearchList(rootElf.rpath, originDirFor(rootPath), libToken, sysroot)
      );
    }

    const cache = {};
    const expanded = new Set();
    const missingSet = new Set();
    let cycleCount = 0;
    let depthLimitedCount = 0;

    function lookupVirtualElf(candidatePath) {
      const norm = normalizePosixPath(candidatePath);
      if (norm === rootPath) return rootElf;
      const hit = files[norm];
      if (!hit) return null;
      if (normalizeMachine(hit.machine || "x86-64") !== rootElf.machine) return null;
      return hit;
    }

    function findCandidate(needed, originDir, parentHasRunpath, ownRpath, ownRunpath) {
      const searched = [];
      const seenDirs = new Set();

      // Direct path in DT_NEEDED (contains '/') bypasses search dirs per ld.so(8).
      if (needed.indexOf("/") !== -1) {
        const startedWithSlash = needed.startsWith("/");
        const exp = expandElfTokens(needed, originDir, libToken);
        const candidate =
          startedWithSlash && sysroot ? rebaseUnderSysroot(sysroot, exp) : normalizePosixPath(exp);
        if (lookupVirtualElf(candidate)) {
          return { found: { path: candidate, source: "direct" }, searched: [] };
        }
        searched.push(candidate);
        return { found: null, searched: searched };
      }

      function tryDirs(dirs, source) {
        for (let i = 0; i < dirs.length; i++) {
          const dir = dirs[i];
          if (seenDirs.has(dir)) continue;
          seenDirs.add(dir);
          const candidate = joinPosixPath(dir, needed);
          if (lookupVirtualElf(candidate)) {
            return { path: candidate, source: source };
          }
          searched.push(dir);
        }
        return null;
      }

      // 1. DT_RPATH (own + inherited ancestors) only when parent has no DT_RUNPATH.
      if (!parentHasRunpath) {
        if (ownRpath) {
          const hitOwn = tryDirs(ownRpath, "rpath");
          if (hitOwn) return { found: hitOwn, searched: [] };
        }
        for (let i = inheritedRpaths.length - 1; i >= 0; i--) {
          const hitAnc = tryDirs(inheritedRpaths[i], "rpath");
          if (hitAnc) return { found: hitAnc, searched: [] };
        }
      }

      // 2. Explicit CLI --search-path directories.
      const hitSearch = tryDirs(searchPaths, "search-path");
      if (hitSearch) return { found: hitSearch, searched: [] };

      // 3. Referencing object's own DT_RUNPATH (never inherited).
      const hitRunpath = tryDirs(ownRunpath, "runpath");
      if (hitRunpath) return { found: hitRunpath, searched: [] };

      // 4. Default system library directories (skipped when --no-default-paths).
      if (!noDefaultPaths) {
        const hitDef = tryDirs(defaultPaths, "default");
        if (hitDef) return { found: hitDef, searched: [] };
      }

      return { found: null, searched: searched };
    }

    function resolveChildren(parentPath, parentElf, depth) {
      if (!parentElf.needed || !parentElf.needed.length) return [];
      const originDir = originDirFor(parentPath);
      const parentHasRunpath = Boolean(parentElf.runpath);
      const ownRpath =
        !parentHasRunpath && parentElf.rpath
          ? expandSearchList(parentElf.rpath, originDir, libToken, sysroot)
          : null;
      const ownRunpath = parentElf.runpath
        ? expandSearchList(parentElf.runpath, originDir, libToken, sysroot)
        : [];

      const nodes = [];
      for (let i = 0; i < parentElf.needed.length; i++) {
        const needed = parentElf.needed[i];
        const res = findCandidate(needed, originDir, parentHasRunpath, ownRpath, ownRunpath);
        if (!res.found) {
          missingSet.add(needed);
          nodes.push({
            needed: needed,
            status: "missing",
            resolvedPath: null,
            source: null,
            searchedPaths: res.searched,
            soname: null,
            maxVersions: {},
            rpath: null,
            runpath: null,
            children: [],
          });
          continue;
        }

        const resolvedPath = res.found.path;
        const source = res.found.source;
        const libElf = lookupVirtualElf(resolvedPath);
        if (resolvedPath !== rootPath && !cache[resolvedPath]) {
          cache[resolvedPath] = {
            path: resolvedPath,
            source: source,
            elf: libElf,
          };
        }

        const libVersions = sortedVersionsObject(libElf.maxVersions || {});
        const hasNeeded = Boolean(libElf.needed && libElf.needed.length);

        if (activeStack.indexOf(resolvedPath) !== -1) {
          cycleCount += 1;
          nodes.push({
            needed: needed,
            status: "cycle",
            resolvedPath: resolvedPath,
            source: source,
            searchedPaths: [],
            soname: libElf.soname || null,
            maxVersions: libVersions,
            rpath: libElf.rpath || null,
            runpath: libElf.runpath || null,
            children: [],
          });
          continue;
        }

        if (expanded.has(resolvedPath)) {
          nodes.push({
            needed: needed,
            status: "seen",
            resolvedPath: resolvedPath,
            source: source,
            searchedPaths: [],
            soname: libElf.soname || null,
            maxVersions: libVersions,
            rpath: libElf.rpath || null,
            runpath: libElf.runpath || null,
            children: [],
          });
          continue;
        }

        if (depth >= maxDepth && hasNeeded) {
          depthLimitedCount += 1;
          nodes.push({
            needed: needed,
            status: "depth-limit",
            resolvedPath: resolvedPath,
            source: source,
            searchedPaths: [],
            soname: libElf.soname || null,
            maxVersions: libVersions,
            rpath: libElf.rpath || null,
            runpath: libElf.runpath || null,
            children: [],
          });
          continue;
        }

        expanded.add(resolvedPath);
        let pushedRpath = false;
        if (!libElf.runpath && libElf.rpath) {
          inheritedRpaths.push(
            expandSearchList(libElf.rpath, originDirFor(resolvedPath), libToken, sysroot)
          );
          pushedRpath = true;
        }
        activeStack.push(resolvedPath);
        const children = resolveChildren(resolvedPath, libElf, depth + 1);
        activeStack.pop();
        if (pushedRpath) inheritedRpaths.pop();

        nodes.push({
          needed: needed,
          status: "resolved",
          resolvedPath: resolvedPath,
          source: source,
          searchedPaths: [],
          soname: libElf.soname || null,
          maxVersions: libVersions,
          rpath: libElf.rpath || null,
          runpath: libElf.runpath || null,
          children: children,
        });
      }
      return nodes;
    }

    let rootChildren = [];
    if (maxDepth === 0) {
      if (rootElf.needed.length > 0) depthLimitedCount += 1;
    } else {
      rootChildren = resolveChildren(rootPath, rootElf, 1);
    }

    // Aggregate transitive ABI floor across root + unique resolved libraries
    const mergedVersions = {};
    mergeVersionsInto(mergedVersions, rootElf.maxVersions);
    let mergedHasDtRelr = Boolean(rootElf.hasDtRelr);
    const mergedAbiTagKeys = new Set();
    const mergedAbiTags = [];
    (rootElf.abiTags || []).forEach(function (t) {
      const k = t.library + "|" + t.tag;
      if (!mergedAbiTagKeys.has(k)) {
        mergedAbiTagKeys.add(k);
        mergedAbiTags.push({ library: t.library, tag: t.tag });
      }
    });

    const resolvedLibraries = Object.keys(cache)
      .sort()
      .map(function (p) {
        const entry = cache[p];
        mergeVersionsInto(mergedVersions, entry.elf.maxVersions);
        if (entry.elf.hasDtRelr) mergedHasDtRelr = true;
        (entry.elf.abiTags || []).forEach(function (t) {
          const k = t.library + "|" + t.tag;
          if (!mergedAbiTagKeys.has(k)) {
            mergedAbiTagKeys.add(k);
            mergedAbiTags.push({ library: t.library, tag: t.tag });
          }
        });
        return {
          path: entry.path,
          soname: entry.elf.soname || null,
          source: entry.source,
          maxVersions: sortedVersionsObject(entry.elf.maxVersions || {}),
          hasDtRelr: Boolean(entry.elf.hasDtRelr),
          abiTags: (entry.elf.abiTags || []).slice(),
        };
      });

    const sortedMergedVersions = sortedVersionsObject(mergedVersions);
    const distroMatrix = evaluateDistroMatrix(sortedMergedVersions, mergedHasDtRelr);
    const firstCompat = distroMatrix.find(function (d) { return d.compatible; });
    const missingLibraries = Array.from(missingSet).sort();
    const passed = missingLibraries.length === 0;

    return {
      passed: passed,
      exitCode: passed ? 0 : 1,
      rootPath: rootPath,
      rootElf: rootElf,
      rootChildren: rootChildren,
      resolvedLibraries: resolvedLibraries,
      options: {
        searchPaths: searchPaths,
        sysroot: sysroot,
        noDefaultPaths: noDefaultPaths,
        maxDepth: maxDepth,
      },
      summary: {
        uniqueResolved: resolvedLibraries.length,
        missingCount: missingLibraries.length,
        missingLibraries: missingLibraries,
        cycleCount: cycleCount,
        depthLimitedCount: depthLimitedCount,
        maxVersions: sortedMergedVersions,
        abiTags: mergedAbiTags,
        hasDtRelr: mergedHasDtRelr,
        distroMatrix: distroMatrix,
        minCompatibleDistro: firstCompat ? firstCompat.baseline.id : null,
      },
    };
  }

  function buildTreeCliCommand(tree, format) {
    const o = tree.options || {};
    const args = ["bincompat", "tree"];
    (o.searchPaths || []).forEach(function (dir) {
      args.push("--search-path", shellQuote(dir));
    });
    if (o.sysroot) {
      args.push("--sysroot", shellQuote(o.sysroot));
    }
    if (o.noDefaultPaths) {
      args.push("--no-default-paths");
    }
    if (typeof o.maxDepth === "number" && o.maxDepth !== DEFAULT_TREE_MAX_DEPTH) {
      args.push("--max-depth", String(o.maxDepth));
    }
    if (format === "json") {
      args.push("--format", "json");
    }
    args.push(shellQuote(tree.rootPath || "binary"));
    return args.join(" ");
  }

  function formatTreeNodeLine(node) {
    if (node.status === "resolved") {
      const vers = formatVersionsInline(node.maxVersions);
      return (
        node.needed +
        " => " +
        node.resolvedPath +
        " [" +
        node.source +
        "]" +
        (vers ? " (" + vers + ")" : "")
      );
    }
    if (node.status === "seen") {
      return node.needed + " => " + node.resolvedPath + " [seen]";
    }
    if (node.status === "cycle") {
      return node.needed + " => " + node.resolvedPath + " [cycle]";
    }
    if (node.status === "depth-limit") {
      return node.needed + " => " + node.resolvedPath + " [" + node.source + ", depth-limit]";
    }
    return node.needed + " => [MISSING]";
  }

  function writeAsciiTreeLines(lines, nodes, prefix) {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const isLast = i + 1 === nodes.length;
      const branch = isLast ? "`-- " : "|-- ";
      lines.push(prefix + branch + formatTreeNodeLine(node));
      if (node.children && node.children.length) {
        const childPrefix = prefix + (isLast ? "    " : "|   ");
        writeAsciiTreeLines(lines, node.children, childPrefix);
      }
    }
  }

  function renderTreeText(tree) {
    const r = tree.rootElf;
    const s = tree.summary;
    const lines = [];
    lines.push("Root Binary: " + tree.rootPath);
    lines.push(
      "ELF Format:  " +
        r.elfType +
        " (" +
        r.machine +
        ", little-endian, " +
        (r.isDynamic ? "dynamic" : "static") +
        ")"
    );
    if (r.interpreter) lines.push("Interpreter: " + r.interpreter);
    if (r.rpath) lines.push("DT_RPATH:    " + r.rpath);
    if (r.runpath) lines.push("DT_RUNPATH:  " + r.runpath);
    lines.push("");

    lines.push("Dependency Tree:");
    const rootVers = formatVersionsInline(r.maxVersions);
    lines.push(rootVers ? tree.rootPath + " (" + rootVers + ")" : tree.rootPath);
    if (!tree.rootChildren.length) {
      lines.push("  (no DT_NEEDED dependencies)");
    } else {
      writeAsciiTreeLines(lines, tree.rootChildren, "");
    }

    lines.push("");
    lines.push("Transitive ABI Summary:");
    lines.push(
      "  Unique Libraries: " +
        s.uniqueResolved +
        " resolved, " +
        s.missingCount +
        " missing, " +
        s.cycleCount +
        " cycle(s)" +
        (s.depthLimitedCount > 0 ? ", " + s.depthLimitedCount + " depth-limited" : "")
    );
    if (s.missingLibraries.length) {
      lines.push("  Missing Libraries: " + s.missingLibraries.join(", "));
    }
    const mergedVers = formatVersionsInline(s.maxVersions);
    lines.push("  Merged Max Versions: " + (mergedVers || "(none)"));
    lines.push(
      "  Min Compatible Distro: " +
        (s.minCompatibleDistro || "none (exceeds Ubuntu 26.04)")
    );
    return lines.join("\n");
  }

  function mapTreeNodeJson(node) {
    return {
      needed: node.needed,
      status: node.status,
      resolved_path: node.resolvedPath,
      source: node.source,
      soname: node.soname,
      rpath: node.rpath,
      runpath: node.runpath,
      max_versions: node.maxVersions,
      searched_paths: node.searchedPaths,
      children: (node.children || []).map(mapTreeNodeJson),
    };
  }

  function renderTreeJson(tree) {
    const r = tree.rootElf;
    const s = tree.summary;
    return JSON.stringify(
      {
        schema_version: "1",
        tool_version: TOOL_VERSION,
        command: "tree",
        passed: tree.passed,
        exit_code: tree.exitCode,
        root: {
          path: tree.rootPath,
          elf_type: r.elfType,
          machine: r.machine,
          endianness: "little-endian",
          is_dynamic: r.isDynamic,
          interpreter: r.interpreter,
          rpath: r.rpath,
          runpath: r.runpath,
          has_dt_relr: r.hasDtRelr,
          max_versions: sortedVersionsObject(r.maxVersions),
          abi_tags: r.abiTags,
        },
        tree: tree.rootChildren.map(mapTreeNodeJson),
        resolved_libraries: tree.resolvedLibraries.map(function (lib) {
          return {
            path: lib.path,
            soname: lib.soname,
            source: lib.source,
            max_versions: lib.maxVersions,
            has_dt_relr: lib.hasDtRelr,
            abi_tags: lib.abiTags,
          };
        }),
        summary: {
          unique_resolved: s.uniqueResolved,
          missing_count: s.missingCount,
          missing_libraries: s.missingLibraries,
          cycle_count: s.cycleCount,
          depth_limited_count: s.depthLimitedCount,
          max_versions: s.maxVersions,
          has_dt_relr: s.hasDtRelr,
          min_compatible_distro: s.minCompatibleDistro,
        },
      },
      null,
      2
    );
  }

  // =========================================================================
  // DSO Exports & ABI Diff Simulator (bincompat exports / diff --check-exports)
  // 1:1 port of bincompat/src/exports.rs, src/diff.rs (BC201..BC203)
  // =========================================================================

  const EXPORT_DIFF_RULES = [
    {
      id: "BC201",
      name: "RemovedExportedSymbol",
      shortDescription: "Candidate shared library removed a previously exported dynamic symbol.",
    },
    {
      id: "BC202",
      name: "ExportedVersionDefChanged",
      shortDescription:
        "Candidate shared library removed or altered an exported DT_VERDEF symbol version definition.",
    },
    {
      id: "BC203",
      name: "IncompatibleExportChange",
      shortDescription:
        "Candidate shared library changed an exported symbol's type, visibility, or default version status.",
    },
  ];

  const VALID_SYM_TYPES = ["FUNC", "OBJECT", "TLS", "IFUNC", "NOTYPE", "COMMON"];
  const VALID_SYM_BINDS = ["GLOBAL", "WEAK", "UNIQUE"];
  const VALID_SYM_VIS = ["DEFAULT", "PROTECTED", "HIDDEN", "INTERNAL"];

  const EXPORTS_DIFF_PRESETS = [
    {
      id: "safe-minor",
      label: "Safe Minor Release (+exports)",
      note: "Preserves LIBCODEC_1.0 and adds LIBCODEC_1.1 -> LIBCODEC_1.0 with 2 new symbols (PASS, exit 0)",
      baselinePath: "dist/libcodec.so.1.0",
      candidatePath: "dist/libcodec.so.1.1",
      baselineSpec: [
        "SONAME: libcodec.so.1",
        "VERDEF: libcodec.so.1 [BASE]",
        "VERDEF: LIBCODEC_1.0",
        "SYM: codec_open@@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 128",
        "SYM: codec_decode@@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 416",
        "SYM: codec_close@@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 64",
        "SYM: codec_abi_version@@LIBCODEC_1.0 OBJECT GLOBAL DEFAULT 4",
      ].join("\n"),
      candidateSpec: [
        "SONAME: libcodec.so.1",
        "VERDEF: libcodec.so.1 [BASE]",
        "VERDEF: LIBCODEC_1.0",
        "VERDEF: LIBCODEC_1.1 -> LIBCODEC_1.0",
        "SYM: codec_open@@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 128",
        "SYM: codec_decode@@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 416",
        "SYM: codec_close@@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 64",
        "SYM: codec_abi_version@@LIBCODEC_1.0 OBJECT GLOBAL DEFAULT 4",
        "SYM: codec_decode_batch@@LIBCODEC_1.1 FUNC GLOBAL DEFAULT 512",
        "SYM: codec_set_threads@@LIBCODEC_1.1 FUNC GLOBAL DEFAULT 48",
      ].join("\n"),
    },
    {
      id: "breaking-removal",
      label: "Breaking Removal (BC201/BC202)",
      note: "Deletes LIBCODEC_1.1 node, reparents LIBCODEC_1.2, and drops 2 exported symbols (FAIL, BC201 + BC202)",
      baselinePath: "dist/libcodec.so.1.1",
      candidatePath: "dist/libcodec.so.1.2",
      baselineSpec: [
        "SONAME: libcodec.so.1",
        "VERDEF: libcodec.so.1 [BASE]",
        "VERDEF: LIBCODEC_1.0",
        "VERDEF: LIBCODEC_1.1 -> LIBCODEC_1.0",
        "VERDEF: LIBCODEC_1.2 -> LIBCODEC_1.1",
        "SYM: codec_legacy_parse@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 96",
        "SYM: codec_open@@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 128",
        "SYM: codec_decode@@LIBCODEC_1.1 FUNC GLOBAL DEFAULT 416",
        "SYM: codec_close@@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 64",
      ].join("\n"),
      candidateSpec: [
        "SONAME: libcodec.so.1",
        "VERDEF: libcodec.so.1 [BASE]",
        "VERDEF: LIBCODEC_1.0",
        "VERDEF: LIBCODEC_1.2 -> LIBCODEC_1.0",
        "SYM: codec_open@@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 128",
        "SYM: codec_close@@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 64",
      ].join("\n"),
    },
    {
      id: "default-demotion-type-flip",
      label: "Default Demotion & Type Flip (BC203)",
      note: "Demotes @@LIBCODEC_1.0 to hidden @LIBCODEC_1.0, flips OBJECT -> FUNC, and changes DEFAULT -> PROTECTED (FAIL, BC203)",
      baselinePath: "dist/libcodec.so.1.1",
      candidatePath: "dist/libcodec.so.1.2",
      baselineSpec: [
        "SONAME: libcodec.so.1",
        "VERDEF: libcodec.so.1 [BASE]",
        "VERDEF: LIBCODEC_1.0",
        "SYM: codec_decode@@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 416",
        "SYM: codec_flags@@LIBCODEC_1.0 OBJECT GLOBAL DEFAULT 8",
        "SYM: codec_open@@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 128",
      ].join("\n"),
      candidateSpec: [
        "SONAME: libcodec.so.1",
        "VERDEF: libcodec.so.1 [BASE]",
        "VERDEF: LIBCODEC_1.0",
        "VERDEF: LIBCODEC_1.2 -> LIBCODEC_1.0",
        "SYM: codec_decode@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 416",
        "SYM: codec_decode@@LIBCODEC_1.2 FUNC GLOBAL DEFAULT 448",
        "SYM: codec_flags@@LIBCODEC_1.0 FUNC GLOBAL DEFAULT 64",
        "SYM: codec_open@@LIBCODEC_1.0 FUNC GLOBAL PROTECTED 128",
      ].join("\n"),
    },
  ];

  function formatQualifiedExport(sym) {
    if (sym && sym.version) {
      return sym.name + (sym.isDefaultVersion ? "@@" : "@") + sym.version;
    }
    return String((sym && sym.name) || "");
  }

  function parseExportsSpec(text) {
    const lines = String(text || "").split(/\r?\n/);
    let soname = null;
    const verdefs = [];
    const exportedSymbols = [];

    for (let idx = 0; idx < lines.length; idx++) {
      const lineNo = idx + 1;
      const raw = lines[idx].trim();
      if (!raw || raw.startsWith("#")) continue;

      if (raw.startsWith("SONAME:")) {
        soname = raw.slice(7).trim() || null;
        continue;
      }

      if (raw.startsWith("VERDEF:")) {
        let body = raw.slice(7).trim();
        if (!body) {
          return { error: "Line " + lineNo + ": empty VERDEF directive." };
        }
        let isBase = false;
        let isWeak = false;
        body = body.replace(/\[([^\]]+)\]/g, function (_m, inner) {
          inner.split(/[,\s]+/).forEach(function (flag) {
            const up = flag.trim().toUpperCase();
            if (up === "BASE") isBase = true;
            if (up === "WEAK") isWeak = true;
          });
          return "";
        }).trim();

        const arrowIdx = body.indexOf("->");
        let name = body;
        let parents = [];
        if (arrowIdx !== -1) {
          name = body.slice(0, arrowIdx).trim();
          const parentPart = body.slice(arrowIdx + 2).trim();
          if (parentPart) {
            parents = parentPart
              .split(",")
              .map(function (p) { return p.trim(); })
              .filter(Boolean);
          }
        }
        if (!name) {
          return { error: "Line " + lineNo + ": missing version name in VERDEF." };
        }
        verdefs.push({
          index: verdefs.length + 1,
          name: name,
          parents: parents,
          isBase: isBase,
          isWeak: isWeak,
        });
        continue;
      }

      if (raw.startsWith("SYM:")) {
        const body = raw.slice(4).trim();
        if (!body) {
          return { error: "Line " + lineNo + ": empty SYM directive." };
        }
        const parts = body.split(/\s+/);
        const rawSym = parts[0];
        let name = rawSym;
        let version = null;
        let isDefaultVersion = true;
        const ddIdx = rawSym.indexOf("@@");
        const singleIdx = rawSym.indexOf("@");
        if (ddIdx !== -1) {
          name = rawSym.slice(0, ddIdx);
          version = rawSym.slice(ddIdx + 2);
          isDefaultVersion = true;
        } else if (singleIdx !== -1) {
          name = rawSym.slice(0, singleIdx);
          version = rawSym.slice(singleIdx + 1);
          isDefaultVersion = false;
        }
        if (!name || (version !== null && !version.length)) {
          return {
            error: "Line " + lineNo + ": malformed symbol specifier '" + rawSym + "'.",
          };
        }

        const symType = parts[1] ? parts[1].toUpperCase() : "FUNC";
        const binding = parts[2] ? parts[2].toUpperCase() : "GLOBAL";
        const visibility = parts[3] ? parts[3].toUpperCase() : "DEFAULT";
        const sizeStr = parts[4] !== undefined ? parts[4] : "0";
        if (VALID_SYM_TYPES.indexOf(symType) === -1) {
          return {
            error:
              "Line " +
              lineNo +
              ": unknown symbol type '" +
              symType +
              "' (expected FUNC, OBJECT, TLS, IFUNC, NOTYPE, or COMMON).",
          };
        }
        if (VALID_SYM_BINDS.indexOf(binding) === -1) {
          return {
            error:
              "Line " +
              lineNo +
              ": unknown symbol binding '" +
              binding +
              "' (expected GLOBAL, WEAK, or UNIQUE).",
          };
        }
        if (VALID_SYM_VIS.indexOf(visibility) === -1) {
          return {
            error:
              "Line " +
              lineNo +
              ": unknown symbol visibility '" +
              visibility +
              "' (expected DEFAULT, PROTECTED, HIDDEN, or INTERNAL).",
          };
        }
        if (!/^[0-9]+$/.test(sizeStr)) {
          return {
            error: "Line " + lineNo + ": invalid symbol size '" + sizeStr + "'.",
          };
        }
        exportedSymbols.push({
          name: name,
          version: version,
          isDefaultVersion: version ? isDefaultVersion : true,
          symType: symType,
          binding: binding,
          visibility: visibility,
          size: Number(sizeStr),
        });
        continue;
      }

      return {
        error:
          "Line " +
          lineNo +
          ": expected SONAME:, VERDEF:, or SYM: directive (got '" +
          raw.slice(0, 32) +
          "').",
      };
    }

    return {
      error: null,
      soname: soname,
      verdefs: verdefs,
      exportedSymbols: exportedSymbols,
    };
  }

  function arraysEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function exportSymKey(sym) {
    return sym.name + "\u0000" + (sym.version || "");
  }

  function diffExportedAbi(baselineInput, candidateInput, opts) {
    const o = opts || {};
    const baseline =
      typeof baselineInput === "string" ? parseExportsSpec(baselineInput) : baselineInput;
    if (!baseline || baseline.error) {
      return { error: "Old DSO parse error: " + ((baseline && baseline.error) || "invalid input") };
    }
    const candidate =
      typeof candidateInput === "string" ? parseExportsSpec(candidateInput) : candidateInput;
    if (!candidate || candidate.error) {
      return { error: "New DSO parse error: " + ((candidate && candidate.error) || "invalid input") };
    }

    const regressions = [];
    const improvements = {
      addedVerdefs: [],
      addedExports: [],
    };

    // 1. Compare non-base DT_VERDEF nodes (BC202)
    const baseDefs = {};
    (baseline.verdefs || []).forEach(function (vd) {
      if (!vd.isBase) baseDefs[vd.name] = vd;
    });
    const candDefs = {};
    (candidate.verdefs || []).forEach(function (vd) {
      if (!vd.isBase) candDefs[vd.name] = vd;
    });

    Object.keys(baseDefs)
      .sort()
      .forEach(function (verName) {
        const baseVd = baseDefs[verName];
        const candVd = candDefs[verName];
        if (!candVd) {
          const detail = "removed version definition node";
          regressions.push({
            ruleId: "BC202",
            kind: "exported_version_def_changed",
            version: verName,
            detail: detail,
            message: "exported version " + verName + ": " + detail,
          });
        } else if (!arraysEqual(baseVd.parents || [], candVd.parents || [])) {
          const before = baseVd.parents && baseVd.parents.length ? baseVd.parents.join(", ") : "none";
          const after = candVd.parents && candVd.parents.length ? candVd.parents.join(", ") : "none";
          const detail = "parent version inheritance changed (" + before + " -> " + after + ")";
          regressions.push({
            ruleId: "BC202",
            kind: "exported_version_def_changed",
            version: verName,
            detail: detail,
            message: "exported version " + verName + ": " + detail,
          });
        }
      });

    Object.keys(candDefs)
      .sort()
      .forEach(function (verName) {
        if (!baseDefs[verName]) {
          improvements.addedVerdefs.push(verName);
        }
      });

    // 2. Compare exported symbols keyed by (name, version) (BC201, BC203)
    const baseSyms = {};
    (baseline.exportedSymbols || []).forEach(function (sym) {
      baseSyms[exportSymKey(sym)] = sym;
    });
    const candSyms = {};
    (candidate.exportedSymbols || []).forEach(function (sym) {
      candSyms[exportSymKey(sym)] = sym;
    });

    Object.keys(baseSyms)
      .sort()
      .forEach(function (key) {
        const baseSym = baseSyms[key];
        const candSym = candSyms[key];
        const baseQual = formatQualifiedExport(baseSym);
        if (!candSym) {
          regressions.push({
            ruleId: "BC201",
            kind: "removed_exported_symbol",
            symbol: baseQual,
            message: "removed exported symbol: " + baseQual,
          });
          return;
        }
        if (baseSym.symType !== candSym.symType) {
          const detail = "symbol type changed (" + baseSym.symType + " -> " + candSym.symType + ")";
          regressions.push({
            ruleId: "BC203",
            kind: "incompatible_export_change",
            symbol: baseQual,
            detail: detail,
            message: "exported symbol " + baseQual + ": " + detail,
          });
        }
        if (baseSym.visibility !== candSym.visibility) {
          const detail =
            "symbol visibility changed (" + baseSym.visibility + " -> " + candSym.visibility + ")";
          regressions.push({
            ruleId: "BC203",
            kind: "incompatible_export_change",
            symbol: baseQual,
            detail: detail,
            message: "exported symbol " + baseQual + ": " + detail,
          });
        }
        if (baseSym.version && baseSym.isDefaultVersion && !candSym.isDefaultVersion) {
          const candQual = formatQualifiedExport(candSym);
          const detail =
            "default version demoted to hidden compatibility symbol (" +
            baseQual +
            " -> " +
            candQual +
            ")";
          regressions.push({
            ruleId: "BC203",
            kind: "incompatible_export_change",
            symbol: baseQual,
            detail: detail,
            message: "exported symbol " + baseQual + ": " + detail,
          });
        }
      });

    Object.keys(candSyms)
      .sort()
      .forEach(function (key) {
        if (!baseSyms[key]) {
          improvements.addedExports.push(formatQualifiedExport(candSyms[key]));
        }
      });

    const passed = regressions.length === 0;
    return {
      error: null,
      passed: passed,
      exitCode: passed ? 0 : 1,
      baselinePath: o.baselinePath || "old/libfoo.so.1",
      candidatePath: o.candidatePath || "new/libfoo.so.1",
      baseline: baseline,
      candidate: candidate,
      regressions: regressions,
      improvements: improvements,
    };
  }

  function buildExportsDiffCliCommand(result, format) {
    const args = ["bincompat", "diff", "--check-exports"];
    if (format === "json") {
      args.push("--format", "json");
    }
    args.push(shellQuote(result.baselinePath || "old/libfoo.so.1"));
    args.push(shellQuote(result.candidatePath || "new/libfoo.so.1"));
    return args.join(" ");
  }

  function renderExportsDiffText(result) {
    const lines = [];
    lines.push("bincompat diff: " + result.baselinePath + " -> " + result.candidatePath);
    if (result.passed) {
      lines.push("Diff Status: PASS (regressions: 0)");
    } else {
      lines.push("Diff Status: FAIL (regressions: " + result.regressions.length + ")");
      lines.push("");
      lines.push("Regressions:");
      result.regressions.forEach(function (reg) {
        if (reg.ruleId === "BC201") {
          lines.push("  [" + reg.ruleId + "] [EXPORT] removed exported symbol: " + reg.symbol);
        } else if (reg.ruleId === "BC202") {
          lines.push("  [" + reg.ruleId + "] [VERDEF] " + reg.version + ": " + reg.detail);
        } else {
          lines.push("  [" + reg.ruleId + "] [EXPORT] " + reg.symbol + ": " + reg.detail);
        }
      });
    }

    const imp = result.improvements;
    if (imp.addedVerdefs.length || imp.addedExports.length) {
      lines.push("");
      lines.push("Improvements:");
      imp.addedVerdefs.forEach(function (ver) {
        lines.push("  [VERDEF] added version definition: " + ver);
      });
      imp.addedExports.forEach(function (sym) {
        lines.push("  [EXPORT] added exported symbol: " + sym);
      });
    }

    const cand = result.candidate;
    if (cand && cand.verdefs && cand.verdefs.length) {
      lines.push("");
      lines.push("Candidate Version Definitions (DT_VERDEF):");
      cand.verdefs.forEach(function (vd) {
        const flags = [];
        if (vd.isBase) flags.push("BASE");
        if (vd.isWeak) flags.push("WEAK");
        const flagStr = flags.length ? " [" + flags.join(", ") + "]" : "";
        const parentStr = vd.parents && vd.parents.length ? " -> " + vd.parents.join(", ") : "";
        const idxStr = String(vd.index).padStart(2, " ");
        lines.push("  [" + idxStr + "] " + vd.name + parentStr + flagStr);
      });
    }

    return lines.join("\n");
  }

  function renderExportsDiffJson(result) {
    return JSON.stringify(
      {
        schema_version: "1",
        tool_version: TOOL_VERSION,
        command: "diff",
        check_exports: true,
        baseline: result.baselinePath,
        candidate: result.candidatePath,
        passed: result.passed,
        exit_code: result.exitCode,
        regressions: result.regressions.map(function (reg) {
          const out = { rule_id: reg.ruleId, kind: reg.kind };
          if (reg.symbol !== undefined) out.symbol = reg.symbol;
          if (reg.version !== undefined) out.version = reg.version;
          if (reg.detail !== undefined) out.detail = reg.detail;
          out.message = reg.message;
          return out;
        }),
        improvements: {
          added_verdefs: result.improvements.addedVerdefs,
          added_exports: result.improvements.addedExports,
        },
        candidate_exports: {
          soname: result.candidate.soname,
          verdef_count: result.candidate.verdefs.filter(function (v) { return !v.isBase; }).length,
          exported_count: result.candidate.exportedSymbols.length,
        },
      },
      null,
      2
    );
  }

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", function () {
      // ----- Mode tabs (Policy Gate / Dependency Tree / DSO Exports & ABI Diff) -----
      const tabPolicy = document.getElementById("bc-tab-policy");
      const tabTree = document.getElementById("bc-tab-tree");
      const tabExports = document.getElementById("bc-tab-exports");
      const panelPolicy = document.getElementById("bc-panel-policy");
      const panelTree = document.getElementById("bc-panel-tree");
      const panelExports = document.getElementById("bc-panel-exports");

      const modeTabs = [
        { mode: "policy", tab: tabPolicy, panel: panelPolicy },
        { mode: "tree", tab: tabTree, panel: panelTree },
        { mode: "exports", tab: tabExports, panel: panelExports },
      ].filter(function (entry) {
        return Boolean(entry.tab && entry.panel);
      });

      function activateMode(mode, focusTab) {
        modeTabs.forEach(function (entry) {
          const active = entry.mode === mode;
          entry.tab.setAttribute("aria-selected", active ? "true" : "false");
          entry.tab.setAttribute("tabindex", active ? "0" : "-1");
          entry.panel.hidden = !active;
          if (active && focusTab && typeof entry.tab.focus === "function") {
            entry.tab.focus();
          }
        });
      }

      modeTabs.forEach(function (entry, idx) {
        entry.tab.addEventListener("click", function () {
          activateMode(entry.mode, false);
        });
        entry.tab.addEventListener("keydown", function (ev) {
          if (!ev || !ev.key) return;
          let nextIdx = -1;
          if (ev.key === "ArrowRight") nextIdx = (idx + 1) % modeTabs.length;
          else if (ev.key === "ArrowLeft") nextIdx = (idx - 1 + modeTabs.length) % modeTabs.length;
          else if (ev.key === "Home") nextIdx = 0;
          else if (ev.key === "End") nextIdx = modeTabs.length - 1;
          if (nextIdx !== -1) {
            if (typeof ev.preventDefault === "function") ev.preventDefault();
            activateMode(modeTabs[nextIdx].mode, true);
          }
        });
      });

      // ----- Mode 1: Policy Gate (BC001..BC016) -----
      const presetsEl = document.getElementById("bc-presets");
      const targetSelect = document.getElementById("bc-target-select");
      const maxIsaSelect = document.getElementById("bc-max-x86-isa");
      const forbidInput = document.getElementById("bc-forbid-needed");
      const allowInput = document.getElementById("bc-allow-needed");
      const allowSymbolInput = document.getElementById("bc-allow-symbol");
      const reqPie = document.getElementById("bc-req-pie");
      const reqRelro = document.getElementById("bc-req-relro");
      const reqNx = document.getElementById("bc-req-nx");
      const reqCanary = document.getElementById("bc-req-canary");
      const forbidRpath = document.getElementById("bc-forbid-rpath");
      const reqFortify = document.getElementById("bc-req-fortify");
      const forbidTextrel = document.getElementById("bc-forbid-textrel");
      const reqCet = document.getElementById("bc-req-cet");
      const reqBti = document.getElementById("bc-req-bti");
      const reqPac = document.getElementById("bc-req-pac");
      const ignoreWeak = document.getElementById("bc-ignore-weak");
      const formatGroup = document.getElementById("bc-format-group");
      const outBinary = document.getElementById("bc-binary");
      const outVerdict = document.getElementById("bc-verdict");
      const outDiag = document.getElementById("bc-diagnostics");
      const outSuppressed = document.getElementById("bc-suppressed");
      const outCli = document.getElementById("bc-cli-cmd");
      const outCode = document.getElementById("bc-output-code");

      if (presetsEl && targetSelect && outVerdict && outCode) {
        let activePreset = PRESETS[0];
        let activeFormat = "text";

        function runSim() {
          const res = evaluatePolicy(activePreset, {
            target: targetSelect.value,
            maxX86Isa: maxIsaSelect ? maxIsaSelect.value : "",
            forbidNeeded: forbidInput ? forbidInput.value : "",
            allowNeeded: allowInput ? allowInput.value : "",
            allowSymbols: allowSymbolInput ? allowSymbolInput.value : "",
            ignoreWeakSymbols: ignoreWeak ? ignoreWeak.checked : false,
            requirePie: reqPie ? reqPie.checked : false,
            minRelro: reqRelro && reqRelro.checked ? "full" : null,
            requireNx: reqNx ? reqNx.checked : false,
            requireCanary: reqCanary ? reqCanary.checked : false,
            forbidRpath: forbidRpath ? forbidRpath.checked : false,
            requireFortify: reqFortify ? reqFortify.checked : false,
            forbidTextrel: forbidTextrel ? forbidTextrel.checked : false,
            requireCet: reqCet ? reqCet.checked : false,
            requireBti: reqBti ? reqBti.checked : false,
            requirePac: reqPac ? reqPac.checked : false,
          });

          if (outBinary) {
            outBinary.textContent = summarizeProfile(activePreset);
          }
          outVerdict.textContent = res.passed
            ? "PASS (exit 0) under --target " + res.target
            : "FAIL (exit 1, " +
              res.violations.length +
              (res.violations.length === 1 ? " violation" : " violations") +
              ") under --target " +
              res.target;
          outVerdict.className = res.passed ? "policy-ok" : "policy-block";

          if (outDiag) {
            if (res.passed) {
              outDiag.textContent =
                "None (all enabled compatibility, hardening, and GNU property checks passed).";
            } else {
              outDiag.textContent = res.violations
                .map(function (v) { return v.ruleId + " (" + v.kind + ")"; })
                .join(", ");
            }
          }

          if (outSuppressed) {
            if (res.suppressedSymbols.length > 0) {
              outSuppressed.textContent =
                res.suppressedSymbols.length + " waived: " + res.suppressedSymbols.join(", ");
            } else if (res.invalidAllowSymbols.length > 0) {
              outSuppressed.textContent =
                "None (ignored malformed --allow-symbol: " +
                res.invalidAllowSymbols.join(", ") +
                ")";
            } else {
              outSuppressed.textContent = "None";
            }
          }

          if (outCli) {
            outCli.textContent = buildCliCommand(res, activeFormat);
          }

          if (activeFormat === "json") {
            outCode.textContent = renderCheckJson(res);
          } else if (activeFormat === "sarif") {
            outCode.textContent = renderCheckSarif(res);
          } else {
            outCode.textContent = renderCheckText(res);
          }
        }

        PRESETS.forEach(function (preset, idx) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "preset-btn";
          btn.textContent = preset.label;
          btn.title = preset.note;
          btn.setAttribute("aria-pressed", idx === 0 ? "true" : "false");
          btn.addEventListener("click", function () {
            activePreset = preset;
            presetsEl.querySelectorAll(".preset-btn").forEach(function (b) {
              b.setAttribute("aria-pressed", b === btn ? "true" : "false");
            });
            runSim();
          });
          presetsEl.appendChild(btn);
        });

        if (formatGroup) {
          const fmtBtns = formatGroup.querySelectorAll("[data-bc-format]");
          fmtBtns.forEach(function (btn) {
            btn.addEventListener("click", function () {
              activeFormat = btn.getAttribute("data-bc-format") || "text";
              fmtBtns.forEach(function (b) {
                b.setAttribute("aria-pressed", b === btn ? "true" : "false");
              });
              runSim();
            });
          });
        }

        [
          targetSelect,
          maxIsaSelect,
          reqPie,
          reqRelro,
          reqNx,
          reqCanary,
          forbidRpath,
          reqFortify,
          forbidTextrel,
          reqCet,
          reqBti,
          reqPac,
          ignoreWeak,
        ]
          .filter(Boolean)
          .forEach(function (el) {
            el.addEventListener("change", runSim);
          });

        [forbidInput, allowInput, allowSymbolInput].filter(Boolean).forEach(function (el) {
          el.addEventListener("input", runSim);
        });

        runSim();
      }

      // ----- Mode 2: Dependency Tree (bincompat tree) -----
      const treePresetsEl = document.getElementById("bc-t-presets");
      const treeRpathInput = document.getElementById("bc-t-rpath");
      const treeRunpathInput = document.getElementById("bc-t-runpath");
      const treeSearchInput = document.getElementById("bc-t-search-path");
      const treeSysrootInput = document.getElementById("bc-t-sysroot");
      const treeNoDefault = document.getElementById("bc-t-no-default");
      const treeFormatGroup = document.getElementById("bc-t-format-group");
      const treeHintEl = document.getElementById("bc-t-hint");
      const treeStatusEl = document.getElementById("bc-t-status");
      const treeFloorEl = document.getElementById("bc-t-floor");
      const treeCliEl = document.getElementById("bc-t-cli-cmd");
      const treeCodeEl = document.getElementById("bc-t-output-code");

      if (treePresetsEl && treeStatusEl && treeCodeEl) {
        let activeTreePreset = TREE_PRESETS[0];
        let activeTreeFormat = "text";

        function loadTreePreset(preset) {
          activeTreePreset = preset;
          if (treeRpathInput) treeRpathInput.value = preset.rootElf.rpath || "";
          if (treeRunpathInput) treeRunpathInput.value = preset.rootElf.runpath || "";
          if (treeSearchInput) treeSearchInput.value = preset.defaultSearchPath || "";
          if (treeSysrootInput) treeSysrootInput.value = preset.defaultSysroot || "";
          if (treeNoDefault) treeNoDefault.checked = Boolean(preset.defaultNoDefaultPaths);
          if (treeHintEl) treeHintEl.textContent = preset.hint || "";
          runTreeSim();
        }

        function runTreeSim() {
          const res = resolveDependencyTree(activeTreePreset, {
            rpathOverride: treeRpathInput ? treeRpathInput.value : undefined,
            runpathOverride: treeRunpathInput ? treeRunpathInput.value : undefined,
            searchPaths: treeSearchInput ? treeSearchInput.value : "",
            sysroot: treeSysrootInput ? treeSysrootInput.value : "",
            noDefaultPaths: treeNoDefault ? treeNoDefault.checked : false,
          });
          const s = res.summary;

          treeStatusEl.textContent = res.passed
            ? "PASS (exit 0): " +
              s.uniqueResolved +
              " resolved, 0 missing, " +
              s.cycleCount +
              " cycle(s)"
            : "FAIL (exit 1): " +
              s.missingCount +
              " missing (" +
              s.missingLibraries.join(", ") +
              "), " +
              s.uniqueResolved +
              " resolved";
          treeStatusEl.className = res.passed
            ? s.cycleCount > 0
              ? "policy-warn"
              : "policy-ok"
            : "policy-block";

          if (treeFloorEl) {
            const vers = formatVersionsInline(s.maxVersions) || "(none)";
            treeFloorEl.textContent =
              vers +
              (s.minCompatibleDistro ? " (min baseline: " + s.minCompatibleDistro + ")" : "");
          }
          if (treeCliEl) {
            treeCliEl.textContent = buildTreeCliCommand(res, activeTreeFormat);
          }
          treeCodeEl.textContent =
            activeTreeFormat === "json" ? renderTreeJson(res) : renderTreeText(res);
        }

        TREE_PRESETS.forEach(function (preset, idx) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "preset-btn";
          btn.textContent = preset.label;
          btn.title = preset.note;
          btn.setAttribute("aria-pressed", idx === 0 ? "true" : "false");
          btn.addEventListener("click", function () {
            treePresetsEl.querySelectorAll(".preset-btn").forEach(function (b) {
              b.setAttribute("aria-pressed", b === btn ? "true" : "false");
            });
            loadTreePreset(preset);
          });
          treePresetsEl.appendChild(btn);
        });

        if (treeFormatGroup) {
          const fmtBtns = treeFormatGroup.querySelectorAll("[data-bc-tree-format]");
          fmtBtns.forEach(function (btn) {
            btn.addEventListener("click", function () {
              activeTreeFormat = btn.getAttribute("data-bc-tree-format") || "text";
              fmtBtns.forEach(function (b) {
                b.setAttribute("aria-pressed", b === btn ? "true" : "false");
              });
              runTreeSim();
            });
          });
        }

        [treeRpathInput, treeRunpathInput, treeSearchInput, treeSysrootInput]
          .filter(Boolean)
          .forEach(function (el) {
            el.addEventListener("input", runTreeSim);
          });
        if (treeNoDefault) {
          treeNoDefault.addEventListener("change", runTreeSim);
        }

        loadTreePreset(TREE_PRESETS[0]);
      }

      // ----- Mode 3: DSO Exports & ABI Diff (BC201..BC203) -----
      const expPresetsEl = document.getElementById("bc-e-presets");
      const expOldInput = document.getElementById("bc-e-old");
      const expNewInput = document.getElementById("bc-e-new");
      const expFormatGroup = document.getElementById("bc-e-format-group");
      const expVerdictEl = document.getElementById("bc-e-verdict");
      const expRulesEl = document.getElementById("bc-e-rules");
      const expCliEl = document.getElementById("bc-e-cli-cmd");
      const expCodeEl = document.getElementById("bc-e-output-code");

      if (expPresetsEl && expOldInput && expNewInput && expVerdictEl && expCodeEl) {
        let activeExpPreset = EXPORTS_DIFF_PRESETS[0];
        let activeExpFormat = "text";

        function loadExpPreset(preset) {
          activeExpPreset = preset;
          expOldInput.value = preset.baselineSpec;
          expNewInput.value = preset.candidateSpec;
          runExportsSim();
        }

        function runExportsSim() {
          const res = diffExportedAbi(expOldInput.value, expNewInput.value, {
            baselinePath: activeExpPreset.baselinePath,
            candidatePath: activeExpPreset.candidatePath,
          });
          if (res.error) {
            expVerdictEl.textContent = "Parse error: " + res.error;
            expVerdictEl.className = "policy-block";
            if (expRulesEl) expRulesEl.textContent = "Fix DSO spec syntax to evaluate BC201..BC203.";
            if (expCliEl) {
              expCliEl.textContent = buildExportsDiffCliCommand(
                {
                  baselinePath: activeExpPreset.baselinePath,
                  candidatePath: activeExpPreset.candidatePath,
                },
                activeExpFormat
              );
            }
            expCodeEl.textContent = res.error;
            return;
          }

          expVerdictEl.textContent = res.passed
            ? "PASS (exit 0): 0 ABI breaks (+" +
              res.improvements.addedVerdefs.length +
              " verdef, +" +
              res.improvements.addedExports.length +
              " exports)"
            : "FAIL (exit 1): " +
              res.regressions.length +
              (res.regressions.length === 1 ? " ABI break" : " ABI breaks");
          expVerdictEl.className = res.passed ? "policy-ok" : "policy-block";

          if (expRulesEl) {
            if (res.passed) {
              expRulesEl.textContent = "None (backward-compatible DSO export update).";
            } else {
              expRulesEl.textContent = res.regressions
                .map(function (r) {
                  return r.ruleId + " (" + (r.symbol || r.version) + ")";
                })
                .join(", ");
            }
          }

          if (expCliEl) {
            expCliEl.textContent = buildExportsDiffCliCommand(res, activeExpFormat);
          }

          expCodeEl.textContent =
            activeExpFormat === "json" ? renderExportsDiffJson(res) : renderExportsDiffText(res);
        }

        EXPORTS_DIFF_PRESETS.forEach(function (preset, idx) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "preset-btn";
          btn.textContent = preset.label;
          btn.title = preset.note;
          btn.setAttribute("aria-pressed", idx === 0 ? "true" : "false");
          btn.addEventListener("click", function () {
            expPresetsEl.querySelectorAll(".preset-btn").forEach(function (b) {
              b.setAttribute("aria-pressed", b === btn ? "true" : "false");
            });
            loadExpPreset(preset);
          });
          expPresetsEl.appendChild(btn);
        });

        if (expFormatGroup) {
          const fmtBtns = expFormatGroup.querySelectorAll("[data-bc-exp-format]");
          fmtBtns.forEach(function (btn) {
            btn.addEventListener("click", function () {
              activeExpFormat = btn.getAttribute("data-bc-exp-format") || "text";
              fmtBtns.forEach(function (b) {
                b.setAttribute("aria-pressed", b === btn ? "true" : "false");
              });
              runExportsSim();
            });
          });
        }

        [expOldInput, expNewInput].forEach(function (el) {
          el.addEventListener("input", runExportsSim);
        });

        loadExpPreset(EXPORTS_DIFF_PRESETS[0]);
      }
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      TOOL_VERSION: TOOL_VERSION,
      DISTRO_BASELINES: DISTRO_BASELINES,
      CHECK_SARIF_RULES: CHECK_SARIF_RULES,
      EXPORT_DIFF_RULES: EXPORT_DIFF_RULES,
      PRESETS: PRESETS,
      TREE_PRESETS: TREE_PRESETS,
      EXPORTS_DIFF_PRESETS: EXPORTS_DIFF_PRESETS,
      parseVersion: parseVersion,
      compareVersions: compareVersions,
      parseVersionTag: parseVersionTag,
      parseX86IsaLevel: parseX86IsaLevel,
      normalizeMachine: normalizeMachine,
      normalizeGnuProperties: normalizeGnuProperties,
      gnuPropertiesX86IsaLevel: gnuPropertiesX86IsaLevel,
      gnuPropertiesHasCet: gnuPropertiesHasCet,
      gnuPropertiesLabel: gnuPropertiesLabel,
      validateAllowSymbolSpec: validateAllowSymbolSpec,
      wildcardMatch: wildcardMatch,
      symbolRuleMatches: symbolRuleMatches,
      isMuslTargetSpec: isMuslTargetSpec,
      lookupDistro: lookupDistro,
      lookupTarget: lookupTarget,
      sonameMatches: sonameMatches,
      evaluatePolicy: evaluatePolicy,
      buildCliCommand: buildCliCommand,
      renderCheckText: renderCheckText,
      renderCheckJson: renderCheckJson,
      renderCheckSarif: renderCheckSarif,
      summarizeProfile: summarizeProfile,
      normalizePosixPath: normalizePosixPath,
      originDirFor: originDirFor,
      libDirToken: libDirToken,
      expandElfTokens: expandElfTokens,
      rebaseUnderSysroot: rebaseUnderSysroot,
      expandSearchList: expandSearchList,
      defaultSystemDirs: defaultSystemDirs,
      resolveDependencyTree: resolveDependencyTree,
      buildTreeCliCommand: buildTreeCliCommand,
      renderTreeText: renderTreeText,
      renderTreeJson: renderTreeJson,
      formatQualifiedExport: formatQualifiedExport,
      parseExportsSpec: parseExportsSpec,
      diffExportedAbi: diffExportedAbi,
      buildExportsDiffCliCommand: buildExportsDiffCliCommand,
      renderExportsDiffText: renderExportsDiffText,
      renderExportsDiffJson: renderExportsDiffJson,
    };
  }
})();

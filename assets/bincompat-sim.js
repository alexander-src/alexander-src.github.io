/**
 * Client-side bincompat v0.4.0 ELF64 compatibility and hardening policy simulator.
 * Mirrors bincompat's Rust src/elf.rs, src/version.rs, src/distro.rs, src/policy.rs,
 * and src/report.rs (BC001..BC016 rules, PT_GNU_PROPERTY CET/BTI/PAC/x86-64 ISA notes,
 * symbol suppressions, 14 glibc distro baselines + alpine/musl, Text/JSON/SARIF 2.1.0).
 */
(function () {
  "use strict";

  const TOOL_VERSION = "0.4.0";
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

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", function () {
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

      if (!presetsEl || !targetSelect || !outVerdict || !outCode) return;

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
            outDiag.textContent = "None (all enabled compatibility, hardening, and GNU property checks passed).";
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
              "None (ignored malformed --allow-symbol: " + res.invalidAllowSymbols.join(", ") + ")";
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
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      TOOL_VERSION: TOOL_VERSION,
      DISTRO_BASELINES: DISTRO_BASELINES,
      CHECK_SARIF_RULES: CHECK_SARIF_RULES,
      PRESETS: PRESETS,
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
    };
  }
})();

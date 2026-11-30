/**
 * Client-side bincompat v0.3.0 ELF64 compatibility and hardening policy simulator.
 * Mirrors bincompat's Rust src/version.rs, src/distro.rs, src/policy.rs, and src/report.rs
 * (BC001..BC012 rules, 14 glibc distro baselines + alpine/musl, Text/JSON/SARIF 2.1.0).
 */
(function () {
  "use strict";

  const TOOL_VERSION = "0.3.0";
  const TOOL_INFO_URI = "https://github.com/alexander-src/bincompat";
  const SARIF_SCHEMA_URI = "https://json.schemastore.org/sarif-2.1.0.json";
  const U32_MAX = 4294967295;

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
  ];

  const PRESETS = [
    {
      id: "ubuntu24-cpp",
      label: "Ubuntu 24.04 C++ Release",
      note: "glibc 2.38, GLIBCXX 3.4.32, DT_RELR, libssl.so.3",
      path: "build/release/engine",
      elfType: "ET_DYN",
      machine: "x86_64",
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
    },
    {
      id: "static-rust-musl",
      label: "Static-PIE Rust (musl)",
      note: "Static PIE binary compatible with all glibc and Alpine targets",
      path: "target/x86_64-unknown-linux-musl/release/tool",
      elfType: "ET_DYN",
      machine: "x86_64",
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
    },
    {
      id: "legacy-unhardened",
      label: "Legacy Build (RPATH + Exec Stack + TEXTREL)",
      note: "Non-PIE, partial RELRO, RWE stack, RPATH=., no canary, no fortify, DT_TEXTREL",
      path: "dist/legacy_worker",
      elfType: "ET_EXEC",
      machine: "x86_64",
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
    },
    {
      id: "manylinux-wheel",
      label: "manylinux_2_28 Wheel Extension",
      note: "Portable Python C extension targeting glibc 2.28 (RHEL 8+)",
      path: "pkg/_native.cpython-312-x86_64-linux-gnu.so",
      elfType: "ET_DYN",
      machine: "x86_64",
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
    },
    {
      id: "alpine-dynamic-musl",
      label: "Alpine Dynamic musl Binary",
      note: "Links ld-musl-x86_64.so.1; passes Alpine, fails glibc targets (BC008)",
      path: "usr/local/bin/edge-proxy",
      elfType: "ET_DYN",
      machine: "x86_64",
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

  function formatSymbolPreview(symbols) {
    if (!symbols || !symbols.length) return "no direct dynsym imports";
    return symbols.slice(0, 6).join(", ");
  }

  function relroHint(required) {
    return required === "full" ? "-Wl,-z,relro,-z,now" : "-Wl,-z,relro";
  }

  function evaluatePolicy(profile, options) {
    const opts = options || {};
    const targetInfo = opts.target ? lookupTarget(opts.target) : null;
    if (opts.target && !targetInfo) {
      throw new Error("Unknown target baseline: " + opts.target);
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

    const forbidRpath = Boolean(opts.forbidRpath);
    const requirePie = Boolean(opts.requirePie);
    const minRelro = opts.minRelro || (opts.requireRelro ? "full" : null);
    const requireNx = Boolean(opts.requireNx);
    const requireCanary = Boolean(opts.requireCanary);
    const requireFortify = Boolean(opts.requireFortify);
    const forbidTextrel = Boolean(opts.forbidTextrel);

    if (forbidRpath) rules.push("forbid-rpath");
    if (requirePie) rules.push("require-pie");
    if (minRelro) rules.push("require-relro=" + minRelro);
    if (requireNx) rules.push("require-nx");
    if (requireCanary) rules.push("require-canary");
    if (requireFortify) rules.push("require-fortify");
    if (forbidTextrel) rules.push("forbid-textrel");

    const violations = [];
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
      const syms = Array.isArray(req.symbols) ? req.symbols.slice() : [];
      if (parsed.kind === "versioned") {
        const maxAllowed = maxVersions[parsed.family];
        if (maxAllowed && compareVersions(parsed.parts, maxAllowed) > 0) {
          violations.push({
            ruleId: "BC001",
            kind: "version_exceeded",
            library: req.library,
            family: parsed.family,
            rawTag: req.rawTag,
            required: parsed.version,
            maxAllowed: maxAllowed,
            symbols: syms,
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
              formatSymbolPreview(syms) +
              ")",
          });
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
        message: "forbidden ABI tag DT_RELR required by SHT_DYNAMIC (no direct dynsym imports)",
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

    const passed = violations.length === 0;
    return {
      passed: passed,
      exitCode: passed ? 0 : 1,
      target: targetInfo ? targetInfo.id : null,
      rules: rules,
      violations: violations,
      profile: profile,
    };
  }

  function renderCheckText(result) {
    const p = result.profile;
    const h = p.hardening || {};
    const lines = [];
    lines.push("bincompat check: " + p.path);
    lines.push("  elf           : " + p.elfType + " (" + p.machine + ", ELF64-LE)");
    lines.push("  linking       : " + (p.isDynamic ? "dynamic" : "static"));
    if (p.interpreter) {
      lines.push("  interpreter   : " + p.interpreter);
    }
    lines.push(
      "  hardening     : PIE=" +
        (h.pie || "no-pie") +
        ", RELRO=" +
        (h.relro || "none") +
        ", NX=" +
        (h.nx || "disabled") +
        ", canary=" +
        (h.stackCanary ? "yes" : "no") +
        ", fortify=" +
        (h.fortifySymbols && h.fortifySymbols.length ? "yes" : "no")
    );
    if (p.needed && p.needed.length) {
      lines.push("  needed        : " + p.needed.join(", "));
    }
    if (p.rpath) {
      lines.push("  rpath         : " + p.rpath);
    }
    if (p.runpath) {
      lines.push("  runpath       : " + p.runpath);
    }
    lines.push("");
    const rulesStr = result.rules.length ? result.rules.join(", ") : "(none)";
    if (result.passed) {
      lines.push("Policy Status: PASS (exit 0; rules: " + rulesStr + ")");
    } else {
      lines.push(
        "Policy Status: FAIL (exit 1; violations: " +
          result.violations.length +
          "; rules: " +
          rulesStr +
          ")"
      );
      lines.push("");
      lines.push("Violations:");
      result.violations.forEach(function (v) {
        lines.push("  [" + v.ruleId + "] " + v.message);
      });
    }
    return lines.join("\n");
  }

  function renderCheckJson(result) {
    const p = result.profile;
    const h = p.hardening || {};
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
        if (v.symbols !== undefined) out.symbols = v.symbols;
        return out;
      }),
      hardening: {
        pie: h.pie || "no-pie",
        relro: h.relro || "none",
        nx: h.nx || "disabled",
        stack_canary: Boolean(h.stackCanary),
        has_fortify_symbols: Boolean(h.fortifySymbols && h.fortifySymbols.length),
        has_textrel: Boolean(p.hasTextrel),
        has_dt_relr: Boolean(p.hasDtRelr),
      },
      needed: p.needed || [],
    };
    return JSON.stringify(payload, null, 2);
  }

  function renderCheckSarif(result) {
    const p = result.profile;
    const uri = String(p.path || "binary").replace(/^\/+/, "");
    const ruleIndexById = {};
    CHECK_SARIF_RULES.forEach(function (r, idx) {
      ruleIndexById[r.id] = idx;
    });

    const sarif = {
      $schema: SARIF_SCHEMA_URI,
      version: "2.1.0",
      runs: [
        {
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
        },
      ],
    };
    return JSON.stringify(sarif, null, 2);
  }

  function summarizeProfile(p) {
    const parts = [p.path, p.isDynamic ? "dynamic" : "static", p.hardening.pie];
    if (p.interpreter && basename(p.interpreter).startsWith("ld-musl-")) {
      parts.push("musl");
    } else if (p.requirements && p.requirements.length) {
      parts.push(
        p.requirements
          .map(function (r) { return r.rawTag; })
          .join(", ")
      );
    }
    return parts.join(" \u00b7 ");
  }

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", function () {
      const presetsEl = document.getElementById("bc-presets");
      const targetSelect = document.getElementById("bc-target-select");
      const forbidInput = document.getElementById("bc-forbid-needed");
      const allowInput = document.getElementById("bc-allow-needed");
      const reqPie = document.getElementById("bc-req-pie");
      const reqRelro = document.getElementById("bc-req-relro");
      const reqNx = document.getElementById("bc-req-nx");
      const reqCanary = document.getElementById("bc-req-canary");
      const forbidRpath = document.getElementById("bc-forbid-rpath");
      const reqFortify = document.getElementById("bc-req-fortify");
      const forbidTextrel = document.getElementById("bc-forbid-textrel");
      const formatGroup = document.getElementById("bc-format-group");
      const outBinary = document.getElementById("bc-binary");
      const outVerdict = document.getElementById("bc-verdict");
      const outDiag = document.getElementById("bc-diagnostics");
      const outCode = document.getElementById("bc-output-code");

      if (!presetsEl || !targetSelect || !outVerdict || !outCode) return;

      let activePreset = PRESETS[0];
      let activeFormat = "text";

      function runSim() {
        const res = evaluatePolicy(activePreset, {
          target: targetSelect.value,
          forbidNeeded: forbidInput ? forbidInput.value : "",
          allowNeeded: allowInput ? allowInput.value : "",
          requirePie: reqPie ? reqPie.checked : false,
          minRelro: reqRelro && reqRelro.checked ? "full" : null,
          requireNx: reqNx ? reqNx.checked : false,
          requireCanary: reqCanary ? reqCanary.checked : false,
          forbidRpath: forbidRpath ? forbidRpath.checked : false,
          requireFortify: reqFortify ? reqFortify.checked : false,
          forbidTextrel: forbidTextrel ? forbidTextrel.checked : false,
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
            outDiag.textContent = "None (all enabled compatibility and hardening checks passed).";
          } else {
            outDiag.textContent = res.violations
              .map(function (v) { return v.ruleId + " (" + v.kind + ")"; })
              .join(", ");
          }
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

      [targetSelect, reqPie, reqRelro, reqNx, reqCanary, forbidRpath, reqFortify, forbidTextrel]
        .filter(Boolean)
        .forEach(function (el) {
          el.addEventListener("change", runSim);
        });

      [forbidInput, allowInput].filter(Boolean).forEach(function (el) {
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
      isMuslTargetSpec: isMuslTargetSpec,
      lookupDistro: lookupDistro,
      lookupTarget: lookupTarget,
      sonameMatches: sonameMatches,
      evaluatePolicy: evaluatePolicy,
      renderCheckText: renderCheckText,
      renderCheckJson: renderCheckJson,
      renderCheckSarif: renderCheckSarif,
    };
  }
})();

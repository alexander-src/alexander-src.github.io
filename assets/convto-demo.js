/**
 * Client-side convto structured data playground (Convert & Probe, Query Pipeline,
 * Data Stats & Semantic Diff).
 * Mirrors convto's pure-Rust src/data.rs, src/info.rs, src/query.rs, src/stats.rs,
 * and src/diff.rs across all 9 formats (JSON, JSONL/NDJSON, YAML, TOML, INI, ENV,
 * XML, CSV, TSV) with --compact, --sort-keys, --indent, binary magic header probing,
 * query pipelines (--where, --select, --sort-by, --desc, --limit, --count, --raw),
 * Kahan-summed schema/numeric stats, and cross-format semantic diffing.
 * Zero external dependencies; strict CSP-safe DOM updates (no innerHTML).
 */
(function () {
  "use strict";

  const FORMATS = ["json", "jsonl", "yaml", "toml", "ini", "env", "xml", "csv", "tsv"];
  const FORMAT_LABELS = {
    json: "JSON",
    jsonl: "JSONL / NDJSON",
    yaml: "YAML",
    toml: "TOML",
    ini: "INI",
    env: "ENV (.env)",
    xml: "XML",
    csv: "CSV",
    tsv: "TSV",
  };
  const MAX_DEPTH = 128;
  const MAX_QUERY_SEGMENTS = 256;
  const MAX_UNIQUE_TRACKED = 100000;

  const PRESETS = [
    {
      id: "cargo-toml",
      label: "Cargo.toml -> YAML",
      filename: "Cargo.toml",
      from: "toml",
      to: "yaml",
      compact: false,
      sortKeys: false,
      indent: 2,
      input: [
        "[package]",
        'name = "convto"',
        'version = "0.6.0"',
        'edition = "2021"',
        'rust-version = "1.80"',
        'license = "MIT"',
        'keywords = ["cli", "converter", "yaml", "toml"]',
        "",
        "[profile.release]",
        "lto = true",
        "codegen-units = 1",
        "strip = true",
        "",
        "[[bin]]",
        'name = "convto"',
        'path = "src/main.rs"',
      ].join("\n"),
    },
    {
      id: "k8s-yaml",
      label: "Service YAML -> JSON",
      filename: "service.yaml",
      from: "yaml",
      to: "json",
      compact: false,
      sortKeys: false,
      indent: 2,
      input: [
        "apiVersion: apps/v1",
        "kind: Deployment",
        "metadata:",
        "  name: isa-audit-worker",
        "  labels:",
        "    app: isa-audit",
        "    tier: ci-gate",
        "spec:",
        "  replicas: 3",
        "  strategy:",
        "    type: RollingUpdate",
        "  containers:",
        "    - name: auditor",
        "      image: ghcr.io/alexander-src/isa-audit:0.8.0",
        "      ports:",
        "        - containerPort: 8080",
        "          protocol: TCP",
        "      env:",
        "        - name: ISA_TARGET",
        "          value: x86-64-v3",
        "        - name: FAIL_ON_REGRESSION",
        '          value: "true"',
      ].join("\n"),
    },
    {
      id: "server-ini",
      label: "Config INI -> JSON",
      filename: "server.ini",
      from: "ini",
      to: "json",
      compact: false,
      sortKeys: false,
      indent: 2,
      input: [
        "; Production service configuration",
        "environment = production",
        "debug = false",
        "",
        "[server]",
        "host = 0.0.0.0",
        "port = 8080",
        "timeout_sec = 30.5",
        "",
        "[server.tls]",
        "enabled = true",
        'cert_path = "/etc/ssl/certs/app.pem"',
        "",
        "[logging]",
        "level = info",
        "max_files = 10",
      ].join("\n"),
    },
    {
      id: "dotenv-config",
      label: ".env -> JSON",
      filename: "prod.env",
      from: "env",
      to: "json",
      compact: false,
      sortKeys: false,
      indent: 2,
      input: [
        "# Production environment variables",
        "export APP_ENV=production",
        "API_PORT=8080 # inline comment",
        "ACCENT_COLOR=#ff6600",
        'DATABASE_URL="postgres://app@db.internal:5432/metrics"',
        "RAW_PATTERN='^[a-z0-9_]+$'",
        'BANNER="line1\\nline2"',
      ].join("\n"),
    },
    {
      id: "service-xml",
      label: "Manifest XML -> YAML",
      filename: "release.xml",
      from: "xml",
      to: "yaml",
      compact: false,
      sortKeys: false,
      indent: 2,
      input: [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<release tool="convto" version="0.6.0">',
        "  <target arch=\"x86_64\" os=\"linux\">convto-linux-x86_64.tar.gz</target>",
        "  <target arch=\"aarch64\" os=\"macos\">convto-macos-arm64.tar.gz</target>",
        "  <checksum algo=\"sha256\">e3b0c44298fc1c149afbf4c8996fb924</checksum>",
        "</release>",
      ].join("\n"),
    },
    {
      id: "bench-jsonl",
      label: "Benchmark JSONL -> CSV",
      filename: "bench.jsonl",
      from: "jsonl",
      to: "csv",
      compact: false,
      sortKeys: false,
      indent: 2,
      input: [
        '{"tool":"convto","workload":"json->toml","speedup":62.14,"p_value":0.0001,"rss_delta_pct":0.0,"sha256_match":true}',
        '{"tool":"convto","workload":"csv->json (50k)","speedup":2.17,"p_value":0.0001,"rss_delta_pct":-65.2,"sha256_match":true}',
        '{"tool":"isa-audit","workload":"libLLVM.so.23.1","speedup":8.72,"p_value":0.0001,"rss_delta_pct":-41.1,"sha256_match":true}',
        '{"tool":"bincompat","workload":"4958 ELFs text","speedup":4.21,"p_value":0.0001,"rss_delta_pct":-38.4,"sha256_match":true}',
      ].join("\n"),
    },
    {
      id: "metrics-csv",
      label: "Metrics CSV -> JSONL",
      filename: "metrics.csv",
      from: "csv",
      to: "jsonl",
      compact: false,
      sortKeys: true,
      indent: 2,
      input: [
        "repo,pr,baseline_ms,candidate_ms,notes",
        'convto,#21,1164.12,18.25,"64 KiB chunk streaming, Pareto clean"',
        'isa-audit,#21,317.09,34.93,"LUT decoder, selective ELF load"',
        'bincompat,#20,197.11,46.74,"pread64 + VerIndexMap, 4958 ELFs"',
      ].join("\n"),
    },
    {
      id: "nested-json",
      label: "Nested JSON -> TOML",
      filename: "config.json",
      from: "json",
      to: "toml",
      compact: false,
      sortKeys: true,
      indent: 2,
      input: [
        "{",
        '  "version": "0.14.0",',
        '  "tool": "oa",',
        '  "gate": {',
        '    "min_speedup": 1.03,',
        '    "alpha": 0.01,',
        '    "metric": "pareto",',
        '    "check_output": true,',
        '    "max_rss_regression": 1.05',
        "  },",
        '  "targets": [',
        '    { "name": "convto", "pairs": 11, "pin_core": 0 },',
        '    { "name": "isa-audit", "pairs": 11, "pin_core": 0 }',
        "  ]",
        "}",
      ].join("\n"),
    },
  ];

  const PROBE_PRESETS = [
    {
      id: "elf64-x86_64",
      label: "ELF64 (x86_64)",
      filename: "convto",
      hex: "7f 45 4c 46 02 01 01 00 00 00 00 00 00 00 00 00 03 00 3e 00 01 00 00 00",
    },
    {
      id: "elf64-riscv64",
      label: "ELF64 (RISC-V 64)",
      filename: "isa-audit-rv64",
      hex: "7f 45 4c 46 02 01 01 00 00 00 00 00 00 00 00 00 03 00 f3 00 01 00 00 00",
    },
    {
      id: "macho-fat",
      label: "Mach-O Universal Fat",
      filename: "oa-universal",
      hex: [
        "ca fe ba be 00 00 00 02",
        "01 00 00 07 00 00 00 03 00 00 40 00 00 10 00 00 00 00 00 0e",
        "01 00 00 0c 00 00 00 00 00 10 40 00 00 10 00 00 00 00 00 0e",
      ].join("\n"),
    },
    {
      id: "java-class",
      label: "Java .class (0xCAFEBABE)",
      filename: "Main.class",
      hex: "ca fe ba be 00 00 00 41 00 1d 0a 00 06 00 0f 09",
    },
    {
      id: "pe32plus",
      label: "PE32+ (AMD64)",
      filename: "convto.exe",
      hex: [
        "4d 5a 90 00 03 00 00 00 04 00 00 00 ff ff 00 00",
        "b8 00 00 00 00 00 00 00 40 00 00 00 00 00 00 00",
        "00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00",
        "00 00 00 00 00 00 00 00 00 00 00 00 40 00 00 00",
        "50 45 00 00 64 86 06 00 00 00 00 00 00 00 00 00",
        "00 00 00 00 f0 00 22 00 0b 02 0e 20",
      ].join("\n"),
    },
    {
      id: "sqlite3-wal",
      label: "SQLite 3 (WAL, 4 KiB)",
      filename: "telemetry.db",
      hex: [
        "53 51 4c 69 74 65 20 66 6f 72 6d 61 74 20 33 00",
        "10 00 02 02 00 40 20 20 00 00 00 07 00 00 00 80",
        "00 00 00 00 00 00 00 00 00 00 00 03 00 00 00 04",
        "00 00 00 00 00 00 00 00 00 00 00 01 00 00 00 05",
        "00 00 00 00 4f 41 44 42 00 00 00 00 00 00 00 00",
        "00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 07",
        "00 2e 3f 3a",
      ].join("\n"),
    },
    {
      id: "wasm-module",
      label: "WebAssembly (.wasm)",
      filename: "parser.wasm",
      hex: [
        "00 61 73 6d 01 00 00 00",
        "01 04 01 60 00 00",
        "03 02 01 00",
        "07 07 01 03 72 75 6e 00 00",
        "00 08 04 6e 61 6d 65 01 01 00",
      ].join("\n"),
    },
    {
      id: "png-1080p",
      label: "PNG (1920x1080)",
      filename: "preview.png",
      hex: "89 50 4e 47 0d 0a 1a 0a 00 00 00 0d 49 48 44 52 00 00 07 80 00 00 04 38 08 06 00 00 00",
    },
  ];

  const QUERY_PRESETS = [
    {
      id: "bench-pipeline",
      label: "Benchmark Runs (JSONL)",
      filename: "benchmarks.jsonl",
      from: "jsonl",
      expr: "$",
      where: "speedup>=4",
      select: "tool,workload,speedup,rss_delta_pct",
      sortBy: "speedup",
      desc: true,
      limit: "5",
      count: false,
      raw: false,
      input: [
        '{"tool":"convto","workload":"json->toml","speedup":62.14,"rss_delta_pct":0.0,"p_value":0.0001,"verified":true}',
        '{"tool":"convto","workload":"json->yaml","speedup":60.08,"rss_delta_pct":-1.4,"p_value":0.0001,"verified":true}',
        '{"tool":"isa-audit","workload":"libLLVM.so.23.1","speedup":8.72,"rss_delta_pct":-41.1,"p_value":0.0001,"verified":true}',
        '{"tool":"bincompat","workload":"4958 ELFs text","speedup":4.21,"rss_delta_pct":-38.4,"p_value":0.0001,"verified":true}',
        '{"tool":"convto","workload":"csv->json (50k)","speedup":2.17,"rss_delta_pct":-65.2,"p_value":0.0001,"verified":true}',
        '{"tool":"oa","workload":"html report","speedup":2.12,"rss_delta_pct":-49.2,"p_value":0.0001,"verified":true}',
      ].join("\n"),
    },
    {
      id: "release-assets-csv",
      label: "Release Assets (CSV)",
      filename: "releases.csv",
      from: "csv",
      expr: "$",
      where: "os==linux; size_kb<1500",
      select: "tool,arch,size_kb",
      sortBy: "size_kb",
      desc: false,
      limit: "",
      count: false,
      raw: false,
      input: [
        "tool,version,os,arch,size_kb",
        "isa-audit,0.8.0,linux,x86_64,468",
        "bincompat,0.6.0,linux,x86_64,512",
        "convto,0.6.0,linux,x86_64,1169",
        "oa,0.14.0,linux,x86_64,1640",
        "convto,0.6.0,macos,aarch64,1120",
        "isa-audit,0.8.0,windows,x86_64,495",
      ].join("\n"),
    },
    {
      id: "service-configs-yaml",
      label: "Service Configs (YAML)",
      filename: "fleet.yaml",
      from: "yaml",
      expr: "services[*]",
      where: "replicas>=2; region~=us",
      select: "name,region,replicas,port",
      sortBy: "port",
      desc: false,
      limit: "",
      count: false,
      raw: false,
      input: [
        "services:",
        "  - name: api-edge",
        "    region: us-east-1",
        "    replicas: 4",
        "    port: 8443",
        "  - name: audit-worker",
        "    region: us-west-2",
        "    replicas: 3",
        "    port: 8080",
        "  - name: metrics-scrape",
        "    region: us-east-1",
        "    replicas: 1",
        "    port: 9090",
        "  - name: eu-gateway",
        "    region: eu-central-1",
        "    replicas: 3",
        "    port: 8443",
      ].join("\n"),
    },
    {
      id: "wildcard-ports",
      label: "Wildcard: services.*.port",
      filename: "services.toml",
      from: "toml",
      expr: "services.*.port",
      where: "",
      select: "",
      sortBy: "",
      desc: false,
      limit: "",
      count: false,
      raw: false,
      input: [
        "[server]",
        'host = "127.0.0.1"',
        "ports = [8080, 8443, 9090]",
        "",
        "[services.api]",
        "port = 8080",
        "replicas = 3",
        "",
        "[services.worker]",
        "port = 8081",
        "replicas = 4",
        "",
        "[services.metrics]",
        "port = 9090",
        "replicas = 1",
      ].join("\n"),
    },
    {
      id: "negative-index",
      label: "Negative index: items[-1].tool",
      filename: "runs.json",
      from: "json",
      expr: "items[-1].tool",
      where: "",
      select: "",
      sortBy: "",
      desc: false,
      limit: "",
      count: false,
      raw: true,
      input: [
        "{",
        '  "suite": "round5",',
        '  "items": [',
        '    { "tool": "convto", "speedup": 62.14, "passed": true },',
        '    { "tool": "isa-audit", "speedup": 8.72, "passed": true },',
        '    { "tool": "bincompat", "speedup": 4.21, "passed": true }',
        "  ]",
        "}",
      ].join("\n"),
    },
    {
      id: "ini-nested",
      label: "INI nested: server.tls.cert_path",
      filename: "server.ini",
      from: "ini",
      expr: "server.tls.cert_path",
      where: "",
      select: "",
      sortBy: "",
      desc: false,
      limit: "",
      count: false,
      raw: true,
      input: [
        "[server]",
        "host = 0.0.0.0",
        "port = 8080",
        "",
        "[server.tls]",
        "enabled = true",
        'cert_path = "/etc/ssl/certs/app.pem"',
      ].join("\n"),
    },
  ];

  const STATS_PRESETS = [
    {
      id: "stats-bench-jsonl",
      label: "Benchmark Runs (JSONL)",
      filename: "benchmarks.jsonl",
      from: "jsonl",
      input: [
        '{"tool":"convto","workload":"json->toml","speedup":62.14,"rss_delta_pct":0.0,"pairs":11,"verified":true}',
        '{"tool":"convto","workload":"json->yaml","speedup":60.08,"rss_delta_pct":-1.4,"pairs":11,"verified":true}',
        '{"tool":"isa-audit","workload":"libLLVM.so.23.1","speedup":8.72,"rss_delta_pct":-41.1,"pairs":11,"verified":true}',
        '{"tool":"bincompat","workload":"4958 ELFs text","speedup":4.21,"rss_delta_pct":-38.4,"pairs":11,"verified":true}',
        '{"tool":"convto","workload":"csv->json (50k)","speedup":2.17,"rss_delta_pct":-65.2,"pairs":11,"verified":true}',
        '{"tool":"oa","workload":"html report","speedup":2.12,"rss_delta_pct":-49.2,"pairs":11,"verified":true}',
      ].join("\n"),
    },
    {
      id: "stats-mixed-csv",
      label: "Mixed Metrics & Nulls (CSV)",
      filename: "metrics.csv",
      from: "csv",
      input: [
        "name,age,score,zip_code,active,mixed",
        "alice,20,10.0,00742,true,1",
        "bob,,20.5,02138,false,two",
        "carol,30,15.0,07030,true,3",
        "dave,50,14.5,08540,true,4",
      ].join("\n"),
    },
    {
      id: "stats-fleet-yaml",
      label: "Service Fleet (YAML)",
      filename: "fleet.yaml",
      from: "yaml",
      input: [
        "app: convto",
        "port: 8080",
        "timeout_sec: 30.5",
        "nested:",
        "  tls:",
        "    enabled: true",
      ].join("\n"),
    },
    {
      id: "stats-manifest-xml",
      label: "Release Manifest (XML)",
      filename: "release.xml",
      from: "xml",
      input: [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<release tool="convto" version="0.6.0">',
        "  <target>linux-x86_64</target>",
        "  <target>macos-arm64</target>",
        "  <checksum>sha256</checksum>",
        "</release>",
      ].join("\n"),
    },
  ];

  const DIFF_PRESETS = [
    {
      id: "toml-vs-yaml",
      label: "TOML vs YAML (3 changes)",
      leftFile: "base.toml",
      leftFmt: "toml",
      rightFile: "candidate.yaml",
      rightFmt: "yaml",
      leftInput: [
        "[server]",
        'host = "127.0.0.1"',
        "port = 8080",
        "replicas = 2",
        "legacy_mode = true",
        "",
        "[cache]",
        "ttl_sec = 60",
      ].join("\n"),
      rightInput: [
        "# Reordered keys and comments are ignored",
        "cache:",
        "  ttl_sec: 60",
        "server:",
        "  replicas: 4",
        "  port: 8080",
        "  host: 127.0.0.1",
        "  tls:",
        "    enabled: true",
      ].join("\n"),
    },
    {
      id: "ini-vs-json-equal",
      label: "INI vs JSON (identical)",
      leftFile: "app.ini",
      leftFmt: "ini",
      rightFile: "app.json",
      rightFmt: "json",
      leftInput: [
        "; Same semantics, different syntax and key order",
        "debug = false",
        "",
        "[server]",
        "host = 0.0.0.0",
        "port = 8080",
        "",
        "[server.tls]",
        "enabled = true",
      ].join("\n"),
      rightInput: [
        "{",
        '  "server": {',
        '    "tls": { "enabled": true },',
        '    "port": 8080.0,',
        '    "host": "0.0.0.0"',
        "  },",
        '  "debug": false',
        "}",
      ].join("\n"),
    },
    {
      id: "csv-vs-jsonl",
      label: "CSV vs JSONL (type + value diff)",
      leftFile: "metrics.csv",
      leftFmt: "csv",
      rightFile: "metrics.jsonl",
      rightFmt: "jsonl",
      leftInput: [
        "tool,speedup,status",
        "convto,62.14,ok",
        "isa-audit,8.72,ok",
      ].join("\n"),
      rightInput: [
        '{"tool":"convto","speedup":62.14,"status":"ok"}',
        '{"tool":"isa-audit","speedup":"9.09","status":"ok","target":"icelake"}',
      ].join("\n"),
    },
    {
      id: "env-vs-json",
      label: ".env vs JSON (config drift)",
      leftFile: "staging.env",
      leftFmt: "env",
      rightFile: "prod.json",
      rightFmt: "json",
      leftInput: [
        "APP_ENV=staging",
        "API_PORT=8080",
        "LOG_LEVEL=debug",
      ].join("\n"),
      rightInput: [
        "{",
        '  "APP_ENV": "production",',
        '  "API_PORT": "8080",',
        '  "TLS_ENABLED": "true"',
        "}",
      ].join("\n"),
    },
  ];

  // =========================================================================
  // Tagged AST helpers (order-preserving, Int/Float-preserving, proto-safe)
  // =========================================================================

  function vNull() {
    return { k: "null" };
  }
  function vBool(v) {
    return { k: "bool", v: Boolean(v) };
  }
  function vInt(v) {
    return { k: "int", v: v };
  }
  function vFloat(v) {
    return { k: "float", v: v };
  }
  function vStr(v) {
    return { k: "str", v: String(v) };
  }
  function vArr(items) {
    return { k: "arr", v: items };
  }
  function vObj(entries) {
    return { k: "obj", v: entries };
  }

  function objSet(entries, key, val) {
    for (let i = 0; i < entries.length; i++) {
      if (entries[i][0] === key) {
        entries[i][1] = val;
        return;
      }
    }
    entries.push([key, val]);
  }

  function objFind(entries, key) {
    for (let i = 0; i < entries.length; i++) {
      if (entries[i][0] === key) return entries[i][1];
    }
    return undefined;
  }

  function cloneValue(val) {
    if (val.k === "arr") {
      return vArr(val.v.map(cloneValue));
    }
    if (val.k === "obj") {
      return vObj(
        val.v.map(function (pair) {
          return [pair[0], cloneValue(pair[1])];
        })
      );
    }
    return val;
  }

  function compareLex(a, b) {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  }

  function sortValueKeysInPlace(val) {
    if (val.k === "arr") {
      for (let i = 0; i < val.v.length; i++) sortValueKeysInPlace(val.v[i]);
    } else if (val.k === "obj") {
      val.v.sort(function (a, b) {
        return compareLex(a[0], b[0]);
      });
      for (let i = 0; i < val.v.length; i++) sortValueKeysInPlace(val.v[i][1]);
    }
    return val;
  }

  function stripBom(str) {
    return str.charCodeAt(0) === 0xfeff ? str.slice(1) : str;
  }

  function normalizeNewlines(str) {
    return stripBom(String(str)).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  }

  function formatFloat(f) {
    if (!Number.isFinite(f)) return "null";
    if (Object.is(f, -0)) return "-0.0";
    const s = String(f);
    if (s.indexOf(".") === -1 && s.indexOf("e") === -1 && s.indexOf("E") === -1) {
      return s + ".0";
    }
    return s;
  }

  function escapeJsonString(s) {
    let out = '"';
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i);
      if (ch === 0x22) out += '\\"';
      else if (ch === 0x5c) out += "\\\\";
      else if (ch === 0x08) out += "\\b";
      else if (ch === 0x0c) out += "\\f";
      else if (ch === 0x0a) out += "\\n";
      else if (ch === 0x0d) out += "\\r";
      else if (ch === 0x09) out += "\\t";
      else if (ch < 0x20) {
        out += "\\u" + ch.toString(16).padStart(4, "0");
      } else {
        out += s[i];
      }
    }
    out += '"';
    return out;
  }

  function decodeQuotedString(src, startPos, allowTomlU8) {
    let i = startPos + 1;
    let out = "";
    while (i < src.length) {
      const ch = src[i];
      const code = src.charCodeAt(i);
      if (ch === '"') {
        return { value: out, nextPos: i + 1 };
      }
      if (code < 0x20) {
        return { error: "unescaped control character in string" };
      }
      if (ch === "\\") {
        i += 1;
        if (i >= src.length) return { error: "unterminated escape sequence" };
        const esc = src[i];
        if (esc === '"') out += '"';
        else if (esc === "\\") out += "\\";
        else if (esc === "/") out += "/";
        else if (esc === "b") out += "\b";
        else if (esc === "f") out += "\f";
        else if (esc === "n") out += "\n";
        else if (esc === "r") out += "\r";
        else if (esc === "t") out += "\t";
        else if (esc === "u") {
          const hex = src.slice(i + 1, i + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            return { error: "invalid \\uXXXX escape" };
          }
          const cp = parseInt(hex, 16);
          i += 4;
          if (cp >= 0xd800 && cp <= 0xdbff && src[i + 1] === "\\" && src[i + 2] === "u") {
            const hex2 = src.slice(i + 3, i + 7);
            if (/^[0-9a-fA-F]{4}$/.test(hex2)) {
              const lo = parseInt(hex2, 16);
              if (lo >= 0xdc00 && lo <= 0xdfff) {
                const full = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
                out += String.fromCodePoint(full);
                i += 6;
                i += 1;
                continue;
              }
            }
          }
          out += String.fromCharCode(cp);
        } else if (allowTomlU8 && esc === "U") {
          const hex = src.slice(i + 1, i + 9);
          if (!/^[0-9a-fA-F]{8}$/.test(hex)) {
            return { error: "invalid \\UXXXXXXXX escape" };
          }
          const cp = parseInt(hex, 16);
          if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
            return { error: "out-of-range Unicode scalar in \\U escape" };
          }
          out += String.fromCodePoint(cp);
          i += 8;
        } else {
          return { error: "invalid escape sequence \\" + esc };
        }
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
    }
    return { error: "unterminated string literal" };
  }

  // =========================================================================
  // JSON Parser (RFC 8259, preserves key order and Int vs Float)
  // =========================================================================

  function parseJson(rawInput) {
    const src = stripBom(String(rawInput));
    let pos = 0;

    function lineColAt(index) {
      let line = 1;
      let col = 1;
      for (let i = 0; i < index && i < src.length; i++) {
        if (src[i] === "\n") {
          line += 1;
          col = 1;
        } else {
          col += 1;
        }
      }
      return "line " + line + ", col " + col;
    }

    function fail(msg) {
      throw new Error("JSON error at " + lineColAt(pos) + ": " + msg);
    }

    function skipWs() {
      while (pos < src.length) {
        const c = src.charCodeAt(pos);
        if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos += 1;
        else break;
      }
    }

    function parseString() {
      const res = decodeQuotedString(src, pos, false);
      if (res.error) fail(res.error);
      pos = res.nextPos;
      return res.value;
    }

    function parseNumber() {
      const slice = src.slice(pos);
      const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(slice);
      if (!m) fail("invalid number");
      const tok = m[0];
      pos += tok.length;
      const num = Number(tok);
      if (!Number.isFinite(num)) fail("number out of range: " + tok);
      if (tok.indexOf(".") === -1 && tok.indexOf("e") === -1 && tok.indexOf("E") === -1) {
        if (Number.isSafeInteger(num) && !(tok === "-0")) {
          return vInt(num);
        }
      }
      return vFloat(num);
    }

    function parseValue(depth) {
      if (depth > MAX_DEPTH) fail("nesting depth exceeded");
      skipWs();
      if (pos >= src.length) fail("unexpected end of input");
      const ch = src[pos];
      if (ch === '"') return vStr(parseString());
      if (ch === "{") {
        pos += 1;
        const entries = [];
        skipWs();
        if (src[pos] === "}") {
          pos += 1;
          return vObj(entries);
        }
        while (true) {
          skipWs();
          if (src[pos] !== '"') fail("expected object key string");
          const key = parseString();
          skipWs();
          if (src[pos] !== ":") fail("expected ':' after object key");
          pos += 1;
          const val = parseValue(depth + 1);
          objSet(entries, key, val);
          skipWs();
          if (src[pos] === ",") {
            pos += 1;
            continue;
          }
          if (src[pos] === "}") {
            pos += 1;
            return vObj(entries);
          }
          fail("expected ',' or '}' in object");
        }
      }
      if (ch === "[") {
        pos += 1;
        const items = [];
        skipWs();
        if (src[pos] === "]") {
          pos += 1;
          return vArr(items);
        }
        while (true) {
          items.push(parseValue(depth + 1));
          skipWs();
          if (src[pos] === ",") {
            pos += 1;
            continue;
          }
          if (src[pos] === "]") {
            pos += 1;
            return vArr(items);
          }
          fail("expected ',' or ']' in array");
        }
      }
      if (src.startsWith("true", pos)) {
        pos += 4;
        return vBool(true);
      }
      if (src.startsWith("false", pos)) {
        pos += 5;
        return vBool(false);
      }
      if (src.startsWith("null", pos)) {
        pos += 4;
        return vNull();
      }
      if (ch === "-" || (ch >= "0" && ch <= "9")) {
        return parseNumber();
      }
      fail("unexpected character '" + ch + "'");
    }

    const result = parseValue(0);
    skipWs();
    if (pos < src.length) {
      fail("unexpected trailing token '" + src.slice(pos, pos + 16) + "'");
    }
    return result;
  }

  // =========================================================================
  // JSONL / NDJSON Parser
  // =========================================================================

  function parseJsonl(rawInput) {
    const text = normalizeNewlines(rawInput);
    const lines = text.split("\n");
    const items = [];
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      try {
        items.push(parseJson(trimmed));
      } catch (err) {
        throw new Error("JSONL line " + (i + 1) + ": " + err.message);
      }
    }
    return vArr(items);
  }

  // =========================================================================
  // YAML Parser (clean subset matching convto/src/data.rs)
  // =========================================================================

  function stripYamlComment(line) {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inSingle) {
        if (ch === "'") {
          if (line[i + 1] === "'") {
            i += 1;
          } else {
            inSingle = false;
          }
        }
      } else if (inDouble) {
        if (ch === "\\") {
          i += 1;
        } else if (ch === '"') {
          inDouble = false;
        }
      } else {
        if (ch === "'") inSingle = true;
        else if (ch === '"') inDouble = true;
        else if (ch === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) {
          return line.slice(0, i).replace(/[ \t]+$/, "");
        }
      }
    }
    return line.replace(/[ \t]+$/, "");
  }

  function splitYamlKeyValue(text) {
    if (!text) return null;
    if (text[0] === '"') {
      const res = decodeQuotedString(text, 0, false);
      if (res.error) throw new Error("invalid quoted YAML key: " + res.error);
      const rest = text.slice(res.nextPos).trimStart();
      if (rest[0] !== ":") return null;
      if (rest.length > 1 && rest[1] !== " " && rest[1] !== "\t") return null;
      return { key: res.value, rest: rest.slice(1).trim() };
    }
    if (text[0] === "'") {
      let i = 1;
      let out = "";
      let closed = false;
      while (i < text.length) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            out += "'";
            i += 2;
            continue;
          }
          closed = true;
          i += 1;
          break;
        }
        out += text[i];
        i += 1;
      }
      if (!closed) throw new Error("unterminated single-quoted YAML key");
      const rest = text.slice(i).trimStart();
      if (rest[0] !== ":") return null;
      if (rest.length > 1 && rest[1] !== " " && rest[1] !== "\t") return null;
      return { key: out, rest: rest.slice(1).trim() };
    }
    if (text[0] === "[" || text[0] === "{") return null;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === ":") {
        if (i + 1 === text.length || text[i + 1] === " " || text[i + 1] === "\t") {
          const key = text.slice(0, i).trim();
          if (!key) return null;
          return { key: key, rest: text.slice(i + 1).trim() };
        }
      }
    }
    return null;
  }

  function parseYamlScalar(raw) {
    const s = raw.trim();
    if (!s) return vNull();
    if (s[0] === '"') {
      const res = decodeQuotedString(s, 0, false);
      if (res.error) throw new Error("YAML string error: " + res.error);
      if (s.slice(res.nextPos).trim() !== "") {
        throw new Error("unexpected trailing characters after double-quoted YAML scalar");
      }
      return vStr(res.value);
    }
    if (s[0] === "'") {
      let i = 1;
      let out = "";
      let closed = false;
      while (i < s.length) {
        if (s[i] === "'") {
          if (s[i + 1] === "'") {
            out += "'";
            i += 2;
            continue;
          }
          closed = true;
          i += 1;
          break;
        }
        out += s[i];
        i += 1;
      }
      if (!closed) throw new Error("unterminated single-quoted YAML string");
      if (s.slice(i).trim() !== "") {
        throw new Error("unexpected trailing characters after single-quoted YAML scalar");
      }
      return vStr(out);
    }
    if (s === "null" || s === "Null" || s === "NULL" || s === "~") return vNull();
    if (s === "true" || s === "True" || s === "TRUE") return vBool(true);
    if (s === "false" || s === "False" || s === "FALSE") return vBool(false);
    if (/^[+-]?0x[0-9a-fA-F_]+$/.test(s)) {
      const neg = s[0] === "-";
      const digits = s.replace(/^[+-]?0x/, "").replace(/_/g, "");
      const num = parseInt(digits, 16) * (neg ? -1 : 1);
      if (Number.isSafeInteger(num)) return vInt(num);
    }
    if (/^[+-]?0o[0-7_]+$/.test(s)) {
      const neg = s[0] === "-";
      const digits = s.replace(/^[+-]?0o/, "").replace(/_/g, "");
      const num = parseInt(digits, 8) * (neg ? -1 : 1);
      if (Number.isSafeInteger(num)) return vInt(num);
    }
    if (/^[+-]?(?:0|[1-9][0-9_]*)$/.test(s)) {
      const clean = s.replace(/_/g, "");
      const num = Number(clean);
      if (Number.isSafeInteger(num) && clean !== "-0") return vInt(num);
    }
    if (/^[+-]?(?:\d[\d_]*\.\d[\d_]*|\d[\d_]*(?:\.\d[\d_]*)?[eE][+-]?\d[\d_]*)$/.test(s)) {
      const clean = s.replace(/_/g, "");
      const num = Number(clean);
      if (Number.isFinite(num)) return vFloat(num);
    }
    return vStr(s);
  }

  function parseYamlFlow(text, depth) {
    let pos = 0;

    function skipWs() {
      while (pos < text.length && (text[pos] === " " || text[pos] === "\t" || text[pos] === "\n")) {
        pos += 1;
      }
    }

    function parseQuoted(quote) {
      if (quote === '"') {
        const res = decodeQuotedString(text, pos, false);
        if (res.error) throw new Error("YAML flow string error: " + res.error);
        pos = res.nextPos;
        return res.value;
      }
      pos += 1;
      let out = "";
      while (pos < text.length) {
        if (text[pos] === "'") {
          if (text[pos + 1] === "'") {
            out += "'";
            pos += 2;
            continue;
          }
          pos += 1;
          return out;
        }
        out += text[pos];
        pos += 1;
      }
      throw new Error("unterminated single-quoted string in YAML flow collection");
    }

    function parseNode(d) {
      if (d > MAX_DEPTH) throw new Error("YAML flow nesting depth exceeded");
      skipWs();
      if (pos >= text.length) throw new Error("unexpected end of YAML flow collection");
      const ch = text[pos];
      if (ch === "[") {
        pos += 1;
        const items = [];
        skipWs();
        if (text[pos] === "]") {
          pos += 1;
          return vArr(items);
        }
        while (pos < text.length) {
          items.push(parseNode(d + 1));
          skipWs();
          if (text[pos] === ",") {
            pos += 1;
            skipWs();
            if (text[pos] === "]") {
              pos += 1;
              return vArr(items);
            }
            continue;
          }
          if (text[pos] === "]") {
            pos += 1;
            return vArr(items);
          }
          if (pos >= text.length) {
            throw new Error("unterminated YAML flow sequence '['");
          }
          throw new Error("expected ',' or ']' in YAML flow sequence");
        }
        throw new Error("unterminated YAML flow sequence '['");
      }
      if (ch === "{") {
        pos += 1;
        const entries = [];
        skipWs();
        if (text[pos] === "}") {
          pos += 1;
          return vObj(entries);
        }
        while (pos < text.length) {
          skipWs();
          let key;
          if (text[pos] === '"' || text[pos] === "'") {
            key = parseQuoted(text[pos]);
          } else {
            const start = pos;
            while (pos < text.length && text[pos] !== ":" && text[pos] !== "," && text[pos] !== "}") {
              pos += 1;
            }
            key = text.slice(start, pos).trim();
          }
          skipWs();
          if (text[pos] !== ":") throw new Error("expected ':' in YAML flow mapping");
          pos += 1;
          const val = parseNode(d + 1);
          objSet(entries, key, val);
          skipWs();
          if (text[pos] === ",") {
            pos += 1;
            skipWs();
            if (text[pos] === "}") {
              pos += 1;
              return vObj(entries);
            }
            continue;
          }
          if (text[pos] === "}") {
            pos += 1;
            return vObj(entries);
          }
          if (pos >= text.length) {
            throw new Error("unterminated YAML flow mapping '{'");
          }
          throw new Error("expected ',' or '}' in YAML flow mapping");
        }
        throw new Error("unterminated YAML flow mapping '{'");
      }
      if (ch === '"' || ch === "'") {
        return vStr(parseQuoted(ch));
      }
      const start = pos;
      while (pos < text.length && text[pos] !== "," && text[pos] !== "]" && text[pos] !== "}") {
        pos += 1;
      }
      return parseYamlScalar(text.slice(start, pos));
    }

    const val = parseNode(depth);
    skipWs();
    if (pos < text.length) {
      throw new Error("unexpected trailing token in YAML flow value: " + text.slice(pos));
    }
    return val;
  }

  function parseYamlInline(text, depth) {
    const trimmed = text.trim();
    if (!trimmed) return vNull();
    if (trimmed[0] === "[" || trimmed[0] === "{") {
      return parseYamlFlow(trimmed, depth);
    }
    return parseYamlScalar(trimmed);
  }

  function parseYaml(rawInput) {
    const rawLines = normalizeNewlines(rawInput).split("\n");
    const parsedLines = [];

    for (let i = 0; i < rawLines.length; i++) {
      const raw = rawLines[i];
      let indent = 0;
      while (indent < raw.length && raw[indent] === " ") indent += 1;
      if (raw[indent] === "\t") {
        throw new Error("YAML line " + (i + 1) + ": tab indentation is not supported");
      }
      const cleaned = stripYamlComment(raw);
      const trimmed = cleaned.slice(indent);
      parsedLines.push({
        lineNo: i + 1,
        raw: raw,
        indent: indent,
        trimmed: trimmed,
        isBlank: trimmed.length === 0,
      });
    }

    let idx = 0;

    function skipIgnorable() {
      while (idx < parsedLines.length) {
        const ln = parsedLines[idx];
        if (ln.isBlank) {
          idx += 1;
          continue;
        }
        if (ln.indent === 0 && (ln.trimmed === "---" || ln.trimmed === "...")) {
          idx += 1;
          continue;
        }
        break;
      }
    }

    function consumeBlockScalar(parentIndent, header) {
      const style = header[0];
      const chomp = header.length > 1 ? header[1] : "";
      const collected = [];
      let blockIndent = -1;

      while (idx < parsedLines.length) {
        const ln = parsedLines[idx];
        if (ln.raw.trim() === "") {
          collected.push("");
          idx += 1;
          continue;
        }
        if (ln.indent <= parentIndent) break;
        if (blockIndent === -1) blockIndent = ln.indent;
        collected.push(ln.raw.slice(Math.min(blockIndent, ln.raw.length)));
        idx += 1;
      }

      let trailingBlanks = 0;
      while (collected.length > 0 && collected[collected.length - 1] === "") {
        collected.pop();
        trailingBlanks += 1;
      }

      let out;
      if (style === "|") {
        out = collected.join("\n");
      } else {
        let buf = "";
        for (let i = 0; i < collected.length; i++) {
          const line = collected[i];
          if (i === 0) {
            buf += line;
          } else if (line === "") {
            buf += "\n";
          } else if (collected[i - 1] === "") {
            buf += line;
          } else {
            buf += " " + line;
          }
        }
        out = buf;
      }

      if (chomp === "-") {
        return vStr(out);
      }
      if (chomp === "+") {
        return vStr(out + "\n".repeat(1 + trailingBlanks));
      }
      return vStr(collected.length > 0 ? out + "\n" : "");
    }

    function parseBlock(minIndent, depth) {
      if (depth > MAX_DEPTH) throw new Error("YAML nesting depth exceeded");
      skipIgnorable();
      if (idx >= parsedLines.length) return vNull();
      const first = parsedLines[idx];
      if (first.indent < minIndent) return vNull();
      if (first.trimmed === "-" || first.trimmed.startsWith("- ")) {
        return parseSeq(first.indent, depth);
      }
      const kv = splitYamlKeyValue(first.trimmed);
      if (kv) {
        return parseMap(first.indent, depth);
      }
      idx += 1;
      return parseYamlInline(first.trimmed, depth);
    }

    function parseSeq(seqIndent, depth) {
      const items = [];
      while (true) {
        skipIgnorable();
        if (idx >= parsedLines.length) break;
        const ln = parsedLines[idx];
        if (ln.indent !== seqIndent) break;
        if (ln.trimmed !== "-" && !ln.trimmed.startsWith("- ")) break;
        const afterDash = ln.trimmed.length > 1 ? ln.trimmed.slice(2).trim() : "";
        idx += 1;

        if (!afterDash) {
          skipIgnorable();
          if (idx < parsedLines.length && parsedLines[idx].indent > seqIndent) {
            items.push(parseBlock(parsedLines[idx].indent, depth + 1));
          } else {
            items.push(vNull());
          }
          continue;
        }

        if (/^[|>][+-]?$/.test(afterDash)) {
          items.push(consumeBlockScalar(seqIndent, afterDash));
          continue;
        }

        const inlineKv = splitYamlKeyValue(afterDash);
        if (inlineKv) {
          const mapEntries = [];
          const mapIndent = seqIndent + 2;
          let firstVal;
          if (!inlineKv.rest) {
            skipIgnorable();
            if (
              idx < parsedLines.length &&
              (parsedLines[idx].indent > mapIndent ||
                (parsedLines[idx].indent === mapIndent &&
                  (parsedLines[idx].trimmed === "-" || parsedLines[idx].trimmed.startsWith("- "))))
            ) {
              firstVal = parseBlock(parsedLines[idx].indent, depth + 2);
            } else {
              firstVal = vNull();
            }
          } else if (/^[|>][+-]?$/.test(inlineKv.rest)) {
            firstVal = consumeBlockScalar(mapIndent, inlineKv.rest);
          } else {
            firstVal = parseYamlInline(inlineKv.rest, depth + 1);
          }
          objSet(mapEntries, inlineKv.key, firstVal);
          parseMapInto(mapEntries, mapIndent, depth + 1);
          items.push(vObj(mapEntries));
          continue;
        }

        items.push(parseYamlInline(afterDash, depth + 1));
      }
      return vArr(items);
    }

    function parseMapInto(entries, mapIndent, depth) {
      while (true) {
        skipIgnorable();
        if (idx >= parsedLines.length) break;
        const ln = parsedLines[idx];
        if (ln.indent !== mapIndent) break;
        if (ln.trimmed === "-" || ln.trimmed.startsWith("- ")) break;
        const kv = splitYamlKeyValue(ln.trimmed);
        if (!kv) {
          throw new Error("YAML line " + ln.lineNo + ": expected 'key: value' mapping entry");
        }
        idx += 1;
        let val;
        if (!kv.rest) {
          skipIgnorable();
          if (idx < parsedLines.length) {
            const next = parsedLines[idx];
            if (
              next.indent > mapIndent ||
              (next.indent === mapIndent && (next.trimmed === "-" || next.trimmed.startsWith("- ")))
            ) {
              val = parseBlock(next.indent, depth + 1);
            } else {
              val = vNull();
            }
          } else {
            val = vNull();
          }
        } else if (/^[|>][+-]?$/.test(kv.rest)) {
          val = consumeBlockScalar(mapIndent, kv.rest);
        } else {
          val = parseYamlInline(kv.rest, depth + 1);
        }
        objSet(entries, kv.key, val);
      }
    }

    function parseMap(mapIndent, depth) {
      const entries = [];
      parseMapInto(entries, mapIndent, depth);
      return vObj(entries);
    }

    skipIgnorable();
    if (idx >= parsedLines.length) return vNull();
    const root = parseBlock(parsedLines[idx].indent, 0);
    skipIgnorable();
    if (idx < parsedLines.length) {
      throw new Error(
        "YAML line " + parsedLines[idx].lineNo + ": unexpected content '" + parsedLines[idx].trimmed + "'"
      );
    }
    return root;
  }

  // =========================================================================
  // TOML Parser (tables, [[array_of_tables]], dotted keys, multiline strings/arrays)
  // =========================================================================

  function parseTomlKeyPathStr(raw) {
    const src = String(raw || "");
    let pos = 0;

    function skipWs() {
      while (pos < src.length && (src[pos] === " " || src[pos] === "\t")) pos += 1;
    }

    function parseSeg() {
      skipWs();
      if (pos >= src.length) throw new Error("expected key segment");
      if (src[pos] === '"') {
        const res = decodeQuotedString(src, pos, true);
        if (res.error) throw new Error(res.error);
        pos = res.nextPos;
        return res.value;
      }
      if (src[pos] === "'") {
        pos += 1;
        const start = pos;
        while (pos < src.length && src[pos] !== "'" && src[pos] !== "\n") pos += 1;
        if (src[pos] !== "'") throw new Error("unterminated literal key");
        const val = src.slice(start, pos);
        pos += 1;
        return val;
      }
      const start = pos;
      while (pos < src.length && /[A-Za-z0-9_-]/.test(src[pos])) pos += 1;
      if (pos === start) throw new Error("invalid key character '" + src[pos] + "'");
      return src.slice(start, pos);
    }

    const path = [parseSeg()];
    while (true) {
      skipWs();
      if (pos >= src.length) break;
      if (src[pos] === ".") {
        pos += 1;
        path.push(parseSeg());
      } else {
        throw new Error("unexpected character '" + src[pos] + "' in key path");
      }
    }
    return path;
  }

  function parseToml(rawInput) {
    const src = normalizeNewlines(rawInput);
    let pos = 0;

    function lineAt(index) {
      let line = 1;
      for (let i = 0; i < index && i < src.length; i++) {
        if (src[i] === "\n") line += 1;
      }
      return line;
    }

    function fail(msg) {
      throw new Error("TOML line " + lineAt(pos) + ": " + msg);
    }

    function skipWsOnly() {
      while (pos < src.length && (src[pos] === " " || src[pos] === "\t")) pos += 1;
    }

    function skipWsAndComments() {
      while (pos < src.length) {
        const ch = src[pos];
        if (ch === " " || ch === "\t" || ch === "\n") {
          pos += 1;
        } else if (ch === "#") {
          while (pos < src.length && src[pos] !== "\n") pos += 1;
        } else {
          break;
        }
      }
    }

    function skipToLineEnd() {
      skipWsOnly();
      if (src[pos] === "#") {
        while (pos < src.length && src[pos] !== "\n") pos += 1;
      }
      if (pos < src.length && src[pos] !== "\n") {
        fail("unexpected trailing characters on line");
      }
      if (src[pos] === "\n") pos += 1;
    }

    function parseKeySegment() {
      skipWsOnly();
      if (pos >= src.length) fail("expected key");
      if (src[pos] === '"') {
        const res = decodeQuotedString(src, pos, true);
        if (res.error) fail(res.error);
        pos = res.nextPos;
        return res.value;
      }
      if (src[pos] === "'") {
        pos += 1;
        const start = pos;
        while (pos < src.length && src[pos] !== "'" && src[pos] !== "\n") pos += 1;
        if (src[pos] !== "'") fail("unterminated literal key");
        const val = src.slice(start, pos);
        pos += 1;
        return val;
      }
      const start = pos;
      while (pos < src.length && /[A-Za-z0-9_-]/.test(src[pos])) pos += 1;
      if (pos === start) fail("invalid key character '" + src[pos] + "'");
      return src.slice(start, pos);
    }

    function parseKeyPath() {
      const path = [parseKeySegment()];
      while (true) {
        skipWsOnly();
        if (src[pos] === ".") {
          pos += 1;
          path.push(parseKeySegment());
        } else {
          break;
        }
      }
      return path;
    }

    function parseMultilineBasic() {
      pos += 3;
      if (src[pos] === "\n") pos += 1;
      let out = "";
      while (pos < src.length) {
        if (src.startsWith('"""', pos)) {
          pos += 3;
          while (src[pos] === '"') {
            out += '"';
            pos += 1;
          }
          return vStr(out);
        }
        if (src[pos] === "\\") {
          let look = pos + 1;
          while (look < src.length && (src[look] === " " || src[look] === "\t")) look += 1;
          if (src[look] === "\n") {
            pos = look + 1;
            while (pos < src.length && (src[pos] === " " || src[pos] === "\t" || src[pos] === "\n")) {
              pos += 1;
            }
            continue;
          }
          const esc = src[pos + 1];
          if (esc === "n") { out += "\n"; pos += 2; continue; }
          if (esc === "t") { out += "\t"; pos += 2; continue; }
          if (esc === "r") { out += "\r"; pos += 2; continue; }
          if (esc === "b") { out += "\b"; pos += 2; continue; }
          if (esc === "f") { out += "\f"; pos += 2; continue; }
          if (esc === '"') { out += '"'; pos += 2; continue; }
          if (esc === "\\") { out += "\\"; pos += 2; continue; }
          if (esc === "u") {
            const hex = src.slice(pos + 2, pos + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("invalid \\uXXXX escape");
            out += String.fromCharCode(parseInt(hex, 16));
            pos += 6;
            continue;
          }
          if (esc === "U") {
            const hex = src.slice(pos + 2, pos + 10);
            if (!/^[0-9a-fA-F]{8}$/.test(hex)) fail("invalid \\UXXXXXXXX escape");
            out += String.fromCodePoint(parseInt(hex, 16));
            pos += 10;
            continue;
          }
          fail("invalid escape in multiline basic string");
        }
        out += src[pos];
        pos += 1;
      }
      fail("unterminated multiline basic string");
    }

    function parseMultilineLiteral() {
      pos += 3;
      if (src[pos] === "\n") pos += 1;
      const start = pos;
      const end = src.indexOf("'''", pos);
      if (end === -1) fail("unterminated multiline literal string");
      let out = src.slice(start, end);
      pos = end + 3;
      while (src[pos] === "'") {
        out += "'";
        pos += 1;
      }
      return vStr(out);
    }

    function parseValue(depth) {
      if (depth > MAX_DEPTH) fail("TOML nesting depth exceeded");
      skipWsOnly();
      if (pos >= src.length) fail("expected TOML value");
      if (src.startsWith('"""', pos)) return parseMultilineBasic();
      if (src.startsWith("'''", pos)) return parseMultilineLiteral();
      const ch = src[pos];
      if (ch === '"') {
        const res = decodeQuotedString(src, pos, true);
        if (res.error) fail(res.error);
        pos = res.nextPos;
        return vStr(res.value);
      }
      if (ch === "'") {
        pos += 1;
        const start = pos;
        while (pos < src.length && src[pos] !== "'" && src[pos] !== "\n") pos += 1;
        if (src[pos] !== "'") fail("unterminated literal string");
        const val = src.slice(start, pos);
        pos += 1;
        return vStr(val);
      }
      if (ch === "[") {
        pos += 1;
        const items = [];
        while (true) {
          skipWsAndComments();
          if (pos >= src.length) fail("unterminated TOML array");
          if (src[pos] === "]") {
            pos += 1;
            return vArr(items);
          }
          items.push(parseValue(depth + 1));
          skipWsAndComments();
          if (src[pos] === ",") {
            pos += 1;
            continue;
          }
          if (src[pos] === "]") {
            pos += 1;
            return vArr(items);
          }
          fail("expected ',' or ']' in TOML array");
        }
      }
      if (ch === "{") {
        pos += 1;
        const entries = [];
        skipWsOnly();
        if (src[pos] === "}") {
          pos += 1;
          return vObj(entries);
        }
        while (true) {
          skipWsOnly();
          const keyPath = parseKeyPath();
          skipWsOnly();
          if (src[pos] !== "=") fail("expected '=' in inline table");
          pos += 1;
          const val = parseValue(depth + 1);
          insertPath(entries, keyPath, val, false);
          skipWsOnly();
          if (src[pos] === ",") {
            pos += 1;
            continue;
          }
          if (src[pos] === "}") {
            pos += 1;
            return vObj(entries);
          }
          fail("expected ',' or '}' in inline table");
        }
      }

      const start = pos;
      while (
        pos < src.length &&
        src[pos] !== "\n" &&
        src[pos] !== "#" &&
        src[pos] !== "," &&
        src[pos] !== "]" &&
        src[pos] !== "}"
      ) {
        pos += 1;
      }
      const tok = src.slice(start, pos).trim();
      if (!tok) fail("empty TOML value");
      if (tok === "true") return vBool(true);
      if (tok === "false") return vBool(false);
      if (/^0x[0-9a-fA-F_]+$/.test(tok)) {
        const num = parseInt(tok.slice(2).replace(/_/g, ""), 16);
        if (Number.isSafeInteger(num)) return vInt(num);
      }
      if (/^0o[0-7_]+$/.test(tok)) {
        const num = parseInt(tok.slice(2).replace(/_/g, ""), 8);
        if (Number.isSafeInteger(num)) return vInt(num);
      }
      if (/^0b[01_]+$/.test(tok)) {
        const num = parseInt(tok.slice(2).replace(/_/g, ""), 2);
        if (Number.isSafeInteger(num)) return vInt(num);
      }
      if (/^[+-]?(?:0|[1-9][0-9_]*)$/.test(tok)) {
        const clean = tok.replace(/_/g, "");
        const num = Number(clean);
        if (Number.isSafeInteger(num) && clean !== "-0") return vInt(num);
      }
      if (/^[+-]?(?:\d[\d_]*\.\d[\d_]*|\d[\d_]*(?:\.\d[\d_]*)?[eE][+-]?\d[\d_]*)$/.test(tok)) {
        const num = Number(tok.replace(/_/g, ""));
        if (Number.isFinite(num)) return vFloat(num);
      }
      if (/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(tok)) {
        return vStr(tok);
      }
      fail("invalid TOML value '" + tok + "'");
    }

    function navigateTable(rootEntries, path) {
      let cur = rootEntries;
      for (let i = 0; i < path.length; i++) {
        const seg = path[i];
        let existing = objFind(cur, seg);
        if (existing === undefined) {
          existing = vObj([]);
          cur.push([seg, existing]);
          cur = existing.v;
        } else if (existing.k === "obj") {
          cur = existing.v;
        } else if (existing.k === "arr" && existing.v.length > 0 && existing.v[existing.v.length - 1].k === "obj") {
          cur = existing.v[existing.v.length - 1].v;
        } else {
          fail("key '" + seg + "' conflicts with existing non-table value");
        }
      }
      return cur;
    }

    function navigateArrayTable(rootEntries, path) {
      const parent = navigateTable(rootEntries, path.slice(0, -1));
      const last = path[path.length - 1];
      let existing = objFind(parent, last);
      const fresh = vObj([]);
      if (existing === undefined) {
        parent.push([last, vArr([fresh])]);
      } else if (existing.k === "arr") {
        existing.v.push(fresh);
      } else {
        fail("array-of-tables '" + last + "' conflicts with existing non-array value");
      }
      return fresh.v;
    }

    function insertPath(targetEntries, path, val, allowReplace) {
      const parent = navigateTable(targetEntries, path.slice(0, -1));
      const leaf = path[path.length - 1];
      if (!allowReplace && objFind(parent, leaf) !== undefined) {
        fail("duplicate key '" + path.join(".") + "'");
      }
      objSet(parent, leaf, val);
    }

    const root = vObj([]);
    let current = root.v;

    while (pos < src.length) {
      skipWsAndComments();
      if (pos >= src.length) break;
      if (src.startsWith("[[", pos)) {
        pos += 2;
        const path = parseKeyPath();
        skipWsOnly();
        if (!src.startsWith("]]", pos)) fail("expected ']]' closing array-of-tables header");
        pos += 2;
        skipToLineEnd();
        current = navigateArrayTable(root.v, path);
        continue;
      }
      if (src[pos] === "[") {
        pos += 1;
        const path = parseKeyPath();
        skipWsOnly();
        if (src[pos] !== "]") fail("expected ']' closing table header");
        pos += 1;
        skipToLineEnd();
        current = navigateTable(root.v, path);
        continue;
      }
      const keyPath = parseKeyPath();
      skipWsOnly();
      if (src[pos] !== "=") fail("expected '=' after key '" + keyPath.join(".") + "'");
      pos += 1;
      const val = parseValue(0);
      insertPath(current, keyPath, val, false);
      skipToLineEnd();
    }

    return root;
  }

  // =========================================================================
  // INI Parser (mirrors convto/src/data.rs parse_ini 1:1)
  // =========================================================================

  function stripIniSectionTail(line) {
    let inSingle = false;
    let inDouble = false;
    let escaped = false;
    for (let i = 1; i < line.length; i++) {
      const ch = line[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (inDouble && ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"' && !inSingle) inDouble = !inDouble;
      else if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === "]" && !inSingle && !inDouble) {
        const rest = line.slice(i + 1).trim();
        if (rest.length > 0 && rest[0] !== ";" && rest[0] !== "#") {
          throw new Error("unexpected trailing text '" + rest + "' after ']'");
        }
        return line.slice(1, i);
      }
    }
    throw new Error("unterminated '[section]' header");
  }

  function stripIniValueComment(raw) {
    const trimmed = raw.trimStart();
    if (
      trimmed.startsWith(";") ||
      trimmed.startsWith("# ") ||
      trimmed.startsWith("#\t") ||
      trimmed === "#"
    ) {
      return "";
    }
    let inSingle = false;
    let inDouble = false;
    let escaped = false;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (inDouble && ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"' && !inSingle) inDouble = !inDouble;
      else if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (
        (ch === ";" || ch === "#") &&
        !inSingle &&
        !inDouble &&
        i > 0 &&
        (trimmed[i - 1] === " " || trimmed[i - 1] === "\t")
      ) {
        return trimmed.slice(0, i).trimEnd();
      }
    }
    return trimmed.trimEnd();
  }

  function findIniEq(line) {
    let inSingle = false;
    let inDouble = false;
    let escaped = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (inDouble && ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"' && !inSingle) inDouble = !inDouble;
      else if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === "=" && !inSingle && !inDouble) return i;
    }
    return -1;
  }

  function parseIniNumber(t) {
    if (!t) return null;
    const first = t[0];
    if (!((first >= "0" && first <= "9") || first === "+" || first === "-" || first === ".")) {
      return null;
    }
    const unsigned = first === "-" || first === "+" ? t.slice(1) : t;
    const hasLeadingZeroInt =
      unsigned.length > 1 && unsigned[0] === "0" && unsigned[1] >= "0" && unsigned[1] <= "9";
    if (!hasLeadingZeroInt && /^[+-]?\d+$/.test(t)) {
      const num = Number(t);
      if (Number.isSafeInteger(num) && t !== "-0") return vInt(num);
    }
    if (
      !hasLeadingZeroInt &&
      !t.startsWith("0x") &&
      !t.startsWith("0X") &&
      (t.indexOf(".") !== -1 || t.indexOf("e") !== -1 || t.indexOf("E") !== -1) &&
      /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(t)
    ) {
      const f = Number(t);
      if (Number.isFinite(f)) return vFloat(f);
    }
    return null;
  }

  function parseIniKey(raw) {
    const t = raw.trim();
    if (!t) throw new Error("empty key before '='");
    if (t.length >= 2 && t[0] === '"' && t[t.length - 1] === '"') {
      const parsed = parseJson(t);
      if (parsed.k !== "str") throw new Error("invalid quoted key");
      return parsed.v;
    }
    if (t.length >= 2 && t[0] === "'" && t[t.length - 1] === "'") {
      return t.slice(1, -1).replace(/''/g, "'");
    }
    return t;
  }

  function parseIniScalar(raw) {
    const t = stripIniValueComment(raw);
    if (!t) return vStr("");
    if (t.length >= 2 && t[0] === '"' && t[t.length - 1] === '"') {
      return parseJson(t);
    }
    if (t.length >= 2 && t[0] === "'" && t[t.length - 1] === "'") {
      return vStr(t.slice(1, -1).replace(/''/g, "'"));
    }
    if (t === "true" || t === "True" || t === "TRUE") return vBool(true);
    if (t === "false" || t === "False" || t === "FALSE") return vBool(false);
    if (t === "null" || t === "Null" || t === "NULL") return vNull();
    const num = parseIniNumber(t);
    if (num !== null) return num;
    return vStr(t);
  }

  function parseIni(rawInput) {
    const lines = normalizeNewlines(rawInput).split("\n");
    const root = [];
    let currentPath = [];

    function ensureTable(entries, path) {
      let cur = entries;
      for (let i = 0; i < path.length; i++) {
        const seg = path[i];
        let existing = objFind(cur, seg);
        if (existing === undefined) {
          existing = vObj([]);
          cur.push([seg, existing]);
          cur = existing.v;
        } else if (existing.k === "obj") {
          cur = existing.v;
        } else {
          throw new Error("section '" + seg + "' conflicts with existing scalar value");
        }
      }
      return cur;
    }

    for (let i = 0; i < lines.length; i++) {
      const lineno = i + 1;
      const trimmed = lines[i].trimStart();
      if (!trimmed || trimmed[0] === ";" || trimmed[0] === "#") continue;
      if (trimmed[0] === "[") {
        let header;
        try {
          header = stripIniSectionTail(trimmed);
        } catch (err) {
          throw new Error("INI line " + lineno + ": " + err.message);
        }
        let path;
        try {
          path = parseTomlKeyPathStr(header);
        } catch (err) {
          throw new Error("INI line " + lineno + ": invalid section header (" + err.message + ")");
        }
        if (path.length > MAX_DEPTH) {
          throw new Error("INI line " + lineno + ": maximum nesting depth (" + MAX_DEPTH + ") exceeded");
        }
        try {
          ensureTable(root, path);
        } catch (err) {
          throw new Error("INI line " + lineno + ": " + err.message);
        }
        currentPath = path;
        continue;
      }
      const eq = findIniEq(trimmed);
      if (eq === -1) {
        throw new Error("INI line " + lineno + ": expected 'key = value' or '[section]'");
      }
      let key;
      let val;
      try {
        key = parseIniKey(trimmed.slice(0, eq));
        val = parseIniScalar(trimmed.slice(eq + 1));
        const target = ensureTable(root, currentPath);
        objSet(target, key, val);
      } catch (err) {
        throw new Error("INI line " + lineno + ": " + err.message);
      }
    }

    return vObj(root);
  }

  // =========================================================================
  // CSV / TSV Parser (RFC 4180)
  // =========================================================================

  function parseDelimited(rawInput, delim) {
    const text = stripBom(String(rawInput));
    if (!text.trim()) return vArr([]);

    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    let fieldStarted = false;
    let afterCloseQuote = false;
    let i = 0;

    while (i < text.length) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i += 2;
          } else {
            inQuotes = false;
            afterCloseQuote = true;
            i += 1;
          }
        } else {
          field += ch;
          i += 1;
        }
        continue;
      }

      if (afterCloseQuote) {
        if (ch === delim) {
          row.push(field);
          field = "";
          fieldStarted = false;
          afterCloseQuote = false;
          i += 1;
          continue;
        }
        if (ch === "\r" || ch === "\n") {
          row.push(field);
          rows.push(row);
          row = [];
          field = "";
          fieldStarted = false;
          afterCloseQuote = false;
          if (ch === "\r" && text[i + 1] === "\n") i += 2;
          else i += 1;
          continue;
        }
        throw new Error(
          "CSV/TSV parse error: unexpected character '" + ch + "' after closing quote"
        );
      }

      if (!fieldStarted && ch === '"') {
        inQuotes = true;
        fieldStarted = true;
        i += 1;
        continue;
      }

      if (ch === delim) {
        row.push(field);
        field = "";
        fieldStarted = false;
        i += 1;
        continue;
      }

      if (ch === "\r" || ch === "\n") {
        row.push(field);
        if (!(row.length === 1 && row[0] === "" && !fieldStarted)) {
          rows.push(row);
        }
        row = [];
        field = "";
        fieldStarted = false;
        if (ch === "\r" && text[i + 1] === "\n") i += 2;
        else i += 1;
        continue;
      }

      field += ch;
      fieldStarted = true;
      i += 1;
    }

    if (inQuotes) {
      throw new Error("CSV/TSV parse error: unterminated quoted field");
    }
    if (fieldStarted || row.length > 0 || afterCloseQuote) {
      row.push(field);
      rows.push(row);
    }

    if (rows.length === 0) return vArr([]);
    const headers = rows[0];
    const items = [];
    for (let r = 1; r < rows.length; r++) {
      const cells = rows[r];
      const entries = [];
      for (let c = 0; c < headers.length; c++) {
        entries.push([headers[c], vStr(c < cells.length ? cells[c] : "")]);
      }
      items.push(vObj(entries));
    }
    return vArr(items);
  }

  // =========================================================================
  // Emitters (JSON, JSONL, YAML, TOML, INI, CSV, TSV)
  // =========================================================================

  function normalizeOptions(opts) {
    const o = opts || {};
    const compact = Boolean(o.compact);
    const sortKeys = Boolean(o.sortKeys);
    let indent = Number(o.indent == null ? 2 : o.indent);
    if (!Number.isInteger(indent) || indent < 1 || indent > 8) {
      throw new Error("invalid --indent '" + o.indent + "' (expected integer 1..8)");
    }
    return { compact: compact, sortKeys: sortKeys, indent: indent };
  }

  function writeJsonNode(val, curIndent, step, pretty) {
    if (val.k === "null") return "null";
    if (val.k === "bool") return val.v ? "true" : "false";
    if (val.k === "int") return String(val.v);
    if (val.k === "float") return formatFloat(val.v);
    if (val.k === "str") return escapeJsonString(val.v);
    if (val.k === "arr") {
      if (val.v.length === 0) return "[]";
      if (!pretty) {
        return "[" + val.v.map(function (it) { return writeJsonNode(it, 0, step, false); }).join(",") + "]";
      }
      const nextIndent = curIndent + step;
      const pad = " ".repeat(nextIndent);
      const closePad = " ".repeat(curIndent);
      const parts = val.v.map(function (it) {
        return pad + writeJsonNode(it, nextIndent, step, true);
      });
      return "[\n" + parts.join(",\n") + "\n" + closePad + "]";
    }
    if (val.k === "obj") {
      if (val.v.length === 0) return "{}";
      if (!pretty) {
        return (
          "{" +
          val.v
            .map(function (pair) {
              return escapeJsonString(pair[0]) + ":" + writeJsonNode(pair[1], 0, step, false);
            })
            .join(",") +
          "}"
        );
      }
      const nextIndent = curIndent + step;
      const pad = " ".repeat(nextIndent);
      const closePad = " ".repeat(curIndent);
      const parts = val.v.map(function (pair) {
        return pad + escapeJsonString(pair[0]) + ": " + writeJsonNode(pair[1], nextIndent, step, true);
      });
      return "{\n" + parts.join(",\n") + "\n" + closePad + "}";
    }
    return "null";
  }

  function emitJson(val, opts) {
    return writeJsonNode(val, 0, opts.indent, !opts.compact) + "\n";
  }

  function emitJsonl(val) {
    if (val.k === "arr") {
      if (val.v.length === 0) return "";
      return (
        val.v
          .map(function (it) {
            return writeJsonNode(it, 0, 2, false);
          })
          .join("\n") + "\n"
      );
    }
    return writeJsonNode(val, 0, 2, false) + "\n";
  }

  const YAML_RESERVED = new Set([
    "true", "false", "null", "yes", "no", "on", "off",
    "True", "False", "Null", "Yes", "No", "On", "Off",
    "TRUE", "FALSE", "NULL", "YES", "NO", "ON", "OFF", "~",
  ]);

  function writeYamlKey(k) {
    if (
      k.length > 0 &&
      /^[A-Za-z0-9_.-]+$/.test(k) &&
      !YAML_RESERVED.has(k) &&
      !(/^[0-9+\-.]/.test(k) && Number.isFinite(Number(k)))
    ) {
      return k;
    }
    return escapeJsonString(k);
  }

  function writeYamlStr(s) {
    if (
      s.length === 0 ||
      s[0] === " " ||
      s[s.length - 1] === " " ||
      /[\x00-\x1f\x7f]/.test(s) ||
      s.indexOf(": ") !== -1 ||
      s.indexOf(" #") !== -1 ||
      s[s.length - 1] === ":" ||
      YAML_RESERVED.has(s) ||
      /^[\-#?:[\]{},&*!|>'"%@`]/.test(s) ||
      /^[+-]?(?:0x[0-9a-fA-F_]+|0o[0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)$/.test(s)
    ) {
      return escapeJsonString(s);
    }
    return s;
  }

  function writeYamlMap(entries, indent, step) {
    let out = "";
    const pad = " ".repeat(indent);
    const childPad = " ".repeat(indent + step);
    for (let i = 0; i < entries.length; i++) {
      if (i > 0) out += "\n" + pad;
      const k = entries[i][0];
      const v = entries[i][1];
      out += writeYamlKey(k) + ":";
      if ((v.k === "arr" && v.v.length > 0) || (v.k === "obj" && v.v.length > 0)) {
        out += "\n" + childPad + writeYamlNode(v, indent + step, step);
      } else {
        out += " " + writeYamlNode(v, indent + step, step);
      }
    }
    return out;
  }

  function writeYamlNode(val, indent, step) {
    if (val.k === "null") return "null";
    if (val.k === "bool") return val.v ? "true" : "false";
    if (val.k === "int") return String(val.v);
    if (val.k === "float") return formatFloat(val.v);
    if (val.k === "str") return writeYamlStr(val.v);
    if (val.k === "arr") {
      if (val.v.length === 0) return "[]";
      let out = "";
      const pad = " ".repeat(indent);
      const nestedPad = " ".repeat(indent + step);
      for (let i = 0; i < val.v.length; i++) {
        if (i > 0) out += "\n" + pad;
        const item = val.v[i];
        if (item.k === "obj" && item.v.length > 0) {
          out += "- " + writeYamlMap(item.v, indent + 2, step);
        } else if (item.k === "arr" && item.v.length > 0) {
          out += "-\n" + nestedPad + writeYamlNode(item, indent + step, step);
        } else {
          out += "- " + writeYamlNode(item, indent + 2, step);
        }
      }
      return out;
    }
    if (val.k === "obj") {
      if (val.v.length === 0) return "{}";
      return writeYamlMap(val.v, indent, step);
    }
    return "null";
  }

  function emitYaml(val, opts) {
    if (opts.compact) {
      return writeJsonNode(val, 0, opts.indent, false) + "\n";
    }
    const body = writeYamlNode(val, 0, opts.indent);
    return body.endsWith("\n") ? body : body + "\n";
  }

  function writeTomlKey(k) {
    if (k.length > 0 && /^[A-Za-z0-9_-]+$/.test(k)) return k;
    return escapeJsonString(k);
  }

  function writeTomlPath(path) {
    return path.map(writeTomlKey).join(".");
  }

  function isArrayOfTables(val) {
    return (
      val.k === "arr" &&
      val.v.length > 0 &&
      val.v.every(function (item) {
        return item.k === "obj";
      })
    );
  }

  function writeTomlInline(val, compact) {
    if (val.k === "null") {
      throw new Error("TOML does not support null values inside arrays");
    }
    if (val.k === "bool") return val.v ? "true" : "false";
    if (val.k === "int") return String(val.v);
    if (val.k === "float") {
      if (!Number.isFinite(val.v)) throw new Error("TOML does not support non-finite float values");
      return formatFloat(val.v);
    }
    if (val.k === "str") return escapeJsonString(val.v);
    if (val.k === "arr") {
      const sep = compact ? "," : ", ";
      return "[" + val.v.map(function (it) { return writeTomlInline(it, compact); }).join(sep) + "]";
    }
    if (val.k === "obj") {
      const sep = compact ? "," : ", ";
      const eq = compact ? "=" : " = ";
      const parts = [];
      for (let i = 0; i < val.v.length; i++) {
        const pair = val.v[i];
        if (pair[1].k === "null") continue;
        parts.push(writeTomlKey(pair[0]) + eq + writeTomlInline(pair[1], compact));
      }
      return (compact ? "{" : "{ ") + parts.join(sep) + (compact ? "}" : " }");
    }
    throw new Error("unsupported TOML value");
  }

  function writeTomlTable(path, entries, compact, outObj) {
    const eq = compact ? "=" : " = ";
    for (let i = 0; i < entries.length; i++) {
      const k = entries[i][0];
      const v = entries[i][1];
      if (v.k === "obj" || isArrayOfTables(v) || v.k === "null") continue;
      outObj.text += writeTomlKey(k) + eq + writeTomlInline(v, compact) + "\n";
    }
    for (let i = 0; i < entries.length; i++) {
      const k = entries[i][0];
      const v = entries[i][1];
      if (v.k === "obj") {
        path.push(k);
        if (!compact && outObj.text.length > 0 && !outObj.text.endsWith("\n\n")) {
          outObj.text += "\n";
        }
        outObj.text += "[" + writeTomlPath(path) + "]\n";
        writeTomlTable(path, v.v, compact, outObj);
        path.pop();
      } else if (isArrayOfTables(v)) {
        path.push(k);
        for (let j = 0; j < v.v.length; j++) {
          if (!compact && outObj.text.length > 0 && !outObj.text.endsWith("\n\n")) {
            outObj.text += "\n";
          }
          outObj.text += "[[" + writeTomlPath(path) + "]]\n";
          writeTomlTable(path, v.v[j].v, compact, outObj);
        }
        path.pop();
      }
    }
  }

  function emitToml(val, opts) {
    const outObj = { text: "" };
    const path = [];
    if (val.k === "obj") {
      writeTomlTable(path, val.v, opts.compact, outObj);
    } else if (val.k === "arr") {
      if (isArrayOfTables(val)) {
        path.push("items");
        for (let i = 0; i < val.v.length; i++) {
          if (!opts.compact && outObj.text.length > 0 && !outObj.text.endsWith("\n\n")) {
            outObj.text += "\n";
          }
          outObj.text += "[[" + writeTomlPath(path) + "]]\n";
          writeTomlTable(path, val.v[i].v, opts.compact, outObj);
        }
        path.pop();
      } else {
        outObj.text += (opts.compact ? "items=" : "items = ") + writeTomlInline(val, opts.compact) + "\n";
      }
    } else {
      throw new Error("TOML requires an object/table root (or array of tables)");
    }
    if (outObj.text.length > 0 && !outObj.text.endsWith("\n")) {
      outObj.text += "\n";
    }
    return outObj.text;
  }

  // INI Emitter (mirrors convto/src/data.rs emit_ini_with_options 1:1)
  const INI_RESERVED = new Set([
    "true", "True", "TRUE", "false", "False", "FALSE", "null", "Null", "NULL",
  ]);

  function writeIniKey(k) {
    const safeBare =
      k.length > 0 &&
      !/^[ \t[;#"']/.test(k) &&
      !/[ \t]$/.test(k) &&
      !/[\x00-\x1f\x7f=]/.test(k);
    return safeBare ? k : escapeJsonString(k);
  }

  function writeIniStr(s) {
    const needsQuote =
      s.length === 0 ||
      /^[ \t"';#]/.test(s) ||
      /[ \t]$/.test(s) ||
      /[\x00-\x1f\x7f]/.test(s) ||
      s.indexOf(" ;") !== -1 ||
      s.indexOf("\t;") !== -1 ||
      s.indexOf(" #") !== -1 ||
      s.indexOf("\t#") !== -1 ||
      INI_RESERVED.has(s) ||
      parseIniNumber(s) !== null;
    return needsQuote ? escapeJsonString(s) : s;
  }

  function writeIniVal(val) {
    if (val.k === "null") return "null";
    if (val.k === "bool") return val.v ? "true" : "false";
    if (val.k === "int") return String(val.v);
    if (val.k === "float") return Number.isFinite(val.v) ? formatFloat(val.v) : "null";
    if (val.k === "str") return writeIniStr(val.v);
    if (val.k === "arr") return writeIniStr(writeJsonNode(val, 0, 2, false));
    throw new Error("INI does not support inline nested objects as scalar values");
  }

  function writeIniTable(path, entries, compact, outObj) {
    const eq = compact ? "=" : " = ";
    for (let i = 0; i < entries.length; i++) {
      const k = entries[i][0];
      const v = entries[i][1];
      if (v.k === "obj") continue;
      outObj.text += writeIniKey(k) + eq + writeIniVal(v) + "\n";
    }
    for (let i = 0; i < entries.length; i++) {
      const k = entries[i][0];
      const v = entries[i][1];
      if (v.k === "obj") {
        path.push(k);
        if (!compact && outObj.text.length > 0 && !outObj.text.endsWith("\n\n")) {
          outObj.text += "\n";
        }
        outObj.text += "[" + writeTomlPath(path) + "]\n";
        writeIniTable(path, v.v, compact, outObj);
        path.pop();
      }
    }
  }

  function emitIni(val, opts) {
    if (val.k !== "obj") {
      throw new Error("INI output requires an object/table root");
    }
    const outObj = { text: "" };
    writeIniTable([], val.v, opts.compact, outObj);
    if (outObj.text.length > 0 && !outObj.text.endsWith("\n")) {
      outObj.text += "\n";
    }
    return outObj.text;
  }

  function formatDelimCell(cell, delim, singleCol) {
    const needsQuote =
      (singleCol && cell.length === 0) ||
      cell.indexOf(delim) !== -1 ||
      cell.indexOf('"') !== -1 ||
      cell.indexOf("\n") !== -1 ||
      cell.indexOf("\r") !== -1;
    if (!needsQuote) return cell;
    return '"' + cell.replace(/"/g, '""') + '"';
  }

  function emitDelimited(val, delim, opts) {
    let rows;
    if (val.k === "arr") {
      if (val.v.length === 0) return "";
      rows = [];
      for (let i = 0; i < val.v.length; i++) {
        if (val.v[i].k !== "obj") {
          throw new Error("CSV/TSV output requires an array of objects or a single object");
        }
        rows.push(val.v[i].v);
      }
    } else if (val.k === "obj") {
      if (val.v.length === 1 && isArrayOfTables(val.v[0][1])) {
        return emitDelimited(val.v[0][1], delim, opts);
      }
      rows = [val.v];
    } else {
      throw new Error("CSV/TSV output requires an object or array of objects");
    }

    const headers = [];
    const seen = new Set();
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c < rows[r].length; c++) {
        const key = rows[r][c][0];
        if (!seen.has(key)) {
          seen.add(key);
          headers.push(key);
        }
      }
    }
    if (opts.sortKeys) {
      headers.sort(compareLex);
    }

    const singleCol = headers.length === 1;
    const lines = [];
    lines.push(
      headers
        .map(function (h) {
          return formatDelimCell(h, delim, singleCol);
        })
        .join(delim)
    );

    for (let r = 0; r < rows.length; r++) {
      const obj = rows[r];
      const cells = [];
      for (let c = 0; c < headers.length; c++) {
        const h = headers[c];
        const v = objFind(obj, h);
        if (v === undefined || v.k === "null") {
          cells.push(singleCol ? '""' : "");
        } else if (v.k === "str") {
          cells.push(formatDelimCell(v.v, delim, singleCol));
        } else if (v.k === "bool") {
          cells.push(v.v ? "true" : "false");
        } else if (v.k === "int") {
          cells.push(String(v.v));
        } else if (v.k === "float") {
          cells.push(String(v.v));
        } else {
          cells.push(formatDelimCell(writeJsonNode(v, 0, 2, false), delim, singleCol));
        }
      }
      lines.push(cells.join(delim));
    }

    return lines.join("\n") + "\n";
  }

  // =========================================================================
  // ENV (.env / dotenv) Parser & Serializer (mirrors convto/src/data.rs)
  // =========================================================================

  function isValidEnvKey(key) {
    if (!key || key.length === 0) return false;
    for (let i = 0; i < key.length; i++) {
      const c = key.charCodeAt(i);
      if (c < 0x20 || c === 0x7f || c === 0x20 || c === 0x09 || c === 0x3d || c === 0x23 || c === 0x27 || c === 0x22) {
        return false;
      }
    }
    return true;
  }

  function stripEnvUnquotedComment(raw) {
    let trimmed = raw.replace(/^[ \t]+/, "");
    if (trimmed === "#" || trimmed.startsWith("# ") || trimmed.startsWith("#\t")) {
      return "";
    }
    for (let i = 0; i < trimmed.length; i++) {
      if (trimmed[i] === "#" && i > 0 && (trimmed[i - 1] === " " || trimmed[i - 1] === "\t")) {
        return trimmed.slice(0, i).replace(/[ \t]+$/, "");
      }
    }
    return trimmed.replace(/[ \t]+$/, "");
  }

  function parseEnv(input) {
    const text = stripBom(String(input == null ? "" : input));
    let pos = 0;
    let lineno = 1;
    const entries = [];

    while (pos < text.length) {
      while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) pos += 1;
      if (pos >= text.length) break;

      if (text[pos] === "\r") {
        pos += 1;
        if (text[pos] === "\n") pos += 1;
        lineno += 1;
        continue;
      }
      if (text[pos] === "\n") {
        pos += 1;
        lineno += 1;
        continue;
      }
      if (text[pos] === "#") {
        while (pos < text.length && text[pos] !== "\r" && text[pos] !== "\n") pos += 1;
        continue;
      }

      const entryLine = lineno;
      if (text.startsWith("export", pos) && (text[pos + 6] === " " || text[pos + 6] === "\t")) {
        pos += 6;
        while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) pos += 1;
      }

      const keyStart = pos;
      let eqPos = -1;
      while (pos < text.length && text[pos] !== "\r" && text[pos] !== "\n") {
        if (text[pos] === "=") {
          eqPos = pos;
          break;
        }
        pos += 1;
      }
      if (eqPos === -1) {
        throw new Error("ENV line " + entryLine + ": expected 'KEY=VALUE'");
      }

      const rawKey = text.slice(keyStart, eqPos).replace(/^[ \t]+|[ \t]+$/g, "");
      if (!rawKey) {
        throw new Error("ENV line " + entryLine + ": empty key before '='");
      }
      if (!isValidEnvKey(rawKey)) {
        throw new Error("ENV line " + entryLine + ": invalid key '" + rawKey + "'");
      }

      pos = eqPos + 1;
      while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) pos += 1;

      let valStr = "";
      if (pos >= text.length || text[pos] === "\r" || text[pos] === "\n") {
        valStr = "";
      } else if (text[pos] === '"') {
        pos += 1;
        let out = "";
        let closed = false;
        while (pos < text.length) {
          const ch = text[pos];
          if (ch === '"') {
            pos += 1;
            closed = true;
            break;
          }
          if (ch === "\\") {
            pos += 1;
            if (pos >= text.length) break;
            const esc = text[pos];
            if (esc === "n") {
              out += "\n";
              pos += 1;
            } else if (esc === "r") {
              out += "\r";
              pos += 1;
            } else if (esc === "t") {
              out += "\t";
              pos += 1;
            } else if (esc === '"') {
              out += '"';
              pos += 1;
            } else if (esc === "\\") {
              out += "\\";
              pos += 1;
            } else if (esc === "$") {
              out += "$";
              pos += 1;
            } else if (esc === "0") {
              out += "\0";
              pos += 1;
            } else if (esc === "\r") {
              pos += 1;
              if (text[pos] === "\n") pos += 1;
              lineno += 1;
            } else if (esc === "\n") {
              pos += 1;
              lineno += 1;
            } else {
              out += "\\" + esc;
              pos += 1;
            }
            continue;
          }
          if (ch === "\r") {
            pos += 1;
            if (text[pos] === "\n") pos += 1;
            out += "\n";
            lineno += 1;
            continue;
          }
          if (ch === "\n") {
            pos += 1;
            out += "\n";
            lineno += 1;
            continue;
          }
          out += ch;
          pos += 1;
        }
        if (!closed) {
          throw new Error("ENV line " + entryLine + ": unterminated double-quoted value");
        }
        while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) pos += 1;
        if (pos < text.length && text[pos] === "#") {
          while (pos < text.length && text[pos] !== "\r" && text[pos] !== "\n") pos += 1;
        } else if (pos < text.length && text[pos] !== "\r" && text[pos] !== "\n") {
          throw new Error("ENV line " + lineno + ": unexpected trailing characters after closing quote");
        }
        valStr = out;
      } else if (text[pos] === "'") {
        pos += 1;
        let out = "";
        let closed = false;
        while (pos < text.length) {
          const ch = text[pos];
          if (ch === "'") {
            pos += 1;
            closed = true;
            break;
          }
          if (ch === "\r") {
            pos += 1;
            if (text[pos] === "\n") pos += 1;
            out += "\n";
            lineno += 1;
            continue;
          }
          if (ch === "\n") {
            pos += 1;
            out += "\n";
            lineno += 1;
            continue;
          }
          out += ch;
          pos += 1;
        }
        if (!closed) {
          throw new Error("ENV line " + entryLine + ": unterminated single-quoted value");
        }
        while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) pos += 1;
        if (pos < text.length && text[pos] === "#") {
          while (pos < text.length && text[pos] !== "\r" && text[pos] !== "\n") pos += 1;
        } else if (pos < text.length && text[pos] !== "\r" && text[pos] !== "\n") {
          throw new Error("ENV line " + lineno + ": unexpected trailing characters after closing quote");
        }
        valStr = out;
      } else {
        const valStart = pos;
        while (pos < text.length && text[pos] !== "\r" && text[pos] !== "\n") pos += 1;
        valStr = stripEnvUnquotedComment(text.slice(valStart, pos));
      }

      objSet(entries, rawKey, vStr(valStr));

      if (pos < text.length) {
        if (text[pos] === "\r") {
          pos += 1;
          if (text[pos] === "\n") pos += 1;
          lineno += 1;
        } else if (text[pos] === "\n") {
          pos += 1;
          lineno += 1;
        }
      }
    }

    return vObj(entries);
  }

  function formatEnvStr(s) {
    if (!s) return "";
    let needsQuote =
      s[0] === " " ||
      s[0] === "\t" ||
      s[0] === '"' ||
      s[0] === "'" ||
      s[0] === "#" ||
      s[s.length - 1] === " " ||
      s[s.length - 1] === "\t";
    if (!needsQuote) {
      let prevWs = false;
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 0x20 || c === 0x7f || c === 0x22 || c === 0x27 || c === 0x5c || (prevWs && c === 0x23)) {
          needsQuote = true;
          break;
        }
        prevWs = c === 0x20 || c === 0x09;
      }
    }
    if (!needsQuote) return s;
    let out = '"';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') out += '\\"';
      else if (ch === "\\") out += "\\\\";
      else if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (ch === "\t") out += "\\t";
      else if (ch === "\0") out += "\\0";
      else out += ch;
    }
    out += '"';
    return out;
  }

  function formatEnvVal(val) {
    if (val.k === "null" || val.k === "obj") return "";
    if (val.k === "bool") return val.v ? "true" : "false";
    if (val.k === "int") return String(val.v);
    if (val.k === "float") return Number.isFinite(val.v) ? formatFloat(val.v) : "";
    if (val.k === "str") return formatEnvStr(val.v);
    return formatEnvStr(writeJsonNode(val, 0, 2, false));
  }

  function flattenEnvEntries(prefix, entries, depth, seen, flat) {
    if (depth > MAX_DEPTH) {
      throw new Error("ENV: maximum nesting depth (" + MAX_DEPTH + ") exceeded while flattening object");
    }
    for (let i = 0; i < entries.length; i++) {
      const k = entries[i][0];
      const v = entries[i][1];
      const fullKey = prefix ? prefix + "_" + k : k;
      if (v.k === "obj" && v.v.length > 0) {
        flattenEnvEntries(fullKey, v.v, depth + 1, seen, flat);
      } else {
        if (!isValidEnvKey(fullKey)) {
          throw new Error("ENV key '" + fullKey + "' contains invalid characters");
        }
        if (seen.has(fullKey)) {
          throw new Error("ENV output key collision on flattened key '" + fullKey + "'");
        }
        seen.add(fullKey);
        flat.push([fullKey, v]);
      }
    }
  }

  function emitEnv(val, opts) {
    if (val.k !== "obj") {
      throw new Error("ENV output requires an object/map root");
    }
    const seen = new Set();
    const flat = [];
    flattenEnvEntries("", val.v, 0, seen, flat);
    if (opts && opts.sortKeys) {
      flat.sort(function (a, b) {
        return compareLex(a[0], b[0]);
      });
    }
    if (flat.length === 0) return "";
    return (
      flat
        .map(function (pair) {
          return pair[0] + "=" + formatEnvVal(pair[1]);
        })
        .join("\n") + "\n"
    );
  }

  // =========================================================================
  // XML 1.0 Parser & Serializer (XXE/DOCTYPE-safe, depth-bounded, 1:1 data.rs)
  // =========================================================================

  function isXmlNameStart(ch) {
    if (!ch) return false;
    const code = ch.charCodeAt(0);
    if (code < 0x80) {
      return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 58;
    }
    return !/\s/.test(ch) && code >= 0x20;
  }

  function isXmlNameChar(ch) {
    if (!ch) return false;
    const code = ch.charCodeAt(0);
    if (code < 0x80) {
      return (
        isXmlNameStart(ch) ||
        (code >= 48 && code <= 57) ||
        code === 45 ||
        code === 46
      );
    }
    return !/\s/.test(ch) && code >= 0x20;
  }

  function isValidXmlName(name) {
    if (!name || !isXmlNameStart(name[0])) return false;
    for (let i = 1; i < name.length; i++) {
      if (!isXmlNameChar(name[i])) return false;
    }
    return true;
  }

  function parseXml(input) {
    const src = stripBom(String(input == null ? "" : input));
    let pos = 0;
    let depth = 0;

    function lineAt(offset) {
      let line = 1;
      for (let i = 0; i < offset && i < src.length; i++) {
        if (src[i] === "\n") line += 1;
      }
      return line;
    }

    function skipWs() {
      while (pos < src.length && (src[pos] === " " || src[pos] === "\t" || src[pos] === "\n" || src[pos] === "\r")) {
        pos += 1;
      }
    }

    function skipComment() {
      const start = pos;
      pos += 4; // skip <!--
      const end = src.indexOf("-->", pos);
      if (end === -1) {
        throw new Error("XML line " + lineAt(start) + ": unterminated comment");
      }
      if (src.slice(pos, end).indexOf("--") !== -1) {
        throw new Error("XML line " + lineAt(start) + ": '--' is not allowed inside XML comments");
      }
      pos = end + 3;
    }

    function skipPi() {
      const start = pos;
      pos += 2; // skip <?
      const end = src.indexOf("?>", pos);
      if (end === -1) {
        throw new Error("XML line " + lineAt(start) + ": unterminated processing instruction");
      }
      pos = end + 2;
    }

    function skipDoctype() {
      const start = pos;
      pos += 9; // skip <!DOCTYPE
      let bracketDepth = 0;
      let quote = null;
      while (pos < src.length) {
        const ch = src[pos];
        if (quote) {
          if (ch === quote) quote = null;
          pos += 1;
          continue;
        }
        if (src.startsWith("<!--", pos)) {
          skipComment();
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
          pos += 1;
          continue;
        }
        if (ch === "[") {
          bracketDepth += 1;
          pos += 1;
          continue;
        }
        if (ch === "]") {
          if (bracketDepth > 0) bracketDepth -= 1;
          pos += 1;
          continue;
        }
        if (ch === ">" && bracketDepth === 0) {
          pos += 1;
          return;
        }
        pos += 1;
      }
      throw new Error("XML line " + lineAt(start) + ": unterminated DOCTYPE declaration");
    }

    function parseName() {
      const start = pos;
      if (pos >= src.length || !isXmlNameStart(src[pos])) {
        throw new Error("XML line " + lineAt(start) + ": expected valid XML name");
      }
      pos += 1;
      while (pos < src.length && isXmlNameChar(src[pos])) pos += 1;
      return src.slice(start, pos);
    }

    function decodeEntities(raw, baseOffset) {
      let out = "";
      let i = 0;
      while (i < raw.length) {
        const ch = raw[i];
        if (ch === "\r") {
          out += "\n";
          i += raw[i + 1] === "\n" ? 2 : 1;
          continue;
        }
        if (ch === "&") {
          const semi = raw.indexOf(";", i + 1);
          if (semi === -1) {
            throw new Error("XML line " + lineAt(baseOffset + i) + ": unterminated entity reference");
          }
          const ent = raw.slice(i + 1, semi);
          if (ent === "amp") out += "&";
          else if (ent === "lt") out += "<";
          else if (ent === "gt") out += ">";
          else if (ent === "quot") out += '"';
          else if (ent === "apos") out += "'";
          else if (ent.startsWith("#x") || ent.startsWith("#X")) {
            const hex = ent.slice(2);
            if (!/^[0-9a-fA-F]+$/.test(hex)) {
              throw new Error("XML line " + lineAt(baseOffset + i) + ": invalid hex entity '&" + ent + ";'");
            }
            const cp = parseInt(hex, 16);
            if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
              throw new Error("XML line " + lineAt(baseOffset + i) + ": invalid XML character reference");
            }
            out += String.fromCodePoint(cp);
          } else if (ent.startsWith("#")) {
            const dec = ent.slice(1);
            if (!/^[0-9]+$/.test(dec)) {
              throw new Error("XML line " + lineAt(baseOffset + i) + ": invalid decimal entity '&" + ent + ";'");
            }
            const cp = parseInt(dec, 10);
            if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
              throw new Error("XML line " + lineAt(baseOffset + i) + ": invalid XML character reference");
            }
            out += String.fromCodePoint(cp);
          } else {
            throw new Error("XML line " + lineAt(baseOffset + i) + ": unsupported entity '&" + ent + ";'");
          }
          i = semi + 1;
          continue;
        }
        out += ch;
        i += 1;
      }
      return out;
    }

    function parseElement() {
      const openPos = pos;
      depth += 1;
      if (depth > MAX_DEPTH) {
        throw new Error("XML line " + lineAt(openPos) + ": maximum nesting depth (" + MAX_DEPTH + ") exceeded");
      }
      pos += 1; // skip '<'
      const tagName = parseName();
      const attrs = [];
      const seenAttrs = new Set();
      let selfClosing = false;

      while (true) {
        const wsStart = pos;
        skipWs();
        const hadWs = pos > wsStart;
        if (pos >= src.length) {
          throw new Error("XML line " + lineAt(openPos) + ": unterminated start tag '<" + tagName + ">'");
        }
        if (src[pos] === ">") {
          pos += 1;
          selfClosing = false;
          break;
        }
        if (src.startsWith("/>", pos)) {
          pos += 2;
          selfClosing = true;
          break;
        }
        if (!hadWs) {
          throw new Error("XML line " + lineAt(pos) + ": expected whitespace before attribute in '<" + tagName + ">'");
        }
        const attrPos = pos;
        const attrName = parseName();
        if (seenAttrs.has(attrName)) {
          throw new Error("XML line " + lineAt(attrPos) + ": duplicate attribute '" + attrName + "' on '<" + tagName + ">'");
        }
        seenAttrs.add(attrName);
        skipWs();
        if (src[pos] !== "=") {
          throw new Error("XML line " + lineAt(attrPos) + ": expected '=' after attribute '" + attrName + "'");
        }
        pos += 1;
        skipWs();
        const quote = src[pos];
        if (quote !== '"' && quote !== "'") {
          throw new Error("XML line " + lineAt(attrPos) + ": expected quoted value for attribute '" + attrName + "'");
        }
        pos += 1;
        const valStart = pos;
        while (pos < src.length && src[pos] !== quote) {
          if (src[pos] === "<") {
            throw new Error("XML line " + lineAt(pos) + ": '<' is not allowed in attribute '" + attrName + "'");
          }
          pos += 1;
        }
        if (pos >= src.length) {
          throw new Error("XML line " + lineAt(attrPos) + ": unterminated value for attribute '" + attrName + "'");
        }
        const rawAttr = src.slice(valStart, pos);
        pos += 1;
        attrs.push([attrName, vStr(decodeEntities(rawAttr, valStart))]);
      }

      if (selfClosing) {
        depth -= 1;
        if (attrs.length === 0) return [tagName, vStr("")];
        return [
          tagName,
          vObj(
            attrs.map(function (a) {
              return ["@" + a[0], a[1]];
            })
          ),
        ];
      }

      const children = [];
      const childIdx = new Map();
      let textBuf = "";
      let sawCdata = false;

      while (true) {
        if (pos >= src.length) {
          throw new Error("XML line " + lineAt(openPos) + ": unclosed element '<" + tagName + ">'");
        }
        if (src[pos] === "<") {
          if (src.startsWith("</", pos)) {
            const closePos = pos;
            pos += 2;
            const closeName = parseName();
            skipWs();
            if (src[pos] !== ">") {
              throw new Error("XML line " + lineAt(closePos) + ": expected '>' to close '</" + closeName + "'");
            }
            pos += 1;
            if (closeName !== tagName) {
              throw new Error(
                "XML line " + lineAt(closePos) + ": mismatched closing tag '</" + closeName + ">', expected '</" + tagName + ">'"
              );
            }
            break;
          } else if (src.startsWith("<!--", pos)) {
            skipComment();
          } else if (src.startsWith("<![CDATA[", pos)) {
            const cdataPos = pos;
            pos += 9;
            const end = src.indexOf("]]>", pos);
            if (end === -1) {
              throw new Error("XML line " + lineAt(cdataPos) + ": unterminated CDATA section");
            }
            textBuf += src.slice(pos, end).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
            sawCdata = true;
            pos = end + 3;
          } else if (src.startsWith("<?", pos)) {
            skipPi();
          } else if (src.startsWith("<!", pos)) {
            throw new Error("XML line " + lineAt(pos) + ": unexpected declaration inside '<" + tagName + ">'");
          } else {
            const pair = parseElement();
            const cName = pair[0];
            const cVal = pair[1];
            if (childIdx.has(cName)) {
              const idx = childIdx.get(cName);
              const existing = children[idx][1];
              if (existing.k === "arr") {
                existing.v.push(cVal);
              } else {
                children[idx][1] = vArr([existing, cVal]);
              }
            } else {
              childIdx.set(cName, children.length);
              children.push([cName, cVal]);
            }
          }
        } else {
          const textStart = pos;
          let brackets = 0;
          while (pos < src.length && src[pos] !== "<") {
            if (src[pos] === "]") {
              brackets += 1;
            } else if (src[pos] === ">" && brackets >= 2) {
              throw new Error("XML line " + lineAt(textStart) + ": ']]>' is not allowed in character data");
            } else {
              brackets = 0;
            }
            pos += 1;
          }
          const rawText = src.slice(textStart, pos);
          textBuf += decodeEntities(rawText, textStart);
        }
      }

      depth -= 1;

      if (children.length > 0) {
        const entries = [];
        for (let i = 0; i < attrs.length; i++) entries.push(["@" + attrs[i][0], attrs[i][1]]);
        for (let i = 0; i < children.length; i++) entries.push(children[i]);
        if (sawCdata) {
          entries.push(["#text", vStr(textBuf)]);
        } else if (textBuf.trim().length > 0) {
          entries.push(["#text", vStr(textBuf.trim())]);
        }
        return [tagName, vObj(entries)];
      }
      if (attrs.length > 0) {
        const entries = [];
        for (let i = 0; i < attrs.length; i++) entries.push(["@" + attrs[i][0], attrs[i][1]]);
        if (textBuf.length > 0 || sawCdata) {
          entries.push(["#text", vStr(textBuf)]);
        }
        return [tagName, vObj(entries)];
      }
      return [tagName, vStr(textBuf)];
    }

    let sawDoctype = false;
    while (true) {
      skipWs();
      if (pos >= src.length) {
        throw new Error("XML: empty document (expected root element)");
      }
      if (src.startsWith("<?", pos)) {
        skipPi();
      } else if (src.startsWith("<!--", pos)) {
        skipComment();
      } else if (src.startsWith("<!DOCTYPE", pos)) {
        if (sawDoctype) {
          throw new Error("XML line " + lineAt(pos) + ": duplicate DOCTYPE declaration");
        }
        sawDoctype = true;
        skipDoctype();
      } else if (src.startsWith("</", pos)) {
        throw new Error("XML line " + lineAt(pos) + ": unexpected closing tag before root element");
      } else if (src[pos] === "<") {
        break;
      } else {
        throw new Error("XML line " + lineAt(pos) + ": unexpected character data before root element");
      }
    }

    const rootPair = parseElement();

    while (true) {
      skipWs();
      if (pos >= src.length) break;
      if (src.startsWith("<!--", pos)) skipComment();
      else if (src.startsWith("<?", pos)) skipPi();
      else {
        throw new Error("XML line " + lineAt(pos) + ": unexpected content after root element '</" + rootPair[0] + ">'");
      }
    }

    return vObj([[rootPair[0], rootPair[1]]]);
  }

  function escapeXmlText(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r/g, "&#13;");
  }

  function escapeXmlAttr(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/\n/g, "&#10;")
      .replace(/\r/g, "&#13;")
      .replace(/\t/g, "&#9;");
  }

  function formatXmlScalar(val, isAttr) {
    if (val.k === "null") return "";
    if (val.k === "bool") return val.v ? "true" : "false";
    if (val.k === "int") return String(val.v);
    if (val.k === "float") return Number.isFinite(val.v) ? formatFloat(val.v) : "";
    if (val.k === "str") return isAttr ? escapeXmlAttr(val.v) : escapeXmlText(val.v);
    throw new Error("XML attribute or #text value must be a scalar");
  }

  function writeXmlElement(tag, val, depth, step, compact, parts) {
    if (depth > MAX_DEPTH) {
      throw new Error("XML: maximum nesting depth (" + MAX_DEPTH + ") exceeded during serialization");
    }
    if (!isValidXmlName(tag)) {
      throw new Error("XML element name '" + tag + "' is not a valid XML identifier");
    }
    const pad = compact ? "" : " ".repeat(depth * step);
    const nl = compact ? "" : "\n";

    if (val.k === "null" || (val.k === "str" && val.v.length === 0)) {
      parts.push(pad + "<" + tag + "/>" + nl);
      return;
    }
    if (val.k === "bool" || val.k === "int" || val.k === "float" || val.k === "str") {
      parts.push(pad + "<" + tag + ">" + formatXmlScalar(val, false) + "</" + tag + ">" + nl);
      return;
    }
    if (val.k === "arr") {
      if (val.v.length === 0) {
        parts.push(pad + "<" + tag + "/>" + nl);
        return;
      }
      parts.push(pad + "<" + tag + ">" + nl);
      for (let i = 0; i < val.v.length; i++) {
        writeXmlElement("item", val.v[i], depth + 1, step, compact, parts);
      }
      parts.push(pad + "</" + tag + ">" + nl);
      return;
    }
    // Object
    const attrs = [];
    let textVal = null;
    const children = [];
    for (let i = 0; i < val.v.length; i++) {
      const k = val.v[i][0];
      const v = val.v[i][1];
      if (k.startsWith("@")) {
        const attrName = k.slice(1);
        if (!isValidXmlName(attrName)) {
          throw new Error("XML attribute name '" + attrName + "' is not a valid XML identifier");
        }
        attrs.push([attrName, v]);
      } else if (k === "#text") {
        textVal = v;
      } else {
        if (!isValidXmlName(k)) {
          throw new Error("XML element name '" + k + "' is not a valid XML identifier");
        }
        children.push([k, v]);
      }
    }
    let open = pad + "<" + tag;
    for (let i = 0; i < attrs.length; i++) {
      open += " " + attrs[i][0] + '="' + formatXmlScalar(attrs[i][1], true) + '"';
    }
    if (children.length === 0) {
      if (textVal === null || textVal.k === "null" || (textVal.k === "str" && textVal.v.length === 0)) {
        parts.push(open + "/>" + nl);
      } else {
        parts.push(open + ">" + formatXmlScalar(textVal, false) + "</" + tag + ">" + nl);
      }
      return;
    }
    parts.push(open + ">" + nl);
    if (textVal !== null && textVal.k !== "null" && !(textVal.k === "str" && textVal.v.length === 0)) {
      parts.push((compact ? "" : " ".repeat((depth + 1) * step)) + formatXmlScalar(textVal, false) + nl);
    }
    for (let i = 0; i < children.length; i++) {
      const cName = children[i][0];
      const cVal = children[i][1];
      if (cVal.k === "arr") {
        for (let j = 0; j < cVal.v.length; j++) {
          writeXmlElement(cName, cVal.v[j], depth + 1, step, compact, parts);
        }
      } else {
        writeXmlElement(cName, cVal, depth + 1, step, compact, parts);
      }
    }
    parts.push(pad + "</" + tag + ">" + nl);
  }

  function emitXml(val, opts) {
    const o = normalizeOptions(opts);
    const parts = ['<?xml version="1.0" encoding="UTF-8"?>' + (o.compact ? "" : "\n")];
    if (val.k === "obj" && val.v.length === 1) {
      const rk = val.v[0][0];
      const rv = val.v[0][1];
      if (!rk.startsWith("@") && rk !== "#text" && isValidXmlName(rk) && rv.k !== "arr") {
        writeXmlElement(rk, rv, 0, o.indent, o.compact, parts);
        const s = parts.join("");
        return s.endsWith("\n") ? s : s + "\n";
      }
    }
    writeXmlElement("root", val, 0, o.indent, o.compact, parts);
    const s = parts.join("");
    return s.endsWith("\n") ? s : s + "\n";
  }

  // =========================================================================
  // Binary Magic Header Probe (mirrors convto/src/info.rs)
  // =========================================================================

  function parseHexBytes(raw) {
    const cleaned = String(raw == null ? "" : raw)
      .replace(/0[xX]/g, "")
      .replace(/[\s,:\-_]+/g, "");
    if (!cleaned) {
      throw new Error("enter hex bytes to probe (for example: 7f 45 4c 46 ...)");
    }
    if (!/^[0-9a-fA-F]+$/.test(cleaned)) {
      throw new Error("hex input may only contain 0-9, a-f, A-F, spaces, and 0x prefixes");
    }
    if (cleaned.length % 2 !== 0) {
      throw new Error("odd number of hex digits (" + cleaned.length + "); each byte needs 2 hex digits");
    }
    const bytes = new Uint8Array(cleaned.length / 2);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
    }
    return bytes;
  }

  function readU16Le(b, o) {
    return (b[o] | (b[o + 1] << 8)) >>> 0;
  }
  function readU16Be(b, o) {
    return ((b[o] << 8) | b[o + 1]) >>> 0;
  }
  function readU32Le(b, o) {
    return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  }
  function readU32Be(b, o) {
    return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  }

  function bytesMatchAscii(b, off, ascii) {
    if (off + ascii.length > b.length) return false;
    for (let i = 0; i < ascii.length; i++) {
      if (b[off + i] !== ascii.charCodeAt(i)) return false;
    }
    return true;
  }

  function machoCpuInfo(cputype) {
    if (cputype === 0x01000007) return ["x86_64", "little"];
    if (cputype === 0x00000007) return ["x86", "little"];
    if (cputype === 0x0100000c) return ["aarch64", "little"];
    if (cputype === 0x0200000c) return ["arm64_32", "little"];
    if (cputype === 0x0000000c) return ["arm", "little"];
    if (cputype === 0x01000012) return ["ppc64", "big"];
    if (cputype === 0x00000012) return ["ppc", "big"];
    return null;
  }

  function readLeb128U32(bytes, start) {
    let result = 0;
    let shift = 0;
    for (let idx = 0; idx < 5 && start + idx < bytes.length; idx++) {
      const b = bytes[start + idx];
      if (idx === 4 && (b & 0xf0) !== 0) return null;
      result = (result | ((b & 0x7f) << shift)) >>> 0;
      if ((b & 0x80) === 0) return { value: result, len: idx + 1 };
      shift += 7;
    }
    return null;
  }

  function probeHeaderBytes(bytes, filename) {
    const file = filename || "sample.bin";
    const len = bytes.length;

    // 1. ELF32 / ELF64
    if (len >= 20 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
      const format = bytes[4] === 1 ? "ELF32" : bytes[4] === 2 ? "ELF64" : null;
      const endian = bytes[5] === 1 ? "little" : bytes[5] === 2 ? "big" : null;
      if (format && endian) {
        const em = endian === "little" ? readU16Le(bytes, 18) : readU16Be(bytes, 18);
        const archMap = {
          0x0003: "x86",
          0x0008: "mips",
          0x0014: "ppc",
          0x0015: "ppc64",
          0x0016: "s390x",
          0x0028: "arm",
          0x003e: "x86_64",
          0x00b7: "aarch64",
          0x00f3: bytes[4] === 2 ? "riscv64" : "riscv32",
          0x0102: bytes[4] === 2 ? "loongarch64" : "loongarch32",
        };
        const arch = archMap[em] || "unknown(0x" + em.toString(16).padStart(4, "0") + ")";
        return {
          ok: true,
          family: "executable",
          format: format,
          summary: format + " | arch=" + arch + " | endian=" + endian,
          fields: {
            path: file,
            bytes_probed: len,
            exec_format: format,
            exec_arch: arch,
            exec_endianness: endian,
          },
        };
      }
    }

    // 2. Mach-O 32/64-bit & Universal Fat (disambiguated from Java .class)
    if (len >= 4) {
      const m = readU32Be(bytes, 0);
      if (m === 0xfeedface || m === 0xcefaedfe || m === 0xfeedfacf || m === 0xcffaedfe) {
        if (len >= 12) {
          const is64 = m === 0xfeedfacf || m === 0xcffaedfe;
          const big = bytes[0] === 0xfe;
          const cpu = big ? readU32Be(bytes, 4) : readU32Le(bytes, 4);
          const info = machoCpuInfo(cpu);
          const arch = info ? info[0] : "unknown(0x" + cpu.toString(16).padStart(8, "0") + ")";
          const format = is64 ? "Mach-O 64-bit" : "Mach-O 32-bit";
          const endian = big ? "big" : "little";
          return {
            ok: true,
            family: "executable",
            format: format,
            summary: format + " | arch=" + arch + " | endian=" + endian,
            fields: {
              path: file,
              bytes_probed: len,
              exec_format: format,
              exec_arch: arch,
              exec_endianness: endian,
            },
          };
        }
      }
      if ((m === 0xcafebabe || m === 0xcafebabf) && len >= 8) {
        const isFat64 = m === 0xcafebabf;
        const entrySize = isFat64 ? 32 : 20;
        const nfat = readU32Be(bytes, 4);
        if (nfat >= 1 && nfat <= 32 && len >= 8 + nfat * entrySize) {
          const arches = [];
          let sawLittle = false;
          let sawBig = false;
          let allValid = true;
          for (let i = 0; i < nfat; i++) {
            const cpu = readU32Be(bytes, 8 + i * entrySize);
            const info = machoCpuInfo(cpu);
            if (!info) {
              allValid = false;
              break;
            }
            if (arches.indexOf(info[0]) === -1) arches.push(info[0]);
            if (info[1] === "little") sawLittle = true;
            else sawBig = true;
          }
          if (allValid) {
            const endian = sawLittle && !sawBig ? "little" : !sawLittle && sawBig ? "big" : "mixed";
            const format = "Mach-O Universal Fat (" + nfat + (nfat === 1 ? " slice)" : " slices)");
            return {
              ok: true,
              family: "executable",
              format: format,
              summary: format + " | arches=" + arches.join(", ") + " | endian=" + endian,
              fields: {
                path: file,
                bytes_probed: len,
                exec_format: format,
                exec_arch: arches.join(", "),
                exec_endianness: endian,
                fat_slices: nfat,
              },
            };
          }
        }
        // Java .class disambiguation (major version >= 45 in bytes 6..8)
        if (m === 0xcafebabe) {
          const minor = readU16Be(bytes, 4);
          const major = readU16Be(bytes, 6);
          if (major >= 45) {
            const javaVer = major >= 49 ? "Java " + (major - 44) : "JDK 1." + (major - 44);
            return {
              ok: true,
              family: "bytecode",
              format: "Java .class (not Mach-O Fat)",
              summary: "0xCAFEBABE disambiguated as Java classfile (major " + major + ", " + javaVer + ")",
              fields: {
                path: file,
                bytes_probed: len,
                format: "java_class",
                classfile_major: major,
                classfile_minor: minor,
                java_release: javaVer,
              },
            };
          }
        }
      }
    }

    // 3. Windows PE32 / PE32+
    if (len >= 64 && bytes[0] === 0x4d && bytes[1] === 0x5a) {
      const peOff = readU32Le(bytes, 60);
      if (peOff >= 4 && peOff + 24 <= len && bytesMatchAscii(bytes, peOff, "PE\0\0")) {
        const machine = readU16Le(bytes, peOff + 4);
        const archMap = {
          0x8664: "x86_64",
          0x014c: "x86",
          0xaa64: "aarch64",
          0x01c0: "arm",
          0x01c4: "arm",
          0x5032: "riscv32",
          0x5064: "riscv64",
          0x6264: "loongarch64",
        };
        const arch = archMap[machine] || "unknown(0x" + machine.toString(16).padStart(4, "0") + ")";
        const optSize = readU16Le(bytes, peOff + 20);
        let format = "PE";
        if (optSize >= 2 && peOff + 26 <= len) {
          const optMagic = readU16Le(bytes, peOff + 24);
          if (optMagic === 0x020b) format = "PE32+";
          else if (optMagic === 0x010b) format = "PE32";
          else if (optMagic === 0x0107) format = "PE ROM";
        }
        return {
          ok: true,
          family: "executable",
          format: format,
          summary: format + " | arch=" + arch + " | e_lfanew=0x" + peOff.toString(16),
          fields: {
            path: file,
            bytes_probed: len,
            exec_format: format,
            exec_arch: arch,
            exec_endianness: "little",
            pe_header_offset: peOff,
          },
        };
      }
    }

    // 4. SQLite 3 (100-byte header)
    if (len >= 100 && bytesMatchAscii(bytes, 0, "SQLite format 3\0")) {
      const rawPage = readU16Be(bytes, 16);
      const isPow2 = rawPage >= 512 && (rawPage & (rawPage - 1)) === 0;
      const pageSize = rawPage === 1 ? 65536 : isPow2 ? rawPage : null;
      const writeVer = bytes[18];
      const readVer = bytes[19];
      if (pageSize !== null && writeVer > 0 && readVer > 0) {
        const journalMode = writeVer === 2 || readVer === 2 ? "wal" : "rollback";
        const pageCount = readU32Be(bytes, 28);
        const schemaCookie = readU32Be(bytes, 40);
        const encCode = readU32Be(bytes, 56);
        const encoding = encCode === 1 ? "UTF-8" : encCode === 2 ? "UTF-16le" : encCode === 3 ? "UTF-16be" : "unknown";
        const userVersion = readU32Be(bytes, 60);
        const appId = readU32Be(bytes, 68);
        return {
          ok: true,
          family: "database",
          format: "SQLite 3",
          summary: "page_size=" + pageSize + " B | journal=" + journalMode + " | pages=" + pageCount + " | " + encoding,
          fields: {
            path: file,
            bytes_probed: len,
            format: "sqlite3",
            sqlite_page_size: pageSize,
            sqlite_write_version: writeVer,
            sqlite_read_version: readVer,
            sqlite_journal_mode: journalMode,
            sqlite_page_count: pageCount,
            sqlite_encoding: encoding,
            sqlite_schema_cookie: schemaCookie,
            sqlite_user_version: userVersion,
            sqlite_application_id: "0x" + appId.toString(16).padStart(8, "0"),
          },
        };
      }
    }

    // 5. WebAssembly (\0asm v1 + LEB128 section walker)
    if (len >= 8 && bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d) {
      const version = readU32Le(bytes, 4);
      if (version === 1) {
        const secNames = [
          "Custom", "Type", "Import", "Function", "Table", "Memory",
          "Global", "Export", "Start", "Element", "Code", "Data", "DataCount",
        ];
        let pos = 8;
        const sections = [];
        const customSections = [];
        let valid = true;
        while (pos < len) {
          const secId = bytes[pos];
          if (secId >= secNames.length) {
            valid = false;
            break;
          }
          const leb = readLeb128U32(bytes, pos + 1);
          if (!leb) {
            valid = false;
            break;
          }
          const pStart = pos + 1 + leb.len;
          const pEnd = pStart + leb.value;
          if (pEnd > len) {
            valid = false;
            break;
          }
          if (secId === 0) {
            const nLeb = readLeb128U32(bytes, pStart);
            if (!nLeb || nLeb.len + nLeb.value > leb.value) {
              valid = false;
              break;
            }
            const nameBytes = bytes.slice(pStart + nLeb.len, pStart + nLeb.len + nLeb.value);
            const nameStr =
              typeof TextDecoder !== "undefined"
                ? new TextDecoder("utf-8").decode(nameBytes)
                : String.fromCharCode.apply(null, Array.from(nameBytes));
            customSections.push(nameStr);
          }
          sections.push(secNames[secId]);
          pos = pEnd;
        }
        if (valid) {
          return {
            ok: true,
            family: "bytecode",
            format: "WebAssembly (v1)",
            summary:
              "sections=[" +
              sections.join(", ") +
              "]" +
              (customSections.length ? " | custom=[" + customSections.join(", ") + "]" : ""),
            fields: {
              path: file,
              bytes_probed: len,
              format: "wasm",
              wasm_version: version,
              wasm_sections: sections,
              wasm_custom_sections: customSections,
            },
          };
        }
      }
    }

    // 6. PNG (IHDR dimensions)
    if (
      len >= 24 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a &&
      bytesMatchAscii(bytes, 12, "IHDR")
    ) {
      const width = readU32Be(bytes, 16);
      const height = readU32Be(bytes, 20);
      return {
        ok: true,
        family: "image",
        format: "PNG",
        summary: width + "x" + height + " px (IHDR header)",
        fields: {
          path: file,
          bytes_probed: len,
          format: "png",
          width: width,
          height: height,
        },
      };
    }

    // 7. Zstandard / XZ / GZIP / ZIP / PDF / Parquet
    if (len >= 4 && bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd) {
      return {
        ok: true,
        family: "archive",
        format: "Zstandard (.zst)",
        summary: "Zstandard compressed frame (magic 0xFD2FB528)",
        fields: { path: file, bytes_probed: len, format: "zstd" },
      };
    }
    if (len >= 6 && bytes[0] === 0xfd && bytes[1] === 0x37 && bytes[2] === 0x7a && bytes[3] === 0x58 && bytes[4] === 0x5a && bytes[5] === 0x00) {
      return {
        ok: true,
        family: "archive",
        format: "XZ (.xz)",
        summary: "XZ stream header (magic FD 37 7A 58 5A 00)",
        fields: { path: file, bytes_probed: len, format: "xz" },
      };
    }
    if (len >= 3 && bytes[0] === 0x1f && bytes[1] === 0x8b && bytes[2] === 0x08) {
      return {
        ok: true,
        family: "archive",
        format: "GZIP (.gz)",
        summary: "GZIP deflate stream (magic 1F 8B 08)",
        fields: { path: file, bytes_probed: len, format: "gzip" },
      };
    }
    if (len >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
      return {
        ok: true,
        family: "archive",
        format: "ZIP (.zip)",
        summary: "ZIP local file header (PK\\x03\\x04)",
        fields: { path: file, bytes_probed: len, format: "zip" },
      };
    }
    if (len >= 8 && bytesMatchAscii(bytes, 0, "%PDF-")) {
      const ver = String.fromCharCode(bytes[5], bytes[6], bytes[7]);
      return {
        ok: true,
        family: "document",
        format: "PDF " + ver,
        summary: "PDF document header version " + ver,
        fields: { path: file, bytes_probed: len, format: "pdf", pdf_version: ver },
      };
    }
    if (len >= 4 && bytesMatchAscii(bytes, 0, "PAR1")) {
      return {
        ok: true,
        family: "data",
        format: "Apache Parquet",
        summary: "Apache Parquet columnar header (PAR1)",
        fields: { path: file, bytes_probed: len, format: "parquet" },
      };
    }

    return {
      ok: false,
      family: "unknown",
      format: "Unknown binary signature",
      summary: "No matching ELF, Mach-O, PE, SQLite 3, Wasm, PNG, Zstd, XZ, GZIP, ZIP, PDF, or Parquet magic in " + len + " bytes",
      fields: { path: file, bytes_probed: len, format: "unknown" },
    };
  }

  function probeMagicHex(hexStr, filename) {
    const bytes = parseHexBytes(hexStr);
    const res = probeHeaderBytes(bytes, filename);
    return {
      ok: res.ok,
      family: res.family,
      format: res.format,
      summary: res.summary,
      bytesLength: bytes.length,
      fields: res.fields,
      output: JSON.stringify(res.fields, null, 2) + "\n",
    };
  }

  function buildProbeCliCommand(filename) {
    return "convto info " + (filename || "sample.bin") + " --json";
  }

  // =========================================================================
  // Structured Data Query Engine (mirrors convto/src/query.rs 1:1)
  // =========================================================================

  function parseQueryPath(expr) {
    const s = String(expr == null ? "" : expr).trim();
    if (!s) throw new Error("empty query expression");
    if (s === "$" || s === ".") return { segments: [] };

    let pos = 0;
    const segments = [];

    function parseSingleQuotedKey() {
      let i = pos + 1;
      let out = "";
      while (i < s.length) {
        const ch = s[i];
        if (ch === "\\") {
          i += 1;
          if (i >= s.length) throw new Error("unterminated escape in single-quoted key");
          const esc = s[i];
          if (esc === "'") out += "'";
          else if (esc === "\\") out += "\\";
          else if (esc === "n") out += "\n";
          else if (esc === "r") out += "\r";
          else if (esc === "t") out += "\t";
          else out += "\\" + esc;
          i += 1;
          continue;
        }
        if (ch === "'") {
          if (s[i + 1] === "'") {
            out += "'";
            i += 2;
            continue;
          }
          pos = i + 1;
          return out;
        }
        out += ch;
        i += 1;
      }
      throw new Error("unterminated single-quoted key in query");
    }

    function parseBracketSegment() {
      pos += 1; // skip '['
      while (pos < s.length && (s[pos] === " " || s[pos] === "\t")) pos += 1;
      if (pos >= s.length) throw new Error("unterminated '[' in query");

      let seg;
      const ch = s[pos];
      if (ch === "*") {
        pos += 1;
        seg = { kind: "wildcard" };
      } else if (ch === '"') {
        const res = decodeQuotedString(s, pos, false);
        if (res.error) throw new Error("invalid quoted key in query: " + res.error);
        pos = res.nextPos;
        seg = { kind: "key", key: res.value };
      } else if (ch === "'") {
        seg = { kind: "key", key: parseSingleQuotedKey() };
      } else if (ch === "-" || (ch >= "0" && ch <= "9")) {
        const start = pos;
        if (ch === "-") pos += 1;
        const digitsStart = pos;
        while (pos < s.length && s[pos] >= "0" && s[pos] <= "9") pos += 1;
        if (pos === digitsStart) {
          throw new Error("invalid array index in query at offset " + start);
        }
        const rawNum = s.slice(start, pos);
        const idx = Number(rawNum);
        if (!Number.isSafeInteger(idx)) {
          throw new Error("array index out of range '" + rawNum + "'");
        }
        seg = { kind: "index", index: idx };
      } else if (ch === "]") {
        throw new Error("empty bracket selector '[]' in query");
      } else {
        throw new Error(
          "invalid bracket selector in query at offset " + pos + " (expected index, '*', or quoted key)"
        );
      }

      while (pos < s.length && (s[pos] === " " || s[pos] === "\t")) pos += 1;
      if (s[pos] !== "]") {
        throw new Error("expected ']' in query at offset " + pos);
      }
      pos += 1;
      return seg;
    }

    function parseBareKeySegment() {
      const start = pos;
      while (pos < s.length) {
        const ch = s[pos];
        if (ch === "." || ch === "[") break;
        if (ch === "]") throw new Error("unexpected ']' in query at offset " + pos);
        if (/\s/.test(ch)) {
          throw new Error(
            "unexpected whitespace in bare key at offset " + pos + ' (use ["key with spaces"])'
          );
        }
        pos += 1;
      }
      const key = s.slice(start, pos);
      if (!key) throw new Error("empty path segment in query at offset " + start);
      if (key === "*") return { kind: "wildcard" };
      return { kind: "key", key: key };
    }

    if (s[0] === "$") {
      pos = 1;
      if (pos < s.length) {
        if (s[pos] === ".") {
          pos += 1;
          if (pos >= s.length) throw new Error("trailing '.' in query expression");
          segments.push(s[pos] === "[" ? parseBracketSegment() : parseBareKeySegment());
        } else if (s[pos] === "[") {
          segments.push(parseBracketSegment());
        } else {
          throw new Error("invalid query: expected '.' or '[' after '$'");
        }
      }
    } else if (s[0] === ".") {
      pos = 1;
      segments.push(s[pos] === "[" ? parseBracketSegment() : parseBareKeySegment());
    } else if (s[0] === "[") {
      segments.push(parseBracketSegment());
    } else {
      segments.push(parseBareKeySegment());
    }

    while (pos < s.length) {
      if (segments.length >= MAX_QUERY_SEGMENTS) {
        throw new Error("query path exceeds maximum depth (" + MAX_QUERY_SEGMENTS + " segments)");
      }
      if (s[pos] === ".") {
        pos += 1;
        if (pos >= s.length) throw new Error("trailing '.' in query expression");
        if (s[pos] === "[") {
          throw new Error("unexpected '[' after '.' at offset " + pos + " (use '[...]' directly)");
        }
        segments.push(parseBareKeySegment());
      } else if (s[pos] === "[") {
        segments.push(parseBracketSegment());
      } else {
        throw new Error("expected '.' or '[' in query at offset " + pos + " near '" + s.slice(pos) + "'");
      }
    }

    return { segments: segments };
  }

  function stepQuerySingle(cur, seg) {
    if (seg.kind === "key") {
      if (cur.k !== "obj") return null;
      for (let i = cur.v.length - 1; i >= 0; i--) {
        if (cur.v[i][0] === seg.key) return cur.v[i][1];
      }
      return null;
    }
    if (seg.kind === "index") {
      if (cur.k !== "arr") return null;
      const resolved = seg.index >= 0 ? seg.index : cur.v.length + seg.index;
      if (resolved < 0 || resolved >= cur.v.length) return null;
      return cur.v[resolved];
    }
    return null;
  }

  function evalWildcardCollect(cur, rest, offset, out) {
    if (offset >= rest.length) {
      out.push(cloneValue(cur));
      return;
    }
    const seg = rest[offset];
    if (seg.kind === "wildcard") {
      if (cur.k === "arr") {
        for (let i = 0; i < cur.v.length; i++) {
          evalWildcardCollect(cur.v[i], rest, offset + 1, out);
        }
      } else if (cur.k === "obj") {
        for (let i = 0; i < cur.v.length; i++) {
          evalWildcardCollect(cur.v[i][1], rest, offset + 1, out);
        }
      }
    } else {
      const next = stepQuerySingle(cur, seg);
      if (next !== null) {
        evalWildcardCollect(next, rest, offset + 1, out);
      }
    }
  }

  function evalQuery(root, parsedPath) {
    const segs = parsedPath.segments;
    let firstWc = -1;
    for (let i = 0; i < segs.length; i++) {
      if (segs[i].kind === "wildcard") {
        firstWc = i;
        break;
      }
    }

    if (firstWc === -1) {
      let cur = root;
      for (let i = 0; i < segs.length; i++) {
        cur = stepQuerySingle(cur, segs[i]);
        if (cur === null) return null;
      }
      return cloneValue(cur);
    }

    let cur = root;
    for (let i = 0; i < firstWc; i++) {
      cur = stepQuerySingle(cur, segs[i]);
      if (cur === null) return null;
    }
    if (cur.k !== "arr" && cur.k !== "obj") return null;

    const collected = [];
    evalWildcardCollect(cur, segs, firstWc, collected);
    if (collected.length === 0) {
      const empty = cur.v.length === 0;
      if (empty && firstWc + 1 === segs.length) {
        return vArr([]);
      }
      return null;
    }
    return vArr(collected);
  }

  function formatRawScalar(val) {
    if (val.k === "null") return "null";
    if (val.k === "bool") return val.v ? "true" : "false";
    if (val.k === "int") return String(val.v);
    if (val.k === "float") return Number.isFinite(val.v) ? String(val.v) : "null";
    if (val.k === "str") return val.v;
    return null;
  }

  function formatQueryValue(val, rawMode, opts) {
    const o = normalizeOptions(opts);
    if (rawMode) {
      const scalar = formatRawScalar(val);
      if (scalar !== null) return scalar + "\n";
      if (val.k === "arr") {
        const allScalars = val.v.every(function (item) {
          return item.k !== "arr" && item.k !== "obj";
        });
        if (allScalars) {
          return (
            val.v
              .map(function (item) {
                return formatRawScalar(item);
              })
              .join("\n") + (val.v.length > 0 ? "\n" : "")
          );
        }
        return emitJsonl(val);
      }
      return emitJson(val, o);
    }
    return emitJson(val, o);
  }

  function valueTypeName(val) {
    if (val.k === "null") return "null";
    if (val.k === "bool") return "boolean";
    if (val.k === "int" || val.k === "float") return "number";
    if (val.k === "str") return "string";
    if (val.k === "arr") return "array";
    if (val.k === "obj") return "object";
    return "unknown";
  }

  // -------------------------------------------------------------------------
  // Composable Query Pipeline (--where, --select, --sort-by, --desc, --limit,
  // --offset, --count) mirroring convto/src/query.rs
  // -------------------------------------------------------------------------

  function parseStrictNumber(raw) {
    const s = String(raw == null ? "" : raw).trim();
    if (!s) return null;
    const start = s[0] === "-" ? 1 : 0;
    if (start >= s.length || s[start] < "0" || s[start] > "9") return null;
    const rest = s.slice(start);
    const isIntSyntax = rest[0] === "0" ? rest.length === 1 : /^[0-9]+$/.test(rest);
    if (isIntSyntax) {
      const iv = Number(s);
      if (Number.isSafeInteger(iv)) return { kind: "int", val: iv };
    }
    if (rest[0] === "0" && rest.length > 1 && rest[1] !== "." && rest[1] !== "e" && rest[1] !== "E") {
      return null;
    }
    if (!/^[0-9.eE+-]+$/.test(rest)) return null;
    const fv = Number(s);
    if (Number.isFinite(fv)) return { kind: "float", val: fv };
    return null;
  }

  function parseSingleQuotedWhereStr(s, startPos) {
    let i = startPos + 1;
    let out = "";
    while (i < s.length) {
      const ch = s[i];
      if (ch === "\\") {
        i += 1;
        if (i >= s.length) throw new Error("unterminated escape in single-quoted value");
        const esc = s[i];
        if (esc === "'") out += "'";
        else if (esc === "\\") out += "\\";
        else if (esc === "n") out += "\n";
        else if (esc === "r") out += "\r";
        else if (esc === "t") out += "\t";
        else out += "\\" + esc;
        i += 1;
        continue;
      }
      if (ch === "'") {
        if (s[i + 1] === "'") {
          out += "'";
          i += 2;
          continue;
        }
        return { value: out, nextPos: i + 1 };
      }
      out += ch;
      i += 1;
    }
    throw new Error("unterminated single-quoted value in --where");
  }

  function parseWhereLiteral(rhs) {
    const s = String(rhs == null ? "" : rhs).trim();
    if (!s) throw new Error("missing value after operator in --where expression");
    if (s[0] === '"') {
      const res = decodeQuotedString(s, 0, false);
      if (res.error) throw new Error("invalid double-quoted value in --where: " + res.error);
      if (s.slice(res.nextPos).trim()) {
        throw new Error("unexpected trailing characters after quoted value in --where: '" + s.slice(res.nextPos).trim() + "'");
      }
      return { kind: "qstr", val: res.value };
    }
    if (s[0] === "'") {
      const res = parseSingleQuotedWhereStr(s, 0);
      if (s.slice(res.nextPos).trim()) {
        throw new Error("unexpected trailing characters after quoted value in --where: '" + s.slice(res.nextPos).trim() + "'");
      }
      return { kind: "qstr", val: res.value };
    }
    if (s === "null") return { kind: "null", val: null };
    if (s === "true") return { kind: "bool", val: true };
    if (s === "false") return { kind: "bool", val: false };
    const num = parseStrictNumber(s);
    if (num) return num;
    return { kind: "str", val: s };
  }

  function parseWhereClause(raw) {
    const s = String(raw == null ? "" : raw).trim();
    if (!s) throw new Error("empty --where expression");
    let bracketDepth = 0;
    let quote = null;
    let escaped = false;
    let found = null;

    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (quote) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === quote) {
          if (quote === "'" && s[i + 1] === "'") {
            i += 1;
            continue;
          }
          quote = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === "[") {
        bracketDepth += 1;
        continue;
      }
      if (ch === "]") {
        if (bracketDepth > 0) bracketDepth -= 1;
        continue;
      }
      if (bracketDepth === 0) {
        const next = s[i + 1];
        const next2 = s[i + 2];
        if (ch === "=") {
          if (next === "=") {
            if (next2 === "=") {
              throw new Error("invalid operator '===' in --where expression (use '==')");
            }
            found = { op: "==", start: i, end: i + 2 };
            break;
          }
          if (next === "~") {
            throw new Error("invalid operator '=~' in --where expression (use '~=' for substring/contains match)");
          }
          // Accept single '=' shorthand in browser sandbox and normalize to canonical '=='
          found = { op: "==", start: i, end: i + 1 };
          break;
        }
        if (ch === "!") {
          if (next === "=") {
            if (next2 === "=") {
              throw new Error("invalid operator '!==' in --where expression (use '!=')");
            }
            found = { op: "!=", start: i, end: i + 2 };
            break;
          }
          throw new Error("invalid operator '!' in --where expression (use '!=' for inequality)");
        }
        if (ch === "~") {
          if (next === "=") {
            found = { op: "~=", start: i, end: i + 2 };
            break;
          }
          // Accept single '~' shorthand in browser sandbox and normalize to canonical '~='
          found = { op: "~=", start: i, end: i + 1 };
          break;
        }
        if (ch === "<") {
          if (next === "=") {
            found = { op: "<=", start: i, end: i + 2 };
            break;
          }
          if (next === "<" || next === ">") {
            throw new Error("invalid operator '" + s.slice(i, i + 2) + "' in --where expression (supported: ==, !=, <, <=, >, >=, ~=)");
          }
          found = { op: "<", start: i, end: i + 1 };
          break;
        }
        if (ch === ">") {
          if (next === "=") {
            found = { op: ">=", start: i, end: i + 2 };
            break;
          }
          if (next === ">") {
            throw new Error("invalid operator '>>' in --where expression (supported: ==, !=, <, <=, >, >=, ~=)");
          }
          found = { op: ">", start: i, end: i + 1 };
          break;
        }
      }
    }

    if (!found) {
      throw new Error("invalid --where expression '" + s + "': expected operator (==, !=, <, <=, >, >=, or ~=)");
    }
    const lhs = s.slice(0, found.start).trim();
    if (!lhs) throw new Error("missing field path before operator in --where expression '" + s + "'");
    const rhs = s.slice(found.end).trim();
    if (!rhs) throw new Error("missing value after operator in --where expression '" + s + "'");
    let field;
    try {
      field = parseQueryPath(lhs);
    } catch (err) {
      throw new Error("invalid field path in --where '" + s + "': " + err.message);
    }
    const value = parseWhereLiteral(rhs);
    return {
      field: field,
      op: found.op,
      value: value,
      canonical: lhs + found.op + rhs,
    };
  }

  function splitOutsideQuotesAndBrackets(raw, sepChars) {
    const s = String(raw == null ? "" : raw);
    const parts = [];
    let start = 0;
    let bracketDepth = 0;
    let quote = null;
    let escaped = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (quote) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === quote) {
          if (quote === "'" && s[i + 1] === "'") {
            i += 1;
            continue;
          }
          quote = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "[") bracketDepth += 1;
      else if (ch === "]") {
        if (bracketDepth > 0) bracketDepth -= 1;
      } else if (bracketDepth === 0 && sepChars.indexOf(ch) !== -1) {
        parts.push(s.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(s.slice(start));
    return parts;
  }

  function parseWhereClauses(input) {
    if (!input) return [];
    const rawList = Array.isArray(input)
      ? input
      : splitOutsideQuotesAndBrackets(String(input), [";", "\n"]);
    const clauses = [];
    for (let i = 0; i < rawList.length; i++) {
      const piece = String(rawList[i] == null ? "" : rawList[i]).trim();
      if (!piece) continue;
      clauses.push(parseWhereClause(piece));
    }
    return clauses;
  }

  function normalizeSelectKey(raw) {
    if (raw.startsWith("$.")) return raw.slice(2);
    if (raw.startsWith(".")) return raw.slice(1);
    if (raw.startsWith("$[")) return raw.slice(1);
    return raw;
  }

  function parseSelectFields(raw) {
    if (Array.isArray(raw)) {
      raw = raw.join(",");
    }
    const s = String(raw == null ? "" : raw).trim();
    if (!s) return [];
    const parts = splitOutsideQuotesAndBrackets(s, [","]);
    const fields = [];
    const seen = new Set();
    for (let i = 0; i < parts.length; i++) {
      const trimmed = parts[i].trim();
      if (!trimmed) throw new Error("empty field name in --select '" + s + "'");
      let path;
      try {
        path = parseQueryPath(trimmed);
      } catch (err) {
        throw new Error("invalid field '" + trimmed + "' in --select: " + err.message);
      }
      if (path.segments.length === 0) {
        throw new Error("invalid field '" + trimmed + "' in --select: root selector cannot be projected as a key");
      }
      const key =
        path.segments.length === 1 && path.segments[0].kind === "key"
          ? path.segments[0].key
          : normalizeSelectKey(trimmed);
      if (!seen.has(key)) {
        seen.add(key);
        fields.push({ key: key, path: path });
      }
    }
    return fields;
  }

  function pathHasWildcard(path) {
    for (let i = 0; i < path.segments.length; i++) {
      if (path.segments[i].kind === "wildcard") return true;
    }
    return false;
  }

  function resolveFieldValue(item, path) {
    if (pathHasWildcard(path)) {
      return evalQuery(item, path);
    }
    let cur = item;
    for (let i = 0; i < path.segments.length; i++) {
      cur = stepQuerySingle(cur, path.segments[i]);
      if (cur === null) return null;
    }
    return cur;
  }

  function valueAsNumber(val, coerceStrings) {
    if (val.k === "int") return val.v;
    if (val.k === "float" && Number.isFinite(val.v)) return val.v;
    if (val.k === "str" && coerceStrings) {
      const parsed = parseStrictNumber(val.v);
      return parsed ? parsed.val : null;
    }
    return null;
  }

  function literalAsNumber(lit) {
    if ((lit.kind === "int" || lit.kind === "float") && Number.isFinite(lit.val)) return lit.val;
    return null;
  }

  function literalContainsNeedle(lit) {
    if (lit.kind === "null") return null;
    if (lit.kind === "bool") return lit.val ? "true" : "false";
    if (lit.kind === "int" || lit.kind === "float") return String(lit.val);
    return lit.val;
  }

  function valueEqLiteral(lhs, rhs, coerceStrings) {
    if (lhs.k === "null" && rhs.kind === "null") return true;
    if (lhs.k === "str" && rhs.kind === "null" && coerceStrings && lhs.v === "") return true;
    if (lhs.k === "bool" && rhs.kind === "bool") return lhs.v === rhs.val;
    if (lhs.k === "str" && rhs.kind === "bool" && coerceStrings) {
      const t = lhs.v.trim().toLowerCase();
      return (t === "true" && rhs.val === true) || (t === "false" && rhs.val === false);
    }
    if (lhs.k === "str" && (rhs.kind === "str" || rhs.kind === "qstr")) {
      return lhs.v === rhs.val;
    }
    const a = valueAsNumber(lhs, coerceStrings);
    const b = literalAsNumber(rhs);
    if (a !== null && b !== null) return a === b;
    return false;
  }

  function evalWhereOnValue(lhs, op, rhs, coerceStrings) {
    if (op === "==") return valueEqLiteral(lhs, rhs, coerceStrings);
    if (op === "!=") return !valueEqLiteral(lhs, rhs, coerceStrings);
    if (op === "~=") {
      if (lhs.k === "str") {
        const needle = literalContainsNeedle(rhs);
        return needle !== null && lhs.v.indexOf(needle) !== -1;
      }
      if (lhs.k === "arr") {
        for (let i = 0; i < lhs.v.length; i++) {
          if (valueEqLiteral(lhs.v[i], rhs, coerceStrings)) return true;
        }
        return false;
      }
      return false;
    }
    if (lhs.k === "null" || rhs.kind === "null") return false;
    let cmp = null;
    const aNum = valueAsNumber(lhs, coerceStrings);
    const bNum = literalAsNumber(rhs);
    if (aNum !== null && bNum !== null) {
      cmp = aNum < bNum ? -1 : aNum > bNum ? 1 : 0;
    } else if (lhs.k === "str" && (rhs.kind === "str" || rhs.kind === "qstr")) {
      cmp = compareLex(lhs.v, rhs.val);
    } else if (lhs.k === "bool" && rhs.kind === "bool") {
      cmp = lhs.v === rhs.val ? 0 : lhs.v ? 1 : -1;
    } else {
      return false;
    }
    if (op === "<") return cmp < 0;
    if (op === "<=") return cmp <= 0;
    if (op === ">") return cmp > 0;
    if (op === ">=") return cmp >= 0;
    return false;
  }

  function makeSortKey(val, coerceStrings) {
    if (!val || val.k === "null") return { rank: 4, val: null };
    if (val.k === "bool") return { rank: 0, val: val.v ? 1 : 0 };
    if (val.k === "int") return { rank: 1, val: val.v };
    if (val.k === "float") return Number.isFinite(val.v) ? { rank: 1, val: val.v } : { rank: 4, val: null };
    if (val.k === "str") {
      if (coerceStrings) {
        if (val.v === "") return { rank: 4, val: null };
        const num = parseStrictNumber(val.v);
        if (num) return { rank: 1, val: num.val };
      }
      return { rank: 2, val: val.v };
    }
    return { rank: 3, val: compactSortedJson(val) };
  }

  function cmpSortKeysNullsLast(a, b, desc) {
    if (a.rank === 4 && b.rank === 4) return 0;
    if (a.rank === 4) return 1;
    if (b.rank === 4) return -1;
    let ord = 0;
    if (a.rank !== b.rank) {
      ord = a.rank - b.rank;
    } else if (a.rank === 0 || a.rank === 1) {
      ord = a.val < b.val ? -1 : a.val > b.val ? 1 : 0;
    } else {
      ord = compareLex(a.val, b.val);
    }
    return desc ? -ord : ord;
  }

  function projectObject(obj, selectFields) {
    const out = [];
    for (let i = 0; i < selectFields.length; i++) {
      const f = selectFields[i];
      const resolved = resolveFieldValue(obj, f.path);
      out.push([f.key, resolved === null ? vNull() : cloneValue(resolved)]);
    }
    return vObj(out);
  }

  function applyQueryOptions(val, rawOpts, coerceStrings) {
    const o = rawOpts || {};
    const whereClauses = Array.isArray(o.whereClauses)
      ? o.whereClauses
      : parseWhereClauses(o.where);
    const selectFields = Array.isArray(o.selectFields)
      ? o.selectFields
      : parseSelectFields(o.select);
    const sortByStr = o.sortBy == null ? "" : String(o.sortBy).trim();
    const sortPath = o.sortPath || (sortByStr ? parseQueryPath(sortByStr) : null);
    const desc = Boolean(o.desc);
    const count = Boolean(o.count);

    let limit = null;
    if (o.limit !== undefined && o.limit !== null && String(o.limit).trim() !== "") {
      const n = Number(String(o.limit).trim());
      if (!Number.isInteger(n) || n < 0) {
        throw new Error("invalid --limit value '" + o.limit + "' (expected non-negative integer)");
      }
      limit = n;
    }
    let offset = null;
    if (o.offset !== undefined && o.offset !== null && String(o.offset).trim() !== "") {
      const n = Number(String(o.offset).trim());
      if (!Number.isInteger(n) || n < 0) {
        throw new Error("invalid --offset value '" + o.offset + "' (expected non-negative integer)");
      }
      offset = n;
    }

    if (desc && !sortPath) {
      throw new Error("'--desc' requires '--sort-by <field>'");
    }

    let cur = val;
    if (whereClauses.length > 0) {
      if (cur.k !== "arr") {
        throw new Error("'--where' requires an array result (got " + valueTypeName(cur) + ")");
      }
      const filtered = [];
      for (let i = 0; i < cur.v.length; i++) {
        const item = cur.v[i];
        let keep = true;
        for (let c = 0; c < whereClauses.length; c++) {
          const cl = whereClauses[c];
          const lhs = resolveFieldValue(item, cl.field) || vNull();
          if (!evalWhereOnValue(lhs, cl.op, cl.value, Boolean(coerceStrings))) {
            keep = false;
            break;
          }
        }
        if (keep) filtered.push(item);
      }
      cur = vArr(filtered);
    }

    if (sortPath) {
      if (cur.k !== "arr") {
        throw new Error("'--sort-by' requires an array result (got " + valueTypeName(cur) + ")");
      }
      const keyed = cur.v.map(function (item, idx) {
        return {
          key: makeSortKey(resolveFieldValue(item, sortPath), Boolean(coerceStrings)),
          idx: idx,
          item: item,
        };
      });
      keyed.sort(function (a, b) {
        const ord = cmpSortKeysNullsLast(a.key, b.key, desc);
        return ord !== 0 ? ord : a.idx - b.idx;
      });
      cur = vArr(
        keyed.map(function (entry) {
          return entry.item;
        })
      );
    }

    if (offset !== null) {
      if (cur.k !== "arr") {
        throw new Error("'--offset' requires an array result (got " + valueTypeName(cur) + ")");
      }
      cur = vArr(cur.v.slice(offset));
    }

    if (limit !== null) {
      if (cur.k !== "arr") {
        throw new Error("'--limit' requires an array result (got " + valueTypeName(cur) + ")");
      }
      cur = vArr(cur.v.slice(0, limit));
    }

    if (selectFields.length > 0) {
      if (cur.k === "arr") {
        const projected = [];
        for (let i = 0; i < cur.v.length; i++) {
          if (cur.v[i].k !== "obj") {
            throw new Error(
              "'--select' requires an object or array of objects (got " + valueTypeName(cur.v[i]) + " at index " + i + ")"
            );
          }
          projected.push(projectObject(cur.v[i], selectFields));
        }
        cur = vArr(projected);
      } else if (cur.k === "obj") {
        cur = projectObject(cur, selectFields);
      } else {
        throw new Error("'--select' requires an object or array of objects (got " + valueTypeName(cur) + ")");
      }
    }

    if (count) {
      let n = 1;
      if (cur.k === "arr") n = cur.v.length;
      else if (cur.k === "obj") n = cur.v.length;
      else if (cur.k === "null") n = 0;
      cur = vInt(n);
    }

    return cur;
  }

  function queryData(input, from, expr, opts) {
    const o = opts || {};
    const parsedPath = parseQueryPath(expr);
    const ast = parseData(input, from);
    const extracted = evalQuery(ast, parsedPath);
    if (extracted === null) {
      const err = new Error("path not found: " + String(expr).trim());
      err.notFound = true;
      throw err;
    }
    const fmt = String(from || "").toLowerCase();
    const coerceStrings = fmt === "csv" || fmt === "tsv" || fmt === "xml" || fmt === "env";
    const matched = applyQueryOptions(extracted, o, coerceStrings);
    const output = formatQueryValue(matched, Boolean(o.raw), {
      compact: Boolean(o.compact),
      sortKeys: Boolean(o.sortKeys),
      indent: o.indent == null ? 2 : o.indent,
    });
    const matchCount = matched.k === "arr" ? matched.v.length : 1;
    return {
      ok: true,
      value: matched,
      type: valueTypeName(matched),
      count: matchCount,
      output: output,
    };
  }

  function runQuery(input, from, expr, opts) {
    return queryData(input, from, expr, opts);
  }

  function shellSingleQuote(str) {
    return "'" + String(str).replace(/'/g, "'\\''") + "'";
  }

  function buildQueryCliCommand(expr, from, rawOrOpts, filename) {
    const f = String(from || "json").toLowerCase();
    const fileArg = filename || "input." + f;
    const parts = ["convto", "query", shellSingleQuote(String(expr || "$").trim() || "$"), fileArg];
    const opts = typeof rawOrOpts === "object" && rawOrOpts !== null ? rawOrOpts : { raw: Boolean(rawOrOpts) };
    if (opts.where) {
      try {
        const clauses = parseWhereClauses(opts.where);
        for (let i = 0; i < clauses.length; i++) {
          parts.push("--where", shellSingleQuote(clauses[i].canonical));
        }
      } catch (_err) {
        const fallback = String(opts.where).trim();
        if (fallback) parts.push("--where", shellSingleQuote(fallback));
      }
    }
    if (opts.select && String(opts.select).trim()) {
      parts.push("--select", String(opts.select).trim());
    }
    if (opts.sortBy && String(opts.sortBy).trim()) {
      parts.push("--sort-by", String(opts.sortBy).trim());
      if (opts.desc) parts.push("--desc");
    }
    if (opts.offset !== undefined && opts.offset !== null && String(opts.offset).trim() !== "") {
      parts.push("--offset", String(opts.offset).trim());
    }
    if (opts.limit !== undefined && opts.limit !== null && String(opts.limit).trim() !== "") {
      parts.push("--limit", String(opts.limit).trim());
    }
    if (opts.count) parts.push("--count");
    if (opts.raw) parts.push("--raw");
    return parts.join(" ");
  }

  // =========================================================================
  // Schema & Kahan-Summed Data Stats Engine (mirrors convto/src/stats.rs 1:1)
  // =========================================================================

  function inferCsvCellType(raw) {
    const t = raw.trim();
    const lower = t.toLowerCase();
    if (lower === "true" || lower === "false") {
      return { kind: "bool", val: lower === "true" };
    }
    const unsigned = t.startsWith("-") || t.startsWith("+") ? t.slice(1) : t;
    const hasLeadingZeroInt =
      unsigned.length > 1 && unsigned[0] === "0" && unsigned[1] >= "0" && unsigned[1] <= "9";
    if (!hasLeadingZeroInt) {
      if (/^[+-]?[0-9]+$/.test(t)) {
        const iv = Number(t);
        if (Number.isSafeInteger(iv)) return { kind: "int", val: iv };
      }
      if ((t.indexOf(".") !== -1 || t.indexOf("e") !== -1 || t.indexOf("E") !== -1) && !/^0[xX]/.test(t)) {
        const fv = Number(t);
        if (Number.isFinite(fv)) return { kind: "float", val: fv };
      }
    }
    return { kind: "str", val: raw };
  }

  function createColumnAccumulator(name) {
    return {
      name: name,
      nonNull: 0,
      nullCount: 0,
      hasBool: false,
      hasInt: false,
      hasFloat: false,
      hasStr: false,
      hasArray: false,
      hasObject: false,
      uniqueSet: new Set(),
      uniqueCapped: false,
      nums: [],
    };
  }

  function recordUniqueToken(acc, token) {
    if (acc.uniqueSet.has(token)) return;
    if (acc.uniqueSet.size >= MAX_UNIQUE_TRACKED) {
      acc.uniqueCapped = true;
      return;
    }
    acc.uniqueSet.add(token);
  }

  function observeColumnValue(acc, val, inferDelimited) {
    if (inferDelimited && val.k === "str") {
      const t = val.v.trim();
      if (!t) {
        acc.nullCount += 1;
        return;
      }
      const inferred = inferCsvCellType(val.v);
      acc.nonNull += 1;
      if (inferred.kind === "bool") {
        acc.hasBool = true;
        recordUniqueToken(acc, inferred.val ? "b:1" : "b:0");
      } else if (inferred.kind === "int") {
        acc.hasInt = true;
        acc.nums.push(inferred.val);
        recordUniqueToken(acc, "n:" + t);
      } else if (inferred.kind === "float") {
        acc.hasFloat = true;
        acc.nums.push(inferred.val);
        recordUniqueToken(acc, "n:" + t);
      } else {
        acc.hasStr = true;
        recordUniqueToken(acc, "s:" + val.v);
      }
      return;
    }

    if (val.k === "null") {
      acc.nullCount += 1;
    } else if (val.k === "bool") {
      acc.nonNull += 1;
      acc.hasBool = true;
      recordUniqueToken(acc, val.v ? "b:1" : "b:0");
    } else if (val.k === "int") {
      acc.nonNull += 1;
      acc.hasInt = true;
      acc.nums.push(val.v);
      recordUniqueToken(acc, "i:" + String(val.v));
    } else if (val.k === "float") {
      acc.nonNull += 1;
      acc.hasFloat = true;
      if (Number.isFinite(val.v)) acc.nums.push(val.v);
      recordUniqueToken(acc, "f:" + String(val.v));
    } else if (val.k === "str") {
      acc.nonNull += 1;
      acc.hasStr = true;
      recordUniqueToken(acc, "s:" + val.v);
    } else if (val.k === "arr") {
      acc.nonNull += 1;
      acc.hasArray = true;
      recordUniqueToken(acc, "a:" + compactSortedJson(val));
    } else if (val.k === "obj") {
      acc.nonNull += 1;
      acc.hasObject = true;
      recordUniqueToken(acc, "o:" + compactSortedJson(val));
    }
  }

  function kahanSum(nums) {
    let sum = 0.0;
    let comp = 0.0;
    for (let i = 0; i < nums.length; i++) {
      const y = nums[i] - comp;
      const t = sum + y;
      comp = t - sum - y;
      sum = t;
    }
    return sum;
  }

  function finishColumnAccumulator(acc) {
    const nonNumericKinds =
      (acc.hasBool ? 1 : 0) +
      (acc.hasStr ? 1 : 0) +
      (acc.hasArray ? 1 : 0) +
      (acc.hasObject ? 1 : 0);
    const hasNumeric = acc.hasInt || acc.hasFloat;

    let inferredType;
    if (acc.nonNull === 0) {
      inferredType = "null";
    } else if (nonNumericKinds === 0 && hasNumeric) {
      inferredType = acc.hasFloat ? "float" : "int";
    } else if (nonNumericKinds === 1 && !hasNumeric) {
      if (acc.hasBool) inferredType = "bool";
      else if (acc.hasStr) inferredType = "string";
      else if (acc.hasArray) inferredType = "array";
      else inferredType = "object";
    } else {
      inferredType = "mixed";
    }

    let numeric = null;
    if ((inferredType === "int" || inferredType === "float") && acc.nums.length > 0) {
      const sorted = acc.nums.slice().sort(function (a, b) {
        return a - b;
      });
      const n = sorted.length;
      const min = sorted[0];
      const max = sorted[n - 1];
      const mean = kahanSum(sorted) / n;
      const median =
        n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2.0;
      numeric = {
        min: min,
        max: max,
        mean: mean,
        median: median,
      };
    }

    return {
      name: acc.name,
      type: inferredType,
      nonNull: acc.nonNull,
      nullCount: acc.nullCount,
      uniqueCount: acc.uniqueSet.size,
      uniqueCapped: acc.uniqueCapped,
      numeric: numeric,
    };
  }

  function computeMaxDepth(val) {
    if (val.k === "arr") {
      let best = 0;
      for (let i = 0; i < val.v.length; i++) {
        const d = computeMaxDepth(val.v[i]);
        if (d > best) best = d;
      }
      return 1 + best;
    }
    if (val.k === "obj") {
      let best = 0;
      for (let i = 0; i < val.v.length; i++) {
        const d = computeMaxDepth(val.v[i][1]);
        if (d > best) best = d;
      }
      return 1 + best;
    }
    return 0;
  }

  function computeStats(input, from, opts) {
    const o = opts || {};
    const fmt = String(from || "json").toLowerCase();
    const filename = o.filename || "input." + fmt;
    const rawStr = String(input == null ? "" : input);
    const bytes = utf8ByteLength(rawStr);
    const root = parseData(rawStr, fmt);
    const maxDepth = computeMaxDepth(root);
    const inferDelimited = fmt === "csv" || fmt === "tsv";

    let rootKind;
    let recordCount = null;
    let keyCount = null;
    let columns = [];

    if (root.k === "arr") {
      rootKind = "array";
      recordCount = root.v.length;
      let hasObj = false;
      let allObjOrNull = true;
      for (let i = 0; i < root.v.length; i++) {
        if (root.v[i].k === "obj") hasObj = true;
        else if (root.v[i].k !== "null") allObjOrNull = false;
      }

      if (hasObj && allObjOrNull) {
        const accs = [];
        const colIdx = new Map();
        for (let rowI = 0; rowI < root.v.length; rowI++) {
          const item = root.v[rowI];
          if (item.k === "obj") {
            const seenInRow = new Array(accs.length).fill(false);
            for (let e = 0; e < item.v.length; e++) {
              const k = item.v[e][0];
              const v = item.v[e][1];
              let idx;
              if (colIdx.has(k)) {
                idx = colIdx.get(k);
              } else {
                idx = accs.length;
                colIdx.set(k, idx);
                const acc = createColumnAccumulator(k);
                acc.nullCount = rowI;
                accs.push(acc);
                seenInRow.push(false);
              }
              if (!seenInRow[idx]) {
                seenInRow[idx] = true;
                observeColumnValue(accs[idx], v, inferDelimited);
              }
            }
            for (let idx = 0; idx < seenInRow.length; idx++) {
              if (!seenInRow[idx]) accs[idx].nullCount += 1;
            }
          } else {
            for (let idx = 0; idx < accs.length; idx++) accs[idx].nullCount += 1;
          }
        }
        columns = accs.map(finishColumnAccumulator);
        keyCount = columns.length;
      } else if (root.v.length === 0) {
        keyCount = 0;
      } else {
        const acc = createColumnAccumulator("$");
        for (let i = 0; i < root.v.length; i++) {
          observeColumnValue(acc, root.v[i], inferDelimited);
        }
        columns = [finishColumnAccumulator(acc)];
        keyCount = 1;
      }
    } else if (root.k === "obj") {
      rootKind = "object";
      keyCount = root.v.length;
      for (let i = 0; i < root.v.length; i++) {
        const acc = createColumnAccumulator(root.v[i][0]);
        observeColumnValue(acc, root.v[i][1], false);
        columns.push(finishColumnAccumulator(acc));
      }
    } else {
      rootKind = "scalar";
      keyCount = 0;
      const acc = createColumnAccumulator("$");
      observeColumnValue(acc, root, false);
      columns = [finishColumnAccumulator(acc)];
    }

    const typeDistribution = {};
    for (let i = 0; i < columns.length; i++) {
      const t = columns[i].type;
      typeDistribution[t] = (typeDistribution[t] || 0) + 1;
    }

    return {
      ok: true,
      path: filename,
      format: fmt,
      bytes: bytes,
      rootKind: rootKind,
      recordCount: recordCount,
      keyCount: keyCount,
      maxDepth: maxDepth,
      columns: columns,
      typeDistribution: typeDistribution,
    };
  }

  function formatHumanNum(v) {
    if (v === null || v === undefined || !Number.isFinite(v)) return "n/a";
    const clean = v === 0 ? 0 : v;
    if (Math.floor(clean) === clean && Math.abs(clean) < 1e15) {
      return String(clean);
    }
    return clean.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  }

  function formatBytesHuman(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KiB";
    return (bytes / (1024 * 1024)).toFixed(2) + " MiB";
  }

  function formatStatsText(stats) {
    const lines = [];
    lines.push("file:       " + stats.path + " (" + formatBytesHuman(stats.bytes) + ")");
    const summaryParts = [stats.rootKind];
    if (stats.recordCount !== null) {
      summaryParts.push(stats.recordCount + (stats.recordCount === 1 ? " record" : " records"));
    }
    if (stats.keyCount !== null) {
      const noun =
        stats.rootKind === "array"
          ? stats.keyCount === 1
            ? "column"
            : "columns"
          : stats.keyCount === 1
            ? "key"
            : "keys";
      summaryParts.push(stats.keyCount + " " + noun);
    }
    summaryParts.push("max depth " + stats.maxDepth);
    lines.push("format:     " + stats.format + " (" + summaryParts.join(", ") + ")");

    if (stats.columns.length === 0) return lines.join("\n") + "\n";

    let nameW = 4;
    for (let i = 0; i < stats.columns.length; i++) {
      if (stats.columns[i].name.length > nameW) nameW = stats.columns[i].name.length;
    }
    if (nameW > 32) nameW = 32;

    lines.push(stats.rootKind === "array" ? "columns:" : "fields:");
    lines.push(
      "  " +
        "name".padEnd(nameW) +
        "  " +
        "type".padEnd(7) +
        "  " +
        "non-null".padStart(8) +
        "  " +
        "null".padStart(6) +
        "  " +
        "unique".padStart(8) +
        "  stats"
    );
    for (let i = 0; i < stats.columns.length; i++) {
      const c = stats.columns[i];
      const uniq = c.uniqueCapped ? c.uniqueCount + "+" : String(c.uniqueCount);
      const statStr = c.numeric
        ? "min=" +
          formatHumanNum(c.numeric.min) +
          " max=" +
          formatHumanNum(c.numeric.max) +
          " mean=" +
          formatHumanNum(c.numeric.mean) +
          " median=" +
          formatHumanNum(c.numeric.median)
        : "-";
      lines.push(
        "  " +
          c.name.padEnd(nameW) +
          "  " +
          c.type.padEnd(7) +
          "  " +
          String(c.nonNull).padStart(8) +
          "  " +
          String(c.nullCount).padStart(6) +
          "  " +
          uniq.padStart(8) +
          "  " +
          statStr
      );
    }
    return lines.join("\n") + "\n";
  }

  function formatStatsJson(stats) {
    const obj = {
      status: "ok",
      path: stats.path,
      format: stats.format,
      bytes: stats.bytes,
      root_kind: stats.rootKind,
      record_count: stats.recordCount,
      key_count: stats.keyCount,
      max_depth: stats.maxDepth,
      columns: stats.columns.map(function (c) {
        return {
          name: c.name,
          type: c.type,
          non_null: c.nonNull,
          null_count: c.nullCount,
          unique_count: c.uniqueCount,
          unique_capped: c.uniqueCapped,
          min: c.numeric ? c.numeric.min : null,
          max: c.numeric ? c.numeric.max : null,
          mean: c.numeric ? c.numeric.mean : null,
          median: c.numeric ? c.numeric.median : null,
        };
      }),
    };
    return JSON.stringify(obj, null, 2) + "\n";
  }

  function buildStatsCliCommand(from, filename, viewFormat) {
    const f = String(from || "json").toLowerCase();
    const fileArg = filename || "input." + f;
    const parts = ["convto", "stats", fileArg];
    if (viewFormat === "json") parts.push("--json");
    return parts.join(" ");
  }

  // =========================================================================
  // Semantic Cross-Format Diff Engine (mirrors convto/src/diff.rs 1:1)
  // =========================================================================

  function formatDiffChildKey(parent, key) {
    const simple = key.length > 0 && !/^[0-9]/.test(key) && /^[A-Za-z0-9_-]+$/.test(key);
    if (simple) return parent + "." + key;
    return parent + "[" + escapeJsonString(key) + "]";
  }

  function numbersSemanticallyEqual(a, b) {
    if (Number.isNaN(a) && Number.isNaN(b)) return true;
    return a === b;
  }

  function diffValues(left, right, maxChanges) {
    const limit = maxChanges == null ? null : Number(maxChanges);
    let totalChanges = 0;
    const changes = [];

    function record(pathStr, kind, lVal, rVal) {
      totalChanges += 1;
      if (limit === null || changes.length < limit) {
        changes.push({
          path: pathStr,
          kind: kind,
          leftType: lVal ? valueTypeName(lVal) : null,
          rightType: rVal ? valueTypeName(rVal) : null,
          left: lVal ? cloneValue(lVal) : null,
          right: rVal ? cloneValue(rVal) : null,
        });
      }
    }

    function walk(pathStr, l, r) {
      if (l.k === "null" && r.k === "null") return;
      if (l.k === "bool" && r.k === "bool") {
        if (l.v !== r.v) record(pathStr, "changed", l, r);
        return;
      }
      if (l.k === "str" && r.k === "str") {
        if (l.v !== r.v) record(pathStr, "changed", l, r);
        return;
      }
      if ((l.k === "int" || l.k === "float") && (r.k === "int" || r.k === "float")) {
        if (!numbersSemanticallyEqual(l.v, r.v)) record(pathStr, "changed", l, r);
        return;
      }
      if (l.k === "arr" && r.k === "arr") {
        const common = Math.min(l.v.length, r.v.length);
        for (let i = 0; i < common; i++) {
          walk(pathStr + "[" + i + "]", l.v[i], r.v[i]);
        }
        for (let i = common; i < l.v.length; i++) {
          record(pathStr + "[" + i + "]", "removed", l.v[i], null);
        }
        for (let i = common; i < r.v.length; i++) {
          record(pathStr + "[" + i + "]", "added", null, r.v[i]);
        }
        return;
      }
      if (l.k === "obj" && r.k === "obj") {
        const lMap = new Map();
        const rMap = new Map();
        const keySet = new Set();
        for (let i = 0; i < l.v.length; i++) {
          lMap.set(l.v[i][0], l.v[i][1]);
          keySet.add(l.v[i][0]);
        }
        for (let i = 0; i < r.v.length; i++) {
          rMap.set(r.v[i][0], r.v[i][1]);
          keySet.add(r.v[i][0]);
        }
        const sortedKeys = Array.from(keySet).sort(compareLex);
        for (let i = 0; i < sortedKeys.length; i++) {
          const key = sortedKeys[i];
          const childPath = formatDiffChildKey(pathStr, key);
          const hasL = lMap.has(key);
          const hasR = rMap.has(key);
          if (hasL && hasR) {
            walk(childPath, lMap.get(key), rMap.get(key));
          } else if (hasL) {
            record(childPath, "removed", lMap.get(key), null);
          } else {
            record(childPath, "added", null, rMap.get(key));
          }
        }
        return;
      }
      record(pathStr, "type_changed", l, r);
    }

    walk("$", left, right);

    const counts = { added: 0, removed: 0, changed: 0, type_changed: 0 };
    for (let i = 0; i < changes.length; i++) {
      counts[changes[i].kind] += 1;
    }

    return {
      equal: totalChanges === 0,
      totalChanges: totalChanges,
      truncated: totalChanges > changes.length,
      counts: counts,
      changes: changes,
    };
  }

  function compactSortedJson(val) {
    if (!val) return "null";
    const sorted = sortValueKeysInPlace(cloneValue(val));
    return writeJsonNode(sorted, 0, 2, false);
  }

  function formatDiffText(report, meta) {
    const m = meta || {};
    const leftFile = m.leftFile || "left." + (m.leftFmt || "json");
    const rightFile = m.rightFile || "right." + (m.rightFmt || "json");
    const leftFmt = String(m.leftFmt || "json").toLowerCase();
    const rightFmt = String(m.rightFmt || "json").toLowerCase();

    if (report.equal) {
      return "No differences (" + leftFile + " [" + leftFmt + "] == " + rightFile + " [" + rightFmt + "])\n";
    }

    const lines = [
      "--- " + leftFile + " (" + leftFmt + ")",
      "+++ " + rightFile + " (" + rightFmt + ")",
    ];
    for (let i = 0; i < report.changes.length; i++) {
      const ch = report.changes[i];
      if (ch.kind === "added") {
        lines.push("+ " + ch.path + ": " + compactSortedJson(ch.right));
      } else if (ch.kind === "removed") {
        lines.push("- " + ch.path + ": " + compactSortedJson(ch.left));
      } else if (ch.kind === "changed") {
        lines.push("~ " + ch.path + ": " + compactSortedJson(ch.left) + " -> " + compactSortedJson(ch.right));
      } else if (ch.kind === "type_changed") {
        lines.push(
          "! " +
            ch.path +
            ": (" +
            (ch.leftType || "unknown") +
            ") " +
            compactSortedJson(ch.left) +
            " -> (" +
            (ch.rightType || "unknown") +
            ") " +
            compactSortedJson(ch.right)
        );
      }
    }
    if (report.truncated) {
      lines.push(
        "... showing " + report.changes.length + " of " + report.totalChanges + " changes (use --max-changes to adjust)"
      );
    }
    return lines.join("\n") + "\n";
  }

  function formatDiffJson(report, meta) {
    const m = meta || {};
    const changeNodes = report.changes.map(function (ch) {
      const entries = [
        ["path", vStr(ch.path)],
        ["kind", vStr(ch.kind)],
      ];
      if (ch.leftType) entries.push(["left_type", vStr(ch.leftType)]);
      if (ch.rightType) entries.push(["right_type", vStr(ch.rightType)]);
      if (ch.left) entries.push(["left", ch.left]);
      if (ch.right) entries.push(["right", ch.right]);
      return vObj(entries);
    });
    const root = vObj([
      ["left_path", vStr(m.leftFile || "left." + (m.leftFmt || "json"))],
      ["left_format", vStr(String(m.leftFmt || "json").toLowerCase())],
      ["right_path", vStr(m.rightFile || "right." + (m.rightFmt || "json"))],
      ["right_format", vStr(String(m.rightFmt || "json").toLowerCase())],
      ["equal", vBool(report.equal)],
      ["total_changes", vInt(report.totalChanges)],
      ["truncated", vBool(report.truncated)],
      ["changes", vArr(changeNodes)],
    ]);
    return emitJson(root, { compact: false, sortKeys: false, indent: 2 });
  }

  function runDiff(leftInput, leftFmt, rightInput, rightFmt, opts) {
    const o = opts || {};
    let leftVal;
    let rightVal;
    try {
      leftVal = parseData(leftInput, leftFmt);
    } catch (err) {
      throw new Error("Left (" + String(leftFmt).toUpperCase() + "): " + err.message);
    }
    try {
      rightVal = parseData(rightInput, rightFmt);
    } catch (err) {
      throw new Error("Right (" + String(rightFmt).toUpperCase() + "): " + err.message);
    }
    const report = diffValues(leftVal, rightVal, o.maxChanges);
    const meta = {
      leftFile: o.leftFile || "base." + String(leftFmt).toLowerCase(),
      rightFile: o.rightFile || "candidate." + String(rightFmt).toLowerCase(),
      leftFmt: String(leftFmt).toLowerCase(),
      rightFmt: String(rightFmt).toLowerCase(),
    };
    const format = o.format === "json" ? "json" : "text";
    const output = format === "json" ? formatDiffJson(report, meta) : formatDiffText(report, meta);
    return {
      ok: true,
      report: report,
      output: output,
      meta: meta,
    };
  }

  function diffData(leftInput, leftFmt, rightInput, rightFmt, opts) {
    return runDiff(leftInput, leftFmt, rightInput, rightFmt, opts);
  }

  function buildDiffCliCommand(leftFmt, rightFmt, leftFile, rightFile, diffFormat) {
    const lf = leftFile || "base." + String(leftFmt || "toml").toLowerCase();
    const rf = rightFile || "candidate." + String(rightFmt || "yaml").toLowerCase();
    const parts = ["convto", "diff", lf, rf];
    if (diffFormat === "json") parts.push("--format", "json");
    return parts.join(" ");
  }

  // =========================================================================
  // Public Conversion, CLI Preview, and Size Delta Helpers
  // =========================================================================

  function parseData(input, from) {
    const fmt = String(from || "").toLowerCase();
    if (fmt === "json") return parseJson(input);
    if (fmt === "jsonl") return parseJsonl(input);
    if (fmt === "yaml") return parseYaml(input);
    if (fmt === "toml") return parseToml(input);
    if (fmt === "ini") return parseIni(input);
    if (fmt === "env") return parseEnv(input);
    if (fmt === "xml") return parseXml(input);
    if (fmt === "csv") return parseDelimited(input, ",");
    if (fmt === "tsv") return parseDelimited(input, "\t");
    throw new Error("Unsupported input format: " + from);
  }

  function emitData(val, to, rawOpts) {
    const opts = normalizeOptions(rawOpts);
    const fmt = String(to || "").toLowerCase();
    const target = opts.sortKeys ? sortValueKeysInPlace(cloneValue(val)) : val;
    if (fmt === "json") return emitJson(target, opts);
    if (fmt === "jsonl") return emitJsonl(target);
    if (fmt === "yaml") return emitYaml(target, opts);
    if (fmt === "toml") return emitToml(target, opts);
    if (fmt === "ini") return emitIni(target, opts);
    if (fmt === "env") return emitEnv(target, opts);
    if (fmt === "xml") return emitXml(target, opts);
    if (fmt === "csv") return emitDelimited(target, ",", opts);
    if (fmt === "tsv") return emitDelimited(target, "\t", opts);
    throw new Error("Unsupported output format: " + to);
  }

  function convertData(input, from, to, rawOpts) {
    const opts = normalizeOptions(rawOpts);
    const ast = parseData(input, from);
    const output = emitData(ast, to, opts);
    return {
      ok: true,
      output: output,
      ast: ast,
      delta: computeDelta(input, output),
    };
  }

  function utf8ByteLength(str) {
    if (typeof TextEncoder !== "undefined") {
      return new TextEncoder().encode(str).length;
    }
    let bytes = 0;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }

  function countLines(str) {
    if (!str) return 0;
    const norm = str.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const trimmedEnd = norm.endsWith("\n") ? norm.slice(0, -1) : norm;
    if (!trimmedEnd) return 0;
    return trimmedEnd.split("\n").length;
  }

  function computeDelta(input, output) {
    const inBytes = utf8ByteLength(String(input || ""));
    const outBytes = utf8ByteLength(String(output || ""));
    const byteDiff = outBytes - inBytes;
    const pct = inBytes > 0 ? (byteDiff / inBytes) * 100 : 0;
    const inLines = countLines(String(input || ""));
    const outLines = countLines(String(output || ""));
    const sign = byteDiff > 0 ? "+" : "";
    const pctStr = inBytes > 0 ? " (" + (pct > 0 ? "+" : "") + pct.toFixed(1) + "%, " + sign + byteDiff + " B)" : "";
    return {
      inBytes: inBytes,
      outBytes: outBytes,
      byteDiff: byteDiff,
      pct: pct,
      inLines: inLines,
      outLines: outLines,
      summary:
        inBytes +
        " B -> " +
        outBytes +
        " B" +
        pctStr +
        " | " +
        inLines +
        " -> " +
        outLines +
        " lines",
    };
  }

  function buildCliCommand(from, to, rawOpts, filename) {
    const opts = normalizeOptions(rawOpts);
    const f = String(from || "json").toLowerCase();
    const t = String(to || "yaml").toLowerCase();
    const fileArg = filename || "input." + f;
    const parts = ["convto", "to", t, fileArg];
    if (opts.sortKeys) parts.push("--sort-keys");
    if (opts.compact) {
      parts.push("--compact");
    } else if (t === "json" || t === "yaml" || t === "xml") {
      parts.push("--indent", String(opts.indent));
    }
    return parts.join(" ");
  }

  function copyTextToClipboard(text, feedbackEl) {
    if (!text) return;
    if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(function () {
          if (feedbackEl) feedbackEl.textContent = "Output copied to clipboard.";
        })
        .catch(function () {
          if (feedbackEl) feedbackEl.textContent = "Clipboard access unavailable; copy from the output pane.";
        });
    } else if (feedbackEl) {
      feedbackEl.textContent = "Clipboard API unavailable; select and copy from the output pane.";
    }
  }

  // =========================================================================
  // Browser DOM wiring (CSP-clean, accessible 3 tabs + sub-views, zero innerHTML)
  // =========================================================================

  function renderStatsTableInto(container, stats) {
    container.textContent = "";
    if (!stats || !stats.columns || stats.columns.length === 0) {
      const emptyMsg = document.createElement("p");
      emptyMsg.className = "sim-hint";
      emptyMsg.textContent = "No columns or fields found in this dataset.";
      container.appendChild(emptyMsg);
      return;
    }

    const table = document.createElement("table");
    table.className = "data-table convto-stats-table";

    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    const headers = [
      { label: "Name", num: false },
      { label: "Type", num: false },
      { label: "Non-null", num: true },
      { label: "Null", num: true },
      { label: "Unique", num: true },
      { label: "Min", num: true },
      { label: "Max", num: true },
      { label: "Mean", num: true },
      { label: "Median", num: true },
    ];
    headers.forEach(function (h) {
      const th = document.createElement("th");
      th.setAttribute("scope", "col");
      if (h.num) th.className = "num-cell";
      th.textContent = h.label;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    stats.columns.forEach(function (col) {
      const tr = document.createElement("tr");
      const vals = [
        { text: col.name, num: false },
        { text: col.type, num: false },
        { text: String(col.nonNull), num: true },
        { text: String(col.nullCount), num: true },
        { text: col.uniqueCapped ? col.uniqueCount + "+" : String(col.uniqueCount), num: true },
        { text: col.numeric ? formatHumanNum(col.numeric.min) : "-", num: true },
        { text: col.numeric ? formatHumanNum(col.numeric.max) : "-", num: true },
        { text: col.numeric ? formatHumanNum(col.numeric.mean) : "-", num: true },
        { text: col.numeric ? formatHumanNum(col.numeric.median) : "-", num: true },
      ];
      vals.forEach(function (cell) {
        const td = document.createElement("td");
        if (cell.num) td.className = "num-cell";
        td.textContent = cell.text;
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    container.appendChild(table);
  }

  function formatTypeDistribution(dist) {
    const keys = Object.keys(dist || {});
    if (keys.length === 0) return "none";
    keys.sort(function (a, b) {
      return dist[b] - dist[a] || compareLex(a, b);
    });
    return keys
      .map(function (k) {
        return dist[k] + " " + k;
      })
      .join(", ");
  }

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", function () {
      const root = document.getElementById("convto-sim");
      if (!root) return;

      // Top-level 3 tabs (Convert & Probe / Query Pipeline / Data Stats & Diff)
      const tabConvert = document.getElementById("cv-tab-convert");
      const tabQuery = document.getElementById("cv-tab-query");
      const tabDiff = document.getElementById("cv-tab-diff");
      const panelConvert = document.getElementById("cv-panel-convert");
      const panelQuery = document.getElementById("cv-panel-query");
      const panelDiff = document.getElementById("cv-panel-diff");

      const tabs = [
        { mode: "convert", tab: tabConvert, panel: panelConvert },
        { mode: "query", tab: tabQuery, panel: panelQuery },
        { mode: "diff", tab: tabDiff, panel: panelDiff },
      ].filter(function (entry) {
        return Boolean(entry.tab && entry.panel);
      });

      function activateMode(mode, focusTab) {
        tabs.forEach(function (entry) {
          const active = entry.mode === mode;
          entry.tab.setAttribute("aria-selected", active ? "true" : "false");
          entry.tab.setAttribute("tabindex", active ? "0" : "-1");
          entry.panel.hidden = !active;
          if (active && focusTab && typeof entry.tab.focus === "function") {
            entry.tab.focus();
          }
        });
      }

      tabs.forEach(function (entry, idx) {
        entry.tab.addEventListener("click", function () {
          activateMode(entry.mode, false);
        });
        entry.tab.addEventListener("keydown", function (ev) {
          if (!ev || !ev.key) return;
          let nextIdx = -1;
          if (ev.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
          else if (ev.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
          else if (ev.key === "Home") nextIdx = 0;
          else if (ev.key === "End") nextIdx = tabs.length - 1;
          if (nextIdx !== -1) {
            if (typeof ev.preventDefault === "function") ev.preventDefault();
            activateMode(tabs[nextIdx].mode, true);
          }
        });
      });

      // ----- Tab 1 Sub-tabs (Convert 9 formats vs Header Probe) -----
      const cSubtabsEl = document.getElementById("cv-c-subtabs");
      const convertViewEl = document.getElementById("cv-convert-view");
      const probeViewEl = document.getElementById("cv-probe-view");

      if (cSubtabsEl && convertViewEl && probeViewEl) {
        cSubtabsEl.querySelectorAll("[data-cv-convert-sub]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            const sub = btn.getAttribute("data-cv-convert-sub");
            const showProbe = sub === "probe";
            convertViewEl.hidden = showProbe;
            probeViewEl.hidden = !showProbe;
            cSubtabsEl.querySelectorAll("[data-cv-convert-sub]").forEach(function (other) {
              other.setAttribute("aria-pressed", other === btn ? "true" : "false");
            });
          });
        });
      }

      // ----- Tab 1A: Convert Mode (9 formats) -----
      const presetsEl = document.getElementById("cv-presets");
      const fromEl = document.getElementById("cv-from");
      const toEl = document.getElementById("cv-to");
      const swapBtn = document.getElementById("cv-swap");
      const compactEl = document.getElementById("cv-compact");
      const sortKeysEl = document.getElementById("cv-sort-keys");
      const indentEl = document.getElementById("cv-indent");
      const inputEl = document.getElementById("cv-input");
      const outputCodeEl = document.getElementById("cv-output-code");
      const statusEl = document.getElementById("cv-status");
      const deltaEl = document.getElementById("cv-delta");
      const cliCmdEl = document.getElementById("cv-cli-cmd");
      const copyBtn = document.getElementById("cv-copy-btn");
      const copyFeedbackEl = document.getElementById("cv-copy-feedback");

      if (presetsEl && fromEl && toEl && inputEl && outputCodeEl) {
        let activeFilename = PRESETS[0].filename;
        let lastValidOutput = "";

        function syncOptionStates() {
          const isCompact = Boolean(compactEl && compactEl.checked);
          const toFmt = toEl.value;
          if (indentEl) {
            indentEl.disabled = isCompact || (toFmt !== "json" && toFmt !== "yaml" && toFmt !== "xml");
          }
        }

        function clearPresetPressed() {
          presetsEl.querySelectorAll(".preset-btn").forEach(function (btn) {
            btn.setAttribute("aria-pressed", "false");
          });
        }

        function runConvert() {
          syncOptionStates();
          const from = fromEl.value;
          const to = toEl.value;
          const opts = {
            compact: Boolean(compactEl && compactEl.checked),
            sortKeys: Boolean(sortKeysEl && sortKeysEl.checked),
            indent: indentEl ? Number(indentEl.value) : 2,
          };
          const raw = inputEl.value;

          if (cliCmdEl) {
            cliCmdEl.textContent = buildCliCommand(from, to, opts, activeFilename);
          }

          try {
            const res = convertData(raw, from, to, opts);
            lastValidOutput = res.output;
            outputCodeEl.textContent = res.output;
            if (statusEl) {
              statusEl.textContent =
                "OK: " +
                (FORMAT_LABELS[from] || from.toUpperCase()) +
                " -> " +
                (FORMAT_LABELS[to] || to.toUpperCase());
              statusEl.className = "policy-ok";
            }
            if (deltaEl) {
              deltaEl.textContent = res.delta.summary;
            }
            if (copyBtn) copyBtn.disabled = false;
          } catch (err) {
            lastValidOutput = "";
            const msg = err && err.message ? err.message : String(err);
            outputCodeEl.textContent = "Error: " + msg;
            if (statusEl) {
              statusEl.textContent = "Parse / Convert error: " + msg;
              statusEl.className = "policy-bad";
            }
            if (deltaEl) {
              deltaEl.textContent = utf8ByteLength(raw) + " B input | fix syntax or target format";
            }
            if (copyBtn) copyBtn.disabled = true;
          }
        }

        function applyPreset(preset, clickedBtn) {
          activeFilename = preset.filename;
          fromEl.value = preset.from;
          toEl.value = preset.to;
          if (compactEl) compactEl.checked = Boolean(preset.compact);
          if (sortKeysEl) sortKeysEl.checked = Boolean(preset.sortKeys);
          if (indentEl) indentEl.value = String(preset.indent || 2);
          inputEl.value = preset.input;
          presetsEl.querySelectorAll(".preset-btn").forEach(function (btn) {
            btn.setAttribute("aria-pressed", btn === clickedBtn ? "true" : "false");
          });
          if (copyFeedbackEl) copyFeedbackEl.textContent = "";
          runConvert();
        }

        PRESETS.forEach(function (preset, idx) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "preset-btn";
          btn.textContent = preset.label;
          btn.setAttribute("aria-pressed", idx === 0 ? "true" : "false");
          btn.addEventListener("click", function () {
            applyPreset(preset, btn);
          });
          presetsEl.appendChild(btn);
          if (idx === 0) applyPreset(preset, btn);
        });

        [fromEl, toEl, compactEl, sortKeysEl, indentEl]
          .filter(Boolean)
          .forEach(function (el) {
            el.addEventListener("change", function () {
              if (el === fromEl) activeFilename = "input." + fromEl.value;
              clearPresetPressed();
              runConvert();
            });
          });

        inputEl.addEventListener("input", function () {
          clearPresetPressed();
          runConvert();
        });

        if (swapBtn) {
          swapBtn.addEventListener("click", function () {
            const prevFrom = fromEl.value;
            const prevTo = toEl.value;
            fromEl.value = prevTo;
            toEl.value = prevFrom;
            activeFilename = "input." + prevTo;
            if (lastValidOutput) inputEl.value = lastValidOutput;
            clearPresetPressed();
            runConvert();
          });
        }

        if (copyBtn) {
          copyBtn.addEventListener("click", function () {
            copyTextToClipboard(lastValidOutput, copyFeedbackEl);
          });
        }
      }

      // ----- Tab 1B: Binary Magic Header Probe (convto info) -----
      const pPresetsEl = document.getElementById("cv-p-presets");
      const pHexEl = document.getElementById("cv-p-hex");
      const pOutputCodeEl = document.getElementById("cv-p-output-code");
      const pStatusEl = document.getElementById("cv-p-status");
      const pSummaryEl = document.getElementById("cv-p-summary");
      const pCliCmdEl = document.getElementById("cv-p-cli-cmd");
      const pCopyBtn = document.getElementById("cv-p-copy-btn");
      const pCopyFeedbackEl = document.getElementById("cv-p-copy-feedback");

      if (pPresetsEl && pHexEl && pOutputCodeEl) {
        let pFilename = PROBE_PRESETS[0].filename;
        let pLastOutput = "";

        function clearPPresetPressed() {
          pPresetsEl.querySelectorAll(".preset-btn").forEach(function (btn) {
            btn.setAttribute("aria-pressed", "false");
          });
        }

        function runProbeUi() {
          if (pCliCmdEl) pCliCmdEl.textContent = buildProbeCliCommand(pFilename);
          try {
            const res = probeMagicHex(pHexEl.value, pFilename);
            pLastOutput = res.output;
            pOutputCodeEl.textContent = res.output;
            if (pStatusEl) {
              pStatusEl.textContent = res.format + " (" + res.bytesLength + " B probed)";
              pStatusEl.className = res.ok ? "policy-ok" : "policy-bad";
            }
            if (pSummaryEl) pSummaryEl.textContent = res.summary;
            if (pCopyBtn) pCopyBtn.disabled = false;
          } catch (err) {
            pLastOutput = "";
            const msg = err && err.message ? err.message : String(err);
            pOutputCodeEl.textContent = "Error: " + msg;
            if (pStatusEl) {
              pStatusEl.textContent = "Hex parse error: " + msg;
              pStatusEl.className = "policy-bad";
            }
            if (pSummaryEl) pSummaryEl.textContent = "Enter valid hex bytes (2 hex digits per byte)";
            if (pCopyBtn) pCopyBtn.disabled = true;
          }
        }

        function applyPPreset(preset, clickedBtn) {
          pFilename = preset.filename;
          pHexEl.value = preset.hex;
          pPresetsEl.querySelectorAll(".preset-btn").forEach(function (btn) {
            btn.setAttribute("aria-pressed", btn === clickedBtn ? "true" : "false");
          });
          if (pCopyFeedbackEl) pCopyFeedbackEl.textContent = "";
          runProbeUi();
        }

        PROBE_PRESETS.forEach(function (preset, idx) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "preset-btn";
          btn.textContent = preset.label;
          btn.setAttribute("aria-pressed", idx === 0 ? "true" : "false");
          btn.addEventListener("click", function () {
            applyPPreset(preset, btn);
          });
          pPresetsEl.appendChild(btn);
          if (idx === 0) applyPPreset(preset, btn);
        });

        pHexEl.addEventListener("input", function () {
          pFilename = "sample.bin";
          clearPPresetPressed();
          runProbeUi();
        });

        if (pCopyBtn) {
          pCopyBtn.addEventListener("click", function () {
            copyTextToClipboard(pLastOutput, pCopyFeedbackEl);
          });
        }
      }

      // ----- Tab 2: Query Pipeline Mode -----
      const qPresetsEl = document.getElementById("cv-q-presets");
      const qFromEl = document.getElementById("cv-q-from");
      const qExprEl = document.getElementById("cv-q-expr");
      const qRawEl = document.getElementById("cv-q-raw");
      const qWhereEl = document.getElementById("cv-q-where");
      const qSelectEl = document.getElementById("cv-q-select");
      const qSortByEl = document.getElementById("cv-q-sort-by");
      const qDescEl = document.getElementById("cv-q-desc");
      const qLimitEl = document.getElementById("cv-q-limit");
      const qCountEl = document.getElementById("cv-q-count");
      const qInputEl = document.getElementById("cv-q-input");
      const qOutputCodeEl = document.getElementById("cv-q-output-code");
      const qStatusEl = document.getElementById("cv-q-status");
      const qMetaEl = document.getElementById("cv-q-meta");
      const qCliCmdEl = document.getElementById("cv-q-cli-cmd");
      const qCopyBtn = document.getElementById("cv-q-copy-btn");
      const qCopyFeedbackEl = document.getElementById("cv-q-copy-feedback");

      if (qPresetsEl && qFromEl && qExprEl && qInputEl && qOutputCodeEl) {
        let qFilename = QUERY_PRESETS[0].filename;
        let qLastOutput = "";

        function clearQPresetPressed() {
          qPresetsEl.querySelectorAll(".preset-btn").forEach(function (btn) {
            btn.setAttribute("aria-pressed", "false");
          });
        }

        function runQueryUi() {
          const from = qFromEl.value;
          const expr = qExprEl.value;
          const sortByVal = qSortByEl ? qSortByEl.value.trim() : "";
          if (qDescEl) {
            qDescEl.disabled = !sortByVal;
          }
          const qOpts = {
            raw: Boolean(qRawEl && qRawEl.checked),
            where: qWhereEl ? qWhereEl.value : "",
            select: qSelectEl ? qSelectEl.value : "",
            sortBy: sortByVal,
            desc: Boolean(sortByVal && qDescEl && qDescEl.checked),
            limit: qLimitEl ? qLimitEl.value : "",
            count: Boolean(qCountEl && qCountEl.checked),
            indent: 2,
          };
          if (qCliCmdEl) {
            qCliCmdEl.textContent = buildQueryCliCommand(expr, from, qOpts, qFilename);
          }
          try {
            const res = queryData(qInputEl.value, from, expr, qOpts);
            qLastOutput = res.output;
            qOutputCodeEl.textContent = res.output;
            if (qStatusEl) {
              qStatusEl.textContent =
                "Matched (" + res.type + (res.type === "array" ? ", " + res.count + " items" : "") + ")";
              qStatusEl.className = "policy-ok";
            }
            if (qMetaEl) {
              qMetaEl.textContent =
                (FORMAT_LABELS[from] || from.toUpperCase()) +
                " -> " +
                (qOpts.raw ? "raw" : "JSON") +
                " (" +
                utf8ByteLength(res.output) +
                " B)";
            }
            if (qCopyBtn) qCopyBtn.disabled = false;
          } catch (err) {
            qLastOutput = "";
            const msg = err && err.message ? err.message : String(err);
            qOutputCodeEl.textContent = (err && err.notFound ? "Not found: " : "Error: ") + msg;
            if (qStatusEl) {
              qStatusEl.textContent = (err && err.notFound ? "Not found (exit 1): " : "Query error: ") + msg;
              qStatusEl.className = "policy-bad";
            }
            if (qMetaEl) {
              qMetaEl.textContent = "Check path, --where filter, or input syntax";
            }
            if (qCopyBtn) qCopyBtn.disabled = true;
          }
        }

        function applyQPreset(preset, clickedBtn) {
          qFilename = preset.filename;
          qFromEl.value = preset.from;
          qExprEl.value = preset.expr;
          if (qRawEl) qRawEl.checked = Boolean(preset.raw);
          if (qWhereEl) qWhereEl.value = preset.where || "";
          if (qSelectEl) qSelectEl.value = preset.select || "";
          if (qSortByEl) qSortByEl.value = preset.sortBy || "";
          if (qDescEl) qDescEl.checked = Boolean(preset.desc);
          if (qLimitEl) qLimitEl.value = preset.limit || "";
          if (qCountEl) qCountEl.checked = Boolean(preset.count);
          qInputEl.value = preset.input;
          qPresetsEl.querySelectorAll(".preset-btn").forEach(function (btn) {
            btn.setAttribute("aria-pressed", btn === clickedBtn ? "true" : "false");
          });
          if (qCopyFeedbackEl) qCopyFeedbackEl.textContent = "";
          runQueryUi();
        }

        QUERY_PRESETS.forEach(function (preset, idx) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "preset-btn";
          btn.textContent = preset.label;
          btn.setAttribute("aria-pressed", idx === 0 ? "true" : "false");
          btn.addEventListener("click", function () {
            applyQPreset(preset, btn);
          });
          qPresetsEl.appendChild(btn);
          if (idx === 0) applyQPreset(preset, btn);
        });

        qFromEl.addEventListener("change", function () {
          qFilename = "input." + qFromEl.value;
          clearQPresetPressed();
          runQueryUi();
        });
        [qExprEl, qWhereEl, qSelectEl, qSortByEl, qLimitEl, qInputEl]
          .filter(Boolean)
          .forEach(function (el) {
            el.addEventListener("input", function () {
              clearQPresetPressed();
              runQueryUi();
            });
          });
        [qRawEl, qDescEl, qCountEl]
          .filter(Boolean)
          .forEach(function (el) {
            el.addEventListener("change", function () {
              clearQPresetPressed();
              runQueryUi();
            });
          });
        if (qCopyBtn) {
          qCopyBtn.addEventListener("click", function () {
            copyTextToClipboard(qLastOutput, qCopyFeedbackEl);
          });
        }
      }

      // ----- Tab 3 Sub-tabs (Data Stats vs Semantic Diff) -----
      const t3SubtabsEl = document.getElementById("cv-t3-subtabs");
      const statsViewEl = document.getElementById("cv-stats-view");
      const diffViewEl = document.getElementById("cv-diff-view");

      if (t3SubtabsEl && statsViewEl && diffViewEl) {
        t3SubtabsEl.querySelectorAll("[data-cv-t3-sub]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            const sub = btn.getAttribute("data-cv-t3-sub");
            const showDiff = sub === "diff";
            statsViewEl.hidden = showDiff;
            diffViewEl.hidden = !showDiff;
            t3SubtabsEl.querySelectorAll("[data-cv-t3-sub]").forEach(function (other) {
              other.setAttribute("aria-pressed", other === btn ? "true" : "false");
            });
          });
        });
      }

      // ----- Tab 3A: Data Stats Mode (convto stats) -----
      const sPresetsEl = document.getElementById("cv-s-presets");
      const sFromEl = document.getElementById("cv-s-from");
      const sInputEl = document.getElementById("cv-s-input");
      const sFormatGroupEl = document.getElementById("cv-s-format-group");
      const sTableWrapEl = document.getElementById("cv-s-table-wrap");
      const sOutputEl = document.getElementById("cv-s-output");
      const sOutputCodeEl = document.getElementById("cv-s-output-code");
      const sStatusEl = document.getElementById("cv-s-status");
      const sTypesEl = document.getElementById("cv-s-types");
      const sCliCmdEl = document.getElementById("cv-s-cli-cmd");
      const sCopyBtn = document.getElementById("cv-s-copy-btn");
      const sCopyFeedbackEl = document.getElementById("cv-s-copy-feedback");

      if (sPresetsEl && sFromEl && sInputEl && sTableWrapEl && sOutputEl && sOutputCodeEl) {
        let sFilename = STATS_PRESETS[0].filename;
        let sViewFmt = "table";
        let sLastOutput = "";

        function clearSPresetPressed() {
          sPresetsEl.querySelectorAll(".preset-btn").forEach(function (btn) {
            btn.setAttribute("aria-pressed", "false");
          });
        }

        function runStatsUi() {
          const from = sFromEl.value;
          if (sCliCmdEl) {
            sCliCmdEl.textContent = buildStatsCliCommand(from, sFilename, sViewFmt);
          }
          try {
            const st = computeStats(sInputEl.value, from, { filename: sFilename });
            const textOut = formatStatsText(st);
            const jsonOut = formatStatsJson(st);
            sLastOutput = sViewFmt === "json" ? jsonOut : textOut;

            if (sViewFmt === "table") {
              renderStatsTableInto(sTableWrapEl, st);
              sTableWrapEl.hidden = false;
              sOutputEl.hidden = true;
            } else {
              sTableWrapEl.hidden = true;
              sOutputEl.hidden = false;
              sOutputCodeEl.textContent = sViewFmt === "json" ? jsonOut : textOut;
            }

            if (sStatusEl) {
              const parts = [st.rootKind];
              if (st.recordCount !== null) parts.push(st.recordCount + " records");
              if (st.keyCount !== null) {
                parts.push(st.keyCount + (st.rootKind === "array" ? " columns" : " keys"));
              }
              parts.push("max depth " + st.maxDepth);
              sStatusEl.textContent = parts.join(" | ");
              sStatusEl.className = "policy-ok";
            }
            if (sTypesEl) {
              sTypesEl.textContent = formatTypeDistribution(st.typeDistribution);
            }
            if (sCopyBtn) sCopyBtn.disabled = false;
          } catch (err) {
            sLastOutput = "";
            const msg = err && err.message ? err.message : String(err);
            sTableWrapEl.hidden = true;
            sOutputEl.hidden = false;
            sOutputCodeEl.textContent = "Error: " + msg;
            if (sStatusEl) {
              sStatusEl.textContent = "Parse error: " + msg;
              sStatusEl.className = "policy-bad";
            }
            if (sTypesEl) sTypesEl.textContent = "Fix input syntax or format";
            if (sCopyBtn) sCopyBtn.disabled = true;
          }
        }

        function applySPreset(preset, clickedBtn) {
          sFilename = preset.filename;
          sFromEl.value = preset.from;
          sInputEl.value = preset.input;
          sPresetsEl.querySelectorAll(".preset-btn").forEach(function (btn) {
            btn.setAttribute("aria-pressed", btn === clickedBtn ? "true" : "false");
          });
          if (sCopyFeedbackEl) sCopyFeedbackEl.textContent = "";
          runStatsUi();
        }

        STATS_PRESETS.forEach(function (preset, idx) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "preset-btn";
          btn.textContent = preset.label;
          btn.setAttribute("aria-pressed", idx === 0 ? "true" : "false");
          btn.addEventListener("click", function () {
            applySPreset(preset, btn);
          });
          sPresetsEl.appendChild(btn);
          if (idx === 0) applySPreset(preset, btn);
        });

        sFromEl.addEventListener("change", function () {
          sFilename = "input." + sFromEl.value;
          clearSPresetPressed();
          runStatsUi();
        });
        sInputEl.addEventListener("input", function () {
          clearSPresetPressed();
          runStatsUi();
        });

        if (sFormatGroupEl) {
          sFormatGroupEl.querySelectorAll("[data-cv-stats-format]").forEach(function (btn) {
            btn.addEventListener("click", function () {
              const fmt = btn.getAttribute("data-cv-stats-format");
              if (fmt !== "table" && fmt !== "text" && fmt !== "json") return;
              sViewFmt = fmt;
              sFormatGroupEl.querySelectorAll("[data-cv-stats-format]").forEach(function (other) {
                other.setAttribute("aria-pressed", other === btn ? "true" : "false");
              });
              runStatsUi();
            });
          });
        }

        if (sCopyBtn) {
          sCopyBtn.addEventListener("click", function () {
            copyTextToClipboard(sLastOutput, sCopyFeedbackEl);
          });
        }
      }

      // ----- Tab 3B: Semantic Diff Mode (convto diff) -----
      const dPresetsEl = document.getElementById("cv-d-presets");
      const dLeftFmtEl = document.getElementById("cv-d-left-fmt");
      const dRightFmtEl = document.getElementById("cv-d-right-fmt");
      const dLeftInputEl = document.getElementById("cv-d-left-input");
      const dRightInputEl = document.getElementById("cv-d-right-input");
      const dFormatGroupEl = document.getElementById("cv-d-format-group");
      const dOutputCodeEl = document.getElementById("cv-d-output-code");
      const dStatusEl = document.getElementById("cv-d-status");
      const dSummaryEl = document.getElementById("cv-d-summary");
      const dCliCmdEl = document.getElementById("cv-d-cli-cmd");
      const dCopyBtn = document.getElementById("cv-d-copy-btn");
      const dCopyFeedbackEl = document.getElementById("cv-d-copy-feedback");

      if (dPresetsEl && dLeftFmtEl && dRightFmtEl && dLeftInputEl && dRightInputEl && dOutputCodeEl) {
        let dLeftFile = DIFF_PRESETS[0].leftFile;
        let dRightFile = DIFF_PRESETS[0].rightFile;
        let dOutFormat = "text";
        let dLastOutput = "";

        function clearDPresetPressed() {
          dPresetsEl.querySelectorAll(".preset-btn").forEach(function (btn) {
            btn.setAttribute("aria-pressed", "false");
          });
        }

        function runDiffUi() {
          const lf = dLeftFmtEl.value;
          const rf = dRightFmtEl.value;
          if (dCliCmdEl) {
            dCliCmdEl.textContent = buildDiffCliCommand(lf, rf, dLeftFile, dRightFile, dOutFormat);
          }
          try {
            const res = diffData(dLeftInputEl.value, lf, dRightInputEl.value, rf, {
              leftFile: dLeftFile,
              rightFile: dRightFile,
              format: dOutFormat,
            });
            dLastOutput = res.output;
            dOutputCodeEl.textContent = res.output;
            const rep = res.report;
            if (dStatusEl) {
              if (rep.equal) {
                dStatusEl.textContent = "Semantically identical (exit 0)";
                dStatusEl.className = "policy-ok";
              } else {
                dStatusEl.textContent =
                  rep.totalChanges + " semantic " + (rep.totalChanges === 1 ? "change" : "changes") + " (exit 1)";
                dStatusEl.className = "policy-bad";
              }
            }
            if (dSummaryEl) {
              if (rep.equal) {
                dSummaryEl.textContent =
                  (FORMAT_LABELS[lf] || lf.toUpperCase()) +
                  " == " +
                  (FORMAT_LABELS[rf] || rf.toUpperCase()) +
                  " (key order and formatting ignored)";
              } else {
                const c = rep.counts;
                const parts = [];
                if (c.added) parts.push(c.added + " added");
                if (c.removed) parts.push(c.removed + " removed");
                if (c.changed) parts.push(c.changed + " changed");
                if (c.type_changed) parts.push(c.type_changed + " type_changed");
                dSummaryEl.textContent = parts.join(", ");
              }
            }
            if (dCopyBtn) dCopyBtn.disabled = false;
          } catch (err) {
            dLastOutput = "";
            const msg = err && err.message ? err.message : String(err);
            dOutputCodeEl.textContent = "Error: " + msg;
            if (dStatusEl) {
              dStatusEl.textContent = "Parse error: " + msg;
              dStatusEl.className = "policy-bad";
            }
            if (dSummaryEl) {
              dSummaryEl.textContent = "Fix syntax in Left or Right input";
            }
            if (dCopyBtn) dCopyBtn.disabled = true;
          }
        }

        function applyDPreset(preset, clickedBtn) {
          dLeftFile = preset.leftFile;
          dRightFile = preset.rightFile;
          dLeftFmtEl.value = preset.leftFmt;
          dRightFmtEl.value = preset.rightFmt;
          dLeftInputEl.value = preset.leftInput;
          dRightInputEl.value = preset.rightInput;
          dPresetsEl.querySelectorAll(".preset-btn").forEach(function (btn) {
            btn.setAttribute("aria-pressed", btn === clickedBtn ? "true" : "false");
          });
          if (dCopyFeedbackEl) dCopyFeedbackEl.textContent = "";
          runDiffUi();
        }

        DIFF_PRESETS.forEach(function (preset, idx) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "preset-btn";
          btn.textContent = preset.label;
          btn.setAttribute("aria-pressed", idx === 0 ? "true" : "false");
          btn.addEventListener("click", function () {
            applyDPreset(preset, btn);
          });
          dPresetsEl.appendChild(btn);
          if (idx === 0) applyDPreset(preset, btn);
        });

        dLeftFmtEl.addEventListener("change", function () {
          dLeftFile = "base." + dLeftFmtEl.value;
          clearDPresetPressed();
          runDiffUi();
        });
        dRightFmtEl.addEventListener("change", function () {
          dRightFile = "candidate." + dRightFmtEl.value;
          clearDPresetPressed();
          runDiffUi();
        });
        dLeftInputEl.addEventListener("input", function () {
          clearDPresetPressed();
          runDiffUi();
        });
        dRightInputEl.addEventListener("input", function () {
          clearDPresetPressed();
          runDiffUi();
        });

        if (dFormatGroupEl) {
          dFormatGroupEl.querySelectorAll("[data-cv-diff-format]").forEach(function (btn) {
            btn.addEventListener("click", function () {
              const fmt = btn.getAttribute("data-cv-diff-format");
              if (fmt !== "text" && fmt !== "json") return;
              dOutFormat = fmt;
              dFormatGroupEl.querySelectorAll("[data-cv-diff-format]").forEach(function (other) {
                other.setAttribute("aria-pressed", other === btn ? "true" : "false");
              });
              runDiffUi();
            });
          });
        }

        if (dCopyBtn) {
          dCopyBtn.addEventListener("click", function () {
            copyTextToClipboard(dLastOutput, dCopyFeedbackEl);
          });
        }
      }
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      FORMATS: FORMATS,
      FORMAT_LABELS: FORMAT_LABELS,
      PRESETS: PRESETS,
      PROBE_PRESETS: PROBE_PRESETS,
      QUERY_PRESETS: QUERY_PRESETS,
      STATS_PRESETS: STATS_PRESETS,
      DIFF_PRESETS: DIFF_PRESETS,
      parseJson: parseJson,
      parseJsonl: parseJsonl,
      parseYaml: parseYaml,
      parseToml: parseToml,
      parseIni: parseIni,
      parseEnv: parseEnv,
      emitEnv: emitEnv,
      parseXml: parseXml,
      emitXml: emitXml,
      parseDelimited: parseDelimited,
      parseData: parseData,
      emitData: emitData,
      convertData: convertData,
      parseHexBytes: parseHexBytes,
      probeHeaderBytes: probeHeaderBytes,
      probeMagicHex: probeMagicHex,
      buildProbeCliCommand: buildProbeCliCommand,
      parseQueryPath: parseQueryPath,
      evalQuery: evalQuery,
      formatQueryValue: formatQueryValue,
      parseWhereClause: parseWhereClause,
      parseWhereClauses: parseWhereClauses,
      parseSelectFields: parseSelectFields,
      applyQueryOptions: applyQueryOptions,
      queryData: queryData,
      runQuery: runQuery,
      buildQueryCliCommand: buildQueryCliCommand,
      kahanSum: kahanSum,
      inferCsvCellType: inferCsvCellType,
      computeStats: computeStats,
      formatStatsText: formatStatsText,
      formatStatsJson: formatStatsJson,
      buildStatsCliCommand: buildStatsCliCommand,
      diffValues: diffValues,
      formatDiffText: formatDiffText,
      formatDiffJson: formatDiffJson,
      diffData: diffData,
      runDiff: runDiff,
      buildDiffCliCommand: buildDiffCliCommand,
      computeDelta: computeDelta,
      buildCliCommand: buildCliCommand,
      utf8ByteLength: utf8ByteLength,
      countLines: countLines,
    };
  }
})();

/**
 * Client-side convto structured data converter playground.
 * Mirrors convto's pure-Rust src/data.rs engine across JSON, JSONL/NDJSON,
 * YAML, TOML, CSV, and TSV with --compact, --sort-keys, and --indent support.
 * Zero external dependencies; strict CSP-safe DOM updates (no innerHTML).
 */
(function () {
  "use strict";

  const FORMATS = ["json", "jsonl", "yaml", "toml", "csv", "tsv"];
  const FORMAT_LABELS = {
    json: "JSON",
    jsonl: "JSONL / NDJSON",
    yaml: "YAML",
    toml: "TOML",
    csv: "CSV",
    tsv: "TSV",
  };
  const MAX_DEPTH = 128;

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
        'version = "0.4.0"',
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
        "      image: ghcr.io/alexander-src/isa-audit:0.6.0",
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
        '  "version": "0.12.0",',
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
      const style = header[0]; // '|' or '>'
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

        if (afterDash === "|" || afterDash === "|-" || afterDash === "|+" || afterDash === ">" || afterDash === ">-" || afterDash === ">+") {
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

      // Bare scalar token: boolean, number, or RFC 3339 date/time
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
  // Emitters (JSON, JSONL, YAML, TOML, CSV, TSV)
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
      !( /^[0-9+\-.]/.test(k) && Number.isFinite(Number(k)) )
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
      (/^[+-]?(?:0x[0-9a-fA-F_]+|0o[0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)$/.test(s))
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
    // Pass 1: scalars and inline arrays
    for (let i = 0; i < entries.length; i++) {
      const k = entries[i][0];
      const v = entries[i][1];
      if (v.k === "obj" || isArrayOfTables(v) || v.k === "null") continue;
      outObj.text += writeTomlKey(k) + eq + writeTomlInline(v, compact) + "\n";
    }
    // Pass 2: nested tables and [[array_of_tables]]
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
  // Public Conversion, CLI Preview, and Size Delta Helpers
  // =========================================================================

  function parseData(input, from) {
    const fmt = String(from || "").toLowerCase();
    if (fmt === "json") return parseJson(input);
    if (fmt === "jsonl") return parseJsonl(input);
    if (fmt === "yaml") return parseYaml(input);
    if (fmt === "toml") return parseToml(input);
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
    } else if (t === "json" || t === "yaml") {
      parts.push("--indent", String(opts.indent));
    }
    return parts.join(" ");
  }

  // =========================================================================
  // Browser DOM wiring (CSP-clean, accessible)
  // =========================================================================

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", function () {
      const root = document.getElementById("convto-sim");
      if (!root) return;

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

      if (!presetsEl || !fromEl || !toEl || !inputEl || !outputCodeEl) return;

      let activeFilename = PRESETS[0].filename;
      let lastValidOutput = "";

      function syncOptionStates() {
        const isCompact = Boolean(compactEl && compactEl.checked);
        const toFmt = toEl.value;
        if (indentEl) {
          indentEl.disabled = isCompact || (toFmt !== "json" && toFmt !== "yaml");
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
            if (el === fromEl) {
              activeFilename = "input." + fromEl.value;
            }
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
          if (lastValidOutput) {
            inputEl.value = lastValidOutput;
          }
          clearPresetPressed();
          runConvert();
        });
      }

      if (copyBtn) {
        copyBtn.addEventListener("click", function () {
          if (!lastValidOutput) return;
          if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard
              .writeText(lastValidOutput)
              .then(function () {
                if (copyFeedbackEl) copyFeedbackEl.textContent = "Output copied to clipboard.";
              })
              .catch(function () {
                if (copyFeedbackEl) copyFeedbackEl.textContent = "Clipboard access unavailable; copy from the output pane.";
              });
          } else if (copyFeedbackEl) {
            copyFeedbackEl.textContent = "Clipboard API unavailable; select and copy from the output pane.";
          }
        });
      }
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      FORMATS: FORMATS,
      FORMAT_LABELS: FORMAT_LABELS,
      PRESETS: PRESETS,
      parseJson: parseJson,
      parseJsonl: parseJsonl,
      parseYaml: parseYaml,
      parseToml: parseToml,
      parseDelimited: parseDelimited,
      parseData: parseData,
      emitData: emitData,
      convertData: convertData,
      computeDelta: computeDelta,
      buildCliCommand: buildCliCommand,
      utf8ByteLength: utf8ByteLength,
      countLines: countLines,
    };
  }
})();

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
  FORMATS,
  PRESETS,
  parseJson,
  parseJsonl,
  parseYaml,
  parseToml,
  parseDelimited,
  parseData,
  emitData,
  convertData,
  computeDelta,
  buildCliCommand,
  utf8ByteLength,
  countLines,
} = require("../assets/convto-demo.js");

function presetById(id) {
  const found = PRESETS.find((p) => p.id === id);
  assert.ok(found, `missing preset ${id}`);
  return found;
}

test("all 5 built-in presets convert cleanly and match expected structures", () => {
  assert.equal(PRESETS.length, 5);
  assert.deepEqual(FORMATS, ["json", "jsonl", "yaml", "toml", "csv", "tsv"]);

  for (const preset of PRESETS) {
    const res = convertData(preset.input, preset.from, preset.to, {
      compact: preset.compact,
      sortKeys: preset.sortKeys,
      indent: preset.indent,
    });
    assert.equal(res.ok, true);
    assert.ok(res.output.length > 0, `empty output for preset ${preset.id}`);
    // Re-parsing emitted output in target format must succeed
    const reparsed = parseData(res.output, preset.to);
    assert.ok(reparsed && reparsed.k, `failed to reparse output of ${preset.id}`);
  }

  const cargoYaml = convertData(presetById("cargo-toml").input, "toml", "yaml", { indent: 2 });
  assert.match(cargoYaml.output, /name: convto/);
  assert.match(cargoYaml.output, /rust-version: "1\.80"/);
  assert.match(cargoYaml.output, /lto: true/);

  const benchCsv = convertData(presetById("bench-jsonl").input, "jsonl", "csv", {});
  assert.match(benchCsv.output, /^tool,workload,speedup,p_value,rss_delta_pct,sha256_match\n/);
  assert.match(benchCsv.output, /convto,json->toml,62\.14,0\.0001,0,true/);
});

test("full cross-format round-trips across JSON, JSONL, YAML, TOML, CSV, and TSV", () => {
  // Structured object round-trip: JSON -> YAML -> TOML -> JSON
  const nestedJson = presetById("nested-json").input;
  const asYaml = convertData(nestedJson, "json", "yaml", { indent: 2 }).output;
  const asToml = convertData(asYaml, "yaml", "toml", {}).output;
  const backToJson = convertData(asToml, "toml", "json", { sortKeys: true, indent: 2 }).output;
  const directSorted = convertData(nestedJson, "json", "json", { sortKeys: true, indent: 2 }).output;
  assert.equal(backToJson, directSorted);

  // Tabular round-trip: CSV -> TSV -> JSONL -> TOML ([[items]]) -> CSV
  const metricsCsv = presetById("metrics-csv").input;
  const asTsv = convertData(metricsCsv, "csv", "tsv", {}).output;
  const asJsonl = convertData(asTsv, "tsv", "jsonl", {}).output;
  const asTomlItems = convertData(asJsonl, "jsonl", "toml", {}).output;
  assert.match(asTomlItems, /\[\[items\]\]/);
  const backToCsv = convertData(asTomlItems, "toml", "csv", {}).output;
  assert.equal(backToCsv, metricsCsv + "\n");

  // JSONL -> JSON -> JSONL exact parity
  const benchJsonl = presetById("bench-jsonl").input;
  const asJsonArr = convertData(benchJsonl, "jsonl", "json", { indent: 2 }).output;
  const backToJsonl = convertData(asJsonArr, "json", "jsonl", {}).output;
  assert.equal(backToJsonl, benchJsonl + "\n");
});

test("--compact, --sort-keys, and --indent formatting options mirror convto R4", () => {
  const sample = '{"z": 1, "a": {"d": true, "b": [1, 2]}}';

  // --indent 4
  const ind4 = convertData(sample, "json", "json", { indent: 4 }).output;
  assert.equal(
    ind4,
    '{\n    "z": 1,\n    "a": {\n        "d": true,\n        "b": [\n            1,\n            2\n        ]\n    }\n}\n'
  );

  // --sort-keys + --compact on JSON
  const compactSorted = convertData(sample, "json", "json", { compact: true, sortKeys: true }).output;
  assert.equal(compactSorted, '{"a":{"b":[1,2],"d":true},"z":1}\n');

  // --compact on YAML emits compact flow JSON
  const compactYaml = convertData(sample, "json", "yaml", { compact: true, sortKeys: true }).output;
  assert.equal(compactYaml, '{"a":{"b":[1,2],"d":true},"z":1}\n');

  // --indent 4 on YAML
  const yaml4 = convertData(sample, "json", "yaml", { indent: 4, sortKeys: true }).output;
  assert.equal(yaml4, "a:\n    b:\n        - 1\n        - 2\n    d: true\nz: 1\n");

  // --compact on TOML removes spaces around '=' and ',' and blank lines between tables
  const tomlCompact = convertData(sample, "json", "toml", { compact: true, sortKeys: true }).output;
  assert.equal(tomlCompact, "z=1\n[a]\nb=[1,2]\nd=true\n");

  // --sort-keys sorts CSV and TSV derived headers lexicographically
  const csvSorted = convertData('[{"z":"1","a":"2","m":"3"}]', "json", "csv", { sortKeys: true }).output;
  assert.equal(csvSorted, "a,m,z\n2,3,1\n");
  const tsvSorted = convertData('[{"z":"1","a":"2","m":"3"}]', "json", "tsv", { sortKeys: true }).output;
  assert.equal(tsvSorted, "a\tm\tz\n2\t3\t1\n");

  // Invalid --indent fails cleanly
  assert.throws(() => convertData(sample, "json", "json", { indent: 0 }), /invalid --indent/);
  assert.throws(() => convertData(sample, "json", "json", { indent: 9 }), /invalid --indent/);
});

test("escaping, numeric key order, prototype safety, and format edge cases", () => {
  // Exact insertion order for integer-like keys and prototype keys
  const trickyJson = '\uFEFF{"2": "second", "1": "first", "__proto__": "safe", "constructor": "ok", "esc": "a\\nb\\t\\"c\\"\\\\d\\u00e9\\uD83D\\uDE80"}';
  const ast = parseJson(trickyJson);
  assert.deepEqual(
    ast.v.map((p) => p[0]),
    ["2", "1", "__proto__", "constructor", "esc"]
  );
  assert.equal(ast.v[4][1].v, 'a\nb\t"c"\\d\u00e9\u{1F680}');

  // YAML reserved scalars and special strings get quoted cleanly and survive round-trip
  const specialJson = JSON.stringify({
    boolStr: "true",
    nullStr: "null",
    numStr: "42",
    colonStr: "host: port",
    empty: "",
    spaced: " pad ",
  });
  const yml = convertData(specialJson, "json", "yaml", { indent: 2 }).output;
  assert.match(yml, /boolStr: "true"/);
  assert.match(yml, /nullStr: "null"/);
  assert.match(yml, /numStr: "42"/);
  assert.match(yml, /colonStr: "host: port"/);
  assert.match(yml, /empty: ""/);
  const backJson = convertData(yml, "yaml", "json", { compact: true }).output;
  assert.equal(backJson, specialJson + "\n");

  // YAML block scalars (|, |-, >), flow collections, comments, and document markers
  const yamlAdvanced = [
    "---",
    "# leading comment",
    "flow_arr: [1, 2.5, 'it''s', {nested: true}]",
    "literal: |-",
    "  line one",
    "  line two",
    "folded: >-",
    "  alpha",
    "  beta",
    "...",
  ].join("\n");
  const parsedYml = parseYaml(yamlAdvanced);
  const ymlJson = JSON.parse(emitData(parsedYml, "json", { compact: true }));
  assert.deepEqual(ymlJson, {
    flow_arr: [1, 2.5, "it's", { nested: true }],
    literal: "line one\nline two",
    folded: "alpha beta",
  });

  // TOML multiline strings, dotted keys, inline tables, hex/octal/binary ints, RFC 3339 date
  const tomlAdvanced = [
    'title = """',
    'multi',
    'line"""',
    "raw = '''C:\\Users\\dev'''",
    "meta.port = 0x1F90",
    "meta.mask = 0o755",
    "meta.bits = 0b1010_0101",
    "meta.count = 1_000_000",
    "meta.created = 2026-11-30T03:20:00Z",
    'inline = { x = 1, y = "ok" }',
    "nums = [",
    "  1, # one",
    "  2,",
    "]",
  ].join("\n");
  const parsedToml = JSON.parse(convertData(tomlAdvanced, "toml", "json", { compact: true }).output);
  assert.deepEqual(parsedToml, {
    title: "multi\nline",
    raw: "C:\\Users\\dev",
    meta: {
      port: 8080,
      mask: 493,
      bits: 165,
      count: 1000000,
      created: "2026-11-30T03:20:00Z",
    },
    inline: { x: 1, y: "ok" },
    nums: [1, 2],
  });

  // RFC 4180 CSV with embedded commas, newlines, doubled quotes, trailing empty cell
  const trickyCsv = 'name,note,extra\n"a,b","line1\n""quoted""",\n';
  const csvRows = JSON.parse(convertData(trickyCsv, "csv", "json", { compact: true }).output);
  assert.deepEqual(csvRows, [{ name: "a,b", note: 'line1\n"quoted"', extra: "" }]);
  // Round-trip back to CSV preserves exact quoting
  const reCsv = convertData(JSON.stringify(csvRows), "json", "csv", {}).output;
  assert.equal(reCsv, trickyCsv);

  // Single-column empty cell quotes as ""
  const singleColCsv = convertData('[{"col":""},{"col":"x"}]', "json", "csv", {}).output;
  assert.equal(singleColCsv, 'col\n""\nx\n');
});

test("error handling reports clear messages for malformed inputs and incompatible targets", () => {
  assert.throws(() => parseJson('{\n  "a": [1, 2\n}'), /JSON error at line 3/);
  assert.throws(() => parseJson('{"a": 1} trailing'), /unexpected trailing token/);
  assert.throws(() => parseJson("01"), /unexpected trailing token/);
  assert.throws(() => parseJsonl('{"ok":1}\n{bad}\n'), /JSONL line 2/);
  assert.throws(() => parseYaml("a:\n\tb: 1"), /YAML line 2: tab indentation/);
  assert.throws(() => parseYaml("a: [1, 2"), /unterminated YAML flow/);
  assert.throws(() => parseToml("a = 1\na = 2\n"), /TOML line 2: duplicate key/);
  assert.throws(() => parseToml("[broken"), /TOML line 1: expected ']'/);
  assert.throws(() => parseToml("missing_eq 123"), /TOML line 1: expected '='/);
  assert.throws(() => parseDelimited('a,b\n"unterminated', ","), /unterminated quoted field/);
  assert.throws(() => parseDelimited('a,b\n"ok"x,2', ","), /unexpected character 'x'/);
  assert.throws(() => convertData('"scalar"', "json", "toml", {}), /TOML requires an object\/table root/);
  assert.throws(() => convertData("[1, null]", "json", "toml", {}), /TOML does not support null values inside arrays/);
  assert.throws(() => convertData("[1, 2, 3]", "json", "csv", {}), /CSV\/TSV output requires an array of objects/);
  assert.throws(() => convertData('{"a":1}', "xml", "json", {}), /Unsupported input format/);
  assert.throws(() => convertData('{"a":1}', "json", "xml", {}), /Unsupported output format/);
});

test("buildCliCommand and computeDelta compute exact flags, UTF-8 bytes, and line counts", () => {
  assert.equal(
    buildCliCommand("json", "yaml", { sortKeys: true, indent: 2 }, "input.json"),
    "convto to yaml input.json --sort-keys --indent 2"
  );
  assert.equal(
    buildCliCommand("yaml", "json", { compact: true, sortKeys: false, indent: 4 }, "service.yaml"),
    "convto to json service.yaml --compact"
  );
  assert.equal(
    buildCliCommand("jsonl", "csv", { compact: false, sortKeys: true, indent: 2 }, "bench.jsonl"),
    "convto to csv bench.jsonl --sort-keys"
  );

  // Multibyte UTF-8 byte length: "é" is 2 bytes, rocket emoji is 4 bytes
  assert.equal(utf8ByteLength("a\u00e9\u{1F680}"), 7);
  assert.equal(countLines("a\nb\n"), 2);
  assert.equal(countLines(""), 0);

  const delta = computeDelta('{\n  "a": 1\n}\n', '{"a":1}\n');
  assert.equal(delta.inBytes, 13);
  assert.equal(delta.outBytes, 8);
  assert.equal(delta.byteDiff, -5);
  assert.equal(delta.inLines, 3);
  assert.equal(delta.outLines, 1);
  assert.match(delta.summary, /13 B -> 8 B \(-38\.5%, -5 B\) \| 3 -> 1 lines/);
});

test("browser DOM integration wires all index.html IDs, presets, swap, options, errors, and copy", async () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const expectedIds = [
    "convto-sim",
    "cv-presets",
    "cv-from",
    "cv-to",
    "cv-swap",
    "cv-compact",
    "cv-sort-keys",
    "cv-indent",
    "cv-input",
    "cv-output",
    "cv-output-code",
    "cv-status",
    "cv-delta",
    "cv-cli-cmd",
    "cv-copy-btn",
    "cv-copy-feedback",
  ];
  for (const id of expectedIds) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing id="${id}"`);
  }

  function makeEl(tag, id) {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      id: id || "",
      className: "",
      value: "",
      checked: false,
      disabled: false,
      children: [],
      _text: "",
      get textContent() {
        return this._text;
      },
      set textContent(v) {
        this._text = String(v);
        this.children = [];
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.get(k);
      },
      addEventListener(evt, fn) {
        if (!listeners.has(evt)) listeners.set(evt, []);
        listeners.get(evt).push(fn);
      },
      dispatch(evt) {
        for (const fn of listeners.get(evt) || []) fn({ target: el });
      },
      querySelectorAll(sel) {
        if (sel === ".preset-btn") {
          return this.children.filter((c) => c.className.includes("preset-btn"));
        }
        return [];
      },
    };
    return el;
  }

  const elements = new Map();
  for (const id of expectedIds) {
    const tag = id === "cv-input" ? "textarea" : id === "cv-from" || id === "cv-to" || id === "cv-indent" ? "select" : "div";
    elements.set(id, makeEl(tag, id));
  }
  elements.get("cv-indent").value = "2";

  let domReadyCb = null;
  let copiedText = "";
  const sandbox = {
    document: {
      getElementById: (id) => elements.get(id) || null,
      createElement: (tag) => makeEl(tag, ""),
      addEventListener: (evt, cb) => {
        if (evt === "DOMContentLoaded") domReadyCb = cb;
      },
    },
    navigator: {
      clipboard: {
        writeText: (txt) => {
          copiedText = txt;
          return Promise.resolve();
        },
      },
    },
    TextEncoder,
    Number,
    String,
    Boolean,
    Array,
    Set,
    Map,
    Error,
    Math,
    Object,
  };

  const scriptSrc = fs.readFileSync(path.join(__dirname, "..", "assets", "convto-demo.js"), "utf8");
  vm.runInNewContext(scriptSrc, sandbox);
  assert.ok(domReadyCb, "DOMContentLoaded listener not registered");
  domReadyCb();

  // Initial load selects Cargo.toml -> YAML preset
  const presetBtns = elements.get("cv-presets").children;
  assert.equal(presetBtns.length, 5);
  assert.equal(presetBtns[0].getAttribute("aria-pressed"), "true");
  assert.equal(elements.get("cv-from").value, "toml");
  assert.equal(elements.get("cv-to").value, "yaml");
  assert.equal(elements.get("cv-status").className, "policy-ok");
  assert.equal(elements.get("cv-cli-cmd").textContent, "convto to yaml Cargo.toml --indent 2");
  assert.match(elements.get("cv-output-code").textContent, /name: convto/);

  // Toggling --compact disables --indent and switches CLI preview
  elements.get("cv-compact").checked = true;
  elements.get("cv-compact").dispatch("change");
  assert.equal(elements.get("cv-indent").disabled, true);
  assert.equal(elements.get("cv-cli-cmd").textContent, "convto to yaml Cargo.toml --compact");
  assert.ok(elements.get("cv-output-code").textContent.startsWith("{"));

  // Unchecking --compact re-enables --indent and swapping formats propagates output into input
  elements.get("cv-compact").checked = false;
  elements.get("cv-compact").dispatch("change");
  assert.equal(elements.get("cv-indent").disabled, false);

  elements.get("cv-swap").dispatch("click");
  assert.equal(elements.get("cv-from").value, "yaml");
  assert.equal(elements.get("cv-to").value, "toml");
  assert.equal(elements.get("cv-status").className, "policy-ok");
  assert.match(elements.get("cv-output-code").textContent, /\[package\]/);

  // Copy button copies valid output and updates feedback
  elements.get("cv-copy-btn").dispatch("click");
  await Promise.resolve();
  assert.equal(copiedText, elements.get("cv-output-code").textContent);
  assert.match(elements.get("cv-copy-feedback").textContent, /copied/i);

  // Invalid input sets error state and disables Copy button
  elements.get("cv-from").value = "json";
  elements.get("cv-input").value = "{broken";
  elements.get("cv-input").dispatch("input");
  assert.equal(elements.get("cv-status").className, "policy-bad");
  assert.match(elements.get("cv-status").textContent, /JSON error/);
  assert.equal(elements.get("cv-copy-btn").disabled, true);
});

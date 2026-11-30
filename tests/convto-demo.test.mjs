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
  QUERY_PRESETS,
  DIFF_PRESETS,
  parseJson,
  parseJsonl,
  parseYaml,
  parseToml,
  parseIni,
  parseDelimited,
  parseData,
  emitData,
  convertData,
  parseQueryPath,
  evalQuery,
  formatQueryValue,
  runQuery,
  buildQueryCliCommand,
  diffValues,
  formatDiffText,
  formatDiffJson,
  runDiff,
  buildDiffCliCommand,
  computeDelta,
  buildCliCommand,
  utf8ByteLength,
  countLines,
} = require("../assets/convto-demo.js");

function presetById(list, id) {
  const found = list.find((p) => p.id === id);
  assert.ok(found, `missing preset ${id}`);
  return found;
}

test("all 7 formats and 6 built-in Convert presets convert cleanly", () => {
  assert.deepEqual(FORMATS, ["json", "jsonl", "yaml", "toml", "ini", "csv", "tsv"]);
  assert.equal(PRESETS.length, 6);

  for (const preset of PRESETS) {
    const res = convertData(preset.input, preset.from, preset.to, {
      compact: preset.compact,
      sortKeys: preset.sortKeys,
      indent: preset.indent,
    });
    assert.equal(res.ok, true);
    assert.ok(res.output.length > 0, `empty output for preset ${preset.id}`);
    const reparsed = parseData(res.output, preset.to);
    assert.ok(reparsed && reparsed.k, `failed to reparse output of ${preset.id}`);
  }

  const cargoYaml = convertData(presetById(PRESETS, "cargo-toml").input, "toml", "yaml", { indent: 2 });
  assert.match(cargoYaml.output, /name: convto/);
  assert.match(cargoYaml.output, /rust-version: "1\.80"/);
  assert.match(cargoYaml.output, /lto: true/);

  const benchCsv = convertData(presetById(PRESETS, "bench-jsonl").input, "jsonl", "csv", {});
  assert.match(benchCsv.output, /^tool,workload,speedup,p_value,rss_delta_pct,sha256_match\n/);
  assert.match(benchCsv.output, /convto,json->toml,62\.14,0\.0001,0,true/);

  const iniJson = JSON.parse(convertData(presetById(PRESETS, "server-ini").input, "ini", "json", {}).output);
  assert.equal(iniJson.environment, "production");
  assert.equal(iniJson.debug, false);
  assert.equal(iniJson.server.port, 8080);
  assert.equal(iniJson.server.timeout_sec, 30.5);
  assert.equal(iniJson.server.tls.enabled, true);
  assert.equal(iniJson.server.tls.cert_path, "/etc/ssl/certs/app.pem");
});

test("INI parsing, serialization, quoting, nested sections, and error handling", () => {
  const rawIni = [
    "\uFEFF; top comment",
    "# hash comment",
    'root_key = "hello ; not comment" ; trailing comment',
    "single_q = 'it''s ok' # trailing hash",
    "zip_code = 00742",
    "port = 8080",
    "ratio = 1.25",
    "enabled = TRUE",
    "disabled = False",
    "empty_val = null",
    "",
    "[db.primary]",
    "host = 10.0.0.1",
    'quoted = "42"',
    '"weird=key" = ok',
  ].join("\n");

  const ast = parseIni(rawIni);
  const asJson = JSON.parse(emitData(ast, "json", { compact: true }));
  assert.deepEqual(asJson, {
    root_key: "hello ; not comment",
    single_q: "it's ok",
    zip_code: "00742",
    port: 8080,
    ratio: 1.25,
    enabled: true,
    disabled: false,
    empty_val: null,
    db: {
      primary: {
        host: "10.0.0.1",
        quoted: "42",
        "weird=key": "ok",
      },
    },
  });

  // Round-trip back to INI with --sort-keys and --compact
  const emitted = convertData(JSON.stringify(asJson), "json", "ini", { sortKeys: true, compact: false }).output;
  assert.match(emitted, /\[db\.primary\]/);
  assert.match(emitted, /"weird=key" = ok/);
  assert.match(emitted, /quoted = "42"/);
  assert.match(emitted, /root_key = "hello ; not comment"/);
  const reparsedJson = JSON.parse(convertData(emitted, "ini", "json", { sortKeys: true }).output);
  assert.deepEqual(reparsedJson, asJson);

  // Compact INI removes spaces around '=' and blank lines between sections
  const compactIni = convertData('{"a":1,"s":{"b":true}}', "json", "ini", { compact: true }).output;
  assert.equal(compactIni, "a=1\n[s]\nb=true\n");

  // Arrays serialize as quoted JSON strings in INI
  const withArr = convertData('{"ports":[80,443]}', "json", "ini", {}).output;
  assert.equal(withArr, "ports = [80,443]\n");

  // Error cases
  assert.throws(() => parseIni("[unclosed\na = 1"), /INI line 1: unterminated '\[section\]'/);
  assert.throws(() => parseIni("[sec] trailing\n"), /INI line 1: unexpected trailing text/);
  assert.throws(() => parseIni("no_equals_here\n"), /INI line 1: expected 'key = value'/);
  assert.throws(() => parseIni("= value\n"), /INI line 1: empty key/);
  assert.throws(() => parseIni("a = 1\n[a]\nb = 2\n"), /INI line 2: section 'a' conflicts/);
  assert.throws(() => convertData("[1, 2]", "json", "ini", {}), /INI output requires an object\/table root/);
});

test("full cross-format round-trips across JSON, JSONL, YAML, TOML, INI, CSV, and TSV", () => {
  // Structured object round-trip: JSON -> YAML -> TOML -> JSON
  const nestedJson = presetById(PRESETS, "nested-json").input;
  const asYaml = convertData(nestedJson, "json", "yaml", { indent: 2 }).output;
  const asToml = convertData(asYaml, "yaml", "toml", {}).output;
  const backToJson = convertData(asToml, "toml", "json", { sortKeys: true, indent: 2 }).output;
  const directSorted = convertData(nestedJson, "json", "json", { sortKeys: true, indent: 2 }).output;
  assert.equal(backToJson, directSorted);

  // INI -> TOML -> YAML -> INI round-trip
  const serverIni = presetById(PRESETS, "server-ini").input;
  const iniToToml = convertData(serverIni, "ini", "toml", {}).output;
  const tomlToYaml = convertData(iniToToml, "toml", "yaml", { indent: 2 }).output;
  const yamlToIni = convertData(tomlToYaml, "yaml", "ini", {}).output;
  const diffRes = runDiff(serverIni, "ini", yamlToIni, "ini", {});
  assert.equal(diffRes.report.equal, true);

  // Tabular round-trip: CSV -> TSV -> JSONL -> TOML ([[items]]) -> CSV
  const metricsCsv = presetById(PRESETS, "metrics-csv").input;
  const asTsv = convertData(metricsCsv, "csv", "tsv", {}).output;
  const asJsonl = convertData(asTsv, "tsv", "jsonl", {}).output;
  const asTomlItems = convertData(asJsonl, "jsonl", "toml", {}).output;
  assert.match(asTomlItems, /\[\[items\]\]/);
  const backToCsv = convertData(asTomlItems, "toml", "csv", {}).output;
  assert.equal(backToCsv, metricsCsv + "\n");

  // JSONL -> JSON -> JSONL exact parity
  const benchJsonl = presetById(PRESETS, "bench-jsonl").input;
  const asJsonArr = convertData(benchJsonl, "jsonl", "json", { indent: 2 }).output;
  const backToJsonl = convertData(asJsonArr, "json", "jsonl", {}).output;
  assert.equal(backToJsonl, benchJsonl + "\n");
});

test("--compact, --sort-keys, and --indent formatting options mirror convto", () => {
  const sample = '{"z": 1, "a": {"d": true, "b": [1, 2]}}';

  const ind4 = convertData(sample, "json", "json", { indent: 4 }).output;
  assert.equal(
    ind4,
    '{\n    "z": 1,\n    "a": {\n        "d": true,\n        "b": [\n            1,\n            2\n        ]\n    }\n}\n'
  );

  const compactSorted = convertData(sample, "json", "json", { compact: true, sortKeys: true }).output;
  assert.equal(compactSorted, '{"a":{"b":[1,2],"d":true},"z":1}\n');

  const compactYaml = convertData(sample, "json", "yaml", { compact: true, sortKeys: true }).output;
  assert.equal(compactYaml, '{"a":{"b":[1,2],"d":true},"z":1}\n');

  const yaml4 = convertData(sample, "json", "yaml", { indent: 4, sortKeys: true }).output;
  assert.equal(yaml4, "a:\n    b:\n        - 1\n        - 2\n    d: true\nz: 1\n");

  const tomlCompact = convertData(sample, "json", "toml", { compact: true, sortKeys: true }).output;
  assert.equal(tomlCompact, "z=1\n[a]\nb=[1,2]\nd=true\n");

  const csvSorted = convertData('[{"z":"1","a":"2","m":"3"}]', "json", "csv", { sortKeys: true }).output;
  assert.equal(csvSorted, "a,m,z\n2,3,1\n");
  const tsvSorted = convertData('[{"z":"1","a":"2","m":"3"}]', "json", "tsv", { sortKeys: true }).output;
  assert.equal(tsvSorted, "a\tm\tz\n2\t3\t1\n");

  assert.throws(() => convertData(sample, "json", "json", { indent: 0 }), /invalid --indent/);
  assert.throws(() => convertData(sample, "json", "json", { indent: 9 }), /invalid --indent/);
});

test("query path evaluation supports dotted, bracket, negative indices, wildcards, --raw, and errors", () => {
  assert.equal(QUERY_PRESETS.length, 4);
  for (const qp of QUERY_PRESETS) {
    const res = runQuery(qp.input, qp.from, qp.expr, { raw: qp.raw });
    assert.equal(res.ok, true);
    assert.ok(res.output.length > 0, `empty query output for ${qp.id}`);
  }

  // Wildcard over TOML object values: services.*.port -> [8080, 8081, 9090]
  const wcPreset = presetById(QUERY_PRESETS, "wildcard-ports");
  const portsJson = runQuery(wcPreset.input, "toml", "services.*.port", { raw: false });
  assert.deepEqual(JSON.parse(portsJson.output), [8080, 8081, 9090]);
  assert.equal(portsJson.count, 3);

  // --raw over array of scalars emits one bare value per line
  const portsRaw = runQuery(wcPreset.input, "toml", "services.*.port", { raw: true });
  assert.equal(portsRaw.output, "8080\n8081\n9090\n");

  // Positive and negative array indexing
  assert.equal(runQuery(wcPreset.input, "toml", "server.ports[0]", { raw: true }).output, "8080\n");
  assert.equal(runQuery(wcPreset.input, "toml", "$.server.ports[-1]", { raw: true }).output, "9090\n");
  assert.equal(runQuery(wcPreset.input, "toml", ".server.ports[-2]", { raw: true }).output, "8443\n");

  // Quoted bracket keys with dots/spaces/quotes
  const tricky = '{"weird.key":{"first name":"Alice","arr":[{"id":1},{"id":2}]}}';
  assert.equal(
    runQuery(tricky, "json", '$["weird.key"][\'first name\']', { raw: true }).output,
    "Alice\n"
  );
  assert.deepEqual(
    JSON.parse(runQuery(tricky, "json", '$["weird.key"].arr[*].id', { raw: false }).output),
    [1, 2]
  );

  // Root identity '$' and '.'
  assert.deepEqual(JSON.parse(runQuery('{"a":1}', "json", "$", {}).output), { a: 1 });
  assert.deepEqual(JSON.parse(runQuery('{"a":1}', "json", ".", {}).output), { a: 1 });

  // Empty array with terminal wildcard validly projects to []
  assert.deepEqual(JSON.parse(runQuery('{"items":[]}', "json", "items[*]", {}).output), []);

  // Raw output on array of objects emits JSONL
  const objArrRaw = runQuery('{"items":[{"a":1},{"a":2}]}', "json", "items[*]", { raw: true });
  assert.equal(objArrRaw.output, '{"a":1}\n{"a":2}\n');

  // Query CLI preview
  assert.equal(
    buildQueryCliCommand("services.*.port", "toml", false, "services.toml"),
    "convto query 'services.*.port' services.toml"
  );
  assert.equal(
    buildQueryCliCommand("items[-1].tool", "json", true, "runs.json"),
    "convto query 'items[-1].tool' runs.json --raw"
  );

  // Missing path sets err.notFound = true
  assert.throws(
    () => runQuery('{"a":1}', "json", "a.missing", {}),
    (err) => err.notFound === true && /path not found: a\.missing/.test(err.message)
  );
  assert.throws(
    () => runQuery('{"items":[1,2]}', "json", "items[-5]", {}),
    (err) => err.notFound === true
  );

  // Syntax errors
  assert.throws(() => parseQueryPath(""), /empty query expression/);
  assert.throws(() => parseQueryPath("server."), /trailing '\.'/);
  assert.throws(() => parseQueryPath("items[]"), /empty bracket selector/);
  assert.throws(() => parseQueryPath("items[abc]"), /invalid bracket selector/);
  assert.throws(() => parseQueryPath("items[0"), /expected '\]'/);
  assert.throws(() => parseQueryPath("bad key"), /unexpected whitespace/);
  assert.throws(() => parseQueryPath("$foo"), /expected '\.' or '\[' after '\$'/);
  assert.equal(evalQuery(parseJson('{"a":1}'), parseQueryPath("a")).v, 1);
  assert.equal(formatQueryValue(parseJson('"hi"'), true, {}), "hi\n");
});

test("semantic cross-format diff detects identical docs, additions, removals, changes, and type changes", () => {
  assert.equal(DIFF_PRESETS.length, 3);

  // Preset 1: TOML vs YAML (3 changes: removed legacy_mode, changed replicas, added tls)
  const tomlYaml = presetById(DIFF_PRESETS, "toml-vs-yaml");
  const d1 = runDiff(tomlYaml.leftInput, tomlYaml.leftFmt, tomlYaml.rightInput, tomlYaml.rightFmt, {
    leftFile: tomlYaml.leftFile,
    rightFile: tomlYaml.rightFile,
    format: "text",
  });
  assert.equal(d1.report.equal, false);
  assert.equal(d1.report.totalChanges, 3);
  assert.deepEqual(d1.report.counts, { added: 1, removed: 1, changed: 1, type_changed: 0 });
  assert.match(d1.output, /^--- base\.toml \(toml\)\n\+\+\+ candidate\.yaml \(yaml\)\n/);
  assert.match(d1.output, /- \$\.server\.legacy_mode: true/);
  assert.match(d1.output, /~ \$\.server\.replicas: 2 -> 4/);
  assert.match(d1.output, /\+ \$\.server\.tls: \{"enabled":true\}/);

  // JSON diff output parses cleanly
  const d1Json = JSON.parse(
    runDiff(tomlYaml.leftInput, "toml", tomlYaml.rightInput, "yaml", { format: "json" }).output
  );
  assert.equal(d1Json.equal, false);
  assert.equal(d1Json.total_changes, 3);
  assert.equal(d1Json.changes.length, 3);

  // Preset 2: INI vs JSON semantically identical (ignoring comments, key order, and 8080 vs 8080.0)
  const iniJson = presetById(DIFF_PRESETS, "ini-vs-json-equal");
  const d2 = runDiff(iniJson.leftInput, "ini", iniJson.rightInput, "json", {
    leftFile: iniJson.leftFile,
    rightFile: iniJson.rightFile,
  });
  assert.equal(d2.report.equal, true);
  assert.equal(d2.report.totalChanges, 0);
  assert.equal(d2.output, "No differences (app.ini [ini] == app.json [json])\n");

  // Preset 3: CSV vs JSONL detects type_changed (string "62.14" vs number 62.14), changed, and added
  const csvJsonl = presetById(DIFF_PRESETS, "csv-vs-jsonl");
  const d3 = runDiff(csvJsonl.leftInput, "csv", csvJsonl.rightInput, "jsonl", {});
  assert.equal(d3.report.equal, false);
  assert.equal(d3.report.counts.type_changed, 1);
  assert.equal(d3.report.counts.changed, 1);
  assert.equal(d3.report.counts.added, 1);
  assert.match(d3.output, /! \$\[0\]\.speedup: \(string\) "62\.14" -> \(number\) 62\.14/);
  assert.match(d3.output, /~ \$\[1\]\.speedup: "8\.72" -> "9\.09"/);
  assert.match(d3.output, /\+ \$\[1\]\.target: "icelake"/);

  // Nested arrays + special quoted keys + maxChanges truncation
  const leftArr = parseJson('{"a.b":[1, 2, 3]}');
  const rightArr = parseJson('{"a.b":[1, 9]}');
  const rep = diffValues(leftArr, rightArr, 1);
  assert.equal(rep.totalChanges, 2);
  assert.equal(rep.truncated, true);
  assert.equal(rep.changes.length, 1);
  assert.equal(rep.changes[0].path, '$["a.b"][1]');
  assert.match(formatDiffText(rep, { leftFile: "a.json", rightFile: "b.json" }), /showing 1 of 2 changes/);
  assert.equal(JSON.parse(formatDiffJson(rep, {})).truncated, true);

  // Diff CLI command preview
  assert.equal(
    buildDiffCliCommand("toml", "yaml", "base.toml", "candidate.yaml", "text"),
    "convto diff base.toml candidate.yaml"
  );
  assert.equal(
    buildDiffCliCommand("toml", "yaml", "base.toml", "candidate.yaml", "json"),
    "convto diff base.toml candidate.yaml --format json"
  );

  // Parse errors clearly name Left or Right side
  assert.throws(() => runDiff("{bad", "json", "{}", "json", {}), { message: /^Left \(JSON\):/ });
  assert.throws(() => runDiff("{}", "json", "{bad", "json", {}), { message: /^Right \(JSON\):/ });
});

test("escaping, numeric key order, prototype safety, and format edge cases", () => {
  const trickyJson =
    '\uFEFF{"2": "second", "1": "first", "__proto__": "safe", "constructor": "ok", "esc": "a\\nb\\t\\"c\\"\\\\d\\u00e9\\uD83D\\uDE80"}';
  const ast = parseJson(trickyJson);
  assert.deepEqual(
    ast.v.map((p) => p[0]),
    ["2", "1", "__proto__", "constructor", "esc"]
  );
  assert.equal(ast.v[4][1].v, 'a\nb\t"c"\\d\u00e9\u{1F680}');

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

  const tomlAdvanced = [
    'title = """',
    "multi",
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

  const trickyCsv = 'name,note,extra\n"a,b","line1\n""quoted""",\n';
  const csvRows = JSON.parse(convertData(trickyCsv, "csv", "json", { compact: true }).output);
  assert.deepEqual(csvRows, [{ name: "a,b", note: 'line1\n"quoted"', extra: "" }]);
  const reCsv = convertData(JSON.stringify(csvRows), "json", "csv", {}).output;
  assert.equal(reCsv, trickyCsv);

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
  assert.throws(() => parseToml("[broken"), /TOML line 1: expected '\]'/);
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
    buildCliCommand("ini", "toml", { compact: false, sortKeys: true, indent: 2 }, "server.ini"),
    "convto to toml server.ini --sort-keys"
  );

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

test("browser DOM integration wires tabs, keyboard a11y, Convert, Query, Semantic Diff, and index.html IDs", async () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const expectedIds = [
    "convto-sim",
    "cv-mode-tabs",
    "cv-tab-convert",
    "cv-tab-query",
    "cv-tab-diff",
    "cv-panel-convert",
    "cv-panel-query",
    "cv-panel-diff",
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
    "cv-q-presets",
    "cv-q-from",
    "cv-q-expr",
    "cv-q-raw",
    "cv-q-input",
    "cv-q-output",
    "cv-q-output-code",
    "cv-q-status",
    "cv-q-meta",
    "cv-q-cli-cmd",
    "cv-q-copy-btn",
    "cv-q-copy-feedback",
    "cv-d-presets",
    "cv-d-left-fmt",
    "cv-d-right-fmt",
    "cv-d-left-input",
    "cv-d-right-input",
    "cv-d-format-group",
    "cv-d-output",
    "cv-d-output-code",
    "cv-d-status",
    "cv-d-summary",
    "cv-d-cli-cmd",
    "cv-d-copy-btn",
    "cv-d-copy-feedback",
  ];
  for (const id of expectedIds) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing id="${id}"`);
  }
  assert.ok(html.includes('<option value="ini">INI</option>'), "index.html missing INI format option");
  assert.ok(html.includes('role="tablist"'), "index.html missing tablist role");
  assert.ok(html.includes('role="tabpanel"'), "index.html missing tabpanel role");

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
      hidden: false,
      focused: false,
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
      focus() {
        this.focused = true;
      },
      addEventListener(evt, fn) {
        if (!listeners.has(evt)) listeners.set(evt, []);
        listeners.get(evt).push(fn);
      },
      dispatch(evt, payload) {
        for (const fn of listeners.get(evt) || []) fn(payload || { target: el });
      },
      querySelectorAll(sel) {
        if (sel === ".preset-btn") {
          return this.children.filter((c) => c.className.includes("preset-btn"));
        }
        if (sel === "[data-cv-diff-format]") {
          return this.children.filter((c) => c.getAttribute("data-cv-diff-format"));
        }
        return [];
      },
    };
    return el;
  }

  const elements = new Map();
  for (const id of expectedIds) {
    elements.set(id, makeEl("div", id));
  }
  elements.get("cv-indent").value = "2";
  elements.get("cv-panel-query").hidden = true;
  elements.get("cv-panel-diff").hidden = true;

  // Populate diff output format buttons
  const fmtTextBtn = makeEl("button", "");
  fmtTextBtn.className = "preset-btn";
  fmtTextBtn.setAttribute("data-cv-diff-format", "text");
  fmtTextBtn.setAttribute("aria-pressed", "true");
  const fmtJsonBtn = makeEl("button", "");
  fmtJsonBtn.className = "preset-btn";
  fmtJsonBtn.setAttribute("data-cv-diff-format", "json");
  fmtJsonBtn.setAttribute("aria-pressed", "false");
  elements.get("cv-d-format-group").appendChild(fmtTextBtn);
  elements.get("cv-d-format-group").appendChild(fmtJsonBtn);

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

  // Convert mode initial state + INI preset click
  const presetBtns = elements.get("cv-presets").children;
  assert.equal(presetBtns.length, 6);
  assert.equal(elements.get("cv-from").value, "toml");
  assert.equal(elements.get("cv-to").value, "yaml");
  assert.equal(elements.get("cv-status").className, "policy-ok");

  // Click INI preset (index 2)
  presetBtns[2].dispatch("click");
  assert.equal(elements.get("cv-from").value, "ini");
  assert.equal(elements.get("cv-to").value, "json");
  assert.equal(elements.get("cv-cli-cmd").textContent, "convto to json server.ini --indent 2");
  assert.match(elements.get("cv-output-code").textContent, /"environment": "production"/);

  // Keyboard navigation across mode tabs (Convert -> Query -> Diff -> Convert)
  let prevented = false;
  elements.get("cv-tab-convert").dispatch("keydown", {
    key: "ArrowRight",
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(elements.get("cv-tab-query").getAttribute("aria-selected"), "true");
  assert.equal(elements.get("cv-tab-query").getAttribute("tabindex"), "0");
  assert.equal(elements.get("cv-tab-query").focused, true);
  assert.equal(elements.get("cv-panel-convert").hidden, true);
  assert.equal(elements.get("cv-panel-query").hidden, false);
  assert.equal(elements.get("cv-panel-diff").hidden, true);

  // Query mode verification
  assert.equal(elements.get("cv-q-presets").children.length, 4);
  assert.equal(elements.get("cv-q-status").className, "policy-ok");
  assert.equal(elements.get("cv-q-cli-cmd").textContent, "convto query 'services.*.port' services.toml");
  assert.deepEqual(JSON.parse(elements.get("cv-q-output-code").textContent), [8080, 8081, 9090]);

  elements.get("cv-q-raw").checked = true;
  elements.get("cv-q-raw").dispatch("change");
  assert.equal(elements.get("cv-q-output-code").textContent, "8080\n8081\n9090\n");
  assert.equal(elements.get("cv-q-cli-cmd").textContent, "convto query 'services.*.port' services.toml --raw");

  // Missing path error in Query mode
  elements.get("cv-q-expr").value = "services.nope.port";
  elements.get("cv-q-expr").dispatch("input");
  assert.equal(elements.get("cv-q-status").className, "policy-bad");
  assert.match(elements.get("cv-q-status").textContent, /Not found/);
  assert.equal(elements.get("cv-q-copy-btn").disabled, true);

  // Switch to Semantic Diff tab via click
  elements.get("cv-tab-diff").dispatch("click");
  assert.equal(elements.get("cv-tab-diff").getAttribute("aria-selected"), "true");
  assert.equal(elements.get("cv-panel-query").hidden, true);
  assert.equal(elements.get("cv-panel-diff").hidden, false);
  assert.equal(elements.get("cv-d-presets").children.length, 3);
  assert.equal(elements.get("cv-d-cli-cmd").textContent, "convto diff base.toml candidate.yaml");
  assert.equal(elements.get("cv-d-status").className, "policy-bad");
  assert.match(elements.get("cv-d-summary").textContent, /1 added, 1 removed, 1 changed/);

  // Toggle Diff output to JSON
  fmtJsonBtn.dispatch("click");
  assert.equal(elements.get("cv-d-cli-cmd").textContent, "convto diff base.toml candidate.yaml --format json");
  assert.equal(JSON.parse(elements.get("cv-d-output-code").textContent).total_changes, 3);

  // Click INI vs JSON identical preset (index 1)
  elements.get("cv-d-presets").children[1].dispatch("click");
  assert.equal(elements.get("cv-d-status").className, "policy-ok");
  assert.match(elements.get("cv-d-status").textContent, /Semantically identical/);

  // Copy output in Diff mode
  elements.get("cv-d-copy-btn").dispatch("click");
  await Promise.resolve();
  assert.equal(copiedText, elements.get("cv-d-output-code").textContent);
  assert.match(elements.get("cv-d-copy-feedback").textContent, /copied/i);
});

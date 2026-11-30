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
  PROBE_PRESETS,
  QUERY_PRESETS,
  STATS_PRESETS,
  DIFF_PRESETS,
  parseJson,
  parseJsonl,
  parseYaml,
  parseToml,
  parseIni,
  parseEnv,
  emitEnv,
  parseXml,
  emitXml,
  parseDelimited,
  parseData,
  emitData,
  convertData,
  parseHexBytes,
  probeHeaderBytes,
  probeMagicHex,
  buildProbeCliCommand,
  parseQueryPath,
  evalQuery,
  formatQueryValue,
  parseWhereClause,
  parseWhereClauses,
  parseSelectFields,
  applyQueryOptions,
  queryData,
  runQuery,
  buildQueryCliCommand,
  kahanSum,
  inferCsvCellType,
  computeStats,
  formatStatsText,
  formatStatsJson,
  buildStatsCliCommand,
  diffValues,
  formatDiffText,
  formatDiffJson,
  diffData,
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

test("all 9 formats and 8 built-in Convert presets convert cleanly", () => {
  assert.deepEqual(FORMATS, ["json", "jsonl", "yaml", "toml", "ini", "env", "xml", "csv", "tsv"]);
  assert.equal(PRESETS.length, 8);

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

  const envJson = JSON.parse(convertData(presetById(PRESETS, "dotenv-config").input, "env", "json", {}).output);
  assert.equal(envJson.APP_ENV, "production");
  assert.equal(envJson.API_PORT, "8080");
  assert.equal(envJson.ACCENT_COLOR, "#ff6600");
  assert.equal(envJson.BANNER, "line1\nline2");

  const xmlJson = JSON.parse(convertData(presetById(PRESETS, "service-xml").input, "xml", "json", {}).output);
  assert.equal(xmlJson.release["@tool"], "convto");
  assert.equal(xmlJson.release.target.length, 2);
  assert.equal(xmlJson.release.target[0]["@arch"], "x86_64");
  assert.equal(xmlJson.release.target[0]["#text"], "convto-linux-x86_64.tar.gz");
});

test("ENV and XML parsing, serialization, XXE/depth safety, and error handling", () => {
  // ENV: flattening nested objects, sorting keys, quoting, and collision rejection
  const flatEnv = convertData('{"db":{"host":"127.0.0.1","port":5432},"color":"#ff00aa","note":"a # comment"}', "json", "env", {
    sortKeys: true,
  }).output;
  assert.equal(flatEnv, 'color="#ff00aa"\ndb_host=127.0.0.1\ndb_port=5432\nnote="a # comment"\n');
  const reparsedEnv = JSON.parse(convertData(flatEnv, "env", "json", {}).output);
  assert.deepEqual(reparsedEnv, { color: "#ff00aa", db_host: "127.0.0.1", db_port: "5432", note: "a # comment" });

  assert.throws(() => emitEnv(parseJson('{"a_b":1,"a":{"b":2}}'), {}), /key collision on flattened key 'a_b'/);
  assert.throws(() => emitEnv(parseJson("[1, 2]"), {}), /ENV output requires an object\/map root/);
  assert.throws(() => parseEnv("NO_EQUALS_LINE\n"), /ENV line 1: expected 'KEY=VALUE'/);
  assert.throws(() => parseEnv('A="unterminated'), /unterminated double-quoted value/);

  // XML: DOCTYPE with internal subset + comments (no XXE expansion), CDATA, entities, round-trip
  const safeXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE doc [<!-- comment inside doctype --><!ENTITY lol "lololol">]>',
    '<doc id="1">',
    "  <msg>&lt;ok&gt; &amp; &#x41; &#66;</msg>",
    "  <raw><![CDATA[a < b && c > d]]></raw>",
    "  <tag>one</tag>",
    "  <tag>two</tag>",
    "  <empty/>",
    "</doc>",
  ].join("\n");
  const xmlObj = JSON.parse(emitData(parseXml(safeXml), "json", { compact: true }));
  assert.deepEqual(xmlObj, {
    doc: {
      "@id": "1",
      msg: "<ok> & A B",
      raw: "a < b && c > d",
      tag: ["one", "two"],
      empty: "",
    },
  });

  const compactXml = emitXml(parseXml(safeXml), { compact: true });
  assert.match(compactXml, /^<\?xml version="1\.0" encoding="UTF-8"\?><doc id="1">/);
  assert.match(compactXml, /<tag>one<\/tag><tag>two<\/tag>/);
  const prettyXml = emitXml(parseXml(safeXml), { indent: 4 });
  assert.match(prettyXml, /\n    <msg>&lt;ok&gt; &amp; A B<\/msg>\n/);

  // XML depth limit & malformed tag errors
  let deep = "";
  for (let i = 0; i < 135; i++) deep += "<a>";
  for (let i = 0; i < 135; i++) deep += "</a>";
  assert.throws(() => parseXml(deep), /maximum nesting depth \(128\) exceeded/);
  assert.throws(() => parseXml("<a></b>"), /mismatched closing tag/);
  assert.throws(() => parseXml("<a x='1' x='2'/>"), /duplicate attribute/);
  assert.throws(() => parseXml("<a>&unknown;</a>"), /unsupported entity/);
});

test("binary magic header probe detects ELF64, Mach-O Fat, Java .class, PE32+, SQLite 3, Wasm, PNG, and archives", () => {
  assert.equal(PROBE_PRESETS.length, 8);
  for (const preset of PROBE_PRESETS) {
    const res = probeMagicHex(preset.hex, preset.filename);
    assert.equal(res.ok, true, `probe failed for ${preset.id}`);
    assert.ok(JSON.parse(res.output).bytes_probed > 0);
  }

  const elfRv = probeMagicHex(presetById(PROBE_PRESETS, "elf64-riscv64").hex, "isa-audit-rv64");
  assert.equal(elfRv.fields.exec_format, "ELF64");
  assert.equal(elfRv.fields.exec_arch, "riscv64");
  assert.equal(elfRv.fields.exec_endianness, "little");

  const fat = probeMagicHex(presetById(PROBE_PRESETS, "macho-fat").hex, "oa-universal");
  assert.equal(fat.fields.exec_format, "Mach-O Universal Fat (2 slices)");
  assert.equal(fat.fields.exec_arch, "x86_64, aarch64");

  const javaClass = probeMagicHex(presetById(PROBE_PRESETS, "java-class").hex, "Main.class");
  assert.equal(javaClass.fields.format, "java_class");
  assert.equal(javaClass.fields.classfile_major, 65);
  assert.equal(javaClass.fields.java_release, "Java 21");

  const pe = probeMagicHex(presetById(PROBE_PRESETS, "pe32plus").hex, "convto.exe");
  assert.equal(pe.fields.exec_format, "PE32+");
  assert.equal(pe.fields.exec_arch, "x86_64");

  const sqlite = probeMagicHex(presetById(PROBE_PRESETS, "sqlite3-wal").hex, "telemetry.db");
  assert.equal(sqlite.fields.sqlite_page_size, 4096);
  assert.equal(sqlite.fields.sqlite_journal_mode, "wal");
  assert.equal(sqlite.fields.sqlite_page_count, 128);
  assert.equal(sqlite.fields.sqlite_encoding, "UTF-8");

  const wasm = probeMagicHex(presetById(PROBE_PRESETS, "wasm-module").hex, "parser.wasm");
  assert.deepEqual(wasm.fields.wasm_sections, ["Type", "Function", "Export", "Custom"]);
  assert.deepEqual(wasm.fields.wasm_custom_sections, ["name"]);

  const png = probeMagicHex(presetById(PROBE_PRESETS, "png-1080p").hex, "preview.png");
  assert.equal(png.fields.width, 1920);
  assert.equal(png.fields.height, 1080);

  // Additional archive/data magics + unknown + invalid hex
  assert.equal(probeMagicHex("28 b5 2f fd 00 00", "a.zst").fields.format, "zstd");
  assert.equal(probeMagicHex("fd 37 7a 58 5a 00", "a.xz").fields.format, "xz");
  assert.equal(probeMagicHex("1f 8b 08 00", "a.gz").fields.format, "gzip");
  assert.equal(probeMagicHex("50 4b 03 04 14 00", "a.zip").fields.format, "zip");
  assert.equal(probeMagicHex("25 50 44 46 2d 31 2e 37", "a.pdf").fields.pdf_version, "1.7");
  assert.equal(probeMagicHex("50 41 52 31", "a.parquet").fields.format, "parquet");
  assert.equal(probeHeaderBytes(parseHexBytes("de ad be ef"), "x.bin").ok, false);
  assert.throws(() => parseHexBytes("7f 4"), /odd number of hex digits/);
  assert.throws(() => parseHexBytes("zz 00"), /hex input may only contain/);
  assert.equal(buildProbeCliCommand("convto"), "convto info convto --json");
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

test("queryData pipeline supports all 7 --where ops, --select, --sort-by/--desc, --limit, --offset, --count, and paths", () => {
  assert.equal(QUERY_PRESETS.length, 6);
  for (const qp of QUERY_PRESETS) {
    const res = queryData(qp.input, qp.from, qp.expr, {
      where: qp.where,
      select: qp.select,
      sortBy: qp.sortBy,
      desc: qp.desc,
      limit: qp.limit,
      count: qp.count,
      raw: qp.raw,
    });
    assert.equal(res.ok, true);
    assert.ok(res.output.length > 0, `empty query output for ${qp.id}`);
  }

  // Preset 1: Benchmark Runs JSONL (--where >=, --select, --sort-by --desc, --limit)
  const benchPreset = presetById(QUERY_PRESETS, "bench-pipeline");
  const benchRes = queryData(benchPreset.input, "jsonl", "$", {
    where: "speedup>=4",
    select: "tool,workload,speedup,rss_delta_pct",
    sortBy: "speedup",
    desc: true,
    limit: 3,
  });
  const benchRows = JSON.parse(benchRes.output);
  assert.equal(benchRows.length, 3);
  assert.deepEqual(
    benchRows.map((r) => r.speedup),
    [62.14, 60.08, 8.72]
  );
  assert.deepEqual(Object.keys(benchRows[0]), ["tool", "workload", "speedup", "rss_delta_pct"]);

  // All 7 operators: == (and = shorthand), !=, >, >=, <, <=, ~= (and ~ shorthand)
  const benchInput = benchPreset.input;
  assert.equal(JSON.parse(queryData(benchInput, "jsonl", "$", { where: "tool==convto", count: true }).output), 3);
  assert.equal(JSON.parse(queryData(benchInput, "jsonl", "$", { where: "tool=convto", count: true }).output), 3);
  assert.equal(JSON.parse(queryData(benchInput, "jsonl", "$", { where: "tool!=convto", count: true }).output), 3);
  assert.equal(JSON.parse(queryData(benchInput, "jsonl", "$", { where: "speedup>8.72", count: true }).output), 2);
  assert.equal(JSON.parse(queryData(benchInput, "jsonl", "$", { where: "speedup>=8.72", count: true }).output), 3);
  assert.equal(JSON.parse(queryData(benchInput, "jsonl", "$", { where: "speedup<4.21", count: true }).output), 2);
  assert.equal(JSON.parse(queryData(benchInput, "jsonl", "$", { where: "speedup<=4.21", count: true }).output), 3);
  assert.equal(JSON.parse(queryData(benchInput, "jsonl", "$", { where: "workload~=json", count: true }).output), 3);
  assert.equal(JSON.parse(queryData(benchInput, "jsonl", "$", { where: "workload~json", count: true }).output), 3);

  // Preset 2: CSV numeric coercion in --where and --sort-by
  const csvPreset = presetById(QUERY_PRESETS, "release-assets-csv");
  const csvRows = JSON.parse(
    queryData(csvPreset.input, "csv", "$", {
      where: "os==linux; size_kb<1500",
      select: "tool,arch,size_kb",
      sortBy: "size_kb",
      desc: false,
    }).output
  );
  assert.deepEqual(
    csvRows.map((r) => [r.tool, r.size_kb]),
    [
      ["isa-audit", "468"],
      ["bincompat", "512"],
      ["convto", "1169"],
    ]
  );

  // Preset 3: YAML nested services[*] with multiple --where clauses + --offset/--limit
  const yamlPreset = presetById(QUERY_PRESETS, "service-configs-yaml");
  const yamlRows = JSON.parse(
    queryData(yamlPreset.input, "yaml", "services[*]", {
      where: "replicas>=2; region~=us",
      select: "name,port",
      sortBy: "port",
      offset: 1,
      limit: 1,
    }).output
  );
  assert.deepEqual(yamlRows, [{ name: "api-edge", port: 8443 }]);

  // Nulls sort last in both ascending and descending order
  const withNulls = '[{"id":1,"v":null},{"id":2,"v":10},{"id":3,"v":5},{"id":4}]';
  assert.deepEqual(
    JSON.parse(queryData(withNulls, "json", "$", { sortBy: "v" }).output).map((r) => r.id),
    [3, 2, 1, 4]
  );
  assert.deepEqual(
    JSON.parse(queryData(withNulls, "json", "$", { sortBy: "v", desc: true }).output).map((r) => r.id),
    [2, 3, 1, 4]
  );

  // Guardrails: --desc requires --sort-by; invalid operators rejected
  assert.throws(() => queryData(withNulls, "json", "$", { desc: true }), /'--desc' requires '--sort-by <field>'/);
  assert.throws(() => parseWhereClause("a===1"), /invalid operator '===' in --where/);
  assert.throws(() => parseWhereClause("a!==1"), /invalid operator '!==' in --where/);
  assert.throws(() => parseWhereClause("a=~foo"), /invalid operator '=~' in --where/);
  assert.throws(() => parseWhereClause("a>>1"), /invalid operator '>>' in --where/);
  assert.equal(parseWhereClauses("a=1; b~foo").map((c) => c.canonical).join("|"), "a==1|b~=foo");
  assert.equal(parseSelectFields('a, meta["first name"], a').length, 2);
  assert.equal(applyQueryOptions(parseJson("[1,2,3]"), { count: true }, false).v, 3);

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

  // Query CLI preview (both legacy boolean and full pipeline options object)
  assert.equal(
    buildQueryCliCommand("services.*.port", "toml", false, "services.toml"),
    "convto query 'services.*.port' services.toml"
  );
  assert.equal(
    buildQueryCliCommand("items[-1].tool", "json", true, "runs.json"),
    "convto query 'items[-1].tool' runs.json --raw"
  );
  assert.equal(
    buildQueryCliCommand(
      "$",
      "jsonl",
      { where: "speedup>=4; tool~convto", select: "tool,speedup", sortBy: "speedup", desc: true, limit: 5, count: false },
      "benchmarks.jsonl"
    ),
    "convto query '$' benchmarks.jsonl --where 'speedup>=4' --where 'tool~=convto' --select tool,speedup --sort-by speedup --desc --limit 5"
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

test("computeStats computes Kahan-summed numeric summaries, null counts, CSV cell types, and Text/JSON output", () => {
  assert.equal(STATS_PRESETS.length, 4);
  for (const sp of STATS_PRESETS) {
    const st = computeStats(sp.input, sp.from, { filename: sp.filename });
    assert.equal(st.ok, true);
    assert.ok(st.columns.length > 0);
    assert.ok(JSON.parse(formatStatsJson(st)).status === "ok");
    assert.ok(formatStatsText(st).includes(sp.filename));
  }

  // Kahan summation prevents precision loss compared to naive left-to-right float addition
  assert.equal(kahanSum([1e16, 1.0, 1.0, -1e16]), 2.0);
  assert.equal(inferCsvCellType("00742").kind, "str");
  assert.equal(inferCsvCellType("42").kind, "int");
  assert.equal(inferCsvCellType("14.75").kind, "float");
  assert.equal(inferCsvCellType("TRUE").kind, "bool");

  // Mixed CSV preset: exact parity with convto/src/stats.rs unit test
  const csvPreset = presetById(STATS_PRESETS, "stats-mixed-csv");
  const st = computeStats(csvPreset.input, "csv", { filename: "metrics.csv" });
  assert.equal(st.rootKind, "array");
  assert.equal(st.recordCount, 4);
  assert.equal(st.keyCount, 6);
  assert.equal(st.maxDepth, 2);

  const byName = Object.fromEntries(st.columns.map((c) => [c.name, c]));
  assert.equal(byName.age.type, "int");
  assert.equal(byName.age.nonNull, 3);
  assert.equal(byName.age.nullCount, 1);
  assert.equal(byName.age.uniqueCount, 3);
  assert.equal(byName.age.numeric.min, 20);
  assert.equal(byName.age.numeric.max, 50);
  assert.ok(Math.abs(byName.age.numeric.mean - 100 / 3) < 1e-9);
  assert.equal(byName.age.numeric.median, 30);

  assert.equal(byName.score.type, "float");
  assert.equal(byName.score.numeric.min, 10);
  assert.equal(byName.score.numeric.max, 20.5);
  assert.ok(Math.abs(byName.score.numeric.mean - 15.0) < 1e-9);
  assert.ok(Math.abs(byName.score.numeric.median - 14.75) < 1e-9);

  assert.equal(byName.zip_code.type, "string");
  assert.equal(byName.zip_code.numeric, null);
  assert.equal(byName.active.type, "bool");
  assert.equal(byName.active.uniqueCount, 2);
  assert.equal(byName.mixed.type, "mixed");
  assert.equal(byName.mixed.numeric, null);

  assert.deepEqual(st.typeDistribution, { string: 2, int: 1, float: 1, bool: 1, mixed: 1 });

  // Sparse JSONL with missing keys, explicit null, and int+float promotion -> float
  const sparseJsonl = '{"id":1,"lat":10}\n{"id":2,"lat":20.5}\n{"id":3,"lat":null}\n{"id":4}\n';
  const jst = computeStats(sparseJsonl, "jsonl", { filename: "events.jsonl" });
  assert.equal(jst.recordCount, 4);
  const lat = jst.columns.find((c) => c.name === "lat");
  assert.equal(lat.type, "float");
  assert.equal(lat.nonNull, 2);
  assert.equal(lat.nullCount, 2);
  assert.equal(lat.numeric.mean, 15.25);
  assert.equal(lat.numeric.median, 15.25);

  // Nested YAML object depth
  const yamlPreset = presetById(STATS_PRESETS, "stats-fleet-yaml");
  const yst = computeStats(yamlPreset.input, "yaml", { filename: "fleet.yaml" });
  assert.equal(yst.rootKind, "object");
  assert.equal(yst.recordCount, null);
  assert.equal(yst.keyCount, 4);
  assert.equal(yst.maxDepth, 3);
  assert.match(formatStatsText(yst), /max depth 3/);
  assert.equal(buildStatsCliCommand("jsonl", "benchmarks.jsonl", "table"), "convto stats benchmarks.jsonl");
  assert.equal(buildStatsCliCommand("jsonl", "benchmarks.jsonl", "json"), "convto stats benchmarks.jsonl --json");
});

test("diffData semantic cross-format diff detects identical docs, additions, removals, changes, and type changes", () => {
  assert.equal(DIFF_PRESETS.length, 4);

  // Preset 1: TOML vs YAML (3 changes: removed legacy_mode, changed replicas, added tls)
  const tomlYaml = presetById(DIFF_PRESETS, "toml-vs-yaml");
  const d1 = diffData(tomlYaml.leftInput, tomlYaml.leftFmt, tomlYaml.rightInput, tomlYaml.rightFmt, {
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
    diffData(tomlYaml.leftInput, "toml", tomlYaml.rightInput, "yaml", { format: "json" }).output
  );
  assert.equal(d1Json.equal, false);
  assert.equal(d1Json.total_changes, 3);
  assert.equal(d1Json.changes.length, 3);

  // Preset 2: INI vs JSON semantically identical (ignoring comments, key order, and 8080 vs 8080.0)
  const iniJson = presetById(DIFF_PRESETS, "ini-vs-json-equal");
  const d2 = diffData(iniJson.leftInput, "ini", iniJson.rightInput, "json", {
    leftFile: iniJson.leftFile,
    rightFile: iniJson.rightFile,
  });
  assert.equal(d2.report.equal, true);
  assert.equal(d2.report.totalChanges, 0);
  assert.equal(d2.output, "No differences (app.ini [ini] == app.json [json])\n");

  // Preset 3: CSV vs JSONL detects type_changed (string "62.14" vs number 62.14), changed, and added
  const csvJsonl = presetById(DIFF_PRESETS, "csv-vs-jsonl");
  const d3 = diffData(csvJsonl.leftInput, "csv", csvJsonl.rightInput, "jsonl", {});
  assert.equal(d3.report.equal, false);
  assert.equal(d3.report.counts.type_changed, 1);
  assert.equal(d3.report.counts.changed, 1);
  assert.equal(d3.report.counts.added, 1);
  assert.match(d3.output, /! \$\[0\]\.speedup: \(string\) "62\.14" -> \(number\) 62\.14/);
  assert.match(d3.output, /~ \$\[1\]\.speedup: "8\.72" -> "9\.09"/);
  assert.match(d3.output, /\+ \$\[1\]\.target: "icelake"/);

  // Preset 4: .env vs JSON config drift
  const envJson = presetById(DIFF_PRESETS, "env-vs-json");
  const d4 = diffData(envJson.leftInput, "env", envJson.rightInput, "json", {
    leftFile: envJson.leftFile,
    rightFile: envJson.rightFile,
  });
  assert.equal(d4.report.equal, false);
  assert.deepEqual(d4.report.counts, { added: 1, removed: 1, changed: 1, type_changed: 0 });
  assert.match(d4.output, /~ \$\.APP_ENV: "staging" -> "production"/);
  assert.match(d4.output, /- \$\.LOG_LEVEL: "debug"/);
  assert.match(d4.output, /\+ \$\.TLS_ENABLED: "true"/);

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
  assert.throws(() => convertData('{"a":1}', "cbor", "json", {}), /Unsupported input format/);
  assert.throws(() => convertData('{"a":1}', "json", "cbor", {}), /Unsupported output format/);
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

test("browser DOM integration wires 3 tabs, sub-views, keyboard a11y, Convert & Probe, Query Pipeline, Data Stats & Diff, and index.html IDs", async () => {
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
    "cv-c-subtabs",
    "cv-convert-view",
    "cv-probe-view",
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
    "cv-p-presets",
    "cv-p-hex",
    "cv-p-output",
    "cv-p-output-code",
    "cv-p-status",
    "cv-p-summary",
    "cv-p-cli-cmd",
    "cv-p-copy-btn",
    "cv-p-copy-feedback",
    "cv-q-presets",
    "cv-q-from",
    "cv-q-expr",
    "cv-q-raw",
    "cv-q-where",
    "cv-q-select",
    "cv-q-sort-by",
    "cv-q-desc",
    "cv-q-limit",
    "cv-q-count",
    "cv-q-input",
    "cv-q-output",
    "cv-q-output-code",
    "cv-q-status",
    "cv-q-meta",
    "cv-q-cli-cmd",
    "cv-q-copy-btn",
    "cv-q-copy-feedback",
    "cv-t3-subtabs",
    "cv-stats-view",
    "cv-diff-view",
    "cv-s-presets",
    "cv-s-from",
    "cv-s-format-group",
    "cv-s-copy-btn",
    "cv-s-input",
    "cv-s-table-wrap",
    "cv-s-output",
    "cv-s-output-code",
    "cv-s-status",
    "cv-s-types",
    "cv-s-cli-cmd",
    "cv-s-copy-feedback",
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
  assert.ok(html.includes('<option value="env">ENV (.env)</option>'), "index.html missing ENV format option");
  assert.ok(html.includes('<option value="xml">XML</option>'), "index.html missing XML format option");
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
        const m = sel.match(/^\[([^\]]+)\]$/);
        if (m) {
          return this.children.filter((c) => c.getAttribute(m[1]));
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
  elements.get("cv-probe-view").hidden = true;
  elements.get("cv-panel-query").hidden = true;
  elements.get("cv-panel-diff").hidden = true;
  elements.get("cv-diff-view").hidden = true;
  elements.get("cv-s-output").hidden = true;

  // Populate sub-tab buttons for Tab 1 (Convert / Probe)
  const subConvBtn = makeEl("button", "");
  subConvBtn.className = "preset-btn";
  subConvBtn.setAttribute("data-cv-convert-sub", "convert");
  subConvBtn.setAttribute("aria-pressed", "true");
  const subProbeBtn = makeEl("button", "");
  subProbeBtn.className = "preset-btn";
  subProbeBtn.setAttribute("data-cv-convert-sub", "probe");
  subProbeBtn.setAttribute("aria-pressed", "false");
  elements.get("cv-c-subtabs").appendChild(subConvBtn);
  elements.get("cv-c-subtabs").appendChild(subProbeBtn);

  // Populate sub-tab buttons for Tab 3 (Stats / Diff)
  const subStatsBtn = makeEl("button", "");
  subStatsBtn.className = "preset-btn";
  subStatsBtn.setAttribute("data-cv-t3-sub", "stats");
  subStatsBtn.setAttribute("aria-pressed", "true");
  const subDiffBtn = makeEl("button", "");
  subDiffBtn.className = "preset-btn";
  subDiffBtn.setAttribute("data-cv-t3-sub", "diff");
  subDiffBtn.setAttribute("aria-pressed", "false");
  elements.get("cv-t3-subtabs").appendChild(subStatsBtn);
  elements.get("cv-t3-subtabs").appendChild(subDiffBtn);

  // Populate stats output format buttons (Table / Text / JSON)
  const sFmtTableBtn = makeEl("button", "");
  sFmtTableBtn.className = "preset-btn";
  sFmtTableBtn.setAttribute("data-cv-stats-format", "table");
  sFmtTableBtn.setAttribute("aria-pressed", "true");
  const sFmtTextBtn = makeEl("button", "");
  sFmtTextBtn.className = "preset-btn";
  sFmtTextBtn.setAttribute("data-cv-stats-format", "text");
  sFmtTextBtn.setAttribute("aria-pressed", "false");
  const sFmtJsonBtn = makeEl("button", "");
  sFmtJsonBtn.className = "preset-btn";
  sFmtJsonBtn.setAttribute("data-cv-stats-format", "json");
  sFmtJsonBtn.setAttribute("aria-pressed", "false");
  elements.get("cv-s-format-group").appendChild(sFmtTableBtn);
  elements.get("cv-s-format-group").appendChild(sFmtTextBtn);
  elements.get("cv-s-format-group").appendChild(sFmtJsonBtn);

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
    TextDecoder,
    Uint8Array,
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
  assert.equal(/\.innerHTML\b/.test(scriptSrc), false, "convto-demo.js must never use .innerHTML");
  vm.runInNewContext(scriptSrc, sandbox);
  assert.ok(domReadyCb, "DOMContentLoaded listener not registered");
  domReadyCb();

  // Tab 1A: Convert mode initial state + ENV/XML presets
  const presetBtns = elements.get("cv-presets").children;
  assert.equal(presetBtns.length, 8);
  assert.equal(elements.get("cv-from").value, "toml");
  assert.equal(elements.get("cv-to").value, "yaml");
  assert.equal(elements.get("cv-status").className, "policy-ok");

  // Click .env -> JSON preset (index 3)
  presetBtns[3].dispatch("click");
  assert.equal(elements.get("cv-from").value, "env");
  assert.equal(elements.get("cv-to").value, "json");
  assert.equal(elements.get("cv-cli-cmd").textContent, "convto to json prod.env --indent 2");
  assert.match(elements.get("cv-output-code").textContent, /"ACCENT_COLOR": "#ff6600"/);

  // Switch Tab 1 sub-mode to Binary Header Probe
  subProbeBtn.dispatch("click");
  assert.equal(elements.get("cv-convert-view").hidden, true);
  assert.equal(elements.get("cv-probe-view").hidden, false);
  assert.equal(elements.get("cv-p-presets").children.length, 8);
  assert.equal(elements.get("cv-p-status").className, "policy-ok");
  assert.match(elements.get("cv-p-status").textContent, /ELF64/);
  assert.equal(elements.get("cv-p-cli-cmd").textContent, "convto info convto --json");

  // Click SQLite 3 preset (index 5)
  elements.get("cv-p-presets").children[5].dispatch("click");
  assert.match(elements.get("cv-p-summary").textContent, /page_size=4096 B \| journal=wal/);

  // Keyboard navigation across top-level mode tabs (Convert -> Query -> Stats & Diff)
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

  // Tab 2: Query Pipeline verification (initial Benchmark Runs preset)
  assert.equal(elements.get("cv-q-presets").children.length, 6);
  assert.equal(elements.get("cv-q-status").className, "policy-ok");
  assert.match(elements.get("cv-q-cli-cmd").textContent, /convto query '\$' benchmarks\.jsonl --where 'speedup>=4' --select tool,workload,speedup,rss_delta_pct --sort-by speedup --desc --limit 5/);
  assert.equal(JSON.parse(elements.get("cv-q-output-code").textContent).length, 4);

  // Toggle --count
  elements.get("cv-q-count").checked = true;
  elements.get("cv-q-count").dispatch("change");
  assert.equal(elements.get("cv-q-output-code").textContent.trim(), "4");
  assert.match(elements.get("cv-q-cli-cmd").textContent, /--count$/);

  // Click Wildcard preset (index 3) and toggle --raw
  elements.get("cv-q-presets").children[3].dispatch("click");
  assert.equal(elements.get("cv-q-cli-cmd").textContent, "convto query 'services.*.port' services.toml");
  assert.deepEqual(JSON.parse(elements.get("cv-q-output-code").textContent), [8080, 8081, 9090]);
  elements.get("cv-q-raw").checked = true;
  elements.get("cv-q-raw").dispatch("change");
  assert.equal(elements.get("cv-q-output-code").textContent, "8080\n8081\n9090\n");

  // Missing path error in Query mode
  elements.get("cv-q-expr").value = "services.nope.port";
  elements.get("cv-q-expr").dispatch("input");
  assert.equal(elements.get("cv-q-status").className, "policy-bad");
  assert.match(elements.get("cv-q-status").textContent, /Not found/);
  assert.equal(elements.get("cv-q-copy-btn").disabled, true);

  // Tab 3: Switch to Data Stats & Diff tab via click (defaults to Data Stats view)
  elements.get("cv-tab-diff").dispatch("click");
  assert.equal(elements.get("cv-tab-diff").getAttribute("aria-selected"), "true");
  assert.equal(elements.get("cv-panel-query").hidden, true);
  assert.equal(elements.get("cv-panel-diff").hidden, false);
  assert.equal(elements.get("cv-stats-view").hidden, false);
  assert.equal(elements.get("cv-diff-view").hidden, true);

  // Verify dynamically rendered accessible stats table (scope="col" on every th)
  assert.equal(elements.get("cv-s-presets").children.length, 4);
  assert.equal(elements.get("cv-s-status").className, "policy-ok");
  assert.match(elements.get("cv-s-status").textContent, /array \| 6 records \| 6 columns \| max depth 2/);
  const statsTable = elements.get("cv-s-table-wrap").children[0];
  assert.equal(statsTable.tagName, "TABLE");
  const headerCells = statsTable.children[0].children[0].children;
  assert.equal(headerCells.length, 9);
  for (const th of headerCells) {
    assert.equal(th.tagName, "TH");
    assert.equal(th.getAttribute("scope"), "col");
  }

  // Toggle Data Stats to JSON view and copy
  sFmtJsonBtn.dispatch("click");
  assert.equal(elements.get("cv-s-table-wrap").hidden, true);
  assert.equal(elements.get("cv-s-output").hidden, false);
  assert.equal(elements.get("cv-s-cli-cmd").textContent, "convto stats benchmarks.jsonl --json");
  assert.equal(JSON.parse(elements.get("cv-s-output-code").textContent).record_count, 6);

  // Switch Tab 3 sub-mode to Semantic Diff
  subDiffBtn.dispatch("click");
  assert.equal(elements.get("cv-stats-view").hidden, true);
  assert.equal(elements.get("cv-diff-view").hidden, false);
  assert.equal(elements.get("cv-d-presets").children.length, 4);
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

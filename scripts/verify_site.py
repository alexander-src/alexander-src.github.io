#!/usr/bin/env python3
"""Static site verification gate for alexander-src.github.io.

Checks:
1. Every HTML file parses cleanly with <html lang>, <title>, viewport meta, and <main>.
2. Every local href/src resolves to a real file in the repository, and every internal
   #fragment or file.html#fragment points to a real id in the target page.
3. No duplicate id attributes within any HTML page.
4. Heading hierarchy: exactly one <h1> per page and no skipped heading levels.
5. CSP hygiene: zero inline on*= event handlers and zero inline style= attributes.
6. Accessibility: non-empty alt on non-decorative <img>, no aria-label on roleless
   <div>/<span>, scope="col"|"row" on every <th> inside <table>, and a skip link
   <a href="#main"> targeting <main id="main"> on every content page.
7. Every external target="_blank" link enforces rel="noopener".
8. Every indexable HTML page (excluding 404.html) declares non-empty
   <meta name="description"> plus exact <link rel="canonical"> and og:url matching
   the expected site URL.
9. Every <script type="application/ld+json"> block parses cleanly with json.loads().
10. robots.txt declares Sitemap:, sitemap.xml parses cleanly with valid ISO <lastmod>
    dates and lists every indexable HTML page, feed.xml parses cleanly with valid
    RFC 3339 timestamps and lists every case-studies/*.html page, and site.webmanifest
    is valid JSON with required keys and existing icon files.
11. Zero em dashes (R-02) across HTML, Markdown, CSS, JS, XML, and webmanifest files.
12. Required core files exist.
"""
from __future__ import annotations

from collections.abc import Sequence
from datetime import date, datetime
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys
from urllib.parse import unquote
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parent.parent
SITE_ORIGIN = "https://alexander-src.github.io"
ATOM_NS = "http://www.w3.org/2005/Atom"
SITEMAP_NS = "http://www.sitemaps.org/schemas/sitemap/0.9"

RFC3339_RE = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$"
)
ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

REQUIRED_FILES: tuple[str, ...] = (
    "DESIGN.md",
    "index.html",
    "cv.html",
    "404.html",
    ".nojekyll",
    "robots.txt",
    "sitemap.xml",
    "feed.xml",
    "site.webmanifest",
    "assets/theme-init.js",
    "assets/profile.js",
    "assets/styles.css",
    "assets/main.js",
    "assets/favicon.svg",
    "assets/oa-stats-demo.js",
    "assets/decoder-demo.js",
    "assets/bincompat-sim.js",
    "assets/convto-demo.js",
    "assets/hexyl-flamegraph-comparison.png",
    "case-studies/isa-audit.html",
    "case-studies/perf-and-memory.html",
    "case-studies/guardrails-for-agent-benchmarks.html",
    "case-studies/computer-use-architecture.html",
    "case-studies/bincompat-elf-abi-gate.html",
    "case-studies/dogfooding-oa-three-rust-tools.html",
    "case-studies/multi-os-multi-arch-isa-audit.html",
    "case-studies/convto-zero-dep-format-engine.html",
)


def _is_valid_rfc3339(value: str) -> bool:
    if not RFC3339_RE.match(value):
        return False
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return False
    return True


def _is_valid_iso_date(value: str) -> bool:
    if ISO_DATE_RE.match(value):
        try:
            date.fromisoformat(value)
        except ValueError:
            return False
        return True
    return _is_valid_rfc3339(value)


class PageAuditor(HTMLParser):
    def __init__(self, path: Path, root: Path = ROOT) -> None:
        super().__init__()
        self.path = path
        self.root = root
        self.rel = path.relative_to(root)
        self.has_title = False
        self.has_viewport = False
        self.has_lang = False
        self.has_main = False
        self.has_main_id = False
        self.has_skip_to_main = False
        self.has_description = False
        self.has_canonical = False
        self.canonical_href = ""
        self.has_og_url = False
        self.og_url = ""
        self.in_title = False
        self.title_text = ""
        self.in_jsonld = False
        self.jsonld_buf: list[str] = []
        self.jsonld_count = 0
        self.table_depth = 0
        self.headings: list[int] = []
        self.ids: set[str] = set()
        self.fragment_refs: list[tuple[str, str, Path, str]] = []
        self.errors: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        t = tag.lower()

        for raw_key, _ in attrs:
            key = raw_key.lower()
            if key.startswith("on") and len(key) > 2:
                self.errors.append(
                    f"{self.rel}: forbidden inline event handler '{key}' on <{t}>"
                )
            elif key == "style":
                self.errors.append(
                    f"{self.rel}: forbidden inline style attribute on <{t}>"
                )

        elem_id = attr_map.get("id", "").strip()
        if elem_id:
            if elem_id in self.ids:
                self.errors.append(f"{self.rel}: duplicate id '{elem_id}'")
            else:
                self.ids.add(elem_id)

        if t in ("h1", "h2", "h3", "h4", "h5", "h6"):
            self.headings.append(int(t[1]))

        if t in ("div", "span") and attr_map.get("aria-label", "").strip() and not attr_map.get("role", "").strip():
            self.errors.append(
                f"{self.rel}: <{t}> has aria-label without explicit role attribute"
            )

        if t == "table":
            self.table_depth += 1
        elif t == "th" and self.table_depth > 0:
            scope = attr_map.get("scope", "").strip().lower()
            if scope not in {"col", "row"}:
                self.errors.append(
                    f"{self.rel}: <th> inside <table> missing scope='col' or scope='row'"
                )

        if t == "html" and attr_map.get("lang", "").strip():
            self.has_lang = True
        elif t == "title":
            self.in_title = True
        elif t == "main":
            self.has_main = True
            if elem_id == "main":
                self.has_main_id = True
        elif t == "meta":
            meta_name = attr_map.get("name", "").lower()
            meta_prop = attr_map.get("property", "").lower()
            content = attr_map.get("content", "").strip()
            if meta_name == "viewport":
                self.has_viewport = True
                lowered = content.lower()
                if "user-scalable=no" in lowered or "maximum-scale=1" in lowered:
                    self.errors.append(f"{self.rel}: viewport meta blocks zooming")
            elif meta_name == "description" and content:
                self.has_description = True
            if meta_prop == "og:url" and content:
                self.has_og_url = True
                self.og_url = content
        elif t == "link":
            rel_tokens = set(attr_map.get("rel", "").lower().split())
            href = attr_map.get("href", "").strip()
            if "canonical" in rel_tokens and href:
                self.has_canonical = True
                self.canonical_href = href
        elif t == "img":
            is_decorative = (
                attr_map.get("aria-hidden", "").lower() == "true"
                or attr_map.get("role", "").lower() in {"presentation", "none"}
            )
            if not is_decorative and not attr_map.get("alt", "").strip():
                self.errors.append(
                    f"{self.rel}: <img> (src='{attr_map.get('src', '')}') missing non-empty alt attribute"
                )
        elif t == "script":
            script_type = attr_map.get("type", "").split(";", 1)[0].strip().lower()
            if script_type == "application/ld+json":
                self.in_jsonld = True
                self.jsonld_buf = []
        elif t == "a":
            if attr_map.get("href", "").strip() == "#main":
                self.has_skip_to_main = True

        for key in ("href", "src"):
            val = attr_map.get(key)
            if val is not None:
                self._check_ref(t, key, val)

        if t == "a" and attr_map.get("target") == "_blank":
            rel_tokens = set(attr_map.get("rel", "").lower().split())
            if "noopener" not in rel_tokens:
                self.errors.append(
                    f"{self.rel}: target=_blank link '{attr_map.get('href')}' missing rel=noopener"
                )

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t == "table" and self.table_depth > 0:
            self.table_depth -= 1
        elif t == "title":
            self.in_title = False
            if self.title_text.strip():
                self.has_title = True
        elif t == "script" and self.in_jsonld:
            self.in_jsonld = False
            self.jsonld_count += 1
            payload = "".join(self.jsonld_buf).strip()
            self.jsonld_buf = []
            if not payload:
                self.errors.append(
                    f"{self.rel}: empty <script type='application/ld+json'> block #{self.jsonld_count}"
                )
            else:
                try:
                    json.loads(payload)
                except json.JSONDecodeError as exc:
                    self.errors.append(
                        f"{self.rel}: invalid JSON-LD block #{self.jsonld_count}: {exc}"
                    )

    def handle_data(self, data: str) -> None:
        if self.in_title:
            self.title_text += data
        if self.in_jsonld:
            self.jsonld_buf.append(data)

    def _check_ref(self, tag: str, attr: str, raw: str) -> None:
        ref = raw.strip()
        if not ref or ref.startswith(("http://", "https://", "mailto:", "javascript:", "data:")):
            return

        path_part, has_hash, frag_raw = ref.partition("#")
        clean = path_part.split("?", 1)[0]
        frag = unquote(frag_raw)

        if not clean:
            target = self.path.resolve()
        else:
            if clean == "/":
                target = (self.root / "index.html").resolve()
            elif clean.startswith("/"):
                target = (self.root / clean.lstrip("/")).resolve()
            else:
                target = (self.path.parent / clean).resolve()
            if not target.exists():
                self.errors.append(
                    f"{self.rel}: broken local {tag}[{attr}] -> '{raw}'"
                )
                return

        if has_hash and frag:
            self.fragment_refs.append((tag, raw, target, frag))


def _page_url(page: Path, root: Path) -> str:
    rel = page.relative_to(root).as_posix()
    if rel == "index.html":
        return f"{SITE_ORIGIN}/"
    return f"{SITE_ORIGIN}/{rel}"


def _validate_headings(rel: Path, headings: list[int], errors: list[str]) -> None:
    h1_count = headings.count(1)
    if h1_count != 1:
        errors.append(f"{rel}: expected exactly 1 <h1> heading, found {h1_count}")
    if not headings:
        return
    if headings[0] != 1:
        errors.append(f"{rel}: first heading is <h{headings[0]}> instead of <h1>")
    for prev, curr in zip(headings, headings[1:]):
        if curr > prev + 1:
            errors.append(f"{rel}: skipped heading level <h{prev}> -> <h{curr}>")


def _validate_robots(root: Path, errors: list[str]) -> None:
    robots_path = root / "robots.txt"
    if not robots_path.exists():
        return
    lines = robots_path.read_text(encoding="utf-8").splitlines()
    sitemaps = [
        line.split(":", 1)[1].strip()
        for line in lines
        if line.strip().lower().startswith("sitemap:")
    ]
    if not any(sitemaps):
        errors.append("robots.txt: missing Sitemap: directive")


def _validate_sitemap(root: Path, indexable_pages: list[Path], errors: list[str]) -> list[str]:
    sitemap_path = root / "sitemap.xml"
    if not sitemap_path.exists():
        return []
    try:
        tree = ET.fromstring(sitemap_path.read_text(encoding="utf-8"))
    except ET.ParseError as exc:
        errors.append(f"sitemap.xml: XML parse error: {exc}")
        return []

    if tree.tag != f"{{{SITEMAP_NS}}}urlset":
        errors.append(f"sitemap.xml: unexpected root element '{tree.tag}'")
        return []

    locs: list[str] = []
    for url_el in tree.findall(f"{{{SITEMAP_NS}}}url"):
        loc_el = url_el.find(f"{{{SITEMAP_NS}}}loc")
        loc_text = (loc_el.text or "").strip() if loc_el is not None else ""
        if loc_text:
            locs.append(loc_text)
        lastmod_el = url_el.find(f"{{{SITEMAP_NS}}}lastmod")
        if lastmod_el is None or not (lastmod_el.text or "").strip():
            errors.append(f"sitemap.xml: missing <lastmod> for '{loc_text or '<unknown>'}'")
        else:
            lm = lastmod_el.text.strip()
            if not _is_valid_iso_date(lm):
                errors.append(
                    f"sitemap.xml: invalid ISO <lastmod> '{lm}' for '{loc_text or '<unknown>'}'"
                )

    loc_set = set(locs)
    for page in indexable_pages:
        expected = _page_url(page, root)
        if expected not in loc_set:
            errors.append(
                f"sitemap.xml: missing indexable page '{page.relative_to(root).as_posix()}' ({expected})"
            )

    if f"{SITE_ORIGIN}/404.html" in loc_set:
        errors.append("sitemap.xml: must not include 404.html")

    return locs


def _validate_feed(root: Path, case_study_pages: list[Path], errors: list[str]) -> int:
    feed_path = root / "feed.xml"
    if not feed_path.exists():
        return 0
    try:
        tree = ET.fromstring(feed_path.read_text(encoding="utf-8"))
    except ET.ParseError as exc:
        errors.append(f"feed.xml: XML parse error: {exc}")
        return 0

    if tree.tag != f"{{{ATOM_NS}}}feed":
        errors.append(f"feed.xml: unexpected root element '{tree.tag}'")
        return 0

    feed_updated = tree.find(f"{{{ATOM_NS}}}updated")
    if feed_updated is None or not _is_valid_rfc3339((feed_updated.text or "").strip()):
        errors.append("feed.xml: missing or invalid RFC 3339 feed <updated> timestamp")

    entries = tree.findall(f"{{{ATOM_NS}}}entry")
    entry_links: list[str] = []
    for idx, entry in enumerate(entries, 1):
        upd = entry.find(f"{{{ATOM_NS}}}updated")
        if upd is None or not _is_valid_rfc3339((upd.text or "").strip()):
            errors.append(f"feed.xml: entry #{idx} missing or invalid RFC 3339 <updated>")
        pub = entry.find(f"{{{ATOM_NS}}}published")
        if pub is not None and not _is_valid_rfc3339((pub.text or "").strip()):
            errors.append(
                f"feed.xml: entry #{idx} invalid RFC 3339 <published> '{(pub.text or '').strip()}'"
            )

        hrefs = [
            link.attrib.get("href", "").strip()
            for link in entry.findall(f"{{{ATOM_NS}}}link")
            if link.attrib.get("href", "").strip()
        ]
        if hrefs:
            entry_links.extend(hrefs)
        else:
            id_el = entry.find(f"{{{ATOM_NS}}}id")
            if id_el is not None and (id_el.text or "").strip():
                entry_links.append(id_el.text.strip())

    link_set = set(entry_links)
    for page in case_study_pages:
        expected = _page_url(page, root)
        if expected not in link_set:
            errors.append(
                f"feed.xml: missing case study '{page.relative_to(root).as_posix()}' ({expected})"
            )

    return len(entries)


def _validate_manifest(root: Path, errors: list[str]) -> int:
    manifest_path = root / "site.webmanifest"
    if not manifest_path.exists():
        return 0
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        errors.append(f"site.webmanifest: invalid JSON: {exc}")
        return 0

    if not isinstance(data, dict):
        errors.append("site.webmanifest: root JSON value must be an object")
        return 0

    for key in ("name", "short_name", "start_url", "display"):
        val = data.get(key)
        if not isinstance(val, str) or not val.strip():
            errors.append(f"site.webmanifest: missing or empty required key '{key}'")

    icons = data.get("icons")
    if not isinstance(icons, list) or not icons:
        errors.append("site.webmanifest: 'icons' must be a non-empty list")
        return 0

    icon_count = 0
    for idx, icon in enumerate(icons, 1):
        if not isinstance(icon, dict) or not isinstance(icon.get("src"), str) or not icon["src"].strip():
            errors.append(f"site.webmanifest: icon #{idx} missing non-empty 'src'")
            continue
        src = icon["src"].strip()
        if not src.startswith(("http://", "https://", "data:")):
            clean = src.split("#", 1)[0].split("?", 1)[0]
            icon_path = (root / clean.lstrip("/")).resolve()
            if not icon_path.exists():
                errors.append(f"site.webmanifest: icon #{idx} src '{src}' does not exist on disk")
                continue
        icon_count += 1

    return icon_count


def verify_root(
    root: Path,
    *,
    required_files: Sequence[str] | None = REQUIRED_FILES,
) -> tuple[list[str], dict[str, int]]:
    root = root.resolve()
    errors: list[str] = []

    if required_files:
        for rel in required_files:
            if not (root / rel).exists():
                errors.append(f"missing required file: {rel}")

    # Enforce zero em dashes across HTML, Markdown, CSS, JS, XML, and manifest files (R-02)
    for ext in ("*.html", "*.md", "*.css", "*.js", "*.xml", "*.webmanifest"):
        for f in sorted(root.rglob(ext)):
            raw = f.read_text(encoding="utf-8")
            if "\u2014" in raw or "&mdash;" in raw:
                errors.append(f"{f.relative_to(root)}: contains forbidden em dash (R-02)")

    html_files = sorted(root.rglob("*.html"))
    indexable_pages = [
        p for p in html_files if p.relative_to(root).as_posix() != "404.html"
    ]
    case_study_dir = root / "case-studies"
    case_study_pages = sorted(case_study_dir.glob("*.html")) if case_study_dir.is_dir() else []

    auditors: list[PageAuditor] = []
    ids_by_page: dict[Path, set[str]] = {}
    total_jsonld = 0

    for page in html_files:
        raw = page.read_text(encoding="utf-8")
        auditor = PageAuditor(page, root=root)
        auditor.feed(raw)
        auditor.close()
        auditors.append(auditor)
        ids_by_page[page.resolve()] = auditor.ids
        total_jsonld += auditor.jsonld_count

        rel = page.relative_to(root)
        if not auditor.has_lang:
            errors.append(f"{rel}: missing <html lang=...>")
        if not auditor.has_title:
            errors.append(f"{rel}: missing non-empty <title>")
        if not auditor.has_viewport:
            errors.append(f"{rel}: missing <meta name=viewport>")
        if not auditor.has_main:
            errors.append(f"{rel}: missing <main> landmark")
        _validate_headings(rel, auditor.headings, errors)

        if rel.as_posix() != "404.html":
            expected_url = _page_url(page, root)
            if not auditor.has_description:
                errors.append(f"{rel}: missing non-empty <meta name=description>")
            if not auditor.has_canonical:
                errors.append(f"{rel}: missing non-empty <link rel=canonical>")
            elif auditor.canonical_href != expected_url:
                errors.append(
                    f"{rel}: canonical href '{auditor.canonical_href}' does not match expected '{expected_url}'"
                )
            if not auditor.has_og_url:
                errors.append(f"{rel}: missing non-empty <meta property='og:url'>")
            elif auditor.og_url != expected_url:
                errors.append(
                    f"{rel}: og:url '{auditor.og_url}' does not match expected '{expected_url}'"
                )
            if not auditor.has_skip_to_main:
                errors.append(f"{rel}: missing skip link <a href='#main'>")
            if not auditor.has_main_id:
                errors.append(f"{rel}: <main> landmark missing id='main'")

        errors.extend(auditor.errors)

    # Validate internal #fragment and file.html#fragment references across parsed pages
    for auditor in auditors:
        for tag, raw_ref, target, frag in auditor.fragment_refs:
            target_ids = ids_by_page.get(target)
            if target_ids is None:
                continue
            if frag not in target_ids:
                errors.append(
                    f"{auditor.rel}: broken fragment {tag}[href] -> '{raw_ref}' "
                    f"(missing id='{frag}' in {target.relative_to(root).as_posix()})"
                )

    _validate_robots(root, errors)
    sitemap_urls = _validate_sitemap(root, indexable_pages, errors)
    feed_entries = _validate_feed(root, case_study_pages, errors)
    manifest_icons = _validate_manifest(root, errors)

    stats = {
        "html_pages": len(html_files),
        "jsonld_blocks": total_jsonld,
        "sitemap_urls": len(sitemap_urls),
        "feed_entries": feed_entries,
        "manifest_icons": manifest_icons,
    }
    return errors, stats


def main() -> int:
    errors, stats = verify_root(ROOT)
    if errors:
        print("Site verification FAILED:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    icon_word = "icon" if stats["manifest_icons"] == 1 else "icons"
    print(
        f"Site verification PASSED ({stats['html_pages']} HTML pages, "
        f"{stats['jsonld_blocks']} JSON-LD blocks, {stats['sitemap_urls']} sitemap URLs, "
        f"{stats['feed_entries']} feed entries, {stats['manifest_icons']} manifest {icon_word}, "
        f"0 broken links, 0 em dashes, 0 errors)."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Static site verification gate for alexander-src.github.io.

Checks:
1. Every HTML file parses cleanly with <html lang>, <title>, viewport meta, and <main>.
2. Every local href/src resolves to a real file in the repository, and every internal
   #fragment or file.html#fragment points to a real id in the target page.
3. No duplicate id attributes within any HTML page.
4. Every non-decorative <img> carries a non-empty alt attribute.
5. Every external target="_blank" link enforces rel="noopener".
6. Every indexable HTML page (excluding 404.html) declares non-empty
   <meta name="description"> and <link rel="canonical">.
7. Every <script type="application/ld+json"> block parses cleanly with json.loads().
8. robots.txt declares Sitemap:, sitemap.xml parses cleanly and lists every indexable
   HTML page, and feed.xml parses cleanly and lists every case-studies/*.html page.
9. Zero em dashes (R-02) across HTML, Markdown, CSS, JS, and XML files.
10. Required core files exist.
"""
from __future__ import annotations

from html.parser import HTMLParser
import json
from pathlib import Path
import sys
from urllib.parse import unquote
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parent.parent
SITE_ORIGIN = "https://alexander-src.github.io"
ATOM_NS = "http://www.w3.org/2005/Atom"
SITEMAP_NS = "http://www.sitemaps.org/schemas/sitemap/0.9"


class PageAuditor(HTMLParser):
    def __init__(self, path: Path) -> None:
        super().__init__()
        self.path = path
        self.rel = path.relative_to(ROOT)
        self.has_title = False
        self.has_viewport = False
        self.has_lang = False
        self.has_main = False
        self.has_description = False
        self.has_canonical = False
        self.canonical_href = ""
        self.in_title = False
        self.title_text = ""
        self.in_jsonld = False
        self.jsonld_buf: list[str] = []
        self.jsonld_count = 0
        self.ids: set[str] = set()
        self.fragment_refs: list[tuple[str, str, Path, str]] = []
        self.errors: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        t = tag.lower()

        elem_id = attr_map.get("id", "").strip()
        if elem_id:
            if elem_id in self.ids:
                self.errors.append(f"{self.rel}: duplicate id '{elem_id}'")
            else:
                self.ids.add(elem_id)

        if t == "html" and attr_map.get("lang", "").strip():
            self.has_lang = True
        elif t == "title":
            self.in_title = True
        elif t == "main":
            self.has_main = True
        elif t == "meta":
            meta_name = attr_map.get("name", "").lower()
            content = attr_map.get("content", "").strip()
            if meta_name == "viewport":
                self.has_viewport = True
                lowered = content.lower()
                if "user-scalable=no" in lowered or "maximum-scale=1" in lowered:
                    self.errors.append(f"{self.rel}: viewport meta blocks zooming")
            elif meta_name == "description" and content:
                self.has_description = True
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
        if t == "title":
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
                target = (ROOT / "index.html").resolve()
            elif clean.startswith("/"):
                target = (ROOT / clean.lstrip("/")).resolve()
            else:
                target = (self.path.parent / clean).resolve()
            if not target.exists():
                self.errors.append(
                    f"{self.rel}: broken local {tag}[{attr}] -> '{raw}'"
                )
                return

        if has_hash and frag:
            self.fragment_refs.append((tag, raw, target, frag))


def _page_url(page: Path) -> str:
    rel = page.relative_to(ROOT).as_posix()
    if rel == "index.html":
        return f"{SITE_ORIGIN}/"
    return f"{SITE_ORIGIN}/{rel}"


def _validate_robots(errors: list[str]) -> None:
    robots_path = ROOT / "robots.txt"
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


def _validate_sitemap(indexable_pages: list[Path], errors: list[str]) -> list[str]:
    sitemap_path = ROOT / "sitemap.xml"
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
        if loc_el is not None and (loc_el.text or "").strip():
            locs.append(loc_el.text.strip())

    loc_set = set(locs)
    for page in indexable_pages:
        expected = _page_url(page)
        if expected not in loc_set:
            errors.append(
                f"sitemap.xml: missing indexable page '{page.relative_to(ROOT).as_posix()}' ({expected})"
            )

    if f"{SITE_ORIGIN}/404.html" in loc_set:
        errors.append("sitemap.xml: must not include 404.html")

    return locs


def _validate_feed(case_study_pages: list[Path], errors: list[str]) -> int:
    feed_path = ROOT / "feed.xml"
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

    entries = tree.findall(f"{{{ATOM_NS}}}entry")
    entry_links: list[str] = []
    for entry in entries:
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
        expected = _page_url(page)
        if expected not in link_set:
            errors.append(
                f"feed.xml: missing case study '{page.relative_to(ROOT).as_posix()}' ({expected})"
            )

    return len(entries)


def main() -> int:
    required = [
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
        "assets/decoder-demo.js",
        "assets/hexyl-flamegraph-comparison.png",
        "case-studies/isa-audit.html",
        "case-studies/perf-and-memory.html",
        "case-studies/guardrails-for-agent-benchmarks.html",
        "case-studies/computer-use-architecture.html",
    ]
    errors: list[str] = []
    for rel in required:
        if not (ROOT / rel).exists():
            errors.append(f"missing required file: {rel}")

    # Enforce zero em dashes across HTML, Markdown, CSS, JS, and XML files (R-02)
    for ext in ("*.html", "*.md", "*.css", "*.js", "*.xml"):
        for f in sorted(ROOT.rglob(ext)):
            raw = f.read_text(encoding="utf-8")
            if "\u2014" in raw or "&mdash;" in raw:
                errors.append(f"{f.relative_to(ROOT)}: contains forbidden em dash (R-02)")

    html_files = sorted(ROOT.rglob("*.html"))
    indexable_pages = [
        p for p in html_files if p.relative_to(ROOT).as_posix() != "404.html"
    ]
    case_study_pages = sorted((ROOT / "case-studies").glob("*.html"))

    auditors: list[PageAuditor] = []
    ids_by_page: dict[Path, set[str]] = {}
    total_jsonld = 0

    for page in html_files:
        raw = page.read_text(encoding="utf-8")
        auditor = PageAuditor(page)
        auditor.feed(raw)
        auditor.close()
        auditors.append(auditor)
        ids_by_page[page.resolve()] = auditor.ids
        total_jsonld += auditor.jsonld_count

        rel = page.relative_to(ROOT)
        if not auditor.has_lang:
            errors.append(f"{rel}: missing <html lang=...>")
        if not auditor.has_title:
            errors.append(f"{rel}: missing non-empty <title>")
        if not auditor.has_viewport:
            errors.append(f"{rel}: missing <meta name=viewport>")
        if not auditor.has_main:
            errors.append(f"{rel}: missing <main> landmark")
        if rel.as_posix() != "404.html":
            if not auditor.has_description:
                errors.append(f"{rel}: missing non-empty <meta name=description>")
            if not auditor.has_canonical:
                errors.append(f"{rel}: missing non-empty <link rel=canonical>")
            elif not auditor.canonical_href.startswith(("https://", "http://")):
                errors.append(
                    f"{rel}: canonical href must be absolute URL ('{auditor.canonical_href}')"
                )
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
                    f"(missing id='{frag}' in {target.relative_to(ROOT).as_posix()})"
                )

    _validate_robots(errors)
    sitemap_urls = _validate_sitemap(indexable_pages, errors)
    feed_entries = _validate_feed(case_study_pages, errors)

    if errors:
        print("Site verification FAILED:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print(
        f"Site verification PASSED ({len(html_files)} HTML pages, "
        f"{total_jsonld} JSON-LD blocks, {len(sitemap_urls)} sitemap URLs, "
        f"{feed_entries} feed entries, 0 broken links, 0 em dashes, 0 errors)."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

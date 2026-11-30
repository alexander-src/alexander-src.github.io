"""Unit tests for scripts/verify_site.py."""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parent.parent
_SPEC = importlib.util.spec_from_file_location(
    "verify_site", REPO_ROOT / "scripts" / "verify_site.py"
)
assert _SPEC is not None and _SPEC.loader is not None
verify_site = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(verify_site)


def _write_minimal_valid_site(root: Path) -> None:
    """Create a minimal valid static site fixture that passes verify_root()."""
    (root / "assets").mkdir(parents=True, exist_ok=True)
    (root / "case-studies").mkdir(parents=True, exist_ok=True)
    (root / "assets" / "favicon.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>\n',
        encoding="utf-8",
    )
    (root / "site.webmanifest").write_text(
        json.dumps(
            {
                "name": "Example Site",
                "short_name": "example",
                "start_url": "/",
                "display": "standalone",
                "icons": [{"src": "/assets/favicon.svg", "sizes": "any", "type": "image/svg+xml"}],
            }
        ),
        encoding="utf-8",
    )
    (root / "robots.txt").write_text(
        "User-agent: *\nAllow: /\nSitemap: https://alexander-src.github.io/sitemap.xml\n",
        encoding="utf-8",
    )
    (root / "sitemap.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        "  <url><loc>https://alexander-src.github.io/</loc><lastmod>2026-11-30</lastmod></url>\n"
        "  <url><loc>https://alexander-src.github.io/case-studies/demo.html</loc><lastmod>2026-11-30</lastmod></url>\n"
        "</urlset>\n",
        encoding="utf-8",
    )
    (root / "feed.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<feed xmlns="http://www.w3.org/2005/Atom">\n'
        "  <id>https://alexander-src.github.io/</id>\n"
        "  <title>Example Feed</title>\n"
        "  <updated>2026-11-30T00:00:00Z</updated>\n"
        "  <entry>\n"
        "    <title>Demo</title>\n"
        '    <link href="https://alexander-src.github.io/case-studies/demo.html" rel="alternate"/>\n'
        "    <id>https://alexander-src.github.io/case-studies/demo.html</id>\n"
        "    <published>2026-11-30T00:00:00Z</published>\n"
        "    <updated>2026-11-30T00:00:00Z</updated>\n"
        "  </entry>\n"
        "</feed>\n",
        encoding="utf-8",
    )
    (root / "index.html").write_text(
        '<!DOCTYPE html>\n<html lang="en">\n<head>\n'
        '  <meta charset="utf-8">\n'
        '  <meta name="viewport" content="width=device-width, initial-scale=1">\n'
        "  <title>Home</title>\n"
        '  <meta name="description" content="Home page description.">\n'
        '  <link rel="canonical" href="https://alexander-src.github.io/">\n'
        '  <meta property="og:url" content="https://alexander-src.github.io/">\n'
        '  <script type="application/ld+json">{"@context":"https://schema.org","@type":"Person"}</script>\n'
        "</head>\n<body>\n"
        '  <a class="skip-link" href="#main">Skip to content</a>\n'
        '  <main id="main"><h1>Home</h1><h2 id="work">Work</h2>'
        '<p><a href="case-studies/demo.html#sec">Demo</a></p></main>\n'
        "</body>\n</html>\n",
        encoding="utf-8",
    )
    (root / "case-studies" / "demo.html").write_text(
        '<!DOCTYPE html>\n<html lang="en">\n<head>\n'
        '  <meta charset="utf-8">\n'
        '  <meta name="viewport" content="width=device-width, initial-scale=1">\n'
        "  <title>Demo</title>\n"
        '  <meta name="description" content="Demo case study.">\n'
        '  <link rel="canonical" href="https://alexander-src.github.io/case-studies/demo.html">\n'
        '  <meta property="og:url" content="https://alexander-src.github.io/case-studies/demo.html">\n'
        "</head>\n<body>\n"
        '  <a class="skip-link" href="#main">Skip to content</a>\n'
        '  <main id="main"><h1>Demo</h1><h2 id="sec">Section</h2>'
        '<table><thead><tr><th scope="col">Metric</th></tr></thead>'
        "<tbody><tr><td>1.0 ms</td></tr></tbody></table></main>\n"
        "</body>\n</html>\n",
        encoding="utf-8",
    )
    (root / "404.html").write_text(
        '<!DOCTYPE html>\n<html lang="en">\n<head>\n'
        '  <meta charset="utf-8">\n'
        '  <meta name="viewport" content="width=device-width, initial-scale=1">\n'
        "  <title>Not found</title>\n"
        "</head>\n<body>\n"
        '  <main id="main"><h1>Page not found</h1></main>\n'
        "</body>\n</html>\n",
        encoding="utf-8",
    )


class VerifySiteTests(unittest.TestCase):
    def test_real_repository_passes_cleanly(self) -> None:
        errors, stats = verify_site.verify_root(REPO_ROOT)
        self.assertEqual(errors, [])
        self.assertGreaterEqual(stats["html_pages"], 11)
        self.assertGreaterEqual(stats["jsonld_blocks"], 9)
        self.assertGreaterEqual(stats["sitemap_urls"], 10)
        self.assertGreaterEqual(stats["feed_entries"], 8)
        self.assertGreaterEqual(stats["manifest_icons"], 1)

    def test_minimal_fixture_passes(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_minimal_valid_site(root)
            errors, stats = verify_site.verify_root(root, required_files=())
            self.assertEqual(errors, [])
            self.assertEqual(stats["html_pages"], 3)
            self.assertEqual(stats["jsonld_blocks"], 1)
            self.assertEqual(stats["sitemap_urls"], 2)
            self.assertEqual(stats["feed_entries"], 1)
            self.assertEqual(stats["manifest_icons"], 1)

    def test_rejects_em_dash_in_html_and_xml(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_minimal_valid_site(root)
            idx = root / "index.html"
            idx.write_text(idx.read_text(encoding="utf-8").replace("Work", "Work \u2014 now"), encoding="utf-8")
            feed = root / "feed.xml"
            feed.write_text(feed.read_text(encoding="utf-8").replace("Demo", "Demo \u2014 1"), encoding="utf-8")
            errors, _ = verify_site.verify_root(root, required_files=())
            self.assertTrue(any("index.html: contains forbidden em dash" in e for e in errors), errors)
            self.assertTrue(any("feed.xml: contains forbidden em dash" in e for e in errors), errors)

    def test_rejects_canonical_and_og_url_mismatch(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_minimal_valid_site(root)
            idx = root / "index.html"
            txt = idx.read_text(encoding="utf-8")
            txt = txt.replace(
                'rel="canonical" href="https://alexander-src.github.io/"',
                'rel="canonical" href="https://alexander-src.github.io/wrong.html"',
            ).replace(
                'property="og:url" content="https://alexander-src.github.io/"',
                'property="og:url" content="https://alexander-src.github.io/other.html"',
            )
            idx.write_text(txt, encoding="utf-8")
            errors, _ = verify_site.verify_root(root, required_files=())
            self.assertTrue(any("canonical href" in e and "does not match expected" in e for e in errors), errors)
            self.assertTrue(any("og:url" in e and "does not match expected" in e for e in errors), errors)

    def test_rejects_skipped_heading_and_multiple_h1(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_minimal_valid_site(root)
            idx = root / "index.html"
            idx.write_text(
                idx.read_text(encoding="utf-8").replace(
                    '<h1>Home</h1><h2 id="work">Work</h2>',
                    '<h1>Home</h1><h1>Extra</h1><h3 id="work">Work</h3>',
                ),
                encoding="utf-8",
            )
            errors, _ = verify_site.verify_root(root, required_files=())
            self.assertTrue(any("expected exactly 1 <h1>" in e for e in errors), errors)
            self.assertTrue(any("skipped heading level <h1> -> <h3>" in e for e in errors), errors)

    def test_rejects_inline_event_handlers_and_inline_styles(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_minimal_valid_site(root)
            idx = root / "index.html"
            idx.write_text(
                idx.read_text(encoding="utf-8").replace(
                    '<h2 id="work">Work</h2>',
                    '<h2 id="work" style="margin:0">Work</h2><button type="button" onclick="alert(1)">Go</button>',
                ),
                encoding="utf-8",
            )
            errors, _ = verify_site.verify_root(root, required_files=())
            self.assertTrue(any("forbidden inline style attribute" in e for e in errors), errors)
            self.assertTrue(any("forbidden inline event handler 'onclick'" in e for e in errors), errors)

    def test_rejects_roleless_aria_label_on_div_and_span(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_minimal_valid_site(root)
            idx = root / "index.html"
            idx.write_text(
                idx.read_text(encoding="utf-8").replace(
                    "<h1>Home</h1>",
                    '<h1>Home</h1><div aria-label="No role"></div><span aria-label="Also bad"></span>',
                ),
                encoding="utf-8",
            )
            errors, _ = verify_site.verify_root(root, required_files=())
            self.assertTrue(any("<div> has aria-label without explicit role" in e for e in errors), errors)
            self.assertTrue(any("<span> has aria-label without explicit role" in e for e in errors), errors)

    def test_rejects_th_without_scope(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_minimal_valid_site(root)
            demo = root / "case-studies" / "demo.html"
            demo.write_text(
                demo.read_text(encoding="utf-8").replace('<th scope="col">', "<th>"),
                encoding="utf-8",
            )
            errors, _ = verify_site.verify_root(root, required_files=())
            self.assertTrue(any("<th> inside <table> missing scope='col' or scope='row'" in e for e in errors), errors)

    def test_rejects_missing_skip_link_and_main_id(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_minimal_valid_site(root)
            idx = root / "index.html"
            idx.write_text(
                idx.read_text(encoding="utf-8")
                .replace('<a class="skip-link" href="#main">Skip to content</a>\n', "")
                .replace('<main id="main">', "<main>"),
                encoding="utf-8",
            )
            errors, _ = verify_site.verify_root(root, required_files=())
            self.assertTrue(any("missing skip link <a href='#main'>" in e for e in errors), errors)
            self.assertTrue(any("<main> landmark missing id='main'" in e for e in errors), errors)

    def test_rejects_broken_local_link_broken_fragment_and_duplicate_id(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_minimal_valid_site(root)
            idx = root / "index.html"
            idx.write_text(
                idx.read_text(encoding="utf-8").replace(
                    '<a href="case-studies/demo.html#sec">Demo</a>',
                    '<a href="case-studies/demo.html#missing">BadFrag</a> '
                    '<a href="does-not-exist.html">Missing</a>'
                    '<p id="work">Dup</p>',
                ),
                encoding="utf-8",
            )
            errors, _ = verify_site.verify_root(root, required_files=())
            self.assertTrue(any("broken fragment" in e and "missing" in e for e in errors), errors)
            self.assertTrue(any("broken local a[href]" in e and "does-not-exist.html" in e for e in errors), errors)
            self.assertTrue(any("duplicate id 'work'" in e for e in errors), errors)

    def test_rejects_malformed_manifest_and_missing_icon(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_minimal_valid_site(root)
            (root / "site.webmanifest").write_text("{not valid json", encoding="utf-8")
            errors, _ = verify_site.verify_root(root, required_files=())
            self.assertTrue(any("site.webmanifest: invalid JSON" in e for e in errors), errors)

            (root / "site.webmanifest").write_text(
                json.dumps(
                    {
                        "name": "Site",
                        "short_name": "site",
                        "start_url": "/",
                        "display": "standalone",
                        "icons": [{"src": "/assets/missing-icon.svg"}],
                    }
                ),
                encoding="utf-8",
            )
            errors, _ = verify_site.verify_root(root, required_files=())
            self.assertTrue(any("missing-icon.svg" in e and "does not exist" in e for e in errors), errors)

    def test_rejects_bad_feed_and_sitemap_dates(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_minimal_valid_site(root)
            feed = root / "feed.xml"
            feed.write_text(
                feed.read_text(encoding="utf-8").replace(
                    "<published>2026-11-30T00:00:00Z</published>",
                    "<published>Nov 30, 2026</published>",
                ),
                encoding="utf-8",
            )
            sm = root / "sitemap.xml"
            sm.write_text(
                sm.read_text(encoding="utf-8").replace(
                    "<lastmod>2026-11-30</lastmod>", "<lastmod>2026-02-31</lastmod>", 1
                ),
                encoding="utf-8",
            )
            errors, _ = verify_site.verify_root(root, required_files=())
            self.assertTrue(any("feed.xml: entry #1 invalid RFC 3339 <published>" in e for e in errors), errors)
            self.assertTrue(any("sitemap.xml: invalid ISO <lastmod>" in e for e in errors), errors)

    def test_rejects_invalid_jsonld(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_minimal_valid_site(root)
            idx = root / "index.html"
            idx.write_text(
                idx.read_text(encoding="utf-8").replace(
                    '{"@context":"https://schema.org","@type":"Person"}',
                    '{"@context": bad}',
                ),
                encoding="utf-8",
            )
            errors, _ = verify_site.verify_root(root, required_files=())
            self.assertTrue(any("invalid JSON-LD block #1" in e for e in errors), errors)

    def test_rejects_missing_img_alt_and_missing_required_file(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            _write_minimal_valid_site(root)
            idx = root / "index.html"
            idx.write_text(
                idx.read_text(encoding="utf-8").replace(
                    "<h1>Home</h1>",
                    '<h1>Home</h1><img src="assets/favicon.svg">',
                ),
                encoding="utf-8",
            )
            errors, _ = verify_site.verify_root(root, required_files=("DESIGN.md",))
            self.assertTrue(any("missing non-empty alt attribute" in e for e in errors), errors)
            self.assertTrue(any("missing required file: DESIGN.md" in e for e in errors), errors)


if __name__ == "__main__":
    unittest.main()

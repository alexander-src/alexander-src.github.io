(function () {
  "use strict";

  var THEME_KEY = "alexander-src-theme";
  var theme = null;

  try {
    var saved = localStorage.getItem(THEME_KEY);
    if (saved === "dark" || saved === "light") {
      theme = saved;
    }
  } catch (_) {
    // Ignore private browsing storage restrictions.
  }

  if (!theme) {
    theme =
      window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
  }

  document.documentElement.setAttribute("data-theme", theme);

  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", theme === "dark" ? "#111111" : "#fcfcfb");
  }
})();

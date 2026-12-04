(() => {
  "use strict";
  const key = "appnest-theme";
  const button = document.getElementById("themeToggle");
  const telegram = window.Telegram?.WebApp;
  const current = () => document.body.dataset.theme || (telegram?.colorScheme === "dark" ? "dark" : telegram?.colorScheme === "light" ? "light" : systemDark() ? "dark" : "light");
  const apply = (theme, persist = false) => {
    if (theme === "dark" || theme === "light") document.body.dataset.theme = theme;
    if (persist) {
      try { localStorage.setItem(key, theme); } catch {}
    }
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) themeColor.content = theme === "dark" ? "#101914" : "#f4f2eb";
    if (button) {
      button.textContent = theme === "dark" ? "☼" : "◐";
      button.setAttribute("aria-label", theme === "dark" ? "Включить светлую тему" : "Включить тёмную тему");
      button.setAttribute("aria-pressed", String(theme === "dark"));
      button.title = theme === "dark" ? "Светлая тема" : "Тёмная тема";
    }
  };
  let saved = "";
  try { saved = localStorage.getItem(key) || ""; } catch {}
  if (saved === "dark" || saved === "light") apply(saved);
  else apply("dark");
  button?.addEventListener("click", () => apply(current() === "dark" ? "light" : "dark", true));
})();
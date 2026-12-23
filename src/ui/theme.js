export const THEME_STORAGE_KEY = "whot-theme";

export function resolveTheme(savedTheme, prefersDark) {
  if (savedTheme === "light" || savedTheme === "dark") {
    return savedTheme;
  }
  return prefersDark ? "dark" : "light";
}

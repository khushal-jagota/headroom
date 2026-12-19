/* Light or dark. Each device keeps its own choice, as Claude, Linear and macOS apps do: System
 * (the default) follows the device's own setting and changes with it; Light and Dark hold.
 * The theme is one attribute, data-theme on <html>, and assets/tokens.css holds both colour sets.
 * index.html sets the attribute before the first paint from the same saved choice, so a page
 * never flashes the other theme. This module keeps it right after that. */

export const APPEARANCE_KEY = "panels.appearance";
export const APPEARANCE_CHOICES = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;
export type AppearanceChoice = (typeof APPEARANCE_CHOICES)[number]["value"];
export type Theme = "light" | "dark";

function stored(): AppearanceChoice {
  try {
    const value = localStorage.getItem(APPEARANCE_KEY);
    if (value === "light" || value === "dark") return value;
  } catch { /* The saved choice is unavailable. */ }
  return "system";
}

const systemDark = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;

export const appearance = $state<{ choice: AppearanceChoice; theme: Theme }>({ choice: "system", theme: "dark" });

function resolve(choice: AppearanceChoice): Theme {
  if (choice !== "system") return choice;
  return systemDark?.matches === false ? "light" : "dark";
}

function apply(): void {
  const theme = resolve(appearance.choice);
  appearance.theme = theme;
  const root = document.documentElement;
  if (root.dataset.theme !== theme) root.dataset.theme = theme;
  // The browser's own bars take the page's ground.
  const ground = getComputedStyle(root).getPropertyValue("--stage-ground").trim();
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta && ground) meta.content = ground;
}

export function setAppearance(choice: AppearanceChoice): void {
  appearance.choice = choice;
  try {
    if (choice === "system") localStorage.removeItem(APPEARANCE_KEY);
    else localStorage.setItem(APPEARANCE_KEY, choice);
  } catch { /* The choice still works this visit. */ }
  apply();
}

/** Starts the theme: the saved choice, then any change of the device's setting or of another tab's choice. */
export function startAppearance(): void {
  appearance.choice = stored();
  apply();
  systemDark?.addEventListener("change", apply);
  window.addEventListener("storage", (event) => {
    if (event.key !== APPEARANCE_KEY && event.key !== null) return;
    appearance.choice = stored();
    apply();
  });
}

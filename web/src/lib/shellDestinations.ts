export type ShellUtility = "review" | "usage" | "vps" | "settings";
export type ShellDestinationDefinition = { key: ShellUtility; label: string; href: string; group: "System" | null };
export const SHELL_DESTINATIONS: readonly ShellDestinationDefinition[] = [
  { key: "review", label: "Review", href: "#/review", group: null },
  { key: "usage", label: "Usage", href: "#/backends", group: "System" },
  { key: "vps", label: "VPS", href: "#/vps", group: "System" },
  { key: "settings", label: "Settings", href: "#/settings", group: "System" }
];

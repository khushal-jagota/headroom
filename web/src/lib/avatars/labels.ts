/** The editor's name for a catalog key: "headphones" is "Headphones". */
export function avatarLabel(key: string): string {
  return key.charAt(0).toUpperCase() + key.slice(1);
}

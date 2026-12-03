/** Recognize the Panels error envelope, never a document from another site. */
export function unavailableFrameFile(href: string, origin: string, contentType: string, body: string): string | null {
  const url = new URL(href);
  if (url.origin !== origin || !url.pathname.startsWith("/files/") || contentType !== "application/json") return null;
  try {
    const value = JSON.parse(body);
    if (typeof value?.error?.code !== "string" || typeof value.error.message !== "string") return null;
    return decodeURIComponent(url.pathname.split("/").at(-1) || "File");
  } catch {
    return null;
  }
}

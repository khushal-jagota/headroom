/** Where an Update press goes. In the Mac app the bundled update page covers the server, its
 *  machines and the Mac app. The web install covers only the server and machines, so a Mac app
 *  whose bridge fails must not fall back to it. */
export type UpdateRoute = "native" | "web" | "bridge_failed";

interface UpdateBridge {
  supportsDesktopUpdate?: () => Promise<boolean>;
  macUpdateAvailable?: () => Promise<boolean>;
}

export async function updateRoute(bridge: UpdateBridge | null | undefined): Promise<UpdateRoute> {
  if (!bridge?.supportsDesktopUpdate && !bridge?.macUpdateAvailable) return "web";
  try {
    return await (bridge.supportsDesktopUpdate?.() ?? bridge.macUpdateAvailable?.()) ? "native" : "web";
  } catch {
    return "bridge_failed";
  }
}

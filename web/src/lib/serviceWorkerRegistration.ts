/* Push notifications and the Notifications settings wait on this worker. The startup module
   loads after the page, so the page `load` event can be over before this runs. The desktop
   app serves the screens from its own `panels:` scheme and shows notifications natively. */
export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator) || location.protocol === "panels:") return;
  const register = () => void navigator.serviceWorker.register("/service-worker.js", { scope: "/" });
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}

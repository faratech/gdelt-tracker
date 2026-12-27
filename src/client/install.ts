import { byId } from "./dom.ts";

/** Prompt only from the install button, when the browser offers the option. */
export function setUpInstall(): void {
  if (!window.isSecureContext || !("serviceWorker" in navigator)) return;
  const button = byId("install-app", HTMLButtonElement);
  window.addEventListener("beforeinstallprompt", (event) => {
    if (!("prompt" in event) || typeof event.prompt !== "function") return;
    event.preventDefault();
    const prompt = event.prompt.bind(event);
    button.hidden = false;
    button.onclick = () => {
      button.hidden = true;
      void prompt();
    };
  });
  window.addEventListener("appinstalled", () => { button.hidden = true; });
  // The first page of news should not wait on the offline reader.
  const register = () => { void navigator.serviceWorker.register("/sw.js").catch(() => {}); };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}

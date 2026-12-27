import { toast } from "./dialogs.ts";
import { byId, h } from "./dom.ts";
import { siteName } from "./parts.ts";
import type { Choice, Outlets } from "./prefs.ts";

/** The menu beside a report, and the list of outlets that were chosen. Returns what opens the menu. */
export function setUpOutlets(outlets: Outlets, onChange: () => void): (button: HTMLElement, domain: string) => void {
  const menu = byId("outlet-menu", HTMLDivElement);
  const popup = byId("outlet-popup", HTMLDialogElement);
  const dialog = byId("outlets-dialog", HTMLDialogElement);
  const list = byId("outlets-list", HTMLDivElement);

  const choose = (domain: string, choice: Choice | null): void => {
    outlets.set(domain, choice);
    onChange();
    const name = siteName(domain);
    toast(choice === "prefer" ? `${name} comes first from now on` : choice === "hide" ? `${name} is hidden. Undo it under Your outlets.` : `${name} is treated like any other outlet`);
  };

  const group = (title: string, choice: Choice, empty: string): Node[] => {
    const domains = outlets.all(choice);
    return [
      h("h3", null, title),
      domains.length === 0
        ? h("p", null, empty)
        : h("ul", null, ...domains.map((domain) => {
            const remove = h("button", { type: "button" }, "Remove");
            remove.setAttribute("aria-label", `Remove ${siteName(domain)}`);
            remove.addEventListener("click", () => {
              choose(domain, null);
              draw();
              dialog.querySelector<HTMLElement>("[data-close]")?.focus();
            });
            return h("li", null, h("span", null, siteName(domain)), remove);
          })),
    ];
  };
  const draw = (): void =>
    list.replaceChildren(
      ...group("Preferred", "prefer", "Preferred outlets supply the headline and summary of a story where they can. Use the three dots beside a report to add one."),
      ...group("Hidden", "hide", "Hidden outlets disappear from the lists, the counts and the globe."),
    );
  byId("outlets", HTMLButtonElement).addEventListener("click", () => {
    draw();
    dialog.showModal();
  });

  menu.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [...menu.querySelectorAll("button")];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  });

  return (button, domain) => {
    const now = outlets.of(domain);
    const name = siteName(domain);
    const item = (label: string, choice: Choice | null): HTMLElement => {
      const element = h("button", { type: "button" }, label);
      element.setAttribute("role", "menuitem");
      element.addEventListener("click", () => {
        popup.close();
        choose(domain, choice);
      });
      return element;
    };
    menu.replaceChildren(now === "prefer" ? item(`Stop preferring ${name}`, null) : item(`Prefer ${name}`, "prefer"), item(`Hide ${name}`, "hide"));
    popup.setAttribute("aria-label", `Options for ${name}`);
    popup.showModal();
    const box = button.getBoundingClientRect();
    popup.style.left = `${Math.max(8, Math.min(box.right - popup.offsetWidth, innerWidth - popup.offsetWidth - 8))}px`;
    popup.style.top = `${Math.max(8, box.bottom + popup.offsetHeight + 8 > innerHeight ? box.top - popup.offsetHeight - 4 : box.bottom + 4)}px`;
    menu.querySelector("button")?.focus();
  };
}

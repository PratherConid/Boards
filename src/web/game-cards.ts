import { button, label } from "./dom.js";

interface Card {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly attention?: boolean;
}

/** Keep a game button alive across reorderings and updates, including between pointer down and up. */
export function renderCards(
  container: HTMLElement, cards: readonly Card[], current: string | undefined,
  open: (id: string) => void, empty?: string,
): void {
  const focused = document.activeElement as HTMLElement | null;
  const restore = container.contains(focused) && focused?.dataset.match;
  if (!cards.length) {
    if (empty && container.textContent !== empty) container.replaceChildren(label("p", empty, "panel-note"));
    return;
  }
  const existing = new Map([...container.querySelectorAll("button")].map(card => [card.dataset.match, card]));
  if (!existing.size) container.replaceChildren();
  cards.forEach(({ id, title, detail, attention }, index) => {
    let card = existing.get(id);
    if (!card) {
      card = button("", () => open(id));
      card.dataset.match = id;
      card.append(label("strong", title), label("span", ""));
    }
    existing.delete(id);
    const description = card.lastElementChild!;
    if (description.textContent !== detail) description.textContent = detail;
    card.classList.toggle("current", current === id);
    if (current === id) card.setAttribute("aria-current", "true");
    else card.removeAttribute("aria-current");
    card.classList.toggle("attention", !!attention);
    const position = container.children.item(index);
    if (position !== card) container.insertBefore(card, position);
  });
  for (const stale of existing.values()) stale.remove();
  if (restore && focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
}

export function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing interface element ${id}.`);
  return found as T;
}

export function button(label: string | HTMLElement, action: () => void, className = ""): HTMLButtonElement {
  const item = document.createElement("button");
  item.type = "button";
  item.className = className;
  item.append(label);
  item.addEventListener("click", action);
  return item;
}

export function label<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, text: string, className = ""): HTMLElementTagNameMap[Tag] {
  const item = document.createElement(tag);
  item.className = className;
  item.textContent = text;
  return item;
}

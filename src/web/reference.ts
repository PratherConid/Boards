import { button, detailRow, label } from "./dom.js";

interface ReferenceGroup {
  readonly title: string;
  readonly note?: string;
  readonly example?: string;
  readonly entries?: readonly (readonly [signature: string, description: string])[];
}

export interface ReferencePage {
  readonly title: string;
  readonly summary?: string;
  readonly intro?: string;
  readonly example?: string;
  readonly groups?: readonly ReferenceGroup[];
  readonly children?: readonly ReferencePage[];
}

/** Each visit remembers a location in the reference tree and a reading position. */
interface Visit {
  readonly path: readonly ReferencePage[];
  top: number;
}

function renderPage(body: HTMLElement, page: ReferencePage, visit: (child: ReferencePage) => void) {
  body.replaceChildren();
  if (page.intro) body.append(label("p", page.intro));
  if (page.example) body.append(label("pre", page.example));
  for (const group of page.groups ?? []) {
    const section = document.createElement("section");
    section.append(label("h3", group.title));
    if (group.note) section.append(label("p", group.note));
    if (group.example) section.append(label("pre", group.example));
    if (group.entries) {
      const list = document.createElement("dl");
      for (const [signature, description] of group.entries) detailRow(list, signature, description);
      section.append(list);
    }
    body.append(section);
  }
  if (page.children) {
    const links = document.createElement("div");
    links.className = "reference-links";
    for (const child of page.children) {
      const link = button(label("strong", child.title), () => visit(child));
      if (child.summary) link.append(label("span", child.summary));
      links.append(link);
    }
    body.append(links);
  }
}

export function installReference(dialog: HTMLDialogElement, home: ReferencePage) {
  const heading = dialog.querySelector("h2")!;
  const body = dialog.querySelector<HTMLElement>(".reference-body")!;
  const history: Visit[] = [{ path: [home], top: 0 }];
  let index = 0;

  function control(name: string, action: () => void) {
    const item = button(name, action);
    item.title = name;
    item.dataset.action = name.toLowerCase();
    const icon = name === "Home" ? "home" : "arrow";
    item.insertAdjacentHTML("afterbegin", `<svg aria-hidden="true"><use href="#${icon}-icon"/></svg>`);
    return item;
  }
  const start = control("Home", () => visit([home]));
  const back = control("Back", () => show(index - 1));
  const forward = control("Forward", () => show(index + 1));
  const up = control("Up", () => visit(history[index].path.slice(0, -1)));
  dialog.querySelector("nav")!.append(start, back, forward, up);

  function visit(path: readonly ReferencePage[]) {
    // A new destination after Back replaces the abandoned forward history.
    history.length = index + 1;
    history.push({ path, top: 0 });
    show(index + 1);
  }

  function show(next: number) {
    history[index].top = body.scrollTop;
    index = next;
    const { path, top } = history[index];
    const page = path.at(-1)!;
    heading.textContent = page.title;
    start.disabled = up.disabled = page === home;
    back.disabled = index === 0;
    forward.disabled = index === history.length - 1;
    renderPage(body, page, child => visit([...path, child]));
    body.scrollTop = top;
    if (dialog.open) body.focus({ preventScroll: true });
  }

  show(0);
  for (const trigger of document.querySelectorAll(`button[aria-controls="${dialog.id}"]`)) {
    trigger.addEventListener("click", () => dialog.showModal());
  }
}

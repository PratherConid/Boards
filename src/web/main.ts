import type { LocalAI } from "./match-access.js";
import { matchFileAccept, readMatchFile, writeMatchFile } from "../match/files.js";
import { MatchSession } from "../match/session.js";
import { withBrowserClegFonts } from "./cleg-files.js";
import { installCommandBar } from "./command-bar.js";
import { button, element, label } from "./dom.js";
import { discoverServer } from "./inference.js";
import { installLayout } from "./layout.js";
import { LocalLibrary } from "./local-library.js";
import { OnlineLobby } from "./lobby.js";
import { Playroom } from "./playroom.js";
import { installSetup } from "./setup.js";

void discoverServer();
const library = new LocalLibrary();
const layout = installLayout();
const playroom = new Playroom(renderLibrary);
const online = new OnlineLobby(playroom, () => openLocal(library.active!), layout.closeGames);

function renderLibrary() {
  const items = library.cards().map(({ id, title, detail }) => {
    const current = playroom.match?.id === id && !playroom.match.online;
    const card = button("", () => { void playroom.run(() => openLocal(id)); }, current ? "current" : "");
    card.append(label("strong", title), label("span", detail));
    if (current) card.setAttribute("aria-current", "true");
    return card;
  });
  element("local-games").replaceChildren(...items);
}

function openLocal(id: string, preserveLink = false) {
  const match = library.open(id);
  online.closeMatch(preserveLink);
  match.activate();
  playroom.open(match);
  layout.closeGames();
}

function addLocal(session: MatchSession, preserveLink = false, ai?: LocalAI) {
  openLocal(library.add(session, ai), preserveLink);
}

const openSetup = installSetup(async request => {
  if (request.mode === "online") {
    await online.create(request);
    return;
  }
  addLocal(new MatchSession(request.config, request.title, undefined, request.clock), false, request.ai);
});
element("new-game").addEventListener("click", () => openSetup(online.isSignedIn, playroom.match?.online ? "online" : "local"));
element("open-help").addEventListener("click", () => element<HTMLDialogElement>("help-dialog").showModal());
const importFile = element<HTMLInputElement>("import-file");
importFile.accept = matchFileAccept();
element("import-game").addEventListener("click", () => importFile.click());
importFile.addEventListener("change", event => {
  void playroom.run(async () => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const source = await file.text();
    addLocal(await withBrowserClegFonts(() => readMatchFile(file.name, source)));
  });
});
element("more-menu").addEventListener("click", event => {
  const extension = (event.target as Element).closest<HTMLButtonElement>("button[data-export-format]")?.dataset.exportFormat;
  if (!extension) return;
  void playroom.run(() => {
    const current = playroom.match;
    if (!current) throw new Error("Open a game to export it.");
    const filename = (current.session.title.replace(/[^a-z0-9]+/ig, "-").replace(/^-|-$/g, "") || "boards-game") + `.${extension}`;
    const source = writeMatchFile(filename, current.session, { players: current.names, pauseClockAt: current.clockTime() });
    const url = URL.createObjectURL(new Blob([source], { type: extension === "json" ? "application/json" : "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
});
element("copy-position").addEventListener("click", () => { void playroom.run(() => {
  const current = playroom.match;
  if (!current || !current.session.game.isDecision(playroom.node)) throw new Error("Choose a playable position.");
  const { clock: _clock, ...record } = current.session.snapshot();
  const copy = MatchSession.fromRecord({
    ...record, title: record.title.slice(0, 73) + " · Copy", head: playroom.node,
  });
  addLocal(copy);
}); });
installCommandBar(playroom);
addLocal(new MatchSession({ game: "chess" }, "Chess"), true);
void online.initialize();

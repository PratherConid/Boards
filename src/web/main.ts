import type { LocalEngines } from "./match-access.js";
import { matchFileAccept, readMatchFile, writeMatchFile } from "../match/files.js";
import { MatchSession } from "../match/session.js";
import { installAiResources } from "./ai-resources.js";
import { withBrowserClegFonts } from "./cleg-files.js";
import { clegReference } from "./cleg-reference/index.js";
import { installCommandBar } from "./command-bar.js";
import { element } from "./dom.js";
import { renderCards } from "./game-cards.js";
import { discoverServer } from "./inference.js";
import { installLayout } from "./layout.js";
import { LocalLibrary } from "./local-library.js";
import { OnlineLobby } from "./lobby.js";
import { Playroom } from "./playroom.js";
import { installReference } from "./reference.js";
import { installSetup } from "./setup.js";

void discoverServer();
const library = new LocalLibrary();
const layout = installLayout();
const playroom = new Playroom(renderLibrary);
const online = new OnlineLobby(playroom, () => returnToLocal(library.active!), layout);

function renderLibrary() {
  const current = playroom.match?.online ? undefined : playroom.match?.id;
  renderCards(element("local-games"), library.cards(), current, id => { void playroom.run(() => openLocal(id)); });
}

function openLocal(id: string, preserveLink = false) {
  returnToLocal(id, preserveLink);
  layout.openBoard();
}

function returnToLocal(id: string, preserveLink = false) {
  const match = library.open(id);
  online.closeMatch(preserveLink);
  match.activate();
  playroom.open(match);
}

function addLocal(session: MatchSession, preserveLink = false, engines?: LocalEngines) {
  openLocal(library.add(session, engines), preserveLink);
}

const openSetup = installSetup(async (request, signal) => {
  if (request.mode === "online") {
    await online.create(request, signal);
    return;
  }
  addLocal(new MatchSession(request.config, request.title, undefined, request.clock), false, request.engines);
});
element("new-game").addEventListener("click", () => {
  layout.cancelOpen();
  openSetup(online.isSignedIn, playroom.match?.online ? "online" : "local");
});
element("open-help").addEventListener("click", () => element<HTMLDialogElement>("help-dialog").showModal());
installReference(element("cleg-reference-dialog"), clegReference);
installAiResources();
const importFile = element<HTMLInputElement>("import-file");
importFile.accept = matchFileAccept();
element("import-game").addEventListener("click", () => importFile.click());
importFile.addEventListener("change", event => {
  void playroom.run(async () => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const current = layout.beginOpen();
    try {
      const source = await file.text();
      const session = await withBrowserClegFonts(() => readMatchFile(file.name, source));
      const id = library.add(session);
      if (current()) openLocal(id);
      else renderLibrary();
    } catch (error) {
      if (current()) throw error;
    }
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
  if (!current || !playroom.canCopy) throw new Error("Choose a playable position to copy.");
  const { clock: _clock, ...record } = current.session.snapshot();
  const copy = MatchSession.fromRecord({
    ...record, title: record.title.slice(0, 73) + " · Copy", head: playroom.node,
  });
  addLocal(copy);
}); });
installCommandBar(playroom);
addLocal(new MatchSession({ game: "chess" }, "Chess"), true);
void online.initialize();

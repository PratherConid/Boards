import type { GameRequest } from "../../games/catalog.js";
import { element } from "../dom.js";

export interface GameSetupSelection {
  readonly config: GameRequest;
  readonly title?: string;
  readonly previewDetail?: string;
}

/** Loading may outlive an edit. Only the dialog can run the synchronous
 * commit that updates dependent fields and selects the game to preview. */
export type SetupCommit = () => GameSetupSelection;

export type GameSetup = {
  readonly fields?: HTMLFieldSetElement;
  /** Place the shared board preview here instead of after all game fields. */
  readonly previewAfter?: HTMLElement;
  begin?(): void;
} & ({ read: SetupCommit } | { prepare(): Promise<SetupCommit> });

export type SetupChanged = (delayMs?: number) => void;
export type InstallGameSetup = (host: HTMLElement, changed: SetupChanged) => GameSetup;

export function mountSetupFields(host: HTMLElement, markup: string): HTMLFieldSetElement {
  const fields = document.createElement("fieldset");
  fields.className = "game-setup-fields";
  fields.hidden = true;
  fields.disabled = true;
  fields.innerHTML = markup;
  host.append(fields);
  return fields;
}

export function setting(id: string): string {
  return element<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(id).value;
}

export function basicSetup(markup: string, readConfig: () => GameRequest): InstallGameSetup {
  return (host, changed) => {
    const fields = mountSetupFields(host, markup);
    fields.addEventListener("change", () => changed());
    return { fields, read: () => ({ config: readConfig() }) };
  };
}

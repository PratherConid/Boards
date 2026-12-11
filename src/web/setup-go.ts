import type { GoConfig, GoOptions } from "../games/go/config.js";
import { goBoardPreset, goRulesPreset } from "../games/go/presets.js";
import { element } from "./dom.js";
import { installGraphEditor } from "./setup-graph-editor.js";
import { installGoSeats } from "./setup-go-seats.js";
import { installGoTurns } from "./setup-go-turns.js";

export function installGoSetup(changed: () => void) {
  const boardPreset = element<HTMLSelectElement>("go-board");
  const rulePreset = element<HTMLSelectElement>("go-preset");
  const ruleField = element<HTMLTextAreaElement>("setup-rules");
  const scoring = element<HTMLSelectElement>("go-scoring");
  const ko = element<HTMLSelectElement>("go-ko");
  const komi = element<HTMLInputElement>("go-komi");
  const forced = element<HTMLInputElement>("go-forced");
  const suicide = element<HTMLInputElement>("go-suicide");
  const plies = element<HTMLInputElement>("go-plies");
  const forbidden = element<HTMLInputElement>("go-forbidden");
  const graphEditor = installGraphEditor(changed);
  const settings = (): GoOptions => {
    const rules = JSON.parse(ruleField.value) as GoOptions;
    if (!rules || Array.isArray(rules) || typeof rules !== "object") throw new Error("Go rules must be a JSON object.");
    return rules;
  };
  const write = (options: GoOptions) => { ruleField.value = JSON.stringify(options, null, 2); };
  const renderTurns = installGoTurns(settings, turns => {
    write({ ...settings(), turns });
    changed();
  });
  const fillControls = (options: GoOptions) => {
    scoring.value = options.scoreRule ?? "area";
    ko.value = options.koRule ?? "situational";
    komi.value = Array.isArray(options.komi) ? options.komi.join(", ") : "";
    forced.checked = options.forcedPassOnly ?? false;
    suicide.checked = options.allowSuicide ?? false;
    plies.value = options.maxPlies?.toString() ?? "";
    forbidden.value = options.forbiddenGroupSize?.toString() ?? "";
  };
  const renderSeats = installGoSeats(settings, options => {
    write(options);
    fillControls(options);
    renderTurns();
    changed();
  });
  const set = <Key extends keyof GoOptions>(field: HTMLElement, key: Key, value: () => GoOptions[Key]) => {
    field.addEventListener("change", () => {
      try {
        write({ ...settings(), [key]: value() });
      } catch (failure) {
        element("setup-error").textContent = (failure as Error).message;
        return;
      }
      changed();
    });
  };
  set(scoring, "scoreRule", () => scoring.value as GoOptions["scoreRule"]);
  set(ko, "koRule", () => ko.value as GoOptions["koRule"]);
  set(komi, "komi", () => {
    if (!komi.value.trim()) return undefined;
    const parts = komi.value.split(",").map(part => part.trim());
    return parts.map(part => part ? Number(part) : NaN);
  });
  set(forced, "forcedPassOnly", () => forced.checked);
  set(suicide, "allowSuicide", () => suicide.checked);
  set(plies, "maxPlies", () => plies.value === "" ? undefined : plies.valueAsNumber);
  set(forbidden, "forbiddenGroupSize", () => forbidden.value === "" ? undefined : forbidden.valueAsNumber);
  ruleField.addEventListener("change", () => {
    try { fillControls(settings()); }
    catch { /* The preview reports invalid rules. */ }
    renderSeats();
    renderTurns();
    changed();
  });
  const loadPreset = () => {
    const rules = goRulesPreset(rulePreset.value);
    write(rules);
    fillControls(rules);
    renderSeats();
    renderTurns();
    changed();
  };
  rulePreset.addEventListener("change", loadPreset);
  boardPreset.addEventListener("change", () => {
    const custom = boardPreset.value === "custom";
    element("graph-editor").hidden = !custom;
    if (custom) graphEditor.initialize(goBoardPreset("custom"));
    changed();
  });
  return {
    initialize: loadPreset,
    read: (): GoConfig => ({
      ...settings(),
      board: boardPreset.value === "custom" ? graphEditor.read() : goBoardPreset(boardPreset.value),
    }),
    title: () => `${rulePreset.selectedOptions[0].text} · ${boardPreset.selectedOptions[0].text}`,
  };
}

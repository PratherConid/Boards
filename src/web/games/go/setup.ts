import type { GoOptions } from "../../../games/go/config.js";
import { goRulesPreset } from "../../../games/go/presets.js";
import { element } from "../../dom.js";
import { mountSetupFields, type InstallGameSetup } from "../setup-fields.js";
import { installBoardConstructor } from "../shared/cleg-constructor.js";
import { fields as markup } from "./setup-fields.js";
import { installGoSeats } from "./setup-seats.js";
import { installGoTurns } from "./setup-turns.js";

export const installGoSetup: InstallGameSetup = (host, changed) => {
  const fields = mountSetupFields(host, markup);
  const rulePreset = element<HTMLSelectElement>("go-preset");
  const ruleField = element<HTMLTextAreaElement>("setup-rules");
  const scoring = element<HTMLSelectElement>("go-scoring");
  const ko = element<HTMLSelectElement>("go-ko");
  const komi = element<HTMLInputElement>("go-komi");
  const forced = element<HTMLInputElement>("go-forced");
  const suicide = element<HTMLInputElement>("go-suicide");
  const plies = element<HTMLInputElement>("go-plies");
  const forbidden = element<HTMLInputElement>("go-forbidden");
  const editor = installBoardConstructor(fields, { game: "go", preset: "rect_9_9", source: "rectB(9, 9);" }, changed);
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
  };
  rulePreset.addEventListener("change", () => {
    loadPreset();
    changed();
  });
  loadPreset();
  return {
    fields,
    begin: editor.begin,
    async read() {
      const { board } = await editor.read();
      const rules = settings();
      const title = `${rulePreset.selectedOptions[0].text} · ${editor.title()}`;
      return { config: { game: "go", rules: { ...rules, board } }, title };
    },
  };
};

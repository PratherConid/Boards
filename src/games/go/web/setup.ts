import { goBoardDefaults, type GoOptions } from "../config.js";
import { goRulePresets } from "../presets.js";
import { resizeGoSeats } from "../setup-options.js";
import { element } from "../../../web/dom.js";
import { mountSetupFields, type InstallGameSetup } from "../../../web/setup/fields.js";
import { installBoardConstructor } from "../../../web/setup/cleg-constructor.js";
import { fields as markup } from "./setup-fields.js";
import { installGoStones } from "./setup-stones.js";
import { installGoTurns } from "./setup-turns.js";

export const installGoSetup: InstallGameSetup = (host, changed) => {
  const fields = mountSetupFields(host, markup);
  const rulePreset = element<HTMLSelectElement>("go-preset");
  rulePreset.append(...Object.entries(goRulePresets).map(([id, preset]) => new Option(preset.label, id)));
  const ruleField = element<HTMLTextAreaElement>("setup-rules");
  const ko = element<HTMLSelectElement>("go-ko");
  const komi = element<HTMLInputElement>("go-komi");
  const seatCount = element<HTMLInputElement>("go-seat-count");
  const forced = element<HTMLInputElement>("go-forced");
  const suicide = element<HTMLInputElement>("go-suicide");
  const plies = element<HTMLInputElement>("go-plies");
  const editor = installBoardConstructor(fields, { game: "go", ...goBoardDefaults }, changed);
  const settings = (): GoOptions => {
    const rules = JSON.parse(ruleField.value) as GoOptions;
    if (!rules || Array.isArray(rules) || typeof rules !== "object") throw new Error("Go rules must be a JSON object.");
    if (!Array.isArray(rules.scoring)) throw new Error("Go rules need scoring weights for each color.");
    return rules;
  };
  const write = (options: GoOptions) => { ruleField.value = JSON.stringify(options, null, 2); };
  const renderTurns = installGoTurns(settings, turns => {
    write({ ...settings(), turns });
    changed();
  });
  const fillControls = (options: GoOptions) => {
    seatCount.value = options.seatCount?.toString() ?? "";
    seatCount.setCustomValidity("");
    ko.value = options.koRule ?? "situational";
    komi.value = Array.isArray(options.komi) ? options.komi.join(", ") : "";
    forced.checked = options.forcedPassOnly ?? false;
    suicide.checked = options.allowSuicide ?? false;
    plies.value = options.maxPlies?.toString() ?? "";
  };
  const stones = installGoStones(settings, (options, colorsChanged) => {
    write(options);
    if (colorsChanged) renderTurns();
    changed();
  });
  const refreshRules = () => {
    try { fillControls(settings()); }
    catch { /* The preview reports invalid rules. */ }
    stones.render();
    renderTurns();
    changed();
  };
  seatCount.addEventListener("change", () => {
    try {
      write(resizeGoSeats(settings(), seatCount.valueAsNumber));
    } catch (failure) {
      seatCount.setCustomValidity((failure as Error).message);
      changed();
      return;
    }
    refreshRules();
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
  set(ko, "koRule", () => ko.value as GoOptions["koRule"]);
  set(komi, "komi", () => {
    if (!komi.value.trim()) return undefined;
    const parts = komi.value.split(",").map(part => part.trim());
    return parts.map(part => part ? Number(part) : NaN);
  });
  set(forced, "forcedPassOnly", () => forced.checked);
  set(suicide, "allowSuicide", () => suicide.checked);
  set(plies, "maxPlies", () => plies.value === "" ? undefined : plies.valueAsNumber);
  ruleField.addEventListener("change", refreshRules);
  const presetOptions = () => stones.fromPreset(goRulePresets[rulePreset.value]);
  rulePreset.addEventListener("change", () => {
    write(presetOptions());
    refreshRules();
  });
  const initial = presetOptions();
  write(initial);
  fillControls(initial);
  return {
    fields,
    previewAfter: editor.programField,
    begin: editor.begin,
    prepare: editor.withBoard(({ board, source, seed, title: boardTitle }) => {
      const invalid = fields.querySelector<HTMLInputElement>("input:invalid");
      if (invalid) throw new Error(invalid.validationMessage);
      const rules = settings();
      const title = `${rulePreset.selectedOptions[0].text} · ${boardTitle}`;
      return { config: { game: "go", rules: { ...rules, board, cleg: { source, seed } } }, title };
    }),
  };
};

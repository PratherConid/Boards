import { element, label } from "../../../web/dom.js";
import type { GoRuleSettings } from "../config.js";
import { presetOwners, type GoRulePreset } from "../presets.js";
import { generateScoring, type ScoringMethod } from "../scoring.js";
import { seatTable } from "./scoring.js";
import { stoneMarker } from "./stone.js";

const scoringMethods: Record<ScoringMethod, string> = {
  area: "Area", territory: "Territory", stone: "Stone only",
  territoryonly: "Territory only", captureonly: "Capture only",
};

function ownershipTable({ stones, seatCount }: Pick<GoRuleSettings, "stones" | "seatCount">, owners: boolean[][]) {
  const table = seatTable("Stone owners", "Color", seatCount);
  const body = table.createTBody();
  owners.forEach((seats, color) => {
    const row = body.insertRow();
    const heading = label("th", "");
    heading.scope = "row";
    heading.append(stoneMarker(stones, color + 1));
    row.append(heading);
    for (let seat = 0; seat < seatCount; seat++) {
      const check = document.createElement("input");
      check.type = "checkbox";
      check.setAttribute("aria-label", `Seat ${seat + 1} owns color ${color + 1}`);
      check.checked = seats[seat];
      check.onchange = () => { seats[seat] = check.checked; };
      const target = label("label", "");
      target.append(check);
      row.insertCell().append(target);
    }
  });
  return table;
}

/** Ownership is a setup draft. Custom coefficients cannot be inverted into owners. */
export function installScoringGenerator() {
  const section = element<HTMLDetailsElement>("go-scoring-generator");
  const method = element<HTMLSelectElement>("go-scoring-method");
  const table = element("go-owners");
  let owners: boolean[][] = [];
  for (const [key, name] of Object.entries(scoringMethods)) method.add(new Option(name, key));

  function generate(rules: GoRuleSettings) {
    return generateScoring(rules, owners, method.value as ScoringMethod);
  }

  function fromPreset(preset: GoRulePreset) {
    owners = presetOwners(preset);
    return generate(preset.rules);
  }

  function refresh({ stones, seatCount }: GoRuleSettings) {
    owners = stones.map((_, color) =>
      Array.from({ length: seatCount }, (_, seat) => owners[color]?.[seat] ?? false));
    const render = () => {
      if (section.open) table.replaceChildren(ownershipTable({ stones, seatCount }, owners));
      else table.replaceChildren();
    };
    section.ontoggle = render;
    render();
  }

  return { fromPreset, generate, refresh, remove: (index: number) => owners.splice(index, 1) };
}

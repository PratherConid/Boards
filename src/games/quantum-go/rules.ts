import { engineRules } from "../../engine/adapter.js";
import { standardGo } from "../go/config.js";

export interface QuantumGoGameConfig {
  readonly game: "quantum-go";
  readonly size?: number;
  readonly maxWorlds?: number;
}

export const quantumDefaults = { size: 9, maxWorlds: 128 } as const;

export function quantumRules(size: number = quantumDefaults.size, maxWorlds: number = quantumDefaults.maxWorlds) {
  const rules = standardGo(size);
  return engineRules({ game: "quantum-go", size, maxWorlds, rules });
}

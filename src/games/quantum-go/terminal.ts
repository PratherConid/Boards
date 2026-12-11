import type { QuantumGoGameConfig } from "./rules.js";

export function startQuantumGo(size?: string): QuantumGoGameConfig {
  return { game: "quantum-go", ...(size && { size: Number(size) }) };
}

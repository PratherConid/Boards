import { pass, vertices, type ActionId, type Move, type MoveChoice, type VertexList } from "../../core/move.js";

export type QuantumChoice = MoveChoice<Move<{ sites: VertexList }> | typeof pass>;

function combinations(size: number, selections: number): number {
  if (selections > size || selections < 0) return 0;
  if (selections === 0) return 1;
  if (selections === 1) return size;
  return size * (size - 1) / 2;
}

export function quantumInputChoices(
  eligible: ReadonlySet<number>, used: readonly (readonly number[])[], prefix: readonly ActionId[], label: (id: number) => string,
): { next: readonly ActionId[]; complete?: QuantumChoice } {
  if (prefix.length > 3 || new Set(prefix).size !== prefix.length || prefix.some(id => !eligible.has(id))) return { next: [] };
  const relevant = used.filter(sites => sites.every(id => eligible.has(id)));
  const complete = prefix.length === 0 ? { move: pass, selections: [], label: "Pass" }
    : prefix.length >= 2 && !relevant.some(sites => sites.length === prefix.length && prefix.every(id => sites.includes(id)))
      ? selectedSites(prefix, label) : undefined;
  const next = prefix.length >= 3 ? [] : [...eligible].filter(id => {
    if (prefix.includes(id)) return false;
    const extended = [...prefix, id];
    const remaining = eligible.size - extended.length;
    return [2, 3].some(size => combinations(remaining, size - extended.length)
      > relevant.filter(sites => sites.length === size && extended.every(site => sites.includes(site))).length);
  });
  return { complete, next };
}

function selectedSites(prefix: readonly number[], label: (id: number) => string): QuantumChoice {
  const sites = [...prefix].sort((a, b) => a - b);
  return { move: { fields: { sites: vertices(...sites) } }, selections: sites, label: sites.map(label).join(" / ") };
}

export function encodeQuantum(move: Move): readonly ActionId[] {
  const sites = move.fields.sites;
  return sites?.kind === "vertices" ? sites.ids : [];
}

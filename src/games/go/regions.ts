export interface Group {
  readonly stone: number;
  readonly members: readonly number[];
  readonly liberties: ReadonlySet<number>;
  readonly opposing: ReadonlySet<number>;
}

export function regions(stones: readonly number[], neighbors: readonly (readonly number[])[]) {
  const seen = new Set<number>();
  return stones.flatMap((color, first) => {
    if (seen.has(first)) return [];
    const members = [first];
    const border = new Set<number>();
    seen.add(first);
    for (let i = 0; i < members.length; i++) {
      for (const node of neighbors[members[i]]) {
        if (stones[node] !== color) border.add(node);
        else if (!seen.has(node)) {
          seen.add(node);
          members.push(node);
        }
      }
    }
    return [{ color, members, border }];
  });
}

export function stoneGroups(
  stones: readonly number[], neighbors: readonly (readonly number[])[], friendly: ReadonlySet<number>,
): { groups: Group[]; at: (Group | undefined)[] } {
  const at: (Group | undefined)[] = [];
  const groups = regions(stones, neighbors).filter(region => region.color !== 0).map(region => {
    const liberties = new Set<number>();
    const opposing = new Set<number>();
    for (const node of region.border) {
      if (stones[node] === 0 || friendly.has(stones[node])) liberties.add(node);
      else opposing.add(node);
    }
    const group: Group = { stone: region.color, members: region.members, liberties, opposing };
    for (const node of region.members) at[node] = group;
    return group;
  });
  return { groups, at };
}

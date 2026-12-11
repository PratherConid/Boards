export interface SgfNode {
  readonly parent: number | null;
  readonly properties: ReadonlyMap<string, readonly string[]>;
  readonly children: number[];
}

interface Frame {
  last: number | null;
  hasNode: boolean;
  branching: boolean;
}

export function readSgfTree(input: string): readonly SgfNode[] {
  const text = input.trim();
  const stack: Frame[] = [];
  const nodes: SgfNode[] = [];
  let cursor = 0;

  function whitespace() {
    while (cursor < text.length && /\s/.test(text[cursor])) cursor++;
  }

  function value(): string {
    cursor++;
    let result = "";
    while (cursor < text.length) {
      const char = text[cursor++];
      if (char === "]") return result;
      if (char !== "\\") { result += char; continue; }
      const escaped = text[cursor++];
      if (escaped === "\r" || escaped === "\n") {
        if ((escaped === "\r" && text[cursor] === "\n") || (escaped === "\n" && text[cursor] === "\r")) cursor++;
      } else if (escaped !== undefined) result += escaped;
    }
    throw new Error("An SGF property value is missing its closing bracket.");
  }

  function properties(): Map<string, string[]> {
    const result = new Map<string, string[]>();
    whitespace();
    const identifier = /[A-Z][A-Za-z]*/y;
    while (cursor < text.length) {
      identifier.lastIndex = cursor;
      const match = identifier.exec(text);
      if (!match) break;
      cursor = identifier.lastIndex;
      const key = match[0].replace(/[a-z]/g, "");
      if (result.has(key)) throw new Error(`Duplicate SGF property ${key}.`);
      whitespace();
      const values: string[] = [];
      while (text[cursor] === "[") { values.push(value()); whitespace(); }
      if (!values.length) throw new Error(`SGF property ${key} needs a value.`);
      result.set(key, values);
    }
    return result;
  }

  while (cursor < text.length) {
    whitespace();
    const frame = stack.at(-1);
    const char = text[cursor++];
    if (char === "(") {
      if (!frame && nodes.length) throw new Error("Import one SGF game tree at a time.");
      if (frame && !frame.hasNode) throw new Error("An SGF variation needs a parent node.");
      if (frame) frame.branching = true;
      stack.push({ last: frame?.last ?? null, hasNode: false, branching: false });
    } else if (char === ")") {
      if (!frame?.hasNode) throw new Error("Invalid SGF game tree.");
      stack.pop();
    } else if (char === ";") {
      if (!frame || frame.branching) throw new Error("An SGF sequence cannot continue after its variations.");
      const id = nodes.length;
      nodes.push({ parent: frame.last, properties: properties(), children: [] });
      if (frame.last !== null) nodes[frame.last].children.push(id);
      frame.last = id;
      frame.hasNode = true;
    } else {
      throw new Error(`Unexpected token in the SGF game tree near character ${cursor}.`);
    }
  }
  if (!nodes.length || stack.length) throw new Error("The SGF game tree is empty or unfinished.");
  return nodes;
}

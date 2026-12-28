/** A layered layout for `flow` graphs. Works on sizes only; no DOM. */
export interface LayoutNode {
  /** Extent along the layer and across the layers. */
  breadth: number;
  depth: number;
}
export interface LayoutEdge {
  from: number;
  to: number;
  /** Size of the label, or 0. */
  breadth: number;
  depth: number;
}
export interface Layout {
  /** Centres: `along` the layer and `across` the layers. */
  nodes: { along: number; across: number }[];
  /** Points from the source to the target, in the same coordinates; empty for a loop. */
  edges: { along: number; across: number }[][];
  /** Places reserved for labels. */
  labels: ({ along: number; across: number } | null)[];
  breadth: number;
  depth: number;
}
interface Cell {
  /** A node index, or -1 for a point where an edge passes a layer. */
  node: number;
  breadth: number;
  depth: number;
  layer: number;
  along: number;
  up: Cell[];
  down: Cell[];
}

export function layout(
  nodes: readonly LayoutNode[],
  edges: readonly LayoutEdge[],
  gapAlong: number,
  gapAcross: number,
): Layout {
  const count = nodes.length;
  // 1. Edges that close a cycle are turned round for the layering.
  const out: number[][] = nodes.map(() => []);
  edges.forEach(({ from, to }, k) => {
    if (from !== to) out[from]!.push(k);
  });
  const state = new Uint8Array(count);
  const turned = new Set<number>();
  const visit = (start: number) => {
    const stack: [number, number][] = [[start, 0]];
    state[start] = 1;
    while (stack.length) {
      const top = stack.at(-1)!;
      const k = out[top[0]]![top[1]++];
      if (k === undefined) {
        state[top[0]] = 2;
        stack.pop();
        continue;
      }
      const { to } = edges[k]!;
      if (state[to] === 1) turned.add(k);
      else if (state[to] === 0) {
        state[to] = 1;
        stack.push([to, 0]);
      }
    }
  };
  const incoming = new Set(edges.filter(({ from, to }) => from !== to).map(({ to }) => to));
  for (let n = 0; n < count; n++) if (!incoming.has(n) && !state[n]) visit(n);
  for (let n = 0; n < count; n++) if (!state[n]) visit(n);
  const links = edges.map(
    ({ from, to }, k) => (turned.has(k) ? [to, from] : [from, to]) as [number, number],
  );

  // 2. Layers by longest path; then nodes without predecessors move next to their successors.
  const layer = new Int32Array(count);
  for (let round = 0; round < count; round++) {
    let changed = false;
    links.forEach(([a, b]) => {
      if (a !== b && layer[b]! < layer[a]! + 1) {
        layer[b] = layer[a]! + 1;
        changed = true;
      }
    });
    if (!changed) break;
  }
  const targets = new Set(links.filter(([a, b]) => a !== b).map(([, b]) => b));
  for (let n = 0; n < count; n++) {
    const next = links.filter(([a, b]) => a === n && b !== n).map(([, b]) => layer[b]!);
    if (!targets.has(n) && next.length) layer[n] = Math.min(...next) - 1;
  }

  // 3. Long edges get a cell in every layer that they pass.
  const depth = Math.max(0, ...layer) + 1;
  const layers: Cell[][] = Array.from({ length: depth }, () => []);
  const cell = (node: number, at: number, breadth: number, size: number): Cell => {
    const made: Cell = { node, breadth, depth: size, layer: at, along: 0, up: [], down: [] };
    layers[at]!.push(made);
    return made;
  };
  const cells = nodes.map(({ breadth, depth: size }, n) => cell(n, layer[n]!, breadth, size));
  const chains = links.map(([a, b], k): Cell[] => {
    if (a === b) return [];
    const chain = [cells[a]!];
    for (let at = layer[a]! + 1; at < layer[b]!; at++)
      chain.push(cell(-1, at, Math.min(24, edges[k]!.breadth + 8), 0));
    chain.push(cells[b]!);
    for (let n = 1; n < chain.length; n++) {
      chain[n - 1]!.down.push(chain[n]!);
      chain[n]!.up.push(chain[n - 1]!);
    }
    return chain;
  });

  // 4. Order within the layers: barycentres, keeping the best order that was seen.
  const position = new Map<Cell, number>();
  const number = () => layers.forEach((list) => list.forEach((c, n) => position.set(c, n)));
  const crossings = () => {
    let total = 0;
    for (const list of layers) {
      const ends = list.flatMap((c, n) => c.down.map((d) => [n, position.get(d)!] as const));
      for (let i = 0; i < ends.length; i++)
        for (let j = i + 1; j < ends.length; j++)
          if ((ends[i]![0] - ends[j]![0]) * (ends[i]![1] - ends[j]![1]) < 0) total++;
    }
    return total;
  };
  number();
  let best = layers.map((list) => [...list]);
  let fewest = crossings();
  for (let round = 0; round < 12 && fewest; round++) {
    const down = round % 2 === 0;
    for (const list of down ? layers : [...layers].reverse()) {
      const weight = new Map(
        list.map((c) => {
          const near = down ? c.up : c.down;
          const mean = near.reduce((sum, d) => sum + position.get(d)!, 0) / near.length;
          return [c, near.length ? mean : position.get(c)!];
        }),
      );
      list.sort((a, b) => weight.get(a)! - weight.get(b)! || position.get(a)! - position.get(b)!);
      list.forEach((c, n) => position.set(c, n));
    }
    const now = crossings();
    if (now < fewest) {
      fewest = now;
      best = layers.map((list) => [...list]);
    }
  }
  best.forEach((list, n) => (layers[n] = list));

  // 5. Coordinates along the layers: pull toward the neighbours, push apart where too close.
  const space = (a: Cell, b: Cell) =>
    (a.breadth + b.breadth) / 2 + (a.node < 0 || b.node < 0 ? gapAlong * 0.7 : gapAlong);
  for (const list of layers) {
    let at = 0;
    list.forEach((c, n) => {
      at += n ? space(list[n - 1]!, c) : 0;
      c.along = at;
    });
    list.forEach((c) => (c.along -= at / 2));
  }
  const settle = (list: Cell[], wish: Map<Cell, number>) => {
    // Blocks of touching cells take the mean of their wishes.
    const blocks: { cells: Cell[]; offsets: number[]; at: number }[] = [];
    for (const c of list) {
      let block = { cells: [c], offsets: [0], at: wish.get(c)! };
      while (blocks.length) {
        const before = blocks.at(-1)!;
        const distance = space(before.cells.at(-1)!, block.cells[0]!);
        const end = before.at + before.offsets.at(-1)!;
        if (block.at - end >= distance) break;
        blocks.pop();
        const shift = before.offsets.at(-1)! + distance;
        const joined = {
          cells: [...before.cells, ...block.cells],
          offsets: [...before.offsets, ...block.offsets.map((offset) => offset + shift)],
          at: 0,
        };
        joined.at =
          joined.cells.reduce((sum, d, n) => sum + wish.get(d)! - joined.offsets[n]!, 0) /
          joined.cells.length;
        block = joined;
      }
      blocks.push(block);
    }
    for (const { cells: members, offsets, at } of blocks)
      members.forEach((c, n) => (c.along = at + offsets[n]!));
  };
  for (let round = 0; round < 16; round++) {
    const down = round % 2 === 0;
    for (const list of down ? layers : [...layers].reverse()) {
      const wish = new Map(
        list.map((c) => {
          const near = round < 12 ? (down ? c.up : c.down) : [...c.up, ...c.down];
          // Points of long edges are pulled straight.
          const mean = near.reduce((sum, d) => sum + d.along, 0) / near.length;
          return [c, near.length ? mean : c.along];
        }),
      );
      settle(list, wish);
    }
  }

  // 6. Coordinates across the layers.
  const across: number[] = [];
  let at = 0;
  layers.forEach((list, n) => {
    const size = Math.max(0, ...list.map((c) => c.depth));
    const labelled = Math.max(
      0,
      ...edges
        .filter(
          (_, k) =>
            links[k]![0] !== links[k]![1] &&
            Math.min(layer[links[k]![0]]!, layer[links[k]![1]]!) === n,
        )
        .map((edge) => edge.depth),
    );
    across.push(at + size / 2);
    at += size + (n < depth - 1 ? gapAcross + (labelled ? labelled : 0) : 0);
  });
  const all = layers.flat();
  const low = Math.min(...all.map((c) => c.along - c.breadth / 2));
  const high = Math.max(...all.map((c) => c.along + c.breadth / 2));
  const place = (c: Cell) => ({ along: c.along - low, across: across[c.layer]! });
  const labels = edges.map(({ breadth }, k) => {
    const chain = chains[k]!;
    if (!breadth || !chain.length) return null;
    const middle = Math.max(0, Math.floor((chain.length - 2) / 2));
    const [a, b] = [place(chain[middle]!), place(chain[middle + 1]!)];
    const from = a.across + layerDepth(layers[chain[middle]!.layer]!) / 2;
    const to = b.across - layerDepth(layers[chain[middle + 1]!.layer]!) / 2;
    return { along: (a.along + b.along) / 2, across: (from + to) / 2 };
  });
  return {
    nodes: cells.map(place),
    edges: chains.map((chain, k) => {
      const points = chain.map(place);
      return turned.has(k) ? points.reverse() : points;
    }),
    labels,
    breadth: high - low,
    depth: at,
  };
}
const layerDepth = (list: Cell[]) => Math.max(0, ...list.map((c) => c.depth));

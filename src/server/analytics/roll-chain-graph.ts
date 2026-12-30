/** A directed roll link between two strategies, carrying its own payload. */
export interface RollEdge<T> {
  from: string;
  to: string;
  data: T;
}

export interface OrderedComponent<T> {
  /** Strategy ids in roll order: a strategy never precedes one it was rolled from. */
  nodes: string[];
  /** Kept edges, ordered by the position of their target and then their source. */
  edges: RollEdge<T>[];
  /** True when a loop forced at least one edge to be ignored. */
  cycleBroken: boolean;
}

function uniqueEdges<T>(edges: readonly RollEdge<T>[]): RollEdge<T>[] {
  const seen = new Set<string>();
  return edges.filter((edge) => {
    const key = JSON.stringify([edge.from, edge.to]);
    if (edge.from === edge.to || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Groups node ids that are joined by any edge, ignoring direction. */
function components<T>(edges: readonly RollEdge<T>[]): string[][] {
  const neighbours = new Map<string, string[]>();
  const join = (a: string, b: string) =>
    neighbours.set(a, [...(neighbours.get(a) ?? []), b]);
  for (const edge of edges) {
    join(edge.from, edge.to);
    join(edge.to, edge.from);
  }
  const visited = new Set<string>();
  const groups: string[][] = [];
  for (const start of neighbours.keys()) {
    if (visited.has(start)) continue;
    visited.add(start);
    const group: string[] = [];
    const stack = [start];
    for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
      group.push(id);
      for (const next of neighbours.get(id) ?? []) {
        if (visited.has(next)) continue;
        visited.add(next);
        stack.push(next);
      }
    }
    groups.push(group);
  }
  return groups;
}

function orderComponent<T>(
  group: readonly string[],
  edges: readonly RollEdge<T>[],
  compare: (a: string, b: string) => number,
): OrderedComponent<T> {
  const remaining = new Set(group);
  let kept = edges.filter((edge) => remaining.has(edge.from));
  const nodes: string[] = [];
  let cycleBroken = false;
  while (remaining.size > 0) {
    const blocked = new Set(
      kept.filter((edge) => remaining.has(edge.from)).map((edge) => edge.to),
    );
    const ready = [...remaining].filter((id) => !blocked.has(id));
    const next = [...(ready.length ? ready : remaining)].sort(compare)[0];
    if (next === undefined) break;
    if (ready.length === 0) {
      // Every remaining strategy is rolled from another: a loop. Start at the
      // earliest one and ignore the links that lead back into it.
      cycleBroken = true;
      kept = kept.filter(
        (edge) => !(edge.to === next && remaining.has(edge.from)),
      );
    }
    nodes.push(next);
    remaining.delete(next);
  }
  const position = new Map(nodes.map((id, index) => [id, index]));
  const at = (id: string) => position.get(id) ?? 0;
  return {
    nodes,
    edges: [...kept].sort(
      (a, b) => at(a.to) - at(b.to) || at(a.from) - at(b.from),
    ),
    cycleBroken,
  };
}

/**
 * Splits roll edges into connected chains and orders each one. Branches (one
 * strategy rolled into several, or several into one) stay in a single chain;
 * loops are broken deterministically at the earliest strategy.
 */
export function orderRollGraph<T>(
  input: readonly RollEdge<T>[],
  compare: (a: string, b: string) => number,
): OrderedComponent<T>[] {
  const edges = uniqueEdges(input);
  return components(edges)
    .map((group) => orderComponent(group, edges, compare))
    .sort((a, b) => compare(a.nodes[0] ?? "", b.nodes[0] ?? ""));
}

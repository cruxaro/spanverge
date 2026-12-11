const maxConstraints = 4096;

export function finishConditions(owner, window, target, contenders) {
  const limits = [];
  const add = (from, to, delta) => {
    if (from !== to || delta < 0n) limits.push({ from, to, delta });
  };
  if (window.type === 'recorded') {
    add(target.clock, owner.clock, target.end - window.start - 1n);
    add(owner.clock, target.clock, window.end - target.end);
  }
  for (const other of contenders) {
    if (other.id !== target.id) add(target.clock, other.clock, target.end - other.end);
  }
  return limits;
}

// A condition represents to <= from + delta. A negative cycle means the
// branch would need mutually incompatible corrections for shared clocks.
export function compatibleClocks(branch, offsets, budget) {
  const edges = [];
  const meters = new Map();
  const index = clock => {
    if (meters.has(clock)) return meters.get(clock);
    const id = meters.size + 1;
    meters.set(clock, id);
    const { correction, error } = offsets.get(clock) ?? { correction: 0n, error: 0n };
    edges.push({ from: 0, to: id, delta: correction + error }, { from: id, to: 0, delta: -correction + error });
    return id;
  };

  for (let node = branch; node; node = node.previous) {
    for (const edge of node.conditions) {
      if (edge.from === edge.to) return false;
      const from = index(edge.from);
      const to = index(edge.to);
      edges.push({ from, to, delta: edge.delta });
      if (edges.length > maxConstraints) return null;
    }
  }
  if (!edges.length) return true;
  const upper = Array(meters.size + 1).fill(0n);
  for (let pass = 0; pass < upper.length; pass++) {
    if (budget.left < edges.length) return null;
    budget.left -= edges.length;
    let changed = false;
    for (const { from, to, delta } of edges) {
      const proposed = upper[from] + delta;
      if (proposed < upper[to]) {
        upper[to] = proposed;
        changed = true;
      }
    }
    if (!changed) return true;
  }
  return false;
}

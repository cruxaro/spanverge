import { compatibleClocks, finishConditions } from './clock-path.js';

const maxPathVisits = 4000;
const maxClockWork = 1_200_000;
const maximum = (a, b) => a > b ? a : b;
const minimum = (a, b) => a < b ? a : b;
const bigOrder = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const spanOrder = (a, b) => bigOrder(a.start, b.start) || a.id.localeCompare(b.id);

function relative(target, local, offsets) {
  if (target.clock === local.clock) return { shift: 0n, error: 0n };
  const from = offsets.get(target.clock);
  const to = offsets.get(local.clock);
  return from && to ? { shift: from.correction - to.correction, error: from.error + to.error } : null;
}

function inferWindows(span, children, offsets) {
  if (span.kind === 'PRODUCER' || span.kind === 'CONSUMER') return [];
  const candidates = [];
  for (const child of children) {
    const rpc = child.kind === 'CLIENT' || span.kind === 'CLIENT' && child.kind === 'SERVER';
    const clock = relative(child, span, offsets);
    if (!rpc || !clock) continue;
    const start = child.start + clock.shift;
    const end = child.end + clock.shift;
    if (start < span.start + clock.error || end > span.end - clock.error || start === end) continue;
    candidates.push({ start, end, id: child.id });
  }
  candidates.sort((a, b) => bigOrder(a.start, b.start) || a.id.localeCompare(b.id));
  const windows = [];
  for (const child of candidates) {
    const last = windows.at(-1);
    if (last && last.end > child.start) {
      last.end = maximum(last.end, child.end);
      last.targets.push(child.id);
    } else windows.push({ type: 'inferred', start: child.start, end: child.end, targets: [child.id] });
  }
  return windows;
}

function parentCycles(spans) {
  const cyclic = new Set();
  const checked = new Set();
  for (const span of spans.values()) {
    const path = new Map();
    let key = span.id;
    while (spans.has(key) && !checked.has(key) && !path.has(key)) {
      path.set(key, path.size);
      key = spans.get(key).parent;
    }
    if (path.has(key)) {
      const cycleStart = path.get(key);
      for (const [id, index] of path) if (index >= cycleStart) cyclic.add(id);
    }
    for (const id of path.keys()) checked.add(id);
  }
  return cyclic;
}

function inspectWindow(owner, window, trace, offsets) {
  const results = [];
  const eligible = [];
  let latestLow = null;
  const latestClock = new Map();
  for (const id of window.targets) {
    const target = trace.spans.get(id);
    const relationship = { spanId: id };
    results.push(relationship);
    if (!target) { relationship.outcome = 'missing-span'; continue; }

    const clock = relative(target, owner, offsets);
    if (!clock) { relationship.outcome = 'unaligned-clock'; continue; }
    const nominal = target.end + clock.shift;
    const low = nominal - clock.error;
    const high = nominal + clock.error;
    relationship.finish = { nominal, low, high };
    if (high <= window.start) { relationship.outcome = 'complete-before-wait'; continue; }
    if (window.type === 'recorded' && low > window.end) {
      relationship.outcome = 'ends-after-resume';
      continue;
    }

    const error = offsets.get(target.clock)?.error ?? 0n;
    const completionLow = nominal - error;
    const completionHigh = nominal + error;
    latestLow = latestLow === null ? completionLow : maximum(latestLow, completionLow);
    latestClock.set(target.clock, maximum(latestClock.get(target.clock) ?? nominal, nominal));
    eligible.push({ target, relationship, nominal, completionHigh });
  }

  const winners = [];
  for (const item of eligible) {
    const { target, relationship, nominal, completionHigh } = item;
    if (nominal === latestClock.get(target.clock) && completionHigh >= latestLow) {
      relationship.outcome = 'possible-last';
      winners.push(target.id);
    } else relationship.outcome = 'earlier-completion';
  }
  const incomplete = results.some(item => ['missing-span', 'unaligned-clock', 'ends-after-resume'].includes(item.outcome)
    || window.type === 'recorded' && item.finish && item.outcome === 'possible-last'
      && (item.finish.low <= window.start || item.finish.high > window.end));
  const latest = eligible.reduce((value, item) => value === null ? item.nominal : maximum(value, item.nominal), null);
  const trailingGap = window.type === 'recorded' && latest !== null && latest < window.end ? window.end - latest : 0n;
  return {
    traceId: trace.id, waiter: owner.id, ...window, candidates: results, winners,
    pathWinners: [], incomplete, trailingGap,
  };
}

function envelope(trace, spans, children, offsets, anchor) {
  const windows = new Map();
  const evidence = [];
  for (const span of spans) {
    const explicit = trace.waits.get(span.id);
    const local = explicit ?? inferWindows(span, children.get(span.id) ?? [], offsets);
    const inspected = local.map(window => inspectWindow(span, window, trace, offsets));
    windows.set(span.id, inspected);
    evidence.push(...inspected);
  }

  const todo = [{ id: anchor.id, start: anchor.start, end: anchor.end, parents: [], clockBranch: null }];
  const paths = new Map();
  const reached = new Set();
  const pathWarnings = new Set();
  const clockBudget = { left: maxClockWork };
  for (let index = 0; index < todo.length; index++) {
    const current = todo[index];
    const span = trace.spans.get(current.id);
    const key = current.id + '/' + current.start + '/' + current.end;
    if (!reached.has(key)) {
      reached.add(key);
      if (!paths.has(current.id)) paths.set(current.id, []);
      paths.get(current.id).push({ start: current.start, end: current.end });
    }

    for (const window of windows.get(span.id)) {
      const start = maximum(window.start, current.start);
      const end = minimum(window.end, current.end);
      if (start >= end) continue;
      window.onPath = true;
      const contenders = window.candidates
        .filter(item => item.outcome === 'possible-last' || item.outcome === 'earlier-completion')
        .map(item => trace.spans.get(item.spanId));
      for (const id of window.winners) {
        if (current.parents.includes(id) || span.id === id) {
          pathWarnings.add('A cycle in wait evidence prevents a complete path.');
          continue;
        }
        if (todo.length >= maxPathVisits || current.parents.length >= 128) {
          pathWarnings.add('Path exploration reached the analysis bound. Additional branches are unexpanded.');
          continue;
        }
        const child = trace.spans.get(id);
        const clock = relative(child, span, offsets);
        if (!clock) continue;
        const childStart = maximum(child.start, start - clock.shift - clock.error);
        const childEnd = minimum(child.end, end - clock.shift + clock.error);
        if (childStart > childEnd || childStart === childEnd && child.start !== child.end) continue;
        const conditions = finishConditions(span, window, child, contenders);
        const branch = conditions.length ? { conditions, previous: current.clockBranch } : current.clockBranch;
        const compatible = conditions.length ? compatibleClocks(branch, offsets, clockBudget) : true;
        if (compatible === null) {
          pathWarnings.add('Clock constraint analysis reached its bound. Some path alternatives are unexpanded.');
          continue;
        }
        if (!compatible) {
          pathWarnings.add('Some local finish candidates conflict with clock evidence elsewhere on the same path.');
          continue;
        }
        if (!window.pathWinners.includes(id)) window.pathWinners.push(id);
        todo.push({ id, start: childStart, end: childEnd, parents: [...current.parents, span.id], clockBranch: branch });
      }
    }
  }
  return { evidence, paths, pathWarnings };
}

export function analyze(dataset, traceId, requestedAnchor) {
  const trace = dataset.traces.get(traceId);
  if (!trace) throw new Error('Select an imported trace.');
  const { offsets } = dataset;
  const spans = [...trace.spans.values()].sort(spanOrder);
  const roots = spans.filter(span => !span.parent);
  const fragments = spans.filter(span => span.parent && !trace.spans.has(span.parent));
  const anchor = trace.spans.get(requestedAnchor) ?? roots[0] ?? fragments[0] ?? spans[0];
  const children = new Map();
  const cycles = parentCycles(trace.spans);
  const warnings = [];
  if (fragments.length) warnings.push({ code: 'missing-parent', count: fragments.length, detail: 'Some referenced parents were not imported.' });
  if (roots.length !== 1) warnings.push({ code: 'root-count', count: roots.length, detail: 'A full trace normally has one recorded root.' });
  if (cycles.size) warnings.push({ code: 'parent-cycle', count: cycles.size, detail: 'Cyclic parent records are displayed as anomalous evidence.' });
  const counts = new Map();
  function count(code) { counts.set(code, (counts.get(code) ?? 0) + 1); }

  const rows = spans.map(span => {
    const parent = trace.spans.get(span.parent);
    const relationship = parent ? relative(span, parent, offsets) : null;
    const flags = [];
    if (span.parent && !parent) flags.push('missing-parent');
    if (cycles.has(span.id)) flags.push('parent-cycle');
    if (parent) {
      if (!children.has(parent.id)) children.set(parent.id, []);
      children.get(parent.id).push(span);
      if (!relationship) flags.push('unaligned-parent');
      else {
        const start = span.start + relationship.shift;
        const end = span.end + relationship.shift;
        if (start + relationship.error < parent.start) flags.push('starts-before-parent');
        if (start - relationship.error >= parent.end) flags.push('detached-after-parent');
        else if (end - relationship.error > parent.end) flags.push('outlives-parent');
      }
    }
    if (span.dropped) flags.push('dropped-links');
    const links = span.links.map(link => ({
      ...link, available: Boolean(dataset.traces.get(link.traceId)?.spans.has(link.spanId)),
    }));
    if (links.some(link => !link.available)) flags.push('unavailable-link');

    const clock = relative(span, anchor, offsets);
    if (!clock) flags.push('unaligned-timeline');
    for (const flag of flags) count(flag);
    return {
      ...span, flags, links, aligned: Boolean(clock), error: clock?.error ?? null,
      offset: span.start - anchor.start + (clock?.shift ?? 0n),
      duration: span.end - span.start,
    };
  });
  for (const [code, detail] of [
    ['unaligned-timeline', 'Some clocks are unaligned. Their timeline positions show raw clock differences.'],
    ['starts-before-parent', 'Some children appear to start before their recorded parents. Check clock and instrumentation evidence.'],
    ['dropped-links', 'At least one span reports dropped links.'],
    ['unavailable-link', 'Some link targets are outside the imported file.'],
  ]) if (counts.has(code)) warnings.push({ code, count: counts.get(code), detail });

  const { evidence, paths, pathWarnings } = envelope(trace, spans, children, offsets, anchor);
  for (const detail of pathWarnings) warnings.push({ code: 'path-boundary', detail });
  const affected = evidence.filter(window => window.onPath);
  if (affected.some(window => window.incomplete)) warnings.push({
    code: 'incomplete-wait', detail: 'Some waits lack usable completion evidence or disagree with the recorded resume.',
  });
  const alternatives = affected.filter(window => window.winners.length > 1);
  if (alternatives.length) warnings.push({
    code: 'alternative-completions', count: alternatives.length,
    detail: 'Some waits have multiple possible last completions because finish times tie or clock bounds overlap.',
  });
  if (affected.some(window => window.type === 'inferred')) warnings.push({
    code: 'inferred-wait', detail: 'Contained request-response spans suggest waits. Trace parentage does not establish blocking.',
  });
  if (!affected.length) warnings.push({ code: 'no-waits', detail: 'The anchor has no modeled wait windows.' });

  return {
    version: 1, traceId, anchor: anchor.id, rootIds: roots.map(span => span.id),
    clockOffsets: [...offsets].sort(([a], [b]) => a.localeCompare(b)).map(([clock, value]) => ({
      clock, correctionNs: value.correction, uncertaintyNs: value.error,
    })),
    rows: rows.map(row => ({ ...row, candidate: paths.has(row.id) && row.id !== anchor.id, pathIntervals: paths.get(row.id) ?? [] })),
    waits: evidence.map(window => ({ ...window, onPath: Boolean(window.onPath) })),
    warnings,
  };
}

export function analysisJson(analysis) {
  return JSON.stringify(analysis, (_, value) => typeof value === 'bigint' ? String(value) : value, 2) + '\n';
}

export const maxFileBytes = 5_000_000;
export const maxWindowNs = 604_800_000_000_000n;
const maxUint64 = 18_446_744_073_709_551_615n;
const maxClockCorrection = 86_400_000_000_000n;
const maxClockUncertainty = 3_600_000_000_000n;
const otelKinds = ['UNSPECIFIED', 'INTERNAL', 'SERVER', 'CLIENT', 'PRODUCER', 'CONSUMER'];

function requireInput(condition, message) {
  if (!condition) throw new Error(message);
}

function record(value, name) {
  requireInput(value && typeof value === 'object' && !Array.isArray(value), name + ' must be an object.');
  return value;
}

function list(value, limit, name) {
  requireInput(Array.isArray(value) && value.length <= limit, name + ' must be an array with up to ' + limit + ' entries.');
  return value;
}

function integer(value, minimum, maximum, name) {
  requireInput(Number.isSafeInteger(value) || typeof value === 'string' && /^-?\d{1,20}$/.test(value),
    name + ' must be a decimal string or safe integer.');
  const result = BigInt(value);
  requireInput(result >= minimum && result <= maximum, name + ' is outside its supported range.');
  return result;
}

function id(value, width, name) {
  requireInput(typeof value === 'string' && value.length === width && /^[0-9a-f]+$/i.test(value) && !/^0+$/.test(value),
    name + ' must have ' + width + ' hexadecimal digits and cannot be all zero.');
  return value.toLowerCase();
}

function string(value, name, maximum = 200) {
  requireInput(typeof value === 'string' && value.trim() && value.length <= maximum,
    name + ' must be text with up to ' + maximum + ' characters.');
  return value.trim();
}

function relevantAttributes(resource) {
  const values = new Map();
  const names = new Set(['service.name', 'service.namespace', 'service.instance.id', 'spanverge.clock.domain', 'host.id', 'process.pid']);
  for (const entry of list(resource?.attributes ?? [], 512, 'Resource attributes')) {
    if (entry && names.has(entry.key) && !values.has(entry.key)) {
      const raw = entry.value?.stringValue ?? entry.value?.intValue;
      if (typeof raw === 'string' && raw.trim() && raw.length <= 100) values.set(entry.key, raw.trim());
      else if (Number.isSafeInteger(raw)) values.set(entry.key, String(raw));
    }
  }
  return values;
}

function resourceIdentity(resource, groupIndex) {
  const attributes = relevantAttributes(resource);
  const name = attributes.get('service.name');
  const service = name ?? 'Unknown service';
  const override = attributes.get('spanverge.clock.domain');
  const instance = attributes.get('service.instance.id');
  const host = attributes.get('host.id');
  const process = attributes.get('process.pid');
  if (override) return { service, clock: 'explicit:' + override };
  if (name && instance) return {
    service, clock: 'instance:' + JSON.stringify([attributes.get('service.namespace') ?? '', name, instance]),
  };
  if (host && process) return { service, clock: 'process:' + JSON.stringify([host, process]) };
  return { service, clock: 'resource:' + (groupIndex + 1) };
}

function readSpan(source, identity) {
  const raw = record(source, 'Span');
  const traceId = id(raw.traceId, 32, 'Trace ID');
  const spanId = id(raw.spanId, 16, 'Span ID');
  const start = integer(raw.startTimeUnixNano, 0n, maxUint64, 'Start timestamp');
  const end = integer(raw.endTimeUnixNano, start, maxUint64, 'End timestamp');
  requireInput(end - start <= maxWindowNs, 'An individual span can cover up to seven days.');
  const kind = raw.kind ?? 0;
  requireInput(Number.isInteger(kind) && kind >= 0 && kind < otelKinds.length, 'Span kind must be an OTLP integer enum.');
  const links = list(raw.links ?? [], 32, 'Span links').map(item => {
    const link = record(item, 'Span link');
    return { traceId: id(link.traceId, 32, 'Link trace ID'), spanId: id(link.spanId, 16, 'Link span ID') };
  }).sort((a, b) => (a.traceId + a.spanId).localeCompare(b.traceId + b.spanId));
  return {
    traceId, id: spanId, ...identity,
    parent: raw.parentSpanId == null || raw.parentSpanId === '' ? null : id(raw.parentSpanId, 16, 'Parent span ID'),
    name: string(raw.name, 'Span name'),
    kind: otelKinds[kind],
    start, end, links,
    dropped: integer(raw.droppedLinksCount ?? 0, 0n, 4_294_967_295n, 'Dropped links'),
  };
}

function sameSpan(a, b) {
  return a.clock === b.clock && a.service === b.service && a.kind === b.kind && a.parent === b.parent &&
    a.name === b.name && a.start === b.start && a.end === b.end && a.dropped === b.dropped &&
    JSON.stringify(a.links) === JSON.stringify(b.links);
}

function readClockOffsets(input, clocks) {
  const offsets = new Map();
  for (const item of list(input ?? [], 256, 'Clock offsets')) {
    const raw = record(item, 'Clock offset');
    const key = string(raw.clock, 'Clock key', 640);
    requireInput(clocks.has(key) && !offsets.has(key), 'Clock offset must name an imported clock once.');
    offsets.set(key, {
      correction: integer(raw.correctionNs, -maxClockCorrection, maxClockCorrection, 'Clock correction'),
      error: integer(raw.uncertaintyNs, 0n, maxClockUncertainty, 'Clock uncertainty'),
    });
  }
  return offsets;
}

function readWaits(input, traces) {
  for (const item of list(input ?? [], 2500, 'Wait evidence')) {
    const raw = record(item, 'Wait evidence');
    const trace = traces.get(id(raw.traceId, 32, 'Wait trace ID'));
    const waiter = trace?.spans.get(id(raw.waiterSpanId, 16, 'Waiter span ID'));
    requireInput(waiter, 'Wait evidence must name an imported waiter.');
    const length = waiter.end - waiter.start;
    const start = integer(raw.startOffsetNs, 0n, length, 'Wait start offset');
    const resume = integer(raw.resumeOffsetNs, start, length, 'Wait resume offset');
    requireInput(start < resume, 'A wait must have a positive duration.');
    const targets = list(raw.forSpanIds, 32, 'Awaited spans').map(key => id(key, 16, 'Awaited span ID'));
    requireInput(targets.length && !targets.includes(waiter.id) && new Set(targets).size === targets.length,
      'A wait must reference distinct spans other than its waiter.');
    const existing = trace.waits.get(waiter.id) ?? [];
    requireInput(existing.length < 64, 'One span can have up to 64 wait windows.');
    existing.push({ type: 'recorded', start: waiter.start + start, end: waiter.start + resume, targets });
    trace.waits.set(waiter.id, existing);
  }

  for (const trace of traces.values()) {
    for (const windows of trace.waits.values()) {
      windows.sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
      requireInput(windows.every((window, index) => !index || window.start >= windows[index - 1].end),
        'Wait windows on the same span must not overlap.');
    }
  }
}

export function importTrace(input) {
  const raw = record(input, 'Trace document');
  const wrapped = Object.hasOwn(raw, 'otlp');
  if (wrapped) requireInput(raw.version === 1, 'The trace evidence wrapper must use version 1.');
  const otlp = wrapped ? record(raw.otlp, 'OTLP payload') : raw;
  const traces = new Map();
  const clocks = new Set();
  let count = 0;
  list(otlp.resourceSpans, 256, 'resourceSpans').forEach((resourceSpans, groupIndex) => {
    const group = record(resourceSpans, 'Resource group');
    const identity = resourceIdentity(group.resource, groupIndex);
    for (const scopeSpans of list(group.scopeSpans ?? [], 128, 'scopeSpans')) {
      const scope = record(scopeSpans, 'Scope group');
      for (const entry of list(scope.spans ?? [], 2500, 'Spans')) {
        requireInput(++count <= 2500, 'A file can contain up to 2,500 span records.');
        const span = readSpan(entry, identity);
        clocks.add(span.clock);
        if (!traces.has(span.traceId)) traces.set(span.traceId, { id: span.traceId, spans: new Map(), waits: new Map() });
        const trace = traces.get(span.traceId);
        const prior = trace.spans.get(span.id);
        if (prior) requireInput(sameSpan(prior, span), 'Conflicting records use the same trace and span ID.');
        else trace.spans.set(span.id, span);
      }
    }
  });
  requireInput(traces.size > 0, 'The document has no trace spans.');
  readWaits(wrapped ? raw.waits : undefined, traces);
  return { traces, clocks, offsets: readClockOffsets(wrapped ? raw.clockOffsets : undefined, clocks) };
}

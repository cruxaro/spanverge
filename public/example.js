const epoch = 1_768_520_400_000_000_000n;
const ns = ms => BigInt(ms) * 1_000_000n;
export const orderTrace = '4f5bdb9cd8064e71bc98f08c813f0e2a';
const messageTrace = '7df43332677944afa28070f26d1c4b8d';
export const spanId = value => value.toString(16).padStart(16, '0');

function span(number, name, kind, start, end, parent, traceId = orderTrace) {
  return {
    traceId, spanId: spanId(number), name, kind,
    startTimeUnixNano: String(epoch + ns(start)), endTimeUnixNano: String(epoch + ns(end)),
    ...(parent ? { parentSpanId: spanId(parent) } : {}),
  };
}

function resource(service, clock, spans) {
  return {
    resource: { attributes: [
      { key: 'service.name', value: { stringValue: service } },
      { key: 'spanverge.clock.domain', value: { stringValue: clock } },
    ] },
    scopeSpans: [{ scope: { name: 'dispatch.example' }, spans }],
  };
}

function wait(waiter, start, resume, targets) {
  return {
    traceId: orderTrace, waiterSpanId: spanId(waiter), startOffsetNs: String(ns(start)),
    resumeOffsetNs: String(ns(resume)), forSpanIds: targets.map(spanId),
  };
}

export function exampleFile() {
  const mail = span(10, 'Confirm dispatch', 5, 163, 215, null, messageTrace);
  mail.links = [{ traceId: orderTrace, spanId: spanId(8) }];
  return {
    version: 1,
    otlp: { resourceSpans: [
      resource('dispatch', 'gateway', [
        span(1, 'POST /dispatch', 2, 0, 120),
        span(2, 'Load routing rules', 1, 9, 36, 1),
        span(3, 'Reserve stock', 3, 24, 86, 1),
        span(4, 'Quote dispatch tax', 3, 50, 92, 1),
        span(8, 'Enqueue confirmation', 4, 105, 109, 1),
        span(9, 'Metrics rollup', 1, 134, 248, 8),
      ]),
      resource('tax', 'tax', [
        span(5, 'Tax service', 2, 72, 107, 4),
        span(6, 'Read tax rules', 3, 84, 103, 5),
      ]),
      resource('warehouse', 'warehouse', [
        span(7, 'Stock reservation', 2, 20, 75, 3),
      ]),
      resource('notifications', 'mail', [mail]),
      resource('legacy adapter', 'legacy', [
        span(11, 'Retry delivery estimate', 1, 17, 58, 99),
      ]),
    ] },
    clockOffsets: [
      { clock: 'explicit:gateway', correctionNs: '0', uncertaintyNs: '0' },
      { clock: 'explicit:tax', correctionNs: '-18000000', uncertaintyNs: '1000000' },
      { clock: 'explicit:warehouse', correctionNs: '8000000', uncertaintyNs: '1000000' },
    ],
    waits: [wait(1, 42, 92, [3, 4]), wait(4, 3, 42, [5]), wait(5, 9, 31, [6])],
  };
}

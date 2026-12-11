import assert from 'node:assert/strict';
import test from 'node:test';
import { analysisJson, analyze } from '../public/analyze.js';
import { exampleFile, orderTrace, spanId } from '../public/example.js';
import { importTrace } from '../public/import.js';

function sample() {
  const input = importTrace(exampleFile());
  const result = analyze(input, orderTrace);
  return { input, result };
}

test('follows the latest required completion rather than the longest span', () => {
  const { result } = sample();
  const anchor = result.rows.find(row => row.id === result.anchor);
  const waiter = result.waits.find(window => window.waiter === result.anchor);
  assert.equal(anchor.name, 'POST /dispatch');
  assert.deepEqual(waiter.winners, [spanId(4)]);
  assert.deepEqual(waiter.candidates.map(item => item.outcome), ['earlier-completion', 'possible-last']);
  assert.deepEqual(result.rows.filter(row => row.candidate).map(row => row.id).sort(), [4, 5, 6].map(spanId));
  assert(result.rows.find(row => row.id === spanId(9)).duration > result.rows.find(row => row.id === spanId(4)).duration);
  assert(result.rows.find(row => row.id === spanId(9)).flags.includes('detached-after-parent'));
  assert(result.rows.find(row => row.id === spanId(11)).flags.includes('missing-parent'));
  assert.equal(result.rows.find(row => row.id === spanId(5)).offset, 54_000_000n);
  assert.equal(result.rows.find(row => row.id === spanId(11)).aligned, false);
  const exported = JSON.parse(analysisJson(result));
  assert.equal(exported.rows.find(row => row.id === result.anchor).start, '1768520400000000000');
  assert.equal(exported.waits[0].end, '1768520400092000000');
});

test('preserves a cross-trace link without merging the linked spans or treating it as a wait', () => {
  const { input } = sample();
  const id = [...input.traces.keys()].find(value => value !== orderTrace);
  const result = analyze(input, id);
  assert.equal(result.rows.length, 1);
  assert.deepEqual(result.rows[0].links, [{ traceId: orderTrace, spanId: spanId(8), available: true }]);
  assert.equal(result.waits.length, 0);
  assert(result.warnings.some(item => item.code === 'no-waits'));
});

test('keeps missing and unaligned completions visible without guessing their order', () => {
  const file = exampleFile();
  file.clockOffsets = file.clockOffsets.filter(entry => entry.clock !== 'explicit:tax');
  file.waits[1].forSpanIds.push(spanId(500));
  const result = analyze(importTrace(file), orderTrace);
  const waiter = result.waits.find(window => window.waiter === spanId(4));
  assert.equal(waiter.onPath, true);
  assert.deepEqual(waiter.winners, []);
  assert.deepEqual(waiter.candidates.map(item => item.outcome), ['unaligned-clock', 'missing-span']);
  assert(result.warnings.some(item => item.code === 'incomplete-wait'));
});

test('labels a bare OTLP trace inference and excludes asynchronous work', () => {
  const file = exampleFile();
  const result = analyze(importTrace(file.otlp), orderTrace);
  assert.equal(result.waits[0].type, 'inferred');
  assert.deepEqual(result.waits[0].targets, [3, 4].map(spanId));
  assert.deepEqual(result.waits[0].winners, [spanId(4)]);
  assert(result.warnings.some(item => item.code === 'inferred-wait'));
});

test('validates timestamps, duplicate identity and overlapping wait evidence', () => {
  const file = exampleFile();
  const span = file.otlp.resourceSpans[0].scopeSpans[0].spans[0];
  span.endTimeUnixNano = Number(span.endTimeUnixNano);
  assert.throws(() => importTrace(file), /safe integer/);
  const duplicate = exampleFile();
  const { spans } = duplicate.otlp.resourceSpans[0].scopeSpans[0];
  spans.push({ ...spans[0] });
  assert.equal(importTrace(duplicate).traces.get(orderTrace).spans.size, 10);
  spans.at(-1).name = 'Conflicting record';
  assert.throws(() => importTrace(duplicate), /Conflicting records/);
  const overlapping = exampleFile();
  overlapping.waits.push({ ...overlapping.waits[0], startOffsetNs: '43000000' });
  assert.throws(() => importTrace(overlapping), /must not overlap/);
});

test('matches exhaustive feasible finish order across several independent clocks', () => {
  const units = (value, error) => Array.from({ length: error * 2 + 1 }, (_, i) => value - error + i);
  for (let a = 11; a <= 15; a++) {
    for (let b = 11; b <= 15; b++) {
      const root = { id: 'root', parent: null, start: 0n, end: 30n, links: [], kind: 'SERVER', clock: 'r' };
      const child = (id, end, clock) => ({ ...root, id, parent: 'root', start: 6n, end: BigInt(end), kind: 'CLIENT', clock });
      const spans = [root, child('early-same-clock', a - 1, 'a'), child('a', a, 'a'), child('b', b, 'b'), child('c', 12, 'c')];
      const waits = new Map([['root', [{ type: 'recorded', start: 5n, end: 22n, targets: spans.slice(1).map(span => span.id) }]]]);
      const offsets = new Map([['r', 0n], ['a', 2n], ['b', 1n], ['c', 0n]].map(([id, error]) => [id, { error, correction: 0n }]));
      const dataset = { traces: new Map([['one', { id: 'one', spans: new Map(spans.map(span => [span.id, span])), waits }]]), offsets };
      const expected = new Set();
      for (const timeA of units(a, 2)) {
        for (const timeB of units(b, 1)) {
          const finishes = [['early-same-clock', timeA - 1], ['a', timeA], ['b', timeB], ['c', 12]];
          const last = Math.max(...finishes.map(([, time]) => time));
          for (const [id, time] of finishes) if (time === last) expected.add(id);
        }
      }
      assert.deepEqual(analyze(dataset, 'one').waits[0].winners.sort(), [...expected].sort());
    }
  }
});

test('rules out a locally possible nested winner that contradicts the outer clock choice', () => {
  const root = { id: 'root', parent: null, start: 0n, end: 30n, links: [], kind: 'SERVER', clock: 'root' };
  const child = (id, end, clock, parent = 'root') => ({ ...root, id, parent, end: BigInt(end), kind: 'CLIENT', clock });
  const spans = [root, child('a', 22, 'root'), child('b', 20, 'b'), child('c', 8, 'root', 'b'), child('d', 8, 'b', 'b')];
  const waits = new Map([
    ['root', [{ type: 'recorded', start: 1n, end: 30n, targets: ['a', 'b'] }]],
    ['b', [{ type: 'recorded', start: 2n, end: 15n, targets: ['c', 'd'] }]],
  ]);
  const offsets = new Map([['root', { correction: 0n, error: 0n }], ['b', { correction: 0n, error: 3n }]]);
  const trace = { id: 'test', spans: new Map(spans.map(span => [span.id, span])), waits };
  const report = analyze({ traces: new Map([['test', trace]]), offsets }, 'test');
  const nested = report.waits.find(wait => wait.waiter === 'b');
  assert.deepEqual(report.waits.find(wait => wait.waiter === 'root').pathWinners, ['a', 'b']);
  assert.deepEqual(nested.winners, ['c', 'd']);
  assert.deepEqual(nested.pathWinners, ['d']);
  assert.equal(report.rows.find(row => row.id === 'c').candidate, false);
  assert.match(report.warnings.find(item => item.code === 'path-boundary').detail, /conflict/);
});

test('includes an instantaneous completion within a recorded wait', () => {
  const raw = exampleFile();
  const tax = raw.otlp.resourceSpans[0].scopeSpans[0].spans[3];
  tax.startTimeUnixNano = tax.endTimeUnixNano;
  raw.waits = raw.waits.filter(event => event.waiterSpanId !== spanId(4));
  const report = analyze(importTrace(raw), orderTrace);
  assert.deepEqual(report.waits.find(wait => wait.waiter === report.anchor).pathWinners, [spanId(4)]);
  const milestone = report.rows.find(row => row.id === spanId(4));
  assert.equal(milestone.duration, 0n);
  assert.equal(milestone.candidate, true);
  assert.deepEqual(milestone.pathIntervals, [{ start: milestone.end, end: milestone.end }]);
});

test('does not align equal instance IDs in different service namespaces', () => {
  const raw = exampleFile();
  const [gateway, tax] = raw.otlp.resourceSpans;
  const attributes = namespace => [
    { key: 'service.namespace', value: { stringValue: namespace } },
    { key: 'service.name', value: { stringValue: 'processor' } },
    { key: 'service.instance.id', value: { stringValue: '1' } },
  ];
  gateway.resource.attributes = attributes('dispatch');
  tax.resource.attributes = attributes('tax');
  const report = analyze(importTrace(raw.otlp), orderTrace);
  assert.equal(report.rows.find(row => row.id === spanId(5)).aligned, false);
  assert(!report.waits.some(wait => wait.waiter === spanId(4)));
});

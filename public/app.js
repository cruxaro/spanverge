import { analyze, analysisJson } from './analyze.js';
import { exampleFile, orderTrace } from './example.js';
import { importTrace, maxFileBytes } from './import.js';

const byId = id => document.getElementById(id);
const fixed = new Intl.NumberFormat('en', { maximumFractionDigits: 3 });
const pageSize = 80;
const outcomes = {
  'possible-last': 'Could finish last',
  'earlier-completion': 'Earlier completion',
  'complete-before-wait': 'Complete before wait',
  'ends-after-resume': 'Completion after resume',
  'missing-span': 'Span missing',
  'unaligned-clock': 'Clock unaligned',
};
const flags = {
  'missing-parent': 'Referenced parent is missing.',
  'parent-cycle': 'Parent references form a cycle.',
  'unaligned-parent': 'Parent and child clocks cannot be compared.',
  'starts-before-parent': 'Child appears to start before the parent.',
  'detached-after-parent': 'Span starts after the parent has ended.',
  'outlives-parent': 'Span extends beyond the parent.',
  'dropped-links': 'The exporter reports dropped links.',
  'unavailable-link': 'A linked span is unavailable in this file.',
  'unaligned-timeline': 'Timeline position uses the raw clock difference.',
};

let dataset, report, chosen, rowsById, shownFile;
let page = 0;
let loadId = 0;

function element(tag, attributes = {}, ...content) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) if (value != null) node.setAttribute(key, value);
  node.append(...content.flat().filter(part => part != null));
  return node;
}

function ms(ns) {
  if (ns === 0n) return '0 ms';
  if (ns > -1_000n && ns < 1_000n) return String(ns) + ' ns';
  return fixed.format(Number(ns) / 1_000_000) + ' ms';
}

function text(id, value) { byId(id).textContent = value; }

function notice(value, error = false) {
  const box = byId('notice');
  box.hidden = !value;
  box.textContent = value;
  box.classList.toggle('error', error);
}

function spanButton(id, label, traceId = report.traceId) {
  return element('button', { type: 'button', class: 'span-link', 'data-jump': id, 'data-trace': traceId }, label);
}

function choose(id, preserveFocus = false) {
  chosen = id;
  if (preserveFocus) {
    const bounds = timelineBounds();
    renderTimeline(bounds);
    byId('waterfall').querySelector('[data-span="' + id + '"]')?.focus();
  } else {
    for (const button of byId('waterfall').querySelectorAll('[data-span]')) {
      button.setAttribute('aria-pressed', String(button.dataset.span === id));
    }
  }
  renderInspector();
}

function traceLabel(trace) {
  const root = [...trace.spans.values()].find(span => !span.parent);
  return (root?.name ?? 'Trace fragment') + ' · ' + trace.id.slice(0, 8);
}

function setDataset(next, filename, traceId) {
  dataset = next;
  shownFile = filename;
  byId('trace').replaceChildren(...[...dataset.traces.values()].map(trace =>
    element('option', { value: trace.id }, traceLabel(trace))));
  byId('filter').value = '';
  byId('path-only').checked = false;
  byId('bounds').value = 'all';
  switchTrace(traceId ?? dataset.traces.keys().next().value);
}

function switchTrace(traceId, anchor) {
  report = analyze(dataset, traceId, anchor);
  rowsById = new Map(report.rows.map(row => [row.id, row]));
  byId('trace').value = traceId;
  chosen = report.anchor;
  page = 0;
  render();
}

function timelineBounds() {
  const anchor = rowsById.get(report.anchor);
  let low = 0n;
  let high = anchor.duration;
  if (byId('bounds').value === 'all') {
    for (const row of report.rows) {
      if (!row.aligned) continue;
      if (row.offset < low) low = row.offset;
      if (row.offset + row.duration > high) high = row.offset + row.duration;
    }
  }
  return { low, high: high > low ? high : low + 1n };
}

function lane(row, { low, high }) {
  const isAnchor = row.id === report.anchor;
  const tone = !row.aligned ? 'skew' : isAnchor ? 'anchor' : row.candidate ? 'path' : 'observed';
  const out = row.offset > high || row.offset + row.duration < low;
  const total = Number(high - low);
  const start = Math.max(0, Math.min(100, Number(row.offset - low) / total * 100));
  const end = Math.max(0, Math.min(100, Number(row.offset + row.duration - low) / total * 100));
  const block = element('span', { class: 'bar ' + tone, title: ms(row.duration) });
  block.style.left = start + '%';
  block.style.width = Math.max(0, end - start) + '%';
  const name = element('button', {
    type: 'button', class: 'span-name', 'data-span': row.id, 'aria-pressed': String(row.id === chosen),
  }, element('strong', {}, row.name), element('span', {}, row.service + ' · ' + ms(row.duration)),
  element('span', { class: 'row-status ' + tone }, !row.aligned ? 'Unaligned clock' : isAnchor ? 'Anchor' : row.candidate ? 'Path candidate' : ''));
  const track = element('div', { class: 'track', 'aria-hidden': 'true' },
    out ? element('span', { class: 'outside' }, 'Outside view') : block);
  return element('div', { class: 'lane' }, name, track);
}

function renderTimeline(bounds) {
  const target = byId('waterfall');
  const filter = byId('filter').value.trim().toLowerCase();
  const pathOnly = byId('path-only').checked;
  const visible = report.rows.filter(row => (!pathOnly || row.candidate || row.id === report.anchor) &&
    (!filter || [row.name, row.service, row.id].some(value => value.toLowerCase().includes(filter))));
  const start = page * pageSize;
  const rows = visible.slice(start, start + pageSize);
  const ticks = Array.from({ length: 5 }, (_, index) =>
    element('span', {}, ms(bounds.low + (bounds.high - bounds.low) * BigInt(index) / 4n)));
  const heading = element('div', { class: 'lane axis' }, element('span', {}, 'Operation'), element('div', { class: 'ticks' }, ticks));
  target.replaceChildren(heading, ...(rows.length ? rows.map(row => lane(row, bounds))
    : [element('p', { class: 'empty' }, 'No spans match this filter.')]));
  byId('page').hidden = visible.length <= pageSize;
  byId('previous').disabled = page === 0;
  byId('next').disabled = (page + 1) * pageSize >= visible.length;
  text('rows', 'Showing ' + (start + 1) + '–' + Math.min(start + pageSize, visible.length) + ' of ' + visible.length);
}

function term(label, value) {
  return element('div', {}, element('dt', {}, label), element('dd', {}, value));
}

function waitItem(wait, owner) {
  const type = wait.type === 'recorded' ? 'Recorded wait' : 'Inferred wait';
  const window = ms(wait.start - owner.start) + ' to ' + ms(wait.end - owner.start);
  const list = wait.candidates.map(candidate => {
    const row = rowsById.get(candidate.spanId);
    const pathWinner = wait.pathWinners.includes(candidate.spanId);
    const outcome = wait.onPath && candidate.outcome === 'possible-last' && !pathWinner
      ? 'Local candidate only' : outcomes[candidate.outcome];
    const relation = element('strong', { class: pathWinner ? 'candidate' : 'relation' }, outcome);
    let timing;
    if (candidate.finish) {
      const nominal = ms(candidate.finish.nominal - owner.start);
      const uncertainty = ms(candidate.finish.high - candidate.finish.nominal);
      timing = element('span', { class: 'quiet timing' }, nominal + (candidate.finish.low === candidate.finish.high ? '' : ' ± ' + uncertainty));
    }
    return element('li', {}, row ? spanButton(row.id, row.name) : element('code', {}, candidate.spanId), relation, timing);
  });
  return element('details', { open: wait.onPath ? '' : null, class: 'wait' },
    element('summary', {}, type + ' · ' + window),
    wait.incomplete ? element('p', { class: 'quiet' }, 'Completion evidence is incomplete or inconsistent.') : null,
    wait.trailingGap ? element('p', { class: 'quiet' }, 'Nominal time after the latest observed completion: ' + ms(wait.trailingGap) + '.') : null,
    element('ul', { class: 'evidence-list' }, list));
}

function focusAnchor(id) {
  byId('bounds').value = 'anchor';
  byId('filter').value = '';
  switchTrace(report.traceId, id);
  byId('name').scrollIntoView({ block: 'nearest' });
}

function renderInspector() {
  const row = rowsById.get(chosen);
  const parent = rowsById.get(row.parent);
  const waits = report.waits.filter(wait => wait.waiter === row.id);
  const awaitedBy = report.waits.filter(wait => wait.pathWinners.includes(row.id) && wait.waiter !== row.id);
  const inspector = byId('inspector');
  inspector.replaceChildren(
    element('div', { class: 'evidence-block' },
      element('p', { class: 'quiet' }, row.service + ' · ' + row.kind.toLowerCase()),
      element('h3', {}, row.name),
      element('dl', { class: 'details' },
        term('Duration', ms(row.duration)), term('Start offset', ms(row.offset) + (row.aligned ? '' : ' raw')),
        term('Clock', element('code', {}, row.clock)),
        row.error ? term('Clock uncertainty', '± ' + ms(row.error)) : null,
        term('Span ID', element('code', {}, row.id))),
      row.id === report.anchor ? null : element('button', { type: 'button', class: 'outline', 'data-anchor': row.id }, 'Analyze this span')),
    element('div', { class: 'evidence-block' },
      element('h4', {}, 'Recorded context'),
      element('dl', { class: 'details' },
        term('Parent', parent ? spanButton(parent.id, parent.name) : row.parent ? element('code', {}, row.parent) : 'None'),
        term('Links', row.links.length ? element('ul', { class: 'evidence-list' }, row.links.map(link => {
          const linked = dataset.traces.get(link.traceId)?.spans.get(link.spanId);
          return element('li', {}, linked ? spanButton(linked.id, linked.name, link.traceId)
            : element('code', {}, link.traceId + '/' + link.spanId));
        })) : 'None')),
      row.flags.length ? element('ul', { class: 'notes' }, row.flags.map(flag => element('li', {}, flags[flag]))) : null),
    element('div', { class: 'evidence-block' }, element('h4', {}, 'Blocking evidence'),
      waits.length ? waits.map(wait => waitItem(wait, row))
        : element('p', { class: 'quiet' }, 'No modeled waits on this span.'),
      awaitedBy.length ? element('p', { class: 'quiet awaited' }, 'Possible last completion for ',
        awaitedBy.map(wait => spanButton(wait.waiter, rowsById.get(wait.waiter).name))) : null));
}

function render() {
  const anchor = rowsById.get(report.anchor);
  text('name', anchor.name);
  text('filename', shownFile);
  byId('metrics').replaceChildren(term('Anchor duration', ms(anchor.duration)), term('Spans', String(report.rows.length)),
    term('Candidate spans', String(report.rows.filter(row => row.candidate).length)));
  byId('warnings').replaceChildren(...(report.warnings.length
    ? report.warnings.map(warning => element('li', {}, warning.detail, warning.count ? ' (' + warning.count + ')' : ''))
    : [element('li', {}, 'No evidence gaps were detected in this view. Completeness depends on the instrumentation.')]));
  renderTimeline(timelineBounds());
  renderInspector();
}

byId('trace').addEventListener('change', event => switchTrace(event.target.value));
for (const id of ['filter', 'bounds', 'path-only']) byId(id).addEventListener('input', () => {
  page = 0;
  renderTimeline(timelineBounds());
});
for (const [id, offset] of [['previous', -1], ['next', 1]]) byId(id).addEventListener('click', () => {
  page += offset;
  renderTimeline(timelineBounds());
});
byId('waterfall').addEventListener('click', event => {
  const button = event.target.closest('[data-span]');
  if (button) choose(button.dataset.span);
});
byId('inspector').addEventListener('click', event => {
  const jump = event.target.closest('[data-jump]');
  if (jump) {
    if (jump.dataset.trace === report.traceId) choose(jump.dataset.jump, true);
    else {
      switchTrace(jump.dataset.trace);
      choose(jump.dataset.jump, true);
    }
  }
  const anchor = event.target.closest('[data-anchor]');
  if (anchor) focusAnchor(anchor.dataset.anchor);
});

byId('import').addEventListener('click', () => byId('file').click());
byId('file').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  const request = ++loadId;
  try {
    if (file.size > maxFileBytes) throw new Error('Trace files can contain up to 5 MB.');
    const bytes = await file.arrayBuffer();
    if (request !== loadId) return;
    let raw;
    try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { throw new Error('Choose a UTF-8 JSON trace file.'); }
    setDataset(importTrace(raw), file.name);
    notice('Trace imported.');
  } catch (error) { if (request === loadId) notice(error.message, true); }
});
byId('example').addEventListener('click', () => {
  loadId++;
  setDataset(importTrace(exampleFile()), 'Dispatch example', orderTrace);
  notice('');
});
byId('export').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([analysisJson(report)], { type: 'application/json' }));
  const download = element('a', { href: url, download: 'spanverge-' + report.traceId.slice(0, 8) + '.json' });
  document.body.append(download);
  download.click();
  download.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notice('Analysis exported.');
});
setDataset(importTrace(exampleFile()), 'Dispatch example', orderTrace);

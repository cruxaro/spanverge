# Spanverge

Spanverge opens saved distributed traces and shows which recorded completions may have delayed a selected request. The timeline distinguishes the anchor, candidate spans, other recorded work, and spans whose clocks cannot be aligned. Select a span to inspect its parent, links, wait windows, and evidence gaps.

## Run

Use Node.js 24 or newer.

Download the [private v0.1.0 source archive](https://github.com/cruxaro/spanverge/releases/tag/v0.1.0)
and its `SHA256SUMS` with an account that can access the repository. Run
`shasum -a 256 -c SHA256SUMS` before extraction. The commands below start the
viewer from the extracted directory or a checkout.

```sh
npm start
```

Open [Spanverge on localhost](http://127.0.0.1:8078). Set `SPANVERGE_PORT` to change the port. The app has no production npm dependencies.

## Read a trace

1. The bundled dispatch example starts at `POST /dispatch`. The anchor awaits stock reservation and a tax quote from 42 ms to 92 ms. Stock runs longer, but the tax quote finishes later and is the candidate for that wait.
2. Select **Quote dispatch tax** to inspect its nested tax-service wait. Choose **Analyze this span** to make it the anchor. Use **Bounds** and **Path only** to reduce the timeline to the relevant work.
3. Open the confirmation trace in the trace picker. Its link points back to the dispatch producer while preserving a separate execution.
4. Choose **Import trace** to open an OTLP/HTTP JSON file or the [dispatch evidence fixture](examples/dispatch.trace.json). **Export analysis** saves the current anchor, raw timestamps, alignment bounds, context edges, wait outcomes, and warnings as JSON.

Bare OTLP supplies context and measured intervals. In that input, contained request-response children can suggest wait windows. Recorded waits require separate instrumentation evidence. Spans on unaligned clocks retain raw positions for inspection and are excluded from a known finish order. Even a well-formed export can omit work. See the [input and output formats](docs/formats.md) and [analysis design](docs/design.md).

![The dispatch request timeline shows the tax quote as the possible last completion for its recorded wait](docs/screenshots/desktop.png)

[View the trace at 390 pixels](docs/screenshots/narrow.png).

## Test

```sh
npm ci
npm test
npx playwright install chromium
npm run test:browser
```

The core tests verify parallel and nested waits, missing and asynchronous evidence, timestamp precision, and feasible order using an exhaustive independent offset check. Playwright (Apache-2.0) and axe-core (MPL-2.0) check file import, timeline inspection, exports, link navigation, and narrow-screen accessibility.

[MIT license](LICENSE) · [Changelog](CHANGELOG.md)

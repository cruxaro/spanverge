# Spanverge design

Spanverge helps an engineer use a saved trace to decide which work may have delayed an observed request. Import OTLP/HTTP JSON or a trace with separate wait and clock evidence, select a trace and analysis anchor, inspect the span timeline and wait candidates, and export the analysis as JSON. Imported records stay in the current browser session.

## Evidence

Keep parent and link records as two distinct kinds of causal context. A parent identifies the creating operation, while a link correlates otherwise separate contexts. Neither supplies a wait window. Preserve missing endpoint identifiers and report cycles, disconnected components, and errors in recorded time relationships. A missing parent proves the export is partial. Observed parents alone cannot establish completeness.

Carry every timestamp as a BigInt until subtracting a display origin. Group spans into clock domains by an explicit resource clock identity, a service instance identity, a host and process identity, or a conservatively isolated resource group. A separate versioned JSON wrapper can carry measured fixed offsets and uncertainty. Timeline positions from unrelated clocks are marked unaligned. No correction is inferred from a contained span, because containment is itself evidence used by the wait heuristic.

## Candidate paths

An instrumented wait declares when a span stopped local work, when it resumed, and the spans whose completion it awaited. Each window has a distinct local interval. Clip the analyzed interval at the start or resume of a wait, and examine only blocking candidates for that window. Select every observed completion that could be last given measured clock error. Compare completions on the same clock exactly. Distinguish definite order, overlapping uncertainty, missing spans, unknown clock alignment, and recorded completions outside the wait. Follow nested candidates only within the portion intersecting the enclosing wait. Express each finish-order comparison as a bound on the difference between two clock corrections. A negative cycle rejects a nested branch that would require incompatible corrections for the same clock. Interrupted or ambiguous time remains unattributed. Independent windows within a waiter may both contribute to its path.

For bare OTLP JSON, bounded direct CLIENT children of a synchronous parent, or SERVER children of a CLIENT, can suggest wait windows when the recorded interval is definitely contained after known clock alignment. Coalesce overlapping inferred intervals into a candidate group. Message producers and consumers, links alone, detached work, and children outside the enclosing window supply no implicit blocking evidence. Heuristic output is labeled as inference. Recorded time outside modeled waits also remains unattributed.

## Acceptance and bounds

Verify delayed parallel branches, nested waits, ties and opposing uncertainty, asynchronous decoys, missing links and parents, and large nanosecond epochs. A separate exhaustive offset check on small synthetic windows challenges candidate selection. An actual browser must import a trace, render timings, inspect classified evidence and export a repeatable JSON result. Enforce limits on file bytes, spans, structural depth, links, and report size before release.

## Sources

- [OTLP JSON encoding](https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding) defines JSON trace identifiers and timestamp representation.
- [OpenTelemetry traces data model](https://opentelemetry.io/docs/specs/otel/trace/data-model/) defines parentage, links and trace reconstruction independently of physical clocks.
- [CRISP, USENIX ATC 2022](https://www.usenix.org/conference/atc22/presentation/zhang-zhizhou) motivates examining waits through parallel and nested work.
- [Jaeger clock adjustment](https://pkg.go.dev/github.com/jaegertracing/jaeger/cmd/query/app/querysvc/v2/adjuster#CorrectClockSkew) illustrates a separate trade-off for retiming trace presentation.

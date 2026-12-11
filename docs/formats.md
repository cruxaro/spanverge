# Trace and analysis formats

## OTLP/HTTP JSON

Import a JSON object with `resourceSpans[].scopeSpans[].spans[]`. The reader uses trace and span IDs, optional parent IDs, names, kind enums, start and end times, links, and reported dropped links. Unknown fields are ignored. IDs use the hexadecimal OTLP representation. Times use decimal strings in Unix nanoseconds. Safe JSON integers are accepted for small synthetic times. A file may contain up to 2,500 records, 32 links per record, and 5 MB of UTF-8 input. Each span can last up to seven days. Repeated identical normalized records are coalesced, and conflicting IDs within a trace reject the file.

Resources supply clock and service identity. The explicit resource attribute `spanverge.clock.domain` takes priority and includes the prefix `explicit:` in the inspector. Otherwise the clock key derives from service namespace, name and instance, host and process, or the one-based resource group index. The displayed clock key is exact.

## Version 1 evidence wrapper

Use the [dispatch fixture](../examples/dispatch.trace.json) as a complete working example. A wrapper contains these fields.

| Field | Meaning |
| --- | --- |
| `version` | Integer 1 |
| `otlp` | The OTLP JSON object |
| `clockOffsets` | List of clocks, each with `clock`, signed decimal `correctionNs` added to its clock and nonnegative `uncertaintyNs` |
| `waits` | List of explicit waits. Each uses `traceId`, `waiterSpanId`, `startOffsetNs`, `resumeOffsetNs`, and `forSpanIds`. The two local offsets are relative to the waiter's recorded start. |

Clock entries must name imported clocks. Supply the reference clock's zero correction when comparing it with another clock. Use fixed offsets from independent clock evidence. The correction limit is one day in either direction. Uncertainty is bounded to an hour for each clock. Same-clock time differences use no correction. For two calibrated domains, the displayed bound adds the respective uncertainty amounts. Domains with no shared calibration remain unaligned.

Waits model waiting for all referenced spans. A waiter can have up to 64 distinct nonoverlapping windows within its own duration. An awaited ID can be absent when the trace is partial. A wait with missing or inconsistent completion evidence is marked incomplete. Nominal time after the observed last completion is displayed separately from the candidate path. Races, uninstrumented cross-domain sequencing, drift within a trace, and missing application work require evidence outside this model.

## Analysis export

The export identifies its trace and anchor, records aligned and raw offsets, keeps structural edges and clock evidence in the span rows, and shows all modeled waits with candidate outcomes. Every absolute and relative nanosecond integer is a decimal string. Path intervals use each row's original clock axis.

A local candidate denotes a feasible last observed completion under the available wait and clock model. A path candidate also satisfies shared-clock finish-order constraints on the nested branch used to reach it. A bounded analysis can leave alternatives unexpanded, which the report labels. Where evidence is incomplete or only inferred, use it as a hypothesis. Waits for disjoint time windows can each contribute to a single path. Overlapping completions remain parallel alternatives. Candidate durations must not be summed as request latency.

The browser processes the files locally and keeps them in session memory. The loopback server serves static assets only. The analysis includes names and IDs from the uploaded trace. Review it before sharing.

# Mercury M01 executed evidence

Generated from CI artifacts. Counts: pass 18, partial 3, not run 1. The stock column is judged on the stock outcome against the same requirement, so a stock run that completed but let a denied tool run is a fail.

| Area | Requirement | Mercury | Evidence | Stock Hermes verdict | Stock outcome |
| --- | --- | --- | --- | --- | --- |
| Build | Pinned fork builds with --locked on an Apple Silicon macOS runner; provenance recorded | pass | rustc rustc 1.100.1 (20ddd0171 2026-11-25); lock 554101c9c61d; 324s with a restored cargo target cache (not a clean build); binary 4f8ff8e8421e, 84252912 bytes; 4 linked libs; upstream main e2fef0c is 4 ahead and 0 behind the pin (pin is an ancestor) | — | — |
| Runtime | No Python, Python host, personal Hermes home or desktop; loopback only | partial | sandboxed run; trace captured; exec events 7; programs executed: <DISPOSABLE_ROOT>/bin/hermes-gateway x7; python programs executed 0; python paths touched 0; sandbox denials 0 (plus 1 CoreFoundation ~/.CFUserTextEncoding read); personal home paths 1; gap: the approved terminal command's /bin/bash was not reported | — | — |
| Protocol | M01 Port 0 startup, gateway.ready, runtime.describe, rpc.discover captured | pass | — | — | — |
| Protocol | M02 Unsupported creation parameters and upstream-only methods recorded | pass | — | — | — |
| Lifecycle | M03 create, attach, stream, approve, deny, cancel, interrupt, reconnect, retry | pass | {"interrupt":"interrupted","denial":"denied_no_effect"} | pass | "interrupted" |
| Authority | M04 Unauthorized mutation rejected with no state change | pass | — | — | — |
| Memory | M05 Persistent recall and resumed session across restart | pass | {"recall":"recalled","resumed":"history_carried"} | pass | "recalled" |
| Memory | M06 Two bots keep isolated memories | partial | — notes: bots were registered by seeding bots.json because the gateway exposes no bot creation RPC | — | — |
| Skills | M07 Reviewed skill revision | pass | {"staged_for_review":true,"approved_applied":true,"stale_refused":true} | pass | {"staged_for_review":true,"approved_applied":true} |
| Delegation | M08 Bounded delegation | pass | {"children":2,"depth_capped":true,"fanout_capped":true} | fail | {"children":2,"depth_capped":false,"fanout_children":7} |
| MCP | M09 Quirky MCP pipeline proposal | pass | {"effects":1,"approval_gate":true} | pass | {"effects":1,"approval_gate":true} |
| Policy | M10 Tool denial | pass | "denied_no_effect" | fail | "ran" |
| Scheduling | M11 Scheduled wake, idempotent trigger | pass | {"scheduled_runs":1,"trigger_runs":1} | pass | {"scheduled_runs":1} |
| Recovery | M12 Crash mid-turn: no replay, unknown held until resolved | pass | — | — | — |
| Runtime | M13 Idle process tree, open files and sockets | pass | — | — | — |
| Scale | Avatar + 5 active bots + 20 dormant: lazy per-profile owners | pass | cold start median 106.53 ms; first delta median 14.53 ms; idle RSS max 173.69 MiB over 6 processes; idle CPU 2.27% of a core; lazy wake 196.5 ms | — | — |
| Scale | Shared gateway host as an isolation mode | partial | 6 profiles in 1 process: ready 439.47 ms, idle RSS max 83.16 MiB; 26 profiles: ready 1372.52 ms, idle RSS max 92.91 MiB; memory leak to sibling: false; cross-profile ticket: refused: websocket error: ; provider credential shared by every mounted profile | — | — |
| Upstream suites | cargo test --test websocket | pass | test result: ok. 35 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 52.09s (110s) | — | — |
| Upstream suites | cargo test --test profile_host | pass | test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.79s (7s) | — | — |
| Upstream suites | cargo test --test managed_skills | pass | test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 1.54s (4s) | — | — |
| Live provider | Direct Anthropic test | not run | Not authorized for this qualification; fake providers only | — | — |
| Cleanup | Disposable profiles deleted after export | pass | mercury: true; scale: true; stock-hermes: true | — | — |

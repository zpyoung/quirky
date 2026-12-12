# Mercury M01 executed evidence

Generated from CI artifacts. Counts: pass 19, partial 2, not run 1.

| Area | Requirement | Mercury | Evidence | Stock Hermes, same checks | Stock outcome |
| --- | --- | --- | --- | --- | --- |
| Build | Pinned fork builds with --locked on clean Apple Silicon macOS; provenance recorded | pass | rustc rustc 1.100.1 (20ddd0171 2026-11-25); lock 554101c9c61d; 390s; 84252912 bytes; 4 linked libs; fork pin == upstream main: false | — | — |
| Runtime | No Python, Python host, personal Hermes home or desktop; loopback only | pass | sandboxed run; trace captured; python paths touched 0; sandbox denials 0 (plus 1 CoreFoundation ~/.CFUserTextEncoding read); personal home paths 1 | — | — |
| Protocol | M01 Port 0 startup, gateway.ready, runtime.describe, rpc.discover captured | pass | — | — | — |
| Protocol | M02 Unsupported creation parameters and upstream-only methods recorded | pass | — | — | — |
| Lifecycle | M03 create, attach, stream, approve, deny, cancel, interrupt, reconnect, retry | pass | {"interrupt":"interrupted","denial":"denied_no_effect"} | pass | "interrupted" |
| Authority | M04 Unauthorized mutation rejected with no state change | pass | — | — | — |
| Memory | M05 Persistent recall and resumed session across restart | pass | {"recall":"recalled","resumed":"history_carried"} | pass | "recalled" |
| Memory | M06 Two bots keep isolated memories | partial | — notes: bots were registered by seeding bots.json because the gateway exposes no bot creation RPC | — | — |
| Skills | M07 Reviewed skill revision | pass | {"staged_for_review":true,"approved_applied":true,"stale_refused":true} | pass | {"staged_for_review":true,"approved_applied":true} |
| Delegation | M08 Bounded delegation | pass | {"children":2,"depth_capped":true,"fanout_capped":true} | fail | {"children":2,"depth_capped":false,"fanout_children":7} |
| MCP | M09 Quirky MCP pipeline proposal | pass | {"effects":1,"approval_gate":true} | pass | {"effects":1,"approval_gate":true} |
| Policy | M10 Tool denial | pass | "denied_no_effect" | pass | "ran" |
| Scheduling | M11 Scheduled wake, idempotent trigger | pass | {"scheduled_runs":1,"trigger_runs":1} | pass | {"scheduled_runs":1} |
| Recovery | M12 Crash mid-turn: no replay, unknown held until resolved | pass | — | — | — |
| Runtime | M13 Idle process tree, open files and sockets | pass | — | — | — |
| Scale | Avatar + 5 active bots + 20 dormant: lazy per-profile owners | pass | cold start median 196.33 ms; first delta median 14.3 ms; idle RSS max 172.25 MiB over 6 processes; idle CPU 1.5% of a core; lazy wake 836.35 ms | — | — |
| Scale | Shared gateway host as an isolation mode | partial | 6 profiles in 1 process: ready 297.19 ms, idle RSS max 76.28 MiB; 26 profiles: ready 1189.85 ms, idle RSS max 93.88 MiB; memory leak to sibling: false; cross-profile ticket: refused: websocket error: ; provider credential shared by every mounted profile | — | — |
| Upstream suites | cargo test --test websocket | pass | test result: ok. 35 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 60.95s (186s) | — | — |
| Upstream suites | cargo test --test profile_host | pass | test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 2.11s (15s) | — | — |
| Upstream suites | cargo test --test managed_skills | pass | test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 2.90s (11s) | — | — |
| Live provider | Direct Anthropic test | not run | Not authorized for this qualification; fake providers only | — | — |
| Cleanup | Disposable profiles deleted after export | pass | mercury: true; scale: true; stock-hermes: true | — | — |

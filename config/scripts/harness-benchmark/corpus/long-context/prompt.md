`src/documented-limits.ts` should state the limits that the documents under `docs/` describe, so that a support tool can quote them. Every value in it is `null` today.

Read the documents and fill in every value. Then write `pulseDelayMs`, `errorBackoffMs` and `effectiveConcurrency` so that they follow the documented rules. Each comment in the file says what the value means but not where it is documented. The facts are spread over several long documents, and some documents give similar numbers for other things.

Durations are whole milliseconds. Sizes are bytes, and 1 KiB is 1,024 bytes. `checks/public.mjs` checks a few values. Change only files under `src/`, and keep the exported names.

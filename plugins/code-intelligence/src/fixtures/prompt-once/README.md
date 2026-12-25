# One prompt, approved and recorded

- `scenarios.md` and `approved-scope.json`: the scenario "A prompt is sent once". A host test writes and compares
  `approved-scope.json` from a real objective.
- `recovered-and-duplicated.json`: a run of that scenario. Spans 1 to 4 are those of
  [`../interrupted-loop/recovered.json`](../interrupted-loop/recovered.json), which the recovery fixtures recorded.
  Spans 5 and 6 are **handmade**: two successful sends of a second operation, `loop-1:2`. The run has a name of its own,
  and `quirky.coverage.expected` went from 4 to 6 because the program now says it made six spans.

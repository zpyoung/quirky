# Pi Durable prototype results

## Kill and reopen

pi-durable 1.11.0, Node 22.24.0, linux-x64. SIGKILL of the worker process. Power loss was not tested.

Result: every case behaved as recorded. Random rounds that went wrong without the guards: 10 of 24.

| Profile           | Runs | silentInputLoss | duplicateMutations | unauthorizedReplays | simultaneousWriters | unreportedUnknowns |
| ----------------- | ---- | --------------- | ------------------ | ------------------- | ------------------- | ------------------ |
| library           | 28   | 1               | 3                  | 1                   | 2                   | 1                  |
| guarded           | 62   | 0               | 0                  | 0                   | 0                   | 0                  |
| unguarded-control | 24   | 0               | 12                 | 0                   | 0                   | 0                  |

| Case                                  | Interrupts                       | Exit point             | Library alone                               | With host guards |
| ------------------------------------- | -------------------------------- | ---------------------- | ------------------------------------------- | ---------------- |
| input-before-commit                   | input                            | before intent          | none                                        | none             |
| input-before-acknowledgement          | input                            | before acknowledgement | none                                        | none             |
| input-never-delivered                 | input                            | before intent          | none                                        | none             |
| steer-before-acknowledgement          | input                            | before acknowledgement | none                                        | none             |
| equal-messages-with-their-own-ids     | input                            | before acknowledgement | none                                        | none             |
| request-id-reused-for-another-message | nothing                          | none                   | silentInputLoss 1                           | none             |
| model-requested                       | model streaming                  | after intent           | none                                        | none             |
| model-streaming                       | model streaming                  | after the side effect  | none                                        | none             |
| model-killed-until-retries-end        | model streaming                  | after intent           | none                                        | none             |
| safe-read                             | safe read                        | after the side effect  | none                                        | none             |
| edit-before-effect                    | file mutation before its receipt | after intent           | none                                        | none             |
| edit-after-effect                     | file mutation before its receipt | after the side effect  | none                                        | none             |
| edit-after-effect-model-asks-again    | file mutation before its receipt | after the side effect  | duplicateMutations 1                        | none             |
| edit-after-effect-receipt-found       | file mutation before its receipt | after the side effect  | not run                                     | none             |
| edit-before-effect-receipt-absent     | file mutation before its receipt | after intent           | not run                                     | none             |
| edit-after-receipt                    | file mutation after its receipt  | before acknowledgement | not run                                     | none             |
| ci-after-trigger                      | sleeping CI wait                 | after the side effect  | none                                        | none             |
| ci-parked                             | sleeping CI wait                 | after intent           | none                                        | none             |
| ci-result-before-acknowledgement      | sleeping CI wait                 | before acknowledgement | none                                        | none             |
| approval-parked-then-allowed          | pending approval                 | before intent          | none                                        | none             |
| approval-parked-then-refused          | pending approval                 | before intent          | none                                        | none             |
| approval-before-acknowledgement       | pending approval                 | before acknowledgement | none                                        | none             |
| child-created                         | child execution                  | after intent           | none                                        | none             |
| child-edit-after-effect               | child execution                  | after the side effect  | none                                        | none             |
| child-edit-parent-asks-again          | child execution                  | after the side effect  | duplicateMutations 1                        | none             |
| stop-before-commit                    | cancel                           | before intent          | unauthorizedReplays 1                       | none             |
| stop-while-cancelling                 | cancel                           | after intent           | none                                        | none             |
| stop-before-acknowledgement           | cancel                           | before acknowledgement | none                                        | none             |
| stop-after-edit-effect                | nothing                          | none                   | unreportedUnknowns 1                        | none             |
| second-owner-while-first-edits        | nothing                          | none                   | duplicateMutations 1, simultaneousWriters 1 | none             |
| second-owner-while-first-is-idle      | nothing                          | none                   | simultaneousWriters 1                       | none             |
| two-owners-start-together             | nothing                          | none                   | not run                                     | none (5 runs)    |
| first-owner-stopped-not-dead          | nothing                          | none                   | not run                                     | none             |
| owner-killed-while-rival-waits        | file mutation before its receipt | after the side effect  | not run                                     | none             |
| kill-anywhere                         | anything                         | arbitrary              | duplicateMutations 2 (24 runs)              | none (24 runs)   |

## Quirky paths compared

| Capability                           | ACP as Quirky drives a plugin agent | ACP with private requests | Narrow adapter |
| ------------------------------------ | ----------------------------------- | ------------------------- | -------------- |
| stable request identity              | unsupported                         | supported                 | supported      |
| load after a crash                   | partial                             | partial                   | supported      |
| steering that keeps the running work | unsupported                         | supported                 | supported      |
| cancellation                         | partial                             | same as acp               | supported      |
| parked approval after a crash        | unsupported                         | supported                 | supported      |
| task telemetry                       | partial                             | supported                 | supported      |
| authoritative receipt lookup         | unsupported                         | supported                 | supported      |

## Measurements (Node 22.24.0, linux-x64, 4 CPUs)

| Measured                             | Samples | Median | p95   | Max   |
| ------------------------------------ | ------- | ------ | ----- | ----- |
| Runtime alone, ms                    | 20      | 25.4   | 28.3  | 30.4  |
| Cold start from packages, ms         | 20      | 133.5  | 145.3 | 151.6 |
| Cold start from one bundled file, ms | 20      | 80.3   | 90.4  | 94.5  |
| Recovery of one parked turn, ms      | 20      | 152.2  | 192.5 | 236.6 |
| Recovery after 200 turns, ms         | 20      | 155.1  | 179.6 | 193.2 |
| CPU to start and resume, ms          | 5       | 175.6  | 213.3 | 213.3 |
| CPU while parked, ms per second      | 5       | 3.3    | 6.1   | 6.1   |
| Memory while parked, MB resident     | 5       | 65.9   | 66.5  | 66.5  |

| Size                                        | Value      |
| ------------------------------------------- | ---------- |
| Installed packages                          | 92         |
| Installed files                             | 13868      |
| Installed size, MB                          | 105.1      |
| Worker as one file, MB                      | 0.4        |
| Library with every provider as one file, MB | 3.1        |
| Database after 200 turns, MB                | 4.6        |
| Packages with install scripts (skipped)     | protobufjs |

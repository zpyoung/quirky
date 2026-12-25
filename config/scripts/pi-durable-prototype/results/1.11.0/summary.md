# Pi Durable prototype results

## Kill and reopen

pi-durable 1.11.0, Node 22.24.0, linux-x64. SIGKILL of the worker process. Power loss was not tested.

Result: every case behaved as recorded. Random rounds that went wrong without the guards: 9 of 24. Of 47 random kills with the guards, 11 hit a worker that was still reopening after an earlier kill, and a person pressed Stop in 8 rounds.

| Profile           | Runs | silentInputLoss | duplicateMutations | unauthorizedReplays | simultaneousWriters | unreportedUnknowns |
| ----------------- | ---- | --------------- | ------------------ | ------------------- | ------------------- | ------------------ |
| library           | 30   | 1               | 3                  | 2                   | 2                   | 1                  |
| guarded           | 69   | 0               | 0                  | 0                   | 0                   | 0                  |
| unguarded-control | 24   | 0               | 6                  | 12                  | 0                   | 1                  |

| Case                                     | Interrupts                       | Exit point             | Library alone                                                                                                  | With host guards |
| ---------------------------------------- | -------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------- |
| killed-while-the-file-is-made            | nothing                          | before any work        | not run                                                                                                        | none             |
| input-before-commit                      | input                            | before intent          | none                                                                                                           | none             |
| input-before-acknowledgement             | input                            | before acknowledgement | none                                                                                                           | none             |
| input-killed-again-while-resending       | input                            | before acknowledgement | none                                                                                                           | none             |
| input-never-delivered                    | input                            | before intent          | none                                                                                                           | none             |
| steer-before-acknowledgement             | input                            | before acknowledgement | none                                                                                                           | none             |
| equal-messages-with-their-own-ids        | input                            | before acknowledgement | none                                                                                                           | none             |
| receipts-read-while-no-worker-runs       | input                            | before acknowledgement | not run                                                                                                        | none             |
| request-id-reused-for-another-message    | nothing                          | none                   | silentInputLoss 1                                                                                              | none             |
| model-requested                          | model streaming                  | after intent           | none                                                                                                           | none             |
| model-streaming                          | model streaming                  | after the side effect  | none                                                                                                           | none             |
| model-killed-until-retries-end           | model streaming                  | after intent           | none                                                                                                           | none             |
| safe-read                                | safe read                        | after the side effect  | none                                                                                                           | none             |
| edit-before-effect                       | file mutation before its receipt | after intent           | none                                                                                                           | none             |
| edit-after-effect                        | file mutation before its receipt | after the side effect  | none                                                                                                           | none             |
| edit-after-effect-model-asks-again       | file mutation before its receipt | after the side effect  | duplicateMutations 1                                                                                           | none             |
| edit-after-effect-receipt-found          | file mutation before its receipt | after the side effect  | not run                                                                                                        | none             |
| edit-before-effect-receipt-absent        | file mutation before its receipt | after intent           | not run                                                                                                        | none             |
| edit-settled-by-a-person                 | file mutation before its receipt | after the side effect  | not run                                                                                                        | none             |
| edit-after-receipt                       | file mutation after its receipt  | before acknowledgement | not run                                                                                                        | none             |
| ci-after-trigger                         | sleeping CI wait                 | after the side effect  | none                                                                                                           | none             |
| ci-parked                                | sleeping CI wait                 | after intent           | none                                                                                                           | none             |
| ci-result-before-acknowledgement         | sleeping CI wait                 | before acknowledgement | none                                                                                                           | none             |
| approval-parked-then-allowed             | pending approval                 | before intent          | none                                                                                                           | none             |
| approval-parked-then-refused             | pending approval                 | before intent          | none                                                                                                           | none             |
| approval-before-acknowledgement          | pending approval                 | before acknowledgement | none                                                                                                           | none             |
| child-created                            | child execution                  | after intent           | none                                                                                                           | none             |
| child-edit-after-effect                  | child execution                  | after the side effect  | none                                                                                                           | none             |
| child-edit-parent-asks-again             | child execution                  | after the side effect  | duplicateMutations 1                                                                                           | none             |
| stop-before-commit                       | cancel                           | before intent          | unauthorizedReplays 1                                                                                          | none             |
| stop-killed-again-before-it-is-applied   | cancel                           | before intent          | not run                                                                                                        | none             |
| stop-killed-again-while-applied          | cancel                           | after intent           | not run                                                                                                        | none             |
| stop-before-a-lost-message-is-sent-again | cancel                           | before intent          | unauthorizedReplays 1                                                                                          | none             |
| stop-while-cancelling                    | cancel                           | after intent           | none                                                                                                           | none             |
| stop-before-acknowledgement              | cancel                           | before acknowledgement | none                                                                                                           | none             |
| stop-after-edit-effect                   | nothing                          | none                   | unreportedUnknowns 1                                                                                           | none             |
| second-owner-while-first-edits           | nothing                          | none                   | duplicateMutations 1, simultaneousWriters 1                                                                    | none             |
| second-owner-while-first-is-idle         | nothing                          | none                   | simultaneousWriters 1                                                                                          | none             |
| two-owners-start-together                | nothing                          | none                   | not run                                                                                                        | none in 5 runs   |
| first-owner-stopped-not-dead             | nothing                          | none                   | not run                                                                                                        | none             |
| owner-killed-while-rival-waits           | file mutation before its receipt | after the side effect  | not run                                                                                                        | none             |
| kill-anywhere                            | anything                         | arbitrary              | random kills without the guards: duplicateMutations 6, unauthorizedReplays 12, unreportedUnknowns 1 in 24 runs | none in 24 runs  |

## Kill and reopen on the app's Electron runtime

pi-durable 1.11.0, Electron 45.6.1 as Node 24.23.0, linux-x64. SIGKILL of the worker process. Power loss was not tested.

Result: every case behaved as recorded. Random rounds that went wrong without the guards: 9 of 24. Of 47 random kills with the guards, 17 hit a worker that was still reopening after an earlier kill, and a person pressed Stop in 8 rounds.

| Profile           | Runs | silentInputLoss | duplicateMutations | unauthorizedReplays | simultaneousWriters | unreportedUnknowns |
| ----------------- | ---- | --------------- | ------------------ | ------------------- | ------------------- | ------------------ |
| library           | 30   | 1               | 3                  | 2                   | 2                   | 1                  |
| guarded           | 69   | 0               | 0                  | 0                   | 0                   | 0                  |
| unguarded-control | 24   | 0               | 3                  | 21                  | 0                   | 0                  |

| Case                                     | Interrupts                       | Exit point             | Library alone                                                                            | With host guards |
| ---------------------------------------- | -------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------- | ---------------- |
| killed-while-the-file-is-made            | nothing                          | before any work        | not run                                                                                  | none             |
| input-before-commit                      | input                            | before intent          | none                                                                                     | none             |
| input-before-acknowledgement             | input                            | before acknowledgement | none                                                                                     | none             |
| input-killed-again-while-resending       | input                            | before acknowledgement | none                                                                                     | none             |
| input-never-delivered                    | input                            | before intent          | none                                                                                     | none             |
| steer-before-acknowledgement             | input                            | before acknowledgement | none                                                                                     | none             |
| equal-messages-with-their-own-ids        | input                            | before acknowledgement | none                                                                                     | none             |
| receipts-read-while-no-worker-runs       | input                            | before acknowledgement | not run                                                                                  | none             |
| request-id-reused-for-another-message    | nothing                          | none                   | silentInputLoss 1                                                                        | none             |
| model-requested                          | model streaming                  | after intent           | none                                                                                     | none             |
| model-streaming                          | model streaming                  | after the side effect  | none                                                                                     | none             |
| model-killed-until-retries-end           | model streaming                  | after intent           | none                                                                                     | none             |
| safe-read                                | safe read                        | after the side effect  | none                                                                                     | none             |
| edit-before-effect                       | file mutation before its receipt | after intent           | none                                                                                     | none             |
| edit-after-effect                        | file mutation before its receipt | after the side effect  | none                                                                                     | none             |
| edit-after-effect-model-asks-again       | file mutation before its receipt | after the side effect  | duplicateMutations 1                                                                     | none             |
| edit-after-effect-receipt-found          | file mutation before its receipt | after the side effect  | not run                                                                                  | none             |
| edit-before-effect-receipt-absent        | file mutation before its receipt | after intent           | not run                                                                                  | none             |
| edit-settled-by-a-person                 | file mutation before its receipt | after the side effect  | not run                                                                                  | none             |
| edit-after-receipt                       | file mutation after its receipt  | before acknowledgement | not run                                                                                  | none             |
| ci-after-trigger                         | sleeping CI wait                 | after the side effect  | none                                                                                     | none             |
| ci-parked                                | sleeping CI wait                 | after intent           | none                                                                                     | none             |
| ci-result-before-acknowledgement         | sleeping CI wait                 | before acknowledgement | none                                                                                     | none             |
| approval-parked-then-allowed             | pending approval                 | before intent          | none                                                                                     | none             |
| approval-parked-then-refused             | pending approval                 | before intent          | none                                                                                     | none             |
| approval-before-acknowledgement          | pending approval                 | before acknowledgement | none                                                                                     | none             |
| child-created                            | child execution                  | after intent           | none                                                                                     | none             |
| child-edit-after-effect                  | child execution                  | after the side effect  | none                                                                                     | none             |
| child-edit-parent-asks-again             | child execution                  | after the side effect  | duplicateMutations 1                                                                     | none             |
| stop-before-commit                       | cancel                           | before intent          | unauthorizedReplays 1                                                                    | none             |
| stop-killed-again-before-it-is-applied   | cancel                           | before intent          | not run                                                                                  | none             |
| stop-killed-again-while-applied          | cancel                           | after intent           | not run                                                                                  | none             |
| stop-before-a-lost-message-is-sent-again | cancel                           | before intent          | unauthorizedReplays 1                                                                    | none             |
| stop-while-cancelling                    | cancel                           | after intent           | none                                                                                     | none             |
| stop-before-acknowledgement              | cancel                           | before acknowledgement | none                                                                                     | none             |
| stop-after-edit-effect                   | nothing                          | none                   | unreportedUnknowns 1                                                                     | none             |
| second-owner-while-first-edits           | nothing                          | none                   | duplicateMutations 1, simultaneousWriters 1                                              | none             |
| second-owner-while-first-is-idle         | nothing                          | none                   | simultaneousWriters 1                                                                    | none             |
| two-owners-start-together                | nothing                          | none                   | not run                                                                                  | none in 5 runs   |
| first-owner-stopped-not-dead             | nothing                          | none                   | not run                                                                                  | none             |
| owner-killed-while-rival-waits           | file mutation before its receipt | after the side effect  | not run                                                                                  | none             |
| kill-anywhere                            | anything                         | arbitrary              | random kills without the guards: duplicateMutations 3, unauthorizedReplays 21 in 24 runs | none in 24 runs  |

## Quirky paths compared

| Capability                           | ACP as Quirky drives a plugin agent | ACP with private requests | Narrow adapter |
| ------------------------------------ | ----------------------------------- | ------------------------- | -------------- |
| stable request identity              | unsupported                         | supported                 | supported      |
| load after a crash                   | partial                             | partial                   | supported      |
| steering that keeps the running work | unsupported                         | supported                 | supported      |
| cancellation                         | partial                             | supported                 | supported      |
| parked approval after a crash        | unsupported                         | supported                 | supported      |
| task telemetry                       | partial                             | supported                 | supported      |
| authoritative receipt lookup         | unsupported                         | supported                 | supported      |

## Measurements (Node 22.24.0, linux-x64, 4 CPUs)

| Measured                             | Samples | Median | p95   | Max   |
| ------------------------------------ | ------- | ------ | ----- | ----- |
| Runtime alone, ms                    | 20      | 20.8   | 25    | 25.9  |
| Cold start from packages, ms         | 20      | 257.6  | 320.7 | 330.6 |
| Cold start from one bundled file, ms | 20      | 119.2  | 128.2 | 133.9 |
| Recovery of one parked turn, ms      | 20      | 124.6  | 147.4 | 159.1 |
| Recovery after 200 turns, ms         | 20      | 278.1  | 329.9 | 364   |
| CPU to start and resume, ms          | 5       | 126.9  | 129.9 | 129.9 |
| CPU while parked, ms per second      | 5       | 0.2    | 0.2   | 0.2   |
| Memory while parked, MB resident     | 5       | 62.7   | 62.8  | 62.8  |

| Size                                        | Value      |
| ------------------------------------------- | ---------- |
| Installed packages                          | 92         |
| Installed files                             | 13868      |
| Installed size, MB                          | 105.1      |
| Worker as one file, MB                      | 1.1        |
| Library with every provider as one file, MB | 3.1        |
| Database after 200 turns, MB                | 4.6        |
| Packages with install scripts (skipped)     | protobufjs |

## Measurements (Electron 45.6.1, Node 24.23.0, linux-x64, 4 CPUs)

| Measured                             | Samples | Median | p95   | Max   |
| ------------------------------------ | ------- | ------ | ----- | ----- |
| Runtime alone, ms                    | 20      | 56.6   | 65.4  | 66.7  |
| Cold start from packages, ms         | 20      | 317.3  | 369.4 | 396.1 |
| Cold start from one bundled file, ms | 20      | 176.6  | 219.4 | 225.9 |
| Recovery of one parked turn, ms      | 20      | 156.6  | 173.5 | 178.6 |
| Recovery after 200 turns, ms         | 20      | 361.2  | 401.2 | 411.2 |
| CPU to start and resume, ms          | 5       | 162.3  | 165.5 | 165.5 |
| CPU while parked, ms per second      | 5       | 0.1    | 0.2   | 0.2   |
| Memory while parked, MB resident     | 5       | 103.6  | 103.7 | 103.7 |

| Size                                        | Value      |
| ------------------------------------------- | ---------- |
| Installed packages                          | 92         |
| Installed files                             | 13868      |
| Installed size, MB                          | 105.1      |
| Worker as one file, MB                      | 1.1        |
| Library with every provider as one file, MB | 3.1        |
| Database after 200 turns, MB                | 4.6        |
| Packages with install scripts (skipped)     | protobufjs |

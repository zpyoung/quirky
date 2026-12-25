# Pi Durable prototype results

## Real hosts and their workers, killed, raced and replaced

Node 22.24.0, linux. SIGKILL or SIGSTOP of real host and worker processes. Power loss was not tested. Result: every check held.

| Case                                                                      | Checks | Failed |
| ------------------------------------------------------------------------- | ------ | ------ |
| host killed: journal admission, before the save                           | 11     | none   |
| worker killed: journal admission, after the save                          | 10     | none   |
| host killed: journal admission, after the save                            | 10     | none   |
| worker killed: provider commit, before the message is saved               | 10     | none   |
| host killed: provider commit, before the message is saved                 | 11     | none   |
| worker killed: provider commit, after the message is saved                | 10     | none   |
| host killed: provider commit, after the message is saved                  | 11     | none   |
| worker killed: model request, before the answer                           | 10     | none   |
| host killed: model request, before the answer                             | 11     | none   |
| worker killed: model request, before the answer is saved                  | 10     | none   |
| host killed: model request, before the answer is saved                    | 11     | none   |
| worker killed: tool result, before the edit                               | 10     | none   |
| host killed: tool result, before the edit                                 | 11     | none   |
| worker killed: tool result, before its receipt                            | 10     | none   |
| host killed: tool result, before its receipt                              | 11     | none   |
| worker killed: tool result, after its receipt                             | 10     | none   |
| host killed: tool result, after its receipt                               | 11     | none   |
| worker killed: cancellation, before the save                              | 11     | none   |
| host killed: cancellation, before the save                                | 12     | none   |
| worker killed: cancellation, after the save                               | 11     | none   |
| host killed: cancellation, after the save                                 | 12     | none   |
| worker killed: wake, before the sleep                                     | 10     | none   |
| host killed: wake, before the sleep                                       | 11     | none   |
| worker killed: wake, after it                                             | 10     | none   |
| host killed: wake, after it                                               | 11     | none   |
| a stopped answer whose last words come after the worker took the stop     | 11     | none   |
| host killed in the middle of an answer, after 150 characters              | 10     | none   |
| host quit in the middle of an answer, after 150 characters                | 10     | none   |
| host quit in the middle of an answer, after 400 characters                | 10     | none   |
| host quit in the middle of an answer, after 700 characters                | 10     | none   |
| a second host that read the chat too early may not send                   | 10     | none   |
| a second host's message is taken before the worker has the first message  | 17     | none   |
| a second host's message is taken before the first message is saved        | 17     | none   |
| a second host's message is taken before the first edit is noted           | 17     | none   |
| a second host's message is taken before the first edit                    | 17     | none   |
| a second host's message is taken after the first edit, before its receipt | 17     | none   |
| a second host's message is taken after the first edit                     | 17     | none   |
| two hosts send to one chat at the same moment                             | 12     | none   |
| two hosts send at the same moment while no worker runs                    | 12     | none   |
| two hosts start together on work that is due                              | 9      | none   |
| a replaced host wakes and reports what its old worker said                | 11     | none   |
| an old worker commits after its lock was lost                             | 10     | none   |
| worker killed with two messages waiting for it                            | 1      | none   |
| a worker that no lease names still runs when a host opens the chat        | 10     | none   |
| the lease ran out while its host still runs, then after it died           | 9      | none   |
| the machine that owns the chat cannot be reached                          | 10     | none   |
| a saved task is of a version this worker cannot run                       | 12     | none   |
| a newer plugin saved the chat in a form this one cannot read              | 12     | none   |
| the saved session is one of another profile                               | 12     | none   |
| the plugin was replaced by a release from before owners                   | 12     | none   |
| the disk takes no more, then does again                                   | 9      | none   |
| an idle worker is put to rest and woken once, with no client              | 10     | none   |
| a signal that comes while no worker runs is kept                          | 8      | none   |
| a model is withdrawn while its chat waits                                 | 6      | none   |
| the spending record cannot be read while a chat waits, then can           | 6      | none   |
| host quit in the middle of a model's answer, and a person writes          | 4      | none   |
| host killed in the middle of a model's answer, and a person writes        | 4      | none   |
| worker killed in the middle of a model's answer, and a person writes      | 4      | none   |

Some of these depend on timing. In this run:

- host killed in the middle of an answer, after 150 characters. Shown 208 characters, saved 400.
- host quit in the middle of an answer, after 150 characters. Shown 200 characters, saved 232.
- host quit in the middle of an answer, after 400 characters. Shown 472 characters, saved 472.
- host quit in the middle of an answer, after 700 characters. Shown 748 characters, saved 748.
- two hosts send to one chat at the same moment. Taken: the message from-a.
- two hosts send at the same moment while no worker runs. Taken: the message from-a and the message from-b.

# Pi Durable prototype results

## Real hosts and their workers, killed, raced and replaced

Node 22.24.0, linux. SIGKILL or SIGSTOP of real host and worker processes. Power loss was not tested. Result: every check held.

| Case                                                            | Checks | Failed |
| --------------------------------------------------------------- | ------ | ------ |
| worker killed: journal admission, before the save               | 9      | none   |
| host killed: journal admission, before the save                 | 10     | none   |
| worker killed: journal admission, after the save                | 9      | none   |
| host killed: journal admission, after the save                  | 10     | none   |
| worker killed: provider commit                                  | 9      | none   |
| host killed: provider commit                                    | 10     | none   |
| worker killed: tool result, before the edit                     | 9      | none   |
| host killed: tool result, before the edit                       | 10     | none   |
| worker killed: tool result, before its receipt                  | 9      | none   |
| host killed: tool result, before its receipt                    | 10     | none   |
| worker killed: tool result, after its receipt                   | 9      | none   |
| host killed: tool result, after its receipt                     | 10     | none   |
| worker killed: cancellation, before the save                    | 10     | none   |
| host killed: cancellation, before the save                      | 11     | none   |
| worker killed: cancellation, after the save                     | 10     | none   |
| host killed: cancellation, after the save                       | 11     | none   |
| worker killed: wake, before the sleep                           | 9      | none   |
| host killed: wake, before the sleep                             | 10     | none   |
| worker killed: wake, after it                                   | 9      | none   |
| host killed: wake, after it                                     | 10     | none   |
| two hosts send to one chat at the same moment                   | 10     | none   |
| a replaced host wakes and reports what its old worker said      | 11     | none   |
| an old worker commits after its lock was lost                   | 10     | none   |
| the lease ran out while its host still runs, then after it died | 9      | none   |
| the machine that owns the chat cannot be reached                | 10     | none   |
| a saved task is of a version this worker cannot run             | 12     | none   |
| a newer plugin saved the chat in a form this one cannot read    | 12     | none   |
| the saved session is one of another profile                     | 12     | none   |
| the plugin was replaced by a release from before owners         | 12     | none   |
| the disk takes no more, then does again                         | 9      | none   |
| an idle worker is put to rest and woken once, with no client    | 10     | none   |
| a signal that comes while no worker runs is kept                | 8      | none   |

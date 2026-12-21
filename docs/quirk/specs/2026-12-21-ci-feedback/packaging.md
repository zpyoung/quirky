# Startup packaging: build JavaScript on Linux

**Splitting finished sooner in both pairs but used more total runner time.** Each cell is one run on `bcf19d66c9b`, and all four passed the packaged tests.

| Runners | Build                                                                              | Feedback | Runner time                 |
| ------- | ---------------------------------------------------------------------------------- | -------- | --------------------------- |
| Busy    | [split](https://github.com/zpyoung/quirky/actions/runs/50893094677)                | 1006 s   | 923 s (Mac 705, Linux 218)  |
| Busy    | [serial](https://github.com/zpyoung/quirky/actions/runs/50893099836)               | 1164 s   | 852 s                       |
| Quiet   | [split](https://github.com/zpyoung/quirky/actions/runs/50896569672)                | 842 s    | 1077 s (Mac 830, Linux 247) |
| Quiet   | [parallel, macOS only](https://github.com/zpyoung/quirky/actions/runs/50896574343) | 987 s    | 956 s                       |

Feedback runs from run creation to last job completion. Splitting saved 158 s for 71 extra runner-seconds when busy, and 145 s for 121 when quiet. Mac time fell in both.

Transfer took 10 s busy. The quiet split spent 115 s on native helpers, 22 s waiting and 11 s downloading. A superseded run is excluded.

## Only startup packaging splits

It applies to ready, same-repository PRs on their first attempt, and to manual `split` dispatches, never to module experiments. Other runs build locally, including PR reruns, because a failed-jobs rerun doesn't rebuild the artifact.

Stock and candidate qualification stays serial. A [`parallel` trial](https://github.com/zpyoung/quirky/actions/runs/50885598710) took 1791 s against [serial](https://github.com/zpyoung/quirky/actions/runs/50885596729)'s 1628 s on `65434df82cf`, one run each.

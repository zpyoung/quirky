# Run History

Inspect live and archived pipeline runs, stage attempts and session costs. The run on screen follows Pipelines' live `run` resource. The list, and older versions of Pipelines, use the versioned `quirky.pipelines` v1 exports (`runs.list`, `runs.get`, `runs.changes`).

Use Node 24 and a Quirky CLI and host that support API 2 and `liveResources@1`. The standalone archive includes the SDK in `sdk/`. If copying this folder from Quirky source, copy `src/packages/plugin-sdk` into `sdk/` first.

```sh
npm install --ignore-scripts
npm test
npm run build
quirky plugin link .
npm run dev
```

Grant both `quirky.pipelines` and `lab.run-history` the target projects or folders on the owning host using `QUIRKY_PLUGIN_PROJECT_SCOPES`. Enable the plugin system in Settings → Plugins and review permissions. With more than one granted, choose between them at the top of the panel.

## What the panel shows

| State        | When                                                                             | On screen                                     |
| ------------ | -------------------------------------------------------------------------------- | --------------------------------------------- |
| Loading      | The first answer hasn't arrived                                                  | No run details yet                            |
| Live         | The host confirmed the run in the last 12 seconds or so                          | The run, its revision and when it was checked |
| Archived     | Live, for a run that was archived                                                | The same. Late costs still arrive             |
| Stale        | Pipelines isn't answering, or its costs are late                                 | The last valid revision                       |
| Reconnecting | An answer was lost or a call failed                                              | The last valid revision until it expires      |
| Fallback     | Pipelines has no live runs, or none that this version reads                      | The run from `runs.get`, until you refresh    |
| Unavailable  | The run is gone or replaced, the grant was withdrawn or Pipelines was turned off | Nothing about the run                         |

A run that can't be confirmed again is removed five minutes after its last read. Switching projects, losing a grant or turning Pipelines off removes everything of the old project at once.

## What it holds

- Only the selected run is followed, through one subscription for each visible panel. The host shares one read of Pipelines between panels of the same owner.
- A hidden panel releases its subscription and resumes from its last revision when it's shown again.
- A closed tab or a dropped connection can't release it. The host does, 60 seconds after the last waiting call, which lasts up to 12 seconds.
- The panel never opens the Pipelines database, starts work or runs anything in the background.

## Upgrade

| Host or plugin                              | Result                                                                                        |
| ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Quirky without `liveResources@1`            | Refuses 0.3.0. Stay on 0.2.0, which reads the same v1 exports.                                |
| Quirky with it, Pipelines without live runs | 0.3.0 works with the v1 exports and says that live updates need a newer Pipelines.            |
| Pipelines updated later                     | The next refresh follows the run live. Run History needs no change.                           |
| Update from 0.2.0 to 0.3.0                  | Asks for approval again, for `liveResources:read`. Preferences and the selected run are kept. |

Whether following a run costs a phone less than the v1 reads [hasn't been measured](https://github.com/zpyoung/quirky/blob/main/docs/architecture/run-history-subscription-benchmark.md#where-the-missed-rules-stand) yet.

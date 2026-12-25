# Trajectory store

A Quirky host can connect one local [TrajectDB](https://github.com/future-agi/trajectdb) and keep
trajectory events in it. The store is optional and off by default. Chats start and run without it.

A chat reaches the store only through [Observe](trace-observation.md#export-to-trajectdb), and only
after a person ran `quirky observe enable --export-to trajectdb` for its project. The store gets a
copy of Observe's redacted events. Everything else in it is synthetic. The chat journal stays the
record of what a chat did.

The store implements the `TrajectoryStore` contract in the
[plugin SDK](../readme/plugin-sdk.md). Its code is in `src/main/trajectory-store/`.

## Set it up

1. Download TrajectDB 1.13.2 for your Mac from its release page and check the SHA-256 against
   [`trajectdb-release.json`](../../src/shared/trajectdb-release.json).
2. Extract it anywhere. Quirky never downloads or updates it.
3. On the host, run:

   ```sh
   quirky trajectory-store enable --port 27318 --program /path/to/trajectdb
   quirky trajectory-store check
   ```

Any free port from 1024 works. Stay below 32768: the system gives higher ports to outgoing
connections, and one of those can hold yours. With `--program`, Quirky starts the server and stops it
when Quirky quits or you run `disable`. Quitting waits for the server to stop, about a second.

To run the server yourself, leave out `--program`. Run `enable`, then start the server with the key
file Quirky wrote:

```sh
trajectdb serve --data <data folder>/db --bind 127.0.0.1:27318 \
  --api-keys-file <data folder>/api-keys --clickhouse-tcp-port 0
```

Quirky never stops a server it did not start.

`enable --memory` keeps events in memory until Quirky quits. Use it for work without a server.

## States

`quirky trajectory-store status` returns the last known state at once. `check` tests again and waits.

| State          | Meaning                                                                             |
| -------------- | ----------------------------------------------------------------------------------- |
| `disabled`     | Off. Nothing runs.                                                                  |
| `connecting`   | A check or a start is running.                                                      |
| `ready`        | Every capability below passed on this instance.                                     |
| `incompatible` | Another version, or a server that answers without a key.                            |
| `degraded`     | A capability failed, or the last request failed. The next good request clears that. |
| `unavailable`  | No program, a used port, a refused key, a stopped server or another owner.          |

A request that gets 429 or 503 didn't fail in this sense. The store works and asks for time.

A host that is too old to have a store shows as `unavailable` with `host_too_old`.

Quirky lists a capability only after a synthetic trace proved it on the connected instance:

- `otlp-ingest`: events were written over OTLP/HTTP.
- `scoped-read`: one run was read back unchanged, and another run was empty.
- `trajectory-predicate`: a `TRAJECTORY` query matched the right step order and not the reverse.
- `scoped-purge`: the trace was deleted and read back empty.

After a store stops, Quirky tries again when something asks for it, at most every 30 seconds.

Quirky asks a server it did not start every 5 seconds whether it is still there. If that server is
gone, `status` says so. With `--program`, Quirky then starts one itself.

## Where it runs

Each Quirky host has its own store: the desktop app, or the server that runs the chats. Add
`--environment` to `status` or `check` to ask a server about its store. Run `enable` and `disable` on
the host itself, because `enable` names a program to run. Paired devices and agents are refused.

Events are scoped by project key and host, so folders and Git worktrees work the same way. There is
no phone screen or settings page.

One Quirky process owns a data folder. A second one shows `owned_elsewhere` and starts nothing. After
Quirky is killed, its server stops within seconds and the folder is free after about 10 seconds. If
Quirky quits before its server has stopped, the next one can connect to that server first. It starts
its own within seconds of the old one stopping.

## Access and data

- The server binds to `127.0.0.1` only. The ClickHouse port is off.
- Quirky creates a random key with a role that can write and delete rows but not administer the server.
- Status never contains the port, a path or the key. Those stay in files on the host.
- The server gets no inherited environment variables.

Settings are in `<user data>/trajectory-store/settings.json`. The data folder is
`<user data>/trajectory-store/trajectdb`, or the one you give with `--data-folder`. It holds
`api-keys` and `db`.

### Purge does not erase the disk

A purge removes rows from every query at once, also after a restart. TrajectDB 1.13.2 keeps the
deleted bytes in its write log, even after `OPTIMIZE`, `COMPACT` and `VACUUM`. To erase them, run
`quirky trajectory-store disable` and delete the data folder. The same holds for what Observe
exported: `quirky observe status` says so next to a confirmed erase.

Its audit log also keeps the text of each query, including the project key. We found no way to turn
that off. For this and other reasons SQLite stays the store that answers, and TrajectDB an optional export:
see the [workload comparison](trace-storage-trial.md#workload-comparison).

## Limits

| Limit                | Value                                                       |
| -------------------- | ----------------------------------------------------------- |
| Events               | 20,000 for the host. New ones get a `dropped` receipt.      |
| Spans from Observe   | 20,000 more for the host. New ones count as refused.        |
| Server memory        | About 350 MB at 20,000 events, over 1 GB at 50,000          |
| Memory for one query | 512 MB, for a server Quirky starts                          |
| Request deadline     | 5 seconds. 15 for a purge and for coverage after a restart. |
| Start deadline       | 30 seconds                                                  |
| Response size        | 16 MB                                                       |

After a restart, cursors answer `reset`. Sequences of purged events show as missing in coverage,
because nothing is kept about them.

## Tested version

Only 1.13.2 is accepted. Upstream builds it for Apple silicon and for Linux. There is no Intel Mac
build. CI runs the macOS and Linux x64 builds.

`trajectdb-release.json` pins the archive checksums. They were copied from the release's own checksum
file, so they prove that you have the file Quirky tested and that nobody changed it since. They don't
prove who built it. CI checks that separately with the build attestation, which names the upstream
release workflow and commit. Neither says that the program is safe.

### Upgrade

1. Change the version, commit and checksums in `trajectdb-release.json`. The
   [storage trial](trace-storage-trial.md) tests the same release.
2. Run `node config/scripts/trajectdb-conformance/run.mjs <download folder> <report.json>`. CI runs the
   same script on disposable instances.
3. Check the numbers under Limits and the purge behavior again. The script does not look for
   deleted bytes.
4. Copy the data folder of a disabled store before the new version opens it.

### Roll back

Run `disable`, put back the older program and the copy of the data folder, then run `enable`. Quirky
does not know whether an older TrajectDB can read a folder that a newer one opened. Without a copy,
start with an empty data folder. Chats are not affected.

## Remove it

Run `quirky trajectory-store disable`, then delete the data folder and the program.

# Issues profile import

This is the offline setup component of #1057. It does not switch Quirky away from the
current native tracker. Use a disposable copy of a profile until cutover. Never continue
using an old writer after the final import.

## Owner review

Quit desktop Quirky and stop the owning headless server, schedulers and connected
writers. Run Node 24 locally on that machine, from this directory. Use the absolute
profile path that contains the `issues` directory. Never send a profile or approval to
a paired device. The importer takes a SQLite write reservation and checks the YAML
again before publishing. It cannot prevent a stopped writer from being restarted later.

```sh
node import.mjs "$PROFILE" status
node import.mjs "$PROFILE" preview
node import.mjs "$PROFILE" apply "$APPROVAL"
node import.mjs "$PROFILE" status
```

Review the JSON from preview before using its exact `approval` value. Check table counts,
the number of repaired project counters, YAML conflicts and missing files, and the
number of quarantined records. The approval identifies this profile and snapshot.
A standalone review has no project catalog, so every project is reported by hash as
unmapped. Import grants no access. No issue text, project names or file paths appear
in the report. An exit code of 1 indicates refusal. Check available space, permissions,
the schema version, data integrity and that all writers are stopped.

To start explicitly empty, use `node import.mjs "$PROFILE" empty`. This creates no
source data. Both paths refuse to merge into an initialized store. No application,
session, job, notification, tracker integration or Ledger conversion runs during setup.

## Recovery

The private destination is `<profile>/plugin-data/quirky.issues/`. Protect the whole
directory like the original profile. The importer budgets 4 GiB by default, including
working copies. It keeps a SQLite online backup plus the original YAML under
`backup-<fingerprint>/`. Never copy a live database file by itself.

- Before publication, repeat apply with the same approval. If the snapshot changed,
  run `node import.mjs "$PROFILE" discard` to abandon only the inactive staging
  database, then repeat preview. Discard cannot remove a live store or backup.
- After publication, status and an identical apply return the stored receipt even
  without the source. Enabled rules and unfinished work require fresh owner review.
  Old offers and reservations confer no authority.
- Before any new writes, to restore the pre-cutover profile, stop every writer,
  retain the entire existing profile, and restore the backup into an empty
  `issues/` directory in a separate recovery copy of the profile. Verify the
  fingerprint and counts before using the restored copy. There is no automatic
  rollback to native storage. After new writes, restore only a consistent backup
  of the plugin data including the receipt.

# Lane brief template

Write one `port-<lane>.md` per lane in the run folder. Keep it under a page. Lanes read `lane-rules.md` first, so don't repeat it here.

```markdown
# Lane: port-<lane>

<One paragraph: what this lane brings into Quirky, and which merged lanes or PRs it builds on.>

## Port

Each item names a bullet in the changes doc (`<changes doc path>`), under "<section>". The bullet lists the upstream PRs. The owner's note from the proposal follows the dash.

- <Bullet name>: <owner's note, verbatim from the proposal>
- <Owner decision from decisions.md, if any, as its own line>

## Leave out

- <Items in this area the proposal put under maybe or skip, and items another lane owns ("the <lane> lane took it")>

## Notes

- <Constraints that change how the code is written: data that must survive upgrade or downgrade, mixed-version phones and hosts, permission and credential rules, existing Quirky code to reuse instead of duplicating, folder workspaces>

## Verify

- Check host first, then CI. <Workflow to dispatch on the branch; for e2e.yml, list the selected specs as a JSON array in test_files.>
```

Checklist before launching:

- Every item traces to a "port" line in the proposal or an answer in `decisions.md`.
- No item is also in another lane's brief.
- Dependencies are recorded in `lanes.txt` in the run folder, one line per lane: `<lane> <dep> <dep>...`.
- Known security-sensitive areas get a Notes line: phone and remote callers never reach full access, credentials stay in protected stores, nothing deletes user data without a confirmed, revalidated request.

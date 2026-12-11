---
name: upstream-review
description: Use when asked to review upstream, find out what's new upstream, or run an upstream review of stablyai/orca. Lists upstream releases newer than the last reviewed one, sorts their changes into port, maybe and skip, and opens the proposal as a draft PR on zpyoung/quirky. Triggers on "review upstream", "what's new upstream", "upstream review".
---

# Upstream review

Quirky is an independent app that began as a copy of `stablyai/orca`; nothing from that project
merges in on its own. This skill proposes which of its changes the owner should port by hand. It
writes a proposal and opens a draft PR. It never ports code and never pushes to `main`.

## 1. Find the last reviewed version

Read `docs/upstream-review/last-review.md`. The version in it is the last release already reviewed.

## 2. List newer releases

```sh
gh release list -R stablyai/orca --exclude-drafts --limit 100
gh release view <tag> -R stablyai/orca
```

Keep only tags newer than the last reviewed version, oldest first. Read the notes of each. If there
are none, report "nothing new upstream" and stop.

## 3. Collect candidate changes

For each release, list every change with:

- what it fixes or adds, in one line
- its upstream PR link
- whether it touches code Quirky removed: Stably services, Windows/Linux/WSL, the hosted relay,
  Bitbucket, Gitea, Azure DevOps

A change that touches removed code is skipped, and the reason names what was removed.

## 4. Write the proposal

Write two files:

- `docs/upstream-review/<YYYY-MM-DD>-orca-changes.md`: every candidate change grouped by feature
  area (Terminals, Browser, Phone app, ...), one bullet per feature naming the releases, what it does
  and its upstream PR links. Port lanes read this, so name each bullet clearly.
- `docs/upstream-review/<YYYY-MM-DD>.md`: the range reviewed at the top, then three lists (port,
  maybe, skip) under the same area headings. Each entry is one line: the changes-doc bullet name and
  a one-line reason. End with "Open questions": decisions only the owner can make, such as product
  behavior, dropping a whole feature, or a new dependency or minimum OS version. Each question gets
  options and a recommended answer.

Finish by setting `docs/upstream-review/last-review.md` to the newest release reviewed.

## 5. Open a draft PR

If an earlier proposal PR is still open and unmerged, don't open a second one: add the newer releases
to that PR's files and say so in a PR comment, so one proposal covers the whole unreviewed range.

Otherwise work on a branch, never `main`. Commit the three files and open a draft PR on `zpyoung/quirky`:

```sh
gh pr create --draft -R zpyoung/quirky --title "docs(upstream-review): <first tag> to <last tag>" --body "<one paragraph: range, counts of port / maybe / skip>"
```

Merging the PR is the owner's approval. The owner edits the lists and answers the open questions in
the PR, then merges. The merge records the new last-review version, and the upstream-port skill then
ports the "port" list. Don't merge it yourself, and don't edit `last-review.md` anywhere else.

## Schedule

The weekly "Upstream review and port" automation runs this skill first (minutes), then the
upstream-port skill, which resumes or starts the port of an approved proposal and can run for days.
To recreate it:

```sh
quirky automations create --name "Upstream review and port" --trigger weekly --day 1 --time 09:00 \
  --provider claude --repo <quirky repo selector> --workspace-mode new-per-run --base-branch origin/main --fresh-session \
  --prompt "Run the upstream-review skill for upstream releases newer than the last review. Then run the upstream-port skill: resume or start the port of any approved proposal, and coordinate it until it finishes."
```

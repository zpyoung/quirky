# Undo Pi's edits and review everything else a turn changed

After a `pi-bolt` turn, you should be able to remove Pi's edits with one click and keep your own later work. Changes Quirky can't attribute to Pi, such as those made by a command, should be easy to review and revert. This spec covers both. It implements section 7.1 of the Pi harness architecture document (`docs/architecture/pi-harness.md`), plus the part of section 4 that Undo needs.

## Conceptual model

Each turn's Changes card has up to two sections:

- **Edited by Pi:** changes Quirky can prove Pi made with its edit or write tool. These get one-click Undo.
- **Changed during this turn:** every other file that changed while Pi was working. Quirky doesn't claim to know who changed it. You review these in a diff tab and choose what to revert.

Undo and Revert change files only. The chat stays as it is, which makes them separate from chat rewind.

## Data flow

A small extension in the Pi-Bolt plugin saves a file just before and just after each edit or write. Quirky checks that the two versions differ only by what Pi asked for, and keeps them with the chat.

Quirky also compares the whole workspace at the start and end of each turn, as it does today. Whatever changed beyond Pi's proven edits goes in the second section.

When you undo or revert, the computer that owns the files does the work. It reads the current files, asks open Quirky windows for unsaved text, removes the change with Git's three-way merge, checks again and writes. Quirky adds a note about it to your next message, so Pi knows.

## Key decisions and rationale

**An extension saves the versions.** Pi keeps its own edit tools, so its behavior doesn't change. Having Quirky make the edits would give a stronger record, but Quirky would own edit behavior the architecture document says not to rebuild. Working the versions out from turn snapshots would be quicker to build, but it's a guess.

**Quirky verifies before it claims.** Another program can write between the save and Pi's edit. If the two versions differ by anything Pi didn't ask for, the file loses one-click Undo and moves to the second section.

**Undo reverses Pi's change and never restores a whole file over later work.** Restoring whole files is how other tools lose people's edits.

**Nothing starts selected in the diff tab.** Quirky can name other chats, terminal agents and editor saves it knows about, but it can't detect other programs.

**The start snapshot finishes before Pi gets your message.** Otherwise an early edit could count as part of the "before" version. Quirky waits up to five seconds. After that Pi starts anyway, and that turn's changes can be viewed but not reverted.

**Saved versions and snapshots last until you delete the chat or a storage limit is reached.** The oldest turns go first.

**The extension is approved with the plugin.** The approval says the agent also loads code from this plugin, and Quirky asks again if one byte changes. Quirky rechecks the file just before starting Pi and loads it from its full path. An open chat keeps the version it started with. If that version is gone from disk, Quirky refuses to reload it and asks you to start a new chat.

**It ships in three parts:**

1. **Turn preview:** the new card, the diff tab and Revert.
2. **Extension approval and saving:** the card looks the same, and Quirky starts saving exact versions.
3. **One-click Undo,** on the desktop and phone.

Parts 2 and 3 go ahead only if the [`pi-bolt` probe](../2026-12-22-pi-bolt-probe/logic.md) shows that saving before an edit and loading the extension both work. If saving doesn't work, both parts are dropped. If loading doesn't work, both wait for a new approach.

**Undo can't ship until three tests pass.** The other writer's work must survive each one:

- An outside editor saves while Pi runs a tool that only reads.
- A command and an outside editor change separate lines of the same file at the same time.
- A background process writes after the command that started it has finished.

## Behavior and scenarios

### Undo

1. **SC-1: Undo a small fix**
   - **Given** Pi edited two files with its edit tool and nothing has changed since, **when** you click Undo and confirm, **then** both files go back to their earlier contents and the card says so.
   - **Data before:** **src/retry.ts**: delay 200; **src/retry.test.ts**: expects 200
   - **Walkthrough:**
     1. The card shows "2 files changed" with View diff and Undo.
     2. You click Undo. The confirmation lists both files.
     3. You confirm. Quirky removes Pi's changes.
   - **Data after:** **src/retry.ts**: ✓ delay 400; **src/retry.test.ts**: ✓ expects 400; **Card**: "Undone, 2 files"
2. **SC-2: Undo one file**
   - **Given** Pi edited several files, **when** you click Undo on one of them and confirm, **then** only that file changes, and the others can still be undone.
3. **SC-3: Keep a later edit on other lines**
   - **Given** you edited a different part of the file after Pi, **when** you undo, **then** Pi's change is removed and yours stays. The confirmation says your later edit will be kept.
   - **Data before:** **src/retry.ts**: line 12 delay 200 (Pi); line 40 "max 5 tries" (you)
   - **Walkthrough:**
     1. You click Undo. The confirmation says "Your later edit to src/retry.ts will be kept."
     2. You confirm. The merge removes line 12's change.
   - **Data after:** **src/retry.ts**: ✓ line 12 delay 400; ✓ line 40 "max 5 tries"
4. **SC-4: A later edit touches the same lines**
   - **Given** you or a later turn changed the same or neighboring lines, **when** you undo a turn, **then** Quirky undoes the other files, leaves that one exactly as it is and offers Review.
   - **Data before:** **src/retry.ts**: delay 300 (you, over Pi's 200); **src/retry.test.ts**: expects 200 (Pi)
   - **Walkthrough:**
     1. You confirm Undo for both files.
     2. The test file merges cleanly. The other file overlaps.
   - **Data after:** **src/retry.ts**: ✗ not undone, still 300; **src/retry.test.ts**: ✓ expects 400; **Card**: "1 of 2 files undone"
5. **SC-5: The file has unsaved text**
   - **Given** the file is open with unsaved edits, **when** you undo, **then**:
     - unsaved edits on other lines stay unsaved, and Pi's change is removed from both the file and the unsaved text
     - a file with unsaved edits on the same or neighboring lines is left alone, and the confirmation says to save or discard them first
     - a file open in a window that doesn't answer is left alone
6. **SC-6: A file changes while the confirmation is open**
   - **Given** the confirmation is showing, **when** a file changes before you confirm, **then** Quirky uses the new contents and applies SC-3 or SC-4. It never writes over a change it hasn't checked.
7. **SC-7: A write fails partway**
   - **Given** you confirmed Undo for several files, **when** one can't be written, **then** Quirky puts back the files it already changed, says nothing was undone and offers Try again. If another program changed one of those files in the meantime, Quirky leaves it and names it.
8. **SC-8: Files Pi created or replaced**
   - **Given** Pi created a file, **when** you undo, **then** the file is removed only if it hasn't changed since. A file Pi replaced goes back to its earlier contents.
9. **SC-9: Pi is still working**
   - **Given** a turn is running in the chat, **when** you look at any card in it, **then** Undo is unavailable and says it will be ready when Pi finishes.
10. **SC-10: Undo isn't available**
    - **Given** a version wasn't saved, the extension didn't load or the saved versions were removed to free space, **when** you open the turn, **then** the card gives the reason. A failed save never stops Pi's edit.
11. **SC-11: Pi hears about it**
    - **Given** you undid or reverted something, **when** you send your next message, **then** a note that you can see in the chat tells Pi which files changed. Quirky doesn't start a model call by itself.
12. **SC-12: Undo an older turn**
    - **Given** later turns exist, **when** you undo an earlier one, **then** the same rules apply, and changes from later turns count as later edits.

### Turn preview

13. **SC-13: A command changed files**
    - **Given** a command ran and `pnpm-lock.yaml` changed, **when** the turn ends, **then** the file is listed under "Changed during this turn", never as changed by Pi.
    - **Data before:** **pnpm-lock.yaml**: retry 4.1.0
    - **Walkthrough:**
      1. Pi edits `src/retry.ts` with its edit tool, then runs `pnpm update retry`.
      2. The turn ends and Quirky compares the workspace.
    - **Data after:** **Edited by Pi**: src/retry.ts; **Changed during this turn**: ✓ pnpm-lock.yaml
14. **SC-14: Revert selected changes**
    - **Given** the diff tab is open, **when** you select changes and click Revert selected, **then** only those changes are removed, after the same checks as Undo. A change whose lines moved on is left alone and shown. Nothing starts selected.
15. **SC-15: Select all leaves created files out**
    - **Given** the turn created a file, **when** you click Select all, **then** the file isn't included. It has its own Delete this file button, which works only if the file hasn't changed since.
16. **SC-16: Deleted and renamed files**
    - **Given** the turn deleted or renamed a file, **when** you restore it, **then** it works only if the old path is free and the file hasn't changed since. Otherwise you get a diff to work from.
17. **SC-17: Someone else was working**
    - **Given** Quirky knows another chat, a terminal agent or an editor save was active, **when** you open the diff tab or the confirmation, **then** it names them.
18. **SC-18: Pi and a command changed the same file**
    - **Given** Pi edited a file with its edit tool and a command changed it too, **when** the turn ends, **then** the file is in both sections. Undo removes only the edit-tool part.
19. **SC-19: Proof fails**
    - **Given** an editor saved the file at the same moment as Pi's edit, **when** the saved versions differ by more than Pi asked for, **then** the file goes under "Changed during this turn" with no one-click Undo.
20. **SC-20: The workspace isn't a Git repository**
    - **Given** a folder without Git, **when** a turn ends, **then** Undo works for Pi's own edits. If a command ran, the card says Quirky can't list what it changed. A folder inside a Git repository counts as Git.

### Phone and remote hosts

21. **SC-21: Undo from the phone**
    - **Given** the computer that owns the files is online, **when** you tap Undo and confirm, **then** the result is the same as on the desktop. "Changed during this turn" can only be viewed. When that computer is offline, Undo is unavailable and says why.
22. **SC-22: Older versions**
    - **Given** a host or phone app from before this feature, **when** you open the chat, **then** Undo and Revert don't appear and the existing card still works.
23. **SC-23: Pi-Bolt's own view is off**
    - **Given** the plugin's chat view is disabled or crashed, **when** you open the chat in the built-in view, **then** the card, Undo and Revert work the same.

## Screens

The approved mock is [mock/mock.html](mock/mock.html), and its elements are listed in [mock/screens.md](mock/screens.md). It sets the layout and wording. Colors and styles come from Quirky's style guide.

- **Chat turn**
  - Default: a small turn is one line that opens to show its files, and matches mock
  - Mixed: two sections, each with its own action, and matches mock
  - Large: the first few files, then Show all, and matches mock
  - Undone, partial, running, undo off, error: each matches mock
- **Undo confirmation**
  - Default, one file, later edits, other writer, unsaved: each lists the files, adds a warning only when it applies, and matches mock
- **Turn changes tab**
  - Default: nothing selected, created file separate, and matches mock
  - Other writer, overlap, reverted, empty, loading, error: each matches mock
- **Phone**
  - Default, confirm, undone, offline: each matches mock

View diff opens the turn's changes in the same tab, with Pi's edits shown for reading.

## Scope and non-goals

The first version covers chats with `pi-bolt`. It leaves out:

- **Claude, Codex and regular Pi chats.** They keep today's card.
- **Chat rewind for Pi.** It stays off.
- **Redo.** The confirmation guards against a stray click.
- **Reverting command changes from the phone.**
- **Listing command changes in folders without Git.**
- **Holding Pi's edits as a draft** when they overlap your unsaved text. The architecture document wants this later.
- **Private copies of the workspace** for each chat or command.

## Decisions Locked

**Layout**

- Undo lives in the turn's Changes card
- One card with two sections
- Command changes are reviewed in a diff tab
- The phone can undo exact edits and view the rest

**Interaction**

- Undo covers the whole turn or one file
- It asks first
- It works on any turn in the chat
- Pi is told with your next message, in a note you can see
- No Redo in the first version (assumed)

**Information density**

- Small turns are one line you can open
- Large turns show the first few files, then Show all
- The confirmation lists the files and anything unusual
- When some files overlap, Quirky undoes the others

**Overlaps and other writers**

- Follow the architecture document: warn on overlap, name other writers, never overwrite their work (assumed)

**Approach**

- A small Pi extension saves the versions, and the turn preview ships first
- UX review: mock version 1 signed off with no comments

## Industry Insights

- Claude Code's checkpoints cover edits made with its file tools, and it warns that restoring can discard later changes to a file. [Checkpointing](https://code.claude.com/docs/en/checkpointing)
- Cursor users reported that restoring a checkpoint deleted files without asking. [Forum report](https://forum.cursor.com/t/subject-critical-bug-in-cursor-1-3-file-loss-on-undo/121766)
- Cline takes a snapshot after every tool use. Users reported waits of more than 20 seconds in large repositories. [Checkpoints](https://docs.cline.bot/core-workflows/checkpoints), [issue 4519](https://github.com/cline/cline/issues/4519)
- Agent writes can be lost when an editor holding unsaved text saves later. [Issue 70662](https://github.com/anthropics/claude-code/issues/70662)
- `git merge-file` reports the number of conflicts, capped at 127, and an error as a negative value. Its docs don't say how close two edits can be, or what happens with binary files. [Git docs](https://git-scm.com/docs/git-merge-file)
- Pi-Bolt's source shows that an extension can run before an edit and block it. The probe has yet to confirm this on the real program. [Pi-Bolt](https://github.com/opensec-git/Pi-Bolt)

## Deferred Ideas

- Revert for command changes in Claude, Codex and regular Pi chats
- Redo after an Undo
- Measuring how often Undo is used, reverted or blocked by overlaps, and how often `pi-bolt` edits files through commands
- `[tech-spec]` The storage limit for saved versions and snapshots
- `[tech-spec]` How Quirky asks open windows for unsaved text and holds autosave during an Undo
- `[tech-spec]` How the merge handles binary files, line endings, very large files and links
- `[tech-spec]` Which existing components the 13 mock elements listed as gaps in `mock/screens.md` should extend

## Glossary

- **Turn:** everything Pi does in response to one message.
- **Edit tool:** Pi's built-in `edit` and `write` tools, as opposed to commands it runs.
- **Exact edit:** a change with saved before and after versions that differ only by what Pi asked for.
- **Undo:** removing Pi's exact edits.
- **Revert:** removing changes you selected in the diff tab.
- **Three-way merge:** combining two sets of changes to the same file by comparing both with a shared starting version.
- **Extension:** code Pi loads that can watch or change what the agent does.

## Status & amendments

**Status:** Approved 2026-12-22

**Amendments:** None

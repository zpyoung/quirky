# Undo Turn

Five scenarios from `docs/quirk/specs/2026-12-22-undo-turn-preview/logic.md`, as they were approved.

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
4. **SC-6: A file changes while the confirmation is open**
   - **Given** the confirmation is showing, **when** a file changes before you confirm, **then** Quirky uses the new contents and applies SC-3 or SC-4. It never writes over a change it hasn't checked.

### Turn preview

13. **SC-13: A command changed files**
    - **Given** a command ran and `pnpm-lock.yaml` changed, **when** the turn ends, **then** the file is listed under "Changed during this turn", never as changed by Pi.
    - **Data before:** **pnpm-lock.yaml**: retry 4.1.0
    - **Walkthrough:**
      1. Pi edits `src/retry.ts` with its edit tool, then runs `pnpm update retry`.
      2. The turn ends and Quirky compares the workspace.
    - **Data after:** **Edited by Pi**: src/retry.ts; **Changed during this turn**: ✓ pnpm-lock.yaml

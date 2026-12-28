## ELI5

<!-- Simple high-level explanation, in plain language. No jargon. -->

## What Changed

<!-- Describe the change clearly and keep scope tight. Cover the before and after as the user experiences it, and the mechanism you changed — not just the symptom. -->

## Why

<!-- What problem does this solve, and why is this approach better than the alternatives you considered? -->

## Linked Issue

_If you do not have one and are an outside contributors, your PR **wiil** be ignored. Refs is not sufficient. Link an actual issue_
<!-- Link the issue this PR addresses, there should ALWAYS be one (for outside contributors) -->

Fixes #

## Visual Proof

- [ ] Visual change

<!-- For rendered changes, link the design plan, affected Storybook stories, sibling and UI review packet. Name the
     primary task, keyboard path, states covered and any intentional pixel differences.
     See docs/STYLEGUIDE.md#ui-review for the screenshot-first review process. -->

<!-- REQUIRED for UI / behavior changes. Please attach a BEFORE and AFTER that can easily tabbed/switched. Use videos for when appropriate over screenshots -->
<!-- If there is truly no visual or interaction change, write exactly: `N/A` and briefly say why. -->
<!-- For attachments NEVER add directly to the PR files (do not commit to files), use `gh image` extension or drag + drop (works for any attachment) -->

## Testing

<!-- How did you verify this? Steps a reviewer can follow. Which platforms did you actually test (macOS / Linux server / SSH)? -->

- [ ] I checked the affected workflow and linked the CI evidence
- [ ] Automated tests added/updated, or explained why not below

## AI Disclosure

<!-- Which AI model if anyone was used, please state the details -->

## Review

<!-- For agent-implemented UI changes: summarize the fresh AI review of the screenshots.
     List findings, fixes and unresolved concerns. If none, name the screens compared. -->

## Agent skill upstream boundary

- [ ] Not applicable, or this change copies or mechanically translates no upstream skill-installer source, tests, fixtures, registry entries, path tables, comments, or documentation.

## Notes

Ensure no issues in: Security, Cross-platoform support (Mac, Linux remote hosts), Remote SSH, Mobile, general backwards compatibility, performance

## Checklist

- [ ] This PR is small and focused
- [ ] I explained what changed and why (ELI5, the user-facing before/after, the mechanism, and why over the alternatives)
- [ ] Before/after screenshots or videos attached for UI changes, or `N/A` with reason
- [ ] Self-reviewed for correctness, security, and performance
- [ ] Cross-platform, SSH/remote, and path/shortcut impact considered (or N/A)
- [ ] CI covers lint, typechecking, tests and the affected builds

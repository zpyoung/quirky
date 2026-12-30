# Quirky in Storybook

A reviewer should be able to send a link to the exact Quirky state under discussion without sharing a workspace, connecting an account or reproducing a failure. Opening the link starts a fresh example. Existing Issues and CoLab links and discussion anchors must keep working.

## Scope

Cover every user-facing screen, panel, dialog and reusable control in desktop, paired web, mobile and first-party plugins. Include distinct responsive layouts, secondary windows, overlays and recovery paths. A one-off row belongs in its parent unless it is itself a reusable control.

- **Shell and workspaces:** rails, docks, projects, folders, worktrees, remote hosts, search, tabs, commands, status, notifications, cleanup and space management.
- **Work tools:** terminal, editor, files, previews, browser, emulator, artifacts, ports, source control, diffs, checks, reviews, Tasks and projects across GitHub, GitLab, Linear and Jira.
- **Agents:** launch, continuation, chat, approvals, Avatar, bots, skills, activity, Needs You, dashboards, usage, automations, loops, objectives and supervision.
- **Setup and settings:** first run, import, guides, feature discovery, permissions, connections, every settings section, plugin management, updates and recovery.
- **Clients:** web pairing and security, phone and tablet shell, all mobile web routes, native screens, macOS menus and permission windows.
- **Bundled plugins:** Issues, System Explorer, Pipelines, Project Resources, Workstreams, Brainstorm and Navigation Shortcuts.
- **Optional first-party contributions:** Evaluations, Ownership, Pi Bolt, Pi Durable, Portuguese and Multipass recipes. Show contributions without a standalone view in the host controls that expose them.

Exclude examples, third-party plugins and nonvisual internals. Do not redesign Quirky, launch real workloads or claim a browser story verifies native device behavior.

## Decisions Locked

### Finding a view

- Organize by product area, with dedicated Controls, Mobile and Plugins groups.
- Give each shared surface one home. Link materially different layouts and states directly, including empty, loading, error, permission and offline states where applicable. Use controls for cosmetic differences.
- Focus each story on the real surface at its working size. Include integrated stories where surrounding chrome affects focus, sizing or navigation.
- Group plugin contributions under the plugin name and distinguish bundled from optional installs.

### Interaction and evidence

- A live story supplies fresh sample data to production UI. Edits and retries update that example only. Cross-screen handoffs can link to another story. Switching away and back resets the data.
- Show real terminal, browser and emulator controls with deterministic content. Never contact real hosts, use credentials, change files or run plugin workers.
- Label native-only production captures with platform and state. Never pass a capture off as interactive or substitute a lookalike for missing evidence.
- Map each inventoried state to a story. Check every live story renders its intended state and exercise important actions, keyboard behavior and reset in each family. Include light and dark themes, folder and Git workspaces, and local and remote contexts where they affect the UI. A blank canvas, unrelated fallback or missing capture leaves a gap.

## Review scenarios

1. **Local edits and reset**
   - **Given** a reviewer opens the Issues board, **when** they move an issue and reopen the story, **then** the board first reflects the move and later restores its initial state.
   - **Data before:** **QRK-1** is in progress.
   - **Walkthrough:**
     1. The reviewer moves **QRK-1** to Done and sees it in that column.
     2. The reviewer opens Detail and returns to Board.
   - **Data after:** **QRK-1** is in progress again. No project changed.
2. **Recovery**
   - **Given** the failed Checks story, **when** the reviewer retries, **then** the same surface shows the recovered result.
   - **Data before:** **Checks** could not load.
   - **Walkthrough:**
     1. The reviewer chooses Retry. The sample host returns a completed check.
   - **Data after:** **Checks** shows the completed result.
3. **Native evidence**
   - **Given** a reviewer opens a native permission state, **when** the view appears, **then** the reviewer can tell it is a capture and identify the platform and state.
   - **Screen label:** Native capture · macOS · Screen Recording permission missing.

## Industry Insights

- [Storybook page composition](https://storybook.js.org/docs/writing-stories/build-pages-with-storybook) lets reviewers inspect connected surfaces without starting the app. [Stable story IDs](https://storybook.js.org/docs/configure/user-interface/sidebar-and-urls) preserve review links when groups change.
- [Interaction setup and cleanup](https://storybook.js.org/docs/writing-tests/interaction-testing#beforeeach) keep one reviewer's edits from changing the next example.
- [React Native Web and on-device rendering differ](https://storybook.js.org/docs/get-started/frameworks/react-native-web-vite#react-native-vs-react-native-web). A phone-sized browser window alone cannot demonstrate a native prompt.

## Glossary

A **surface** is a user-visible part of Quirky. A **story** opens one named example of it. A **capture** is a still image of the production UI on its native platform.

## Deferred Ideas

None.

## Status & amendments

Approved. [Technical contract](tech.md) required across desktop, web, mobile and plugin boundaries.

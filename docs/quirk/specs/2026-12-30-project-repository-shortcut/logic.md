# Open a project’s repository from the sidebar

A project’s host icon opens its repository homepage in Quirky. You can go from a collapsed project to its code without expanding the worktree list, finding a remote URL or switching apps. The project name still controls the list.

## Decisions Locked

### Project header

- Keep one muted button immediately after the name in expanded, collapsed and sticky headers. Keep the project’s existing icon on the left.
- Preserve the button and row actions on narrow rows. Hide optional tags before truncating the name.
- Brighten the button immediately on hover or focus. Use Quirky’s 400 ms hover delay for the tooltip, rather than the prototype’s instant tooltip. Give keyboard users a visible focus indicator and the same destination information.
- Name the action, provider and owner/path without exposing credentials. Clicking the shortcut or pressing Enter or Space on it must not toggle or drag the project.

### Repository selection

- Consider only distinct repository homepages with a known web address. Ignore local paths, unmapped SSH aliases and push-only mirrors. Never guess a website from an unfamiliar clone address.
- Prefer `origin` so a fork opens your copy. Otherwise use `upstream`, then a sole remaining destination.
- If several destinations remain without a default, replace the direct button with one link-and-caret button. Show remote names and host/path pairs in the menu. Do not add a second arrow beside a default action.
- Show the GitHub, GitLab, Bitbucket, Azure Repos or Codeberg mark when the provider is known, including on recognized self-hosted instances. Use a generic link for any other known web page. Without a usable address, omit the control.

### Browser and connectivity

- Open inside the linked project’s active worktree, otherwise its last-used worktree, otherwise its main worktree. Never put the page in an unrelated project just because it is selected.
- Focus an existing homepage in that workspace. Leave tabs showing files, issues or other pages untouched.
- When disconnected, keep an available saved address and label it “Last known” in the tooltip. A confirmed removal of the remote is different from a connection failure.
- If the workspace or its browser is unavailable, explain why without launching the system browser. Sign-in and website errors stay in the in-app browser.

## Behavior and scenarios

The project supplies the known remote destinations. The shortcut shows the provider of the chosen page or asks which page to open. Only activation sends the selected address to the destination workspace. Showing a header never requires visiting the site.

1. **Open a fork from another project**
   - **Given** Beacon is collapsed and Atlas is active, **when** you activate Beacon’s GitHub button, **then** Quirky opens Beacon’s `origin` in its last-used workspace without expanding Beacon.
   - **Data before:** **Beacon**: `origin` is `github.com/zach/beacon`, `upstream` is `github.com/team/beacon`; last workspace: Index metrics. **Atlas**: active.
   - **Walkthrough:**
     1. You focus the button. Quirky identifies `zach/beacon` on GitHub.
     2. You press Enter. Quirky selects Index metrics and opens the repository homepage.
   - **Data after:** **Beacon**: collapsed, Index metrics active, `github.com/zach/beacon` visible. **Atlas**: tabs unchanged.

2. **Choose between custom remotes**
   - **Given** two distinct destinations and no default, **when** you open the chooser, **then** you can select a remote with the pointer or arrow keys and Enter. Escape restores focus to the trigger without navigating.
   - **Menu choices:** `mirror · github.com/ops/beacon` and `release · gitlab.com/team/beacon`. Choosing `release` opens the GitLab homepage. Two names for one page would open it directly.

3. **Return to a homepage**
   - **Given** the destination workspace already has that homepage, **when** you activate the shortcut again, **then** Quirky focuses it without creating a duplicate. If only an issue is open, Quirky opens a separate homepage.
   - **Data before:** **Index metrics**: issue 42 open, no homepage.
   - **Walkthrough:**
     1. You activate Beacon’s shortcut. Quirky adds the homepage alongside issue 42.
     2. You return to the issue and activate the shortcut again. Quirky focuses the homepage.
   - **Data after:** **Index metrics**: issue 42 intact, one homepage selected.

4. **Lose the project connection**
   - **Given** the last known address is still available, **when** you activate the shortcut, **then** Quirky uses that address if it can open the workspace browser. Otherwise it reports the problem and leaves your current work visible.
   - **Example message:** “Workspace browser unavailable. Reconnect and try again.”

## Screens

UX review approved in [Workspaces → Sidebar](../../../../config/storybook/Workspaces/Sidebar.stories.tsx) instead of the companion mock. Storybook simulates destinations locally. Production opens real Quirky tabs.

| Story                          | Acceptance                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------- |
| Projects                       | The original project names, folder rows and disclosure actions still work without links. |
| Projects With Remotes          | Beacon opens GitHub and Atlas opens GitLab. Repeated clicks reuse the homepage.          |
| Repository Chooser             | Beacon offers two destinations. Atlas has no usable remote and no button.                |
| Bitbucket And Azure Repos      | Each button identifies its own host.                                                     |
| Codeberg And Generic Host      | Codeberg has its mark; a known unbranded page has a link icon.                           |
| Narrow Project Links           | A long name cannot obscure the shortcut or the other row actions.                        |
| Last Known Repository          | A disconnected project distinguishes a saved address from a verified one.                |
| Repository Browser Unavailable | The failed action explains the problem and opens no external browser.                    |

## Scope and non-goals

The Projects sidebar covers local, SSH and Quirky server projects. No changes to project groups, folder-only rows, individual worktrees, the separate mobile list, Git configuration, issue-source preferences or general link-opening preferences.

## Industry Insights

- [GitHub’s fork example](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/working-with-forks/configuring-a-remote-repository-for-a-fork) distinguishes the fork from its parent. [Git remote](https://git-scm.com/docs/git-remote) distinguishes fetch and push URLs. A project shortcut should not silently point at a push mirror.
- [Azure Repos SSH addresses](https://learn.microsoft.com/en-us/azure/devops/repos/git/use-ssh-keys-to-authenticate?view=azure-devops) and [self-managed GitLab prefixes](https://docs.gitlab.com/omnibus/settings/configuration/) illustrate why changing the protocol alone cannot reliably produce a web page.
- [W3C disclosure guidance](https://www.w3.org/WAI/ARIA/apg/patterns/accordion/) separates persistent actions from the disclosure. A single [menu button](https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/examples/menu-button-links/) leaves room for a [24 × 24 CSS pixel target](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) in the compact row.

## Deferred Ideas

None. The discussion stayed within scope.

## Glossary

- **Remote:** A named Git destination. `origin` and `upstream` are names, not guarantees about ownership.
- **Host:** The service serving the repository page, not necessarily the machine running the worktree.
- **Homepage:** The repository root on its host, not a branch, file, issue or clone URL.

## Status & amendments

Design and written spec approved on 2026-12-30. [Technical spec](tech.md) required: the change crosses the Git catalog, sidebar and browser.

**Amendments:** None.

# Project repository shortcuts: technical contracts

Status: implementation design for the [signed behavior](logic.md). Paths start at the repository root.

## Architecture and code references

[Repository selection](logic.md#repository-selection): carry a separate sanitized projection of the existing fetch-remote probe on each Repo. The owning host refreshes it. Project identity, branch routing and fork detection keep their existing priorities. Render from the catalog, never by polling Git or a website from a row.

## Contracts and data models

### Destinations

[Repository selection](logic.md#repository-selection). In `src/shared/repository-homepages.ts` export `RepositoryHomepage = { remoteName: string; url: string; provider: 'github' | 'gitlab' | 'bitbucket' | 'azure' | 'codeberg' | 'other' }`, `deriveRepositoryHomepages(stdout: string): RepositoryHomepage[]` and `sanitizeRepositoryHomepages(value: unknown): RepositoryHomepage[] | undefined`. In `src/shared/repo-types.ts` add `Repo.repositoryHomepages?: RepositoryHomepage[]`. This is the final shortcut list: one preferred target (origin, then upstream, then sole) or all distinct custom choices, sorted by remote name. Deduplicate matching destinations before counting, preserving preferred names. Reuse `parseGitRemoteVerboseOutput` in `src/shared/git-remote-identity.ts` and host aliases from `src/shared/git-remote-host-alias.ts`. Keep HTTP(S) web origins, ports, case and subgroup paths, remove clone suffixes, credentials, query and fragment. Reject local paths, unsafe schemes, malformed hosts/paths, secrets in remote labels and unmapped SSH. Recognize standard hosted SSH/scp forms, Azure v3 mappings and known self-hosted provider forms; unknown explicit safe web destinations use other. Validate saved data before trusting it; recompute provider and reject unsafe or incomplete records. Absent means unknown, [] means confirmed none.

Treat a non-array or any invalid saved entry as unknown (undefined), never as confirmed removal. Only a valid empty projection means no destinations.

### Owner catalog

[Browser and connectivity](logic.md#browser-and-connectivity). In `src/main/repo-git-remote-identity.ts` extend the internal successful probe results with repositoryHomepages from the same stdout, including empty results. In `src/main/repo-git-remote-identity-enrichment.ts` compare and persist the list independently of identity writes, backfill missing projections under existing bounds and notify on homepage-only changes. Unavailability must not erase saved data. Keep stale-result checks for host, path and changed rows. Pass the field through `src/main/persistence/tracking-repos/` hydration, update and sanitization and the existing repo.list path. Honor managed SSH/runtime ownership. Never probe another host's path locally. Older peers omitting the field remain usable without a shortcut. Retain a known page only where a project row exists.

Extend both update picks in repo-git-remote-identity-enrichment.ts and the repo-lifecycle-operations.ts persistence boundary to accept repositoryHomepages. Missing projection on a resolved identity qualifies for a bounded backfill without waiting six hours. Respect in-flight and retry deadlines, use the existing short miss retry when unavailable, and resume normal resolved scheduling once populated.

### Browser

[Browser and connectivity](logic.md#browser-and-connectivity). Export `openProjectRepository(repo: Repo, url: string): Promise<void>` in `src/renderer/src/lib/open-project-repository.ts`. Resolve the clicked checkout by id and execution host at activation, never a same-ID twin. Choose active, most recently visited via `src/shared/worktree/visit-recency.ts#getWorktreeVisitTimestamp`, then main; skip archived and unrelated rows. Route via `src/renderer/src/lib/workspace-browser-tab-open.ts#openWorkspaceBrowserTabForLink` with explicit owner checks. Opt into exact homepage reuse across eligible groups in the destination workspace only. Reuse `browser-link-destination.ts#createBrowserLinkPageMatcher` and the activation path in `browser-workspace-tab-activation.ts`. Preserve login profile, rendering owner and current navigation intent. Resolve on success or supersession, reject on no workspace, failed or refused routing. Do not switch workspace on failure, reveal a collapsed row or call system-browser fallback.

Use optional `projectRepositoryHostId?: ExecutionHostId` on OpenWorkspaceBrowserTabRequest as the owner assertion and opt-in to project homepage reuse. Carry this intent through destination selection. Match the full normalized browserLinkUrlIdentity with identical profile and host, never URL prefixes. Requests omitting it keep current behavior.

### Project header

[Project header](logic.md#project-header). In `src/renderer/src/components/sidebar/worktree-list/rows/ProjectRepositoryButton.tsx` export `ProjectRepositoryButton` taking `{ repo: Repo }` and `ProjectRepositoryOpener`, a React context defaulting to `openProjectRepository`, for offline Storybook navigation. Consume sanitized homepage data, never raw clone URLs. Omit missing/empty destinations and non-Git rows. Mark saved links using actual host connectivity. Explain rejected opens with brief, credential-free feedback. Use native keyboard controls, shadcn Button, Tooltip and DropdownMenu; the Sidebar provider supplies the 400 ms delay. Reuse Lucide Github, Gitlab and Link2; supply recognizable monochrome marks for the remaining known hosts. Match the approved [screens](logic.md#screens). In `SectionHeader.tsx#renderWorktreeSectionHeaderRow` keep the name/disclosure and shortcut independently operable, including sticky rows. Keep a 24px target, prioritize name over optional tags, and reserve hover action space. Protect pointer, drag and keyboard events with `header-event-guards.ts`; isolate portalled menu events, restore trigger focus on Escape.

### Stories

[Screens](logic.md#screens). Keep the named exports in `config/storybook/Workspaces/Sidebar.stories.tsx`. Seed typed Repo fixtures in `sidebar-data.ts` and supply a local opener via ProjectRepositoryOpener.Provider. Simulate only browser destinations and failures. Replace `RepositoryLinkPreview.tsx` DOM injection, prototype tags and prototype-only CSS with real controls, preserving local preview tabs. Restore state on teardown. Add the converted cases to `tests/e2e/helpers/storybook-desktop-states.ts` and include meaningful interactions and screenshot coverage in the relevant Storybook spec.

## Fences and cross-cutting constraints

[Scope](logic.md#scope-and-non-goals). Always keep owner isolation and mixed-version compatibility. Ask before changing which workspace owns a page. Never change deriveGitRemoteIdentity, issue-source preferences, generic browser link behavior or Git configuration: consumers depend on those defaults. Never log, persist in the new field or navigate with clone secrets. Leave CoLab collections untouched to preserve pins. No migration or new RPC required; rollback ignores the optional field. Do not change standalone mobile, host headings or folder controls.

## Testing strategy

[Scenarios](logic.md#behavior-and-scenarios). Add focused tests beside the new shared parser, opener and header control. Extend repo-git-remote-identity-enrichment.test.ts for unchanged identity, removal, owner mismatch and offline retention. Browser tests must cover exact reuse versus issue tabs, same-ID hosts, recency fallback and failures without external navigation. Header and story checks cover keyboard, collapse isolation, hover, chooser cancellation, narrow labels and no-link rows. Run scoped lint and type checking locally; CI owns Vitest and rendered Storybook checks. Record only passing rendered evidence in config/ui-scoreboard.json.

## Non-goals

[Scope](logic.md#scope-and-non-goals). No provider API calls, separate remote picker preference, changes to unrelated navigation, or new offline project catalog.

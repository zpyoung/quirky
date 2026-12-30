# Storybook surface contracts

Status: technical design for [approved coverage](logic.md). The catalog crosses desktop, web, mobile and plugin boundaries. Paths below start at the repository root.

## Architecture and code references

[Finding a view](logic.md#finding-a-view): `config/storybook/main.ts` discovers nested CSF files. Use product-area directories under `config/storybook/`, with separate `Controls/`, `Mobile/` and `Plugins/` roots. Use the existing React/Vite setup, `preview.ts` globals, `preview.css` and production tokens. Include renderer source classes in Tailwind discovery. Keep the existing Issues titles, export names and CoLab anchors. Keep stable IDs when moving existing controls.

The authoritative inventories are `src/shared/ui-chrome-types.ts` (`TopLevelView`, `RightSidebarTab`), `src/renderer/src/app-shell/AppWorkspaceShell.tsx` and `AppRootSurfaces.tsx`, `src/renderer/src/hooks/useSettingsNavigationMetadata.ts`, `src/shared/task-providers.ts`, `config/scripts/mobile-web-page-routes.mjs`, `mobile/app/`, `config/plugin-projects.json`, `resources/plugins/launch/bundled-plugins.json` and the first-party manifests. Check additional overlays and independent windows at their owning entry points. A redirect or alias is not a second surface.

## Contracts and data models

[Interaction and evidence](logic.md#interaction-and-evidence): use named CSF exports with `Meta` and `StoryObj` from `@storybook/react-vite`. Each export must open the intended state directly. Use production components with deterministic props and fresh local state. Assert the intended visible result in `play` via `storybook/test`; test local actions, retry, keyboard and reset in representative stories. Keep handlers scoped to the story. Never invoke a real host, worker, account, filesystem, PTY, network service or external navigation. No test-runner imports in browser fixtures.

- `config/storybook/environment.ts`: `storyEnvironment(globals: Record<string, unknown>): StoryEnvironment` supplies theme, workspace, connection, data and content. Use these in applicable scenarios. The global preview owns document theme, i18n, tooltip context and restoration. Connected examples must seed and restore exactly the state and host methods they consume; prefer controlled production surfaces over bootstrapping the application. Do not rely on another story mounting first.
- `config/storybook/plugin-panel.tsx`: `createPluginPanelRender<Args>({ title, content, createSession })` accepts real bundled HTML, CSS and inline JS. `createSession(environment, args)` returns a fresh `callPanelAction` and optional `onLoad(window)` for actual restore protocols. Validate command input, return contract-shaped replies and explicit errors for unavailable actions. Workflows and chat views use their own production hosts. Show host contributions in the owning plugin group and label install status.
- `mobile/web-entry/index.tsx`: use the shipped mobile web route bundle with a deterministic shell bridge, real route grants, dimensions and safe areas. Native captures identify platform, state and source revision. Store only reviewed synthetic-data captures; a missing asset cannot count as coverage.

- Include `src/renderer/src/web/WebConnect.tsx` separately. Supply isolated transport and storage before mounting a valid offer to prevent automatic pairing or persistent writes.
- Serve the generated mobile route manifest and root-relative assets from `config/scripts/build-mobile-web-app-bundle.mjs` in development, static builds and CI. Install the fixture bridge before document entry as in `config/scripts/mobile-web-app-safe-area-render.test.mjs`. Native evidence needs an authorized, independent recorder for macOS, and device captures of the shipping mobile shell. A router-free render check proves only the component it mounts.

## DO-NOT-CHANGE fences and cross-cutting constraints

[Scope](logic.md#scope): preserve `sandbox="allow-scripts"` and the production bridge checks so previews cannot inherit host privileges. Preserve saved `config/storybook/collections/` and original Issues links because they carry review history. Always use real app UI and reset story-owned state. Ask before changing the approved surface boundary. Never change shipping behavior or publish the catalog. No product data migration is needed; removing catalog-only files must leave production behavior unchanged.

## Testing strategy

[Review scenarios](logic.md#review-scenarios): compare named story IDs with the surface inventory, including meaningful states and native evidence. `config/storybook/vitest.config.ts` runs the stories in Chromium via `pnpm test:storybook` in CI. Exercise the manager, preview and plugin frames in `tests/e2e/storybook-issues.spec.ts` and `tests/e2e/storybook-catalog.spec.ts`; check direct loads, local mutation, retry, keyboard operation, A → B → A reset and theme changes. Reject errors, blank canvases and unrelated fallbacks. Record the tested source, run, specs and screenshot artifacts in `config/ui-scoreboard.json` only after successful Actions evidence.

Use Playwright frame locators for each opaque sandbox's visible-state assertion instead of reaching through its origin from `play`. Check Board → Detail → Board in one manager session without a page reload. Include both spec files in one dispatch so the Issues lane runs the Vitest project. Exclude the preserved CoLab design concepts from production coverage counts.

## Non-goals

[Scope](logic.md#scope): no replacement preview UI, device emulation claims, runtime services, example plugins or public deployment.

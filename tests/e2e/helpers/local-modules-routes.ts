import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { runProcess } from '@quirky/process-host'
import type { BaseWindow, MessageBoxOptions } from 'electron'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import type {} from '../../../src/preload/api-types'
import type { LocalModuleActivationPlan } from '../../../src/shared/local-modules/activation-plan'
import { LocalModuleResultSchema } from '../../../src/shared/local-modules/cli-transport'
import type {
  LocalModuleBindingStatus,
  LocalModuleResult,
  LocalModuleStatus
} from '../../../src/shared/local-modules/control'
import {
  BOARD,
  boardFilter,
  editSource,
  MODULES,
  openLiveQuery,
  ROOTS,
  SHORTCUTS_HEADING_SELECTOR,
  SHORTCUTS_TITLE,
  type NestedProofFiles,
  type Root
} from './local-modules-nested-proof'
import {
  createLocalModulesFolder,
  expectPackagedEntry,
  NOTE_TEXT,
  NOTES,
  replaceLocalModuleSource,
  SHARED_STYLE,
  TIMEOUT,
  type LocalModulesFolder
} from './local-modules-project'
import {
  addSourceCheckouts,
  git,
  removeSourceCheckouts,
  resetSourceCheckouts
} from './local-modules-source-checkouts'
import { expect } from './quirky-app'

/** A helper that the store module imports, so editing it needs a window reload. */
export const STORE_HELPER = 'src/renderer/src/lib/http-link-in-group-availability.ts'
export const STORE_ENTRY = 'src/renderer/src/store/index.ts'
export const MISSING_EXPORT = 'MissingToggleRow'
/** A pure helper imported by the sidebar filter and many other components, none of them protected. */
export const SHARED_HELPER = 'src/renderer/src/lib/repo-search.ts'
export const SHARED_EXPORT_A = 'sharedProbeA'
export const SHARED_EXPORT_B = 'sharedProbeB'

export type RoutesFixture = NestedProofFiles & {
  checkouts: Record<Root, string>
  storeSource: string
  sharedSource: string
  projects: { path: string; displayName: string }[]
  notesPath: string
  styleFolder: LocalModulesFolder
  dispose(): Promise<void>
}

export type RoutesCheckouts = { directory: string; dispose(): Promise<void> }

/**
 * Three real git worktrees of the checked-out source, one per source root. Each writes the whole
 * repository, so the tests of one worker share them and `createRoutesFixture` resets them.
 */
export async function createRoutesCheckouts(): Promise<RoutesCheckouts> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'quirky-local-routes-')))
  const created: string[] = []
  const dispose = async (): Promise<void> => {
    const errors = await removeSourceCheckouts(created)
    await rm(directory, { recursive: true, force: true }).catch((error) => errors.push(error))
    if (errors.length > 0) {
      throw new AggregateError(errors, 'Activation routes checkout cleanup failed')
    }
  }
  try {
    await addSourceCheckouts(
      ROOTS.map((root) => join(directory, root)),
      await git(['rev-parse', 'HEAD']),
      created
    )
    return { directory, dispose }
  } catch (error) {
    await dispose().catch(() => undefined)
    throw error
  }
}

/**
 * Clean source checkouts, a non-Git folder holding a shared stylesheet, and two seeded projects
 * for the workspace filter to list.
 */
export async function createRoutesFixture(
  reportDirectory: string,
  { directory }: RoutesCheckouts
): Promise<RoutesFixture> {
  const artifacts = resolve(reportDirectory, 'activation-routes')
  await mkdir(artifacts, { recursive: true })
  const projectDirectory = await realpath(await mkdtemp(join(tmpdir(), 'quirky-local-projects-')))
  let styleFolder: LocalModulesFolder | undefined
  const dispose = async (): Promise<void> => {
    const errors: unknown[] = []
    await rm(projectDirectory, { recursive: true, force: true }).catch((error) =>
      errors.push(error)
    )
    await styleFolder?.dispose().catch((error) => errors.push(error))
    if (errors.length > 0) {
      throw new AggregateError(errors, 'Activation routes fixture cleanup failed')
    }
  }
  try {
    const checkouts = { A: '', B: '', C: '' }
    const source = { A: '', B: '', C: '' }
    await resetSourceCheckouts(ROOTS.map((root) => join(directory, root)))
    for (const root of ROOTS) {
      const checkout = join(directory, root)
      checkouts[root] = checkout
      source[root] = await readFile(join(checkout, MODULES[root]), 'utf8')
    }
    const storeSource = await readFile(join(checkouts.C, STORE_HELPER), 'utf8')
    const sharedSource = await readFile(join(checkouts.C, SHARED_HELPER), 'utf8')
    const projects = ['Alpha Module Lab', 'Beta Module Lab'].map((displayName, index) => ({
      path: join(projectDirectory, `project-${index}`),
      displayName
    }))
    for (const project of projects) {
      await git(['init', '-b', 'main', project.path])
      await git(
        [
          '-c',
          'user.name=E2E',
          '-c',
          'user.email=e2e@test.local',
          'commit',
          '--allow-empty',
          '-m',
          'Seed project'
        ],
        project.path
      )
    }
    const first = projects[0]
    if (!first) {
      throw new Error('Expected a seeded project')
    }
    const notesPath = join(first.path, NOTES)
    await writeFile(notesPath, `${NOTE_TEXT}\n`)
    styleFolder = await createLocalModulesFolder([SHARED_STYLE])
    return {
      directory,
      artifacts,
      source,
      checkouts,
      storeSource,
      sharedSource,
      projects,
      notesPath,
      styleFolder,
      dispose
    }
  } catch (error) {
    await dispose().catch(() => undefined)
    throw error
  }
}

/** Child edit that adds a hook, which an in-place refresh cannot carry across. */
export function hookedChildSource(fixture: RoutesFixture, marker: string): string {
  const labelled = replaceLocalModuleSource(
    fixture.source.B,
    '{label}',
    "{label}{' ' + hookedMarker}"
  )
  return replaceLocalModuleSource(
    labelled,
    '\n  return (\n    <button',
    `\n  const [hookedMarker] = React.useState(${JSON.stringify(marker)})\n  return (\n    <button`
  )
}

/** Parent edit importing a name the child does not export. */
export function missingExportParentSource(fixture: RoutesFixture): string {
  return replaceLocalModuleSource(
    fixture.source.A,
    "import { FilterToggleRow } from './FilterToggleRow'",
    `import { ${MISSING_EXPORT} as FilterToggleRow } from './FilterToggleRow'`
  )
}

/** The shared helper with both probe exports, or with `sharedProbeB` removed. */
export function sharedHelperSource(fixture: RoutesFixture, withB: boolean): string {
  const exports = [`export const ${SHARED_EXPORT_A} = 'SA1'`]
  if (withB) {
    exports.push(`export const ${SHARED_EXPORT_B} = 'SB1'`)
  }
  return `${fixture.sharedSource}\n${exports.join('\n')}\n`
}

/** Importer edit that renders `sharedProbeA` or `sharedProbeB` next to its normal label. */
export function sharedImporterSource(fixture: RoutesFixture, root: 'A' | 'B'): string {
  const placeholder = 'SHARED_PROBE'
  const rendered = editSource(fixture, root, placeholder)
  const name = root === 'A' ? SHARED_EXPORT_A : SHARED_EXPORT_B
  const used = replaceLocalModuleSource(rendered, `{' ${placeholder}'}`, `{' ' + ${name}}`)
  return root === 'A'
    ? replaceLocalModuleSource(
        used,
        "import { searchRepos } from '@/lib/repo-search'",
        `import { searchRepos, ${name} } from '@/lib/repo-search'`
      )
    : replaceLocalModuleSource(
        used,
        "import { cn } from '@/lib/utils'",
        `import { cn } from '@/lib/utils'\nimport { ${name} } from '@/lib/repo-search'`
      )
}

export function writeSharedHelper(fixture: RoutesFixture, text: string): Promise<void> {
  return writeFile(join(fixture.checkouts.C, SHARED_HELPER), text)
}

export function storeHelperSource(fixture: RoutesFixture, marker: string): string {
  return `${fixture.storeSource}\nexport const routesQualificationMarker = ${JSON.stringify(marker)}\n`
}

export function throwingStoreHelperSource(fixture: RoutesFixture): string {
  return `${fixture.storeSource}\nthrow new Error('routes qualification: boot failure')\n`
}

export function writeStoreHelper(fixture: RoutesFixture, text: string): Promise<void> {
  return writeFile(join(fixture.checkouts.C, STORE_HELPER), text)
}

export type ActivationPrompt = { message: string; detail: string; buttons: string[] }
type ApprovalPolicy = 'approve' | 'decline' | 'hold'

export type RouteApprovals = {
  policy(next: ApprovalPolicy): Promise<void>
  /** Number of activation prompts held open by the `hold` policy. */
  pending(): Promise<number>
  /** Answers every held activation prompt the way a person would. */
  release(approve: boolean): Promise<void>
  prompts(): Promise<ActivationPrompt[]>
  restore(): Promise<ActivationPrompt[]>
}

/**
 * Simulates only the person answering the two native prompts: source trust is always accepted and
 * activation consent follows the chosen policy. Nothing here grants consent on the app's behalf.
 */
export async function stubRouteApprovals(app: ElectronApplication): Promise<RouteApprovals> {
  const controller = await app.evaluateHandle(({ dialog }) => {
    const original = dialog.showMessageBox
    const prompts: ActivationPrompt[] = []
    const waiting: ((value: { response: number; checkboxChecked: boolean }) => void)[] = []
    let mode: ApprovalPolicy = 'approve'
    dialog.showMessageBox = (...args: [MessageBoxOptions] | [BaseWindow, MessageBoxOptions]) => {
      const options = args.length === 1 ? args[0] : args[1]
      if (options.title === 'Approve Local Module Source') {
        if (
          options.buttons?.[0] !== 'Cancel' ||
          options.buttons[1] !== 'Approve Source' ||
          options.defaultId !== 0 ||
          options.cancelId !== 0
        ) {
          throw new Error('Local module source approval must default to Cancel')
        }
        return Promise.resolve({ response: 1, checkboxChecked: false })
      }
      if (options.title !== 'Apply Local Module Change') {
        return args.length === 1 ? original(args[0]) : original(args[0], args[1])
      }
      if (
        options.buttons?.[0] !== 'Keep Current' ||
        options.buttons.length !== 2 ||
        options.defaultId !== 0 ||
        options.cancelId !== 0
      ) {
        throw new Error('Activation consent must default to keeping the current version')
      }
      prompts.push({
        message: options.message,
        detail: options.detail ?? '',
        buttons: [...options.buttons]
      })
      if (mode === 'hold') {
        return new Promise<{ response: number; checkboxChecked: boolean }>((done) => {
          waiting.push(done)
        })
      }
      return Promise.resolve({ response: mode === 'approve' ? 1 : 0, checkboxChecked: false })
    }
    return {
      setMode(next: ApprovalPolicy) {
        mode = next
      },
      pending: () => waiting.length,
      release(approve: boolean) {
        for (const done of waiting.splice(0)) {
          done({ response: approve ? 1 : 0, checkboxChecked: false })
        }
      },
      prompts: () => prompts.map((prompt) => ({ ...prompt })),
      restore() {
        dialog.showMessageBox = original
        for (const done of waiting.splice(0)) {
          done({ response: 0, checkboxChecked: false })
        }
        return prompts.map((prompt) => ({ ...prompt }))
      }
    }
  })
  return {
    policy: (next) => controller.evaluate((stub, value) => stub.setMode(value), next),
    pending: () => controller.evaluate((stub) => stub.pending()),
    release: (approve) => controller.evaluate((stub, value) => stub.release(value), approve),
    prompts: () => controller.evaluate((stub) => stub.prompts()),
    async restore() {
      try {
        return await controller.evaluate((stub) => stub.restore())
      } finally {
        await controller.dispose()
      }
    }
  }
}

const cliEnvelope = z.looseObject({
  ok: z.boolean(),
  result: LocalModuleResultSchema.optional(),
  error: z
    .looseObject({
      message: z.string(),
      data: z.looseObject({ blockers: z.array(z.string()).optional() }).optional()
    })
    .optional()
})

export type CliRefusal = { message: string; blockers: string[] }

export type RoutesCli = {
  /** Runs `quirky dev <args> --json` and requires a successful envelope. */
  ok(args: string[], cwd?: string): Promise<LocalModuleResult>
  /** Runs the command and requires the coordinator's refusal, returned with its blockers. */
  refused(args: string[], cwd?: string): Promise<CliRefusal>
  /** Status through the shipped CLI, which keeps working while a window reloads. */
  status(): Promise<LocalModuleStatus>
}

/** The shipped `quirky dev` binary, with a timeout long enough for a guarded window boot. */
export async function createRoutesCli(app: ElectronApplication): Promise<RoutesCli> {
  const profile = await app.evaluate(({ app: electronApp }) => ({
    executable: process.execPath,
    home: electronApp.getPath('home'),
    userData: electronApp.getPath('userData')
  }))
  const program = join(dirname(profile.executable), '../Resources/bin/quirky')
  async function run(args: string[], cwd?: string) {
    const result = await runProcess({
      program,
      args: ['dev', ...args, '--json'],
      cwd,
      env: { ...process.env, HOME: profile.home, QUIRKY_USER_DATA_PATH: profile.userData },
      timeoutMs: 90_000
    })
    let envelope: z.infer<typeof cliEnvelope>
    try {
      envelope = cliEnvelope.parse(JSON.parse(result.stdout))
    } catch (error) {
      throw new Error(
        `quirky dev ${args.join(' ')} gave no JSON envelope (exit ${result.code}): ${result.stdout} ${result.stderr}`,
        { cause: error }
      )
    }
    return { code: result.code, envelope, raw: result.stdout }
  }
  const cli: RoutesCli = {
    async ok(args, cwd) {
      const { code, envelope, raw } = await run(args, cwd)
      if (code !== 0 || !envelope.ok || !envelope.result) {
        throw new Error(`quirky dev ${args.join(' ')} was refused: ${raw}`)
      }
      return envelope.result
    },
    async refused(args, cwd) {
      const { code, envelope, raw } = await run(args, cwd)
      if (code === 0 || envelope.ok || !envelope.error) {
        throw new Error(`quirky dev ${args.join(' ')} should have been refused: ${raw}`)
      }
      return {
        message: envelope.error.message,
        blockers: envelope.error.data?.blockers ?? []
      }
    },
    async status() {
      return (await cli.ok(['status'])).status
    }
  }
  return cli
}

export function bindingFor(
  status: LocalModuleStatus,
  root: string,
  moduleId: string
): LocalModuleBindingStatus | undefined {
  return status.bindings.find(
    (binding) => binding.root === root && binding.moduleIds.includes(moduleId)
  )
}

/** Attaches one module from a checkout through the CLI and waits for its binding to be live. */
export async function attachModule(
  cli: RoutesCli,
  root: string,
  moduleId: string
): Promise<string> {
  const result = await cli.ok(['attach', '--root', root, moduleId], root)
  if (!result.bindingId) {
    throw new Error(`Attaching ${moduleId} returned no binding: ${JSON.stringify(result.status)}`)
  }
  const id = result.bindingId
  await expect
    .poll(async () => (await cli.status()).bindings.find((binding) => binding.id === id)?.state, {
      timeout: TIMEOUT,
      message: `${moduleId} binding is active`
    })
    .toBe('active')
  return id
}

/** Waits for a binding to stage a plan of the given action and returns that plan. */
export async function stagedPlan(
  cli: Pick<RoutesCli, 'status'>,
  bindingId: string,
  action: LocalModuleActivationPlan['action']
): Promise<LocalModuleActivationPlan> {
  await expect
    .poll(
      async () =>
        (await cli.status()).bindings.find((binding) => binding.id === bindingId)?.plan?.action,
      { timeout: TIMEOUT, message: `binding ${bindingId} stages a ${action} plan` }
    )
    .toBe(action)
  const plan = (await cli.status()).bindings.find((binding) => binding.id === bindingId)?.plan
  if (!plan) {
    throw new Error(`Binding ${bindingId} lost its staged plan`)
  }
  return plan
}

export async function openBoard(page: Page) {
  await page.getByRole('button', { name: BOARD, exact: true }).click({ timeout: TIMEOUT })
  return openLiveQuery(page)
}

export async function closeBoard(page: Page, query: { close(): Promise<void> }): Promise<void> {
  await query.close()
  const { board } = boardFilter(page)
  await board.getByRole('button', { name: 'Close', exact: true }).click({ timeout: TIMEOUT })
  await expect(board).toBeHidden({ timeout: TIMEOUT })
}

/** Opens Settings on Shortcuts, returns the pane heading text and goes back. Board must be closed. */
export async function readShortcutsHeading(page: Page): Promise<string> {
  await page.getByRole('button', { name: /^(Help|Account)$/ }).click({ timeout: TIMEOUT })
  await page.getByRole('menuitem', { name: SHORTCUTS_TITLE, exact: true }).click({
    timeout: TIMEOUT
  })
  const close = page.getByRole('button', { name: 'Close settings', exact: true })
  await expect(close).toBeVisible({ timeout: TIMEOUT })
  const heading = page.locator(SHORTCUTS_HEADING_SELECTOR).filter({ hasText: SHORTCUTS_TITLE })
  await expect(heading.first()).toBeVisible({ timeout: TIMEOUT })
  const text = (await heading.first().textContent())?.trim() ?? ''
  await close.click({ timeout: TIMEOUT })
  await expect(page.locator('.settings-view-shell')).not.toBeAttached({ timeout: TIMEOUT })
  return text
}

export function watchNavigations(page: Page): string[] {
  const urls: string[] = []
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      urls.push(frame.url())
    }
  })
  return urls
}

/** Opens the Dashboard popout, a second local document the index reload must not touch. */
export async function openPopout(app: ElectronApplication, main: Page): Promise<Page> {
  await main.evaluate(() => window.api.settings.set({ experimentalAgentDashboardPopout: true }))
  const [popout] = await Promise.all([
    app.waitForEvent('window', { timeout: TIMEOUT }),
    main.evaluate(() => window.api.dashboard.openPopout())
  ])
  await expectPackagedEntry(app, popout, 'local-popout.html')
  await expect(popout.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible({
    timeout: TIMEOUT
  })
  return popout
}

async function hasLiveTerminal(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    const sessions = await window.api.pty.listSessions({ connectionId: null })
    return sessions.some((session) => !session.exiting)
  })
}

/** Closes the shell a workspace opens on activation; a live terminal vetoes a window reload. */
export async function closeLiveTerminals(page: Page): Promise<void> {
  await expect.poll(() => hasLiveTerminal(page), { timeout: TIMEOUT }).toBe(true)
  const tab = page.getByTestId('sortable-tab')
  await expect(tab).toHaveCount(1, { timeout: TIMEOUT })
  await tab.hover({ timeout: TIMEOUT })
  await tab.getByRole('button', { name: /^Close tab .+$/ }).click({ timeout: TIMEOUT })
  const confirmation = page.getByRole('dialog', { name: 'Stop running command?', exact: true })
  await expect
    .poll(async () => (await confirmation.isVisible()) || (await tab.count()) === 0, {
      timeout: TIMEOUT
    })
    .toBe(true)
  if (await confirmation.isVisible()) {
    await confirmation.getByRole('button', { name: 'Stop and Close', exact: true }).click({
      timeout: TIMEOUT
    })
  }
  await expect(tab).toHaveCount(0, { timeout: TIMEOUT })
  await expect.poll(() => hasLiveTerminal(page), { timeout: TIMEOUT }).toBe(false)
}

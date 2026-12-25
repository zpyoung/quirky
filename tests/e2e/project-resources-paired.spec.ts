import type { ElectronApplication, FrameLocator, Page } from '@stablyai/playwright-test'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { z } from 'zod'
import { mobilePluginPanelFrameSchema } from '../../src/shared/plugins/mobile-plugin-panel-wire'
import { openMobilePanelView } from './helpers/mobile-panel-view'
import { setDeviceProjects, setEveryDeviceProjects } from './helpers/paired-device-grants'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient,
  launchPairedWebClient
} from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { offerThroughProxy } from './helpers/pairing-proxy'
import {
  expectPreview,
  link as savedPage,
  openButton,
  openEverything,
  presetsIn,
  resourceStep,
  savedFile,
  savePreset,
  saveResource
} from './helpers/preset-panel'
import { FOLDER_NAME, openFolder, withPresetApp } from './helpers/preset-workspaces'
import {
  exactCopy,
  launchResourcesHost,
  savedLink,
  savedPlan,
  savedPreset,
  seedExactCopy,
  seedSavedPreset,
  seedStartedTask,
  startedTask
} from './helpers/project-resources-paired-host'
import {
  capturePanel,
  folder,
  press,
  project,
  resources,
  savedRows,
  searchPalette,
  settled,
  showScope,
  tracker,
  withRepository
} from './helpers/project-resources-profile'
import { presetRunCount } from './helpers/project-resources-store'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree } from './helpers/store'

const present = [resources, tracker].every((key) =>
  existsSync(resolve('plugins', key.slice('quirky.'.length), 'quirky-plugin.json'))
)
test.skip(!present, 'Requires both first-party plugin packages')

const planId = 'res_00000000-0000-4000-8000-00000000000a'
const saved = ['The plan', 'Budget.numbers', savedLink.label, 'src']
const handoff = 'Open this in Quirky on the computer that has it.'
const denied = { ok: false, error: { code: 'scope_denied' } }
const pageSchema = z.object({
  available: z.literal(true),
  result: z.object({
    ok: z.literal(true),
    value: z.looseObject({
      items: z.array(z.looseObject({ id: z.string(), title: z.string() })),
      total: z.number()
    })
  })
})

const shownRows = (frame: FrameLocator) => frame.locator('#resources > li')

async function expectReadOnly(frame: FrameLocator) {
  await expect(frame.locator('#desktop-only')).toBeVisible()
  await expect(frame.locator('#save-form')).toBeHidden()
  await expect(shownRows(frame)).toHaveCount(saved.length)
  await expect(shownRows(frame).filter({ hasText: handoff })).toHaveCount(3)
  await expect(shownRows(frame).filter({ hasText: savedLink.label })).not.toContainText(handoff)
  await expect(frame.getByRole('button', { name: /^(Remove|Rename|Pin|Open) / })).toHaveCount(0)
}

/** A paired device reads what was started and where, and has nothing to start work with. */
async function expectStartedWork(page: Page, frame: FrameLocator, name: string) {
  await press(frame, 'Refresh')
  await settled(frame)
  const used = shownRows(frame).filter({ hasText: savedLink.label }).locator('[data-started]')
  await expect(used).toHaveText(`Used in Agent in ${startedTask.place}`)
  await expect(used.getByRole('button')).toHaveCount(0)
  await expect(frame.getByRole('button', { name: 'Start work', exact: true })).toHaveCount(0)
  await press(frame, 'Started work')
  const starts = frame.locator('li[data-start]')
  await expect(starts).toHaveCount(1)
  await expect(starts).toContainText(startedTask.place)
  await expect(starts.locator('[data-status]')).toHaveText('Agent started.')
  await expect(starts.getByRole('button')).toHaveCount(0)
  await expect(frame.locator('#start')).toContainText(
    'Start work on the computer that has this project.'
  )
  await expect(frame.locator('#start').getByRole('textbox')).toHaveCount(0)
  await expect(frame.locator('main')).not.toContainText(startedTask.goal)
  await capturePanel(page, frame, name)
  await press(frame, 'Started work')
  await expect(shownRows(frame).first()).toBeVisible()
}

const { id: copyId, label: copyLabel, ...hiddenOfCopy } = exactCopy

/** A paired device learns that an exact copy exists, and has nothing to read or delete it with. */
async function expectExactCopies(page: Page, frame: FrameLocator, name: string) {
  const open = async (button: string) => {
    await press(frame, button)
    const copies = frame.getByRole('list', { name: 'Exact copies', exact: true })
    const copy = copies.getByRole('listitem')
    await expect(copy).toHaveCount(1)
    await expect(copy).toContainText(copyLabel)
    await expect(copy).toContainText('Kept until')
    await expect(copy).toContainText('Opened for 1 loop')
    await expect(copy).not.toHaveAttribute('data-copy')
    await expect(copy.getByRole('button')).toHaveCount(0)
  }
  await expect(frame.getByRole('button', { name: /^Save an exact copy/ })).toHaveCount(0)
  await open('Exact copies of The plan')
  for (const hidden of [copyId, ...Object.values(hiddenOfCopy)]) {
    await expect(frame.locator('main')).not.toContainText(hidden)
  }
  await capturePanel(page, frame, name)
  await open('All exact copies')
  await press(frame, 'All exact copies')
  await expect(frame.getByRole('list', { name: 'Exact copies', exact: true })).toHaveCount(0)
}

const NO_WINDOW = 'Skipped. Quirky has no window on this host.'
const openOnOwner = 'Open presets on the computer that has this project.'

/** A paired device sees what a preset would do there, and has nothing to open or change it with. */
async function expectPresetPreview(page: Page, frame: FrameLocator, place: string, name?: string) {
  await press(frame, 'Project home')
  const presets = presetsIn(frame)
  await expect(presets).toContainText(openOnOwner, { timeout: 30_000 })
  const changing = presets.getByRole('button', { name: /^(New preset|Open|Edit|Delete|Continue)/ })
  await expect(changing).toHaveCount(0)
  await press(presets, `Preview ${savedPreset.name}`)
  await presets.locator('[data-control="preset-where"]').selectOption({ label: place })
  await expectPreview(frame, [
    [savedLink.label, NO_WINDOW],
    ['Release shell', 'Needs your permission']
  ])
  await expect(presets).toContainText(openOnOwner)
  await expect(openButton(frame)).toHaveCount(0)
  await expect(changing).toHaveCount(0)
  if (name) {
    await capturePanel(page, frame, name)
  }
  await press(presets, 'Close')
  await press(frame, 'All resources')
  await expect(shownRows(frame).first()).toBeVisible()
}

/** Records what the default browser of this process would show instead of opening it. */
const recordBrowser = (app: ElectronApplication) =>
  app.evaluateHandle(({ shell }) => {
    const opened: string[] = []
    shell.openExternal = async (url) => {
      opened.push(url)
    }
    return opened
  })

async function readOnPhone(base: string, repository: string) {
  const host = await launchResourcesHost('mobile', base, repository)
  const phone = pairMobileClient(host.offer)
  try {
    const read = (name: string, input: object, workspace = folder) =>
      phone.request('plugins.readProvider', {
        pluginKey: resources,
        name,
        version: 1,
        workspace,
        input
      })
    const summaries = async (workspace?: string) => {
      const reply = await read('resources.summaries', {}, workspace)
      return pageSchema.parse(reply.ok ? reply.result : reply)
    }
    const { worktrees } = (
      await host.client.call<{ worktrees: { id: string; path: string }[] }>('worktree.list', {})
    ).result
    const worktree = worktrees[0]?.id ?? ''
    expect(worktree).not.toBe('')
    expect(await read('resources.summaries', {})).toMatchObject(denied)

    await setDeviceProjects(host, resources, [folder])
    const { value } = (await summaries()).result
    expect(new Set(value.items.map(({ title }) => title))).toEqual(new Set(saved))
    expect(value.total).toBe(saved.length)
    expect(value).toMatchObject({ project: 'Release desk' })
    expect(JSON.stringify(value)).not.toMatch(/\/work\/app|handle-1|https:/)
    expect(await read('resources.summaries', {}, worktree)).toMatchObject(denied)
    expect(await read('resources.detail', { id: savedLink.id })).toMatchObject({
      result: { result: { value: { url: savedLink.url } } }
    })
    // A read route can't reach a command that writes.
    expect(await read('resources.unlink', { id: planId })).toMatchObject({
      result: { available: false }
    })

    const socket = await phone.openSocket()
    const request = async (method: string, params: unknown) => {
      const id = randomUUID()
      socket.send(id, method, params)
      const frame = () => socket.frames.find((one) => one.id === id)
      await expect.poll(frame, { timeout: 15_000 }).toMatchObject({ ok: true })
      return frame()?.result
    }
    const handle = randomUUID()
    const ready = mobilePluginPanelFrameSchema.parse(
      await request('plugins.mobile.panelOpen', {
        handle,
        pluginKey: resources,
        panelId: 'resources'
      })
    )
    if (ready.type !== 'ready') {
      throw new Error('Project Resources did not open')
    }
    expect(ready.opensLinks).toBe(true)
    // A preset can only be previewed as it would open where someone already works.
    await host.client.call('terminal.create', { worktree: folder, title: 'Desk workspace' })
    seedStartedTask(host.userDataDir)
    seedSavedPreset(host.userDataDir)
    seedExactCopy(host.userDataDir, planId)
    const invoke = async (id: string, args: object) =>
      JSON.stringify(
        await request('plugins.mobile.panelAction', {
          handle,
          sessionToken: ready.sessionToken,
          action: 'commands.invoke',
          params: { id, args: { projectKey: folder, ...args } }
        })
      )
    const listed = await invoke('inputs.list', {})
    expect(listed).toContain(copyLabel)
    for (const hidden of [copyId, planId, ...Object.values(hiddenOfCopy)]) {
      expect(listed).not.toContain(hidden)
    }
    const text = await invoke('inputs.read', { id: copyId })
    expect(text).toContain('"ok":false')
    expect(text).not.toContain(exactCopy.text)
    const presetId = savedPreset.id
    const [place = ''] = (await invoke('presets.list', {})).match(/place_[a-f0-9]{64}/) ?? []
    const previewed = await invoke('presets.preview', { presetId, place })
    expect(previewed).toContain('no_window')
    expect(previewed).toContain(savedLink.label)
    // Each resource names the project that this phone was given. Its place stays unnamed.
    expect(previewed.replaceAll(`"projectKey":"${folder}"`, '')).not.toMatch(
      /release-desk|folder:|"digest"|"runId"|"operationId"|step_/
    )

    const { id: startId, digest } = startedTask
    const run = { runId: `run_${randomUUID()}` }
    const stepId = savedPreset.steps[1]?.id
    const definition = { version: 1, steps: savedPreset.steps }
    for (const [id, args] of [
      ['resources.unlink', { operationId: 'forged-on-phone', id: planId, expectedRevision: 3 }],
      ['starts.confirm', { id: startId, digest }],
      ['inputs.freeze', { operationId: 'forged-on-phone', id: planId, expectedBindingRevision: 1 }],
      ['inputs.delete', { operationId: 'forged-on-phone', id: copyId }],
      ['presets.save', { operationId: 'forged-on-phone', name: 'Forged', definition }],
      ['presets.open', { ...run, presetId, revision: 1, place, digest }],
      ['presets.resume', run],
      [
        'presets.startTerminal',
        { ...run, stepId, reviewed: { workspaceId: place, title: 'Release shell' } }
      ]
    ] as const) {
      expect(await invoke(id, args), id).toContain('read_only')
    }
    expect(presetRunCount(host.userDataDir)).toBe(0)
    expect((await summaries()).result.value.total).toBe(saved.length)

    const page = await openMobilePanelView(host.app, request, handle, ready, 'Project Resources')
    try {
      const frame = page.frameLocator('iframe[title="Project Resources"]')
      await expect(shownRows(frame)).toHaveCount(saved.length, { timeout: 30_000 })
      await expectReadOnly(frame)
      expect(
        await frame.locator('html').evaluate((root) => root.scrollWidth <= root.clientWidth)
      ).toBe(true)
      await capturePanel(page, frame, 'project-resources-phone')
      await expectStartedWork(page, frame, 'project-resources-phone-started-work')
      await expectPresetPreview(page, frame, FOLDER_NAME, 'preset-paired-preview')
      await expectExactCopies(page, frame, 'exact-copies-phone')

      await frame.locator('#query').fill('runner')
      await expect(frame.locator('#feedback')).toHaveText('1 of 1 results')
      await expect(frame.locator('#results > li')).toContainText(savedLink.label)

      await setDeviceProjects(host, resources, [])
      expect(await read('resources.detail', { id: savedLink.id })).toMatchObject(denied)
      await press(frame, 'Refresh')
      await expect(frame.locator('#feedback')).toHaveAttribute('role', 'alert')
      await expect(frame.locator('main')).not.toContainText(savedPlan)
      await expect(frame.locator('main')).not.toContainText('Release desk')
    } finally {
      await page.close()
    }
  } finally {
    phone.dispose()
    await host.dispose()
  }
}

async function openOnHostTab(page: Page, id: string, hostId?: `runtime:${string}`) {
  await expect
    .poll(() =>
      page.evaluate(
        ([worktree, owner]) => {
          const state = window.__store!.getState()
          const known = state.allWorktrees().some((one) => one.id === worktree)
          if (known) {
            state.setActiveWorktree(worktree, owner)
          }
          return known
        },
        [id, hostId] as const
      )
    )
    .toBe(true)
  await page.getByRole('button', { name: 'New tab', exact: true }).first().click()
  await page.getByRole('menuitem', { name: 'Host plugin: Project Resources' }).click()
  return page.frameLocator('iframe[title="Project Resources"]')
}

async function readOnClient(kind: 'desktop' | 'browser', base: string, repository: string) {
  const host = await launchResourcesHost('runtime', base, repository)
  try {
    await host.client.call('terminal.create', {
      worktree: `path:${repository}`,
      title: 'Release workspace'
    })
    const { worktrees } = (
      await host.client.call<{ worktrees: { id: string; path: string }[] }>('worktree.list', {})
    ).result
    const desktop =
      kind === 'desktop'
        ? await launchPairedElectronClient(host.offer, test.info(), 'paired resources')
        : null
    const client = desktop ?? (await launchPairedWebClient(host.app, host.offer))
    try {
      const { page } = client
      // A browser is on the list twice: the pairing code, and the key it signs in with.
      await setDeviceProjects(host, resources, [project, folder], desktop ? 1 : 2)
      const frame = await openOnHostTab(
        page,
        worktrees[0]?.id ?? '',
        desktop ? `runtime:${desktop.environmentId}` : undefined
      )
      await expect(shownRows(frame)).toHaveCount(saved.length, { timeout: 30_000 })
      await showScope(frame, folder)
      await expectReadOnly(frame)
      await showScope(frame, project)
      await expectReadOnly(frame)

      const onHost = await recordBrowser(host.app)
      const link = frame.getByRole('link', { name: savedLink.label, exact: true })
      if (desktop) {
        const onClient = await recordBrowser(desktop.app)
        await link.dispatchEvent('click')
        await expect.poll(() => onClient.jsonValue()).toEqual([savedLink.url])
      } else {
        const opened = await page.evaluateHandle(() => {
          const urls: string[] = []
          window.open = (url) => {
            urls.push(String(url))
            return null
          }
          return urls
        })
        await link.dispatchEvent('click')
        await expect.poll(() => opened.jsonValue()).toEqual([savedLink.url])
      }
      expect(await onHost.jsonValue()).toEqual([])
      await capturePanel(page, frame, `project-resources-paired-${kind}`)
      seedStartedTask(host.userDataDir)
      seedSavedPreset(host.userDataDir)
      seedExactCopy(host.userDataDir, planId)
      await expectStartedWork(page, frame, `project-resources-paired-${kind}-started-work`)
      await expectPresetPreview(page, frame, basename(worktrees[0]?.path ?? ''))
      await expectExactCopies(page, frame, `exact-copies-paired-${kind}`)

      if (desktop) {
        await host.restartServeProcess()
        await expect(async () => {
          await press(frame, 'Refresh')
          await settled(frame)
          await expect(shownRows(frame)).toHaveCount(saved.length, { timeout: 5_000 })
        }).toPass({ timeout: 60_000 })
      }
      // The desktop's restarted host offers a new pairing code, so its list has two as well.
      await setDeviceProjects(host, resources, [folder], 2)
      await press(frame, 'Refresh')
      await expect(frame.locator('#scope option')).toHaveCount(1)
      await expect(frame.locator('main')).not.toContainText('Release app')
      // project-resources.spec.ts searches from a paired desktop's palette.
      if (!desktop) {
        const found = savedRows(await searchPalette(page, savedLink.label))
        await expect(found).toHaveCount(1, { timeout: 30_000 })
        await expect(found).toContainText('Release desk')
        await page.keyboard.press('Escape')
      }
      await setDeviceProjects(host, resources, [])
      await press(frame, 'Refresh')
      await expect(frame.locator('#feedback')).toHaveAttribute('role', 'alert')
      await expect(frame.locator('main')).not.toContainText(savedLink.label)
    } finally {
      await client.dispose()
    }
  } finally {
    await host.dispose()
  }
}

test('a phone reads the saved resources of its own workspaces, changes nothing and loses them when revoked', async () => {
  test.setTimeout(300_000)
  await withRepository(readOnPhone)
})

test.describe('a paired client reads a project and a folder, and opens a link where its user is', () => {
  for (const kind of ['desktop', 'browser'] as const) {
    test(`on a ${kind}`, async () => {
      test.setTimeout(360_000)
      await withRepository((base, repository) => readOnClient(kind, base, repository))
    })
  }
})

test('a client that was cut off during a preview sees what the host opened since', async () => {
  test.setTimeout(420_000)
  await withRepository(async (base, repository) => {
    await withPresetApp(test.info(), { base, repository }, {}, async (host) => {
      const plan = 'Release plan'
      const worktree = await waitForActiveWorktree(host.page)
      await openFolder(host.page)
      const steps = [
        resourceStep(await saveResource(host.page, folder, plan, savedFile('src/notes.ts'))),
        resourceStep(
          await saveResource(host.page, folder, savedLink.label, savedPage(savedLink.url))
        )
      ]
      const presetId = await savePreset(host.page, folder, savedPreset.name, steps)
      const { offer, proxy } = await offerThroughProxy(
        await createRuntimeDesktopPairingOffer(host.page)
      )
      let client: Awaited<ReturnType<typeof launchPairedElectronClient>> | undefined
      try {
        client = await launchPairedElectronClient(offer, test.info(), 'paired presets')
        await setEveryDeviceProjects(host.app, resources, [project, folder])
        const owner = `runtime:${client.environmentId}` as const
        const { page } = client
        const frame = await openOnHostTab(page, worktree, owner)
        await showScope(frame, folder)
        await press(frame, 'Project home')
        await press(presetsIn(frame), `Preview ${savedPreset.name}`)
        await expectPreview(frame, [
          [plan, 'Will open'],
          [savedLink.label, 'Will open']
        ])

        // This one may be on its way when the link is gone.
        await press(frame, 'Refresh')
        proxy.cut('reset')
        const lost = page.getByText('This host’s plugin panel is unavailable.', { exact: true })
        await expect(lost).toBeVisible({ timeout: 30_000 })
        await openEverything(host.page, { projectKey: folder, presetId, place: folder })
        proxy.restore()

        await expect(async () => {
          if (await lost.isVisible()) {
            await page.getByRole('button', { name: 'Reload', exact: true }).click()
          }
          await expect(frame.locator('#scope')).toBeVisible({ timeout: 10_000 })
        }).toPass({ timeout: 120_000 })
        await showScope(frame, folder)
        const goHome = frame.getByRole('button', { name: 'Project home', exact: true })
        const preview = presetsIn(frame).getByRole('button', {
          name: `Preview ${savedPreset.name}`,
          exact: true
        })
        // The panel may come back to the list or to the home it showed.
        await expect(async () => {
          if (await goHome.isVisible()) {
            await goHome.dispatchEvent('click')
          }
          await expect(preview).toBeVisible({ timeout: 10_000 })
        }).toPass({ timeout: 60_000 })
        await preview.dispatchEvent('click')
        await expectPreview(frame, [
          [plan, 'Already open'],
          [savedLink.label, 'Already open']
        ])
        await expect(openButton(frame)).toHaveCount(0)
      } finally {
        await client?.dispose()
        await proxy.close()
      }
    })
  })
})

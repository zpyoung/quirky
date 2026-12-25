import type { ElectronApplication, FrameLocator, Page } from '@stablyai/playwright-test'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { mobilePluginPanelFrameSchema } from '../../src/shared/plugins/mobile-plugin-panel-wire'
import { openMobilePanelView } from './helpers/mobile-panel-view'
import { setDeviceProjects } from './helpers/paired-device-grants'
import { launchPairedElectronClient, launchPairedWebClient } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import {
  launchResourcesHost,
  savedLink,
  savedPlan,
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
import { expect, test } from './helpers/quirky-app'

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
    seedStartedTask(host.userDataDir)
    const { id: startId, digest } = startedTask
    for (const [id, args] of [
      ['resources.unlink', { operationId: 'forged-on-phone', id: planId, expectedRevision: 3 }],
      ['starts.confirm', { id: startId, digest }]
    ] as const) {
      const forged = await request('plugins.mobile.panelAction', {
        handle,
        sessionToken: ready.sessionToken,
        action: 'commands.invoke',
        params: { id, args: { projectKey: folder, ...args } }
      })
      expect(JSON.stringify(forged)).toContain('read_only')
    }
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
      await host.client.call<{ worktrees: { id: string }[] }>('worktree.list', {})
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
      await expectStartedWork(page, frame, `project-resources-paired-${kind}-started-work`)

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

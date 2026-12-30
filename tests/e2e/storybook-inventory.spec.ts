import { expect } from '@stablyai/playwright-test'
import { z } from 'zod'
import {
  desktopStoryInventory,
  mobileWebInventory,
  nativeInventory,
  pluginInventory
} from './helpers/storybook-inventory'
import { test } from './helpers/storybook-server'

const nonProductionTags = ['native-capture', 'capture', 'colab-collection']

const storyIndex = z.object({
  entries: z.record(
    z.string(),
    z.object({
      id: z.string(),
      title: z.string(),
      type: z.string(),
      subtype: z.string().optional(),
      tags: z.array(z.string())
    })
  )
})

test('Storybook index matches the approved live surface entry points', async ({
  request,
  storybookOrigin
}) => {
  const response = await request.get(`${storybookOrigin}/index.json`)
  await expect(response).toBeOK()
  const { entries } = storyIndex.parse(await response.json())
  const mobile = mobileWebInventory()
  const plugins = await pluginInventory()
  expect(mobile.mappedRoutes.sort(), 'mobile web route inventory').toEqual(mobile.routes.sort())
  expect(plugins.missingBundledManifests, 'bundled plugin registries').toEqual([])
  expect(plugins.pluginsWithoutInventory, 'first-party manifests without an inventory').toEqual([])
  expect(plugins.mapped.sort(), 'visual plugin manifest contribution inventory').toEqual(
    plugins.declared.sort()
  )

  const inventory = [...desktopStoryInventory(), ...mobile.stories, ...plugins.stories]
  const approvedIds = new Set(inventory.map((item) => item.id))
  const problems = new Set<string>()
  for (const item of inventory) {
    const entry = Object.hasOwn(entries, item.id) ? entries[item.id] : undefined
    if (
      !entry ||
      entry.type !== 'story' ||
      entry.subtype === 'test' ||
      entry.id !== item.id ||
      entry.title !== item.title
    ) {
      problems.add(`${item.id}: missing live story under ${item.title}`)
      continue
    }
    if (
      entry.title === 'Plugins/Issues designs' ||
      entry.tags.some((tag) => nonProductionTags.includes(tag))
    ) {
      problems.add(
        `${item.id}: a capture, design concept or collection cannot satisfy a live story entry`
      )
    }
    if (item.install) {
      const acceptableTags =
        item.install === 'optional' ? ['optional', 'optional-plugin'] : ['bundled']
      if (!acceptableTags.some((tag) => entry.tags.includes(tag))) {
        problems.add(`${item.id}: missing ${item.install} plugin tag`)
      }
    }
  }
  for (const [id, entry] of Object.entries(entries)) {
    if (
      entry.type === 'story' &&
      entry.subtype !== 'test' &&
      entry.title !== 'Plugins/Issues designs' &&
      !entry.tags.some((tag) => nonProductionTags.includes(tag)) &&
      !approvedIds.has(id)
    ) {
      problems.add(`${id}: unapproved live story under ${entry.title}`)
    }
  }
  expect([...problems].sort(), 'direct live story links').toEqual([])
})

test('native routes are inventoried separately from live web stories', async () => {
  const testInfo = test.info()
  const native = await nativeInventory()
  expect(
    native.classified.sort(),
    'native route files, including routes with a web implementation'
  ).toEqual(native.routeFiles.sort())
  const description = native.unavailable.join('\n')
  testInfo.annotations.push({ type: 'native captures unavailable', description })
  await testInfo.attach('native-capture-availability', {
    body: description,
    contentType: 'text/plain'
  })
})

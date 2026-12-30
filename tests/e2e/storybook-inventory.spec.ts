import { expect } from '@stablyai/playwright-test'
import { assertLiveStoryInventory, assertNativeRouteInventory } from './helpers/storybook-inventory'
import { test } from './helpers/storybook-server'

test('Storybook index matches the approved live surface entry points', async ({
  request,
  storybookOrigin
}) => {
  const response = await request.get(`${storybookOrigin}/index.json`)
  await expect(response).toBeOK()
  await assertLiveStoryInventory(await response.json())
})

test('native routes are inventoried separately from live web stories', async () => {
  const testInfo = test.info()
  const native = await assertNativeRouteInventory()
  const description = native.unavailable.join('\n')
  testInfo.annotations.push({ type: 'native captures unavailable', description })
  await testInfo.attach('native-capture-availability', {
    body: description,
    contentType: 'text/plain'
  })
})

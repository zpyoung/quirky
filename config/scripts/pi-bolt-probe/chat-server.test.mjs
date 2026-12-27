import { expect, it } from 'vitest'
import { devPluginPathsOf } from './chat-server.mjs'

it('keeps the single gauged plugin when no list is given', () => {
  expect(devPluginPathsOf({ plugin: 'pi-bolt' })).toEqual(['pi-bolt'])
})

it('uses the plugin list a check asked for', () => {
  expect(devPluginPathsOf({ plugin: 'pi-bolt', plugins: ['pi-bolt', 'resources'] })).toEqual([
    'pi-bolt',
    'resources'
  ])
})

it('falls back to the single plugin for an empty list', () => {
  expect(devPluginPathsOf({ plugin: 'pi-bolt', plugins: [] })).toEqual(['pi-bolt'])
})

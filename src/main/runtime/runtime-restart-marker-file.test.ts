import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getRuntimeRestartMarkerPath } from '../../shared/runtime-restart-marker'
import { clearRuntimeRestartMarker, writeRuntimeRestartMarker } from './runtime-restart-marker-file'

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quirky-restart-marker-'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

it('publishes the latest overlapping announcement', async () => {
  await Promise.all([
    writeRuntimeRestartMarker(directory, 'update'),
    writeRuntimeRestartMarker(directory, 'relaunch')
  ])

  const path = getRuntimeRestartMarkerPath(directory)
  expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ reason: 'relaunch' })
})

it('orders withdrawal against announcements on both sides', async () => {
  await Promise.all([
    writeRuntimeRestartMarker(directory, 'update'),
    clearRuntimeRestartMarker(directory)
  ])
  expect(await readdir(directory)).toEqual([])

  await Promise.all([
    clearRuntimeRestartMarker(directory),
    writeRuntimeRestartMarker(directory, 'relaunch')
  ])
  const path = getRuntimeRestartMarkerPath(directory)
  expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ reason: 'relaunch' })
})

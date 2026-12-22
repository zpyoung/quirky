import { describe, expect, it } from 'vitest'
import {
  callMock,
  expectUsageError,
  logged,
  rejectNext,
  reply,
  run,
  stderr,
  useCli
} from './cli-main-fixture'

const URGENT = { name: 'Urgent', color: 'red', createdAt: 1 }

describe('tag CLI', () => {
  useCli()

  it('lists tags with their colors', async () => {
    reply({ tags: [URGENT, { ...URGENT, name: 'x', color: null }] })

    await run('tag list', '/tmp/api')

    expect(callMock).toHaveBeenCalledWith('worktreeTag.list', undefined)
    expect(logged()).toBe('Urgent\tred\nx\tgrey')
  })

  it('creates a tag with a color', async () => {
    reply({ tag: URGENT })

    await run('tag create Urgent --color red --json', '/tmp/api')

    expect(callMock).toHaveBeenCalledWith('worktreeTag.create', { name: 'Urgent', color: 'red' })
  })

  it('reports creating an existing tag as success', async () => {
    rejectNext('tag_exists', 'tag_exists')
    reply({ tags: [URGENT] })

    await run('tag create urgent', '/tmp/api')

    expect(logged()).toBe('exists\tUrgent\tred')
    expect(process.exitCode).toBeUndefined()
  })

  it.each([
    ['blue', 'blue'],
    ['grey', null]
  ])('maps `tag color urgent %s` to the update color', async (named, color) => {
    reply({ tag: URGENT })

    await run(`tag color urgent ${named} --json`, '/tmp/api')

    expect(callMock).toHaveBeenCalledWith('worktreeTag.update', { name: 'urgent', color })
  })

  it('rejects an unknown color before any request', async () => {
    await expectUsageError('tag color urgent mauve', 'Unknown color', '/tmp/api')
  })

  it('deletes a tag', async () => {
    reply({ removedFrom: 3 })

    await run('tag delete urgent', '/tmp/api')

    expect(callMock).toHaveBeenCalledWith('worktreeTag.delete', { name: 'urgent' })
    expect(logged()).toBe('deleted\turgent\tremoved from 3')
  })

  it.each(['tag list', 'tag create urgent', 'tag delete urgent'])(
    'names the version gap when the host lacks tag RPCs: %s',
    async (command) => {
      rejectNext('method_not_found', 'Unknown method')

      await run(command, '/tmp/api')

      expect(stderr()).toContain('Update Quirky on the execution host')
      expect(stderr()).not.toContain('Unknown method')
    }
  )
})

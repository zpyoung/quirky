import { expect, test } from 'vitest'
import {
  hasSpawnObserver,
  notifySpawnObserver,
  setSpawnObserver,
  type SpawnObserver
} from '../../spawn-observer'

test('forwards successive notifications with their command, arguments, and duration', () => {
  const calls: Parameters<SpawnObserver>[] = []

  try {
    expect(hasSpawnObserver()).toBe(false)
    notifySpawnObserver('before-registration', [], 0)

    setSpawnObserver((command, args, blockMs) => {
      calls.push([command, args, blockMs])
    })
    expect(hasSpawnObserver()).toBe(true)

    notifySpawnObserver('tool', ['two words', '', '--flag'], 2.5)
    expect(calls).toHaveLength(1)
    notifySpawnObserver('helper', [], 0)

    expect(calls).toEqual([
      ['tool', ['two words', '', '--flag'], 2.5],
      ['helper', [], 0]
    ])
  } finally {
    setSpawnObserver(null)
  }
})

test('routes notifications through replacement, clearing, and re-registration', () => {
  const calls: string[] = []
  const replacement: SpawnObserver = (command) => {
    calls.push(`replacement:${command}`)
  }

  try {
    setSpawnObserver((command) => {
      calls.push(`first:${command}`)
    })
    notifySpawnObserver('initial', [], 0)

    setSpawnObserver(replacement)
    expect(hasSpawnObserver()).toBe(true)
    notifySpawnObserver('after-replacement', [], 0)

    setSpawnObserver(null)
    expect(hasSpawnObserver()).toBe(false)
    notifySpawnObserver('while-cleared', [], 0)

    setSpawnObserver(replacement)
    expect(hasSpawnObserver()).toBe(true)
    notifySpawnObserver('after-re-registration', [], 0)

    expect(calls).toEqual([
      'first:initial',
      'replacement:after-replacement',
      'replacement:after-re-registration'
    ])
  } finally {
    setSpawnObserver(null)
  }
})

test('propagates a callback error and delivers the next notification to the same registration', () => {
  const calls: string[] = []

  try {
    setSpawnObserver((command) => {
      calls.push(command)
      if (command === 'first') {
        throw new TypeError('diagnostic callback failed')
      }
    })

    expect(() => notifySpawnObserver('first', [], 0)).toThrow(
      expect.toSatisfy(
        (error: unknown) =>
          error instanceof TypeError && error.message === 'diagnostic callback failed'
      )
    )
    expect(hasSpawnObserver()).toBe(true)
    notifySpawnObserver('second', [], 0)
    expect(calls).toEqual(['first', 'second'])
  } finally {
    setSpawnObserver(null)
  }
})

import { existsSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  LanguageAnswer,
  LanguageQuestion,
  LanguageServerQuestion,
  LanguageServerReply
} from './language-question'
import { LanguageServerProcess } from './language-server-process'

const LISTING = { paths: ['a.ts'], digest: 'first' }
const FOUND: LanguageAnswer = {
  status: 'ok',
  generation: 'a'.repeat(64),
  configuration: null,
  locations: [],
  diagnostics: [],
  omitted: 0,
  partial: []
}
const FAILED = { status: 'unavailable', reason: 'server_failed' }

function question(relativePath = 'a.ts'): LanguageQuestion {
  return {
    kind: 'diagnostics',
    document: { relativePath, contentDigest: 'b'.repeat(64) },
    position: null,
    limit: 10
  }
}

function serverOverChannel() {
  const sent: LanguageServerQuestion[] = []
  const exit = Promise.withResolvers<void>()
  const kill = vi.fn()
  const stopped = vi.fn()
  let reply: (message: LanguageServerReply) => void = () => {}
  const server = new LanguageServerProcess(
    {
      send: (message) => sent.push(message),
      onReply: (listener) => {
        reply = listener
      },
      exited: exit.promise,
      kill
    },
    stopped
  )
  const ask = (path?: string, signal = new AbortController().signal, listing = LISTING) =>
    server.ask(listing, [], question(path), signal)
  const answer = (index: number, given: LanguageAnswer = FOUND) =>
    reply({ type: 'answer', id: sent[index]!.id, answer: given })
  return { server, sent, exit, kill, stopped, ask, answer }
}

let running: ReturnType<typeof serverOverChannel>
beforeEach(() => {
  running = serverOverChannel()
})
afterEach(() => {
  running.server.stop()
  vi.useRealTimers()
})

describe('one question at a time', () => {
  it('sends the next question after the answer, and the listing only when it changed', async () => {
    const { ask, answer, sent } = running
    const first = ask('a.ts')
    const second = ask('b.ts')
    const third = ask('c.ts', undefined, { paths: ['a.ts', 'c.ts'], digest: 'second' })
    expect(sent).toHaveLength(1)
    answer(0)
    await expect(first).resolves.toEqual(FOUND)
    answer(1)
    await second
    answer(2)
    await third
    expect(sent.map((message) => message.sources)).toEqual([['a.ts'], undefined, ['a.ts', 'c.ts']])
  })

  it('drops a waiting question nobody wants without ever sending it', async () => {
    const { ask, answer, sent } = running
    const first = ask('a.ts')
    const abandoned = new AbortController()
    const second = ask('b.ts', abandoned.signal)
    abandoned.abort()
    await expect(second).resolves.toEqual({ status: 'cancelled' })
    answer(0)
    await first
    expect(sent).toHaveLength(1)
  })

  it('interrupts the running question at once and drops its late answer', async () => {
    const { ask, answer, sent } = running
    const abandoned = new AbortController()
    const first = ask('a.ts', abandoned.signal)
    const second = ask('b.ts')
    expect(existsSync(sent[0]!.cancelPath)).toBe(false)
    abandoned.abort()
    await expect(first).resolves.toEqual({ status: 'cancelled' })
    expect(existsSync(sent[0]!.cancelPath)).toBe(true)
    answer(0)
    expect(existsSync(sent[0]!.cancelPath)).toBe(false)
    answer(1, { status: 'stale' })
    await expect(second).resolves.toEqual({ status: 'stale' })
  })

  it('turns questions away once too many wait', async () => {
    const { ask, server } = running
    const waiting = Array.from({ length: 33 }, () => ask())
    await expect(ask()).resolves.toEqual({ status: 'unavailable', reason: 'busy' })
    server.stop()
    expect(new Set((await Promise.all(waiting)).map((answer) => answer.status))).toEqual(
      new Set(['unavailable'])
    )
  })
})

describe('when the server ends', () => {
  it('fails every question after a crash and reports it once', async () => {
    const { ask, exit, kill, server, stopped } = running
    const answers = [ask('a.ts'), ask('b.ts')]
    exit.resolve()
    await expect(Promise.all(answers)).resolves.toEqual([FAILED, FAILED])
    expect(stopped.mock.calls).toEqual([[true]])
    expect(kill).toHaveBeenCalledOnce()
    await expect(ask('c.ts')).resolves.toEqual(FAILED)
    server.stop()
    expect(stopped).toHaveBeenCalledOnce()
  })

  it('stops a server that never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { ask, kill, stopped } = running
    const answer = ask('a.ts')
    vi.advanceTimersByTime(2 * 60_000)
    await expect(answer).resolves.toEqual(FAILED)
    expect(kill).toHaveBeenCalledOnce()
    expect(stopped).toHaveBeenCalledWith(true)
  })

  it('restarts after an unexpected failure instead of trusting its programs', async () => {
    const { ask, answer, kill } = running
    const first = ask('a.ts')
    answer(0, { status: 'unavailable', reason: 'server_failed' })
    await expect(first).resolves.toEqual(FAILED)
    expect(kill).toHaveBeenCalledOnce()
  })
})

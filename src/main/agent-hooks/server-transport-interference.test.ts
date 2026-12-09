// Reproduces #11217's mechanism without an IDS: an authenticated hook POST whose body is cut
// short of its own Content-Length. The listener fails open on every request error, so the only
// way this stays diagnosable is if the truncation is classified before it is swallowed.
import { connect } from 'node:net'
import { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from './server'
import { OPENCODE_STARTUP_PROMPT_CLAIM_PATH } from '../../shared/opencode-startup-prompt'
import { HOOK_REQUEST_SLOWLORIS_MS } from '../../shared/agent-hook-listener/listener-limits'

async function postTruncatedHook(
  port: number,
  token: string,
  options: { pathname?: string; sentBytes?: string; announcedLength?: number } = {}
): Promise<void> {
  const {
    pathname = '/hook/claude',
    sentBytes = 'paneKey=tab',
    announcedLength = 100_000
  } = options
  await new Promise<void>((resolve, reject) => {
    const socket = connect({ port, host: '127.0.0.1' }, () => {
      socket.write(
        `POST ${pathname} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/x-www-form-urlencoded\r\nX-Quirky-Agent-Hook-Token: ${token}\r\nContent-Length: ${announcedLength}\r\n\r\n${sentBytes}`
      )
      // Why: an RST mid-body is what an inspecting IDS does; a FIN would be an ordinary client hangup.
      setTimeout(() => {
        socket.resetAndDestroy()
        resolve()
      }, 20)
    })
    socket.on('error', () => {
      resolve()
    })
    socket.setTimeout(2_000, () => {
      socket.destroy()
      reject(new Error('truncated post never connected'))
    })
  })
  // Why: the server settles the request on 'close', which lands a tick after the client's reset.
  await new Promise((resolve) => setTimeout(resolve, 50))
}

/** Opens a POST that announces a body and then never sends it, so Quirky's own slowloris cap ends it. */
async function postStalledHook(
  port: number,
  token: string,
  pathname = '/hook/claude'
): Promise<void> {
  const setRequestTimeout = IncomingMessage.prototype.setTimeout
  // Keep the native timeout/destroy path while checking its full production budget.
  const timeout = vi.spyOn(IncomingMessage.prototype, 'setTimeout').mockImplementation(function (
    this: IncomingMessage,
    milliseconds,
    callback
  ) {
    expect(milliseconds).toBe(HOOK_REQUEST_SLOWLORIS_MS)
    return setRequestTimeout.call(this, 25, callback)
  })
  try {
    const socket = connect({ port, host: '127.0.0.1' })
    await new Promise<void>((resolve) => socket.on('connect', () => resolve()))
    socket.write(
      `POST ${pathname} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/x-www-form-urlencoded\r\nX-Quirky-Agent-Hook-Token: ${token}\r\nContent-Length: 100000\r\n\r\n`
    )
    await new Promise<void>((resolve) => {
      socket.on('close', () => resolve())
      socket.on('error', () => resolve())
    })
  } finally {
    timeout.mockRestore()
  }
  await new Promise((resolve) => setTimeout(resolve, 50))
}

async function postCompleteHook(port: number, token: string): Promise<void> {
  const body = 'paneKey=tab%3Aleaf&payload=%7B%7D'
  const response = await fetch(`http://127.0.0.1:${port}/hook/claude`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Quirky-Agent-Hook-Token': token
    },
    body
  })
  expect(response.status).toBe(204)
}

describe('AgentHookServer transport interference', () => {
  const servers: AgentHookServer[] = []
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

  afterEach(() => {
    for (const server of servers) {
      server.stop()
    }
    servers.length = 0
    warn.mockClear()
  })

  async function startServer(): Promise<{
    server: AgentHookServer
    port: number
    token: string
  }> {
    const server = new AgentHookServer()
    servers.push(server)
    await server.start()
    const env = server.buildPtyEnv()
    return {
      server,
      port: Number(env.QUIRKY_AGENT_HOOK_PORT),
      token: env.QUIRKY_AGENT_HOOK_TOKEN
    }
  }

  function interferenceWarnings(): string[] {
    return warn.mock.calls
      .map((call) => call.join(' '))
      .filter((line) => line.includes('cut off mid-body'))
  }

  it('reports once after repeated truncated POSTs and names the route', async () => {
    const { port, token } = await startServer()

    await postTruncatedHook(port, token)
    await postTruncatedHook(port, token)
    expect(interferenceWarnings()).toEqual([])

    await postTruncatedHook(port, token, { pathname: '/hook/codex' })
    expect(interferenceWarnings()).toHaveLength(1)
    expect(interferenceWarnings()[0]).toContain('3 agent-status POSTs')
    expect(interferenceWarnings()[0]).toContain('/hook/codex')
    expect(interferenceWarnings()[0]).toContain('/100000 bytes')
    expect(warn.mock.calls.flat().join(' ')).toContain('security software')

    // Why: warn-once — a blocked fleet must not turn every hook event into a log line.
    await postTruncatedHook(port, token)
    expect(interferenceWarnings()).toHaveLength(1)
  }, 20_000)

  it('leaves a startup claim available to retry after the peer resets mid-body', async () => {
    const { server, port, token } = await startServer()
    const claim = vi.fn(() => true)
    server.setStartupPromptClaimListener(claim, () => {})
    const writeHead = vi.spyOn(ServerResponse.prototype, 'writeHead')
    try {
      await postTruncatedHook(port, token, {
        pathname: OPENCODE_STARTUP_PROMPT_CLAIM_PATH,
        sentBytes: '{"nonce":',
        announcedLength: 1000
      })
      // The peer may reset before Node can write a refusal; it must never see success.
      expect(writeHead.mock.calls.every(([status]) => status === 503)).toBe(true)
      expect(claim).not.toHaveBeenCalled()
      const retried = await fetch(`http://127.0.0.1:${port}${OPENCODE_STARTUP_PROMPT_CLAIM_PATH}`, {
        method: 'POST',
        headers: { 'X-Quirky-Agent-Hook-Token': token, 'Content-Type': 'application/json' },
        body: '{"nonce":"retry"}'
      })
      expect(await retried.json()).toEqual({ allowed: true })
      expect(claim).toHaveBeenCalledOnce()
      expect(interferenceWarnings()).toEqual([])
    } finally {
      writeHead.mockRestore()
    }
  })

  it('keeps a startup claim stopped by its own slowloris cap as a denial', async () => {
    const { server, port, token } = await startServer()
    const claim = vi.fn(() => true)
    server.setStartupPromptClaimListener(claim, () => {})
    const writeHead = vi.spyOn(ServerResponse.prototype, 'writeHead')
    try {
      await postStalledHook(port, token, OPENCODE_STARTUP_PROMPT_CLAIM_PATH)
      expect(writeHead.mock.calls).toEqual([[200, { 'content-type': 'application/json' }]])
      expect(claim).not.toHaveBeenCalled()
      expect(interferenceWarnings()).toEqual([])
    } finally {
      writeHead.mockRestore()
    }
  }, 30_000)

  it('never reports for POSTs that deliver their whole body', async () => {
    const { port, token } = await startServer()

    for (let i = 0; i < 5; i++) {
      await postCompleteHook(port, token)
    }

    expect(interferenceWarnings()).toEqual([])
  }, 20_000)

  it('excludes requests the slowloris cap destroyed, so the count stays honest', async () => {
    const { port, token } = await startServer()

    await postTruncatedHook(port, token)
    await postTruncatedHook(port, token)
    // Why: Quirky destroys this one itself at HOOK_REQUEST_SLOWLORIS_MS; counting it would make
    // every stalled agent look like an IDS block.
    await postStalledHook(port, token)
    expect(interferenceWarnings()).toEqual([])

    await postTruncatedHook(port, token)
    expect(interferenceWarnings()).toHaveLength(1)
    expect(interferenceWarnings()[0]).toContain('3 agent-status POSTs')
  }, 30_000)

  it('never reports for unauthenticated probes', async () => {
    const { port } = await startServer()

    // Why: a port scanner is not interference; only a request that cleared the token check can be.
    await postTruncatedHook(port, 'wrong-token')
    await postTruncatedHook(port, 'wrong-token')
    await postTruncatedHook(port, 'wrong-token')

    expect(interferenceWarnings()).toEqual([])
  }, 20_000)
})

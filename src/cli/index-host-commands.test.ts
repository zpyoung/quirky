import { describe, expect, it } from 'vitest'
import {
  addEnvironmentFromPairingCodeMock,
  callMock,
  listEnvironmentsMock,
  logged,
  loggedJson,
  rejectNext,
  reply,
  run,
  runtimeClientConstructorMock,
  serveQuirkyAppMock,
  useCli
} from './cli-main-fixture'
import { pairRuntimeEnvironment } from './index-test-harness'
import { okFixture } from './test-fixtures'

const KEPT = { id: 'ssh-1783599077486-fyasux', label: 'trader-local' }
const STALE = { id: 'ssh-1783600000000-abcdef', label: 'ticket-vm-42' }
const RM_STALE = `host rm --host ssh:${STALE.id}`

/** Serve the target list and record removals, as the runtime's ssh RPC methods do. */
function fakeSshRuntime(): { removed: string[] } {
  const removed: string[] = []
  callMock.mockImplementation(async (method: string, params?: { targetId: string }) => {
    if (method === 'ssh.listTargetSummaries') {
      return okFixture('req_ssh_targets', { targets: [KEPT, STALE] })
    }
    if (method === 'ssh.removeTarget' && params) {
      removed.push(params.targetId)
      return okFixture('req_ssh_remove', { removed: true })
    }
    throw new Error(`unexpected call ${method}`)
  })
  return { removed }
}

describe('quirky host rm', () => {
  useCli()

  it('removes only the named SSH target through ssh.removeTarget and prints it', async () => {
    const runtime = fakeSshRuntime()

    await run(`${RM_STALE} --json`)

    expect(runtime.removed).toEqual([STALE.id])
    expect(loggedJson()).toMatchObject({
      ok: true,
      result: { removed: { kind: 'ssh', name: STALE.label, id: STALE.id } },
      _meta: { runtimeId: 'runtime-1' }
    })
  })

  it.each([
    ['local', 'This machine is always listed'],
    ['this machine', 'This machine is always listed'],
    ['runtime:env-m4air', 'quirky environment rm'],
    ['m4air', '--host ssh:<target-id>']
  ])('refuses --host %s before it reaches the runtime', async (host, nextStep) => {
    pairRuntimeEnvironment(listEnvironmentsMock, 'env-m4air', 'm4air')
    const runtime = fakeSshRuntime()

    await run(['host', 'rm', '--host', host, '--json'])

    const printed = loggedJson()
    expect(printed.ok).toBe(false)
    expect(printed.error?.code).toBe('invalid_argument')
    expect(printed.error?.message).toContain('removes saved SSH targets only')
    expect(JSON.stringify(printed)).toContain(nextStep)
    expect(runtime.removed).toEqual([])
    expect(callMock).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(2)
  })

  it.each([
    ['environment', 'm4air'],
    ['pairing-code', 'quirky://pair?code=x']
  ])('refuses --%s rather than removing the target on another machine', async (flag, value) => {
    pairRuntimeEnvironment(listEnvironmentsMock, 'env-m4air', 'm4air')
    const runtime = fakeSshRuntime()

    await run(`${RM_STALE} --${flag} ${value} --json`)

    const printed = loggedJson()
    expect(printed.error?.code).toBe('invalid_argument')
    expect(printed.error?.message).toContain(`\`--${flag}\` does not retarget \`quirky host rm\``)
    expect(runtime.removed).toEqual([])
    expect(process.exitCode).toBe(2)
  })

  it('refuses an id the runtime does not have, and does not match a label', async () => {
    const runtime = fakeSshRuntime()

    await run(`host rm --host ssh:${STALE.label} --json`)

    const printed = loggedJson()
    expect(printed.error?.code).toBe('invalid_argument')
    expect(printed.error?.message).toContain(`Unknown SSH target in --host ssh:${STALE.label}`)
    expect(runtime.removed).toEqual([])
    expect(process.exitCode).toBe(2)
  })

  it('reports a stopped runtime instead of an unknown target', async () => {
    rejectNext('runtime_unavailable', 'Quirky is not running')

    await run(`${RM_STALE} --json`)

    expect(loggedJson().error?.code).toBe('runtime_unavailable')
    expect(callMock).not.toHaveBeenCalledWith('ssh.removeTarget', expect.anything())
    expect(process.exitCode).toBe(6)
  })
})

describe('quirky environment commands', () => {
  useCli()

  const expectNoSecrets = () => {
    expect(logged()).not.toContain('token')
    expect(logged()).not.toContain('publicKeyB64')
  }

  it('lists saved environments even when QUIRKY_ENVIRONMENT is set', async () => {
    process.env.QUIRKY_ENVIRONMENT = 'stale-env'
    listEnvironmentsMock.mockReturnValue([addEnvironmentFromPairingCodeMock()])

    await run('environment list --json')

    expect(listEnvironmentsMock).toHaveBeenCalledWith('/tmp/quirky-user-data')
    expect(callMock).not.toHaveBeenCalled()
    expectNoSecrets()
  })

  it('adds saved environments even when QUIRKY_ENVIRONMENT is set', async () => {
    process.env.QUIRKY_ENVIRONMENT = 'stale-env'

    await run('environment add --name desk --pairing-code quirky://pair#abc --json')

    expect(addEnvironmentFromPairingCodeMock).toHaveBeenCalledWith('/tmp/quirky-user-data', {
      name: 'desk',
      pairingCode: 'quirky://pair#abc'
    })
    expect(callMock).not.toHaveBeenCalled()
    expectNoSecrets()
  })
})

describe('quirky serve restore resume', () => {
  useCli()

  const RESUME = 'serve restore resume'
  const gate = (cleared: unknown) => ({
    automaticWork: { admission: 'enforce', mode: { kind: 'normal' }, cleared }
  })

  it('asks the local Quirky to resume and never starts a server', async () => {
    process.env.QUIRKY_ENVIRONMENT = 'paired-env'
    reply(gate({ kind: 'paused', reason: 'unclean_host_death', since: 0 }))

    await run(RESUME)

    expect(serveQuirkyAppMock).not.toHaveBeenCalled()
    expect(callMock).toHaveBeenCalledWith('runtime.automaticWork.resume')
    // Why null: `serve` commands always target this machine, never an ambient paired host.
    expect(runtimeClientConstructorMock).toHaveBeenLastCalledWith(null, null)
    expect(logged()).toContain('Automatic restores resumed')
    expect(logged()).toContain('stopped unexpectedly')
  })

  it('says so when nothing was paused, and when the host has no gate', async () => {
    reply(gate(null), { automaticWork: null })

    await run(RESUME)
    await run(RESUME)

    expect(logged(0)).toContain('were not paused')
    expect(logged(1)).toContain('no automatic-restore gate')
  })

  it('explains a terminal host that predates the command', async () => {
    reply({ automaticWork: null, terminalHostPredatesResume: true })

    await run(RESUME)

    expect(logged()).toContain('predates this command')
  })
})

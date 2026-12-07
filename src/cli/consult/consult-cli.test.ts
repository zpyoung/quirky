import { describe, expect, it } from 'vitest'
import { normalizeCommandPositionals, parseArgs, specPaths } from '../args'
import { exitCodeFor } from '../public-cli/exit-codes'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime-client'
import { COMMAND_SPECS } from '../specs'
import type { ConsultRosterPeer } from '../../shared/rpc-contract/consult-params'
import { consultCliError, splitConsultWords } from './handlers'

const COMMAND_PATHS = COMMAND_SPECS.flatMap((spec) => specPaths(spec))

function parse(argv: string[]) {
  return normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, COMMAND_PATHS, COMMAND_SPECS))
}

const NEON: ConsultRosterPeer = {
  key: 'saved:peer-1',
  name: 'neon',
  agent: 'omp',
  model: 'neon-2',
  effort: 'high',
  color: 'peer-1',
  saved: true,
  unavailableReason: null
}
const CODEX_AD_HOC: ConsultRosterPeer = {
  key: 'ad-hoc:codex/',
  name: 'codex/',
  agent: 'codex',
  model: '',
  effort: null,
  color: 'peer-3',
  saved: false,
  unavailableReason: null
}
const ROSTER = [NEON, CODEX_AD_HOC]

function refusal(code: string, message = 'refused'): RuntimeRpcFailureError {
  return new RuntimeRpcFailureError({ id: '1', ok: false, error: { code, message } })
}

describe('quirky consult command shape', () => {
  it('keeps wait and open-point as subcommands rather than peer names', () => {
    expect(parse(['consult', 'wait', '--id', 'consult-1']).commandPath).toEqual(['consult', 'wait'])
    const openPoint = parse(['consult', 'open-point', 'neon', 'the', 'lock', 'is', 'held'])
    expect(openPoint.commandPath).toEqual(['consult', 'open-point'])
    expect(openPoint.flags.get('peer')).toBe('neon')
  })

  it('reads --fresh as a presence flag, wherever it sits, without eating a peer name', () => {
    const parsed = parse(['consult', 'neon', '--fresh', 'fable', 'is it safe?'])
    expect(parsed.commandPath).toEqual(['consult'])
    expect(parsed.flags.get('fresh')).toBe(true)
    expect(String(parsed.flags.get('words')).split('\u0000')).toEqual([
      'neon',
      'fable',
      'is it safe?'
    ])
  })
})

describe('splitting peers from the brief', () => {
  it('takes saved names and harness/model forms until the first word that is neither', () => {
    expect(splitConsultWords(['neon', 'codex/gpt-6', 'is', 'neon', 'right?'], ROSTER)).toEqual({
      peers: [
        { name: 'neon', key: 'saved:peer-1' },
        { name: 'codex/gpt-6', key: 'ad-hoc:codex/gpt-6' }
      ],
      brief: 'is neon right?'
    })
  })

  it('starts the brief at a slashed word that names no known harness', () => {
    expect(splitConsultWords(['neon', 'src/main/lock.ts', 'is', 'racy?'], ROSTER).brief).toBe(
      'src/main/lock.ts is racy?'
    )
  })

  it.each([
    ['a known harness that cannot be a peer', ['pi/x', 'is it safe?'], ROSTER],
    [
      'an eligible harness unavailable on this host',
      ['neon', 'codex/gpt-6', 'is it safe?'],
      [NEON, { ...CODEX_AD_HOC, unavailableReason: 'Codex is not installed' }]
    ]
  ] as const)('exits unavailable for %s instead of starting the brief', (_label, words, roster) => {
    let thrown: unknown
    try {
      splitConsultWords(words, roster)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(RuntimeClientError)
    expect(exitCodeFor(thrown)).toBe(6)
  })

  it('names the word it could not resolve when no peer leads', () => {
    expect(() => splitConsultWords(['fable', 'is it safe?'], ROSTER)).toThrow(
      expect.objectContaining({ code: 'not_found', message: expect.stringContaining('"fable"') })
    )
  })

  it('refuses peers with no brief', () => {
    expect(() => splitConsultWords(['neon'], ROSTER)).toThrow(
      expect.objectContaining({ code: 'invalid_argument' })
    )
  })
})

describe('host refusals as exit codes', () => {
  it.each([
    ['peer-unknown', 3],
    ['peer-unavailable', 6],
    ['peer-ineligible', 6],
    ['caller-is-peer', 6],
    ['session-refused', 6]
  ])('exits a %s refusal with %i and keeps its message', (code, exit) => {
    const mapped = consultCliError(refusal(code, "Peers can't start consults."))
    expect(exitCodeFor(mapped)).toBe(exit)
    expect(mapped).toMatchObject({ message: "Peers can't start consults.", data: { reason: code } })
  })

  it('reports a host without the methods as too old', () => {
    expect(consultCliError(refusal('method_not_found'))).toMatchObject({
      code: 'incompatible_runtime'
    })
  })

  it('passes an unrelated failure through untouched', () => {
    const failure = new RuntimeClientError('runtime_unavailable', 'Quirky is not running')
    expect(consultCliError(failure)).toBe(failure)
  })
})

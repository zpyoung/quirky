import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readBridgeHostMessage } from '../../mobile-web-shell/bridge/bridge-envelope'
import {
  createBridgePortPair,
  type BridgePortPair
} from '../../mobile-web-shell/bridge/bridge-port-pair-test-harness'
import type { RpcClient } from '../../transport/rpc-client'
import {
  bridgedParityMembershipDrift,
  bridgedParityTallyDrift,
  BRIDGED_PARITY_EXCLUSIONS,
  BRIDGED_PARITY_FLAG,
  BRIDGED_PARITY_NAMEABLE,
  BRIDGED_PARITY_OFF,
  classifyBridgedParity,
  type BridgedParityClass,
  type BridgedParityEvidence
} from '../bridged-parity/divergence-classes'
import { C5_PAGE_CLOSURE } from '../bridged-parity/c5-page-closure'
import { C6_BROWSER_CLOSURE_FAMILIES } from '../bridged-parity/c6-browser-closure-families'
import { C2_PAGE_CLOSURE } from '../bridged-parity/c2-page-closure'
import { C1_PAGE_CLOSURE } from '../bridged-parity/c1-page-closure'
import { C3_PAGE_CLOSURE } from '../bridged-parity/c3-page-closure'
import {
  pageClosureDrift,
  pageClosureRunTotals,
  pageClosureTotals,
  readPageClosure,
  type BridgedParityVerdict,
  type PageClosureObservation
} from '../bridged-parity/page-closure'
import {
  divergingFields,
  paramsMismatchEvidence,
  recordingWithoutRpcMeta,
  refusalReleasedStream,
  refusedFrames,
  scriptsAbsentResultReply,
  withReplyMeta
} from '../bridged-parity/divergence-evidence'
import { familyGoldens, pilotGoldens } from './derived-goldens'
import { compareGolden, readGolden } from './golden-recording'
import { pilotMountAdapters } from './pilot-mount-adapters'
import type { Recording, RecordingScenario } from './recording-scenario'
import { readScenarios } from './scenario-input'
import type { ScriptedClientWrapper } from './scripted-rpc-transport'
import { runRecording } from './run-recording'
import { vitestRecordingScheduler } from './vitest-recording-scheduler'

/**
 * Replays every golden with the page bridge between operation and scripted transport, and compares
 * bodies. A matching golden is compared in full; a diverging one must be classified by
 * `classifyBridgedParity`. Class counts must equal `BRIDGED_PARITY_BASELINE`, small classes are
 * pinned by id, and the page closures pin their goldens. Writes nothing, so it is not a recording
 * driver. Runs by default; `RPC_FOUNDATION_BRIDGE=0` skips it locally.
 */

const root = resolve(import.meta.dirname, '../../../..')
const input = readScenarios(
  process.env.RPC_FOUNDATION_SCENARIOS ??
    resolve(root, 'mobile/rpc-foundation/pilot-scenarios.json')
)
const directory =
  process.env.RPC_FOUNDATION_GOLDENS ?? resolve(root, 'mobile/rpc-foundation/goldens')

/** One document's turn at the bridge is the whole recording, so both are constants. */
const SESSION_ID = 'recording-session'
const BUILD_ID = 'recording-build'
/** `ready` out, `init` back: two deliveries, and a round to see that the session landed. */
const HANDSHAKE_ROUNDS = 4

type Replay = {
  recording: Recording | null
  thrown: unknown
  pairs: BridgePortPair<RpcClient>[]
}

const counts: Record<BridgedParityClass, number> = {
  'reply-meta-required': 0,
  'result-absent-settlement': 0,
  'result-absent-observation': 0,
  'result-absent-stream-release': 0,
  'params-undefined': 0,
  'write-ordinal': 0,
  unclassified: 0
}
let identical = 0
const members = new Map<BridgedParityClass, string[]>()
const samples = new Map<BridgedParityClass, string>()
/** Every golden's own verdict, which is what the C1 closure is pinned against golden by golden. */
const observed = new Map<string, PageClosureObservation>()

/** Delivered in place because `BridgeRpcClient` refuses every member until `init` lands. */
function throughBridge(
  keep: (pair: BridgePortPair<RpcClient>) => void,
  rewriteToPage?: (json: string) => string
): ScriptedClientWrapper {
  return (client) => {
    const pair = createBridgePortPair({
      rpc: client,
      sessionId: SESSION_ID,
      buildId: BUILD_ID,
      rewriteToPage
    })
    keep(pair)
    for (let round = 0; round < HANDSHAKE_ROUNDS; round += 1) {
      if (pair.client.getShellSession() !== null) {
        return pair.client
      }
      pair.drainNow()
    }
    throw new Error('the page never received `init` from the bridge host')
  }
}

async function replay(
  id: string,
  scenarios: readonly RecordingScenario[],
  rewriteToPage?: (json: string) => string
): Promise<Replay> {
  const pairs: BridgePortPair<RpcClient>[] = []
  const checkpoints: Recording['checkpoints'] = []
  const named = scenarios.length > 1
  try {
    for (const scenario of scenarios) {
      const { adapters } = pilotMountAdapters(root, { device: scenario })
      const recording = await runRecording(
        scenario,
        adapters[scenario.operation],
        vitestRecordingScheduler(),
        throughBridge((pair) => pairs.push(pair), rewriteToPage)
      )
      for (const checkpoint of recording.checkpoints) {
        checkpoints.push(
          named ? { ...checkpoint, id: `${scenario.id}:${checkpoint.id}` } : checkpoint
        )
      }
    }
    return { recording: { scenario: id, checkpoints }, thrown: null, pairs }
  } catch (error) {
    return { recording: null, thrown: error, pairs }
  }
}

/** Everything the run knows about why it diverged, so a new class arrives readable, not as a stall. */
function explain(fields: readonly string[], run: Replay): string {
  const refused = refusedFrames(run.pairs.flatMap((pair) => pair.toPage))
  const [refusal] = refused
  const read = refusal === undefined ? null : readBridgeHostMessage(refusal)
  const kinds = run.pairs.flatMap((pair) => pair.diagnostics).map((diagnostic) => diagnostic.kind)
  return [
    `  fields    ${fields.slice(0, 4).join(', ') || '(none)'}`,
    `  threw     ${run.thrown instanceof Error ? run.thrown.message : '(nothing)'}`,
    `  refused   ${refused.length} frame(s)${
      read !== null && !read.ok ? `, first "${read.refusal}" on ${refusal?.slice(0, 200)}` : ''
    }`,
    `  page saw  ${kinds.join(', ') || '(no diagnostics)'}`
  ].join('\n')
}

/** The params a refused step moved, named beside the fields, so a wire bug arrives readable. */
function describeParamsMismatch(evidence: BridgedParityEvidence): string {
  const mismatch = evidence.paramsMismatch
  if (mismatch === null) {
    return ''
  }
  return [
    `  refused   ${mismatch.step}`,
    `  moved     ${mismatch.differingKeys.join(', ') || '(nothing)'}`,
    `  scripted  \`undefined\` at ${mismatch.undefinedValuedKeys.join(', ') || '(nothing)'}`,
    ''
  ].join('\n')
}

/** Supplies `_meta` to separate that field's cost from the payload's. */
async function verdict(
  id: string,
  family: string,
  scenarios: readonly RecordingScenario[],
  run: Replay
): Promise<void> {
  const record = (name: BridgedParityVerdict): void => {
    observed.set(id, { family, verdict: name })
  }
  const expected = readGolden(directory, id)
  const fields = run.recording === null ? [] : divergingFields(expected.recording, run.recording)
  if (run.recording !== null && fields.length === 0) {
    // Not redundant with the field walk: this one also pins the encoding.
    compareGolden(expected, { ...expected, recording: run.recording })
    identical += 1
    record('identical')
    return
  }
  const asIf = await replay(id, scenarios, withReplyMeta)
  const asIfFields =
    asIf.recording === null
      ? []
      : divergingFields(expected.recording, recordingWithoutRpcMeta(asIf.recording))
  // A scenario is handed a pair as it starts, so the last pair belongs to the one that threw.
  const failing = scenarios[asIf.pairs.length - 1]
  const evidence: BridgedParityEvidence = {
    fixedByReplyMeta: asIf.recording !== null && asIfFields.length === 0,
    threwWhileRecording: asIf.recording === null,
    divergingFields: asIfFields,
    scriptsAbsentResultReply: scenarios.some(scriptsAbsentResultReply),
    paramsMismatch: paramsMismatchEvidence(asIf.thrown, failing, asIf.pairs.at(-1)?.toShell ?? []),
    refusalReleasedStream: asIf.pairs.some((pair) => refusalReleasedStream(pair.diagnostics))
  }
  const name = classifyBridgedParity(evidence)
  counts[name] += 1
  record(name)
  if (name === 'unclassified') {
    throw new Error(
      `Unclassified bridged divergence: ${id}\n${explain(fields, run)}\n${describeParamsMismatch(evidence)}with \`_meta\` supplied:\n${explain(asIfFields, asIf)}`
    )
  }
  members.set(name, [...(members.get(name) ?? []), id])
  if (!samples.has(name)) {
    samples.set(name, `${id}\n${explain(fields, run)}`)
  }
}

describe.skipIf(process.env[BRIDGED_PARITY_FLAG] === BRIDGED_PARITY_OFF)(
  'every golden replays through the page bridge, byte-identically or in a named class',
  () => {
    for (const pilot of pilotGoldens(input.scenarios)) {
      it(`${pilot.id}: bridged parity`, async () => {
        await verdict(
          pilot.id,
          pilot.family,
          [pilot.scenario],
          await replay(pilot.id, [pilot.scenario])
        )
      })
    }
    for (const golden of familyGoldens(input.scenarios)) {
      it(
        `${golden.id}: bridged parity`,
        async () => {
          const scenarios = [...golden.scenarios()]
          await verdict(golden.id, golden.family, scenarios, await replay(golden.id, scenarios))
        },
        golden.timeoutMs
      )
    }
    it('replays every golden byte for byte or in a class a predicate excludes by name', () => {
      const table = [
        `identical ${identical}`,
        ...Object.entries(counts).map(([name, count]) => {
          const named = members.get(asClass(name)) ?? []
          return count > 0 && count <= BRIDGED_PARITY_NAMEABLE
            ? `${name} ${count}: ${named.join(', ')}`
            : `${name} ${count}`
        })
      ].join('\n')
      const corpus = identical + total(counts)
      const excluded = Object.entries(counts).filter(
        ([name]) => BRIDGED_PARITY_EXCLUSIONS[asClass(name)] !== undefined
      )
      const excludedCount = total(Object.fromEntries(excluded))
      process.stdout.write(`\nbridged parity over ${corpus} goldens\n${table}\n`)
      process.stdout.write(`\nexcluded ${excludedCount} of ${corpus}, each with the reason it is\n`)
      for (const [name, count] of excluded) {
        process.stdout.write(`  ${name} ${count}: ${BRIDGED_PARITY_EXCLUSIONS[asClass(name)]}\n`)
      }
      for (const [name, sample] of samples) {
        process.stdout.write(`\n${name} sample\n${sample}\n`)
      }
      expect(counts.unclassified).toBe(0)
      // Counts alone miss a golden entering an excluded class as another leaves.
      expect({ membership: bridgedParityMembershipDrift(members) }).toEqual({ membership: [] })
      // The whole claim in one line: nothing diverges that no predicate has named and counted.
      expect({ divergedOutsideAnExcludedClass: total(counts) - excludedCount }).toEqual({
        divergedOutsideAnExcludedClass: 0
      })
      // Exact counts, `identical` included, catch a golden that stops diverging.
      expect({ tally: bridgedParityTallyDrift({ identical, counts }) }).toEqual({ tally: [] })
    })

    // By id, because the counts above cannot see one closure golden trading for another elsewhere.
    // The closures share C1's families on purpose: a golden moving there must fail each of them.
    it.each([
      { named: 'C1 page', label: 'C1', pins: C1_PAGE_CLOSURE },
      { named: 'C5 page', label: 'C5', pins: C5_PAGE_CLOSURE },
      { named: 'C2 page', label: 'C2', pins: C2_PAGE_CLOSURE },
      // C6 registers no route yet, so hold the run to its table here.
      { named: 'C6 browser', label: 'C6', pins: C6_BROWSER_CLOSURE_FAMILIES },
      { named: 'C3 page', label: 'C3', pins: C3_PAGE_CLOSURE }
    ])(
      'gives every golden the $named closure records the verdict it is pinned to',
      ({ label, pins }) => {
        process.stdout.write(readPageClosure(label, pins, observed))
        expect({ closure: pageClosureDrift(pins, observed) }).toEqual({ closure: [] })
        // A per-id walk agrees with a table that is wrong consistently; the run's totals catch it.
        expect(pageClosureRunTotals(pins, observed)).toEqual(pageClosureTotals(pins))
      }
    )
  }
)

function total(record: Record<string, number>): number {
  return Object.values(record).reduce((sum, count) => sum + count, 0)
}

/** The keys are this union by construction; the lookup below is what needs to say so. */
function asClass(name: string): BridgedParityClass {
  if (!(name in counts)) {
    throw new Error(`Not a bridged parity class: ${name}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `name in counts` was just checked, and `counts` has exactly the union's keys.
  return name as BridgedParityClass
}

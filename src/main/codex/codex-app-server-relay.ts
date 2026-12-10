import type { AgentSessionProcessIdentity } from '../../shared/agent-session-record'
import type {
  ProviderRelayAttachResult,
  ProviderRelayExit
} from '../daemon/daemon-provider-relay-protocol'
import type { ProviderRelayChannel } from '../provider-relay/provider-relay-channel'
import { isProviderRecord } from '../provider-process/provider-json-record'
import type { CodexRelayJournalBarrier } from './codex-app-server-connection-types'
import type { CodexAppServerTransport, CodexTransportRecords } from './codex-app-server-transport'
import { CodexRelayReplay, parseCodexRelayLine } from './codex-relay-replay'

export type CodexRelayPlacement = {
  channel: ProviderRelayChannel
  relayId: string
  pid: number
  reattaching: boolean
  fromSeq: number
  knownReleasedThrough?: number
  process?: AgentSessionProcessIdentity
}

const ACK_INTERVAL_MS = 1000
const EXIT_PROOF_MS = 5000

export function createCodexRelayTransport(placement: CodexRelayPlacement): CodexAppServerTransport {
  const { channel, relayId } = placement
  let records: CodexTransportRecords
  let unbind: (() => void) | undefined
  let replay: ProviderRelayAttachResult | undefined
  let initializeLine: string | undefined
  let initializeResponse: Record<string, unknown> | undefined
  let detaching = false
  let lastWrite: Promise<void> | undefined
  let disconnected = false
  let exit: ProviderRelayExit | undefined
  let exitDelivered = false
  let finishingExit = false
  let closePending: Promise<boolean> | undefined
  let notifyExit: (() => void) | undefined
  let journal: CodexRelayJournalBarrier | undefined
  let consumed = Math.max(placement.fromSeq, placement.knownReleasedThrough ?? 0)
  let acked = consumed
  let ackTimer: ReturnType<typeof setTimeout> | undefined
  let ackInFlight: Promise<void> | undefined
  const queue = new CodexRelayReplay({
    dispatch: () => records,
    suspended: () => detaching,
    consumed: (seq) => {
      consumed = Math.max(consumed, seq)
    },
    progressed: (empty) => {
      if (exit && empty) {
        finishReplayedExit()
      }
      scheduleAck()
    },
    overflow: () => {
      records.failed(new Error('Codex relay output exceeded the reader buffer'))
      releaseChannel()
    }
  })

  const releaseChannel = (): void => {
    if (disconnected) {
      return
    }
    disconnected = true
    clearTimeout(ackTimer)
    queue.stop()
    unbind?.()
    channel.disconnect()
  }

  const ack = (): void => {
    if (!journal || disconnected || exit || ackInFlight || consumed <= acked || !journal.flush()) {
      return
    }
    const seq = consumed
    const keepFrom = queue.keepFrom
    ackInFlight = journal
      .written()
      .then(async (barrier) => {
        if (!barrier.ok || disconnected) {
          return
        }
        await channel.ack(relayId, seq, keepFrom)
        acked = seq
      })
      .catch(() => {
        // A lost ack is replayable. No RPC failure proves which lines the daemon released.
      })
      .finally(() => {
        ackInFlight = undefined
        scheduleAck()
      })
  }

  function scheduleAck(): void {
    const awaitingExit = exit && queue.released && !queue.paused && !finishingExit && !exitDelivered
    if (
      journal &&
      !disconnected &&
      !ackTimer &&
      !ackInFlight &&
      (exit ? awaitingExit : consumed > acked)
    ) {
      ackTimer = setTimeout(() => {
        ackTimer = undefined
        if (exit) {
          queue.drain()
        } else {
          ack()
          scheduleAck()
        }
      }, ACK_INTERVAL_MS)
      ackTimer.unref?.()
    }
  }

  const finishExit = (ack = ackInFlight): void => {
    if (!exit || exitDelivered) {
      return
    }
    exitDelivered = true
    if (exit.error) {
      records.failed(new Error(`Codex relay output ended: ${exit.error}`))
    }
    records.exited()
    notifyExit?.()
    // Keep the socket alive until the last durable ack reaches the daemon.
    void (ack ?? Promise.resolve()).then(releaseChannel)
  }

  const finishReplayedExit = (): void => {
    if (finishingExit || exitDelivered) {
      return
    }
    if (!journal) {
      finishExit()
      return
    }
    if (!journal.flush()) {
      return
    }
    finishingExit = true
    // Exit settlement closes the event sink. Wait for retained output before announcing it.
    void journal.written().then(
      ({ ok }) => {
        if (!ok || disconnected) {
          finishExit()
          return
        }
        const finalAck = (ackInFlight ?? Promise.resolve())
          .then(() => channel.ack(relayId, consumed))
          .catch(() => {
            // Failed acks leave output on the daemon; they do not change the proven exit.
          })
        finishExit(finalAck)
      },
      () => finishExit()
    )
  }

  const observeExit = (status: ProviderRelayExit): void => {
    if (exit) {
      return
    }
    exit = status
    if (!queue.released) {
      // The startup request cannot answer now. Keep exit delivery behind the replay.
      records.failed(new Error(status.error ?? 'Codex relay exited during startup'))
      if (closePending) {
        finishExit()
      }
    }
    queue.drain()
  }

  const detach = async (abandonOnFailure = false): Promise<boolean> => {
    if (exit || replay?.exit || disconnected || detaching || closePending) {
      return false
    }
    detaching = true
    let detachSent = false
    try {
      ack()
      await Promise.allSettled([ackInFlight, lastWrite])
      if (exit || closePending || disconnected) {
        return false
      }
      detachSent = true
      await channel.detach(relayId)
      const kept =
        abandonOnFailure ||
        (await channel.list()).relays.some(
          (relay) =>
            relay.relayId === relayId &&
            relay.pid === placement.pid &&
            !relay.attached &&
            relay.exit === null
        )
      return kept && !exit && !closePending && !disconnected
    } catch {
      return false
    } finally {
      detaching = false
      if ((detachSent || abandonOnFailure) && !exit && !closePending) {
        releaseChannel()
        records.failed(new Error('Codex relay detached'))
      } else {
        queue.drain()
      }
    }
  }

  return {
    pid: placement.pid,
    get exited() {
      return exitDelivered
    },
    processTreeUnproven: false,
    executableMissing: false,
    get writable() {
      return !disconnected && !exit && !replay?.exit && !detaching
    },
    get previousRequestId() {
      return replay?.maxClientRequestId ?? 0
    },
    get initializeResponse() {
      return initializeResponse
    },
    stderrTail: () => replay?.stderrTail ?? '',
    relay: {
      reattaching: placement.reattaching,
      get exited() {
        // The attach reply can prove root exit before stdout has delivered its last record.
        return exit !== undefined || replay?.exit != null
      },
      releaseReplay: (sink) => {
        journal = sink
        return queue.release()
      },
      detach
    },
    listen: (handlers) => {
      records = handlers
    },
    attach: async () => {
      unbind = channel.bind(relayId, {
        line: (event, seq, line) => {
          if (event === 'relayInitialize') {
            initializeLine = line
          } else {
            queue.receive(seq, line, event === 'relayPending')
          }
        },
        exit: observeExit,
        ackWanted: () => ack(),
        disconnected: () => {
          notifyExit?.()
          releaseChannel()
          records.failed(new Error('Lost contact with the Codex relay'))
        }
      })
      replay = await channel.attach(relayId, placement.fromSeq, placement.knownReleasedThrough)
      queue.attached(replay)
      if (replay.initializeResultSent && !exit && !replay.exit) {
        const cached =
          initializeLine === undefined ? undefined : parseCodexRelayLine(initializeLine)
        if (
          !isProviderRecord(cached) ||
          (!Object.hasOwn(cached, 'result') && !Object.hasOwn(cached, 'error'))
        ) {
          throw new Error('Codex relay did not deliver its cached initialize response')
        }
        initializeResponse = cached
      }
      initializeLine = undefined
      if (disconnected || (!placement.reattaching && (exit || replay.exit))) {
        throw new Error('Codex relay ended during attach')
      }
    },
    write: (line) => {
      if (detaching) {
        return Promise.reject(new Error('Codex relay is detaching'))
      }
      lastWrite = channel.write(relayId, line)
      return lastWrite
    },
    pause: () => {
      queue.paused = true
    },
    resume: () => {
      queue.paused = false
      queue.drain()
    },
    close: () => {
      if (exit && !queue.released) {
        finishExit()
      }
      if (exitDelivered || disconnected) {
        return Promise.resolve(exitDelivered)
      }
      closePending ??= (async () => {
        try {
          try {
            if (!exit && !replay?.exit) {
              await channel.close(relayId)
            }
          } catch {
            if (!exit && !replay?.exit) {
              return false
            }
          }
          if (exit && !queue.released) {
            finishExit()
          }
          if (!exitDelivered && !disconnected) {
            const { promise, resolve } = Promise.withResolvers<void>()
            const timer = setTimeout(() => notifyExit?.(), EXIT_PROOF_MS)
            timer.unref?.()
            notifyExit = () => {
              clearTimeout(timer)
              notifyExit = undefined
              resolve()
            }
            await promise
          }
          return exitDelivered
        } finally {
          closePending = undefined
        }
      })()
      return closePending
    }
  }
}

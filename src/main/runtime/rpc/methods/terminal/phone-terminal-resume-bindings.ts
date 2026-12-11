import {
  TerminalStreamOpcode,
  encodeTerminalStreamJson
} from '../../../../../shared/terminal-stream-protocol'
import {
  PhoneTerminalResumeLeases,
  type PhoneTerminalBinding
} from './phone-terminal-resume-leases'
import type {
  TerminalSubscribeBinaryState,
  TerminalSubscriptionArgs
} from './terminal-subscribe-types'

const leasesByRuntime = new WeakMap<
  TerminalSubscriptionArgs['runtime'],
  PhoneTerminalResumeLeases
>()

export function phoneTerminalResumeLeases(
  runtime: TerminalSubscriptionArgs['runtime']
): PhoneTerminalResumeLeases {
  let leases = leasesByRuntime.get(runtime)
  if (!leases) {
    leases = new PhoneTerminalResumeLeases()
    leasesByRuntime.set(runtime, leases)
  }
  return leases
}

function bindingFor(args: TerminalSubscriptionArgs): PhoneTerminalBinding | undefined {
  try {
    const binding = args.runtime.getTerminalPromptRequestBinding(args.params.terminal)
    return binding.ptyId === args.ptyId ? binding : undefined
  } catch {
    // An unavailable incarnation can still use the existing snapshot path.
    return undefined
  }
}

export function bindPhoneTerminalResume(args: TerminalSubscriptionArgs) {
  const { resumeDevice, ptyId, runtime } = args
  if (!resumeDevice) {
    return undefined
  }
  const binding = bindingFor(args)
  if (!binding) {
    return undefined
  }
  const current = phoneTerminalResumeLeases(runtime).acquire(binding, {
    sequence: () => runtime.getPtyOutputSequence(ptyId),
    grid: () => runtime.getTerminalSize(ptyId),
    onOutput: (receive) => runtime.subscribeToTerminalData(ptyId, receive),
    onResize: (changed) => runtime.subscribeToTerminalResize(ptyId, changed)
  })
  let hasSnapshot = false
  const anchor = (seq: number, grid: { cols: number; rows: number }) =>
    current.anchor(resumeDevice, seq, grid)
  return {
    anchor,
    noteFrame(opcode: TerminalStreamOpcode, seq: number | undefined) {
      if (opcode === TerminalStreamOpcode.Output && seq !== undefined) {
        current.point(seq)
      } else if (opcode === TerminalStreamOpcode.SnapshotStart) {
        if (hasSnapshot) {
          current.invalidate()
        }
        hasSnapshot = true
      } else if (
        opcode === TerminalStreamOpcode.OutputSpan ||
        opcode === TerminalStreamOpcode.Output ||
        opcode === TerminalStreamOpcode.Error ||
        opcode === TerminalStreamOpcode.Resized
      ) {
        current.invalidate()
      }
    },
    resume(state: TerminalSubscribeBinaryState): boolean {
      const grant = args.resumeGrant
      if (!grant) {
        return false
      }
      const grid = runtime.getTerminalSize(ptyId)
      const live = bindingFor(args)
      if (
        !grid ||
        !live ||
        live.generation !== binding.generation ||
        live.processIncarnation !== binding.processIncarnation
      ) {
        return false
      }
      const gap = grant.replay(live, grid)
      if (!gap) {
        return false
      }
      const token = anchor(gap.seq - gap.data.length, grid)
      if (!token) {
        return false
      }
      hasSnapshot = true
      state.displayMode = runtime.getMobileDisplayMode(ptyId)
      state.lastResizeCols = grid.cols
      state.buffering = false
      state.pendingOutput = []
      state.pendingOutputBytes = 0
      state.pendingOutputOverflowed = false
      args.emit({
        type: 'subscribed',
        streamId: state.streamId,
        lines: [],
        truncated: false,
        ...grid,
        displayMode: state.displayMode,
        resumed: true,
        resumeToken: token,
        outputSeq: gap.seq - gap.data.length
      })
      if (gap.cwd !== undefined) {
        state.sendFrame(
          TerminalStreamOpcode.Metadata,
          encodeTerminalStreamJson({ cwd: gap.cwd }),
          gap.seq
        )
      }
      if (gap.data) {
        state.outputBatcher.push(gap.data, { seq: gap.seq, rawLength: gap.data.length })
        state.outputBatcher.flush()
      }
      return true
    },
    close: current.close
  }
}

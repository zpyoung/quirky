// Stop waking a managed quirkyd that keeps dying until its latch is cleared.
import { QuirkydUnexpectedExitSchema } from '../../../shared/quirkyd-unexpected-exit'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime-client-error'
import type { QuirkydHealth } from '../../quirkyd/quirkyd-health'
import {
  isQuirkydLaunchFailure,
  quirkydLaunchFailureRanProcess
} from '../../ssh/quirkyd-launch-failure'
import { quirkydSlotDir, type QuirkydSlotOptions } from '../../ssh/quirkyd-recovery-slot'
import { joinRemotePath } from '../../ssh/ssh-remote-platform'
import { execQuirkydRemote } from '../install/quirkyd-remote-runtime-control'
import { readQuirkydActivationRecord } from '../activation/quirkyd-activation-record-store'
import { QUIRKYD_LOG_FILENAME } from '../install/quirkyd-remote-host-support'
import { withQuirkydLogTail } from '../install/quirkyd-remote-log-tail'
import { readBoundedQuirkydRemoteRecord } from '../install/quirkyd-remote-record-file'
import { parseDarwinPlatformUuid } from '../../persistence/profile-state/profile-state-access-identity'
import { QUIRKYD_LOCK_FILE_NAME } from '../../quirkyd/quirkyd-instance-lock'
import { MAX_QUIRKYD_LOCK_BYTES } from '../../quirkyd/quirkyd-instance-lock-reclaim'
import { ManagedQuirkydEventWindow } from './quirkyd-managed-event-window'
import { wakeStoppedManagedQuirkyd } from './quirkyd-managed-wake'

export const MAX_FAILED_RUNS_PER_WINDOW = 3
export const FAILED_RUN_WINDOW_MS = 10 * 60_000

/** Counts failed starts and runs that the next quirkyd proved ended uncleanly. */
export class ManagedQuirkydCrashLoopBrake {
  private readonly failures: ManagedQuirkydEventWindow
  /** Engaged hosts, with the reason once read from the host. */
  private readonly engagedHosts = new Map<string, string | null>()
  /** A failed start already counted; the next quirkyd's report of it must not count twice. */
  private readonly countedFailedStarts = new Set<string>()
  // Wakes begun before an explicit reconnect must not undo its reset.
  private readonly resets = new Map<string, number>()
  private readonly latchedOnServingRun = new Set<string>()
  private readonly lastFailedStart = new Map<string, string>()
  /** The answering machine's boot when the brake engaged; null when it could not be read. */
  private readonly latchedBoot = new Map<string, MachineBoot | null>()
  private readonly engagedAt = new Map<string, number>()

  constructor(private readonly now: () => number = () => Date.now()) {
    this.failures = new ManagedQuirkydEventWindow(FAILED_RUN_WINDOW_MS, now)
  }

  resetEpoch(environmentId: string): number {
    return this.resets.get(environmentId) ?? 0
  }

  /** Older quirkyd builds omit the report, so they are never braked. */
  noteStarted(environmentId: string, epoch: number, health: QuirkydHealth | undefined): void {
    if (epoch !== this.resetEpoch(environmentId)) {
      return
    }
    const alreadyCounted = this.countedFailedStarts.delete(environmentId)
    if (
      !alreadyCounted &&
      QuirkydUnexpectedExitSchema.safeParse(health?.previousUnexpectedExit).success
    ) {
      this.record(environmentId)
      if (this.engaged(environmentId)) {
        this.latchedOnServingRun.add(environmentId)
      }
    }
  }

  noteFailedStart(environmentId: string, epoch: number, failure: Error): void {
    if (epoch !== this.resetEpoch(environmentId)) {
      return
    }
    if (quirkydLaunchFailureRanProcess(failure)) {
      this.countedFailedStarts.add(environmentId)
    }
    const reason = failure.message
    this.lastFailedStart.set(environmentId, reason)
    this.latchedOnServingRun.delete(environmentId)
    this.record(environmentId)
  }

  /** A served run's clean exit (its lock gone) may release the brake, even one that served late.
   * Only an answer received after the brake engaged counts; an earlier one may be from a run since gone. */
  noteServing(environmentId: string, answeredAt: number = this.now()): void {
    const engagedAt = this.engagedAt.get(environmentId)
    if (engagedAt !== undefined && answeredAt >= engagedAt) {
      this.latchedOnServingRun.add(environmentId)
    }
  }

  /** True when the latch came from a run that served, whose own exit decides whether it still holds. */
  latchedOnServingRunOf(environmentId: string): boolean {
    return this.latchedOnServingRun.has(environmentId)
  }

  latchedBootOf(environmentId: string): MachineBoot | null | undefined {
    return this.latchedBoot.get(environmentId)
  }

  setLatchedBoot(environmentId: string, boot: MachineBoot | null): void {
    if (this.engaged(environmentId)) {
      this.latchedBoot.set(environmentId, boot)
    }
  }

  lastFailedStartOf(environmentId: string): string | null {
    return this.lastFailedStart.get(environmentId) ?? null
  }

  engaged(environmentId: string): boolean {
    return this.engagedHosts.has(environmentId)
  }

  detail(environmentId: string): string | null {
    return this.engagedHosts.get(environmentId) ?? null
  }

  setDetail(environmentId: string, detail: string): void {
    if (this.engaged(environmentId)) {
      this.engagedHosts.set(environmentId, detail)
    }
  }

  forget(environmentId: string): void {
    this.release(environmentId)
    this.resets.set(environmentId, this.resetEpoch(environmentId) + 1)
  }

  release(environmentId: string): void {
    this.failures.forget(environmentId)
    this.engagedHosts.delete(environmentId)
    this.countedFailedStarts.delete(environmentId)
    this.latchedOnServingRun.delete(environmentId)
    this.lastFailedStart.delete(environmentId)
    this.latchedBoot.delete(environmentId)
    this.engagedAt.delete(environmentId)
  }

  private record(environmentId: string): void {
    this.failures.record(environmentId)
    if (this.failures.recent(environmentId).length >= MAX_FAILED_RUNS_PER_WINDOW) {
      if (!this.engaged(environmentId)) {
        this.engagedAt.set(environmentId, this.now())
      }
      this.engagedHosts.set(environmentId, this.detail(environmentId))
    }
  }
}

/** Seconds come from the host's own clock, so desktop clock skew never enters the comparison. */
type MachineBoot = {
  bootId: string
  machine: string
  bootedAt: number
  readAt: number
  darwinOwner: string | null
}

const brake = new ManagedQuirkydCrashLoopBrake()

/** A braked host's refusal; it reports the server, never a failed update or action. */
export class QuirkydCrashLoopError extends RemoteRuntimeClientError {
  constructor(detail: string) {
    super('runtime_unavailable', detail)
    this.name = 'QuirkydCrashLoopError'
  }
}

export function getManagedQuirkydCrashLoopBrake(): ManagedQuirkydCrashLoopBrake {
  return brake
}

type ManagedQuirkydSlot = QuirkydSlotOptions

type BrakedWake =
  | Exclude<Awaited<ReturnType<typeof wakeStoppedManagedQuirkyd>>, { outcome: 'launch-refused' }>
  | { outcome: 'crash-loop'; detail: string }

const wakes = new Map<string, Promise<unknown>>()

/** Every automatic wake of a managed quirkyd goes through here so the brake sees each start. */
export function wakeManagedQuirkydUnlessCrashLooping(
  environmentId: string,
  hostLabel: string,
  slot: ManagedQuirkydSlot,
  onStarting?: () => void
): Promise<BrakedWake> {
  // Queued wakes must see the failure an earlier wake just recorded; the epoch is the caller's.
  const epoch = brake.resetEpoch(environmentId)
  const prior = wakes.get(environmentId)
  const wake = (async () => {
    await prior?.catch(() => {})
    return wakeUnlessEngaged(environmentId, epoch, hostLabel, slot, onStarting)
  })()
  wakes.set(environmentId, wake)
  void wake
    .catch(() => {})
    .finally(() => {
      if (wakes.get(environmentId) === wake) {
        wakes.delete(environmentId)
      }
    })
  return wake
}

async function wakeUnlessEngaged(
  environmentId: string,
  epoch: number,
  hostLabel: string,
  slot: ManagedQuirkydSlot,
  onStarting?: () => void
): Promise<BrakedWake> {
  if (
    epoch === brake.resetEpoch(environmentId) &&
    brake.engaged(environmentId) &&
    (await latchedRunEndedWithoutCrash(environmentId, slot)) &&
    epoch === brake.resetEpoch(environmentId)
  ) {
    // Unlike explicit Connect, this reset must count wakes already queued on the new boot.
    brake.release(environmentId)
  }
  try {
    // The brake refuses only a new launch, at the decision itself; live servers are reported as they are.
    const wake = await wakeStoppedManagedQuirkyd(
      slot,
      onStarting,
      () => !brake.engaged(environmentId)
    )
    if (wake.outcome === 'launch-refused') {
      return {
        outcome: 'crash-loop',
        detail: await crashLoopDetail(environmentId, hostLabel, slot)
      }
    }
    if (wake.outcome === 'started') {
      brake.noteStarted(environmentId, epoch, wake.readiness.health)
    }
    if ((wake.outcome === 'fenced' || wake.outcome === 'recovery-refused') && wake.launchFailure) {
      brake.noteFailedStart(environmentId, epoch, wake.launchFailure)
    }
    await recordLatchedBoot(environmentId, epoch, slot)
    return wake
  } catch (error) {
    // A host-policy refusal is not counted: nothing ran, and its own message says what to change.
    if (isQuirkydLaunchFailure(error)) {
      brake.noteFailedStart(environmentId, epoch, error)
      await recordLatchedBoot(environmentId, epoch, slot)
    }
    throw error
  }
}

/** Taken as the brake engages, so a later boot of the same machine proves the loop's runs ended. */
async function recordLatchedBoot(
  environmentId: string,
  epoch: number,
  slot: ManagedQuirkydSlot
): Promise<void> {
  if (
    epoch === brake.resetEpoch(environmentId) &&
    brake.engaged(environmentId) &&
    brake.latchedBootOf(environmentId) === undefined
  ) {
    const boot = await readMachineBoot(slot)
    if (epoch === brake.resetEpoch(environmentId)) {
      brake.setLatchedBoot(environmentId, boot)
    }
  }
}

async function readMachineBoot(slot: ManagedQuirkydSlot): Promise<MachineBoot | null> {
  const darwin = slot.host.os === 'darwin'
  const generation = darwin ? slot.conn.getConnectGeneration() : null
  try {
    const output = await execQuirkydRemote(
      slot,
      darwin ? DARWIN_MACHINE_BOOT_COMMAND : MACHINE_BOOT_COMMAND
    )
    const lines = output.trim().split('\n')
    const [session, hostname, machineRaw, bootedAt, readAt, uid] = lines.map((line) => line.trim())
    let bootId = session
    let machineId = machineRaw
    let darwinOwner: string | null = null
    if (darwin) {
      if (
        lines.length !== 6 ||
        generation !== slot.conn.getConnectGeneration() ||
        !session ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(session) ||
        /^[0-]+$/u.test(session) ||
        !hostname ||
        !/^[\x21-\x7e]{1,255}$/u.test(hostname) ||
        !machineRaw ||
        !/^[| \t]*"IOPlatformUUID"[ \t]*=[ \t]*"[^"]+"$/u.test(machineRaw) ||
        !uid ||
        !/^(?:0|[1-9]\d{0,9})$/u.test(uid) ||
        Number(uid) >= 0xffffffff
      ) {
        return null
      }
      bootId = session.toLowerCase()
      machineId = parseDarwinPlatformUuid(machineRaw) ?? ''
      darwinOwner = `${uid}\n${slot.userDataDir}`
    } else if (lines.length !== 5) {
      return null
    }
    const booted = bootedAt && /^\d+$/u.test(bootedAt) ? Number(bootedAt) : Number.NaN
    const read = readAt && /^\d+$/u.test(readAt) ? Number(readAt) : Number.NaN
    return bootId &&
      hostname &&
      machineId &&
      Number.isSafeInteger(booted) &&
      Number.isSafeInteger(read) &&
      booted <= read &&
      (!darwin || booted > 0)
      ? {
          bootId,
          machine: `${hostname}\n${machineId}`,
          bootedAt: booted,
          readAt: read,
          darwinOwner
        }
      : null
  } catch {
    return null
  }
}

const MACHINE_BOOT_COMMAND =
  '{ cat /proc/sys/kernel/random/boot_id && uname -n && cat /etc/machine-id && ' +
  "awk '/^btime /{print $2}' /proc/stat && date +%s; } 2>/dev/null || :"

const DARWIN_MACHINE_BOOT_COMMAND =
  '{ /usr/sbin/sysctl -n kern.bootsessionuuid && /usr/bin/uname -n && ' +
  `/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice | /usr/bin/grep '"IOPlatformUUID"' && ` +
  "LC_ALL=C /usr/sbin/sysctl -n kern.boottime | /usr/bin/sed -n 's/^{ sec = \\([0-9][0-9]*\\),.*$/\\1/p' && " +
  '/bin/date +%s && /usr/bin/id -u; } 2>/dev/null || :'

/**
 * A served run releases quirkyd.lock on a clean exit. A reboot ends every run, but only a new boot of
 * the machine that answered when the brake engaged proves one: shared homes reach other machines.
 */
async function latchedRunEndedWithoutCrash(
  environmentId: string,
  slot: ManagedQuirkydSlot
): Promise<boolean> {
  const latched = brake.latchedBootOf(environmentId)
  if (latched) {
    const current = await readMachineBoot(slot)
    // A clone shares hostname and machine id, so the new boot must also postdate the latch.
    if (
      current &&
      current.machine === latched.machine &&
      current.darwinOwner === latched.darwinOwner &&
      current.bootId !== latched.bootId &&
      current.bootedAt > latched.readAt
    ) {
      return true
    }
  }
  // A missing lock in a macOS home could be on a different machine or under a different owner.
  if (slot.host.os === 'darwin' || !brake.latchedOnServingRunOf(environmentId)) {
    return false
  }
  try {
    const lock = await readBoundedQuirkydRemoteRecord(
      slot,
      joinRemotePath(slot.host, slot.userDataDir, QUIRKYD_LOCK_FILE_NAME),
      MAX_QUIRKYD_LOCK_BYTES
    )
    return lock.state === 'absent'
  } catch {
    // Unreadable proves nothing; stay braked.
    return false
  }
}

async function crashLoopDetail(
  environmentId: string,
  hostLabel: string,
  slot: ManagedQuirkydSlot
): Promise<string> {
  const known = brake.detail(environmentId)
  if (known) {
    return known
  }
  const lastFailure = brake.lastFailedStartOf(environmentId)
  const withLastFailure = (message: string): string =>
    lastFailure ? `${message}\nLast failed start: ${lastFailure}` : message
  let detail = withLastFailure(
    crashLoopMessage(hostLabel, `the active server's ${QUIRKYD_LOG_FILENAME}`)
  )
  try {
    const active = (await readQuirkydActivationRecord(slot)).active
    if (active) {
      const slotDir = quirkydSlotDir(slot, active)
      const message = crashLoopMessage(
        hostLabel,
        joinRemotePath(slot.host, slotDir, QUIRKYD_LOG_FILENAME)
      )
      // The log is appended across launches, so its tail still holds the last run's error.
      detail = await withQuirkydLogTail(slot, slotDir, withLastFailure(message))
    }
  } catch (error) {
    console.warn(`[ssh] Could not read the managed Quirky server's log on ${hostLabel}:`, error)
  }
  console.warn(`[ssh] ${detail.split('\n')[0]}`)
  brake.setDetail(environmentId, detail)
  return detail
}

function crashLoopMessage(hostLabel: string, logPath: string): string {
  return (
    `Quirky stopped restarting its server on ${hostLabel}: it failed or exited unexpectedly ` +
    `${MAX_FAILED_RUNS_PER_WINDOW} times in ${FAILED_RUN_WINDOW_MS / 60_000} minutes. ` +
    `Check ${logPath} on the host, fix the cause, then disconnect and reconnect the host to try again.`
  )
}

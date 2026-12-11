import { emulatorDevicePreference } from '../emulator/emulator-opening-preference'
import type { BrowserWindow } from 'electron'
import type { EmulatorBridge } from '../emulator/emulator-bridge'
import { EmulatorError } from '../emulator/emulator-errors'
import {
  disabledEmulatorAvailability,
  inspectEmulatorAvailability,
  type EmulatorAvailability
} from '../emulator/emulator-availability'
import { EMULATOR_DISABLED_MESSAGE } from '../emulator/emulator-attach-messages'
import { RuntimeEmulatorAttach, type RuntimeEmulatorAttachParams } from './runtime-emulator-attach'
import { setConfiguredAndroidSdkPath } from '../emulator/android/android-sdk-host-discovery'
import type { EmulatorGesturePoint } from '../emulator/emulator-gesture-sender'
import { assertWorktreeInputNotShadowedByDeviceHub } from '../emulator/emulator-pane-input-check'
import type { EmulatorActiveSession, EmulatorSessionInfo } from '../emulator/emulator-types'
import type { SimulatorDevice } from '../emulator/simctl-simulator-devices'
import type { EmulatorDevice } from '../emulator/backends/emulator-backend'
import type { GlobalSettings } from '../../shared/global-settings-types'

// Settings slice the emulator surface needs; keeps the host contract honest (no widening cast).
type EmulatorHostSettings = Pick<
  GlobalSettings,
  | 'mobileEmulatorEnabled'
  | 'mobileEmulatorDefaultDeviceUdid'
  | 'androidSdkPath'
  | 'mobileEmulatorOpeningMode'
  | 'mobileEmulatorRecentDevices'
>

// Why: dedicated file for "one surface" separation (emulator), parallel to quirky-runtime-browser.ts. Keeps QuirkyRuntimeService focused; emulator routing easy to scan. No max-lines disable (split further if grows; per AGENTS + plan Phase 3).
export type RuntimeEmulatorCommandHost = {
  getEmulatorBridge(): EmulatorBridge | null
  resolveEmulatorWorkspaceId(selector: string): Promise<string>
  resolveEmulatorCleanupWorkspaceId(selector: string): Promise<string>
  getAuthoritativeWindow(): BrowserWindow
  getSettings(): EmulatorHostSettings
  updateEmulatorSettings?(updates: Pick<GlobalSettings, 'mobileEmulatorRecentDevices'>): void
}

type EmulatorTargetParams = { device?: string; emulator?: string; worktree?: string }

function assertEmulatorEnabled(settings: EmulatorHostSettings): void {
  if (settings.mobileEmulatorEnabled === false) {
    throw new EmulatorError('emulator_disabled', EMULATOR_DISABLED_MESSAGE)
  }
}

export class RuntimeEmulatorCommands {
  private readonly attachCommands: RuntimeEmulatorAttach
  constructor(private readonly host: RuntimeEmulatorCommandHost) {
    this.attachCommands = new RuntimeEmulatorAttach(
      host,
      () => this.requireEmulatorBridge(),
      (worktreeId, info, focus) => {
        this.notifyRendererEmulatorAutoAttach(worktreeId, info)
        if (focus) {
          this.notifyRendererEmulatorPaneFocus(worktreeId)
        }
      }
    )
  }

  private requireEmulatorBridge(): EmulatorBridge {
    const bridge = this.host.getEmulatorBridge()
    if (!bridge) {
      throw new EmulatorError('emulator_no_active', 'No emulator session is active')
    }
    // Honor the user's configured Android SDK path before the backend resolves it.
    setConfiguredAndroidSdkPath(this.host.getSettings().androidSdkPath ?? null)
    return bridge
  }

  // Why: RPC envelopes require a serializable `result` field; void/undefined omits it and breaks CLI schema validation.
  private static readonly OK = { ok: true as const }

  // High-level delegation (mirror browser* methods).
  async emulatorTap(
    params: EmulatorTargetParams & { x: number; y: number }
  ): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await bridge.tap(params.x, params.y, { device: params.device ?? params.emulator, worktreeId })
    return RuntimeEmulatorCommands.OK
  }

  async emulatorGesture(params: {
    points: EmulatorGesturePoint[]
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await bridge.gesture(params.points, { device: params.device ?? params.emulator, worktreeId })
    return RuntimeEmulatorCommands.OK
  }

  async emulatorType(params: {
    text: string
    paste?: boolean
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    const target = { device: params.device ?? params.emulator, worktreeId }
    await bridge.type(params.text, target, params.paste === true)
    return RuntimeEmulatorCommands.OK
  }

  // the pane sends physical keys only once the simulator's hardware layout matches the Mac's
  async emulatorSyncKeyboardLayout(params: {
    worktree?: string
  }): Promise<{ physicalKeys: boolean }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    return { physicalKeys: await bridge.syncKeyboardLayout({ worktreeId }) }
  }

  async emulatorButton(params: {
    name: string
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await bridge.button(params.name, { device: params.device ?? params.emulator, worktreeId })
    return RuntimeEmulatorCommands.OK
  }

  async emulatorRotate(params: {
    orientation: string
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await bridge.rotate(params.orientation, {
      device: params.device ?? params.emulator,
      worktreeId
    })
    return RuntimeEmulatorCommands.OK
  }

  // Pane touches skip main, so the pane asks whether the active simulator still accepts input.
  async emulatorCheckInput(params: { worktree?: string }): Promise<{ ok: true }> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await assertWorktreeInputNotShadowedByDeviceHub(this.requireEmulatorBridge(), worktreeId)
    return RuntimeEmulatorCommands.OK
  }

  async emulatorExec(params: {
    command: string
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<unknown> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    return bridge.exec(params.command, {
      device: params.device,
      emulator: params.emulator,
      worktreeId
    })
  }

  emulatorAttach(params: RuntimeEmulatorAttachParams) {
    return this.attachCommands.attach(params)
  }

  async emulatorList(
    params: { worktree?: string } = {}
  ): Promise<{ sessions: EmulatorActiveSession[] }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    return { sessions: await bridge.listActiveSessions(worktreeId) }
  }

  async emulatorUnregisterActive(params: { worktree?: string }): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveCleanupWorktreeId(params.worktree)
    if (worktreeId) {
      bridge.unregisterActiveEmulator(worktreeId)
    }
    return RuntimeEmulatorCommands.OK
  }

  async emulatorListSimulators(_params: { worktree?: string } = {}): Promise<SimulatorDevice[]> {
    // Why: exposed for the EmulatorPane auto-flow on "New Mobile Emulator" tab creation.
    // Returns the full simctl list (including Shutdown devices) so the pane can choose a default and
    // rely on startHelperForDevice + ensureDeviceBooted to boot if needed. Worktree param ignored
    // (simulators are host-local, not per-worktree).
    assertEmulatorEnabled(this.host.getSettings())
    const bridge = this.requireEmulatorBridge()
    return bridge.listSimulators()
  }

  async emulatorAvailability(_params: { worktree?: string } = {}): Promise<EmulatorAvailability> {
    return this.host.getSettings().mobileEmulatorEnabled === false
      ? disabledEmulatorAvailability()
      : inspectEmulatorAvailability(this.requireEmulatorBridge())
  }

  // Why: unified device inventory across backends (iOS simulators + Android
  // devices/AVDs) for the cross-platform `quirky emulator devices` command.
  async emulatorListDevices(_params: { worktree?: string } = {}): Promise<EmulatorDevice[]> {
    const settings = this.host.getSettings()
    assertEmulatorEnabled(settings)
    const recent = settings.mobileEmulatorRecentDevices ?? []
    const devices = await this.requireEmulatorBridge().listAllDevices()
    return devices.map((device) => {
      const identity = emulatorDevicePreference(device)
      const remembered = recent.find(
        (item) =>
          item.backend === identity?.backend &&
          item.kind === identity.kind &&
          item.id === identity.id
      )
      return remembered && (!device.lastUsedAt || remembered.lastUsedAt > device.lastUsedAt)
        ? { ...device, lastUsedAt: remembered.lastUsedAt }
        : device
    })
  }

  private async resolveWorktreeId(worktree?: string): Promise<string | undefined> {
    return worktree ? await this.host.resolveEmulatorWorkspaceId(worktree) : undefined
  }

  private async resolveCleanupWorktreeId(worktree?: string): Promise<string | undefined> {
    return worktree ? await this.host.resolveEmulatorCleanupWorkspaceId(worktree) : undefined
  }

  async emulatorInstall(
    params: EmulatorTargetParams & { path: string; reinstall?: boolean }
  ): Promise<{ ok: true }> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await this.requireEmulatorBridge().runCapability(
      'install',
      { device: params.device ?? params.emulator, worktreeId },
      (backend, device) => backend.installApp!(device, params.path, { reinstall: params.reinstall })
    )
    return RuntimeEmulatorCommands.OK
  }

  async emulatorLaunch(
    params: EmulatorTargetParams & { package: string; activity?: string }
  ): Promise<{ ok: true }> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await this.requireEmulatorBridge().runCapability(
      'launch',
      { device: params.device ?? params.emulator, worktreeId },
      (backend, device) => backend.launchApp!(device, params.package, params.activity)
    )
    return RuntimeEmulatorCommands.OK
  }

  async emulatorPermissions(
    params: EmulatorTargetParams & {
      op: 'grant' | 'revoke' | 'reset'
      package?: string
      permission?: string
    }
  ): Promise<{ ok: true }> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await this.requireEmulatorBridge().runCapability(
      'permissions',
      { device: params.device ?? params.emulator, worktreeId },
      (backend, device) =>
        backend.setPermission!(device, params.op, params.package ?? '', params.permission)
    )
    return RuntimeEmulatorCommands.OK
  }

  async emulatorAx(params: EmulatorTargetParams): Promise<unknown> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    return this.requireEmulatorBridge().accessibilityTree({
      device: params.device ?? params.emulator,
      worktreeId
    })
  }

  async emulatorLogcat(
    params: EmulatorTargetParams & { lines?: number; filters?: string[] }
  ): Promise<unknown> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    return this.requireEmulatorBridge().runCapability(
      'logcat',
      { device: params.device ?? params.emulator, worktreeId },
      (backend, device) => backend.logcat!(device, { lines: params.lines, filters: params.filters })
    )
  }

  async emulatorKill(params: {
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<{ ok: true; deviceUdid: string }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveCleanupWorktreeId(params.worktree)
    const killedUdid = await bridge.kill(params.device ?? params.emulator, worktreeId)
    return { ok: true, deviceUdid: killedUdid }
  }

  async emulatorShutdown(params: {
    device?: string
    emulator?: string
    worktree?: string
    managedOnly?: boolean
  }): Promise<{ ok: true; deviceUdid?: string }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveCleanupWorktreeId(params.worktree)
    if (params.managedOnly && worktreeId && !params.device && !params.emulator) {
      const shutdownUdid = await bridge.shutdownActiveManagedForWorktree(worktreeId)
      return { ok: true, deviceUdid: shutdownUdid ?? undefined }
    }
    const shutdownUdid = await bridge.shutdown(params.device ?? params.emulator, worktreeId)
    return { ok: true, deviceUdid: shutdownUdid }
  }

  // Window may not exist during shutdown, so sends are best-effort.
  private sendToRenderer(channel: string, payload: unknown): void {
    try {
      this.host.getAuthoritativeWindow().webContents.send(channel, payload)
    } catch {
      // Window may not exist during shutdown
    }
  }

  // Why: mirror browser:pane-focus — scoped per worktree, no cross-worktree yank unless user is already there.
  private notifyRendererEmulatorPaneFocus(worktreeId: string): void {
    this.sendToRenderer('emulator:pane-focus', { worktreeId })
  }

  private notifyRendererEmulatorAutoAttach(worktreeId: string, info: EmulatorSessionInfo): void {
    this.sendToRenderer('ui:emulatorAutoAttach', { worktreeId, info })
  }

  // Raw for extensibility.
  async emulatorExecRaw(params: {
    command: string
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<unknown> {
    return this.emulatorExec(params)
  }
}

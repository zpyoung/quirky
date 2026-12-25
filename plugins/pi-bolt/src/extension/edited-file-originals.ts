/** Pi holds an edit no longer than three seconds, and a later copy would be of the edited file. */
const BEFORE_EDIT_MS = 2_500
const WRITES_A_FILE = new Set(['edit', 'write'])
const ONLY_READS = new Set(['read', 'grep', 'find', 'ls'])
/** Files whose text decides what the compiler says. */
const COMPILER_INPUT = /\.(?:[cm]?[jt]sx?|json)$/i

/** The parts of a module's bridge this needs. */
type EditBridge = {
  request(
    name: 'before-edit',
    params: { path: string },
    options: { timeoutMs: number }
  ): Promise<unknown>
  offeredTools(): string[]
}

/** The file as Quirky takes it: Pi drops a leading @ and reads the rest from the chat's folder. */
export function fullPath(path: string, workspace: string): string {
  const named = path.replace(/^@/, '')
  return /^(?:\/|~\/)/.test(named) ? named : `${workspace}/${named}`
}

/** Has Quirky keep what each file holds before the agent first edits it, and knows when that isn't
 *  the whole story. `state` outlives a reload, as the originals that Quirky keeps do. */
export class EditedFileOriginals {
  constructor(
    private readonly bridge: EditBridge,
    /** `missed` once a file may have changed after the first original without one of its own. */
    private readonly state: { any: boolean; missed: boolean }
  ) {}

  get any(): boolean {
    return this.state.any
  }

  get missed(): boolean {
    return this.state.missed
  }

  /** Whether the call edits a file that the compiler reads. */
  isEdit(tool: string, path: string | undefined): path is string {
    return WRITES_A_FILE.has(tool) && path !== undefined && COMPILER_INPUT.test(path)
  }

  async keep(path: string): Promise<void> {
    this.state.any = true
    try {
      await this.bridge.request('before-edit', { path }, { timeoutMs: BEFORE_EDIT_MS })
    } catch {
      this.state.missed = true
    }
  }

  /** A shell command, or a tool nobody here knows, can change any file. */
  noteOtherChange(tool: string): void {
    const isKnown =
      WRITES_A_FILE.has(tool) ||
      ONLY_READS.has(tool) ||
      tool.startsWith('quirky_') ||
      this.bridge.offeredTools().includes(tool)
    this.state.missed ||= this.state.any && !isKnown
  }

  /** Edits made while the module is off go by unseen. */
  lostSight(): void {
    this.state.missed = true
  }
}

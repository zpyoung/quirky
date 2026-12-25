import { EDIT_VERSIONS_CONTRACT } from '../../../shared/harness-bridge/edit-versions-contract'
import { quotedFileName } from '../../native-chat/turn-review/revert/file-change-notes'
import type { HarnessChat } from './chat-capabilities'
import { EditVersionCapture } from './edit-version-capture'
import type { EditVersionReason, EditVersions } from './edit-versions'
import type { EditedFileReads } from './edited-file-read'
import {
  defineHostModule,
  hostRequest,
  type HostHarnessModule,
  type HostModuleCall
} from './host-module'

const { requests } = EDIT_VERSIONS_CONTRACT
const FILES_NAMED = 3

const WHY: Record<EditVersionReason, string> = {
  'outside-workspace': 'outside the workspace',
  'too-large': 'too large',
  'not-text': 'not a text file',
  withheld: 'may hold secrets',
  unreadable: 'couldn’t be read',
  'no-version': 'a version is missing',
  unexplained: 'changed in another way than the edit asked for',
  'other-writer': 'something else changed it meanwhile',
  unwatched: 'couldn’t be watched for other changes',
  'unclear-request': 'the edit couldn’t be read',
  'not-stored': 'couldn’t be stored'
}

/** Which files of the newest turn have no version, in one row that never shows what they hold. */
class NotCaptured {
  private turnId: string | null = null
  private readonly files = new Map<string, EditVersionReason>()
  private say: HostModuleCall['note'] | null = null

  /** A new turn starts with nothing missing. */
  heard(turnId: string | null, say: HostModuleCall['note']): void {
    this.say = say
    if (turnId !== null && turnId !== this.turnId) {
      this.turnId = turnId
      if (this.files.size > 0) {
        this.files.clear()
        say(null)
      }
    }
  }

  readonly add = (turnId: string, path: string, reason: EditVersionReason): void => {
    if (this.turnId !== null && turnId !== this.turnId) {
      return
    }
    this.files.set(path, reason)
    const named = [...this.files]
      .slice(0, FILES_NAMED)
      .map(([file, why]) => `${quotedFileName(file).slice(1, -1)} (${WHY[why]})`)
    const more = this.files.size - named.length
    this.say?.(`Not captured: ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`)
  }
}

/** Saves what each file held around the edits of one chat. The host reads the files itself. */
export function editVersionsModule(
  versions: EditVersions,
  { session, workspace, folder }: Pick<HarnessChat, 'session' | 'workspace'> & { folder: string },
  reads: EditedFileReads
): HostHarnessModule {
  const notCaptured = new NotCaptured()
  const newCapture = () =>
    new EditVersionCapture({ session, workspace, folder }, versions, reads, notCaptured.add)
  let capture = newCapture()
  const module = defineHostModule(EDIT_VERSIONS_CONTRACT, {
    requests: {
      before: hostRequest(requests.before, async (edit, { turnId, signal, note }) => {
        notCaptured.heard(turnId, note)
        return { saved: await capture.before(edit, turnId, signal) }
      }),
      after: hostRequest(requests.after, async ({ callId, held }) => ({
        saved: await capture.after(callId, held)
      }))
    },
    events: {}
  })
  return {
    ...module,
    toolReported: (report, { turnId, note }) => {
      notCaptured.heard(turnId, note)
      capture.reported(report, turnId)
    },
    stopped: () => {
      capture.stop()
      // A person can turn the module on again while the chat runs.
      capture = newCapture()
    }
  }
}

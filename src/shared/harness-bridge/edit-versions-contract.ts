// What the extension says around each edit it holds for Quirky. It names the call and the file, and
// Quirky reads that file itself: neither contents nor a verdict ever come from the extension.

import { z } from 'zod'
import type { HarnessModuleContract } from './harness-module-contracts'

const callId = z.string().min(1).max(1024)

export const EDIT_VERSIONS_CONTRACT = {
  id: 'edit-versions',
  name: 'Edit versions',
  access: 'read',
  needs: ['edit-undo'],
  requests: {
    /** Pi is about to run the call, and waits for the answer. */
    before: {
      params: z.object({
        callId,
        tool: z.enum(['edit', 'write']),
        /** As the agent wrote it. */
        path: z.string().min(1).max(4096)
      }),
      result: z.object({ saved: z.boolean() })
    },
    /** The call ran, and Pi waits before it starts another. */
    after: {
      params: z.object({
        callId,
        /** Whether Pi was still waiting when `before` was answered. */
        held: z.boolean()
      }),
      result: z.object({ saved: z.boolean() })
    }
  },
  events: {},
  commands: {}
} as const satisfies HarnessModuleContract

export type EditTool = z.infer<typeof EDIT_VERSIONS_CONTRACT.requests.before.params>['tool']

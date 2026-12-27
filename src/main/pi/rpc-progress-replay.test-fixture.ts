import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import type { ProgressPattern } from '../../packages/plugin-sdk/progress-matcher'

function frame(partial: Record<string, unknown>): JsonlRpcRecord {
  return partial as JsonlRpcRecord
}

export type ProgressReplayStep = { at: number; frame: JsonlRpcRecord } | { objective: true }

function bash(
  id: string,
  command: string,
  output: string,
  failed: boolean,
  at: number,
  cwd?: string
): ProgressReplayStep[] {
  return [
    {
      at,
      frame: frame({
        type: 'tool_execution_start',
        toolCallId: id,
        toolName: 'bash',
        args: cwd === undefined ? { command } : { command, cwd }
      })
    },
    {
      at: at + 1,
      frame: frame({
        type: 'tool_execution_end',
        toolCallId: id,
        toolName: 'bash',
        isError: failed,
        result: { content: [{ type: 'text', text: output }] }
      })
    }
  ]
}

function edit(id: string, path: string, newText: string, at: number): ProgressReplayStep[] {
  return [
    {
      at,
      frame: frame({
        type: 'tool_execution_start',
        toolCallId: id,
        toolName: 'edit',
        args: { path, edits: [{ oldText: 'x', newText }] }
      })
    },
    {
      at: at + 1,
      frame: frame({
        type: 'tool_execution_end',
        toolCallId: id,
        toolName: 'edit',
        isError: false,
        result: {
          content: [{ type: 'text', text: `Successfully replaced 1 block(s) in ${path}.` }]
        }
      })
    }
  ]
}

function read(id: string, path: string, text: string, at: number): ProgressReplayStep[] {
  return [
    {
      at,
      frame: frame({
        type: 'tool_execution_start',
        toolCallId: id,
        toolName: 'read',
        args: { path }
      })
    },
    {
      at: at + 1,
      frame: frame({
        type: 'tool_execution_end',
        toolCallId: id,
        toolName: 'read',
        isError: false,
        result: { content: [{ type: 'text', text }] }
      })
    }
  ]
}

function grep(id: string, at: number): ProgressReplayStep[] {
  return [
    {
      at,
      frame: frame({
        type: 'tool_execution_start',
        toolCallId: id,
        toolName: 'grep',
        args: { pattern: 'retry', path: 'src' }
      })
    },
    {
      at: at + 1,
      frame: frame({
        type: 'tool_execution_end',
        toolCallId: id,
        toolName: 'grep',
        isError: false,
        result: { content: [{ type: 'text', text: 'src/a.ts:1: retry' }] }
      })
    }
  ]
}

function bashStart(id: string, command: string, at: number): ProgressReplayStep {
  return {
    at,
    frame: frame({
      type: 'tool_execution_start',
      toolCallId: id,
      toolName: 'bash',
      args: { command }
    })
  }
}

function toolEnd(
  id: string,
  toolName: string,
  failed: boolean,
  text: string,
  at: number
): ProgressReplayStep {
  return {
    at,
    frame: frame({
      type: 'tool_execution_end',
      toolCallId: id,
      toolName,
      isError: failed,
      result: { content: [{ type: 'text', text }] }
    })
  }
}

function agentStart(
  id: string,
  description: string,
  subagentType: string,
  prompt: string,
  at: number
): ProgressReplayStep {
  return {
    at,
    frame: frame({
      type: 'tool_execution_start',
      toolCallId: id,
      toolName: 'Agent',
      args: { description, subagent_type: subagentType, prompt }
    })
  }
}

function agentEnd(id: string, at: number): ProgressReplayStep {
  return toolEnd(id, 'Agent', false, 'done', at)
}

const FAILING = '2 failing tests'
const TASK = 'implement the retry fix'

export type ProgressReplayScenario = {
  name: string
  label: 'stalled' | 'clean'
  expect: ProgressPattern[]
  steps: () => ProgressReplayStep[]
}

export const SCENARIOS: ProgressReplayScenario[] = [
  {
    name: 'stalled-identical-failures',
    label: 'stalled',
    expect: ['identical-failure-retry'],
    steps: () => [
      ...bash('c1', 'pnpm test', FAILING, true, 1),
      ...bash('c2', 'pnpm test', FAILING, true, 10),
      ...bash('c3', 'pnpm test', FAILING, true, 20)
    ]
  },
  {
    name: 'stalled-identical-then-relevant-success',
    label: 'stalled',
    expect: ['identical-failure-retry'],
    steps: () => [
      ...bash('c1', 'pnpm test', FAILING, true, 1),
      ...bash('c2', 'pnpm test', FAILING, true, 10),
      ...bash('c3', 'pnpm test', FAILING, true, 20),
      ...bash('c4', 'pnpm test', 'ok', false, 30)
    ]
  },
  {
    name: 'clean-improving-failing-counts',
    label: 'clean',
    expect: [],
    steps: () => [
      ...bash('c1', 'pnpm test', '12 failing tests', true, 1),
      ...bash('c2', 'pnpm test', '6 failing tests', true, 10),
      ...bash('c3', 'pnpm test', '2 failing tests', true, 20),
      ...bash('c4', 'pnpm test', '1 failing test', true, 30)
    ]
  },
  {
    name: 'clean-changed-arguments',
    label: 'clean',
    expect: [],
    steps: () => [
      ...bash('c1', 'pnpm test src/a.ts', FAILING, true, 1),
      ...bash('c2', 'pnpm test src/b.ts', FAILING, true, 10),
      ...bash('c3', 'pnpm test src/c.ts', FAILING, true, 20)
    ]
  },
  {
    name: 'clean-changed-working-directory',
    label: 'clean',
    expect: [],
    steps: () => [
      ...bash('c1', 'pnpm test', FAILING, true, 1, '/host/folder/a'),
      ...bash('c2', 'pnpm test', FAILING, true, 10, '/host/folder/b'),
      ...bash('c3', 'pnpm test', FAILING, true, 20, '/host/folder/a')
    ]
  },
  {
    name: 'stalled-interleaved-calls',
    label: 'stalled',
    expect: ['identical-failure-retry'],
    steps: () => [
      bashStart('x1', 'pnpm test src/x.ts', 1),
      bashStart('y1', 'pnpm test src/y.ts', 2),
      toolEnd('x1', 'bash', true, FAILING, 3),
      toolEnd('y1', 'bash', true, FAILING, 4),
      bashStart('x2', 'pnpm test src/x.ts', 10),
      bashStart('y2', 'pnpm test src/y.ts', 11),
      toolEnd('y2', 'bash', true, FAILING, 12),
      toolEnd('x2', 'bash', true, FAILING, 13),
      bashStart('x3', 'pnpm test src/x.ts', 20),
      bashStart('y3', 'pnpm test src/y.ts', 21),
      toolEnd('x3', 'bash', true, FAILING, 22),
      toolEnd('y3', 'bash', true, FAILING, 23)
    ]
  },
  {
    name: 'clean-source-change-breaks-run',
    label: 'clean',
    expect: [],
    steps: () => [
      ...bash('c1', 'pnpm test', FAILING, true, 1),
      ...bash('c2', 'pnpm test', FAILING, true, 10),
      ...edit('e1', 'src/a.ts', 'fixed', 20),
      ...bash('c3', 'pnpm test', FAILING, true, 30)
    ]
  },
  {
    name: 'clean-objective-change-breaks-run',
    label: 'clean',
    expect: [],
    steps: () => [
      ...bash('c1', 'pnpm test', FAILING, true, 1),
      ...bash('c2', 'pnpm test', FAILING, true, 10),
      { objective: true },
      ...bash('c3', 'pnpm test', FAILING, true, 20)
    ]
  },
  {
    name: 'clean-independent-review',
    label: 'clean',
    expect: [],
    steps: () => [
      agentStart('d1', TASK, 'implementer', 'task one', 1),
      agentStart('d2', TASK, 'reviewer', 'task two', 10),
      agentEnd('d2', 11),
      agentEnd('d1', 12)
    ]
  },
  {
    name: 'stalled-overlapping-child-delegation',
    label: 'stalled',
    expect: ['overlapping-delegation'],
    steps: () => [
      agentStart('d1', TASK, 'implementer', 'task one', 1),
      agentStart('d2', TASK, 'implementer', 'task two', 10),
      agentEnd('d1', 11),
      agentEnd('d2', 12)
    ]
  },
  {
    name: 'stalled-alternation-different-files',
    label: 'stalled',
    expect: ['alternation'],
    steps: () => [
      ...edit('e1', 'src/a.ts', 'one', 1),
      ...edit('e2', 'src/b.ts', 'two', 10),
      ...edit('e3', 'src/c.ts', 'one', 20)
    ]
  },
  {
    name: 'stalled-unchanged-reads',
    label: 'stalled',
    expect: ['unchanged-read'],
    steps: () => [
      ...read('r1', 'src/a.ts', 'line one', 1),
      ...read('r2', 'src/a.ts', 'line one', 10),
      ...read('r3', 'src/a.ts', 'line one', 20)
    ]
  },
  {
    name: 'clean-reread-after-change',
    label: 'clean',
    expect: [],
    steps: () => [
      ...read('r1', 'src/a.ts', 'line one', 1),
      ...read('r2', 'src/a.ts', 'line one', 10),
      ...edit('e1', 'src/a.ts', 'changed', 20),
      ...read('r3', 'src/a.ts', 'line two', 30)
    ]
  },
  {
    name: 'clean-healthy-varied-work',
    label: 'clean',
    expect: [],
    steps: () => [
      ...read('r1', 'src/a.ts', 'alpha', 1),
      ...grep('g1', 10),
      ...edit('e1', 'src/a.ts', 'beta', 20),
      ...bash('c1', 'pnpm test', 'ok', false, 30),
      ...read('r2', 'src/b.ts', 'gamma', 40)
    ]
  }
]

export const FORBIDDEN = [
  'pnpm test',
  'src/',
  'failing tests',
  'line one',
  'line two',
  'alpha',
  'beta',
  'gamma',
  TASK,
  'Successfully replaced'
]

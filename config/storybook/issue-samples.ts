import type { IssueActor, IssueRecord } from '../../plugins/issues/src/issue-types'
import type { StoryEnvironment } from './environment'

export const agent: IssueActor = { kind: 'agent', tool: 'Codex', model: null, session: {} }

export const previewIssueTitle = 'Keep the selected issue visible after refresh'

export const previewDecision = {
  title: 'Keep tracker selection during refresh',
  context: 'Refreshing an open issue used to send reviewers back to the list.',
  decision: 'Preserve the selected issue and restore list focus when the detail closes.',
  consequences: 'Keyboard navigation and narrow layouts need coverage.',
  relatedIssueIds: ['QRK-1']
}

export type Sample = {
  issue: Pick<IssueRecord, 'title' | 'kind' | 'priority' | 'status'> &
    Partial<Pick<IssueRecord, 'description' | 'location' | 'filedBy' | 'cancelReason'>>
  labels: string[]
  age: number
}

const samples: Sample[] = [
  {
    issue: {
      title: previewIssueTitle,
      kind: 'bug',
      priority: 'high',
      status: 'in_progress',
      description:
        'Refreshing the tracker while a report is open should preserve the selection and list scroll position. Check both the split view and the narrow layout.',
      location: { path: 'plugins/issues/src/ui/tracker.js' }
    },
    labels: ['Desktop', 'Tracker'],
    age: 6
  },
  {
    issue: {
      title: 'Make keyboard focus clearer in the filter bar',
      description:
        'When moving from Search to the first filter with Tab, keep the focused control easy to find in both themes.',
      kind: 'task',
      priority: 'medium',
      status: 'todo'
    },
    labels: ['Accessibility', 'Tracker'],
    age: 5
  },
  {
    issue: {
      title: 'Cover reconnecting with an unsent issue draft',
      description:
        'Type a comment on a paired host, disconnect, then reconnect. The draft should still be there and submit only once.',
      kind: 'test_gap',
      priority: 'urgent',
      status: 'triage',
      filedBy: agent
    },
    labels: ['Drafts'],
    age: 4
  },
  {
    issue: {
      title: 'Show a keyboard shortcut for switching board lanes',
      description: 'Show the binding next to the lane name when the board has keyboard focus.',
      kind: 'idea',
      priority: 'low',
      status: 'backlog'
    },
    labels: ['Accessibility'],
    age: 3
  },
  {
    issue: {
      title: 'Explain why an issue cannot be moved',
      kind: 'task',
      priority: 'none',
      status: 'done'
    },
    labels: ['Tracker'],
    age: 2
  },
  {
    issue: {
      title: 'Add a second refresh button to the issue list',
      kind: 'idea',
      priority: 'none',
      status: 'canceled',
      cancelReason: 'wont_do'
    },
    labels: ['Desktop'],
    age: 1
  },
  {
    issue: {
      title: 'Restore the last filter when switching projects',
      description:
        'Each project should remember its own search and status filters for the current session.',
      kind: 'task',
      status: 'in_progress',
      priority: 'medium'
    },
    labels: ['Desktop'],
    age: 3
  },
  {
    issue: {
      title: 'Group related reports from the same session',
      description: 'Link reports filed by one agent session so reviewers can read them together.',
      kind: 'idea',
      status: 'backlog',
      priority: 'low'
    },
    labels: ['Agents'],
    age: 2
  },
  {
    issue: {
      title: 'Long project names hide the close button',
      description:
        'The header should keep the close action visible when the project name wraps on small screens.',
      kind: 'bug',
      status: 'triage',
      priority: 'high',
      filedBy: agent
    },
    labels: ['Mobile'],
    age: 1
  },
  {
    issue: {
      title: 'Add a shortcut to copy the issue ID',
      description: 'Copy the ID of the selected issue without opening the details pane first.',
      kind: 'task',
      status: 'todo',
      priority: 'medium'
    },
    labels: ['Desktop'],
    age: 2
  },
  {
    issue: {
      title: 'Keep labels in sync across paired devices',
      description:
        'Edits to an issue on the desktop should appear on the paired device without a manual reload.',
      kind: 'bug',
      status: 'todo',
      priority: 'high'
    },
    labels: ['Sync', 'Mobile'],
    age: 1
  },
  {
    issue: {
      title: 'Flag stale work after an agent disconnects',
      description:
        'When a session stops reporting progress, show when it last checked in instead of assuming that the work failed.',
      kind: 'idea',
      status: 'backlog',
      priority: 'medium'
    },
    labels: ['Agents', 'Sync'],
    age: 1
  }
]

const overloadAreas = [
  'Workspace setup',
  'Project switching',
  'Activity feed',
  'Paired devices',
  'Command palette',
  'Search results',
  'Saved views',
  'Keyboard navigation',
  'Notifications',
  'Settings'
]

function withContent(sample: Sample, content: StoryEnvironment['content']): Sample {
  const { issue } = sample
  switch (content) {
    case 'normal':
      return sample
    case 'longNames':
      return {
        ...sample,
        issue: {
          ...issue,
          title: `Workspace synchronization across projects, paired devices, and restored sessions: ${issue.title}`
        }
      }
    case 'longPaths': {
      const sourcePath = issue.location?.path ?? 'plugins/issues/src/ui/tracker.js'
      const path = `packages/workspaces/desktop/renderer/workspace-session-restoration/issue-tracker/integration/${sourcePath}`
      return {
        ...sample,
        issue: {
          ...issue,
          title: `${issue.title} in ${path}`,
          location: { ...issue.location, path }
        }
      }
    }
    case 'unicode':
      return {
        ...sample,
        issue: {
          ...issue,
          title: `東京・São Paulo・القاهرة — ${issue.title}`,
          description: `再現手順 · خطوات إعادة الإنتاج\n\n${issue.description ?? issue.title}`
        }
      }
  }
}

export function issueSamples({ data, content }: StoryEnvironment): Sample[] {
  if (data === 'empty') {
    return []
  }
  const base = samples.map((sample) => withContent(sample, content))
  if (data !== 'overloaded') {
    return base
  }
  return [
    ...base,
    ...overloadAreas.flatMap((area, index) =>
      samples.map((sample) =>
        withContent(
          {
            ...sample,
            age: sample.age + index * 2,
            issue: {
              ...sample.issue,
              title: `${area}: ${sample.issue.title}`,
              description: `${area}: ${sample.issue.description ?? sample.issue.title}`
            }
          },
          content
        )
      )
    )
  ]
}

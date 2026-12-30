import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const RELEASE_WORKFLOW = '.github/workflows/release-cut.yml'
const READ_CONTENTS = { contents: 'read' }
const READ_ACTIONS = { actions: 'read' }
const READ_BOTH = { ...READ_CONTENTS, ...READ_ACTIONS }
const CANDIDATE_PERMISSION_MATRIX = {
  'candidate-regression': {
    workflow: 'unit-plan.yml',
    jobs: {
      plan: READ_BOTH,
      full: READ_CONTENTS,
      'full -> .github/workflows/unit-tests.yml#test': READ_CONTENTS,
      'full -> .github/workflows/unit-tests.yml#relay_integration': READ_CONTENTS,
      darwin: READ_CONTENTS,
      'darwin -> .github/workflows/unit-darwin.yml#macos-only': READ_CONTENTS,
      'cross-version-wire': READ_CONTENTS,
      'cross-version-wire -> .github/workflows/unit-wire-compat.yml#wire': READ_CONTENTS,
      candidate: READ_CONTENTS,
      'static-sweep': READ_CONTENTS,
      selected: READ_CONTENTS,
      'selected -> .github/workflows/unit-tests.yml#test': READ_CONTENTS,
      'selected -> .github/workflows/unit-tests.yml#relay_integration': READ_CONTENTS,
      comparison: READ_CONTENTS,
      'comparison -> .github/workflows/unit-selection-evidence.yml#selection_evidence':
        READ_CONTENTS,
      refresh: READ_BOTH
    }
  },
  'candidate-updater': {
    workflow: 'macos-updater-tests.yml',
    jobs: {
      mac_admission: READ_ACTIONS,
      'mac_admission -> .github/workflows/pr-macos-admission.yml#admit': READ_ACTIONS,
      updater: READ_BOTH
    }
  },
  'candidate-chat': {
    workflow: 'chat-workflow-proof.yml',
    jobs: {
      'stock-javascript': READ_BOTH,
      'stock-javascript -> .github/workflows/release-javascript.yml#bundle': READ_CONTENTS,
      'companion-javascript': READ_BOTH,
      'companion-javascript -> .github/workflows/release-javascript.yml#bundle': READ_CONTENTS,
      packaged: READ_BOTH,
      removal: READ_BOTH
    }
  }
}
const EXPECTED_MATRIX = {
  '.github/workflows/e2e.yml#build': { actions: 'read', contents: 'read' },
  '.github/workflows/e2e.yml#changed-e2e': { actions: 'read', contents: 'read' },
  '.github/workflows/e2e.yml#e2e': { actions: 'read', contents: 'read' },
  '.github/workflows/e2e.yml#plan': { actions: 'read', contents: 'read' },
  '.github/workflows/e2e.yml#quirkyd-glibc-slot': { actions: 'read', contents: 'read' },
  '.github/workflows/e2e.yml#quirkyd-serve-mode-switch': { actions: 'read', contents: 'read' },
  '.github/workflows/e2e.yml#quirkyd-ssh-docker': { actions: 'read', contents: 'read' },
  '.github/workflows/e2e.yml#ssh-browser-network-route': { actions: 'read', contents: 'read' },
  '.github/workflows/e2e.yml#storybook-browser': { actions: 'read', contents: 'read' },
  '.github/workflows/release-mac-build.yml#build-mac': { actions: 'read', contents: 'write' },
  '.github/workflows/release-mac-build.yml#qualification-template': {
    actions: 'read',
    contents: 'read'
  },
  '.github/workflows/release-mac-build.yml#standalone-quirkyd': {
    actions: 'read',
    contents: 'write'
  },
  ...Object.fromEntries(
    [
      'changes',
      'desktop_template',
      'linux_glibc217_compat',
      'linux_glibc_floor',
      'linux_musl',
      'mobile_web_bundle',
      'persistence'
    ].map((job) => [
      `.github/workflows/release-mac-build.yml#qualification-template -> .github/workflows/qualified-quirkyd-template.yml#qualify -> .github/workflows/node-server-tests.yml#${job}`,
      { contents: 'read' }
    ])
  ),
  ...Object.fromEntries(
    [
      '.github/workflows/release-mac-build.yml#qualification-template',
      `${RELEASE_WORKFLOW}#quirkyd-template`
    ].flatMap((caller) =>
      ['cache', 'qualify', 'save'].map((job) => [
        `${caller} -> .github/workflows/qualified-quirkyd-template.yml#${job}`,
        job === 'qualify' ? { actions: 'read', contents: 'read' } : { contents: 'read' }
      ])
    )
  ),
  [`${RELEASE_WORKFLOW}#build-mac`]: { actions: 'write', contents: 'read' },
  [`${RELEASE_WORKFLOW}#create-release`]: { contents: 'write' },
  [`${RELEASE_WORKFLOW}#cut`]: { contents: 'write' },
  [`${RELEASE_WORKFLOW}#preview`]: { contents: 'read' },
  [`${RELEASE_WORKFLOW}#quirkyd-template`]: { actions: 'read', contents: 'read' },
  [`${RELEASE_WORKFLOW}#quirkyd-template -> .github/workflows/qualified-quirkyd-template.yml#qualify -> .github/workflows/node-server-tests.yml#changes`]:
    {
      contents: 'read'
    },
  [`${RELEASE_WORKFLOW}#quirkyd-template -> .github/workflows/qualified-quirkyd-template.yml#qualify -> .github/workflows/node-server-tests.yml#desktop_template`]:
    {
      contents: 'read'
    },
  [`${RELEASE_WORKFLOW}#quirkyd-template -> .github/workflows/qualified-quirkyd-template.yml#qualify -> .github/workflows/node-server-tests.yml#linux_glibc217_compat`]:
    {
      contents: 'read'
    },
  [`${RELEASE_WORKFLOW}#quirkyd-template -> .github/workflows/qualified-quirkyd-template.yml#qualify -> .github/workflows/node-server-tests.yml#linux_glibc_floor`]:
    {
      contents: 'read'
    },
  [`${RELEASE_WORKFLOW}#quirkyd-template -> .github/workflows/qualified-quirkyd-template.yml#qualify -> .github/workflows/node-server-tests.yml#linux_musl`]:
    {
      contents: 'read'
    },
  [`${RELEASE_WORKFLOW}#quirkyd-template -> .github/workflows/qualified-quirkyd-template.yml#qualify -> .github/workflows/node-server-tests.yml#mobile_web_bundle`]:
    {
      contents: 'read'
    },
  [`${RELEASE_WORKFLOW}#quirkyd-template -> .github/workflows/qualified-quirkyd-template.yml#qualify -> .github/workflows/node-server-tests.yml#persistence`]:
    {
      contents: 'read'
    },
  [`${RELEASE_WORKFLOW}#post-release-e2e`]: { actions: 'write' },
  [`${RELEASE_WORKFLOW}#publish-release`]: { actions: 'read', contents: 'write' },
  ...Object.fromEntries(
    Object.entries(CANDIDATE_PERMISSION_MATRIX).flatMap(([job, { workflow, jobs }]) => {
      const caller = `${RELEASE_WORKFLOW}#${job}`
      return [
        [caller, READ_BOTH],
        ...Object.entries(jobs).flatMap(([name, permissions]) => {
          const child = `.github/workflows/${workflow}#${name}`
          return [
            [`${caller} -> ${child}`, permissions],
            [child, permissions]
          ]
        })
      ]
    })
  ),
  [`${RELEASE_WORKFLOW}#release-javascript`]: { contents: 'read' },
  [`${RELEASE_WORKFLOW}#release-javascript -> .github/workflows/release-javascript.yml#bundle`]: {
    contents: 'read'
  },
  ...Object.fromEntries(
    ['terminal-rendering-golden', 'terminal-rendering-release-evidence'].flatMap((job) => {
      const caller = `${RELEASE_WORKFLOW}#${job}`
      return [
        [caller, { contents: 'read' }],
        [
          `${caller} -> .github/workflows/terminal-rendering-e2e.yml#platform-e2e`,
          { contents: 'read' }
        ]
      ]
    })
  )
}
const RELEASE_TAG_EXECUTION_JOBS = [
  'create-release',
  'quirkyd-template',
  'release-javascript',
  'terminal-rendering-golden',
  'terminal-rendering-release-evidence'
]

function readWorkflow(relativePath) {
  const ref = process.env.RELEASE_CUT_WORKFLOW_REF
  const source = ref
    ? execFileSync('git', ['show', `${ref}:${relativePath}`], { encoding: 'utf8' })
    : readFileSync(relativePath, 'utf8')
  return parse(source)
}

function normalizePermissions(permissions) {
  if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) {
    throw new Error(`Expected an explicit permission map, received ${String(permissions)}`)
  }
  return Object.fromEntries(
    Object.entries(permissions).sort(([left], [right]) => left.localeCompare(right))
  )
}

function intersectPermissions(granted, requested) {
  const rank = { none: 0, read: 1, write: 2 }
  const scopes = new Set([...Object.keys(granted), ...Object.keys(requested)])
  return Object.fromEntries(
    [...scopes]
      .map((scope) => {
        const grantedLevel = granted[scope] ?? 'none'
        const requestedLevel = requested[scope] ?? 'none'
        return [scope, rank[grantedLevel] < rank[requestedLevel] ? grantedLevel : requestedLevel]
      })
      .filter(([, level]) => level !== 'none')
      .sort(([left], [right]) => left.localeCompare(right))
  )
}

function resolveWorkflowMatrix(workflow, workflowPath, inheritedPermissions, prefix = '') {
  const workflowPermissions = workflow.permissions
    ? normalizePermissions(workflow.permissions)
    : inheritedPermissions

  return Object.entries(workflow.jobs).reduce((matrix, [jobName, job]) => {
    const requested = job.permissions ? normalizePermissions(job.permissions) : workflowPermissions
    if (!requested) {
      throw new Error(`${workflowPath}#${jobName} has no resolvable permissions`)
    }
    const effective = inheritedPermissions
      ? intersectPermissions(inheritedPermissions, requested)
      : requested
    const identity = prefix
      ? `${prefix} -> ${workflowPath}#${jobName}`
      : `${workflowPath}#${jobName}`
    matrix[identity] = effective

    if (job.uses?.startsWith('./.github/workflows/')) {
      const calledPath = job.uses.slice(2)
      Object.assign(
        matrix,
        resolveWorkflowMatrix(readWorkflow(calledPath), calledPath, effective, identity)
      )
    }
    return matrix
  }, {})
}

function applyFault(workflow) {
  if (process.env.RELEASE_CUT_PERMISSION_FAULT !== 'inherit-write') {
    return workflow
  }
  workflow.permissions = { contents: 'write' }
  delete workflow.jobs.cut.permissions
  return workflow
}

function checkoutRef(job) {
  return job.steps?.find((step) => step.uses === 'actions/checkout@v6')?.with?.ref
}

function discoverDispatchedWorkflowPaths(workflow) {
  const names = new Set()
  for (const job of Object.values(workflow.jobs)) {
    for (const step of job.steps ?? []) {
      for (const [key, value] of Object.entries(step.env ?? {})) {
        if (key.endsWith('_WORKFLOW') && typeof value === 'string' && /\.ya?ml$/.test(value)) {
          names.add(value)
        }
      }
      for (const match of step.run?.matchAll(/\bgh workflow run ([\w.-]+\.ya?ml)\b/g) ?? []) {
        names.add(match[1])
      }
    }
  }
  return [...names].sort().map((name) => `.github/workflows/${name}`)
}

function discoverStandaloneReusablePaths(workflow) {
  return [
    ...new Set(
      Object.values(workflow.jobs)
        .map((job) => job.uses)
        .filter((uses) => uses?.startsWith('./.github/workflows/'))
        .map((uses) => uses.slice(2))
        .filter((path) => Object.hasOwn(readWorkflow(path).on, 'workflow_dispatch'))
    )
  ].sort()
}

function releaseTagExecutionJobs(workflow) {
  const tagRef = 'refs/tags/${{ needs.cut.outputs.tag }}'
  return Object.entries(workflow.jobs).filter(
    ([, job]) => checkoutRef(job) === tagRef || (job.uses && job.with?.ref === tagRef)
  )
}

describe('release-cut token permissions', () => {
  const workflow = applyFault(readWorkflow(RELEASE_WORKFLOW))
  const reachedWorkflowPaths = [
    ...discoverDispatchedWorkflowPaths(workflow),
    ...discoverStandaloneReusablePaths(workflow)
  ]
  const matrix = reachedWorkflowPaths.reduce(
    (result, workflowPath) =>
      Object.assign(result, resolveWorkflowMatrix(readWorkflow(workflowPath), workflowPath)),
    resolveWorkflowMatrix(workflow, RELEASE_WORKFLOW)
  )

  it('keeps the complete effective job and reusable-workflow matrix least-privileged', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' })
    expect(matrix).toEqual(EXPECTED_MATRIX)
  })

  it('runs release-tagged non-publishing code with read-only contents access', () => {
    const tagJobs = releaseTagExecutionJobs(workflow)
    expect(tagJobs.map(([jobName]) => jobName).sort()).toEqual(RELEASE_TAG_EXECUTION_JOBS)
    for (const [jobName] of tagJobs) {
      if (jobName !== 'create-release') {
        expect(matrix[`${RELEASE_WORKFLOW}#${jobName}`]).toEqual(
          jobName === 'quirkyd-template'
            ? { actions: 'read', contents: 'read' }
            : { contents: 'read' }
        )
      }
    }
  })

  it('keeps fork, tag, and reusable-workflow boundaries explicit', () => {
    for (const jobName of ['cut', 'preview']) {
      const job = workflow.jobs[jobName]
      expect(job.if).toContain("github.repository == 'zpyoung/quirky'")
      expect(checkoutRef(job)).toBe("${{ inputs.ref || 'main' }}")
      const control = job.steps.find((step) => step.with?.path === 'release-control')
      expect(control.with).toMatchObject({
        ref: '${{ github.workflow_sha }}',
        'persist-credentials': false
      })
    }

    for (const [, job] of releaseTagExecutionJobs(workflow)) {
      expect([job.needs].flat()).toContain('cut')
      expect(job.if).toContain("needs.cut.outputs.should_release == 'true'")
      expect(job.secrets).toBeUndefined()
    }

    const macWorkflow = readWorkflow('.github/workflows/release-mac-build.yml')
    expect(checkoutRef(macWorkflow.jobs['build-mac'])).toBe(
      "${{ inputs.qualification_only && github.sha || format('refs/tags/{0}', inputs.tag) }}"
    )

    const e2eWorkflow = readWorkflow('.github/workflows/e2e.yml')
    for (const jobName of Object.keys(e2eWorkflow.jobs)) {
      expect(matrix[`.github/workflows/e2e.yml#${jobName}`]).toEqual({
        actions: 'read',
        contents: 'read'
      })
    }
  })
})

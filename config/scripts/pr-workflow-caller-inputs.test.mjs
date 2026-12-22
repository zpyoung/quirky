import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse, stringify } from 'yaml'
import { runProcessSync } from '@quirky/process-host'
import { classifyPrJobs, PR_WORKFLOW } from './pr-code-change-scope.mjs'
import { unchangedCallers } from './pr-workflow-caller-inputs.mjs'

const MOBILE = 'mobile-web-shell-native'
const source = readFileSync(PR_WORKFLOW, 'utf8')
const step = (job, id) => job.steps.find((candidate) => candidate.id === id)

const unrelated = {
  'unit shard settings': ({ jobs }) => {
    jobs.test.with.runner = 'ubuntu-latest'
  },
  'preflight scheduling': ({ jobs }) => {
    jobs.preflight['runs-on'] = 'ubuntu-latest'
    jobs.preflight.steps.push({ run: 'true' })
  },
  'the advisory evidence job': ({ jobs }) => {
    delete jobs.unit_selection_evidence
  },
  'a detector step the mobile output never reads': ({ jobs }) => {
    step(jobs.code_paths, 'darwin-scope').run = 'true'
  },
  'another detector output': ({ jobs }) => {
    jobs.code_paths.outputs.darwin = 'true'
  },
  'the run name': (workflow) => {
    workflow['run-name'] = 'renamed'
  }
}

const related = {
  'the called workflow': ({ jobs }) => {
    jobs[MOBILE].uses = './.github/workflows/other.yml'
  },
  'a workflow input': ({ jobs }) => {
    jobs[MOBILE].with = { device: 'phone' }
  },
  'inherited secrets': ({ jobs }) => {
    jobs[MOBILE].secrets = 'inherit'
  },
  'the job condition': ({ jobs }) => {
    jobs[MOBILE].if = 'false'
  },
  'a new dependency': ({ jobs }) => {
    jobs[MOBILE].needs = ['code_paths', 'preflight']
  },
  'job permissions': ({ jobs }) => {
    jobs[MOBILE].permissions = { contents: 'write' }
  },
  'workflow permissions': (workflow) => {
    workflow.permissions.actions = 'read'
  },
  'workflow triggers': (workflow) => {
    workflow.on.pull_request.types.push('labeled')
  },
  'workflow concurrency': (workflow) => {
    workflow.concurrency['cancel-in-progress'] = false
  },
  'when the detector runs': ({ jobs }) => {
    jobs.code_paths.if = 'false'
  },
  'the detector output it reads': ({ jobs }) => {
    jobs.code_paths.outputs[MOBILE] = 'false'
  },
  'the step behind that output': ({ jobs }) => {
    step(jobs.code_paths, 'filter').run = 'true'
  },
  'the aggregate gate': ({ jobs }) => {
    delete jobs.verify.steps[0].env.MOBILE_WEB_SHELL_NATIVE
  },
  'removing the job from the gate': ({ jobs }) => {
    jobs.verify.needs = jobs.verify.needs.filter((id) => id !== MOBILE)
  }
}

function edited(edit) {
  const workflow = parse(source)
  edit(workflow)
  return workflow
}

describe('comparing the PR workflow with its base', () => {
  it.each(Object.entries(unrelated))('proves the mobile call unchanged by %s', (_, edit) => {
    expect(unchangedCallers(parse(source), edited(edit))).toContain(MOBILE)
    expect(unchangedCallers(edited(edit), parse(source))).toContain(MOBILE)
  })

  it.each(Object.entries(related))('finds the mobile call changed by %s', (_, edit) => {
    expect(unchangedCallers(parse(source), edited(edit))).not.toContain(MOBILE)
    expect(unchangedCallers(edited(edit), parse(source))).not.toContain(MOBILE)
  })

  it('treats a whole-context output read as reading every detector step', () => {
    const readsAll = (workflow) => {
      workflow.jobs.code_paths.outputs[MOBILE] = '${{ toJSON(steps) }}'
    }
    const alsoChanged = (workflow) => {
      readsAll(workflow)
      unrelated['a detector step the mobile output never reads'](workflow)
    }
    expect(unchangedCallers(edited(readsAll), edited(readsAll))).toContain(MOBILE)
    expect(unchangedCallers(edited(readsAll), edited(alsoChanged))).not.toContain(MOBILE)
  })

  it('compares each reusable workflow separately and never vouches for a new one', () => {
    const rustOnly = ({ jobs }) => {
      jobs.rust_native.with = { profile: 'debug' }
    }
    const callers = unchangedCallers(parse(source), edited(rustOnly))
    expect(callers).toContain(MOBILE)
    expect(callers).not.toContain('rust_native')
    const added = ({ jobs }) => {
      jobs.added = { ...jobs[MOBILE] }
    }
    expect(unchangedCallers(parse(source), edited(added))).not.toContain('added')
  })
})

describe('routing with the comparison', () => {
  const unaffected = { unchangedCallers: new Set([MOBILE, 'rust_native']) }

  it('skips only proven callers, and still runs the ordinary checks', () => {
    const jobs = classifyPrJobs([PR_WORKFLOW], unaffected)
    expect(jobs[MOBILE]).toBe(false)
    expect(jobs.rust_native).toBe(false)
    expect(jobs['cross-version-wire']).toBe(true)
    expect(jobs.test && jobs.typecheck && jobs.static_analysis).toBe(true)
  })

  it.each([
    '.github/workflows/mobile-web-shell-native.yml',
    '.github/actions/build-mobile-web-bundle/action.yml',
    'mobile/app.json',
    'mobile/package.json',
    'mobile/modules/quirky-mobile-web-shell/ios/MobileWebShellView.swift'
  ])('keeps the mobile builds when %s changes too', (file) => {
    expect(classifyPrJobs([PR_WORKFLOW, file], unaffected)[MOBILE]).toBe(true)
  })

  it('keeps every other global input forcing the reusable jobs', () => {
    expect(classifyPrJobs([PR_WORKFLOW, 'package.json'], unaffected).rust_native).toBe(true)
    expect(classifyPrJobs([PR_WORKFLOW, 'native/build.rs'], unaffected).rust_native).toBe(true)
    expect(classifyPrJobs([], unaffected)[MOBILE]).toBe(true)
  })
})

describe('the detector command on a merge checkout', () => {
  let root
  const git = (...args) => {
    const result = runProcessSync({ program: 'git', args, cwd: root })
    expect(result.code, result.stderr).toBe(0)
    return result.stdout.trim()
  }
  const commit = (files, ...parents) => {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), content)
    }
    git('add', '-A')
    const tree = git('write-tree')
    const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid']
    const from = parents.flatMap((parent) => ['-p', parent])
    const sha = git(...identity, 'commit-tree', '-m', 'fixture', ...from, tree)
    git('reset', '--hard', '--quiet', sha)
    return sha
  }
  /** Classifies a pull request whose merge replaces `before` with `after`. */
  const classify = (before, after, baseSha) => {
    const base = commit(before === null ? { seed: '1' } : { [PR_WORKFLOW]: before })
    const head = commit({ [PR_WORKFLOW]: after }, base)
    commit({ [PR_WORKFLOW]: after }, base, head)
    const result = runProcessSync({
      program: process.execPath,
      args: ['config/scripts/pr-code-change-scope.mjs'],
      cwd: root,
      input: `${PR_WORKFLOW}\0`,
      env: { ...process.env, GITHUB_EVENT_NAME: 'pull_request', BASE_SHA: baseSha ?? base },
      timeoutMs: 60_000
    })
    expect(result.code, result.stderr).toBe(0)
    return result.stdout.match(/^mobile-web-shell-native=(\w+)$/m)[1]
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pr-workflow-callers-'))
    git('init', '--quiet')
    const checkout = parse(source).jobs.code_paths.steps[0].with['sparse-checkout']
    for (const path of checkout.trim().split('\n')) {
      if (/^\/(?:config\/scripts\/|package\.json$|\.oxfmtrc\.json$)/.test(path)) {
        cpSync(path.slice(1), join(root, path), { recursive: true })
      }
    }
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('skips the mobile builds for a unit-only edit and runs them for a caller edit', () => {
    const unitOnly = stringify(edited(unrelated['unit shard settings']))
    expect(classify(source, unitOnly)).toBe('false')
    const caller = stringify(edited(related['a workflow input']))
    expect(classify(source, caller)).toBe('true')
  })

  it('runs the mobile builds when either version is missing or unreadable', () => {
    expect(classify(null, source)).toBe('true')
    expect(classify('jobs: [unclosed', source)).toBe('true')
    expect(classify('name: no jobs\n', source)).toBe('true')
    expect(classify(source, 'jobs: {}\n')).toBe('true')
    expect(classify(source, `${source}\n# comment only\n`, '')).toBe('true')
  })
})

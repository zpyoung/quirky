import { readFileSync, readdirSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { parse } from 'yaml'

const directory = '.github/workflows'
const number = 123
const sha = 'a'.repeat(40)

function evaluate(expression, pullNumber = number, changes = {}, action = 'edited') {
  return expression.replace(/\$\{\{(.*?)\}\}/g, (_, source) =>
    runInNewContext(source, {
      github: {
        event_name: 'pull_request',
        event: { pull_request: { number: pullNumber, head: { sha } }, changes, action },
        ref: `refs/pull/${pullNumber}/merge`,
        sha: 'b'.repeat(40),
        run_id: 456
      },
      inputs: {},
      format: (template, value) => template.replace('{0}', value)
    })
  )
}

it('cleanup looks up the actual unique concurrency key of every automatic PR workflow', async () => {
  const expected = new Map()
  const allKeys = new Set()
  for (const file of readdirSync(directory).filter((name) => /\.ya?ml$/.test(name))) {
    const workflow = parse(readFileSync(`${directory}/${file}`, 'utf8'))
    if (!Object.hasOwn(workflow.on ?? {}, 'pull_request') || file === 'ci-closed-pr-caches.yml') {
      continue
    }
    expect(workflow.concurrency, file).toBeDefined()
    for (const pullNumber of [number, number + 1]) {
      const retarget = file === 'storybook-retarget.yml'
      const key = evaluate(
        workflow.concurrency.group,
        pullNumber,
        retarget ? { base: { ref: { from: 'old-base' } } } : {}
      )
      if (retarget) {
        expect(evaluate(workflow.concurrency.group, pullNumber, { body: {} })).not.toBe(key)
        expect(evaluate(workflow.concurrency.group, pullNumber, {}, 'converted_to_draft')).toBe(key)
      }
      expect(allKeys.has(key), `${file}: duplicate PR concurrency key ${key}`).toBe(false)
      allKeys.add(key)
      expect(
        String(evaluate(String(workflow.concurrency['cancel-in-progress']), pullNumber)),
        file
      ).toBe('true')
      if (pullNumber === number) {
        expected.set(key, `.github/workflows/${file}`)
      }
    }
  }
  const cleanup = parse(readFileSync(`${directory}/ci-closed-pr-caches.yml`, 'utf8'))
  for (const [key, path] of expected) {
    const request = vi.fn(async (_route, args) => ({
      data: args.concurrency_group_name
        ? { group_name: key, group_members: [{ run_id: 42 }] }
        : { concurrency_groups: [{ group_name: key }] }
    }))
    const cancel = vi.fn()
    const base = { repo: { id: 1, full_name: 'owner/repo' } }
    await runInNewContext(`(async () => { ${cleanup.jobs.clean.steps[0].with.script} })()`, {
      context: { eventName: 'schedule', repo: { owner: 'owner', repo: 'repo' } },
      github: {
        request,
        rest: {
          pulls: {
            get: async () => ({
              data: {
                number,
                base,
                state: 'open',
                head: { sha },
                created_at: '2026-12-10T04:00:00Z',
                updated_at: '2026-12-10T05:00:00Z'
              }
            }),
            list: async () => ({ data: [] })
          },
          actions: {
            getWorkflowRun: async () => ({
              data: {
                id: 42,
                path,
                event: 'pull_request',
                status: 'queued',
                head_sha: 'c'.repeat(40),
                repository: base.repo,
                pull_requests: [{ number, base }],
                created_at: '2026-12-10T04:30:00Z'
              }
            }),
            cancelWorkflowRun: cancel
          }
        }
      },
      core: { info: vi.fn(), warning: vi.fn() }
    })
    expect(request.mock.calls[1][1].concurrency_group_name, path).toBe(key)
    expect(cancel, path).toHaveBeenCalledExactlyOnceWith({
      owner: 'owner',
      repo: 'repo',
      run_id: 42
    })
  }
})

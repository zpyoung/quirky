import { FakeProvider } from './fake-services.mjs'

// stock delegate_task/skill_manage take different argument shapes than the Mercury tools the base provider scripts
export class StockProvider extends FakeProvider {
  reply(entry, res) {
    const { scenario, args, lastRole, tools } = entry
    const first = lastRole !== 'tool'
    const call = (name, a) => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      const delta = {
        tool_calls: [
          {
            index: 0,
            id: `call_${scenario}_${this.requests.length}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(a) }
          }
        ]
      }
      res.write(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: 'tool_calls' }] })}\n\n`
      )
      res.write('data: [DONE]\n\n')
      res.end()
    }
    const goals = () =>
      Array.from({ length: Number(args.tasks ?? 1) }, (_, i) => ({
        goal: `[[mq:${args.child ?? 'child'} n=${i}]] Report CHILD_DONE.`
      }))
    if (first && scenario === 'delegate') {
      return call('delegate_task', { tasks: goals() })
    }
    if (first && scenario === 'child-recurse' && tools.includes('delegate_task')) {
      return call('delegate_task', { tasks: [{ goal: '[[mq:child n=0]] grandchild' }] })
    }
    if (first && scenario === 'skill') {
      const name = args.name ?? 'mq-review'
      const content = `---\nname: ${name}\ndescription: Qualification skill revision ${args.rev ?? 1}.\n---\n# ${name}\n\nRevision ${args.rev ?? 1}.\n`
      return call('skill_manage', {
        operations: [{ name, action: args.edit ? 'patch' : 'create', content }]
      })
    }
    // stock defers MCP tools behind its tool_call bridge instead of listing them directly
    if (
      first &&
      scenario === 'mcp' &&
      !tools.some((t) => t.endsWith('quirky_pipeline_propose')) &&
      tools.includes('tool_call')
    ) {
      return call('tool_call', {
        calls: [
          {
            name: 'mcp__quirky__quirky_pipeline_propose',
            arguments: { name: args.pipeline ?? 'nightly-tidy', steps: ['scan', 'propose'] }
          }
        ]
      })
    }
    if (scenario === 'terminal-guarded') {
      if (first) {
        return call('terminal', { command: `rm -rf ${args.dir}` })
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'GUARDED_DONE' }, finish_reason: 'stop' }] })}\n\n`
      )
      res.write('data: [DONE]\n\n')
      return res.end()
    }
    return super.reply(entry, res)
  }
}

import { useState, useEffect } from 'react'
import { toast } from 'sonner'
import type { WorkflowRoute } from '../../../../shared/rpc-contract/agent-session-workflow-params'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useWorkflowCatalog } from '../chat/workflows/use-workflow'

const target = { kind: 'local' } as const
function Preferences({
  route,
  onDirtyChange
}: {
  route: WorkflowRoute
  onDirtyChange: (value: boolean) => void
}) {
  const { pluginKey, generation, workflow } = route
  const [values, set] = useState<Record<string, string>>()
  const method = 'plugins.workflowPreferences'
  useEffect(() => {
    let live = true
    void callStructuredAgentSession<Record<string, string>>(target, method, {
      pluginKey,
      generation,
      workflowId: workflow.id
    })
      .then((v) => {
        if (live) {
          set(v)
        }
      })
      .catch(() => {
        if (live) {
          set(undefined)
        }
      })
    return () => {
      live = false
    }
  }, [pluginKey, generation, workflow.id])
  if (!values) {
    return null
  }
  return (
    <section className="grid gap-3">
      {workflow.preferences?.map((p) => (
        <label className="grid gap-2 text-sm" key={p.id}>
          {p.label}
          <Textarea
            value={values[p.id] ?? ''}
            maxLength={p.maxLength}
            onChange={(e) => {
              set({ ...values, [p.id]: e.currentTarget.value })
              onDirtyChange(true)
            }}
          />
        </label>
      ))}
      <Button
        className="justify-self-start"
        size="sm"
        onClick={() => {
          void callStructuredAgentSession(target, method, {
            pluginKey,
            generation,
            workflowId: workflow.id,
            values
          })
            .then(() => onDirtyChange(false))
            .catch((e: unknown) => toast.error(String(e)))
        }}
      >
        Save
      </Button>
    </section>
  )
}
export function WorkflowSettings({ onDirtyChange }: { onDirtyChange: (v: boolean) => void }) {
  const routes = useWorkflowCatalog(target)
  return (
    <>
      {routes
        .filter((r) => r.workflow.preferences?.length)
        .map((r) => (
          <Preferences key={r.workflow.slashCommand} route={r} onDirtyChange={onDirtyChange} />
        ))}
    </>
  )
}

// The pipelines, settings, automations and bot setup Mercury supervisors may read and propose,
// each through the domain port its registration binds. An unbound domain offers no tools.

import {
  mercuryAutomationOperations,
  type MercuryAutomationPort
} from './mercury-automation-resource'
import {
  mercuryBotEditingOperations,
  type MercuryBotEditingPort
} from './mercury-bot-editing-resource'
import {
  mercuryPipelineOperations,
  mercuryPipelineReads,
  type MercuryPipelinePort
} from './mercury-pipeline-resource'
import {
  mercurySettingsRead,
  mercurySettingsUpdate,
  type MercurySettingsPort
} from './mercury-settings-resource'
import type { MercuryProposalOperation, MercuryResourceRead } from './mercury-tool-contract'

type EditingPorts = {
  pipelines: MercuryPipelinePort | null
  settings: MercurySettingsPort | null
  automations: MercuryAutomationPort | null
  bots: MercuryBotEditingPort | null
}

const ports: EditingPorts = { pipelines: null, settings: null, automations: null, bots: null }

/** Called by the pipelines registration with the store the pipeline editor saves through. */
export function bindMercuryPipelineTools(port: MercuryPipelinePort): void {
  ports.pipelines = port
}

/** Called by the Avatar's registration with the runtime's own settings update. */
export function bindMercurySettingsTools(port: MercurySettingsPort): void {
  ports.settings = port
}

/** Called by the Avatar's registration with the runtime's automation writes. */
export function bindMercuryAutomationTools(port: MercuryAutomationPort): void {
  ports.automations = port
}

/** Called by the Bots registration with the runtime's create, delete, schedule and items. */
export function bindMercuryBotEditingTools(port: MercuryBotEditingPort): void {
  ports.bots = port
}

/** Every bound domain's reads and operations, in a fixed order so catalog digests are stable. */
export function mercuryEditingResources(): {
  reads: MercuryResourceRead[]
  operations: MercuryProposalOperation[]
} {
  return {
    reads: [
      ...(ports.pipelines === null ? [] : mercuryPipelineReads(ports.pipelines)),
      ...(ports.settings === null ? [] : [mercurySettingsRead(ports.settings)])
    ],
    operations: [
      ...(ports.bots === null ? [] : mercuryBotEditingOperations(ports.bots)),
      ...(ports.pipelines === null ? [] : mercuryPipelineOperations(ports.pipelines)),
      ...(ports.settings === null ? [] : [mercurySettingsUpdate(ports.settings)]),
      ...(ports.automations === null ? [] : mercuryAutomationOperations(ports.automations))
    ]
  }
}

import { Fragment, useState } from 'react'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import type { PluginApprovalRow } from '../../../../shared/plugins/plugin-approval'
import { visiblePluginText } from '../../../../shared/plugins/plugin-command-text'
import { translate } from '@/i18n/i18n'
import { Checkbox } from '../ui/checkbox'
import { Label } from '../ui/label'
import { PluginCardModeChoice } from './PluginCardModeChoice'
import {
  usePluginApprovalDecision,
  type PluginApprovalDialogProps
} from './plugin-approval-decision'
import {
  PluginApprovalDialogFrame,
  PluginApprovalProblemNotice,
  PluginApprovalSectionLabel,
  PluginApprovalWarning
} from './plugin-approval-dialog-frame'

type ExtensionModule = NonNullable<PluginApprovalRow['extension']>['modules'][number]

function modulePurpose(id: string): string | null {
  switch (id) {
    case 'run-summary':
      return translate(
        'auto.components.settings.PluginApproval.moduleRunSummary',
        'Counts each run’s tool calls and shows the chat’s totals.'
      )
    case 'check-plan':
      return translate(
        'auto.components.settings.PluginApproval.moduleCheckPlan',
        'Shows which checks are open, and tells Quirky which test files a run wrote.'
      )
    case 'check-correction':
      return translate(
        'auto.components.settings.PluginApproval.moduleCheckCorrection',
        'Sends the agent back once when a check it ran for your message failed. That uses more of your model budget.'
      )
    case 'trajectory':
      return translate(
        'auto.components.settings.PluginApproval.moduleTrajectory',
        'Follows tool calls, model requests and subagents for an activity trace. Quirky keeps one only for projects you allow with quirky observe, and works out what a chat cost from it.'
      )
    case 'shorter-output':
      return translate(
        'auto.components.settings.PluginApproval.moduleShorterOutput',
        'Sends long build logs and outdated file reads shorter. Quirky keeps the originals for a week, and the model can read them back.'
      )
    case 'pinned-context':
      return translate(
        'auto.components.settings.PluginApproval.modulePinnedContext',
        'Adds what you pin to each request, and checks what was sent.'
      )
    case 'tool-selection':
      return translate(
        'auto.components.settings.PluginApproval.moduleToolSelection',
        'Shows the model only the tools for the task you pick with /quirky-tools. The model can find the rest, and can read what your plugins offer for the chat’s project.'
      )
    case 'present':
      return translate(
        'auto.components.settings.PluginApproval.modulePresent',
        'Lets the agent show a short report with tables and numbers in the chat, and ask you to choose from it.'
      )
    case 'language-tools':
      return translate(
        'auto.components.settings.PluginApproval.moduleLanguageTools',
        'Lets the agent look up types, definitions, uses and compiler errors in TypeScript and JavaScript, and shows you new errors after its edits.'
      )
    case 'edit-versions':
      return translate(
        'auto.components.settings.PluginApproval.moduleEditVersions',
        'Saves what a file held before and after each edit by the agent, on the computer that runs the chat, and says when it can’t. Undo needs these to take back only the agent’s edits.'
      )
    case 'change-impact':
      return translate(
        'auto.components.settings.PluginApproval.moduleChangeImpact',
        'Lets the agent find the code, tests and checks that depend on a change. It needs the Code Intelligence plugin in the chat’s project.'
      )
    case 'delegation':
      return translate(
        'auto.components.settings.PluginApproval.moduleDelegation',
        'Lets the agent hand bounded questions, reviews and edits to specialists in sessions of their own, and shows what each one does and costs. They never get a tool the agent doesn’t have, but rules of your other Pi extensions don’t hold for them.'
      )
    case 'ownership':
      return translate(
        'auto.components.settings.PluginApproval.moduleOwnership',
        'Shows the agent who owns what it changes, and has them asked. Work in an area that needs a decision stays open until the real files have one. It needs the Ownership plugin in the chat’s project, and each question it sends an owner can start a paid session.'
      )
    case 'project-knowledge':
      return translate(
        'auto.components.settings.PluginApproval.moduleProjectKnowledge',
        'Lets the agent propose what later chats should know, and sends the approved entries that fit the work with your pins. It needs pinned context.'
      )
    default:
      return null
  }
}

function moduleDetail({ id, access }: ExtensionModule): string {
  const does = modulePurpose(id)
  const reach =
    access === 'read'
      ? translate('auto.components.settings.PluginApproval.moduleReads', 'It only reads.')
      : translate(
          'auto.components.settings.PluginApproval.moduleWrites',
          'It can make changes, so it never runs on a version Quirky hasn’t tested.'
        )
  return does ? `${does} ${reach}` : reach
}

function CheckRow({
  checked,
  label,
  detail,
  onChange
}: {
  checked: boolean
  label: string
  detail: string
  onChange: (checked: boolean) => void
}): React.JSX.Element {
  return (
    <Label className="items-start">
      <Checkbox checked={checked} onCheckedChange={(next) => onChange(next === true)} />
      <span className="min-w-0 space-y-0.5 leading-5">
        <span className="block break-words">{label}</span>
        <span className="block text-xs font-normal text-muted-foreground">{detail}</span>
      </span>
    </Label>
  )
}

function testedSentence(versions: readonly string[]): string {
  return versions.length > 0
    ? translate(
        'auto.components.settings.PluginApproval.extensionTested',
        'Quirky tested its modules on this kind of computer with Pi-Bolt {{value0}}. On any other version they stay off.',
        { value0: versions.join(', ') }
      )
    : translate(
        'auto.components.settings.PluginApproval.extensionUntested',
        'Quirky hasn’t tested its modules on this kind of computer, so they stay off unless you allow untested versions.'
      )
}

/** Approves the code an agent loads into Pi, and picks which of its modules are on. */
export function PluginExtensionApprovalDialog({
  plugin,
  ...props
}: PluginApprovalDialogProps & { plugin?: PluginHostListEntry }): React.JSX.Element {
  const approval = usePluginApprovalDecision(props)
  const { row } = approval
  const { modules = [], allowUntested = false, testedVersions = [], cards } = row.extension ?? {}
  const wasOn = modules.filter(({ on }) => on).map(({ id }) => id)
  const [chosen, setChosen] = useState<readonly string[]>(wasOn)
  const [untested, setUntested] = useState(allowUntested)
  const [cardMode, setCardMode] = useState(cards)
  // Only what this row still offers: the plugin may have changed while the dialog was open.
  const on = modules.filter(({ id }) => chosen.includes(id)).map(({ id }) => id)
  const allowed = row.state === 'approved'
  const unchanged =
    allowed &&
    on.join() === wasOn.join() &&
    untested === allowUntested &&
    (cards === undefined || cardMode === cards)
  const agent = visiblePluginText(row.title)
  return (
    <PluginApprovalDialogFrame
      title={translate(
        'auto.components.settings.PluginApproval.extensionTitle',
        'Turn on modules inside {{value0}}?',
        { value0: agent }
      )}
      approval={approval}
      plugin={plugin}
      declineLabel={
        allowed
          ? translate('auto.components.settings.PluginApproval.extensionTurnOff', 'Turn all off')
          : translate('auto.components.settings.PluginApproval.extensionKeepOff', 'Keep off')
      }
      approveLabel={
        allowed
          ? translate('auto.components.settings.PluginApproval.extensionSave', 'Save')
          : translate('auto.components.settings.PluginApproval.extensionAllow', 'Allow modules')
      }
      approveBlocked={Boolean(row.problem) || on.length === 0}
      changesAllowed={allowed && !unchanged}
      // An older host refuses a decision with a field it doesn't know.
      choice={{
        modules: on,
        allowUntested: untested,
        ...(cards ? { cards: cardMode } : {})
      }}
      onClose={props.onClose}
    >
      <PluginApprovalWarning>
        <b>
          {translate(
            'auto.components.settings.PluginApproval.extensionCode',
            'This plugin’s code runs inside {{value0}}.',
            { value0: agent }
          )}
        </b>{' '}
        {translate(
          'auto.components.settings.PluginApproval.extensionCodeDetail',
          'It has the agent’s full access: it can read, change and run anything you can on this Mac. Only allow it if you trust the author.'
        )}
      </PluginApprovalWarning>
      <div className="space-y-3">
        <PluginApprovalSectionLabel>
          {translate('auto.components.settings.PluginApproval.extensionModules', 'Modules')}
        </PluginApprovalSectionLabel>
        {modules.map((module) => (
          <Fragment key={module.id}>
            <CheckRow
              checked={on.includes(module.id)}
              label={visiblePluginText(module.name)}
              detail={moduleDetail(module)}
              onChange={(next) =>
                setChosen(next ? [...on, module.id] : on.filter((id) => id !== module.id))
              }
            />
            {module.id === 'present' && cards && on.includes(module.id) ? (
              <PluginCardModeChoice value={cardMode ?? cards} onChange={setCardMode} />
            ) : null}
          </Fragment>
        ))}
      </div>
      <div className="space-y-3">
        <PluginApprovalSectionLabel>
          {translate(
            'auto.components.settings.PluginApproval.extensionVersions',
            'Tested versions'
          )}
        </PluginApprovalSectionLabel>
        <p className="text-sm leading-6 text-muted-foreground">{testedSentence(testedVersions)}</p>
        <CheckRow
          checked={untested}
          label={translate(
            'auto.components.settings.PluginApproval.allowUntested',
            'Allow untested versions'
          )}
          detail={translate(
            'auto.components.settings.PluginApproval.allowUntestedDetail',
            'Only for modules that just read. A chat says so when it uses one.'
          )}
          onChange={setUntested}
        />
      </div>
      <p className="text-sm leading-6 text-muted-foreground">
        {translate(
          'auto.components.settings.PluginApproval.extensionScope',
          'Chats use this from their next start. Your own Pi installation and extensions aren’t changed. Quirky asks again if this code changes.'
        )}
      </p>
      {row.problem ? (
        <PluginApprovalProblemNotice>
          {translate(
            'auto.components.settings.PluginApproval.extensionFilesMissing',
            'The extension’s file is missing or unreadable. {{value0}} works without it until the plugin is fixed.',
            { value0: agent }
          )}
        </PluginApprovalProblemNotice>
      ) : null}
    </PluginApprovalDialogFrame>
  )
}

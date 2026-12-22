import type { PluginHostListEntry } from '../../../../preload/api-types'
import type { PluginApprovalRow } from '../../../../shared/plugins/plugin-approval'
import {
  pluginCommandText,
  visiblePluginText
} from '../../../../shared/plugins/plugin-command-text'
import { translate } from '@/i18n/i18n'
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
import { PluginApprovalValueSentence } from './plugin-approval-value-sentence'

const CODE_BLOCK =
  'whitespace-pre-wrap break-all rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs'

function EarlierCommand({ words }: { words: readonly string[] }): React.JSX.Element {
  return (
    <p className="text-xs text-muted-foreground">
      <PluginApprovalValueSentence
        value={pluginCommandText(words)}
        sentence={(value0) =>
          translate('auto.components.settings.PluginApproval.before', 'Before: {{value0}}', {
            value0
          })
        }
      />
    </p>
  )
}

function AgentProgram({ row }: { row: PluginApprovalRow }): React.JSX.Element | null {
  const { agent } = row
  if (!agent) {
    return null
  }
  const { commandLine, previousCommandLine, resolvedPath, install } = agent
  const { versionCommandLine, previousVersionCommandLine } = agent
  return (
    <>
      <div className="space-y-2">
        <PluginApprovalSectionLabel>
          {previousCommandLine
            ? translate('auto.components.settings.PluginApproval.newCommand', 'New command')
            : translate(
                'auto.components.settings.PluginApproval.command',
                'It will start this program'
              )}
        </PluginApprovalSectionLabel>
        <pre className={CODE_BLOCK}>{pluginCommandText(commandLine)}</pre>
        {previousCommandLine ? <EarlierCommand words={previousCommandLine} /> : null}
        {resolvedPath ? (
          <p className="text-xs text-muted-foreground">
            <PluginApprovalValueSentence
              value={visiblePluginText(resolvedPath)}
              sentence={(value0) =>
                translate(
                  'auto.components.settings.PluginApproval.foundAt',
                  'Found at {{value0}}. Quirky asks again if this command changes.',
                  { value0 }
                )
              }
            />
          </p>
        ) : null}
      </div>
      {versionCommandLine ? (
        <div className="space-y-2">
          <PluginApprovalSectionLabel>
            {previousVersionCommandLine
              ? translate(
                  'auto.components.settings.PluginApproval.newVersionCommand',
                  'New version check command'
                )
              : translate(
                  'auto.components.settings.PluginApproval.versionCommand',
                  'To check its version, it will run'
                )}
          </PluginApprovalSectionLabel>
          <pre className={CODE_BLOCK}>{pluginCommandText(versionCommandLine)}</pre>
          {previousVersionCommandLine ? (
            <EarlierCommand words={previousVersionCommandLine} />
          ) : null}
        </div>
      ) : null}
      {row.problem ? (
        <PluginApprovalProblemNotice>
          {translate(
            'auto.components.settings.PluginApproval.programMissing',
            'Quirky couldn’t find this program on this Mac, so it can’t be allowed yet.'
          )}
        </PluginApprovalProblemNotice>
      ) : null}
      {row.problem && install ? (
        <div className="space-y-2">
          <PluginApprovalSectionLabel>
            {translate(
              'auto.components.settings.PluginApproval.install',
              'Install it yourself, then review again'
            )}
          </PluginApprovalSectionLabel>
          <pre className={CODE_BLOCK}>{visiblePluginText(install)}</pre>
        </div>
      ) : null}
    </>
  )
}

/** Approves the exact program a plugin wants to run as an agent. */
export function PluginAgentApprovalDialog({
  plugin,
  ...props
}: PluginApprovalDialogProps & { plugin?: PluginHostListEntry }): React.JSX.Element {
  const approval = usePluginApprovalDecision(props)
  const { row } = approval
  const { agent } = row
  const newCommand = Boolean(agent?.previousCommandLine ?? agent?.previousVersionCommandLine)
  return (
    <PluginApprovalDialogFrame
      title={
        newCommand
          ? translate(
              'auto.components.settings.PluginApproval.agentChangedTitle',
              '{{value0}} wants to run a different command',
              { value0: row.title }
            )
          : translate(
              'auto.components.settings.PluginApproval.agentTitle',
              'Allow {{value0}} to run an agent?',
              { value0: row.title }
            )
      }
      approval={approval}
      plugin={plugin}
      declineLabel={
        row.state === 'approved'
          ? translate('auto.components.settings.PluginApproval.stopAllowing', 'Stop allowing')
          : translate('auto.components.settings.PluginApproval.keepDisabled', 'Keep disabled')
      }
      approveLabel={
        newCommand
          ? translate(
              'auto.components.settings.PluginApproval.allowNewCommand',
              'Allow new command'
            )
          : translate('auto.components.settings.PluginApproval.allowAgent', 'Allow agent')
      }
      approveBlocked={Boolean(row.problem)}
      onClose={props.onClose}
    >
      <AgentProgram row={row} />
      <PluginApprovalWarning>
        {agent?.fullAccess ? (
          <>
            <b>
              {translate(
                'auto.components.settings.PluginApproval.fullAccess',
                'Full access to this Mac.'
              )}
            </b>{' '}
            {translate(
              'auto.components.settings.PluginApproval.fullAccessDetail',
              '{{value0}} runs tools without asking first, as Pi does. Quirky can’t limit what it reads, changes or sends.',
              { value0: row.title }
            )}
          </>
        ) : (
          translate(
            'auto.components.settings.PluginApproval.processAccess',
            '{{value0}} asks before using tools as its permission mode says. It is still a program running as you, so Quirky can’t limit what it reads, changes or sends.',
            { value0: row.title }
          )
        )}
      </PluginApprovalWarning>
      {agent?.sharedFolder ? (
        <div className="space-y-2">
          <PluginApprovalSectionLabel>
            {translate('auto.components.settings.PluginApproval.alsoUses', 'It also uses')}
          </PluginApprovalSectionLabel>
          <p className="text-sm leading-6 text-muted-foreground">
            <PluginApprovalValueSentence
              value={visiblePluginText(agent.sharedFolder)}
              sentence={(value0) =>
                translate(
                  'auto.components.settings.PluginApproval.piFolder',
                  'Your Pi folder, {{value0}}: sign-ins, settings, extensions and sessions.',
                  { value0 }
                )
              }
            />
          </p>
        </div>
      ) : null}
    </PluginApprovalDialogFrame>
  )
}

import { describe, expect, it } from 'vitest'
import {
  AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY,
  AGENT_SESSION_CONVERSATION_STOP_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY,
  AGENT_SESSION_PROMPT_CANCEL_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_COMMANDS_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGE_EDIT_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGE_IMAGE_EDIT_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY,
  AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY,
  AGENT_SESSION_REPEATED_STOP_RUNTIME_CAPABILITY
} from '../../../src/shared/protocol-version'
import {
  AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY,
  AGENT_SESSION_INTERACTION_MODE_RUNTIME_CAPABILITY,
  AGENT_SESSION_KNOWLEDGE_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_CONVERSATION_CONTROL_CAPABILITY,
  AGENT_SESSION_QUEUE_SEND_ALL_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_AGENT_RUNTIME_CAPABILITY,
  AGENT_SESSION_REWIND_UNDO_RUNTIME_CAPABILITY,
  AGENT_SESSION_SWITCH_HARNESS_RUNTIME_CAPABILITY,
  AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-session-runtime-capabilities'
import {
  AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY,
  AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-session-create-capabilities'
import {
  AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY,
  AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-session-view-reply-capabilities'
import { AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY } from '../../../src/shared/native-chat-shared-skills'
import { AGENT_SESSION_PERMISSION_MODES_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session-permission-modes-capability'
import { AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY } from '../../../src/shared/consult/consult-capability'
import {
  relayedAgentSessionHostSupport,
  structuredAgentSessionHostSupport
} from './mobile-structured-agent-session-host-support'

describe('structuredAgentSessionHostSupport', () => {
  it('reads each structured-session feature from the host capability list', () => {
    const none = {
      promptCancel: false,
      questionAnswers: false,
      queuedMessages: false,
      queuedCommands: false,
      queuedMessageEdit: false,
      queuedMessageImageEdit: false,
      queueSendAll: false,
      quietRepeatedStop: false,
      statusFeed: false,
      sendOptions: false,
      conversationStop: false,
      permissionModes: false,
      interactionMode: false,
      itemDetail: false,
      phoneAttachments: false,
      switchHarness: false,
      rewindUndo: false,
      sendSkills: false,
      sharedSkills: false,
      consult: false
    }
    expect(structuredAgentSessionHostSupport([])).toEqual(none)
    for (const [capability, feature] of [
      [AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY, 'consult'],
      [AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY, 'turnBehavior'],
      [AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY, 'questionAnswers'],
      [AGENT_SESSION_PROMPT_CANCEL_RUNTIME_CAPABILITY, 'promptCancel'],
      [AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY, 'queuedMessages'],
      [AGENT_SESSION_QUEUED_COMMANDS_RUNTIME_CAPABILITY, 'queuedCommands'],
      [AGENT_SESSION_QUEUED_MESSAGE_EDIT_RUNTIME_CAPABILITY, 'queuedMessageEdit'],
      [AGENT_SESSION_QUEUED_MESSAGE_IMAGE_EDIT_RUNTIME_CAPABILITY, 'queuedMessageImageEdit'],
      [AGENT_SESSION_REPEATED_STOP_RUNTIME_CAPABILITY, 'quietRepeatedStop'],
      [AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY, 'statusFeed'],
      [AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY, 'sendOptions'],
      [AGENT_SESSION_CONVERSATION_STOP_RUNTIME_CAPABILITY, 'conversationStop'],
      [AGENT_SESSION_PERMISSION_MODES_RUNTIME_CAPABILITY, 'permissionModes'],
      [AGENT_SESSION_INTERACTION_MODE_RUNTIME_CAPABILITY, 'interactionMode'],
      [AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY, 'phoneAttachments'],
      [AGENT_SESSION_SWITCH_HARNESS_RUNTIME_CAPABILITY, 'switchHarness'],
      [AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY, 'sendSkills'],
      [AGENT_SESSION_SHARED_SKILLS_HOST_CAPABILITY, 'sharedSkills']
    ] as const) {
      expect(structuredAgentSessionHostSupport([capability])).toEqual({ ...none, [feature]: true })
    }
    expect(
      structuredAgentSessionHostSupport([
        AGENT_SESSION_INTERACTION_MODE_RUNTIME_CAPABILITY,
        AGENT_SESSION_QUEUE_SEND_ALL_RUNTIME_CAPABILITY,
        AGENT_SESSION_QUEUED_AGENT_RUNTIME_CAPABILITY,
        AGENT_SESSION_REWIND_UNDO_RUNTIME_CAPABILITY
      ])
    ).toEqual({
      ...none,
      interactionMode: true,
      queueSendAll: true,
      queuedAgent: true,
      rewindUndo: true
    })
    expect(structuredAgentSessionHostSupport([AGENT_SESSION_KNOWLEDGE_RUNTIME_CAPABILITY])).toEqual(
      { ...none, projectKnowledge: true }
    )
    // A host with the store but from before phones could upload into it offers them nothing.
    expect(
      structuredAgentSessionHostSupport([AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY])
    ).toEqual(none)
    // A host that only shows decisions takes no answer to one.
    expect(
      structuredAgentSessionHostSupport([AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY])
    ).toEqual(none)
    expect(
      structuredAgentSessionHostSupport([
        AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY,
        AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
      ])
    ).toEqual({ ...none, viewReplies: true })
  })

  it('reads the candidate objective capability only when the host advertises it', () => {
    expect(structuredAgentSessionHostSupport([]).candidateObjective).toBeUndefined()
    expect(
      structuredAgentSessionHostSupport([
        AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY
      ]).candidateObjective
    ).toBe(true)
    expect(
      relayedAgentSessionHostSupport(
        structuredAgentSessionHostSupport([
          AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY
        ]),
        []
      ).candidateObjective
    ).toBeUndefined()
    expect(
      relayedAgentSessionHostSupport(
        structuredAgentSessionHostSupport([
          AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY
        ]),
        [AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_RUNTIME_CAPABILITY]
      ).candidateObjective
    ).toBe(true)
  })

  it('offers no call through a desktop that would refuse it', () => {
    const answers = [
      AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY,
      AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
    ]
    const server = structuredAgentSessionHostSupport([
      ...answers,
      AGENT_SESSION_PHONE_CONVERSATION_CONTROL_CAPABILITY,
      AGENT_SESSION_KNOWLEDGE_RUNTIME_CAPABILITY,
      AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY,
      AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY
    ])
    expect(relayedAgentSessionHostSupport(server, [])).toEqual(
      structuredAgentSessionHostSupport([AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY])
    )
    // the desktop stopped answers to its own chats, which says nothing of the server's
    for (const desktop of [answers, [AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY]]) {
      expect(relayedAgentSessionHostSupport(server, desktop)).toEqual(
        structuredAgentSessionHostSupport([
          ...answers,
          AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY
        ])
      )
    }
    for (const known of [
      AGENT_SESSION_KNOWLEDGE_RUNTIME_CAPABILITY,
      AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY
    ]) {
      const desktop = [known, AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY]
      expect(relayedAgentSessionHostSupport(server, desktop)).toEqual(
        structuredAgentSessionHostSupport(desktop)
      )
    }
  })
})

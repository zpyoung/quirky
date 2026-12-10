import en from './locales/en.json'
import es from './locales/es.json'
import fr from './locales/fr.json'
import ja from './locales/ja.json'
import ko from './locales/ko.json'
import zh from './locales/zh.json'
import sidebarEn from './locales-sidebar/en.json'
import sidebarEs from './locales-sidebar/es.json'
import sidebarFr from './locales-sidebar/fr.json'
import sidebarJa from './locales-sidebar/ja.json'
import sidebarKo from './locales-sidebar/ko.json'
import sidebarZh from './locales-sidebar/zh.json'
import panelEn from './locales-panel/en.json'
import panelEs from './locales-panel/es.json'
import panelFr from './locales-panel/fr.json'
import panelJa from './locales-panel/ja.json'
import panelKo from './locales-panel/ko.json'
import panelZh from './locales-panel/zh.json'
import dialogsEn from './locales-dialogs/en.json'
import dialogsEs from './locales-dialogs/es.json'
import dialogsFr from './locales-dialogs/fr.json'
import dialogsJa from './locales-dialogs/ja.json'
import dialogsKo from './locales-dialogs/ko.json'
import dialogsZh from './locales-dialogs/zh.json'
import chatEn from './locales-chat/en.json'
import chatEs from './locales-chat/es.json'
import chatFr from './locales-chat/fr.json'
import chatJa from './locales-chat/ja.json'
import chatKo from './locales-chat/ko.json'
import chatZh from './locales-chat/zh.json'
import dashboardEn from './locales-dashboard/en.json'
import dashboardEs from './locales-dashboard/es.json'
import dashboardFr from './locales-dashboard/fr.json'
import dashboardJa from './locales-dashboard/ja.json'
import dashboardKo from './locales-dashboard/ko.json'
import dashboardZh from './locales-dashboard/zh.json'
import pipelinesEn from './locales-pipelines/en.json'
import pipelinesEs from './locales-pipelines/es.json'
import pipelinesFr from './locales-pipelines/fr.json'
import pipelinesJa from './locales-pipelines/ja.json'
import pipelinesKo from './locales-pipelines/ko.json'
import pipelinesZh from './locales-pipelines/zh.json'
import oneOffDialogsEn from './locales-one-off-dialogs/en.json'
import oneOffDialogsEs from './locales-one-off-dialogs/es.json'
import oneOffDialogsFr from './locales-one-off-dialogs/fr.json'
import oneOffDialogsJa from './locales-one-off-dialogs/ja.json'
import oneOffDialogsKo from './locales-one-off-dialogs/ko.json'
import oneOffDialogsZh from './locales-one-off-dialogs/zh.json'
import oneOffRowEn from './locales-one-off-row/en.json'
import oneOffRowEs from './locales-one-off-row/es.json'
import oneOffRowFr from './locales-one-off-row/fr.json'
import oneOffRowJa from './locales-one-off-row/ja.json'
import oneOffRowKo from './locales-one-off-row/ko.json'
import oneOffRowZh from './locales-one-off-row/zh.json'
import oneOffArchiveEn from './locales-one-off-archive/en.json'
import oneOffArchiveEs from './locales-one-off-archive/es.json'
import oneOffArchiveFr from './locales-one-off-archive/fr.json'
import oneOffArchiveJa from './locales-one-off-archive/ja.json'
import oneOffArchiveKo from './locales-one-off-archive/ko.json'
import oneOffArchiveZh from './locales-one-off-archive/zh.json'

/**
 * Fork-owned catalogs consumed by the central fork localization registrar. Each UI area owns its
 * own `locales-<area>` folder (namespace `components.fork-workstreams.<area>`) so parallel work on
 * different areas never edits the same JSON file.
 */
export const workstreamsCatalogs = {
  en: [
    en,
    sidebarEn,
    panelEn,
    dialogsEn,
    chatEn,
    dashboardEn,
    pipelinesEn,
    oneOffDialogsEn,
    oneOffRowEn,
    oneOffArchiveEn
  ],
  es: [
    es,
    sidebarEs,
    panelEs,
    dialogsEs,
    chatEs,
    dashboardEs,
    pipelinesEs,
    oneOffDialogsEs,
    oneOffRowEs,
    oneOffArchiveEs
  ],
  fr: [
    fr,
    sidebarFr,
    panelFr,
    dialogsFr,
    chatFr,
    dashboardFr,
    pipelinesFr,
    oneOffDialogsFr,
    oneOffRowFr,
    oneOffArchiveFr
  ],
  ja: [
    ja,
    sidebarJa,
    panelJa,
    dialogsJa,
    chatJa,
    dashboardJa,
    pipelinesJa,
    oneOffDialogsJa,
    oneOffRowJa,
    oneOffArchiveJa
  ],
  ko: [
    ko,
    sidebarKo,
    panelKo,
    dialogsKo,
    chatKo,
    dashboardKo,
    pipelinesKo,
    oneOffDialogsKo,
    oneOffRowKo,
    oneOffArchiveKo
  ],
  zh: [
    zh,
    sidebarZh,
    panelZh,
    dialogsZh,
    chatZh,
    dashboardZh,
    pipelinesZh,
    oneOffDialogsZh,
    oneOffRowZh,
    oneOffArchiveZh
  ]
} as const

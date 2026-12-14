export const PIPELINES_LOCALES = {
  en: {
    title: 'Pipelines',
    library: 'Library',
    history: 'Run History',
    settings: 'Settings',
    refresh: 'Refresh',
    newPipeline: 'New pipeline',
    saveYaml: 'Save YAML',
    archive: 'Archive',
    revisions: 'Revisions',
    restore: 'Restore',
    validateImport: 'Validate YAML',
    exportJson: 'Export JSON',
    workstreamsUnavailable:
      'Execution is unavailable because the Workstreams provider is not enabled for this project. Library, editor, and run history remain usable.',
    noRuns: 'No pipeline runs recorded for this project yet.',
    costUnavailable: 'Cost unavailable'
  },
  es: {
    title: 'Pipelines',
    library: 'Biblioteca',
    history: 'Historial',
    settings: 'Ajustes',
    refresh: 'Actualizar',
    newPipeline: 'Nuevo pipeline',
    saveYaml: 'Guardar YAML',
    archive: 'Archivar',
    revisions: 'Revisiones',
    restore: 'Restaurar',
    validateImport: 'Validar YAML',
    exportJson: 'Exportar JSON',
    workstreamsUnavailable:
      'La ejecución no está disponible porque el proveedor Workstreams no está habilitado. La biblioteca, el editor y el historial siguen disponibles.',
    noRuns: 'Aún no hay ejecuciones registradas en este proyecto.',
    costUnavailable: 'Costo no disponible'
  },
  fr: {
    title: 'Pipelines',
    library: 'Bibliothèque',
    history: 'Historique',
    settings: 'Paramètres',
    refresh: 'Actualiser',
    newPipeline: 'Nouveau pipeline',
    saveYaml: 'Enregistrer YAML',
    archive: 'Archiver',
    revisions: 'Révisions',
    restore: 'Restaurer',
    validateImport: 'Valider YAML',
    exportJson: 'Exporter JSON',
    workstreamsUnavailable:
      'Exécution indisponible sans le fournisseur Workstreams. La bibliothèque, l’éditeur et l’historique restent accessibles.',
    noRuns: 'Aucune exécution enregistrée pour ce projet.',
    costUnavailable: 'Coût indisponible'
  },
  ja: {
    title: 'パイプライン',
    library: 'ライブラリ',
    history: '実行履歴',
    settings: '設定',
    refresh: '更新',
    newPipeline: '新規パイプライン',
    saveYaml: 'YAMLを保存',
    archive: 'アーカイブ',
    revisions: 'リビジョン',
    restore: '復元',
    validateImport: 'YAML検証',
    exportJson: 'JSON出力',
    workstreamsUnavailable:
      'Workstreams プロバイダーが無効なため実行できません。ライブラリ、エディタ、履歴は引き続き利用できます。',
    noRuns: 'このプロジェクトの実行履歴はまだありません。',
    costUnavailable: 'コスト不明'
  },
  ko: {
    title: '파이프라인',
    library: '라이브러리',
    history: '실행 기록',
    settings: '설정',
    refresh: '새로고침',
    newPipeline: '새 파이프라인',
    saveYaml: 'YAML 저장',
    archive: '보관',
    revisions: '리비전',
    restore: '복원',
    validateImport: 'YAML 검증',
    exportJson: 'JSON 내보내기',
    workstreamsUnavailable:
      'Workstreams 공급자가 비활성화되어 실행할 수 없습니다. 라이브러리, 편집기 및 실행 기록은 계속 사용할 수 있습니다.',
    noRuns: '이 프로젝트에 기록된 실행이 아직 없습니다.',
    costUnavailable: '비용 정보 없음'
  },
  zh: {
    title: '流水线',
    library: '定义库',
    history: '运行历史',
    settings: '设置',
    refresh: '刷新',
    newPipeline: '新建流水线',
    saveYaml: '保存 YAML',
    archive: '归档',
    revisions: '修订版本',
    restore: '恢复',
    validateImport: '校验 YAML',
    exportJson: '导出 JSON',
    workstreamsUnavailable:
      '由于未启用 Workstreams 提供程序，无法执行流水线。定义库、编辑器和历史记录仍可正常使用。',
    noRuns: '此项目尚无流水线运行记录。',
    costUnavailable: '成本不可用'
  }
}

export function pickLocale(lang) {
  const short = String(lang || 'en')
    .slice(0, 2)
    .toLowerCase()
  return PIPELINES_LOCALES[short] || PIPELINES_LOCALES.en
}

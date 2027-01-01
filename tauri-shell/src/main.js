// TeXada Shell Frontend
(async () => {
  const tauriApi = window.__TAURI__;
  const invoke = typeof tauriApi?.core?.invoke === 'function'
    ? tauriApi.core.invoke
    : null;
  const isTauri = Boolean(invoke);
  const isDesktop = isTauri || window.location.protocol === 'tauri:';
  const API_BASE = await window.TeXadaRuntime.resolveApiBase({ invoke });
  const DEFAULT_REQUEST_TIMEOUT_MS = 240000;
  const BACKEND_STARTUP_WAIT_MS = 60000;
  const BACKEND_STARTUP_POLL_MS = 750;

  // ── State ──
  let currentTab = 'nl';
  let renderMode = 'katex'; // 'katex' | 'latex'
  let lastResult = null;
  const resultReviews = new Map();
  let isProcessing = false;
  let isOcrSetup = false;
  let ocrRunId = 0;
  let ocrElapsedTimer = null;
  let allShorthands = [];
  const webviewLanguage = /^zh(?:$|[-_])/i.test(navigator.language || '') ? 'zh' : 'en';
  const useBackendLocale = isDesktop && /Linux/i.test(navigator.platform || '');
  let uiLanguage = webviewLanguage;
  let uiZoom = 1.0;
  let isComposingText = false;
  let historyType = 'all';
  let historyView = 'results';
  let pendingDataImport = null;
  let backendStartupPromise = null;
  let matrixDraftRevision = 0;
  let matrixProcessing = false;
  let savedBackend = null;
  let savedLlamaSettings = null;
  let backendControlsBusy = false;
  let pendingStatus = null;
  let isLlamaBackend = false;
  let llamaPullActive = false;
  let runtimeConfig = {
    maxOcrBytes: null,
    allowedImageTypes: new Set(),
  };
  let requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS;
  const WINDOW_INSET_PX = 1;
  const MIN_UI_ZOOM = 0.8;
  const MAX_UI_ZOOM = 1.4;
  const UI_ZOOM_STEP = 0.1;
  // Keep browser rendering in lockstep with the Python/V8 validator.
  const KATEX_MACROS = Object.freeze({
    '\\placeholder': '\\square',
  });

  const MATRIX_TYPES = {
    general: { labelKey: 'matrix.general', fields: ['columns', 'element'] },
    tridiagonal: { labelKey: 'matrix.tridiagonal', fields: ['diagonal', 'upper', 'lower'] },
    identity: { labelKey: 'matrix.identity', fields: [] },
    zero: { labelKey: 'matrix.zero', fields: ['columns'] },
    diagonal: { labelKey: 'matrix.diagonalMatrix', fields: ['diagonal'] },
    upper_triangular: { labelKey: 'matrix.upperTriangular', fields: ['element'] },
    lower_triangular: { labelKey: 'matrix.lowerTriangular', fields: ['element'] },
  };

  const I18N = {
    zh: {
      'tab.complete': '补全',
      'tab.shorthand': '预设',
      'tab.history': '历史',
      'tab.settings': '设置',
      'nl.placeholder': '输入数学描述…  如: 二重积分 f(x,y) 在 D 上',
      'nl.hint': '仅转写与排版，不计算或解题 · 生成后请核对并采用',
      'intent.waiting': '等待输入',
      'intent.processing': '处理中…',
      'intent.unknown': 'unknown',
      'result.renderMode': '渲染模式：',
      'result.pureLatexMode': '纯 LaTeX',
      'result.press': '按',
      'result.toggleMode': '切换模式',
      'result.renderPreview': '渲染预览',
      'result.latexStructure': '纯 LaTeX 结构预览',
      'result.latexSource': 'LaTeX 源码',
      'result.valid': '✓ 语法通过',
      'result.invalid': '✗ 验证未通过',
      'result.clarificationRequired': '需要补充信息',
      'result.transcriptionConstraints': '转写约束 {verdict}',
      'result.sourceEdited': '生成期间输入已修改，请重新生成后再采用结果。',
      'result.sourceModel': '🤖 model',
      'result.sourceAgent': '🧭 TeXada Agent',
      'result.sourceShorthand': '⚡ shorthand',
      'result.agentTrace': 'Agent 执行轨迹',
      'result.agentTraceCount': '{steps} 步 · {tools} 次工具调用 · {changes} 个语义修改',
      'result.ocrResult': '识别结果',
      'result.completionResult': '补全结果',
      'action.copySource': '复制源码',
      'action.copyMarkdown': '复制 Markdown',
      'action.copyClose': '复制并关闭',
      'action.retry': '重新生成',
      'action.copyResult': '复制结果',
      'action.save': '保存',
      'ocr.dropText': '拖放图片或粘贴截图',
      'ocr.dropHint': '点击选择 · Cmd+V 粘贴剪贴板图片',
      'ocr.dropHintMac': '点击选择 · Cmd+V 粘贴剪贴板图片',
      'ocr.dropHintWin': '点击选择 · Ctrl+V 粘贴剪贴板图片',
      'ocr.chooseAnother': '再次识别',
      'ocr.processing': '正在识别… {seconds}s',
      'ocr.failed': '识别失败，请重试',
      'ocr.unsupportedType': '不支持的图片类型',
      'ocr.tooLarge': '图片过大，请使用 {limit} MB 以内的图片',
      'complete.placeholder': '输入部分 LaTeX… 如: \\\\sum_{i=1}^{',
      'complete.hint': 'Enter 补全 · Esc 关闭',
      'complete.prefixBlocked': '补全改写了已有输入，未保存到结果历史。',
      'complete.notCommitted': '此候选结果未提交，未保存到结果历史。',
      'complete.viewRun': '查看本次运行',
      'runs.notCommitted': '未提交',
      'matrix.title': '矩阵预设',
      'matrix.parameters': '矩阵参数',
      'matrix.kind': '类型',
      'matrix.tridiagonal': '三对角矩阵',
      'matrix.general': '通用矩阵',
      'matrix.identity': '单位矩阵',
      'matrix.zero': '零矩阵',
      'matrix.diagonalMatrix': '对角矩阵',
      'matrix.upperTriangular': '上三角矩阵',
      'matrix.lowerTriangular': '下三角矩阵',
      'matrix.searchTypes': '匹配的矩阵类型',
      'matrix.order': '阶数',
      'matrix.rows': '行数',
      'matrix.columns': '列数',
      'matrix.element': '元素符号',
      'matrix.diagonal': '主对角线',
      'matrix.upper': '上对角线',
      'matrix.lower': '下对角线',
      'matrix.bracket': '括号',
      'matrix.noBracket': '无括号',
      'matrix.display': '展示',
      'matrix.expanded': '完整展开',
      'matrix.compact': '省略展示',
      'matrix.indexStart': '下标起点',
      'matrix.help': '阶数可填正整数或单个字母。符号维度使用省略展示，完整展开最多 20×20。',
      'matrix.generate': '生成矩阵',
      'matrix.generating': '正在生成矩阵…',
      'matrix.generated': '已生成，请核对结构后使用。',
      'matrix.constraints': '结构检查 {verdict}',
      'matrix.MATCH': '符合已识别约束',
      'matrix.DIFFERENT': '与需求不符',
      'matrix.UNSUPPORTED': '结构暂不支持检查',
      'matrix.NOT_CHECKED': '需求尚未检查',
      'matrix.insert': '插入矩阵',
      'matrix.source': 'LaTeX 源码',
      'shorthand.keyPlaceholder': '预设键…',
      'shorthand.valuePlaceholder': 'LaTeX 预设公式…',
      'shorthand.add': '添加预设',
      'shorthand.search': '搜索预设…',
      'shorthand.loadError': '无法加载缩写库',
      'shorthand.noMatch': '无匹配的预设',
      'shorthand.emptyCustom': '暂无自定义预设',
      'shorthand.fillRequired': '请填写预设键和 LaTeX',
      'shorthand.saving': '保存中...',
      'shorthand.saved': '已保存',
      'shorthand.deleting': '删除中...',
      'shorthand.deleted': '已删除',
      'shorthand.deleteTitle': '删除预设',
      'shorthand.insertTitle': '点击在光标处键入预设公式',
      'shorthand.use': '使用',
      'shorthand.copyLatex': '复制 LaTeX',
      'shorthand.copyMarkdown': '复制 Markdown',
      'shorthand.copied': '已复制',
      'history.search': '搜索历史输入或 LaTeX…',
      'history.resultsView': '结果历史',
      'history.runsView': '运行日志',
      'history.empty': '暂无历史记录',
      'history.loading': '正在加载历史记录…',
      'history.loadError': '无法加载历史记录',
      'history.refresh': '刷新历史',
      'history.view': '查看',
      'history.viewTitle': '点击查看历史结果',
      'history.filterAll': '全部',
      'history.filterNl': '自然语言',
      'history.filterCompletion': '补全',
      'history.filterOcr': 'OCR',
      'history.reuseInput': '复用输入',
      'history.copyLatex': '复制 LaTeX',
      'history.copyMarkdown': '复制 Markdown',
      'history.type.nl': '自然语言',
      'history.type.matrix': '矩阵',
      'history.type.completion': '补全',
      'history.type.ocr': 'OCR',
      'history.type.text': '文本',
      'history.reuseNl': '已填入自然语言输入',
      'history.reuseMatrix': '已恢复矩阵参数',
      'history.invalidMatrix': '历史矩阵参数无法恢复，请重新填写。',
      'history.reuseCompletion': '已填入补全输入',
      'history.restored': '已打开历史结果',
      'history.previewTitle': '历史公式预览',
      'history.closePreview': '关闭预览',
      'history.snapshotNote': '只读历史快照：不重新生成，不修改编辑中的内容；保存时的语法结果不代表数学语义正确。',
      'history.originalInput': '保存的原始输入',
      'history.source': '完整 LaTeX 源码',
      'history.renderUnavailable': '此公式暂时无法渲染，已保留完整源码供检查和复制。',
      'runs.search': '搜索运行 ID、输入、模型或错误…',
      'runs.operationAll': '全部运行',
      'runs.statusAll': '全部状态',
      'runs.success': '成功',
      'runs.error': '失败',
      'runs.empty': '暂无运行日志',
      'runs.loading': '正在加载运行日志…',
      'runs.loadError': '无法加载运行日志',
      'runs.refresh': '刷新日志',
      'runs.detailLoadError': '无法加载运行详情',
      'runs.loadingDetail': '正在加载运行详情…',
      'runs.loadMore': '加载更多',
      'runs.tools': '{count} 次工具',
      'runs.tokens': '{count} tokens',
      'runs.trace': '执行轨迹',
      'settings.interface': '界面',
      'settings.language': '语言',
      'settings.zoom': '界面缩放',
      'settings.zoomIn': '放大',
      'settings.zoomOut': '缩小',
      'settings.zoomReset': '重置缩放',
      'settings.backendTitle': '后端连接',
      'settings.textModel': '文本模型',
      'settings.modelName': '模型名',
      'settings.sameEndpointPlaceholder': '留空则沿用文本服务地址',
      'settings.ocrConnectionNote': 'OCR 地址留空时沿用文本地址；使用不同服务时，请单独填写 OCR 的 API Key 和模型名。',
      'settings.ocrKeyEnterPlaceholder': '同一服务可沿用文本 Key；不同服务请填写',
      'settings.ocrModel': 'OCR 模型',
      'settings.sharedModelNote': '当前文本与 OCR 共用同一个内置模型，模型由运行时管理，无需填写模型名。',
      'settings.advanced': '高级设置',
      'settings.saveBackendFirst': '保存后应用当前后端设置。',
      'settings.builtinBackend': '内置 llama-server',
      'settings.ollamaBackend': '本地 Ollama',
      'settings.apiAddress': 'API 地址',
      'settings.apiDesc': 'TeXada FastAPI 服务地址',
      'settings.backend': '模型后端',
      'settings.ollamaHost': 'Ollama 地址',
      'settings.ollamaHostDesc': '默认 http://localhost:11434，可改任意端口',
      'settings.llamaHost': 'llama-server 地址',
      'settings.llamaHostDesc': '内置本地服务地址，默认 http://127.0.0.1:8080',
      'settings.llamaHostPlaceholder': 'http://127.0.0.1:8080',
      'settings.llamaBinary': 'llama-server 路径',
      'settings.llamaBinaryDesc': '留空则使用随应用打包的二进制或 PATH 中的 llama-server',
      'settings.llamaModelsDir': '模型目录',
      'settings.llamaModelsDirDesc': '留空则使用 ~/.texada/models',
      'settings.llamaServiceTitle': '本地推理服务（llama-server）',
      'settings.hfMirror': '使用镜像下载模型（hf-mirror.com）',
      'settings.llamaStatus': '服务状态',
      'action.llamaStart': '启动',
      'action.llamaStop': '停止',
      'action.llamaPull': '下载模型',
      'status.stopped': '服务已停止',
      'status.missingBinary': '未找到 llama-server 二进制',
      'status.downloading': '正在下载模型',
      'llama.starting': '模型加载中…',
      'llama.stopping': '正在停止服务…',
      'llama.unavailable': '模型不可用',
      'llama.startFailed': '启动失败',
      'llama.stopFailed': '停止失败',
      'llama.pullFailed': '下载失败',
      'llama.pullDone': '模型下载完成',
      'llama.pullInterrupted': '下载中断，可再次点击“下载模型”重试或继续',
      'llama.pullProgress': '{file}：{percent}% · {received}/{total} MB{speed}',
      'llama.pullSpeed': '{rate} MB/s',
      'llama.pullEta': '剩余约 {minutes} 分钟',
      'llama.pullEtaSoon': '即将完成',
      'settings.ollamaHostPlaceholder': '例如 http://localhost:11435',
      'settings.localTextModel': '本地文本模型',
      'settings.localVisionModel': '本地视觉模型',
      'settings.cloudEndpoint': '服务地址',
      'settings.cloudModel': '云端模型名',
      'settings.cloudVisionModel': '云端视觉模型',
      'settings.cloudApiKey': 'API Key',
      'settings.inferenceTimeout': '单次推理超时（秒）',
      'settings.inferenceTimeoutDesc': '本地模型较慢时可适当增加',
      'settings.apiTimeout': '整次请求超时（秒）',
      'settings.apiTimeoutDesc': '应高于单次推理超时，OCR 可能包含多次调用',
      'settings.sameModelPlaceholder': '留空则使用同一模型',
      'settings.keepKeyPlaceholder': '留空则保持不变',
      'settings.keySavedPlaceholder': '已保存，留空则保持不变',
      'settings.keyEnterPlaceholder': '请输入 API Key',
      'settings.shortcuts': '快捷键',
      'settings.wake': '唤出 / 隐藏',
      'settings.toggleRenderMode': '切换渲染模式',
      'settings.about': '关于',
      'settings.loadError': '无法加载设置',
      'settings.saving': '保存中...',
      'settings.saved': '已保存',
      'settings.detecting': '检测中...',
      'settings.languageSaved': '已切换',
      'settings.dataTitle': '数据',
      'settings.backupData': '完整备份',
      'settings.backupDataDesc': '导出或导入历史、运行日志、预设和非敏感设置',
      'settings.historyData': '历史记录',
      'settings.historyDataDesc': '导出、导入或清空转换历史',
      'settings.runLogData': '运行日志',
      'settings.runLogDataDesc': '导出、导入或清空每次 Agent / OCR / 补全运行详情',
      'settings.presetData': '自定义预设',
      'settings.presetDataDesc': '独立导出或导入用户预设，内置预设不受影响',
      'settings.exportAll': '导出全部',
      'settings.importAll': '导入全部',
      'settings.exportHistory': '导出历史',
      'settings.importHistory': '导入历史',
      'settings.clearHistory': '清空历史',
      'settings.exportRuns': '导出日志',
      'settings.importRuns': '导入日志',
      'settings.clearRuns': '清空日志',
      'settings.exportPresets': '导出预设',
      'settings.importPresets': '导入预设',
      'settings.exported': '已导出',
      'settings.imported': '已导入',
      'settings.cleared': '已清空 {count} 条历史',
      'settings.runsCleared': '已清空 {count} 条运行日志',
      'settings.importFailed': '导入失败',
      'settings.clearConfirm': '确定要清空全部历史记录吗？此操作不可撤销。',
      'settings.clearRunsConfirm': '确定要清空全部运行日志吗？此操作不可撤销。',
      'status.ready': 'Ready',
      'status.starting': 'API 启动中…',
      'status.noApi': 'No API',
      'status.error': 'Error',
      'status.offline': 'Offline',
      'status.online': 'Online',
      'status.partialReady': '文本可用 · OCR 缺模型',
      'status.missingModel': '模型缺失',
      'status.notConfigured': '未配置',
      'status.notRunning': '未连接',
      'insert.fallbackCopied': '浏览器模式已复制；桌面端可直接键入',
      'insert.failed': '插入失败，已复制到剪贴板'
    },
    en: {
      'tab.complete': 'Complete',
      'tab.shorthand': 'Presets',
      'tab.history': 'History',
      'tab.settings': 'Settings',
      'nl.placeholder': 'Describe a formula… e.g. double integral of f(x,y) over D',
      'nl.hint': 'Transcription and typesetting only; no solving. Review before adoption.',
      'intent.waiting': 'Waiting',
      'intent.processing': 'Processing…',
      'intent.unknown': 'unknown',
      'result.renderMode': 'Render mode:',
      'result.pureLatexMode': 'LaTeX',
      'result.press': 'Press',
      'result.toggleMode': 'to switch',
      'result.renderPreview': 'Rendered preview',
      'result.latexStructure': 'Plain LaTeX structure',
      'result.latexSource': 'LaTeX source',
      'result.valid': '✓ Syntax valid',
      'result.invalid': '✗ Validation failed',
      'result.clarificationRequired': 'Clarification needed',
      'result.transcriptionConstraints': 'Transcription constraints {verdict}',
      'result.sourceEdited': 'The input changed while this result was being generated. Generate again before adopting it.',
      'result.sourceModel': '🤖 model',
      'result.sourceAgent': '🧭 TeXada Agent',
      'result.sourceShorthand': '⚡ shorthand',
      'result.agentTrace': 'Agent execution trace',
      'result.agentTraceCount': '{steps} steps · {tools} tool calls · {changes} semantic edits',
      'result.ocrResult': 'OCR result',
      'result.completionResult': 'Completion result',
      'action.copySource': 'Copy source',
      'action.copyMarkdown': 'Copy Markdown',
      'action.copyClose': 'Copy and close',
      'action.retry': 'Regenerate',
      'action.copyResult': 'Copy result',
      'action.save': 'Save',
      'ocr.dropText': 'Drop an image or paste a screenshot',
      'ocr.dropHint': 'Click to choose · Cmd+V to paste a clipboard image',
      'ocr.dropHintMac': 'Click to choose · Cmd+V to paste a clipboard image',
      'ocr.dropHintWin': 'Click to choose · Ctrl+V to paste a clipboard image',
      'ocr.chooseAnother': 'Recognize another',
      'ocr.processing': 'Recognizing… {seconds}s',
      'ocr.failed': 'Recognition failed. Try again',
      'ocr.unsupportedType': 'Unsupported image type',
      'ocr.tooLarge': 'Image is too large. Use an image under {limit} MB',
      'complete.placeholder': 'Enter partial LaTeX… e.g. \\\\sum_{i=1}^{',
      'complete.hint': 'Enter to complete · Tab accept · Esc dismiss',
      'complete.prefixBlocked': 'The completion rewrote existing input and was not saved to result history.',
      'complete.notCommitted': 'This candidate was not committed or saved to result history.',
      'complete.viewRun': 'View this run',
      'runs.notCommitted': 'Not committed',
      'matrix.title': 'Matrix presets',
      'matrix.parameters': 'Matrix parameters',
      'matrix.kind': 'Type',
      'matrix.tridiagonal': 'Tridiagonal matrix',
      'matrix.general': 'General matrix',
      'matrix.identity': 'Identity matrix',
      'matrix.zero': 'Zero matrix',
      'matrix.diagonalMatrix': 'Diagonal matrix',
      'matrix.upperTriangular': 'Upper triangular matrix',
      'matrix.lowerTriangular': 'Lower triangular matrix',
      'matrix.searchTypes': 'Matching matrix types',
      'matrix.order': 'Order',
      'matrix.rows': 'Rows',
      'matrix.columns': 'Columns',
      'matrix.element': 'Element symbol',
      'matrix.diagonal': 'Main diagonal',
      'matrix.upper': 'Upper diagonal',
      'matrix.lower': 'Lower diagonal',
      'matrix.bracket': 'Brackets',
      'matrix.noBracket': 'No brackets',
      'matrix.display': 'Display',
      'matrix.expanded': 'Fully expanded',
      'matrix.compact': 'Abbreviated',
      'matrix.indexStart': 'Index origin',
      'matrix.help': 'Use positive integers or single letters. Symbolic dimensions use abbreviated display. Full expansion supports up to 20×20.',
      'matrix.generate': 'Generate matrix',
      'matrix.generating': 'Generating matrix…',
      'matrix.generated': 'Generated. Check the structure before use.',
      'matrix.constraints': 'Structure check {verdict}',
      'matrix.MATCH': 'matches recognized constraints',
      'matrix.DIFFERENT': 'differs from request',
      'matrix.UNSUPPORTED': 'structure check unsupported',
      'matrix.NOT_CHECKED': 'request not checked',
      'matrix.insert': 'Insert matrix',
      'matrix.source': 'LaTeX source',
      'shorthand.keyPlaceholder': 'Preset key…',
      'shorthand.valuePlaceholder': 'LaTeX preset…',
      'shorthand.add': 'Add preset',
      'shorthand.search': 'Search presets…',
      'shorthand.loadError': 'Unable to load snippets',
      'shorthand.noMatch': 'No matching presets',
      'shorthand.emptyCustom': 'No custom presets yet',
      'shorthand.fillRequired': 'Enter both a preset key and LaTeX',
      'shorthand.saving': 'Saving...',
      'shorthand.saved': 'Saved',
      'shorthand.deleting': 'Deleting...',
      'shorthand.deleted': 'Deleted',
      'shorthand.deleteTitle': 'Delete preset',
      'shorthand.insertTitle': 'Click to type the preset formula at the cursor',
      'shorthand.use': 'Use',
      'shorthand.copyLatex': 'Copy LaTeX',
      'shorthand.copyMarkdown': 'Copy Markdown',
      'shorthand.copied': 'Copied',
      'history.search': 'Search history input or LaTeX…',
      'history.resultsView': 'Results',
      'history.runsView': 'Run logs',
      'history.empty': 'No history yet',
      'history.loading': 'Loading history…',
      'history.loadError': 'Unable to load history',
      'history.refresh': 'Refresh history',
      'history.view': 'View',
      'history.viewTitle': 'Click to view this history result',
      'history.filterAll': 'All',
      'history.filterNl': 'Natural',
      'history.filterCompletion': 'Complete',
      'history.filterOcr': 'OCR',
      'history.reuseInput': 'Reuse input',
      'history.copyLatex': 'Copy LaTeX',
      'history.copyMarkdown': 'Copy Markdown',
      'history.type.nl': 'Natural',
      'history.type.matrix': 'Matrix',
      'history.type.completion': 'Completion',
      'history.type.ocr': 'OCR',
      'history.type.text': 'Text',
      'history.reuseNl': 'Filled natural language input',
      'history.reuseMatrix': 'Matrix parameters restored',
      'history.invalidMatrix': 'Matrix parameters could not be restored. Enter them again.',
      'history.reuseCompletion': 'Filled completion input',
      'history.restored': 'Opened history result',
      'history.previewTitle': 'History formula preview',
      'history.closePreview': 'Close preview',
      'history.snapshotNote': 'Read-only snapshot: no regeneration or editor changes. Saved syntax status does not establish mathematical correctness.',
      'history.originalInput': 'Saved input',
      'history.source': 'Full LaTeX source',
      'history.renderUnavailable': 'This formula could not be rendered. Its full source is preserved for inspection and copying.',
      'runs.search': 'Search run ID, input, model, or error…',
      'runs.operationAll': 'All runs',
      'runs.statusAll': 'All statuses',
      'runs.success': 'Success',
      'runs.error': 'Failed',
      'runs.empty': 'No run logs yet',
      'runs.loading': 'Loading run logs…',
      'runs.loadError': 'Unable to load run logs',
      'runs.refresh': 'Refresh run logs',
      'runs.detailLoadError': 'Unable to load run detail',
      'runs.loadingDetail': 'Loading run detail…',
      'runs.loadMore': 'Load more',
      'runs.tools': '{count} tools',
      'runs.tokens': '{count} tokens',
      'runs.trace': 'Execution trace',
      'settings.interface': 'Interface',
      'settings.language': 'Language',
      'settings.zoom': 'Interface zoom',
      'settings.zoomIn': 'Zoom in',
      'settings.zoomOut': 'Zoom out',
      'settings.zoomReset': 'Reset zoom',
      'settings.backendTitle': 'Backend',
      'settings.textModel': 'Text model',
      'settings.modelName': 'Model name',
      'settings.sameEndpointPlaceholder': 'Leave blank to use the text service address',
      'settings.ocrConnectionNote': 'Leave the OCR address blank to use the text service. A different service requires its own API key and model name.',
      'settings.ocrKeyEnterPlaceholder': 'Same service: use text key; different service: enter OCR key',
      'settings.ocrModel': 'OCR model',
      'settings.sharedModelNote': 'Text and OCR currently share one built-in model. The runtime manages it; no model names are needed.',
      'settings.advanced': 'Advanced settings',
      'settings.saveBackendFirst': 'Save to apply the current backend settings.',
      'settings.builtinBackend': 'Built-in llama-server',
      'settings.ollamaBackend': 'Local Ollama',
      'settings.apiAddress': 'API address',
      'settings.apiDesc': 'TeXada FastAPI service address',
      'settings.backend': 'Model backend',
      'settings.llamaHost': 'llama-server address',
      'settings.llamaHostDesc': 'Built-in local service; default http://127.0.0.1:8080',
      'settings.llamaHostPlaceholder': 'http://127.0.0.1:8080',
      'settings.llamaBinary': 'llama-server executable',
      'settings.llamaBinaryDesc': 'Leave blank to use the bundled runtime',
      'settings.llamaModelsDir': 'Model directory',
      'settings.llamaModelsDirDesc': 'Leave blank to use ~/.texada/models',
      'settings.llamaServiceTitle': 'Local inference service (llama-server)',
      'settings.hfMirror': 'Download models via hf-mirror.com',
      'settings.llamaStatus': 'Service status',
      'action.llamaStart': 'Start',
      'action.llamaStop': 'Stop',
      'action.llamaPull': 'Download model',
      'status.missingBinary': 'llama-server executable not found',
      'status.downloading': 'Downloading model files…',
      'status.stopped': 'Service stopped',
      'llama.starting': 'Loading model…',
      'llama.stopping': 'Stopping service…',
      'llama.unavailable': 'Model unavailable',
      'llama.startFailed': 'Startup failed',
      'llama.stopFailed': 'Stop failed',
      'llama.pullFailed': 'Download failed',
      'llama.pullDone': 'Model download complete',
      'llama.pullInterrupted': 'Download interrupted. Click Download model to retry or resume.',
      'llama.pullProgress': '{file}: {percent}% · {received}/{total} MB{speed}',
      'llama.pullSpeed': '{rate} MB/s',
      'llama.pullEta': 'ETA {minutes} min',
      'llama.pullEtaSoon': 'almost done',
      'settings.ollamaHost': 'Ollama address',
      'settings.ollamaHostDesc': 'Default http://localhost:11434; any port is allowed',
      'settings.ollamaHostPlaceholder': 'e.g. http://localhost:11435',
      'settings.localTextModel': 'Local text model',
      'settings.localVisionModel': 'Local vision model',
      'settings.cloudEndpoint': 'Service address',
      'settings.cloudModel': 'Cloud model',
      'settings.cloudVisionModel': 'Cloud vision model',
      'settings.cloudApiKey': 'API key',
      'settings.inferenceTimeout': 'Inference timeout (seconds)',
      'settings.inferenceTimeoutDesc': 'Increase this for slower local models',
      'settings.apiTimeout': 'Request timeout (seconds)',
      'settings.apiTimeoutDesc': 'Keep this above inference timeout; OCR can make multiple calls',
      'settings.sameModelPlaceholder': 'Leave blank to use the same model',
      'settings.keepKeyPlaceholder': 'Leave blank to keep unchanged',
      'settings.keySavedPlaceholder': 'Saved; leave blank to keep unchanged',
      'settings.keyEnterPlaceholder': 'Enter API key',
      'settings.shortcuts': 'Shortcuts',
      'settings.wake': 'Show / hide',
      'settings.toggleRenderMode': 'Toggle render mode',
      'settings.about': 'About',
      'settings.loadError': 'Unable to load settings',
      'settings.saving': 'Saving...',
      'settings.saved': 'Saved',
      'settings.detecting': 'Detecting...',
      'settings.languageSaved': 'Changed',
      'settings.dataTitle': 'Data',
      'settings.backupData': 'Full backup',
      'settings.backupDataDesc': 'Export or import history, run logs, presets, and non-sensitive settings',
      'settings.historyData': 'History',
      'settings.historyDataDesc': 'Export, import, or clear conversion history',
      'settings.runLogData': 'Run logs',
      'settings.runLogDataDesc': 'Export, import, or clear Agent, OCR, and completion run details',
      'settings.presetData': 'Custom presets',
      'settings.presetDataDesc': 'Export or import user presets without changing built-ins',
      'settings.exportAll': 'Export all',
      'settings.importAll': 'Import all',
      'settings.exportHistory': 'Export history',
      'settings.importHistory': 'Import history',
      'settings.clearHistory': 'Clear history',
      'settings.exportRuns': 'Export logs',
      'settings.importRuns': 'Import logs',
      'settings.clearRuns': 'Clear logs',
      'settings.exportPresets': 'Export presets',
      'settings.importPresets': 'Import presets',
      'settings.exported': 'Exported',
      'settings.imported': 'Imported',
      'settings.cleared': 'Cleared {count} history records',
      'settings.runsCleared': 'Cleared {count} run logs',
      'settings.importFailed': 'Import failed',
      'settings.clearConfirm': 'Clear all history? This cannot be undone.',
      'settings.clearRunsConfirm': 'Clear all run logs? This cannot be undone.',
      'status.ready': 'Ready',
      'status.starting': 'Starting API…',
      'status.noApi': 'No API',
      'status.error': 'Error',
      'status.offline': 'Offline',
      'status.online': 'Online',
      'status.partialReady': 'Text ready · OCR missing',
      'status.missingModel': 'Model missing',
      'status.notConfigured': 'Not configured',
      'status.notRunning': 'Disconnected',
      'insert.fallbackCopied': 'Copied in browser mode; desktop mode types directly',
      'insert.failed': 'Insert failed; copied to clipboard'
    }
  };

  // ── DOM refs ──
  const els = {
    nlInput: document.getElementById('nl-input'),
    nlIntent: document.getElementById('nl-intent'),
    nlProcessing: document.getElementById('nl-processing'),
    nlResult: document.getElementById('nl-result'),
    renderPreview: document.getElementById('render-preview'),
    latexPreview: document.getElementById('latex-preview'),
    latexCode: document.getElementById('latex-code'),
    markdownCode: document.getElementById('markdown-code'),
    resultValid: document.getElementById('result-valid'),
    resultSource: document.getElementById('result-source'),
    agentTrace: document.getElementById('agent-trace'),
    agentTraceSummary: document.getElementById('agent-trace-summary'),
    agentTraceList: document.getElementById('agent-trace-list'),
    katexSection: document.getElementById('katex-result-section'),
    latexSection: document.getElementById('latex-result-section'),
    statusDot: document.getElementById('status-dot'),
    tabBar: document.getElementById('tab-bar'),
    matrixForm: document.getElementById('matrix-form'),
    matrixStatus: document.getElementById('matrix-status'),
    matrixResult: document.getElementById('matrix-result'),
    matrixRowsLabel: document.getElementById('matrix-rows-label'),
    generateMatrixBtn: document.getElementById('btn-generate-matrix'),
    shorthandGrid: document.getElementById('shorthand-grid'),
    shorthandSearch: document.getElementById('shorthand-search'),
    matrixSearchResults: document.getElementById('matrix-search-results'),
    shorthandKeyInput: document.getElementById('shorthand-key-input'),
    shorthandValueInput: document.getElementById('shorthand-value-input'),
    shorthandSaveStatus: document.getElementById('shorthand-save-status'),
    historyList: document.getElementById('history-list'),
    historyPreview: document.getElementById('history-preview'),
    historySearch: document.getElementById('history-search'),
    historyFilter: document.getElementById('history-filter'),
    historyViewSwitch: document.getElementById('history-view-switch'),
    historyResultsPanel: document.getElementById('history-results-panel'),
    refreshHistoryBtn: document.getElementById('btn-refresh-history'),
    runLogsPanel: document.getElementById('run-logs-panel'),
    runLogList: document.getElementById('run-log-list'),
    runLogSearch: document.getElementById('run-log-search'),
    runLogOperation: document.getElementById('run-log-operation'),
    runLogStatus: document.getElementById('run-log-status'),
    refreshRunsBtn: document.getElementById('btn-refresh-runs'),
    loadMoreRunsBtn: document.getElementById('btn-load-more-runs'),
    ocrTab: document.getElementById('tab-ocr'),
    ocrDrop: document.getElementById('ocr-drop'),
    ocrFileInput: document.getElementById('ocr-file-input'),
    ocrPreview: document.getElementById('ocr-preview'),
    ocrThumb: document.getElementById('ocr-thumb'),
    ocrFilename: document.getElementById('ocr-filename'),
    ocrSize: document.getElementById('ocr-size'),
    ocrProcessing: document.getElementById('ocr-processing'),
    ocrStatus: document.getElementById('ocr-status'),
    ocrResult: document.getElementById('ocr-result'),
    completeInput: document.getElementById('complete-input'),
    completeProcessing: document.getElementById('complete-processing'),
    completeGhost: document.getElementById('complete-ghost'),
    completeResult: document.getElementById('complete-result'),
    backendSelect: document.getElementById('backend-select'),
    ollamaHostInput: document.getElementById('ollama-host-input'),
    localModelInput: document.getElementById('local-model-input'),
    localVisionModelInput: document.getElementById('local-vision-model-input'),
    openaiEndpointInput: document.getElementById('openai-endpoint-input'),
    openaiModelInput: document.getElementById('openai-model-input'),
    openaiVisionModelInput: document.getElementById('openai-vision-model-input'),
    openaiVisionEndpointInput: document.getElementById('openai-vision-endpoint-input'),
    openaiVisionKeyInput: document.getElementById('openai-vision-key-input'),
    openaiKeyInput: document.getElementById('openai-key-input'),
    inferenceTimeoutInput: document.getElementById('inference-timeout-input'),
    apiTimeoutInput: document.getElementById('api-timeout-input'),
    backendSaveStatus: document.getElementById('backend-save-status'),
    llamaHostInput: document.getElementById('llama-host-input'),
    llamaBinaryInput: document.getElementById('llama-binary-input'),
    llamaModelsDirInput: document.getElementById('llama-models-dir-input'),
    llamaServiceSection: document.getElementById('llama-service-section'),
    hfMirrorInput: document.getElementById('hf-mirror-input'),
    llamaStatusText: document.getElementById('llama-status-text'),
    btnLlamaStart: document.getElementById('btn-llama-start'),
    btnLlamaStop: document.getElementById('btn-llama-stop'),
    btnLlamaPull: document.getElementById('btn-llama-pull'),
    llamaPullProgress: document.getElementById('llama-pull-progress'),
    llamaPullTrack: document.getElementById('llama-pull-track'),
    llamaPullFill: document.getElementById('llama-pull-fill'),
    uiLanguageSelect: document.getElementById('ui-language-select'),
    uiZoomInput: document.getElementById('ui-zoom-input'),
    uiZoomValue: document.getElementById('ui-zoom-value'),
    zoomInBtn: document.getElementById('btn-zoom-in'),
    zoomOutBtn: document.getElementById('btn-zoom-out'),
    zoomResetBtn: document.getElementById('btn-zoom-reset'),
    uiLanguageStatus: document.getElementById('ui-language-status'),
    apiBaseValue: document.getElementById('api-base-value'),
    exportBackupBtn: document.getElementById('btn-export-backup'),
    importBackupBtn: document.getElementById('btn-import-backup'),
    exportHistoryBtn: document.getElementById('btn-export-history'),
    importHistoryBtn: document.getElementById('btn-import-history'),
    clearHistoryBtn: document.getElementById('btn-clear-history'),
    exportRunsBtn: document.getElementById('btn-export-runs'),
    importRunsBtn: document.getElementById('btn-import-runs'),
    clearRunsBtn: document.getElementById('btn-clear-runs'),
    exportPresetsBtn: document.getElementById('btn-export-presets'),
    importPresetsBtn: document.getElementById('btn-import-presets'),
    dataImportInput: document.getElementById('data-import-input'),
    dataActionStatus: document.getElementById('data-action-status'),
  };

  // ── Helpers ──
  function $(sel) { return document.querySelector(sel); }
  function $$(sel) { return document.querySelectorAll(sel); }

  function isMacPlatform() {
    return /Mac|iPhone|iPad|iPod/.test(navigator.platform || '');
  }

  function normalizeLanguage(value) {
    return value === 'zh' ? 'zh' : 'en';
  }

  function normalizeZoom(value) {
    const zoom = Number(value);
    if (!Number.isFinite(zoom)) return 1.0;
    return Math.min(MAX_UI_ZOOM, Math.max(MIN_UI_ZOOM, Math.round(zoom * 10) / 10));
  }

  function t(key, values = {}) {
    const raw = (I18N[uiLanguage] && I18N[uiLanguage][key]) || I18N.en[key] || key;
    return raw.replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ''));
  }

  function applyLanguage() {
    document.documentElement.lang = uiLanguage === 'en' ? 'en' : 'zh-CN';
    document.querySelectorAll('[data-i18n]').forEach(el => {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
      el.placeholder = t(el.dataset.i18nPlaceholder);
    });
    document.querySelectorAll('[data-i18n-title]').forEach(el => {
      el.title = t(el.dataset.i18nTitle);
      if (el.hasAttribute('aria-label')) el.setAttribute('aria-label', el.title);
    });
    if (els.uiLanguageSelect) els.uiLanguageSelect.value = uiLanguage;
    updateZoomControl();
    if (els.apiBaseValue && ['检测中...', 'Detecting...'].includes(els.apiBaseValue.textContent)) {
      els.apiBaseValue.textContent = t('settings.detecting');
    }
    applyPlatformLabels();
    for (const panel of resultReviews.values()) panel.redraw();
    if (!lastResult && !isProcessing) setIntent('🔍', t('intent.waiting'));
    if (currentTab === 'history') {
      if (historyView === 'runs' && runLogData.length) renderRunLogs(runLogData);
      if (historyView === 'results' && historyData.length) renderHistory(historyData);
    }
  }

  function applyPlatformLabels() {
    const isMac = isMacPlatform();
    const shortcuts = {
      wake: isMac ? '⌥⌘T' : 'Ctrl+Alt+T',
      mode: isMac ? '⌘K' : 'Ctrl+K',
    };
    document.querySelectorAll('[data-shortcut]').forEach(el => {
      const value = shortcuts[el.dataset.shortcut];
      if (value) el.textContent = value;
    });
    document.querySelectorAll('[data-i18n="ocr.dropHint"]').forEach(el => {
      el.textContent = t(isMac ? 'ocr.dropHintMac' : 'ocr.dropHintWin');
    });
  }

  function isEditableTarget(target) {
    if (!target || target === document || target === window) return false;
    if (target.isContentEditable) return true;
    const editable = target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="searchbox"]');
    return !!editable && !editable.disabled;
  }

  function isTextEntryEvent(e) {
    if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return true;
    if (typeof e.composedPath !== 'function') return false;
    return e.composedPath().some(node => isEditableTarget(node));
  }

  function isImeComposing(e) {
    return isComposingText || e.isComposing || e.keyCode === 229;
  }

  function isWindowDragBlocked(target) {
    return !!target?.closest?.([
      'button',
      'input',
      'select',
      'textarea',
      'a',
      'label',
      '[contenteditable="true"]',
      '.tab-item',
      '.mode-opt',
      '.action-btn',
      '.formula-click-target',
      '.drop-zone',
      '.shorthand-card',
      '.history-item',
      '.search-box',
      '.setting-control',
      '.zoom-control',
      '.latex-source',
      '.ocr-preview',
      '.human-review',
    ].join(', '));
  }

  function bindWindowDrag() {
    const dragSurface = document.getElementById('app');
    if (!dragSurface) return;
    const startDrag = () => {
      if (!isTauri) return;
      try {
        const currentWindow = window.__TAURI__?.window?.getCurrentWindow?.();
        if (currentWindow?.startDragging) {
          currentWindow.startDragging().catch(() => invoke('start_dragging').catch(() => {}));
          return;
        }
      } catch (_) {
        // Fall through to the Rust command wrapper below.
      }
      invoke('start_dragging').catch(() => {});
    };
    dragSurface.addEventListener('mousedown', e => {
      if (e.button !== 0 || e.detail > 1 || isWindowDragBlocked(e.target)) return;
      startDrag();
    });
  }

  function updateAppVisualSize() {
    const app = document.getElementById('app');
    if (!app) return;
    const viewportWidth = window.innerWidth || 560;
    const viewportHeight = window.innerHeight || 600;
    const visualWidth = Math.max(0, viewportWidth - WINDOW_INSET_PX * 2);
    const visualHeight = Math.max(0, viewportHeight - WINDOW_INSET_PX * 2);
    app.style.width = `${visualWidth / uiZoom}px`;
    app.style.height = `${visualHeight / uiZoom}px`;
  }

  function updateZoomControl() {
    const percent = Math.round(uiZoom * 100);
    if (els.uiZoomInput) els.uiZoomInput.value = String(percent);
    if (els.uiZoomValue) els.uiZoomValue.textContent = `${percent}%`;
  }

  function applyZoom() {
    document.documentElement.style.setProperty('--ui-zoom', String(uiZoom));
    updateZoomControl();
    updateAppVisualSize();
    localStorage.setItem('texada-ui-zoom', String(uiZoom));
  }

  function setZoom(value, persist = false) {
    uiZoom = normalizeZoom(value);
    applyZoom();
    if (persist) persistUiSettings();
  }

  function adjustZoom(delta) {
    setZoom(uiZoom + delta, true);
  }

  function setIntent(icon, message) {
    els.nlIntent.textContent = '';
    const iconEl = document.createElement('span');
    iconEl.className = 'intent-icon';
    iconEl.textContent = icon;
    els.nlIntent.append(iconEl, ' ' + message);
  }

  function backendStatusText(info) {
    if (!info) return t('status.offline');
    if (info.backend === 'llama_server') {
      if (info.status === 'starting') return t('llama.starting');
      if (['ready', 'ok', 'model_unavailable', 'error'].includes(info.status) && !llamaReady(info)) {
        return t('llama.unavailable');
      }
      if (info.status === 'partial_ready') return info.message || t('llama.unavailable');
    }
    if (info.status === 'unverified' || info.status === 'inference_failed') return info.message;
    if (info.status === 'partial_ready' && info.backend === 'ollama') return info.message;
    if (info.status === 'stopped') return t('status.stopped');
    if (info.status === 'missing_binary') return t('status.missingBinary');
    if (info.status === 'partial_ready') return t('status.partialReady');
    if (info.status === 'missing_model') return t('status.missingModel');
    if (info.status === 'not_configured') return t('status.notConfigured');
    if (info.status === 'not_running') return t('status.notRunning');
    if (info.status === 'ready' || info.status === 'ok') {
      return info.model || t('status.ready');
    }
    return info.message || info.status || t('status.error');
  }

  function llamaReady(info) {
    return info.status === 'ready' && info.ready === true && info.service_reachable === true;
  }

  function displayBackendStatus(info) {
    isLlamaBackend = info.backend === 'llama_server';
    const online = isLlamaBackend
      ? llamaReady(info)
      : info.ready ?? (info.status === 'ok' || info.status === 'ready');
    setStatus(online, backendStatusText(info), info.status, info);
    if (isLlamaBackend) renderLlamaStatus(info);
  }

  function backendStatusTitle(info) {
    if (!info) return '';
    const parts = [];
    if (info.endpoint) parts.push(`Endpoint: ${info.endpoint}`);
    if (info.vision_endpoint && info.vision_endpoint !== info.endpoint) parts.push(`OCR endpoint: ${info.vision_endpoint}`);
    if (info.model) parts.push(`Text: ${info.model}`);
    if (info.vision) parts.push(`Vision: ${info.vision}`);
    if (info.missing_models && info.missing_models.length) {
      parts.push(`Missing: ${info.missing_models.join(', ')}`);
    }
    if (info.message) parts.push(info.message);
    if (info.next_action) parts.push(`Next: ${info.next_action}`);
    return parts.join('\n');
  }

  function setStatus(online, text, state = '', details = null) {
    const dot = els.statusDot.querySelector('.dot');
    const span = els.statusDot.querySelector('span');
    dot.className = 'dot';
    if (!online && state !== 'starting') dot.classList.add('offline');
    if (state === 'starting' || state === 'unverified' || (online && state === 'partial_ready')) {
      dot.classList.add('warning');
    }
    span.textContent = text || (online ? t('status.online') : t('status.offline'));
    els.statusDot.title = backendStatusTitle(details);
  }

  async function apiJson(path, options = {}) {
    const method = options.method || 'GET';
    const body = options.body;

    if (isTauri) {
      return await invoke('api_json', {
        method,
        path,
        body: body === undefined ? null : body,
      });
    }

    const fetchOptions = { method };
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer = null;
    if (controller) {
      fetchOptions.signal = controller.signal;
      timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    }
    if (body !== undefined) {
      fetchOptions.headers = { 'Content-Type': 'application/json' };
      fetchOptions.body = JSON.stringify(body);
    }
    try {
      const res = await fetch(`${API_BASE}${path}`, fetchOptions);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const detail = Array.isArray(data.detail)
          ? data.detail.map(item => `${item.loc?.slice(1).join('.') || ''} — ${item.msg || ''}`).join('\n')
          : data.detail;
        const error = new Error(detail || `HTTP ${res.status}`);
        error.status = res.status;
        throw error;
      }
      return data;
    } catch (e) {
      if (e && e.name === 'AbortError') {
        throw new Error(`请求超时（${Math.round(requestTimeoutMs / 1000)}s）`);
      }
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function loadRuntimeConfig() {
    if (els.apiBaseValue) els.apiBaseValue.textContent = API_BASE;
    try {
      const cfg = await apiJson('/api/runtime');
      runtimeConfig = {
        maxOcrBytes: Number(cfg.max_ocr_bytes) || null,
        allowedImageTypes: new Set(cfg.allowed_image_mime_types || []),
      };
      requestTimeoutMs = Number(cfg.request_timeout_ms) || DEFAULT_REQUEST_TIMEOUT_MS;
      if (els.apiBaseValue) els.apiBaseValue.textContent = cfg.api_base_url || API_BASE;
    } catch (e) {
      runtimeConfig = { maxOcrBytes: null, allowedImageTypes: new Set() };
    }
  }

  async function checkBackend({ starting = false, llama = false } = {}) {
    if (backendControlsBusy) return true;
    // A delayed probe must not undo a newer check, Start, Stop or settings save.
    const request = {};
    pendingStatus = request;
    try {
      const info = llama ? await apiLlamaJson('/api/llama/status')
        : isTauri ? await invoke('get_status') : await apiJson('/api/status');
      if (!info?.status) throw new Error('Missing backend status');
      if (request === pendingStatus) displayBackendStatus(info);
      // The API has started even if inference remains unverified or failed.
      return true;
    } catch (e) {
      if (request !== pendingStatus) return true;
      setStatus(false, t(starting ? 'status.starting' : 'status.noApi'), starting ? 'starting' : '');
      if (isLlamaBackend || llama) renderLlamaStatus(null);
      return false;
    } finally {
      if (request === pendingStatus) pendingStatus = null;
    }
  }

  function pollLlamaStatus() {
    if (!isLlamaBackend || pendingStatus || backendStartupPromise || document.hidden || !document.hasFocus()) return;
    return checkBackend();
  }

  function waitForBackendStartup() {
    if (backendStartupPromise) return backendStartupPromise;
    backendStartupPromise = (async () => {
      setStatus(false, t('status.starting'), 'starting');
      const deadline = Date.now() + BACKEND_STARTUP_WAIT_MS;
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, BACKEND_STARTUP_POLL_MS));
        if (await checkBackend({ starting: true })) {
          await loadRuntimeConfig();
          return true;
        }
      }
      setStatus(false, t('status.noApi'));
      return false;
    })().finally(() => {
      backendStartupPromise = null;
    });
    return backendStartupPromise;
  }

  // ── Tabs ──
  function switchTab(tab) {
    hideInlineGhost();
    currentTab = tab;
    $$('.tab-item').forEach(item => {
      const selected = item.dataset.tab === tab;
      item.classList.toggle('active', selected);
      item.setAttribute('aria-selected', String(selected));
      item.tabIndex = selected ? 0 : -1;
    });
    $$('.tab-content').forEach(panel => {
      const selected = panel.id === 'tab-' + tab;
      panel.classList.toggle('active', selected);
      panel.setAttribute('aria-hidden', String(!selected));
    });

    if (tab === 'shorthand') loadShorthands();
    if (tab === 'history') setHistoryView(historyView);
    if (tab === 'nl') setTimeout(() => els.nlInput.focus(), 50);
    if (tab === 'complete') setTimeout(() => els.completeInput.focus(), 50);
    if (tab === 'ocr') setupOcr();
    if (tab === 'settings') {
      loadUiSettings();
      loadBackendSettings();
    }
  }

  els.tabBar.addEventListener('click', e => {
    const item = e.target.closest('.tab-item');
    if (item) switchTab(item.dataset.tab);
  });
  els.tabBar.addEventListener('keydown', e => {
    const tabs = Array.from(els.tabBar.querySelectorAll('[role="tab"]'));
    const index = tabs.indexOf(document.activeElement);
    if (index < 0) return;
    let next = null;
    if (e.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
    if (e.key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length];
    if (e.key === 'Home') next = tabs[0];
    if (e.key === 'End') next = tabs[tabs.length - 1];
    if (!next) return;
    e.preventDefault();
    switchTab(next.dataset.tab);
    next.focus();
  });

  // ── API helpers ──
  async function apiConvert(text) {
    if (isTauri) {
      return await invoke('convert_text', { text, renderMode });
    }
    return await apiJson('/api/agent', {
      method: 'POST',
      body: { text, render_mode: renderMode },
    });
  }

  async function apiComplete(text) {
    if (isTauri) {
      return await invoke('complete_latex', { text, renderMode });
    }
    return await apiJson('/api/complete', {
      method: 'POST',
      body: { text, render_mode: renderMode },
    });
  }

  async function apiOcr(imageData) {
    if (isTauri) {
      return await invoke('convert_image', { image: imageData, renderMode });
    }
    const form = new FormData();
    form.append('image', new Blob([imageData], { type: 'image/png' }), 'upload.png');
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer = null;
    if (controller) timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    let res;
    try {
      res = await fetch(`${API_BASE}/api/ocr?render_mode=${encodeURIComponent(renderMode)}`, {
        method: 'POST',
        body: form,
        signal: controller ? controller.signal : undefined,
      });
    } catch (e) {
      if (e && e.name === 'AbortError') {
        throw new Error(`请求超时（${Math.round(requestTimeoutMs / 1000)}s）`);
      }
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.detail || `HTTP ${res.status}`);
    }
    return await res.json();
  }

  async function apiGetBackendSettings() {
    return await apiJson('/api/settings/backend');
  }

  async function apiSaveBackendSettings(payload) {
    return await apiJson('/api/settings/backend', {
      method: 'POST',
      body: payload,
    });
  }

  async function apiGetUiSettings() {
    return await apiJson('/api/settings/ui');
  }

  async function apiSaveUiSettings(settings) {
    return await apiJson('/api/settings/ui', {
      method: 'POST',
      body: settings,
    });
  }

  async function apiExportBackup() {
    return await apiJson('/api/export');
  }

  async function apiImportBackup(payload) {
    return await apiJson('/api/import', {
      method: 'POST',
      body: payload,
    });
  }

  async function apiExportHistory() {
    return await apiJson('/api/history/export');
  }

  async function apiImportHistory(payload) {
    return await apiJson('/api/history/import', {
      method: 'POST',
      body: payload,
    });
  }

  async function apiClearHistory() {
    return await apiJson('/api/history', { method: 'DELETE' });
  }

  async function apiExportRuns() {
    return await apiJson('/api/runs/export');
  }

  async function apiImportRuns(payload) {
    return await apiJson('/api/runs/import', {
      method: 'POST',
      body: payload,
    });
  }

  async function apiClearRuns() {
    return await apiJson('/api/runs', { method: 'DELETE' });
  }

  async function apiExportPresets() {
    return await apiJson('/api/shorthands/export');
  }

  async function apiImportPresets(payload) {
    return await apiJson('/api/shorthands/import', {
      method: 'POST',
      body: payload,
    });
  }

  async function apiAddShorthand(key, value) {
    return await apiJson('/api/shorthands', {
      method: 'POST',
      body: { key, value },
    });
  }

  async function apiDeleteShorthand(key) {
    return await apiJson(`/api/shorthands/${encodeURIComponent(key)}`, {
      method: 'DELETE',
    });
  }

  // ── NL Convert ──
  async function doConvert() {
    const text = els.nlInput.value.trim();
    if (!text || isProcessing) return;

    isProcessing = true;
    clearReview(els.nlResult);
    els.nlProcessing.classList.add('active');
    els.nlResult.style.display = 'none';
    setIntent('⏳', t('intent.processing'));

    try {
      const sourceRevision = nlSourceRevision();
      const res = await apiConvert(text);
      if (nlSourceRevision() !== sourceRevision) {
        res._reviewInputChanged = true;
        res._reviewBlocked = true;
      }
      lastResult = res;
      showResult(res);
      saveHistoryFallback({
        input_text: text,
        input_type: 'nl',
        latex: res.latex,
        intent: res.intent,
        source: res.source,
        render_mode: renderMode,
        valid: res.valid,
      }, res);
    } catch (e) {
      showError(String(e));
    } finally {
      isProcessing = false;
      els.nlProcessing.classList.remove('active');
      if (isLlamaBackend) checkBackend();
    }
  }

  function showResult(res) {
    if (res.stop_reason === 'source_clarification_required') {
      const clarification = (res.agent_trace || [])
        .flatMap(step => step.observations || [])
        .find(observation => observation.tool === 'source_clarification');
      showError(clarification?.output?.clarification || t('result.invalid'));
      setIntent('⚠️', t('result.clarificationRequired'));
      return;
    }
    // 如果之前被 showError 替换过，恢复原始结构
    if (els.nlResult.dataset.originalHtml) {
      els.nlResult.innerHTML = els.nlResult.dataset.originalHtml;
      delete els.nlResult.dataset.originalHtml;
      // 重新获取可能被销毁的子元素引用
      els.latexCode = document.getElementById('latex-code');
      els.markdownCode = document.getElementById('markdown-code');
      els.renderPreview = document.getElementById('render-preview');
      els.latexPreview = document.getElementById('latex-preview');
      els.resultValid = document.getElementById('result-valid');
      els.resultSource = document.getElementById('result-source');
      els.agentTrace = document.getElementById('agent-trace');
      els.agentTraceSummary = document.getElementById('agent-trace-summary');
      els.agentTraceList = document.getElementById('agent-trace-list');
      els.katexSection = document.getElementById('katex-result-section');
      els.latexSection = document.getElementById('latex-result-section');
    }
    els.nlResult.style.display = 'block';
    els.latexCode.textContent = res.latex;
    els.markdownCode.textContent = `$$${res.latex}$$`;

    els.resultValid.className = 'valid-badge ' + (res.valid ? 'ok' : 'err');
    els.resultValid.textContent = res.valid ? t('result.valid') : t('result.invalid');
    const sourceKind = res.source === 'shorthand' ? 'shorthand' : (res.source === 'agent' ? 'agent' : 'model');
    els.resultSource.className = `source-badge ${sourceKind}`;
    els.resultSource.textContent = sourceKind === 'shorthand'
      ? t('result.sourceShorthand')
      : (sourceKind === 'agent' ? t('result.sourceAgent') : t('result.sourceModel'));

    setIntent('∫', `${res.intent || t('intent.unknown')} · ${Number(res.latency_ms || 0).toFixed(1)}ms`);

    mountReview(els.nlResult, res);
    syncRenderModeOptions();
    updateRender();
    renderAgentTrace(res);
    bindNlResultButtons();
    bindModeOptions();
  }

  function agentTraceView(res) {
    const trace = Array.isArray(res.agent_trace) ? res.agent_trace : [];
    const stepToolNames = step => {
      const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
      if (calls.length) return calls.map(call => call.name).filter(Boolean);
      const observations = Array.isArray(step.observations) ? step.observations : [];
      return observations.map(observation => observation.tool).filter(Boolean);
    };
    const toolCount = trace.reduce(
      (count, step) => count + stepToolNames(step)
        .filter(name => name !== 'operator_drift_guard').length,
      0,
    );
    const changeCount = Number(res.semantic_diff?.change_count || 0);
    const summary = t('result.agentTraceCount', {
      steps: trace.length,
      tools: toolCount,
      changes: changeCount,
    });
    const rows = trace.map(step => {
      const observations = Array.isArray(step.observations) ? step.observations : [];
      const names = stepToolNames(step);
      const origin = String(step.origin || 'planner');
      const status = observations.some(observation => !observation.ok) ? 'error' : 'ok';
      let tools = names.length
        ? names.map(name => `<code>${escapeHtml(name)}</code>`).join('')
        : '<span class="agent-no-tool">final</span>';
      const checks = Array.isArray(step.matrix_constraints) ? step.matrix_constraints : [];
      if (checks.length || step.matrix_recognition) {
        const verdict = checks.find(check => check.revision === res.revision)?.verdict || 'NOT_CHECKED';
        tools += `<span class="matrix-constraint-status">${escapeHtml(t('matrix.constraints', { verdict: t(`matrix.${verdict}`) }))}</span>`;
      }
      const sourceChecks = Array.isArray(step.transcription_constraints) ? step.transcription_constraints : [];
      if (sourceChecks.length || step.transcription_recognition) {
        const verdict = sourceChecks.find(check => check.revision === res.revision)?.verdict || 'NOT_CHECKED';
        tools += `<span class="matrix-constraint-status">${escapeHtml(t('result.transcriptionConstraints', { verdict: t(`matrix.${verdict}`) }))}</span>`;
      }
      return `
        <div class="agent-step">
          <span class="agent-step-index">#${Number(step.step || 0)}</span>
          <span class="agent-step-origin" title="${escapeHtml(origin)}">${escapeHtml(origin)}</span>
          <span class="agent-step-tools">${tools}</span>
          <span class="agent-step-status ${status}">${status === 'ok' ? '✓' : '!'}</span>
        </div>`;
    }).join('');
    return { trace, summary, rows };
  }

  function inlineAgentTrace(res) {
    const view = agentTraceView(res);
    if (!view.trace.length) return '';
    return `
      <details class="agent-trace agent-trace-inline">
        <summary>
          <span>${t('result.agentTrace')}</span>
          <span class="agent-trace-summary">${escapeHtml(view.summary)}</span>
        </summary>
        <div class="agent-trace-list">${view.rows}</div>
      </details>`;
  }

  function renderAgentTrace(res) {
    if (!els.agentTrace || !els.agentTraceList || !els.agentTraceSummary) return;
    const view = agentTraceView(res);
    if (!view.trace.length) {
      els.agentTrace.style.display = 'none';
      return;
    }
    els.agentTrace.style.display = 'block';
    els.agentTraceSummary.textContent = view.summary;
    els.agentTraceList.innerHTML = view.rows;
  }

  function updateRender() {
    if (els.matrixResult._texadaResult) renderMatrixPreview(els.matrixResult._texadaResult);
    const result = els.nlResult._texadaResult || lastResult;
    if (!result) return;
    if (renderMode === 'katex') {
      els.katexSection.style.display = 'block';
      els.latexSection.style.display = 'none';
      renderKatexPreview(els.renderPreview, result.latex, result.katex_html);
    } else {
      els.katexSection.style.display = 'none';
      els.latexSection.style.display = 'block';
      els.latexPreview.innerHTML = highlightLatex(result.latex);
    }
  }

  function renderKatexPreview(target, latex, fallbackHtml = '', displayMode = true) {
    if (!target) return;
    target.dataset.renderState = 'source';
    if (window.katex) {
      try {
        target.innerHTML = '';
        window.katex.render(latex, target, {
          throwOnError: true,
          displayMode,
          strict: 'ignore',
          trust: false,
          maxExpand: 1000,
          // KaTeX array environments write local macros (e.g. \cr).
          // A fresh mutable copy also prevents user macros leaking between results.
          macros: { ...KATEX_MACROS },
        });
        target.dataset.renderState = 'rendered';
        return;
      } catch (e) {
        // Preserve a backend preview or safe source text; expose the fallback state.
      }
    }
    if (fallbackHtml) {
      target.innerHTML = fallbackHtml;
      if (target.querySelector('.katex') && !target.querySelector('.katex-error')) {
        target.dataset.renderState = 'fallback';
        return;
      }
    }
    target.textContent = latex;
  }

  function highlightLatex(latex) {
    // Simple syntax highlighting for pure latex view
    let html = latex
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/(\\[a-zA-Z]+)/g, '<span class="latex-structural">$1</span>')
      .replace(/([{}])/g, '<span class="latex-delimiter">$1</span>')
      .replace(/([～^])/g, '<span class="latex-operator">$1</span>');
    return html;
  }

  function showError(msg) {
    clearReview(els.nlResult);
    els.nlResult.style.display = 'block';
    // 保存原始结构（首次出错时）
    if (!els.nlResult.dataset.originalHtml) {
      els.nlResult.dataset.originalHtml = els.nlResult.innerHTML;
    }
    els.nlResult.innerHTML = `<div class="error-box" role="alert" aria-live="assertive" style="padding:16px"><span class="icon">⚠️</span><div>${escapeHtml(msg)}</div></div>`;
  }

  // ── Clipboard ──
  async function copyToClipboard(text) {
    if (isTauri) {
      await invoke('write_clipboard', { text });
    } else {
      await navigator.clipboard.writeText(text);
    }
  }

  async function copyMain() {
    const result = els.nlResult._texadaResult;
    if (!window.TeXadaReview.canAdopt(result)) return;
    await copyToClipboard(result.copy_text || result.latex);
    if (isTauri) await invoke('hide_window');
  }

  function formulaText(kind, result = lastResult) {
    if (!window.TeXadaReview.canAdopt(result)) return '';
    if (kind === 'markdown') return `$$${result.latex}$$`;
    if (kind === 'latex') return result.latex;
    return result.copy_text || result.latex;
  }

  function markdownFormula(latex) {
    const text = String(latex || '').trim();
    if ((text.startsWith('$$') && text.endsWith('$$')) ||
        (text.startsWith('\\[') && text.endsWith('\\]'))) {
      return text;
    }
    return `$$${latex}$$`;
  }

  function latexForRender(latex) {
    const text = String(latex || '').trim();
    if (text.startsWith('$$') && text.endsWith('$$')) {
      return text.slice(2, -2).trim();
    }
    if (text.startsWith('\\[') && text.endsWith('\\]')) {
      return text.slice(2, -2).trim();
    }
    return latex;
  }

  async function insertAtCursor(text) {
    if (!text) return;
    try {
      if (isTauri) {
        await invoke('insert_text_at_cursor', { text });
      } else {
        await copyToClipboard(text);
        setIntent('📋', t('insert.fallbackCopied'));
      }
    } catch (e) {
      await copyToClipboard(text);
      setIntent('📋', t('insert.failed'));
    }
  }

  function bindFormulaInsertHandlers(root = document) {
    root.querySelectorAll('.formula-click-target').forEach(target => {
      target.onclick = e => {
        if (e.target.closest('button')) return;
        const owner = target.closest('#nl-result, #ocr-result, #complete-result, #matrix-result');
        if (owner && !window.TeXadaReview.canAdopt(owner._texadaResult)) return;
        const text = target.dataset.insertText || formulaText(target.dataset.insertTarget, owner?._texadaResult || lastResult);
        insertAtCursor(text);
      };
    });
  }

  function updateReviewGate(root, result) {
    const allowed = window.TeXadaReview.canAdopt(result);
    root.querySelectorAll('#btn-copy-main, #btn-copy-src, #btn-copy-md, [data-copy-result], [data-insert-result]').forEach(button => {
      button.disabled = !allowed;
    });
    root.querySelectorAll('.formula-click-target').forEach(target => {
      target.classList.toggle('review-adoption-blocked', !allowed);
      target.setAttribute('aria-disabled', String(!allowed));
    });
  }

  function clearReview(root) {
    resultReviews.get(root)?.destroy();
    resultReviews.delete(root);
    root.querySelector('.human-review')?.remove();
    root.querySelector('.source-edited-notice')?.remove();
    delete root._texadaResult;
  }

  function mountReview(root, result) {
    clearReview(root);
    root._texadaResult = result;
    if (result._reviewInputChanged && !result.review) {
      const notice = document.createElement('p');
      notice.className = 'source-edited-notice';
      notice.dataset.i18n = 'result.sourceEdited';
      notice.textContent = t('result.sourceEdited');
      root.prepend(notice);
    }
    if (result.review) {
      const host = document.createElement('section');
      root.prepend(host);
      const panel = window.TeXadaReview.createPanel({
        document, host, review: result.review, apiBase: API_BASE, request: apiJson,
        language: () => uiLanguage,
        sourceEdited: result._reviewInputChanged === true,
        initialBlocked: result._reviewBlocked === true,
        renderLatex: (target, latex) => renderKatexPreview(target, latex),
        onChange: (review, { blocked, inputChanged }) => {
          result.review = review;
          result.committed = review.committed;
          result._reviewBlocked = blocked;
          result._reviewInputChanged = inputChanged;
          updateReviewGate(root, result);
        },
      });
      resultReviews.set(root, panel);
    }
    updateReviewGate(root, result);
  }

  function refreshResultLabels() {
    const result = els.nlResult._texadaResult;
    if (result) {
      els.resultValid.textContent = t(result.valid ? 'result.valid' : 'result.invalid');
      const kind = result.source === 'shorthand' ? 'Shorthand' : result.source === 'agent' ? 'Agent' : 'Model';
      els.resultSource.textContent = t(`result.source${kind}`);
      renderAgentTrace(result);
    }
    for (const root of [els.ocrResult, els.completeResult, els.matrixResult]) {
      const result = root._texadaResult;
      if (result) root.querySelector('.valid-badge').textContent = t(result.valid ? 'result.valid' : 'result.invalid');
    }
    const matrixVerdict = els.matrixResult.querySelector('[data-matrix-verdict]');
    if (matrixVerdict) {
      matrixVerdict.textContent = t('matrix.constraints', { verdict: t(`matrix.${matrixVerdict.dataset.matrixVerdict}`) });
    }
  }

  // ── Keyboard ──
  document.addEventListener('compositionstart', () => {
    isComposingText = true;
  }, true);

  document.addEventListener('compositionend', () => {
    isComposingText = false;
  }, true);

  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || isImeComposing(e)) return;

    // Esc → hide
    if (e.key === 'Escape') {
      e.preventDefault();
      if (isTauri) invoke('hide_window');
      return;
    }

    // Cmd/Ctrl + K → toggle render mode
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      toggleRenderMode();
      return;
    }

    // Cmd/Ctrl + plus/minus/0 → interface zoom
    if (e.metaKey || e.ctrlKey) {
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        adjustZoom(UI_ZOOM_STEP);
        return;
      }
      if (e.key === '-') {
        e.preventDefault();
        adjustZoom(-UI_ZOOM_STEP);
        return;
      }
      if (e.key === '0') {
        e.preventDefault();
        setZoom(1.0, true);
        return;
      }
    }

    // Number keys → switch tab
    if (!isTextEntryEvent(e) && !e.metaKey && !e.ctrlKey && !e.altKey && /^[1-6]$/.test(e.key)) {
      const tabs = ['nl', 'ocr', 'complete', 'shorthand', 'history', 'settings'];
      switchTab(tabs[parseInt(e.key) - 1]);
      return;
    }

    // Enter in input → submit (unless shift)
    const activeInput = document.activeElement;
    if (activeInput && activeInput.classList.contains('input-box')) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (currentTab === 'nl') doConvert();
        if (currentTab === 'complete') doComplete();
      }
    }
  });

  function toggleRenderMode() {
    renderMode = renderMode === 'katex' ? 'latex' : 'katex';
    syncRenderModeOptions();
    updateRender();
  }

  function syncRenderModeOptions() {
    $$('.mode-opt').forEach(m => {
      m.classList.toggle('active', m.dataset.mode === renderMode);
    });
  }

  function bindModeOptions() {
    $$('.mode-opt').forEach(m => {
      m.onclick = () => {
        renderMode = m.dataset.mode;
        syncRenderModeOptions();
        updateRender();
      };
    });
  }

  // ── Buttons ──
  function bindNlResultButtons() {
    const copyMainBtn = $('#btn-copy-main');
    const copySrcBtn = $('#btn-copy-src');
    const copyMdBtn = $('#btn-copy-md');
    const retryBtn = $('#btn-retry');
    if (copyMainBtn) copyMainBtn.onclick = copyMain;
    if (copySrcBtn) copySrcBtn.onclick = () => {
      const result = els.nlResult._texadaResult;
      if (window.TeXadaReview.canAdopt(result)) copyToClipboard(result.latex);
    };
    if (copyMdBtn) copyMdBtn.onclick = () => {
      const result = els.nlResult._texadaResult;
      if (window.TeXadaReview.canAdopt(result)) copyToClipboard(`$$${result.latex}$$`);
    };
    if (retryBtn) retryBtn.onclick = doConvert;
    bindFormulaInsertHandlers(els.nlResult);
  }

  bindModeOptions();
  bindNlResultButtons();
  bindWindowDrag();
  const nlSourceRevision = window.TeXadaReview.bindInputInvalidation(els.nlInput, () => resultReviews.get(els.nlResult));
  const completeSourceRevision = window.TeXadaReview.bindInputInvalidation(els.completeInput, () => resultReviews.get(els.completeResult));
  bindInlineCompletion();
  bindMatrixForm();

  if ($('#btn-save-backend')) {
    $('#btn-save-backend').addEventListener('click', saveBackendSettings);
  }
  if ($('#btn-llama-start')) {
    $('#btn-llama-start').addEventListener('click', () => changeLlamaService('start'));
  }
  if ($('#btn-llama-stop')) {
    $('#btn-llama-stop').addEventListener('click', () => changeLlamaService('stop'));
  }
  if ($('#btn-llama-pull')) {
    $('#btn-llama-pull').addEventListener('click', llamaPull);
  }
  if (els.backendSelect) {
    els.backendSelect.addEventListener('change', updateLlamaSectionVisibility);
  }
  for (const input of [els.llamaHostInput, els.llamaBinaryInput, els.llamaModelsDirInput, els.hfMirrorInput]) {
    if (input) input.addEventListener('input', updateLlamaSectionVisibility);
  }

  if ($('#btn-add-shorthand')) {
    $('#btn-add-shorthand').addEventListener('click', addShorthandFromForm);
  }

  if (els.uiLanguageSelect) {
    els.uiLanguageSelect.addEventListener('change', () => saveUiSettings());
  }

  if (els.uiZoomInput) {
    els.uiZoomInput.addEventListener('input', e => {
      setZoom(Number(e.currentTarget.value) / 100, false);
    });
    els.uiZoomInput.addEventListener('change', () => persistUiSettings());
  }
  if (els.zoomInBtn) {
    els.zoomInBtn.addEventListener('click', () => adjustZoom(UI_ZOOM_STEP));
  }
  if (els.zoomOutBtn) {
    els.zoomOutBtn.addEventListener('click', () => adjustZoom(-UI_ZOOM_STEP));
  }
  if (els.zoomResetBtn) {
    els.zoomResetBtn.addEventListener('click', () => setZoom(1.0, true));
  }

  if (els.exportBackupBtn) {
    els.exportBackupBtn.addEventListener('click', exportBackupData);
  }
  if (els.importBackupBtn) {
    els.importBackupBtn.addEventListener('click', () => chooseImportFile('backup'));
  }
  if (els.exportHistoryBtn) {
    els.exportHistoryBtn.addEventListener('click', exportHistoryData);
  }
  if (els.importHistoryBtn) {
    els.importHistoryBtn.addEventListener('click', () => chooseImportFile('history'));
  }
  if (els.clearHistoryBtn) {
    els.clearHistoryBtn.addEventListener('click', clearHistoryData);
  }
  if (els.exportRunsBtn) {
    els.exportRunsBtn.addEventListener('click', exportRunLogData);
  }
  if (els.importRunsBtn) {
    els.importRunsBtn.addEventListener('click', () => chooseImportFile('runs'));
  }
  if (els.clearRunsBtn) {
    els.clearRunsBtn.addEventListener('click', clearRunLogData);
  }
  if (els.exportPresetsBtn) {
    els.exportPresetsBtn.addEventListener('click', exportPresetData);
  }
  if (els.importPresetsBtn) {
    els.importPresetsBtn.addEventListener('click', () => chooseImportFile('presets'));
  }
  if (els.dataImportInput) {
    els.dataImportInput.addEventListener('change', importSelectedDataFile);
  }

  function setDataStatus(message) {
    if (els.dataActionStatus) els.dataActionStatus.textContent = message || '';
  }

  function backupFileName(kind) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    return `texada-${kind}-${stamp}.json`;
  }

  function downloadJson(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportBackupData() {
    setDataStatus(t('settings.saving'));
    try {
      downloadJson(backupFileName('backup'), await apiExportBackup());
      setDataStatus(t('settings.exported'));
    } catch (e) {
      setDataStatus(String(e).replace(/^Error:\s*/, ''));
    }
  }

  async function exportHistoryData() {
    setDataStatus(t('settings.saving'));
    try {
      downloadJson(backupFileName('history'), await apiExportHistory());
      setDataStatus(t('settings.exported'));
    } catch (e) {
      setDataStatus(String(e).replace(/^Error:\s*/, ''));
    }
  }

  async function exportRunLogData() {
    setDataStatus(t('settings.saving'));
    try {
      downloadJson(backupFileName('runs'), await apiExportRuns());
      setDataStatus(t('settings.exported'));
    } catch (e) {
      setDataStatus(String(e).replace(/^Error:\s*/, ''));
    }
  }

  async function exportPresetData() {
    setDataStatus(t('settings.saving'));
    try {
      downloadJson(backupFileName('presets'), await apiExportPresets());
      setDataStatus(t('settings.exported'));
    } catch (e) {
      setDataStatus(String(e).replace(/^Error:\s*/, ''));
    }
  }

  function chooseImportFile(kind) {
    if (!els.dataImportInput) return;
    pendingDataImport = kind;
    els.dataImportInput.value = '';
    els.dataImportInput.click();
  }

  function normalizeHistoryImportPayload(data) {
    if (Array.isArray(data)) return { mode: 'merge', history: data };
    return { mode: 'merge', history: data.history || [] };
  }

  async function importSelectedDataFile(e) {
    const file = e.currentTarget.files && e.currentTarget.files[0];
    const kind = pendingDataImport;
    pendingDataImport = null;
    if (!file || !kind) return;

    setDataStatus(t('settings.saving'));
    try {
      const data = JSON.parse(await file.text());
      if (kind === 'history') {
        const result = await apiImportHistory(normalizeHistoryImportPayload(data));
        setDataStatus(`${t('settings.imported')} · ${result.imported || 0}`);
      } else if (kind === 'runs') {
        const runLogs = Array.isArray(data) ? data : (data.run_logs || []);
        const result = await apiImportRuns({ mode: 'merge', run_logs: runLogs });
        setDataStatus(`${t('settings.imported')} · ${result.imported || 0}`);
      } else if (kind === 'presets') {
        const presets = data.presets || data.shorthands || data;
        const result = await apiImportPresets({ mode: 'merge', presets });
        setDataStatus(`${t('settings.imported')} · ${result.imported || 0}`);
        await loadShorthands();
      } else {
        const result = await apiImportBackup({
          mode: 'merge',
          history: data.history || [],
          shorthands: data.shorthands || {},
          run_logs: data.run_logs || [],
          settings: data.settings || {},
        });
        const historyCount = result.history ? result.history.imported || 0 : 0;
        const shorthandCount = result.shorthands ? result.shorthands.imported || 0 : 0;
        const runCount = result.run_logs ? result.run_logs.imported || 0 : 0;
        setDataStatus(`${t('settings.imported')} · H ${historyCount} · R ${runCount} · P ${shorthandCount}`);
        await loadBackendSettings();
        if (savedBackend !== 'llama_server') await checkBackend();
        await loadUiSettings();
        await loadShorthands();
      }
      if (currentTab === 'history') {
        if (historyView === 'runs') await loadRunLogs();
        else await loadHistory();
      }
    } catch (err) {
      setDataStatus(`${t('settings.importFailed')}: ${String(err).replace(/^Error:\s*/, '')}`);
    }
  }

  async function clearHistoryData() {
    if (!window.confirm(t('settings.clearConfirm'))) return;
    setDataStatus(t('settings.saving'));
    try {
      const result = await apiClearHistory();
      clearHistoryPreview();
      historyData = [];
      localStorage.removeItem('texada-history');
      if (currentTab === 'history') renderHistory([]);
      setDataStatus(t('settings.cleared', { count: result.deleted || 0 }));
    } catch (e) {
      setDataStatus(String(e).replace(/^Error:\s*/, ''));
    }
  }

  async function clearRunLogData() {
    if (!window.confirm(t('settings.clearRunsConfirm'))) return;
    setDataStatus(t('settings.saving'));
    try {
      const result = await apiClearRuns();
      runLogData = [];
      if (currentTab === 'history' && historyView === 'runs') renderRunLogs([]);
      setDataStatus(t('settings.runsCleared', { count: result.deleted || 0 }));
    } catch (e) {
      setDataStatus(String(e).replace(/^Error:\s*/, ''));
    }
  }

  function applyUiSettingsResponse(cfg) {
    uiLanguage = cfg.ui_language_explicit === false && !useBackendLocale
      ? webviewLanguage
      : normalizeLanguage(cfg.ui_language);
    uiZoom = normalizeZoom(cfg.ui_zoom);
    if (cfg.ui_language_explicit === false) {
      localStorage.removeItem('texada-ui-language');
    } else {
      localStorage.setItem('texada-ui-language', uiLanguage);
    }
  }

  async function loadUiSettings() {
    try {
      applyUiSettingsResponse(await apiGetUiSettings());
    } catch (e) {
      uiLanguage = normalizeLanguage(localStorage.getItem('texada-ui-language') || uiLanguage);
      uiZoom = normalizeZoom(localStorage.getItem('texada-ui-zoom') || uiZoom);
    }
    if (els.uiLanguageStatus) els.uiLanguageStatus.textContent = '';
    applyZoom();
    applyLanguage();
    refreshResultLabels();
  }

  async function saveUiSettings() {
    if (els.uiLanguageSelect) uiLanguage = normalizeLanguage(els.uiLanguageSelect.value);
    localStorage.setItem('texada-ui-language', uiLanguage);
    applyLanguage();
    refreshResultLabels();
    await persistUiSettings({ ui_language: uiLanguage });
  }

  async function persistUiSettings(settings = { ui_zoom: uiZoom }) {
    if (els.uiLanguageStatus) els.uiLanguageStatus.textContent = t('settings.saving');
    try {
      applyUiSettingsResponse(await apiSaveUiSettings(settings));
      applyZoom();
      applyLanguage();
      refreshResultLabels();
      if (els.uiLanguageStatus) els.uiLanguageStatus.textContent = t('settings.languageSaved');
    } catch (e) {
      if (els.uiLanguageStatus) els.uiLanguageStatus.textContent = String(e).replace(/^Error:\s*/, '');
    }
  }

  async function loadBackendSettings() {
    if (!els.backendSelect) return;
    try {
      const cfg = await apiGetBackendSettings();
      savedBackend = cfg.backend || 'llama_server';
      els.backendSelect.value = savedBackend;
      els.ollamaHostInput.value = cfg.ollama_host || '';
      els.localModelInput.value = cfg.model_name || '';
      els.localVisionModelInput.value = cfg.vision_model_name || '';
      els.openaiEndpointInput.value = cfg.openai_base_url || '';
      els.openaiModelInput.value = cfg.openai_model_name || '';
      els.openaiVisionModelInput.value = cfg.openai_vision_model_name || '';
      els.openaiVisionEndpointInput.value = cfg.openai_vision_base_url || '';
      els.openaiVisionKeyInput.value = '';
      els.openaiVisionKeyInput.placeholder = cfg.openai_vision_api_key_set ? t('settings.keySavedPlaceholder') : t('settings.ocrKeyEnterPlaceholder');
      els.openaiKeyInput.value = '';
      els.inferenceTimeoutInput.value = String(cfg.inference_timeout_seconds || 90);
      els.apiTimeoutInput.value = String(cfg.api_request_timeout_seconds || 240);
      els.llamaHostInput.value = cfg.llama_server_host || '';
      els.llamaBinaryInput.value = cfg.llama_server_binary || '';
      els.llamaModelsDirInput.value = cfg.llama_models_dir || '';
      els.hfMirrorInput.checked = cfg.hf_mirror === true;
      savedLlamaSettings = llamaSettingsDraft();
      requestTimeoutMs = Number(cfg.api_request_timeout_seconds) * 1000 || DEFAULT_REQUEST_TIMEOUT_MS;
      els.openaiKeyInput.placeholder = cfg.openai_api_key_set ? t('settings.keySavedPlaceholder') : t('settings.keyEnterPlaceholder');
      els.backendSaveStatus.textContent = '';
      updateLlamaSectionVisibility();
      await refreshLlamaStatus();
    } catch (e) {
      els.backendSaveStatus.textContent = t('settings.loadError');
    }
  }

  function setBackendControlsBusy(busy) {
    backendControlsBusy = busy;
    if (busy) pendingStatus = null;
    els.backendSelect.disabled = busy;
    document.getElementById('btn-save-backend').disabled = busy;
    updateLlamaSectionVisibility();
  }

  async function saveBackendSettings() {
    if (!els.backendSelect) return;
    if (backendControlsBusy) return;
    const backend = els.backendSelect.value;
    const payload = {
      backend,
      inference_timeout_seconds: Number(els.inferenceTimeoutInput.value),
      api_request_timeout_seconds: Number(els.apiTimeoutInput.value),
    };
    // Only the selected backend may update its saved fields. Hidden drafts
    // remain in the form, while inactive persisted configuration stays intact.
    if (backend === 'llama_server') {
      Object.assign(payload, {
        llama_server_host: els.llamaHostInput.value.trim(),
        llama_server_binary: els.llamaBinaryInput.value.trim(),
        llama_models_dir: els.llamaModelsDirInput.value.trim(),
        hf_mirror: els.hfMirrorInput.checked,
      });
    } else if (backend === 'ollama') {
      Object.assign(payload, {
        ollama_host: els.ollamaHostInput.value.trim(),
        model_name: els.localModelInput.value.trim(),
        vision_model_name: els.localVisionModelInput.value.trim(),
      });
    } else if (backend === 'openai_compatible') {
      Object.assign(payload, {
        openai_base_url: els.openaiEndpointInput.value.trim(),
        openai_model_name: els.openaiModelInput.value.trim(),
        openai_vision_model_name: els.openaiVisionModelInput.value.trim(),
        openai_vision_base_url: els.openaiVisionEndpointInput.value.trim(),
      });
      const key = els.openaiKeyInput.value.trim();
      if (key) payload.openai_api_key = key;
      const visionKey = els.openaiVisionKeyInput.value.trim();
      if (visionKey) payload.openai_vision_api_key = visionKey;
    } else {
      return;
    }
    setBackendControlsBusy(true);

    els.backendSaveStatus.textContent = t('settings.saving');
    try {
      const cfg = await apiSaveBackendSettings(payload);
      savedBackend = cfg.backend;
      if (backend === 'llama_server') {
        savedLlamaSettings = {
          host: cfg.llama_server_host, binary: cfg.llama_server_binary,
          models: cfg.llama_models_dir, mirror: cfg.hf_mirror,
        };
        // The server normalizes host URLs. Preserve any edit made during the save.
        if (els.llamaHostInput.value.trim() === payload.llama_server_host) {
          els.llamaHostInput.value = cfg.llama_server_host;
        }
      }
      if (backend === 'openai_compatible') {
        els.openaiKeyInput.value = '';
        els.openaiVisionKeyInput.value = '';
      }
      els.openaiVisionKeyInput.placeholder = cfg.openai_vision_api_key_set ? t('settings.keySavedPlaceholder') : t('settings.ocrKeyEnterPlaceholder');
      els.openaiKeyInput.placeholder = cfg.openai_api_key_set ? t('settings.keySavedPlaceholder') : t('settings.keyEnterPlaceholder');
      els.inferenceTimeoutInput.value = String(cfg.inference_timeout_seconds);
      els.apiTimeoutInput.value = String(cfg.api_request_timeout_seconds);
      requestTimeoutMs = Number(cfg.api_request_timeout_seconds) * 1000 || DEFAULT_REQUEST_TIMEOUT_MS;
      els.backendSaveStatus.textContent = t('settings.saved');
    } catch (e) {
      els.backendSaveStatus.textContent = String(e).replace(/^Error:\s*/, '');
    } finally {
      setBackendControlsBusy(false);
      await checkBackend({ llama: savedBackend === 'llama_server' });
    }
  }

  // ── llama-server runtime ──
  async function apiLlamaJson(path, options) {
    return await apiJson(path, options);
  }

  function llamaSettingsDraft() {
    return {
      host: els.llamaHostInput.value.trim(),
      binary: els.llamaBinaryInput.value.trim(),
      models: els.llamaModelsDirInput.value.trim(),
      mirror: els.hfMirrorInput.checked,
    };
  }

  function updateLlamaSectionVisibility() {
    if (!els.backendSelect) return;
    const backend = els.backendSelect.value;
    document.querySelectorAll('[data-backend-panel]').forEach(panel => {
      panel.hidden = panel.dataset.backendPanel !== backend;
    });
    const draft = llamaSettingsDraft();
    const pending = savedBackend !== backend || (backend === 'llama_server' && (
      !savedLlamaSettings || Object.keys(draft).some(key => draft[key] !== savedLlamaSettings[key])
    ));
    const note = document.getElementById('backend-save-note');
    if (note) note.hidden = !pending;
    for (const button of [els.btnLlamaStart, els.btnLlamaStop, els.btnLlamaPull]) {
      if (button) button.disabled = pending || backendControlsBusy
        || (button === els.btnLlamaPull && button.getAttribute?.('aria-busy') === 'true');
    }
  }

  function renderLlamaStatus(info) {
    if (!els.llamaStatusText) return;
    if (!info) {
      els.llamaStatusText.textContent = t('status.offline');
      return;
    }
    const parts = [backendStatusText(info), info.endpoint, info.message, info.next_action];
    if (info.missing_models?.length) parts.push('Missing: ' + info.missing_models.join(', '));
    els.llamaStatusText.textContent = [...new Set(parts.filter(Boolean))].join(' · ') || t('status.offline');
  }

  function refreshLlamaStatus() {
    if (savedBackend === 'llama_server') return checkBackend({ llama: true });
  }

  async function changeLlamaService(action) {
    if (backendControlsBusy || savedBackend !== 'llama_server') return;
    setBackendControlsBusy(true);
    const starting = action === 'start';
    const label = t(starting ? 'llama.starting' : 'llama.stopping');
    setStatus(false, label, 'starting');
    els.llamaStatusText.textContent = label;
    try {
      const info = await apiLlamaJson('/api/llama/' + action, { method: 'POST' });
      displayBackendStatus(info);
    } catch (e) {
      const failure = t(starting ? 'llama.startFailed' : 'llama.stopFailed');
      const message = String(e).replace(/^Error:\s*/, '');
      setStatus(false, failure, 'error', { message });
      els.llamaStatusText.textContent = failure + ': ' + message;
    } finally {
      setBackendControlsBusy(false);
    }
  }

  async function llamaPull() {
    if (!els.llamaPullProgress || llamaPullActive) return;
    llamaPullActive = true;
    if (els.btnLlamaPull) {
      els.btnLlamaPull.disabled = true;
      els.btnLlamaPull.setAttribute('aria-busy', 'true');
    }
    els.llamaPullProgress.textContent = t('status.downloading');
    resetPullProgressBar();
    let reader = null;
    let streamClosed = false;
    let lastError = null;
    let interrupted = false;
    try {
      const res = await fetch(API_BASE + '/api/llama/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mirror: els.hfMirrorInput.checked }),
      });
      if (!res.ok || !res.body) {
        if (res.body) await res.body.cancel().catch(() => {});
        throw new Error('HTTP ' + res.status);
      }
      reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let buffer = '';
      let terminal = null;
      let progressFile = null;
      let fileStartedAt = 0;
      let fileStartedBytes = 0;
      const rejectStream = () => {
        interrupted = true;
        throw new Error(t('llama.pullInterrupted'));
      };
      const consumeLine = line => {
        if (!line.trim()) return;
        let event;
        try { event = JSON.parse(line); } catch (error) { rejectStream(); }
        if (!event || typeof event !== 'object' || Array.isArray(event) || terminal !== null) rejectStream();
        if (event.error != null && typeof event.error !== 'string') rejectStream();
        if (event.all_done === true) {
          if (typeof event.success !== 'boolean') rejectStream();
          terminal = event.success;
          if (event.error) lastError = lastError || event.error;
          return;
        }
        if ('all_done' in event || typeof event.file !== 'string' || !event.file) rejectStream();
        if (event.error) {
          lastError = lastError || event.error;
          return;
        }
        if (!Number.isFinite(event.received) || event.received < 0
          || (event.total != null && (!Number.isFinite(event.total) || event.total <= 0))) rejectStream();
        if (event.file !== progressFile) {
          progressFile = event.file;
          fileStartedAt = Date.now();
          fileStartedBytes = event.received;
        }
        const percent = event.total ? Math.floor((event.received / event.total) * 100) : '?';
        const elapsedSeconds = (Date.now() - fileStartedAt) / 1000;
        const bytesPerSecond = elapsedSeconds > 0
          ? (event.received - fileStartedBytes) / elapsedSeconds
          : 0;
        const speed = bytesPerSecond > 0
          ? ' · ' + t('llama.pullSpeed', { rate: (bytesPerSecond / 1024 / 1024).toFixed(1) })
            + formatPullEta(event.total - event.received, bytesPerSecond)
          : '';
        els.llamaPullProgress.textContent = t('llama.pullProgress', {
          file: event.file, percent,
          received: formatPullSize(event.received), total: formatPullSize(event.total), speed,
        });
        setPullProgressBar(event.total ? percent : 0, false);
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          streamClosed = true;
          try { buffer += decoder.decode(); }
          catch (error) { rejectStream(); }
          if (buffer.trim()) consumeLine(buffer);
          break;
        }
        try { buffer += decoder.decode(value, { stream: true }); }
        catch (error) { rejectStream(); }
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) consumeLine(line);
      }
      if (lastError) {
        els.llamaPullProgress.textContent = t('llama.pullFailed') + ': ' + lastError;
        hidePullProgressBar();
      } else if (terminal === null) {
        rejectStream();
      } else if (!terminal) {
        els.llamaPullProgress.textContent = t('llama.pullFailed');
        hidePullProgressBar();
      } else {
        els.llamaPullProgress.textContent = t('llama.pullDone');
        setPullProgressBar(100, true);
      }
    } catch (e) {
      els.llamaPullProgress.textContent = lastError
        ? t('llama.pullFailed') + ': ' + lastError
        : interrupted ? t('llama.pullInterrupted')
          : t('llama.pullFailed') + ': ' + String(e).replace(/^Error:\s*/, '');
      hidePullProgressBar();
    } finally {
      if (reader) {
        try { if (!streamClosed) await reader.cancel(); }
        catch (error) { /* Preserve the original download error. */ }
        finally {
          try { reader.releaseLock(); }
          catch (error) { /* Restore controls even if reader cleanup fails. */ }
        }
      }
      llamaPullActive = false;
      if (els.btnLlamaPull) els.btnLlamaPull.removeAttribute('aria-busy');
      updateLlamaSectionVisibility();
      await refreshLlamaStatus();
    }
  }

  function resetPullProgressBar() {
    if (!els.llamaPullTrack) return;
    els.llamaPullTrack.hidden = false;
    els.llamaPullTrack.classList.remove('done');
    els.llamaPullTrack.setAttribute('aria-valuenow', '0');
    if (els.llamaPullFill) els.llamaPullFill.style.width = '0%';
  }

  function setPullProgressBar(percent, done) {
    if (!els.llamaPullTrack) return;
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    els.llamaPullTrack.hidden = false;
    els.llamaPullTrack.setAttribute('aria-valuenow', String(clamped));
    if (els.llamaPullFill) els.llamaPullFill.style.width = clamped + '%';
    if (done) els.llamaPullTrack.classList.add('done');
    else els.llamaPullTrack.classList.remove('done');
  }

  function hidePullProgressBar() {
    if (!els.llamaPullTrack) return;
    els.llamaPullTrack.hidden = true;
    els.llamaPullTrack.classList.remove('done');
  }

  function formatPullSize(bytes) {
    if (bytes == null) return '?';
    return (bytes / 1024 / 1024).toFixed(bytes > 1024 * 1024 * 1024 ? 0 : 1);
  }

  function formatPullEta(remainingBytes, bytesPerSecond) {
    if (!bytesPerSecond || bytesPerSecond <= 0 || remainingBytes <= 0) return '';
    const minutes = Math.ceil(remainingBytes / bytesPerSecond / 60);
    if (minutes <= 1) return ' · ' + t('llama.pullEtaSoon');
    return ' · ' + t('llama.pullEta', { minutes });
  }


  // ── OCR ──
  function firstImageFile(files) {
    const list = Array.from(files || []);
    return list.find(file => file.type && file.type.startsWith('image/')) || list[0] || null;
  }

  function imageFileFromClipboard(items) {
    for (const item of Array.from(items || [])) {
      if (item.kind === 'file' && (item.type || '').startsWith('image/')) {
        const file = item.getAsFile();
        if (file) return file;
      }
    }
    return null;
  }

  function stopOcrElapsed({ clearStatus = false } = {}) {
    if (ocrElapsedTimer !== null) {
      clearInterval(ocrElapsedTimer);
      ocrElapsedTimer = null;
    }
    if (clearStatus && els.ocrStatus) els.ocrStatus.textContent = '';
  }

  function startOcrElapsed() {
    stopOcrElapsed({ clearStatus: true });
    const startedAt = Date.now();
    const update = () => {
      if (!els.ocrStatus) return;
      const seconds = Math.floor((Date.now() - startedAt) / 1000);
      els.ocrStatus.textContent = t('ocr.processing', { seconds });
    };
    update();
    ocrElapsedTimer = setInterval(update, 1000);
  }

  function resetOcrUi({ clearResult = true } = {}) {
    stopOcrElapsed({ clearStatus: true });
    if (els.ocrDrop) {
      els.ocrDrop.style.display = 'block';
      els.ocrDrop.classList.remove('drag-over', 'busy');
    }
    if (els.ocrPreview) els.ocrPreview.style.display = 'none';
    if (els.ocrProcessing) els.ocrProcessing.classList.remove('active');
    if (els.ocrFileInput) els.ocrFileInput.value = '';
    if (clearResult && els.ocrResult) {
      clearReview(els.ocrResult);
      els.ocrResult.style.display = 'none';
      els.ocrResult.innerHTML = '';
    }
  }

  function prepareOcrUi(file) {
    clearReview(els.ocrResult);
    if (els.ocrDrop) {
      els.ocrDrop.style.display = 'block';
      els.ocrDrop.classList.add('busy');
    }
    if (els.ocrPreview) els.ocrPreview.style.display = 'flex';
    if (els.ocrThumb) els.ocrThumb.textContent = '🖼️';
    if (els.ocrFilename) els.ocrFilename.textContent = file.name || 'clipboard-image.png';
    if (els.ocrSize) els.ocrSize.textContent = (file.size / 1024).toFixed(1) + ' KB';
    if (els.ocrProcessing) els.ocrProcessing.classList.add('active');
    startOcrElapsed();
    if (els.ocrResult) {
      els.ocrResult.style.display = 'none';
      els.ocrResult.innerHTML = '';
    }
  }

  function showOcrError(message) {
    clearReview(els.ocrResult);
    resetOcrUi({ clearResult: false });
    if (els.ocrStatus) els.ocrStatus.textContent = t('ocr.failed');
    els.ocrResult.style.display = 'block';
    els.ocrResult.innerHTML = `
      <div class="error-box"><span class="icon">⚠️</span><div>${escapeHtml(message)}</div></div>
      <div class="action-row"><button class="action-btn" data-reset-ocr>${t('action.retry')}</button></div>
    `;
    els.ocrResult.querySelector('[data-reset-ocr]').addEventListener('click', () => {
      resetOcrUi();
      els.ocrFileInput?.click();
    });
  }

  function setupOcr() {
    const dropZone = els.ocrDrop;
    if (!dropZone || isOcrSetup) return;
    isOcrSetup = true;

    const dropTarget = els.ocrTab || dropZone;

    dropZone.addEventListener('click', e => {
      if (isProcessing || e.target.closest('button')) return;
      if (els.ocrFileInput) els.ocrFileInput.click();
    });

    if (els.ocrFileInput) {
      els.ocrFileInput.addEventListener('change', e => {
        const file = firstImageFile(e.currentTarget.files);
        e.currentTarget.value = '';
        if (file) handleOcrFile(file);
      });
    }

    dropTarget.addEventListener('dragover', e => {
      if (currentTab !== 'ocr') return;
      e.preventDefault();
      dropZone.classList.add('drag-over');
    });
    dropTarget.addEventListener('dragleave', e => {
      if (e.relatedTarget && dropTarget.contains(e.relatedTarget)) return;
      dropZone.classList.remove('drag-over');
    });
    dropTarget.addEventListener('drop', e => {
      if (currentTab !== 'ocr') return;
      e.preventDefault();
      dropZone.classList.remove('drag-over');
      const file = firstImageFile(e.dataTransfer.files);
      if (file) handleOcrFile(file);
    });

    document.addEventListener('paste', e => {
      if (currentTab !== 'ocr') return;
      const file = imageFileFromClipboard(e.clipboardData?.items);
      if (file) {
        e.preventDefault();
        handleOcrFile(file);
      }
    });
  }

  async function handleOcrFile(file) {
    if (isProcessing) return;

    const allowedTypes = runtimeConfig.allowedImageTypes;
    if (allowedTypes.size && file.type && !allowedTypes.has(file.type)) {
      showOcrError(`${t('ocr.unsupportedType')}: ${file.type || 'unknown'}`);
      return;
    }
    if (runtimeConfig.maxOcrBytes && file.size > runtimeConfig.maxOcrBytes) {
      const limitMb = (runtimeConfig.maxOcrBytes / (1024 * 1024)).toFixed(1);
      showOcrError(t('ocr.tooLarge', { limit: limitMb }));
      return;
    }

    const runId = ++ocrRunId;
    isProcessing = true;
    prepareOcrUi(file);

    try {
      const buf = await file.arrayBuffer();
      const res = await apiOcr(new Uint8Array(buf));
      if (runId !== ocrRunId) return;
      lastResult = res;
      showOcrResult(res);
      saveHistoryFallback({
        input_text: file.name || 'image',
        input_type: 'ocr',
        latex: res.latex,
        intent: res.intent,
        source: res.source,
        render_mode: renderMode,
        valid: res.valid,
      }, res);
    } catch (e) {
      if (runId === ocrRunId) showOcrError(String(e));
    } finally {
      if (runId === ocrRunId) {
        isProcessing = false;
        stopOcrElapsed();
        if (els.ocrDrop) els.ocrDrop.classList.remove('busy');
        if (els.ocrProcessing) els.ocrProcessing.classList.remove('active');
        if (isLlamaBackend) checkBackend();
      }
    }
  }

  function showOcrResult(res) {
    stopOcrElapsed({ clearStatus: true });
    els.ocrResult.style.display = 'block';
    els.ocrResult.innerHTML = `
      <div class="result-section">
        <div class="result-label"><span data-i18n="result.ocrResult">${t('result.ocrResult')}</span> <span class="valid-badge ${res.valid ? 'ok' : 'err'}">${res.valid ? t('result.valid') : t('result.invalid')}</span></div>
        <div class="render-preview formula-click-target" data-insert-target="copy">${escapeHtml(res.latex)}</div>
      </div>
      ${inlineAgentTrace(res)}
      <div class="action-row">
        <button class="action-btn primary" data-copy-result>📋 <span data-i18n="action.copyResult">${t('action.copyResult')}</span></button>
        <button class="action-btn" data-reset-ocr data-i18n="ocr.chooseAnother">${t('ocr.chooseAnother')}</button>
      </div>
    `;
    const resultText = res.copy_text || res.latex;
    els.ocrResult.querySelector('[data-insert-target]').dataset.insertText = resultText;
    els.ocrResult.querySelector('[data-copy-result]').dataset.copyResult = resultText;
    renderKatexPreview(
      els.ocrResult.querySelector('[data-insert-target]'),
      res.latex,
      res.katex_html || ''
    );
    els.ocrResult.querySelector('[data-copy-result]').addEventListener('click', e => {
      if (window.TeXadaReview.canAdopt(res)) copyToClipboard(e.currentTarget.dataset.copyResult);
    });
    els.ocrResult.querySelector('[data-reset-ocr]').addEventListener('click', () => {
      resetOcrUi();
    });
    mountReview(els.ocrResult, res);
    bindFormulaInsertHandlers(els.ocrResult);
  }

  // ── Inline completion (experimental L0 ghost text, #40) ──
  // Insert-only, zero-model ghost suggestions at the cursor. Never writes
  // FormulaState, never enters the agent loop and never commits: it only
  // edits the textarea, so MutationScope and every review/adoption guard on
  // the agent path stay untouched.
  const INLINE_DEBOUNCE_MS = 150;
  const INLINE_MAX_GHOST = 200;
  let inlineSeq = 0;
  let inlineEditVersion = 0;
  let inlineTimer = null;
  let inlineSuggestion = null;
  let inlineBinding = null;

  function inlineSourceHash(text) {
    // FNV-1a over UTF-16 code units: a stable client-side binding used only to
    // discard stale candidates. Not a security hash.
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index++) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return ('00000000' + hash.toString(16)).slice(-8);
  }

  function hideInlineGhost() {
    inlineSeq += 1;
    if (inlineTimer) clearTimeout(inlineTimer);
    inlineTimer = null;
    inlineSuggestion = null;
    inlineBinding = null;
    if (els.completeGhost) els.completeGhost.hidden = true;
  }

  function inlineContextMatches(binding) {
    const input = els.completeInput;
    return binding && currentTab === 'complete' && document.activeElement === input
      && input.value === binding.source && inlineEditVersion === binding.editVersion
      && input.selectionStart === binding.cursor && input.selectionEnd === binding.cursor;
  }

  function renderInlineGhost(suggestion) {
    const typed = els.completeGhost && els.completeGhost.querySelector('.ghost-typed');
    const ghost = els.completeGhost && els.completeGhost.querySelector('.ghost-text');
    if (!typed || !ghost) return;
    const value = els.completeInput.value;
    const cursor = els.completeInput.selectionStart ?? value.length;
    typed.textContent = value.slice(0, cursor);
    ghost.textContent = String(suggestion.text || '').slice(0, INLINE_MAX_GHOST);
    els.completeGhost.scrollTop = els.completeInput.scrollTop || 0;
    els.completeGhost.scrollLeft = els.completeInput.scrollLeft || 0;
    els.completeGhost.hidden = false;
  }

  async function requestInlineSuggestion() {
    const value = els.completeInput.value;
    const cursor = els.completeInput.selectionStart ?? value.length;
    const binding = { source: value, cursor, editVersion: inlineEditVersion };
    if (!inlineContextMatches(binding)) {
      hideInlineGhost();
      return;
    }
    inlineBinding = binding;
    const payload = {
      before_cursor: value.slice(0, cursor),
      after_cursor: value.slice(cursor),
      source_hash: inlineSourceHash(value),
      edit_version: inlineEditVersion,
    };
    const requestSeq = ++inlineSeq;
    let body = null;
    try {
      const response = await fetch(API_BASE + '/api/complete/inline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (response.ok) body = await response.json();
    } catch (error) {
      return;
    }
    // Discard anything stale: a newer keystroke won the race, or the response
    // is bound to an older edit version or source text.
    if (requestSeq !== inlineSeq || !body) return;
    if (body.edit_version !== inlineEditVersion) return;
    if (body.source_hash !== payload.source_hash) return;
    if (!inlineContextMatches(binding)) {
      hideInlineGhost();
      return;
    }
    if (!body.text) {
      hideInlineGhost();
      return;
    }
    inlineSuggestion = body;
    renderInlineGhost(body);
  }

  function scheduleInlineSuggestion() {
    hideInlineGhost();
    inlineEditVersion += 1;
    inlineBinding = {
      source: els.completeInput.value,
      cursor: els.completeInput.selectionStart,
      editVersion: inlineEditVersion,
    };
    inlineTimer = setTimeout(() => {
      inlineTimer = null;
      requestInlineSuggestion();
    }, INLINE_DEBOUNCE_MS);
  }

  function acceptInlineSuggestion() {
    if (!inlineSuggestion) return false;
    if (!inlineContextMatches(inlineBinding)) {
      hideInlineGhost();
      return false;
    }
    const text = String(inlineSuggestion.text || '');
    if (!text) return false;
    const input = els.completeInput;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    input.focus();
    input.setSelectionRange(start, end);
    let inserted = false;
    try {
      // execCommand routes through the native input stack, so the insertion
      // is undoable (Cmd+Z); setRangeText is the fallback when unavailable.
      inserted = document.execCommand('insertText', false, text);
    } catch (error) {
      inserted = false;
    }
    if (!inserted) input.setRangeText(text, start, end, 'end');
    inlineEditVersion += 1;
    hideInlineGhost();
    return true;
  }

  function dismissInlineGhostOnCursorMove(event) {
    if (inlineBinding && inlineContextMatches(inlineBinding)) return;
    const input = els.completeInput;
    const cursorKey = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End',
      'PageUp', 'PageDown'].includes(event?.key);
    if ((cursorKey || event?.type === 'mouseup') && currentTab === 'complete'
      && document.activeElement === input && input.selectionStart === input.selectionEnd) {
      scheduleInlineSuggestion();
    } else {
      hideInlineGhost();
    }
  }

  function bindInlineCompletion() {
    if (!els.completeInput || !els.completeGhost) return;
    els.completeInput.addEventListener('input', scheduleInlineSuggestion);
    els.completeInput.addEventListener('keydown', (event) => {
      if (isImeComposing(event)) return;
      if (event.key === 'Tab' && inlineSuggestion) {
        if (acceptInlineSuggestion()) event.preventDefault();
      } else if (event.key === 'Escape') {
        if (inlineSuggestion) {
          event.preventDefault();
          event.stopPropagation();
        }
        hideInlineGhost();
      }
    });
    els.completeInput.addEventListener('keyup', dismissInlineGhostOnCursorMove);
    els.completeInput.addEventListener('mouseup', dismissInlineGhostOnCursorMove);
    els.completeInput.addEventListener('blur', hideInlineGhost);
    window.addEventListener('blur', hideInlineGhost);
    els.completeInput.addEventListener('scroll', () => {
      els.completeGhost.scrollTop = els.completeInput.scrollTop || 0;
      els.completeGhost.scrollLeft = els.completeInput.scrollLeft || 0;
    });
  }

  // ── Completion ──
  async function doComplete() {
    const text = els.completeInput.value.trim();
    if (!text || isProcessing) return;
    isProcessing = true;
    hideInlineGhost();
    clearReview(els.completeResult);
    els.completeProcessing.classList.add('active');
    els.completeResult.style.display = 'none';
    try {
      const sourceRevision = completeSourceRevision();
      const res = await apiComplete(text);
      if (completeSourceRevision() !== sourceRevision) {
        res._reviewInputChanged = true;
        res._reviewBlocked = true;
      }
      lastResult = res;
      showCompleteResult(res);
      saveHistoryFallback({
        input_text: text,
        input_type: 'completion',
        latex: res.latex,
        intent: res.intent,
        source: res.source,
        render_mode: renderMode,
        valid: res.valid,
      }, res);
    } catch (e) {
      showErrorIn(els.completeResult, String(e));
    } finally {
      isProcessing = false;
      els.completeProcessing.classList.remove('active');
      if (isLlamaBackend) checkBackend();
    }
  }

  function showCompleteResult(res) {
    const noticeKey = res.stop_reason === 'mutation_scope_review_required'
      ? 'complete.prefixBlocked' : 'complete.notCommitted';
    const blocked = res.committed === false && !res.review;
    els.completeResult.style.display = 'block';
    els.completeResult.innerHTML = `
      <div class="result-section">
        <div class="result-label"><span data-i18n="result.completionResult">${t('result.completionResult')}</span> <span class="valid-badge ${res.valid ? 'ok' : 'err'}">${res.valid ? t('result.valid') : t('result.invalid')}</span></div>
        ${blocked ? `<div class="completion-notice" role="status">
          <span data-i18n="${noticeKey}">${t(noticeKey)}</span>
          ${res.run_id ? `<button type="button" class="action-btn" data-completion-run data-i18n="complete.viewRun">${t('complete.viewRun')}</button>` : ''}
        </div>` : ''}
        <div class="render-preview formula-click-target" data-insert-target="copy">${escapeHtml(res.latex)}</div>
      </div>
      ${inlineAgentTrace(res)}
      <div class="action-row">
        <button class="action-btn primary" data-copy-result>📋 <span data-i18n="action.copyResult">${t('action.copyResult')}</span></button>
      </div>
    `;
    const resultText = res.copy_text || res.latex;
    els.completeResult.querySelector('[data-completion-run]')?.addEventListener('click', () => {
      els.runLogSearch.value = res.run_id;
      els.runLogOperation.value = 'completion';
      els.runLogStatus.value = 'all';
      historyView = 'runs';
      switchTab('history');
      els.runLogSearch.focus();
    });
    els.completeResult.querySelector('[data-insert-target]').dataset.insertText = resultText;
    els.completeResult.querySelector('[data-copy-result]').dataset.copyResult = resultText;
    renderKatexPreview(
      els.completeResult.querySelector('[data-insert-target]'),
      res.latex,
      res.katex_html || ''
    );
    els.completeResult.querySelector('[data-copy-result]').addEventListener('click', e => {
      if (window.TeXadaReview.canAdopt(res)) copyToClipboard(e.currentTarget.dataset.copyResult);
    });
    mountReview(els.completeResult, res);
    bindFormulaInsertHandlers(els.completeResult);
  }

  function showErrorIn(el, msg) {
    clearReview(el);
    el.style.display = 'block';
    el.innerHTML = `<div class="error-box"><span class="icon">⚠️</span><div>${escapeHtml(msg)}</div></div>`;
  }

  // ── Parameterized matrix presets ──
  function matrixSpecFromForm() {
    const fields = els.matrixForm.elements;
    const dimension = value => /^\d+$/.test(value.trim()) ? Number(value) : value.trim();
    const kind = fields.namedItem('kind').value;
    const rows = dimension(fields.namedItem('rows').value);
    const spec = {
      kind,
      rows,
      columns: rows,
      bracket: fields.namedItem('bracket').value,
      display: fields.namedItem('display').value,
      index_start: Number(fields.namedItem('index_start').value),
    };
    for (const name of MATRIX_TYPES[kind].fields) {
      const value = fields.namedItem(name).value.trim();
      spec[name] = name === 'columns' ? dimension(value) : value;
    }
    return spec;
  }

  function updateMatrixFields() {
    const fields = els.matrixForm.elements;
    const parameters = MATRIX_TYPES[fields.namedItem('kind').value].fields;
    const rectangular = parameters.includes('columns');
    els.matrixForm.querySelectorAll('[data-matrix-parameter]').forEach(field => {
      const visible = parameters.includes(field.dataset.matrixParameter);
      field.hidden = !visible;
      field.querySelector('input').disabled = !visible;
    });
    els.matrixRowsLabel.dataset.i18n = rectangular ? 'matrix.rows' : 'matrix.order';
    els.matrixRowsLabel.textContent = t(els.matrixRowsLabel.dataset.i18n);
    const symbolic = /^[A-Za-z]$/.test(fields.namedItem('rows').value.trim())
      || (rectangular && /^[A-Za-z]$/.test(fields.namedItem('columns').value.trim()));
    const display = fields.namedItem('display');
    display.querySelector('option[value="expanded"]').disabled = symbolic;
    if (symbolic) display.value = 'compact';
  }

  function invalidateMatrixResult() {
    matrixDraftRevision += 1;
    els.matrixStatus.textContent = '';
    const result = els.matrixResult._texadaResult;
    if (!result) return;
    result._reviewInputChanged = true;
    result._reviewBlocked = true;
    resultReviews.get(els.matrixResult)?.invalidate();
    updateReviewGate(els.matrixResult, result);
    els.matrixStatus.textContent = t('result.sourceEdited');
  }

  function matrixHistorySpec(item) {
    const prefix = '矩阵预设 ';
    if (typeof item?.input !== 'string' || !item.input.startsWith(prefix)) return null;
    const defaults = {
      kind: 'general', rows: 3, columns: 3, element: 'a', diagonal: 'a_i',
      upper: 'b_i', lower: 'c_i', bracket: 'pmatrix', display: 'expanded', index_start: 1,
    };
    try {
      const value = JSON.parse(item.input.slice(prefix.length));
      if (!value || typeof value !== 'object' || Array.isArray(value)
          || Object.keys(value).some(key => !Object.hasOwn(defaults, key))) return null;
      const spec = { ...defaults, ...value };
      const dimension = value => Number.isInteger(value) && value >= 1 && value <= 20
        || typeof value === 'string' && /^[A-Za-z]$/.test(value);
      if (typeof spec.kind !== 'string' || !Object.hasOwn(MATRIX_TYPES, spec.kind)
          || !dimension(spec.rows) || !dimension(spec.columns)
          || !MATRIX_TYPES[spec.kind].fields.includes('columns') && spec.rows !== spec.columns
          || !['pmatrix', 'bmatrix', 'matrix', 'vmatrix'].includes(spec.bracket)
          || !['expanded', 'compact'].includes(spec.display)
          || ![0, 1].includes(spec.index_start)
          || ['element', 'diagonal', 'upper', 'lower'].some(key =>
            typeof spec[key] !== 'string' || !spec[key].trim() || spec[key].length > 80)) return null;
      return spec;
    } catch (error) {
      return null;
    }
  }

  function restoreMatrixHistory(item) {
    const spec = matrixHistorySpec(item);
    switchTab('shorthand');
    els.matrixForm.closest('details').open = true;
    invalidateMatrixResult();
    if (!spec) {
      els.matrixStatus.textContent = t('history.invalidMatrix');
      els.matrixStatus.focus();
      return false;
    }
    for (const [key, value] of Object.entries(spec)) {
      els.matrixForm.elements.namedItem(key).value = String(value);
    }
    updateMatrixFields();
    els.matrixStatus.textContent = t('history.reuseMatrix');
    setTimeout(() => els.matrixForm.elements.namedItem('rows').focus(), 50);
    return true;
  }

  function bindMatrixForm() {
    if (!els.matrixForm) return;
    updateMatrixFields();
    const updateDraft = () => {
      updateMatrixFields();
      invalidateMatrixResult();
    };
    els.matrixForm.addEventListener('input', updateDraft);
    els.matrixForm.addEventListener('change', updateDraft);
    els.matrixForm.addEventListener('keydown', event => {
      if (event.key === 'Enter' && isImeComposing(event)) event.preventDefault();
    });
    els.matrixForm.addEventListener('submit', submitMatrixForm);
  }

  async function submitMatrixForm(event) {
    event.preventDefault();
    if (matrixProcessing || !els.matrixForm.reportValidity()) return;
    const spec = matrixSpecFromForm();
    const sourceRevision = matrixDraftRevision;
    matrixProcessing = true;
    els.generateMatrixBtn.disabled = true;
    els.matrixForm.setAttribute('aria-busy', 'true');
    els.matrixStatus.textContent = t('matrix.generating');
    clearReview(els.matrixResult);
    els.matrixResult.hidden = true;
    try {
      const result = await apiJson('/api/matrix', { method: 'POST', body: { spec, render_mode: renderMode } });
      if (sourceRevision !== matrixDraftRevision) {
        result._reviewInputChanged = true;
        result._reviewBlocked = true;
      }
      showMatrixResult(result);
      els.matrixStatus.textContent = t(result._reviewInputChanged ? 'result.sourceEdited' : 'matrix.generated');
    } catch (error) {
      els.matrixStatus.textContent = String(error).replace(/^Error:\s*/, '');
      els.matrixStatus.focus();
    } finally {
      matrixProcessing = false;
      els.generateMatrixBtn.disabled = false;
      els.matrixForm.setAttribute('aria-busy', 'false');
    }
  }

  function renderMatrixPreview(result) {
    const preview = els.matrixResult.querySelector('[data-matrix-preview]');
    if (!preview) return;
    if (renderMode === 'latex') {
      preview.classList.add('pure-latex');
      preview.innerHTML = highlightLatex(result.latex);
    } else {
      preview.classList.remove('pure-latex');
      renderKatexPreview(preview, result.latex, result.katex_html || '');
    }
  }

  function showMatrixResult(result) {
    const checks = (result.agent_trace || []).flatMap(step => step.matrix_constraints || []);
    const verdict = checks.findLast(check => check.revision === result.revision)?.verdict || 'NOT_CHECKED';
    els.matrixResult.innerHTML = `
      <div class="result-section">
        <div class="result-label"><span data-i18n="matrix.title">${t('matrix.title')}</span> <span class="valid-badge ${result.valid ? 'ok' : 'err'}">${t(result.valid ? 'result.valid' : 'result.invalid')}</span></div>
        <p class="matrix-constraint-status" data-matrix-verdict="${escapeHtml(verdict)}">${escapeHtml(t('matrix.constraints', { verdict: t(`matrix.${verdict}`) }))}</p>
        <div class="render-preview formula-click-target" data-matrix-preview data-insert-target="copy"></div>
        <details class="matrix-source"><summary data-i18n="matrix.source">${t('matrix.source')}</summary><pre></pre></details>
      </div>
      ${inlineAgentTrace(result)}
      <div class="action-row">
        <button class="action-btn primary" type="button" data-insert-result data-i18n="matrix.insert">${t('matrix.insert')}</button>
        <button class="action-btn" type="button" data-copy-result="latex" data-i18n="shorthand.copyLatex">${t('shorthand.copyLatex')}</button>
        <button class="action-btn" type="button" data-copy-result="markdown" data-i18n="shorthand.copyMarkdown">${t('shorthand.copyMarkdown')}</button>
      </div>`;
    els.matrixResult.querySelector('pre').textContent = result.latex;
    els.matrixResult.querySelector('[data-matrix-preview]').dataset.insertText = result.copy_text || result.latex;
    els.matrixResult.querySelector('[data-insert-result]').addEventListener('click', () => {
      if (window.TeXadaReview.canAdopt(result)) insertAtCursor(result.copy_text || result.latex);
    });
    els.matrixResult.querySelectorAll('[data-copy-result]').forEach(button => {
      button.addEventListener('click', () => {
        if (window.TeXadaReview.canAdopt(result)) copyToClipboard(formulaText(button.dataset.copyResult, result));
      });
    });
    renderMatrixPreview(result);
    mountReview(els.matrixResult, result);
    bindFormulaInsertHandlers(els.matrixResult);
    els.matrixResult.hidden = false;
  }

  function renderMatrixSearch(query) {
    if (!els.matrixSearchResults) return false;
    const matches = !query ? [] : Object.entries(MATRIX_TYPES).filter(([kind, type]) =>
      [kind.replaceAll('_', ' '), I18N.zh[type.labelKey], I18N.en[type.labelKey]]
        .some(label => label.toLowerCase().includes(query))
    );
    els.matrixSearchResults.hidden = matches.length === 0;
    els.matrixSearchResults.innerHTML = matches.length ? `
      <p class="setting-desc" data-i18n="matrix.searchTypes">${t('matrix.searchTypes')}</p>
      <div class="matrix-search-types">
        ${matches.map(([kind, type]) => `
          <button class="action-btn" type="button" data-matrix-kind="${kind}" data-i18n="${type.labelKey}">
            ${escapeHtml(t(type.labelKey))}
          </button>`).join('')}
      </div>` : '';
    els.matrixSearchResults.querySelectorAll('[data-matrix-kind]').forEach(button => {
      button.addEventListener('click', () => {
        const kind = els.matrixForm.elements.namedItem('kind');
        kind.value = button.dataset.matrixKind;
        els.matrixForm.closest('details').open = true;
        updateMatrixFields();
        invalidateMatrixResult();
        kind.focus();
      });
    });
    return matches.length > 0;
  }

  // ── Shorthand ──
  async function loadShorthands() {
    try {
      const items = await apiJson('/api/shorthands');
      allShorthands = items || [];
      renderShorthands();
    } catch (e) {
      els.shorthandGrid.innerHTML = `<div class="empty-state"><div class="text">${t('shorthand.loadError')}</div></div>`;
    }
  }

  function renderShorthands() {
    const query = els.shorthandSearch?.value.trim().toLowerCase() || '';
    const items = !query ? allShorthands : allShorthands.filter(item =>
      (item.key || '').toLowerCase().includes(query)
        || (item.value || '').toLowerCase().includes(query)
    );
    const matrixMatches = renderMatrixSearch(query);
    if (!items || !items.length) {
      if (matrixMatches) {
        els.shorthandGrid.innerHTML = '';
        return;
      }
      const msg = allShorthands.length ? t('shorthand.noMatch') : t('shorthand.emptyCustom');
      els.shorthandGrid.innerHTML = `<div class="empty-state"><div class="text">${msg}</div></div>`;
      return;
    }
    els.shorthandGrid.innerHTML = items.map((i, index) => `
      <div class="shorthand-card formula-click-target" data-shorthand-index="${index}" title="${t('shorthand.insertTitle')}">
        <div class="shorthand-card-head">
          <div class="shorthand-key">${escapeHtml(i.key)}</div>
          ${i.editable ? `<button class="action-btn shorthand-delete" title="${t('shorthand.deleteTitle')}" data-delete-key="${escapeHtml(i.key)}">×</button>` : ''}
        </div>
        <div class="shorthand-render" data-shorthand-render="${index}">${escapeHtml(i.value)}</div>
        <div class="shorthand-val">${escapeHtml(i.value)}</div>
      <div class="shorthand-actions">
          <button class="action-btn shorthand-action" data-shorthand-use="${index}" title="${t('shorthand.insertTitle')}" aria-label="${t('shorthand.insertTitle')}">${t('shorthand.use')}</button>
          <button class="action-btn shorthand-action" data-shorthand-copy-latex="${index}" title="${t('shorthand.copyLatex')}" aria-label="${t('shorthand.copyLatex')}">LaTeX</button>
          <button class="action-btn shorthand-action" data-shorthand-copy-markdown="${index}" title="${t('shorthand.copyMarkdown')}" aria-label="${t('shorthand.copyMarkdown')}">MD</button>
        </div>
      </div>
    `).join('');

    els.shorthandGrid.querySelectorAll('.shorthand-card').forEach(card => {
      const item = items[Number(card.dataset.shorthandIndex)];
      card.dataset.insertText = markdownFormula(item.value);
    });
    els.shorthandGrid.querySelectorAll('[data-shorthand-render]').forEach(target => {
      const item = items[Number(target.dataset.shorthandRender)];
      renderKatexPreview(target, latexForRender(item.value), '', false);
    });
    bindFormulaInsertHandlers(els.shorthandGrid);
    els.shorthandGrid.querySelectorAll('[data-shorthand-use]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const item = items[Number(e.currentTarget.dataset.shorthandUse)];
        insertAtCursor(markdownFormula(item.value));
      });
    });
    els.shorthandGrid.querySelectorAll('[data-shorthand-copy-latex]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const item = items[Number(e.currentTarget.dataset.shorthandCopyLatex)];
        copyToClipboard(item.value);
        els.shorthandSaveStatus.textContent = t('shorthand.copied');
      });
    });
    els.shorthandGrid.querySelectorAll('[data-shorthand-copy-markdown]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const item = items[Number(e.currentTarget.dataset.shorthandCopyMarkdown)];
        copyToClipboard(markdownFormula(item.value));
        els.shorthandSaveStatus.textContent = t('shorthand.copied');
      });
    });
    els.shorthandGrid.querySelectorAll('[data-delete-key]').forEach(btn => {
      btn.addEventListener('click', async e => {
        e.stopPropagation();
        await deleteShorthand(e.currentTarget.dataset.deleteKey);
      });
    });
  }

  async function addShorthandFromForm() {
    const key = (els.shorthandKeyInput.value || '').trim();
    const value = (els.shorthandValueInput.value || '').trim();
    if (!key || !value) {
      els.shorthandSaveStatus.textContent = t('shorthand.fillRequired');
      return;
    }
    els.shorthandSaveStatus.textContent = t('shorthand.saving');
    try {
      await apiAddShorthand(key, value);
      els.shorthandKeyInput.value = '';
      els.shorthandValueInput.value = '';
      els.shorthandSaveStatus.textContent = t('shorthand.saved');
      await loadShorthands();
    } catch (e) {
      els.shorthandSaveStatus.textContent = String(e).replace(/^Error:\s*/, '');
    }
  }

  async function deleteShorthand(key) {
    els.shorthandSaveStatus.textContent = t('shorthand.deleting');
    try {
      await apiDeleteShorthand(key);
      els.shorthandSaveStatus.textContent = t('shorthand.deleted');
      await loadShorthands();
    } catch (e) {
      els.shorthandSaveStatus.textContent = String(e).replace(/^Error:\s*/, '');
    }
  }

  // Client-side preset search (data already fully loaded)
  if (els.shorthandSearch) {
    els.shorthandSearch.addEventListener('input', renderShorthands);
  }

  // ── History ──
  let historyData = [];
  let runLogData = [];
  let runLogOffset = 0;
  let runLogHasMore = false;
  let runLogLoading = false;
  let runLogRequest = 0;
  const RUN_LOG_PAGE_SIZE = 40;

  async function apiRunLogs(q, operation, status, limit, offset) {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
    });
    if (q) params.set('q', q);
    if (operation && operation !== 'all') params.set('operation', operation);
    if (status && status !== 'all') params.set('status', status);
    return await apiJson(`/api/runs?${params.toString()}`);
  }

  async function apiRunLogDetail(runId) {
    return await apiJson(`/api/runs/${encodeURIComponent(runId)}`);
  }

  async function loadRunLogs({ append = false } = {}) {
    if (!els.runLogList || (append && runLogLoading)) return;
    const request = ++runLogRequest;
    runLogLoading = true;
    els.runLogList.setAttribute('aria-busy', 'true');
    if (!append) {
      els.runLogList.innerHTML = `<div class="empty-state"><div class="text">${t('runs.loading')}</div></div>`;
    }
    if (els.loadMoreRunsBtn) els.loadMoreRunsBtn.disabled = true;
    const offset = append ? runLogOffset : 0;
    try {
      const page = await apiRunLogs(
        (els.runLogSearch?.value || '').trim(),
        els.runLogOperation?.value || 'all',
        els.runLogStatus?.value || 'all',
        RUN_LOG_PAGE_SIZE,
        offset,
      );
      if (request !== runLogRequest) return;
      runLogData = append ? runLogData.concat(page) : page;
      runLogOffset = offset + page.length;
      runLogHasMore = page.length === RUN_LOG_PAGE_SIZE;
      renderRunLogs(runLogData);
    } catch (e) {
      if (request === runLogRequest && !append) {
        els.runLogList.innerHTML = `<div class="empty-state"><div class="text">${t('runs.loadError')}</div></div>`;
      }
    } finally {
      if (request === runLogRequest) {
        runLogLoading = false;
        els.runLogList.setAttribute('aria-busy', 'false');
        if (els.loadMoreRunsBtn) {
          els.loadMoreRunsBtn.disabled = false;
          els.loadMoreRunsBtn.hidden = !runLogHasMore;
        }
      }
    }
  }

  function runLogDetailHtml(run) {
    const tools = Array.isArray(run.tool_names) ? run.tool_names : [];
    const trace = Array.isArray(run.trace) ? run.trace : [];
    return `
      <div class="run-detail-grid">
        <span>run_id</span><span>${escapeHtml(run.run_id || '')}</span>
        <span>backend</span><span>${escapeHtml(run.backend || '')}</span>
        <span>model_role</span><span>${escapeHtml(run.model_role || '')}</span>
        <span>model</span><span>${escapeHtml(run.model_name || '')}</span>
        <span>status_code</span><span>${escapeHtml(run.status_code || '')}</span>
        <span>stop_reason</span><span>${escapeHtml(run.stop_reason || '')}</span>
        <span>tools</span><span>${escapeHtml(tools.join(' → '))}</span>
        <span>input</span><span>${escapeHtml(`${run.input_mime || ''} ${run.input_bytes || 0} bytes`)}</span>
      </div>
      ${trace.length ? `<div class="run-trace"><strong>${t('runs.trace')}</strong>\n${escapeHtml(JSON.stringify(trace, null, 2))}</div>` : ''}
    `;
  }

  function renderRunLogs(items) {
    if (!els.runLogList) return;
    if (!items.length) {
      els.runLogList.innerHTML = `<div class="empty-state"><div class="text">${t('runs.empty')}</div></div>`;
      return;
    }
    els.runLogList.innerHTML = items.map((run, index) => {
      const ok = run.status === 'success';
      const input = run.input_text || '';
      const output = run.output_latex || '';
      const error = run.error_message || '';
      const metrics = [
        `${Number(run.latency_ms || 0).toFixed(0)} ms`,
        t('runs.tokens', { count: Number(run.tokens_used || 0) }),
        t('runs.tools', { count: Number(run.tool_call_count || 0) }),
      ];
      return `
        <div class="history-item run-log-item" data-run-index="${index}">
          <div class="history-input">
            <div class="run-log-head">
              <span class="history-type">${escapeHtml(run.operation || 'run')}</span>
              <span class="run-status ${ok ? 'success' : 'error'}">${t(ok ? 'runs.success' : 'runs.error')}</span>
              ${run.operation === 'completion' && run.stop_reason === 'mutation_scope_review_required' ? `<span class="run-status" data-i18n="runs.notCommitted">${t('runs.notCommitted')}</span>` : ''}
              ${typeof run.valid === 'boolean' ? `<span class="valid-badge ${run.valid ? 'ok' : 'err'}">${t(run.valid ? 'result.valid' : 'result.invalid')}</span>` : ''}
              <span class="history-time">${escapeHtml(formatHistoryTime(run.created_at))}</span>
              <span class="history-time">${escapeHtml(String(run.run_id || '').slice(0, 12))}</span>
            </div>
            <div class="run-input">${escapeHtml(input)}</div>
            ${output ? `<div class="run-output">${escapeHtml(output)}</div>` : ''}
            ${error ? `<div class="run-error">${escapeHtml(error)}</div>` : ''}
            <div class="run-metrics">
              ${metrics.map(value => `<span>${escapeHtml(value)}</span>`).join('')}
              <span>${escapeHtml([run.model_role, run.model_name].filter(Boolean).join(' · '))}</span>
            </div>
            <div class="run-detail">${runLogDetailHtml(run)}</div>
          </div>
        </div>
      `;
    }).join('');
    els.runLogList.querySelectorAll('[data-run-index]').forEach(row => {
      row.addEventListener('click', async () => {
        const index = Number(row.dataset.runIndex);
        const run = items[index];
        const opening = !row.classList.contains('expanded');
        row.classList.toggle('expanded');
        if (!opening || row.dataset.detailLoaded === 'true') return;
        if (!run.trace_available) {
          row.dataset.detailLoaded = 'true';
          return;
        }
        const detailNode = row.querySelector('.run-detail');
        if (detailNode) detailNode.textContent = t('runs.loadingDetail');
        try {
          const detail = await apiRunLogDetail(run.run_id);
          items[index] = detail;
          row.dataset.detailLoaded = 'true';
          if (detailNode) detailNode.innerHTML = runLogDetailHtml(detail);
        } catch (e) {
          if (detailNode) detailNode.textContent = t('runs.detailLoadError');
        }
      });
    });
  }

  function setHistoryView(view) {
    historyView = view === 'runs' ? 'runs' : 'results';
    if (els.historyResultsPanel) els.historyResultsPanel.hidden = historyView !== 'results';
    if (els.runLogsPanel) els.runLogsPanel.hidden = historyView !== 'runs';
    els.historyViewSwitch?.querySelectorAll('[data-history-view]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.historyView === historyView);
    });
    if (historyView === 'runs') loadRunLogs();
    else loadHistory();
  }

  function normalizeHistoryItem(item) {
    return {
      id: Number(item.id || 0),
      input: item.input_text || item.input || '',
      type: item.input_type || item.type || 'nl',
      latex: item.latex || '',
      intent: item.intent || '',
      source: item.source || '',
      renderMode: item.render_mode || item.renderMode || renderMode,
      valid: item.valid !== undefined ? Boolean(item.valid) : true,
      latencyMs: Number(item.latency_ms || item.latencyMs || 0),
      tokensUsed: Number(item.tokens_used || item.tokensUsed || 0),
      time: item.created_at || item.time || '',
    };
  }

  function normalizeLocalHistoryItem(item) {
    let input = item.input_text || item.input || '';
    let type = item.input_type || item.type || 'nl';
    if (input.startsWith('[补全] ')) {
      type = 'completion';
      input = input.slice('[补全] '.length);
    } else if (input.startsWith('[OCR] ')) {
      type = 'ocr';
      input = input.slice('[OCR] '.length);
    }
    return normalizeHistoryItem({
      ...item,
      input_text: input,
      input_type: type,
      created_at: item.created_at || item.time,
    });
  }

  function saveHistoryFallback(entry, result) {
    // Pending/rejected candidates must not re-enter adoption through local history.
    if (!window.TeXadaReview.canAdopt(result)) return;
    const localEntry = normalizeHistoryItem({
      ...entry,
      created_at: new Date().toISOString(),
    });
    historyData.unshift(localEntry);
    if (historyData.length > 100) historyData.pop();
    localStorage.setItem('texada-history', JSON.stringify(historyData.slice(0, 100)));
  }

  function loadHistoryLocal() {
    try {
      const raw = JSON.parse(localStorage.getItem('texada-history') || '[]');
      historyData = raw.map(normalizeLocalHistoryItem);
    } catch (e) {
      historyData = [];
    }
  }

  function filterHistoryItems(items) {
    const q = (els.historySearch?.value || '').trim().toLowerCase();
    return items.filter(item => {
      if (historyType !== 'all' && item.type !== historyType) return false;
      if (!q) return true;
      return [item.input, item.latex, item.intent, item.source, item.type]
        .some(value => String(value || '').toLowerCase().includes(q));
    });
  }

  async function apiHistory(q, type, limit = 80) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (q) params.set('q', q);
    if (type && type !== 'all') params.set('type', type);
    return await apiJson(`/api/history?${params.toString()}`);
  }

  async function loadHistory() {
    clearHistoryPreview();
    const q = (els.historySearch?.value || '').trim();
    els.historyList.setAttribute('aria-busy', 'true');
    els.historyList.innerHTML = `<div class="empty-state"><div class="text">${t('history.loading')}</div></div>`;
    try {
      const items = await apiHistory(q, historyType);
      historyData = items.map(normalizeHistoryItem);
      renderHistory(historyData);
    } catch (e) {
      loadHistoryLocal();
      const fallback = filterHistoryItems(historyData);
      if (fallback.length) {
        renderHistory(fallback);
      } else {
        els.historyList.innerHTML = `<div class="empty-state"><div class="text">${t('history.loadError')}</div></div>`;
      }
    } finally {
      els.historyList.setAttribute('aria-busy', 'false');
    }
  }

  function historyTypeLabel(type) {
    return t(`history.type.${type || 'nl'}`);
  }

  function formatHistoryTime(value) {
    if (!value) return '';
    const date = typeof value === 'number'
      ? new Date(value)
      : new Date(String(value).replace(' ', 'T'));
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString(uiLanguage === 'en' ? 'en-US' : 'zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function reuseHistoryInput(item) {
    if (!item.input) return;
    if (item.type === 'matrix' || item.input.startsWith('矩阵预设 ')) {
      if (restoreMatrixHistory(item)) setIntent('↺', t('history.reuseMatrix'));
      return;
    }
    if (item.type === 'completion') {
      els.completeInput.value = item.input;
      els.completeInput.dispatchEvent(new Event('input', { bubbles: true }));
      switchTab('complete');
      setTimeout(() => els.completeInput.focus(), 50);
      setIntent('↺', t('history.reuseCompletion'));
      return;
    }
    els.nlInput.value = item.input;
    els.nlInput.dispatchEvent(new Event('input', { bubbles: true }));
    switchTab('nl');
    setTimeout(() => els.nlInput.focus(), 50);
    setIntent('↺', t('history.reuseNl'));
  }

  function clearHistoryPreview() {
    const panel = els.historyPreview;
    if (!panel) return;
    panel.hidden = true;
    // Discard stale content and closures when history changes. Do not move focus
    // here: refresh/filter can run while the user is typing in the search box.
    for (const name of ['input', 'source', 'math', 'time']) {
      panel.querySelector(`[data-history-preview-${name}]`).textContent = '';
    }
    for (const name of ['copy-latex', 'copy-markdown', 'reuse', 'close']) {
      panel.querySelector(`[data-history-preview-${name}]`).onclick = null;
    }
    panel.querySelector('[data-history-preview-error]').hidden = true;
  }

  function viewHistoryResult(item) {
    if (!item || typeof item.latex !== 'string' || !item.latex.trim()) return;
    const panel = els.historyPreview;
    if (!panel) return;
    // Viewing is not reuse: never alter a live draft, global render mode, lastResult,
    // revision, or tab. Legacy records need only their saved TeX, not a valid spec.
    const snapshot = Object.freeze({ ...item });
    const returnFocus = document.activeElement;
    const node = name => panel.querySelector(`[data-history-preview-${name}]`);
    const typeKey = `history.type.${snapshot.type || 'nl'}`;
    node('type').dataset.i18n = typeKey;
    node('type').textContent = historyTypeLabel(snapshot.type || 'nl');
    const statusKey = snapshot.valid ? 'result.valid' : 'result.invalid';
    node('valid').dataset.i18n = statusKey;
    node('valid').textContent = t(statusKey);
    node('valid').className = `valid-badge ${snapshot.valid ? 'ok' : 'err'}`;
    node('time').textContent = formatHistoryTime(snapshot.time);
    node('input').textContent = snapshot.input || '';
    node('source').textContent = snapshot.latex;
    const preview = node('math');
    // The snapshot is always visually previewed, even when originally saved in
    // source mode. Full, unchanged source remains available in the details view.
    renderKatexPreview(preview, latexForRender(snapshot.latex));
    preview.scrollLeft = 0;
    node('error').hidden = preview.dataset.renderState !== 'source';
    node('error').textContent = t('history.renderUnavailable');
    node('copy-latex').onclick = () => copyToClipboard(snapshot.latex);
    node('copy-markdown').onclick = () => copyToClipboard(markdownFormula(snapshot.latex));
    node('reuse').hidden = snapshot.type === 'ocr' || !snapshot.input;
    node('reuse').onclick = () => reuseHistoryInput(snapshot);
    node('close').onclick = () => {
      clearHistoryPreview();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
    panel.hidden = false;
    panel.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'nearest' });
  }

  function renderHistory(items) {
    if (!items.length) {
      els.historyList.innerHTML = `<div class="empty-state"><div class="text">${t('history.empty')}</div></div>`;
      return;
    }
    els.historyList.innerHTML = items.slice(0, 80).map((h, index) => {
      const canReuse = h.type !== 'ocr' && h.input;
      const statusKey = h.valid ? 'result.valid' : 'result.invalid';
      const latexPreview = h.latex.length > 80 ? `${h.latex.substring(0, 80)}...` : h.latex;
      return `
      <div class="history-item" data-history-index="${index}" title="${t('history.viewTitle')}">
        <div class="history-input">
          <div class="history-input-head">
            <span class="history-type">${escapeHtml(historyTypeLabel(h.type))}</span>
            <span class="history-time">${escapeHtml(formatHistoryTime(h.time))}</span>
            <span class="valid-badge ${h.valid ? 'ok' : 'err'}">${t(statusKey)}</span>
          </div>
          <div class="history-input-text">${escapeHtml(h.input)}</div>
          <div class="history-input-meta">
            <span class="history-latex">${escapeHtml(latexPreview)}</span>
          </div>
        </div>
        <div class="history-actions">
          <button class="action-btn history-action" data-history-view-result="${index}" title="${t('history.viewTitle')}" aria-label="${t('history.viewTitle')}">${t('history.view')}</button>
          ${canReuse ? `<button class="action-btn history-action" data-history-reuse="${index}" title="${t('history.reuseInput')}" aria-label="${t('history.reuseInput')}">${t('history.reuseInput')}</button>` : ''}
          <button class="action-btn history-action" data-history-copy-latex="${index}" title="${t('history.copyLatex')}" aria-label="${t('history.copyLatex')}">LaTeX</button>
          <button class="action-btn history-action" data-history-copy-markdown="${index}" title="${t('history.copyMarkdown')}" aria-label="${t('history.copyMarkdown')}">MD</button>
        </div>
      </div>
      `;
    }).join('');

    els.historyList.querySelectorAll('[data-history-index]').forEach(row => {
      row.addEventListener('click', e => {
        if (e.target.closest('button')) return;
        viewHistoryResult(items[Number(e.currentTarget.dataset.historyIndex)]);
      });
    });
    els.historyList.querySelectorAll('[data-history-reuse]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        reuseHistoryInput(items[Number(e.currentTarget.dataset.historyReuse)]);
      });
    });
    els.historyList.querySelectorAll('[data-history-view-result]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        viewHistoryResult(items[Number(e.currentTarget.dataset.historyViewResult)]);
      });
    });
    els.historyList.querySelectorAll('[data-history-copy-latex]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const item = items[Number(e.currentTarget.dataset.historyCopyLatex)];
        copyToClipboard(item.latex);
      });
    });
    els.historyList.querySelectorAll('[data-history-copy-markdown]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const item = items[Number(e.currentTarget.dataset.historyCopyMarkdown)];
        copyToClipboard(markdownFormula(item.latex));
      });
    });
  }

  if (els.historySearch) {
    let historySearchTimer = null;
    els.historySearch.addEventListener('input', () => {
      clearTimeout(historySearchTimer);
      historySearchTimer = setTimeout(loadHistory, 180);
    });
  }

  if (els.historyFilter) {
    els.historyFilter.addEventListener('click', e => {
      const btn = e.target.closest('[data-history-type]');
      if (!btn) return;
      historyType = btn.dataset.historyType || 'all';
      els.historyFilter.querySelectorAll('[data-history-type]').forEach(item => {
        item.classList.toggle('active', item === btn);
      });
      loadHistory();
    });
  }

  if (els.historyViewSwitch) {
    els.historyViewSwitch.addEventListener('click', e => {
      const btn = e.target.closest('[data-history-view]');
      if (btn) setHistoryView(btn.dataset.historyView);
    });
  }
  if (els.refreshHistoryBtn) {
    els.refreshHistoryBtn.addEventListener('click', () => loadHistory());
  }

  if (els.runLogSearch) {
    let runSearchTimer = null;
    els.runLogSearch.addEventListener('input', () => {
      clearTimeout(runSearchTimer);
      runSearchTimer = setTimeout(loadRunLogs, 180);
    });
  }
  if (els.runLogOperation) {
    els.runLogOperation.addEventListener('change', () => loadRunLogs());
  }
  if (els.runLogStatus) {
    els.runLogStatus.addEventListener('change', () => loadRunLogs());
  }
  if (els.loadMoreRunsBtn) {
    els.loadMoreRunsBtn.addEventListener('click', () => {
      loadRunLogs({ append: true });
    });
  }
  if (els.refreshRunsBtn) {
    els.refreshRunsBtn.addEventListener('click', () => loadRunLogs());
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g,'&amp;')
      .replace(/</g,'&lt;')
      .replace(/>/g,'&gt;')
      .replace(/"/g,'&quot;')
      .replace(/'/g,'&#39;');
  }

  uiLanguage = normalizeLanguage(localStorage.getItem('texada-ui-language') || uiLanguage);
  uiZoom = normalizeZoom(localStorage.getItem('texada-ui-zoom') || uiZoom);
  applyZoom();
  applyLanguage();
  window.addEventListener('resize', updateAppVisualSize);
  await loadRuntimeConfig();
  await loadUiSettings();

  // ── Auto-focus on show ──
  async function onWindowShown() {
    const ready = await checkBackend({ starting: isDesktop });
    if (!ready && isDesktop) waitForBackendStartup();
    if (currentTab === 'nl') {
      els.nlInput.focus();
    }
  }

  // Listen for Tauri window show events
  if (isTauri && window.__TAURI__.event) {
    window.__TAURI__.event.listen('tauri://focus', onWindowShown);
  }

  // Also run on load
  onWindowShown();
  setInterval(pollLlamaStatus, 5000);

  // ── Blur hide ──
  if (isTauri) {
    window.addEventListener('blur', () => {
      // Optional: auto-hide when focus leaves the window
      // invoke('hide_window');
    });
  }

  // ── Drag support on header ──
  // Tauri with -webkit-app-region: drag handles this automatically

  console.log('TeXada Shell loaded. Tauri:', isTauri);
})();

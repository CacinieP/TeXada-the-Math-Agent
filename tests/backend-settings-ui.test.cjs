'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../tauri-shell/src/main.js'), 'utf8');
const settings = source.slice(source.indexOf('  async function loadBackendSettings()'), source.indexOf('  // ── llama-server runtime'));
const visibility = source.slice(source.indexOf('  function llamaSettingsDraft()'), source.indexOf('  function renderLlamaStatus'));
const defaults = {
  backend: 'llama_server', ollama_host: 'http://localhost:11434', model_name: 'text-a', vision_model_name: 'ocr-b',
  openai_base_url: 'https://example.test/v1', openai_model_name: 'remote-text', openai_vision_model_name: 'remote-ocr',
  openai_api_key_set: true, openai_vision_api_key_set: true, openai_vision_base_url: 'https://ocr.example.test/v1', inference_timeout_seconds: 90, api_request_timeout_seconds: 240,
  llama_server_host: 'http://127.0.0.1:8080', llama_server_binary: '', llama_models_dir: '',
};
function fixture() {
  const panels = ['llama_server', 'ollama', 'openai_compatible', 'llama_server', 'llama_server'].map(backendPanel => ({dataset: {backendPanel}, hidden: false}));
  const els = {hfMirrorInput: {checked: false}};
  for (const name of ['backendSelect', 'ollamaHostInput', 'localModelInput', 'localVisionModelInput', 'openaiEndpointInput', 'openaiModelInput', 'openaiVisionModelInput', 'openaiVisionEndpointInput', 'openaiVisionKeyInput', 'openaiKeyInput', 'inferenceTimeoutInput', 'apiTimeoutInput', 'llamaHostInput', 'llamaBinaryInput', 'llamaModelsDirInput', 'backendSaveStatus', 'btnLlamaStart', 'btnLlamaStop', 'btnLlamaPull']) els[name] = { value: '', disabled: false, textContent: '' };
  const nodes = {'backend-save-note': {hidden: false}, 'btn-save-backend': {disabled: false}};
  const sent = [];
  let persisted = {...defaults};
  const context = {
    els, savedBackend: null, savedLlamaSettings: null, backendControlsBusy: false, DEFAULT_REQUEST_TIMEOUT_MS: 240000,
    document: {querySelectorAll: () => panels, getElementById: id => nodes[id]}, t: key => key,
    apiGetBackendSettings: async () => ({...persisted}),
    apiSaveBackendSettings: async payload => { sent.push({...payload}); persisted = {...persisted, ...payload}; return {...persisted}; },
    refreshLlamaStatus: async () => {}, checkBackend: async () => {},
  };
  vm.createContext(context); vm.runInContext(settings + visibility, context);
  return {context, els, panels, nodes, sent, persisted: () => persisted};
}

test('three backend choices show only their own fields and retain text/OCR drafts', async () => {
  const f = fixture(); await f.context.loadBackendSettings();
  f.els.localModelInput.value = 'draft-text'; f.els.localVisionModelInput.value = 'draft-ocr';
  for (const backend of ['ollama', 'openai_compatible', 'llama_server']) {
    f.els.backendSelect.value = backend; f.context.updateLlamaSectionVisibility();
    for (const panel of f.panels) assert.equal(panel.hidden, panel.dataset.backendPanel !== backend);
  }
  assert.equal(f.els.localModelInput.value, 'draft-text'); assert.equal(f.els.localVisionModelInput.value, 'draft-ocr');
});

test('saving local settings cannot overwrite hidden remote drafts or transmit their API key', async () => {
  const f = fixture(); await f.context.loadBackendSettings();
  f.els.openaiKeyInput.value = 'unsaved-private-key'; f.els.openaiVisionKeyInput.value = 'ocr-draft-key'; f.els.openaiEndpointInput.value = 'invalid hidden draft';
  f.els.backendSelect.value = 'ollama'; f.els.localModelInput.value = 'new-text'; f.els.localVisionModelInput.value = 'new-ocr';
  await f.context.saveBackendSettings();
  assert.deepEqual(Object.keys(f.sent[0]).sort(), ['backend','inference_timeout_seconds','api_request_timeout_seconds','ollama_host','model_name','vision_model_name'].sort());
  assert.equal(f.persisted().openai_base_url, defaults.openai_base_url); assert.equal(f.els.openaiKeyInput.value, 'unsaved-private-key');
  assert.equal(f.els.openaiVisionKeyInput.value, 'ocr-draft-key');
  await f.context.loadBackendSettings();
  assert.equal(f.els.localModelInput.value, 'new-text'); assert.equal(f.els.localVisionModelInput.value, 'new-ocr');
});

test('built-in save leaves Ollama models untouched; remote save keeps separate roles and blank key unchanged', async () => {
  const f = fixture(); await f.context.loadBackendSettings();
  f.els.localModelInput.value = ''; await f.context.saveBackendSettings();
  assert.equal(f.persisted().model_name, defaults.model_name);
  f.els.backendSelect.value = 'openai_compatible'; f.els.openaiModelInput.value = 'text-new'; f.els.openaiVisionModelInput.value = 'ocr-new';
  await f.context.saveBackendSettings(); assert.equal(f.persisted().openai_model_name, 'text-new'); assert.equal(f.persisted().openai_vision_model_name, 'ocr-new');
  assert.equal('openai_api_key' in f.sent[1], false);
  f.els.openaiKeyInput.value = 'new-key'; await f.context.saveBackendSettings();
  assert.equal(f.sent[2].openai_api_key, 'new-key'); assert.equal(f.els.openaiKeyInput.value, '');
});

test('unsaved backend and failed save keep runtime controls disabled; successful save enables them', async () => {
  const f = fixture(); await f.context.loadBackendSettings();
  f.els.backendSelect.value = 'ollama'; await f.context.saveBackendSettings();
  f.els.backendSelect.value = 'llama_server'; f.context.updateLlamaSectionVisibility();
  assert.equal(f.els.btnLlamaStart.disabled, true); assert.equal(f.nodes['backend-save-note'].hidden, false);
  const save = f.context.apiSaveBackendSettings;
  f.context.apiSaveBackendSettings = async () => {throw new Error('HTTP 422');};
  await f.context.saveBackendSettings();
  assert.equal(f.els.btnLlamaStart.disabled, true); assert.equal(f.els.backendSelect.disabled, false);
  f.context.apiSaveBackendSettings = save; await f.context.saveBackendSettings();
  assert.equal(f.els.btnLlamaStart.disabled, false); assert.equal(f.nodes['backend-save-note'].hidden, true);
});

test('in-flight saves disable controls and ignore duplicate save clicks', async () => {
  const f = fixture(); await f.context.loadBackendSettings();
  let finish;
  f.context.apiSaveBackendSettings = payload => new Promise(resolve => {finish = () => resolve({...defaults,...payload});});
  const saving = f.context.saveBackendSettings();
  assert.equal(f.els.backendSelect.disabled, true); assert.equal(f.els.btnLlamaStart.disabled, true);
  await f.context.saveBackendSettings(); finish(); await saving;
  assert.equal(f.els.backendSelect.disabled, false); assert.equal(f.els.btnLlamaStart.disabled, false);
});


test('editing runtime paths disables service actions until that exact draft is saved', async () => {
  const f = fixture(); await f.context.loadBackendSettings();
  f.els.llamaModelsDirInput.value = '/new-model-directory'; f.context.updateLlamaSectionVisibility();
  assert.equal(f.els.btnLlamaPull.disabled, true);
  await f.context.saveBackendSettings(); assert.equal(f.els.btnLlamaPull.disabled, false);
  f.els.llamaHostInput.value = 'http://127.0.0.1:8081'; f.context.updateLlamaSectionVisibility();
  assert.equal(f.els.btnLlamaStart.disabled, true);
});

test('a normalized host is displayed and reused on a mirror-only save', async () => {
  const f = fixture(); await f.context.loadBackendSettings();
  const canonical = 'http://127.0.0.1:8081';
  const save = f.context.apiSaveBackendSettings;
  f.context.apiSaveBackendSettings = async payload => ({
    ...await save(payload), llama_server_host: canonical,
  });
  f.els.llamaHostInput.value = '127.0.0.1:8081/v1';
  await f.context.saveBackendSettings();
  assert.equal(f.els.llamaHostInput.value, canonical);
  assert.equal(f.els.btnLlamaStart.disabled, false);
  f.els.hfMirrorInput.checked = true;
  await f.context.saveBackendSettings();
  assert.equal(f.sent[1].llama_server_host, canonical);
  assert.equal(f.sent[1].hf_mirror, true);
  assert.equal(f.els.btnLlamaPull.disabled, false);
});

test('a save response cannot overwrite or mark newer host and mirror drafts as saved', async () => {
  const f = fixture(); await f.context.loadBackendSettings();
  let finish;
  f.context.apiSaveBackendSettings = payload => new Promise(resolve => {
    finish = () => resolve({...defaults, ...payload, llama_server_host: 'http://127.0.0.1:8081'});
  });
  f.els.llamaHostInput.value = '127.0.0.1:8081';
  const saving = f.context.saveBackendSettings();
  f.els.llamaHostInput.value = '127.0.0.1:8082';
  f.els.hfMirrorInput.checked = true;
  finish(); await saving;
  assert.equal(f.els.llamaHostInput.value, '127.0.0.1:8082');
  assert.equal(f.els.hfMirrorInput.checked, true);
  assert.equal(f.els.btnLlamaPull.disabled, true);
  f.els.llamaHostInput.value = 'http://127.0.0.1:8081';
  f.context.updateLlamaSectionVisibility();
  assert.equal(f.els.btnLlamaPull.disabled, true);
  f.els.hfMirrorInput.checked = false;
  f.context.updateLlamaSectionVisibility();
  assert.equal(f.els.btnLlamaPull.disabled, false);
});


test('remote text and OCR each save their own endpoint, model and key', async () => {
  const f = fixture(); await f.context.loadBackendSettings();
  f.els.backendSelect.value = 'openai_compatible';
  f.els.openaiEndpointInput.value = 'https://text.example.test/v1';
  f.els.openaiVisionEndpointInput.value = 'https://vision.example.test/v1';
  f.els.openaiKeyInput.value = 'text-key'; f.els.openaiVisionKeyInput.value = 'vision-key';
  await f.context.saveBackendSettings();
  assert.equal(f.sent[0].openai_base_url, 'https://text.example.test/v1');
  assert.equal(f.sent[0].openai_vision_base_url, 'https://vision.example.test/v1');
  assert.equal(f.sent[0].openai_api_key, 'text-key');
  assert.equal(f.sent[0].openai_vision_api_key, 'vision-key');
  assert.equal(f.els.openaiKeyInput.value, ''); assert.equal(f.els.openaiVisionKeyInput.value, '');
  await f.context.saveBackendSettings();
  assert.equal('openai_vision_api_key' in f.sent[1], false);
});

test('unverified and failed inference stay visible without restarting API wait', async () => {
  const statusSource = source.slice(source.indexOf('  function backendStatusText('), source.indexOf('  async function apiJson('));
  const checkSource = source.slice(source.indexOf('  async function checkBackend('), source.indexOf('  function waitForBackendStartup('));
  for (const status of ['unverified', 'inference_failed']) {
    const info = {backend: 'ollama', status, ready: false, message: 'Inference needs attention', next_action: 'Switch to built-in llama-server'};
    const classes = new Set();
    const dot = {classList: {add: value => classes.add(value)}};
    const span = {};
    const statusDot = {querySelector: selector => selector === '.dot' ? dot : span};
    const context = {els: {statusDot}, t: key => key, isTauri: false, apiJson: async () => info,
      backendControlsBusy: false, pendingStatus: null, isLlamaBackend: false};
    vm.createContext(context); vm.runInContext(statusSource + checkSource, context);
    assert.equal(await context.checkBackend(), true); // API reachable, inference not ready
    assert.equal(span.textContent, info.message);
    assert.match(statusDot.title, /Switch to built-in/);
    assert.ok(classes.has('offline'));
    if (status === 'unverified') assert.ok(classes.has('warning'));
  }
});

const readyLlama = {
  backend: 'llama_server', ready: true, status: 'ready', service_reachable: true,
  model: 'MiniCPM-V-4.7-1B', endpoint: 'http://127.0.0.1:19117/v1',
};
const stoppedLlama = { ...readyLlama, status: 'stopped', ready: false, service_reachable: false };

function llamaFixture() {
  const { context, els } = fixture();
  const classes = new Set();
  const dot = { set className(value) { classes.clear(); }, classList: { add: value => classes.add(value) } };
  const label = {};
  els.statusDot = { querySelector: selector => selector === '.dot' ? dot : label };
  els.llamaStatusText = {};
  els.backendSelect.value = 'llama_server';
  Object.assign(context, {
    isTauri: true, pendingStatus: null, backendStartupPromise: null, isLlamaBackend: false,
    savedBackend: 'llama_server', savedLlamaSettings: { host: '', binary: '', models: '', mirror: false },
    invoke: async () => readyLlama, apiJson: async () => readyLlama,
  });
  context.document.hasFocus = () => true;
  const status = source.slice(source.indexOf('  function backendStatusText('), source.indexOf('  async function apiJson('));
  const checks = source.slice(source.indexOf('  async function checkBackend('), source.indexOf('  function waitForBackendStartup('));
  const service = source.slice(source.indexOf('  async function apiLlamaJson('), source.indexOf('  async function llamaPull('));
  vm.runInContext(status + checks + service, context);
  return { context, els, classes, label };
}

test('a reachable service or stale ready flag alone cannot turn the llama model badge green', async () => {
  const { context, els, classes, label } = llamaFixture();
  for (const overrides of [
    { status: 'model_unavailable' }, { status: 'starting' }, { status: 'ok' },
    { ready: false }, { ready: undefined }, { service_reachable: false }, { service_reachable: null },
  ]) {
    context.invoke = async () => ({ ...readyLlama, ...overrides, message: 'Wrong model', next_action: 'Start TeXada' });
    assert.equal(await context.checkBackend(), true);
    assert.ok(classes.has('warning') || classes.has('offline'));
    assert.notEqual(label.textContent, readyLlama.model);
    assert.match(els.statusDot.title, /Wrong model/);
    assert.match(els.llamaStatusText.textContent, /Start TeXada/);
  }
});

test('start and stop update both displays and invalidate stale in-flight status probes', async () => {
  const { context, els, classes, label } = llamaFixture();
  let answerProbe;
  context.invoke = () => new Promise(resolve => { answerProbe = resolve; });
  const earlier = context.checkBackend();
  const paths = [];
  context.apiJson = async (path, options) => {
    paths.push(path);
    assert.equal(options.method, 'POST');
    return path.endsWith('/stop') ? stoppedLlama : { ...readyLlama, message: 'Alternate port' };
  };
  const starting = context.changeLlamaService('start');
  assert.ok(classes.has('warning'));
  assert.equal(els.btnLlamaStop.disabled, true);
  await starting;
  assert.equal(label.textContent, readyLlama.model);
  assert.match(els.llamaStatusText.textContent, /19117.*Alternate port/);
  assert.equal(els.btnLlamaStop.disabled, false);
  await context.changeLlamaService('stop');
  answerProbe(readyLlama);
  await earlier;
  assert.deepEqual(paths, ['/api/llama/start', '/api/llama/stop']);
  assert.equal(label.textContent, 'status.stopped');
  assert.ok(classes.has('offline'));
  assert.match(els.llamaStatusText.textContent, /status.stopped/);
});

test('a failed start clears the old online state and preserves the launch error', async () => {
  const { context, els, classes, label } = llamaFixture();
  await context.checkBackend();
  context.apiJson = async () => { throw new Error('GGUF failed to load'); };
  await context.changeLlamaService('start');
  assert.ok(classes.has('offline'));
  assert.equal(label.textContent, 'llama.startFailed');
  assert.match(els.statusDot.title, /GGUF failed to load/);
  assert.match(els.llamaStatusText.textContent, /GGUF failed to load/);
  assert.equal(els.btnLlamaStart.disabled, false);
});

test('polling notices a dead worker and settings save refreshes the header without focus changes', async () => {
  const { context, els, classes, label } = llamaFixture();
  await context.checkBackend();
  let polls = 0;
  context.invoke = async () => { polls++; return stoppedLlama; };
  context.document.hidden = true;
  await context.pollLlamaStatus();
  assert.equal(polls, 0);
  context.document.hidden = false;
  await Promise.all([context.pollLlamaStatus(), context.pollLlamaStatus()]);
  assert.equal(polls, 1);
  assert.ok(classes.has('offline'));
  context.apiJson = async path => {
    assert.equal(path, '/api/llama/status');
    return readyLlama;
  };
  await context.saveBackendSettings();
  assert.equal(label.textContent, readyLlama.model);
  assert.equal(classes.has('offline'), false);
  assert.match(els.llamaStatusText.textContent, /19117/);
});

test('mirror selection is saved only by the built-in backend and restored on reload', async () => {
  const f = fixture(); await f.context.loadBackendSettings();
  assert.equal(f.els.hfMirrorInput.checked, false);
  f.els.hfMirrorInput.checked = true;
  f.context.updateLlamaSectionVisibility();
  assert.equal(f.els.btnLlamaPull.disabled, true);
  await f.context.saveBackendSettings();
  assert.equal(f.sent[0].hf_mirror, true);
  assert.equal(f.els.btnLlamaPull.disabled, false);
  f.els.hfMirrorInput.checked = false;
  f.els.backendSelect.value = 'ollama'; await f.context.saveBackendSettings();
  assert.equal('hf_mirror' in f.sent[1], false);
  await f.context.loadBackendSettings();
  assert.equal(f.els.hfMirrorInput.checked, true);
});

/**
 * BYOK API Key Manager — stores keys in localStorage ONLY.
 * Keys never leave the user's browser. Never sent to any server.
 */
const ApiKeyManager = (function() {
  const STORAGE_PREFIX = 'certificado-ia_apikey_';

  const AI_SERVICES = {
    openai: {
      name: 'OpenAI',
      placeholder: 'sk-...',
      helpUrl: 'https://platform.openai.com/api-keys',
      prefix: 'sk-',
      required: false
    },
    openrouter: {
      name: 'OpenRouter',
      placeholder: 'sk-or-...',
      helpUrl: 'https://openrouter.ai/keys',
      prefix: 'sk-or-',
      required: false
    }
  };

  // openrouter (1 key → every provider) + native OpenAI
  const ENABLED_SERVICES = ['openrouter', 'openai'];

  // ── Model catalog (Hard Rule #19 + protocols/model-selection.md) ──
  // Route through OpenRouter so ONE BYOK key reaches every provider.
  // Refreshed from the LIVE OpenRouter ranking on 2026-08-06 (build day).
  const AI_MODELS = {
    claude: {
      label: 'Claude (Anthropic)',
      models: [
        { id: 'anthropic/claude-sonnet-5', name: 'Claude Sonnet 5 — recomendado' },
        { id: 'anthropic/claude-opus-5', name: 'Claude Opus 5 — topo' },
        { id: 'anthropic/claude-opus-5.6', name: 'Claude Opus 5.6' }
      ]
    },
    openai: {
      label: 'OpenAI',
      models: [
        { id: 'openai/gpt-5.6-sol', name: 'GPT-5.6 Sol' },
        { id: 'openai/gpt-5.5', name: 'GPT-5.5' },
        { id: 'openai/gpt-5.4-nano', name: 'GPT-5.4 Nano — econômico' }
      ]
    },
    google: {
      label: 'Google (Gemini)',
      models: [
        { id: 'google/gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
        { id: 'google/gemini-3.5-flash', name: 'Gemini 3.5 Flash' }
      ]
    },
    deepseek: {
      label: 'DeepSeek',
      models: [
        { id: 'deepseek/deepseek-v4-flash-0731', name: 'DeepSeek V4 Flash' },
        { id: 'deepseek/deepseek-v3.2', name: 'DeepSeek V3.2' }
      ]
    },
    trending: {
      label: 'Em alta (OpenRouter)',
      models: [
        { id: 'qwen/qwen3.8-max', name: 'Qwen3.8 Max' },
        { id: 'x-ai/grok-4.5', name: 'Grok 4.5 (xAI)' },
        { id: 'moonshotai/kimi-k3', name: 'Kimi K3 (Moonshot)' },
        { id: 'qwen/qwen3.7-flash', name: 'Qwen3.7 Flash' }
      ]
    },
    gratis: {
      label: 'Grátis (sem crédito na chave)',
      models: [
        { id: 'google/gemma-4-31b-it:free', name: 'Gemma 4 31B — grátis' },
        { id: 'nvidia/nemotron-3.5-super-vl:free', name: 'Nemotron 3.5 Super VL — grátis' }
      ]
    }
  };

  const DEFAULT_MODEL = 'anthropic/claude-sonnet-5';
  const MODEL_STORAGE_KEY = STORAGE_PREFIX + 'model';

  // COR-184: modelos que saíram do ar (ou têm data marcada para sair) → o sucessor. Quem tinha um deles salvo
  // no navegador segue no sucessor, em vez de receber erro na hora de gerar.
  const MODEL_SUCCESSOR = {
    'anthropic/claude-opus-5-fast': 'anthropic/claude-opus-5.6',
    'google/gemini-3.6-flash': 'google/gemini-3.8-flash',
    'openai/gpt-oss-20b:free': 'nvidia/nemotron-3.5-super-vl:free'
  };
  // O que a tela mostra é o que o pedido usa: id que não está mais na lista volta para o padrão.
  function liveModel(saved, lists, fallback) {
    const id = MODEL_SUCCESSOR[saved] || saved;
    const listed = Object.keys(lists).some(function(g) {
      return lists[g].models.some(function(m) { return m.id === id; });
    });
    return listed ? id : fallback;
  }
  function getModel() {
    try { return liveModel(localStorage.getItem(MODEL_STORAGE_KEY), AI_MODELS, DEFAULT_MODEL); }
    catch { return DEFAULT_MODEL; }
  }
  function setModel(modelId) {
    try { if (modelId) localStorage.setItem(MODEL_STORAGE_KEY, modelId); }
    catch { /* localStorage unavailable */ }
  }

  function renderModelPicker(selectId) {
    const select = document.getElementById(selectId || 'model-select');
    if (!select) return;
    select.innerHTML = '';
    const current = getModel();
    Object.keys(AI_MODELS).forEach(function(group) {
      const g = AI_MODELS[group];
      const og = document.createElement('optgroup');
      og.label = g.label;
      g.models.forEach(function(m) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.name;
        if (m.id === current) opt.selected = true;
        og.appendChild(opt);
      });
      select.appendChild(og);
    });
    select.addEventListener('change', function() { setModel(select.value); });
  }

  function getKey(service) {
    try { return localStorage.getItem(STORAGE_PREFIX + service) || ''; }
    catch { return ''; }
  }
  function setKey(service, key) {
    try {
      if (key) localStorage.setItem(STORAGE_PREFIX + service, key.trim());
      else localStorage.removeItem(STORAGE_PREFIX + service);
    } catch { /* localStorage not available */ }
  }
  function clearAllKeys() {
    ENABLED_SERVICES.forEach(function(svc) { localStorage.removeItem(STORAGE_PREFIX + svc); });
  }
  function hasRequiredKeys() {
    return ENABLED_SERVICES.some(function(svc) {
      const config = AI_SERVICES[svc];
      if (!config) return false;
      return !!getKey(svc);
    });
  }
  function getActiveKey() {
    for (let i = 0; i < ENABLED_SERVICES.length; i++) {
      const key = getKey(ENABLED_SERVICES[i]);
      if (key) return { service: ENABLED_SERVICES[i], key: key, config: AI_SERVICES[ENABLED_SERVICES[i]] };
    }
    return null;
  }

  function renderInputs(containerId) {
    const container = document.getElementById(containerId || 'key-inputs');
    if (!container) return;
    container.innerHTML = '';
    ENABLED_SERVICES.forEach(function(svc) {
      const config = AI_SERVICES[svc];
      if (!config) return;
      const currentKey = getKey(svc);
      const group = document.createElement('div');
      group.className = 'key-input-group';

      const label = document.createElement('label');
      label.setAttribute('for', 'key-' + svc);
      label.textContent = config.name + (config.required ? ' (obrigatório)' : ' (opcional)');

      const wrapper = document.createElement('div');
      wrapper.className = 'key-input-wrapper';

      const input = document.createElement('input');
      input.type = 'password';
      input.id = 'key-' + svc;
      input.placeholder = config.placeholder;
      input.value = currentKey;
      input.autocomplete = 'off';
      input.setAttribute('data-service', svc);

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'key-toggle';
      toggleBtn.textContent = 'Mostrar';
      toggleBtn.addEventListener('click', function() {
        if (input.type === 'password') { input.type = 'text'; toggleBtn.textContent = 'Ocultar'; }
        else { input.type = 'password'; toggleBtn.textContent = 'Mostrar'; }
      });

      const status = document.createElement('div');
      status.className = 'key-status' + (currentKey ? ' saved' : '');
      status.textContent = currentKey ? 'Chave salva localmente' : 'Nenhuma chave configurada';

      input.addEventListener('input', function() {
        const val = input.value.trim();
        setKey(svc, val);
        status.className = 'key-status' + (val ? ' saved' : '');
        status.textContent = val ? 'Chave salva localmente' : 'Nenhuma chave configurada';
        updateContinueButton();
      });

      wrapper.appendChild(input);
      wrapper.appendChild(toggleBtn);
      group.appendChild(label);
      group.appendChild(wrapper);
      group.appendChild(status);
      container.appendChild(group);
    });
    setupKeyScreenButtons();
    updateContinueButton();
  }

  function updateContinueButton() {
    const btn = document.getElementById('key-continue');
    if (btn) btn.disabled = !hasRequiredKeys();
  }

  function setupKeyScreenButtons() {
    const continueBtn = document.getElementById('key-continue');
    const skipBtn = document.getElementById('key-skip');
    if (continueBtn) continueBtn.onclick = function() { MembershipGate.showScreen('app-screen'); };
    if (skipBtn) skipBtn.onclick = function() { MembershipGate.showScreen('app-screen'); };
  }

  function setupModal() {
    const manageBtn = document.getElementById('manage-keys-btn');
    const modal = document.getElementById('key-modal');
    const closeBtn = document.getElementById('modal-close');
    const overlay = modal ? modal.querySelector('.modal-overlay') : null;
    const saveBtn = document.getElementById('modal-save');
    const clearBtn = document.getElementById('modal-clear');

    if (manageBtn && modal) {
      manageBtn.addEventListener('click', function() {
        renderInputs('modal-key-inputs');
        renderModelPicker('model-select-modal'); // no-op if the select is absent (COR-040)
        modal.style.display = 'flex';
      });
    }
    function closeModal() { if (modal) modal.style.display = 'none'; }
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    if (overlay) overlay.addEventListener('click', closeModal);
    if (saveBtn) saveBtn.addEventListener('click', closeModal);
    if (clearBtn) clearBtn.addEventListener('click', function() { clearAllKeys(); renderInputs('modal-key-inputs'); });
  }

  function init() {
    renderInputs('key-inputs');
    renderModelPicker('key-model-select'); // no-op if the select is absent (COR-040)
    setupModal();
  }

  return {
    init: init,
    getKey: getKey,
    setKey: setKey,
    clearAllKeys: clearAllKeys,
    hasRequiredKeys: hasRequiredKeys,
    getActiveKey: getActiveKey,
    renderInputs: renderInputs,
    ENABLED_SERVICES: ENABLED_SERVICES,
    AI_SERVICES: AI_SERVICES,
    AI_MODELS: AI_MODELS,
    getModel: getModel,
    setModel: setModel,
    renderModelPicker: renderModelPicker
  };
})();

window.ApiKeyManager = ApiKeyManager;

document.addEventListener('DOMContentLoaded', function() {
  ApiKeyManager.init();
});

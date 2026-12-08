// ── Feature Manager ─────────────────────────────────────────────────────────
const FEATURES = [
  { id: 'tab-manager-container',  label: 'Tab Manager' },
  { id: 'gemini-frame',           label: 'Gemini' },
  { id: 'pr-dashboard-container', label: 'GitHub' },
  { id: 'json-viewer-container',  label: 'JSON Viewer' },
];

async function loadFeatureStates() {
  const data = await chrome.storage.local.get('htspFeatures');
  const states = data.htspFeatures || {};
  FEATURES.forEach(f => {
    const enabled = states[f.id] !== false; // default ON
    const tab = document.querySelector(`.tab[data-target="${f.id}"]`);
    if (tab) tab.style.display = enabled ? '' : 'none';

    // Also update dropdown items
    const dropdownItem = document.querySelector(`.dropdown-item[data-target="${f.id}"]`);
    if (dropdownItem) dropdownItem.style.display = enabled ? '' : 'none';
  });

  // If the currently active tab was hidden, switch to first visible tab
  const activeTab = document.querySelector('.tab.active');
  if (activeTab && activeTab.style.display === 'none') {
    const firstVisible = document.querySelector('.tab:not([style*="display: none"])');
    if (firstVisible) switchTab(firstVisible.dataset.target);
  }
}

async function setFeatureEnabled(featureId, enabled) {
  const data = await chrome.storage.local.get('htspFeatures');
  const states = data.htspFeatures || {};
  states[featureId] = enabled;
  await chrome.storage.local.set({ htspFeatures: states });
  await loadFeatureStates();
}

// ── Tab Manager Settings ────────────────────────────────────────────────────
let dedupePatterns = [];

async function loadDedupePatterns() {
  const data = await chrome.storage.local.get('dedupePatterns');
  dedupePatterns = data.dedupePatterns || [];
}

async function saveDedupePatterns() {
  await chrome.storage.local.set({ dedupePatterns });
}

function renderDedupePatterns() {
  const listEl = document.getElementById('dedupe-pattern-list');
  if (!listEl) return;

  if (dedupePatterns.length === 0) {
    listEl.innerHTML = '<div class="dedupe-empty">No patterns added</div>';
    return;
  }

  listEl.innerHTML = dedupePatterns.map((p, i) => `
    <div class="dedupe-pattern-item" data-index="${i}">
      <span class="dedupe-pattern-text">${escapeSettingHtml(p)}</span>
      <div class="dedupe-pattern-edit-container hidden">
        <textarea class="dedupe-edit-input" rows="2">${escapeSettingHtml(p)}</textarea>
        <button class="dedupe-save-btn" data-index="${i}" title="Save">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>
        </button>
      </div>
      <div class="dedupe-item-actions">
        <button class="dedupe-edit-btn" data-index="${i}" title="Edit">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
        </button>
        <button class="dedupe-remove-btn" data-index="${i}" title="Remove">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6l-12 12"/><path d="M6 6l12 12"/></svg>
        </button>
      </div>
    </div>
  `).join('');

  listEl.querySelectorAll('.dedupe-remove-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const idx = parseInt(btn.dataset.index);
      dedupePatterns.splice(idx, 1);
      await saveDedupePatterns();
      renderDedupePatterns();
    });
  });

  listEl.querySelectorAll('.dedupe-edit-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      // Hide all other open edits
      listEl.querySelectorAll('.dedupe-pattern-edit-container:not(.hidden)').forEach(el => el.classList.add('hidden'));
      listEl.querySelectorAll('.dedupe-pattern-text.hidden').forEach(el => el.classList.remove('hidden'));
      listEl.querySelectorAll('.dedupe-item-actions.hidden').forEach(el => el.classList.remove('hidden'));

      const idx = parseInt(btn.dataset.index);
      const itemEl = listEl.querySelector(`.dedupe-pattern-item[data-index="${idx}"]`);
      itemEl.querySelector('.dedupe-pattern-text').classList.add('hidden');
      itemEl.querySelector('.dedupe-item-actions').classList.add('hidden');
      const editContainer = itemEl.querySelector('.dedupe-pattern-edit-container');
      editContainer.classList.remove('hidden');
      const input = editContainer.querySelector('.dedupe-edit-input');
      input.focus();
      input.selectionStart = input.selectionEnd = input.value.length;
    });
  });

  listEl.querySelectorAll('.dedupe-save-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const idx = parseInt(btn.dataset.index);
      const itemEl = listEl.querySelector(`.dedupe-pattern-item[data-index="${idx}"]`);
      const newVal = itemEl.querySelector('.dedupe-edit-input').value.trim();
      
      if (newVal) {
        dedupePatterns[idx] = newVal;
        await saveDedupePatterns();
      }
      renderDedupePatterns();
    });
  });

  listEl.querySelectorAll('.dedupe-edit-input').forEach(input => {
    input.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter') {
        const btn = input.nextElementSibling;
        btn.click();
      } else if (e.key === 'Escape') {
        renderDedupePatterns();
      }
    });
  });
}

function escapeSettingHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

async function renderPanel() {
  const container = document.getElementById('read-receipt-container');
  if (!container) return;

  // Load feature states and PR Dashboard server URL
  const stored = await chrome.storage.local.get(['htspFeatures', 'prDashboardUrl', 'defaultTab']);
  const featureStates = stored.htspFeatures || {};
  const prDashboardUrl = stored.prDashboardUrl || 'http://127.0.0.1:8765';
  const defaultTab = stored.defaultTab || 'tab-manager-container';

  const DEFAULT_TAB_OPTIONS = [
    ...FEATURES,
    { id: 'read-receipt-container', label: 'Options' },
  ];
  const defaultTabOptionsHtml = DEFAULT_TAB_OPTIONS.map(t => {
    const selected = t.id === defaultTab ? 'selected' : '';
    const disabled = featureStates[t.id] === false ? 'disabled' : '';
    return `<option value="${t.id}" ${selected} ${disabled}>${t.label}</option>`;
  }).join('');

  const featureTogglesHtml = FEATURES.map(f => {
    const checked = featureStates[f.id] !== false ? 'checked' : '';
    return `
      <div class="setting-item">
        <label class="setting-text" for="feature-toggle-${f.id}">
          <span class="setting-title">${f.label}</span>
        </label>
        <label class="rrb-switch">
          <input type="checkbox" role="switch" id="feature-toggle-${f.id}" class="feature-toggle" data-feature="${f.id}" ${checked}>
          <span class="rrb-slider"></span>
        </label>
      </div>
    `;
  }).join('');

  container.innerHTML = `
    <div class="setting-list">
      <div class="setting-group">
        <div class="setting-section-header">General</div>
        <div class="setting-section-card">
          <div class="setting-item">
            <label class="setting-text" for="default-tab-select">
              <span class="setting-title">Default Startup Tab</span>
              <span class="setting-desc">Choose which tab opens first when launching the extension</span>
            </label>
            <div class="rrb-select-wrap">
              <select id="default-tab-select" class="rrb-select">
                ${defaultTabOptionsHtml}
              </select>
              <svg class="rrb-select-chevron" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
            </div>
          </div>
        </div>
      </div>

      <div class="setting-group">
        <div class="setting-section-header">Tab Manager</div>
        <div class="setting-section-card">
          <div class="setting-item dedupe-setting">
            <label class="setting-text" for="dedupe-pattern-input">
              <span class="setting-title">Dedupe URL Patterns</span>
              <span class="setting-desc">URLs containing these keywords will be grouped as duplicates regardless of query parameters</span>
            </label>
            <div class="dedupe-input-row">
              <input type="text" id="dedupe-pattern-input" placeholder="e.g. chat.google.com">
              <button type="button" id="dedupe-add-btn" class="dedupe-add-btn">Add</button>
            </div>
            <div id="dedupe-pattern-list" class="dedupe-pattern-list"></div>
          </div>
        </div>
      </div>

      <div class="setting-group">
        <div class="setting-section-header">PR Dashboard</div>
        <div class="setting-section-card">
          <div class="setting-item dedupe-setting">
            <label class="setting-text" for="prd-url-input">
              <span class="setting-title">Local Backend URL</span>
              <span class="setting-desc">Endpoint of pr_dashboard.py (default http://127.0.0.1:8765)</span>
            </label>
            <div class="dedupe-input-row">
              <input type="url" id="prd-url-input" placeholder="http://127.0.0.1:8765" value="${escapeSettingHtml(prDashboardUrl)}">
              <button type="button" id="prd-url-save-btn" class="dedupe-add-btn">Save</button>
            </div>
          </div>
        </div>
      </div>

      <div class="setting-group">
        <div class="setting-section-header">Features</div>
        <div class="setting-section-card">
          ${featureTogglesHtml}
        </div>
      </div>

      <button type="button" id="reset-all-settings" class="reset-settings-btn">Reset All Settings</button>
    </div>
  `;

  // Dedupe pattern handlers
  const dedupeInput = document.getElementById('dedupe-pattern-input');
  const dedupeAddBtn = document.getElementById('dedupe-add-btn');

  async function addPattern() {
    const val = dedupeInput.value.trim();
    if (val && !dedupePatterns.includes(val)) {
      dedupePatterns.push(val);
      await saveDedupePatterns();
      dedupeInput.value = '';
      renderDedupePatterns();
    }
  }

  dedupeAddBtn.addEventListener('click', addPattern);
  dedupeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addPattern();
    }
  });

   renderDedupePatterns();

  // PR Dashboard URL handler
  const prdUrlInput = document.getElementById('prd-url-input');
  const prdUrlSaveBtn = document.getElementById('prd-url-save-btn');
  async function savePrdUrl() {
    const val = (prdUrlInput.value || '').trim().replace(/\/+$/, '') || 'http://127.0.0.1:8765';
    try {
      const u = new URL(val);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Invalid protocol');
    } catch (_) {
      prdUrlSaveBtn.textContent = 'Invalid';
      prdUrlSaveBtn.classList.add('is-error');
      setTimeout(() => {
        prdUrlSaveBtn.textContent = 'Save';
        prdUrlSaveBtn.classList.remove('is-error');
      }, 1500);
      return;
    }
    await chrome.storage.local.set({ prDashboardUrl: val });
    prdUrlInput.value = val;
    prdUrlSaveBtn.textContent = 'Saved';
    prdUrlSaveBtn.classList.add('is-saved');
    setTimeout(() => {
      prdUrlSaveBtn.textContent = 'Save';
      prdUrlSaveBtn.classList.remove('is-saved');
    }, 1500);
  }
  prdUrlSaveBtn.addEventListener('click', savePrdUrl);
  prdUrlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      savePrdUrl();
    }
  });

  // Default startup tab handler
  const defaultTabSelect = document.getElementById('default-tab-select');
  defaultTabSelect.addEventListener('change', async (e) => {
    await chrome.storage.local.set({ defaultTab: e.target.value });
  });

  // Feature toggles
  container.querySelectorAll('.feature-toggle').forEach(toggle => {
    toggle.addEventListener('change', async (e) => {
      const featureId = e.target.dataset.feature;
      const enabled = e.target.checked;
      await setFeatureEnabled(featureId, enabled);

      const opt = defaultTabSelect.querySelector(`option[value="${featureId}"]`);
      if (opt) opt.disabled = !enabled;
      if (!enabled && defaultTabSelect.value === featureId) {
        const fallback = [...defaultTabSelect.options].find(o => !o.disabled);
        if (fallback) {
          defaultTabSelect.value = fallback.value;
          await chrome.storage.local.set({ defaultTab: fallback.value });
        }
      }
    });
  });

  // Reset all settings
  document.getElementById('reset-all-settings').addEventListener('click', async () => {
    const btn = document.getElementById('reset-all-settings');
    if (btn.dataset.confirm !== 'true') {
      btn.textContent = 'Confirm Reset?';
      btn.classList.add('confirm');
      btn.dataset.confirm = 'true';
      setTimeout(() => {
        btn.textContent = 'Reset All Settings';
        btn.classList.remove('confirm');
        btn.dataset.confirm = '';
      }, 3000);
      return;
    }

    await chrome.storage.local.remove([
      'dedupePatterns', 'htspFeatures', 'prDashboardUrl', 'prDashboardState', 'defaultTab'
    ]);
    dedupePatterns = [];
    await loadFeatureStates();
    renderPanel();
  });
}

let optionsRendered = false;

async function onOptionsActivated() {
  if (optionsRendered) return;
  optionsRendered = true;
  await loadDedupePatterns();
  await renderPanel();
}

document.addEventListener('DOMContentLoaded', async () => {
  await loadFeatureStates();
});


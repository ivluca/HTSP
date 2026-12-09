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
    const firstVisible = [...document.querySelectorAll('.tab')].find(t => t.style.display !== 'none');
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
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M20.5355 20.5355C22 19.0711 22 16.714 22 12C22 7.28595 22 4.92893 20.5355 3.46447C19.0711 2 16.714 2 12 2C7.28595 2 4.92893 2 3.46447 3.46447C2 4.92893 2 7.28595 2 12C2 16.714 2 19.0711 3.46447 20.5355C4.92893 22 7.28595 22 12 22C16.714 22 19.0711 22 20.5355 20.5355Z" opacity=".5"/><path d="M17.4545 6.90347C17.784 7.1545 17.8476 7.62509 17.5966 7.95457L10.7394 16.9546C10.6029 17.1338 10.393 17.2421 10.1678 17.2496C9.94267 17.2571 9.72605 17.163 9.57788 16.9933L6.43502 13.3933C6.16261 13.0812 6.19473 12.6075 6.50677 12.3351C6.8188 12.0626 7.29259 12.0948 7.565 12.4068L10.1034 15.3144L16.4034 7.04551C16.6545 6.71603 17.1251 6.65243 17.4545 6.90347Z"/></svg>
        </button>
      </div>
      <div class="dedupe-item-actions">
        <button class="dedupe-edit-btn" data-index="${i}" title="Edit">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path opacity=".5" d="M20 21.2498C20.4142 21.2498 20.75 21.5855 20.75 21.9998C20.75 22.414 20.4142 22.7498 20 22.7498H4C3.58579 22.7498 3.25 22.414 3.25 21.9998C3.25 21.5855 3.58579 21.2498 4 21.2498H20Z"/><path opacity=".5" d="M14.6309 2.92163C15.8597 1.69279 17.8522 1.69279 19.0811 2.92163C20.3096 4.15048 20.3098 6.14309 19.0811 7.37182L18.3711 8.08178C18.342 8.07215 18.3121 8.06187 18.2822 8.05151C17.5324 7.79136 16.5493 7.3 15.626 6.3767C14.7026 5.45331 14.2113 4.47033 13.9512 3.72045C13.9408 3.69044 13.9306 3.66081 13.9209 3.63159L14.6309 2.92163Z"/><path d="M13.9511 3.59961L13.9205 3.63017C13.9303 3.65952 13.9403 3.68928 13.9508 3.71942C14.211 4.4693 14.7018 5.45232 15.6252 6.37574C16.5487 7.29915 17.5317 7.79002 18.2816 8.05018C18.3113 8.0605 18.3407 8.07046 18.3696 8.08005L11.5198 14.9299C11.058 15.3917 10.827 15.6227 10.5724 15.8213C10.2721 16.0555 9.94711 16.2564 9.60326 16.4202C9.31177 16.5591 9.00196 16.6624 8.38235 16.869L5.11497 17.9581C4.81005 18.0597 4.47388 17.9804 4.24661 17.7531C4.01934 17.5258 3.93998 17.1897 4.04162 16.8847L5.13074 13.6173C5.33728 12.9977 5.44055 12.6879 5.57947 12.3964C5.74334 12.0526 5.94418 11.7276 6.17844 11.4273C6.37702 11.1727 6.60794 10.9418 7.06971 10.48L13.9511 3.59961Z"/></svg>
        </button>
        <button class="dedupe-remove-btn" data-index="${i}" title="Remove">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M19.0068 5L5.00684 19"/><path d="M19 19L5 5"/></svg>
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
        const isDuplicate = dedupePatterns.some((p, i) => i !== idx && p === newVal);
        if (!isDuplicate) {
          dedupePatterns[idx] = newVal;
          await saveDedupePatterns();
        }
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
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function renderPanel() {
  const container = document.getElementById('read-receipt-container');
  if (!container) return;

  // Load feature states and PR Dashboard server URL
  const stored = await chrome.storage.local.get(['htspFeatures', 'prDashboardUrl', 'defaultTab', 'themeMode']);
  const featureStates = stored.htspFeatures || {};
  const prDashboardUrl = stored.prDashboardUrl || 'http://127.0.0.1:8765';
  const defaultTab = stored.defaultTab || 'tab-manager-container';
  const themeMode = stored.themeMode || 'system';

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
            <label class="setting-text" for="theme-mode-select">
              <span class="setting-title">Theme</span>
            </label>
            <div class="rrb-select-wrap">
              <select id="theme-mode-select" class="rrb-select">
                <option value="system" ${themeMode === 'system' ? 'selected' : ''}>System</option>
                <option value="light" ${themeMode === 'light' ? 'selected' : ''}>Light</option>
                <option value="dark" ${themeMode === 'dark' ? 'selected' : ''}>Dark</option>
              </select>
              <svg xmlns="http://www.w3.org/2000/svg" class="rrb-select-chevron" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M19 9L12 15L5 9"/></svg>
            </div>
          </div>
          <div class="setting-item">
            <label class="setting-text" for="default-tab-select">
              <span class="setting-title">Default Startup Tab</span>
            </label>
            <div class="rrb-select-wrap">
              <select id="default-tab-select" class="rrb-select">
                ${defaultTabOptionsHtml}
              </select>
              <svg xmlns="http://www.w3.org/2000/svg" class="rrb-select-chevron" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M19 9L12 15L5 9"/></svg>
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

  // Theme mode handler
  const themeModeSelect = document.getElementById('theme-mode-select');
  themeModeSelect.addEventListener('change', async (e) => {
    const val = e.target.value;
    await chrome.storage.local.set({ themeMode: val });
    if (typeof applyThemeMode === 'function') applyThemeMode(val);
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
      'dedupePatterns', 'htspFeatures', 'prDashboardUrl', 'prDashboardState', 'defaultTab', 'themeMode', 'collapsedGroups'
    ]);
    if (chrome.storage.session) {
      await chrome.storage.session.remove('prDashboardSession');
    }
    dedupePatterns = [];
    if (typeof applyThemeMode === 'function') applyThemeMode('system');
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


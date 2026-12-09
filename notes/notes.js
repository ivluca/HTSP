// ── Notes / Scratchpad (Auto-saved in chrome.storage.local) ──────────────────
(function () {
  'use strict';

  const STORAGE_KEY = 'htspNotes';
  let initialized = false;
  let root = null;
  let state = {
    notes: [],
    activeId: null
  };
  let saveTimer = null;
  let dirty = false;
  let isWritingStorage = false;
  let deleteConfirmTimer = null;
  let searchQuery = '';

  function makeNote(index) {
    return {
      id: 'note_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      title: `Note ${index}`,
      content: '',
      updatedAt: Date.now()
    };
  }

  function formatTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function getActiveNote() {
    let note = state.notes.find(n => n.id === state.activeId);
    if (!note && state.notes.length > 0) {
      note = state.notes[0];
      state.activeId = note.id;
    }
    return note || null;
  }

  async function persistNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!dirty && state.notes.length > 0) return;
    dirty = false;
    isWritingStorage = true;
    try {
      await chrome.storage.local.set({ [STORAGE_KEY]: state });
      const statusEl = root && root.querySelector('#notes-status');
      const active = getActiveNote();
      if (statusEl && active) {
        statusEl.textContent = `Saved ${formatTime(active.updatedAt)}`;
        statusEl.classList.remove('is-saving');
      }
    } catch (err) {
      console.error('Failed to save notes:', err);
      const statusEl = root && root.querySelector('#notes-status');
      if (statusEl) statusEl.textContent = 'Save failed';
    } finally {
      isWritingStorage = false;
    }
  }

  function scheduleSave() {
    dirty = true;
    const statusEl = root && root.querySelector('#notes-status');
    if (statusEl) {
      statusEl.textContent = 'Saving…';
      statusEl.classList.add('is-saving');
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persistNow, 250);
  }

  function updateStats(text) {
    const statsEl = root && root.querySelector('#notes-stats');
    if (!statsEl) return;
    const chars = text.length;
    const lines = text ? text.split('\n').length : 0;
    statsEl.textContent = `${chars} chars · ${lines} lines`;
  }

  function render() {
    if (!root) return;
    const select = root.querySelector('#notes-select');
    const bodyInput = root.querySelector('#notes-body');
    const deleteBtn = root.querySelector('#notes-delete');
    const statusEl = root.querySelector('#notes-status');

    const filteredNotes = searchQuery
      ? state.notes.filter(n =>
          (n.title || '').toLowerCase().includes(searchQuery) ||
          (n.content || '').toLowerCase().includes(searchQuery)
        )
      : state.notes;

    select.textContent = '';
    if (filteredNotes.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No matching notes';
      opt.disabled = true;
      opt.selected = true;
      select.appendChild(opt);
    } else {
      if (searchQuery && !filteredNotes.some(n => n.id === state.activeId)) {
        state.activeId = filteredNotes[0].id;
      }
      filteredNotes.forEach(n => {
        const opt = document.createElement('option');
        opt.value = n.id;
        opt.textContent = (n.title || 'Untitled').slice(0, 40);
        if (n.id === state.activeId) opt.selected = true;
        select.appendChild(opt);
      });
    }

    const active = getActiveNote();
    if (active) {
      bodyInput.value = active.content || '';
      updateStats(active.content || '');
      if (statusEl && !dirty) {
        statusEl.textContent = active.updatedAt ? `Saved ${formatTime(active.updatedAt)}` : 'Saved';
      }
    }
    if (deleteBtn) {
      deleteBtn.disabled = state.notes.length <= 1;
    }
  }

  function buildDom() {
    root = document.getElementById('notes-container');
    if (!root) return false;
    root.innerHTML = `
      <div class="notes-toolbar">
        <select id="notes-select" class="notes-select" aria-label="Select note"></select>
        <div class="notes-actions">
          <button type="button" id="notes-new" class="notes-btn" title="New Note">+ New</button>
          <div class="notes-menu-wrap">
            <button type="button" id="notes-menu-btn" class="notes-btn notes-menu-btn" aria-label="More actions" aria-haspopup="true" aria-expanded="false" title="More actions">⋯</button>
            <div id="notes-menu" class="notes-menu" role="menu">
              <button type="button" id="notes-rename" class="notes-menu-item" role="menuitem">Rename</button>
              <button type="button" id="notes-copy" class="notes-menu-item" role="menuitem">Copy</button>
              <button type="button" id="notes-export" class="notes-menu-item" role="menuitem">Export (.txt)</button>
              <button type="button" id="notes-delete" class="notes-menu-item notes-menu-danger" role="menuitem">Delete</button>
            </div>
          </div>
        </div>
      </div>
      <input type="search" id="notes-search" class="notes-search" placeholder="Search notes…" autocomplete="off">
      <textarea id="notes-body" class="notes-body" placeholder="Write notes here…"></textarea>
      <div class="notes-footer">
        <span id="notes-stats">0 chars · 0 lines</span>
        <span id="notes-status" class="notes-status">Saved</span>
      </div>
    `;

    const select = root.querySelector('#notes-select');
    const newBtn = root.querySelector('#notes-new');
    const menuBtn = root.querySelector('#notes-menu-btn');
    const menu = root.querySelector('#notes-menu');
    const renameBtn = root.querySelector('#notes-rename');
    const copyBtn = root.querySelector('#notes-copy');
    const exportBtn = root.querySelector('#notes-export');
    const deleteBtn = root.querySelector('#notes-delete');
    const searchInput = root.querySelector('#notes-search');
    const bodyInput = root.querySelector('#notes-body');

    const closeMenu = () => {
      menu.classList.remove('open');
      menuBtn.setAttribute('aria-expanded', 'false');
    };

    menuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = menu.classList.toggle('open');
      menuBtn.setAttribute('aria-expanded', String(isOpen));
    });

    document.addEventListener('click', (e) => {
      if (menu.classList.contains('open') && !e.target.closest('.notes-menu-wrap')) {
        closeMenu();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && menu.classList.contains('open')) {
        closeMenu();
      }
    });

    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value.trim().toLowerCase();
      render();
    });

    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && searchInput.value) {
        searchInput.value = '';
        searchQuery = '';
        render();
      }
    });

    exportBtn.addEventListener('click', () => {
      const active = getActiveNote();
      if (!active) return;
      const safeName = (active.title || 'note')
        .trim()
        .replace(/[^a-zA-Z0-9_\-\u00C0-\u024F\u1E00-\u1EFF ]/g, '_')
        .replace(/\s+/g, '_')
        .slice(0, 80) || 'note';
      const blob = new Blob([active.content || ''], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeName}.txt`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      closeMenu();
    });

    select.addEventListener('change', async () => {
      if (dirty) await persistNow();
      state.activeId = select.value;
      dirty = true;
      await persistNow();
      render();
    });

    newBtn.addEventListener('click', async () => {
      if (dirty) await persistNow();
      const note = makeNote(state.notes.length + 1);
      state.notes.unshift(note);
      state.activeId = note.id;
      dirty = true;
      await persistNow();
      render();
      bodyInput.focus();
    });

    function openRenameDialog() {
      const active = getActiveNote();
      if (!active) return;
      const existing = document.querySelector('.notes-dialog-overlay');
      if (existing) existing.remove();

      const overlay = document.createElement('div');
      overlay.className = 'notes-dialog-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');

      const box = document.createElement('form');
      box.className = 'notes-dialog';
      box.innerHTML = `
        <div class="notes-dialog-title">Rename Note</div>
        <input type="text" class="notes-dialog-input" placeholder="Note title…" autocomplete="off">
        <div class="notes-dialog-actions">
          <button type="button" class="notes-btn notes-dialog-cancel">Cancel</button>
          <button type="submit" class="notes-btn notes-dialog-save">Save</button>
        </div>
      `;

      const input = box.querySelector('.notes-dialog-input');
      const cancelBtn = box.querySelector('.notes-dialog-cancel');
      input.value = active.title || '';

      const closeDialog = () => {
        document.removeEventListener('keydown', onEsc);
        overlay.remove();
      };
      const onEsc = (ev) => {
        if (ev.key === 'Escape') closeDialog();
      };
      document.addEventListener('keydown', onEsc);
      overlay.addEventListener('click', (ev) => {
        if (ev.target === overlay) closeDialog();
      });
      cancelBtn.addEventListener('click', closeDialog);

      box.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const nextTitle = input.value.trim();
        if (nextTitle) {
          active.title = nextTitle;
          active.updatedAt = Date.now();
          dirty = true;
          await persistNow();
          render();
        }
        closeDialog();
      });

      overlay.appendChild(box);
      document.body.appendChild(overlay);
      input.focus();
      input.select();
    }

    renameBtn.addEventListener('click', () => {
      closeMenu();
      openRenameDialog();
    });

    copyBtn.addEventListener('click', async () => {
      const active = getActiveNote();
      if (!active) return;
      try {
        await navigator.clipboard.writeText(active.content || '');
        const statusEl = root.querySelector('#notes-status');
        if (statusEl) statusEl.textContent = 'Copied to clipboard';
        closeMenu();
      } catch (_) { /* ignore */ }
    });

    deleteBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (state.notes.length <= 1) return;
      if (deleteBtn.dataset.confirm !== 'true') {
        deleteBtn.textContent = 'Confirm?';
        deleteBtn.classList.add('confirm');
        deleteBtn.dataset.confirm = 'true';
        clearTimeout(deleteConfirmTimer);
        deleteConfirmTimer = setTimeout(() => {
          deleteBtn.textContent = 'Delete';
          deleteBtn.classList.remove('confirm');
          deleteBtn.dataset.confirm = '';
        }, 3000);
        return;
      }
      clearTimeout(deleteConfirmTimer);
      deleteBtn.textContent = 'Delete';
      deleteBtn.classList.remove('confirm');
      deleteBtn.dataset.confirm = '';

      state.notes = state.notes.filter(n => n.id !== state.activeId);
      state.activeId = state.notes[0].id;
      dirty = true;
      await persistNow();
      closeMenu();
      render();
    });

    bodyInput.addEventListener('input', () => {
      const active = getActiveNote();
      if (!active) return;
      active.content = bodyInput.value;
      active.updatedAt = Date.now();
      updateStats(active.content);
      scheduleSave();
    });

    bodyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const start = bodyInput.selectionStart;
        const end = bodyInput.selectionEnd;
        if (start === end) {
          const val = bodyInput.value;
          const lineStart = val.lastIndexOf('\n', start - 1) + 1;
          const currentLine = val.slice(lineStart, start);
          const match = currentLine.match(/^([ \t]*)([-*] \[[ xX]\] |[-*] |(\d+)\. )(.*)$/);
          if (match) {
            e.preventDefault();
            const indent = match[1];
            const marker = match[2];
            const numStr = match[3];
            const rest = match[4];

            if (!rest.trim()) {
              // Empty list item -> exit list by clearing the marker on this line
              bodyInput.value = val.slice(0, lineStart) + val.slice(start);
              bodyInput.selectionStart = bodyInput.selectionEnd = lineStart;
            } else {
              let nextMarker = marker;
              if (numStr) {
                nextMarker = `${parseInt(numStr, 10) + 1}. `;
              } else if (/^[-*] \[[xX]\] $/.test(marker)) {
                nextMarker = marker.slice(0, 3) + ' ] ';
              }
              const insertion = '\n' + indent + nextMarker;
              bodyInput.value = val.slice(0, start) + insertion + val.slice(end);
              bodyInput.selectionStart = bodyInput.selectionEnd = start + insertion.length;
            }

            const active = getActiveNote();
            if (active) {
              active.content = bodyInput.value;
              active.updatedAt = Date.now();
              updateStats(active.content);
              scheduleSave();
            }
            return;
          }
        }
      }

      if (e.key !== 'Tab') return;
      e.preventDefault();
      const start = bodyInput.selectionStart;
      const end = bodyInput.selectionEnd;
      const val = bodyInput.value;

      if (!e.shiftKey && (start === end || !val.slice(start, end).includes('\n'))) {
        bodyInput.value = val.slice(0, start) + '\t' + val.slice(end);
        bodyInput.selectionStart = bodyInput.selectionEnd = start + 1;
      } else {
        const lineStart = val.lastIndexOf('\n', start - 1) + 1;
        const lineEndIdx = val.indexOf('\n', end);
        const blockEnd = lineEndIdx === -1 ? val.length : lineEndIdx;
        const block = val.slice(lineStart, blockEnd);
        const lines = block.split('\n');

        let deltaFirst = 0;
        let deltaTotal = 0;
        const updatedLines = lines.map((line, idx) => {
          if (e.shiftKey) {
            let removed = 0;
            if (line.startsWith('\t')) removed = 1;
            else if (line.startsWith('  ')) removed = 2;
            else if (line.startsWith(' ')) removed = 1;
            if (idx === 0) deltaFirst = -removed;
            deltaTotal -= removed;
            return line.slice(removed);
          } else {
            if (idx === 0) deltaFirst = 1;
            deltaTotal += 1;
            return '\t' + line;
          }
        });

        bodyInput.value = val.slice(0, lineStart) + updatedLines.join('\n') + val.slice(blockEnd);
        bodyInput.selectionStart = Math.max(lineStart, start + deltaFirst);
        bodyInput.selectionEnd = Math.max(bodyInput.selectionStart, end + deltaTotal);
      }

      const active = getActiveNote();
      if (active) {
        active.content = bodyInput.value;
        active.updatedAt = Date.now();
        updateStats(active.content);
        scheduleSave();
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && dirty) {
        persistNow();
      }
    });
    window.addEventListener('pagehide', () => {
      if (dirty) persistNow();
    });

    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes[STORAGE_KEY] || isWritingStorage || dirty) return;
        const incoming = changes[STORAGE_KEY].newValue;
        if (!incoming || !Array.isArray(incoming.notes) || incoming.notes.length === 0) return;

        const prevActiveId = state.activeId;
        const prevSelStart = bodyInput.selectionStart;
        const prevSelEnd = bodyInput.selectionEnd;
        const wasFocused = document.activeElement === bodyInput;

        state = {
          notes: incoming.notes,
          activeId: incoming.notes.some(n => n.id === prevActiveId)
            ? prevActiveId
            : (incoming.activeId || incoming.notes[0].id)
        };
        render();

        if (wasFocused && state.activeId === prevActiveId) {
          const maxLen = bodyInput.value.length;
          bodyInput.selectionStart = Math.min(prevSelStart, maxLen);
          bodyInput.selectionEnd = Math.min(prevSelEnd, maxLen);
        }
      });
    }

    return true;
  }

  async function loadNotes() {
    try {
      const res = await chrome.storage.local.get(STORAGE_KEY);
      const saved = res[STORAGE_KEY];
      if (saved && Array.isArray(saved.notes) && saved.notes.length > 0) {
        state = {
          notes: saved.notes,
          activeId: saved.activeId || saved.notes[0].id
        };
      } else {
        const first = makeNote(1);
        state = { notes: [first], activeId: first.id };
        dirty = true;
        await persistNow();
      }
    } catch (err) {
      console.error('Failed to load notes:', err);
      const first = makeNote(1);
      state = { notes: [first], activeId: first.id };
    }
    render();
  }

  window.onNotesActivated = async function () {
    if (initialized) return;
    initialized = true;
    if (!buildDom()) return;
    await loadNotes();
  };
})();

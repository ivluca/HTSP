// ── JSON Viewer ─────────────────────────────────────────────────────────────
(function () {
  'use strict';

  // ── State ──────────────────────────────────────────────────────────────────
  let currentJson = null;
  let searchTerm = '';
  let searchResults = [];
  let currentSearchIndex = -1;
  const copyValueMap = new WeakMap();

  const COPY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22H15C17.8284 22 19.2426 22 20.1213 21.1213C21 20.2426 21 18.8284 21 16V11C21 8.17157 21 6.75736 20.1213 5.87868C19.2426 5 17.8284 5 15 5H12C9.17157 5 7.75736 5 6.87868 5.87868C6 6.75736 6 8.17157 6 11V16C6 18.8284 6 20.2426 6.87868 21.1213C7.75736 22 9.17157 22 12 22Z"/><path d="M6 19C4.34315 19 3 17.6569 3 16V10C3 6.22876 3 4.34315 4.17157 3.17157C5.34315 2 7.22876 2 11 2H15C16.6569 2 18 3.34315 18 5"/></svg>`;
  const CHECK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 12.9L10.1429 16.5L18 7.5"/></svg>`;
  const copyBtnTemplate = document.createElement('button');
  copyBtnTemplate.className = 'jv-copy-btn';
  copyBtnTemplate.title = 'Copy';
  copyBtnTemplate.innerHTML = COPY_SVG;

  // ── DOM refs (populated after DOMContentLoaded) ───────────────────────────
  let container, outputArea, input, errorBar, clearBtn, searchInput, searchCountEl;

  const debounce = (fn, delay) => {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), delay); };
  };

  function init() {
    container     = document.getElementById('json-viewer-container');
    outputArea    = document.getElementById('jv-output-area');
    input         = document.getElementById('jv-input');
    errorBar      = document.getElementById('jv-error-bar');
    clearBtn      = document.getElementById('jv-clear-btn');
    searchInput   = document.getElementById('jv-search');
    searchCountEl = document.getElementById('jv-search-count');

    if (!container) return;

    outputArea.addEventListener('click', async (e) => {
      const btn = e.target.closest('.jv-copy-btn');
      if (!btn || !copyValueMap.has(btn)) return;
      e.stopPropagation();
      const value = copyValueMap.get(btn);
      const text = value !== null && typeof value === 'object'
        ? JSON.stringify(value, null, 2)
        : String(value);
      try {
        await navigator.clipboard.writeText(text);
        btn.innerHTML = CHECK_SVG;
        btn.classList.add('copied');
        clearTimeout(btn._copyTimer);
        btn._copyTimer = setTimeout(() => {
          btn.innerHTML = COPY_SVG;
          btn.classList.remove('copied');
        }, 1500);
      } catch (err) {
        showError('Copy failed: ' + (err && err.message ? err.message : 'Clipboard unavailable'));
      }
    });

    // Search event (debounced so the full tree isn't rebuilt on every keystroke)
    if (searchInput) {
      const runSearch = () => {
        searchTerm = searchInput.value.toLowerCase();
        if (currentJson !== null) {
          renderTree(currentJson);

          searchResults = Array.from(outputArea.querySelectorAll('.jv-highlight'));
          currentSearchIndex = -1;
          if (searchResults.length > 0 && searchTerm) {
            jumpToNextSearchMatch();
          } else {
            updateSearchCount();
          }
        }
      };
      searchInput.addEventListener('input', debounce(runSearch, 150));

      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (searchResults.length > 0) {
            if (e.shiftKey) {
              jumpToPrevSearchMatch();
            } else {
              jumpToNextSearchMatch();
            }
          }
        }
      });
    }

    // Format on Enter (no shift)
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        parseAndRender();
      }
    });

    // Auto-grow textarea only
    input.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 240) + 'px';
    });

    // Clear button - resets everything
    clearBtn.addEventListener('click', () => {
      input.value = '';
      input.style.height = 'auto';
      currentJson = null;
      if (searchInput) {
        searchInput.value = '';
        searchTerm = '';
        searchResults = [];
        currentSearchIndex = -1;
        updateSearchCount();
      }
      showEmpty();
      hideError();
    });
  }

  // ── Parse & Render ─────────────────────────────────────────────────────────
  function parseAndRender() {
    const raw = input.value.trim();
    if (!raw) {
      currentJson = null;
      searchResults = [];
      currentSearchIndex = -1;
      updateSearchCount();
      showEmpty();
      hideError();
      return;
    }

    try {
      const parsed = JSON.parse(raw);
      currentJson = parsed;
      hideError();
      renderTree(parsed);
      searchResults = searchTerm ? Array.from(outputArea.querySelectorAll('.jv-highlight')) : [];
      currentSearchIndex = -1;
      updateSearchCount();
    } catch (e) {
      showError(e.message);
    }
  }

  function countNodes(val, limit) {
    if (val === null || typeof val !== 'object') return 1;
    let count = 1;
    const values = Array.isArray(val) ? val : Object.values(val);
    for (let i = 0; i < values.length; i++) {
      count += countNodes(values[i], limit - count);
      if (count >= limit) return count;
    }
    return count;
  }

  function renderTree(data) {
    outputArea.innerHTML = '';
    const ul = document.createElement('ul');
    ul.className = 'jv-tree';
    const isLarge = countNodes(data, 3001) > 3000;
    buildNode(ul, null, data, 0, isLarge);
    outputArea.appendChild(ul);
  }

  // ── Tree Builder ───────────────────────────────────────────────────────────
  function buildNode(parentEl, key, value, depth, autoCollapseDeep) {
    if (depth === undefined) depth = 0;
    const INDENT = 20; // px per depth level

    const li = document.createElement('li');

    const row = document.createElement('div');
    row.className = 'jv-row';
    row.style.paddingLeft = (depth * INDENT) + 'px';

    const toggle = document.createElement('span');
    const content = document.createElement('span');
    content.className = 'jv-content';

    const isObj = value !== null && typeof value === 'object';
    const isArr = Array.isArray(value);

    if (isObj) {
      const childCount = isArr ? value.length : Object.keys(value).length;
      const startCollapsed = childCount > 0 && autoCollapseDeep && depth >= 2 && !searchTerm;
      toggle.className = childCount > 0
        ? (startCollapsed ? 'jv-toggle collapsed' : 'jv-toggle expanded')
        : 'jv-toggle leaf';

      // Key
      if (key !== null) {
        const keySpan = document.createElement('span');
        keySpan.className = 'jv-key';
        appendHighlightedText(keySpan, JSON.stringify(key));
        content.appendChild(keySpan);
      }

      // Opening bracket
      const openBracket = document.createElement('span');
      openBracket.className = 'jv-bracket';
      openBracket.textContent = isArr ? (childCount === 0 ? '[]' : '[') : (childCount === 0 ? '{}' : '{');
      content.appendChild(openBracket);

      // Summary (shown when collapsed)
      const summary = document.createElement('span');
      summary.className = 'jv-summary';
      summary.textContent = ` ${childCount} items `;
      summary.style.display = startCollapsed ? 'inline' : 'none';
      content.appendChild(summary);

      // Copy button for this node
      const copyBtn = makeCopyBtn(value);
      row.appendChild(toggle);
      row.appendChild(content);
      row.appendChild(copyBtn);
      li.appendChild(row);

      if (childCount > 0) {
        // Children list - no CSS indent class needed, depth handles it
        const childUl = document.createElement('ul');
        childUl.className = startCollapsed ? 'jv-children collapsed' : 'jv-children';

        let childrenRendered = !startCollapsed;
        const renderChildren = () => {
          if (childrenRendered) return;
          childrenRendered = true;
          const entries = isArr
            ? value.map((v, i) => [i, v])
            : Object.entries(value);
          entries.forEach(([k, v]) => {
            buildNode(childUl, k, v, depth + 1, autoCollapseDeep);
          });
        };

        if (!startCollapsed) {
          renderChildren();
        }

        li.appendChild(childUl);

        // Closing bracket row (kept as div inside li so ul > li stays valid HTML)
        const closeRow = document.createElement('div');
        closeRow.className = 'jv-row jv-close-row';
        closeRow.style.paddingLeft = (depth * INDENT) + 'px';
        if (startCollapsed) closeRow.style.display = 'none';
        const closeToggleSpacer = document.createElement('span');
        closeToggleSpacer.className = 'jv-toggle leaf';
        const closeBracket = document.createElement('span');
        closeBracket.className = 'jv-bracket';
        closeBracket.textContent = isArr ? ']' : '}';
        closeRow.appendChild(closeToggleSpacer);
        closeRow.appendChild(closeBracket);
        li.appendChild(closeRow);

        // Toggle expand/collapse
        const setCollapsed = (collapsed) => {
          if (!collapsed) renderChildren();
          childUl.classList.toggle('collapsed', collapsed);
          toggle.className = collapsed ? 'jv-toggle collapsed' : 'jv-toggle expanded';
          summary.style.display = collapsed ? 'inline' : 'none';
          closeRow.style.display = collapsed ? 'none' : '';
        };
        const toggleCollapse = () => setCollapsed(!childUl.classList.contains('collapsed'));

        toggle.addEventListener('click', toggleCollapse);
        summary.addEventListener('click', toggleCollapse);
      }
    } else {
      // Primitive value
      toggle.className = 'jv-toggle leaf';
      toggle.textContent = '';

      if (key !== null) {
        const keySpan = document.createElement('span');
        keySpan.className = 'jv-key';
        appendHighlightedText(keySpan, JSON.stringify(key));
        content.appendChild(keySpan);
      }

      const valSpan = document.createElement('span');
      valSpan.className = getValueClass(value);
      appendHighlightedText(valSpan, formatValue(value));
      content.appendChild(valSpan);

      const copyBtn = makeCopyBtn(value);
      row.appendChild(toggle);
      row.appendChild(content);
      row.appendChild(copyBtn);
      li.appendChild(row);
    }

    parentEl.appendChild(li);
  }

  // ── Helpers ────────────────────────────────────────────────────────────────
  function appendHighlightedText(parentEl, text) {
    if (!searchTerm) {
      parentEl.textContent = text;
      return false;
    }
    const lowerText = text.toLowerCase();
    let index = lowerText.indexOf(searchTerm);
    if (index === -1) {
      parentEl.textContent = text;
      return false;
    }

    let currentIndex = 0;
    while (index !== -1) {
      parentEl.appendChild(document.createTextNode(text.substring(currentIndex, index)));
      const mark = document.createElement('mark');
      mark.className = 'jv-highlight';
      mark.textContent = text.substring(index, index + searchTerm.length);
      parentEl.appendChild(mark);
      currentIndex = index + searchTerm.length;
      index = lowerText.indexOf(searchTerm, currentIndex);
    }
    parentEl.appendChild(document.createTextNode(text.substring(currentIndex)));
    return true;
  }

  function jumpToNextSearchMatch() {
    if (searchResults.length === 0) return;
    if (currentSearchIndex >= 0 && searchResults[currentSearchIndex]) {
      searchResults[currentSearchIndex].classList.remove('active');
    }
    currentSearchIndex = (currentSearchIndex + 1) % searchResults.length;
    activateSearchMatch();
  }

  function jumpToPrevSearchMatch() {
    if (searchResults.length === 0) return;
    if (currentSearchIndex >= 0 && searchResults[currentSearchIndex]) {
      searchResults[currentSearchIndex].classList.remove('active');
    }
    currentSearchIndex = (currentSearchIndex - 1 + searchResults.length) % searchResults.length;
    activateSearchMatch();
  }

  function expandAncestors(el) {
    let cur = el.closest('.jv-children.collapsed');
    while (cur) {
      cur.classList.remove('collapsed');
      const ownerLi = cur.parentElement;
      if (ownerLi) {
        const toggle = ownerLi.querySelector(':scope > .jv-row > .jv-toggle');
        if (toggle) toggle.className = 'jv-toggle expanded';
        const summary = ownerLi.querySelector(':scope > .jv-row .jv-summary');
        if (summary) summary.style.display = 'none';
        const closeRow = ownerLi.querySelector(':scope > .jv-close-row');
        if (closeRow) closeRow.style.display = '';
      }
      cur = ownerLi ? ownerLi.closest('.jv-children.collapsed') : null;
    }
  }

  function activateSearchMatch() {
    const el = searchResults[currentSearchIndex];
    if (el) {
      expandAncestors(el);
      el.classList.add('active');
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    updateSearchCount();
  }

  function updateSearchCount() {
    if (!searchCountEl) return;
    if (searchResults.length === 0) {
      if (searchTerm) searchCountEl.textContent = '0 of 0';
      else searchCountEl.textContent = '';
    } else {
      searchCountEl.textContent = `${currentSearchIndex + 1} of ${searchResults.length}`;
    }
  }

  function getValueClass(val) {
    if (val === null)            return 'jv-null';
    if (typeof val === 'string') return 'jv-string';
    if (typeof val === 'number') return 'jv-number';
    if (typeof val === 'boolean') return 'jv-boolean';
    return '';
  }

  function formatValue(val) {
    if (val === null)            return 'null';
    if (typeof val === 'string') return JSON.stringify(val);
    return String(val);
  }

  function makeCopyBtn(value) {
    const btn = copyBtnTemplate.cloneNode(true);
    copyValueMap.set(btn, value);
    return btn;
  }

  // ── UI States ──────────────────────────────────────────────────────────────
  function showEmpty() {
    outputArea.innerHTML = `
      <div id="jv-empty-state">
        <svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11 22H13C16.7712 22 18.6569 22 19.8284 20.8284C21 19.6569 21 17.7712 21 14V10C21 6.22876 21 4.34315 19.8284 3.17157C18.6569 2 16.7712 2 13 2H11C7.22876 2 5.34315 2 4.17157 3.17157C3 4.34315 3 6.22876 3 10V14C3 17.7712 3 19.6569 4.17157 20.8284C5.34315 22 7.22876 22 11 22Z"/><path d="M8 12H16"/><path d="M8 8H16"/><path d="M8 16H13"/></svg>
        <p>Paste JSON to visualize</p>
        <span>Press <b>Enter</b> to format</span>
      </div>`;
  }

  function showError(msg) {
    errorBar.textContent = '⚠ ' + msg;
    errorBar.classList.add('visible');
  }

  function hideError() {
    errorBar.classList.remove('visible');
    errorBar.textContent = '';
  }

  // ── Lazy Init on Tab Activation ────────────────────────────────────────────
  let jvActivated = false;
  window.onJsonViewerActivated = function () {
    if (jvActivated) return;
    jvActivated = true;
    init();
    showEmpty();
  };

})();

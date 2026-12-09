const hiddenTabs = new Set();
const selectedTabs = new Set();
const collapsedGroups = new Set();
let lastClickedTabId = null;
let tabSearchQuery = '';
let tmToastTimer = null;
let delegationInitialised = false;

function showTmToast(message) {
  const container = document.getElementById('tab-manager-container');
  if (!container) return;
  let toast = document.getElementById('tm-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'tm-toast';
    container.appendChild(toast);
  }
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(tmToastTimer);
  tmToastTimer = setTimeout(() => {
    toast.classList.remove('visible');
  }, 2400);
}

function isTabMuted(tab) {
  return Boolean(tab.muted || (tab.mutedInfo && tab.mutedInfo.muted));
}

function isTabDiscardable(tab) {
  return Boolean(
    tab &&
    !tab.active &&
    !tab.pinned &&
    !tab.audible &&
    !tab.discarded &&
    tab.url &&
    !tab.url.startsWith('chrome://') &&
    !tab.url.startsWith('chrome-extension://')
  );
}

function getTabHostname(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.hostname.replace(/^www\./, '');
  } catch (_) {
    return '';
  }
}

const tabManagerRoot = document.getElementById('tab-manager-container');
if (tabManagerRoot) {
  tabManagerRoot.addEventListener('contextmenu', (e) => {
    if (!e.target.closest('.browser-tab-item, .context-menu')) {
      e.preventDefault();
      closeContextMenu();
    }
  });
}

async function mergeAllWindows() {
  try {
    const currentWindow = await chrome.windows.getCurrent();
    const [allWindows, allTabGroups] = await Promise.all([
      chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }),
      chrome.tabGroups.query({})
    ]);
    const otherWindows = allWindows.filter(win => win.id !== currentWindow.id);
    const groupsByWindow = new Map();
    for (const group of allTabGroups) {
      if (!groupsByWindow.has(group.windowId)) groupsByWindow.set(group.windowId, []);
      groupsByWindow.get(group.windowId).push(group);
    }

    for (const win of otherWindows) {
      const winTabs = win.tabs || [];
      const winGroups = groupsByWindow.get(win.id) || [];
      const tabsByGroup = new Map();
      for (const t of winTabs) {
        if (!t.pinned && t.groupId !== -1) {
          if (!tabsByGroup.has(t.groupId)) tabsByGroup.set(t.groupId, []);
          tabsByGroup.get(t.groupId).push(t.id);
        }
      }

      const groupInfos = winGroups
        .map(group => ({
          title: group.title,
          color: group.color,
          tabIds: tabsByGroup.get(group.id) || []
        }))
        .filter(g => g.tabIds.length > 0);

      const tabIdsToMove = winTabs.filter(t => !t.pinned).map(t => t.id);

      if (tabIdsToMove.length > 0) {
        await chrome.tabs.move(tabIdsToMove, { windowId: currentWindow.id, index: -1 });

        await Promise.all(groupInfos.map(async (groupInfo) => {
          const newGroupId = await chrome.tabs.group({
            tabIds: groupInfo.tabIds,
            createProperties: { windowId: currentWindow.id }
          });
          await chrome.tabGroups.update(newGroupId, { title: groupInfo.title, color: groupInfo.color });
        }));
      }
    }
  } catch (err) {
    console.error('Merge all windows failed:', err);
  }

  // Force an immediate re-render after all moves complete - the debounced
  // service-worker events may arrive late or be coalesced, causing stale UI.
  await forceRefreshRender();
}

async function closeDuplicateTabs() {
  // Load user-defined dedupe patterns from storage
  const storage = await chrome.storage.local.get('dedupePatterns');
  const patterns = storage.dedupePatterns || [];

  // Query all tabs across all windows
  const allTabs = await chrome.tabs.query({});

  // Group tabs by their deduplication key
  const urlMap = new Map();
  for (const tab of allTabs) {
    if (!tab.url || tab.url === '' || tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://')) continue;

    // Check if tab URL matches any user-defined pattern
    // If it does, use the pattern as the dedup key (ignoring query params etc.)
    let key = tab.url; // default: exact URL match
    for (const pattern of patterns) {
      if (tab.url.includes(pattern)) {
        key = `__pattern__${pattern}`;
        break;
      }
    }

    if (!urlMap.has(key)) {
      urlMap.set(key, []);
    }
    urlMap.get(key).push(tab);
  }

  const tabsToClose = [];
  for (const [, tabs] of urlMap) {
    if (tabs.length <= 1) continue;

    // Prefer keeping pinned tabs, then most recently accessed, then highest id.
    tabs.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      const aTime = a.lastAccessed || 0;
      const bTime = b.lastAccessed || 0;
      if (bTime !== aTime) return bTime - aTime;
      return b.id - a.id;
    });

    // The first element (index 0) is kept; never close pinned duplicates automatically.
    const [, ...duplicates] = tabs;
    duplicates.forEach(tab => {
      if (!tab.pinned) tabsToClose.push(tab.id);
    });
  }

  if (tabsToClose.length === 0) {
    showTmToast('No duplicate tabs found');
    return;
  }

  try {
    await chrome.tabs.remove(tabsToClose);
    showTmToast(`Closed ${tabsToClose.length} duplicate tab${tabsToClose.length === 1 ? '' : 's'}`);
  } catch (err) {
    console.error('Close duplicate tabs failed:', err);
  }

  // Force an immediate re-render - duplicate closures fire many tab events
  // simultaneously; the debounce may settle on stale cache data.
  await forceRefreshRender();
}

async function sleepInactiveTabs() {
  try {
    const allTabs = await chrome.tabs.query({});
    const targets = allTabs.filter(isTabDiscardable);
    if (targets.length === 0) {
      showTmToast('No inactive tabs to sleep');
      return;
    }
    const results = await Promise.allSettled(
      targets.map(t => chrome.tabs.discard(t.id))
    );
    const slept = results.filter(r => r.status === 'fulfilled').length;
    showTmToast(`Put ${slept} tab${slept === 1 ? '' : 's'} to sleep`);
  } catch (err) {
    console.error('Sleep inactive tabs failed:', err);
  }
  await forceRefreshRender();
}

async function autoGroupByDomain() {
  try {
    const allTabs = await chrome.tabs.query({ windowType: 'normal' });
    const byWindowDomain = new Map();
    for (const tab of allTabs) {
      if (tab.pinned || tab.groupId !== -1) continue;
      const host = getTabHostname(tab.url);
      if (!host) continue;
      const key = `${tab.windowId}::${host}`;
      if (!byWindowDomain.has(key)) byWindowDomain.set(key, { windowId: tab.windowId, host, tabIds: [] });
      byWindowDomain.get(key).tabIds.push(tab.id);
    }

    let groupCount = 0;
    let tabCount = 0;
    const palette = ['blue', 'cyan', 'green', 'yellow', 'orange', 'pink', 'purple', 'grey'];
    for (const entry of byWindowDomain.values()) {
      if (entry.tabIds.length < 2) continue;
      const newGroupId = await chrome.tabs.group({
        tabIds: entry.tabIds,
        createProperties: { windowId: entry.windowId }
      });
      const color = palette[groupCount % palette.length];
      await chrome.tabGroups.update(newGroupId, { title: entry.host, color });
      groupCount++;
      tabCount += entry.tabIds.length;
    }

    if (groupCount === 0) {
      showTmToast('No ungrouped domain pairs found');
    } else {
      showTmToast(`Grouped ${tabCount} tabs into ${groupCount} group${groupCount === 1 ? '' : 's'}`);
    }
  } catch (err) {
    console.error('Auto-group by domain failed:', err);
  }
  await forceRefreshRender();
}

async function copyTabsToClipboard(tabs, asMarkdown) {
  if (!tabs || tabs.length === 0) return;
  const text = tabs
    .map(t => asMarkdown ? `- [${t.title || t.url}](${t.url})` : t.url)
    .join('\n');
  try {
    await navigator.clipboard.writeText(text);
    showTmToast(`Copied ${tabs.length} ${asMarkdown ? 'Markdown link' : 'URL'}${tabs.length === 1 ? '' : 's'}`);
  } catch (err) {
    console.error('Copy failed:', err);
    showTmToast('Clipboard unavailable');
  }
}

function updateGroupButtonState() {
  const groupBtn = document.querySelector('.header-actions .action-btn.folderOpen');
  if (!groupBtn) return;
  const count = selectedTabs.size;
  groupBtn.disabled = count === 0;
  groupBtn.classList.toggle('has-selection', count > 0);
  groupBtn.title = count > 0 ? `Group Tabs (${count})` : tooltips.folderOpen;
}

function setupTabManagerHeader() {
  const tabManagerHeader = document.getElementById('tab-manager-header');
  tabManagerHeader.innerHTML = '';

  const topRow = document.createElement('div');
  topRow.className = 'tm-header-top';

  const actions = document.createElement('div');
  actions.classList.add('header-actions');

  const mergeBtn = createActionButton('merge', false, async () => {
    await mergeAllWindows();
    showTmToast('Merged all windows');
  });
  const dedupeBtn = createActionButton('dedupe', false, closeDuplicateTabs);
  const sleepBtn = createActionButton('sleep', false, sleepInactiveTabs);
  const domainBtn = createActionButton('domain', false, autoGroupByDomain);

  const showLinksBtn = createActionButton('link', showLinks, async () => {
    showLinks = !showLinks;
    document.querySelectorAll('.tab-url').forEach(el => el.classList.toggle('visible', showLinks));
    document.querySelector('.action-btn.link').classList.toggle('active', showLinks);
  });

  const groupBtn = createActionButton('folderOpen', false, () => {
    const tabIds = Array.from(selectedTabs);
    if (tabIds.length > 0) {
      showGroupDialog(tabIds);
    }
  });

  actions.append(mergeBtn, dedupeBtn, sleepBtn, domainBtn, showLinksBtn, groupBtn);

  const statsEl = document.createElement('span');
  statsEl.id = 'tm-stats';
  statsEl.className = 'tm-stats';

  topRow.append(actions, statsEl);

  const searchRow = document.createElement('div');
  searchRow.className = 'tm-search-row';

  const searchWrap = document.createElement('div');
  searchWrap.className = 'tm-search-wrap';

  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.id = 'tm-search';
  searchInput.placeholder = 'Search tabs or URLs…';
  searchInput.autocomplete = 'off';
  searchInput.value = tabSearchQuery;

  let searchTimer = null;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      tabSearchQuery = searchInput.value.trim().toLowerCase();
      requestRenderBrowserTabs();
    }, 80);
  });
  searchInput.addEventListener('keydown', async (e) => {
    if (e.key === 'Escape') {
      if (searchInput.value) {
        searchInput.value = '';
        tabSearchQuery = '';
        requestRenderBrowserTabs();
      } else {
        searchInput.blur();
      }
    } else if (e.key === 'Enter') {
      const firstItem = document.querySelector('#window-groups-container .browser-tab-item');
      if (firstItem) {
        const tabId = parseInt(firstItem.dataset.tabId, 10);
        const windowId = parseInt(firstItem.dataset.windowId, 10);
        try {
          await chrome.tabs.update(tabId, { active: true });
          await chrome.windows.update(windowId, { focused: true });
        } catch (_) { /* ignore */ }
      }
    }
  });

  searchWrap.appendChild(searchInput);

  searchRow.append(searchWrap);
  tabManagerHeader.append(topRow, searchRow);
  updateGroupButtonState();
}

function setupTabManagerDelegation() {
  if (delegationInitialised) return;
  const container = document.getElementById('window-groups-container');
  if (!container) return;
  delegationInitialised = true;

  container.addEventListener('click', async (e) => {
    const audioBtn = e.target.closest('.tm-audio-btn');
    if (audioBtn) {
      e.stopPropagation();
      const tabItem = audioBtn.closest('.browser-tab-item');
      if (!tabItem) return;
      const tabId = parseInt(tabItem.dataset.tabId, 10);
      const currentlyMuted = audioBtn.dataset.muted === 'true';
      try {
        await chrome.tabs.update(tabId, { muted: !currentlyMuted });
        forceRefreshRender();
      } catch (_) { /* tab closed */ }
      return;
    }

    const closeBtn = e.target.closest('.browser-tab-actions .action-btn.close');
    if (closeBtn) {
      e.stopPropagation();
      const tabItem = closeBtn.closest('.browser-tab-item');
      if (!tabItem) return;
      const tabId = parseInt(tabItem.dataset.tabId, 10);
      try {
        await chrome.tabs.remove(tabId);
      } catch (_) { /* already closed */ }
      selectedTabs.delete(tabId);
      await removeTabsFromCache(tabId);
      requestRenderBrowserTabs();
      return;
    }

    const tabItem = e.target.closest('.browser-tab-item');
    if (!tabItem) return;
    e.stopPropagation();
    const currentTabId = parseInt(tabItem.dataset.tabId, 10);
    const windowId = parseInt(tabItem.dataset.windowId, 10);

    if (e.shiftKey && lastClickedTabId !== null) {
      const allTabElements = [...container.querySelectorAll('.browser-tab-item')];
      const lastClickedIndex = allTabElements.findIndex(el => parseInt(el.dataset.tabId, 10) === lastClickedTabId);
      const currentIndex = allTabElements.findIndex(el => parseInt(el.dataset.tabId, 10) === currentTabId);
      if (lastClickedIndex !== -1 && currentIndex !== -1) {
        const [start, end] = [lastClickedIndex, currentIndex].sort((a, b) => a - b);
        for (let i = start; i <= end; i++) {
          selectedTabs.add(parseInt(allTabElements[i].dataset.tabId, 10));
        }
      } else {
        selectedTabs.add(currentTabId);
      }
    } else if (e.ctrlKey || e.metaKey) {
      if (selectedTabs.has(currentTabId)) {
        selectedTabs.delete(currentTabId);
      } else {
        selectedTabs.add(currentTabId);
      }
    } else {
      if (e.target.closest('.action-btn')) return;
      selectedTabs.clear();
      selectedTabs.add(currentTabId);
      try {
        await chrome.tabs.update(currentTabId, { active: true });
        await chrome.windows.update(windowId, { focused: true });
      } catch (_) {
        selectedTabs.delete(currentTabId);
      }
    }

    lastClickedTabId = currentTabId;
    syncSelectionUI();
  });

  container.addEventListener('contextmenu', async (e) => {
    const tabItem = e.target.closest('.browser-tab-item');
    if (!tabItem) return;
    e.preventDefault();
    e.stopPropagation();
    const tabId = parseInt(tabItem.dataset.tabId, 10);
    if (!selectedTabs.has(tabId)) {
      container.querySelectorAll('.browser-tab-item.is-selected').forEach(item => {
        item.classList.remove('is-selected');
      });
      tabItem.classList.add('is-selected');
      selectedTabs.clear();
      selectedTabs.add(tabId);
    }
    await showContextMenu(e.clientX, e.clientY);
  });
}

/**
 * Rebuilds the session cache from scratch (bypassing the debounce in the
 * service worker) then re-renders the tab list.
 * Used after bulk mutations (merge windows, close duplicates) where the
 * normal debounced CACHE_UPDATED message can arrive too late or be skipped.
 */
async function forceRefreshRender() {
  try {
    await chrome.runtime.sendMessage({ type: 'FORCE_CACHE_REBUILD' });
  } catch (_) { /* service worker may be starting */ }
  requestRenderBrowserTabs();
}

function requestRenderBrowserTabs() {
  clearTimeout(renderTimeout);
  renderTimeout = setTimeout(() => renderBrowserTabs().catch(console.error), 50);
}

/**
 * Optimistically removes a single tab from the session cache without
 * requiring a full cache rebuild from the service worker.  The service
 * worker will eventually push a proper CACHE_UPDATED message that
 * overwrites this with authoritative data, but this keeps the UI
 * snappy immediately after a close action.
 *
 * Also cleans up in-memory selection state so that shift-click range
 * selection and the group button don't operate on stale tab IDs.
 * @param {number|Iterable<number>} tabIds
 */
async function removeTabsFromCache(tabIds) {
  const idSet = new Set(typeof tabIds === 'number' ? [tabIds] : tabIds);
  if (idSet.size === 0) return;

  for (const id of idSet) {
    selectedTabs.delete(id);
    if (lastClickedTabId === id) lastClickedTabId = null;
  }

  const cachedState = await chrome.storage.session.get('tabCache');
  const cache = cachedState.tabCache;
  if (!cache) return;
  cache.windows = cache.windows.map(win => ({
    ...win,
    tabs: (win.tabs || []).filter(t => !idSet.has(t.id))
  }));
  await chrome.storage.session.set({ tabCache: cache });
}


let headerInitialised = false;

async function renderBrowserTabs() {
  const container = document.getElementById('window-groups-container');

  // Bail out early before any async work when the tab manager isn't visible.
  if (document.getElementById('tab-manager-container').classList.contains('hidden')) {
    return;
  }

  // Only show loader on the very first load (ignoring HTML comment nodes).
  if (container.childElementCount === 0) {
    container.innerHTML = '<div class="loader">Loading...</div>';
  }

  // Read both storage keys in parallel to avoid sequential async delays.
  const [cachedState, storage] = await Promise.all([
    chrome.storage.session.get('tabCache'),
    chrome.storage.local.get(['collapsedGroups'])
  ]);
  const { windows: allWindows, tabGroups: allTabGroups } = cachedState.tabCache || { windows: [], tabGroups: [] };

  if (storage.collapsedGroups) {
    collapsedGroups.clear();
    storage.collapsedGroups.forEach(id => collapsedGroups.add(id));
  }

  // Prune stale group IDs from collapsedGroups - tab groups that have been
  // deleted still linger in storage indefinitely otherwise.
  const liveGroupIds = new Set(allTabGroups.map(g => g.id));
  const staleIds = [...collapsedGroups].filter(id => !liveGroupIds.has(id));
  if (staleIds.length > 0) {
    staleIds.forEach(id => collapsedGroups.delete(id));
    // Persist the cleaned-up set without awaiting - fire-and-forget is fine here.
    chrome.storage.local.set({ collapsedGroups: Array.from(collapsedGroups) });
  }

  // Build the header only once - subsequent renders just toggle button state.

  if (!headerInitialised) {
    setupTabManagerHeader();
    setupTabManagerDelegation();
    headerInitialised = true;
  }

  const groupMap = new Map(allTabGroups.map(group => [group.id, group]));
  const allTabs = allWindows.reduce((acc, win) => acc.concat(win.tabs || []), []);

  // Prune hiddenTabs for tabs that have been closed.
  const liveTabIds = new Set(allTabs.map(t => t.id));
  for (const id of hiddenTabs) {
    if (!liveTabIds.has(id)) hiddenTabs.delete(id);
  }

  // Update header stats (total & sleeping count).
  const statsEl = document.getElementById('tm-stats');
  if (statsEl) {
    const sleepingCount = allTabs.filter(t => t.discarded).length;
    statsEl.textContent = sleepingCount > 0
      ? `${allTabs.length} tabs · ${sleepingCount} sleeping`
      : `${allTabs.length} tabs`;
  }

  const filteredTabs = tabSearchQuery
    ? allTabs.filter(tab => {
        const titleMatch = (tab.title || '').toLowerCase().includes(tabSearchQuery);
        const urlMatch = (tab.url || '').toLowerCase().includes(tabSearchQuery);
        return titleMatch || urlMatch;
      })
    : allTabs;

  // --- Build new content in a fragment to prevent flicker ---
  const fragment = document.createDocumentFragment();
  const pinnedItems = [];
  const groupData = new Map();
  const windowOtherItems = new Map(); // windowId -> [tab item elements]

  for (const tab of filteredTabs) {
      if (tab.pinned) {
          pinnedItems.push(createTabItem(tab, tab.title));
      } else if (tab.groupId !== -1 && groupMap.has(tab.groupId)) {
          if (!groupData.has(tab.groupId)) {
            groupData.set(tab.groupId, { ...groupMap.get(tab.groupId), tabs: [] });
          }
          groupData.get(tab.groupId).tabs.push(createTabItem(tab, tab.title));
      } else {
          if (!windowOtherItems.has(tab.windowId)) windowOtherItems.set(tab.windowId, []);
          windowOtherItems.get(tab.windowId).push(createTabItem(tab, tab.title));
      }
  }

  if (pinnedItems.length > 0) {
    const pinsGroupEl = document.createElement('div');
    pinsGroupEl.className = 'tm-section';

    const pinsHeaderEl = document.createElement('div');
    pinsHeaderEl.className = 'tm-section-header';

    const pinsTitleEl = document.createElement('h3');
    pinsTitleEl.classList.add('section-title');
    pinsTitleEl.textContent = `Pins (${pinnedItems.length})`;

    pinsHeaderEl.appendChild(pinsTitleEl);
    pinsGroupEl.appendChild(pinsHeaderEl);
    pinnedItems.forEach(item => pinsGroupEl.appendChild(item));
    fragment.appendChild(pinsGroupEl);
  }

  if (groupData.size > 0) {
    const groupedTabsEl = document.createElement('div');
    groupedTabsEl.className = 'tm-section';

    const groupedHeaderEl = document.createElement('div');
    groupedHeaderEl.className = 'tm-section-header';

    const groupedTabsTitleEl = document.createElement('h3');
    groupedTabsTitleEl.classList.add('section-title');
    groupedTabsTitleEl.textContent = 'Grouped Tabs';
    groupedHeaderEl.appendChild(groupedTabsTitleEl);
    groupedTabsEl.appendChild(groupedHeaderEl);

    for (const group of groupData.values()) {
      const groupCard = document.createElement('div');
      groupCard.className = `tm-group-card color-${group.color}`;

      const groupHeader = document.createElement('div');
      groupHeader.className = 'tab-group-header';

      const leftContent = document.createElement('div');

      const chevron = document.createElement('span');
      chevron.classList.add('chevron');
      const isCollapsed = collapsedGroups.has(group.id);
      chevron.innerHTML = isCollapsed ? icons.plus : icons.minus;
      leftContent.appendChild(chevron);

      const groupTitle = document.createElement('span');
      groupTitle.className = 'tm-group-title';
      groupTitle.textContent = group.title || 'Group';
      leftContent.appendChild(groupTitle);

      const groupCount = document.createElement('span');
      groupCount.className = 'tm-group-count';
      groupCount.textContent = `(${group.tabs.length})`;
      leftContent.appendChild(groupCount);

      groupHeader.appendChild(leftContent);

      groupHeader.addEventListener('click', async (e) => {
        if (e.target.closest('.action-btn')) return;
        const newCollapsedState = !collapsedGroups.has(group.id);
        if (newCollapsedState) {
          collapsedGroups.add(group.id);
        } else {
          collapsedGroups.delete(group.id);
        }
        groupItemsEl.classList.toggle('is-collapsed', newCollapsedState);
        chevron.innerHTML = newCollapsedState ? icons.plus : icons.minus;
        await chrome.storage.local.set({ collapsedGroups: Array.from(collapsedGroups) });
      });

      const sleepGroupBtn = createActionButton('sleep', false, async () => {
        const tabsInGroup = await chrome.tabs.query({ groupId: group.id });
        const targets = tabsInGroup.filter(isTabDiscardable);
        if (targets.length === 0) {
          showTmToast('No active-RAM tabs to sleep in group');
          return;
        }
        await Promise.allSettled(targets.map(t => chrome.tabs.discard(t.id)));
        showTmToast(`Put ${targets.length} tab${targets.length === 1 ? '' : 's'} to sleep`);
        await forceRefreshRender();
      });
      sleepGroupBtn.title = 'Sleep Tabs in Group';
      groupHeader.appendChild(sleepGroupBtn);

      const ungroupAllBtn = createActionButton('ungroup', false, async () => {
        const tabsInGroup = await chrome.tabs.query({ groupId: group.id });
        const tabIdsToUngroup = tabsInGroup.map(tab => tab.id);
        if (tabIdsToUngroup.length > 0) {
          await chrome.tabs.ungroup(tabIdsToUngroup);
          requestRenderBrowserTabs();
        }
      });
      groupHeader.appendChild(ungroupAllBtn);

      const groupItemsEl = document.createElement('div');
      groupItemsEl.className = 'tm-group-items';
      if (isCollapsed) {
        groupItemsEl.classList.add('is-collapsed');
      }
      group.tabs.forEach(tabItem => {
        groupItemsEl.appendChild(tabItem);
      });

      groupCard.append(groupHeader, groupItemsEl);
      groupedTabsEl.appendChild(groupCard);
    }
    fragment.appendChild(groupedTabsEl);
  }

  // Split ungrouped/unpinned tabs by their window: "Window 1", "Window 2", ...
  let windowCounter = 0;
  for (const win of allWindows) {
    const items = windowOtherItems.get(win.id);
    if (!items || items.length === 0) continue;
    windowCounter++;

    const windowEl = document.createElement('div');
    windowEl.className = 'tm-section';

    const headerEl = document.createElement('div');
    headerEl.classList.add('window-section-header');

    const titleEl = document.createElement('h3');
    titleEl.classList.add('section-title');
    titleEl.textContent = `Window ${windowCounter} (${items.length})`;
    headerEl.appendChild(titleEl);

    windowEl.appendChild(headerEl);
    items.forEach(item => windowEl.appendChild(item));
    fragment.appendChild(windowEl);
  }

  if (filteredTabs.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'tm-empty-state';
    emptyEl.textContent = allTabs.length === 0 ? 'No open tabs' : 'No matching tabs';
    fragment.appendChild(emptyEl);
  }

  // --- Atomic DOM Update ---
  container.replaceChildren(fragment);

  document.querySelector('.action-btn.link').classList.toggle('active', showLinks);
  updateGroupButtonState();
}

function syncSelectionUI() {
  document.querySelectorAll('.browser-tab-item').forEach(el => {
    const id = parseInt(el.dataset.tabId, 10);
    el.classList.toggle('is-selected', selectedTabs.has(id));
  });
  updateGroupButtonState();
}


/**
 * @param {chrome.tabs.Tab} tab
 * @param {string} displayTitle
 * @returns {HTMLDivElement}
 */
function createTabItem(tab, displayTitle) {
  const tabItem = document.createElement('div');
  tabItem.classList.add('browser-tab-item');
  tabItem.dataset.tabId = tab.id;
  tabItem.dataset.windowId = tab.windowId;

  if (tab.active) tabItem.classList.add('is-active');
  if (tab.discarded) tabItem.classList.add('is-discarded');
  if (selectedTabs.has(tab.id)) tabItem.classList.add('is-selected');

  const mainPart = document.createElement('div');
  mainPart.classList.add('browser-tab-item-main');

  const clickablePart = document.createElement('div');
  clickablePart.classList.add('browser-tab-item-main-clickable');
  clickablePart.title = displayTitle;

  const favicon = document.createElement('img');
  favicon.loading = 'lazy';
  favicon.decoding = 'async';
  const favUrl = tab.favIconUrl;
  // Favicons of other extensions are chrome-extension:// URLs we are not allowed
  // to load (web_accessible_resources of THAT extension) - use our fallback icon.
  const isBlockedFavicon = favUrl && favUrl.startsWith('chrome-extension://') && !favUrl.startsWith(chrome.runtime.getURL(''));
  favicon.src = (favUrl && !isBlockedFavicon) ? favUrl : 'images/icon.png';
  favicon.onerror = () => {
    favicon.onerror = null;
    favicon.src = 'images/icon.png';
  };
  clickablePart.appendChild(favicon);

  const title = document.createElement('span');
  title.textContent = displayTitle;
  if (hiddenTabs.has(tab.id)) {
    title.classList.add('blurred');
  }
  clickablePart.appendChild(title);

  const actions = document.createElement('div');
  actions.classList.add('browser-tab-actions');

  if (tab.discarded) {
    const sleepBadge = document.createElement('span');
    sleepBadge.className = 'tm-sleep-badge';
    sleepBadge.title = 'Tab sleeping (RAM freed)';
    sleepBadge.textContent = 'Zzz';
    actions.appendChild(sleepBadge);
  }

  const muted = isTabMuted(tab);
  if (tab.audible || muted) {
    const audioBtn = document.createElement('button');
    audioBtn.type = 'button';
    audioBtn.className = 'action-btn tm-audio-btn' + (muted ? ' is-muted' : '');
    audioBtn.dataset.muted = String(muted);
    audioBtn.title = muted ? 'Unmute Tab' : 'Mute Tab';
    audioBtn.innerHTML = muted ? icons.volumeOff : icons.volumeOn;
    actions.appendChild(audioBtn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'action-btn close';
  closeBtn.title = tooltips.close;
  closeBtn.innerHTML = icons.close;
  actions.appendChild(closeBtn);

  mainPart.append(clickablePart, actions);

  const urlPart = document.createElement('div');
  urlPart.classList.add('tab-url');
  if (showLinks) urlPart.classList.add('visible');
  urlPart.textContent = tab.url;

  tabItem.append(mainPart, urlPart);
  return tabItem;
}

async function showGroupDialog(tabIds) {
  const existingDialog = document.querySelector('.dialog-overlay');
  if (existingDialog) existingDialog.remove();

  // Chrome does not allow grouping pinned tabs.
  const tabInfos = await Promise.all(
    tabIds.map(id => chrome.tabs.get(id).catch(() => null))
  );
  const groupableTabs = tabInfos.filter(t => t && !t.pinned);
  if (groupableTabs.length === 0) return;
  const groupableIds = groupableTabs.map(t => t.id);

  const dialog = document.createElement('div');
  dialog.className = 'dialog-overlay';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');

  const closeDialog = () => {
    document.removeEventListener('keydown', escHandler);
    dialog.remove();
  };
  const escHandler = (e) => {
    if (e.key === 'Escape') closeDialog();
  };
  document.addEventListener('keydown', escHandler);
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) closeDialog();
  });

  const dialogContent = document.createElement('div');
  dialogContent.className = 'dialog-content';

  const title = document.createElement('h3');
  title.textContent = 'Create Tab Group';
  dialogContent.appendChild(title);

  const form = document.createElement('form');
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.placeholder = 'Group Name';
  form.appendChild(nameInput);

  const colors = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
  const colorContainer = document.createElement('div');
  colorContainer.className = 'color-options';
  
  colors.forEach(color => {
    const colorOption = document.createElement('div');
    colorOption.className = `color-option color-${color}`;
    colorOption.dataset.color = color;
    if (color === 'blue') colorOption.classList.add('selected'); // Default to blue
    colorOption.addEventListener('click', () => {
      colorContainer.querySelectorAll('.color-option').forEach(el => el.classList.remove('selected'));
      colorOption.classList.add('selected');
    });
    colorContainer.appendChild(colorOption);
  });
  form.appendChild(colorContainer);

  const buttonContainer = document.createElement('div');
  buttonContainer.className = 'dialog-buttons';

  const createBtn = document.createElement('button');
  createBtn.type = 'submit';
  createBtn.textContent = 'Create';
  buttonContainer.appendChild(createBtn);

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', closeDialog);
  buttonContainer.appendChild(cancelBtn);
  
  form.appendChild(buttonContainer);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const groupName = nameInput.value.trim();
    const selectedEl = colorContainer.querySelector('.color-option.selected');
    const selectedColor = selectedEl ? selectedEl.dataset.color : 'blue';
    const windowId = groupableTabs[0].windowId;

    try {
      const newGroupId = await chrome.tabs.group({
        tabIds: groupableIds,
        createProperties: { windowId }
      });
      const updateProperties = { title: groupName, color: selectedColor };
      await chrome.tabGroups.update(newGroupId, /** @type {chrome.tabGroups.UpdateProperties} */ (updateProperties));
    } catch (err) {
      console.error('Create tab group failed:', err);
    }

    selectedTabs.clear();
    syncSelectionUI();
    closeDialog();
  });

  dialogContent.appendChild(form);
  dialog.appendChild(dialogContent);
  document.body.appendChild(dialog);
  nameInput.focus();
}

async function showContextMenu(x, y) {
  closeContextMenu(); // Close any existing menu

  const menu = document.createElement('div');
  menu.className = 'context-menu';

  const allTabs = await chrome.tabs.query({});
  const tabsInfo = allTabs.filter(tab => selectedTabs.has(tab.id));
  const hasGroupedTabs = tabsInfo.some(tab => tab.groupId !== -1);

  const actions = [
    { label: 'Group', icon: 'folderOpen', action: async () => showGroupDialog(Array.from(selectedTabs)) },
    { label: 'Ungroup', icon: 'ungroup', disabled: !hasGroupedTabs, action: async () => {
        if (hasGroupedTabs) {
          const groupedSelectedTabIds = tabsInfo.filter(tab => tab.groupId !== -1).map(tab => tab.id);
          await chrome.tabs.ungroup(groupedSelectedTabIds);
        }
      }
    },
    { label: 'Pin/Unpin', icon: 'pin', action: async () => {
        await Promise.all(
          tabsInfo.map(tab => chrome.tabs.update(tab.id, { pinned: !tab.pinned }))
        );
      }
    },
    { label: 'Reload', icon: 'reload', action: async () => {
        await Promise.all(
          Array.from(selectedTabs).map(tabId => chrome.tabs.reload(tabId))
        );
      }
    },
    { label: 'Sleep Tab(s)', icon: 'sleep', disabled: !tabsInfo.some(t => !t.active && !t.discarded), action: async () => {
        const targets = tabsInfo.filter(t => !t.active && !t.discarded);
        if (targets.length === 0) return;
        const results = await Promise.allSettled(targets.map(t => chrome.tabs.discard(t.id)));
        const slept = results.filter(r => r.status === 'fulfilled').length;
        showTmToast(`Put ${slept} tab${slept === 1 ? '' : 's'} to sleep`);
        await forceRefreshRender();
      }
    },
    { label: tabsInfo.some(isTabMuted) ? 'Unmute' : 'Mute', icon: tabsInfo.some(isTabMuted) ? 'volumeOn' : 'volumeOff', action: async () => {
        const shouldMute = !tabsInfo.some(isTabMuted);
        await Promise.all(tabsInfo.map(t => chrome.tabs.update(t.id, { muted: shouldMute })));
        await forceRefreshRender();
      }
    },
    { label: 'Copy URL(s)', icon: 'copy', action: async () => copyTabsToClipboard(tabsInfo, false) },
    { label: 'Copy as Markdown', icon: 'link', action: async () => copyTabsToClipboard(tabsInfo, true) },
    { label: 'Show/Hide Title', icon: 'eye', action: async () => {
        for (const tabId of selectedTabs) {
          const isHidden = hiddenTabs.has(tabId);
          if (isHidden) {
            hiddenTabs.delete(tabId);
          } else {
            hiddenTabs.add(tabId);
          }
          const titleEl = document.querySelector(`.browser-tab-item[data-tab-id="${tabId}"] .browser-tab-item-main-clickable span`);
          if (titleEl) titleEl.classList.toggle('blurred', !isHidden);
        }
      }
    },
    { label: 'Close', icon: 'close', isDanger: true, action: async () => {
        const tabsToDelete = Array.from(selectedTabs);
        if (tabsToDelete.length > 0) {
          await chrome.tabs.remove(tabsToDelete);
          // Optimistically remove each closed tab from the cache and re-render
          // immediately so the list doesn't stay stale waiting for the
          // debounced service-worker CACHE_UPDATED message.
          await removeTabsFromCache(tabsToDelete);
          requestRenderBrowserTabs();
        }
      }
    }
  ];

  actions.forEach(item => {
    if (item.isDanger) {
      const divider = document.createElement('div');
      divider.className = 'context-menu-divider';
      menu.appendChild(divider);
    }
    const menuItem = document.createElement('div');
    menuItem.className = 'context-menu-item';
    if (item.isDanger) {
      menuItem.classList.add('danger');
    }
    if (item.disabled) {
      menuItem.classList.add('disabled');
    }
    
    const iconSpan = document.createElement('span');
    iconSpan.className = 'context-menu-icon';
    iconSpan.innerHTML = icons[item.icon];
    menuItem.appendChild(iconSpan);

    const labelSpan = document.createElement('span');
    labelSpan.textContent = item.label;
    menuItem.appendChild(labelSpan);

    if (!item.disabled) {
      menuItem.addEventListener('click', async () => {
        try {
          await item.action();
        } catch (err) {
          console.error('Context menu action failed:', err);
        }
        selectedTabs.clear();
        syncSelectionUI();
        closeContextMenu();
      });
    }
    menu.appendChild(menuItem);
  });

  document.body.appendChild(menu);

  const menuHeight = menu.offsetHeight;
  const menuWidth = menu.offsetWidth;
  const { innerWidth, innerHeight } = window;

  let top = y;
  if (y + menuHeight > innerHeight) {
    top = y - menuHeight;
  }

  let left = x;
  if (x + menuWidth > innerWidth) {
    left = x - menuWidth;
  }

  menu.style.top = `${top}px`;
  menu.style.left = `${left}px`;

  setTimeout(() => {
    document.addEventListener('click', clickOutsideHandler, { once: true });
  }, 0);
}

function clickOutsideHandler(event) {
  const menu = document.querySelector('.context-menu');
  if (menu && !menu.contains(event.target)) {
    closeContextMenu();
  }
}

function closeContextMenu() {
  const existingMenu = document.querySelector('.context-menu');
  if (existingMenu) {
    existingMenu.remove();
  }
  document.removeEventListener('click', clickOutsideHandler);
}

const hiddenTabs = new Set();
const selectedTabs = new Set();
const collapsedGroups = new Set();
let lastClickedTabId = null;

document.addEventListener('contextmenu', (e) => {
  if (!e.target.closest('.browser-tab-item, .context-menu')) {
    e.preventDefault();
    closeContextMenu();
  }
});

async function mergeAllWindows() {
  const currentWindow = await chrome.windows.getCurrent();
  const [allWindows, allTabGroups] = await Promise.all([
    chrome.windows.getAll({ populate: true }),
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
      if (t.groupId !== -1) {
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
        const newGroupId = await chrome.tabs.group({ tabIds: groupInfo.tabIds });
        await chrome.tabGroups.update(newGroupId, { title: groupInfo.title, color: groupInfo.color });
      }));
    }
  }

  // Force an immediate re-render after all moves complete — the debounced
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

    // Keep the tab with the highest lastAccessed timestamp (most recently accessed)
    // Fallback: if lastAccessed is undefined/equal, keep the one with the highest id (opened later)
    tabs.sort((a, b) => {
      const aTime = a.lastAccessed || 0;
      const bTime = b.lastAccessed || 0;
      if (bTime !== aTime) return bTime - aTime;
      return b.id - a.id;
    });

    // The first element (index 0) is kept; the rest are duplicates to be closed
    const [, ...duplicates] = tabs;
    duplicates.forEach(tab => tabsToClose.push(tab.id));
  }

  if (tabsToClose.length === 0) return;

  await chrome.tabs.remove(tabsToClose);

  // Force an immediate re-render — duplicate closures fire many tab events
  // simultaneously; the debounce may settle on stale cache data.
  await forceRefreshRender();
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

  const actions = document.createElement('div');
  actions.classList.add('header-actions');

  const mergeBtn = createActionButton('merge', false, mergeAllWindows);
  const dedupeBtn = createActionButton('dedupe', false, closeDuplicateTabs);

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

  actions.append(mergeBtn, dedupeBtn, showLinksBtn, groupBtn);
  tabManagerHeader.append(actions);
  updateGroupButtonState();
}

/**
 * Rebuilds the session cache from scratch (bypassing the debounce in the
 * service worker) then re-renders the tab list.
 * Used after bulk mutations (merge windows, close duplicates) where the
 * normal debounced CACHE_UPDATED message can arrive too late or be skipped.
 */
async function forceRefreshRender() {
  // Ask the service worker to rebuild the cache synchronously and wait for
  // the acknowledgement before rendering so we always paint fresh data.
  await new Promise((resolve) => {
    const listener = (msg) => {
      if (msg.type === 'CACHE_UPDATED') {
        chrome.runtime.onMessage.removeListener(listener);
        resolve();
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    // Trigger an immediate cache rebuild in the service worker.
    chrome.runtime.sendMessage({ type: 'FORCE_CACHE_REBUILD' }).catch(() => {});
    // Safety timeout: if no acknowledgement arrives within 1 s, render anyway.
    setTimeout(() => {
      chrome.runtime.onMessage.removeListener(listener);
      resolve();
    }, 1000);
  });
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
// Set to true when a CACHE_UPDATED event arrives while the tab-manager panel
// is hidden (user is on a different section).  switchTab() reads this flag and
// triggers a fresh render so we never display stale data on re-entry.
let pendingRenderWhileHidden = false;

async function renderBrowserTabs() {
  const container = document.getElementById('window-groups-container');

  // Bail out early before any async work when the tab manager isn't visible.
  // Record that a render was requested so switchTab() can trigger it on re-entry.
  if (document.getElementById('tab-manager-container').classList.contains('hidden')) {
    pendingRenderWhileHidden = true;
    return;
  }
  pendingRenderWhileHidden = false;


  // Only show loader on the very first load.
  if (!container.hasChildNodes()) {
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

  // Prune stale group IDs from collapsedGroups — tab groups that have been
  // deleted still linger in storage indefinitely otherwise.
  const liveGroupIds = new Set(allTabGroups.map(g => g.id));
  const staleIds = [...collapsedGroups].filter(id => !liveGroupIds.has(id));
  if (staleIds.length > 0) {
    staleIds.forEach(id => collapsedGroups.delete(id));
    // Persist the cleaned-up set without awaiting — fire-and-forget is fine here.
    chrome.storage.local.set({ collapsedGroups: Array.from(collapsedGroups) });
  }

  // Build the header only once — subsequent renders just toggle button state.

  if (!headerInitialised) {
    setupTabManagerHeader();
    headerInitialised = true;
  }

  const groupMap = new Map(allTabGroups.map(group => [group.id, group]));
  const allTabs = allWindows.reduce((acc, win) => acc.concat(win.tabs || []), []);

  // --- Build new content in a fragment to prevent flicker ---
  const fragment = document.createDocumentFragment();
  const pinnedItems = [];
  const groupData = new Map();
  const windowOtherItems = new Map(); // windowId -> [tab item elements]

  for (const tab of allTabs) {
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

  if (allTabs.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'tm-empty-state';
    emptyEl.textContent = 'No open tabs';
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
  if (selectedTabs.has(tab.id)) tabItem.classList.add('is-selected');
  
  tabItem.addEventListener('click', async (e) => {
    e.stopPropagation();
    const currentTabId = parseInt(tabItem.dataset.tabId);

    if (e.shiftKey && lastClickedTabId !== null) {
      const allTabElements = [...document.querySelectorAll('.browser-tab-item')];
      const lastClickedIndex = allTabElements.findIndex(el => parseInt(el.dataset.tabId) === lastClickedTabId);
      const currentIndex = allTabElements.findIndex(el => parseInt(el.dataset.tabId) === currentTabId);
      
      const [start, end] = [lastClickedIndex, currentIndex].sort((a, b) => a - b);
      
      for (let i = start; i <= end; i++) {
        const tabId = parseInt(allTabElements[i].dataset.tabId);
        selectedTabs.add(tabId);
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
        await chrome.windows.update(tab.windowId, { focused: true });
      } catch (err) {
        // Tab or window was closed after the cache was rendered — drop the stale entry.
        selectedTabs.delete(currentTabId);
      }
    }
    
    lastClickedTabId = currentTabId;
    syncSelectionUI();
  });

  tabItem.addEventListener('contextmenu', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedTabs.has(tab.id)) {
      document.querySelectorAll('.browser-tab-item.is-selected').forEach(item => {
        item.classList.remove('is-selected');
      });
      tabItem.classList.add('is-selected');
      selectedTabs.clear();
      selectedTabs.add(tab.id);
    }
    await showContextMenu(e.clientX, e.clientY);
  });
  
  const mainPart = document.createElement('div');
  mainPart.classList.add('browser-tab-item-main');
  
  const clickablePart = document.createElement('div');
  clickablePart.classList.add('browser-tab-item-main-clickable');
  clickablePart.title = displayTitle;
  
  const favicon = document.createElement('img');
  const favUrl = tab.favIconUrl;
  // Favicons of other extensions are chrome-extension:// URLs we are not allowed
  // to load (web_accessible_resources of THAT extension) — use our fallback icon.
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

  const closeBtn = createActionButton('close', false, async () => {
    try {
      await chrome.tabs.remove(tab.id);
    } catch (err) {
      // Tab was already closed elsewhere — nothing to do, the list refresh will drop it.
    }
    selectedTabs.delete(tab.id);
    // Optimistically remove the closed tab from the session cache and re-render
    // immediately, without waiting for the debounced service-worker message.
    await removeTabsFromCache(tab.id);
    requestRenderBrowserTabs();
  });

  actions.append(closeBtn);

  mainPart.append(clickablePart, actions);

  const urlPart = document.createElement('div');
  urlPart.classList.add('tab-url');
  if (showLinks) urlPart.classList.add('visible');
  urlPart.textContent = tab.url;

  tabItem.append(mainPart, urlPart);
  return tabItem;
}

async function showGroupDialog(tabIds) {
  const dialog = document.createElement('div');
  dialog.className = 'dialog-overlay';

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

  const colors = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan'];
  const colorContainer = document.createElement('div');
  colorContainer.className = 'color-options';
  
  colors.forEach(color => {
    const colorOption = document.createElement('div');
    colorOption.className = `color-option color-${color}`;
    colorOption.dataset.color = color;
    if (color === 'blue') colorOption.classList.add('selected'); // Default to blue
    colorOption.addEventListener('click', () => {
      document.querySelectorAll('.color-option').forEach(el => el.classList.remove('selected'));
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
  cancelBtn.addEventListener('click', () => dialog.remove());
  buttonContainer.appendChild(cancelBtn);
  
  form.appendChild(buttonContainer);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const groupName = nameInput.value.trim();
    const selectedColor = document.querySelector('.color-option.selected').dataset.color;
    
    const firstTab = await chrome.tabs.get(tabIds[0]);
    const windowId = firstTab.windowId;

    const newGroupId = await chrome.tabs.group({
      tabIds: tabIds,
      createProperties: { windowId: windowId }
    });
    const updateProperties = { title: groupName, color: selectedColor };
    await chrome.tabGroups.update(newGroupId, /** @type {chrome.tabGroups.UpdateProperties} */ (updateProperties));
    
    selectedTabs.clear();
    dialog.remove();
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
        await item.action();
        selectedTabs.clear();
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

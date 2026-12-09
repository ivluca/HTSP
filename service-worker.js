// --- Caching and State Management ---

const MAX_FAVICON_URL_LENGTH = 8192;

function compactTab(tab) {
  const fav = tab.favIconUrl && tab.favIconUrl.length <= MAX_FAVICON_URL_LENGTH
    ? tab.favIconUrl
    : '';
  return {
    id: tab.id,
    windowId: tab.windowId,
    index: tab.index,
    title: tab.title || '',
    url: tab.url || '',
    favIconUrl: fav,
    pinned: Boolean(tab.pinned),
    active: Boolean(tab.active),
    discarded: Boolean(tab.discarded),
    audible: Boolean(tab.audible),
    muted: Boolean(tab.mutedInfo && tab.mutedInfo.muted),
    groupId: tab.groupId ?? -1,
    lastAccessed: tab.lastAccessed || 0
  };
}

async function updateCache() {
  const queryOptions = { populate: true, windowTypes: ['normal'] };
  const [allWindows, allTabGroups] = await Promise.all([
    chrome.windows.getAll(queryOptions),
    chrome.tabGroups.query({})
  ]);

  const compactWindows = allWindows.map(win => ({
    id: win.id,
    focused: Boolean(win.focused),
    tabs: (win.tabs || []).map(compactTab)
  }));

  const cache = {
    windows: compactWindows,
    tabGroups: allTabGroups,
    timestamp: Date.now()
  };

  await chrome.storage.session.set({ tabCache: cache });
  return cache;
}

// --- Event Listeners for Cache Updates ---

// Update cache & context menus on startup
chrome.runtime.onStartup.addListener(async () => {
  try {
    await updateCache();
    createImageContextMenus();
  } catch (err) {
    console.error('Startup init failed:', err);
  }
});

// Update cache, DNR rules & context menus on install
chrome.runtime.onInstalled.addListener(async () => {
  try {
    await updateCache();
    createImageContextMenus();

    // Remove framing/CSP headers only on sub_frame requests initiated by this extension
    // or the embedded Google auth/Gemini frames so main_frame security is untouched.
    const rules = [
      {
        id: 1,
        priority: 1,
        action: {
          type: "modifyHeaders",
          responseHeaders: [
            { header: "x-frame-options", operation: "remove" },
            { header: "frame-options", operation: "remove" },
            { header: "content-security-policy", operation: "remove" }
          ]
        },
        condition: {
          requestDomains: [
            "gemini.google.com",
            "accounts.google.com"
          ],
          initiatorDomains: [
            chrome.runtime.id,
            "gemini.google.com",
            "accounts.google.com"
          ],
          resourceTypes: ["sub_frame"]
        }
      }
    ];
    const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
    const existingRuleIds = existingRules.map(rule => rule.id);
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: existingRuleIds,
      addRules: rules
    });
  } catch (err) {
    console.error('Install init failed:', err);
  }
});


function sendMessageToSidePanel(message) {
  chrome.runtime.sendMessage(message).catch(() => {
    // Ignore errors, the side panel might not be open
  });
}

const debounce = (func, delay) => {
  let timeout;
  return function(...args) {
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(this, args), delay);
  };
};

// Track whether a side panel is actually open. The tab cache is only ever
// read by the panel, so there is no point rebuilding it (a full populated
// getAll + session write) when nothing is listening.
//
// NOTE: We deliberately avoid keeping an in-memory `panelConnections` counter
// because Chrome can terminate the service worker after ~30 s of idle.
// When the SW restarts the counter resets to 0, so any tab events that fire
// before the panel has had a chance to reconnect its port would be silently
// dropped.  Instead we query the live extension contexts on every check -
// this is always accurate regardless of how many times the SW has restarted.
async function isSidePanelOpen() {
  if (typeof chrome.runtime.getContexts !== 'function') {
    // Fallback for older Chrome versions that don't support getContexts.
    return true;
  }
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['SIDE_PANEL']
  });
  return contexts.length > 0;
}

const debouncedUpdateAndNotify = debounce(async () => {
  if (!(await isSidePanelOpen())) return; // no panel open → skip the rebuild
  await updateCache();
  sendMessageToSidePanel({ type: 'CACHE_UPDATED' });
}, 150);


// --- Comprehensive Listeners ---
chrome.tabs.onCreated.addListener(() => debouncedUpdateAndNotify());
chrome.tabs.onRemoved.addListener(() => debouncedUpdateAndNotify());
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  // Filter out minor updates to avoid excessive refreshes
  if (
    changeInfo.status ||
    changeInfo.title ||
    changeInfo.pinned !== undefined ||
    changeInfo.url ||
    changeInfo.groupId !== undefined ||
    changeInfo.discarded !== undefined ||
    changeInfo.audible !== undefined ||
    changeInfo.mutedInfo !== undefined
  ) {
    debouncedUpdateAndNotify();
  }
});
chrome.tabs.onMoved.addListener(() => debouncedUpdateAndNotify());
chrome.tabs.onAttached.addListener(() => debouncedUpdateAndNotify());
chrome.tabs.onDetached.addListener(() => debouncedUpdateAndNotify());
chrome.tabs.onActivated.addListener(() => debouncedUpdateAndNotify());

chrome.windows.onCreated.addListener(() => debouncedUpdateAndNotify());
chrome.windows.onRemoved.addListener(() => debouncedUpdateAndNotify());

chrome.tabGroups.onCreated.addListener(() => debouncedUpdateAndNotify());
chrome.tabGroups.onRemoved.addListener(() => debouncedUpdateAndNotify());
chrome.tabGroups.onUpdated.addListener(() => debouncedUpdateAndNotify());
chrome.tabGroups.onMoved.addListener(() => debouncedUpdateAndNotify());



// --- Initial Setup ---
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(console.error);

// ── Save Image As (with format conversion) ───────────────────────
// Adds a right-click "Save image as" menu on images, letting the user
// re-encode to PNG / JPEG / WebP before downloading.

const IMAGE_FORMATS = [
  { id: 'png',  label: 'PNG',  mime: 'image/png',  ext: 'png' },
  { id: 'jpeg', label: 'JPEG', mime: 'image/jpeg', ext: 'jpg' },
  { id: 'webp', label: 'WebP', mime: 'image/webp', ext: 'webp' }
];

function createImageContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'htsp-save-image-as',
      title: 'Save image as',
      contexts: ['image']
    });
    IMAGE_FORMATS.forEach(fmt => {
      chrome.contextMenus.create({
        id: `htsp-save-image-${fmt.id}`,
        parentId: 'htsp-save-image-as',
        title: fmt.label,
        contexts: ['image']
      });
    });
  });
}

function buildImageFilename(srcUrl, ext) {
  let base = 'image';
  try {
    const name = new URL(srcUrl).pathname.split('/').pop() || '';
    const stripped = name.replace(/\.[^.]+$/, '') || 'image';
    try {
      base = decodeURIComponent(stripped);
    } catch (_) {
      base = stripped;
    }
  } catch (_) { /* keep default */ }
  base = base.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 100) || 'image';
  return `${base}.${ext}`;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Failed to read blob'));
    reader.readAsDataURL(blob);
  });
}

async function saveImageAs(srcUrl, fmt) {
  const resp = await fetch(srcUrl);
  if (!resp.ok) throw new Error(`Fetch failed: ${resp.status}`);
  const srcBlob = await resp.blob();

  const bitmap = await createImageBitmap(srcBlob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d');
  // JPEG has no alpha channel - flatten transparency onto white.
  if (fmt.mime === 'image/jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close?.();

  const outBlob = await canvas.convertToBlob({ type: fmt.mime, quality: 0.92 });
  const dataUrl = await blobToDataUrl(outBlob);

  await chrome.downloads.download({
    url: dataUrl,
    filename: buildImageFilename(srcUrl, fmt.ext),
    saveAs: false
  });
}

async function flashBadge(text, color) {
  try {
    await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setBadgeText({ text });
    setTimeout(() => {
      chrome.action.setBadgeText({ text: '' }).catch(() => {});
    }, 2000);
  } catch (_) { /* ignore */ }
}

chrome.contextMenus.onClicked.addListener(async (info) => {
  const fmt = IMAGE_FORMATS.find(f => info.menuItemId === `htsp-save-image-${f.id}`);
  if (!fmt || !info.srcUrl) return;
  try {
    await saveImageAs(info.srcUrl, fmt);
    await flashBadge('✓', '#188038');
  } catch (e) {
    console.error('Save image as failed:', e);
    await flashBadge('!', '#c5221f');
  }
});

// ── Force cache rebuild (requested by tab-manager after bulk mutations) ───────
// The normal path relies on the debounced tab-event listeners which can be
// too slow or miss events when many tabs change at once (merge / dedupe).
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'FORCE_CACHE_REBUILD') {
    (async () => {
      try {
        await updateCache();
        sendMessageToSidePanel({ type: 'CACHE_UPDATED' });
        sendResponse({ ok: true });
      } catch (err) {
        console.error('Force cache rebuild failed:', err);
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }
});

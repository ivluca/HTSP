// ── PR Dashboard (Native HTSP Side Panel Module) ────────────────────────────
(function () {
  'use strict';

  const DEFAULT_API_BASE = 'http://127.0.0.1:8765';
  const PAGE = 20;
  const POOL_LIMIT = 300;
  const POLL_INTERVAL_MS = 45000;
  const VALID_STATES = ['open', 'merged', 'closed', 'all'];
  const SVG_NS = 'http://www.w3.org/2000/svg';

  let root = null;
  let apiBase = DEFAULT_API_BASE;
  let initialized = false;
  let booting = false;
  let pollRunning = false;
  let pollTimer = null;
  let poolCleanupTimer = null;
  let toastTimer = null;
  let debounceTimer = null;
  let headObserver = null;
  let mdObserver = null;
  const mdSyncMap = new WeakMap();
  const numMiss = new Set();

  const S = {
    prs: [],
    ciAvailable: true,
    selected: null,
    detail: null,
    tab: 'conv',
    limit: PAGE,
    meta: { repo: '', branch: '', author: '' },
    listReq: 0,
    detailReq: 0,
    listScroll: 0,
    extra: {},
    avatars: {},
    lastLoad: 0,
    lastSelectedSig: '',
    pool: null,
    poolState: '',
    poolLoading: false,
    poolReq: 0,
  };

  function $(sel) {
    return root ? root.querySelector(sel) : null;
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function normalizeBaseUrl(raw) {
    const trimmed = String(raw || '').trim().replace(/\/+$/, '');
    if (!trimmed) return DEFAULT_API_BASE;
    try {
      const u = new URL(trimmed);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        return u.origin + u.pathname.replace(/\/+$/, '');
      }
    } catch (_) { /* fall back */ }
    return DEFAULT_API_BASE;
  }

  function toast(msg, kind, ms) {
    const t = $('#prd-toast');
    if (!t) return;
    t.textContent = msg;
    t.className = kind || '';
    t.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.style.display = 'none'; }, ms || 4000);
  }

  class NetworkError extends Error {
    constructor(message) {
      super(message);
      this.name = 'NetworkError';
    }
  }

  async function api(path) {
    let res;
    try {
      res = await fetch(apiBase + path, { cache: 'no-store' });
    } catch (err) {
      throw new NetworkError(err && err.message ? err.message : 'Connection refused');
    }
    let data = null;
    try {
      data = await res.json();
    } catch (_) { /* non-JSON body */ }
    if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
    return data;
  }

  function relTime(iso) {
    if (!iso) return '';
    const sec = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (sec < 60) return 'just now';
    if (sec < 3600) return Math.floor(sec / 60) + 'm ago';
    if (sec < 86400) return Math.floor(sec / 3600) + 'h ago';
    if (sec < 86400 * 60) return Math.floor(sec / 86400) + 'd ago';
    return new Date(iso).toLocaleDateString();
  }

  function timeEl(iso) {
    const s = el('span', '', relTime(iso));
    if (iso) s.title = new Date(iso).toLocaleString();
    return s;
  }

  function fmtDur(a, b) {
    if (!a || !b) return '';
    const sec = Math.max(0, Math.round((new Date(b) - new Date(a)) / 1000));
    if (sec < 60) return sec + 's';
    const m = Math.floor(sec / 60);
    return m < 60 ? m + 'm ' + (sec % 60) + 's' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  }

  function extLink(text, url, cls) {
    const a = el('a', cls || 'prd-lnk', text);
    if (/^https?:\/\//i.test(url || '')) {
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    return a;
  }

  async function openExternal(url, active) {
    try {
      if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
        await chrome.tabs.create({ url, active: active !== false });
        return;
      }
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (e) {
      toast('Could not open link:\n' + (e.message || e), 'err', 4000);
    }
  }

  function linkTarget(e) {
    const a = e.target && e.target.closest && e.target.closest('a[href]');
    if (!a || !root || !root.contains(a)) return null;
    try {
      const u = new URL(a.href);
      return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : null;
    } catch (_) {
      return null;
    }
  }

  function badge(text, color) { return el('span', 'prd-badge c-' + color, text); }
  function dot(color) { return el('span', 'prd-dot c-' + color); }

  // Solar Linear icons (24x24 grid), drawn with DOM APIs.
  const ICONS = {
    back: [['path', { d: 'M20 12H4M10 18L4 12L10 6' }]],
    external: [['path', { d: 'M13 11L22 2M22 7.34375V2H16.6562' }], ['path', { d: 'M22 12C22 16.714 22 19.0711 20.5355 20.5355C19.0711 22 16.714 22 12 22C7.28595 22 4.92893 22 3.46447 20.5355C2 19.0711 2 16.714 2 12C2 7.28595 2 4.92893 3.46447 3.46447C4.92893 2 7.28595 2 12 2' }]],
    github: [['path', { d: 'M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22' }]],
    copy: [['path', { d: 'M12 22H15C17.8284 22 19.2426 22 20.1213 21.1213C21 20.2426 21 18.8284 21 16V11C21 8.17157 21 6.75736 20.1213 5.87868C19.2426 5 17.8284 5 15 5H12C9.17157 5 7.75736 5 6.87868 5.87868C6 6.75736 6 8.17157 6 11V16C6 18.8284 6 20.2426 6.87868 21.1213C7.75736 22 9.17157 22 12 22Z' }], ['path', { d: 'M6 19C4.34315 19 3 17.6569 3 16V10C3 6.22876 3 4.34315 4.17157 3.17157C5.34315 2 7.22876 2 11 2H15C16.6569 2 18 3.34315 18 5' }]],
    check: [['path', { d: 'M7 12.9L10.1429 16.5L18 7.5' }]],
    x: [['path', { d: 'M19.0068 5L5.00684 19' }], ['path', { d: 'M19 19L5 5' }]],
    up: [['path', { d: 'M19 15L12 9L5 15' }]],
    down: [['path', { d: 'M19 9L12 15L5 9' }]],
    bottom: [['path', { d: 'M19 11L12 17L5 11' }], ['path', { d: 'M19 7L12 13L5 7' }]],
    refresh: [['path', { d: 'M3.67981 13L3.67981 11.3333C3.67981 6.73096 7.4402 3 12.0789 3C15.1178 3 17.7799 4.60136 19.2545 7M2 11.3333L3.67981 13L5.35962 11.3333' }], ['path', { d: 'M20.3139 11V12.6667C20.3139 17.269 16.5391 21 11.8827 21C8.83213 21 6.15995 19.3986 4.67969 17M22.0001 12.6667L20.3139 11L18.6277 12.6667' }]],
    pr: [['path', { d: 'M8 5C8 6.65685 6.65685 8 5 8C3.34315 8 2 6.65685 2 5C2 3.34315 3.34315 2 5 2C6.65685 2 8 3.34315 8 5Z' }], ['path', { d: 'M8 19.7354C8 21.3923 6.65685 22.7354 5 22.7354C3.34315 22.7354 2 21.3923 2 19.7354C2 18.0786 3.34315 16.7354 5 16.7354C6.65685 16.7354 8 18.0786 8 19.7354Z' }], ['path', { d: 'M5 16.7354L5 8' }], ['path', { d: 'M22 19.0039C22 20.6608 20.6569 22.0039 19 22.0039C17.3431 22.0039 16 20.6608 16 19.0039C16 17.3471 17.3431 16.0039 19 16.0039C20.6569 16.0039 22 17.3471 22 19.0039Z' }], ['path', { d: 'M12 5L16.3138 5.00405C17.1858 5.00405 17.7485 5.37787 18.0143 5.61058L18.0143 5.61061C18.1264 5.70871 18.1824 5.75776 18.2043 5.77944C18.2262 5.80112 18.2764 5.85744 18.3769 5.97008C18.6146 6.23656 18.9997 6.80422 18.9997 7.68575L19 16M15 8L12 5L15 2' }]],
    merge: [['path', { d: 'M8 5C8 6.6569 6.6569 8 5 8C3.3431 8 2 6.6569 2 5C2 3.3431 3.3431 2 5 2C6.6569 2 8 3.3431 8 5Z' }], ['path', { d: 'M22 19C22 20.6569 20.6569 22 19 22C17.3431 22 16 20.6569 16 19C16 17.3431 17.3431 16 19 16C20.6569 16 22 17.3431 22 19Z' }], ['path', { d: 'M5 8V22' }], ['path', { d: 'M5 8C5 14.5 9.5 19 16 19' }]],
    checkCircle: [['circle', { cx: 12, cy: 12, r: 10 }], ['path', { d: 'M8.5 12.5L10.5 14.5L15.5 9.5' }]],
    xCircle: [['circle', { cx: 12, cy: 12, r: 10 }], ['path', { d: 'M14.5 9.50002L12 12M12 12L9.5 14.5M12 12L9.49998 9.5M12 12L14.5 14.5' }]],
    clock: [['circle', { cx: 12, cy: 12, r: 10 }], ['path', { d: 'M12 8V12L14.5 14.5' }]],
    minusCircle: [['circle', { cx: 12, cy: 12, r: 10 }], ['path', { d: 'M15 12H9' }]],
    userCheck: [['circle', { cx: 12, cy: 6, r: 4 }], ['path', { d: 'M16.666 16L17.4995 17L19.3327 15.1111' }], ['path', { d: 'M22 16C22 18.2091 20.2091 20 18 20C15.7909 20 14 18.2091 14 16C14 13.7909 15.7909 12 18 12C20.2091 12 22 13.7909 22 16Z' }], ['path', { d: 'M15.02 13.3317C14.0882 13.1178 13.0685 13 12 13C7.58172 13 4 15.0147 4 17.5C4 19.9853 4 22 12 22C17.5794 22 19.2676 21.02 19.7784 19.5839' }]],
    userX: [['circle', { cx: 12, cy: 6, r: 4 }], ['path', { d: 'M15.666 16.6667L16.9995 18.0002M16.9995 18.0002L18.3327 19.3333M16.9995 18.0002L18.333 16.6667M16.9995 18.0002L15.6663 19.3333' }], ['path', { d: 'M21 18C21 20.2091 19.2091 22 17 22C15.8869 22 14.8799 21.5453 14.1548 20.8115C13.4408 20.089 13 19.096 13 18C13 15.8976 14.6221 14.174 16.683 14.0124C16.7876 14.0042 16.8933 14 17 14C19.2091 14 21 15.7909 21 18Z' }], ['path', { d: 'M16.683 14.0124C15.4431 13.3838 13.8093 13.0019 12.019 13.0019C8.14253 13.0019 5 14.7924 5 17.001C5 19.2096 8.14253 21 12.019 21C12.7637 21 13.4813 20.9339 14.1548 20.8115' }]],
    user: [['circle', { cx: 12, cy: 6, r: 4 }], ['path', { d: 'M20 17.5C20 19.9853 20 22 12 22C4 22 4 19.9853 4 17.5C4 15.0147 7.58172 13 12 13C16.4183 13 20 15.0147 20 17.5Z' }]],
    tag: [['path', { d: 'M2.85574 7.39057L2.57231 8.61875C2.08083 10.7485 1.83509 11.8134 2.12264 12.816C2.41018 13.8186 3.18295 14.5914 4.72848 16.1369L6.55812 17.9665C9.24711 20.6555 10.5916 22 12.2623 22C13.933 22 15.2775 20.6555 17.9665 17.9665C20.6555 15.2775 22 13.933 22 12.2623C22 10.5916 20.6555 9.24711 17.9665 6.55812L16.1369 4.72848C14.5914 3.18295 13.8186 2.41018 12.816 2.12264C11.8134 1.83509 10.7485 2.08083 8.61875 2.57231L7.39057 2.85574C5.59881 3.26922 4.70292 3.47597 4.08944 4.08944C3.47597 4.70292 3.26922 5.59881 2.85574 7.39057Z' }], ['circle', { cx: 8.607, cy: 8.879, r: 2 }], ['path', { d: 'M11.5413 18.4998L18.5203 11.5205' }]],
    commit: [['path', { d: 'M15 11.9971C15 13.6539 13.6569 14.9971 12 14.9971C10.3431 14.9971 9 13.6539 9 11.9971C9 10.3402 10.3431 8.99707 12 8.99707C13.6569 8.99707 15 10.3402 15 11.9971Z' }], ['path', { d: 'M2 11.9971L9 11.9971' }], ['path', { d: 'M15 12.002L22 12.002' }]],
    eye: [['path', { d: 'M12 4C7.81811 4 4.97196 6.49956 3.27489 8.70433C2.42496 9.80853 2 10.3606 2 12C2 13.6394 2.42496 14.1915 3.27489 15.2957C4.97196 17.5004 7.81811 20 12 20C16.1819 20 19.028 17.5004 20.7251 15.2957C21.575 14.1915 22 13.6394 22 12C22 10.3606 21.575 9.80853 20.7251 8.70433C19.028 6.49956 16.1819 4 12 4Z' }], ['path', { d: 'M15 12C15 13.6569 13.6569 15 12 15C10.3431 15 9 13.6569 9 12C9 10.3431 10.3431 9 12 9C13.6569 9 15 10.3431 15 12Z' }]],
    edit: [['path', { d: 'M4 22H20' }], ['path', { d: 'M13.8881 3.66293L14.6296 2.92142C15.8581 1.69286 17.85 1.69286 19.0786 2.92142C20.3071 4.14999 20.3071 6.14188 19.0786 7.37044L18.3371 8.11195M13.8881 3.66293C13.8881 3.66293 13.9807 5.23862 15.3711 6.62894C16.7614 8.01926 18.3371 8.11195 18.3371 8.11195M13.8881 3.66293L7.07106 10.4799C6.60933 10.9416 6.37846 11.1725 6.17992 11.4271C5.94571 11.7273 5.74491 12.0522 5.58107 12.396C5.44219 12.6874 5.33894 12.9972 5.13245 13.6167L4.25745 16.2417M4.25745 16.2417L4.04356 16.8833C3.94194 17.1882 4.02128 17.5243 4.2485 17.7515C4.47573 17.9787 4.81182 18.0581 5.11667 17.9564L5.75834 17.7426L8.38334 16.8675C9.00282 16.6611 9.31256 16.5578 9.60398 16.4189C9.94775 16.2551 10.2727 16.0543 10.5729 15.8201C10.8275 15.6215 11.0584 15.3907 11.5201 14.9289L18.3371 8.11195M5.75834 17.7426L4.25745 16.2417' }]],
    trash: [['path', { d: 'M20.5001 6H3.5' }], ['path', { d: 'M18.8332 8.5L18.3732 15.3991C18.1962 18.054 18.1077 19.3815 17.2427 20.1907C16.3777 21 15.0473 21 12.3865 21H11.6132C8.95235 21 7.62195 21 6.75694 20.1907C5.89194 19.3815 5.80344 18.054 5.62644 15.3991L5.1665 8.5' }], ['path', { d: 'M9.5 11L10 16' }], ['path', { d: 'M14.5 11L14 16' }], ['path', { d: 'M6.5 6C6.55588 6 6.58382 6 6.60915 5.99936C7.43259 5.97849 8.15902 5.45491 8.43922 4.68032C8.44784 4.65649 8.45667 4.62999 8.47434 4.57697L8.57143 4.28571L8.57143 4.2857C8.65431 4.03708 8.69575 3.91275 8.75071 3.8072C8.97001 3.38607 9.37574 3.09364 9.84461 3.01877C9.96213 3 10.0932 3 10.3553 3H13.6447C13.9068 3 14.0379 3 14.1554 3.01877C14.6243 3.09364 15.03 3.38607 15.2493 3.8072C15.3043 3.91276 15.3457 4.03708 15.4286 4.28571L15.5257 4.57697L15.5258 4.57733C15.5433 4.63004 15.5522 4.65656 15.5608 4.68032C15.841 5.45491 16.5674 5.97849 17.3909 5.99936C17.4162 6 17.4441 6 17.5 6' }]],
    flag: [['path', { d: 'M5 22V14M5 14V4M5 14L7.47067 13.5059C9.1212 13.1758 10.8321 13.3328 12.3949 13.958C14.0885 14.6354 15.9524 14.7619 17.722 14.3195L17.9364 14.2659C18.5615 14.1096 19 13.548 19 12.9037V5.53669C19 4.75613 18.2665 4.18339 17.5092 4.3727C15.878 4.78051 14.1597 4.66389 12.5986 4.03943L12.3949 3.95797C10.8321 3.33284 9.1212 3.17576 7.47067 3.50587L5 4M5 4V2' }]],
    warn: [['path', { d: 'M11.6363 21H12.3637C17.7864 21 20.4978 21 21.5937 19.428C22.6897 17.856 21.4771 15.7061 19.0519 11.4063L18.6883 10.7615C15.7699 5.58716 14.3107 3 12 3C9.68925 3 8.23007 5.58716 5.31171 10.7615L4.94805 11.4063C2.52291 15.7061 1.31034 17.856 2.40626 19.428C3.50217 21 6.21356 21 11.6363 21Z' }], ['path', { d: 'M12 8V13' }], ['path', { d: 'M12 16H12.0001' }]],
    branch: [['path', { d: 'M9 4.5C9 5.88071 7.88071 7 6.5 7C5.11929 7 4 5.88071 4 4.5C4 3.11929 5.11929 2 6.5 2C7.88071 2 9 3.11929 9 4.5Z' }], ['path', { d: 'M20.1816 7.5C20.1816 8.88071 19.0624 10 17.6816 10C16.3009 10 15.1816 8.88071 15.1816 7.5C15.1816 6.11929 16.3009 5 17.6816 5C19.0624 5 20.1816 6.11929 20.1816 7.5Z' }], ['path', { d: 'M9 19.5C9 20.8807 7.88071 22 6.5 22C5.11929 22 4 20.8807 4 19.5C4 18.1193 5.11929 17 6.5 17C7.88071 17 9 18.1193 9 19.5Z' }], ['path', { d: 'M6.5 17L6.5 7' }], ['path', { d: 'M17.6821 10C17.6821 12.3383 15.4514 13.5914 12.0878 13.5914C8.72419 13.5914 6.5 14.6747 6.5 17' }]],
  };

  function icon(name, size) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size || 14));
    svg.setAttribute('height', String(size || 14));
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'prd-ico');
    ICONS[name].forEach(([tag, attrs]) => {
      const n = document.createElementNS(SVG_NS, tag);
      Object.keys(attrs).forEach((k) => n.setAttribute(k, String(attrs[k])));
      svg.appendChild(n);
    });
    return svg;
  }

  function iconButton(name, label, cls) {
    const b = el('button', cls || '');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.appendChild(icon(name));
    return b;
  }

  function iconLink(name, label, url, cls) {
    const a = extLink('', url, cls || 'prd-lnk prd-ilink');
    a.title = label;
    a.setAttribute('aria-label', label);
    a.appendChild(icon(name, 13));
    return a;
  }

  function mark(name, color, label) {
    const s = el('span', 'prd-mk c-' + color);
    s.title = label;
    s.setAttribute('aria-label', label);
    s.appendChild(icon(name, 14));
    return s;
  }

  function stateIcon(pr) {
    const st = (pr.state || '').toUpperCase();
    if (pr.isDraft) return mark('pr', 'gray', 'draft');
    if (st === 'MERGED') return mark('merge', 'purple', 'merged');
    if (st === 'CLOSED') return mark('pr', 'red', 'closed');
    return mark('pr', 'green', 'open');
  }

  function ciIcon(pr) {
    if (!S.ciAvailable || !pr.ci) return null;
    const m = {
      pass: ['checkCircle', 'green', 'CI passed'],
      fail: ['xCircle', 'red', 'CI failed'],
      pending: ['clock', 'yellow', 'CI pending'],
      none: ['minusCircle', 'gray', 'no CI'],
    }[pr.ci.state];
    return m ? mark(m[0], m[1], m[2]) : null;
  }

  function hasConflict(pr) {
    return (pr.state || '').toUpperCase() === 'OPEN' && (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY');
  }

  function conflictIcon(pr) {
    return hasConflict(pr) ? mark('warn', 'red', 'merge conflicts') : null;
  }

  function reviewIcon(decision) {
    const m = {
      APPROVED: ['userCheck', 'green', 'approved'],
      CHANGES_REQUESTED: ['userX', 'red', 'changes requested'],
      REVIEW_REQUIRED: ['user', 'yellow', 'review required'],
    }[decision];
    return m ? mark(m[0], m[1], m[2]) : null;
  }

  function statePill(pr) {
    const st = (pr.state || '').toUpperCase();
    let name = 'pr', color = 'green', text = 'Open';
    if (pr.isDraft) { color = 'gray'; text = 'Draft'; }
    else if (st === 'MERGED') { name = 'merge'; color = 'purple'; text = 'Merged'; }
    else if (st === 'CLOSED') { color = 'red'; text = 'Closed'; }
    const s = el('span', 'prd-spill bg-' + color);
    s.appendChild(icon(name, 13));
    s.appendChild(document.createTextNode(text));
    return s;
  }

  function labelChip(l) {
    const c = /^[0-9a-fA-F]{6}$/.test(l.color || '') ? l.color : '6e7681';
    const r = parseInt(c.slice(0, 2), 16), g = parseInt(c.slice(2, 4), 16), b = parseInt(c.slice(4, 6), 16);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const e = el('span', 'prd-lbl', l.name);
    e.style.background = '#' + c;
    e.style.color = lum > 0.6 ? '#1f2328' : '#ffffff';
    if (l.description) e.title = l.description;
    return e;
  }

  // ── Markdown renderer (strictly DOM APIs, no innerHTML) ──────────────────
  const STRIP_TAGS_RE = /<\/?(?:details|summary|picture|source|img|strong|b|em|i|p|div|span|a|sub|sup|ul|ol|li|hr|h[1-6]|blockquote|table|thead|tbody|tr|td|th|code|pre|kbd)(?:\s[^>]*)?\/?>/gi;

  function cleanHtml(s) {
    return (s || '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<picture[\s\S]*?<\/picture>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li(\s[^>]*)?>/gi, '\n- ')
      .replace(STRIP_TAGS_RE, '')
      .replace(/\n{3,}/g, '\n\n');
  }
  function cleanBody(s) { return cleanHtml(s).trim(); }

  const INLINE_SRC = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*([^*\n][\s\S]*?)\*\*|~~([^~\n]+?)~~|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>\]]*[^\s<>\].,;:!?)"'])|(?<![\w*])\*([^\s*][^*\n]*?)\*(?![\w*])/.source;

  function inlineMd(parent, text) {
    const re = new RegExp(INLINE_SRC, 'g');
    let last = 0, m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      if (m[1]) parent.appendChild(el('code', '', m[2]));
      else if (m[3] !== undefined) { const s = el('strong'); inlineMd(s, m[3]); parent.appendChild(s); }
      else if (m[4] !== undefined) { const s = el('del'); inlineMd(s, m[4]); parent.appendChild(s); }
      else if (m[5] !== undefined) { const a = extLink('', m[6], ''); inlineMd(a, m[5]); parent.appendChild(a); }
      else if (m[7] !== undefined) parent.appendChild(extLink(m[7], m[7], ''));
      else if (m[8] !== undefined) { const s = el('em'); inlineMd(s, m[8]); parent.appendChild(s); }
      last = re.lastIndex;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }

  const RE_FENCE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)\s*$/;
  const RE_HEAD = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  const RE_HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const RE_LI = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const RE_QUOTE = /^\s{0,3}>/;
  const RE_TSEP = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;

  function splitRow(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    const cells = [];
    let cur = '';
    for (let i = 0; i < s.length; ) {
      const ch = s[i];
      if (ch === '\\' && i + 1 < s.length) { cur += ch + s[i + 1]; i += 2; continue; }
      if (ch === '`') {
        let n = 1;
        while (s[i + n] === '`') n++;
        const ticks = '`'.repeat(n);
        const close = s.indexOf(ticks, i + n);
        if (close !== -1) {
          cur += s.slice(i, close + n);
          i = close + n;
          continue;
        }
        cur += ticks;
        i += n;
        continue;
      }
      if (ch === '|') { cells.push(cur); cur = ''; i++; continue; }
      cur += ch;
      i++;
    }
    cells.push(cur);
    return cells.map((c) => c.trim().replace(/\\\|/g, '|'));
  }

  function startsBlock(line, next) {
    return RE_FENCE.test(line) || RE_HEAD.test(line) || RE_HR.test(line) || RE_QUOTE.test(line) || RE_LI.test(line)
      || (line.includes('|') && next !== undefined && RE_TSEP.test(next) && next.includes('-'));
  }

  function mdList(lines, start, rootEl) {
    let i = start;
    const stack = [];
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        let j = i;
        while (j < lines.length && !lines[j].trim()) j++;
        if (j < lines.length && RE_LI.test(lines[j]) && stack.length) { i = j; continue; }
        break;
      }
      const m = RE_LI.exec(line);
      if (!m) {
        if (stack.length && /^\s{2,}\S/.test(line) && !startsBlock(line, lines[i + 1])) {
          const li = stack[stack.length - 1].li;
          li.appendChild(el('br'));
          inlineMd(li, line.trim());
          i++;
          continue;
        }
        break;
      }
      const indent = m[1].replace(/\t/g, '    ').length;
      const ordered = /\d/.test(m[2]);
      while (stack.length && indent < stack[stack.length - 1].indent) stack.pop();
      let top = stack[stack.length - 1];
      if (!top || indent > top.indent) {
        const list = el(ordered ? 'ol' : 'ul');
        if (top && top.li) top.li.appendChild(list); else rootEl.appendChild(list);
        top = { indent, list, li: null };
        stack.push(top);
      }
      const li = el('li');
      let text = m[3];
      const tm = /^\[([ xX])\]\s+(.*)$/.exec(text);
      if (tm) {
        const cb = document.createElement('input');
        cb.type = 'checkbox'; cb.disabled = true; cb.checked = tm[1] !== ' ';
        li.className = 'task';
        li.appendChild(cb);
        text = tm[2];
      }
      inlineMd(li, text);
      top.list.appendChild(li);
      top.li = li;
      i++;
    }
    return i;
  }

  function mdBlocks(lines, rootEl) {
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      let m = RE_FENCE.exec(line);
      if (m) {
        const ch = m[1][0], body = [];
        i++;
        while (i < lines.length && !(RE_FENCE.test(lines[i]) && lines[i].trim()[0] === ch && !RE_FENCE.exec(lines[i])[2])) {
          body.push(lines[i]);
          i++;
        }
        i++;
        const pre = el('pre');
        if (m[2]) pre.dataset.lang = m[2];
        pre.appendChild(el('code', '', body.join('\n')));
        rootEl.appendChild(pre);
        continue;
      }
      m = RE_HEAD.exec(line);
      if (m) { const h = el('h' + m[1].length); inlineMd(h, m[2]); rootEl.appendChild(h); i++; continue; }
      if (RE_HR.test(line)) { rootEl.appendChild(el('hr')); i++; continue; }
      if (RE_QUOTE.test(line)) {
        const q = [];
        while (i < lines.length && RE_QUOTE.test(lines[i])) { q.push(lines[i].replace(/^\s{0,3}>\s?/, '')); i++; }
        const bq = el('blockquote');
        mdBlocks(q, bq);
        rootEl.appendChild(bq);
        continue;
      }
      if (line.includes('|') && i + 1 < lines.length && RE_TSEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
        const wrap = el('div', 'prd-tablewrap'), table = el('table');
        const head = el('tr');
        splitRow(line).forEach((c) => { const th = el('th'); inlineMd(th, c); head.appendChild(th); });
        table.appendChild(head);
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          const tr = el('tr');
          splitRow(lines[i]).forEach((c) => { const td = el('td'); inlineMd(td, c); tr.appendChild(td); });
          table.appendChild(tr);
          i++;
        }
        wrap.appendChild(table);
        rootEl.appendChild(wrap);
        continue;
      }
      if (RE_LI.test(line)) { i = mdList(lines, i, rootEl); continue; }
      const p = el('p');
      let first = true;
      while (i < lines.length && lines[i].trim() && (first || !startsBlock(lines[i], lines[i + 1]))) {
        if (!first) p.appendChild(el('br'));
        inlineMd(p, lines[i].trim());
        first = false;
        i++;
      }
      rootEl.appendChild(p);
    }
  }

  function mdSource(src) {
    const text = String(src || '').replace(/\r\n?/g, '\n');
    const parts = text.split(/(^```[^\n]*\n[\s\S]*?\n```[ \t]*$)/m);
    return parts.map((p, idx) => (idx % 2 ? p : cleanHtml(p))).join('').trim();
  }

  function renderMarkdown(src) {
    const box = el('div', 'prd-md');
    mdBlocks(mdSource(src).split('\n'), box);
    return box;
  }

  function ensureMdObserver() {
    if (mdObserver || typeof ResizeObserver === 'undefined') return mdObserver;
    mdObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const fn = mdSyncMap.get(entry.target);
        if (fn) fn();
      }
    });
    return mdObserver;
  }

  function renderCollapsibleMarkdown(src) {
    const wrap = el('div', 'prd-mdwrap');
    const md = renderMarkdown(src);
    const btn = el('button', 'prd-mdmore', 'Show full');
    btn.type = 'button';
    btn.hidden = true;
    let expanded = false;

    const sync = () => {
      if (!md.clientWidth) return;
      const isLong = md.scrollHeight > 270;
      if (!isLong) {
        btn.hidden = true;
        wrap.classList.remove('is-collapsed');
        return;
      }
      btn.hidden = false;
      wrap.classList.toggle('is-collapsed', !expanded);
      btn.textContent = expanded ? 'Show less' : 'Show full';
    };

    btn.addEventListener('click', () => {
      expanded = !expanded;
      sync();
      if (!expanded) {
        const card = wrap.closest('.prd-card');
        if (card) card.scrollIntoView({ block: 'nearest' });
      }
    });

    wrap.appendChild(md);
    wrap.appendChild(btn);
    mdSyncMap.set(md, sync);
    const ro = ensureMdObserver();
    if (ro) ro.observe(md);
    requestAnimationFrame(sync);
    return wrap;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_2) { ok = false; }
      ta.remove();
      return ok;
    }
  }

  function copyButton(getText, label) {
    const b = iconButton('copy', label, 'prd-cp prd-ib');
    b.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const ok = await copyText(getText());
      b.textContent = '';
      b.appendChild(icon(ok ? 'check' : 'x'));
      b.style.color = ok ? 'var(--prd-green)' : 'var(--prd-red)';
      b.title = ok ? 'Copied' : 'Copy failed';
      setTimeout(() => {
        b.textContent = '';
        b.appendChild(icon('copy'));
        b.style.color = '';
        b.title = label;
      }, 1500);
    });
    return b;
  }

  function copyMd(src) { return copyButton(() => mdSource(src), 'Copy markdown'); }

  // ── Session / state persistence ──────────────────────────────────────────
  async function saveSessionState() {
    try {
      const stateVal = $('#prd-state') ? $('#prd-state').value : 'open';
      await chrome.storage.local.set({ prDashboardState: stateVal });
      if (chrome.storage.session) {
        await chrome.storage.session.set({
          prDashboardSession: {
            selected: S.selected,
            tab: S.tab,
          },
        });
      }
    } catch (_) { /* ignore */ }
  }

  // ── Offline / error card ─────────────────────────────────────────────────
  function renderOfflineCard(container, errMsg) {
    container.textContent = '';
    const card = el('div', 'prd-offline');
    const title = el('div', 'prd-offline-title');
    title.appendChild(icon('warn', 15));
    title.appendChild(document.createTextNode('Cannot reach PR Dashboard service'));
    card.appendChild(title);

    card.appendChild(el('div', 'prd-offline-desc',
      'Local backend at ' + apiBase + ' is not responding (' + errMsg + '). Make sure pr-dashboard.service is running, or change the Server URL in Options.'));

    const cmd = 'bash pr-dashboard/pr-dashboard-service.sh install';
    const cmdRow = el('div', 'prd-cmd-row');
    cmdRow.appendChild(el('code', '', cmd));
    cmdRow.appendChild(copyButton(() => cmd, 'Copy command'));
    card.appendChild(cmdRow);

    const actions = el('div', 'prd-offline-actions');
    const retry = el('button', 'prd-retry-btn', 'Retry');
    retry.type = 'button';
    retry.addEventListener('click', () => { bootLoad(true); });
    actions.appendChild(retry);
    card.appendChild(actions);

    container.appendChild(card);
  }

  // ── List & search ────────────────────────────────────────────────────────
  function getFilters() {
    const qEl = $('#prd-q');
    return {
      q: qEl ? qEl.value.trim().toLowerCase().replace(/^#/, '') : '',
    };
  }

  function matches(pr, f) {
    if (f.q) {
      const hay = [String(pr.number), pr.title || '', pr.headRefName || '', pr.baseRefName || ''].join('\n').toLowerCase();
      if (!hay.includes(f.q)) return false;
    }
    return true;
  }

  function searching() { return !!getFilters().q; }
  function poolFresh() { return !!S.pool && S.poolState === ($('#prd-state') ? $('#prd-state').value : 'open'); }
  function sourcePRs() { return searching() && poolFresh() ? S.pool : S.prs; }
  function findPR(n) {
    return S.prs.find((p) => p.number === n) || (S.pool || []).find((p) => p.number === n) || S.extra[n];
  }

  function pseudoPr(d) {
    return {
      number: d.number, title: d.title, url: d.url, author: d.author, headRefName: d.headRefName,
      baseRefName: d.baseRefName, additions: d.additions, deletions: d.deletions, changedFiles: d.changedFiles,
      state: d.state, isDraft: d.isDraft, updatedAt: d.updatedAt, labels: d.labels || [],
    };
  }

  async function loadPool() {
    const state = $('#prd-state').value;
    const my = ++S.poolReq;
    S.poolLoading = true;
    renderList();
    try {
      const data = await api('/api/prs?lite=1&state=' + encodeURIComponent(state) + '&limit=' + POOL_LIMIT);
      if (my !== S.poolReq) return;
      S.pool = data.prs;
      S.poolState = state;
    } catch (e) {
      if (my !== S.poolReq) return;
      toast('Could not search all pull requests, showing only the loaded ones.\n' + e.message, 'err', 5000);
    }
    S.poolLoading = false;
    renderList();
  }

  function numberQuery() {
    const m = /^\d{1,7}$/.exec(getFilters().q);
    return m ? parseInt(m[0], 10) : 0;
  }

  const MAX_EXTRA_PRS = 30;
  function setExtraPR(n, pr) {
    const keys = Object.keys(S.extra);
    if (!Object.prototype.hasOwnProperty.call(S.extra, n) && keys.length >= MAX_EXTRA_PRS) {
      delete S.extra[keys[0]];
    }
    S.extra[n] = pr;
  }

  async function lookupNumber() {
    const n = numberQuery();
    if (!n || findPR(n) || numMiss.has(n)) return;
    try {
      setExtraPR(n, pseudoPr(await api('/api/pr?number=' + n)));
    } catch (_) {
      numMiss.add(n);
      return;
    }
    if (numberQuery() === n) renderList();
  }

  function applySearch() {
    if (searching() && !poolFresh() && !S.poolLoading) loadPool();
    else renderList();
    lookupNumber();
  }

  function statNode(pr) {
    const stat = el('span');
    stat.appendChild(el('span', 'prd-add', '+' + pr.additions));
    stat.appendChild(document.createTextNode(' '));
    stat.appendChild(el('span', 'prd-del', '-' + pr.deletions));
    stat.appendChild(document.createTextNode(' · ' + pr.changedFiles + (pr.changedFiles === 1 ? ' file' : ' files')));
    return stat;
  }

  function renderList() {
    const box = $('#prd-list');
    if (!box) return;
    const keepScroll = box.scrollTop;
    box.textContent = '';
    const f = getFilters();
    const src = sourcePRs();
    const shown = src.filter((p) => matches(p, f));
    const stateVal = $('#prd-state').value;
    const hit = numberQuery() && S.extra[numberQuery()];
    if (hit && !shown.some((p) => p.number === hit.number) && (!S.meta.author || hit.author === S.meta.author)
        && (stateVal === 'all' || String(hit.state).toLowerCase() === stateVal)) {
      shown.unshift(hit);
    }

    const head = el('div', 'prd-count');
    const wide = src !== S.prs;
    const label = (S.meta.repo ? S.meta.repo + (S.meta.author ? ' · ' + S.meta.author : '') + '   ' : '')
      + shown.length + ' / ' + src.length + ' PRs'
      + (S.poolLoading ? '   searching all...' : wide && src.length >= POOL_LIMIT ? '   (latest ' + POOL_LIMIT + ')' : '');
    head.appendChild(el('span', '', label));
    if (!S.ciAvailable) head.appendChild(el('span', '', 'CI unavailable'));
    box.appendChild(head);

    if (!shown.length) {
      box.appendChild(el('div', 'prd-empty', 'No pull requests match the filters.'));
    }

    const frag = document.createDocumentFragment();
    shown.forEach((pr) => {
      const item = el('div', 'prd-pr' + (S.selected === pr.number ? ' active' : ''));
      item.dataset.number = String(pr.number);
      item.tabIndex = 0;

      const row1 = el('div', 'prd-row1');
      row1.appendChild(el('span', 'prd-num', '#' + pr.number));
      row1.appendChild(stateIcon(pr));
      const ci = ciIcon(pr);
      if (ci) row1.appendChild(ci);
      const rv = reviewIcon(pr.reviewDecision);
      if (rv) row1.appendChild(rv);
      const cf = conflictIcon(pr);
      if (cf) row1.appendChild(cf);
      const upd = el('span', 'prd-upd', 'Updated ');
      upd.appendChild(timeEl(pr.updatedAt));
      row1.appendChild(upd);
      item.appendChild(row1);

      const titleLine = el('div', 'prd-titleline');
      titleLine.appendChild(el('div', 'prd-title', pr.title));
      if (pr.labels && pr.labels.length) {
        const lw = el('div', 'prd-labels');
        pr.labels.forEach((l) => lw.appendChild(labelChip(l)));
        titleLine.appendChild(lw);
      }
      item.appendChild(titleLine);

      const meta = el('div', 'prd-meta');
      const av = avatarEl(pr.author, 14);
      if (av) meta.appendChild(av);
      meta.appendChild(el('span', '', pr.author));
      meta.appendChild(el('span', 'prd-branch', pr.headRefName + ' → ' + pr.baseRefName));
      if (typeof pr.additions === 'number') meta.appendChild(statNode(pr));
      item.appendChild(meta);
      frag.appendChild(item);
    });
    box.appendChild(frag);

    if (!wide && S.prs.length >= S.limit) {
      const more = el('div', 'prd-more');
      const b = el('button', '', 'Load ' + PAGE + ' more (currently ' + S.prs.length + ')');
      b.type = 'button';
      b.addEventListener('click', () => { S.limit += PAGE; loadPRs(); });
      more.appendChild(b);
      box.appendChild(more);
    }
    box.scrollTop = keepScroll;
  }

  async function loadMeta() {
    try {
      const m = await api('/api/meta');
      S.meta = m || { repo: '', branch: '', author: '' };
      if (S.prs.length) renderList();
    } catch (_) { /* handled by loadPRs */ }
  }

  function renderLoading(container, label = 'Loading') {
    if (!container) return;
    container.textContent = '';
    const loading = el('div', 'prd-loading');
    loading.setAttribute('role', 'status');
    loading.setAttribute('aria-label', label);
    loading.appendChild(el('div', 'prd-loading-cat'));
    container.appendChild(loading);
  }

  async function loadPRs(silent) {
    const my = ++S.listReq;
    const box = $('#prd-list');
    const rfBtn = $('#prd-refresh');
    if (rfBtn && !silent) {
      rfBtn.classList.add('prd-spin');
      syncRefreshBtn();
    }
    if (!silent) renderLoading(box, 'Loading pull requests');
    try {
      const stateVal = $('#prd-state').value;
      const data = await api('/api/prs?state=' + encodeURIComponent(stateVal) + '&limit=' + S.limit);
      if (my !== S.listReq) return false;
      const nextPrs = data.prs || [];
      const sig = (arr) => arr.map((p) => `${p.number}:${p.updatedAt}:${p.state}:${p.isDraft}:${p.reviewDecision}:${p.ci?.state}`).join('|');
      const changed = !silent || S.ciAvailable !== data.ciAvailable || sig(S.prs) !== sig(nextPrs);
      S.prs = nextPrs;
      mergeAvatars(data.avatars);
      if (!silent || !searching()) S.pool = null;
      S.ciAvailable = data.ciAvailable;
      S.lastLoad = Date.now();
      if (changed) applySearch();
      if (!data.ciAvailable && !silent) {
        toast('CI status is unavailable for this request (GitHub API error).\n' + (data.ciError || ''), 'err', 7000);
      }
      return true;
    } catch (e) {
      if (my !== S.listReq || silent) return false;
      if (box) {
        if (e instanceof NetworkError) {
          renderOfflineCard(box, e.message);
        } else {
          box.textContent = '';
          box.appendChild(el('div', 'prd-error', 'Failed to load pull requests:\n' + e.message));
        }
      }
      return false;
    } finally {
      if (rfBtn && !silent && my === S.listReq) {
        rfBtn.classList.remove('prd-spin');
        syncRefreshBtn();
      }
    }
  }

  // ── Detail shell ─────────────────────────────────────────────────────────
  function syncTabsHeight() {
    const t = $('#prd-dhead');
    if (root && t && t.offsetHeight) {
      root.style.setProperty('--prd-tabs-h', t.offsetHeight + 'px');
    }
  }

  function renderHeaderMeta(pr) {
    const meta = $('#prd-hmeta');
    if (!meta) return;
    const d = S.detail || pr;
    meta.textContent = '';
    const pill = $('#prd-hpill');
    if (pill) { pill.textContent = ''; pill.appendChild(statePill(d)); }
    const n = d.commitCount;
    const line = el('span', 'prd-mline');
    line.appendChild(el('b', '', pr.author));
    if (typeof n === 'number') {
      line.appendChild(document.createTextNode(' · ' + n + (n === 1 ? ' commit' : ' commits')));
    }
    line.appendChild(document.createTextNode(' · '));
    const bc = el('span', 'prd-branch prd-bchip', pr.baseRefName); bc.title = pr.baseRefName;
    line.appendChild(bc);
    line.appendChild(document.createTextNode(' ⇠ '));
    const hc = el('span', 'prd-branch prd-bchip', pr.headRefName); hc.title = pr.headRefName;
    line.appendChild(hc);
    line.appendChild(copyButton(() => pr.headRefName, 'Copy branch name'));
    if (hasConflict(d)) {
      const cf = el('span', 'prd-cfchip');
      cf.title = 'This branch has conflicts that must be resolved';
      cf.appendChild(icon('warn', 12));
      cf.appendChild(document.createTextNode('Conflicts'));
      line.appendChild(cf);
    }
    meta.appendChild(line);
  }

  function syncRefreshBtn() {
    const rfBtn = $('#prd-refresh');
    if (!rfBtn) return;
    const main = $('#prd-main');
    const detailOpen = !!(main && main.classList.contains('detail-open'));
    rfBtn.disabled = detailOpen || rfBtn.classList.contains('prd-spin');
  }

  function showList() {
    const main = $('#prd-main');
    const list = $('#prd-list');
    if (main) main.classList.remove('detail-open');
    syncRefreshBtn();
    if (list) list.scrollTop = S.listScroll || 0;
  }

  function deselect() {
    S.selected = null;
    S.detail = null;
    S.detailReq++;
    if (mdObserver) mdObserver.disconnect();
    if (root) {
      root.querySelectorAll('.prd-pr.active').forEach((n) => n.classList.remove('active'));
    }
    const box = $('#prd-detail');
    if (box) {
      box.textContent = '';
      box.appendChild(el('div', 'prd-empty', 'Select a pull request to view details.'));
    }
    showList();
    saveSessionState();
  }

  function renderShell(pr) {
    const box = $('#prd-detail');
    if (!box) return;
    box.textContent = '';
    const head = el('div', 'prd-dhead');
    head.id = 'prd-dhead';
    const top = el('div', 'prd-dtop');
    const row = el('div', 'prd-drow');

    const back = iconButton('back', 'Back to list', 'prd-back prd-ib');
    back.addEventListener('click', deselect);
    row.appendChild(back);

    const pill = el('span', 'prd-hpill');
    pill.id = 'prd-hpill';
    row.appendChild(pill);

    const h = el('h2');
    h.title = pr.title;
    h.textContent = pr.title;
    row.appendChild(h);

    const numBtn = el('button', 'prd-prnum', '#' + pr.number);
    numBtn.type = 'button';
    numBtn.title = 'Copy PR number (' + pr.number + ')';
    numBtn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const ok = await copyText(String(pr.number));
      numBtn.classList.toggle('copied', ok);
      numBtn.textContent = ok ? '#' + pr.number + ' ✓' : 'Failed';
      setTimeout(() => {
        numBtn.classList.remove('copied');
        numBtn.textContent = '#' + pr.number;
      }, 1200);
    });
    row.appendChild(numBtn);

    row.appendChild(iconLink('github', 'Open on GitHub', pr.url, 'prd-btn prd-ib'));

    const bt = iconButton('bottom', 'Scroll to bottom (CI checks)', 'prd-ib');
    bt.addEventListener('click', () => box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' }));
    row.appendChild(bt);

    const rf = iconButton('refresh', 'Refresh this pull request', 'prd-ib');
    rf.addEventListener('click', () => refreshCurrent(rf));
    row.appendChild(rf);

    top.appendChild(row);
    const meta = el('div', 'prd-meta');
    meta.id = 'prd-hmeta';
    top.appendChild(meta);
    head.appendChild(top);
    box.appendChild(head);

    const pane = el('div', 'prd-pane');
    pane.id = 'prd-pane-conv';
    box.appendChild(pane);

    if (headObserver) headObserver.disconnect();
    if (typeof ResizeObserver !== 'undefined') {
      headObserver = new ResizeObserver(syncTabsHeight);
      headObserver.observe(head);
    }

    renderHeaderMeta(pr);
    syncTabsHeight();
  }

  // ── Conversation tab ─────────────────────────────────────────────────────
  const REVIEW_INFO = {
    APPROVED: ['approved these changes', 'green'],
    CHANGES_REQUESTED: ['requested changes', 'red'],
    COMMENTED: ['reviewed', 'blue'],
    DISMISSED: ['had a review dismissed', 'gray'],
  };

  const MAX_AVATARS = 200;
  function mergeAvatars(map) {
    if (!map) return;
    Object.keys(map).forEach((k) => {
      if (!map[k]) return;
      if (!Object.prototype.hasOwnProperty.call(S.avatars, k)) {
        const keys = Object.keys(S.avatars);
        if (keys.length >= MAX_AVATARS) delete S.avatars[keys[0]];
      }
      S.avatars[k] = map[k];
    });
  }

  function avatarEl(login, size) {
    const url = login && S.avatars[login];
    if (!url) return null;
    const img = document.createElement('img');
    img.className = 'prd-av';
    img.src = url;
    img.alt = '';
    img.loading = 'lazy';
    const px = size || 16;
    img.width = px;
    img.height = px;
    img.addEventListener('error', () => img.remove());
    return img;
  }

  function isBot(login) {
    return /copilot|\[bot\]$|^devin-ai|^github-actions$/i.test(login || '');
  }

  function authorName(login) {
    const f = document.createDocumentFragment();
    const av = avatarEl(login, 16);
    if (av) f.appendChild(av);
    f.appendChild(el('b', '', login));
    if (isBot(login)) f.appendChild(el('span', 'prd-aitag', /copilot/i.test(login) ? 'AI' : 'bot'));
    return f;
  }

  function commentBlock(c) {
    const cm = el('div', 'prd-cm');
    const who = el('div', 'prd-who');
    who.appendChild(authorName(c.author));
    const when = el('span', 'prd-meta'); when.appendChild(timeEl(c.createdAt)); who.appendChild(when);
    if (c.url) who.appendChild(iconLink('external', 'View on GitHub', c.url));
    if (cleanBody(c.body)) who.appendChild(copyMd(c.body));
    cm.appendChild(who);
    const body = cleanBody(c.body);
    if (body) cm.appendChild(renderCollapsibleMarkdown(c.body));
    else cm.appendChild(el('div', 'prd-nodesc', '(no text)'));
    return cm;
  }

  function lineEl(l) {
    const d = el('div', 'prd-ln' + (l.k ? ' ' + l.k : ''));
    d.appendChild(el('span', 'g', l.g1));
    d.appendChild(el('span', 'g', l.g2));
    d.appendChild(el('span', 's', l.s));
    d.appendChild(el('span', 't', l.t));
    return d;
  }

  function hunkNode(hunk) {
    const raw = (hunk || '').replace(/\n+$/, '').split('\n');
    let o = 0, n = 0;
    const rows = [];
    raw.forEach((l) => {
      if (l.startsWith('@@')) {
        const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
        if (m) { o = parseInt(m[1], 10); n = parseInt(m[2], 10); }
        return;
      }
      if (l === '' || l.startsWith('\\')) return;
      if (l.startsWith('+')) rows.push({ k: 'a', g1: '', g2: String(n++), s: '+', t: l.slice(1) });
      else if (l.startsWith('-')) rows.push({ k: 'd', g1: String(o++), g2: '', s: '-', t: l.slice(1) });
      else rows.push({ k: '', g1: String(o++), g2: String(n++), s: '', t: l.replace(/^ /, '') });
    });
    if (!rows.length) return null;
    const box = el('div', 'prd-hunk');
    const inner = el('div', 'prd-hw');
    rows.slice(-4).forEach((r) => inner.appendChild(lineEl(r)));
    box.appendChild(inner);
    return box;
  }

  function threadLoc(t) {
    const n = t.line || t.originalLine;
    return t.path + (n ? ':' + n : '');
  }

  function threadNode(t, opts) {
    opts = opts || {};
    const card = el('div', 'prd-card thr' + (t.resolved ? ' resolved' : '') + (opts.inline ? ' inl' : ''));
    if (!opts.noHead) {
      const h = el('div', 'prd-ch');
      h.appendChild(badge(t.resolved ? 'resolved' : 'unresolved', t.resolved ? 'green' : 'yellow'));
      if (t.outdated) h.appendChild(badge('outdated', 'gray'));
      if (!opts.inline) h.appendChild(el('span', 'prd-mono prd-path', threadLoc(t)));
      if (t.resolved && t.resolvedBy) h.appendChild(el('span', 'prd-meta', 'resolved by ' + t.resolvedBy));
      card.appendChild(h);
    }
    if (opts.hunk && t.comments.length) {
      const hk = hunkNode(t.comments[0].diffHunk);
      if (hk) card.appendChild(hk);
    }
    t.comments.forEach((c) => card.appendChild(commentBlock(c)));
    if (t.commentsTotal > t.comments.length) {
      card.appendChild(el('div', 'prd-cm prd-meta', (t.commentsTotal - t.comments.length) + ' more comments not shown'));
    }
    return card;
  }

  function threadSnippet(t) {
    const first = t.comments[0];
    const text = cleanBody(first ? first.body : '').replace(/\s+/g, ' ');
    return text.length > 90 ? text.slice(0, 90) + '...' : text;
  }

  function resolvedThread(t, opts) {
    opts = opts || {};
    const det = el('details', 'prd-resolvedbox' + (opts.inline ? ' inl' : ''));
    const sm = el('summary');
    const first = t.comments[0];
    sm.title = (first ? first.author + ': ' : '') + threadSnippet(t);
    if (!opts.inline) {
      const full = threadLoc(t);
      const cut = full.lastIndexOf('/') + 1;
      const loc = el('span', 'prd-mono prd-path');
      loc.title = full;
      if (cut) loc.appendChild(el('span', 'prd-pdir', full.slice(0, cut)));
      loc.appendChild(el('span', 'prd-pbase', full.slice(cut)));
      sm.appendChild(loc);
    } else if (first) {
      sm.appendChild(el('b', '', first.author));
    }
    sm.appendChild(el('span', 'prd-rpill', 'Resolved'));
    if (t.outdated) sm.appendChild(el('span', 'prd-rpill', 'Outdated'));
    det.appendChild(sm);
    const info = [];
    if (!opts.inline && first) info.push(first.author);
    if (t.resolvedBy) info.push('resolved by ' + t.resolvedBy);
    if (info.length) det.appendChild(el('div', 'prd-meta prd-resby', info.join('  \u00b7  ')));
    det.appendChild(threadNode(t, { hunk: !!opts.hunk, noHead: true }));
    return det;
  }

  function threadEl(t, opts) {
    return t.resolved ? resolvedThread(t, opts) : threadNode(t, opts);
  }

  function timelineThread(t) {
    return threadEl(t, { hunk: true });
  }

  const EV_ICON = {
    LabeledEvent: ['tag', ''], UnlabeledEvent: ['tag', ''],
    AssignedEvent: ['user', ''], UnassignedEvent: ['user', ''],
    ReviewRequestedEvent: ['eye', ''], ReviewRequestRemovedEvent: ['eye', ''],
    HeadRefForcePushedEvent: ['up', ''], HeadRefDeletedEvent: ['trash', ''], HeadRefRestoredEvent: ['refresh', ''],
    MergedEvent: ['merge', 'purple'], ClosedEvent: ['xCircle', 'red'], ReopenedEvent: ['pr', 'green'],
    RenamedTitleEvent: ['edit', ''], ReadyForReviewEvent: ['checkCircle', 'green'], ConvertToDraftEvent: ['pr', 'gray'],
    MilestonedEvent: ['flag', ''], DemilestonedEvent: ['flag', ''], BaseRefChangedEvent: ['edit', ''],
  };

  function evRow(iconName, color, build) {
    const row = el('div', 'prd-ev');
    const ic = el('span', 'prd-evic' + (color ? ' c-' + color : ''));
    ic.appendChild(icon(iconName, 14));
    row.appendChild(ic);
    const tx = el('div', 'prd-evtx');
    build(tx);
    row.appendChild(tx);
    return row;
  }

  function evActor(tx, name) {
    const av = avatarEl(name, 14);
    if (av) { tx.appendChild(av); tx.appendChild(document.createTextNode(' ')); }
    tx.appendChild(el('b', '', name || 'ghost'));
    tx.appendChild(document.createTextNode(' '));
  }
  function evText(tx, t) { tx.appendChild(document.createTextNode(t)); }
  function evTime(tx, iso) { tx.appendChild(document.createTextNode(' ')); const w = el('span', 'prd-meta'); w.appendChild(timeEl(iso)); tx.appendChild(w); }
  function evCode(tx, t) { tx.appendChild(el('span', 'prd-branch prd-bchip', t)); }

  function labelGroupRow(evs) {
    const added = evs.filter((e) => e.type === 'LabeledEvent');
    const removed = evs.filter((e) => e.type === 'UnlabeledEvent');
    return evRow('tag', '', (tx) => {
      evActor(tx, evs[0].actor);
      const chips = (list) => list.forEach((e, i) => { if (i) evText(tx, ' '); tx.appendChild(labelChip({ name: e.label, color: e.color })); });
      if (added.length) { evText(tx, 'added '); chips(added); }
      if (added.length && removed.length) evText(tx, ' and ');
      if (removed.length) { evText(tx, 'removed '); chips(removed); }
      evText(tx, evs.length === 1 ? ' label' : ' labels');
      evTime(tx, evs[0].at);
    });
  }

  function eventRow(e, d) {
    const ic = EV_ICON[e.type] || ['pr', ''];
    return evRow(ic[0], ic[1], (tx) => {
      evActor(tx, e.actor);
      switch (e.type) {
        case 'AssignedEvent':
          if (e.target === e.actor) evText(tx, 'self-assigned this');
          else { evText(tx, 'assigned '); tx.appendChild(el('b', '', e.target)); }
          break;
        case 'UnassignedEvent':
          if (e.target === e.actor) evText(tx, 'removed their assignment');
          else { evText(tx, 'unassigned '); tx.appendChild(el('b', '', e.target)); }
          break;
        case 'ReviewRequestedEvent':
          if (e.target) { evText(tx, 'requested a review from '); tx.appendChild(el('b', '', e.target)); } else evText(tx, 'requested a review');
          break;
        case 'ReviewRequestRemovedEvent':
          if (e.target) { evText(tx, 'removed the review request for '); tx.appendChild(el('b', '', e.target)); } else evText(tx, 'removed a review request');
          break;
        case 'HeadRefForcePushedEvent':
          evText(tx, 'force-pushed the '); evCode(tx, d.headRefName);
          evText(tx, ' branch from '); evCode(tx, e.before || '?'); evText(tx, ' to '); evCode(tx, e.after || '?');
          break;
        case 'HeadRefDeletedEvent': evText(tx, 'deleted the '); evCode(tx, e.ref || d.headRefName); evText(tx, ' branch'); break;
        case 'HeadRefRestoredEvent': evText(tx, 'restored the '); evCode(tx, d.headRefName); evText(tx, ' branch'); break;
        case 'MergedEvent':
          evText(tx, 'merged ' + (e.sha ? 'commit ' : 'this '));
          if (e.sha) evCode(tx, e.sha);
          evText(tx, ' into '); evCode(tx, e.ref || d.baseRefName);
          break;
        case 'ClosedEvent': evText(tx, 'closed this'); break;
        case 'ReopenedEvent': evText(tx, 'reopened this'); break;
        case 'RenamedTitleEvent':
          evText(tx, 'changed the title ');
          tx.appendChild(el('s', 'prd-evold', e.before)); evText(tx, ' '); tx.appendChild(el('b', '', e.after));
          break;
        case 'ReadyForReviewEvent': evText(tx, 'marked this pull request as ready for review'); break;
        case 'ConvertToDraftEvent': evText(tx, 'marked this pull request as a draft'); break;
        case 'MilestonedEvent': evText(tx, 'added this to the '); tx.appendChild(el('b', '', e.target)); evText(tx, ' milestone'); break;
        case 'DemilestonedEvent': evText(tx, 'removed this from the '); tx.appendChild(el('b', '', e.target)); evText(tx, ' milestone'); break;
        case 'BaseRefChangedEvent': evText(tx, 'changed the base branch from '); evCode(tx, e.before); evText(tx, ' to '); evCode(tx, e.after); break;
        default: evText(tx, e.type);
      }
      evTime(tx, e.at);
    });
  }

  function commitGroupNode(commits) {
    const box = el('div', 'prd-evcommits');
    const head = el('div', 'prd-evch');
    head.appendChild(icon('commit', 13));
    head.appendChild(document.createTextNode(' ' + commits.length + (commits.length === 1 ? ' commit' : ' commits')));
    box.appendChild(head);
    commits.forEach((c) => {
      const row = el('div', 'prd-evcm');
      row.appendChild(el('span', 'prd-who', c.actor || ''));
      const msg = extLink(c.headline || '(no message)', c.url, 'prd-lnk prd-msg');
      msg.title = c.headline || '';
      row.appendChild(msg);
      row.appendChild(el('span', 'prd-branch prd-sha', c.sha));
      const w = el('span', 'prd-meta'); w.appendChild(timeEl(c.at)); row.appendChild(w);
      box.appendChild(row);
    });
    return box;
  }

  function coalesce(items, d) {
    const out = [];
    items.forEach((it) => {
      const last = out[out.length - 1];
      const e = it.ev;
      const isLab = e && (e.type === 'LabeledEvent' || e.type === 'UnlabeledEvent');
      if (e && e.type === 'PullRequestCommit') {
        if (last && last.commits) last.commits.push(e);
        else out.push({ t: it.t, commits: [e] });
      } else if (isLab) {
        const le = last && last.labels && last.labels[0];
        if (le && le.actor === e.actor && Math.abs(new Date(e.at) - new Date(le.at)) < 120000) last.labels.push(e);
        else out.push({ t: it.t, labels: [e] });
      } else {
        out.push(it);
      }
    });
    return out.map((it) => {
      if (it.commits) return { t: it.t, node: () => commitGroupNode(it.commits) };
      if (it.labels) return { t: it.t, node: () => labelGroupRow(it.labels) };
      if (it.ev) return { t: it.t, node: () => eventRow(it.ev, d) };
      return it;
    });
  }

  function reviewSnippet(r) {
    const first = cleanBody(r.body).split('\n').map((l) => l.trim().replace(/^#+\s*/, '').replace(/[*_`]/g, '')).find((l) => l) || '';
    return first.length > 80 ? first.slice(0, 80) + '...' : first;
  }

  function collapsedReview(r) {
    const det = el('details', 'prd-resolvedbox prd-revbox');
    const sm = el('summary');
    const info = REVIEW_INFO[r.state] || [String(r.state || '').toLowerCase(), 'gray'];
    sm.appendChild(dot(info[1]));
    sm.appendChild(authorName(r.author));
    sm.appendChild(el('span', 'prd-rtext', info[0]));
    const when = el('span', 'prd-meta'); when.appendChild(timeEl(r.submittedAt)); sm.appendChild(when);
    const snip = reviewSnippet(r);
    if (snip) sm.appendChild(el('span', 'prd-snip', snip));
    const acts = el('span', 'prd-revacts');
    if (r.url) acts.appendChild(iconLink('external', 'View on GitHub', r.url));
    const hasBody = cleanBody(r.body).length > 0;
    if (hasBody) acts.appendChild(copyMd(r.body));
    sm.appendChild(acts);
    det.appendChild(sm);
    if (hasBody) {
      const card = el('div', 'prd-card');
      const cm = el('div', 'prd-cm');
      cm.appendChild(renderMarkdown(r.body));
      card.appendChild(cm);
      det.appendChild(card);
    }
    return det;
  }

  function reviewCard(r) {
    const card = el('div', 'prd-card');
    const info = REVIEW_INFO[r.state] || [String(r.state || '').toLowerCase(), 'gray'];
    const hasBody = cleanBody(r.body).length > 0;
    const ch = el('div', 'prd-ch' + (hasBody ? '' : ' only'));
    ch.appendChild(dot(info[1]));
    ch.appendChild(authorName(r.author));
    ch.appendChild(el('span', '', info[0]));
    const when = el('span', 'prd-meta'); when.appendChild(timeEl(r.submittedAt)); ch.appendChild(when);
    if (r.url) ch.appendChild(iconLink('external', 'View on GitHub', r.url));
    if (hasBody) ch.appendChild(copyMd(r.body));
    card.appendChild(ch);
    if (hasBody) {
      const cm = el('div', 'prd-cm');
      cm.appendChild(renderCollapsibleMarkdown(r.body));
      card.appendChild(cm);
    }
    return card;
  }

  function reviewNode(r, threads) {
    const base = isBot(r.author) ? collapsedReview(r) : reviewCard(r);
    if (!threads || !threads.length) return base;
    const g = el('div', 'prd-revgroup');
    g.appendChild(base);
    const box = el('div', 'prd-revthreads');
    threads.forEach((t) => box.appendChild(timelineThread(t)));
    g.appendChild(box);
    return g;
  }

  function checkRow(ck) {
    const color = { fail: 'red', pending: 'yellow', pass: 'green', skipped: 'gray', unknown: 'gray' }[ck.bucket];
    const row = el('div', 'prd-sidechk');
    const d = dot(color);
    d.title = ck.bucket;
    row.appendChild(d);
    const nm = el('div', 'prd-nm');
    nm.appendChild(el('span', '', ck.name));
    if (ck.workflow) nm.appendChild(el('span', 'prd-wf', '  ' + ck.workflow));
    row.appendChild(nm);
    const dur = ck.bucket === 'pending' ? '' : fmtDur(ck.startedAt, ck.completedAt);
    if (ck.bucket === 'pending') {
      const cat = el('span', 'prd-chkcat');
      cat.setAttribute('aria-label', 'running');
      cat.title = 'running';
      row.appendChild(cat);
    }
    if (dur) row.appendChild(el('span', 'prd-dur', dur));
    if (ck.url) row.appendChild(iconLink('external', 'Details', ck.url));
    return row;
  }

  function renderLabels(d) {
    if (!d.labels || !d.labels.length) return null;
    const row = el('div', 'prd-labelsrow');
    const ic = el('span', 'prd-tagic');
    ic.title = 'Labels';
    ic.setAttribute('aria-label', 'Labels');
    ic.appendChild(icon('tag', 14));
    row.appendChild(ic);
    const w = el('div', 'prd-labels');
    d.labels.forEach((l) => w.appendChild(labelChip(l)));
    row.appendChild(w);
    return row;
  }

  function renderConflict(d) {
    if (!hasConflict(d)) return null;
    const box = el('div', 'prd-conflictbox');
    const ic = el('span', 'prd-cfic'); ic.appendChild(icon('warn', 17));
    box.appendChild(ic);
    const tx = el('div');
    tx.appendChild(el('b', '', 'This branch has conflicts that must be resolved'));
    tx.appendChild(el('div', 'prd-meta', 'Merge ' + d.baseRefName + ' into ' + d.headRefName + ' locally and push to resolve them.'));
    box.appendChild(tx);
    return box;
  }

  function renderChecks(d) {
    const side = el('div', 'prd-side prd-checksbox');
    const checks = d.checks || [];
    const cnt = { fail: 0, pending: 0, pass: 0, skipped: 0, unknown: 0 };
    checks.forEach((c) => { cnt[c.bucket] = (cnt[c.bucket] || 0) + 1; });
    const ci = el('div', 'prd-sec');
    const title = 'Checks (' + checks.length + ')';
    const head = (color, text) => {
      const r = el('div', 'prd-row1 prd-chkhead');
      const ic = el('span', 'prd-chkic c-' + color);
      ic.title = title;
      ic.setAttribute('aria-label', title);
      ic.appendChild(icon('branch', 14));
      r.appendChild(ic);
      r.appendChild(el('b', '', text));
      return r;
    };
    if (!checks.length) {
      const r = head('gray', 'No checks reported');
      r.lastChild.className = 'prd-none';
      ci.appendChild(r);
    } else {
      const det = el('details', 'prd-chkdet');
      det.open = !!(cnt.fail || cnt.pending || checks.length <= 5);
      const sm = el('summary', 'prd-chksum');
      sm.appendChild(head(
        cnt.fail ? 'red' : cnt.pending ? 'yellow' : 'green',
        cnt.fail ? 'Some checks were not successful' : cnt.pending ? 'Checks are running' : 'All checks have passed',
      ));
      if (cnt.pending) {
        const cat = el('span', 'prd-chkcat');
        cat.setAttribute('aria-hidden', 'true');
        sm.appendChild(cat);
      }
      sm.appendChild(el('span', 'prd-meta prd-chkcnt', cnt.pass + '/' + checks.length));
      det.appendChild(sm);

      const rank = { fail: 0, pending: 1, unknown: 2, pass: 3, skipped: 4 };
      const sorted = [...checks].sort((a, b) => (rank[a.bucket] - rank[b.bucket]) || a.name.localeCompare(b.name));
      const wrap = el('div', 'prd-chklist');
      sorted.forEach((c) => wrap.appendChild(checkRow(c)));
      det.appendChild(wrap);
      ci.appendChild(det);
    }
    side.appendChild(ci);
    return side;
  }

  function renderConversation() {
    const pane = $('#prd-pane-conv');
    if (!pane) return;
    if (mdObserver) mdObserver.disconnect();
    pane.textContent = '';
    const d = S.detail;
    if (!d) return;

    const wrap = el('div', 'prd-convwrap');
    const grid = el('div', 'prd-conv');

    const labelsRow = renderLabels(d);
    if (labelsRow) grid.appendChild(labelsRow);

    const desc = el('div', 'prd-desc prd-card');
    const dh = el('div', 'prd-ch');
    dh.appendChild(authorName(d.author));
    dh.appendChild(el('span', '', 'opened this pull request'));
    const dw = el('span', 'prd-meta'); dw.appendChild(timeEl(d.createdAt)); dh.appendChild(dw);
    if (cleanBody(d.body)) dh.appendChild(copyMd(d.body));
    desc.appendChild(dh);
    const db = el('div', 'prd-cm');
    if (cleanBody(d.body)) db.appendChild(renderCollapsibleMarkdown(d.body));
    else db.appendChild(el('div', 'prd-nodesc', 'No description provided.'));
    desc.appendChild(db);
    grid.appendChild(desc);

    const items = [];
    const reviews = (d.reviews || []).filter((r) => r.state !== 'PENDING');
    const rootOf = {};
    const touched = {};
    (d.threads || []).forEach((t) => t.comments.forEach((c, i) => {
      if (!c.reviewId) return;
      touched[c.reviewId] = true;
      if (i === 0) (rootOf[c.reviewId] = rootOf[c.reviewId] || []).push(t);
    }));
    const known = new Set(reviews.map((r) => r.id).filter(Boolean));
    reviews.forEach((r) => {
      const mine = r.id ? rootOf[r.id] : null;
      if (r.id && !cleanBody(r.body) && touched[r.id] && !mine) return;
      items.push({ t: r.submittedAt, node: () => reviewNode(r, mine) });
    });
    (d.comments || []).forEach((c) => items.push({
      t: c.createdAt,
      node: () => {
        const card = el('div', 'prd-card');
        const h = el('div', 'prd-ch');
        h.appendChild(authorName(c.author));
        h.appendChild(el('span', '', 'commented'));
        const w = el('span', 'prd-meta'); w.appendChild(timeEl(c.createdAt)); h.appendChild(w);
        if (c.url) h.appendChild(iconLink('external', 'View on GitHub', c.url));
        if (cleanBody(c.body)) h.appendChild(copyMd(c.body));
        card.appendChild(h);
        const cm = el('div', 'prd-cm');
        if (cleanBody(c.body)) cm.appendChild(renderCollapsibleMarkdown(c.body));
        else cm.appendChild(el('div', 'prd-nodesc', '(no text)'));
        card.appendChild(cm);
        return card;
      },
    }));
    (d.threads || []).forEach((t) => {
      const rid = t.comments.length ? t.comments[0].reviewId : '';
      if (rid && known.has(rid)) return;
      items.push({ t: t.comments.length ? t.comments[0].createdAt : null, node: () => timelineThread(t) });
    });

    const merged = items.concat((d.events || []).map((e) => ({ t: e.at, ev: e })));
    merged.sort((a, b) => new Date(a.t || 0) - new Date(b.t || 0));
    const rows = coalesce(merged, d);

    const tl = el('div', 'prd-tlcol');
    if (d.eventsError) tl.appendChild(el('div', 'prd-error', 'Could not load timeline events: ' + d.eventsError));
    if (d.threadsError) tl.appendChild(el('div', 'prd-error', 'Could not load review threads: ' + d.threadsError));
    if (d.threadsTotal > (d.threads || []).length) {
      tl.appendChild(el('div', 'prd-meta', 'Showing the first ' + d.threads.length + ' of ' + d.threadsTotal + ' review threads.'));
    }
    if (!rows.length && !d.threadsError) tl.appendChild(el('div', 'prd-meta', 'No reviews or comments yet.'));
    rows.forEach((it) => tl.appendChild(it.node()));
    tl.appendChild(renderChecks(d));
    const cfBox = renderConflict(d);
    if (cfBox) tl.appendChild(cfBox);
    grid.appendChild(tl);
    wrap.appendChild(grid);
    pane.appendChild(wrap);
  }

  async function refreshCurrent(btn) {
    const n = S.selected;
    if (!n) return;
    btn.disabled = true;
    btn.classList.add('prd-spin');
    try {
      loadPRs(true);
      const ok = await loadDetail(n, true);
      if (ok === false) toast('Refresh failed. Check the connection to PR Dashboard service and try again.', 'err', 5000);
    } finally {
      btn.disabled = false;
      btn.classList.remove('prd-spin');
    }
  }

  async function loadDetail(number, silent) {
    const my = ++S.detailReq;
    const pane = $('#prd-pane-conv');
    if (!silent) {
      S.detail = null;
      renderLoading(pane, 'Loading pull request details');
    }
    try {
      const d = await api('/api/pr?number=' + number);
      if (my !== S.detailReq || number !== S.selected) return;
      S.detail = d;
      mergeAvatars(d.avatars);
      const pr = findPR(number);
      if (pr) renderHeaderMeta(pr);
      renderConversation();
      return true;
    } catch (e) {
      if (my !== S.detailReq || number !== S.selected) return;
      if (silent) return false;
      if (pane) {
        if (e instanceof NetworkError) {
          renderOfflineCard(pane, e.message);
        } else {
          pane.textContent = '';
          pane.appendChild(el('div', 'prd-error', 'Failed to load PR details:\n' + e.message));
        }
      }
      return false;
    }
  }

  function prSignature(pr) {
    if (!pr) return '';
    return JSON.stringify([
      pr.updatedAt || '',
      pr.state || '',
      pr.isDraft || false,
      pr.reviewDecision || '',
      pr.mergeable || '',
      pr.mergeStateStatus || '',
      pr.ci || null,
    ]);
  }

  function selectPR(number) {
    const pr = findPR(number);
    if (!pr) return;
    const list = $('#prd-list');
    const main = $('#prd-main');
    const detail = $('#prd-detail');
    S.listScroll = list ? list.scrollTop : 0;
    if (main) main.classList.add('detail-open');
    syncRefreshBtn();
    if (detail) detail.scrollTop = 0;
    S.selected = number;
    S.detail = null;
    S.lastSelectedSig = prSignature(pr);
    S.tab = 'conv';
    if (root) {
      root.querySelectorAll('.prd-pr').forEach((n) => n.classList.toggle('active', n.dataset.number === String(number)));
    }
    saveSessionState();
    renderShell(pr);
    loadDetail(number);
  }

  function revealList() {
    const main = $('#prd-main');
    if (main && main.classList.contains('detail-open')) showList();
  }

  async function pollOnce() {
    if (pollRunning || booting || !initialized || !root || root.classList.contains('hidden')) return;
    if (document.hidden) return;
    pollRunning = true;
    try {
      const ok = await loadPRs(true);
      if (!ok || !S.selected) return;
      const pr = findPR(S.selected);
      const nextSig = prSignature(pr);
      // Only refetch PR detail when list metadata shows an update (e.g. new push, comment, review, or CI change).
      if (nextSig && nextSig !== S.lastSelectedSig) {
        S.lastSelectedSig = nextSig;
        await loadDetail(S.selected, true);
      }
    } finally {
      pollRunning = false;
    }
  }

  function refreshIfStale() {
    if (!initialized || !root || root.classList.contains('hidden')) return;
    if (document.hidden || Date.now() - S.lastLoad < POLL_INTERVAL_MS) return;
    pollOnce();
  }

  async function loadConfig() {
    try {
      const data = await chrome.storage.local.get(['prDashboardUrl', 'prDashboardState']);
      apiBase = normalizeBaseUrl(data.prDashboardUrl);
      const st = data.prDashboardState;
      const sel = $('#prd-state');
      if (sel && VALID_STATES.includes(st)) {
        sel.value = st;
      }
    } catch (_) {
      apiBase = DEFAULT_API_BASE;
    }
  }

  async function restoreSession() {
    try {
      if (!chrome.storage.session) return;
      const data = await chrome.storage.session.get('prDashboardSession');
      const sess = data.prDashboardSession;
      if (!sess || !sess.selected) return;
      const n = parseInt(sess.selected, 10);
      if (!n) return;
      if (!findPR(n)) {
        try {
          setExtraPR(n, pseudoPr(await api('/api/pr?number=' + n)));
        } catch (_) { return; }
      }
      selectPR(n);
    } catch (_) { /* ignore */ }
  }

  async function bootLoad(force) {
    if (booting) return;
    booting = true;
    try {
      await loadConfig();
      const [, listOk] = await Promise.all([loadMeta(), loadPRs(false)]);
      if (listOk && !force) {
        await restoreSession();
      }
    } finally {
      booting = false;
    }
  }

  function buildDom() {
    root = document.getElementById('pr-dashboard-container');
    if (!root) return false;
    root.textContent = '';

    const bar = el('div', 'prd-bar');
    const q = el('input');
    q.type = 'search';
    q.id = 'prd-q';
    q.placeholder = 'Search by number, title or branch';
    q.autocomplete = 'off';
    bar.appendChild(q);

    const sel = el('select');
    sel.id = 'prd-state';
    sel.title = 'State';
    VALID_STATES.forEach((v) => {
      const opt = el('option', '', v.charAt(0).toUpperCase() + v.slice(1));
      opt.value = v;
      sel.appendChild(opt);
    });
    bar.appendChild(sel);

    const rf = iconButton('refresh', 'Refresh pull requests', 'prd-ib');
    rf.id = 'prd-refresh';
    bar.appendChild(rf);
    root.appendChild(bar);

    const main = el('div');
    main.id = 'prd-main';
    const list = el('section');
    list.id = 'prd-list';
    const detail = el('section');
    detail.id = 'prd-detail';
    detail.appendChild(el('div', 'prd-empty', 'Select a pull request to view details.'));
    main.appendChild(list);
    main.appendChild(detail);
    root.appendChild(main);

    const toastEl = el('div');
    toastEl.id = 'prd-toast';
    root.appendChild(toastEl);

    // Event listeners
    list.addEventListener('click', (ev) => {
      const item = ev.target.closest('.prd-pr');
      if (item) selectPR(parseInt(item.dataset.number, 10));
    });
    list.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        const item = ev.target.closest('.prd-pr');
        if (item) selectPR(parseInt(item.dataset.number, 10));
      }
    });

    q.addEventListener('input', () => {
      revealList();
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(applySearch, 150);
    });

    sel.addEventListener('change', () => {
      revealList();
      S.limit = PAGE;
      S.pool = null;
      saveSessionState();
      loadPRs();
    });

    rf.addEventListener('click', () => {
      loadMeta();
      loadPRs(false);
    });

    root.addEventListener('click', (e) => {
      if (e.button !== 0) return;
      const url = linkTarget(e);
      if (!url) return;
      e.preventDefault();
      openExternal(url, true);
    });

    root.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      const url = linkTarget(e);
      if (!url) return;
      e.preventDefault();
      openExternal(url, false);
    });

    window.addEventListener('resize', syncTabsHeight);
    document.addEventListener('visibilitychange', refreshIfStale);
    window.addEventListener('focus', refreshIfStale);

    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.prDashboardUrl) {
          apiBase = normalizeBaseUrl(changes.prDashboardUrl.newValue);
          if (initialized) bootLoad(true);
        }
      });
    }

    return true;
  }

  function startPolling() {
    if (!pollTimer) {
      pollTimer = setInterval(pollOnce, POLL_INTERVAL_MS);
    }
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  // Called by sidepanel.js whenever the user switches to the PR tab.
  window.onPrDashboardActivated = async function () {
    clearTimeout(poolCleanupTimer);
    poolCleanupTimer = null;
    if (!root && !buildDom()) return;
    startPolling();
    if (!initialized) {
      initialized = true;
      await bootLoad(false);
      return;
    }
    syncTabsHeight();
    refreshIfStale();
  };

  window.onPrDashboardDeactivated = function () {
    stopPolling();
    clearTimeout(poolCleanupTimer);
    poolCleanupTimer = setTimeout(() => {
      S.pool = null;
      S.poolState = '';
    }, 5 * 60 * 1000);
  };
})();

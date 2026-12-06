/* YourTube Manager — front-end */
"use strict";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const icon = (name) => `<svg><use href="#i-${name}"/></svg>`;

const state = {
  status: null,
  channels: [],
  channelFilter: "all",
  channelQuery: "",
  jobs: [],
  jobCounts: null,
  settings: null,
  route: "dashboard",
  jobsFilter: "all",
  settingsTab: "storage",
  discover: { tab: "channels", query: "", loading: false, error: "", channels: [], videos: [] },
  media: { plex: null, jellyfin: null },
  youtube: { status: null, subscriptions: null, loading: false, filter: "" },
  mediaPage: {
    tab: "overview",
    overview: null,
    overviewLoading: false,
    naming: {
      server: "plex",
      filter: "needs",
      query: "",
      offset: 0,
      limit: 50,
      data: null,
      loading: false,
      error: "",
      selected: new Set(),
      edits: {},
    },
  },
  channelBrowser: {
    url: "",
    name: "",
    sort: "newest",
    items: [],
    offset: 0,
    limit: 60,
    hasMore: false,
    limited: false,
    totalLoaded: 0,
    loading: false,
    error: "",
  },
  archivePage: {
    items: [],
    stats: null,
    channels: [],
    matchingIds: [],
    matched: 0,
    query: "",
    channel: "",
    sort: "date_desc",
    offset: 0,
    limit: 50,
    loading: false,
    error: "",
    selected: new Set(),
    indexStatus: null,
    cache: new Map(),
  },
  libraryPage: {
    tab: "videos",
    items: [],
    channels: [],
    stats: null,
    matched: 0,
    query: "",
    channel: "",
    sort: "recent",
    channelSort: "recent",
    offset: 0,
    limit: 48,
    loading: false,
    error: "",
    identifyStatus: null,
    selected: new Set(),
    lastSelectedKey: "",
    requestId: 0,
    view: (localStorage.getItem("ytm-library-view") || "grid") === "list" ? "list" : "grid",
    cache: new Map(),
  },
  pollBusy: false,
  previewTimer: null,
  onboarding: {
    blocking: false,
    mode: "",
    data: null,
    step: 0,
    initialized: false,
    force: false,
    answers: {
      plex: null,
      jellyfin: null,
      archive: null,
      channels: null,
      sponsorblock: null,
      cookies: null,
    },
    library: { plex: null, jellyfin: null },
    media: { plex: null, jellyfin: null },
    archiveImported: false,
    channelsImported: false,
    cookiesSaved: false,
    cookiesVerified: false,
    cookieError: "",
    cookieDraft: "",
    subscriptions: null,
    subscriptionsLoading: false,
    subsSelected: new Set(),
    subsAuto: new Set(),
    subsImported: false,
  },
  renderKeys: { downloads: "", dashActive: "", dashRecent: "", channels: "" },
};

function esc(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeUrl(value) {
  return /^https?:\/\//i.test(String(value || "")) ? String(value) : "";
}

function truncate(value, length) {
  const text = String(value == null ? "" : value);
  return text.length > length ? text.slice(0, length - 1) + "…" : text;
}

function fmtBytes(bytes, digits = 1) {
  const n = Number(bytes);
  if (!n || n < 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : digits)} ${units[unit]}`;
}

function fmtSpeed(bytes) {
  const n = Number(bytes);
  if (!n || n < 0) return "";
  return fmtBytes(n) + "/s";
}

function fmtEta(seconds) {
  const n = Number(seconds);
  if (!n || n < 0) return "";
  const hours = Math.floor(n / 3600);
  const minutes = Math.floor((n % 3600) / 60);
  const secs = Math.floor(n % 60);
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

function relTime(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const diff = (date.getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  let text;
  if (abs < 45) text = "just now";
  else if (abs < 3600) text = `${Math.round(abs / 60)}m`;
  else if (abs < 86400) text = `${Math.round(abs / 3600)}h`;
  else if (abs < 2592000) text = `${Math.round(abs / 86400)}d`;
  else text = `${Math.round(abs / 2592000)}mo`;
  if (text === "just now") return text;
  return diff < 0 ? `${text} ago` : `in ${text}`;
}

function fmtDateTime(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function humanInterval(minutes) {
  const n = Number(minutes) || 0;
  if (n < 60) return `${n} min`;
  if (n < 1440) {
    const hours = n / 60;
    return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} hr`;
  }
  const days = n / 1440;
  return `${Number.isInteger(days) ? days : days.toFixed(1)} day${days === 1 ? "" : "s"}`;
}

function fmtNumber(n) {
  const value = Number(n);
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString();
}

function initials(name) {
  const text = String(name || "?").trim();
  return esc(text.slice(0, 1).toUpperCase() || "?");
}

function avatarHtml(item, size = "") {
  const style = size ? ` style="width:${size}px;height:${size}px"` : "";
  const url = safeUrl(item.thumbnail);
  if (url) return `<img class="avatar"${style} src="${esc(url)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
  return `<div class="avatar"${style}>${initials(item.name)}</div>`;
}

function thumbHtml(url, alt = "", cls = "video-thumb") {
  const src = safeUrl(url);
  const inner = src
    ? `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
    : `<div style="display:grid;place-items:center;height:100%;color:#3e485e">${icon("play")}</div>`;
  return `<div class="${cls}">${inner}</div>`;
}

function enhanceInfoBoxes(root = document) {
  root.querySelectorAll(".info-box").forEach((box) => {
    const container = box.closest(".panel, .modal");
    const title = container?.querySelector(".panel-title, h2, h3");
    if (!title) return;
    const tip = document.createElement("span");
    tip.className = "info-tip";
    tip.tabIndex = 0;
    tip.setAttribute("aria-label", "More information");
    tip.innerHTML = `?<span class="info-tip-pop">${box.innerHTML}</span>`;
    title.appendChild(tip);
    box.remove();
  });
}

function badge(text, cls = "") {
  return `<span class="badge ${cls}">${esc(text)}</span>`;
}

const STATUS_META = {
  queued: { label: "Queued", cls: "badge-muted" },
  running: { label: "Downloading", cls: "badge-accent" },
  completed: { label: "Completed", cls: "badge-success" },
  failed: { label: "Failed", cls: "badge-danger" },
  cancelled: { label: "Cancelled", cls: "badge-muted" },
};

const JOB_TYPE_LABELS = {
  manual: "manual",
  "manual-force": "re-download",
  channel: "channel",
  retry: "retry",
  metadata: "metadata update",
};

function statusBadge(status) {
  const meta = STATUS_META[status] || { label: status, cls: "badge-muted" };
  return `<span class="badge ${meta.cls}">${esc(meta.label)}</span>`;
}

function emptyState(iconName, title, text, action = "") {
  return `<div class="empty">${icon(iconName)}<h3>${esc(title)}</h3><p>${text}</p>${action}</div>`;
}

async function api(path, options = {}) {
  const { timeout, ...fetchOptions } = options;
  const opts = { ...fetchOptions };
  if (opts.body && !(opts.body instanceof FormData)) {
    opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    if (typeof opts.body !== "string") opts.body = JSON.stringify(opts.body);
  }
  let timer = null;
  if (timeout) {
    const controller = new AbortController();
    opts.signal = controller.signal;
    timer = window.setTimeout(() => controller.abort(), timeout);
  }
  let response;
  try {
    response = await fetch(path, opts);
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("Request timed out while waiting for YouTube. Try again or use fresh cookies.");
    }
    throw error;
  } finally {
    if (timer) window.clearTimeout(timer);
  }
  let payload = null;
  const text = await response.text();
  if (text) {
    try { payload = JSON.parse(text); } catch { payload = { detail: text }; }
  }
  if (!response.ok) {
    const detail = payload && (payload.detail || payload.message);
    throw new Error(typeof detail === "string" ? detail : `Request failed (HTTP ${response.status})`);
  }
  return payload;
}

function toast(message, type = "info", timeout = 5200) {
  const container = $("#toast-container");
  const names = { success: "check", error: "alert", warn: "alert", info: "check" };
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.style.setProperty("--toast-ms", `${timeout}ms`);
  el.innerHTML = `${icon(names[type] || "check")}<div class="grow">${esc(message)}</div><button class="close-toast" aria-label="Dismiss">${icon("x")}</button>`;
  const remove = () => {
    if (!el.isConnected) return;
    el.classList.add("leaving");
    window.setTimeout(() => el.remove(), 200);
  };
  el.querySelector(".close-toast").addEventListener("click", remove);
  container.appendChild(el);
  window.setTimeout(remove, timeout);
}

async function withBusy(el, fn) {
  if (!el) return fn();
  el.classList.add("loading");
  el.disabled = true;
  try { return await fn(); }
  finally {
    el.classList.remove("loading");
    el.disabled = false;
  }
}

function copyText(text) {
  const value = String(text || "");
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(value).then(() => toast("Copied to clipboard", "success"));
  }
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  try {
    document.execCommand("copy");
    toast("Copied to clipboard", "success");
  } catch {
    toast("Could not copy", "error");
  }
  textarea.remove();
}

// ---------------------------------------------------------------------------
// Data loading
// ---------------------------------------------------------------------------

async function loadStatus() { state.status = await api("/api/status"); }
async function loadChannels() { state.channels = (await api("/api/channels")).channels; }
async function loadJobs() {
  const data = await api("/api/jobs?status=all&limit=300");
  state.jobs = data.jobs || [];
  state.jobCounts = data.counts || null;
}
async function loadSettings() { state.settings = await api("/api/settings"); }

function updateSidebar() {
  const status = state.status;
  const dot = $("#side-status-dot");
  const version = $("#side-version");
  const badgeEl = $("#side-update-badge");
  const hint = $("#side-hint");
  const topDot = $("#top-dot");
  const topVersion = $("#top-version");
  const queueChip = $("#topbar-queue-text");
  const queueDot = $("#topbar-queue-dot");
  if (!status) {
    if (dot) dot.className = "dot bad";
    if (version) version.textContent = "yt-dlp —";
    if (badgeEl) badgeEl.classList.add("hidden");
    if (hint) hint.textContent = "Backend unreachable";
    if (topDot) topDot.className = "dot bad";
    if (topVersion) topVersion.textContent = "offline";
    if (queueChip) queueChip.textContent = "offline";
    return;
  }
  if (version) version.textContent = `yt-dlp ${status.ytdlp_version}`;
  if (topVersion) topVersion.textContent = status.ytdlp_version;
  if (status.update_available) {
    if (dot) dot.className = "dot warn";
    if (topDot) topDot.className = "dot warn";
    if (badgeEl) badgeEl.classList.remove("hidden");
  } else {
    if (dot) dot.className = "dot ok";
    if (topDot) topDot.className = "dot ok";
    if (badgeEl) badgeEl.classList.add("hidden");
  }
  const q = status.queue || {};
  const active = (q.running || 0) + (q.queued || 0);
  const free = status.disk ? fmtBytes(status.disk.free) : "—";
  if (hint) hint.textContent = `${q.running || 0} active · ${q.queued || 0} queued · ${free} free`;
  if (queueChip) queueChip.textContent = `${active} active`;
  if (queueDot) queueDot.className = `dot ${active ? "ok" : ""}`;
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

const pages = {
  dashboard: {
    title: "Dashboard",
    subtitle: "Your YouTube automation at a glance",
    actions: "",
    render: renderDashboard,
  },
  discover: {
    title: "Discover",
    subtitle: "Search YouTube channels and videos, then add or download in one click",
    actions: `<button class="btn" data-action="open-add-channel">${icon("plus")}Add channel</button>`,
    render: renderDiscover,
  },
  channels: {
    title: "Subscriptions",
    subtitle: "Manage your channel subscriptions and how new uploads are fetched",
    actions: `<button class="btn btn-primary" data-action="open-add-channel">${icon("plus")}Add channel</button>`,
    render: renderChannels,
  },
  downloads: {
    title: "Downloads",
    subtitle: "Live queue, history and logs",
    actions: `<button class="btn btn-ghost" data-action="retry-failed">${icon("refresh")}Retry Failed</button><button class="btn btn-icon" data-action="downloads-more" title="More actions">${icon("dots")}</button>`,
    render: renderDownloads,
  },
  archive: {
    title: "Archive",
    subtitle: "Search, sort, redownload or remove archived videos",
    actions: `<button class="btn btn-danger" data-action="archive-index-start">${icon("alert")}Reindex archive</button>`,
    render: renderArchive,
  },
  library: {
    title: "Library",
    subtitle: "Browse, play, rename or delete your downloaded videos",
    actions: `<button class="btn btn-ghost" data-action="library-refresh">${icon("refresh")}Refresh</button><button class="btn btn-icon" data-action="library-more" title="More actions">${icon("dots")}</button>`,
    render: renderLibrary,
  },
  media: {
    title: "Media Servers",
    subtitle: "Plex & Jellyfin integration",
    actions: `<button class="btn btn-ghost" data-action="media-refresh">${icon("refresh")}Refresh</button>`,
    render: renderMediaServers,
  },
  "channel-browser": {
    title: "Channel Videos",
    subtitle: "Browse a channel and download individual videos",
    actions: `<a class="btn" href="#/discover" data-tour="channel-back">${icon("chevron")}Back to Discover</a>`,
    render: renderChannelBrowser,
  },
  settings: {
    title: "Settings",
    subtitle: "Configure YourTube Manager",
    actions: "",
    render: renderSettings,
  },
};

function routeName() {
  const hash = window.location.hash || "";
  const name = hash.replace(/^#\/?/, "").split("?")[0];
  return pages[name] ? name : "dashboard";
}

function setActiveNav() {
  const activeRoute = state.route === "channel-browser" ? "discover" : state.route;
  $$(".nav a").forEach((link) => {
    link.classList.toggle("active", link.dataset.route === activeRoute);
  });
  $$(".bottom-nav-item").forEach((item) => {
    const active = item.dataset.route === activeRoute;
    item.classList.toggle("active", active);
    item.setAttribute("aria-selected", active ? "true" : "false");
  });
}

function pageHeaderHtml(page) {
  const title = state.route === "channel-browser"
    ? state.channelBrowser.name || page.title
    : page.title;
  const subtitle = state.route === "channel-browser"
    ? "Browse videos and download with one click"
    : page.subtitle;
  return `
    <div class="page-head">
      <div>
        <h1 id="page-title">${esc(title)}</h1>
        <p id="page-subtitle" class="page-subtitle">${esc(subtitle || "")}</p>
      </div>
      <div class="page-actions" id="topbar-actions">${page.actions || ""}</div>
    </div>`;
}

function renderPage() {
  const page = pages[state.route];
  document.title = `YourTube Manager – ${
    state.route === "channel-browser"
      ? state.channelBrowser.name || page.title
      : page.title
  }`;
  setActiveNav();
  const view = $("#view");
  view.innerHTML = pageHeaderHtml(page) + page.render();
  enhanceInfoBoxes(view);
  updateTopbarSearch();
  if (state.route === "settings" && state.settingsTab === "naming") {
    window.setTimeout(updateTemplatePreview, 60);
  }
  if (state.route === "settings" && state.settingsTab === "cookies") {
    window.setTimeout(() => { refreshYoutubeAccount(true); initCookieDropzone(); }, 60);
  }
  if (state.route === "channels") {
    window.setTimeout(() => restoreChannelDrawer(), 0);
  }
}

function updateTopbarSearch() {
  const input = document.getElementById("global-search-input");
  if (input && state.discover.query) input.value = state.discover.query;
}

function initTopbarSearch() {
  const form = document.querySelector('[data-form="global-search"]');
  if (!form) return;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const query = String(form.query.value || "").trim();
    if (!query) return;
    state.discover.query = query;
    if (state.route === "discover") {
      runDiscoverSearch();
    } else {
      window.location.hash = "#/discover";
    }
  });
}

function closeMobileMenu() {
  const sidebar = document.getElementById("sidebar");
  const scrim = document.getElementById("sidebar-scrim");
  if (sidebar) sidebar.classList.remove("mobile-open");
  if (scrim) scrim.classList.remove("open");
}

function toggleMobileMenu() {
  const sidebar = document.getElementById("sidebar");
  const scrim = document.getElementById("sidebar-scrim");
  if (!sidebar) return;
  const open = sidebar.classList.toggle("mobile-open");
  if (scrim) scrim.classList.toggle("open", open);
}

function initMobileMenu() {
  const scrim = document.getElementById("sidebar-scrim");
  if (scrim) scrim.addEventListener("click", closeMobileMenu);
  window.addEventListener("resize", () => {
    if (window.innerWidth > 600) closeMobileMenu();
  });
}

function scrollToPageTop() {
  window.scrollTo({ top: 0, left: 0, behavior: "auto" });
}

async function navigate() {
  if (state.onboarding.blocking) return;
  closeMobileMenu();
  const target = routeName();
  state.route = target;
  const rawHash = window.location.hash || "";

  if (target === "channel-browser") {
    const queryIndex = rawHash.indexOf("?");
    const params = new URLSearchParams(queryIndex >= 0 ? rawHash.slice(queryIndex + 1) : "");
    const url = params.get("url") || state.channelBrowser.url;
    const name = params.get("name") || state.channelBrowser.name;
    if (!url) {
      window.location.hash = "#/discover";
      return;
    }
    if (state.channelBrowser.url !== url) {
      state.channelBrowser = {
        url,
        name: name || "Channel",
        sort: "newest",
        items: [],
        offset: 0,
        limit: 60,
        hasMore: false,
        limited: false,
        totalLoaded: 0,
        loading: false,
        error: "",
      };
    } else if (name) {
      state.channelBrowser.name = name;
    }
    try {
      await loadStatus();
    } catch {
      /* sidebar handles transient errors */
    }
    updateSidebar();
    renderPage();
    scrollToPageTop();
    if (!state.channelBrowser.items.length && !state.channelBrowser.loading) {
      loadChannelVideos(true);
    }
    return;
  }

  if (rawHash !== `#/${target}`) {
    window.history.replaceState(null, "", `#/${target}`);
  }
  try {
    if (target === "dashboard" || target === "downloads") {
      await Promise.all([loadStatus(), loadJobs()]);
    } else if (target === "channels") {
      await Promise.all([loadStatus(), loadChannels()]);
    } else if (target === "media") {
      await Promise.all([loadStatus(), loadMediaOverview()]);
    } else if (target === "archive") {
      await Promise.all([loadStatus(), loadArchive()]);
    } else if (target === "library") {
      state.libraryPage.selected = new Set();
      await Promise.all([loadStatus(), loadLibrary(), loadLibraryIdentifyStatus()]);
    } else if (target === "settings") {
      await Promise.all([loadStatus(), loadSettings()]);
    } else {
      await loadStatus();
    }
  } catch (error) {
    toast(error.message, "error");
  }
  updateSidebar();
  renderPage();
  scrollToPageTop();
  if (target === "discover" && state.discover.query && !state.discover.loading) {
    runDiscoverSearch();
  }
}

window.addEventListener("hashchange", navigate);

document.addEventListener("click", (event) => {
  const link = event.target.closest('.nav a[data-route], .bottom-nav-item[data-route]');
  if (!link) return;
  if (window.location.hash === `#/${link.dataset.route}`) {
    scrollToPageTop();
  }
});

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

function statCardsHtml() {
  const status = state.status || {};
  const queue = status.queue || {};
  const channels = status.channels || {};
  const disk = status.disk;
  const active = (queue.running || 0) + (queue.queued || 0);
  return `
    <div class="stat-chip ${active ? "accent" : ""}">${icon("downloads")}<strong>${active}</strong><span>Active</span></div>
    <div class="stat-chip">${icon("channels")}<strong>${channels.total || 0}</strong><span>Channels</span></div>
    <div class="stat-chip">${icon("check")}<strong>${status.downloads_today || 0}</strong><span>Today</span></div>
    <div class="stat-chip ${disk && disk.percent > 90 ? "warn" : ""}">${icon("database")}<strong>${disk ? fmtBytes(disk.free) : "—"}</strong><span>Free</span></div>`;
}
function activeJobs() {
  return state.jobs
    .filter((job) => job.status === "running" || job.status === "queued")
    .sort((a, b) => (a.status === "running" ? -1 : 1) - (b.status === "running" ? -1 : 1) || a.id - b.id);
}

function activeJobsHtml(limit = 8) {
  const jobs = activeJobs().slice(0, limit);
  if (!jobs.length) {
    return emptyState("check", "Queue is empty", "Downloads you start will show live progress here.");
  }
  return `<div class="jobs-list">${jobs.map(jobRow).join("")}</div>`;
}

function recentJobsHtml(limit = 7) {
  const jobs = recentJobs().slice(0, limit);
  if (!jobs.length) {
    return emptyState("clock", "Nothing yet", "Completed and failed downloads will appear here.");
  }
  return `<div class="jobs-list">${jobs.map(jobRow).join("")}</div>`;
}

function updateCardHtml() {
  const status = state.status || {};
  const available = status.update_available;
  return `
    <div class="panel-head" data-tour="ytdlp-updater"><div class="panel-title">${icon("refresh")} yt-dlp updater</div></div>
    <div class="panel-body update-card">
      <div class="row" style="justify-content:space-between">
        <div>
          <div class="version">${esc(status.ytdlp_version || "—")}</div>
          <div class="hint">${available ? `Update available: ${esc(status.latest_ytdlp || "")}` : "You are on the latest checked version"}</div>
        </div>
        ${available ? badge("update", "badge-warn") : badge("current", "badge-success")}
      </div>
      <div class="hint mt-2">Last checked ${relTime(status.last_update_check)}</div>
      <div class="row mt-2">
        <button class="btn btn-sm" data-action="check-update">${icon("search")}Check</button>
        <button class="btn btn-sm btn-primary" data-action="run-update">${icon("refresh")}Update now</button>
      </div>
    </div>`;
}

function cookieCardHtml() {
  const cookies = state.status?.cookies || {};
  const enabled = cookies.enabled !== false;
  let label = "Not loaded";
  let cls = "badge-muted";
  let detail = "Upload cookies to sign in to YouTube.";
  if (!enabled) {
    label = "Disabled";
    detail = "Cookie use is turned off in settings.";
  } else if (cookies.present && (cookies.needs_refresh || cookies.expired)) {
    label = "Needs refresh";
    cls = "badge-danger";
    detail = "The stored login cookies are expired or missing auth cookies.";
  } else if (cookies.present && cookies.has_auth_cookies) {
    label = "Loaded";
    cls = "badge-success";
    detail = `${fmtNumber(cookies.cookie_count || 0)} cookies · ${fmtNumber(cookies.auth_cookie_count || 0)} login cookies`;
  } else if (cookies.present) {
    label = "Check cookies";
    cls = "badge-warn";
    detail = `${fmtNumber(cookies.cookie_count || 0)} cookies loaded, but no YouTube login cookies were found.`;
  }
  const updated = cookies.updated_at ? `Updated ${relTime(cookies.updated_at)}` : "";
  return `
    <div class="panel-head" data-tour="youtube-session"><div class="panel-title">${icon("cookie")} YouTube Session</div></div>
    <div class="panel-body">
      <div class="row" style="justify-content:space-between">
        <span class="hint">Status</span>
        ${badge(label, cls)}
      </div>
      <div class="hint mt-1">${esc(detail)}</div>
      ${updated ? `<div class="hint mt-1">${updated}</div>` : ""}
      <button class="btn btn-sm mt-2" data-action="open-settings-cookies">${icon("cookie")}Manage cookies</button>
    </div>`;
}

function mediaCardHtml() {
  const status = state.status || {};
  const media = status.media || {};
  const plex = media.plex || {};
  const jellyfin = media.jellyfin || {};
  const configured = !!(plex.configured || jellyfin.configured);
  const pending = configured && !media.checked_at;
  const connected = [];
  const details = [];
  const failed = [];
  if (plex.ok) {
    connected.push("Plex");
    if (plex.version) details.push(`Plex ${plex.version}`);
  } else if (plex.configured) {
    failed.push("Plex");
  }
  if (jellyfin.ok) {
    connected.push("Jellyfin");
    if (jellyfin.version) details.push(`Jellyfin ${jellyfin.version}`);
  } else if (jellyfin.configured) {
    failed.push("Jellyfin");
  }
  const checked = media.checked_at ? relTime(media.checked_at) : "";
  const stateLine = !configured || (!connected.length && !pending)
    ? "Not configured"
    : connected.length
      ? `Verified ${checked || "recently"}`
      : "Checking server connections…";
  return `
    <div class="panel-head" data-tour="media-servers"><div class="panel-title">${icon("server")} Media Servers</div></div>
    <div class="panel-body">
      <div class="row row-wrap">
        ${connected.map((name) => badge(name, "badge-cyan")).join("")}
        ${!connected.length ? `<span class="hint">${stateLine}</span>` : ""}
      </div>
      ${details.length ? `<div class="hint mt-1">${details.map(esc).join(" · ")}</div>` : ""}
      ${failed.length && !pending ? `<div class="hint mt-1">Could not reach ${failed.map(esc).join(" and ")}.</div>` : ""}
      ${status.last_media_scan ? `<div class="hint mt-1">Last scan ${relTime(status.last_media_scan)}</div>` : ""}
      ${
        connected.length
          ? `<button class="btn btn-sm mt-2" data-action="scan-both">${icon("refresh")}Rescan libraries</button>`
          : `<button class="btn btn-sm mt-2" data-action="open-media-settings">${icon("settings")}Configure</button>`
      }
    </div>`;
}

function scheduleCardHtml() {
  const channels = state.channels;
  const next = state.status && state.status.next_check_at;
  const due = channels.filter((c) => c.enabled && c.auto_download).length;
  const upcoming = channels
    .filter((c) => c.enabled && c.auto_download && c.next_check_at)
    .sort((a, b) => new Date(a.next_check_at) - new Date(b.next_check_at))
    .slice(0, 4);
  return `
    <div class="panel-head"><div class="panel-title">${icon("clock")} Upcoming Schedules</div></div>
    <div class="panel-body">
      <div class="row" style="justify-content:space-between">
        <span class="hint">Next channel check</span>
        <strong>${next ? relTime(next) : "—"}</strong>
      </div>
      <div class="hint mt-1">${due} channel${due === 1 ? "" : "s"} on automatic schedules</div>
      ${
        upcoming.length
          ? `<div class="divider"></div><div class="stack">${upcoming
              .map(
                (c) => `<div class="row" style="justify-content:space-between;gap:8px">
                  <span class="truncate" style="font-size:12.5px">${esc(c.name || "Channel")}</span>
                  <span class="hint nowrap">${relTime(c.next_check_at)}</span>
                </div>`
              )
              .join("")}</div>`
          : ""
      }
    </div>`;
}

function renderDashboard() {
  state.renderKeys.dashActive = dashActiveKey();
  state.renderKeys.dashRecent = dashRecentKey();
  return `
    <div id="dash-stats" class="stat-chips">${statCardsHtml()}</div>
    <form class="quick-download" data-form="quick-download" data-tour="quick-download">
      <input type="url" name="url" id="quick-url" placeholder="Paste a YouTube URL here..." autocomplete="off" required>
      <button type="submit" class="quick-download-submit">${icon("downloads")}Download</button>
      <button type="button" class="quick-bulk-download" data-action="open-download-modal" data-tour="add-download">${icon("plus")}Bulk download</button>
    </form>
    <div class="dash-grid">
      <div class="stack">
        <section class="panel" data-tour="active-downloads">
          <div class="panel-head">
            <div class="panel-title">${icon("play")} Active Downloads <span class="live-dot ${activeJobs().length ? "on" : ""}"></span></div>
            <div class="spacer"></div>
            <a class="btn btn-sm btn-ghost" href="#/downloads">View all →</a>
          </div>
          <div class="panel-body tight" id="dash-active">${activeJobsHtml()}</div>
        </section>

        <section class="panel" data-tour="recent-activity">
          <div class="panel-head">
            <div class="panel-title">${icon("clock")} Recent Activity</div>
            <div class="spacer"></div>
            <a class="btn btn-sm btn-ghost" href="#/downloads">Full history →</a>
          </div>
          <div class="panel-body tight" id="dash-recent">${recentJobsHtml()}</div>
        </section>
      </div>
      <aside class="dash-side" id="dash-side">
        ${updateCardHtml()}
        ${cookieCardHtml()}
        ${mediaCardHtml()}
        ${scheduleCardHtml()}
      </aside>
    </div>`;
}

function refreshDashboard() {
  const set = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
  set("dash-stats", statCardsHtml());
  set("dash-side", `${updateCardHtml()}${cookieCardHtml()}${mediaCardHtml()}${scheduleCardHtml()}`);

  const activeEl = document.getElementById("dash-active");
  if (activeEl) {
    const activeKey = dashActiveKey();
    if (activeKey !== state.renderKeys.dashActive) {
      activeEl.innerHTML = activeJobsHtml();
      state.renderKeys.dashActive = activeKey;
    } else {
      updateJobProgress(dashActiveJobs());
    }
  }
  const recentEl = document.getElementById("dash-recent");
  if (recentEl) {
    const recentKey = dashRecentKey();
    if (recentKey !== state.renderKeys.dashRecent) {
      recentEl.innerHTML = recentJobsHtml();
      state.renderKeys.dashRecent = recentKey;
    }
  }
}

// ---------------------------------------------------------------------------
// Discover
// ---------------------------------------------------------------------------

function renderDiscover() {
  const d = state.discover;
  return `
    <div class="tabs-yt" id="discover-tabs">
      <button type="button" data-action="discover-tab" data-tab="channels" class="${d.tab === "channels" ? "active" : ""}">Channels</button>
      <button type="button" data-action="discover-tab" data-tab="videos" class="${d.tab === "videos" ? "active" : ""}">Videos</button>
    </div>
    <section class="discover-results mt-2" id="discover-results">${discoverResultsHtml()}</section>`;
}
function discoverResultsHtml() {
  const d = state.discover;
  if (d.loading) {
    return `<div class="video-grid">${Array.from({ length: 6 }).map(() => `<div class="result-skeleton"></div>`).join("")}</div>`;
  }
  if (d.error) {
    return `<div class="warn-box">${icon("alert")}<div>${esc(d.error)}</div></div>`;
  }
  if (d.tab === "channels") {
    if (!d.channels.length) {
      return emptyState("search", "Find something to download", "Use the search bar above to find channels or videos.", `<div class="row row-wrap"><button class="btn" data-action="open-add-channel">${icon("plus")}Add Channel by URL</button></div>`);
    }
    return `<div class="card-grid">${d.channels.map(channelResultCard).join("")}</div>`;
  }
  if (!d.videos.length) {
    return emptyState("search", "Find something to download", "Use the search bar above to find videos, then download with one click.");
  }
  return `<div class="video-grid">${d.videos.map(videoResultCard).join("")}</div>`;
}

function channelResultCard(item) {
  return `
    <article class="panel channel-result">
      <div class="channel-top">
        ${avatarHtml(item, 48)}
        <div class="channel-meta">
          <div class="channel-name">${esc(item.name)}</div>
          <div class="channel-handle">${esc(item.handle || item.channel_id || "")}</div>
          <div class="channel-stats mt-1">
            ${item.subscriber_text && !String(item.subscriber_text).startsWith("@") ? `<span>${esc(item.subscriber_text)}</span>` : ""}
            ${item.video_text && !String(item.video_text).startsWith("@") ? `<span>${esc(item.video_text)}</span>` : ""}
          </div>
        </div>
      </div>
      <div class="desc clamp-3">${esc(item.description || "No description available.")}</div>
      <div class="row row-wrap">
        <button class="btn btn-primary btn-sm" data-action="add-channel-result" data-url="${esc(item.url)}" ${item.added ? "disabled" : ""}>
          ${item.added ? icon("check") + "Added" : icon("plus") + "Add channel"}
        </button>
        <button class="btn btn-sm" data-action="browse-channel" data-url="${esc(item.url)}" data-name="${esc(item.name)}">
          ${icon("play")}Videos
        </button>
        <a class="btn btn-sm btn-ghost" href="${esc(item.url)}" target="_blank" rel="noreferrer">${icon("external")}Open</a>
      </div>
    </article>`;
}

function videoResultCard(item) {
  const meta = [
    item.channel_name,
    item.duration_text,
    item.view_count != null ? `${fmtNumber(item.view_count)} views` : "",
  ]
    .filter(Boolean)
    .map((value) => esc(value))
    .join(" · ");
  return `
    <article class="video-card">
      ${thumbHtml(item.thumbnail, item.title)}
      <div class="video-body">
        <div class="video-title clamp-2">${esc(item.title)}</div>
        <div class="video-channel">${meta}</div>
        <div class="row mt-1">
          ${item.known ? badge("in library", "badge-success") : ""}
          ${item.live_status === "is_live" ? badge("live", "badge-danger") : ""}
        </div>
        <div class="video-actions">
          <button class="btn btn-sm ${item.known ? "btn-ghost" : "btn-primary"}" data-action="download-video" data-url="${esc(item.url)}" data-force="${item.known ? "1" : "0"}">
            ${icon("downloads")}${item.known ? "Download again" : "Download"}
          </button>
          <a class="btn btn-sm btn-ghost btn-icon" href="${esc(item.url)}" target="_blank" rel="noreferrer" title="Open on YouTube">${icon("external")}</a>
        </div>
      </div>
    </article>`;
}

async function runDiscoverSearch() {
  const d = state.discover;
  const query = (document.getElementById("discover-query")?.value || state.discover.query || "").trim();
  if (!query) { toast("Enter a search query first", "warn"); return; }
  d.query = query;
  d.loading = true;
  d.error = "";
  renderDiscoverResults();
  try {
    const limit = d.tab === "channels" ? 12 : 20;
    const response = await api(`/api/search/${d.tab}?q=${encodeURIComponent(query)}&limit=${limit}`);
    if (d.tab === "channels") d.channels = response.results || [];
    else d.videos = response.results || [];
  } catch (error) {
    d.error = error.message;
  } finally {
    d.loading = false;
    renderDiscoverResults();
  }
}

function renderDiscoverResults() {
  const el = document.getElementById("discover-results");
  if (el) el.innerHTML = discoverResultsHtml();
  $$("#discover-tabs button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === state.discover.tab);
  });
}

// ---------------------------------------------------------------------------
// Channel video browser
// ---------------------------------------------------------------------------

function openChannelBrowser(url, name) {
  const hash = `#/channel-browser?url=${encodeURIComponent(url)}&name=${encodeURIComponent(name || "")}`;
  state.channelBrowser = {
    url,
    name: name || "Channel",
    sort: "newest",
    items: [],
    offset: 0,
    limit: 60,
    hasMore: false,
    limited: false,
    totalLoaded: 0,
    loading: false,
    error: "",
  };
  if (window.location.hash === hash) {
    renderPage();
    loadChannelVideos(true);
  } else {
    window.location.hash = hash;
  }
}

async function loadChannelVideos(reset = false, refresh = false) {
  const browser = state.channelBrowser;
  if (browser.loading || !browser.url) return;
  if (reset) {
    browser.items = [];
    browser.offset = 0;
    browser.hasMore = false;
    browser.limited = false;
    browser.error = "";
  }
  browser.loading = true;
  if (state.route === "channel-browser") renderPage();
  try {
    const params = new URLSearchParams({
      url: browser.url,
      sort: browser.sort,
      offset: String(browser.offset),
      limit: String(browser.limit),
    });
    if (refresh) params.set("refresh", "true");
    const data = await api(`/api/channels/videos?${params.toString()}`, {
      timeout: 260000,
    });
    if (data.channel_name) browser.name = data.channel_name;
    const newItems = data.items || [];
    browser.items = reset ? newItems : browser.items.concat(newItems);
    browser.offset = (Number(data.offset) || 0) + newItems.length;
    browser.hasMore = !!data.has_more;
    browser.limited = !!data.limited;
    browser.totalLoaded = data.total_loaded || browser.items.length;
  } catch (error) {
    browser.error = error.message;
  } finally {
    browser.loading = false;
    if (state.route === "channel-browser") renderPage();
  }
}

function renderChannelBrowser() {
  const browser = state.channelBrowser;
  if (!browser.url) {
    return emptyState("channels", "No channel selected", "Go back to Discover and choose a channel.", `<a class="btn btn-primary" href="#/discover">Back to Discover</a>`);
  }
  const sortTabs = [
    ["newest", "Newest first"],
    ["popular", "Most popular"],
    ["least", "Least popular"],
  ];
  const loadingText =
    browser.sort === "newest"
      ? "Loading the channel's newest videos…"
      : "Building the popularity list… this can take longer for large channels.";
  return `
    <section class="panel" data-tour="channel-browser-panel">
      <div class="panel-head">
        <div class="panel-title">${icon("play")} ${esc(browser.name || "Channel")}</div>
        <span class="badge badge-muted">${fmtNumber(browser.items.length)} loaded</span>
        <div class="spacer"></div>
        <button class="btn btn-sm" data-action="channel-refresh">${icon("refresh")}Reload</button>
        <a class="btn btn-sm btn-ghost" href="${esc(browser.url)}" target="_blank" rel="noreferrer">${icon("external")}Open channel</a>
      </div>
      <div class="panel-body">
        <div class="toolbar">
          <div class="tabs">
            ${sortTabs
              .map(
                ([key, label]) =>
                  `<button data-action="channel-sort" data-sort="${key}" class="${browser.sort === key ? "active" : ""}">${label}</button>`
              )
              .join("")}
          </div>
          <div class="spacer"></div>
          <span class="hint">${
            browser.sort === "newest"
              ? "Newest uploads first"
              : browser.sort === "popular"
                ? "Most viewed first"
                : "Fewest views first"
          }</span>
        </div>
        ${
          browser.limited
            ? `<div class="warn-box">${icon("alert")}<div>
                Popularity is sorted from the newest 2,000 videos YouTube returned for this channel.
              </div></div>`
            : ""
        }
        ${browser.error ? `<div class="warn-box mt-2">${icon("alert")}<div>${esc(browser.error)}</div></div>` : ""}
        <div class="mt-2">
          ${
            browser.loading && !browser.items.length
              ? `<div class="empty"><div class="spinner"></div><h3>${esc(loadingText)}</h3><p>Videos are fetched from YouTube and cached for the next visit.</p></div>`
              : browser.items.length
                ? `<div class="video-grid" id="channel-video-grid">${browser.items.map(videoResultCard).join("")}</div>`
                : !browser.error
                  ? emptyState("play", "No videos found", "YouTube did not return any videos for this channel.")
                  : ""
          }
        </div>
        <div class="toolbar mt-2" id="channel-browser-footer">
          ${
            browser.hasMore && !browser.loading
              ? `<button class="btn btn-primary" data-action="channel-load-more">${icon("refresh")}Load more videos</button>`
              : ""
          }
          ${browser.loading && browser.items.length ? `<div class="row"><div class="spinner sm"></div><span class="hint">Loading more videos…</span></div>` : ""}
          ${!browser.hasMore && browser.items.length && !browser.loading ? `<span class="hint">No more videos in the current list.</span>` : ""}
        </div>
      </div>
    </section>`;
}

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------

function scheduleLabel(channel) {
  if (!channel.enabled) return "Channel disabled";
  if (!channel.auto_download) return "Auto-download off";
  if (channel.schedule_mode === "manual") return "Manual only";
  if (channel.schedule_mode === "cron") return `Cron ${channel.cron || "?"}`;
  return `Every ${humanInterval(channel.interval_minutes)}`;
}

function backlogModeLabel(mode) {
  return mode === "full"
    ? "Full channel"
    : mode === "from_date"
      ? "From date to now"
      : "Last N videos";
}

function channelBacklogHtml(channel) {
  const bl = channel.latest_backlog;
  if (!bl) return "";
  const active = ["queued", "listing", "running"].includes(bl.status);
  const total = Number(bl.total) || 0;
  const scanned = Number(bl.scanned) || 0;
  const pct = total ? Math.min(100, (scanned / total) * 100) : 0;
  let status;
  if (bl.status === "completed") status = badge("backlog complete", "badge-success");
  else if (bl.status === "failed") status = badge("backlog failed", "badge-danger");
  else if (bl.status === "listing") status = badge("listing videos", "badge-warn");
  else if (bl.status === "queued") status = badge("backlog queued", "badge-muted");
  else status = badge("backlog running", "badge-accent");
  const countText =
    bl.status === "listing"
      ? "Listing the channel's videos…"
      : bl.status === "completed"
        ? `Queued ${fmtNumber(bl.queued || 0)}, skipped ${fmtNumber(bl.skipped || 0)} already known`
        : `${fmtNumber(scanned)}${total ? ` / ${fmtNumber(total)}` : ""} scanned · ${fmtNumber(bl.queued || 0)} queued`;
  return `
    <div class="channel-backlog" data-channel-id="${channel.id}">
      <div class="row">
        <span class="hint">Initial backlog: ${esc(backlogModeLabel(bl.mode))}${bl.mode === "from_date" && bl.after_date ? ` (from ${esc(bl.after_date)})` : ""}</span>
        <div class="spacer"></div>
        ${status}
      </div>
      ${active ? `<div class="job-progress mt-1"><div data-role="backlog-bar" style="width:${pct}%"></div></div>` : ""}
      <div class="row mt-1">
        <span class="hint" data-role="backlog-count">${esc(countText)}</span>
      </div>
      ${bl.error ? `<div class="channel-error mt-1">${esc(truncate(bl.error, 220))}</div>` : ""}
    </div>`;
}

function channelRow(channel) {
  const disabled = !channel.enabled;
  const pending = channel.resolve_pending;
  const backlog = channel.latest_backlog;
  const backlogActive = backlog && ["queued", "listing", "running"].includes(backlog.status);
  const total = Number(backlog?.total) || 0;
  const scanned = Number(backlog?.scanned) || 0;
  return `
    <article class="channel-row ${channel.auto_download && channel.enabled ? "auto" : ""} ${disabled ? "disabled" : ""}"
      data-action="channel-row-open" data-id="${channel.id}">
      ${avatarHtml(channel, 46)}
      <div class="channel-row-info">
        <div class="channel-row-name">${esc(channel.name || "Resolving…")}</div>
        <div class="channel-row-handle">${esc(channel.handle || channel.channel_id || channel.url)}</div>
      </div>
      <div class="channel-row-metrics">
        <span class="row">${pending ? badge("resolving", "badge-warn") : ""}
          ${!channel.enabled ? badge("disabled", "badge-danger") : channel.auto_download ? badge("auto", "badge-cyan") : badge("manual", "badge-muted")}
          ${backlogActive ? badge("backlog", "badge-warn") : ""}
        </span>
        <span class="hide-sm">${fmtNumber(channel.downloaded_count || 0)} downloaded</span>
        <span class="hide-sm">${channel.auto_download && channel.enabled ? `next ${relTime(channel.next_check_at)}` : "manual"}</span>
      </div>
      <button class="btn btn-sm btn-icon" data-action="channel-menu" data-id="${channel.id}" title="Channel actions">${icon("dots")}</button>
      ${backlogActive ? `<div class="channel-row-backlog"><div style="width:${total ? Math.min(100, scanned / total * 100) : 0}%"></div></div>` : ""}
    </article>`;
}

function filteredChannels() {
  const q = state.channelQuery.toLowerCase();
  return state.channels.filter((channel) => {
    if (q && !`${channel.name || ""} ${channel.handle || ""} ${channel.url || ""}`.toLowerCase().includes(q)) return false;
    if (state.channelFilter === "auto") return channel.enabled && channel.auto_download;
    if (state.channelFilter === "manual") return !channel.auto_download;
    if (state.channelFilter === "disabled") return !channel.enabled;
    return true;
  });
}
function channelsSummaryHtml() {
  const channels = state.channels;
  const auto = channels.filter((c) => c.enabled && c.auto_download).length;
  const resolves = channels.filter((c) => c.resolve_pending).length;
  const backlogs = channels.filter((c) => c.latest_backlog && ["queued", "listing", "running"].includes(c.latest_backlog.status)).length;
  return `
    <span class="chip">${icon("channels")}${channels.length} channel${channels.length === 1 ? "" : "s"}</span>
    <span class="chip">${icon("refresh")}${auto} auto-downloading</span>
    ${backlogs ? `<span class="chip">${icon("clock")}${backlogs} backlog${backlogs === 1 ? "" : "s"} running</span>` : ""}
    ${resolves ? `<span class="chip">${icon("clock")}${resolves} resolving</span>` : ""}`;
}

function channelsGridHtml() {
  if (!state.channels.length) {
    return emptyState(
      "channels",
      "No channels yet",
      "Search for a channel in Discover, add one by URL, or import your existing channels.txt file.",
      `<div class="row"><button class="btn btn-primary" data-action="open-add-channel">${icon("plus")}Add channel</button><a class="btn btn-ghost" href="#/discover">${icon("search")}Discover</a></div>`
    );
  }
  return `<div class="channel-list">${filteredChannels().map(channelRow).join("")}</div>`;
}

function channelsKey() {
  return state.channels
    .map((c) =>
      [
        c.id,
        c.name,
        c.channel_id,
        c.thumbnail,
        c.handle,
        c.auto_download,
        c.enabled,
        c.resolve_pending,
        c.last_checked,
        c.next_check_at,
        c.last_error || "",
        c.last_summary || "",
        c.downloaded_count,
        c.queued_count,
        c.running_count,
        c.latest_backlog?.id,
        c.latest_backlog?.status,
        c.latest_backlog?.mode,
      ].join("|")
    )
    .join(";");
}

function updateBacklogProgress() {
  state.channels.forEach((channel) => {
    const bl = channel.latest_backlog;
    if (!bl) return;
    const row = document.querySelector(`.channel-backlog[data-channel-id="${channel.id}"]`);
    if (!row) return;
    const count = row.querySelector('[data-role="backlog-count"]');
    const bar = row.querySelector('[data-role="backlog-bar"]');
    const total = Number(bl.total) || 0;
    const scanned = Number(bl.scanned) || 0;
    if (count) {
      count.textContent =
        bl.status === "listing"
          ? "Listing the channel's videos…"
          : bl.status === "completed"
            ? `Queued ${fmtNumber(bl.queued || 0)}, skipped ${fmtNumber(bl.skipped || 0)} already known`
            : `${fmtNumber(scanned)}${total ? ` / ${fmtNumber(total)}` : ""} scanned · ${fmtNumber(bl.queued || 0)} queued`;
    }
    if (bar && total) bar.style.width = `${Math.min(100, (scanned / total) * 100)}%`;
  });
}

function renderChannels() {
  state.renderKeys.channels = channelsKey();
  return `
    <div class="filter-bar row row-wrap">
      <div class="naming-search">
        <input type="search" id="channel-query" value="${esc(state.channelQuery)}" placeholder="Search channels..." autocomplete="off">
      </div>
      <select id="channel-filter" data-change="channel-filter">
        <option value="all" ${state.channelFilter === "all" ? "selected" : ""}>All channels</option>
        <option value="auto" ${state.channelFilter === "auto" ? "selected" : ""}>Auto-downloading only</option>
        <option value="manual" ${state.channelFilter === "manual" ? "selected" : ""}>Manually managed</option>
        <option value="disabled" ${state.channelFilter === "disabled" ? "selected" : ""}>Disabled channels</option>
      </select>
      <button class="btn btn-sm btn-icon" data-action="channel-more" title="More actions">${icon("dots")}</button>
      <div class="spacer"></div>
      <div class="row row-wrap" id="channels-summary">${channelsSummaryHtml()}</div>
    </div>
    <div id="channels-grid">${channelsGridHtml()}</div>
    <div class="channel-drawer" id="channel-drawer"></div>`;
}
function refreshChannels() {
  const summary = document.getElementById("channels-summary");
  if (summary) summary.innerHTML = channelsSummaryHtml();
  const grid = document.getElementById("channels-grid");
  if (!grid) return;
  const key = channelsKey();
  if (key !== state.renderKeys.channels) {
    grid.innerHTML = channelsGridHtml();
    state.renderKeys.channels = key;
  } else {
    updateBacklogProgress();
  }
}

let activeChannelDrawer = null;

function closeChannelDrawer() {
  activeChannelDrawer = null;
  const drawer = document.getElementById("channel-drawer");
  if (drawer) {
    drawer.classList.remove("open");
    drawer.innerHTML = "";
  }
}

async function openChannelDrawer(channelId) {
  const channel = state.channels.find((c) => c.id === Number(channelId));
  if (!channel) return;
  if (window.innerWidth < 1200) {
    openChannelEditModal(channelId);
    return;
  }
  activeChannelDrawer = channel.id;
  const drawer = document.getElementById("channel-drawer");
  if (!drawer) return;
  let recent = [];
  try {
    const data = await api(`/api/library?channel=${encodeURIComponent(channel.name || "")}&limit=6`);
    recent = data.items || [];
  } catch { recent = []; }
  drawer.innerHTML = `
    <div class="panel-head">
      <div class="row grow">${avatarHtml(channel, 38)}<div><div class="channel-row-name">${esc(channel.name)}</div><div class="channel-row-handle">${esc(channel.handle || channel.channel_id || "")}</div></div></div>
      <button class="btn btn-sm btn-icon" data-action="channel-drawer-close" title="Close">${icon("x")}</button>
    </div>
    <div class="panel-body">
      <div class="kv">
        <dt>Downloaded</dt><dd>${fmtNumber(channel.downloaded_count || 0)}</dd>
        <dt>Queued</dt><dd>${fmtNumber(channel.queued_count || 0)}</dd>
        <dt>Last checked</dt><dd>${relTime(channel.last_checked)}</dd>
        <dt>Schedule</dt><dd>${esc(scheduleLabel(channel))}</dd>
        <dt>Next check</dt><dd>${channel.auto_download && channel.enabled ? relTime(channel.next_check_at) : "Manual"}</dd>
      </div>
      ${channel.last_error ? `<div class="channel-error mt-2">${esc(truncate(channel.last_error, 220))}</div>` : ""}
      ${channel.last_summary ? `<div class="hint mt-2">${esc(truncate(channel.last_summary, 220))}</div>` : ""}
      ${channelBacklogHtml(channel)}
      <div class="row row-wrap mt-2">
        <button class="btn btn-sm" data-action="check-channel" data-id="${channel.id}">${icon("refresh")}Check now</button>
        <button class="btn btn-sm btn-ghost" data-action="edit-channel" data-id="${channel.id}">${icon("edit")}Edit</button>
        <button class="btn btn-sm btn-ghost" data-action="browse-channel" data-url="${esc(channel.url)}" data-name="${esc(channel.name || "")}">${icon("play")}Browse videos</button>
      </div>
      ${recent.length ? `<div class="divider"></div><div class="section-title">Recent videos</div><div class="stack">${recent.map((item) => `<div class="row" style="gap:8px"><span class="truncate grow" style="font-size:12px">${esc(item.title)}</span><span class="hint nowrap">${relTime(item.added_at)}</span></div>`).join("")}</div>` : ""}
    </div>`;
  drawer.scrollTop = 0;
  drawer.classList.add("open");
}

function restoreChannelDrawer() {
  if (activeChannelDrawer) {
    openChannelDrawer(activeChannelDrawer);
  }
}

function openChannelMenu(channelId) {
  const channel = state.channels.find((c) => c.id === Number(channelId));
  if (!channel) return;
  openModal(`
    <div class="modal" style="width:min(380px,100%)">
      <div class="modal-head"><div class="panel-title">${esc(channel.name || "Channel")}</div><div class="spacer"></div><button class="btn btn-sm btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <div class="modal-body stack">
        <button class="btn btn-ghost" data-action="check-channel" data-id="${channel.id}">${icon("refresh")}Check now</button>
        <button class="btn btn-ghost" data-action="edit-channel" data-id="${channel.id}">${icon("edit")}Edit channel</button>
        <button class="btn btn-ghost" data-action="browse-channel" data-url="${esc(channel.url)}" data-name="${esc(channel.name || "")}">${icon("play")}Browse videos</button>
        <button class="btn btn-ghost" data-action="channel-toggle-enabled" data-id="${channel.id}" data-enabled="${channel.enabled ? "0" : "1"}">${icon(channel.enabled ? "x" : "check")}${channel.enabled ? "Disable channel" : "Enable channel"}</button>
        <button class="btn btn-danger" data-action="delete-channel" data-id="${channel.id}" data-name="${esc(channel.name || "")}">${icon("trash")}Delete channel</button>
      </div>
    </div>`);
}

function openDownloadsMoreMenu() {
  openModal(`
    <div class="modal" style="width:min(360px,100%)">
      <div class="modal-head"><div class="panel-title">Download actions</div><div class="spacer"></div><button class="btn btn-sm btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <div class="modal-body stack">
        <button class="btn btn-ghost" data-action="refresh-jobs">${icon("refresh")}Refresh queue</button>
        <button class="btn btn-danger" data-action="clear-jobs">${icon("scissors")}Clear finished jobs</button>
      </div>
    </div>`);
}

function openChannelsMoreMenu() {
  openModal(`
    <div class="modal" style="width:min(400px,100%)">
      <div class="modal-head"><div class="panel-title">Channel actions</div><div class="spacer"></div><button class="btn btn-sm btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <div class="modal-body stack">
        <button class="btn btn-ghost" data-action="open-import">${icon("folder")}Import channels from file</button>
        <button class="btn btn-ghost" data-action="open-subscriptions">${icon("channels")}Import from subscriptions</button>
        <button class="btn btn-ghost" data-action="open-import-archive">${icon("database")}Import download archive</button>
        <button class="btn btn-ghost" data-action="check-all">${icon("refresh")}Check all channels now</button>
      </div>
    </div>`);
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------

function filteredJobs() {
  if (state.jobsFilter === "all") return state.jobs;
  if (state.jobsFilter === "active") return state.jobs.filter((j) => ["queued", "running"].includes(j.status));
  return state.jobs.filter((j) => j.status === state.jobsFilter);
}

function jobRenderKey(job) {
  // Deliberately excludes progress/speed/eta so live updates can happen
  // without recreating thumbnails and other DOM nodes.
  return [
    job.id,
    job.status,
    job.title || "",
    job.thumbnail || "",
    job.channel_name || "",
    job.job_type || "",
    job.filepath || "",
    (job.error || "").length,
    job.error_summary || "",
  ].join("|");
}

function downloadsKey() {
  return `${state.jobsFilter}::${filteredJobs().map(jobRenderKey).join(";")}`;
}

function updateJobProgress(jobs) {
  jobs.forEach((job) => {
    if (job.job_type === "metadata") return;
    const row = document.querySelector(`.job-row[data-job-id="${job.id}"]`);
    if (!row) return;
    const progress = Math.max(0, Math.min(100, Number(job.progress) || 0));
    const bar = row.querySelector(".job-progress > div");
    if (bar) bar.style.width = `${progress}%`;
    if (job.status !== "running") return;
    const progressText = row.querySelector('[data-role="job-progress-text"]');
    if (progressText) {
      progressText.textContent = `${progress.toFixed(1)}% · ${fmtSpeed(job.speed) || "—"}`;
    }
    const statsText = row.querySelector('[data-role="job-stats-text"]');
    if (statsText) {
      const total = Number(job.total_bytes) || 0;
      const done = Number(job.downloaded_bytes) || 0;
      statsText.textContent =
        `${fmtBytes(done)}${total ? " / " + fmtBytes(total) : ""}` +
        `${job.eta ? " · " + fmtEta(job.eta) + " left" : ""}`;
    }
  });
}

function dashActiveJobs() {
  return activeJobs().slice(0, 8);
}

function dashActiveKey() {
  return dashActiveJobs().map(jobRenderKey).join(";");
}

function recentJobs() {
  return state.jobs
    .filter((job) => ["completed", "failed", "cancelled"].includes(job.status))
    .slice(0, 7);
}

function dashRecentKey() {
  return recentJobs().map(jobRenderKey).join(";");
}

function jobFileName(path) {
  const text = String(path || "").trim();
  if (!text) return "";
  return text.split(/[\\/]/).pop() || text;
}

function jobRow(job) {
  const meta = STATUS_META[job.status] || { label: job.status, cls: "badge-muted" };
  const running = job.status === "running";
  const queued = job.status === "queued";
  const metadataJob = job.job_type === "metadata";
  const total = Number(job.total_bytes) || 0;
  const done = Number(job.downloaded_bytes) || 0;
  const progress = Math.max(0, Math.min(100, Number(job.progress) || 0));
  const thumbBase = thumbHtml(job.thumbnail, job.title, "job-thumb");
  const thumb = job.status === "completed"
    ? `<div class="job-thumb-wrap">${thumbBase}<span class="job-check">${icon("check")}</span></div>`
    : thumbBase;
  const title = job.title || job.url || "Untitled download";
  const fileName = job.status === "completed" ? jobFileName(job.filepath) : "";
  const errorText = job.error_summary || job.error || "";
  const archiveVideoId = job.video_id || (() => {
    const match = String(job.url || "").match(/(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{11})/);
    return match ? match[1] : "";
  })();
  const subtitleParts = [];
  if (job.channel_name) subtitleParts.push(esc(job.channel_name));
  subtitleParts.push(esc(JOB_TYPE_LABELS[job.job_type] || job.job_type || "manual"));
  subtitleParts.push(`#${job.id}`);
  subtitleParts.push(relTime(job.created_at));
  let progressBlock = "";
  if (running || queued) {
    progressBlock = metadataJob
      ? `<div class="job-progress"><div style="width:${running ? 55 : 0}%"></div></div>
         <div class="job-sub" data-role="job-progress-text">${running ? "Retrieving metadata and thumbnails…" : "Waiting for a free slot"}</div>`
      : `
      <div class="job-progress"><div style="width:${progress}%"></div></div>
      <div class="row" style="justify-content:space-between">
        <span class="job-sub" data-role="job-progress-text">${running ? `${progress.toFixed(1)}% · ${fmtSpeed(job.speed) || "—"}` : "Waiting for a free slot"}</span>
        <span class="job-sub" data-role="job-stats-text">${running ? `${fmtBytes(done)}${total ? " / " + fmtBytes(total) : ""}${job.eta ? " · " + fmtEta(job.eta) + " left" : ""}` : ""}</span>
      </div>`;
  } else if (job.status === "failed" && errorText) {
    progressBlock = `<div class="row" style="gap:6px"><div class="job-error grow" title="${esc(errorText)}">${esc(errorText)}</div><button class="btn btn-sm btn-icon" data-action="copy-text" data-text="${esc(errorText)}" title="Copy error">${icon("copy")}</button></div>`;
  }
  return `
    <div class="job-row ${running ? "running" : ""} ${job.status === "failed" ? "failed" : ""}" data-job-id="${job.id}">
      ${thumb}
      <div class="job-main">
        <div class="job-title" title="${esc(title)}">${esc(title)}</div>
        ${fileName ? `<div class="job-sub job-filename" title="${esc(job.filepath || fileName)}">${icon("folder")}<span class="mono">${esc(fileName)}</span></div>` : ""}
        <div class="job-sub">${subtitleParts.join('<span class="sep"></span>')}</div>
        ${progressBlock}
      </div>
      <div class="job-side">
        ${metadataJob ? badge("metadata update", "badge-cyan") : ""}
        ${statusBadge(job.status)}
        ${job.status === "failed" && archiveVideoId ? `<button class="btn btn-sm btn-icon job-ignore" data-action="job-archive-ignore" data-id="${job.id}" data-video="${esc(archiveVideoId)}" title="Ignore future downloads (add to archive)">${icon("minus")}</button>` : ""}
        ${running || queued ? `<button class="btn btn-sm btn-ghost btn-icon" data-action="cancel-job" data-id="${job.id}" title="Cancel">${icon("x")}</button>` : ""}
        ${["failed", "cancelled"].includes(job.status) ? `<button class="btn btn-sm btn-ghost btn-icon" data-action="retry-job" data-id="${job.id}" title="Retry">${icon("refresh")}</button>` : ""}
        ${job.status === "completed" && job.filepath ? `<button class="btn btn-sm btn-ghost btn-icon" data-action="copy-text" data-text="${esc(job.filepath)}" title="Copy file path">${icon("copy")}</button>` : ""}
        <button class="btn btn-sm btn-ghost btn-icon" data-action="job-log" data-id="${job.id}" title="Show log">${icon("search")}</button>
        ${job.status !== "running" ? `<button class="btn btn-sm btn-ghost btn-icon" data-action="delete-job" data-id="${job.id}" title="Delete from history">${icon("trash")}</button>` : ""}
      </div>
    </div>`;
}

function jobsTabsHtml() {
  const server = state.jobCounts;
  const counts = server
    ? {
        all:
          (server.queued || 0) +
          (server.running || 0) +
          (server.completed || 0) +
          (server.failed || 0) +
          (server.cancelled || 0),
        active: (server.queued || 0) + (server.running || 0),
        completed: server.completed || 0,
        failed: server.failed || 0,
        cancelled: server.cancelled || 0,
      }
    : { all: state.jobs.length, active: 0, completed: 0, failed: 0, cancelled: 0 };
  if (!server) {
    state.jobs.forEach((job) => {
      if (["queued", "running"].includes(job.status)) counts.active += 1;
      if (job.status === "completed") counts.completed += 1;
      if (job.status === "failed") counts.failed += 1;
      if (job.status === "cancelled") counts.cancelled += 1;
    });
  }
  const tabs = [
    ["all", "All"], ["active", "Active"], ["completed", "Completed"], ["failed", "Failed"], ["cancelled", "Cancelled"],
  ];
  return `<div class="chips-filter">${tabs
    .map(
      ([key, label]) =>
        `<button class="chip-filter ${state.jobsFilter === key ? "active" : ""}" data-action="jobs-filter" data-filter="${key}">${label} <span>${counts[key]}</span></button>`
    )
    .join("")}</div>`;
}

function jobsListHtml() {
  const jobs = filteredJobs();
  if (!jobs.length) {
    return emptyState(
      "downloads",
      state.jobsFilter === "all" ? "No downloads yet" : `No ${state.jobsFilter} downloads`,
      "Paste a URL in the dashboard or browse a channel to start downloading.",
      `<a class="btn btn-sm" href="#/dashboard">Go to Dashboard</a>`
    );
  }
  return `<div class="jobs-list">${jobs.map(jobRow).join("")}</div>`;
}

function renderDownloads() {
  state.renderKeys.downloads = downloadsKey();
  return `
    <div class="toolbar">
      <div id="jobs-tabs">${jobsTabsHtml()}</div>
      <div class="spacer"></div>
      <span class="hint">${activeJobs().length ? `${activeJobs().length} active` : "Queue idle"}</span>
    </div>
    <div id="jobs-list" data-tour="downloads-list">${jobsListHtml()}</div>`;
}

function refreshDownloads() {
  const tabs = document.getElementById("jobs-tabs");
  if (tabs) tabs.innerHTML = jobsTabsHtml();
  const list = document.getElementById("jobs-list");
  if (!list) return;
  const key = downloadsKey();
  if (key !== state.renderKeys.downloads) {
    list.innerHTML = jobsListHtml();
    state.renderKeys.downloads = key;
  } else {
    updateJobProgress(filteredJobs());
  }
}

// ---------------------------------------------------------------------------
// Media servers
// ---------------------------------------------------------------------------

async function loadMediaOverview(force = false) {
  const page = state.mediaPage;
  if (page.overviewLoading) return;
  if (page.overview && !force) return;
  page.overviewLoading = true;
  try {
    page.overview = await api("/api/media/overview");
  } catch (error) {
    page.overview = { error: error.message };
  } finally {
    page.overviewLoading = false;
  }
}

function mediaServerStatus(info) {
  if (!info || !info.configured) return badge("not configured", "badge-muted");
  if (info.ok) return badge("connected", "badge-success");
  return badge("connection error", "badge-danger");
}

function mediaServerCard(server, info) {
  const isPlex = server === "plex";
  const label = isPlex ? "Plex" : "Jellyfin";
  const configured = info && info.configured;
  const connected = info && info.ok;
  const selected = (info && info.selected) || [];
  const openUrl = (() => {
    if (!configured) return "";
    if (isPlex) {
      const base = String(info.url || "").replace(/\/+$/, "");
      return base ? `${base}/web` : "";
    }
    return `http://${window.location.hostname}:8096`;
  })();
  return `
    <section class="panel server-card">
      <div class="server-card-head">
        <div class="server-icon">${icon("server")}</div>
        <div class="grow">
          <div class="server-name">${label}</div>
          <div class="server-sub">${configured ? esc(info.server || label) : "Not configured"}</div>
        </div>
        ${mediaServerStatus(info)}
      </div>
      <div class="server-card-body">
        <dl class="kv">
          <dt>Version</dt><dd>${esc((info && info.version) || "—")}</dd>
          <dt>API URL</dt><dd class="mono ellipsis">${esc((info && info.url) || "—")}</dd>
          <dt>Selected</dt><dd>${selected.length ? selected.map((section) => `<span class="chip">${esc(section.title)}</span>`).join(" ") : "—"}</dd>
          <dt>Items</dt><dd>${info && info.count != null ? fmtNumber(info.count) : "—"}</dd>
          ${!isPlex ? `<dt>Auto-rescan</dt><dd>${info && info.enabled ? badge("enabled", "badge-success") : badge("off", "badge-muted")}</dd>` : ""}
        </dl>
        ${info && info.error ? `<div class="warn-box mt-2">${icon("alert")}<div>${esc(info.error)}</div></div>` : ""}
      </div>
      <div class="panel-foot server-actions">
        <button class="btn btn-sm" data-action="media-test" data-server="${server}" ${configured ? "" : "disabled"}>${icon("check")}Test</button>
        <button class="btn btn-sm" data-action="media-scan" data-server="${server}" ${connected ? "" : "disabled"}>${icon("refresh")}Rescan</button>
        ${openUrl ? `<a class="btn btn-sm btn-ghost" href="${esc(openUrl)}" target="_blank" rel="noreferrer">${icon("external")}Open Dashboard</a>` : ""}
        <button class="btn btn-sm btn-ghost" data-action="media-configure">${icon("settings")}Configure</button>
      </div>
    </section>`;
}

function mediaOverviewHtml() {
  const page = state.mediaPage;
  const overview = page.overview;
  if (!overview) {
    return `<div class="empty"><div class="spinner"></div><h3>Loading media server information…</h3></div>`;
  }
  if (overview.error) {
    return `<div class="warn-box">${icon("alert")}<div>${esc(overview.error)}</div></div>`;
  }
  const disk = overview.disk;
  const scan = overview.last_media_scan;
  return `
    <div class="media-overview-grid">
      ${mediaServerCard("plex", overview.plex || {})}
      ${mediaServerCard("jellyfin", overview.jellyfin || {})}
    </div>
    <div class="dash-grid mt-2">
      <section class="panel">
        <div class="panel-head"><div class="panel-title">${icon("wand")} Name cleanup preview</div></div>
        <div class="panel-body">
          <div class="info-box">${icon("wand")}<div>
            Find episodes whose titles are generic (<span class="code-inline">Episode 1121</span>) or
            still full filenames, review the suggested YouTube titles, edit them if needed, and
            apply the changes directly to the media server database.
          </div></div>
          <div class="row mt-2 row-wrap">
            <button class="btn btn-sm btn-primary" data-action="media-review-names" data-server="plex">${icon("server")}Review Plex names</button>
            <button class="btn btn-sm btn-primary" data-action="media-review-names" data-server="jellyfin">${icon("server")}Review Jellyfin names</button>
          </div>
        </div>
      </section>
      <section class="panel">
        <div class="panel-head"><div class="panel-title">${icon("database")} Storage</div></div>
        <div class="panel-body">
          <dl class="kv">
            <dt>Download path</dt><dd class="mono">${esc(overview.download_dir || "—")}</dd>
            <dt>Free space</dt><dd>${disk ? `${fmtBytes(disk.free)} of ${fmtBytes(disk.total)}` : "—"}</dd>
            <dt>Last media scan</dt><dd>${scan ? fmtDateTime(scan) : "Never"}</dd>
          </dl>
          ${disk ? `<div class="disk-bar mt-2"><div style="width:${disk.percent}%"></div></div>` : ""}
          <div class="row mt-2">
            <button class="btn btn-sm" data-action="media-scan-all">${icon("refresh")}Rescan both</button>
            <button class="btn btn-sm btn-ghost" data-action="media-refresh">${icon("refresh")}Refresh info</button>
          </div>
        </div>
      </section>
    </div>`;
}

function renderMediaServers() {
  const page = state.mediaPage;
  const tabs = [
    ["overview", "Overview"],
    ["naming", "Name Cleanup"],
  ];
  return `
    <div class="tabs-yt">
      ${tabs.map(([key, label]) => `<button data-action="media-tab" data-tab="${key}" class="${page.tab === key ? "active" : ""}">${label}</button>`).join("")}
      <div class="spacer"></div>
      <span class="hint" style="align-self:center;padding-right:12px">${page.tab === "overview" ? "Server health and selected libraries" : "Approve or edit titles before applying"}</span>
    </div>
    <div id="media-page-body">${page.tab === "overview" ? mediaOverviewHtml() : mediaNamingHtml()}</div>`;
}

function namingStatusBadge(item) {
  if (item.status === "needs_update") return badge("needs update", "badge-warn");
  if (item.status === "no_proposal") return badge("no suggestion", "badge-muted");
  return badge("ok", "badge-success");
}

function namingItemRow(item) {
  const naming = state.mediaPage.naming;
  const edited = Object.prototype.hasOwnProperty.call(naming.edits, item.id);
  const value = edited ? naming.edits[item.id] : item.proposed_title || "";
  const checked = naming.selected.has(item.id);
  const context = [];
  if (item.show) context.push(item.show);
  if (item.season != null || item.episode != null) {
    context.push(`S${item.season ?? "?"}E${item.episode ?? "?"}`);
  }
  context.push(item.filename);
  return `
    <div class="name-row ${item.needs_update ? "needs" : ""}" data-id="${esc(item.id)}">
      <input type="checkbox" class="name-select" data-id="${esc(item.id)}" ${checked ? "checked" : ""}>
      <div class="name-current">
        <div class="name-label">CURRENT</div>
        <div class="name-current-title">${esc(item.current_title || "(empty)")}</div>
        <div class="name-context">${esc(context.join(" · "))}</div>
      </div>
      <div class="name-edit">
        <div class="name-label">SUGGESTED</div>
        <input type="text" class="name-input" data-id="${esc(item.id)}" value="${esc(value)}" placeholder="Edit title...">
        ${item.reason ? `<div class="name-context">${esc(item.reason)}</div>` : ""}
      </div>
      <div class="name-status">${namingStatusBadge(item)}</div>
    </div>`;
}

function namingPagerHtml() {
  const naming = state.mediaPage.naming;
  const data = naming.data;
  if (!data) return "";
  const page = Math.floor(naming.offset / naming.limit) + 1;
  const pages = Math.max(1, Math.ceil(data.matched / naming.limit));
  const start = data.matched ? naming.offset + 1 : 0;
  const end = Math.min(naming.offset + naming.limit, data.matched);
  return `
    <div class="naming-pager">
      <span class="hint">Showing ${start}–${end} of ${fmtNumber(data.matched)}</span>
      <div class="spacer"></div>
      <button class="btn btn-sm btn-ghost" data-action="media-naming-page" data-offset="0" ${page <= 1 ? "disabled" : ""}>First</button>
      <button class="btn btn-sm" data-action="media-naming-page" data-offset="${Math.max(0, naming.offset - naming.limit)}" ${page <= 1 ? "disabled" : ""}>Prev</button>
      <span class="chip">Page ${page} / ${pages}</span>
      <button class="btn btn-sm" data-action="media-naming-page" data-offset="${naming.offset + naming.limit}" ${page >= pages ? "disabled" : ""}>Next</button>
      <button class="btn btn-sm btn-ghost" data-action="media-naming-page" data-offset="${(pages - 1) * naming.limit}" ${page >= pages ? "disabled" : ""}>Last</button>
    </div>`;
}

function mediaNamingHtml() {
  const naming = state.mediaPage.naming;
  const data = naming.data;
  const selected = naming.selected.size;
  return `
    <section class="panel">
      <div class="panel-head">
        <div class="panel-title">${icon("wand")} YouTube title cleanup</div>
        ${data ? badge(`${fmtNumber(data.total)} total`, "badge-muted") : ""}
        ${data ? badge(`${fmtNumber(data.needs_update)} need update`, "badge-warn") : ""}
        <div class="spacer"></div>
        <button class="btn btn-sm" data-action="media-naming-reload">${icon("refresh")}Reload</button>
      </div>
      <div class="panel-body">
        <div class="naming-toolbar">
          <div class="tabs">
            <button data-action="media-naming-server" data-server="plex" class="${naming.server === "plex" ? "active" : ""}">${icon("server")}Plex</button>
            <button data-action="media-naming-server" data-server="jellyfin" class="${naming.server === "jellyfin" ? "active" : ""}">${icon("server")}Jellyfin</button>
          </div>
          <div class="tabs">
            <button data-action="media-naming-filter" data-filter="needs" class="${naming.filter === "needs" ? "active" : ""}">Needs update</button>
            <button data-action="media-naming-filter" data-filter="all" class="${naming.filter === "all" ? "active" : ""}">All</button>
          </div>
          <form data-form="media-naming-search" class="naming-search">
            <input type="text" name="query" value="${esc(naming.query)}" placeholder="Search title, channel or file…" autocomplete="off">
            <button class="btn btn-sm" type="submit">${icon("search")}Search</button>
          </form>
          <select id="naming-limit" data-change="media-naming-limit" title="Rows per page">
            ${[25, 50, 100, 250].map((n) => `<option value="${n}" ${naming.limit === n ? "selected" : ""}>${n} / page</option>`).join("")}
          </select>
        </div>
        ${data && data.libraries && data.libraries.length ? `<div class="row mt-1 row-wrap">${data.libraries.map((lib) => `<span class="chip">${icon("folder")}${esc(lib.title)}</span>`).join("")}</div>` : ""}
        <div id="naming-content" class="mt-2">
          ${
            naming.loading
              ? `<div class="empty"><div class="spinner"></div><h3>Reading ${naming.server === "plex" ? "Plex" : "Jellyfin"} titles…</h3><p>Large libraries can take a few seconds.</p></div>`
              : naming.error
                ? `<div class="warn-box">${icon("alert")}<div>${esc(naming.error)}</div></div>
                   <button class="btn btn-sm mt-2" data-action="media-naming-reload">${icon("refresh")}Try again</button>`
                : !data
                  ? `<div class="empty">${icon("wand")}<h3>Load the title list</h3><p>Read the selected YouTube library and compare the current media-server titles with the original video titles.</p><button class="btn btn-primary" data-action="media-naming-reload">${icon("search")}Load titles</button></div>`
                  : !data.items.length
                    ? emptyState("check", naming.filter === "needs" ? "No title problems found" : "No items found", naming.filter === "needs" ? "Every item already has a clean title." : "Try a different server or search.")
                    : `
                      <div class="naming-actions">
                        <button class="btn btn-sm" data-action="media-naming-select-page">Select all on page</button>
                        <button class="btn btn-sm btn-ghost" data-action="media-naming-clear">Clear selection</button>
                        <span class="chip" id="naming-selected-count">${selected} selected</span>
                        <div class="spacer"></div>
                        <button class="btn btn-sm btn-primary" data-action="media-naming-apply" ${selected ? "" : "disabled"}>${icon("check")}Apply ${selected || ""} selected</button>
                      </div>
                      <div class="naming-list">${data.items.map(namingItemRow).join("")}</div>
                      ${namingPagerHtml()}
                    `
          }
        </div>
      </div>
    </section>`;
}

function updateNamingSelectionUi() {
  const naming = state.mediaPage.naming;
  const count = naming.selected.size;
  const chip = document.getElementById("naming-selected-count");
  if (chip) chip.textContent = `${count} selected`;
  const button = document.querySelector('[data-action="media-naming-apply"]');
  if (button) {
    button.disabled = count === 0;
    button.innerHTML = `${icon("check")}Apply ${count || ""} selected`;
  }
}

async function loadMediaNaming(force = false) {
  const naming = state.mediaPage.naming;
  if (naming.loading) return;
  naming.loading = true;
  naming.error = "";
  if (state.route === "media") renderPage();
  try {
    const params = new URLSearchParams({
      server: naming.server,
      filter: naming.filter,
      q: naming.query,
      offset: String(naming.offset),
      limit: String(naming.limit),
      refresh: force ? "true" : "false",
    });
    naming.data = await api(`/api/media/naming?${params.toString()}`, { timeout: 120000 });
    naming.selected = new Set();
    naming.edits = {};
  } catch (error) {
    naming.error = error.message;
    naming.data = null;
  } finally {
    naming.loading = false;
    if (state.route === "media") renderPage();
  }
}

async function applyMediaNaming(button) {
  const naming = state.mediaPage.naming;
  if (!naming.data || !naming.selected.size) {
    toast("Select at least one title", "warn");
    return;
  }
  const items = naming.data.items
    .filter((item) => naming.selected.has(item.id))
    .map((item) => ({
      id: item.id,
      title: Object.prototype.hasOwnProperty.call(naming.edits, item.id)
        ? naming.edits[item.id]
        : item.proposed_title,
    }))
    .filter((item) => String(item.title || "").trim());
  if (!items.length) {
    toast("The selected titles are empty", "warn");
    return;
  }
  if (!window.confirm(`Rename ${items.length} ${naming.server === "plex" ? "Plex" : "Jellyfin"} item(s)?`)) {
    return;
  }
  await withBusy(button, async () => {
    const result = await api("/api/media/naming/apply", {
      method: "POST",
      body: { server: naming.server, items },
      timeout: 180000,
    });
    if (result.failed > 0) {
      toast(`Renamed ${result.updated}; ${result.failed} failed`, "warn", 8000);
      const failures = (result.results || []).filter((row) => !row.ok).slice(0, 20);
      showResultModal(
        "Some titles could not be renamed",
        `<pre class="log">${esc(failures.map((row) => `${row.id}: ${row.error}`).join("\n"))}</pre>`
      );
    } else {
      toast(`Renamed ${result.updated} item(s)`, "success");
    }
    naming.offset = 0;
    naming.selected = new Set();
    naming.edits = {};
    await loadMediaNaming(true);
  });
}

async function mediaTestSaved(server, button) {
  await withBusy(button, async () => {
    try {
      const result = await api("/api/media/test", {
        method: "POST",
        body: { server },
        timeout: 30000,
      });
      toast(
        `${result.server || server} connected${result.version ? ` (v${result.version})` : ""}`,
        "success"
      );
      await loadMediaOverview(true);
      if (state.route === "media") renderPage();
    } catch (error) {
      toast(error.message, "error");
    }
  });
}

// ---------------------------------------------------------------------------
// Archive
// ---------------------------------------------------------------------------

const ARCHIVE_SORTS = [
  ["date_desc", "Upload date (newest first)"],
  ["date_asc", "Upload date (oldest first)"],
  ["creator_asc", "Creator (A–Z)"],
  ["creator_desc", "Creator (Z–A)"],
  ["title_asc", "Title (A–Z)"],
  ["recent", "Recently added to archive"],
  ["id_asc", "Video ID"],
];

function archiveDate(value) {
  if (!value || String(value).length !== 8) return "—";
  const text = String(value);
  return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
}

function archiveIndexBannerHtml() {
  const page = state.archivePage;
  const stats = page.stats || {};
  const status = page.indexStatus || {};
  if (status.running) {
    const total = Number(status.total) || 0;
    const processed = Number(status.processed) || 0;
    const pct = total ? Math.min(100, (processed / total) * 100) : 0;
    return `
      <div class="panel archive-index-banner">
        <div class="panel-body tight">
          <div class="row">
            <div class="spinner sm"></div>
            <strong>${status.paused ? "Metadata index paused" : "Building metadata index"}</strong>
            <span class="hint">${fmtNumber(processed)} / ${fmtNumber(total)} processed${status.failed ? ` · ${fmtNumber(status.failed)} failed` : ""}</span>
            <div class="spacer"></div>
            ${
              status.paused
                ? `<button class="btn btn-sm btn-primary" data-action="archive-index-resume">Resume</button>`
                : `<button class="btn btn-sm" data-action="archive-index-pause">Pause</button>`
            }
          </div>
          <div class="job-progress mt-2"><div style="width:${pct}%"></div></div>
          <div class="hint mt-1">${esc(status.current || "Fetching titles, creators and upload dates. Results are cached in the database.")}</div>
        </div>
      </div>`;
  }
  if ((stats.pending || 0) > 0) {
    return `
      <div class="info-box archive-index-banner">
        ${icon("archive")}
        <div class="grow">
          <strong>${fmtNumber(stats.pending)} videos need metadata.</strong>
          Build the index once to enable creator, date and title sorting. The scan runs
          in the background, is rate-limited, and its results are cached permanently.
        </div>
        <button class="btn btn-sm btn-primary" data-action="archive-index-start">${icon("search")}Build metadata index</button>
      </div>`;
  }
  if ((stats.failed || 0) > 0) {
    return `
      <div class="warn-box archive-index-banner">
        ${icon("alert")}
        <div class="grow">${fmtNumber(stats.failed)} entries failed metadata lookup. You can retry them.</div>
        <button class="btn btn-sm" data-action="archive-index-retry">${icon("refresh")}Retry failed</button>
      </div>`;
  }
  if ((stats.indexed || 0) > 0) {
    return `<div class="success-box archive-index-banner">${icon("check")}<div>Metadata index complete. Metadata is cached and only new archive entries need indexing.</div></div>`;
  }
  return "";
}

function refreshArchiveIndexBanner() {
  const el = document.getElementById("archive-index-banner");
  if (el) el.innerHTML = archiveIndexBannerHtml();
}

function archiveRowsHtml() {
  const page = state.archivePage;
  if (!page.items.length) {
    if (page.loading) {
      return `<div class="empty"><div class="spinner"></div><h3>Reading archive…</h3><p>Syncing the archive index.</p></div>`;
    }
    if (page.error) {
      return `<div class="warn-box">${icon("alert")}<div>${esc(page.error)}</div></div>`;
    }
    return emptyState(
      "archive",
      page.channel || page.query ? "No matching archive entries" : "Archive is empty",
      page.channel || page.query
        ? "Try clearing the creator filter or search."
        : "Videos are added to the archive as they are downloaded."
    );
  }
  return `<div class="archive-list">${page.items.map(archiveRowHtml).join("")}</div>`;
}

function archiveRowHtml(item) {
  const page = state.archivePage;
  const checked = page.selected.has(item.video_id);
  const thumb = safeUrl(item.thumbnail);
  const inLibrary = !!item.filepath;
  const channel = item.channel_name
    ? `<button class="archive-channel-link" data-action="archive-filter-channel" data-channel="${esc(item.channel_name)}">${esc(item.channel_name)}</button>`
    : `<span class="muted">Unknown creator</span>`;
  const statusBadge =
    item.metadata_status === "pending"
      ? badge("metadata pending", "badge-warn")
      : item.metadata_status === "failed"
        ? `<span title="${esc(item.metadata_error || "")}">${badge("metadata failed", "badge-danger")}</span>`
        : "";
  const fileChip = inLibrary
    ? `<span class="archive-status-chip in-library">In library</span>`
    : `<span class="archive-status-chip not-downloaded">Not downloaded</span>`;
  return `
    <div class="archive-row ${inLibrary ? "in-library" : "not-downloaded"}" data-id="${esc(item.video_id)}">
      <input type="checkbox" class="archive-select" data-id="${esc(item.video_id)}" ${checked ? "checked" : ""}>
      <div class="archive-thumb">
        ${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : icon("play")}
      </div>
      <div class="archive-main">
        <div class="archive-title">${esc(item.title || `Video ${item.video_id}`)}</div>
        <div class="archive-meta">
          ${channel}
          <span class="sep-dot"></span>
          <span>${archiveDate(item.upload_date)}</span>
          ${item.duration_text ? `<span class="sep-dot"></span><span>${esc(item.duration_text)}</span>` : ""}
          <span class="sep-dot"></span>
          ${fileChip}
          ${statusBadge ? `<span class="sep-dot"></span>${statusBadge}` : ""}
        </div>
        ${item.filepath ? `<div class="archive-file mono" title="${esc(item.filepath)}">${esc(item.filepath)}</div>` : `<div class="archive-file mono">${esc(item.video_id)}</div>`}
      </div>
      <div class="archive-actions">
        <button class="btn btn-sm ${inLibrary ? "btn-ghost" : "btn-primary"}" data-action="archive-redownload-row" data-id="${esc(item.video_id)}">${icon("downloads")}${inLibrary ? "Re-download" : "Download"}</button>
        <button class="btn btn-sm btn-icon" data-action="archive-remove-row" data-id="${esc(item.video_id)}" title="Remove from archive">${icon("trash")}</button>
      </div>
    </div>`;
}
function archivePagerHtml() {
  const page = state.archivePage;
  const pages = Math.max(1, Math.ceil(page.matched / page.limit));
  const current = Math.floor(page.offset / page.limit) + 1;
  const start = page.matched ? page.offset + 1 : 0;
  const end = Math.min(page.offset + page.limit, page.matched);
  const numbers = [];
  for (let n = Math.max(1, current - 2); n <= Math.min(pages, current + 2); n += 1) numbers.push(n);
  return `
    <div class="yt-pager mt-2">
      <span class="hint">Showing ${start}–${end} of ${fmtNumber(page.matched)}</span>
      <div class="spacer"></div>
      <button data-action="archive-page" data-offset="${Math.max(0, page.offset - page.limit)}" ${current <= 1 ? "disabled" : ""}>‹ Prev</button>
      ${numbers.map((n) => `<button class="${n === current ? "active" : ""}" data-action="archive-page" data-offset="${(n - 1) * page.limit}">${n}</button>`).join("")}
      <button data-action="archive-page" data-offset="${page.offset + page.limit}" ${current >= pages ? "disabled" : ""}>Next ›</button>
    </div>`;
}
function updateArchiveSelectionUi() {
  const page = state.archivePage;
  const count = page.selected.size;
  const bar = document.getElementById("archive-bulkbar");
  if (bar) {
    bar.innerHTML = count
      ? `<button class="btn btn-sm" data-action="archive-select-page">Select all on page</button><button class="btn btn-sm btn-ghost" data-action="archive-clear-selection">Clear selection</button><span class="chip" id="archive-selected-count">${count} selected</span><div class="spacer"></div><button class="btn btn-sm" data-action="archive-redownload-selected">${icon("downloads")}Re-download selected</button><button class="btn btn-sm btn-danger" data-action="archive-remove-selected">${icon("trash")}Delete from archive</button>`
      : `<button class="btn btn-sm" data-action="archive-select-page">Select all on page</button><span class="hint">Select rows for bulk actions</span>`;
  }
}

function renderArchive() {
  const page = state.archivePage;
  const stats = page.stats || {};
  const selected = page.selected.size;
  const channelCount = page.matched;
  const channelName = page.channel;
  return `
    <div id="archive-index-banner" class="mt-2">${archiveIndexBannerHtml()}</div>
    <section class="panel mt-2">
      <div class="panel-head" data-tour="archive-panel">
        <div class="panel-title">${icon("archive")} Archive</div>
        ${stats.total ? badge(`${fmtNumber(stats.total)} entries`, "badge-muted") : ""}
        <div class="spacer"></div>
        <button class="btn btn-sm btn-ghost" data-action="archive-refresh">${icon("refresh")}Reload</button>
      </div>
      <div class="panel-body">
        <div class="archive-toolbar">
          <form data-form="archive-search" class="naming-search">
            <input type="text" name="query" value="${esc(page.query)}" placeholder="Search title, creator or video ID…" autocomplete="off">
            <button class="btn btn-sm" type="submit">${icon("search")}Search</button>
          </form>
          <select data-change="archive-channel-filter" title="Filter by creator">
            <option value="">All creators</option>
            ${(page.channels || []).map((creator) => `<option value="${esc(creator.name)}" ${page.channel === creator.name ? "selected" : ""}>${esc(creator.name)} (${creator.count})</option>`).join("")}
          </select>
          <select data-change="archive-sort" title="Sort archive">
            ${ARCHIVE_SORTS.map(([value, label]) => `<option value="${value}" ${page.sort === value ? "selected" : ""}>${esc(label)}</option>`).join("")}
          </select>
          <select data-change="archive-limit" title="Rows per page">
            ${[25, 50, 100, 250].map((n) => `<option value="${n}" ${page.limit === n ? "selected" : ""}>${n} / page</option>`).join("")}
          </select>
        </div>
        ${
          channelName
            ? `<div class="archive-channel-bar">
                <span class="chip">${icon("channels")}Creator: ${esc(channelName)} (${fmtNumber(channelCount)})</span>
                <button class="btn btn-sm btn-ghost" data-action="archive-clear-channel">Clear filter</button>
                <div class="spacer"></div>
                <button class="btn btn-sm" data-action="archive-redownload-channel">${icon("downloads")}Redownload all</button>
                <button class="btn btn-sm btn-danger" data-action="archive-remove-channel">${icon("trash")}Remove all from archive</button>
              </div>`
            : ""
        }
        <div class="archive-bulkbar" id="archive-bulkbar">
          <button class="btn btn-sm" data-action="archive-select-page">Select all on page</button>
          ${selected ? `<button class="btn btn-sm btn-ghost" data-action="archive-clear-selection">Clear selection</button><span class="chip" id="archive-selected-count">${selected} selected</span><div class="spacer"></div><button class="btn btn-sm" data-action="archive-redownload-selected">${icon("downloads")}Re-download selected</button><button class="btn btn-sm btn-danger" data-action="archive-remove-selected">${icon("trash")}Delete from archive</button>` : `<span class="hint">Select rows for bulk actions</span>`}
        </div>
        <div id="archive-list" class="mt-2">${archiveRowsHtml()}</div>
        ${archivePagerHtml()}
        <div class="hint mt-2">
          Removing an entry only removes it from the yt-dlp archive. Media files are never deleted.
          Redownload queues a forced download and leaves the archive entry in place.
        </div>
      </div>
    </section>`;
}

function archiveCacheKey() {
  const page = state.archivePage;
  return [page.query, page.channel, page.sort, page.offset, page.limit].join("|");
}

async function loadArchive(force = false) {
  const page = state.archivePage;
  const key = archiveCacheKey();
  if (!force && page.cache.has(key)) {
    const data = page.cache.get(key);
    page.items = data.items || [];
    page.stats = data.stats || null;
    page.channels = data.channels || [];
    page.matchingIds = data.matching_ids || [];
    page.matched = data.matched || 0;
    page.indexStatus = data.index_status || page.indexStatus;
    page.selected = new Set();
    page.loading = false;
    page.error = "";
    if (state.route === "archive") renderPage();
    return;
  }
  if (force) page.cache.clear();
  if (page.loading) return;
  page.loading = true;
  page.error = "";
  if (state.route === "archive") renderPage();
  try {
    const params = new URLSearchParams({
      query: page.query,
      channel: page.channel,
      sort: page.sort,
      offset: String(page.offset),
      limit: String(page.limit),
    });
    const data = await api(`/api/archive?${params.toString()}`, { timeout: 120000 });
    page.items = data.items || [];
    page.stats = data.stats || null;
    page.channels = data.channels || [];
    page.matchingIds = data.matching_ids || [];
    page.matched = data.matched || 0;
    page.indexStatus = data.index_status || page.indexStatus;
    page.selected = new Set();
    page.cache.set(key, data);
  } catch (error) {
    page.error = error.message;
    page.items = [];
  } finally {
    page.loading = false;
    if (state.route === "archive") renderPage();
  }
}

async function archiveMatchingIds() {
  const page = state.archivePage;
  const params = new URLSearchParams({
    query: page.query,
    channel: page.channel,
    sort: page.sort,
    offset: "0",
    limit: "1",
    include_ids: "true",
  });
  const data = await api(`/api/archive?${params.toString()}`, { timeout: 120000 });
  return data.matching_ids || [];
}

async function loadArchiveIndexStatus() {
  const page = state.archivePage;
  try {
    const status = await api("/api/archive/index/status", { timeout: 30000 });
    const wasRunning = !!page.indexStatus?.running;
    page.indexStatus = status;
    if (wasRunning && !status.running) {
      state.archivePage.cache.clear();
      await loadArchive();
    } else if (state.route === "archive") {
      if (page.stats) {
        page.stats.indexed = status.indexed ?? page.stats.indexed;
        page.stats.pending = status.pending ?? page.stats.pending;
        page.stats.failed = status.failed_total ?? page.stats.failed;
      }
      refreshArchiveIndexBanner();
    }
  } catch {
    /* transient */
  }
}

async function archiveStartIndex(button, retryFailed = false) {
  await withBusy(button, async () => {
    const status = await api("/api/archive/index/start", {
      method: "POST",
      body: { retry_failed: retryFailed },
      timeout: 30000,
    });
    state.archivePage.indexStatus = status;
    toast(status.message || "Metadata index started", "info");
    renderPage();
  });
}

async function archivePauseResume(button, action) {
  await withBusy(button, async () => {
    const status = await api(`/api/archive/index/${action}`, {
      method: "POST",
      timeout: 30000,
    });
    state.archivePage.indexStatus = status;
    renderPage();
  });
}

function archiveIdsFromSelection() {
  return [...state.archivePage.selected];
}

async function archiveRemove(ids, label) {
  if (!ids.length) {
    toast("No archive entries selected", "warn");
    return;
  }
  if (!window.confirm(`Remove ${ids.length} ${label || "archive entries"} from the archive? Media files will not be deleted.`)) {
    return;
  }
  const response = await api("/api/archive/remove", {
    method: "POST",
    body: { ids },
    timeout: 120000,
  });
  toast(`Removed ${response.removed} archive entr${response.removed === 1 ? "y" : "ies"}`, "success");
  state.archivePage.selected = new Set();
  state.archivePage.cache.clear();
  await loadArchive();
}

async function archiveRedownload(ids, label) {
  if (!ids.length) {
    toast("No archive entries selected", "warn");
    return;
  }
  if (!window.confirm(`Queue forced redownloads for ${ids.length} ${label || "videos"}? This can be a large download.`)) {
    return;
  }
  const response = await api("/api/archive/redownload", {
    method: "POST",
    body: { ids },
    timeout: 120000,
  });
  let message = `Queued ${response.queued} redownload${response.queued === 1 ? "" : "s"}`;
  if (response.skipped) message += `; skipped ${response.skipped} already active`;
  toast(message, "success", 8000);
  state.archivePage.selected = new Set();
  updateArchiveSelectionUi();
}

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

const LIBRARY_SORTS = [
  ["missing", "Missing IDs / info"],
  ["recent", "Newest uploads"],
  ["recent_asc", "Oldest uploads"],
  ["title", "Title A–Z"],
  ["title_desc", "Title Z–A"],
  ["channel", "Channel A–Z"],
  ["channel_desc", "Channel Z–A"],
];

const LIBRARY_CHANNEL_SORTS = [
  ["missing", "Missing IDs / info"],
  ["recent", "Newest uploads"],
  ["recent_asc", "Oldest uploads"],
  ["title", "Title A–Z"],
  ["title_desc", "Title Z–A"],
];

function libraryDate(value) {
  if (!value || String(value).length !== 8) return "";
  const text = String(value);
  return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
}

function libraryFileStem(item) {
  return String(item.filename || "").replace(/\.[^.]+$/, "");
}

function libraryStatsHtml() {
  const stats = state.libraryPage.stats || {};
  return `
    <div class="stat-chip">${icon("library")}<strong>${fmtNumber(stats.videos || 0)}</strong><span>videos</span></div>
    <div class="stat-chip">${icon("channels")}<strong>${fmtNumber(stats.channels || 0)}</strong><span>channels</span></div>
    <div class="stat-chip">${icon("database")}<strong>${fmtBytes(stats.total_size || 0)}</strong><span>size</span></div>
    <div class="stat-chip">${icon("check")}<strong>${fmtNumber(stats.logged || 0)}</strong><span>info logged</span></div>`;
}
function libraryThumbUrl(value) {
  const text = String(value || "");
  return /^(https?:\/\/|\/api\/)/i.test(text) ? text : "";
}

function libraryThumbHtml(item) {
  const url = libraryThumbUrl(item.thumbnail_url);
  return `
    <div class="library-thumb">
      ${icon("play")}
      ${url ? `<img src="${esc(url)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}
      ${item.duration_text ? `<span class="library-duration">${esc(item.duration_text)}</span>` : ""}
      ${!item.exists ? `<span class="library-missing">missing file</span>` : ""}
    </div>`;
}

function libraryIdChipHtml(item) {
  if (item.video_id) return "";
  const status = item.id_status || "unidentified";
  const label =
    status === "not_found"
      ? "ID not found"
      : status === "error"
        ? "ID error"
        : "no ID";
  const title =
    item.id_error ||
    (status === "not_found"
      ? "Automatic matching could not find a confident YouTube match"
      : "No YouTube video ID has been assigned");
  return `<button class="library-id-chip ${esc(status)}" data-action="library-identify" data-id="${esc(item.key)}" title="${esc(title)}">${icon("wand")}${esc(label)}</button>`;
}

function libraryBulkActionsHtml() {
  const count = state.libraryPage.selected.size;
  if (!count) return "";
  return `
    <select class="library-bulk-actions" data-change="library-bulk-action" title="Actions for selected videos">
      <option value="">Actions (${count} selected)</option>
      <option value="redownload">Re-download selected</option>
      <option value="delete">Delete selected</option>
      <option value="clear">Clear selection</option>
    </select>`;
}

function toggleLibrarySelection(key, shiftKey = false) {
  const page = state.libraryPage;
  if (!key) return;
  if (shiftKey && page.lastSelectedKey) {
    const keys = $$(".library-card[data-id], .library-list-row[data-id]").map((node) => node.dataset.id);
    const from = keys.indexOf(page.lastSelectedKey);
    const to = keys.indexOf(key);
    if (from >= 0 && to >= 0) {
      const start = Math.min(from, to);
      const end = Math.max(from, to);
      for (let index = start; index <= end; index += 1) {
        page.selected.add(keys[index]);
      }
      page.lastSelectedKey = key;
      updateLibrarySelectionUi();
      return;
    }
  }
  if (page.selected.has(key)) page.selected.delete(key);
  else {
    page.selected.add(key);
    page.lastSelectedKey = key;
  }
  updateLibrarySelectionUi();
}

function updateLibrarySelectionUi() {
  const page = state.libraryPage;
  const container = document.getElementById("library-selection-toolbar");
  if (container) {
    container.innerHTML = page.selected.size
      ? `<div class="library-selection-toolbar"><strong>${page.selected.size} selected</strong><button class="btn btn-sm btn-danger" data-action="library-bulk-delete">${icon("trash")}Delete selected</button><button class="btn btn-sm btn-ghost" data-action="library-clear-selection">Clear selection</button></div>`
      : "";
  }
  const toolbar = document.querySelector(".library-toolbar");
  if (toolbar) toolbar.style.opacity = page.selected.size ? "0.5" : "";
  $$(".library-card[data-id], .library-list-row[data-id]").forEach((card) => {
    const selected = page.selected.has(card.dataset.id);
    card.classList.toggle("selected", selected);
    const dot = card.querySelector(".library-select-dot");
    if (dot) {
      dot.classList.toggle("selected", selected);
      dot.setAttribute("aria-pressed", selected ? "true" : "false");
      dot.title = selected ? "Deselect video" : "Select video";
      dot.innerHTML = selected ? icon("check") : "";
    }
  });
}

function libraryVideoCard(item) {
  const page = state.libraryPage;
  const selected = page.selected.has(item.key);
  const channel = item.channel_name
    ? `<button class="library-channel-link" data-action="library-open-channel" data-channel="${esc(item.channel_name)}">${esc(item.channel_name)}</button>`
    : `<span class="muted">Unknown creator</span>`;
  const upload = libraryDate(item.upload_date);
  return `
    <article class="library-card ${selected ? "selected" : ""}" data-action="library-card-click" data-id="${esc(item.key)}">
      <div class="library-thumb-wrap">
        ${libraryThumbHtml(item)}
        <button class="library-select-dot ${selected ? "selected" : ""}" data-action="library-select" data-id="${esc(item.key)}" title="${selected ? "Deselect video" : "Select video"}" aria-pressed="${selected ? "true" : "false"}">${selected ? icon("check") : ""}</button>
        <div class="library-card-actions">
          <button class="btn btn-sm btn-ghost btn-icon" data-action="library-edit" data-id="${esc(item.key)}" title="Rename">${icon("edit")}</button>
          <button class="btn btn-sm btn-ghost btn-icon" data-action="library-delete" data-id="${esc(item.key)}" title="Delete video">${icon("trash")}</button>
        </div>
      </div>
      <div class="library-card-body">
        <div class="library-card-title" title="${esc(item.title)}">${esc(item.title)}</div>
        <div class="library-card-meta">
          ${channel}
          <span class="sep-dot"></span>
          <span>${upload || relTime(item.added_at)}</span>
          ${item.duration_text ? `<span class="sep-dot"></span><span>${esc(item.duration_text)}</span>` : ""}
        </div>
        <div class="library-card-sub">
          <span>${fmtBytes(item.size || 0)}</span>
          <span class="sep-dot"></span>
          <span class="mono">${esc(item.id_label || item.video_id || "local file")}</span>
          ${libraryIdChipHtml(item)}
        </div>
      </div>
    </article>`;
}

function libraryListRow(item) {
  const page = state.libraryPage;
  const selected = page.selected.has(item.key);
  const thumb = libraryThumbUrl(item.thumbnail_url);
  return `
    <article class="library-list-row ${selected ? "selected" : ""}" data-action="library-card-click" data-id="${esc(item.key)}">
      <button class="library-select-dot ${selected ? "selected" : ""}" data-action="library-select" data-id="${esc(item.key)}" title="${selected ? "Deselect video" : "Select video"}" aria-pressed="${selected ? "true" : "false"}">${selected ? icon("check") : ""}</button>
      <div class="library-thumb">${icon("play")}${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}</div>
      <div class="min-w-0">
        <div class="library-list-title">${esc(item.title)}</div>
        <div class="library-list-meta">${esc(item.channel_name)} · ${libraryDate(item.upload_date) || relTime(item.added_at)}</div>
        <div class="library-list-path" title="${esc(item.filepath)}">${esc(item.filepath)}</div>
      </div>
      <div class="library-list-meta">${esc(item.duration_text || "")}</div>
      <div class="library-list-meta">${fmtBytes(item.size || 0)}</div>
      <div class="row">
        <button class="btn btn-sm btn-icon" data-action="library-edit" data-id="${esc(item.key)}" title="Rename">${icon("edit")}</button>
        <button class="btn btn-sm btn-icon" data-action="library-delete" data-id="${esc(item.key)}" title="Delete">${icon("trash")}</button>
      </div>
    </article>`;
}

function libraryChannelCard(channel) {
  const thumb = libraryThumbUrl(channel.thumbnail);
  return `
    <article class="library-channel-card" data-action="library-open-channel" data-channel="${esc(channel.name)}">
      <div class="library-channel-avatar">
        ${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : icon("channels")}
      </div>
      <div class="library-channel-info">
        <div class="library-channel-name">${esc(channel.name)}</div>
        <div class="library-channel-meta">${fmtNumber(channel.count)} video${channel.count === 1 ? "" : "s"} · ${fmtBytes(channel.total_size || 0)}${channel.latest_added ? ` · last ${relTime(channel.latest_added)}` : ""}</div>
      </div>
      ${icon("chevron-right")}
    </article>`;
}

function libraryPagerHtml() {
  const page = state.libraryPage;
  if (!page.matched) return "";
  const pages = Math.max(1, Math.ceil(page.matched / page.limit));
  const current = Math.floor(page.offset / page.limit) + 1;
  const start = page.offset + 1;
  const end = Math.min(page.offset + page.limit, page.matched);
  return `
    <div class="naming-pager">
      <span class="hint">Showing ${start}–${end} of ${fmtNumber(page.matched)}</span>
      <div class="spacer"></div>
      <button class="btn btn-sm btn-ghost" data-action="library-page" data-offset="0" ${current <= 1 ? "disabled" : ""}>First</button>
      <button class="btn btn-sm" data-action="library-page" data-offset="${Math.max(0, page.offset - page.limit)}" ${current <= 1 ? "disabled" : ""}>Prev</button>
      <span class="chip">Page ${current} / ${pages}</span>
      <button class="btn btn-sm" data-action="library-page" data-offset="${page.offset + page.limit}" ${current >= pages ? "disabled" : ""}>Next</button>
      <button class="btn btn-sm btn-ghost" data-action="library-page" data-offset="${(pages - 1) * page.limit}" ${current >= pages ? "disabled" : ""}>Last</button>
    </div>`;
}

function libraryChannelHeaderHtml() {
  const page = state.libraryPage;
  const channel = page.channels.find((entry) => entry.name === page.channel);
  const thumb = libraryThumbUrl(channel?.thumbnail);
  return `
    <section class="library-channel-head">
      <button class="btn btn-sm btn-ghost" data-action="library-back">${icon("arrow-left")}All channels</button>
      <div class="library-channel-banner">
        <div class="library-channel-avatar large">
          ${thumb ? `<img src="${esc(thumb)}" alt="" referrerpolicy="no-referrer">` : icon("channels")}
        </div>
        <div class="grow">
          <h2>${esc(page.channel)}</h2>
          <div class="hint">${fmtNumber(channel?.count || page.matched)} video${(channel?.count || page.matched) === 1 ? "" : "s"} · ${fmtBytes(channel?.total_size || 0)}</div>
        </div>
        <button class="btn btn-sm" data-action="library-clear-channel">${icon("x")}Clear filter</button>
      </div>
    </section>`;
}

function libraryIdentifyBannerHtml() {
  const status = state.libraryPage.identifyStatus || {};
  if (!status.running) return "";
  const total = Number(status.total) || 0;
  const processed = Number(status.processed) || 0;
  const pct = total ? Math.min(100, (processed / total) * 100) : 0;
  const gathering = status.mode === "metadata";
  const label = gathering ? "Gathering video info" : "Scanning video IDs and info";
  return `
    <div class="panel archive-index-banner">
      <div class="panel-body tight">
        <div class="row">
          <div class="spinner sm"></div>
          <strong>${status.paused ? `${label} paused` : label}</strong>
          <span class="hint">${fmtNumber(processed)} / ${fmtNumber(total)} processed · ${fmtNumber(status.matched || 0)} new IDs · ${fmtNumber(status.logged || 0)} logged · ${fmtNumber(status.not_found || 0)} not found${status.incomplete ? ` · ${fmtNumber(status.incomplete)} incomplete` : ""}${status.failed ? ` · ${fmtNumber(status.failed)} errors` : ""}</span>
          <div class="spacer"></div>
          ${
            status.paused
              ? `<button class="btn btn-sm btn-primary" data-action="library-identify-resume">Resume</button>`
              : `<button class="btn btn-sm" data-action="library-identify-pause">Pause</button>`
          }
          <button class="btn btn-sm btn-ghost" data-action="library-identify-stop">Stop</button>
        </div>
        <div class="job-progress mt-2"><div style="width:${pct}%"></div></div>
        <div class="hint mt-1">${esc(status.current || status.message || "Searching YouTube for matching titles and channels.")}</div>
      </div>
    </div>`;
}

function refreshLibraryIdentifyBanner() {
  const el = document.getElementById("library-identify-banner");
  if (el) el.innerHTML = libraryIdentifyBannerHtml();
}

async function loadLibraryIdentifyStatus() {
  const page = state.libraryPage;
  try {
    const status = await api("/api/library/identify/status", { timeout: 30000 });
    const wasRunning = !!page.identifyStatus?.running;
    page.identifyStatus = status;
    if (wasRunning && !status.running) {
      toast(status.message || "Video ID matching finished", "info", 6000);
      clearLibraryCache();
      await loadLibrary();
    } else if (state.route === "library") {
      refreshLibraryIdentifyBanner();
    }
  } catch {
    /* transient */
  }
}

function secondsText(seconds) {
  const value = Number(seconds) || 0;
  if (value <= 0) return "";
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const secs = Math.floor(value % 60);
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
    : `${minutes}:${String(secs).padStart(2, "0")}`;
}

function librarySearchResultHtml(result, key) {
  const thumb = safeUrl(result.thumbnail);
  const duration = secondsText(result.duration);
  return `
    <div class="library-yt-result">
      <div class="library-yt-thumb">
        ${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : icon("play")}
        ${duration ? `<span class="library-duration">${esc(duration)}</span>` : ""}
      </div>
      <div class="grow library-yt-info">
        <div class="library-yt-title">${esc(result.title || result.video_id)}</div>
        <div class="hint">${esc(result.channel_name || "")}${result.score != null ? ` · ${Math.round(result.score * 100)}% match` : ""}</div>
        <div class="mono hint">${esc(result.video_id)}</div>
      </div>
      <button class="btn btn-sm btn-primary" data-action="library-use-search-result" data-id="${esc(key)}" data-video-id="${esc(result.video_id)}">Use</button>
    </div>`;
}

function libraryRecommendationsHtml(key, recommendations) {
  if (!recommendations || !recommendations.length) return "";
  return `
    <div id="library-recommendations" class="mt-3">
      <div class="field-label">Suggested matches</div>
      <div class="hint mt-1">Automatic matching was not confident enough. Pick the correct video below, or choose none of these to search manually.</div>
      <div class="library-yt-results mt-2">
        ${recommendations.slice(0, 4).map((result) => librarySearchResultHtml(result, key)).join("")}
      </div>
      <div class="row mt-2">
        <button class="btn btn-sm btn-ghost" data-action="library-dismiss-recommendations">${icon("search")}None of these — search manually</button>
      </div>
    </div>`;
}

function openMetadataUpdateConfirmModal(scope, channel, count) {
  const target = scope === "channel" ? "this channel" : "the whole library";
  openModal(`
    <div class="modal">
      <div class="modal-head">
        <div class="panel-title">${icon("database")} Update metadata</div>
        <div class="spacer"></div>
        <button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button>
      </div>
      <form data-form="library-metadata-confirm" data-scope="${esc(scope)}" data-channel="${esc(channel)}">
        <div class="modal-body">
          <div class="info-box">${icon("database")}<div>
            Found <strong>${fmtNumber(count)}</strong> matched video${count === 1 ? "" : "s"} in ${esc(target)} that need metadata or thumbnail updates.
          </div></div>
          <div class="hint mt-2">
            These will be queued as background metadata update jobs in Downloads. They will not re-download the media files.
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-primary" type="submit">${icon("check")}OK</button>
        </div>
      </form>
    </div>`);
}

async function submitMetadataUpdate(form) {
  const scope = form.dataset.scope === "channel" ? "channel" : "all";
  const channel = form.dataset.channel || "";
  await withBusy(form.querySelector("button[type=submit]"), async () => {
    const response = await api("/api/library/metadata/update", {
      method: "POST",
      body: { scope, channel },
      timeout: 120000,
    });
    closeModal();
    const queued = Number(response.queued) || 0;
    const existing = Number(response.already_queued) || 0;
    const parts = [`Queued ${queued} metadata update${queued === 1 ? "" : "s"}`];
    if (existing) parts.push(`${existing} already in the queue`);
    toast(parts.join("; "), "success", 8000);
  });
}

function openLibraryIdentifyModal(item, recommendations = []) {
  if (!item) return;
  const status = item.id_status || "unidentified";
  const message =
    status === "not_found"
      ? "Automatic matching did not find a confident YouTube match. You can search again or paste the ID manually."
      : status === "error"
        ? item.id_error || "The last automatic match attempt failed."
        : status === "no_id"
          ? "This video is currently marked as having no YouTube ID."
          : "This file does not have a YouTube video ID yet.";
  openModal(`
    <div class="modal wide">
      <div class="modal-head"><div class="panel-title">${icon("wand")} Identify video</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <div class="modal-body">
        <div class="library-identify-card">
          <div class="library-identify-title">${esc(item.title)}</div>
          <div class="hint">${esc(item.channel_name)} · ${esc(item.filename)}</div>
        </div>
        <div class="${status === "not_found" || status === "error" ? "warn-box" : "info-box"} mt-2">
          ${icon(status === "not_found" || status === "error" ? "alert" : "search")}
          <div>${esc(message)} The matcher also records the video title and upload date in the video info log.</div>
        </div>
        <div class="row mt-2">
          <button class="btn btn-primary" data-action="library-auto-identify" data-id="${esc(item.key)}">${icon("search")}Search YouTube automatically</button>
          <button class="btn btn-ghost" data-action="library-mark-no-id" data-id="${esc(item.key)}">${icon("x")}No ID</button>
        </div>
        ${libraryRecommendationsHtml(item.key, recommendations)}
        <form data-form="library-manual-id" data-id="${esc(item.key)}" class="mt-2">
          <div class="field">
            <label>YouTube video ID or URL</label>
            <input type="text" name="video_id" placeholder="dQw4w9WgXcQ or https://youtube.com/watch?v=…" autocomplete="off" required>
            <div class="hint">Useful when the video was removed or made private and automatic search can no longer find it.</div>
          </div>
          <div class="row mt-1">
            <button class="btn btn-primary" type="submit">${icon("check")}Save ID</button>
          </div>
        </form>
        <div class="divider"></div>
        <form data-form="library-youtube-search" data-id="${esc(item.key)}">
          <label>Search YouTube</label>
          <div class="input-group mt-1">
            <input type="search" name="query" value="${esc(item.title)}" placeholder="Search YouTube…" autocomplete="off">
            <button class="btn" type="submit">${icon("search")}Search</button>
          </div>
        </form>
        <div id="library-youtube-results" class="library-yt-results mt-2">
          <div class="hint">Search results will appear here. Pick the correct video to attach its ID.</div>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn btn-ghost" data-action="close-modal">Close</button>
      </div>
    </div>`);
}

function libraryExportCsv() {
  const rows = state.libraryPage.items || [];
  if (!rows.length) {
    toast("No videos on this page to export", "warn");
    return;
  }
  const header = ["video_id", "title", "channel", "upload_date", "filename", "filepath", "size", "duration"];
  const lines = [header.join(",")].concat(rows.map((item) => [
    item.video_id || "", item.title || "", item.channel_name || "",
    item.upload_date || "", item.filename || "", item.filepath || "",
    String(item.size || 0), item.duration_text || "",
  ].map((value) => `"${String(value).replace(/"/g, '""')}"`).join(",")));
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "library-export.csv";
  link.click();
  URL.revokeObjectURL(link.href);
  toast("Library page exported", "success");
}

function openLibraryMoreMenu() {
  openModal(`
    <div class="modal" style="width:min(360px,100%)">
      <div class="modal-head"><div class="panel-title">Library actions</div><div class="spacer"></div><button class="btn btn-sm btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <div class="modal-body stack">
        <button class="btn btn-ghost" data-action="library-identify-bulk">${icon("wand")}Identify all missing IDs</button>
        <button class="btn btn-ghost" data-action="library-export">${icon("downloads")}Export current page</button>
      </div>
    </div>`);
}

function openLibraryIdentifyBulkModal() {
  const page = state.libraryPage;
  const missing = Number(page.stats?.need_info) || 0;
  const channel = page.channel;
  openModal(`
    <div class="modal">
      <div class="modal-head"><div class="panel-title">${icon("wand")} Identify missing video IDs</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <form data-form="library-identify-start">
        <div class="modal-body">
          <div class="info-box">${icon("search")}<div>Scans videos with a missing ID. The matcher searches YouTube using the channel and title. When a confident ID is found, the video is automatically queued for a background metadata update to fill in its info and thumbnails. Unmatched files are marked <strong>ID not found</strong> for manual correction.</div></div>
          <div class="field mt-2">
            <label>Scope</label>
            <select name="scope">
              ${channel ? `<option value="channel" selected>This channel: ${esc(channel)}</option>` : ""}
              <option value="all" ${channel ? "" : "selected"}>Entire library${missing ? ` (${fmtNumber(missing)} need IDs or info)` : ""}</option>
            </select>
          </div>
          <div class="hint mt-1">The process runs in the background. You can pause or stop it from the library banner.</div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-primary" type="submit">${icon("wand")}Start matching</button>
        </div>
      </form>
    </div>`);
}

function renderLibrary() {
  const page = state.libraryPage;
  const channelView = !!page.channel;
  const channelsFiltered = page.query
    ? page.channels.filter((entry) =>
        entry.name.toLowerCase().includes(page.query.toLowerCase())
      )
    : page.channels;
  const sorts = channelView ? LIBRARY_CHANNEL_SORTS : LIBRARY_SORTS;
  const currentSort = channelView ? page.channelSort : page.sort;
  let body;
  if (page.loading && !page.items.length) {
    body = `<div class="empty"><div class="spinner"></div><h3>Loading library…</h3><p>Reading downloaded videos.</p></div>`;
  } else if (page.error) {
    body = `<div class="warn-box">${icon("alert")}<div>${esc(page.error)}</div></div>`;
  } else if (channelView) {
    body = page.items.length
      ? (page.view === "list"
          ? `<div class="library-list-view">${page.items.map(libraryListRow).join("")}</div>`
          : `<div class="library-grid">${page.items.map(libraryVideoCard).join("")}</div>`)
      : emptyState("library", "No videos for this channel", "Try clearing the search.");
  } else if (page.tab === "channels") {
    body = channelsFiltered.length
      ? `<div class="library-channel-grid">${channelsFiltered.map(libraryChannelCard).join("")}</div>`
      : emptyState("channels", "No channels found", "Videos appear here after a download completes.");
  } else {
    body = page.items.length
      ? (page.view === "list"
          ? `<div class="library-list-view">${page.items.map(libraryListRow).join("")}</div>`
          : `<div class="library-grid">${page.items.map(libraryVideoCard).join("")}</div>`)
      : emptyState(
          "library",
          page.query ? "No matching videos" : "Your library is empty",
          page.query ? "Try a different search." : "Downloaded videos will appear here."
        );
  }
  const showTabs = !channelView;
  const channelOptions = page.channels
    .map((entry) => `<option value="${esc(entry.name)}" ${page.channel === entry.name ? "selected" : ""}>${esc(entry.name)}</option>`)
    .join("");
  return `
    <div class="stat-chips" id="library-stats">${libraryStatsHtml()}</div>
    ${channelView ? libraryChannelHeaderHtml() : ""}
    <section class="panel mt-2">
      <div class="panel-head">
        ${showTabs ? `<div class="tabs-yt library-tabs">
          <button data-action="library-tab" data-tab="videos" class="${page.tab === "videos" ? "active" : ""}">Videos</button>
          <button data-action="library-tab" data-tab="channels" class="${page.tab === "channels" ? "active" : ""}">Channels <span class="count">${page.channels.length}</span></button>
        </div>` : `<div class="panel-title">${icon("library")} ${esc(page.channel)}</div>`}
        <div class="spacer"></div>
        <button class="btn btn-sm" data-action="library-identify-bulk">${icon("wand")}Identify IDs${page.stats?.need_info ? ` <span class="count">${fmtNumber(page.stats.need_info)}</span>` : ""}</button>
        <button class="btn btn-sm btn-ghost" data-action="library-metadata-update" data-scope="${channelView ? "channel" : "all"}" data-channel="${esc(page.channel || "")}" title="${channelView ? "Queue metadata updates for this channel" : "Queue metadata updates for the whole library"}">${icon("database")}Update metadata</button>
      </div>
      <div class="panel-body">
        <div id="library-identify-banner">${libraryIdentifyBannerHtml()}</div>
        <div id="library-selection-toolbar">${page.selected.size ? `<div class="library-selection-toolbar"><strong>${page.selected.size} selected</strong><button class="btn btn-sm btn-danger" data-action="library-bulk-delete">${icon("trash")}Delete selected</button><button class="btn btn-sm btn-ghost" data-action="library-clear-selection">Clear selection</button></div>` : ""}</div>
        <div class="library-toolbar ${page.selected.size ? "selection-active" : ""}" style="${page.selected.size ? "opacity:0.5" : ""}">
          <form data-form="library-search" class="naming-search">
            <input type="search" name="query" value="${esc(page.query)}" placeholder="${page.tab === "channels" && !channelView ? "Filter channels..." : "Search videos..."}" autocomplete="off">
          </form>
          ${!channelView ? `<select data-change="library-channel-select" title="Channel filter"><option value="">Channel: All</option>${channelOptions}</select>` : ""}
          ${channelView || page.tab === "videos" ? `<select data-change="library-sort" title="Sort videos">
            ${sorts.map(([value, label]) => `<option value="${value}" ${currentSort === value ? "selected" : ""}>${esc(label)}</option>`).join("")}
          </select>` : ""}
          <select data-change="library-limit" title="Videos per page">
            ${[24, 48, 96, 144].map((n) => `<option value="${n}" ${page.limit === n ? "selected" : ""}>${n} / page</option>`).join("")}
          </select>
          <div class="library-view-toggle">
            <button class="btn btn-sm ${page.view === "grid" ? "" : "btn-ghost"}" data-action="library-view" data-view="grid" title="Grid view">${icon("grid")}</button>
            <button class="btn btn-sm ${page.view === "list" ? "" : "btn-ghost"}" data-action="library-view" data-view="list" title="List view">${icon("list")}</button>
          </div>
        </div>
        <div class="mt-2">${body}</div>
        ${!channelView && page.tab === "channels" ? "" : libraryPagerHtml()}
        <div class="hint mt-2">Click a thumbnail to play, or hover a video to rename or delete it.</div>
      </div>
    </section>`;

}

function libraryCacheKey() {
  const page = state.libraryPage;
  return [
    page.query,
    page.channel,
    page.channel ? page.channelSort : page.sort,
    page.offset,
    page.limit,
  ].join("|");
}

function clearLibraryCache() {
  state.libraryPage.cache.clear();
}

async function loadLibrary(force = false) {
  const page = state.libraryPage;
  const key = libraryCacheKey();
  if (!force && page.cache.has(key)) {
    const data = page.cache.get(key);
    page.items = data.items || [];
    page.channels = data.channels || [];
    page.stats = data.stats || null;
    page.matched = data.matched || 0;
    page.loading = false;
    page.error = "";
    if (state.route === "library") renderPage();
    return;
  }
  if (force) page.cache.clear();
  const requestId = (page.requestId || 0) + 1;
  page.requestId = requestId;
  page.loading = true;
  page.error = "";
  if (state.route === "library") renderPage();
  try {
    const params = new URLSearchParams({
      query: page.query,
      channel: page.channel,
      sort: page.channel ? page.channelSort : page.sort,
      offset: String(page.channel ? page.offset : page.offset),
      limit: String(page.limit),
      refresh: force ? "true" : "false",
    });
    const data = await api(`/api/library?${params.toString()}`, { timeout: 120000 });
    if (requestId !== page.requestId) return;
    page.items = data.items || [];
    page.channels = data.channels || [];
    page.stats = data.stats || null;
    page.matched = data.matched || 0;
    page.cache.set(key, data);
  } catch (error) {
    if (requestId !== page.requestId) return;
    page.error = error.message;
    page.items = [];
  } finally {
    if (requestId === page.requestId) {
      page.loading = false;
      if (state.route === "library") renderPage();
    }
  }
}

function libraryItem(key) {
  return state.libraryPage.items.find((item) => item.key === key);
}

function openLibraryPlayer(item) {
  if (!item) return;
  const url = `/api/library/${encodeURIComponent(item.key)}/stream`;
  openModal(`
    <div class="modal player library-player-modal">
      <div class="modal-head">
        <div class="panel-title">${icon("play")} ${esc(item.title)}</div>
        <div class="spacer"></div>
        <button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button>
      </div>
      <div class="modal-body">
        ${item.exists
          ? `<video class="library-player" controls autoplay preload="metadata" src="${url}"></video>`
          : `<div class="warn-box">${icon("alert")}<div>This media file is missing from disk.</div></div>`}
        <div class="library-player-meta">
          <button class="library-channel-link" data-action="library-open-channel" data-channel="${esc(item.channel_name)}">${esc(item.channel_name)}</button>
          <span class="sep-dot"></span>
          <span>${libraryDate(item.upload_date) || relTime(item.added_at)}</span>
          ${item.duration_text ? `<span class="sep-dot"></span><span>${esc(item.duration_text)}</span>` : ""}
          <span class="sep-dot"></span>
          <span class="mono">${esc(item.id_label || item.video_id || "local file")}</span>
        </div>
        <div class="library-player-path mono" title="${esc(item.filepath)}">${esc(item.filename)}</div>
      </div>
      <div class="modal-foot">
        ${item.url ? `<a class="btn btn-ghost" href="${esc(item.url)}" target="_blank" rel="noopener">${icon("external")}Open on YouTube</a>` : ""}
        ${item.video_id ? `<button class="btn" data-action="library-redownload" data-id="${esc(item.key)}">${icon("downloads")}Re-download</button>` : ""}
        <button class="btn" data-action="library-edit" data-id="${esc(item.key)}">${icon("edit")}Rename</button>
        <button class="btn" data-action="library-copy-path" data-id="${esc(item.key)}">${icon("copy")}Copy path</button>
        <button class="btn btn-danger" data-action="library-delete" data-id="${esc(item.key)}">${icon("trash")}Delete</button>
        <div class="spacer"></div>
        <button class="btn btn-primary" data-action="close-modal">Close</button>
      </div>
    </div>`);
}

function openLibraryEditModal(item) {
  if (!item) return;
  openModal(`
    <div class="modal">
      <div class="modal-head"><div class="panel-title">${icon("edit")} Rename video</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <form data-form="library-edit" data-id="${esc(item.key)}">
        <div class="modal-body">
          <div class="field">
            <label>Video title</label>
            <input type="text" name="title" value="${esc(item.title)}" required>
          </div>
          <div class="field mt-2">
            <label>File name</label>
            <input type="text" name="filename" value="${esc(libraryFileStem(item))}">
            <div class="hint">The original extension is kept. Thumbnail sidecars are renamed to match.</div>
          </div>
          <div class="stack mt-2">
            <label class="check"><input type="checkbox" name="rename_thumbnail" checked><span>Rename the thumbnail file to match</span></label>
          </div>
          <div class="info-box mt-2">${icon("archive")}<div>Changes update the library index. Plex/Jellyfin will pick up the new file name on their next scan.</div></div>
          ${item.video_id ? `<div class="row mt-2"><span class="hint">YouTube ID</span><span class="mono">${esc(item.video_id)}</span></div>` : item.id_status === "no_id" ? `<div class="hint mt-2">This video is marked as having no YouTube ID.</div>` : ""}
          <div class="library-player-path mono mt-2" title="${esc(item.filepath)}">${esc(item.filepath)}</div>
        </div>
        <div class="modal-foot">
          ${item.video_id ? `<button class="btn btn-ghost" type="button" data-action="library-unmatch" data-id="${esc(item.key)}">${icon("x")}Remove ID association</button>` : ""}
          <div class="spacer"></div>
          <button class="btn btn-ghost" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-primary" type="submit">${icon("check")}Save changes</button>
        </div>
      </form>
    </div>`);
}

function openLibraryDeleteModal(item) {
  if (!item) return;
  openModal(`
    <div class="modal">
      <div class="modal-head"><div class="panel-title">${icon("trash")} Delete video</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <form data-form="library-delete" data-id="${esc(item.key)}">
        <div class="modal-body">
          <div class="warn-box">${icon("alert")}<div><strong>${esc(item.title)}</strong><br>This removes the media file${item.local_thumbnail ? " and its thumbnail" : ""} from disk. This cannot be undone.</div></div>
          <div class="library-player-path mono mt-2">${esc(item.filepath)}</div>
          ${item.video_id ? `<div class="stack mt-2">
            <label class="check"><input type="checkbox" name="remove_from_archive"><span>Also remove it from the yt-dlp archive (allows future re-downloads)</span></label>
          </div>` : ""}
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-danger" type="submit">${icon("trash")}Delete video</button>
        </div>
      </form>
    </div>`);
}

async function submitLibraryEdit(form) {
  const id = form.dataset.id;
  const title = String(form.title.value || "").trim();
  const filename = String(form.filename.value || "").trim();
  if (!title) {
    toast("Enter a video title", "warn");
    return;
  }
  const response = await api(`/api/library/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: {
      title,
      filename,
      rename_thumbnail: !!form.rename_thumbnail?.checked,
    },
    timeout: 120000,
  });
  closeModal();
  toast(response.item?.filename ? "Video updated" : "Video title updated", "success");
  clearLibraryCache(); await loadLibrary();
}

async function submitLibraryDelete(form) {
  const id = form.dataset.id;
  const removeArchive = !!form.remove_from_archive?.checked;
  const response = await api(
    `/api/library/${encodeURIComponent(id)}?remove_from_archive=${removeArchive ? "true" : "false"}`,
    { method: "DELETE", timeout: 120000 }
  );
  closeModal();
  const removed = (response.removed_files || []).length;
  toast(
    `Deleted ${removed} file${removed === 1 ? "" : "s"}${response.warning ? ` · ${response.warning}` : ""}`,
    response.warning ? "warn" : "success",
    7000
  );
  clearLibraryCache(); await loadLibrary();
}

async function libraryRedownload(item) {
  if (!item) return;
  const response = await api(`/api/library/${encodeURIComponent(item.key)}/redownload`, {
    method: "POST",
    timeout: 60000,
  });
  toast(response.message || "Re-download queued", "success");
}

function openLibraryBulkDeleteModal() {
  const count = state.libraryPage.selected.size;
  if (!count) return;
  openModal(`
    <div class="modal">
      <div class="modal-head"><div class="panel-title">${icon("trash")} Delete ${count} video${count === 1 ? "" : "s"}</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <form data-form="library-bulk-delete">
        <div class="modal-body">
          <div class="warn-box">${icon("alert")}<div>This removes <strong>${count}</strong> media file${count === 1 ? "" : "s"} and their local thumbnails from disk. This cannot be undone.</div></div>
          <div class="stack mt-2">
            <label class="check"><input type="checkbox" name="remove_from_archive"><span>Also remove identified videos from the yt-dlp archive (allows future re-downloads)</span></label>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-danger" type="submit">${icon("trash")}Delete ${count} video${count === 1 ? "" : "s"}</button>
        </div>
      </form>
    </div>`);
}

async function runLibraryBulkAction(action) {
  const page = state.libraryPage;
  if (!action) return;
  if (action === "clear") {
    page.selected = new Set();
    updateLibrarySelectionUi();
    return;
  }
  updateLibrarySelectionUi();
  const keys = [...page.selected];
  if (!keys.length) return;
  if (action === "delete") {
    openLibraryBulkDeleteModal();
    return;
  }
  if (action === "redownload") {
    if (!window.confirm(`Queue re-downloads for ${keys.length} selected video${keys.length === 1 ? "" : "s"}?`)) {
      updateLibrarySelectionUi();
      return;
    }
    const response = await api("/api/library/bulk/redownload", {
      method: "POST",
      body: { keys },
      timeout: 120000,
    });
    let message = `Queued ${response.queued} re-download${response.queued === 1 ? "" : "s"}`;
    if (response.skipped) message += `; skipped ${response.skipped} already active`;
    if (response.missing) message += `; ${response.missing} have no video ID`;
    if (response.errors?.length) message += `; ${response.errors.length} error${response.errors.length === 1 ? "" : "s"}`;
    toast(message, response.errors?.length ? "warn" : "success", 8000);
    page.selected = new Set();
    await loadLibrary();
  }
}

async function submitLibraryBulkDelete(form) {
  const page = state.libraryPage;
  const keys = [...page.selected];
  if (!keys.length) {
    closeModal();
    return;
  }
  const removeArchive = !!form.remove_from_archive?.checked;
  const response = await api("/api/library/bulk/delete", {
    method: "POST",
    body: { keys, remove_from_archive: removeArchive },
    timeout: 120000,
  });
  closeModal();
  let message = `Deleted ${response.deleted} video${response.deleted === 1 ? "" : "s"} (${response.removed_files} file${response.removed_files === 1 ? "" : "s"})`;
  if (response.errors?.length) message += `; ${response.errors.length} error${response.errors.length === 1 ? "" : "s"}`;
  if (response.warnings?.length) message += `; ${response.warnings[0]}`;
  toast(message, response.errors?.length || response.warnings?.length ? "warn" : "success", 8000);
  page.selected = new Set();
  clearLibraryCache(); await loadLibrary();
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

const SETTINGS_TABS = [
  ["storage", "Storage & Downloads", "Paths, formats, concurrent jobs", "folder"],
  ["naming", "Naming Templates", "File naming patterns", "wand"],
  ["automation", "Automation", "Schedules and channel defaults", "clock"],
  ["cookies", "YouTube Session", "Cookies and authentication", "cookie"],
  ["download", "Download Options", "Advanced yt-dlp settings", "downloads"],
  ["media", "Media Servers", "Plex & Jellyfin config", "server"],
  ["import", "Import", "Channels, subscriptions and archives", "database"],
  ["system", "System", "Updates and diagnostics", "settings"],
];
function field(label, inputHtml, hint = "") {
  return `<div class="field"><label>${esc(label)}</label>${inputHtml}${hint ? `<div class="hint">${hint}</div>` : ""}</div>`;
}

function checkRow(name, label, checked, hint = "") {
  return `<label class="check"><input type="checkbox" name="${name}" ${checked ? "checked" : ""}><span>${esc(label)}${hint ? `<span class="hint" style="display:block">${hint}</span>` : ""}</span></label>`;
}

function renderSettings() {
  if (!state.settings) {
    return `<div class="empty"><div class="spinner"></div><h3>Loading settings…</h3></div>`;
  }
  return `
    <div class="settings-layout">
      <nav class="settings-nav">
        ${SETTINGS_TABS.map(
          ([key, label, description, iconName]) =>
            `<button data-action="settings-tab" data-tab="${key}" class="${state.settingsTab === key ? "active" : ""}">${icon(iconName)}<span><span class="settings-nav-label">${label}</span><span class="settings-nav-desc">${description}</span></span></button>`
        ).join("")}
      </nav>
      <div class="settings-panel">${settingsPanelHtml()}</div>
    </div>`;
}

function initCookieDropzone() {
  const zone = document.getElementById("cookie-dropzone");
  const form = document.getElementById("cookie-upload-form");
  if (!zone || !form) return;
  const input = form.querySelector('input[type="file"]');
  zone.addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    if (input.files && input.files.length) toast(`${input.files[0].name} selected`, "info");
  });
  ["dragenter", "dragover"].forEach((name) => zone.addEventListener(name, (event) => {
    event.preventDefault();
    zone.classList.add("dragover");
  }));
  ["dragleave", "drop"].forEach((name) => zone.addEventListener(name, (event) => {
    event.preventDefault();
    zone.classList.remove("dragover");
  }));
  zone.addEventListener("drop", (event) => {
    const files = event.dataTransfer?.files;
    if (files && files.length) {
      input.files = files;
      toast(`${files[0].name} ready to upload`, "info");
    }
  });
}

function settingsPanelHtml() {
  switch (state.settingsTab) {
    case "download": return downloadSettingsPanel();
    case "naming": return namingSettingsPanel();
    case "automation": return automationSettingsPanel();
    case "media": return mediaSettingsPanel();
    case "cookies": return cookiesSettingsPanel();
    case "import": return importSettingsPanel();
    case "system": return systemSettingsPanel();
    default: return storageSettingsPanel();
  }
}

function storageSettingsPanel() {
  const s = state.settings;
  const meta = s._meta || {};
  const disk = state.status && state.status.disk;
  return `
    <form data-form="settings-storage">
      <section class="panel" data-tour="settings-storage">
        <div class="panel-head"><div class="panel-title">${icon("folder")} Download storage</div></div>
        <div class="panel-body">
          <div class="field">
            <label>Download directory</label>
            <div class="input-group">
              <input type="text" name="download_dir" id="download-dir" value="${esc(s.download_dir)}" spellcheck="false">
              <button class="btn" type="button" data-action="test-path">${icon("check")}Test</button>
            </div>
            <div class="hint">Absolute path inside the container. In Docker this must be a mounted volume. ${meta.download_dir_writable ? badge("writable", "badge-success") : badge("not writable", "badge-danger")}</div>
          </div>
          <div id="path-test-result" class="mt-2"></div>
          ${
            disk
              ? `<div class="mt-3">
                  <div class="row" style="justify-content:space-between">
                    <span class="hint">${fmtBytes(disk.used)} used of ${fmtBytes(disk.total)}</span>
                    <span class="hint">${fmtBytes(disk.free)} free</span>
                  </div>
                  <div class="disk-bar mt-1"><div style="width:${disk.percent}%"></div></div>
                </div>`
              : ""
          }
          <div class="info-box mt-3">${icon("folder")}<div>
            <strong>Using your SMB share:</strong> mount it on the Docker host (or with a <span class="code-inline">cifs</span> compose volume)
            and map it to a container path such as <span class="code-inline">/downloads</span>. Then set this field to that path.
            See the README for an example with your NAS.
          </div></div>
        </div>
        <div class="panel-foot"><button class="btn btn-primary" type="submit">Save storage</button></div>
      </section>
    </form>`;
}

const SPONSORBLOCK_CATEGORIES = [
  ["sponsor", "Sponsor / paid promotion"],
  ["selfpromo", "Self-promotion / merchandise"],
  ["interaction", "Interaction reminder (like/subscribe)"],
  ["intro", "Intro animation"],
  ["outro", "Outro / end cards"],
  ["preview", "Preview / recap"],
  ["music_offtopic", "Non-music section"],
  ["filler", "Filler / tangent"],
  ["poi_highlight", "Highlight"],
];

function downloadSettingsPanel() {
  const s = state.settings;
  const presets = [
    ["bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo*+bestaudio/best", "Best MP4 (recommended)"],
    ["bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/best[height<=1080]", "Up to 1080p MP4"],
    ["bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best[height<=720]", "Up to 720p MP4"],
    ["bestvideo*+bestaudio/best", "Best available (any container)"],
  ];
  return `
    <form data-form="settings-download">
      <section class="panel">
        <div class="panel-head" data-tour="settings-download"><div class="panel-title">${icon("downloads")} Download quality & format</div></div>
        <div class="panel-body">
          <div class="form-grid">
            <div class="full">${field("Quality preset", `<select data-change="format-preset">
              ${presets.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join("")}
              <option value="custom">Custom (edit selector below)</option>
            </select>`)}</div>
            <div class="full">${field("yt-dlp format selector", `<input type="text" name="format_selector" id="format-selector" value="${esc(s.format_selector)}" spellcheck="false">`, "Advanced yt-dlp -f expression.")}</div>
            <div>${field("Merge container", `<select name="merge_output_format">
              ${["mp4", "mkv", "webm", ""].map((value) => `<option value="${value}" ${String(s.merge_output_format) === value ? "selected" : ""}>${value || "Do not force"}</option>`).join("")}
            </select>`)}</div>
            <div>${field("Concurrent downloads", `<input type="number" name="max_concurrent" min="1" max="6" value="${esc(s.max_concurrent)}">`, "1–6 simultaneous yt-dlp processes.")}</div>
            <div>${field("Rate limit", `<input type="text" name="rate_limit" value="${esc(s.rate_limit)}" placeholder="e.g. 10M or leave blank">`, "Per-download limit, yt-dlp syntax (10M = 10 MB/s).")}</div>
            <div>${field("Retries", `<input type="number" name="retries" min="0" max="20" value="${esc(s.retries)}">`)}</div>
            <div>${field("Fragment retries", `<input type="number" name="fragment_retries" min="0" max="50" value="${esc(s.fragment_retries)}">`)}</div>
            <div>${field("Concurrent fragments", `<input type="number" name="concurrent_fragments" min="1" max="8" value="${esc(s.concurrent_fragments)}">`)}</div>
          </div>
          <div class="divider"></div>
          <div class="form-grid">
            <div>${field("Sleep between requests (s)", `<input type="number" step="0.05" min="0" name="sleep_requests" value="${esc(s.sleep_requests)}">`)}</div>
            <div>${field("Sleep interval (s)", `<input type="number" step="1" min="0" name="sleep_interval" value="${esc(s.sleep_interval)}">`)}</div>
            <div>${field("Max sleep interval (s)", `<input type="number" step="1" min="0" name="max_sleep_interval" value="${esc(s.max_sleep_interval)}">`)}</div>
            <div>${field("Player client", `<input type="text" name="player_client" value="${esc(s.player_client)}" placeholder="leave blank (recommended)" spellcheck="false">`, "Optional YouTube extractor arg, e.g. tv_embedded.")}</div>
          </div>
          <div class="divider"></div>
          <div class="stack">
            ${checkRow("write_thumbnail", "Write thumbnail files next to each video", s.write_thumbnail)}
            ${checkRow("embed_metadata", "Embed metadata into the media file", s.embed_metadata)}
            ${checkRow("embed_thumbnail", "Embed thumbnail into the media file", s.embed_thumbnail)}
            ${checkRow("use_archive", "Use the yt-dlp download archive (recommended)", s.use_archive, "Prevents downloading the same video twice across runs.")}
            ${checkRow("restrict_filenames", "Restrict filenames to safe ASCII characters", s.restrict_filenames)}
            ${checkRow("windows_filenames", "Use Windows-compatible filenames", s.windows_filenames)}
          </div>
        </div>
      </section>
      <section class="panel mt-3">
        <div class="panel-head" data-tour="settings-sponsorblock"><div class="panel-title">${icon("scissors")} SponsorBlock</div></div>
        <div class="panel-body">
          <label class="check">
            <input type="checkbox" name="sponsorblock_enabled" id="sponsorblock-enabled" data-change="sponsorblock" ${s.sponsorblock_enabled ? "checked" : ""}>
            <span>
              <strong>Remove SponsorBlock segments</strong>
              <span class="hint" style="display:block">Cuts community-marked segments out of the downloaded file with ffmpeg.</span>
            </span>
          </label>
          <div class="mt-2">
            <div class="field-label">Categories to remove</div>
            <div class="sb-toggle-grid mt-1">
              ${SPONSORBLOCK_CATEGORIES.map(
                ([value, label]) => `<label class="switch">
                  <input type="checkbox" name="sponsorblock_category" class="sb-category" value="${value}" ${(s.sponsorblock_categories || []).includes(value) ? "checked" : ""} ${s.sponsorblock_enabled ? "" : "disabled"}>
                  <span class="track"></span>
                  <span class="switch-label">${label}<span class="hint" style="display:block">Skip ${label.toLowerCase()} segments</span></span>
                </label>`
              ).join("")}
            </div>
          </div>
          <div class="info-box mt-2">${icon("scissors")}<div>
            Only the selected categories are removed. <strong>Sponsor</strong> covers paid
            promotions and sponsored segments. The downloaded media is modified after it
            finishes; SponsorBlock data is fetched from <span class="code-inline">sponsor.ink</span>.
          </div></div>
        </div>
        <div class="panel-foot"><button class="btn btn-primary" type="submit">Save download settings</button></div>
      </section>
    </form>`;
}

const NAMING_PRESETS = [
  ["%(channel)s/%(upload_date>%Y)s/%(channel)s - S%(upload_date>%Y)sE%(upload_date>%m)02s%(upload_date>%d)02s - %(title).200s.%(ext)s", "Plex TV-style seasons (current)"],
  ["%(channel)s/%(upload_date>%Y)s/%(channel)s - %(title).200s.%(ext)s", "Channel / Year / Channel - Title"],
  ["%(channel)s/%(title).200s.%(ext)s", "Channel / Title"],
  ["%(upload_date>%Y)s/%(channel)s - %(title).200s.%(ext)s", "Year / Channel - Title"],
  ["%(title).200s [%(id)s].%(ext)s", "Flat: Title [id]"],
  ["%(channel)s/%(playlist_title)s/%(title).200s.%(ext)s", "Channel / Playlist / Title"],
];

function namingSettingsPanel() {
  const s = state.settings;
  return `
    <form data-form="settings-naming">
      <section class="panel" data-tour="settings-naming">
        <div class="panel-head"><div class="panel-title">${icon("wand")} File naming scheme</div></div>
        <div class="panel-body">
          <div class="field">
            <label>Preset</label>
            <select data-change="naming-preset">
              <option value="">Choose a preset…</option>
              ${NAMING_PRESETS.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join("")}
            </select>
          </div>
          <div class="field mt-2">
            <label>yt-dlp output template</label>
            <textarea id="naming-template" name="naming_template" rows="4" spellcheck="false">${esc(s.naming_template)}</textarea>
            <div class="hint">Relative to the download directory. Use <span class="code-inline">/</span> to create subfolders.</div>
          </div>
          <div class="mt-2">
            <div class="field-label">Preview</div>
            <pre class="log" id="template-preview" style="max-height:none;margin-top:6px">—</pre>
            <div id="template-warnings" class="hint mt-2"></div>
          </div>
          <div class="divider"></div>
          <table class="token-table">
            <thead><tr><th>Token</th><th>Meaning</th></tr></thead>
            <tbody>
              <tr><td>%(channel)s</td><td>Channel name</td></tr>
              <tr><td>%(title)s</td><td>Video title</td></tr>
              <tr><td>%(upload_date)s</td><td>Upload date, usually formatted like 20260115</td></tr>
              <tr><td>%(upload_date&gt;%Y)s</td><td>Upload year (also %m month, %d day)</td></tr>
              <tr><td>%(id)s</td><td>YouTube video ID</td></tr>
              <tr><td>%(ext)s</td><td>Final file extension (required)</td></tr>
              <tr><td>%(title).200s</td><td>Truncate the title to 200 characters</td></tr>
            </tbody>
          </table>
        </div>
        <div class="panel-foot"><button class="btn btn-primary" type="submit">Save naming scheme</button></div>
      </section>
    </form>`;
}

function automationSettingsPanel() {
  const s = state.settings;
  const status = state.status || {};
  const result = status.last_update_result;
  return `
    <form data-form="settings-automation">
      <section class="panel">
        <div class="panel-head" data-tour="settings-automation"><div class="panel-title">${icon("clock")} Channel schedules</div></div>
        <div class="panel-body">
          <div class="form-grid">
            <div>${field("Default check interval (minutes)", `<input type="number" name="default_interval_minutes" min="5" max="10080" value="${esc(s.default_interval_minutes)}">`, "Used for newly added channels. 360 = every 6 hours.")}</div>
            <div>${field("Default max videos per check", `<input type="number" name="default_max_videos" min="1" max="60" value="${esc(s.default_max_videos)}">`, "The newest N uploads are inspected on each check; anything already in the archive is skipped.")}</div>
          </div>
          <div class="stack mt-2">
            ${checkRow("auto_sync_enabled", "Enable automatic channel checks", s.auto_sync_enabled, "Turn off to pause all scheduled polling without deleting channels.")}
            ${checkRow("media_scan_after_download", "Trigger a media server rescan after downloads finish", s.media_scan_after_download)}
          </div>
          <div class="form-grid mt-2">
            <div>${field("Rescan delay (seconds)", `<input type="number" name="media_scan_delay_seconds" min="5" max="3600" value="${esc(s.media_scan_delay_seconds)}">`, "Waits for in-flight downloads to settle before scanning.")}</div>
          </div>
        </div>
      </section>
      <section class="panel mt-3">
        <div class="panel-head"><div class="panel-title">${icon("refresh")} yt-dlp automatic updates</div></div>
        <div class="panel-body">
          <div class="form-grid">
            <div>${field("Daily check time", `<input type="time" name="auto_update_time" value="${esc(s.auto_update_time)}">`, "Local time in the container timezone.")}</div>
            <div>${field("Current version", `<div class="row"><span class="code-inline">${esc(status.ytdlp_version || "—")}</span>${status.update_available ? badge("update available", "badge-warn") : badge("up to date", "badge-success")}</div>`, `Latest checked: ${esc(status.latest_ytdlp || "not checked yet")}`)}</div>
          </div>
          <div class="stack mt-2">
            ${checkRow("auto_update_enabled", "Check for and install yt-dlp updates daily", s.auto_update_enabled, "Uses yt-dlp's built-in self-updater; falls back to replacing the binary.")}
          </div>
          <div class="row mt-2">
            <button class="btn btn-sm" type="button" data-action="check-update">${icon("search")}Check now</button>
            <button class="btn btn-sm btn-primary" type="button" data-action="run-update">${icon("refresh")}Update now</button>
          </div>
          ${result ? `<div class="success-box mt-2">${icon("check")}<div>Updated from <span class="code-inline">${esc(result.before || "?")}</span> to <span class="code-inline">${esc(result.after || "?")}</span></div></div>` : ""}
        </div>
        <div class="panel-foot"><button class="btn btn-primary" type="submit">Save automation settings</button></div>
      </section>
    </form>`;
}

function mediaSectionsHtml(server) {
  const result = state.media[server];
  if (!result) return `<div class="hint">Test the connection to load libraries.</div>`;
  if (result.error) return `<div class="warn-box">${icon("alert")}<div>${esc(result.error)}</div></div>`;
  const sections = result.sections || [];
  if (!sections.length) return `<div class="hint">No libraries were reported by the server.</div>`;
  const settingKey = server === "jellyfin" ? "jellyfin_sections" : "plex_sections";
  const inputName = server === "jellyfin" ? "jellyfin_section" : "plex_section";
  const selected = new Set((state.settings?.[settingKey] || []).map(String));
  return `<div class="stack">${sections
    .map(
      (sec) => `<label class="check"><input type="checkbox" name="${inputName}" value="${esc(sec.key)}" ${selected.has(String(sec.key)) ? "checked" : ""}>
        <span>${esc(sec.title)} <span class="hint">(${esc(sec.type || "library")})</span></span></label>`
    )
    .join("")}</div>`;
}

function mediaSettingsPanel() {
  const s = state.settings;
  return `
    <form data-form="settings-media">
      <section class="panel">
        <div class="panel-head" data-tour="settings-media"><div class="panel-title">${icon("server")} Plex</div></div>
        <div class="panel-body">
          <div class="form-grid">
            <div>${field("Plex server URL", `<input type="text" name="plex_url" id="plex-url" value="${esc(s.plex_url)}" placeholder="http://192.168.0.10:32400" spellcheck="false">`)}</div>
            <div>${field("Plex token", `<input type="password" name="plex_token" id="plex-token" value="${esc(s.plex_token)}" placeholder="X-Plex-Token" autocomplete="off">`)}</div>
          </div>
          <div class="row mt-2">
            <button class="btn btn-sm" type="button" data-action="test-plex">${icon("check")}Test & load libraries</button>
            <button class="btn btn-sm btn-ghost" type="button" data-action="scan-plex">${icon("refresh")}Rescan Plex now</button>
          </div>
          <div id="plex-test-result" class="mt-2"></div>
          <div class="mt-2">
            <div class="field-label">Libraries to rescan</div>
            <div class="media-section-list mt-1" id="plex-sections">${mediaSectionsHtml("plex")}</div>
            <div class="hint mt-1">If none are selected, all video libraries are refreshed.</div>
          </div>
        </div>
      </section>
      <section class="panel mt-3" data-tour="settings-media-jellyfin">
        <div class="panel-head"><div class="panel-title">${icon("server")} Jellyfin</div></div>
        <div class="panel-body">
          <div class="form-grid">
            <div>${field("Jellyfin server URL", `<input type="text" name="jellyfin_url" id="jellyfin-url" value="${esc(s.jellyfin_url)}" placeholder="http://192.168.0.10:8096" spellcheck="false">`)}</div>
            <div>${field("Jellyfin API key", `<input type="password" name="jellyfin_api_key" id="jellyfin-key" value="${esc(s.jellyfin_api_key)}" placeholder="API key" autocomplete="off">`)}</div>
          </div>
          <div class="row mt-2">
            <button class="btn btn-sm" type="button" data-action="test-jellyfin">${icon("check")}Test & load libraries</button>
            <button class="btn btn-sm btn-ghost" type="button" data-action="scan-jellyfin">${icon("refresh")}Rescan Jellyfin now</button>
          </div>
          <div id="jellyfin-test-result" class="mt-2"></div>
          <div class="mt-2">
            <div class="field-label">Libraries to rescan</div>
            <div class="media-section-list mt-1" id="jellyfin-sections">${mediaSectionsHtml("jellyfin")}</div>
            <div class="hint mt-1">If none are selected, all libraries are refreshed.</div>
          </div>
          <div class="stack mt-2">
            ${checkRow("jellyfin_enabled", "Trigger Jellyfin rescans", s.jellyfin_enabled)}
          </div>
        </div>
      </section>
      <section class="panel mt-3">
        <div class="panel-body">
          <div class="stack">
            ${checkRow("media_tls_verify", "Verify HTTPS certificates for media servers", s.media_tls_verify, "Disable for self-signed LAN certificates.")}
          </div>
        </div>
        <div class="panel-foot"><button class="btn btn-primary" type="submit">Save media server settings</button></div>
      </section>
    </form>`;
}

function youtubeDiagnosticsHtml(yt) {
  if (!yt) return "";
  const authNames = (yt.auth_cookie_names || []).join(", ") || "none";
  return `
    <details class="diagnostics mt-2">
      <summary>Cookie diagnostics</summary>
      <dl class="kv">
        <dt>Cookies loaded</dt><dd>${fmtNumber(yt.cookie_count || 0)}</dd>
        <dt>Login cookies found</dt><dd class="mono">${esc(authNames)}</dd>
        <dt>Expired login cookies</dt><dd>${yt.expired_auth_cookies ? "yes" : "no"}</dd>
        <dt>YouTube result</dt><dd>${yt.signed_in ? "signed in" : "not signed in"}</dd>
      </dl>
    </details>`;
}

function youtubeAccountHtml() {
  const yt = state.youtube.status;
  if (state.youtube.loading && !yt) {
    return `<div class="row"><div class="spinner sm"></div><span class="hint">Checking YouTube sign-in…</span></div>`;
  }
  if (!yt) {
    return `<div class="row"><span class="hint">YouTube sign-in has not been checked yet.</span><button class="btn btn-sm" data-action="check-youtube">${icon("refresh")}Check</button></div>`;
  }
  if (yt.signed_in) {
    return `
      <div class="success-box">${icon("check")}<div>
        <strong>Signed in to YouTube</strong><br>
        ${yt.subscriptions_count != null ? `${fmtNumber(yt.subscriptions_count)} subscription channel${yt.subscriptions_count === 1 ? "" : "s"} available` : "Cookies verified"}
        ${yt.cookie_count ? ` · ${yt.cookie_count} cookies stored` : ""}
      </div></div>
      ${yt.cookies_enabled === false ? `<div class="warn-box mt-2">${icon("alert")}<div>Your login is stored, but cookies are currently <strong>disabled</strong> for downloads. Enable the checkbox below to use them for age-restricted videos.</div></div>` : ""}
      <div class="row mt-2">
        <button class="btn btn-primary btn-sm" data-action="open-subscriptions">${icon("channels")}Import subscriptions</button>
        <button class="btn btn-sm" data-action="check-youtube">${icon("refresh")}Check again</button>
        <button class="btn btn-sm btn-ghost" data-action="open-signin">${icon("cookie")}Update cookies</button>
      </div>
      ${youtubeDiagnosticsHtml(yt)}`;
  }
  return `
    <div class="warn-box">${icon("alert")}<div>
      <strong>Not signed in to YouTube.</strong>
      ${yt.error ? `<br>${esc(yt.error)}` : ""}
      ${yt.expired_auth_cookies ? "<br>Your stored login cookies have expired." : ""}
    </div></div>
    <div class="row mt-2">
      <button class="btn btn-primary btn-sm" data-action="open-signin">${icon("cookie")}Sign in with cookies</button>
      <button class="btn btn-sm" data-action="check-youtube">${icon("refresh")}Check again</button>
    </div>
    ${youtubeDiagnosticsHtml(yt)}`;
}

async function refreshYoutubeAccount(force = false) {
  if (!force && state.youtube.status) {
    const el = document.getElementById("youtube-account");
    if (el) el.innerHTML = youtubeAccountHtml();
    return;
  }
  if (state.youtube.loading) return;
  state.youtube.loading = true;
  const el = document.getElementById("youtube-account");
  if (el) el.innerHTML = `<div class="row"><div class="spinner sm"></div><span class="hint">Checking YouTube sign-in…</span></div>`;
  try {
    state.youtube.status = await api("/api/youtube/status");
  } catch (error) {
    state.youtube.status = {
      signed_in: false,
      has_auth_cookies: false,
      cookies_present: false,
      error: error.message,
    };
  } finally {
    state.youtube.loading = false;
  }
  const target = document.getElementById("youtube-account");
  if (target) target.innerHTML = youtubeAccountHtml();
}

function cookiesSettingsPanel() {
  const s = state.settings;
  return `
    <section class="panel">
      <div class="panel-head" data-tour="settings-cookies"><div class="panel-title">${icon("cookie")} YouTube account</div></div>
      <div class="panel-body">
        <div id="youtube-account">${youtubeAccountHtml()}</div>
        <div class="info-box mt-3">${icon("alert")}<div>
          Google does not allow apps like this to accept your Google password directly. The supported
          yt-dlp method is to sign in normally at <a href="https://www.youtube.com" target="_blank" rel="noreferrer" style="text-decoration:underline">youtube.com</a>,
          export a Netscape-format <span class="code-inline">cookies.txt</span>, and add it below.
          This app never sees your Google password.
        </div></div>
        <div class="ob-link-list mt-2">
          <div class="field-label">Recommended browser extensions</div>
          ${COOKIE_EXTENSION_LINKS.map(([label, url]) => `<a class="ob-link" href="${esc(url)}" target="_blank" rel="noreferrer">${icon("external")}<span>${esc(label)}</span></a>`).join("")}
        </div>
        <div class="divider"></div>
        <div class="form-grid">
          <div>
            <div class="field-label">Upload cookies.txt</div>
            <form data-form="cookies-upload" class="mt-1" id="cookie-upload-form">
              <label class="dropzone" id="cookie-dropzone">
                ${icon("upload")}
                <div>Drop cookies.txt here or click to browse</div>
                <div class="hint mt-1">Netscape format, including HttpOnly cookies</div>
                <input type="file" name="file" accept=".txt,text/plain" required style="display:none">
              </label>
              <div class="row mt-2"><button class="btn btn-primary" type="submit">${icon("cookie")}Upload cookies</button></div>
            </form>
          </div>
          <div>
            <div class="field-label">Or paste cookie contents</div>
            <form data-form="youtube-cookies-paste" class="mt-1">
              <textarea name="content" rows="5" placeholder="# Netscape HTTP Cookie File&#10;.youtube.com&#9;TRUE&#9;/&#9;TRUE&#9;...&#9;SID&#9;..." required></textarea>
              <div class="row mt-1">
                <button class="btn btn-primary btn-sm" type="submit">${icon("cookie")}Save pasted cookies</button>
              </div>
            </form>
          </div>
        </div>
        <form data-form="settings-cookies" class="mt-3">
          <div class="stack">
            ${checkRow("cookies_enabled", "Use these cookies for downloads, searches and age-restricted videos", s.cookies_enabled)}
          </div>
          <div class="save-row">
            <button class="btn" type="submit">Save cookie preference</button>
            <button class="btn btn-danger" type="button" data-action="delete-cookies">${icon("trash")}Delete cookies file</button>
          </div>
        </form>
      </div>
    </section>
    <section class="panel mt-3">
      <div class="panel-head"><div class="panel-title">${icon("channels")} Subscriptions & age verification</div></div>
      <div class="panel-body">
        <div class="info-box">${icon("channels")}<div>
          Once signed in, open <strong>Subscriptions → From subscriptions</strong> to import your YouTube
          subscriptions. Each channel gets an auto-download toggle, so you only follow new releases
          from the channels you choose.
        </div></div>
        <div class="info-box mt-2">${icon("check")}<div>
          Age-restricted videos are handled automatically: yt-dlp uses the same cookies for metadata
          and downloads. Keep yt-dlp updated if a video still fails.
        </div></div>
        <div class="row mt-2">
          <button class="btn btn-sm btn-primary" data-action="open-subscriptions">${icon("channels")}Import subscriptions</button>
          <button class="btn btn-sm" data-action="open-signin">${icon("cookie")}Sign-in help</button>
        </div>
      </div>
    </section>`;
}

function importSettingsPanel() {
  return `
    <section class="panel">
      <div class="panel-head" data-tour="settings-import"><div class="panel-title">${icon("channels")} Import channels</div></div>
      <div class="panel-body">
        <div class="hint">Paste one channel URL or @handle per line. Your existing project's <span class="code-inline">ytdlp/channels.txt</span> can be pasted verbatim.</div>
        <form data-form="import-channels" class="mt-2">
          <div class="field">
            <textarea name="content" rows="8" placeholder="https://www.youtube.com/@projared/videos&#10;https://www.youtube.com/@RedLetterMedia/videos&#10;@hbomberguy"></textarea>
          </div>
          <div class="stack mt-2">${checkRow("auto_download", "Enable auto-download for imported channels", true)}</div>
          <div class="save-row"><button class="btn btn-primary" type="submit">${icon("plus")}Import channels</button></div>
        </form>
      </div>
    </section>
    <section class="panel mt-3" data-tour="settings-import-archive">
      <div class="panel-head"><div class="panel-title">${icon("database")} Import download archive</div></div>
      <div class="panel-body">
        <div class="hint">Paste your existing <span class="code-inline">ytdlp/archive.txt</span>. Both <span class="code-inline">youtube VIDEO_ID</span> rows and bare IDs are accepted.</div>
        <form data-form="import-archive" class="mt-2">
          <div class="field">
            <textarea name="content" rows="8" placeholder="youtube jB373jZcrDY&#10;youtube DLlyCrvQKiE"></textarea>
          </div>
          <div class="save-row"><button class="btn btn-primary" type="submit">${icon("database")}Import archive</button></div>
        </form>
        <div class="info-box mt-2">${icon("database")}<div>Importing your archive first prevents the manager from re-downloading everything you already have when you add channels.</div></div>
      </div>
    </section>`;
}

function systemSettingsPanel() {
  const s = state.settings;
  const status = state.status || {};
  const meta = s._meta || {};
  const result = status.last_update_result;
  return `
    <section class="panel">
      <div class="panel-head" data-tour="settings-system"><div class="panel-title">${icon("settings")} System information</div></div>
      <div class="panel-body">
        <dl class="kv">
          <dt>App version</dt><dd class="mono">${esc(status.app_version || "0.1.0")}</dd>
          <dt>yt-dlp version</dt><dd class="mono">${esc(status.ytdlp_version || "—")} ${status.update_available ? badge("update available", "badge-warn") : badge("current", "badge-success")}</dd>
          <dt>Latest checked</dt><dd class="mono">${esc(status.latest_ytdlp || "not checked yet")}</dd>
          <dt>Config directory</dt><dd class="mono">${esc(meta.config_dir || status.config_dir || "—")}</dd>
          <dt>Download directory</dt><dd class="mono">${esc(status.download_dir || "—")}</dd>
          <dt>Archive entries</dt><dd class="mono">${fmtNumber(meta.archive_count || 0)}</dd>
          <dt>Cookies</dt><dd>${meta.cookies_present ? "Loaded" : "Not configured"}</dd>
          <dt>Authentication</dt><dd>${meta.auth_enabled ? "Basic auth enabled" : "Disabled (set AUTH_PASSWORD to enable)"}</dd>
        </dl>
      </div>
      <div class="panel-foot">
        <button class="btn btn-sm" data-action="check-update">${icon("search")}Check for updates</button>
        <button class="btn btn-sm btn-primary" data-action="run-update">${icon("refresh")}Update yt-dlp</button>
      </div>
    </section>
    <section class="panel mt-3">
      <div class="panel-head"><div class="panel-title">${icon("database")} Import/Export Database Backup</div></div>
      <div class="panel-body">
        <div class="hint">Export a complete backup of YourTube Manager's configuration and database. This includes settings, subscriptions, Plex and Jellyfin credentials, cookies, the download archive and library metadata. Media files are not included.</div>
        <div class="row row-wrap mt-2">
          <button class="btn btn-primary" type="button" data-action="backup-export">${icon("downloads")}Export backup</button>
        </div>
        <div class="divider"></div>
        <div class="field-label">Restore from backup</div>
        <div class="warn-box mt-2">${icon("alert")}<div><strong>Importing replaces all current app data.</strong> Settings, subscriptions, Plex/Jellyfin credentials, cookies, the archive and library metadata will be overwritten with the backup. Media files are never deleted. Restart the container after importing.</div></div>
        <form data-form="backup-import" class="mt-2">
          <div class="input-group">
            <input type="file" name="file" accept=".zip,application/zip" required>
            <button class="btn btn-danger" type="submit">${icon("upload")}Import backup</button>
          </div>
          <div class="hint mt-1">Only .zip backups exported by YourTube Manager are accepted.</div>
        </form>
      </div>
    </section>
    <section class="panel mt-3">
      <div class="panel-head"><div class="panel-title">${icon("play")} Guided tour</div></div>
      <div class="panel-body">
        <div class="hint">Replay the interactive introduction to YourTube Manager. This walks through the dashboard, every settings section, Discover, downloads, the Library and the Archive.</div>
        <div class="save-row"><button class="btn btn-primary" type="button" data-action="restart-tour">${icon("play")}Restart intro tutorial</button></div>
      </div>
    </section>
    <section class="panel mt-3">
      <div class="panel-head"><div class="panel-title">${icon("refresh")} Last update result</div></div>
      <div class="panel-body">
        ${
          result
            ? `<div class="success-box mb-2">${icon("check")}<div>${esc(result.before || "?")} → ${esc(result.after || "?")}</div></div>
               <pre class="log">${esc(result.output || "No output")}</pre>`
            : `<div class="hint">No update has been run yet. The daily updater is ${s.auto_update_enabled ? `enabled for ${esc(s.auto_update_time)}` : "disabled"}.</div>`
        }
      </div>
    </section>
    <section class="panel mt-3">
      <div class="panel-head"><div class="panel-title">${icon("alert")} Maintenance</div></div>
      <div class="panel-body">
        <div class="hint">Remove completed, failed and cancelled jobs from the download history. Files on disk are never deleted.</div>
        <div class="save-row"><button class="btn btn-danger" data-action="clear-jobs">${icon("scissors")}Clear finished history</button></div>
      </div>
    </section>`;
}

async function exportDatabaseBackup(button) {
  await withBusy(button, async () => {
    const response = await fetch("/api/backup/export");
    if (!response.ok) {
      const text = await response.text();
      throw new Error(text || `Export failed (HTTP ${response.status})`);
    }
    const blob = await response.blob();
    const disposition = response.headers.get("content-disposition") || "";
    const match = disposition.match(/filename="?([^";]+)"?/i);
    const filename = match ? match[1] : "yourtube-manager-backup.zip";
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Backup downloaded", "success");
  });
}

async function importDatabaseBackup(form) {
  const fileInput = form.querySelector('input[type="file"]');
  if (!fileInput || !fileInput.files || !fileInput.files.length) {
    toast("Choose a backup .zip file first", "warn");
    return;
  }
  if (!window.confirm("Importing this backup replaces all current app data. Continue?")) return;
  const data = new FormData();
  data.append("file", fileInput.files[0]);
  const response = await api("/api/backup/import", {
    method: "POST",
    body: data,
    timeout: 600000,
  });
  await Promise.all([
    loadStatus().catch(() => {}),
    loadSettings().catch(() => {}),
  ]);
  updateSidebar();
  if (state.route === "settings") renderPage();
  const counts = response.counts || {};
  openModal(`
    <div class="modal">
      <div class="modal-head"><div class="panel-title">${icon("check")} Backup restored</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <div class="modal-body">
        <div class="success-box">${icon("check")}<div>${esc(response.message || "Backup restored successfully")}</div></div>
        <dl class="kv mt-2">
          <dt>Subscriptions</dt><dd>${fmtNumber(counts.channels || 0)}</dd>
          <dt>Archive entries</dt><dd>${fmtNumber(counts.archive || 0)}</dd>
        </dl>
        <div class="info-box mt-2">${icon("refresh")}<div>Restart the container to fully reload all background services with the restored data.</div></div>
      </div>
      <div class="modal-foot">
        <button class="btn btn-ghost" data-action="close-modal">Close</button>
        <button class="btn btn-primary" data-action="backup-reload">${icon("refresh")}Reload page</button>
      </div>
    </div>`);
  toast("Backup restored", "success", 8000);
}

function refreshMediaSections() {
  const plex = document.getElementById("plex-sections");
  if (plex) plex.innerHTML = mediaSectionsHtml("plex");
  const jelly = document.getElementById("jellyfin-sections");
  if (jelly) jelly.innerHTML = mediaSectionsHtml("jellyfin");
}

async function updateTemplatePreview() {
  const textarea = document.getElementById("naming-template");
  const preview = document.getElementById("template-preview");
  const warnings = document.getElementById("template-warnings");
  if (!textarea || !preview) return;
  const template = textarea.value.trim();
  if (!template) { preview.textContent = "—"; if (warnings) warnings.textContent = ""; return; }
  try {
    const result = await api("/api/template/preview", { method: "POST", body: { template } });
    preview.innerHTML = `<div class="mono">Video: ${esc(result.rendered)}</div><div class="mono hint mt-1">Playlist: 001_playlist_item.mp4</div><div class="mono hint">Channel video: example_video_title.mp4</div>`;
    if (warnings) {
      warnings.innerHTML = result.warnings.length
        ? `${icon("alert")} Unknown token${result.warnings.length === 1 ? "" : "s"}: <span class="mono">${result.warnings.map(esc).join(", ")}</span>`
        : "";
    }
  } catch (error) {
    preview.textContent = error.message;
  }
}

function formValues(form) {
  const values = {};
  $$("[name]", form).forEach((el) => {
    const name = el.name;
    if (!name || el.disabled) return;
    if (el.type === "checkbox") {
      values[name] = el.checked;
    } else if (el.type === "number") {
      if (el.value !== "") values[name] = Number(el.value);
    } else {
      values[name] = el.value;
    }
  });
  return values;
}

async function saveSettings(form, extra = {}) {
  const values = { ...formValues(form), ...extra };
  delete values.plex_section;
  delete values.jellyfin_section;
  delete values.sponsorblock_category;
  delete values.auto_download;
  const response = await api("/api/settings", { method: "PUT", body: { values } });
  state.settings = response.settings;
  await loadStatus();
  updateSidebar();
  toast("Settings saved", "success");
  const y = window.scrollY;
  renderPage();
  window.scrollTo(0, y);
}

// ---------------------------------------------------------------------------
// Modals
// ---------------------------------------------------------------------------

function openModal(html) {
  $("#modal-root").innerHTML = `<div class="modal-backdrop" role="dialog" aria-modal="true">${html}</div>`;
  enhanceInfoBoxes($("#modal-root"));
  window.setTimeout(() => {
    const focusable = $("#modal-root input, #modal-root textarea, #modal-root select");
    if (focusable) focusable.focus();
  }, 40);
}

function closeModal() { $("#modal-root").innerHTML = ""; }

function openDownloadModal() {
  openModal(`
    <div class="modal">
      <div class="modal-head"><div class="panel-title">${icon("downloads")} Add downloads</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <form data-form="manual-download">
        <div class="modal-body">
          <div class="field">
            <label>YouTube video URLs</label>
            <textarea name="urls" rows="6" placeholder="One URL per line&#10;https://www.youtube.com/watch?v=…" required></textarea>
            <div class="hint">Use your current download settings and naming scheme. Channel URLs belong on the Subscriptions page.</div>
          </div>
          <div class="stack mt-2">
            <label class="check"><input type="checkbox" name="force"><span>Queue even if the video is already in the library/archive</span></label>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-primary" type="submit">${icon("downloads")}Queue downloads</button>
        </div>
      </form>
    </div>`);
}

function backlogDefaultDate() {
  const date = new Date();
  date.setDate(date.getDate() - 90);
  return date.toISOString().slice(0, 10);
}

function updateBacklogFields() {
  const form = $("#modal-root form[data-form='add-channel-url']");
  if (!form) return;
  const mode = form.backlog_mode?.value || "last_n";
  const countField = document.getElementById("backlog-count-field");
  const dateField = document.getElementById("backlog-date-field");
  const fullNote = document.getElementById("backlog-full-note");
  if (countField) countField.style.display = mode === "last_n" ? "" : "none";
  if (dateField) dateField.style.display = mode === "from_date" ? "" : "none";
  if (fullNote) fullNote.style.display = mode === "full" ? "" : "none";
}

function openAddChannelModal(url = "") {
  const defaultDate = backlogDefaultDate();
  openModal(`
    <div class="modal">
      <div class="modal-head"><div class="panel-title">${icon("channels")} Add a YouTube channel</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <form data-form="add-channel-url">
        <div class="modal-body">
          <div class="field">
            <label>Channel URL or @handle</label>
            <input type="text" name="url" value="${esc(url)}" placeholder="https://www.youtube.com/@channel or @channel" required autocomplete="off">
          </div>
          <div class="field mt-2">
            <label>Videos to import now</label>
            <input type="hidden" name="backlog_mode" value="last_n">
            <div class="backlog-mode-cards" id="backlog-mode-cards">
              <button type="button" class="backlog-mode-card active" data-action="backlog-mode-card" data-mode="last_n">${icon("library")}Last N videos</button>
              <button type="button" class="backlog-mode-card" data-action="backlog-mode-card" data-mode="from_date">${icon("clock")}From date</button>
              <button type="button" class="backlog-mode-card" data-action="backlog-mode-card" data-mode="full">${icon("archive")}Full channel</button>
            </div>
            <div class="hint">This initial import runs in the background. Future checks keep using the channel's max-videos setting.</div>
          </div>
          <div class="field mt-2" id="backlog-count-field">
            <label>Number of recent videos</label>
            <input type="number" name="backlog_count" min="1" max="1000" value="10">
          </div>
          <div class="field mt-2" id="backlog-date-field" style="display:none">
            <label>Import videos uploaded on or after</label>
            <input type="date" name="backlog_after_date" value="${defaultDate}">
          </div>
          <div class="warn-box mt-2" id="backlog-full-note" style="display:none">
            ${icon("alert")}
            <div>Importing the entire channel can queue hundreds or thousands of videos and take a long time. Already-downloaded videos are skipped.</div>
          </div>
          <div class="stack mt-2">
            <label class="check"><input type="checkbox" name="auto_download" checked><span>Enable auto-download for new videos</span></label>
          </div>
          <div class="info-box mt-2">${icon("clock")}<div>Progress appears on the channel card while the initial import runs.</div></div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-primary" type="submit">${icon("plus")}Add channel</button>
        </div>
      </form>
    </div>`);
  updateBacklogFields();
}

function openChannelEditModal(channelId) {
  const channel = state.channels.find((c) => c.id === Number(channelId));
  if (!channel) { toast("Channel not found", "error"); return; }
  const template = channel.naming_template || "";
  openModal(`
    <div class="modal wide">
      <div class="modal-head"><div class="panel-title">${icon("edit")} Edit ${esc(channel.name || "channel")}</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <form data-form="channel-edit" data-id="${channel.id}">
        <div class="modal-body">
          <div class="form-grid">
            <div class="full">${field("Display name", `<input type="text" name="name" value="${esc(channel.name || "")}">`)}</div>
            <div>${field("Schedule mode", `<select name="schedule_mode" data-change="schedule-mode">
              <option value="interval" ${channel.schedule_mode === "interval" ? "selected" : ""}>Interval</option>
              <option value="cron" ${channel.schedule_mode === "cron" ? "selected" : ""}>Cron expression</option>
              <option value="manual" ${channel.schedule_mode === "manual" ? "selected" : ""}>Manual only</option>
            </select>`)}</div>
            <div id="interval-field">${field("Interval (minutes)", `<input type="number" name="interval_minutes" min="5" max="10080" value="${esc(channel.interval_minutes)}">`, "360 = every 6 hours.")}</div>
            <div id="cron-field">${field("Cron expression", `<input type="text" name="cron" value="${esc(channel.cron || "")}" placeholder="0 */6 * * *" spellcheck="false">`, "Standard 5-field cron. Use interval mode for simplicity.")}</div>
            <div>${field("Max videos per check", `<input type="number" name="max_videos" min="1" max="60" value="${esc(channel.max_videos)}">`, "Newest uploads inspected each check.")}</div>
            <div>${field("Last check", `<input type="text" value="${esc(fmtDateTime(channel.last_checked))}" disabled>`)}</div>
            <div class="full">${field("Naming template override", `<textarea name="naming_template" rows="3" spellcheck="false" placeholder="Leave blank to use the global template">${esc(template)}</textarea>`, "Optional. Overrides the global naming scheme for downloads from this channel.")}</div>
          </div>
          <div class="stack mt-2">
            <label class="check"><input type="checkbox" name="auto_download" ${channel.auto_download ? "checked" : ""}><span>Auto-download new videos</span></label>
            <label class="check"><input type="checkbox" name="enabled" ${channel.enabled ? "checked" : ""}><span>Channel enabled (include in checks)</span></label>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-primary" type="submit">${icon("check")}Save changes</button>
        </div>
      </form>
    </div>`);
  // The per-channel template override is currently applied via the global
  // settings only; show a small note rather than silently implying otherwise.
  const templateField = $("#modal-root textarea[name=naming_template]");
  if (templateField) templateField.placeholder = "Leave blank to use the global template";
  updateChannelScheduleVisibility();
}

function openImportModal() {
  openModal(`
    <div class="modal">
      <div class="modal-head"><div class="panel-title">${icon("channels")} Import channels</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <form data-form="import-channels">
        <div class="modal-body">
          <div class="field">
            <label>Channel URLs or @handles (one per line)</label>
            <textarea name="content" rows="8" placeholder="https://www.youtube.com/@projared/videos&#10;https://www.youtube.com/@RedLetterMedia/videos" required></textarea>
            <div class="hint">You can paste your existing <span class="code-inline">channels.txt</span> directly.</div>
          </div>
          <div class="stack mt-2">
            <label class="check"><input type="checkbox" name="auto_download" checked><span>Enable auto-download for imported channels</span></label>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-primary" type="submit">${icon("plus")}Import channels</button>
        </div>
      </form>
    </div>`);
}

function openImportArchiveModal() {
  openModal(`
    <div class="modal">
      <div class="modal-head"><div class="panel-title">${icon("database")} Import download archive</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <form data-form="import-archive">
        <div class="modal-body">
          <div class="field">
            <label>Archive contents</label>
            <textarea name="content" rows="9" placeholder="youtube jB373jZcrDY&#10;youtube DLlyCrvQKiE" required></textarea>
            <div class="hint">Paste your existing <span class="code-inline">archive.txt</span>. Prevent duplicate downloads after migrating.</div>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-ghost" type="button" data-action="close-modal">Cancel</button>
          <button class="btn btn-primary" type="submit">${icon("database")}Import archive</button>
        </div>
      </form>
    </div>`);
}

function openYoutubeSignInModal(message = "") {
  openModal(`
    <div class="modal wide">
      <div class="modal-head"><div class="panel-title">${icon("cookie")} Sign in to YouTube</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <div class="modal-body">
        ${message ? `<div class="warn-box mb-2">${icon("alert")}<div>${esc(message)}</div></div>` : ""}
        <div class="info-box">${icon("alert")}<div>
          Google blocks password logins inside download tools. Sign in normally at
          <a href="https://www.youtube.com" target="_blank" rel="noreferrer" style="text-decoration:underline">youtube.com</a>,
          then export the site cookies as <span class="code-inline">cookies.txt</span> (Netscape format) with a
          browser extension such as <em>Get cookies.txt LOCALLY</em>. Upload or paste them below.
          This app never receives your Google password.
        </div></div>
        <div class="ob-link-list mt-2">
          ${COOKIE_EXTENSION_LINKS.map(([label, url]) => `<a class="ob-link" href="${esc(url)}" target="_blank" rel="noreferrer">${icon("external")}<span>${esc(label)}</span></a>`).join("")}
        </div>
        <ol class="signin-steps mt-2">
          <li>Sign in to YouTube in your normal browser (a private window works well).</li>
          <li>Export <span class="code-inline">youtube.com</span> cookies in Netscape/includes-subdomains format, with HttpOnly included.</li>
          <li>Upload the file or paste its contents here.</li>
          <li>Return to <strong>Subscriptions → From subscriptions</strong> to choose channels.</li>
        </ol>
        <div class="warn-box mt-2">${icon("alert")}<div>
          YouTube rotates login cookies for security. If you keep using the same browser
          session after exporting, the exported copy can become invalid. Export fresh
          cookies and add them before using YouTube again in that session.
        </div></div>
        <div class="divider"></div>
        <div class="form-grid">
          <div>
            <div class="field-label">Upload cookies.txt</div>
            <form data-form="cookies-upload" class="mt-1">
              <div class="input-group">
                <input type="file" name="file" accept=".txt,text/plain" required>
                <button class="btn btn-primary" type="submit">Upload</button>
              </div>
            </form>
          </div>
          <div>
            <div class="field-label">Paste cookie contents</div>
            <form data-form="youtube-cookies-paste" class="mt-1">
              <textarea name="content" rows="5" placeholder="# Netscape HTTP Cookie File&#10;.youtube.com&#9;TRUE&#9;/&#9;TRUE&#9;..." required></textarea>
              <div class="row mt-1">
                <button class="btn btn-primary btn-sm" type="submit">${icon("cookie")}Save & verify</button>
              </div>
            </form>
          </div>
        </div>
        <div class="hint mt-2">Tip: if you already use yt-dlp on this machine, you can also generate a cookies.txt from your local browser profile with <span class="code-inline">yt-dlp --cookies-from-browser firefox --cookies cookies.txt --skip-download https://www.youtube.com</span>.</div>
      </div>
      <div class="modal-foot">
        <button class="btn btn-ghost" data-action="open-settings-cookies">${icon("settings")}Open cookie settings</button>
        <button class="btn btn-primary" data-action="close-modal">Done</button>
      </div>
    </div>`);
}

async function openSubscriptionsModal() {
  openModal(`
    <div class="modal">
      <div class="modal-head"><div class="panel-title">${icon("channels")} Your YouTube subscriptions</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <div class="modal-body"><div class="row"><div class="spinner sm"></div><span class="hint">Checking sign-in and loading subscriptions… Large accounts can take up to a minute.</span></div></div>
    </div>`);
  try {
    await refreshYoutubeAccount(true);
  } catch {
    /* status falls back to not signed in */
  }
  if (!state.youtube.status || !state.youtube.status.signed_in) {
    openYoutubeSignInModal(
      state.youtube.status?.error ||
        "Sign in to YouTube first, then import your subscriptions."
    );
    return;
  }
  try {
    const data = await api("/api/youtube/subscriptions", { timeout: 90000 });
    state.youtube.subscriptions = data.subscriptions || [];
    state.youtube.filter = "";
    renderSubscriptionsModal();
  } catch (error) {
    if (/timed out|timeout/i.test(error.message)) {
      closeModal();
      toast(error.message, "warn", 8000);
    } else {
      openYoutubeSignInModal(error.message);
    }
  }
}

function subscriptionRowHtml(sub) {
  const added = !!sub.added;
  const search = `${sub.name || ""} ${sub.handle || ""} ${sub.channel_id || ""}`.toLowerCase();
  const stats = [sub.subscriber_text, sub.video_text]
    .filter((value) => value && !String(value).startsWith("@"))
    .map(esc)
    .join(" · ");
  return `
    <div class="sub-row ${added ? "added" : ""}" data-id="${esc(sub.channel_id)}" data-search="${esc(search)}">
      <input type="checkbox" class="sub-select" ${added ? "disabled" : ""} title="Select channel">
      ${avatarHtml({ thumbnail: sub.thumbnail, name: sub.name }, 34)}
      <div class="sub-meta">
        <div class="sub-name">${esc(sub.name)}</div>
        <div class="sub-handle">${esc(sub.handle || sub.channel_id || "")}</div>
        ${stats ? `<div class="sub-stats">${stats}</div>` : ""}
      </div>
      ${added ? badge("already added", "badge-success") : ""}
      <label class="switch" title="Auto-download new releases">
        <input type="checkbox" class="sub-auto" ${added ? "disabled" : ""} ${sub.auto_download ? "checked" : ""}>
        <span class="track"></span>
        <span class="switch-label">auto</span>
      </label>
    </div>`;
}

function renderSubscriptionsModal() {
  const subscriptions = state.youtube.subscriptions || [];
  const available = subscriptions.filter((sub) => !sub.added).length;
  openModal(`
    <div class="modal wide">
      <div class="modal-head">
        <div class="panel-title">${icon("channels")} Your YouTube subscriptions</div>
        <span class="badge badge-accent">${fmtNumber(subscriptions.length)} found</span>
        <div class="spacer"></div>
        <button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button>
      </div>
      <div class="modal-body">
        <div class="info-box">${icon("channels")}<div>
          Select the channels to add. <strong>Auto-download is off by default</strong> — turn it on for the
          channels whose new releases you want fetched automatically. You can change this later on the
          Subscriptions page.
        </div></div>
        <div class="subs-toolbar mt-2">
          <input type="text" id="subs-search" placeholder="Filter subscriptions…" autocomplete="off">
          <button class="btn btn-sm" data-action="subs-select-all">Select all</button>
          <button class="btn btn-sm btn-ghost" data-action="subs-select-none">None</button>
          <label class="switch" title="Turn on auto-download for every selected channel">
            <input type="checkbox" id="subs-auto-all">
            <span class="track"></span>
            <span class="switch-label">auto all</span>
          </label>
          <span class="chip" id="subs-selected-count">0 selected</span>
        </div>
        <div class="subs-list mt-2" id="subs-list">
          ${
            subscriptions.length
              ? subscriptions.map(subscriptionRowHtml).join("")
              : emptyState("channels", "No subscriptions found", "If you recently subscribed, refresh your cookies and try again.")
          }
        </div>
      </div>
      <div class="modal-foot">
        <span class="hint grow">${available} available to add</span>
        <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
        <button class="btn btn-primary" data-action="subs-import" disabled>${icon("plus")}Add selected</button>
      </div>
    </div>`);
  updateSubsSelection();
}

function applySubsFilter() {
  const query = (document.getElementById("subs-search")?.value || "").toLowerCase().trim();
  $$("#subs-list .sub-row").forEach((row) => {
    row.classList.toggle("hidden", !!query && !row.dataset.search.includes(query));
  });
  updateSubsSelection();
}

function updateSubsSelection() {
  const rows = $$("#subs-list .sub-row:not(.added)");
  const selected = rows.filter((row) => row.querySelector(".sub-select")?.checked);
  const count = document.getElementById("subs-selected-count");
  if (count) count.textContent = `${selected.length} selected`;
  const button = document.querySelector('[data-action="subs-import"]');
  if (button) {
    button.disabled = selected.length === 0;
    const label = selected.length
      ? `Add ${selected.length} channel${selected.length === 1 ? "" : "s"}`
      : "Add selected";
    button.innerHTML = `${icon("plus")}${label}`;
  }
}

async function importSelectedSubscriptions(button) {
  const rows = $$("#subs-list .sub-row:not(.added)").filter(
    (row) => row.querySelector(".sub-select")?.checked
  );
  if (!rows.length) {
    toast("Select at least one subscription", "warn");
    return;
  }
  const lookup = new Map((state.youtube.subscriptions || []).map((sub) => [sub.channel_id, sub]));
  const items = rows.map((row) => {
    const sub = lookup.get(row.dataset.id) || {};
    return {
      channel_id: row.dataset.id,
      name: sub.name,
      url: sub.url,
      handle: sub.handle,
      thumbnail: sub.thumbnail,
      description: sub.description,
      auto_download: !!row.querySelector(".sub-auto")?.checked,
    };
  });
  await withBusy(button, async () => {
    const response = await api("/api/youtube/import-subscriptions", {
      method: "POST",
      body: { items },
    });
    closeModal();
    toast(response.message, "success");
    await loadChannels();
    if (state.route === "channels") refreshChannels();
    if (state.route === "settings") renderPage();
  });
}

function confirmDeleteChannel(channelId, name) {
  openModal(`
    <div class="modal">
      <div class="modal-head"><div class="panel-title">${icon("trash")} Remove channel</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <div class="modal-body">
        <p>Remove <strong>${esc(name || "this channel")}</strong> from your subscriptions?</p>
        <p class="hint mt-2">Downloaded files and download history are not deleted. Scheduled checks for this channel stop immediately.</p>
      </div>
      <div class="modal-foot">
        <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
        <button class="btn btn-danger" data-action="confirm-delete-channel" data-id="${channelId}">${icon("trash")}Remove</button>
      </div>
    </div>`);
}

async function showJobLog(jobId) {
  try {
    const response = await api(`/api/jobs/${jobId}`);
    const job = response.job;
    openModal(`
      <div class="modal wide">
        <div class="modal-head"><div class="panel-title">${icon("search")} Job #${job.id} log</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
        <div class="modal-body">
          <div class="row mb-2">${statusBadge(job.status)}<span class="hint truncate">${esc(job.title || job.url)}</span></div>
          ${job.error ? `<div class="warn-box mb-2">${icon("alert")}<div class="mono" style="white-space:pre-wrap">${esc(job.error_summary || job.error)}</div></div>` : ""}
          <pre class="log">${esc(job.log || "No log output recorded.")}</pre>
        </div>
        <div class="modal-foot">
          ${job.filepath ? `<button class="btn" data-action="copy-text" data-text="${esc(job.filepath)}">${icon("copy")}Copy path</button>` : ""}
          <button class="btn btn-primary" data-action="close-modal">Close</button>
        </div>
      </div>`);
  } catch (error) { toast(error.message, "error"); }
}

function showResultModal(title, bodyHtml) {
  openModal(`
    <div class="modal">
      <div class="modal-head"><div class="panel-title">${icon("check")} ${esc(title)}</div><div class="spacer"></div><button class="btn btn-sm btn-ghost btn-icon" data-action="close-modal">${icon("x")}</button></div>
      <div class="modal-body">${bodyHtml}</div>
      <div class="modal-foot"><button class="btn btn-primary" data-action="close-modal">Close</button></div>
    </div>`);
}

function updateChannelScheduleVisibility() {
  const modeEl = $("#modal-root select[name=schedule_mode]");
  if (!modeEl) return;
  const mode = modeEl.value;
  const interval = $("#interval-field");
  const cron = $("#cron-field");
  if (interval) interval.style.display = mode === "interval" ? "" : "none";
  if (cron) cron.style.display = mode === "cron" ? "" : "none";
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function queueDownload(url, force = false) {
  const response = await api("/api/jobs", { method: "POST", body: { url, force } });
  if (response.created && response.created.length) toast(response.message, "success");
  else toast(response.message || "Nothing to download", "info");
  await loadJobs();
  if (state.route === "dashboard") { await loadStatus(); updateSidebar(); refreshDashboard(); }
  if (state.route === "downloads") refreshDownloads();
}

async function toggleChannel(channelId, checked) {
  try {
    await api(`/api/channels/${channelId}`, { method: "PATCH", body: { auto_download: checked } });
    toast(checked ? "Auto-download enabled" : "Auto-download disabled", "success");
    await loadChannels();
    if (state.route === "channels") refreshChannels();
  } catch (error) {
    toast(error.message, "error");
    await loadChannels();
    if (state.route === "channels") refreshChannels();
  }
}

async function checkChannel(channelId) {
  const response = await api(`/api/channels/${channelId}/check`, { method: "POST" });
  toast(response.message || "Channel check started", "info");
}

async function deleteChannel(channelId) {
  await api(`/api/channels/${channelId}`, { method: "DELETE" });
  closeModal();
  toast("Channel removed", "success");
  await loadChannels();
  if (state.route === "channels") refreshChannels();
}

async function cancelJob(jobId) {
  await api(`/api/jobs/${jobId}/cancel`, { method: "POST" });
  toast("Download cancelled", "info");
  await loadJobs();
  if (state.route === "downloads") refreshDownloads();
  if (state.route === "dashboard") { await loadStatus(); refreshDashboard(); }
}

async function retryJob(jobId) {
  await api(`/api/jobs/${jobId}/retry`, { method: "POST" });
  toast("Download re-queued", "success");
  await loadJobs();
  if (state.route === "downloads") refreshDownloads();
  if (state.route === "dashboard") { await loadStatus(); refreshDashboard(); }
}

async function deleteJob(jobId) {
  await api(`/api/jobs/${jobId}`, { method: "DELETE" });
  toast("Removed from history", "info");
  await loadJobs();
  if (state.route === "downloads") refreshDownloads();
  if (state.route === "dashboard") refreshDashboard();
}

async function clearJobs() {
  const response = await api("/api/jobs/clear", { method: "POST" });
  toast(`Removed ${response.removed} finished job(s)`, "success");
  await loadJobs();
  if (state.route === "downloads") refreshDownloads();
  if (state.route === "dashboard") refreshDashboard();
}

async function testPath(button) {
  const input = document.getElementById("download-dir");
  const result = document.getElementById("path-test-result");
  if (!input || !result) return;
  await withBusy(button, async () => {
    try {
      const response = await api("/api/settings/test-path", { method: "POST", body: { path: input.value } });
      if (response.ok) {
        result.innerHTML = `<div class="success-box">${icon("check")}<div>Writable: <span class="mono">${esc(response.path)}</span>${response.disk ? ` · ${fmtBytes(response.disk.free)} free` : ""}</div></div>`;
      } else {
        result.innerHTML = `<div class="warn-box">${icon("alert")}<div>${esc(response.error || "Path is not writable")}</div></div>`;
      }
    } catch (error) {
      result.innerHTML = `<div class="warn-box">${icon("alert")}<div>${esc(error.message)}</div></div>`;
    }
  });
}

async function checkForUpdates(button) {
  await withBusy(button, async () => {
    try {
      const result = await api("/api/update/check");
      if (result.update_available) toast(`Update available: ${result.current} → ${result.latest}`, "warn");
      else toast(`yt-dlp is up to date (${result.current})`, "success");
      await Promise.all([loadStatus(), loadSettings()]);
      updateSidebar();
      if (state.route === "settings") renderPage();
      if (state.route === "dashboard") refreshDashboard();
    } catch (error) { toast(error.message, "error"); }
  });
}

async function runUpdate(button) {
  await withBusy(button, async () => {
    toast("Updating yt-dlp…", "info");
    try {
      const result = await api("/api/update/run", { method: "POST" });
      await Promise.all([loadStatus(), loadSettings()]);
      updateSidebar();
      const ok = result.ok;
      toast(ok ? `yt-dlp updated to ${result.after}` : "Update finished with warnings", ok ? "success" : "warn");
      if (state.route === "settings") renderPage();
      if (state.route === "dashboard") refreshDashboard();
      showResultModal(
        ok ? "yt-dlp updated" : "Update result",
        `<dl class="kv mb-2"><dt>Before</dt><dd class="mono">${esc(result.before || "—")}</dd><dt>After</dt><dd class="mono">${esc(result.after || "—")}</dd></dl><pre class="log">${esc(result.output || "No output")}</pre>`
      );
    } catch (error) { toast(error.message, "error"); }
  });
}

async function testMedia(server, button) {
  const url = server === "plex" ? document.getElementById("plex-url")?.value : document.getElementById("jellyfin-url")?.value;
  const token = server === "plex" ? document.getElementById("plex-token")?.value : document.getElementById("jellyfin-key")?.value;
  const resultEl = document.getElementById(`${server}-test-result`);
  await withBusy(button, async () => {
    try {
      const result = await api("/api/media/test", { method: "POST", body: { server, url, token } });
      state.media[server] = result;
      if (resultEl) {
        resultEl.innerHTML = `<div class="success-box">${icon("check")}<div>Connected to <strong>${esc(result.server || server)}</strong>${result.version ? ` (v${esc(result.version)})` : ""} · ${result.sections?.length || 0} librar${result.sections?.length === 1 ? "y" : "ies"}</div></div>`;
      }
      refreshMediaSections();
      toast(`Connected to ${result.server || server}`, "success");
    } catch (error) {
      state.media[server] = { error: error.message };
      if (resultEl) resultEl.innerHTML = `<div class="warn-box">${icon("alert")}<div>${esc(error.message)}</div></div>`;
      refreshMediaSections();
      toast(error.message, "error");
    }
  });
}

async function scanMedia(server, button) {
  await withBusy(button, async () => {
    try {
      const result = await api("/api/media/scan", { method: "POST", body: { server } });
      const parts = Object.entries(result.results || {}).map(([name, value]) => `${name}: ${value.ok ? "triggered" : "failed"}`);
      toast(`Rescan ${result.ok ? "triggered" : "failed"}${parts.length ? ` (${parts.join(", ")})` : ""}`, result.ok ? "success" : "error");
      await loadStatus();
      updateSidebar();
      if (state.route === "settings") renderPage();
      if (state.route === "dashboard") refreshDashboard();
    } catch (error) { toast(error.message, "error"); }
  });
}

async function submitManualDownload(form) {
  const urls = String(form.urls.value || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!urls.length) { toast("Enter at least one URL", "warn"); return; }
  const force = !!form.force?.checked;
  const response = await api("/api/jobs", { method: "POST", body: { urls, force } });
  closeModal();
  toast(response.message, response.created?.length ? "success" : "info");
  await loadJobs();
  if (state.route === "downloads") refreshDownloads();
  if (state.route === "dashboard") { await loadStatus(); updateSidebar(); refreshDashboard(); }
}

async function submitChannelEdit(form) {
  const id = Number(form.dataset.id);
  const values = formValues(form);
  if (values.schedule_mode === "cron" && !String(values.cron || "").trim()) {
    toast("Enter a cron expression or choose interval mode", "warn");
    return;
  }
  if (!String(values.name || "").trim()) delete values.name;
  await api(`/api/channels/${id}`, { method: "PATCH", body: values });
  closeModal();
  toast("Channel updated", "success");
  await loadChannels();
  if (state.route === "channels") refreshChannels();
}

async function submitAddChannel(form) {
  const url = String(form.url.value || "").trim();
  if (!url) return;
  const autoDownload = !!form.auto_download?.checked;
  const mode = String(form.backlog_mode?.value || "last_n");
  const body = { url, auto_download: autoDownload, backlog_mode: mode };
  if (mode === "last_n") {
    const count = Number(form.backlog_count?.value);
    if (!count || count < 1) {
      toast("Enter how many recent videos to import", "warn");
      return;
    }
    body.backlog_count = count;
  } else if (mode === "from_date") {
    const after = String(form.backlog_after_date?.value || "").trim();
    if (!after) {
      toast("Choose a start date for the import", "warn");
      return;
    }
    body.backlog_after_date = after;
  }
  const response = await api("/api/channels", { method: "POST", body });
  if (response.already_exists) {
    closeModal();
    toast("Channel is already in your list", "info");
    return;
  }
  const channelUrl = response.channel?.url || url;
  if (state.discover.channels?.length) {
    state.discover.channels = state.discover.channels.map((item) =>
      item.url === url || item.url === channelUrl ? { ...item, added: true } : item
    );
    if (state.route === "discover") renderDiscoverResults();
  }
  closeModal();
  toast("Channel added — initial import started", "success");
  await loadChannels();
  if (state.route === "channels") refreshChannels();
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------

document.addEventListener("click", async (event) => {
  const backdrop = event.target.closest(".modal-backdrop");
  if (backdrop && event.target === backdrop) { closeModal(); return; }

  const el = event.target.closest("[data-action]");
  if (!el) return;
  const action = el.dataset.action;
  try {
    if (action.startsWith("onboarding-")) {
      await handleOnboardingAction(action, el);
      return;
    }
    switch (action) {
      case "close-modal": closeModal(); break;
      case "toggle-mobile-menu": toggleMobileMenu(); break;
      case "open-download-modal": openDownloadModal(); break;
      case "open-add-channel": openAddChannelModal(); break;
      case "open-import": openImportModal(); break;
      case "open-import-archive": openImportArchiveModal(); break;
      case "open-subscriptions": await openSubscriptionsModal(); break;
      case "open-signin": openYoutubeSignInModal(); break;
      case "check-youtube": await withBusy(el, () => refreshYoutubeAccount(true)); break;
      case "open-settings-cookies":
        closeModal();
        state.settingsTab = "cookies";
        if (state.route === "settings") renderPage();
        else window.location.hash = "#/settings";
        break;
      case "media-tab": {
        state.mediaPage.tab = el.dataset.tab;
        if (el.dataset.tab === "naming" && !state.mediaPage.naming.data && !state.mediaPage.naming.loading) {
          await loadMediaNaming();
        } else {
          renderPage();
        }
        break;
      }
      case "media-refresh":
        if (state.mediaPage.tab === "naming") {
          await withBusy(el, () => loadMediaNaming(true));
        } else {
          await withBusy(el, async () => {
            await loadMediaOverview(true);
            renderPage();
          });
        }
        break;
      case "media-review-names":
        state.mediaPage.tab = "naming";
        state.mediaPage.naming.server = el.dataset.server === "jellyfin" ? "jellyfin" : "plex";
        state.mediaPage.naming.offset = 0;
        state.mediaPage.naming.filter = "needs";
        state.mediaPage.naming.query = "";
        state.mediaPage.naming.data = null;
        state.mediaPage.naming.error = "";
        await loadMediaNaming();
        break;
      case "media-configure":
        closeModal();
        state.settingsTab = "media";
        if (state.route === "settings") renderPage();
        else window.location.hash = "#/settings";
        break;
      case "media-test": await mediaTestSaved(el.dataset.server, el); break;
      case "media-scan":
        await scanMedia(el.dataset.server, el);
        await loadMediaOverview(true);
        if (state.route === "media") renderPage();
        break;
      case "media-scan-all":
        await scanMedia("both", el);
        await loadMediaOverview(true);
        if (state.route === "media") renderPage();
        break;
      case "media-naming-server":
        state.mediaPage.naming.server = el.dataset.server === "jellyfin" ? "jellyfin" : "plex";
        state.mediaPage.naming.offset = 0;
        state.mediaPage.naming.selected = new Set();
        state.mediaPage.naming.edits = {};
        state.mediaPage.naming.data = null;
        await loadMediaNaming();
        break;
      case "media-naming-filter":
        state.mediaPage.naming.filter = el.dataset.filter === "all" ? "all" : "needs";
        state.mediaPage.naming.offset = 0;
        state.mediaPage.naming.selected = new Set();
        await loadMediaNaming();
        break;
      case "media-naming-reload": await withBusy(el, () => loadMediaNaming(true)); break;
      case "media-naming-select-page": {
        const naming = state.mediaPage.naming;
        (naming.data?.items || []).forEach((item) => naming.selected.add(item.id));
        $$(".name-select").forEach((box) => { box.checked = true; });
        updateNamingSelectionUi();
        break;
      }
      case "media-naming-clear": {
        state.mediaPage.naming.selected = new Set();
        $$(".name-select").forEach((box) => { box.checked = false; });
        updateNamingSelectionUi();
        break;
      }
      case "media-naming-apply": await applyMediaNaming(el); break;
      case "media-naming-page": {
        const offset = Number(el.dataset.offset) || 0;
        state.mediaPage.naming.offset = Math.max(0, offset);
        state.mediaPage.naming.selected = new Set();
        await loadMediaNaming();
        break;
      }
      case "archive-refresh":
        await withBusy(el, () => loadArchive(true));
        break;
      case "archive-filter-channel":
        state.archivePage.channel = el.dataset.channel || "";
        state.archivePage.query = "";
        state.archivePage.offset = 0;
        await loadArchive();
        break;
      case "archive-clear-channel":
        state.archivePage.channel = "";
        state.archivePage.offset = 0;
        await loadArchive();
        break;
      case "archive-redownload-channel": {
        const page = state.archivePage;
        await withBusy(el, async () => {
          const ids = await archiveMatchingIds();
          await archiveRedownload(ids, `videos from ${page.channel}`);
        });
        break;
      }
      case "archive-remove-channel": {
        const page = state.archivePage;
        await withBusy(el, async () => {
          const ids = await archiveMatchingIds();
          await archiveRemove(ids, `entries from ${page.channel}`);
        });
        break;
      }
      case "archive-select-page":
        (state.archivePage.items || []).forEach((item) => state.archivePage.selected.add(item.video_id));
        $$(".archive-select").forEach((box) => { box.checked = true; });
        updateArchiveSelectionUi();
        break;
      case "archive-clear-selection":
        state.archivePage.selected = new Set();
        $$(".archive-select").forEach((box) => { box.checked = false; });
        updateArchiveSelectionUi();
        break;
      case "archive-redownload-selected":
        await archiveRedownload(archiveIdsFromSelection(), "selected videos");
        break;
      case "archive-remove-selected":
        await archiveRemove(archiveIdsFromSelection(), "selected entries");
        break;
      case "archive-redownload-row":
        await archiveRedownload([el.dataset.id], "video");
        break;
      case "archive-remove-row":
        await archiveRemove([el.dataset.id], "archive entry");
        break;
      case "archive-page": {
        const offset = Number(el.dataset.offset) || 0;
        state.archivePage.offset = Math.max(0, offset);
        state.archivePage.selected = new Set();
        await loadArchive();
        break;
      }
      case "archive-index-start":
        await archiveStartIndex(el, false);
        break;
      case "archive-index-retry":
        await archiveStartIndex(el, true);
        break;
      case "archive-index-pause":
        await archivePauseResume(el, "pause");
        break;
      case "archive-index-resume":
        await archivePauseResume(el, "resume");
        break;
      case "library-refresh":
        await withBusy(el, () => loadLibrary(true));
        break;
      case "library-tab":
        state.libraryPage.tab = el.dataset.tab || "videos";
        state.libraryPage.query = "";
        state.libraryPage.offset = 0;
        state.libraryPage.items = [];
        state.libraryPage.channels = [];
        state.libraryPage.matched = 0;
        state.libraryPage.selected = new Set();
        await loadLibrary();
        break;
      case "library-open-channel":
        state.libraryPage.channel = el.dataset.channel || "";
        state.libraryPage.query = "";
        state.libraryPage.offset = 0;
        state.libraryPage.items = [];
        state.libraryPage.matched = 0;
        state.libraryPage.selected = new Set();
        closeModal();
        await loadLibrary();
        break;
      case "library-back":
      case "library-clear-channel":
        state.libraryPage.channel = "";
        state.libraryPage.query = "";
        state.libraryPage.offset = 0;
        state.libraryPage.items = [];
        state.libraryPage.matched = 0;
        state.libraryPage.selected = new Set();
        await loadLibrary();
        break;
      case "library-page":
        state.libraryPage.offset = Math.max(0, Number(el.dataset.offset) || 0);
        state.libraryPage.items = [];
        state.libraryPage.selected = new Set();
        state.libraryPage.lastSelectedKey = "";
        await loadLibrary();
        break;
      case "library-select": {
        toggleLibrarySelection(el.dataset.id, event.shiftKey);
        break;
      }
      case "library-card-click": {
        const page = state.libraryPage;
        const key = el.dataset.id;
        if (page.selected.size > 0) {
          toggleLibrarySelection(key, event.shiftKey);
        } else {
          openLibraryPlayer(libraryItem(key));
        }
        break;
      }
      case "library-clear-selection":
        state.libraryPage.selected = new Set();
        state.libraryPage.lastSelectedKey = "";
        updateLibrarySelectionUi();
        break;
      case "library-bulk-delete":
        openLibraryBulkDeleteModal();
        break;
      case "library-view": {
        const view = el.dataset.view === "list" ? "list" : "grid";
        state.libraryPage.view = view;
        localStorage.setItem("ytm-library-view", view);
        renderPage();
        break;
      }
      case "library-more":
        openLibraryMoreMenu();
        break;
      case "backlog-mode-card": {
        const form = el.closest("form");
        if (form?.backlog_mode) form.backlog_mode.value = el.dataset.mode || "last_n";
        $$(".backlog-mode-card").forEach((card) => card.classList.toggle("active", card === el));
        updateBacklogFields();
        break;
      }

      case "library-export":
        closeModal();
        libraryExportCsv();
        break;
      case "library-play":
        openLibraryPlayer(libraryItem(el.dataset.id));
        break;
      case "library-edit":
        openLibraryEditModal(libraryItem(el.dataset.id));
        break;
      case "library-delete":
        openLibraryDeleteModal(libraryItem(el.dataset.id));
        break;
      case "library-copy-path": {
        const item = libraryItem(el.dataset.id);
        copyText(item?.filepath || "");
        break;
      }
      case "library-redownload": {
        const item = libraryItem(el.dataset.id);
        await withBusy(el, () => libraryRedownload(item));
        break;
      }
      case "library-identify":
        openLibraryIdentifyModal(libraryItem(el.dataset.id));
        break;
      case "library-unmatch": {
        const item = libraryItem(el.dataset.id);
        if (!item) break;
        if (!window.confirm(`Remove the YouTube ID association from "${item.title}"? The title will be reset from the file name.`)) break;
        await withBusy(el, async () => {
          await api(`/api/library/${encodeURIComponent(item.key)}/unmatch`, {
            method: "POST",
            timeout: 60000,
          });
          closeModal();
          toast("Video ID removed", "success");
          clearLibraryCache(); await loadLibrary();
        });
        break;
      }
      case "library-mark-no-id": {
        const item = libraryItem(el.dataset.id);
        if (!item) break;
        await withBusy(el, async () => {
          await api(`/api/library/${encodeURIComponent(item.key)}/no-id`, {
            method: "POST",
            timeout: 60000,
          });
          closeModal();
          toast("Video marked as no ID", "success");
          clearLibraryCache(); await loadLibrary();
        });
        break;
      }
      case "library-dismiss-recommendations": {
        const box = document.getElementById("library-recommendations");
        if (box) box.remove();
        const input = document.querySelector('#modal-root form[data-form="library-youtube-search"] input[name="query"]');
        if (input) {
          input.scrollIntoView({ block: "center" });
          input.focus();
          input.select();
        }
        break;
      }
      case "library-use-search-result": {
        const key = el.dataset.id;
        const videoId = el.dataset.videoId;
        if (!key || !videoId) break;
        await withBusy(el, async () => {
          const response = await api(
            `/api/library/${encodeURIComponent(key)}/video-id`,
            { method: "POST", body: { video_id: videoId }, timeout: 120000 }
          );
          closeModal();
          toast(
            response.item?.id_error
              ? "ID saved, but metadata could not be fetched"
              : "YouTube ID attached",
            response.item?.id_error ? "warn" : "success"
          );
          clearLibraryCache(); await loadLibrary();
        });
        break;
      }
      case "library-auto-identify": {
        const item = libraryItem(el.dataset.id);
        if (!item) break;
        await withBusy(el, async () => {
          const response = await api(
            `/api/library/${encodeURIComponent(item.key)}/identify`,
            { method: "POST", timeout: 120000 }
          );
          if (response.matched) {
            closeModal();
            toast("YouTube ID matched", "success");
          } else {
            const nextItem = response.item || item;
            openLibraryIdentifyModal(nextItem, response.recommendations || []);
            toast(
              (response.recommendations || []).length
                ? "No confident match. Review the suggested videos."
                : "No confident YouTube match found",
              "warn",
              6000
            );
          }
          clearLibraryCache(); await loadLibrary();
        });
        break;
      }
      case "library-identify-bulk":
        openLibraryIdentifyBulkModal();
        break;
      case "library-metadata-update": {
        const scope = el.dataset.scope === "channel" ? "channel" : "all";
        const channel = el.dataset.channel || "";
        await withBusy(el, async () => {
          const preview = await api("/api/library/metadata/update", {
            method: "POST",
            body: { scope, channel, dry_run: true },
            timeout: 120000,
          });
          const candidates = Number(preview.candidates) || 0;
          if (!candidates) {
            toast("No matched videos are missing metadata", "info");
            return;
          }
          openMetadataUpdateConfirmModal(scope, channel, candidates);
        });
        break;
      }
      case "library-identify-pause":
        await withBusy(el, async () => {
          state.libraryPage.identifyStatus = await api(
            "/api/library/identify/pause",
            { method: "POST", timeout: 30000 }
          );
          refreshLibraryIdentifyBanner();
        });
        break;
      case "library-identify-resume":
        await withBusy(el, async () => {
          state.libraryPage.identifyStatus = await api(
            "/api/library/identify/resume",
            { method: "POST", timeout: 30000 }
          );
          refreshLibraryIdentifyBanner();
        });
        break;
      case "library-identify-stop":
        await withBusy(el, async () => {
          state.libraryPage.identifyStatus = await api(
            "/api/library/identify/stop",
            { method: "POST", timeout: 30000 }
          );
          refreshLibraryIdentifyBanner();
        });
        break;
      case "subs-select-all": {
        $$("#subs-list .sub-row:not(.added)").forEach((row) => {
          if (!row.classList.contains("hidden")) {
            const box = row.querySelector(".sub-select");
            if (box) box.checked = true;
          }
        });
        updateSubsSelection();
        break;
      }
      case "subs-select-none":
        $$("#subs-list .sub-select").forEach((box) => {
          if (!box.disabled) box.checked = false;
        });
        updateSubsSelection();
        break;
      case "subs-import": await importSelectedSubscriptions(el); break;
      case "open-media-settings":
        state.settingsTab = "media";
        window.location.hash = "#/settings";
        break;
      case "discover-tab":
        state.discover.tab = el.dataset.tab;
        if (state.discover.query) runDiscoverSearch();
        else renderDiscoverResults();
        break;
      case "add-channel-result": {
        openAddChannelModal(el.dataset.url || "");
        break;
      }
      case "browse-channel":
        closeModal();
        openChannelBrowser(el.dataset.url, el.dataset.name);
        break;
      case "channel-sort": {
        const browser = state.channelBrowser;
        if (browser.loading) {
          toast("Wait for the current video list to finish loading", "info");
          break;
        }
        const sort = el.dataset.sort;
        if (sort === browser.sort) break;
        browser.sort = sort;
        browser.offset = 0;
        browser.items = [];
        browser.hasMore = false;
        browser.limited = false;
        await loadChannelVideos(true);
        break;
      }
      case "channel-load-more":
        await loadChannelVideos(false);
        break;
      case "channel-refresh":
        await withBusy(el, () => loadChannelVideos(true, true));
        break;
      case "download-video":
        await withBusy(el, () => queueDownload(el.dataset.url, el.dataset.force === "1"));
        break;
      case "channel-row-open": await openChannelDrawer(Number(el.dataset.id)); break;
      case "channel-drawer-close": closeChannelDrawer(); break;
      case "channel-menu": openChannelMenu(Number(el.dataset.id)); break;
      case "channel-more": openChannelsMoreMenu(); break;
      case "downloads-more": openDownloadsMoreMenu(); break;
      case "channel-toggle-enabled": {
        await withBusy(el, async () => {
          await api(`/api/channels/${Number(el.dataset.id)}`, { method: "PATCH", body: { enabled: el.dataset.enabled === "1" } });
          closeModal();
          await loadChannels();
          if (state.route === "channels") refreshChannels();
        });
        break;
      }
      case "check-channel": await withBusy(el, () => checkChannel(Number(el.dataset.id))); break;
      case "edit-channel": openChannelEditModal(Number(el.dataset.id)); break;
      case "delete-channel": confirmDeleteChannel(Number(el.dataset.id), el.dataset.name); break;
      case "confirm-delete-channel": await withBusy(el, () => deleteChannel(Number(el.dataset.id))); break;
      case "check-all":
        await withBusy(el, async () => {
          const response = await api("/api/channels/check-all", { method: "POST" });
          toast(response.message, "success");
        });
        break;
      case "jobs-filter":
        state.jobsFilter = el.dataset.filter;
        refreshDownloads();
        break;
      case "refresh-jobs": await withBusy(el, async () => { await loadJobs(); refreshDownloads(); }); break;
      case "retry-failed":
        await withBusy(el, async () => {
          const response = await api("/api/jobs/retry-failed", { method: "POST" });
          toast(response.message, "success");
          await loadJobs();
          if (state.route === "downloads") refreshDownloads();
          if (state.route === "dashboard") refreshDashboard();
        });
        break;
      case "job-archive-ignore": {
        const jobId = Number(el.dataset.id);
        const videoId = el.dataset.video || "";
        if (!videoId) { toast("No video ID available to archive", "warn"); break; }
        await withBusy(el, async () => {
          await api("/api/import/archive", {
            method: "POST",
            body: { content: `youtube ${videoId}` },
            timeout: 60000,
          });
          await api(`/api/jobs/${jobId}`, { method: "DELETE" });
          toast("Added to archive — future downloads will skip this video", "success", 7000);
          await loadJobs();
          if (state.route === "downloads") refreshDownloads();
          if (state.route === "dashboard") refreshDashboard();
        });
        break;
      }
      case "cancel-job": await withBusy(el, () => cancelJob(Number(el.dataset.id))); break;
      case "retry-job": await withBusy(el, () => retryJob(Number(el.dataset.id))); break;
      case "delete-job": await withBusy(el, () => deleteJob(Number(el.dataset.id))); break;
      case "clear-jobs": await withBusy(el, clearJobs); break;
      case "restart-tour": startTour(true); break;
      case "backup-export": await exportDatabaseBackup(el); break;
      case "backup-reload": window.location.reload(); break;
      case "job-log": await showJobLog(Number(el.dataset.id)); break;
      case "copy-text": copyText(el.dataset.text); break;
      case "settings-tab":
        state.settingsTab = el.dataset.tab;
        renderPage();
        break;
      case "test-path": await testPath(el); break;
      case "check-update": await checkForUpdates(el); break;
      case "run-update": await runUpdate(el); break;
      case "test-plex": await testMedia("plex", el); break;
      case "test-jellyfin": await testMedia("jellyfin", el); break;
      case "scan-plex": await scanMedia("plex", el); break;
      case "scan-jellyfin": await scanMedia("jellyfin", el); break;
      case "scan-both": await scanMedia("both", el); break;
      case "delete-cookies":
        if (!window.confirm("Delete the stored cookies file?")) return;
        await withBusy(el, async () => {
          await api("/api/cookies", { method: "DELETE" });
          state.youtube.status = null;
          toast("Cookies file deleted", "success");
          await loadSettings();
          renderPage();
        });
        break;
      default: break;
    }
  } catch (error) {
    toast(error.message, "error");
  }
});

document.addEventListener("change", async (event) => {
  const target = event.target;
  if (target.classList?.contains("ob-sub-select") || target.classList?.contains("ob-sub-auto")) {
    const row = target.closest(".ob-sub-row");
    const id = row?.dataset.id;
    if (!id) return;
    const ob = state.onboarding;
    if (target.classList.contains("ob-sub-select")) {
      if (target.checked) ob.subsSelected.add(id);
      else ob.subsSelected.delete(id);
      const button = document.querySelector('[data-action="onboarding-import-subs"]');
      if (button) {
        const count = ob.subsSelected.size;
        button.disabled = count === 0;
        button.innerHTML = `${icon("plus")}Add ${count || ""} selected`;
      }
    } else if (target.checked) ob.subsAuto.add(id);
    else ob.subsAuto.delete(id);
    return;
  }
  if (target.id === "ob-sponsorblock-enabled") {
    $$(".ob-sb-category").forEach((box) => { box.disabled = !target.checked; });
    return;
  }
  if (target.id === "subs-auto-all") {
    $$("#subs-list .sub-row:not(.added) .sub-auto").forEach((box) => {
      if (!box.disabled) box.checked = target.checked;
    });
    return;
  }
  if (target.classList?.contains("sub-select") || target.classList?.contains("sub-auto")) {
    updateSubsSelection();
    return;
  }
  if (target.classList?.contains("name-select")) {
    const naming = state.mediaPage.naming;
    if (target.checked) naming.selected.add(target.dataset.id);
    else naming.selected.delete(target.dataset.id);
    updateNamingSelectionUi();
    return;
  }
  if (target.classList?.contains("archive-select")) {
    const page = state.archivePage;
    if (target.checked) page.selected.add(target.dataset.id);
    else page.selected.delete(target.dataset.id);
    updateArchiveSelectionUi();
    return;
  }
  const el = target.closest("[data-change]");
  if (!el) return;
  const kind = el.dataset.change;
  if (kind === "channel-filter") {
    state.channelFilter = el.value;
    const grid = document.getElementById("channels-grid");
    if (grid) grid.innerHTML = channelsGridHtml();
  } else if (kind === "toggle-channel") {
    await toggleChannel(Number(el.dataset.id), el.checked);
  } else if (kind === "backlog-mode") {
    updateBacklogFields();
  } else if (kind === "schedule-mode") {
    updateChannelScheduleVisibility();
  } else if (kind === "format-preset") {
    const selector = document.getElementById("format-selector");
    if (selector && el.value !== "custom") selector.value = el.value;
  } else if (kind === "sponsorblock") {
    $$(".sb-category").forEach((box) => { box.disabled = !el.checked; });
  } else if (kind === "media-naming-limit") {
    state.mediaPage.naming.limit = Number(el.value) || 50;
    state.mediaPage.naming.offset = 0;
    state.mediaPage.naming.selected = new Set();
    await loadMediaNaming();
  } else if (kind === "archive-sort") {
    state.archivePage.sort = el.value;
    state.archivePage.offset = 0;
    await loadArchive();
  } else if (kind === "archive-channel-filter") {
    state.archivePage.channel = el.value;
    state.archivePage.offset = 0;
    await loadArchive();
  } else if (kind === "archive-limit") {
    state.archivePage.limit = Number(el.value) || 50;
    state.archivePage.offset = 0;
    await loadArchive();
  } else if (kind === "library-channel-select") {
    state.libraryPage.channel = el.value || "";
    state.libraryPage.offset = 0;
    state.libraryPage.items = [];
    state.libraryPage.selected = new Set();
    await loadLibrary();
  } else if (kind === "library-sort") {
    if (state.libraryPage.channel) {
      state.libraryPage.channelSort = el.value;
    } else {
      state.libraryPage.sort = el.value;
    }
    state.libraryPage.offset = 0;
    state.libraryPage.items = [];
    state.libraryPage.selected = new Set();
    await loadLibrary();
  } else if (kind === "library-limit") {
    state.libraryPage.limit = Number(el.value) || 48;
    state.libraryPage.offset = 0;
    state.libraryPage.items = [];
    state.libraryPage.selected = new Set();
    await loadLibrary();
  } else if (kind === "library-bulk-action") {
    await runLibraryBulkAction(el.value);
  } else if (kind === "naming-preset") {
    const textarea = document.getElementById("naming-template");
    if (textarea && el.value) {
      textarea.value = el.value;
      updateTemplatePreview();
    }
  }
});

document.addEventListener("input", (event) => {
  if (event.target && event.target.id === "ob-archive-content") {
    state.onboarding.archiveDraft = event.target.value;
  }
  if (event.target && event.target.id === "ob-channels-content") {
    state.onboarding.channelsDraft = event.target.value;
  }
  if (event.target && event.target.closest?.('form[data-form="onboarding-cookies-paste"]')) {
    state.onboarding.cookieDraft = event.target.value;
  }
  if (event.target && event.target.id === "naming-template") {
    window.clearTimeout(state.previewTimer);
    state.previewTimer = window.setTimeout(updateTemplatePreview, 280);
  }
  if (event.target && event.target.id === "subs-search") {
    applySubsFilter();
  }
  if (event.target && event.target.classList?.contains("name-input")) {
    const naming = state.mediaPage.naming;
    const id = event.target.dataset.id;
    naming.edits[id] = event.target.value;
    if (!naming.selected.has(id)) {
      naming.selected.add(id);
      const row = event.target.closest(".name-row");
      const box = row?.querySelector(".name-select");
      if (box) box.checked = true;
      updateNamingSelectionUi();
    }
  }
});

document.addEventListener("submit", async (event) => {
  const form = event.target.closest("form[data-form]");
  if (!form) return;
  event.preventDefault();
  const submit = form.querySelector('button[type="submit"]');
  try {
    switch (form.dataset.form) {
      case "quick-download": {
        const url = String(form.url.value || "").trim();
        if (!url) return;
        await withBusy(submit, async () => {
          const response = await api("/api/jobs", { method: "POST", body: { url } });
          form.reset();
          toast(response.message || "Download queued", response.created?.length ? "success" : "info");
          await Promise.all([loadStatus(), loadJobs()]);
          updateSidebar();
          refreshDashboard();
        });
        break;
      }
      case "manual-download": await withBusy(submit, () => submitManualDownload(form)); break;
      case "add-channel-url": await withBusy(submit, () => submitAddChannel(form)); break;
      case "channel-edit": await withBusy(submit, () => submitChannelEdit(form)); break;
      case "discover-search": await runDiscoverSearch(); break;
      case "settings-storage":
      case "settings-naming":
      case "settings-automation":
        await withBusy(submit, () => saveSettings(form));
        break;
      case "settings-download": {
        let categories = $$("input[name=sponsorblock_category]:checked", form).map((input) => input.value);
        if (!categories.length) categories = ["sponsor"];
        await withBusy(submit, () => saveSettings(form, { sponsorblock_categories: categories }));
        break;
      }
      case "settings-media": {
        const extra = {};
        // Only overwrite the saved library selection when a connection test
        // actually loaded the library list.
        if (state.media.plex) {
          extra.plex_sections = $$("input[name=plex_section]:checked", form).map((input) => input.value);
        }
        if (state.media.jellyfin) {
          extra.jellyfin_sections = $$("input[name=jellyfin_section]:checked", form).map((input) => input.value);
        }
        await withBusy(submit, () => saveSettings(form, extra));
        break;
      }
      case "settings-cookies":
        await withBusy(submit, async () => {
          await saveSettings(form);
        });
        break;
      case "backup-import":
        await withBusy(submit, () => importDatabaseBackup(form));
        break;
      case "cookies-upload": {
        const fileInput = form.querySelector('input[type="file"]');
        if (!fileInput || !fileInput.files.length) { toast("Choose a cookies.txt file", "warn"); return; }
        const data = new FormData();
        data.append("file", fileInput.files[0]);
        await withBusy(submit, async () => {
          const response = await api("/api/cookies", { method: "POST", body: data });
          toast(`Loaded ${response.cookies} cookies`, "success");
          await loadSettings();
          state.youtube.status = null;
          await refreshYoutubeAccount(true);
          const signedIn = !!state.youtube.status?.signed_in;
          toast(
            signedIn ? "YouTube sign-in verified" : "Cookies saved, but YouTube sign-in could not be verified",
            signedIn ? "success" : "warn"
          );
          if ($("#modal-root").innerHTML) await openSubscriptionsModal();
          else renderPage();
        });
        break;
      }
      case "onboarding-cookies-upload": {
        const fileInput = form.querySelector('input[type="file"]');
        if (!fileInput || !fileInput.files.length) { toast("Choose a cookies.txt file", "warn"); return; }
        const data = new FormData();
        data.append("file", fileInput.files[0]);
        await withBusy(submit, async () => {
          try {
            const response = await api("/api/cookies", { method: "POST", body: data });
            state.onboarding.cookiesSaved = true;
            toast(`Loaded ${response.cookies} cookies`, "success");
            await loadSettings().catch(() => {});
            await onboardingCheckYoutube(submit);
            renderOnboardingWizard();
          } catch (error) {
            state.onboarding.cookieError = error.message;
            renderOnboardingWizard();
            toast(error.message, "error");
          }
        });
        break;
      }
      case "onboarding-cookies-paste": {
        const content = String(form.content.value || "");
        if (!content.trim()) return;
        await withBusy(submit, async () => {
          try {
            await onboardingSaveCookies(content);
          } catch (error) {
            toast(error.message, "error");
          }
        });
        break;
      }
      case "youtube-cookies-paste": {
        const content = String(form.content.value || "");
        if (!content.trim()) return;
        await withBusy(submit, async () => {
          const response = await api("/api/youtube/cookies", {
            method: "POST",
            body: { content },
          });
          state.youtube.status = { ...(response.youtube || {}), cookies_enabled: true };
          await loadSettings();
          const signedIn = !!response.youtube?.signed_in;
          toast(
            signedIn
              ? `Signed in to YouTube${response.youtube.subscriptions_count != null ? ` · ${response.youtube.subscriptions_count} subscriptions` : ""}`
              : response.youtube?.error || "Cookies saved, but YouTube sign-in could not be verified",
            signedIn ? "success" : "warn"
          );
          if ($("#modal-root").innerHTML) {
            if (signedIn) await openSubscriptionsModal();
            else openYoutubeSignInModal(response.youtube?.error || "YouTube sign-in could not be verified.");
          } else {
            renderPage();
          }
        });
        break;
      }
      case "import-channels": {
        const content = String(form.content.value || "");
        if (!content.trim()) return;
        const auto = !!form.auto_download?.checked;
        await withBusy(submit, async () => {
          const response = await api("/api/import/channels", { method: "POST", body: { content, auto_download: auto } });
          toast(response.message, "success");
          closeModal();
          await loadChannels();
          if (state.route === "channels") refreshChannels();
          if (state.route === "settings") { await loadSettings(); renderPage(); }
        });
        break;
      }
      case "import-archive": {
        const content = String(form.content.value || "");
        if (!content.trim()) return;
        await withBusy(submit, async () => {
          const response = await api("/api/import/archive", { method: "POST", body: { content } });
          toast(response.message, "success");
          closeModal();
          await Promise.all([loadStatus(), loadSettings()]);
          if (state.route === "settings") renderPage();
        });
        break;
      }
      case "media-naming-search":
        state.mediaPage.naming.query = String(form.query.value || "").trim();
        state.mediaPage.naming.offset = 0;
        state.mediaPage.naming.selected = new Set();
        await loadMediaNaming();
        break;
      case "archive-search":
        state.archivePage.query = String(form.query.value || "").trim();
        state.archivePage.offset = 0;
        state.archivePage.selected = new Set();
        await loadArchive();
        break;
      case "library-search":
        state.libraryPage.query = String(form.query.value || "").trim();
        state.libraryPage.offset = 0;
        state.libraryPage.items = [];
        state.libraryPage.selected = new Set();
        await loadLibrary();
        break;
      case "library-edit":
        await submitLibraryEdit(form);
        break;
      case "library-metadata-confirm":
        await submitMetadataUpdate(form);
        break;
      case "library-delete":
        await submitLibraryDelete(form);
        break;
      case "library-bulk-delete":
        await submitLibraryBulkDelete(form);
        break;
      case "library-manual-id": {
        const id = form.dataset.id;
        const videoId = String(form.video_id.value || "").trim();
        if (!videoId) return;
        await withBusy(form.querySelector("button[type=submit]"), async () => {
          const response = await api(
            `/api/library/${encodeURIComponent(id)}/video-id`,
            { method: "POST", body: { video_id: videoId }, timeout: 120000 }
          );
          closeModal();
          toast(
            response.item?.video_id
              ? "YouTube ID saved"
              : "ID saved, but metadata could not be fetched",
            response.item?.id_error ? "warn" : "success"
          );
          clearLibraryCache(); await loadLibrary();
        });
        break;
      }
      case "library-youtube-search": {
        const key = form.dataset.id;
        const query = String(form.query.value || "").trim();
        if (!query) return;
        const container = document.getElementById("library-youtube-results");
        if (container) container.innerHTML = `<div class="hint"><span class="spinner sm"></span> Searching YouTube…</div>`;
        await withBusy(form.querySelector("button[type=submit]"), async () => {
          try {
            const data = await api(
              `/api/search/videos?q=${encodeURIComponent(query)}&limit=10`,
              { timeout: 120000 }
            );
            const results = data.results || [];
            if (!container) return;
            container.innerHTML = results.length
              ? results.map((result) => librarySearchResultHtml(result, key)).join("")
              : `<div class="hint">No YouTube results found.</div>`;
          } catch (error) {
            if (container) container.innerHTML = `<div class="warn-box">${icon("alert")}<div>${esc(error.message)}</div></div>`;
          }
        });
        break;
      }
      case "library-identify-start": {
        const scope = String(form.scope.value || "all");
        const channel = scope === "channel" ? state.libraryPage.channel : "";
        await withBusy(form.querySelector("button[type=submit]"), async () => {
          const status = await api("/api/library/identify/start", {
            method: "POST",
            body: { scope, channel, mode: "identify" },
            timeout: 60000,
          });
          state.libraryPage.identifyStatus = status;
          closeModal();
          toast(status.message || "Video ID matching started", "info", 7000);
          renderPage();
        });
        break;
      }
      default: break;
    }
  } catch (error) {
    toast(error.message, "error");
  }
});

document.addEventListener("input", (event) => {
  if (event.target.id === "channel-query") {
    state.channelQuery = event.target.value;
    const grid = document.getElementById("channels-grid");
    if (grid) grid.innerHTML = channelsGridHtml();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if ($("#modal-root").innerHTML) closeModal();
    closeMobileMenu();
  }
});

// ---------------------------------------------------------------------------
// First-run walkthrough
// ---------------------------------------------------------------------------

const TOUR_STORAGE_KEY = "ytm-tour-complete-v2";

function tourSleep(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function tourWaitFor(check, timeout = 30000, label = "the next step") {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const value = check();
      if (value) return value;
    } catch {
      /* keep polling */
    }
    await tourSleep(120);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

async function tourGoTo(route, readySelector) {
  const hash = `#/${route}`;
  if (state.route !== route || window.location.hash !== hash) {
    window.location.hash = hash;
  }
  await tourWaitFor(
    () => state.route === route && (!readySelector || document.querySelector(readySelector)),
    30000,
    route,
  );
  await tourSleep(80);
}

async function tourSettingsTab(tab, readySelector) {
  await tourGoTo("settings", ".settings-layout");
  state.settingsTab = tab;
  renderPage();
  await tourWaitFor(
    () => {
      const active = document.querySelector(`.settings-nav button[data-tab="${tab}"].active`);
      return active && (!readySelector || document.querySelector(readySelector));
    },
    10000,
    "the settings section",
  );
  await tourSleep(60);
}

async function tourSearch(query, tab) {
  await tourGoTo("discover", "#discover-results");
  state.discover.tab = tab;
  state.discover.query = query;
  const input = document.getElementById("global-search-input");
  if (input) input.value = query;
  await runDiscoverSearch();
  await tourWaitFor(() => !state.discover.loading, 90000, "the YouTube search");
  const selector = tab === "channels" ? ".channel-result" : ".video-card";
  await tourWaitFor(
    () => document.querySelector(`#discover-results ${selector}`),
    12000,
    "the search results",
  ).catch(() => {});
  await tourSleep(120);
}

function tourFirstChannel() {
  const channels = state.discover.channels || [];
  return channels.find((channel) => /game\s*theor/i.test(String(channel.name || ""))) || channels[0] || null;
}

function tourFindVideoCard() {
  const cards = $$("#discover-results .video-card");
  if (!cards.length) return { card: null, item: null };
  const items = state.discover.videos || [];
  const index = items.findIndex((item) => /me at the zoo/i.test(String(item.title || "")));
  const safeIndex = index >= 0 ? index : 0;
  return { card: cards[safeIndex] || cards[0], item: items[safeIndex] || items[0] || null };
}

function tourHoverOnly(card) {
  $$(".tour-hover").forEach((element) => element.classList.remove("tour-hover"));
  if (card) card.classList.add("tour-hover");
}

async function tourOpenChannel(item) {
  if (!item) throw new Error("No channel is available to open.");
  closeModal();
  openChannelBrowser(item.url, item.name);
  await tourWaitFor(() => state.route === "channel-browser", 12000, "the channel view");
  await tourWaitFor(
    () => state.channelBrowser.loading || state.channelBrowser.items.length || state.channelBrowser.error,
    12000,
    "the channel to start loading",
  );
  await tourWaitFor(() => !state.channelBrowser.loading, 180000, "the channel videos");
  await tourWaitFor(
    () => document.querySelector("#channel-video-grid .video-card") || document.querySelector("#view .warn-box"),
    15000,
    "the channel video grid",
  ).catch(() => {});
  await tourSleep(100);
}

async function tourStartDownload(url, force = false) {
  const before = new Set((state.jobs || []).map((job) => job.id));
  await queueDownload(url, force);
  await loadJobs();
  let job = (state.jobs || []).find((entry) => entry.url === url);
  if (!job) job = (state.jobs || []).find((entry) => !before.has(entry.id));
  tourState.downloadJobId = job ? job.id : null;
  await tourGoTo("downloads", "#jobs-list");
}

function tourProgressHtml(index) {
  const percent = Math.max(4, Math.round(((index + 1) / TOUR_STEPS.length) * 100));
  return `<span class="tour-progress-track"><span class="tour-progress-fill" style="width:${percent}%"></span></span>`;
}

const TOUR_STEPS = [
  {
    title: "Welcome to YourTube Manager",
    body: "YourTube Manager automates YouTube downloads for you. Subscribe to channels, grab one-off videos, browse your library and archive, and push new downloads to Plex or Jellyfin. Let's take a comprehensive tour — this one actually walks through the app with you.",
    target: null,
  },
  {
    title: "yt-dlp updater",
    body: "yt-dlp is the backbone of the application — it powers every download. YourTube Manager checks for updates and installs them automatically so downloads keep working as YouTube changes. You can also check or update manually from this card.",
    target: '[data-tour="ytdlp-updater"]',
  },
  {
    title: "YouTube Session",
    body: "Cookies let YourTube Manager use a signed-in YouTube session for age-restricted, private, or members-only videos. If your session needs refreshing, click Manage cookies to update the cookies on your account here. We'll cover the cookie settings page later in the tour.",
    target: '[data-tour="youtube-session"]',
  },
  {
    title: "Media Servers",
    body: "Sync up with your Plex and/or Jellyfin servers to keep your media libraries current. YourTube Manager can push new downloads automatically, or you can run a manual sync whenever you want.",
    target: '[data-tour="media-servers"]',
  },
  {
    title: "Active Downloads",
    body: "Active Downloads shows jobs that are currently running or queued, with live progress. When the queue is empty, new downloads will appear here as soon as they start.",
    target: '[data-tour="active-downloads"] .panel-head',
  },
  {
    title: "Recent Activity",
    body: "Recent Activity lists completed and failed downloads so you can review what just happened. Use Full history to open the complete download log.",
    target: '[data-tour="recent-activity"] .panel-head',
  },
  {
    title: "Quick manual download",
    body: "Paste any YouTube URL into this field and press Download for a quick one-off manual download — no channel subscription required.",
    target: '[data-tour="quick-download"]',
  },
  {
    title: "Search YouTube",
    body: "Use the search field at the top to find channels and videos on YouTube quickly, without leaving your dashboard.",
    target: '[data-tour="global-search"]',
    fallbackTarget: '[data-tour="global-search-mobile"]',
  },
  {
    title: "Bulk download",
    body: "Need to add several videos at once? Click Bulk download to paste in bulk YouTube links and queue them all together.",
    target: '[data-tour="add-download"]',
    fallbackTarget: '[data-tour="add-download-mobile"]',
  },
  {
    title: "Settings",
    body: "The Settings button in the bottom-left opens the control center for the whole app: storage paths, naming templates, automation, cookies, download options, media servers, imports and system tools. Let's explore the settings a bit.",
    target: '[data-route="settings"]',
    fallbackTarget: '[id="topbar-status"]',
    nextLabel: "Open settings",
    next: async () => {
      await tourGoTo("settings", ".settings-layout");
    },
  },
  {
    title: "Storage & Downloads",
    body: "This is the storage directory where downloaded media is saved. It is an absolute path inside the Docker container, so it must point at a mounted volume. Use Test to confirm the path is writable, and watch the disk usage bar to see how much space remains.",
    target: '[data-tour="settings-storage"]',
    focusExtras: ['.settings-nav button[data-tab="storage"]'],
    prepareTitle: "Opening storage settings…",
    prepare: async () => {
      await tourSettingsTab("storage", '[data-tour="settings-storage"]');
    },
  },
  {
    title: "Naming Templates",
    body: "Naming Templates control how files and folders are named. Pick a preset or write a custom yt-dlp output template, then use the live preview and token table to see exactly how the final path will look.",
    target: '[data-tour="settings-naming"]',
    focusExtras: ['.settings-nav button[data-tab="naming"]'],
    prepareTitle: "Opening naming templates…",
    prepare: async () => {
      await tourSettingsTab("naming", '[data-tour="settings-naming"]');
    },
  },
  {
    title: "Automation",
    body: "Automation controls scheduled channel checks, the default interval and how many recent uploads are inspected. You can also trigger a media server rescan after downloads finish and manage the daily automatic yt-dlp update.",
    target: '[data-tour="settings-automation"]',
    focusExtras: ['.settings-nav button[data-tab="automation"]'],
    prepareTitle: "Opening automation settings…",
    prepare: async () => {
      await tourSettingsTab("automation", '[data-tour="settings-automation"]');
    },
  },
  {
    title: "YouTube Session settings",
    body: "This is where the YouTube session is managed. You can upload a cookies.txt file, paste cookies, enable or disable cookie use, delete the stored cookies, and check whether the session is still signed in.",
    target: '[data-tour="settings-cookies"]',
    focusExtras: ['.settings-nav button[data-tab="cookies"]'],
    prepareTitle: "Opening YouTube Session settings…",
    prepare: async () => {
      await tourSettingsTab("cookies", '[data-tour="settings-cookies"]');
    },
  },
  {
    title: "Download Options",
    body: "Download Options holds the quality preset, yt-dlp format selector, container, concurrent downloads, rate limits, retries, metadata and archive behavior. These settings apply to future downloads.",
    target: '[data-tour="settings-download"]',
    focusExtras: ['.settings-nav button[data-tab="download"]'],
    prepareTitle: "Opening download options…",
    prepare: async () => {
      await tourSettingsTab("download", '[data-tour="settings-download"]');
    },
  },
  {
    title: "SponsorBlock",
    body: "Special mention: SponsorBlock is built into Download Options. Enable Remove SponsorBlock segments and YourTube Manager will cut community-marked sponsor breaks, self-promotions, intros, outros and other selected categories out of the finished file with ffmpeg. Choose exactly which categories to remove below.",
    target: '[data-tour="settings-sponsorblock"]',
    focusExtras: ['.settings-nav button[data-tab="download"]'],
    prepareTitle: "Opening SponsorBlock settings…",
    prepare: async () => {
      await tourSettingsTab("download", '[data-tour="settings-sponsorblock"]');
    },
  },
  {
    title: "Media Servers settings",
    body: "Configure Plex and Jellyfin here: server URLs, tokens or API keys, which libraries to rescan, connection tests and TLS verification. Once connected, downloads can trigger automatic library scans.",
    target: '[data-tour="settings-media"]',
    focusExtras: ['.settings-nav button[data-tab="media"]', '[data-tour="settings-media-jellyfin"]'],
    prepareTitle: "Opening media server settings…",
    prepare: async () => {
      await tourSettingsTab("media", '[data-tour="settings-media"]');
    },
  },
  {
    title: "Import",
    body: "Import lets you bring in an existing channel list and download archive. Importing your archive first prevents YourTube Manager from re-downloading everything you already have.",
    target: '[data-tour="settings-import"]',
    focusExtras: ['.settings-nav button[data-tab="import"]', '[data-tour="settings-import-archive"]'],
    prepareTitle: "Opening import settings…",
    prepare: async () => {
      await tourSettingsTab("import", '[data-tour="settings-import"]');
    },
  },
  {
    title: "System",
    body: "System shows app and yt-dlp versions, configuration paths, archive counts, authentication status, the last update result and maintenance actions such as clearing finished history.",
    target: '[data-tour="settings-system"]',
    prepareTitle: "Opening system settings…",
    prepare: async () => {
      await tourSettingsTab("system", '[data-tour="settings-system"]');
    },
  },
  {
    title: "Discover",
    body: "Now let's switch to Discover. This is where you search YouTube, add channels and start downloads without leaving the app.",
    target: '[data-route="discover"]',
    nextLabel: "Open Discover",
    next: async () => {
      await tourGoTo("discover", "#discover-results");
    },
  },
  {
    title: "Let's download a video",
    body: "We're now going to download a video together so you can see the rest of the workflow: search, channel results, channel browsing, downloading, the Downloads page, the Library and the Archive. Let's start by searching for Game Theory.",
    target: null,
    nextLabel: "Search",
    next: async () => {
      await tourSearch("gametheory", "channels");
    },
  },
  {
    title: "Search results",
    body: "The search term can find channels or videos. The Channels tab is active first, and the results below match your search. The first result should be The Game Theorists (@GameTheory).",
    target: "#discover-results .channel-result",
    fallbackTarget: "#discover-results",
    prepareTitle: "Loading channel results…",
    prepare: async () => {
      await tourWaitFor(() => document.querySelector("#discover-results .channel-result"), 15000, "channel results").catch(() => {});
    },
  },
  {
    title: "Channel result actions",
    body: () => {
      const channel = tourFirstChannel();
      const name = channel?.name || "The Game Theorists";
      const handle = channel?.handle || "@GameTheory";
      return `${name} (${handle}) is the channel card. Add channel subscribes to it and starts the initial backlog import. Videos opens the channel browser. Open jumps to the real YouTube channel in a new tab.`;
    },
    target: "#discover-results .channel-result",
    fallbackTarget: "#discover-results",
    nextLabel: "Add channel",
    next: async () => {
      const channel = tourFirstChannel();
      if (!channel) throw new Error("The channel result is not available.");
      openAddChannelModal(channel.url);
      await tourWaitFor(() => document.querySelector("#modal-root .modal"), 8000, "the Add channel window");
    },
  },
  {
    title: "Add a YouTube channel",
    body: "This window adds a channel for future monitoring. It accepts a channel URL or @handle. You choose how much of the existing backlog to import now — the last N videos, everything after a date, or the full channel — and whether future uploads auto-download. Once added, YourTube Manager checks it on the automation schedule.",
    target: "#modal-root .modal",
    prepareTitle: "Opening the Add channel window…",
    prepare: async () => {
      await tourWaitFor(() => document.querySelector("#modal-root .modal"), 8000, "the Add channel window");
    },
    nextLabel: "Cancel add",
    next: async () => {
      closeModal();
      await tourSleep(120);
    },
  },
  {
    title: "Open the channel videos",
    body: "We're not adding the channel right now. Next, click Videos to open the channel browser and see the channel's uploads.",
    target: '#discover-results .channel-result [data-action="browse-channel"]',
    fallbackTarget: "#discover-results .channel-result",
    prepareTitle: "Returning to Discover…",
    prepare: async () => {
      await tourWaitFor(() => document.querySelector('#discover-results .channel-result [data-action="browse-channel"]'), 8000, "the Videos button");
    },
    nextLabel: "Open Videos",
    next: async () => {
      await tourOpenChannel(tourFirstChannel());
    },
  },
  {
    title: "Channel browser",
    body: "This is the channel view. Use the sort tabs to switch between newest, most popular and least popular uploads. Reload fetches fresh data, Open channel goes to YouTube, and the video grid lets you download any individual upload.",
    target: '[data-tour="channel-browser-panel"]',
    fallbackTarget: "#channel-video-grid",
    scrollTop: true,
    tipPlacement: "viewport-bottom",
    prepareTitle: "Loading the channel videos…",
    prepare: async () => {
      await tourWaitFor(
        () => document.querySelector("#channel-video-grid .video-card") || document.querySelector("#view .warn-box"),
        180000,
        "the channel videos",
      ).catch(() => {});
    },
  },
  {
    title: "Download from a channel",
    body: "Hovering a video reveals its actions. The Download button queues that exact video. Here is the third upload in the list — the same download controls are available on every video card.",
    target: ".video-card.tour-hover",
    fallbackTarget: "#channel-video-grid",
    prepareTitle: "Preparing a video preview…",
    prepare: async () => {
      await tourWaitFor(() => $$("#channel-video-grid .video-card").length >= 3, 15000, "channel video cards").catch(() => {});
      const cards = $$("#channel-video-grid .video-card");
      tourHoverOnly(cards[2] || cards[0] || null);
    },
  },
  {
    title: "Back to Discover",
    body: "Use Back to Discover when you're done browsing a channel. We'll return to the search results and continue with the download walkthrough.",
    target: '[data-tour="channel-back"]',
    nextLabel: "Go Back",
    next: async () => {
      await tourGoTo("discover", "#discover-results");
    },
  },
  {
    title: "Now let's download a video",
    body: "Now we're going to go over downloading a video. We'll search for YouTube's first upload 'me at the zoo', open the Videos tab, and download it so we can follow it through the queue.",
    target: null,
    nextLabel: "Search",
    next: async () => {
      await tourSearch("me at the zoo", "channels");
    },
  },
  {
    title: "Channels found",
    body: "The search results have populated again. The Channels tab shows creators that match the term. Next we'll switch to the Videos tab to find the famous first uploaded video.",
    target: "#discover-results .channel-result",
    fallbackTarget: "#discover-results",
    prepareTitle: "Loading results…",
    prepare: async () => {
      await tourWaitFor(() => document.querySelector("#discover-results .channel-result"), 15000, "search results").catch(() => {});
    },
    nextLabel: "Show videos",
    next: async () => {
      await tourSearch("me at the zoo", "videos");
    },
  },
  {
    title: "'Me at the zoo'",
    body: "The first video is the famous first YouTube upload, 'Me at the zoo'. Hovering reveals the action row. Next we'll click Download to start it.",
    target: ".video-card.tour-hover",
    fallbackTarget: "#discover-results",
    prepareTitle: "Loading video results…",
    prepare: async () => {
      await tourWaitFor(() => $$("#discover-results .video-card").length > 0, 15000, "video results").catch(() => {});
      const { card } = tourFindVideoCard();
      tourHoverOnly(card);
    },
    nextLabel: "Start download",
    next: async () => {
      const button = document.querySelector(".video-card.tour-hover [data-action='download-video']");
      const url = button?.dataset.url || tourFindVideoCard().item?.url;
      if (!url) throw new Error("The video download button is not available.");
      await tourStartDownload(url, button?.dataset.force === "1");
    },
  },
  {
    title: "Downloads",
    body: "This page shows every download job. Each row includes the title, channel, job type, job number, start time, status badge, progress bar, speed, ETA, downloaded size, final file name, and buttons for logs, retry/cancel, copying the path or deleting the history entry.",
    target: "#jobs-list",
    fallbackTarget: "#jobs-list .job-row",
    prepareTitle: "Opening Downloads…",
    prepare: async () => {
      await tourGoTo("downloads", "#jobs-list");
    },
    onShow: () => {
      const next = document.getElementById("tour-next");
      const body = document.getElementById("tour-body");
      const base = tourState.currentBody || "";
      const tick = () => {
        const job = (state.jobs || []).find((entry) => entry.id === tourState.downloadJobId);
        if (!next || !body) return;
        if (!job) {
          body.textContent = `${base}\n\nStarting the download…`;
          next.disabled = true;
          next.textContent = "Starting…";
          return;
        }
        if (job.status === "completed") {
          body.textContent = `${base}\n\nDownload complete. The media file and thumbnail are now in your Library, and the archive entry is ready.`;
          next.disabled = false;
          next.textContent = "Go to Library";
          return;
        }
        if (job.status === "failed" || job.status === "cancelled") {
          body.textContent = `${base}\n\nThe download ${job.status}. You can retry it from this row later. For now we'll continue to the Library.`;
          next.disabled = false;
          next.textContent = "Continue to Library";
          return;
        }
        const progress = Math.max(0, Math.min(100, Number(job.progress) || 0));
        body.textContent = `${base}\n\n${job.status === "running"
          ? `Downloading now — ${progress.toFixed(1)}%${job.speed ? ` · ${fmtSpeed(job.speed)}` : ""}${job.eta ? ` · ${fmtEta(job.eta)} left` : ""}`
          : "Queued — waiting for a free slot."}`;
        next.disabled = true;
        next.textContent = "Downloading…";
      };
      tick();
      const interval = window.setInterval(tick, 1000);
      return () => window.clearInterval(interval);
    },
  },
  {
    title: "Library",
    body: "The downloaded video is now in your Library. Click a thumbnail to open the player. Hovering a card reveals Edit and Delete, and the toolbar filters by search, channel, sort order and page size.",
    target: ".library-card",
    fallbackTarget: "#library-stats",
    prepareTitle: "Opening the Library…",
    prepare: async () => {
      await tourGoTo("library", "#library-stats");
      await tourWaitFor(
        () => document.querySelector(".library-card") || document.querySelector("#view .empty") || document.querySelector("#view .warn-box"),
        30000,
        "the library",
      ).catch(() => {});
    },
  },
  {
    title: "View a channel from the Library",
    body: "Each video card shows its channel as a link. Click the channel name to filter the Library to that creator, and use the Channels tab to browse your downloaded creators. The thumbnail opens the video; the channel name opens the channel view.",
    target: ".library-card .library-channel-link",
    fallbackTarget: ".library-card",
    prepareTitle: "Finding the downloaded video…",
    prepare: async () => {
      await tourWaitFor(() => document.querySelector(".library-card"), 15000, "the library video card").catch(() => {});
    },
  },
  {
    title: "Archive",
    body: "The Archive is your yt-dlp download history. It shows which videos are in the Library, which files are missing, and which are only archived. Search, filter by creator and sort the list; re-download an entry, remove entries, or use the bulk actions for selected rows. Removing an archive entry never deletes the media file.",
    target: '[data-tour="archive-panel"]',
    fallbackTarget: "#archive-list",
    prepareTitle: "Opening the Archive…",
    prepare: async () => {
      await tourGoTo("archive", '[data-tour="archive-panel"]');
      await tourSleep(150);
    },
  },
];

const tourState = {
  active: false,
  index: 0,
  targetSelectors: [],
  currentBody: "",
  cleanup: null,
  busy: false,
  downloadJobId: null,
  tipPlacement: "",
  extraSelectors: [],
};

function ensureTourDom() {
  if (document.getElementById("tour-shield")) return;
  const layer = document.createElement("div");
  layer.id = "tour-layer";
  layer.className = "tour-layer";
  layer.innerHTML = `
    <div class="tour-shield" id="tour-shield"></div>
    <div class="tour-shade" id="tour-shade"></div>
    <div class="tour-extras" id="tour-extras"></div>
    <div class="tour-spotlight" id="tour-spotlight"></div>
    <div class="tour-tip" id="tour-tip" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body">
      <div class="tour-arrow" id="tour-arrow"></div>
      <div class="tour-tip-card">
        <div class="tour-tip-top">
          <span class="tour-kicker" id="tour-kicker"></span>
          <button type="button" class="tour-close" data-tour-action="skip" aria-label="Skip tour">×</button>
        </div>
        <h2 class="tour-title" id="tour-title"></h2>
        <p class="tour-body" id="tour-body"></p>
        <div class="tour-tip-foot">
          <div class="tour-dots" id="tour-dots"></div>
          <div class="tour-controls">
            <button type="button" class="tour-skip" data-tour-action="skip">Skip tour</button>
            <button type="button" class="tour-next" data-tour-action="next" id="tour-next">Next</button>
          </div>
        </div>
      </div>
    </div>`;
  layer.addEventListener("click", (event) => {
    const button = event.target.closest("[data-tour-action]");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    if (button.dataset.tourAction === "next") advanceTour();
    else finishTour();
  });
  document.body.appendChild(layer);
}

function isTourVisible(element) {
  if (!element || !element.isConnected) return false;
  const rect = element.getBoundingClientRect();
  if (!rect.width && !rect.height) return false;
  const style = window.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden";
}

function tourTarget() {
  for (const selector of tourState.targetSelectors) {
    const element = document.querySelector(selector);
    if (isTourVisible(element)) return element;
  }
  return null;
}

function tourFocusRect(target) {
  if (!target) return null;
  const base = target.getBoundingClientRect();
  if (!target.classList?.contains("panel-head")) return base;

  // Prefer the full panel (header + body + footer) when the tour target points
  // at a panel header.
  const panel = target.closest("section.panel, .panel");
  if (panel) return panel.getBoundingClientRect();

  // Some dashboard cards are rendered as a bare .panel-head followed by a
  // .panel-body. Build a combined rectangle so the spotlight covers both.
  const parts = [base];
  let sibling = target.nextElementSibling;
  while (
    sibling &&
    (sibling.classList?.contains("panel-body") || sibling.classList?.contains("panel-foot"))
  ) {
    parts.push(sibling.getBoundingClientRect());
    sibling = sibling.nextElementSibling;
  }
  const left = Math.min(...parts.map((rect) => rect.left));
  const top = Math.min(...parts.map((rect) => rect.top));
  const right = Math.max(...parts.map((rect) => rect.right));
  const bottom = Math.max(...parts.map((rect) => rect.bottom));
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
  };
}

function tourScrollTarget(target) {
  if (!target) return;
  const panel = target.classList?.contains("panel-head")
    ? target.closest("section.panel, .panel")
    : null;
  (panel || target).scrollIntoView({ block: "center", inline: "nearest", behavior: "auto" });
}

function tourExtraFocusRects() {
  const rects = [];
  for (const selector of tourState.extraSelectors || []) {
    const element = document.querySelector(selector);
    if (!isTourVisible(element)) continue;
    const rect = tourFocusRect(element);
    if (rect && rect.width && rect.height) {
      rects.push(rect);
    }
  }
  return rects;
}

function tourHolePath(width, height, rects) {
  let path = `M0 0 H${width} V${height} H0 Z`;
  for (const rect of rects) {
    const x = Math.max(0, Math.min(width, rect.left));
    const y = Math.max(0, Math.min(height, rect.top));
    const x2 = Math.max(0, Math.min(width, rect.left + rect.width));
    const y2 = Math.max(0, Math.min(height, rect.top + rect.height));
    if (x2 <= x || y2 <= y) continue;
    const w = x2 - x;
    const h = y2 - y;
    // Counter-clockwise inner rectangle, opposite the outer path, creates a hole.
    path += ` M${x} ${y} V${y + h} H${x + w} V${y} Z`;
  }
  return path;
}

function tourClearExtraFocus() {
  const extras = document.getElementById("tour-extras");
  if (extras) extras.innerHTML = "";
}

function tourAddExtraFocus(rect) {
  const extras = document.getElementById("tour-extras");
  if (!extras) return;
  const pad = 6;
  const box = document.createElement("div");
  box.className = "tour-focus-extra";
  box.style.left = `${rect.left - pad}px`;
  box.style.top = `${rect.top - pad}px`;
  box.style.width = `${rect.width + pad * 2}px`;
  box.style.height = `${rect.height + pad * 2}px`;
  extras.appendChild(box);
}

function positionTour(target) {
  const tip = document.getElementById("tour-tip");
  const spotlight = document.getElementById("tour-spotlight");
  const shield = document.getElementById("tour-shield");
  const shade = document.getElementById("tour-shade");
  const arrow = document.getElementById("tour-arrow");
  if (!tip || !spotlight || !shield || !arrow) return;

  const margin = 14;
  const gap = 18;
  const viewportW = window.innerWidth;
  const viewportH = window.innerHeight;
  const tipW = tip.offsetWidth;
  const tipH = tip.offsetHeight;

  if (!target) {
    shield.classList.add("dim");
    if (shade) shade.style.display = "none";
    tourClearExtraFocus();
    spotlight.style.display = "none";
    arrow.style.display = "none";
    tip.dataset.placement = "center";
    tip.style.left = `${Math.max(margin, (viewportW - tipW) / 2)}px`;
    tip.style.top = `${Math.max(margin, (viewportH - tipH) / 2)}px`;
    return;
  }

  const rect = tourFocusRect(target);
  if (!rect || (!rect.width && !rect.height)) {
    shield.classList.add("dim");
    if (shade) shade.style.display = "none";
    tourClearExtraFocus();
    spotlight.style.display = "none";
    arrow.style.display = "none";
    tip.dataset.placement = "center";
    tip.style.left = `${Math.max(margin, (viewportW - tipW) / 2)}px`;
    tip.style.top = `${Math.max(margin, (viewportH - tipH) / 2)}px`;
    return;
  }

  shield.classList.remove("dim");
  const pad = 6;
  const extraRects = tourExtraFocusRects();
  const holes = [rect, ...extraRects].map((item) => ({
    left: item.left - pad,
    top: item.top - pad,
    width: item.width + pad * 2,
    height: item.height + pad * 2,
  }));
  if (shade) {
    shade.style.display = "block";
    shade.style.clipPath = `path("${tourHolePath(viewportW, viewportH, holes)}")`;
  }
  tourClearExtraFocus();
  extraRects.forEach(tourAddExtraFocus);
  spotlight.style.display = "block";
  spotlight.style.left = `${rect.left - pad}px`;
  spotlight.style.top = `${rect.top - pad}px`;
  spotlight.style.width = `${rect.width + pad * 2}px`;
  spotlight.style.height = `${rect.height + pad * 2}px`;

  if (tourState.tipPlacement === "viewport-bottom") {
    arrow.style.display = "none";
    tip.dataset.placement = "viewport-bottom";
    tip.style.left = `${Math.max(margin, (viewportW - tipW) / 2)}px`;
    tip.style.top = `${Math.max(margin, viewportH - tipH - margin)}px`;
    return;
  }

  const spaceBelow = viewportH - rect.bottom;
  const spaceAbove = rect.top;
  const spaceRight = viewportW - rect.right;
  const spaceLeft = rect.left;
  let placement = "bottom";
  if (spaceBelow >= tipH + gap) placement = "bottom";
  else if (spaceAbove >= tipH + gap) placement = "top";
  else if (spaceRight >= tipW + gap) placement = "right";
  else if (spaceLeft >= tipW + gap) placement = "left";
  else placement = spaceBelow >= spaceAbove ? "bottom" : "top";

  let left = 0;
  let top = 0;
  if (placement === "bottom") {
    left = rect.left + rect.width / 2 - tipW / 2;
    top = rect.bottom + gap;
  } else if (placement === "top") {
    left = rect.left + rect.width / 2 - tipW / 2;
    top = rect.top - tipH - gap;
  } else if (placement === "right") {
    left = rect.right + gap;
    top = rect.top + rect.height / 2 - tipH / 2;
  } else {
    left = rect.left - tipW - gap;
    top = rect.top + rect.height / 2 - tipH / 2;
  }
  left = Math.min(Math.max(margin, left), Math.max(margin, viewportW - tipW - margin));
  top = Math.min(Math.max(margin, top), Math.max(margin, viewportH - tipH - margin));

  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
  tip.dataset.placement = placement;

  arrow.style.display = "block";
  arrow.style.transform = "rotate(45deg)";
  arrow.style.left = "auto";
  arrow.style.right = "auto";
  arrow.style.top = "auto";
  arrow.style.bottom = "auto";
  if (placement === "bottom" || placement === "top") {
    const arrowLeft = Math.min(
      Math.max(14, rect.left + rect.width / 2 - left - 7),
      Math.max(14, tipW - 28),
    );
    arrow.style.left = `${arrowLeft}px`;
    if (placement === "bottom") arrow.style.top = "-7px";
    else arrow.style.bottom = "-7px";
  } else {
    const arrowTop = Math.min(
      Math.max(14, rect.top + rect.height / 2 - top - 7),
      Math.max(14, tipH - 28),
    );
    arrow.style.top = `${arrowTop}px`;
    if (placement === "right") arrow.style.left = "-7px";
    else arrow.style.right = "-7px";
  }
}

function tourClearCleanup() {
  if (typeof tourState.cleanup === "function") {
    try {
      tourState.cleanup();
    } catch {
      /* ignore cleanup errors */
    }
  }
  tourState.cleanup = null;
}

function showTourLoading(step) {
  const tip = document.getElementById("tour-tip");
  const kicker = document.getElementById("tour-kicker");
  const title = document.getElementById("tour-title");
  const body = document.getElementById("tour-body");
  const dots = document.getElementById("tour-dots");
  const next = document.getElementById("tour-next");
  if (!tip) return;
  kicker.textContent = "Please wait";
  title.textContent = step.prepareTitle || "Preparing the next step…";
  body.textContent = step.prepareBody || "Getting the page ready for you.";
  next.disabled = true;
  next.textContent = "Loading…";
  dots.innerHTML = tourProgressHtml(tourState.index);
  tourState.targetSelectors = [];
  tip.style.visibility = "hidden";
  tip.classList.add("visible");
  positionTour(null);
  tip.style.visibility = "";
}

async function showTourStep(index) {
  if (!tourState.active) return;
  const step = TOUR_STEPS[index];
  if (!step) return;

  tourClearCleanup();
  $$(".tour-hover").forEach((element) => element.classList.remove("tour-hover"));
  tourState.index = index;
  tourState.targetSelectors = [step.target, step.fallbackTarget].filter(Boolean);
  tourState.tipPlacement = step.tipPlacement || "";
  tourState.extraSelectors = step.focusExtras || [];

  if (typeof step.prepare === "function") {
    showTourLoading(step);
    try {
      await step.prepare();
    } catch (error) {
      console.warn("Tour step preparation failed:", error);
      toast(error.message || "Could not load that part of the tour", "warn", 6000);
    }
    if (!tourState.active) return;
    await tourSleep(120);
    tourState.targetSelectors = [step.target, step.fallbackTarget].filter(Boolean);
  }

  const tip = document.getElementById("tour-tip");
  const kicker = document.getElementById("tour-kicker");
  const title = document.getElementById("tour-title");
  const body = document.getElementById("tour-body");
  const dots = document.getElementById("tour-dots");
  const next = document.getElementById("tour-next");
  if (!tip) return;

  const bodyText = typeof step.body === "function" ? step.body() : step.body;
  tourState.currentBody = bodyText;
  kicker.textContent = `Step ${index + 1} of ${TOUR_STEPS.length}`;
  title.textContent = typeof step.title === "function" ? step.title() : step.title;
  body.textContent = bodyText;
  next.disabled = false;
  next.textContent = step.nextLabel || (index === TOUR_STEPS.length - 1 ? "Finish" : "Next");
  dots.innerHTML = tourProgressHtml(index);

  const target = tourTarget();
  if (step.scrollTop) window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  else if (target) tourScrollTarget(target);

  tip.style.visibility = "hidden";
  tip.classList.add("visible");
  positionTour(target);
  tip.style.visibility = "";
  next.focus({ preventScroll: true });

  if (typeof step.onShow === "function") {
    const cleanup = step.onShow();
    if (typeof cleanup === "function") tourState.cleanup = cleanup;
  }
}

async function advanceTour() {
  if (!tourState.active || tourState.busy) return;
  const next = document.getElementById("tour-next");
  if (next?.disabled) return;
  const step = TOUR_STEPS[tourState.index];
  if (step && typeof step.next === "function") {
    tourState.busy = true;
    const label = next?.textContent || "Next";
    if (next) {
      next.disabled = true;
      next.textContent = step.busyLabel || "Working…";
    }
    try {
      await step.next();
    } catch (error) {
      console.warn("Tour action failed:", error);
      toast(error.message || "That tour action could not be completed", "error", 6000);
      if (next) {
        next.disabled = false;
        next.textContent = label;
      }
      tourState.busy = false;
      return;
    }
    tourState.busy = false;
  }
  if (!tourState.active) return;
  if (tourState.index >= TOUR_STEPS.length - 1) finishTour();
  else await showTourStep(tourState.index + 1);
}

function finishTour() {
  if (!tourState.active) return;
  tourState.active = false;
  tourClearCleanup();
  $$(".tour-hover").forEach((element) => element.classList.remove("tour-hover"));
  document.body.classList.remove("tour-active");
  window.removeEventListener("resize", repositionTour);
  document.removeEventListener("keydown", tourKeydown, true);
  try {
    localStorage.setItem(TOUR_STORAGE_KEY, "1");
  } catch {
    /* ignore storage failures */
  }
  const layer = document.getElementById("tour-layer");
  if (layer) layer.remove();
}

function repositionTour() {
  if (!tourState.active) return;
  positionTour(tourTarget());
}

function tourKeydown(event) {
  if (!tourState.active) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    finishTour();
    return;
  }
  if (event.key === "ArrowRight") {
    event.preventDefault();
    advanceTour();
    return;
  }
  if (event.key !== "Tab") return;
  const focusables = $$("#tour-tip button");
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (!document.getElementById("tour-tip")?.contains(document.activeElement)) {
    event.preventDefault();
    first.focus();
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function startTour(force = false) {
  if (tourState.active) return;
  if (!force && localStorage.getItem(TOUR_STORAGE_KEY) === "1") return;
  if (state.route !== "dashboard") {
    window.location.hash = "#/dashboard";
    window.setTimeout(() => startTour(force), 500);
    return;
  }
  tourState.downloadJobId = null;
  ensureTourDom();
  tourState.active = true;
  document.body.classList.add("tour-active");
  window.addEventListener("resize", repositionTour);
  document.addEventListener("keydown", tourKeydown, true);
  showTourStep(0);
}

window.startYourTubeTour = () => startTour(true);

// ---------------------------------------------------------------------------
// First-run setup & onboarding
// ---------------------------------------------------------------------------

const FIRST_RUN_PATH = "/first-time-set-up-wizard";
const FIRST_RUN_TOUR_KEY = "ytm-start-tour-after-setup";

function isFirstRunPage() {
  return window.location.pathname.replace(/\/+$/, "") === FIRST_RUN_PATH;
}

function forceFirstRunRequested() {
  if (!isFirstRunPage()) return false;
  const value = new URLSearchParams(window.location.search).get("force");
  return value === "1" || value === "true";
}

const ONBOARDING_STEPS = [
  { key: "welcome", label: "Welcome" },
  { key: "plex", label: "Plex" },
  { key: "jellyfin", label: "Jellyfin" },
  { key: "archive", label: "Archive" },
  { key: "channels", label: "Channels" },
  { key: "thumbnails", label: "Thumbnails" },
  { key: "sponsorblock", label: "SponsorBlock" },
  { key: "cookies", label: "Subscriptions" },
  { key: "finish", label: "Finish" },
];

const COOKIE_EXTENSION_LINKS = [
  ["Chrome / Edge — Get cookies.txt LOCALLY", "https://chromewebstore.google.com/detail/get-cookiestxt-locally/cclelndahbckbenkjhflpdbgdldlbecc"],
  ["Firefox — Get cookies.txt LOCALLY", "https://addons.mozilla.org/en-US/firefox/addon/get-cookies-txt-locally/"],
];

function onboardingRoot() {
  let root = document.getElementById("onboarding-root");
  if (!root) {
    root = document.createElement("div");
    root.id = "onboarding-root";
    document.body.appendChild(root);
  }
  return root;
}

async function loadOnboardingStatus(force = false) {
  return api(force ? "/api/onboarding?force=1" : "/api/onboarding");
}

async function openOnboardingGate(data) {
  state.onboarding.blocking = true;
  state.onboarding.data = data;
  document.body.classList.remove("onboarding-active");
  document.body.classList.add("onboarding-standalone");
  if (data.required && !state.settings) {
    try { await loadSettings(); } catch { /* settings are optional for the gate */ }
  }
  if (data.required) initOnboardingAnswers();
  if (data.setup_required) {
    state.onboarding.mode = "setup";
    renderSetupRequired();
  } else if (data.required) {
    state.onboarding.mode = "wizard";
    renderOnboardingWizard();
  }
  window.scrollTo(0, 0);
}

function initOnboardingAnswers() {
  const ob = state.onboarding;
  if (ob.initialized) return;
  const s = state.settings || {};
  ob.answers.plex = s.plex_url || s.plex_token ? true : null;
  ob.answers.jellyfin = s.jellyfin_url || s.jellyfin_api_key ? true : null;
  ob.library.plex = s.plex_url || s.plex_token ? true : null;
  ob.library.jellyfin = s.jellyfin_url || s.jellyfin_api_key ? true : null;
  ob.answers.sponsorblock = s.sponsorblock_enabled ? true : null;
  ob.answers.cookies = s._meta?.cookies_present ? true : null;
  ob.initialized = true;
}

function onboardingCodeBlock(title, code) {
  return `<div class="ob-code-block">
    <div class="ob-code-head"><span>${esc(title)}</span><button class="btn btn-sm btn-ghost" type="button" data-action="copy-text" data-text="${esc(code)}">${icon("copy")}Copy</button></div>
    <pre class="ob-code">${esc(code)}</pre>
  </div>`;
}

function renderSetupRequired() {
  const root = onboardingRoot();
  const d = state.onboarding.data?.download || {};
  const envCode = `# Open the .env file next to docker-compose.yml and set the
# folder where you want your YouTube library to be saved.
MEDIA_PATH=/path/to/your/youtube/library`;
  const composeCode = `services:
  yourtube-manager:
    image: yourtube-manager:latest
    container_name: yourtube-manager
    restart: unless-stopped
    ports:
      - "8080:8080"
    env_file:
      - .env
    volumes:
      - ./config:/config
      - "\${MEDIA_PATH:-./downloads}:/downloads"`;
  const commandCode = `# From the folder that contains docker-compose.yml:
mkdir -p downloads
docker compose up -d
docker compose logs -f yourtube-manager`;
  const statusParts = [];
  if (!d.exists) statusParts.push("the folder does not exist");
  if (!d.writable) statusParts.push("it is not writable");
  if (d.in_container && !d.persistent && !d.acknowledged) {
    statusParts.push("it is not on a Docker volume, so downloads will be lost if the container is recreated");
  }
  const reason = statusParts.length ? statusParts.join(", ") : "it is not ready yet";
  const canAcknowledge = d.writable && d.in_container && !d.persistent && !d.acknowledged;

  root.innerHTML = `<div class="onboarding-page">
    <div class="onboarding-shell onboarding-setup">
      <header class="ob-header">
        <div class="brand brand--topbar">
          <span class="brand-mark"><svg><use href="#i-play"/></svg></span>
          <span class="brand-text"><span class="brand-name"><span class="brand-your">Your</span><span class="brand-tube">Tube</span><span class="brand-manager"> Manager</span></span></span>
        </div>
        <span class="badge badge-warn">${icon("alert")}Setup required</span>
      </header>

      <main class="ob-card">
        <div class="ob-step-head">
          <div class="ob-step-icon warn">${icon("folder")}</div>
          <div>
            <h1>Let's finish your Docker setup first</h1>
            <p>YourTube Manager needs a folder where it can save downloads. The folder inside the container is <span class="code-inline">${esc(d.path || "/downloads")}</span>, but ${esc(reason)}.</p>
          </div>
        </div>

        <div class="warn-box mt-2">${icon("alert")}<div>This usually means the download folder was not mapped in <span class="code-inline">docker-compose.yml</span>. Nothing is broken — add the folder and restart the container.</div></div>

        <div class="ob-guide">
          <div class="ob-guide-step"><span class="ob-guide-num">1</span><div><strong>Choose a folder on your server</strong><p>This is the real folder where you want videos to live, for example <span class="code-inline">/mnt/youtube</span> or <span class="code-inline">/volume1/YouTube</span>. Create it first with <span class="code-inline">mkdir -p /mnt/youtube</span>.</p></div></div>
          <div class="ob-guide-step"><span class="ob-guide-num">2</span><div><strong>Tell Docker about it</strong><p>In the <span class="code-inline">.env</span> file next to your <span class="code-inline">docker-compose.yml</span>, set <span class="code-inline">MEDIA_PATH</span> to that folder. This is the folder on your Docker host, not the path inside the container.</p></div></div>
          <div class="ob-guide-step"><span class="ob-guide-num">3</span><div><strong>Restart the container</strong><p>Recreate the container so Docker picks up the new volume mapping.</p></div></div>
        </div>

        <div class="ob-code-grid mt-3">
          ${onboardingCodeBlock(".env", envCode)}
          ${onboardingCodeBlock("docker-compose.yml (volume section)", composeCode)}
        </div>
        ${onboardingCodeBlock("Restart commands", commandCode)}

        <details class="diagnostics mt-3">
          <summary>Using a NAS or SMB share?</summary>
          <div class="hint mt-2" style="line-height:1.7">
            Mount the share on the Docker host first (for example at <span class="code-inline">/mnt/youtube</span>), then set
            <span class="code-inline">MEDIA_PATH=/mnt/youtube</span>. Alternatively use the included
            <span class="code-inline">docker-compose.smb.yml</span> and fill in the <span class="code-inline">SMB_*</span> values in
            <span class="code-inline">.env</span>. The folder inside the container should stay <span class="code-inline">/downloads</span>.
          </div>
        </details>

        <div class="divider"></div>

        <div class="field">
          <label>Download path inside the container</label>
          <div class="input-group">
            <input type="text" id="ob-download-dir" value="${esc(d.path || "/downloads")}" spellcheck="false">
            <button class="btn btn-primary" type="button" data-action="onboarding-save-path">${icon("check")}Save &amp; recheck</button>
          </div>
          <div class="hint">Only change this if you mounted your media somewhere other than <span class="code-inline">/downloads</span>.</div>
        </div>
        <div id="ob-path-result" class="mt-2"></div>

        <div class="row row-wrap mt-3">
          <button class="btn" type="button" data-action="onboarding-recheck">${icon("refresh")}Recheck now</button>
          ${canAcknowledge ? `<button class="btn btn-ghost" type="button" data-action="onboarding-acknowledge">Continue anyway (downloads may not persist)</button>` : ""}
        </div>
      </main>
    </div>
  </div>`;
  enhanceInfoBoxes(root);
}

function onboardingProgressHtml(index) {
  const percent = Math.max(3, Math.round(((index + 1) / ONBOARDING_STEPS.length) * 100));
  return `<span class="tour-progress-track"><span class="tour-progress-fill" style="width:${percent}%"></span></span>`;
}

function renderOnboardingWizard() {
  const ob = state.onboarding;
  if (!ob.data?.required) return;
  const step = ONBOARDING_STEPS[ob.step] || ONBOARDING_STEPS[0];
  const root = onboardingRoot();
  const isFirst = ob.step === 0;
  const isLast = step.key === "finish";
  const canContinue = onboardingStepComplete(step.key);
  root.innerHTML = `<div class="onboarding-page">
    <div class="onboarding-shell">
      <header class="ob-header">
        <div class="brand brand--topbar">
          <span class="brand-mark"><svg><use href="#i-play"/></svg></span>
          <span class="brand-text"><span class="brand-name"><span class="brand-your">Your</span><span class="brand-tube">Tube</span><span class="brand-manager"> Manager</span></span></span>
        </div>
        <div class="ob-header-right">
          <span class="hint">Step ${ob.step + 1} of ${ONBOARDING_STEPS.length}</span>
          <button class="btn btn-sm btn-ghost" type="button" data-action="onboarding-skip">Skip setup</button>
        </div>
      </header>
      <div class="ob-progress">${onboardingProgressHtml(ob.step)}<span class="hint">${esc(step.label)}</span></div>
      <main class="ob-card">${onboardingStepHtml(step.key)}</main>
      <footer class="ob-footer">
        <button class="btn" type="button" data-action="onboarding-back" ${isFirst ? "disabled" : ""}>${icon("arrow-left")}Back</button>
        <span class="hint grow">Everything here is optional. You can change it later in Settings.</span>
        <button class="btn btn-primary btn-lg" type="button" data-action="onboarding-next" ${canContinue ? "" : "disabled"}>${isLast ? "Finish setup" : "Continue"}${icon("chevron")}</button>
      </footer>
    </div>
  </div>`;
  enhanceInfoBoxes(root);
  if (step.key === "cookies") {
    window.setTimeout(() => {
      const zone = document.getElementById("ob-cookie-dropzone");
      const form = document.getElementById("ob-cookie-upload-form");
      if (!zone || !form) return;
      const input = form.querySelector('input[type="file"]');
      zone.addEventListener("click", () => input.click());
      input.addEventListener("change", () => {
        if (input.files && input.files.length) toast(`${input.files[0].name} selected`, "info");
      });
      ["dragenter", "dragover"].forEach((name) => zone.addEventListener(name, (event) => {
        event.preventDefault();
        zone.classList.add("dragover");
      }));
      ["dragleave", "drop"].forEach((name) => zone.addEventListener(name, (event) => {
        event.preventDefault();
        zone.classList.remove("dragover");
      }));
      zone.addEventListener("drop", (event) => {
        const files = event.dataTransfer?.files;
        if (files && files.length) {
          input.files = files;
          toast(`${files[0].name} ready to upload`, "info");
        }
      });
    }, 40);
  }
}

function onboardingStepComplete(key) {
  const ob = state.onboarding;
  if (key === "welcome" || key === "finish" || key === "thumbnails") return true;
  if (key === "plex" || key === "jellyfin") {
    if (ob.answers[key] === null || ob.answers[key] === undefined) return false;
    if (ob.answers[key] !== true) return true;
    return ob.library[key] !== null && ob.library[key] !== undefined;
  }
  return ob.answers[key] !== null && ob.answers[key] !== undefined;
}

function onboardingStepHtml(key) {
  switch (key) {
    case "plex": return onboardingMediaStep("plex");
    case "jellyfin": return onboardingMediaStep("jellyfin");
    case "archive": return onboardingArchiveStep();
    case "channels": return onboardingChannelsStep();
    case "thumbnails": return onboardingThumbnailsStep();
    case "sponsorblock": return onboardingSponsorBlockStep();
    case "cookies": return onboardingCookiesStep();
    case "finish": return onboardingFinishStep();
    default: return onboardingWelcomeStep();
  }
}

function onboardingWelcomeStep() {
  return `<div class="ob-welcome">
    <div class="ob-logo"><svg><use href="#i-play"/></svg></div>
    <div class="ob-welcome-copy">
      <span class="ob-kicker">First-run setup</span>
      <h1>Welcome to YourTube Manager</h1>
      <p>Let's get the important pieces configured before you start downloading. This wizard runs once, stays on this screen, and saves each answer as you go. Every step is optional, and you can change everything later from Settings.</p>
    </div>
  </div>
  <div class="ob-feature-grid mt-3">
    <div class="ob-feature">${icon("server")}<div><strong>Media servers</strong><span>Connect Plex or Jellyfin so new downloads trigger library scans.</span></div></div>
    <div class="ob-feature">${icon("archive")}<div><strong>Existing library</strong><span>Import your yt-dlp archive so nothing is downloaded twice.</span></div></div>
    <div class="ob-feature">${icon("channels")}<div><strong>Channels</strong><span>Paste your channel list now, or add channels later interactively.</span></div></div>
    <div class="ob-feature">${icon("cookie")}<div><strong>YouTube session</strong><span>Use cookies to import subscriptions and unlock age-restricted videos.</span></div></div>
  </div>
  <div class="info-box mt-3">${icon("check")}<div>This setup does not create test downloads or change any files. It only saves the preferences you choose here.</div></div>`;
}

function onboardingChoiceButtons(key, yesLabel, noLabel) {
  const answer = state.onboarding.answers[key];
  return `<div class="ob-choice-grid">
    <button type="button" class="ob-choice ${answer === true ? "selected" : ""}" data-action="onboarding-answer" data-key="${key}" data-value="yes">
      ${icon("check")}<span><strong>${esc(yesLabel)}</strong></span>
    </button>
    <button type="button" class="ob-choice ${answer === false ? "selected" : ""}" data-action="onboarding-answer" data-key="${key}" data-value="no">
      ${icon("x")}<span><strong>${esc(noLabel)}</strong></span>
    </button>
  </div>`;
}

function onboardingLibraryChoiceButtons(server, name) {
  const answer = state.onboarding.library[server];
  return `<div class="ob-choice-grid ob-choice-grid--compact">
    <button type="button" class="ob-choice ${answer === true ? "selected" : ""}" data-action="onboarding-library-answer" data-server="${server}" data-value="yes">
      ${icon("check")}<span><strong>Yes, I already have one</strong><em>Connect ${name} and let it rescan my YouTube library.</em></span>
    </button>
    <button type="button" class="ob-choice ${answer === false ? "selected" : ""}" data-action="onboarding-library-answer" data-server="${server}" data-value="no">
      ${icon("plus")}<span><strong>Not yet</strong><em>Show me how to create one in ${name}.</em></span>
    </button>
  </div>`;
}

function onboardingMediaCredentialsForm(server, name, isPlex) {
  const s = state.settings || {};
  const urlKey = isPlex ? "plex_url" : "jellyfin_url";
  const tokenKey = isPlex ? "plex_token" : "jellyfin_api_key";
  return `<div class="ob-form panel mt-2">
      <div class="panel-body">
        <div class="form-grid">
          <div class="field"><label>${name} server URL</label><input type="text" id="ob-${server}-url" value="${esc(s[urlKey] || "")}" placeholder="${isPlex ? "http://192.168.0.10:32400" : "http://192.168.0.10:8096"}" spellcheck="false"></div>
          <div class="field"><label>${isPlex ? "Plex token" : "Jellyfin API key"}</label><input type="password" id="ob-${server}-token" value="${esc(s[tokenKey] || "")}" placeholder="${isPlex ? "X-Plex-Token" : "API key"}" autocomplete="off"></div>
        </div>
        <div class="row row-wrap mt-2">
          <button class="btn" type="button" data-action="onboarding-test-media" data-server="${server}">${icon("check")}Test &amp; load libraries</button>
          <span class="hint">You can save without testing, but a test confirms the address and credentials.</span>
        </div>
        <div id="ob-${server}-result" class="mt-2">${onboardingMediaResultHtml(server)}</div>
        <div class="field-label mt-2">Libraries to rescan</div>
        <div class="media-section-list mt-1" id="ob-${server}-sections">${onboardingSectionsHtml(server)}</div>
        <div class="hint mt-1">If none are selected, all video libraries are refreshed.</div>
      </div>
    </div>
    <div class="info-box mt-2">${icon("alert")}<div>${isPlex ? "Find your token in Plex Web: open any item → ⋮ → Get Info → View XML, then copy the <span class=\"code-inline\">X-Plex-Token</span> value from the URL." : "Create an API key in Jellyfin under Dashboard → Administration → API Keys. The key only needs read access to your libraries."}</div></div>`;
}

function onboardingLibraryInstructions(server, name) {
  const path = state.settings?.download_dir || state.onboarding.data?.download?.path || "/downloads";
  const isPlex = server === "plex";
  const steps = isPlex
    ? [
        "Open Plex and go to <strong>Settings → Manage → Libraries → Add Library</strong>.",
        "Choose <strong>TV Shows</strong> as the library type. This is the recommended option because YourTube Manager uses the default Channel / Year / Season naming, and Plex will organise the videos neatly.",
        `When Plex asks for a folder, choose the folder that contains your downloads. Inside this container that path is <span class="code-inline">${esc(path)}</span>. On the machine running Plex, choose the host folder you mapped to that container path (the <span class="code-inline">MEDIA_PATH</span> value in your <span class="code-inline">.env</span>).`,
        "After the library is created, open the <strong>three-dot menu</strong> on the library, hover over <strong>Manage Library</strong>, and click <strong>Edit</strong>.",
        "Open the <strong>Advanced</strong> tab and change the agent to <strong>Personal Media Shows</strong>.",
        "Save the library and let Plex scan it. Then come back here and continue.",
      ]
    : [
        "Open Jellyfin and go to <strong>Dashboard → Libraries → Add Media Library</strong>.",
        "Choose <strong>Shows</strong> if you use the default Channel / Year / Season naming, or <strong>Movies</strong> or <strong>Home Videos</strong> for a flat library.",
        `When Jellyfin asks for a folder, choose the folder that contains your downloads. Inside this container that path is <span class="code-inline">${esc(path)}</span>. On the machine running Jellyfin, choose the host folder you mapped to that container path (the <span class="code-inline">MEDIA_PATH</span> value in your <span class="code-inline">.env</span>).`,
        "Save the library and let Jellyfin scan it. Then come back here and continue.",
      ];
  return `<div class="ob-library-help mt-2">
    <div class="ob-library-help-head">${icon("folder")}<div><strong>Create a YouTube library in ${name}</strong><span>Point it at the same folder YourTube Manager downloads into.</span></div></div>
    <div class="field-label mt-2">Your download folder</div>
    <div class="ob-path-display"><span class="mono">${esc(path)}</span><span class="hint">This is the path inside the YourTube Manager container.</span></div>
    <ol class="ob-steps-list mt-2">${steps.map((step) => `<li>${step}</li>`).join("")}</ol>
    ${isPlex ? `<div class="warn-box mt-2">${icon("alert")}<div>
      <strong>Why Personal Media Shows?</strong> YourTube Manager can quickly and easily update the YouTube video names as they appear in Plex, and Plex will load the thumbnails supplied with each video. Leaving the agent on a different setting may cause Plex to scan the internet for different information about those channels and videos, which can cause conflicts with the names and artwork managed here.
    </div></div>` : ""}
    <div class="info-box mt-2">${icon("check")}<div>Once the library exists, you can connect ${name} so new downloads trigger automatic rescans.</div></div>
    <button class="btn mt-2" type="button" data-action="onboarding-library-ready" data-server="${server}">${icon("check")}I've created the library — add credentials</button>
  </div>`;
}

function onboardingMediaStep(server) {
  const isPlex = server === "plex";
  const answer = state.onboarding.answers[server];
  const libraryAnswer = state.onboarding.library[server];
  const name = isPlex ? "Plex" : "Jellyfin";
  return `<div class="ob-step-head">
      <div class="ob-step-icon">${icon("server")}</div>
      <div>
        <h1>Do you use ${name}?</h1>
        <p>If you have a ${name} server, connect it now. YourTube Manager can ask ${name} to rescan its library after downloads finish, so new videos appear automatically. You can also skip this and configure it later.</p>
      </div>
    </div>
    ${onboardingChoiceButtons(server, `Yes, connect ${name}`, `No, skip ${name}`)}
    ${
      answer === true
        ? `<div class="ob-subquestion mt-3">
            <div class="ob-subquestion-head">
              <span class="ob-subquestion-icon">${icon("library")}</span>
              <div>
                <h2>Do you already have a YouTube library set up in ${name}?</h2>
                <p>A library tells ${name} which folder to scan. If you already have one pointed at your downloads, we can connect it now.</p>
              </div>
            </div>
            ${onboardingLibraryChoiceButtons(server, name)}
            ${
              libraryAnswer === true
                ? onboardingMediaCredentialsForm(server, name, isPlex)
                : libraryAnswer === false
                  ? onboardingLibraryInstructions(server, name)
                  : ""
            }
          </div>`
        : answer === false
          ? `<div class="info-box mt-2">${icon("check")}<div>No problem — you can enable ${name} later from <strong>Settings → Media Servers</strong>.</div></div>`
          : ""
    }`;
}

function onboardingMediaResultHtml(server) {
  const result = state.onboarding.media[server];
  if (!result) return "";
  if (result.error) return `<div class="warn-box">${icon("alert")}<div>${esc(result.error)}</div></div>`;
  const count = result.sections?.length || 0;
  return `<div class="success-box">${icon("check")}<div>Connected to <strong>${esc(result.server || server)}</strong>${result.version ? ` (v${esc(result.version)})` : ""} · ${count} librar${count === 1 ? "y" : "ies"}</div></div>`;
}

function onboardingSectionsHtml(server) {
  const result = state.onboarding.media[server];
  if (!result) return `<div class="hint">Test the connection to load libraries.</div>`;
  if (result.error) return `<div class="hint">Fix the connection above to load libraries.</div>`;
  const sections = result.sections || [];
  if (!sections.length) return `<div class="hint">No libraries were reported by the server.</div>`;
  const saved = new Set((state.settings?.[`${server}_sections`] || []).map(String));
  const videoTypes = server === "plex" ? ["show", "movie"] : ["tvshows", "movies"];
  return `<div class="stack">${sections.map((sec) => {
    const checked = saved.size ? saved.has(String(sec.key)) : videoTypes.includes(sec.type);
    return `<label class="check"><input type="checkbox" name="ob_${server}_section" value="${esc(sec.key)}" ${checked ? "checked" : ""}>
      <span>${esc(sec.title)} <span class="hint">(${esc(sec.type || "library")})</span></span></label>`;
  }).join("")}</div>`;
}

function onboardingArchiveStep() {
  const answer = state.onboarding.answers.archive;
  const imported = state.onboarding.archiveImported;
  return `<div class="ob-step-head">
      <div class="ob-step-icon">${icon("archive")}</div>
      <div>
        <h1>Do you already have a yt-dlp archive?</h1>
        <p>An archive is a list of videos you have already downloaded. Importing it prevents YourTube Manager from downloading the same videos again when you add channels.</p>
      </div>
    </div>
    ${onboardingChoiceButtons("archive", "Yes, import my archive", "No, start fresh")}
    ${
      answer === true
        ? `<div class="field mt-2">
            <label>Paste your existing archive.txt</label>
            <textarea id="ob-archive-content" rows="8" placeholder="youtube jB373jZcrDY&#10;youtube DLlyCrvQKiE">${esc(state.onboarding.archiveDraft || "")}</textarea>
            <div class="hint">Both <span class="code-inline">youtube VIDEO_ID</span> rows and bare video IDs are accepted.</div>
          </div>
          <div class="row row-wrap mt-2">
            <button class="btn btn-primary" type="button" data-action="onboarding-import-archive">${icon("database")}Import archive</button>
            <span id="ob-archive-status" class="hint">${imported ? "Archive imported. You can continue." : ""}</span>
          </div>`
        : answer === false
          ? `<div class="info-box mt-2">${icon("check")}<div>No archive will be imported. The archive will still be used for future downloads.</div></div>`
          : ""
    }`;
}

function onboardingChannelsStep() {
  const answer = state.onboarding.answers.channels;
  const imported = state.onboarding.channelsImported;
  return `<div class="ob-step-head">
      <div class="ob-step-icon">${icon("channels")}</div>
      <div>
        <h1>Would you like to import channels now?</h1>
        <p>Paste a list of channel URLs or @handles and YourTube Manager will start following them. If you would rather browse and add channels one at a time, choose to do it later — Discover makes that easy.</p>
      </div>
    </div>
    ${onboardingChoiceButtons("channels", "Yes, import a channel list", "No, I'll add channels later")}
    ${
      answer === true
        ? `<div class="field mt-2">
            <label>Paste one channel URL or @handle per line</label>
            <textarea id="ob-channels-content" rows="8" placeholder="https://www.youtube.com/@projared/videos&#10;https://www.youtube.com/@RedLetterMedia/videos&#10;@hbomberguy">${esc(state.onboarding.channelsDraft || "")}</textarea>
          </div>
          <div class="stack mt-2">
            <label class="check"><input type="checkbox" id="ob-channels-auto" ${state.settings?.default_interval_minutes ? "checked" : ""}><span>Enable auto-download for imported channels</span></label>
          </div>
          <div class="row row-wrap mt-2">
            <button class="btn btn-primary" type="button" data-action="onboarding-import-channels">${icon("plus")}Import channels</button>
            <span id="ob-channels-status" class="hint">${imported ? "Channels imported. You can continue." : ""}</span>
          </div>`
        : answer === false
          ? `<div class="info-box mt-2">${icon("search")}<div>Use <strong>Discover</strong> after setup to search YouTube and add channels interactively.</div></div>`
          : ""
    }`;
}

function onboardingThumbnailsStep() {
  const s = state.settings || {};
  return `<div class="ob-step-head">
      <div class="ob-step-icon">${icon("play")}</div>
      <div>
        <h1>How should thumbnails be handled?</h1>
        <p>Plex and Jellyfin look best with a thumbnail beside or inside each video. These options match the thumbnail controls in Settings → Download Options.</p>
      </div>
    </div>
    <div class="ob-check-panel mt-2">
      <label class="check"><input type="checkbox" id="ob-write-thumbnail" ${s.write_thumbnail ? "checked" : ""}><span><strong>Write thumbnail files next to each video</strong><span class="hint" style="display:block">Saves a .jpg poster beside the media file. Recommended for Plex and Jellyfin.</span></span></label>
      <label class="check"><input type="checkbox" id="ob-embed-thumbnail" ${s.embed_thumbnail !== false ? "checked" : ""}><span><strong>Embed the thumbnail into the media file</strong><span class="hint" style="display:block">Stores the artwork inside the file so it travels with the video.</span></span></label>
    </div>
    <div class="info-box mt-2">${icon("check")}<div>Leave both enabled for the best-looking library. You can change these later without affecting files that were already downloaded.</div></div>`;
}

function onboardingSponsorBlockStep() {
  const answer = state.onboarding.answers.sponsorblock;
  const s = state.settings || {};
  const enabled = answer === true ? true : !!s.sponsorblock_enabled;
  const selected = new Set((s.sponsorblock_categories || ["sponsor"]).map(String));
  return `<div class="ob-step-head">
      <div class="ob-step-icon">${icon("scissors")}</div>
      <div>
        <h1>Do you want to remove SponsorBlock segments?</h1>
        <p>SponsorBlock uses community-marked timestamps to cut sponsor breaks, intros, outros and similar sections out of finished downloads with ffmpeg. It is optional.</p>
      </div>
    </div>
    ${onboardingChoiceButtons("sponsorblock", "Yes, use SponsorBlock", "No, keep the full video")}
    ${
      answer === true
        ? `<div class="ob-form panel mt-2">
            <div class="panel-body">
              <label class="check">
                <input type="checkbox" id="ob-sponsorblock-enabled" ${enabled ? "checked" : ""}>
                <span><strong>Remove SponsorBlock segments</strong><span class="hint" style="display:block">Cuts the selected categories out of the downloaded file.</span></span>
              </label>
              <div class="field-label mt-2">Categories to remove</div>
              <div class="sb-toggle-grid mt-1">
                ${SPONSORBLOCK_CATEGORIES.map(([value, label]) => `<label class="switch">
                  <input type="checkbox" class="ob-sb-category" value="${value}" ${selected.has(value) ? "checked" : ""} ${enabled ? "" : "disabled"}>
                  <span class="track"></span>
                  <span class="switch-label">${label}<span class="hint" style="display:block">Skip ${label.toLowerCase()} segments</span></span>
                </label>`).join("")}
              </div>
            </div>
          </div>
          <div class="info-box mt-2">${icon("scissors")}<div>Only the selected categories are removed. <strong>Sponsor</strong> covers paid promotions and sponsored segments. SponsorBlock data is fetched from <span class="code-inline">sponsor.ink</span>.</div></div>`
        : answer === false
          ? `<div class="info-box mt-2">${icon("check")}<div>Downloads keep every part of the video. You can enable SponsorBlock later in Settings.</div></div>`
          : ""
    }`;
}

function onboardingCookieStatusHtml() {
  const ob = state.onboarding;
  if (ob.cookiesVerified) {
    return `<div class="success-box">${icon("check")}<div><strong>Signed in to YouTube.</strong>${state.youtube.status?.subscriptions_count != null ? ` ${fmtNumber(state.youtube.status.subscriptions_count)} subscription channel${state.youtube.status.subscriptions_count === 1 ? "" : "s"} available.` : ""}</div></div>`;
  }
  if (ob.cookieError) return `<div class="warn-box">${icon("alert")}<div>${esc(ob.cookieError)}</div></div>`;
  if (ob.cookiesSaved) return `<div class="info-box">${icon("cookie")}<div>Cookies saved. If sign-in could not be verified, try exporting fresh cookies and saving them again.</div></div>`;
  return "";
}

function onboardingSubscriptionRowHtml(sub) {
  const ob = state.onboarding;
  const added = !!sub.added;
  const selected = ob.subsSelected.has(sub.channel_id);
  const auto = ob.subsAuto.has(sub.channel_id);
  const search = `${sub.name || ""} ${sub.handle || ""} ${sub.channel_id || ""}`.toLowerCase();
  const stats = [sub.subscriber_text, sub.video_text].filter((value) => value && !String(value).startsWith("@")).map(esc).join(" · ");
  return `<div class="sub-row ob-sub-row ${added ? "added" : ""}" data-id="${esc(sub.channel_id)}" data-search="${esc(search)}">
    <input type="checkbox" class="ob-sub-select" ${added ? "disabled" : ""} ${selected ? "checked" : ""} title="Select channel">
    ${avatarHtml({ thumbnail: sub.thumbnail, name: sub.name }, 34)}
    <div class="sub-meta">
      <div class="sub-name">${esc(sub.name)}</div>
      <div class="sub-handle">${esc(sub.handle || sub.channel_id || "")}</div>
      ${stats ? `<div class="sub-stats">${stats}</div>` : ""}
    </div>
    ${added ? badge("already added", "badge-success") : ""}
    <label class="switch" title="Auto-download new releases">
      <input type="checkbox" class="ob-sub-auto" ${added ? "disabled" : ""} ${auto || added ? "checked" : ""}>
      <span class="track"></span>
      <span class="switch-label">auto</span>
    </label>
  </div>`;
}

function onboardingSubscriptionsHtml() {
  const ob = state.onboarding;
  if (ob.subscriptionsLoading) {
    return `<div class="row mt-2"><div class="spinner sm"></div><span class="hint">Loading your subscriptions… Large accounts can take up to a minute.</span></div>`;
  }
  if (!ob.subscriptions) return "";
  if (!ob.subscriptions.length) {
    return `<div class="info-box mt-2">${icon("channels")}<div>No subscriptions were found. If you recently subscribed, refresh your cookies and try again.</div></div>`;
  }
  const available = ob.subscriptions.filter((sub) => !sub.added).length;
  const selectedCount = ob.subsSelected.size;
  return `<div class="ob-subs mt-3">
    <div class="row row-wrap" style="justify-content:space-between">
      <div><div class="field-label">Import subscriptions</div><div class="hint">${fmtNumber(ob.subscriptions.length)} found · ${fmtNumber(available)} available</div></div>
      <div class="row row-wrap">
        <button class="btn btn-sm" type="button" data-action="onboarding-subs-all">Select all</button>
        <button class="btn btn-sm btn-ghost" type="button" data-action="onboarding-subs-none">None</button>
        <button class="btn btn-sm btn-primary" type="button" data-action="onboarding-import-subs" ${selectedCount ? "" : "disabled"}>${icon("plus")}Add ${selectedCount || ""} selected</button>
      </div>
    </div>
    <div class="subs-list mt-2">${ob.subscriptions.map(onboardingSubscriptionRowHtml).join("")}</div>
  </div>`;
}

function onboardingCookiesStep() {
  const answer = state.onboarding.answers.cookies;
  const ob = state.onboarding;
  return `<div class="ob-step-head">
      <div class="ob-step-icon">${icon("cookie")}</div>
      <div>
        <h1>Import your YouTube subscriptions?</h1>
        <p>Google does not allow apps like this to accept your password directly. The supported yt-dlp method is to sign in normally at youtube.com, export a Netscape-format <span class="code-inline">cookies.txt</span>, and add it here. The app never sees your Google password.</p>
      </div>
    </div>
    ${onboardingChoiceButtons("cookies", "Yes, set up cookies & subscriptions", "No, skip for now")}
    ${
      answer === true
        ? `<div class="ob-link-list mt-2">
            <div class="field-label">Recommended browser extensions</div>
            ${COOKIE_EXTENSION_LINKS.map(([label, url]) => `<a class="ob-link" href="${esc(url)}" target="_blank" rel="noreferrer">${icon("external")}<span>${esc(label)}</span></a>`).join("")}
            <div class="hint">Sign in to YouTube in the same browser, export cookies for youtube.com with HttpOnly included, then upload or paste the file below.</div>
          </div>
          <div class="form-grid mt-3">
            <div>
              <div class="field-label">Upload cookies.txt</div>
              <form data-form="onboarding-cookies-upload" class="mt-1" id="ob-cookie-upload-form">
                <label class="dropzone" id="ob-cookie-dropzone">
                  ${icon("upload")}
                  <div>Drop cookies.txt here or click to browse</div>
                  <div class="hint mt-1">Netscape format, including HttpOnly cookies</div>
                  <input type="file" name="file" accept=".txt,text/plain" required style="display:none">
                </label>
                <div class="row mt-2"><button class="btn btn-primary" type="submit">${icon("cookie")}Upload cookies</button></div>
              </form>
            </div>
            <div>
              <div class="field-label">Or paste cookie contents</div>
              <form data-form="onboarding-cookies-paste" class="mt-1">
                <textarea name="content" rows="6" placeholder="# Netscape HTTP Cookie File&#10;.youtube.com&#9;TRUE&#9;/&#9;TRUE&#9;...&#9;SID&#9;..." required>${esc(ob.cookieDraft || "")}</textarea>
                <div class="row mt-1"><button class="btn btn-primary btn-sm" type="submit">${icon("cookie")}Save pasted cookies</button></div>
              </form>
            </div>
          </div>
          <div id="ob-cookie-status" class="mt-2">${onboardingCookieStatusHtml()}</div>
          <div class="row row-wrap mt-2">
            <button class="btn btn-sm" type="button" data-action="onboarding-check-youtube">${icon("refresh")}Check sign-in</button>
            <button class="btn btn-sm" type="button" data-action="onboarding-load-subs">${icon("channels")}Load my subscriptions</button>
          </div>
          <div id="ob-subs-area">${onboardingSubscriptionsHtml()}</div>`
        : answer === false
          ? `<div class="info-box mt-2">${icon("channels")}<div>You can import subscriptions later from <strong>Settings → YouTube Session</strong>. The same cookie instructions and browser extension links are available there.</div></div>`
          : ""
    }`;
}

function onboardingFinishStep() {
  const ob = state.onboarding;
  const s = state.settings || {};
  const items = [];
  if (ob.answers.plex === true) {
    items.push(ob.library.plex === false ? "Plex library creation guide shown" : "Plex connected");
  } else if (ob.answers.plex === false) items.push("Plex skipped");
  if (ob.answers.jellyfin === true) {
    items.push(ob.library.jellyfin === false ? "Jellyfin library creation guide shown" : "Jellyfin connected");
  } else if (ob.answers.jellyfin === false) items.push("Jellyfin skipped");
  if (ob.archiveImported) items.push("Download archive imported");
  if (ob.channelsImported) items.push("Channel list imported");
  if (ob.subsImported) items.push("Subscriptions imported");
  if (ob.cookiesVerified) items.push("YouTube session verified");
  items.push(s.write_thumbnail ? "Thumbnails written to disk" : "Thumbnail files off");
  items.push(s.embed_thumbnail !== false ? "Thumbnails embedded" : "Thumbnail embedding off");
  items.push(s.sponsorblock_enabled ? "SponsorBlock enabled" : "SponsorBlock off");
  return `<div class="ob-step-head">
      <div class="ob-step-icon success">${icon("check")}</div>
      <div>
        <h1>You're ready to go</h1>
        <p>Your choices have been saved. Click <strong>Finish setup</strong> to open the dashboard, where a guided tour will show you around the app. You can change any of these settings later.</p>
      </div>
    </div>
    <div class="ob-summary mt-2">
      ${items.map((item) => `<div class="ob-summary-row">${icon("check")}<span>${esc(item)}</span></div>`).join("")}
    </div>
    <div class="info-box mt-2">${icon("play")}<div>The guided tour starts automatically after setup. You can replay it any time from Settings → System.</div></div>`;
}

async function onboardingSaveSettings(values) {
  const response = await api("/api/settings", { method: "PUT", body: { values } });
  state.settings = response.settings;
  return response;
}

async function onboardingPersistStep(step) {
  const ob = state.onboarding;
  if (step === "plex" || step === "jellyfin") {
    if (ob.answers[step] !== true) return true;
    if (ob.library[step] !== true) return true;
    const url = String(document.getElementById(`ob-${step}-url`)?.value || "").trim();
    const token = String(document.getElementById(`ob-${step}-token`)?.value || "").trim();
    if (!url || !token) {
      toast(`Enter the ${step === "plex" ? "Plex URL and token" : "Jellyfin URL and API key"}, or choose No to skip`, "warn");
      return false;
    }
    const values = step === "plex"
      ? { plex_url: url, plex_token: token }
      : { jellyfin_url: url, jellyfin_api_key: token, jellyfin_enabled: true };
    if (ob.media[step]) {
      values[`${step}_sections`] = $$(`input[name="ob_${step}_section"]:checked`).map((input) => input.value);
    }
    await onboardingSaveSettings(values);
    return true;
  }
  if (step === "archive") {
    if (ob.answers.archive !== true || ob.archiveImported) return true;
    const content = String(document.getElementById("ob-archive-content")?.value || "");
    if (!content.trim()) return true;
    const response = await api("/api/import/archive", { method: "POST", body: { content } });
    ob.archiveImported = true;
    toast(response.message, "success");
    return true;
  }
  if (step === "channels") {
    if (ob.answers.channels !== true || ob.channelsImported) return true;
    const content = String(document.getElementById("ob-channels-content")?.value || "");
    if (!content.trim()) return true;
    const auto = !!document.getElementById("ob-channels-auto")?.checked;
    const response = await api("/api/import/channels", { method: "POST", body: { content, auto_download: auto } });
    ob.channelsImported = true;
    toast(response.message, "success");
    await loadChannels().catch(() => {});
    return true;
  }
  if (step === "thumbnails") {
    await onboardingSaveSettings({
      write_thumbnail: !!document.getElementById("ob-write-thumbnail")?.checked,
      embed_thumbnail: !!document.getElementById("ob-embed-thumbnail")?.checked,
    });
    return true;
  }
  if (step === "sponsorblock") {
    if (ob.answers.sponsorblock !== true) {
      await onboardingSaveSettings({ sponsorblock_enabled: false });
      return true;
    }
    const enabled = !!document.getElementById("ob-sponsorblock-enabled")?.checked;
    let categories = $$(".ob-sb-category:checked").map((input) => input.value);
    if (!categories.length) categories = ["sponsor"];
    await onboardingSaveSettings({ sponsorblock_enabled: enabled, sponsorblock_categories: categories });
    return true;
  }
  if (step === "cookies") {
    if (ob.answers.cookies !== true) return true;
    const textarea = document.querySelector('form[data-form="onboarding-cookies-paste"] textarea');
    if (textarea && textarea.value.trim() && !ob.cookiesSaved) {
      ob.cookieDraft = textarea.value;
      const response = await api("/api/youtube/cookies", { method: "POST", body: { content: textarea.value } });
      state.youtube.status = { ...(response.youtube || {}), cookies_enabled: true };
      ob.cookiesSaved = true;
      ob.cookiesVerified = !!response.youtube?.signed_in;
      ob.cookieError = ob.cookiesVerified ? "" : (response.youtube?.error || "Cookies saved, but YouTube sign-in could not be verified.");
      await loadSettings().catch(() => {});
    }
    if (ob.subsSelected.size && !ob.subsImported) {
      await onboardingImportSubscriptions();
    }
    return true;
  }
  return true;
}

async function onboardingNext(button) {
  const ob = state.onboarding;
  const step = ONBOARDING_STEPS[ob.step]?.key || "welcome";
  if (step === "finish") {
    await onboardingFinish(button);
    return;
  }
  await withBusy(button, async () => {
    try {
      const ok = await onboardingPersistStep(step);
      if (!ok) return;
      ob.step = Math.min(ob.step + 1, ONBOARDING_STEPS.length - 1);
      renderOnboardingWizard();
    } catch (error) {
      toast(error.message, "error");
    }
  });
}

function onboardingBack() {
  const ob = state.onboarding;
  if (ob.step <= 0) return;
  ob.step -= 1;
  renderOnboardingWizard();
}

async function onboardingFinish(button) {
  await withBusy(button, async () => {
    try {
      await api("/api/onboarding/complete", { method: "POST" });
    } catch (error) {
      toast(error.message, "error");
      return;
    }
    await closeOnboardingAndEnter();
  });
}

async function onboardingSkip() {
  if (!window.confirm("Skip the first-run setup? You can configure everything later from Settings.")) return;
  try {
    await api("/api/onboarding/complete", { method: "POST" });
  } catch (error) {
    toast(error.message, "error");
    return;
  }
  await closeOnboardingAndEnter();
}

async function closeOnboardingAndEnter() {
  state.onboarding.blocking = false;
  state.onboarding.mode = "";
  document.body.classList.remove("onboarding-standalone", "onboarding-active");
  const root = document.getElementById("onboarding-root");
  if (root) root.innerHTML = "";
  try { sessionStorage.setItem(FIRST_RUN_TOUR_KEY, "1"); } catch { /* ignore */ }
  window.location.assign("/");
}

async function onboardingRecheck() {
  try {
    const data = await loadOnboardingStatus(state.onboarding.force);
    state.onboarding.data = data;
    if (data.setup_required) {
      state.onboarding.mode = "setup";
      renderSetupRequired();
      toast("The download folder is still not ready", "warn");
      return;
    }
    if (data.required) {
      state.onboarding.mode = "wizard";
      await loadSettings().catch(() => {});
      initOnboardingAnswers();
      renderOnboardingWizard();
      toast("Download folder is ready", "success");
      return;
    }
    await closeOnboardingAndEnter();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function onboardingSavePath(button) {
  const input = document.getElementById("ob-download-dir");
  const result = document.getElementById("ob-path-result");
  const path = String(input?.value || "").trim();
  if (!path || !path.startsWith("/")) {
    toast("Enter an absolute path, such as /downloads", "warn");
    return;
  }
  await withBusy(button, async () => {
    try {
      const response = await api("/api/settings", { method: "PUT", body: { values: { download_dir: path } } });
      state.settings = response.settings;
      if (result) result.innerHTML = `<div class="info-box">${icon("refresh")}<div>Path saved. Rechecking the Docker volume…</div></div>`;
      await onboardingRecheck();
    } catch (error) {
      if (result) result.innerHTML = `<div class="warn-box">${icon("alert")}<div>${esc(error.message)}</div></div>`;
      else toast(error.message, "error");
    }
  });
}

async function onboardingAcknowledge() {
  try {
    await api("/api/onboarding/acknowledge-download", { method: "POST" });
    await onboardingRecheck();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function onboardingTestMedia(server, button) {
  const url = String(document.getElementById(`ob-${server}-url`)?.value || "").trim();
  const token = String(document.getElementById(`ob-${server}-token`)?.value || "").trim();
  await withBusy(button, async () => {
    try {
      const result = await api("/api/media/test", { method: "POST", body: { server, url, token } });
      state.onboarding.media[server] = result;
      const resultEl = document.getElementById(`ob-${server}-result`);
      if (resultEl) resultEl.innerHTML = onboardingMediaResultHtml(server);
      const sectionsEl = document.getElementById(`ob-${server}-sections`);
      if (sectionsEl) sectionsEl.innerHTML = onboardingSectionsHtml(server);
      toast(`Connected to ${result.server || server}`, "success");
    } catch (error) {
      state.onboarding.media[server] = { error: error.message };
      const resultEl = document.getElementById(`ob-${server}-result`);
      if (resultEl) resultEl.innerHTML = onboardingMediaResultHtml(server);
      toast(error.message, "error");
    }
  });
}

async function onboardingImportArchive(button) {
  const content = String(document.getElementById("ob-archive-content")?.value || "");
  const status = document.getElementById("ob-archive-status");
  if (!content.trim()) {
    toast("Paste your archive contents first", "warn");
    return;
  }
  await withBusy(button, async () => {
    try {
      const response = await api("/api/import/archive", { method: "POST", body: { content } });
      state.onboarding.archiveImported = true;
      if (status) status.innerHTML = `<span class="badge badge-success">${esc(response.message)}</span>`;
      toast(response.message, "success");
    } catch (error) {
      if (status) status.innerHTML = `<span class="badge badge-danger">${esc(error.message)}</span>`;
      toast(error.message, "error");
    }
  });
}

async function onboardingImportChannels(button) {
  const content = String(document.getElementById("ob-channels-content")?.value || "");
  const status = document.getElementById("ob-channels-status");
  if (!content.trim()) {
    toast("Paste at least one channel URL or @handle", "warn");
    return;
  }
  const auto = !!document.getElementById("ob-channels-auto")?.checked;
  await withBusy(button, async () => {
    try {
      const response = await api("/api/import/channels", { method: "POST", body: { content, auto_download: auto } });
      state.onboarding.channelsImported = true;
      if (status) status.innerHTML = `<span class="badge badge-success">${esc(response.message)}</span>`;
      toast(response.message, "success");
      await loadChannels().catch(() => {});
    } catch (error) {
      if (status) status.innerHTML = `<span class="badge badge-danger">${esc(error.message)}</span>`;
      toast(error.message, "error");
    }
  });
}

async function onboardingCheckYoutube(button) {
  const ob = state.onboarding;
  await withBusy(button, async () => {
    try {
      const status = await api("/api/youtube/status");
      state.youtube.status = { ...(status || {}), cookies_enabled: true };
      ob.cookiesVerified = !!status?.signed_in;
      ob.cookiesSaved = !!status?.cookies_present;
      ob.cookieError = subError(status);
      const el = document.getElementById("ob-cookie-status");
      if (el) el.innerHTML = onboardingCookieStatusHtml();
      toast(ob.cookiesVerified ? "YouTube sign-in verified" : "Cookies saved, but sign-in could not be verified", ob.cookiesVerified ? "success" : "warn");
    } catch (error) {
      ob.cookieError = error.message;
      const el = document.getElementById("ob-cookie-status");
      if (el) el.innerHTML = onboardingCookieStatusHtml();
      toast(error.message, "error");
    }
  });
}

function subError(status) {
  if (!status || status.signed_in) return "";
  return status.error || (status.expired_auth_cookies ? "Your stored login cookies have expired." : "YouTube sign-in could not be verified.");
}

async function onboardingSaveCookies(content) {
  const ob = state.onboarding;
  ob.cookieDraft = content;
  const response = await api("/api/youtube/cookies", { method: "POST", body: { content } });
  state.youtube.status = { ...(response.youtube || {}), cookies_enabled: true };
  ob.cookiesSaved = true;
  ob.cookiesVerified = !!response.youtube?.signed_in;
  ob.cookieError = ob.cookiesVerified ? "" : subError(response.youtube);
  await loadSettings().catch(() => {});
  renderOnboardingWizard();
  toast(
    ob.cookiesVerified
      ? `Signed in to YouTube${response.youtube?.subscriptions_count != null ? ` · ${response.youtube.subscriptions_count} subscriptions` : ""}`
      : ob.cookieError,
    ob.cookiesVerified ? "success" : "warn",
  );
}

async function onboardingLoadSubscriptions(button) {
  const ob = state.onboarding;
  const textarea = document.querySelector('form[data-form="onboarding-cookies-paste"] textarea');
  if (textarea) ob.cookieDraft = textarea.value;
  ob.subscriptionsLoading = true;
  ob.cookieError = "";
  renderOnboardingWizard();
  await withBusy(button, async () => {
    try {
      const data = await api("/api/youtube/subscriptions", { timeout: 90000 });
      ob.subscriptions = data.subscriptions || [];
      ob.subsSelected = new Set();
      ob.subsAuto = new Set();
    } catch (error) {
      ob.cookieError = error.message;
      ob.subscriptions = null;
    } finally {
      ob.subscriptionsLoading = false;
      renderOnboardingWizard();
    }
  });
}

async function onboardingImportSubscriptions() {
  const ob = state.onboarding;
  const selected = [...ob.subsSelected];
  if (!selected.length) {
    toast("Select at least one subscription", "warn");
    return;
  }
  const lookup = new Map((ob.subscriptions || []).map((sub) => [sub.channel_id, sub]));
  const items = selected.map((channelId) => {
    const sub = lookup.get(channelId) || {};
    return {
      channel_id: channelId,
      name: sub.name,
      url: sub.url,
      handle: sub.handle,
      thumbnail: sub.thumbnail,
      description: sub.description,
      auto_download: ob.subsAuto.has(channelId),
    };
  });
  const response = await api("/api/youtube/import-subscriptions", { method: "POST", body: { items } });
  ob.subsImported = true;
  ob.subscriptions = (ob.subscriptions || []).map((sub) =>
    selected.includes(sub.channel_id) ? { ...sub, added: true } : sub
  );
  ob.subsSelected = new Set();
  ob.subsAuto = new Set();
  toast(response.message, "success");
  await loadChannels().catch(() => {});
  renderOnboardingWizard();
}

function onboardingAnswer(key, value) {
  const ob = state.onboarding;
  ob.answers[key] = value === "yes";
  renderOnboardingWizard();
}

async function handleOnboardingAction(action, el) {
  switch (action) {
    case "onboarding-answer": onboardingAnswer(el.dataset.key, el.dataset.value); break;
    case "onboarding-library-answer": {
      const server = el.dataset.server;
      if (server === "plex" || server === "jellyfin") {
        state.onboarding.library[server] = el.dataset.value === "yes";
        renderOnboardingWizard();
      }
      break;
    }
    case "onboarding-library-ready": {
      const server = el.dataset.server;
      if (server === "plex" || server === "jellyfin") {
        state.onboarding.library[server] = true;
        renderOnboardingWizard();
        toast("Add your credentials below to connect the library", "info");
      }
      break;
    }
    case "onboarding-back": onboardingBack(); break;
    case "onboarding-next": await onboardingNext(el); break;
    case "onboarding-skip": await onboardingSkip(); break;
    case "onboarding-recheck": await onboardingRecheck(); break;
    case "onboarding-save-path": await onboardingSavePath(el); break;
    case "onboarding-acknowledge": await onboardingAcknowledge(); break;
    case "onboarding-test-media": await onboardingTestMedia(el.dataset.server, el); break;
    case "onboarding-import-archive": await onboardingImportArchive(el); break;
    case "onboarding-import-channels": await onboardingImportChannels(el); break;
    case "onboarding-check-youtube": await onboardingCheckYoutube(el); break;
    case "onboarding-load-subs": await onboardingLoadSubscriptions(el); break;
    case "onboarding-import-subs": await onboardingImportSubscriptions(); break;
    case "onboarding-subs-all": {
      const ob = state.onboarding;
      (ob.subscriptions || []).filter((sub) => !sub.added).forEach((sub) => ob.subsSelected.add(sub.channel_id));
      renderOnboardingWizard();
      break;
    }
    case "onboarding-subs-none": {
      state.onboarding.subsSelected = new Set();
      renderOnboardingWizard();
      break;
    }
    default: break;
  }
}


async function poll() {
  if (state.onboarding.blocking) return;
  if (state.pollBusy || document.hidden) return;
  state.pollBusy = true;
  try {
    await loadStatus();
    updateSidebar();
    if (state.route === "dashboard") {
      await loadJobs();
      refreshDashboard();
    } else if (state.route === "downloads") {
      await loadJobs();
      refreshDownloads();
    } else if (state.route === "channels") {
      await loadChannels();
      refreshChannels();
    } else if (state.route === "archive") {
      if (state.archivePage.indexStatus?.running) {
        await loadArchiveIndexStatus();
      }
    } else if (state.route === "library") {
      if (state.libraryPage.identifyStatus?.running) {
        await loadLibraryIdentifyStatus();
      }
    }
  } catch {
    /* transient network failures are surfaced by the sidebar dot */
  } finally {
    state.pollBusy = false;
  }
}

async function boot() {
  const progress = document.getElementById("boot-progress-bar");
  if (progress) {
    window.setTimeout(() => { progress.style.width = "70%"; }, 60);
  }
  initTopbarSearch();
  initMobileMenu();
  window.setInterval(poll, 2000);

  const firstRunPage = isFirstRunPage();
  const forceFirstRun = forceFirstRunRequested();
  state.onboarding.force = forceFirstRun;
  let gate = null;
  try {
    gate = await loadOnboardingStatus(forceFirstRun);
  } catch (error) {
    console.warn("Could not check first-run setup:", error);
  }
  if (gate && (gate.setup_required || gate.required)) {
    if (!firstRunPage) {
      window.location.replace(FIRST_RUN_PATH);
      return;
    }
    try {
      await openOnboardingGate(gate);
    } catch (error) {
      console.error("Could not open first-run setup:", error);
    }
    if (progress) progress.style.width = "100%";
    const overlay = document.getElementById("boot-overlay");
    if (overlay) {
      window.setTimeout(() => {
        overlay.classList.add("done");
        window.setTimeout(() => overlay.remove(), 360);
      }, 260);
    }
    return;
  }
  if (firstRunPage) {
    window.location.replace("/");
    return;
  }

  try {
    await navigate();
  } finally {
    if (progress) progress.style.width = "100%";
    const overlay = document.getElementById("boot-overlay");
    if (overlay) {
      window.setTimeout(() => {
        overlay.classList.add("done");
        window.setTimeout(() => overlay.remove(), 360);
      }, 260);
    }
  }
  let startTourAfterSetup = false;
  try {
    startTourAfterSetup = sessionStorage.getItem(FIRST_RUN_TOUR_KEY) === "1";
    if (startTourAfterSetup) sessionStorage.removeItem(FIRST_RUN_TOUR_KEY);
  } catch { /* ignore */ }
  window.setTimeout(() => {
    if (state.route === "dashboard") {
      if (startTourAfterSetup) {
        try { localStorage.removeItem(TOUR_STORAGE_KEY); } catch { /* ignore */ }
        startTour(true);
      } else {
        startTour();
      }
    }
  }, 1000);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}

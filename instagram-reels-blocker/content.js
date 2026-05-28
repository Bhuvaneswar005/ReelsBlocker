(() => {
  "use strict";

  const SETTINGS = Object.freeze({
    redirectReels: true,
    hideExploreReels: true,
    showBlockedToast: true,
    allowFollowedReels: true,
    allowSharedReelsInMessages: true,
    followStateCheckTimeoutMs: 2500,
    sharedReelAllowMinutes: 30,
    allowUnknownFollowStateAfterTimeout: true
  });

  const SELECTORS = Object.freeze({
    reelLinks: [
      'a[href="/reels/"]',
      'a[href="/reels"]',
      'a[href^="/reels/"]',
      'a[href*="/reels/"]',
      'a[href="/reel"]',
      'a[href^="/reel/"]',
      'a[href*="/reel/"]'
    ],
    navigationItems: [
      'a[aria-label="Reels"]',
      'a[aria-label*="Reels" i]',
      '[role="link"][aria-label*="Reels" i]',
      '[role="tab"][aria-label*="Reels" i]',
      '[role="button"][aria-label*="Reels" i]',
      'svg[aria-label*="Reels" i]'
    ],
    textNavigationCandidates: [
      "a",
      '[role="link"]',
      '[role="tab"]',
      'nav [role="button"]'
    ],
    overlayCandidates: [
      '[role="dialog"]',
      '[aria-modal="true"]'
    ],
    followStateControls: [
      "main button",
      'main [role="button"]',
      '[role="dialog"] button',
      '[role="dialog"] [role="button"]'
    ],
    mediaCandidates: [
      "article",
      "section",
      '[role="dialog"]',
      '[aria-modal="true"]',
      '[role="presentation"]'
    ]
  });

  const CSS = Object.freeze({
    hidden: "ig-reels-blocker-hidden",
    route: "ig-reels-blocker-route"
  });

  const STATE = {
    lastUrl: location.href,
    observer: null,
    pendingScan: false,
    queuedRoots: new Set(),
    routePollId: 0,
    routeDecisionTimerId: 0,
    toastTimerId: 0,
    hiddenNodes: new WeakSet(),
    lastPath: location.pathname,
    previousPath: "",
    routeCheckStartedAt: 0,
    currentRouteDecision: "allow",
    patchedHistory: false
  };

  const REELS_TEXT = /^\s*Reels\s*$/i;
  const REEL_WORD = /\breels?\b/i;
  const FOLLOW_TEXT = /^follow(?: back)?$/i;
  const FOLLOWING_TEXT = /^following$/i;
  const SHARED_REELS_STORAGE_KEY = "igReelsBlockerSharedReels";
  const SCAN_DELAY_MS = 120;
  const ROUTE_POLL_MS = 700;
  const ROUTE_RECHECK_MS = 250;

  function init() {
    installRouteWatcher();
    installSharedReelClickTracker();
    scheduleScan(document);

    if (document.documentElement) {
      handleRouteChange("init");
    }

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => {
        installDomObserver();
        scheduleScan(document);
      }, { once: true });
      return;
    }

    installDomObserver();
  }

  function installDomObserver() {
    if (STATE.observer || !document.body) {
      return;
    }

    STATE.observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            scheduleScan(node);
          }
        }
      }
    });

    STATE.observer.observe(document.body, {
      childList: true,
      subtree: true
    });

    scheduleScan(document.body);
  }

  function installRouteWatcher() {
    patchHistoryMethod("pushState");
    patchHistoryMethod("replaceState");

    window.addEventListener("popstate", () => handleRouteChange("popstate"), true);
    window.addEventListener("hashchange", () => handleRouteChange("hashchange"), true);

    if (!STATE.routePollId) {
      STATE.routePollId = window.setInterval(() => {
        if (location.href !== STATE.lastUrl) {
          handleRouteChange("poll");
        }
      }, ROUTE_POLL_MS);
    }
  }

  function installSharedReelClickTracker() {
    if (!SETTINGS.allowSharedReelsInMessages) {
      return;
    }

    document.addEventListener("click", (event) => {
      const target = event.target;

      if (!target || typeof target.closest !== "function") {
        return;
      }

      const link = target.closest("a[href]");

      if (link && isReelLink(link) && isInDirectContext(link)) {
        rememberSharedReelPath(link.getAttribute("href"));
      }
    }, true);
  }

  function patchHistoryMethod(methodName) {
    const original = window.history && window.history[methodName];

    if (typeof original !== "function") {
      return;
    }

    try {
      window.history[methodName] = function patchedHistoryMethod(...args) {
        const result = original.apply(this, args);
        window.setTimeout(() => handleRouteChange(methodName), 0);
        return result;
      };
      STATE.patchedHistory = true;
    } catch {
      // Firefox content scripts are isolated from page scripts. Polling and
      // popstate listeners still catch SPA route changes when patching fails.
    }
  }

  function handleRouteChange(source) {
    const urlChanged = location.href !== STATE.lastUrl;

    if (urlChanged) {
      STATE.previousPath = STATE.lastPath;
      STATE.lastPath = location.pathname;
      STATE.routeCheckStartedAt = 0;
      window.clearTimeout(STATE.routeDecisionTimerId);
    }

    STATE.lastUrl = location.href;
    const reelRoute = isReelRoute();

    if (reelRoute) {
      if (SETTINGS.allowSharedReelsInMessages && isDirectPath(STATE.previousPath) && isSingleReelRoute()) {
        rememberSharedReelPath(location.pathname);
      }

      const decision = getReelRouteDecision();
      STATE.currentRouteDecision = decision;
      document.documentElement.classList.toggle(CSS.route, decision !== "allow");

      if (decision === "allow") {
        removeBlockedOverlay();
        scheduleScan(document);
        return;
      }

      pauseVideos(document);

      if (decision === "pending") {
        STATE.routeDecisionTimerId = window.setTimeout(() => handleRouteChange("route-check"), ROUTE_RECHECK_MS);
        return;
      }

      if (SETTINGS.showBlockedToast) {
        showToast("Instagram Reels blocked");
      }

      if (SETTINGS.redirectReels) {
        redirectAwayFromReels(source);
      } else {
        showBlockedOverlay();
      }
    } else {
      STATE.currentRouteDecision = "allow";
      document.documentElement.classList.remove(CSS.route);
      removeBlockedOverlay();
      scheduleScan(document);
    }
  }

  function redirectAwayFromReels(source) {
    const homeUrl = `${location.origin}/`;

    if (location.href === homeUrl || source === "redirect") {
      return;
    }

    try {
      const previousPath = STATE.lastPath;
      history.replaceState(history.state, "", homeUrl);
      STATE.previousPath = previousPath;
      STATE.lastPath = location.pathname;
      STATE.lastUrl = location.href;
      window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
      window.setTimeout(() => {
        removeBlockedOverlay();
        scheduleScan(document);
      }, 150);
    } catch {
      location.replace(homeUrl);
    }
  }

  function getReelRouteDecision() {
    if (!isSingleReelRoute()) {
      return "block";
    }

    if (SETTINGS.allowSharedReelsInMessages && isRememberedSharedReel(location.pathname)) {
      return "allow";
    }

    if (!SETTINGS.allowFollowedReels) {
      return "block";
    }

    if (!STATE.routeCheckStartedAt) {
      STATE.routeCheckStartedAt = Date.now();
    }

    const followState = getAuthorFollowState(document);

    if (followState === "following") {
      return "allow";
    }

    if (followState === "not-following") {
      return "block";
    }

    const elapsed = Date.now() - STATE.routeCheckStartedAt;

    if (elapsed < SETTINGS.followStateCheckTimeoutMs) {
      return "pending";
    }

    return SETTINGS.allowUnknownFollowStateAfterTimeout && hasLoadedSingleReelContent() ? "allow" : "block";
  }

  function shouldPreserveReelContext(root) {
    if (SETTINGS.allowSharedReelsInMessages && (isDirectRoute() || isInDirectContext(root))) {
      return true;
    }

    return isReelRoute() && STATE.currentRouteDecision === "allow";
  }

  function getAuthorFollowState(root) {
    const controls = queryAll(root, SELECTORS.followStateControls).filter(isElementVisible);

    for (const control of controls) {
      const text = getCompactText(control);

      if (FOLLOWING_TEXT.test(text)) {
        return "following";
      }

      if (FOLLOW_TEXT.test(text)) {
        return "not-following";
      }
    }

    return "unknown";
  }

  function hasLoadedSingleReelContent() {
    const main = document.querySelector("main");

    if (!main || !isSingleReelRoute()) {
      return false;
    }

    return Boolean(main.querySelector("video, article, canvas, img"));
  }

  function rememberSharedReelPath(href) {
    const reelPath = getCanonicalReelPath(href);

    if (!reelPath) {
      return;
    }

    const remembered = getRememberedSharedReels();
    remembered[reelPath] = Date.now();
    writeRememberedSharedReels(remembered);
  }

  function isRememberedSharedReel(href) {
    const reelPath = getCanonicalReelPath(href);

    if (!reelPath) {
      return false;
    }

    const remembered = getRememberedSharedReels();
    return Boolean(remembered[reelPath]);
  }

  function getRememberedSharedReels() {
    const maxAge = SETTINGS.sharedReelAllowMinutes * 60 * 1000;
    const now = Date.now();
    let parsed = {};
    let changed = false;

    try {
      parsed = JSON.parse(sessionStorage.getItem(SHARED_REELS_STORAGE_KEY) || "{}");
    } catch {
      parsed = {};
      changed = true;
    }

    Object.keys(parsed).forEach((path) => {
      if (typeof parsed[path] !== "number" || now - parsed[path] > maxAge) {
        delete parsed[path];
        changed = true;
      }
    });

    if (changed) {
      writeRememberedSharedReels(parsed);
    }

    return parsed;
  }

  function writeRememberedSharedReels(remembered) {
    try {
      sessionStorage.setItem(SHARED_REELS_STORAGE_KEY, JSON.stringify(remembered));
    } catch {
      // Storage can be disabled in hardened browser profiles. The extension
      // still works; DM-click allowlisting just becomes current-click only.
    }
  }

  function scheduleScan(root) {
    if (!root || !canQuery(root)) {
      return;
    }

    STATE.queuedRoots.add(root);

    if (STATE.pendingScan) {
      return;
    }

    STATE.pendingScan = true;
    window.setTimeout(flushScans, SCAN_DELAY_MS);
  }

  function flushScans() {
    const roots = Array.from(STATE.queuedRoots);
    STATE.queuedRoots.clear();
    STATE.pendingScan = false;

    for (const root of roots) {
      if (canQuery(root)) {
        scanRoot(root);
      }
    }

    if (isReelRoute()) {
      const decision = getReelRouteDecision();

      if (decision !== "allow") {
        pauseVideos(document);
      }
    }
  }

  function scanRoot(root) {
    hideReelsNavigation(root);

    if (shouldPreserveReelContext(root)) {
      return;
    }

    hideReelPosts(root);
    hideReelOverlays(root);
    stopReelAutoplay(root);

    if (SETTINGS.hideExploreReels && isExploreRoute()) {
      cleanupExplore(root);
    }
  }

  function hideReelsNavigation(root) {
    queryAll(root, SELECTORS.navigationItems).forEach((node) => {
      const item = node.closest('a, [role="link"], [role="tab"], [role="button"]') || node;
      hideNode(item, "reels-navigation");
    });

    queryAll(root, SELECTORS.textNavigationCandidates).forEach((node) => {
      if (REELS_TEXT.test(getCompactText(node))) {
        hideNode(node, "reels-navigation-text");
      }
    });

    queryAll(root, SELECTORS.reelLinks).forEach((link) => {
      if (isLikelyNavigationLink(link)) {
        hideNode(link.closest('a, [role="link"], [role="tab"], [role="button"]') || link, "reels-navigation-link");
      }
    });
  }

  function hideReelPosts(root) {
    queryAll(root, SELECTORS.reelLinks).forEach((link) => {
      if (isLikelyNavigationLink(link)) {
        return;
      }

      const container = findReelContainer(link);

      if (container) {
        pauseVideos(container);
        hideNode(container, "reel-post");
      }
    });
  }

  function cleanupExplore(root) {
    queryAll(root, SELECTORS.reelLinks).forEach((link) => {
      const tile = findExploreTile(link);

      if (tile) {
        pauseVideos(tile);
        hideNode(tile, "explore-reel-tile");
      }
    });

    getExploreSections(root).forEach((section) => {
      const links = Array.from(section.querySelectorAll("a[href]"));

      if (links.length < 4) {
        return;
      }

      const reelLinks = links.filter(isReelLink);
      const reelRatio = reelLinks.length / links.length;

      if (reelRatio >= 0.6) {
        pauseVideos(section);
        hideNode(section, "explore-reel-section");
      }
    });
  }

  function hideReelOverlays(root) {
    queryAll(root, SELECTORS.overlayCandidates).forEach((overlay) => {
      if (hasReelSignal(overlay)) {
        pauseVideos(overlay);
        hideNode(overlay, "reel-overlay");
      }
    });
  }

  function stopReelAutoplay(root) {
    queryAll(root, ["video"]).forEach((video) => {
      if (isReelRoute() || hasReelSignal(video.closest(SELECTORS.mediaCandidates.join(",")) || video)) {
        disableVideoAutoplay(video);
      }
    });
  }

  function pauseVideos(root) {
    queryAll(root, ["video"]).forEach(disableVideoAutoplay);
  }

  function disableVideoAutoplay(video) {
    try {
      video.pause();
      video.autoplay = false;
      video.muted = true;
      video.removeAttribute("autoplay");
      video.setAttribute("preload", "none");
    } catch {
      // Ignore detached or browser-owned media nodes.
    }
  }

  function findReelContainer(link) {
    const article = link.closest("article");

    if (article) {
      return article;
    }

    const dialog = link.closest('[role="dialog"], [aria-modal="true"]');

    if (dialog) {
      return dialog;
    }

    if (isExploreRoute()) {
      return findExploreTile(link);
    }

    const listItem = link.closest('li, [role="listitem"]');

    if (listItem) {
      return listItem;
    }

    return null;
  }

  function findExploreTile(link) {
    return link.closest('a[href], [role="button"], [role="link"], li, [role="listitem"]');
  }

  function getExploreSections(root) {
    const main = document.querySelector("main");
    const scope = root === document ? main || document : root;

    if (!scope || !canQuery(scope)) {
      return [];
    }

    return Array.from(scope.querySelectorAll("section, article, ul, [role='grid'], [role='list']"));
  }

  function isLikelyNavigationLink(link) {
    const navRoot = link.closest("nav, header, [role='navigation'], [role='menubar'], [role='tablist']");

    if (navRoot) {
      return true;
    }

    const text = getCompactText(link);
    const label = link.getAttribute("aria-label") || "";

    return REELS_TEXT.test(text) || REEL_WORD.test(label);
  }

  function hasReelSignal(node) {
    if (!node || !canQuery(node)) {
      return false;
    }

    if (node.matches && SELECTORS.reelLinks.some((selector) => node.matches(selector))) {
      return true;
    }

    if (node.querySelector(SELECTORS.reelLinks.join(","))) {
      return true;
    }

    const label = node.getAttribute && (node.getAttribute("aria-label") || "");

    if (REEL_WORD.test(label)) {
      return true;
    }

    const text = getCompactText(node);
    return text.length < 120 && REEL_WORD.test(text);
  }

  function hideNode(node, reason) {
    if (!node || STATE.hiddenNodes.has(node)) {
      return;
    }

    node.classList.add(CSS.hidden);
    node.setAttribute("aria-hidden", "true");

    if (node.dataset) {
      node.dataset.igReelsBlockerReason = reason;
    }

    STATE.hiddenNodes.add(node);
  }

  function showToast(message) {
    let toast = document.getElementById("ig-reels-blocker-toast");

    if (!toast) {
      toast = document.createElement("div");
      toast.id = "ig-reels-blocker-toast";
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      document.documentElement.appendChild(toast);
    }

    toast.textContent = message;
    window.clearTimeout(STATE.toastTimerId);
    STATE.toastTimerId = window.setTimeout(() => toast.remove(), 1800);
  }

  function showBlockedOverlay() {
    if (document.getElementById("ig-reels-blocker-overlay")) {
      return;
    }

    const overlay = document.createElement("div");
    overlay.id = "ig-reels-blocker-overlay";
    overlay.textContent = "Instagram Reels blocked";
    document.documentElement.appendChild(overlay);
  }

  function removeBlockedOverlay() {
    document.getElementById("ig-reels-blocker-overlay")?.remove();
  }

  function isReelRoute() {
    const path = normalizePath(location.pathname);
    return path === "/reel" || path.startsWith("/reel/") || path === "/reels" || path.startsWith("/reels/");
  }

  function isSingleReelRoute() {
    const path = normalizePath(location.pathname);
    return path.startsWith("/reel/");
  }

  function isExploreRoute() {
    return normalizePath(location.pathname).startsWith("/explore");
  }

  function isDirectRoute() {
    return isDirectPath(location.pathname);
  }

  function isDirectPath(path) {
    return normalizePath(path).startsWith("/direct");
  }

  function isReelLink(link) {
    const href = link.getAttribute("href") || "";
    return /(^|\/)reels?(\/|$)/i.test(href);
  }

  function getCanonicalReelPath(href) {
    let url;

    try {
      url = new URL(href, location.origin);
    } catch {
      return "";
    }

    if (url.origin !== location.origin) {
      return "";
    }

    const path = normalizePath(url.pathname);

    if (!path.startsWith("/reel/")) {
      return "";
    }

    return path;
  }

  function isInDirectContext(node) {
    if (isDirectRoute()) {
      return true;
    }

    return Boolean(
      node &&
      typeof node.closest === "function" &&
      node.closest('[aria-label*="Direct" i], [aria-label*="Messenger" i], [aria-label*="Message" i]')
    );
  }

  function isElementVisible(node) {
    if (!node || typeof node.getBoundingClientRect !== "function") {
      return false;
    }

    const style = window.getComputedStyle(node);
    const rect = node.getBoundingClientRect();

    return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
  }

  function normalizePath(path) {
    return path.toLowerCase().replace(/\/+$/, "") || "/";
  }

  function getCompactText(node) {
    return (node.textContent || "").replace(/\s+/g, " ").trim();
  }

  function queryAll(root, selectors) {
    if (!canQuery(root)) {
      return [];
    }

    const selector = Array.isArray(selectors) ? selectors.join(",") : selectors;
    const results = [];

    if (root.matches && root.matches(selector)) {
      results.push(root);
    }

    root.querySelectorAll(selector).forEach((node) => results.push(node));
    return results;
  }

  function canQuery(node) {
    return Boolean(node && (node === document || node.querySelectorAll));
  }

  init();
})();

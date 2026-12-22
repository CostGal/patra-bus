// Platform detection (used by welcome.js, report.js, usage.js, map.js). Pure: no DOM or i18n at import, node-testable.
// detectPlatform() takes the raw signals; currentPlatform() reads the real globals and never throws.
// User-agent sniffing is a best effort (iOS and Android browsers hide behind each other's tokens), so every
// uncertain case falls to 'other' and the generic case applies.

const IOS_UA = /iPhone|iPod|iPad/;
// Browsers embedded in other apps (no install UI at all). Android WebViews carry "; wv)".
const INAPP_UA = /FBAN|FBAV|FB_IAB|FBIOS|Instagram|Messenger|musical_ly|BytedanceWebview|TikTok|LinkedInApp|Snapchat|Twitter|Pinterest|MicroMessenger|\bLine\/|\bGSA\/|; wv\)|\bWebView\b/i;
// Other Chromium/WebKit forks we do not give their own steps.
const OTHER_UA = /OPR\/|OPT\/|OPiOS|Opera|Vivaldi|YaBrowser|UCBrowser|MiuiBrowser|HuaweiBrowser|DuckDuckGo|Silk\//;

export function detectPlatform({ ua, platform, maxTouchPoints, standalone, displayModeStandalone, hasInstallPrompt } = {}) {
  ua = String(ua || '');
  const iosUa = IOS_UA.test(ua);
  // iPadOS 13+ in "desktop website" mode sends a Mac UA; only a touch screen tells it from a real Mac.
  const ipadDesktop = !iosUa && platform === 'MacIntel' && Number(maxTouchPoints) > 1;
  const os = iosUa || ipadDesktop ? 'ios' : /Android/.test(ua) ? 'android' : 'other';
  const mode = standalone === true || displayModeStandalone === true ? 'app' : 'browser';

  let browser;
  if (INAPP_UA.test(ua)) browser = 'inapp';
  // A WKWebView app has no "Safari/" token (but so does an installed iOS web app, which is not a webview).
  else if (iosUa && mode === 'browser' && !/Safari\//.test(ua)) browser = 'inapp';
  else if (/SamsungBrowser/.test(ua)) browser = 'samsung';
  else if (OTHER_UA.test(ua)) browser = 'other';
  else if (/EdgA|EdgiOS|Edg\//.test(ua)) browser = 'edge';
  else if (/FxiOS|Firefox\//.test(ua)) browser = 'firefox';
  else if (/CriOS|Chrome\//.test(ua)) browser = 'chrome';
  else if (/Safari\//.test(ua) || iosUa || ipadDesktop) browser = 'safari';
  else browser = 'other';

  // The deferred install prompt only exists on Chromium (never iOS) and only while not yet installed.
  const canPrompt = !!hasInstallPrompt && os !== 'ios' && mode === 'browser' && browser !== 'inapp';
  return { os, mode, browser, canPrompt };
}

// Reads the real globals. Safe with none of them present (node, workers, odd webviews).
export function currentPlatform({ hasInstallPrompt = false } = {}) {
  const nav = globalThis.navigator || {};
  let displayModeStandalone = false;
  try {
    displayModeStandalone = ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay']
      .some((m) => globalThis.matchMedia?.(`(display-mode: ${m})`)?.matches === true);
  } catch { /* matchMedia missing or throwing */ }
  let standalone;
  try { standalone = nav.standalone; } catch { /* ignore */ }
  return detectPlatform({
    ua: nav.userAgent, platform: nav.platform, maxTouchPoints: nav.maxTouchPoints,
    standalone, displayModeStandalone, hasInstallPrompt,
  });
}

// TEL-409: which install guide fits this platform (install-view.js). Pure, so it is node-testable.
// 'installed' | 'prompt' (the browser's own install button) | 'ios-safari' | 'ios-other' | 'inapp' |
// 'android-chrome' | 'android-samsung' | 'android-firefox' | 'android-other' | 'desktop'
export function installCase(p) {
  if (p.mode === 'app') return 'installed';
  if (p.browser === 'inapp') return 'inapp';
  if (p.canPrompt) return 'prompt';
  if (p.os === 'ios') return p.browser === 'safari' ? 'ios-safari' : 'ios-other';
  if (p.os === 'android') {
    if (p.browser === 'chrome' || p.browser === 'edge') return 'android-chrome';
    if (p.browser === 'samsung' || p.browser === 'firefox') return `android-${p.browser}`;
    return 'android-other';
  }
  return 'desktop';
}

// TEL-411: the sharpness of the map's canvas (MapLibre's pixelRatio); undefined = the screen's own. Drawing the map is
// what costs most on a cheap Android phone (measured 2026-12-22: at 1.5 the map moves about twice as fast), so there it
// stops at 1.5. Labels and icons of the app are not on that canvas and stay sharp. iPhone and computers are untouched.
const ANDROID_MAP_RATIO = 1.5;
export function mapPixelRatio(os, screenRatio) {
  return os === 'android' && Number(screenRatio) > ANDROID_MAP_RATIO ? ANDROID_MAP_RATIO : undefined;
}

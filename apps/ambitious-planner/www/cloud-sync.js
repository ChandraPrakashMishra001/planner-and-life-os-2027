/* Cloud Sync bridge for Planner 2027 apps (Ambitious Planner 2027 & Life OS 2027).
   - Offline-first: localStorage remains the primary fast local store.
   - Real-time cloud sync via Firebase Auth (Google + Email/Password) + Cloud Firestore.
   - Safe conflict handling: never silently overwrites local data on first sign-in.
   - Native Android support: automatically uses Capacitor FirebaseAuthentication plugin
     for Google Sign-In when running inside the Android APK (avoiding WebView OAuth blocks). */
(function () {
  'use strict';

  var CFG = window.PLANNER_CLOUD_CONFIG;
  if (!CFG) return;

  var META_KEY = CFG.storageKey + '.cloudMeta';
  var CLIENT_KEY = CFG.storageKey + '.clientId';
  var DEBOUNCE_MS = 900;
  var MAX_JSON_BYTES = 920000;

  var clientId = (function () {
    try {
      var id = localStorage.getItem(CLIENT_KEY);
      if (!id) {
        id = 'c_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
        localStorage.setItem(CLIENT_KEY, id);
      }
      return id;
    } catch (e) {
      return 'c_' + Date.now().toString(36);
    }
  })();

  function getMeta() {
    try { return JSON.parse(localStorage.getItem(META_KEY) || '{}') || {}; }
    catch (e) { return {}; }
  }
  function setMeta(patch) {
    try {
      var m = Object.assign(getMeta(), patch);
      localStorage.setItem(META_KEY, JSON.stringify(m));
      return m;
    } catch (e) { return {}; }
  }

  function isConfigured() {
    var fb = CFG.firebase;
    return !!(fb && fb.apiKey && fb.projectId && fb.apiKey.indexOf('REPLACE_') !== 0);
  }

  function isNativeCapacitor() {
    return !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform());
  }

  function hasLocalData() {
    try {
      var s = window.WP && window.WP.store && window.WP.store.get();
      if (!s) return false;
      if (s.items && s.items.length) return true;
      if (s.goals && s.goals.length) return true;
      if (s.habits && s.habits.length) return true;
      if (s.focus && s.focus.sessions && s.focus.sessions.length) return true;
      if (s.workout && ((s.workout.sessions && s.workout.sessions.length) || (s.workout.plans && s.workout.plans.length))) return true;
      if (s.journal && Object.keys(s.journal).length) return true;
      if (s.water && Object.keys(s.water).length) return true;
      if (s.books && s.books.length) return true;
      if (s.supps && s.supps.length) return true;
      if (s.people && s.people.length) return true;
      if (s.streaks && s.streaks.length) return true;
      if (s.food && Object.keys(s.food).length) return true;
      if (s.money && ((s.money.savings && s.money.savings.length) || (s.money.bills && s.money.bills.length) || (s.money.spent && Object.keys(s.money.spent).length))) return true;
      return !!(s.profile && s.profile.setup);
    } catch (e) { return false; }
  }

  function countItems(s) {
    if (!s) return 0;
    var n = 0;
    ['items', 'goals', 'habits', 'supps', 'books', 'streaks', 'people'].forEach(function (k) {
      if (Array.isArray(s[k])) n += s[k].length;
    });
    if (s.workout && Array.isArray(s.workout.sessions)) n += s.workout.sessions.length;
    if (s.focus && Array.isArray(s.focus.sessions)) n += s.focus.sessions.length;
    if (s.journal) n += Object.keys(s.journal).length;
    return Math.min(n, 100000);
  }

  function byteLen(str) {
    try { return new Blob([str]).size; }
    catch (e) { return str.length; }
  }

  function formatTime(ms) {
    if (!ms) return '';
    try {
      return new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    } catch (e) { return ''; }
  }

  function friendlyAuthError(err) {
    var code = (err && err.code) || '';
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') return 'Wrong email or password.';
    if (code === 'auth/email-already-in-use') return 'An account with that email already exists. Try signing in instead.';
    if (code === 'auth/weak-password') return 'Password must be at least 6 characters.';
    if (code === 'auth/invalid-email') return 'Please enter a valid email address.';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return 'Sign-in was cancelled.';
    if (code === 'auth/popup-blocked') return 'Popup blocked by browser. Redirecting to sign in…';
    if (code === 'auth/unauthorized-domain') return 'This domain is not yet authorized in Firebase Auth.';
    if (code === 'auth/network-request-failed') return 'No internet connection. Try again when online.';
    if (code === 'permission-denied') return 'Cloud sync permission denied. Check sign-in status.';
    return (err && err.message) || 'Something went wrong.';
  }

  var state = {
    ready: false,
    configured: isConfigured(),
    user: null,
    syncState: 'idle', // 'idle' | 'syncing' | 'synced' | 'offline' | 'error' | 'conflict'
    syncMessage: '',
    lastSyncedMs: getMeta().lastSyncedMs || 0,
    pendingConflict: null, // { cloudData, cloudMs, cloudCount }
    authMode: 'signin', // 'signin' | 'signup'
    authBusy: false,
    authError: '',
    authNotice: '',
    updateInfo: null, // { tag, url, notes }
    updateMsg: ''
  };
  var APP_VERSION = CFG.version || '1.0.4';
  var REPO_SLUG = 'ChandraPrakashMishra001/planner-and-life-os-2027';
  var APK_ASSET = CFG.appId === 'life-os' ? 'Life-OS-2027.apk' : 'Ambitious-Planner-2027.apk';
  var BG_KEY = CFG.storageKey + '.bg';
  var BACKGROUNDS = [
    {
      id: 'default',
      label: CFG.appId === 'life-os' ? 'Fireside' : 'Aurora',
      thumb: null,
      file: null,
      pos: '',
      swatch: CFG.appId === 'life-os' ? 'linear-gradient(135deg,#120806 0%,#612008 55%,#c04312 100%)' : 'linear-gradient(135deg,#05080f 0%,#0f3530 55%,#44d99b 100%)',
      vars: null
    },
    {
      id: 'guts',
      label: 'Guts',
      thumb: './backgrounds/guts-thumb.webp',
      file: './backgrounds/guts.webp',
      pos: '50% 42%',
      themeColor: '#070405',
      vars: {
        '--ac': '#ff4b4b',
        '--rgb': '255, 62, 62',
        '--muscle': '#ff4b4b',
        '--second': '#ff8a8a',
        '--night': '#070405',
        '--deep': '16, 10, 11',
        '--ink': '#160405',
        '--glass-bg': 'linear-gradient(180deg, rgba(255, 220, 220, .07), rgba(255, 190, 190, .018) 40%), rgba(10, 8, 9, .58)',
        '--page-glass': 'rgba(12, 8, 9, .68)',
        '--glass-shadow': 'inset 0 0 0 1px rgba(255, 200, 200, .11), inset 0 1px 0 rgba(255, 225, 225, .3), inset 0 1.2rem 2.2rem -1.5rem rgba(255, 62, 62, .46), 0 0 3rem -.4rem rgba(255, 45, 45, .18), 0 1.4rem 2.9rem rgba(0, 0, 0, .55)',
        '--lit': 'inset 0 0 0 1px rgba(255, 62, 62, .48), 0 0 1.7rem rgba(255, 62, 62, .4)',
        '--shade': 'radial-gradient(60% 55% at 50% 42%, rgba(255, 30, 30, .08), transparent 72%), linear-gradient(180deg, rgba(4, 3, 4, .4), rgba(4, 3, 4, .66))',
        '--dimmer': 'rgba(6, 3, 4, .55)',
        '--cs-fast-panel': 'rgba(14, 8, 9, .78)',
        '--cs-fast-rail': 'rgba(10, 6, 7, .9)',
        '--cs-mobile-rail': 'linear-gradient(180deg, #1c090b, #0d0506 70%)'
      }
    },
    {
      id: 'spiderman',
      label: 'Spider-Man',
      thumb: './backgrounds/spiderman-thumb.webp',
      file: './backgrounds/spiderman.webp',
      pos: '54% 45%',
      themeColor: '#120406',
      vars: {
        '--ac': '#ff4a5c',
        '--rgb': '255, 66, 86',
        '--muscle': '#ff4a5c',
        '--second': '#52b7ff',
        '--night': '#120406',
        '--deep': '28, 8, 12',
        '--ink': '#1a0407',
        '--glass-bg': 'linear-gradient(180deg, rgba(255, 222, 228, .09), rgba(255, 195, 205, .022) 40%), rgba(24, 6, 9, .54)',
        '--page-glass': 'rgba(26, 7, 10, .64)',
        '--glass-shadow': 'inset 0 0 0 1px rgba(255, 195, 208, .12), inset 0 1px 0 rgba(255, 228, 234, .34), inset 0 1.2rem 2.2rem -1.5rem rgba(255, 66, 86, .52), 0 0 3rem -.4rem rgba(255, 42, 62, .22), 0 1.4rem 2.9rem rgba(0, 0, 0, .5)',
        '--lit': 'inset 0 0 0 1px rgba(255, 66, 86, .48), 0 0 1.7rem rgba(255, 66, 86, .4)',
        '--shade': 'radial-gradient(58% 52% at 55% 38%, rgba(82, 183, 255, .07), transparent 65%), linear-gradient(180deg, rgba(14, 3, 5, .36), rgba(12, 3, 5, .58))',
        '--dimmer': 'rgba(14, 3, 6, .5)',
        '--cs-fast-panel': 'rgba(24, 7, 10, .76)',
        '--cs-fast-rail': 'rgba(18, 5, 8, .9)',
        '--cs-mobile-rail': 'linear-gradient(180deg, #2a0a10, #140407 70%)'
      }
    },
    {
      id: 'yuji',
      label: 'Yuji',
      thumb: './backgrounds/yuji-thumb.webp',
      file: './backgrounds/yuji.webp',
      pos: '50% 22%',
      themeColor: '#120612',
      vars: {
        '--ac': '#ff4f8b',
        '--rgb': '255, 79, 139',
        '--muscle': '#ff4f8b',
        '--second': '#b366ff',
        '--night': '#120612',
        '--deep': '28, 10, 28',
        '--ink': '#1a0514',
        '--glass-bg': 'linear-gradient(180deg, rgba(255, 220, 240, .085), rgba(190, 130, 255, .028) 42%), rgba(22, 8, 22, .54)',
        '--page-glass': 'rgba(22, 8, 22, .64)',
        '--glass-shadow': 'inset 0 0 0 1px rgba(255, 198, 232, .12), inset 0 1px 0 rgba(255, 226, 244, .34), inset 0 1.2rem 2.2rem -1.5rem rgba(255, 79, 139, .48), 0 0 3rem -.4rem rgba(179, 102, 255, .24), 0 1.4rem 2.9rem rgba(0, 0, 0, .5)',
        '--lit': 'inset 0 0 0 1px rgba(255, 79, 139, .48), 0 0 1.7rem rgba(179, 102, 255, .42)',
        '--shade': 'radial-gradient(65% 50% at 50% 24%, rgba(255, 50, 90, .08), transparent 68%), radial-gradient(75% 45% at 50% 90%, rgba(140, 60, 255, .14), transparent 70%), linear-gradient(180deg, rgba(12, 4, 14, .36), rgba(10, 4, 14, .58))',
        '--dimmer': 'rgba(12, 4, 14, .5)',
        '--cs-fast-panel': 'rgba(22, 9, 22, .76)',
        '--cs-fast-rail': 'rgba(16, 6, 18, .9)',
        '--cs-mobile-rail': 'linear-gradient(180deg, #280e28, #120614 70%)'
      }
    }
  ];
  var THEME_KEYS = ['--ac', '--rgb', '--muscle', '--second', '--night', '--deep', '--ink', '--glass-bg', '--page-glass', '--glass-shadow', '--lit', '--shade', '--dimmer', '--cs-fast-panel', '--cs-fast-rail', '--cs-mobile-rail'];
  var DEFAULT_THEME_COLOR = CFG.appId === 'life-os' ? '#0a0706' : '#05070b';
  function getBgId() {
    try { return localStorage.getItem(BG_KEY) || 'default'; } catch (e) { return 'default'; }
  }
  function retintBodies() {
    if (!window.WP || !window.WP.app || typeof window.WP.app.lightUp !== 'function') return;
    Array.prototype.forEach.call(document.querySelectorAll('[data-fig]'), function (el) { el._kind = null; });
    window.WP.app.lightUp(document);
  }
  function applyBackground(id) {
    var chosen = BACKGROUNDS.find(function (b) { return b.id === id; }) || BACKGROUNDS[0];
    var photoEl = document.getElementById('photo');
    var root = document.documentElement;
    var metaTheme = document.querySelector('meta[name="theme-color"]');
    THEME_KEYS.forEach(function (k) { root.style.removeProperty(k); });
    if (chosen.id === 'default' || !chosen.file) {
      root.classList.remove('cs-custom-bg');
      if (photoEl) {
        photoEl.style.removeProperty('background-image');
        photoEl.style.removeProperty('background-position');
        photoEl.style.removeProperty('opacity');
      }
      if (metaTheme) metaTheme.setAttribute('content', DEFAULT_THEME_COLOR);
      retintBodies();
      return;
    }
    root.classList.add('cs-custom-bg');
    if (chosen.vars) {
      Object.keys(chosen.vars).forEach(function (k) { root.style.setProperty(k, chosen.vars[k]); });
    }
    if (metaTheme && chosen.themeColor) metaTheme.setAttribute('content', chosen.themeColor);
    if (photoEl) {
      photoEl.style.setProperty('background-image', 'url("' + chosen.file + '")', 'important');
      photoEl.style.setProperty('background-position', chosen.pos || 'center center', 'important');
      photoEl.style.setProperty('opacity', '1', 'important');
      photoEl.classList.add('on');
    }
    retintBodies();
  }
  function setBackground(id) {
    try { localStorage.setItem(BG_KEY, id); } catch (e) { }
    applyBackground(id);
    injectBgPanel();
  }

  var app = null, auth = null, db = null;
  var unsubSnapshot = null;
  var pushTimer = null;
  var suppressNextLocalPush = false;
  var initializedForUid = null;
  var modalEl = null;

  /* ---------- Register Service Worker for offline PWA ---------- */
  if ('serviceWorker' in navigator && !isNativeCapacitor() && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function () { });
    });
  }

  /* ---------- Styles (inherits app's --ac & --rgb glass variables) ---------- */
  function injectStyles() {
    if (document.getElementById('cs-styles')) return;
    var css = [
      '.cs-dot-wrap{position:fixed;right:14px;bottom:14px;z-index:40;display:inline-flex;align-items:center;gap:7px;padding:6px 11px;border-radius:999px;background:rgba(12,14,18,.68);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border:1px solid rgba(255,255,255,.14);color:rgba(245,248,252,.9);font:500 12px/1 system-ui,-apple-system,sans-serif;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.35);transition:opacity .2s,transform .2s;}',
      '.cs-dot-wrap:hover{transform:translateY(-1px);border-color:rgba(var(--rgb,99,239,176),.5);}',
      '.cs-dot{width:8px;height:8px;border-radius:50%;background:rgba(255,255,255,.45);flex:none;}',
      '.cs-dot.synced{background:rgb(var(--rgb,99,239,176));box-shadow:0 0 8px rgba(var(--rgb,99,239,176),.75);}',
      '.cs-dot.syncing{background:#f5c542;animation:cs-pulse 1s ease-in-out infinite;}',
      '.cs-dot.offline{background:#9aa3af;}',
      '.cs-dot.error,.cs-dot.conflict{background:#ff6b6b;}',
      '@keyframes cs-pulse{0%,100%{opacity:1}50%{opacity:.35}}',
      '.cs-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px;}',
      '.cs-col{display:flex;flex-direction:column;gap:10px;margin-top:10px;}',
      '.cs-input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.16);background:rgba(0,0,0,.28);color:#f4f7fb;font:inherit;outline:none;}',
      '.cs-input:focus{border-color:rgba(var(--rgb,99,239,176),.7);}',
      '.cs-google{display:inline-flex;align-items:center;justify-content:center;gap:9px;width:100%;padding:10px 14px;border-radius:11px;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.94);color:#111827;font:600 14px/1.2 system-ui,-apple-system,sans-serif;cursor:pointer;}',
      '.cs-google:disabled{opacity:.6;cursor:default;}',
      '.cs-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:9px 14px;border-radius:10px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.08);color:#f4f7fb;font:500 13px/1.2 system-ui,-apple-system,sans-serif;cursor:pointer;}',
      '.cs-btn.primary{background:rgba(var(--rgb,99,239,176),.22);border-color:rgba(var(--rgb,99,239,176),.58);color:#fff;}',
      '.cs-btn.danger{border-color:rgba(255,107,107,.5);color:#ffd2d2;}',
      '.cs-btn:disabled{opacity:.55;cursor:default;}',
      '.cs-link{background:none;border:none;color:rgba(var(--rgb,99,239,176),.95);font:inherit;font-size:13px;cursor:pointer;padding:2px 0;text-decoration:underline;}',
      '.cs-msg{font-size:13px;line-height:1.4;margin:2px 0 0;color:rgba(238,244,251,.8);}',
      '.cs-msg.err{color:#ff9b9b;}',
      '.cs-msg.ok{color:#a8f5d0;}',
      '.cs-sep{display:flex;align-items:center;gap:10px;color:rgba(255,255,255,.45);font-size:12px;}',
      '.cs-sep:before,.cs-sep:after{content:"";flex:1;height:1px;background:rgba(255,255,255,.14);}',
      '.cs-welcome-btn{position:fixed;left:50%;bottom:42px;transform:translateX(-50%);z-index:50;display:inline-flex;align-items:center;gap:8px;padding:10px 18px;border-radius:999px;background:rgba(12,14,18,.72);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border:1px solid rgba(var(--rgb,99,239,176),.48);color:#f4f7fb;font:500 13px/1 system-ui,-apple-system,sans-serif;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.4);white-space:nowrap;}',
      '.cs-welcome-credit{position:fixed;left:0;right:0;bottom:14px;z-index:45;text-align:center;color:rgba(238,244,251,.58);font:400 12px/1.2 system-ui,-apple-system,sans-serif;letter-spacing:.02em;pointer-events:none;text-shadow:0 1px 4px rgba(0,0,0,.6);}',
      '.cs-footer{flex:none;position:relative;z-index:2;text-align:center;padding:24px 16px 24px;color:rgba(238,244,251,.55);font:400 12px/1.3 system-ui,-apple-system,sans-serif;letter-spacing:.02em;}',
      '.main > .view{flex:1 0 auto!important;}',
      'button,a,input,select,textarea,[role="button"]{touch-action:manipulation;-webkit-tap-highlight-color:transparent;}',
      'html.cs-fast-gpu .glass,html.cs-fast-gpu .panel.glass,html.cs-fast-gpu .rail.glass,html.cs-fast-gpu .toast,html.cs-fast-gpu .cs-dot-wrap,html.cs-fast-gpu .cs-welcome-btn,html.cs-fast-gpu .cs-modal-bg{-webkit-backdrop-filter:none!important;backdrop-filter:none!important;}',
      'html.cs-fast-gpu .panel.glass,html.cs-fast-gpu .sheet{background:var(--cs-fast-panel,rgba(10,10,14,.76))!important;}',
      '@media (min-width:861px){html.cs-fast-gpu .rail.glass{background:var(--cs-fast-rail,rgba(10,10,14,.88))!important;}}',
      '@media (max-width:760px){html.cs-custom-bg #rail.rail{background:var(--cs-mobile-rail)!important;}}',
      'html.cs-fast-gpu .grain,html.cs-fast-gpu #embers,html.cs-fast-gpu #sky{display:none!important;}',
      'html.cs-fast-gpu .scene{contain:strict;transform:translateZ(0);}',
      'html.cs-fast-gpu .main{-webkit-overflow-scrolling:touch;}',
      '.cs-acct{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:10px 12px;border-radius:12px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1);}',
      '.cs-acct-email{font-weight:600;color:#fff;font-size:14px;word-break:break-all;}',
      '.cs-conflict{padding:12px;border-radius:12px;background:rgba(255,170,60,.12);border:1px solid rgba(255,170,60,.45);}',
      '.cs-modal-bg{position:fixed;inset:0;z-index:900;background:rgba(0,0,0,.62);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);display:flex;align-items:center;justify-content:center;padding:16px;}',
      '.cs-modal{width:100%;max-width:420px;max-height:90vh;overflow:auto;padding:20px;border-radius:20px;background:rgba(16,18,22,.92);border:1px solid rgba(255,255,255,.16);color:#f4f7fb;box-shadow:0 20px 60px rgba(0,0,0,.55);font-family:system-ui,-apple-system,sans-serif;}',
      '.cs-modal h2{margin:0 0 6px;font-size:19px;}',
      '.cs-bg-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:10px;}',
      '.cs-bg-card{position:relative;padding:0;border:2px solid rgba(255,255,255,.14);border-radius:12px;overflow:hidden;background:rgba(0,0,0,.35);cursor:pointer;aspect-ratio:16/9;transition:border-color .18s,box-shadow .18s,transform .15s;}',
      '.cs-bg-card:hover{transform:translateY(-1px);border-color:rgba(255,255,255,.35);}',
      '.cs-bg-card[aria-pressed="true"]{border-color:rgba(var(--rgb,99,239,176),.95);box-shadow:0 0 14px rgba(var(--rgb,99,239,176),.42);}',
      '.cs-bg-thumb{width:100%;height:100%;object-fit:cover;display:block;}',
      '.cs-bg-label{position:absolute;left:0;right:0;bottom:0;padding:12px 9px 6px;background:linear-gradient(180deg,transparent,rgba(0,0,0,.82));color:#f4f7fb;font:600 12px/1.2 system-ui,-apple-system,sans-serif;text-align:left;display:flex;align-items:center;justify-content:space-between;}',
      '.cs-bg-badge{font-size:10px;font-weight:700;padding:2px 6px;border-radius:999px;background:rgba(var(--rgb,99,239,176),.9);color:#090b0f;}',
      'html.cs-custom-bg #sky,html.cs-custom-bg #embers{display:none!important;}',
      'html.cs-custom-bg .shade::after{display:none!important;}',
      'html.cs-custom-bg .photo{filter:none!important;background-size:cover!important;}',
      'html.cs-custom-bg .bg-accent-sync{color:var(--ac);}',
      'html.cs-custom-bg .cs-bg-badge{color:#fff;}',
      'html.cs-custom-bg .panel.glass{background:var(--glass-bg);box-shadow:var(--glass-shadow);}',
      '@media (max-width:860px){.cs-dot-wrap{bottom:78px;right:10px;padding:5px 9px;font-size:11px;}.cs-footer{padding:14px 12px 18px;}}',
      '@media (display-mode:standalone){body{overscroll-behavior-y:contain;}}'
    ].join('\n');
    var style = document.createElement('style');
    style.id = 'cs-styles';
    style.textContent = css;
    document.head.appendChild(style);
  }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k.indexOf('on') === 0 && typeof attrs[k] === 'function') node.addEventListener(k.slice(2).toLowerCase(), attrs[k]);
        else if (attrs[k] != null) node.setAttribute(k, String(attrs[k]));
      });
    }
    if (children) {
      (Array.isArray(children) ? children : [children]).forEach(function (c) {
        if (!c) return;
        node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      });
    }
    return node;
  }

  function googleIconSvg() {
    var span = document.createElement('span');
    span.style.display = 'inline-flex';
    span.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.52 12.27c0-.85-.08-1.68-.22-2.48H12v4.69h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.58-5.17 3.58-8.83z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.94-2.9l-3.88-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.28v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.29 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.28a12 12 0 0 0 0 10.8l4.01-3.1z"/><path fill="#EA4335" d="M12 4.75c1.76 0 3.34.6 4.58 1.8l3.44-3.44A11.97 11.97 0 0 0 12 0 12 12 0 0 0 1.28 6.6l4.01 3.1C6.23 6.86 8.88 4.75 12 4.75z"/></svg>';
    return span;
  }

  /* ---------- Apply remote state cleanly into WP.store ---------- */
  function applyCloudJson(dataJson, cloudMs) {
    var parsed;
    try { parsed = JSON.parse(dataJson); }
    catch (e) { throw new Error('Cloud data could not be parsed.'); }
    var normalized = window.WP && window.WP.store ? window.WP.store.normalize(parsed) : parsed;
    suppressNextLocalPush = true;
    try {
      localStorage.setItem(CFG.storageKey, JSON.stringify(normalized));
      var r = (+localStorage.getItem(CFG.revKey) || 0) + 1;
      localStorage.setItem(CFG.revKey, String(r));
    } finally {
      setTimeout(function () { suppressNextLocalPush = false; }, 100);
    }
    setMeta({ lastSyncedMs: cloudMs || Date.now(), lastLocalEditMs: cloudMs || Date.now(), syncedUid: state.user ? state.user.uid : '' });
    state.lastSyncedMs = cloudMs || Date.now();
    // Notify WP.store immediately via focus/storage event so views re-render
    try { window.dispatchEvent(new StorageEvent('storage', { key: CFG.storageKey })); }
    catch (e) { window.dispatchEvent(new Event('focus')); }
    // If welcome screen is open and cloud has a completed profile, enter the app automatically
    var welcomeEl = document.getElementById('welcome');
    if (welcomeEl && !welcomeEl.hidden && normalized && normalized.profile && normalized.profile.setup && window.WP && window.WP.app && window.WP.app.begin) {
      try { window.WP.app.begin(); } catch (e) { }
    }
  }

  /* ---------- Firestore Doc Reference ---------- */
  function docRef(uid) {
    return db.collection('users').doc(uid).collection('apps').doc(CFG.appId);
  }

  /* ---------- Push Local State ---------- */
  function pushNow(forceMs) {
    if (!auth || !auth.currentUser || !db) return Promise.resolve();
    if (state.pendingConflict) return Promise.resolve();
    var uid = auth.currentUser.uid;
    var s = window.WP && window.WP.store ? window.WP.store.get() : null;
    if (!s) return Promise.resolve();

    var dataJson = JSON.stringify(s);
    if (byteLen(dataJson) > MAX_JSON_BYTES) {
      state.syncState = 'error';
      state.syncMessage = 'Data exceeds 920 KB cloud limit. Download a JSON backup.';
      refreshUI();
      return Promise.resolve();
    }

    if (!navigator.onLine) {
      state.syncState = 'offline';
      state.syncMessage = 'Offline — will sync automatically when reconnected.';
      setMeta({ dirty: true });
      refreshUI();
      return Promise.resolve();
    }

    var nowMs = forceMs || Date.now();
    state.syncState = 'syncing';
    state.syncMessage = 'Syncing…';
    refreshUI();

    var payload = {
      appId: CFG.appId,
      schemaVersion: 1,
      dataJson: dataJson,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      updatedAtMs: Math.round(nowMs),
      clientId: clientId,
      itemCount: countItems(s)
    };

    return docRef(uid).set(payload).then(function () {
      state.syncState = 'synced';
      state.syncMessage = 'Synced';
      state.lastSyncedMs = nowMs;
      setMeta({ lastSyncedMs: nowMs, dirty: false, syncedUid: uid });
      refreshUI();
    }).catch(function (err) {
      console.error('[cloud-sync] push error:', err);
      state.syncState = navigator.onLine ? 'error' : 'offline';
      state.syncMessage = friendlyAuthError(err);
      refreshUI();
    });
  }

  function schedulePush() {
    if (!state.user || suppressNextLocalPush || state.pendingConflict) return;
    setMeta({ lastLocalEditMs: Date.now(), dirty: true });
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(function () { pushTimer = null; pushNow(); }, DEBOUNCE_MS);
  }

  /* ---------- Start Sync Listener for Signed-in User ---------- */
  function startSyncForUser(user) {
    if (!user || !db) return;
    if (initializedForUid === user.uid) return;
    stopSync();
    initializedForUid = user.uid;

    state.syncState = 'syncing';
    state.syncMessage = 'Checking cloud backup…';
    refreshUI();

    var ref = docRef(user.uid);
    ref.get().then(function (snap) {
      if (!auth.currentUser || auth.currentUser.uid !== user.uid) return;
      var meta = getMeta();
      var localHas = hasLocalData();

      if (!snap.exists) {
        if (localHas) {
          return pushNow();
        } else {
          state.syncState = 'synced';
          state.syncMessage = 'Connected — changes will sync automatically.';
          setMeta({ syncedUid: user.uid, dirty: false });
          refreshUI();
        }
        return;
      }

      var data = snap.data() || {};
      var cloudMs = Number(data.updatedAtMs) || 0;
      var cloudJson = data.dataJson;

      if (!localHas && cloudJson) {
        applyCloudJson(cloudJson, cloudMs);
        state.syncState = 'synced';
        state.syncMessage = 'Loaded from cloud';
        closeModal();
        if (window.WP && window.WP.app && window.WP.app.toast) window.WP.app.toast('Synced your data from the cloud.');
        refreshUI();
        return;
      }

      // Same account already linked on this device: compare timestamps / dirty flag
      if (meta.syncedUid === user.uid) {
        if (meta.dirty && (meta.lastLocalEditMs || 0) > cloudMs) {
          return pushNow(meta.lastLocalEditMs);
        }
        if (cloudJson && cloudMs > (meta.lastSyncedMs || 0)) {
          applyCloudJson(cloudJson, cloudMs);
        }
        state.syncState = 'synced';
        state.syncMessage = 'Synced';
        refreshUI();
        return;
      }

      // First time linking THIS device (which already has local data) to an account with cloud data:
      // Ask the user which copy to keep so nothing is ever lost silently.
      var cloudCount = Number(data.itemCount) || 0;
      state.pendingConflict = { cloudJson: cloudJson, cloudMs: cloudMs, cloudCount: cloudCount };
      state.syncState = 'conflict';
      state.syncMessage = 'Choose whether to keep cloud data or this device’s data.';
      refreshUI();
      openModal();
    }).catch(function (err) {
      console.error('[cloud-sync] initial load error:', err);
      state.syncState = navigator.onLine ? 'error' : 'offline';
      state.syncMessage = friendlyAuthError(err);
      refreshUI();
    }).finally(function () {
      if (!auth.currentUser || auth.currentUser.uid !== user.uid) return;
      if (unsubSnapshot) unsubSnapshot();
      unsubSnapshot = ref.onSnapshot(function (snap) {
        if (state.pendingConflict || !snap.exists) return;
        var d = snap.data() || {};
        if (d.clientId === clientId) return; // ignore our own echo
        if (snap.metadata && snap.metadata.hasPendingWrites) return;
        var cloudMs = Number(d.updatedAtMs) || 0;
        var meta = getMeta();
        if (d.dataJson && cloudMs > (meta.lastSyncedMs || 0)) {
          try {
            applyCloudJson(d.dataJson, cloudMs);
            state.syncState = 'synced';
            state.syncMessage = 'Synced';
            refreshUI();
          } catch (e) { console.error(e); }
        }
      }, function (err) {
        if (auth.currentUser) {
          state.syncState = navigator.onLine ? 'error' : 'offline';
          state.syncMessage = friendlyAuthError(err);
          refreshUI();
        }
      });
    });
  }

  function stopSync() {
    if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
    if (unsubSnapshot) { unsubSnapshot(); unsubSnapshot = null; }
    initializedForUid = null;
    state.pendingConflict = null;
  }

  /* ---------- Auth Actions ---------- */
  function signInWithGoogle() {
    if (!auth) return;
    state.authBusy = true; state.authError = ''; state.authNotice = '';
    refreshUI();

    // Native Capacitor Google Sign-In (Android APK)
    var capPlugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.FirebaseAuthentication;
    if (isNativeCapacitor() && capPlugin && typeof capPlugin.signInWithGoogle === 'function') {
      capPlugin.signInWithGoogle().then(function (res) {
        var idToken = res && res.credential && res.credential.idToken;
        if (!idToken) throw new Error('Google sign-in did not return an ID token.');
        var cred = firebase.auth.GoogleAuthProvider.credential(idToken);
        return auth.signInWithCredential(cred);
      }).then(function () {
        state.authBusy = false; refreshUI();
      }).catch(function (err) {
        state.authBusy = false;
        state.authError = friendlyAuthError(err);
        refreshUI();
      });
      return;
    }

    // Web PWA Google Sign-In
    var provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    auth.signInWithPopup(provider).then(function () {
      state.authBusy = false; refreshUI();
    }).catch(function (err) {
      if (err && (err.code === 'auth/popup-blocked' || err.code === 'auth/operation-not-supported-in-this-environment')) {
        state.authNotice = 'Redirecting to Google sign-in…';
        refreshUI();
        auth.signInWithRedirect(provider).catch(function (e2) {
          state.authBusy = false; state.authError = friendlyAuthError(e2); refreshUI();
        });
        return;
      }
      state.authBusy = false;
      state.authError = friendlyAuthError(err);
      refreshUI();
    });
  }

  function submitEmailAuth(email, password) {
    if (!auth) return;
    email = String(email || '').trim();
    if (!email || !password) {
      state.authError = 'Enter both your email and password.';
      refreshUI();
      return;
    }
    state.authBusy = true; state.authError = ''; state.authNotice = '';
    refreshUI();
    var p = state.authMode === 'signup'
      ? auth.createUserWithEmailAndPassword(email, password)
      : auth.signInWithEmailAndPassword(email, password);
    p.then(function () {
      state.authBusy = false; refreshUI();
    }).catch(function (err) {
      state.authBusy = false;
      state.authError = friendlyAuthError(err);
      refreshUI();
    });
  }

  function resetPassword(email) {
    if (!auth) return;
    email = String(email || '').trim();
    if (!email) { state.authError = 'Type your email first, then click Forgot password.'; refreshUI(); return; }
    state.authBusy = true; state.authError = ''; state.authNotice = '';
    refreshUI();
    auth.sendPasswordResetEmail(email).then(function () {
      state.authBusy = false;
      state.authNotice = 'Password reset email sent to ' + email + '.';
      refreshUI();
    }).catch(function (err) {
      state.authBusy = false;
      state.authError = friendlyAuthError(err);
      refreshUI();
    });
  }

  function signOut() {
    stopSync();
    if (!auth) return;
    var capPlugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.FirebaseAuthentication;
    var nativeOut = (isNativeCapacitor() && capPlugin && capPlugin.signOut) ? capPlugin.signOut().catch(function () { }) : Promise.resolve();
    nativeOut.then(function () { return auth.signOut(); }).then(function () {
      state.user = null;
      state.syncState = 'idle';
      state.syncMessage = '';
      setMeta({ syncedUid: '' });
      refreshUI();
    });
  }

  function resolveConflictUseCloud() {
    var c = state.pendingConflict;
    if (!c) return;
    try {
      applyCloudJson(c.cloudJson, c.cloudMs);
      state.pendingConflict = null;
      state.syncState = 'synced';
      state.syncMessage = 'Using cloud copy';
      closeModal();
      refreshUI();
      if (window.WP && window.WP.app && window.WP.app.toast) window.WP.app.toast('Replaced local data with your cloud copy.');
    } catch (e) {
      state.authError = e.message;
      refreshUI();
    }
  }

  function resolveConflictUseLocal() {
    state.pendingConflict = null;
    closeModal();
    pushNow(Date.now());
  }

  /* ---------- UI Builders (Settings Card + Modal + Status Dot + Welcome Button) ---------- */
  function buildCloudContent(compact) {
    var wrap = el('div', { class: 'cs-col' });

    if (!state.configured) {
      wrap.appendChild(el('p', {
        class: 'cs-msg',
        text: 'Cloud sync is ready to connect. Add your Firebase config in firebase-config.js to enable automatic sync across phone and PC.'
      }));
      return wrap;
    }

    if (state.pendingConflict) {
      var c = state.pendingConflict;
      var localCount = countItems(window.WP && window.WP.store ? window.WP.store.get() : null);
      var box = el('div', { class: 'cs-conflict cs-col' }, [
        el('div', { text: 'Both this device and your cloud account have data. Which copy should we keep?' }),
        el('p', { class: 'cs-msg', text: 'Cloud copy: ' + c.cloudCount + ' items' + (c.cloudMs ? ' (saved ' + formatTime(c.cloudMs) + ')' : '') }),
        el('p', { class: 'cs-msg', text: 'This device: ' + localCount + ' items' }),
        el('div', { class: 'cs-row' }, [
          el('button', { type: 'button', class: 'cs-btn primary', text: 'Use cloud copy', onclick: resolveConflictUseCloud }),
          el('button', { type: 'button', class: 'cs-btn', text: 'Keep this device & upload', onclick: resolveConflictUseLocal })
        ])
      ]);
      wrap.appendChild(box);
      return wrap;
    }

    if (state.user) {
      var label = state.syncState === 'synced'
        ? ('Synced' + (state.lastSyncedMs ? ' · ' + formatTime(state.lastSyncedMs) : ''))
        : (state.syncMessage || state.syncState);
      wrap.appendChild(el('div', { class: 'cs-acct' }, [
        el('div', null, [
          el('div', { class: 'cs-acct-email', text: state.user.email || state.user.displayName || 'Signed in' }),
          el('div', { class: 'cs-msg', text: label })
        ]),
        el('span', { class: 'cs-dot ' + state.syncState, 'aria-hidden': 'true' })
      ]));
      wrap.appendChild(el('div', { class: 'cs-row' }, [
        el('button', { type: 'button', class: 'cs-btn primary', text: 'Sync now', disabled: state.syncState === 'syncing' ? 'true' : null, onclick: function () { pushNow(); } }),
        el('button', { type: 'button', class: 'cs-btn danger', text: 'Sign out', onclick: signOut })
      ]));
      if (isNativeCapacitor()) appendUpdateSection(wrap);
      return wrap;
    }

    // Signed-out Auth Form
    var emailInput = el('input', { type: 'email', class: 'cs-input', placeholder: 'Email address', autocomplete: 'email', id: compact ? 'cs-m-email' : 'cs-s-email' });
    var passInput = el('input', { type: 'password', class: 'cs-input', placeholder: 'Password (min 6 chars)', autocomplete: state.authMode === 'signup' ? 'new-password' : 'current-password', id: compact ? 'cs-m-pass' : 'cs-s-pass' });

    var form = el('form', {
      class: 'cs-col',
      onsubmit: function (e) { e.preventDefault(); submitEmailAuth(emailInput.value, passInput.value); }
    }, [
      emailInput,
      passInput,
      el('button', {
        type: 'submit',
        class: 'cs-btn primary',
        style: 'width:100%;padding:10px 14px;',
        disabled: state.authBusy ? 'true' : null,
        text: state.authBusy ? 'Please wait…' : (state.authMode === 'signup' ? 'Create account' : 'Sign in with email')
      })
    ]);

    wrap.appendChild(el('p', { class: 'cs-msg', text: 'Sign in to automatically sync your data between your phone, browser, and Android app.' }));
    wrap.appendChild(el('button', {
      type: 'button',
      class: 'cs-google',
      disabled: state.authBusy ? 'true' : null,
      onclick: signInWithGoogle
    }, [googleIconSvg(), 'Continue with Google']));
    wrap.appendChild(el('div', { class: 'cs-sep', text: 'or' }));
    wrap.appendChild(form);
    wrap.appendChild(el('div', { class: 'cs-row', style: 'justify-content:space-between;' }, [
      el('button', {
        type: 'button',
        class: 'cs-link',
        text: state.authMode === 'signup' ? 'Already have an account? Sign in' : 'New here? Create an account',
        onclick: function () { state.authMode = state.authMode === 'signup' ? 'signin' : 'signup'; state.authError = ''; state.authNotice = ''; refreshUI(); }
      }),
      state.authMode === 'signin'
        ? el('button', { type: 'button', class: 'cs-link', text: 'Forgot password?', onclick: function () { resetPassword(emailInput.value); } })
        : null
    ]));
    if (state.authError) wrap.appendChild(el('p', { class: 'cs-msg err', text: state.authError }));
    if (state.authNotice) wrap.appendChild(el('p', { class: 'cs-msg ok', text: state.authNotice }));
    if (isNativeCapacitor()) appendUpdateSection(wrap);
    return wrap;
  }

  function parseVer(v) {
    return String(v || '').replace(/^v/i, '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
  }
  function isNewerVersion(remote, local) {
    var a = parseVer(remote), b = parseVer(local);
    for (var i = 0; i < 3; i++) {
      if ((a[i] || 0) > (b[i] || 0)) return true;
      if ((a[i] || 0) < (b[i] || 0)) return false;
    }
    return false;
  }
  function checkForApkUpdate(manual) {
    if (!isNativeCapacitor() || !navigator.onLine) {
      if (manual) { state.updateMsg = 'Connect to the internet to check for updates.'; refreshUI(); }
      return;
    }
    var lastCheckKey = CFG.storageKey + '.lastUpdateCheck';
    var now = Date.now();
    if (!manual) {
      try { if (now - (+localStorage.getItem(lastCheckKey) || 0) < 1800000) return; } catch (e) { }
    }
    try { localStorage.setItem(lastCheckKey, String(now)); } catch (e) { }
    if (manual) { state.updateMsg = 'Checking GitHub Releases…'; refreshUI(); }
    fetch('https://api.github.com/repos/' + REPO_SLUG + '/releases/latest', { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (rel) {
        var tag = rel && rel.tag_name ? rel.tag_name : '';
        var asset = (rel && Array.isArray(rel.assets) ? rel.assets : []).find(function (a) { return a.name === APK_ASSET; });
        var dlUrl = (asset && asset.browser_download_url) || (rel && rel.html_url) || ('https://github.com/' + REPO_SLUG + '/releases');
        if (tag && isNewerVersion(tag, APP_VERSION)) {
          state.updateInfo = { tag: tag, url: dlUrl };
          state.updateMsg = 'New version ' + tag + ' is available!';
          if (window.WP && window.WP.app && window.WP.app.toast) {
            window.WP.app.toast('Update ' + tag + ' available — open Settings to download.');
          }
        } else {
          state.updateInfo = null;
          state.updateMsg = manual ? ('You are on the latest version (v' + APP_VERSION + ').') : '';
        }
        refreshUI();
      })
      .catch(function () {
        if (manual) { state.updateMsg = 'Could not check for updates right now.'; refreshUI(); }
      });
  }
  function appendUpdateSection(wrap) {
    var box = el('div', { style: 'margin-top:8px;padding-top:10px;border-top:1px solid rgba(255,255,255,.1);' });
    box.appendChild(el('p', { class: 'cs-msg', text: 'App version v' + APP_VERSION + (state.updateMsg ? ' · ' + state.updateMsg : '') }));
    var row = el('div', { class: 'cs-row' });
    if (state.updateInfo) {
      row.appendChild(el('a', { href: state.updateInfo.url, target: '_blank', rel: 'noopener', class: 'cs-btn primary', style: 'text-decoration:none;', text: 'Download ' + state.updateInfo.tag + ' APK' }));
    }
    row.appendChild(el('button', { type: 'button', class: 'cs-btn', text: 'Check for updates', onclick: function () { checkForApkUpdate(true); } }));
    box.appendChild(row);
    wrap.appendChild(box);
  }

  function injectBgPanel() {
    var dataSection = document.querySelector('section[aria-label="Your data"]');
    if (!dataSection) return;
    var active = getBgId();
    var grid = el('div', { class: 'cs-bg-grid', role: 'group', 'aria-label': 'Background options' }, BACKGROUNDS.map(function (b) {
      var isOn = b.id === active;
      var media = b.thumb
        ? el('img', { src: b.thumb, class: 'cs-bg-thumb', alt: b.label, loading: 'lazy' })
        : el('div', { class: 'cs-bg-thumb', style: 'background:' + b.swatch });
      return el('button', {
        type: 'button',
        class: 'cs-bg-card',
        'aria-pressed': String(isOn),
        onclick: function () { setBackground(b.id); }
      }, [
        media,
        el('div', { class: 'cs-bg-label' }, [
          el('span', { text: b.label }),
          isOn ? el('span', { class: 'cs-bg-badge', text: 'On' }) : null
        ])
      ]);
    }));
    var existing = document.getElementById('cs-bg-panel');
    var panel = el('section', { id: 'cs-bg-panel', class: 'panel glass lens', 'aria-label': 'Background' }, [
      el('h2', { text: 'Background' }),
      el('p', { class: 'cs-msg', text: 'Choose a wallpaper for this device.' }),
      grid
    ]);
    if (existing) existing.replaceWith(panel);
    else dataSection.parentNode.insertBefore(panel, dataSection);
  }

  function injectSettingsPanel() {
    var dataSection = document.querySelector('section[aria-label="Your data"]');
    if (!dataSection) return;
    injectBgPanel();
    var existing = document.getElementById('cs-settings-panel');
    var panel = el('section', { id: 'cs-settings-panel', class: 'panel glass lens', 'aria-label': 'Cloud sync' }, [
      el('h2', { text: 'Cloud sync' }),
      buildCloudContent(false)
    ]);
    if (existing) {
      // Preserve focus if user is currently typing in email/password fields
      var ae = document.activeElement;
      if (ae && existing.contains(ae) && (ae.tagName === 'INPUT')) return;
      existing.replaceWith(panel);
    } else {
      dataSection.parentNode.insertBefore(panel, dataSection);
    }
  }

  function openModal() {
    if (modalEl) { refreshModal(); return; }
    modalEl = el('div', {
      class: 'cs-modal-bg',
      onclick: function (e) { if (e.target === modalEl && !state.pendingConflict) closeModal(); }
    }, [el('div', { class: 'cs-modal', id: 'cs-modal-card' })]);
    document.body.appendChild(modalEl);
    refreshModal();
  }

  function refreshModal() {
    var card = document.getElementById('cs-modal-card');
    if (!card) return;
    card.textContent = '';
    card.appendChild(el('div', { style: 'display:flex;justify-content:space-between;align-items:center;' }, [
      el('h2', { text: 'Cloud sync' }),
      !state.pendingConflict
        ? el('button', { type: 'button', class: 'cs-btn', style: 'padding:5px 10px;', text: 'Close', onclick: closeModal })
        : null
    ]));
    card.appendChild(buildCloudContent(true));
  }

  function closeModal() {
    if (modalEl && modalEl.parentNode) modalEl.parentNode.removeChild(modalEl);
    modalEl = null;
  }

  var lastPillSig = '';
  function updateStatusPill() {
    var pill = document.getElementById('cs-status-pill');
    var welcomeEl = document.getElementById('welcome');
    var onWelcome = !!(welcomeEl && !welcomeEl.hidden);

    // On Welcome screen show credit + "Sign in to sync" button
    var wBtn = document.getElementById('cs-welcome-btn');
    var wCredit = document.getElementById('cs-welcome-credit');
    if (onWelcome) {
      if (!wCredit) {
        wCredit = el('div', { id: 'cs-welcome-credit', class: 'cs-welcome-credit', text: 'Built by Chandra Prakash Mishra' });
        document.body.appendChild(wCredit);
      }
    } else if (wCredit) {
      wCredit.remove();
    }
    if (onWelcome && state.configured && !state.user) {
      if (!wBtn) {
        wBtn = el('button', {
          type: 'button',
          id: 'cs-welcome-btn',
          class: 'cs-welcome-btn',
          onclick: openModal
        }, [el('span', { class: 'cs-dot synced', 'aria-hidden': 'true' }), 'Already use this app? Sign in to sync']);
        document.body.appendChild(wBtn);
      }
      if (pill) pill.remove();
      lastPillSig = 'welcome';
      return;
    } else if (wBtn) {
      wBtn.remove();
    }

    if (!state.configured || onWelcome) {
      if (pill) pill.remove();
      lastPillSig = 'none';
      return;
    }

    var dotClass = 'cs-dot ' + (state.user ? state.syncState : '');
    var text = !state.user ? 'Sign in to sync'
      : state.syncState === 'synced' ? 'Synced'
      : state.syncState === 'syncing' ? 'Syncing…'
      : state.syncState === 'offline' ? 'Offline'
      : state.syncState === 'conflict' ? 'Sync choice'
      : 'Sync issue';
    var sig = dotClass + '|' + text;
    if (pill && sig === lastPillSig) return;
    lastPillSig = sig;

    if (!pill) {
      pill = el('button', {
        type: 'button',
        id: 'cs-status-pill',
        class: 'cs-dot-wrap',
        title: 'Cloud sync status',
        onclick: openModal
      });
      document.body.appendChild(pill);
    }
    pill.textContent = '';
    pill.appendChild(el('span', { class: dotClass, 'aria-hidden': 'true' }));
    pill.appendChild(document.createTextNode(text));
  }

  function ensureFooter() {
    var main = document.getElementById('main');
    if (main && !document.getElementById('cs-footer')) {
      main.appendChild(el('footer', { id: 'cs-footer', class: 'cs-footer', text: 'Built by Chandra Prakash Mishra' }));
    }
  }

  function refreshUI() {
    injectStyles();
    injectSettingsPanel();
    ensureFooter();
    updateStatusPill();
    if (modalEl) refreshModal();
  }

  /* ---------- Bootstrap Firebase & App Hooks ---------- */
  function init() {
    var fastGpu = isNativeCapacitor() || /Android/i.test(navigator.userAgent);
    if (fastGpu) document.documentElement.classList.add('cs-fast-gpu');
    injectStyles();
    applyBackground(getBgId());

    // Scoped, coalesced observers (never observe document.body mutations from our own pill/footer!)
    var uiTimer = null;
    function scheduleUiCheck() {
      if (uiTimer) return;
      uiTimer = setTimeout(function () {
        uiTimer = null;
        var dataSection = document.querySelector('section[aria-label="Your data"]');
        if (dataSection && !document.getElementById('cs-settings-panel')) injectSettingsPanel();
        else if (dataSection && !document.getElementById('cs-bg-panel')) injectBgPanel();
        ensureFooter();
        updateStatusPill();
      }, 60);
    }
    var viewEl = document.getElementById('view');
    if (viewEl) {
      new MutationObserver(scheduleUiCheck).observe(viewEl, { childList: true });
    }
    var welcomeEl = document.getElementById('welcome');
    if (welcomeEl) {
      new MutationObserver(scheduleUiCheck).observe(welcomeEl, { attributes: true, attributeFilter: ['hidden'] });
    }

    // Listen to local changes in WP.store
    if (window.WP && window.WP.store && typeof window.WP.store.on === 'function') {
      window.WP.store.on(function (why) {
        if (why === 'change') schedulePush();
      });
    }

    window.addEventListener('online', function () {
      if (state.user && getMeta().dirty) pushNow();
      else refreshUI();
    });
    window.addEventListener('offline', function () {
      if (state.user) { state.syncState = 'offline'; state.syncMessage = 'Offline — changes saved locally.'; refreshUI(); }
    });

    if (state.configured && window.firebase && typeof window.firebase.initializeApp === 'function') {
      try {
        app = firebase.apps && firebase.apps.length ? firebase.app() : firebase.initializeApp(CFG.firebase);
        auth = firebase.auth();
        db = firebase.firestore();
        try {
          db.enablePersistence({ synchronizeTabs: !isNativeCapacitor() }).catch(function () { });
        } catch (e) { }
        auth.onAuthStateChanged(function (user) {
          state.user = user || null;
          state.authBusy = false;
          state.authError = '';
          if (user) startSyncForUser(user);
          else stopSync();
          refreshUI();
        });
      } catch (err) {
        console.error('[cloud-sync] init error:', err);
        state.syncState = 'error';
        state.syncMessage = friendlyAuthError(err);
      }
    }

    refreshUI();
    if (isNativeCapacitor()) setTimeout(function () { checkForApkUpdate(false); }, 4000);
  }

  window.PLANNER_CLOUD = { open: openModal, pushNow: pushNow, state: state };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

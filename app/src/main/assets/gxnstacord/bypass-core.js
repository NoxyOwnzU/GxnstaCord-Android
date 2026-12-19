/* GxnstaCord bypass-core — runs first (document_start, MAIN world), before Discord and before the other GxnstaCord engines.
 *
 * Goals
 *  1. The browser's capture-side audio processing (echo cancellation, noise suppression, auto gain,
 *     voice isolation, high-pass) is ALWAYS OFF for the mic, whatever Discord or another script asks for —
 *     including later track.applyConstraints() calls (Discord does this when its own NS/AGC toggles change).
 *  2. Every AudioContext GxnstaCord creates is kept running (Android/Chromium leave it "suspended" until a
 *     touch, which produces a silent track and Discord's "no input detected" error 3002).
 *
 * Kill switch:  localStorage.setItem('dc-bypass','off')  then reload.
 */
(function () {
  'use strict';
  if (window.__dcBypassCore) return;

  /* ---------- DCLoud: ONE shared LOUD BYPASS switch (v5.1.0) ----------
   * on  = mic goes straight to Discord: the stereo/GOD engine and the main GxnstaCord chain are both skipped.
   * Persisted in localStorage 'dc-loud-bypass'. Engines subscribe with DCLoud.subscribe(fn(state)).
   * 'auto' is set when the engine bypasses itself after detecting dropouts/overload (not persisted). */
  if (!window.DCLoud) {
    var lsOn = false; try { lsOn = localStorage.getItem('dc-loud-bypass') === 'on'; } catch (_) {}
    var lst = { on: lsOn, auto: false, reason: '' }, subs = [];
    var fire = function () { var c = { on: lst.on, auto: lst.auto, reason: lst.reason }; subs.slice().forEach(function (f) { try { f(c); } catch (_) {} }); try { window.dispatchEvent(new CustomEvent('dc-loud-bypass', { detail: c })); } catch (_) {} };
    window.DCLoud = {
      get: function () { return { on: lst.on, auto: lst.auto, reason: lst.reason }; },
      set: function (on, reason) {
        on = !!on; var auto = !!reason && reason !== 'user';
        if (lst.on === on && lst.auto === (on && auto)) return;
        lst.on = on; lst.auto = on && auto; lst.reason = on ? (reason || 'user') : '';
        if (!auto) { try { localStorage.setItem('dc-loud-bypass', on ? 'on' : 'off'); } catch (_) {} }
        fire();
      },
      toggle: function () { this.set(!lst.on, 'user'); },
      subscribe: function (f) { subs.push(f); try { f(this.get()); } catch (_) {} return function () { var i = subs.indexOf(f); if (i >= 0) subs.splice(i, 1); }; }
    };
  }

  /* ---------- SETTINGS KEEPER (v5.8): nothing the user set is ever lost ----------
   * 1) Carries over settings saved under the old DeltaCord names (key renamed to gxnstacord) once, without overwriting newer values.
   * 2) Keeps a rolling backup of every GxnstaCord/dc-* setting and restores any key that goes missing (cleared by an update, a bug or a reset). */
  (function () {
    try {
      var ls = window.localStorage, BK = 'gxnstacord.backup.v1', keys = [], i;
      for (i = 0; i < ls.length; i++) keys.push(ls.key(i));
      keys.forEach(function (k) {
        if (/deltacord/i.test(k)) { var nk = k.replace(/deltacord/g, 'gxnstacord').replace(/DeltaCord/g, 'GxnstaCord').replace(/DELTACORD/g, 'GXNSTACORD'); if (ls.getItem(nk) == null) ls.setItem(nk, ls.getItem(k)); }
      });
      var mine = function (k) { return k !== BK && /^(dc-|gxnstacord)/i.test(k); };
      var bk = {}; try { bk = JSON.parse(ls.getItem(BK) || '{}') || {}; } catch (_) { bk = {}; }
      Object.keys(bk).forEach(function (k) { if (mine(k) && ls.getItem(k) == null) ls.setItem(k, bk[k]); });
      var rm = Storage.prototype.removeItem;   // a key the app removes ON PURPOSE (e.g. you delete a saved set) is also dropped from the backup
      Storage.prototype.removeItem = function (k) { try { if (this === ls && mine(k)) { var b2 = JSON.parse(ls.getItem(BK) || '{}'); delete b2[k]; ls.setItem(BK, JSON.stringify(b2)); } } catch (_) {} return rm.apply(this, arguments); };
      var save = function () { try { var o = {}; try { o = JSON.parse(ls.getItem(BK) || '{}') || {}; } catch (_) { o = {}; } for (var j = 0; j < ls.length; j++) { var k = ls.key(j); if (mine(k)) o[k] = ls.getItem(k); } ls.setItem(BK, JSON.stringify(o)); } catch (_) {} };
      setTimeout(save, 4000); setInterval(save, 15000); window.addEventListener('pagehide', save); window.DCSettingsBackup = save;
    } catch (_) {}
  })();

  /* ---------- DCDuck: lower OTHER people's voices locally (v5.10) ----------
   * Only changes what YOU hear on this device (media-element volume of remote voice streams). Never changes what is sent to Discord.
   * level = percent of normal volume for the other voices (10 = quiet, 100 = normal). Persisted in 'dc-duck' / 'dc-duck-level'. */
  if (!window.DCDuck) {
    var dkOn = false, dkLvl = 10; try { dkOn = localStorage.getItem('dc-duck') === 'on'; var dl = parseFloat(localStorage.getItem('dc-duck-level')); if (isFinite(dl)) dkLvl = dl; } catch (_) {}
    var remoteIds = function () {
      var ids = {};
      try { ((window.DCRtc && window.DCRtc.pcs) || []).forEach(function (pc) { try { pc.getReceivers().forEach(function (r) { if (r.track && r.track.kind === 'audio') ids[r.track.id] = 1; }); } catch (_) {} }); } catch (_) {}
      return ids;
    };
    var isRemote = function (el, ids) {
      try { var so = el.srcObject; if (!so || !so.getAudioTracks) return false; return so.getAudioTracks().some(function (t) { return ids[t.id]; }); } catch (_) { return false; }
    };
    var vd = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume');
    var factor = function (el) { return dkOn && isRemote(el, remoteIds()) ? Math.max(0, dkLvl) / 100 : 1; };
    if (vd && vd.set && vd.get) {
      Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
        configurable: true, enumerable: vd.enumerable,
        get: function () { return this.__dcBaseVol != null ? this.__dcBaseVol : vd.get.call(this); },
        set: function (v) { this.__dcBaseVol = v; var f = factor(this); try { vd.set.call(this, Math.max(0, Math.min(1, v * f))); } catch (_) { vd.set.call(this, v); } }
      });
    }
    var reapply = function () {
      try { var ids = dkOn ? remoteIds() : {}; document.querySelectorAll('audio,video').forEach(function (el) {
        var base = el.__dcBaseVol != null ? el.__dcBaseVol : vd.get.call(el);
        el.__dcBaseVol = base; var f = dkOn && isRemote(el, ids) ? Math.max(0, dkLvl) / 100 : 1; try { vd.set.call(el, Math.max(0, Math.min(1, base * f))); } catch (_) {}
      }); } catch (_) {}
    };
    setInterval(function () { if (dkOn) reapply(); }, 1500);
    window.DCDuck = {
      get: function () { return { on: dkOn, level: dkLvl }; },
      set: function (on, level) { dkOn = !!on; if (level != null && isFinite(+level)) dkLvl = +level; try { localStorage.setItem('dc-duck', dkOn ? 'on' : 'off'); localStorage.setItem('dc-duck-level', String(dkLvl)); } catch (_) {} reapply(); },
      reapply: reapply, applied: function (el) { return vd.get.call(el); }
    };
  }

  /* ---------- DCFull: FULL SEND = no protective ceiling + both engines boosted (v5.5) ----------
   * ON: GOD engine noCeil (no limiter, hard clip at digital full scale only) + main engine limiter/guard off + big gain. Persisted 'dc-full'. */
  if (!window.DCFull) {
    var fOn = false; try { fOn = localStorage.getItem('dc-full') === 'on'; } catch (_) {}
    var fSubs = [];
    window.DCFull = {
      on: fOn,
      get: function () { return this.on; },
      set: function (v) { v = !!v; this.on = v; try { localStorage.setItem('dc-full', v ? 'on' : 'off'); } catch (_) {} var s = this; fSubs.slice().forEach(function (f) { try { f(v); } catch (_) {} }); },
      toggle: function () { this.set(!this.on); },
      subscribe: function (f) { fSubs.push(f); try { f(this.on); } catch (_) {} }
    };
  }

  /* ---------- DCPlatform: "desktop site / PC sign" (v5.4.0) ----------
   * Discord's web client builds its client properties (os / browser) from navigator.userAgent. On a phone that says Android/mobile.
   * ON = we present a Windows desktop Chrome (userAgent, platform, userAgentData.mobile=false) so Discord reports a desktop client.
   * Stored in localStorage 'dc-desktop'. The Android app turns it ON by default (window.__DC_DESKTOP_DEFAULT). Needs a page reload to take effect. */
  if (!window.DCPlatform) {
    var dv = null; try { dv = localStorage.getItem('dc-desktop'); } catch (_) {}
    var deskOn = dv == null ? !!window.__DC_DESKTOP_DEFAULT : dv === 'on';
    window.DCPlatform = { on: deskOn, set: function (v) { try { localStorage.setItem('dc-desktop', v ? 'on' : 'off'); } catch (_) {} try { location.reload(); } catch (_) {} }, toggle: function () { this.set(!this.on); } };
    if (deskOn) {
      try {
        var realUA = navigator.userAgent, cm = realUA.match(/Chrome\/([\d.]+)/), cver = cm ? cm[1] : '143.0.0.0';
        var FUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + cver + ' Safari/537.36';
        var defN = function (k, v) { try { Object.defineProperty(Navigator.prototype, k, { get: function () { return v; }, configurable: true }); } catch (_) {} };
        defN('userAgent', FUA); defN('appVersion', FUA.replace('Mozilla/', '')); defN('platform', 'Win32'); defN('vendor', 'Google Inc.');
        var uad = navigator.userAgentData;
        if (uad) {
          var fakeUad = { brands: uad.brands, mobile: false, platform: 'Windows',
            getHighEntropyValues: function (h) { return uad.getHighEntropyValues(h).then(function (r) { return Object.assign({}, r, { platform: 'Windows', platformVersion: '10.0.0', architecture: 'x86', bitness: '64', model: '', mobile: false }); }); },
            toJSON: function () { return { brands: uad.brands, mobile: false, platform: 'Windows' }; } };
          defN('userAgentData', fakeUad);
        }
      } catch (_) {}
    }
  }

  /* ---------- DCRtc: WebRTC guard so a voice-region change never leaves you without a mic (v5.1.0) ----------
   * A region change makes Discord build a NEW RTCPeerConnection. If the audio sender of the new connection ends up
   * with no track / an ended track (the old mic track got stopped with the old connection), we hand it a live
   * clone of the current mic pipeline. We never close, restart or renegotiate Discord's own connections.
   * DCRtc.micProvider (set by the GOD engine) returns a live processed track; otherwise the last raw mic is used. */
  if (!window.DCRtc && window.RTCPeerConnection) {
    var rtc = window.DCRtc = { pcs: [], lastMic: null, micProvider: null, heals: 0, regionChanges: 0, last: '' };
    var liveClone = function () {
      var t = null;
      try { if (typeof rtc.micProvider === 'function') t = rtc.micProvider(); } catch (_) {}
      if (!t || t.readyState !== 'live') { var m = rtc.lastMic; t = (m && m.readyState === 'live') ? m.clone() : null; }
      return t;
    };
    var heal = function (pc) {
      try {
        if (!pc || pc.connectionState === 'closed') return;
        pc.getSenders().forEach(function (sn) {
          var tr = sn.track, wantsAudio = (tr && tr.kind === 'audio') || (!tr && sn.__dcAudio);
          if (!wantsAudio) return;
          sn.__dcAudio = true;
          if (tr && tr.readyState === 'live') return;
          var nt = liveClone(); if (!nt) return;
          sn.replaceTrack(nt).then(function () { rtc.heals++; rtc.last = 'healed ' + new Date().toISOString(); }).catch(function () {});
        });
      } catch (_) {}
    };
    rtc.heal = function () { rtc.pcs.slice().forEach(heal); };
    try {
      var OrigPC = window.RTCPeerConnection;
      var WPC = function () {
        var pc = Reflect.construct(OrigPC, arguments, new.target || WPC);
        try {
          rtc.pcs.push(pc); if (rtc.pcs.length > 1) rtc.regionChanges++;
          var chk = function () { var st = pc.connectionState; if (st === 'closed' || st === 'failed') { var i = rtc.pcs.indexOf(pc); if (i >= 0) rtc.pcs.splice(i, 1); } else if (st === 'connected') { heal(pc); setTimeout(function () { heal(pc); }, 1500); } };
          pc.addEventListener('connectionstatechange', chk);
          pc.addEventListener('iceconnectionstatechange', function () { if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') heal(pc); });
        } catch (_) {}
        return pc;
      };
      WPC.prototype = OrigPC.prototype;
      Object.setPrototypeOf(WPC, OrigPC);
      WPC.toString = function () { return OrigPC.toString(); };
      window.RTCPeerConnection = WPC;
      if (window.webkitRTCPeerConnection) window.webkitRTCPeerConnection = WPC;
    } catch (_) {}
    setInterval(function () { rtc.pcs.slice().forEach(function (pc) { if (pc.connectionState === 'closed') { var i = rtc.pcs.indexOf(pc); if (i >= 0) rtc.pcs.splice(i, 1); } }); rtc.heal(); }, 4000);
  }

  window.__dcBypassCore = true;
  var off = false; try { off = localStorage.getItem('dc-bypass') === 'off'; } catch (_) {}
  if (off) return;

  var KEYS = ['echoCancellation', 'noiseSuppression', 'autoGainControl', 'voiceIsolation',
              'googEchoCancellation', 'googEchoCancellation2', 'googNoiseSuppression', 'googNoiseSuppression2',
              'googAutoGainControl', 'googAutoGainControl2', 'googHighpassFilter', 'googTypingNoiseDetection',
              'googExperimentalEchoCancellation', 'googExperimentalNoiseSuppression', 'googExperimentalAutoGainControl'];

  function force(o) { for (var i = 0; i < KEYS.length; i++) o[KEYS[i]] = false; return o; }

  function cleanAudio(a) {
    var o = (a && typeof a === 'object') ? Object.assign({}, a) : {};
    var legacy = !!(o.mandatory || o.optional);
    if (!legacy) force(o);
    if (Array.isArray(o.advanced)) o.advanced = o.advanced.map(function (x) { return x && typeof x === 'object' ? force(Object.assign({}, x)) : x; });
    if (o.mandatory && typeof o.mandatory === 'object') o.mandatory = force(Object.assign({}, o.mandatory));
    if (legacy) o.optional = (Array.isArray(o.optional) ? o.optional : []).concat([{ googEchoCancellation: false }, { googNoiseSuppression: false }, { googAutoGainControl: false }]);
    return o;
  }

  function track(t) {
    try {
      var st = t.getSettings ? t.getSettings() : {};
      if (st.echoCancellation === false && st.noiseSuppression === false && st.autoGainControl === false) return;
      var p = t.applyConstraints({ echoCancellation: false, noiseSuppression: false, autoGainControl: false });
      if (p && p.catch) p.catch(function () {});
    } catch (_) {}
  }

  /* 1. getUserMedia — innermost wrapper, so it has the last word on what reaches the browser */
  try {
    var md = navigator.mediaDevices;
    if (md && md.getUserMedia && !md.__dcBypassGUM) {
      md.__dcBypassGUM = true;
      var origGUM = md.getUserMedia.bind(md);
      md.getUserMedia = function (c) {
        var cc = c;
        try {
          if (c && c.audio) cc = Object.assign({}, c, { audio: cleanAudio(c.audio === true ? {} : c.audio) });
        } catch (_) { cc = c; }
        var wantAudio = !!(c && c.audio);
        return origGUM(cc).catch(function (err) {
          if (cc !== c && err && (err.name === 'OverconstrainedError' || err.name === 'TypeError')) return origGUM(c);
          throw err;
        }).then(function (s) {
          try { if (wantAudio) { s.getAudioTracks().forEach(track); var at = s.getAudioTracks()[0]; if (at && window.DCRtc) window.DCRtc.lastMic = at; } } catch (_) {}
          return s;
        });
      };
    }
  } catch (_) {}

  /* 2. applyConstraints — Discord re-applies NS/AGC/AEC here when its settings change */
  try {
    var oAC = MediaStreamTrack.prototype.applyConstraints;
    MediaStreamTrack.prototype.applyConstraints = function (c) {
      try {
        if (this.kind === 'audio') c = Object.assign({}, c || {}, force({}));
      } catch (_) {}
      return oAC.call(this, c);
    };
    MediaStreamTrack.prototype.applyConstraints.toString = function () { return oAC.toString(); };
  } catch (_) {}

  /* 3. keep AudioContexts alive (suspended context = silent mic = error 3002) */
  var ctxs = [];
  function alive() {
    for (var i = ctxs.length - 1; i >= 0; i--) {
      var c = ctxs[i];
      try {
        if (c.state === 'closed') { ctxs.splice(i, 1); continue; }
        if (c.state !== 'running') c.resume().catch(function () {});
      } catch (_) {}
    }
  }
  try {
    ['AudioContext', 'webkitAudioContext'].forEach(function (name) {
      var Orig = window[name]; if (!Orig || Orig.__dcWrapped) return;
      var W = function (opts) {
        var c = Reflect.construct(Orig, arguments, new.target || W);
        ctxs.push(c);
        try { c.addEventListener('statechange', alive); } catch (_) {}
        try { c.resume().catch(function () {}); } catch (_) {}
        return c;
      };
      W.prototype = Orig.prototype;
      Object.setPrototypeOf(W, Orig);
      W.__dcWrapped = true;
      W.toString = function () { return Orig.toString(); };
      window[name] = W;
    });
  } catch (_) {}
  ['pointerdown', 'touchstart', 'touchend', 'click', 'keydown'].forEach(function (ev) {
    window.addEventListener(ev, alive, { capture: true, passive: true });
  });
  document.addEventListener('visibilitychange', alive);
  window.addEventListener('focus', alive);
  setInterval(alive, 1000);

  window.__dcBypassState = function () { return { keys: KEYS.length, contexts: ctxs.map(function (c) { return c.state; }) }; };
})();

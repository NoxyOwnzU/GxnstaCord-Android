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

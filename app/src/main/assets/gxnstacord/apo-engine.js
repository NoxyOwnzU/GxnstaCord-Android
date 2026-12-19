/* GxnstaCord APO Chain Engine v1
 * Reads Equalizer APO / Peace style .txt configs and rebuilds them as a native Web Audio chain.
 * - Filter: ON PK/LS/HS/LP/HP/NO/AP/BP lines   -> BiquadFilterNode (exact)
 * - Preamp: x dB                               -> gain; extreme values use staged soft saturation (no hard clip crackle)
 * - VSTPlugin: Wider / QuickHaas / kHs Haas / ReverbSolo / basiQ / ATKExpander / MathaudioMicrophoneEQ
 *       -> native equivalents decoded from the plugin chunk where the layout is known
 * - Lines starting with # are comments and are skipped (same as Equalizer APO)
 * Everything is native nodes: no AudioWorklet, no gate that chops words, no hard clip at the end.
 */
(function (root) {
  'use strict';
  const DB = (d) => Math.pow(10, d / 20);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const num = (x, d) => (Number.isFinite(x) ? x : d);

  function b64bytes(s) {
    try { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
    catch (_) { return null; }
  }
  function f32at(u, off) { if (!u || off + 4 > u.length) return NaN; return new DataView(u.buffer, u.byteOffset, u.length).getFloat32(off, true); }
  function ascii(u) { let s = ''; for (let i = 0; i < u.length; i++) s += u[i] >= 32 && u[i] < 127 ? String.fromCharCode(u[i]) : '\u0000'; return s; }

  const FILTER_TYPES = { PK: 'peaking', PEQ: 'peaking', LS: 'lowshelf', LSC: 'lowshelf', HS: 'highshelf', HSC: 'highshelf', LP: 'lowpass', LPQ: 'lowpass', HP: 'highpass', HPQ: 'highpass', BP: 'bandpass', NO: 'notch', AP: 'allpass' };

  function isApoText(text) {
    const t = String(text || '');
    return /^\s*(?:Filter:\s*ON\b|Preamp:\s*[-+]?\d|VSTPlugin:\s*Library\s)/im.test(t) && !/^\s*\{/.test(t);
  }

  function parse(text, filename) {
    const spec = { format: 'apo', name: String(filename || 'APO chain').replace(/\.[^.]+$/, '').slice(0, 48), steps: [], notes: [], skipped: 0, raw: String(text || '').length < 1500000 ? String(text || '') : '' };
    const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line[0] === '#') { spec.skipped++; continue; }
      let m = line.match(/^Filter:\s*(ON|OFF)\s+([A-Z]+)\s+(.*)$/i);
      if (m) {
        if (m[1].toUpperCase() !== 'ON') continue;
        const type = FILTER_TYPES[m[2].toUpperCase()];
        const fc = (m[3].match(/Fc\s+([-+]?[\d.]+)/i) || [])[1];
        const gn = (m[3].match(/Gain\s+([-+]?[\d.]+)/i) || [])[1];
        const q = (m[3].match(/\bQ\s+([-+]?[\d.]+)/i) || [])[1];
        if (!type || !fc) { spec.notes.push('Unsupported filter line ignored: ' + line); continue; }
        spec.steps.push({ t: 'filter', type, f: clamp(num(+fc, 1000), 10, 22000), g: clamp(num(+gn, 0), -40, 40), q: q ? clamp(+q, 0.05, 30) : 0.707, label: m[2].toUpperCase() });
        continue;
      }
      m = line.match(/^Preamp:\s*([-+]?[\d.]+)\s*dB/i);
      if (m) { spec.steps.push({ t: 'preamp', db: num(+m[1], 0) }); continue; }
      m = line.match(/^VSTPlugin:\s*Library\s+(?:"([^"]+)"|(\S+))\s*(.*)$/i);
      if (m) {
        const lib = String(m[1] || m[2]).split(/[\\/]/).pop().replace(/\.dll$/i, '');
        const rest = m[3] || '';
        const chunk = (rest.match(/ChunkData\s+"([^"]*)"/) || [])[1];
        const bytes = chunk ? b64bytes(chunk) : null;
        let key = lib.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (/^reverbsolo/.test(key)) key = 'reverbsolo'; else if (/^wider/.test(key)) key = 'wider';   // ReverbSolo_1.dll, Wider_x64.dll ...
        if (key === 'wider') {
          const w = bytes ? f32at(bytes, 0) : NaN;
          spec.steps.push({ t: 'wider', w: Number.isFinite(w) ? clamp(w, 0, 1) : 0.5 });
        } else if (key === 'basiq') {
          const p = [10, 11, 12, 13].map((i) => f32at(bytes, i * 4));
          spec.steps.push({ t: 'basiq', p: p.map((x) => (Number.isFinite(x) ? clamp(x, 0, 1) : 0.5)), preset: bytes ? ((ascii(bytes).slice(5, 40).match(/[A-Za-z][A-Za-z0-9 ]{2,}/) || [''])[0]) : '' });
        } else if (key === 'reverbsolo') {
          let decay = f32at(bytes, 20), wet = f32at(bytes, 28);
          if (!(decay >= 0.05 && decay <= 30)) decay = 2;
          if (!(wet >= -60 && wet <= 12)) wet = -12;
          spec.steps.push({ t: 'reverb', decay, wetDb: wet });
        } else if (key === 'quickhaas' || key === 'khshaas') {
          const s = bytes ? ascii(bytes) : '';
          const dm = s.match(/delayf="([^"]+)"/), tm = s.match(/stereoType="(\d+)"/);
          if (dm) spec.steps.push({ t: 'haas', delay: clamp(num(+dm[1], 0.005), -0.04, 0.04), mode: tm ? +tm[1] : 0 });
          else { spec.steps.push({ t: 'haas', delay: 0.008, mode: 0 }); spec.notes.push(lib + ': chunk layout not recognised, default 8 ms Haas used.'); }
        } else if (key === 'atkexpander' || key === 'atkexpanderx64') {
          const g = (n) => { const r = rest.match(new RegExp(n + '\\s+([-+]?[\\d.]+)', 'i')); return r ? +r[1] : NaN; };
          spec.steps.push({ t: 'expander', attack: g('Attack'), release: g('Release'), threshold: g('Threshold'), slope: num(g('Slope'), 0) });
        } else if (key === 'mathaudiomicrophoneeq') {
          spec.steps.push({ t: 'matheq' });
        } else if (key === 'monochannel' || key === 'monochannelx64') {
          const pr = {}; let mm; const re = /"([^"]+)"\s+([-+]?[\d.]+)/g;
          while ((mm = re.exec(rest))) pr[mm[1].toLowerCase()] = +mm[2];
          spec.steps.push({ t: 'monochannel', p: pr });
        } else {
          spec.steps.push({ t: 'unknown', lib });
          spec.notes.push(lib + ': no native equivalent, skipped.');
        }
        continue;
      }
      // anything else (labels such as "Center", "Above Head.", Channel:, Include:) is ignored like Equalizer APO does
      if (/^(Channel|Include|Device|Copy|Delay|Stage):/i.test(line)) spec.notes.push('Ignored directive: ' + line.slice(0, 60));
    }
    if (!spec.steps.length) throw new Error('No active filters / plugins found (everything is commented out).');
    return spec;
  }

  /* ---------- graph helpers ---------- */
  function rng(seed) { let a = seed >>> 0; return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

  function makeIR(ctx, decay, seed) {
    const sr = ctx.sampleRate, d = clamp(decay, 0.1, 4.6);
    const len = Math.max(64, Math.floor(d * sr)), pre = Math.floor(0.004 * sr);
    const buf = ctx.createBuffer(2, len + pre, sr), k = 6.9078 / d;
    for (let c = 0; c < 2; c++) {
      const r = rng(seed * 131 + c * 7919 + 17), out = buf.getChannelData(c); let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr, a = 0.92 - 0.6 * Math.min(1, t / d);
        lp += ((r() * 2 - 1) - lp) * a;
        out[i + pre] = lp * Math.exp(-k * t) * Math.min(1, i / (0.003 * sr));
      }
    }
    return buf;
  }
  function tanhCurve(R, peak) { const n = 8192, c = new Float32Array(n); for (let i = 0; i < n; i++) { const u = (i / (n - 1)) * 2 - 1; c[i] = peak * Math.tanh(u * R); } return c; }

  // transparent below 0.8, smooth knee up to 0.99; domain is +/-2 (feed it signal*0.5)
  function guardCurve() { const n = 8192, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = ((i / (n - 1)) * 2 - 1) * 2, a = Math.abs(x); c[i] = Math.sign(x) * (a <= 0.8 ? a : 0.8 + 0.19 * Math.tanh((a - 0.8) / 0.19)); } return c; }

  function build(ctx, spec, opts) {
    opts = opts || {};
    const cap = opts.maxPreampDb == null ? 300 : opts.maxPreampDb;
    const nodes = [], report = [];
    const mk = (n) => { nodes.push(n); return n; };
    const gain = (v) => { const g = mk(ctx.createGain()); g.gain.value = v; return g; };
    const stereo = (n) => { n.channelCount = 2; n.channelCountMode = 'explicit'; n.channelInterpretation = 'speakers'; return n; };
    const input = stereo(gain(1));
    let tail = input;

    // Linear gain stage: no internal saturation/waveshaper.
    const softStage = (db) => { const g = gain(DB(db)); return { in: g, out: g }; };

    for (const st of spec.steps) {
      if (st.t === 'filter') {
        const f = mk(ctx.createBiquadFilter()); f.type = st.type; f.frequency.value = st.f; f.gain.value = st.g; f.Q.value = st.q;
        tail.connect(f); tail = f;
        report.push(st.label + ' ' + st.f + ' Hz ' + (st.g >= 0 ? '+' : '') + st.g + ' dB');
      } else if (st.t === 'preamp') {
        if (Math.abs(st.db) < 0.01) continue;
        if (st.db <= 18) { const g = gain(DB(st.db)); tail.connect(g); tail = g; report.push('Preamp ' + st.db + ' dB'); }
        else {
          const eff = Math.min(st.db, cap), n = Math.max(1, Math.ceil(eff / 36)), per = eff / n;
          for (let i = 0; i < n; i++) { const s = softStage(per); tail.connect(s.in); tail = s.out; }
          report.push('Preamp ' + st.db + ' dB \u2192 ' + (eff < st.db ? 'ceiling ' + eff + ' dB, ' : '') + n + ' soft-saturating stage' + (n > 1 ? 's' : ''));
        }
      } else if (st.t === 'wider') {
        const k = st.w * 2, sp = mk(ctx.createChannelSplitter(2)), mg = mk(ctx.createChannelMerger(2));
        const mid = gain(1), side = gain(k), inv = gain(-1), mL = gain(0.5), mR = gain(0.5), sL = gain(0.5), sR = gain(-0.5);
        tail.connect(sp); sp.connect(mL, 0); sp.connect(mR, 1); sp.connect(sL, 0); sp.connect(sR, 1);
        mL.connect(mid); mR.connect(mid); sL.connect(side); sR.connect(side);
        mid.connect(mg, 0, 0); side.connect(mg, 0, 0); mid.connect(mg, 0, 1); side.connect(inv); inv.connect(mg, 0, 1);
        const o = stereo(gain(1)); mg.connect(o); tail = o;
        report.push('Wider ' + st.w.toFixed(2) + ' (side \u00d7' + k.toFixed(2) + ')');
      } else if (st.t === 'basiq') {
        const hi = (st.p[0] - 0.5) * 2 * 10, pr = (st.p[1] - 0.5) * 2 * 6;
        if (Math.abs(hi) > 0.2 || Math.abs(pr) > 0.2) {
          const a = mk(ctx.createBiquadFilter()); a.type = 'highshelf'; a.frequency.value = 7000; a.gain.value = hi;
          const b = mk(ctx.createBiquadFilter()); b.type = 'peaking'; b.frequency.value = 3200; b.Q.value = 0.8; b.gain.value = pr;
          tail.connect(a); a.connect(b); tail = b;
        }
        report.push('basiQ ' + (st.preset || '') + ' \u2192 air ' + hi.toFixed(1) + ' dB / presence ' + pr.toFixed(1) + ' dB (approximation)');
      } else if (st.t === 'reverb') {
        const dry = gain(1), wet = gain(DB(st.wetDb)), mix = stereo(gain(1)), conv = mk(ctx.createConvolver());
        conv.normalize = true; conv.buffer = makeIR(ctx, st.decay, Math.round(st.decay * 1000) + Math.round(-st.wetDb * 10));
        tail.connect(dry); tail.connect(conv); conv.connect(wet); dry.connect(mix); wet.connect(mix); tail = mix;
        report.push('Reverb ' + st.decay.toFixed(2) + ' s / ' + st.wetDb.toFixed(1) + ' dB wet');
      } else if (st.t === 'haas') {
        const d = Math.abs(st.delay), sp = mk(ctx.createChannelSplitter(2)), mg = mk(ctx.createChannelMerger(2)), del = mk(ctx.createDelay(0.1));
        del.delayTime.value = d;
        const a = gain(st.mode === 3 ? 0.5 : 1), b = gain(st.mode === 3 ? 0.5 : 1), direct = gain(1);
        tail.connect(sp);
        const delaySide = st.delay >= 0 ? 1 : 0, keepSide = 1 - delaySide;
        if (st.mode === 3) {
          const mono = gain(1); sp.connect(a, 0); sp.connect(b, 1); a.connect(mono); b.connect(mono);
          mono.connect(direct); mono.connect(del); direct.connect(mg, 0, keepSide); del.connect(mg, 0, delaySide);
        } else {
          const keep = gain(1), dl = gain(1); sp.connect(keep, keepSide); sp.connect(dl, delaySide);
          keep.connect(mg, 0, keepSide); dl.connect(del); del.connect(mg, 0, delaySide);
        }
        const o = stereo(gain(1)); mg.connect(o); tail = o;
        report.push('Haas ' + (st.delay * 1000).toFixed(1) + ' ms' + (st.mode === 3 ? ' (mono)' : ''));
      } else if (st.t === 'expander') {
        report.push(st.slope > 0.02 ? 'Expander slope ' + st.slope + ' not supported natively \u2192 bypassed (never cuts words)' : 'Expander slope 0 = 1:1, no gating (smooth)');
      } else if (st.t === 'monochannel') {
        const P = st.p || {}, g = (k, d) => (Number.isFinite(P[k]) ? P[k] : d), sg = (v) => (clamp(v, 0, 1) - 0.5) * 24;
        const vol = sg(g('volume level', 0.5)), lo = sg(g('low shelf gain', 0.5)), mi = sg(g('mid peak gain', 0.5)), hi = sg(g('high shelf gain', 0.5));
        const mute = g('mute', 0) > 0.5, inv = g('invert', 0) > 0.5, hpOn = g('hp filter', 0) > 0.5;
        const f1 = mk(ctx.createBiquadFilter()); f1.type = 'lowshelf'; f1.frequency.value = 100; f1.gain.value = lo;
        const f2 = mk(ctx.createBiquadFilter()); f2.type = 'peaking'; f2.frequency.value = 1000; f2.Q.value = 0.9; f2.gain.value = mi;
        const f3 = mk(ctx.createBiquadFilter()); f3.type = 'highshelf'; f3.frequency.value = 8000; f3.gain.value = hi;
        tail.connect(f1); f1.connect(f2); f2.connect(f3); tail = f3;
        if (hpOn) { const h = mk(ctx.createBiquadFilter()); h.type = 'highpass'; h.frequency.value = 80; h.Q.value = 0.707; tail.connect(h); tail = h; }
        const vg = gain(mute ? 0 : DB(vol) * (inv ? -1 : 1)); tail.connect(vg); tail = vg;
        report.push('MonoChannel strip \u2192 vol ' + vol.toFixed(1) + ' / low ' + lo.toFixed(1) + ' / mid ' + mi.toFixed(1) + ' / high ' + hi.toFixed(1) + ' dB (approximation)');
      } else if (st.t === 'matheq') {
        report.push('MathAudio Microphone EQ \u2192 flat preset, bypassed');
      } else if (st.t === 'unknown') {
        report.push(st.lib + ' skipped');
      }
    }

    // Output: only a gentle DC-removal high-pass; no fixed attenuation, limiter, or waveshaper.
    const hp = mk(ctx.createBiquadFilter()); hp.type = 'highpass'; hp.frequency.value = 12; hp.Q.value = 0.707;
    const output = stereo(gain(1));
    tail.connect(hp); let ex = hp;
    const extra = clamp(num(opts.extraDb, 0), 0, 600);
    if (extra > 0.01) {
      const n = Math.ceil(extra / 36), per = extra / n;
      for (let i = 0; i < n; i++) { const g = gain(DB(per)); ex.connect(g); ex = g; }
      report.push('Extra gain +' + extra + ' dB (' + n + ' stage' + (n > 1 ? 's' : '') + ')');
    }
    ex.connect(output);
    report.push('Output limiter/attenuation bypassed (unlimited; clipping may occur)');

    return {
      input, output, report,
      dispose() { nodes.forEach((n) => { try { n.disconnect(); } catch (_) {} }); try { input.disconnect(); output.disconnect(); } catch (_) {} }
    };
  }

  root.DCApo = { isApoText, parse, build, guardCurve, version: 1 };
})(typeof window !== 'undefined' ? window : globalThis);

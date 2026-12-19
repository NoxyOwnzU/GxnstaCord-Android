/* GxnstaCord GOD section (v5.0.0)
 * Adds a "GOD" tab to the GxnstaCord widget:
 *   - GOD engine switch (loads the GxnstaCord V4 stereo/loud engine, reload to apply)
 *   - core controls, 10-band EQ, compressor/limiter, 80+ auto-generated module toggles + sliders
 *   - quick presets, client-mod status/switch, fake mute/deafen shortcuts, mic test, backup/restore
 * Runs in the page context, after content.js (and stereo-engine.js when the engine is on). */
(function () {
  'use strict';
  if (window.__DC_GOD__) return;
  window.__DC_GOD__ = true;

  const LS_ENGINE = 'dc-god-engine', LS_EQUI = 'dc-equicord';
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} };
  const $ = (sel, root) => (root || document).querySelector(sel);
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------- engine access ---------- */
  const engineLoaded = () => typeof window.__dw11_getConfig === 'function' && typeof window.__dw11_setConfig === 'function';
  function getCfg() { try { return JSON.parse(window.__dw11_getConfig()); } catch (_) { return {}; } }
  function setCfg(patch) { if (engineLoaded()) window.__dw11_setConfig(JSON.stringify(patch)); }
  /* moving a Loud/Space/Voice control while the engine is OFF used to do nothing (the "settings don't work" bug): now it switches the engine on */
  function applyCfg(patch) {
    if (!engineLoaded()) return;
    if (!('enabled' in patch) && !getCfg().enabled) {
      patch = Object.assign({ enabled: true }, patch);
      const sw0 = document.getElementById('dg-c-enabled'); if (sw0) sw0.checked = true;
      toast('Loud engine switched ON');
    }
    setCfg(patch);
  }
  function toast(msg) {
    const t = document.getElementById('kc-toast'); if (!t) return;
    t.textContent = msg; t.classList.add('show'); clearTimeout(t._to); t._to = setTimeout(() => t.classList.remove('show'), 2600);
  }

  /* ---------- field metadata ---------- */
  const CORE = new Set(['enabled', 'pan', 'wider', 'gain', 'loudness', 'drive', 'mode', 'pitch', 'bass', 'treble', 'effect',
    'echoCancellation', 'noiseSuppression', 'autoGainControl', 'mono',
    'eq32', 'eq64', 'eq125', 'eq250', 'eq500', 'eq1k', 'eq2k', 'eq4k', 'eq8k', 'eq16k',
    'compOn', 'compThr', 'compRatio', 'compAtk', 'compRel', 'compMake', 'limOn', 'limCeil', 'limRel',
    'musicVol', 'musicLoop', 'audioMode']);
  const AMT_ALIASES = { behind: 'behAmt', below: 'belAmt', dist: 'disAmt', flyby: 'flySpd', eightD: 'eightDDepth', autoPan: 'autoPanDepth',
    pack10x: 'pack10xGain', sweetDrums: 'sweetDrumsAmount', revVerb: 'revMix' };
  const NUM_RANGE = { eightDRate: [0.02, 2, 0.01], autoPanRate: [0.05, 3, 0.01], revWidth: [0, 200, 1], pack10xGain: [1, 100, 1], dirtDrive: [0, 100, 1], dirtTone: [0, 100, 1] };
  const pretty = (k) => k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).replace(/\b(\d+)x\b/i, '$1×');

  function rangeFor(k, v) {
    if (NUM_RANGE[k]) return NUM_RANGE[k];
    if (typeof v === 'number' && !Number.isInteger(v) && v <= 2) return [0, 2, 0.01];
    return [0, Math.max(100, Math.ceil((+v || 0) * 3)), 1];
  }

  /* ---------- UI building blocks ---------- */
  function sw(id, checked) { return `<label class="dc-switch"><input id="${id}" type="checkbox"${checked ? ' checked' : ''}><span></span></label>`; }
  function row(title, help, control) {
    return `<div class="dc-setting-row"><div><strong>${title}</strong>${help ? `<div class="dc-help">${help}</div>` : ''}</div>${control}</div>`;
  }
  function card(title, meta, body, extraCls) {
    return `<div class="kc-card ${extraCls || ''}"><div class="kc-card-hdr"><div class="kc-card-title">${title}</div>${meta ? `<span class="dc-meta">${meta}</span>` : ''}</div><div class="kc-card-body">${body}</div></div>`;
  }
  function fold(title, meta, body) {
    return `<details class="kc-card dg-det" open><summary class="kc-card-title">${title}${meta ? ` <span class="dc-meta">${meta}</span>` : ''}</summary><div class="kc-card-body">${body}</div></details>`;
  }
  function slider(key, label, min, max, step, val, unit) {
    return `<div class="dg-sl"><div class="dg-sl-top"><span>${esc(label)}</span><span class="dg-val" data-val="${key}">${val}${unit || ''}</span></div>
      <div class="dg-sl-in"><input type="range" class="dg-range" data-key="${key}" data-unit="${unit || ''}" min="${min}" max="${max}" step="${step}" value="${val}"><input type="number" class="dg-num" data-numkey="${key}" step="any" value="${val}" aria-label="${esc(label)} exact value"></div></div>`;
  }

  const STYLE = `
  #pane-god{--dg-line:rgba(128,128,140,.28);--dg-fill:rgba(128,128,140,.12)}
  .dg-banner{border-radius:16px;padding:16px 18px;background:linear-gradient(120deg,#7a0f16,#d62828 55%,#ff6a3d);color:#fff;box-shadow:0 10px 30px #d6282855}
  .dg-banner b{display:block;font-size:18px;letter-spacing:6px}.dg-banner span{font-size:11px;opacity:.9;letter-spacing:1px}
  #pane-god strong,#pane-god .dg-sl-top,#pane-god .dg-mod-top,#pane-god .kc-card-title{color:#edf1f7!important}
  #pane-god .dc-help,#pane-god .dc-meta{color:#9aa3b2!important}
  .dg-sl{padding:6px 0}.dg-sl-top{display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px}
  .dg-range,.dg-bothr{width:100%;accent-color:#ff4757;height:28px}
  .dg-sl-in{display:flex;gap:10px;align-items:center}.dg-sl-in input[type=range]{flex:1 1 auto;min-width:0}
  .dg-num{flex:0 0 76px;width:76px;min-height:34px;border-radius:10px;border:1px solid var(--dg-line);background:var(--dg-fill);color:inherit;font:600 12px/1 inherit;text-align:center;padding:0 6px}
  .dg-num:focus{outline:2px solid #ff4757;outline-offset:1px}
  .dg-hotcard{border-color:#ff475766!important;box-shadow:0 0 0 1px #ff475733,0 10px 28px #ff475722}
  #pane-god .kc-card{border-radius:18px;background:linear-gradient(180deg,rgba(255,255,255,.035),rgba(255,255,255,.01))}
  #pane-god .kc-card-title{letter-spacing:.14em;font-weight:800}
  #pane-god button{transition:transform .08s,filter .15s}#pane-god button:active{transform:scale(.96);filter:brightness(1.2)}
  .dg-grid{display:grid;grid-template-columns:1fr;gap:2px}
  .dg-mod{border-bottom:1px solid var(--dg-line);padding:6px 0}.dg-mod:last-child{border-bottom:0}
  .dg-mod-top{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px;font-weight:600}
  .dg-btns{display:flex;flex-wrap:wrap;gap:6px}
  .dg-btns button{border:1px solid var(--dg-line);background:var(--dg-fill);color:inherit;border-radius:8px;padding:8px 10px;font-size:11px;font-weight:600;cursor:pointer}
  .dg-btns button.dg-hot{background:#d62828;border-color:#d62828;color:#fff}
  .dg-input{width:100%;border:1px solid var(--dg-line);border-radius:8px;padding:8px;font-size:12px;background:var(--dg-fill);color:inherit;box-sizing:border-box}
  .dg-meter{height:8px;border-radius:99px;background:var(--dg-fill);overflow:hidden}.dg-meter>i{display:block;height:100%;width:0;background:#22c55e;transition:width .12s}
  .dg-note{font-size:11px;line-height:1.5;opacity:.7}.dg-warn{color:#ef4444;opacity:1}
  .dg-out{font-size:11px;line-height:1.6;white-space:pre-wrap}
  .dg-det>summary{cursor:pointer;list-style:none;padding:12px 14px;font-size:10px;font-weight:700;letter-spacing:2px;text-transform:uppercase}
  .dg-det>summary::-webkit-details-marker{display:none}
  .dg-det[open]>summary{border-bottom:1px solid var(--dg-line)}
  #pane-god select{border:1px solid var(--dg-line);border-radius:8px;padding:8px;background:var(--dg-fill);color:inherit}
  #pane-god .dc-switch{position:relative;flex:none}
  #pane-god .dc-switch input{position:absolute;opacity:0}
  #pane-god .dc-switch span{display:block;width:42px;height:24px;border-radius:99px;background:#8a8f99;position:relative;cursor:pointer}
  #pane-god .dc-switch span:after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px #0003;transition:transform .18s}
  .dg-tabs{position:sticky;top:0;z-index:3;display:flex;gap:6px;overflow-x:auto;padding:8px 2px 10px;margin:0 0 6px;background:linear-gradient(180deg,#070a11 70%,#070a1100);scrollbar-width:none}
  .dg-tabs::-webkit-scrollbar{display:none}
  .dg-tabs button{flex:0 0 auto;min-height:38px;padding:0 16px;border-radius:999px;border:1px solid #2b3345;background:#111827;color:#aab3c3;font:700 11px/1 inherit;letter-spacing:.12em;text-transform:uppercase;cursor:pointer}
  .dg-tabs button.on{background:linear-gradient(120deg,#ff3b4e,#ff7a45);border-color:transparent;color:#fff}
  .dg-sec[hidden]{display:none}
  .dg-sel2{border:1px solid var(--dg-line);border-radius:8px;padding:8px;background:var(--dg-fill);color:inherit}
  .dg-st{font-size:10px;color:#9aa3b2}.dg-sets button{flex:1 1 44%;min-height:42px}
  .dg-desk.on{border-color:#3b82f6;background:linear-gradient(180deg,#0f1c33,#10151e)}.dg-desk.on .dcb-state{background:#3b82f6;color:#04122b}
  .dg-bypass{width:100%;display:flex;flex-direction:column;align-items:center;gap:6px;padding:16px 14px;border-radius:16px;border:1.5px solid #303746;background:#10151e;color:#edf1f7;cursor:pointer;font-family:inherit}
  .dg-bypass b{font-size:15px;letter-spacing:.2em}.dg-bypass .dcb-state{font-size:11px;font-weight:800;letter-spacing:.16em;padding:4px 12px;border-radius:99px;background:#22c55e22;color:#4ade80}
  .dg-bypass em{font-style:normal;font-size:11px;line-height:1.45;color:#9aa3b2;text-align:center}
  .dg-bypass.on{border-color:#22c55e;background:linear-gradient(180deg,#0f2a1a,#10151e)}.dg-bypass.on .dcb-state{background:#22c55e;color:#04210f}
  #pane-god .dc-switch input:checked+span{background:#d62828}#pane-god .dc-switch input:checked+span:after{transform:translateX(18px)}
  `;


  /* ---------- pane content ---------- */
  const SECS = [['bypass', 'Bypass'], ['loud', 'Loud'], ['space', 'Space'], ['voice', 'Voice'], ['sets', 'Sets'], ['plugins', 'Plugins'], ['pcd', 'Goated'], ['more', 'More'], ['mods', 'Mods']];
  const SPACE_RE = /space|rev|room|echo|delay|haas|wid|inhead|abovehead|behind|below|dist|flyby|eightd|autopan|circ|height|hypnosis|stutter|proximity|ghostecho|bassquake/i;
  const LOUD_RE = /loud|clip|hell|blood|rms|pack10x|pierce|nightmare|wargate|scream|crush|fold|dirt|growl|wave|splhold|zerolim|battle|multiband|gainrider|priority|exciter|earfatigue|earcanal|chest|subdrop|subbass|dynbass|midpush|airexciter|transient|sunnasoft|sunnatruepeak|sunnalufs|lookahead|parallel/i;
  const VOICE_RE = /sunna|^jc|telephone|whisper|doublevoice|voicedna|scrambler|antidiscord|discordghost|sweetdrums|spectilt|mssat|autodj|insertable|senderprio/i;
  const groupOf = (k) => (SPACE_RE.test(k) ? 'space' : LOUD_RE.test(k) ? 'loud' : VOICE_RE.test(k) ? 'voice' : 'more');
  const LS_SETS = 'dc-god-sets', LS_TAB = 'dc-god-tab';
  const loadSets = () => { try { return JSON.parse(lsGet(LS_SETS) || '[]'); } catch (_) { return []; } };

  function build(pane) {
    const eng = engineLoaded();
    const cfg = eng ? getCfg() : {};
    const equiOn = lsGet(LS_EQUI) !== 'off';
    const engOn = lsGet(LS_ENGINE) !== 'off';
    const sec = { bypass: '', loud: '', space: '', voice: '', sets: '', plugins: '', pcd: '', more: '', mods: '' };
    const add = (k, html) => { sec[k] += html; };
    const locked = (what) => card('Locked', '', `<div class="dg-note">Switch on <b>GOD engine</b> (Bypass tab) and reload Discord to unlock ${what}.</div>`);

    /* ---- BYPASS ---- */
    const byp = window.DCLoud ? window.DCLoud.get() : { on: false };
    add('bypass', `<div class="dg-banner"><b>GXNSTACORD</b><span>Loud · Space · Voice · Sets · Plugins</span></div>`);
    add('bypass', card('Loud bypass', byp.on ? (byp.auto ? 'AUTO BYPASS' : 'BYPASS ON') : 'LOUD ON',
      `<button class="dg-bypass${byp.on ? ' on' : ''}" id="dg-byp" data-dc-bypass type="button" aria-pressed="${byp.on}"><b>LOUD BYPASS</b><span class="dcb-state">${byp.on ? (byp.auto ? 'AUTO BYPASS' : 'BYPASS ON') : 'LOUD ON'}</span><em>Tap to send your clean mic straight to Discord. The loud engine and the main chain are skipped completely (zero processing, so nothing can cut).</em></button>` +
      row('Auto-protect', 'If the loud engine overloads your device or the browser starts dropping audio, bypass switches on by itself so the voice never cuts.', sw('dg-auto', cfg.autoBypass !== false)) +
      `<div class="dc-status-row"><strong>Engine load</strong><span class="dc-status" id="dg-load">–</span></div>
       <div class="dc-status-row"><strong>Dropouts detected</strong><span class="dc-status" id="dg-drops">0</span></div>
       <div class="dc-status-row"><strong>Voice connections seen</strong><span class="dc-status" id="dg-rtc">–</span></div>
       <div class="dg-btns"><button id="dg-heal" type="button">Re-attach mic to call</button></div>`));
    const br = cfg.bitrate || 96;
    add('bypass', card('Anti-cut: voice quality', br + ' kbps',
      row('Voice bitrate', '96 kbps is clear and safe on phones. Very high rates (256–510) overload mobile networks and are the usual reason the voice cuts.',
        `<select id="dg-bitrate" class="dg-sel2">${[32, 48, 64, 96, 128, 192, 256, 510].map((v) => `<option value="${v}"${v === br ? ' selected' : ''}>${v} kbps${v === 96 ? ' (recommended)' : ''}</option>`).join('')}</select>`) +
      `<div class="dg-note">Applies to the next call connection and to live senders within a few seconds. If you still hear cutting, pick 64 or turn Loud off with the bypass button.</div>`));
    const dk = window.DCPlatform && window.DCPlatform.on;
    add('bypass', card('Desktop site / PC sign', dk ? 'ON' : 'OFF',
      `<button class="dg-bypass dg-desk${dk ? ' on' : ''}" id="dg-desk" type="button"><b>🖥 DESKTOP SITE</b><span class="dcb-state">${dk ? 'PC SIGN ON' : 'TAP TO TURN ON'}</span><em>Makes Discord see a Windows desktop browser instead of a phone, so other players can see you as a PC player. The page reloads when you tap.</em></button>`));
    add('bypass', card('GOD engine', eng ? 'LOADED' : (engOn ? 'RELOAD NEEDED' : 'OFF'),
      row('GOD engine', 'Loads the stereo / loud engine and its settings. Switch it off if voice ever misbehaves. Reload Discord after changing.', sw('dg-engine-sw', engOn)) +
      `<div class="dc-status-row"><strong>Engine hook</strong><span class="dc-status" id="dg-hook">${eng ? esc(window.__dw11_hook || 'ready') : 'not loaded'}</span></div>
       <div class="dc-status-row"><strong>Stereo pipeline</strong><span class="dc-status" id="dg-active">${window.__dw11_stereoActive ? 'active' : 'idle'}</span></div>
       <div class="dg-sl"><div class="dg-sl-top"><span>Mic level</span><span id="dg-peak">–</span></div><div class="dg-meter"><i id="dg-meter-bar"></i></div></div>
       <div class="dg-btns"><button class="dg-hot" id="dg-reload" type="button">Reload Discord</button></div>`));
    add('bypass', card('Fake mute / deafen', '',
      `<div class="dc-status-row"><strong>Fake mute</strong><span class="dc-status" id="dg-fm">${window.KCFakeMute ? 'ON' : 'off'}</span></div>
       <div class="dc-status-row"><strong>Fake deafen</strong><span class="dc-status" id="dg-fd">${window.KCFakeDeafen ? 'ON' : 'off'}</span></div>
       <div class="dg-btns"><button id="dg-fm-btn" type="button">Toggle fake mute (Ctrl+M)</button><button id="dg-fd-btn" type="button">Toggle fake deafen (Ctrl+D)</button></div>`));
    add('bypass', card('Microphone test', '', `<div class="dg-btns"><button id="dg-diag" type="button">Run mic test</button></div><div class="dg-out" id="dg-diag-out">Not run yet.</div>`));

    /* ---- modules, split by purpose ---- */
    const bools = Object.keys(cfg).filter((k) => typeof cfg[k] === 'boolean' && !CORE.has(k) && k !== 'autoBypass');
    const nums = Object.keys(cfg).filter((k) => typeof cfg[k] === 'number' && !CORE.has(k) && k !== 'bitrate');
    const claimed = new Set(), amtOf = {};
    for (const k of bools) {
      const c = [AMT_ALIASES[k], k + 'Amt', k + 'Amount', k + 'Gain', k + 'Depth'].find((x) => x && nums.includes(x));
      if (c) { amtOf[k] = [c]; claimed.add(c); }
    }
    for (const n of nums) {
      if (claimed.has(n)) continue;
      const owner = bools.filter((b) => n.startsWith(b)).sort((a, b) => b.length - a.length)[0];
      if (owner) { (amtOf[owner] = amtOf[owner] || []).push(n); claimed.add(n); }
    }
    const modHtml = (k) => `<div class="dg-mod" data-mod="${k}" data-name="${esc(pretty(k).toLowerCase())}">
          <div class="dg-mod-top"><span>${esc(pretty(k))}</span>${sw('dg-m-' + k, cfg[k])}</div>
          ${(amtOf[k] || []).map((n) => { const [mn, mx, st] = rangeFor(n, cfg[n]); return slider(n, pretty(n), mn, mx, st, cfg[n]); }).join('')}
        </div>`;
    const grp = { loud: [], space: [], voice: [], more: [] };
    bools.forEach((k) => grp[groupOf(k)].push(k));
    const miscNums = nums.filter((n) => !claimed.has(n));
    const miscFor = (g) => miscNums.filter((n) => { const owner = bools.find((b) => n.startsWith(b)); return groupOf(owner || n) === g; }).map((n) => { const [mn, mx, st] = rangeFor(n, cfg[n]); return slider(n, pretty(n), mn, mx, st, cfg[n]); }).join('');
    const modCard = (g, title) => grp[g].length ? fold(title, `${grp[g].length} modules`, `<div class="dg-grid">${grp[g].map(modHtml).join('')}</div>${miscFor(g) ? `<div class="dg-note" style="margin-top:8px">Other parameters</div>${miscFor(g)}` : ''}`) : '';
    const modeSel = `<select data-key="mode" class="dg-sel">${['tube', 'clip', 'crush', 'fold', 'scream'].map((m) => `<option value="${m}"${cfg.mode === m ? ' selected' : ''}>${m}</option>`).join('')}</select>`;

    /* ---- LOUD ---- */
    if (!eng) add('loud', locked('the loud controls'));
    else {
      add('loud', card('Loud engine', cfg.enabled ? 'ON' : 'OFF',
        row('Loud engine ON', 'Everything on this tab only works while this is ON. It also switches on by itself when you move a loud control.', sw('dg-c-enabled', cfg.enabled)) +
        `<div class="dg-note">Start with <b>Clear loud</b> in the Sets tab. Aggressive modes make you louder but less clear.</div>`));
      add('loud', card('Gain & drive', '',
        row('Mode', 'Saturation character. tube = warm and clear, scream = harsh.', modeSel) +
        slider('gain', 'Gain (100 = ×1, no upper limit — type any number)', 0, 5000, 10, cfg.gain || 150) +
        slider('drive', 'Drive (type any number)', 0, 20, 0.1, cfg.drive ?? 1.4) +
        row('Loudness shaping', '', sw('dg-c-loudness', cfg.loudness)) +
        row('Limiter', 'Keeps peaks from clipping. Leave ON.', sw('dg-c-limOn', cfg.limOn)) +
        row('No ceiling (FULL SEND)', 'Removes the limiter and soft ceiling and turns auto-protect off. Loudest possible, only the digital maximum stops it. Can distort and cut on weak phones.', sw('dg-c-noCeil', cfg.noCeil)) +
        slider('limCeil', 'Limiter ceiling (dB)', -60, 12, 0.5, cfg.limCeil ?? -1)));
      add('loud', modCard('loud', 'Loud modules (Hell Fire, Blood Moon, RMS Max, clippers…)'));
    }

    /* ---- SPACE ---- */
    if (!eng) add('space', locked('Space (reverb, echo, 8D…)'));
    else {
      const bw = cfg.wider ?? 1, brv = cfg.revVerb ? (cfg.revMix ?? 35) : 0, bd = Math.max(0.2, (cfg.revDecay ?? 55) / 20);
      const bsl = (id, lab, mn, mx, st, v) => `<div class="dg-sl"><div class="dg-sl-top"><span>${lab}</span></div><div class="dg-sl-in"><input type="range" class="dg-bothr" id="${id}" min="${mn}" max="${mx}" step="${st}" value="${v}"><input type="number" class="dg-num" id="${id}-n" step="any" value="${v}"></div></div>`;
      add('space', card('Wider + Reverb · BOTH engines', 'one control, both engines',
        bsl('dg-bw', 'Wider (1 = normal, no upper limit)', 0, 10, 0.05, bw) +
        bsl('dg-brv', 'Reverb amount % (0 = off, no upper limit)', 0, 100, 1, brv) +
        bsl('dg-bdec', 'Reverb length (seconds)', 0.2, 12, 0.1, bd) +
        row('Reverb type', 'Main engine room model.', `<select id="dg-bty" class="dg-sel2">${['room', 'hall', 'cathedral'].map((m) => `<option value="${m}">${m}</option>`).join('')}</select>`) +
        `<div class="dg-note" id="dg-bwv">Moves Wider and Reverb on the GOD engine and the main engine together. Type any number in the box to go past the slider.</div>`, 'dg-hotcard'));
      add('space', card('Space', '',
        row('Effect', 'Basic voice effect.', `<select data-key="effect" class="dg-sel">${['none', 'echo', 'robot'].map((m) => `<option value="${m}"${cfg.effect === m ? ' selected' : ''}>${m}</option>`).join('')}</select>`) +
        slider('wider', 'Stereo width (type any number)', 0, 10, 0.05, cfg.wider ?? 1) +
        slider('pan', 'Pan', -1, 1, 0.05, cfg.pan || 0) +
        `<div class="dg-note">Reverb, echo, delay, room, 8D and positioning modules are below.</div>`));
      add('space', modCard('space', 'Reverb · Echo · Room · 8D · Position'));
    }

    /* ---- PC DROWNED (every RaZeRIP setting, mapped onto this engine) ---- */
    if (!eng) add('pcd', locked('the Goated settings'));
    else {
      const mx = (k, l, mn, mxv, st, unit) => slider(k, l, mn, mxv, st, cfg[k] ?? 0, unit);
      const tg = (k, l, help) => row(l, help || '', sw('dg-c-' + k, cfg[k]));
      const tgAmt = (k, a, l, help) => tg(k, l, help) + mx(a, l + ' amount', 0, 100, 1);
      const sel = (k, opts) => `<select data-key="${k}" class="dg-sel">${opts.map((m) => `<option value="${m}"${String(cfg[k]) === String(m) ? ' selected' : ''}>${m}</option>`).join('')}</select>`;
      add('pcd', `<div class="dg-note"><b>Goated</b> — all the RaZeRIP voice settings in one place. Moving anything switches the loud engine ON. Type any number in a box to go past the slider. Save the whole thing from <b>Sets → My sets</b>.</div>`);
      add('pcd', card('Master · Rage · Output', '',
        mx('gain', 'Master gain (100 = ×1)', 0, 5000, 10) +
        mx('rage', 'Rage boost (×, 1 = off)', 1, 50, 0.1, '×') +
        mx('drive', 'Distortion / drive', 0, 20, 0.1) +
        mx('outTrim', 'Output trim (dB)', -40, 40, 0.5, ' dB') +
        row('Clip mode', 'off · soft · hard · square · wavefold · round · clamp', sel('clipMode', ['off', 'soft', 'hard', 'square', 'wavefold', 'round', 'clamp'])) +
        tg('noCeil', 'Voice lock / uncapped', 'Bypasses the limiter and soft ceiling (digital maximum only).') +
        tg('limOn', 'Limiter') +
        tg('autoBypass', 'Auto-protect') +
        tg('loudness', 'Loudness shaping')));
      add('pcd', card('Bass · Treble · Tone', '',
        mx('bass', 'Bass boost (dB)', -12, 24, 1, ' dB') +
        mx('treble', 'Treble boost (dB)', -12, 24, 1, ' dB') +
        tgAmt('subBass', 'subBassAmt', 'Sub bass') +
        tgAmt('dynBass', 'dynBassAmt', 'Dynamic bass') +
        tgAmt('exciter', 'exciterAmt', 'Exciter') +
        tgAmt('airExciter', 'airAmt', 'Air exciter') +
        tgAmt('pierce', 'pierceAmt', 'Pierce') +
        tgAmt('chestRes', 'chestAmt', 'Chest') +
        mx('pitch', 'Pitch (semitones)', -24, 24, 1)));
      add('pcd', card('Distortion · Wavefold · Rage', '',
        tgAmt('dirtLab', 'dirtDrive', 'Distortion lab') +
        mx('dirtTone', 'Distortion tone', 0, 100, 1) +
        tgAmt('wavefolder', 'waveAmt', 'Wavefold') +
        tgAmt('hellfire', 'hellfireAmt', 'Hell Fire') +
        tgAmt('bloodmoon', 'bloodmoonAmt', 'Blood Moon') +
        tgAmt('rmsMax', 'rmsMaxAmt', 'RMS Max') +
        tgAmt('clipUltra', 'clipUltraAmt', 'Clip ultra') +
        tgAmt('loudMax', 'loudMaxAmt', 'Loud max')));
      add('pcd', card('PC Reverb · Hall', '',
        tg('revVerb', 'PC reverb / VST hall') +
        mx('revMix', 'Verb amount %', 0, 100, 1, '%') +
        mx('revRoom', 'Room size', 0, 100, 1) + mx('revDecay', 'Decay', 0, 100, 1) +
        mx('revPre', 'Pre-delay', 0, 100, 1) + mx('revDamp', 'Reverb tone (damping)', 0, 100, 1) + mx('revWidth', 'Reverb width', 0, 200, 1) +
        tgAmt('room', 'roomAmt', 'Room') + tgAmt('hdelay', 'hdelayAmt', 'Delay')));
      add('pcd', card('Stereo · Wider · Spatial · Pan', '',
        mx('wider', 'Wider (×, 1 = normal)', 0, 10, 0.05) +
        tgAmt('widenerPro', 'widenerAmt', 'Stereo widener pro') +
        tgAmt('haasWide', 'haasAmt', 'Haas wide') +
        mx('pan', 'Pan / balance L-R', -1, 1, 0.05) +
        tg('mono', 'Mono') +
        tg('sunnaMonoCompat', 'Mono-safe (121 mode)', 'Keeps the voice solid when summed to mono.') +
        tg('autoPan', 'Auto-pan') + mx('autoPanRate', 'Auto-pan speed', 0.05, 4, 0.05) + mx('autoPanDepth', 'Auto-pan depth', 0, 100, 1) +
        tg('eightD', '8D sine') + mx('eightDRate', '8D speed', 0.05, 1.2, 0.01) + mx('eightDDepth', '8D depth', 0, 100, 1) +
        tgAmt('aboveHead', 'aboveHeadAmt', 'Above') + tgAmt('behind', 'behAmt', 'Behind') + tgAmt('below', 'belAmt', 'Below') +
        tgAmt('circ', 'circAmt', 'Circle') + tgAmt('height', 'heightAmt', 'Height')));
      add('pcd', card('Voice changer · Effects', '',
        row('Effect', 'none · echo · robot', sel('effect', ['none', 'echo', 'robot'])) +
        tgAmt('telephone', 'telephoneAmt', 'Phone / telephone') +
        tgAmt('growl', 'growlAmt', 'Growl') + tgAmt('stutter', 'stutterAmt', 'Stutter') +
        tgAmt('doubleVoice', 'doubleAmt', 'Double voice') + tgAmt('ghostEcho', 'ghostEchoAmt', 'Ghost echo') +
        tgAmt('whisper', 'whisperAmt', 'Whisper') + tgAmt('nightmare', 'nightmareAmt', 'Nightmare')));
      add('pcd', card('Gate · Compressor · Priority', '',
        tgAmt('sunnaGate', 'sunnaGateAmt', 'Gate') +
        tg('compOn', 'Compressor') + mx('compThr', 'Threshold (dB)', -60, 0, 1) + mx('compRatio', 'Ratio ×10', 5, 200, 5) + mx('compMake', 'Make-up (dB)', -12, 24, 1) +
        tgAmt('priorityClip', 'priorityAmt', 'Priority voice') +
        tgAmt('senderPrio', 'senderPrioAmt', 'Priority send')));
      const dk = window.DCDuck ? window.DCDuck.get() : { on: false, level: 10 };
      add('pcd', card('XenoCord · Voice FX · Always loud', '',
        tgAmt('autoLouder', 'autoLouderAmt', 'Auto-louder') +
        tgAmt('gainRider', 'gainRiderAmt', 'Gain rider') +
        tgAmt('priorityClip', 'priorityAmt', 'Priority voice') +
        tg('voiceDna', 'Voice DNA lock') +
        tgAmt('discordGhost', 'ghostAmt', 'Ghost') +
        tgAmt('insertable', 'insertableAmt', 'Insertable streams bypass') +
        tgAmt('earFatigue', 'earFatigueAmt', 'Stereo ear fatigue') +
        row('Audio source', '0 = mic, 1 = MP3 only (super loud outgoing)', sel('audioMode', ['0', '1'])) +
        mx('musicVol', 'MP3 volume', 0, 200, 1) +
        mx('pitch', 'VE pitch (semitones)', -24, 24, 1) + mx('bass', 'VE bass (dB)', -12, 24, 1) +
        row('VE robot / echo', 'none · echo · robot', sel('effect', ['none', 'echo', 'robot'])) +
        tg('revVerb', 'VE reverb')));
      add('pcd', card('Duck other voices (this device only)', dk.on ? 'ON' : 'OFF',
        row('Duck other voices', 'Lowers everyone else locally so your voice stays on top. Only changes what YOU hear — nothing is sent to Discord.', sw('dg-duck', dk.on)) +
        `<div class="dg-sl"><div class="dg-sl-top"><span>Other voices volume % (0–100; the browser cannot go above normal)</span></div><div class="dg-sl-in"><input type="range" class="dg-bothr" id="dg-duck-l" min="0" max="100" step="1" value="${dk.level}"><input type="number" class="dg-num" id="dg-duck-l-n" step="any" value="${dk.level}"></div></div>
         <div class="dg-note">Works on the voice playback elements of the Discord page. If a call is played another way it may not change; tell me and I will adapt it.</div>`));
      add('pcd', card('Network · Opus', '',
        row('Opus bitrate (kbps)', 'Sent to Discord. Higher = clearer, uses more data.', `<select id="dg-bitrate2" class="dg-sel2">${[32, 48, 64, 96, 128, 192, 256, 510].map((b) => `<option value="${b}"${(cfg.bitrate || 96) === b ? ' selected' : ''}>${b}</option>`).join('')}</select>`) +
        `<div class="dg-note">Not in this app: token login, script-killer, other-voice ducking and screen-share ghosting — they belong to RaZeRIP's own Discord client, not to a voice-effects engine.</div>`));
      add('pcd', card('One-tap sets', '',
        `<div class="dg-btns dg-sets"><button data-preset="raze4x" type="button" class="dg-hot">4× GAIN + 100% VERB</button><button data-preset="razemax" type="button">RAZE MAX</button><button data-preset="razeraw" type="button">RAZE RAW</button></div>`));
    }

    /* ---- VOICE ---- */
    if (!eng) add('voice', locked('Voice (EQ, compressor, pitch…)'));
    else {
      add('voice', card('Tone', '',
        slider('pitch', 'Pitch (semitones)', -12, 12, 1, cfg.pitch || 0) +
        slider('bass', 'Bass (dB)', -12, 12, 1, cfg.bass || 0) +
        slider('treble', 'Treble (dB)', -12, 12, 1, cfg.treble || 0) +
        row('Mono down-mix', '', sw('dg-c-mono', cfg.mono)) +
        row('Echo cancellation', 'Forced OFF by GxnstaCord bypass.', sw('dg-c-echoCancellation', cfg.echoCancellation)) +
        row('Noise suppression', 'Forced OFF by GxnstaCord bypass.', sw('dg-c-noiseSuppression', cfg.noiseSuppression)) +
        row('Auto gain control', 'Forced OFF by GxnstaCord bypass.', sw('dg-c-autoGainControl', cfg.autoGainControl))));
      const bands = [['eq32', '32 Hz'], ['eq64', '64 Hz'], ['eq125', '125 Hz'], ['eq250', '250 Hz'], ['eq500', '500 Hz'], ['eq1k', '1 kHz'], ['eq2k', '2 kHz'], ['eq4k', '4 kHz'], ['eq8k', '8 kHz'], ['eq16k', '16 kHz']];
      add('voice', fold('10-band EQ', '±12 dB', bands.map(([k, l]) => slider(k, l, -12, 12, 1, cfg[k] || 0, ' dB')).join('') + `<div class="dg-btns"><button id="dg-eq-flat" type="button">Flat</button></div>`));
      add('voice', fold('Compressor', '',
        row('Compressor', '', sw('dg-c-compOn', cfg.compOn)) +
        slider('compThr', 'Threshold (dB)', -60, 0, 1, cfg.compThr ?? -20) +
        slider('compRatio', 'Ratio ×10 (40 = 4:1)', 5, 200, 5, cfg.compRatio ?? 40) +
        slider('compAtk', 'Attack (ms)', 1, 200, 1, cfg.compAtk ?? 5) +
        slider('compRel', 'Release (ms)', 10, 1000, 10, cfg.compRel ?? 100) +
        slider('compMake', 'Make-up (dB)', -12, 24, 1, cfg.compMake || 0) +
        slider('limRel', 'Limiter release (ms)', 5, 500, 5, cfg.limRel ?? 50)));
      add('voice', modCard('voice', 'Voice modules (clarity, gate, whisper…)'));
    }

    /* ---- SETS (presets only) ---- */
    const mine = loadSets();
    add('sets', card('Ready-made sets', '', `<div class="dg-btns dg-sets">
        <button data-preset="clearloud" type="button" class="dg-hot">Clear loud ★</button>
        <button data-preset="best" type="button">Best of all</button>
        <button data-preset="clean" type="button">Clean stereo</button>
        <button data-preset="loud" type="button">Loud</button>
        <button data-preset="fullsend" type="button" class="dg-hot">🔥 FULL SEND</button>
        <button data-preset="hellfire" type="button">Hell Fire</button>
        <button data-preset="bloodmoon" type="button">Blood Moon</button>
        <button data-preset="rms" type="button">RMS Max</button>
        <button data-preset="cinema" type="button">Cinematic 8D</button>
        <button data-preset="space" type="button">Big space</button>
        <button data-preset="bass" type="button">Bass quake</button>
        <button data-preset="reset" type="button">Reset modules</button>
        <button data-preset="off" type="button" class="dg-hot">Engine off</button></div>
        <div class="dg-note">Each set switches the loud engine on and turns every other module off first, so sets never pile up. Applies live, no rejoin needed.</div>`));
    add('sets', card('My sets', `${mine.length}`,
      `<div class="dg-btns"><input class="dg-input" id="dg-set-name" placeholder="Name for current settings" maxlength="30"><button id="dg-set-save" type="button" class="dg-hot">Save current</button></div>` +
      (mine.length ? mine.map((m, i) => `<div class="dg-mod"><div class="dg-mod-top"><span>${esc(m.name)}</span><span class="dg-btns"><button data-myset="${i}" type="button">Apply</button><button data-mydel="${i}" type="button">✕</button></span></div></div>`).join('') : '<div class="dg-note">Nothing saved yet.</div>')));
    add('sets', card('Backup', '', `<div class="dg-btns"><button id="dg-export" type="button">Export config</button><button id="dg-import" type="button">Import</button></div>
       <input id="dg-import-file" type="file" accept=".json,application/json" hidden><div class="dg-note" id="dg-backup-msg"></div>`));

    /* ---- PLUGINS ---- */
    const pl = window.DCPlugins ? window.DCPlugins.list : [];
    add('plugins', card('Web Audio plugins (WAM)', `${pl.length}`,
      `<div class="dg-note">Add a plugin by its module URL (a WAM2 plugin or a Web Audio plugin module). It runs inside your voice chain, after the main effects.</div>
       <input class="dg-input" id="dg-pl-url" placeholder="https://…/plugin/index.js" autocomplete="off" autocapitalize="off">
       <div class="dg-btns" style="margin-top:8px"><button id="dg-pl-add" type="button" class="dg-hot">Add plugin</button><button id="dg-pl-file" type="button">Load .js file</button></div>
       <input id="dg-pl-file-in" type="file" accept=".js,.mjs,text/javascript" hidden>
       <div id="dg-pl-list">${pl.map((p, i) => `<div class="dg-mod"><div class="dg-mod-top"><span>${esc(p.name)}<br><small class="dg-st" data-plst="${esc(p.url)}">${esc((window.DCPlugins.status[p.url]) || '')}</small></span><span class="dg-btns">${sw('dg-pl-on-' + i, p.on)}<button data-pldel="${i}" type="button">✕</button></span></div></div>`).join('') || '<div class="dg-note">No plugins yet.</div>'}</div>`));
    add('plugins', card('Real VST (.dll) plugins', '',
      `<div class="dg-note"><b>Android / browser:</b> a phone browser or app cannot run native VST or VST3 files — that is a hard platform limit, not a missing feature.<br><br>
       <b>On a Windows PC</b> real VST2 .dll files run through the GxnstaCord VST Host (the <code>companion</code> folder): start it, then open <b>PRESETS → Sets → APO chain engine</b> and tick “Use real DLL host”. Equalizer APO / VST chain .txt files can also be imported there; without the host they are approximated with built-in effects.</div>
       <div class="dg-btns"><button id="dg-pl-wr" type="button" class="dg-hot">Load Wider + ReverbSolo chain</button><button id="dg-pl-sets" type="button">Open VST / APO sets</button></div>`));

    /* ---- MORE + MODS ---- */
    if (eng) {
      add('more', `<input class="dg-input" id="dg-search" type="search" placeholder="Search all modules…" autocomplete="off" style="margin-bottom:8px">` + row('Show enabled only', '', sw('dg-only-on', false)));
      add('more', modCard('more', 'Other modules'));
      if (!grp.more.length) add('more', '<div class="dg-note">Everything else is already in Loud / Space / Voice.</div>');
    } else add('more', locked('more modules'));
    add('mods', card('GxnstaCord Mods', window.Vencord ? 'LOADED' : (equiOn ? 'NOT DETECTED' : 'OFF'),
      row('GxnstaCord client mod', 'Plugins, themes and tweaks for Discord. Settings appear in Discord → User Settings → GxnstaCord. Reload after changing.', sw('dg-equi-sw', equiOn)) +
      `<div class="dc-status-row"><strong>Status</strong><span class="dc-status" id="dg-equi-status">${window.Vencord ? 'running' : 'not running'}</span></div>
       <div class="dc-status-row"><strong>Plugins</strong><span class="dc-status" id="dg-equi-count">–</span></div>
       <div class="dg-btns"><button id="dg-equi-open" type="button">Open User Settings</button></div>
       <div class="dg-note">Needs a Chromium browser 111+ (Chrome, Edge, Kiwi, Quetta) or Firefox 128+. Third-party mods are against Discord's Terms of Service; use at your own risk.</div>`));

    const cur = lsGet(LS_TAB) || 'bypass';
    const tabs = `<div class="dg-tabs" role="tablist">${SECS.map(([k, l]) => `<button type="button" role="tab" data-sec="${k}" class="${k === cur ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    const body = SECS.map(([k]) => `<div class="dg-sec" data-sec="${k}"${k === cur ? '' : ' hidden'}>${sec[k]}</div>`).join('');
    const wasOpen = [...pane.querySelectorAll('details[open] > summary')].map((x) => x.textContent.trim().slice(0, 12));
    const scrollY = pane.scrollTop;
    pane.innerHTML = tabs + body;
    pane.querySelectorAll('details > summary').forEach((x) => { if (wasOpen.includes(x.textContent.trim().slice(0, 12))) x.parentElement.open = true; });
    bind(pane);
  }

  /* ---------- behaviour ---------- */
  const PRESETS = {
    /* every set: engine ON, all modules reset to OFF first, limiter ON, moderate gain so the voice stays clear */
    clearloud: { enabled: true, pan: 0, wider: 1, gain: 220, loudness: true, drive: 1.3, mode: 'tube', pitch: 0, bass: 0, treble: 0, effect: 'none', mono: false,
      eq32: 0, eq64: 1, eq125: 1, eq250: 0, eq500: 0, eq1k: 1, eq2k: 2, eq4k: 2, eq8k: 1, eq16k: 0,
      compOn: true, compThr: -22, compRatio: 35, compAtk: 5, compRel: 110, compMake: 2, limOn: true, limCeil: -2, bitrate: 96 },
    best: { enabled: true, pan: 0, wider: 1.2, gain: 300, loudness: true, drive: 1.6, mode: 'tube', pitch: 0, bass: 0, treble: 0, effect: 'none', mono: false,
      eq32: 2, eq64: 2, eq125: 2, eq250: 0, eq500: 0, eq1k: 1, eq2k: 2, eq4k: 3, eq8k: 3, eq16k: 2,
      compOn: true, compThr: -24, compRatio: 60, compAtk: 5, compRel: 100, compMake: 0, limOn: true, limCeil: -1.5, bitrate: 96 },
    clean: { enabled: true, loudness: false, drive: 1, gain: 120, wider: 1.2, limOn: true, limCeil: -1, mode: 'tube', bitrate: 96 },
    loud: { enabled: true, loudness: true, drive: 2.0, gain: 600, mode: 'clip', compOn: true, compThr: -24, compRatio: 40, limOn: true, limCeil: -1.5, bitrate: 96 },
    hellfire: { enabled: true, loudness: true, drive: 1.9, gain: 400, mode: 'tube', hellfire: true, hellfireAmt: 65, compOn: true, compThr: -24, compRatio: 40, limOn: true, limCeil: -1.5, bitrate: 96 },
    bloodmoon: { enabled: true, loudness: true, drive: 1.7, gain: 350, mode: 'tube', bloodmoon: true, bloodmoonAmt: 60, limOn: true, limCeil: -1.5, bitrate: 96 },
    rms: { enabled: true, loudness: true, drive: 1.6, gain: 350, mode: 'tube', rmsMax: true, rmsMaxAmt: 70, compOn: true, compThr: -26, compRatio: 50, limOn: true, limCeil: -1.5, bitrate: 96 },
    raze4x: { enabled: true, gain: 400, revVerb: true, revMix: 100, limOn: true, limCeil: -1.5, bitrate: 96 },
    razemax: { enabled: true, gain: 1200, rage: 4, drive: 3, clipMode: 'soft', loudness: true, noCeil: true, autoBypass: false, limOn: false, bitrate: 128 },
    razeraw: { enabled: true, gain: 100, rage: 1, drive: 1, outTrim: 0, clipMode: 'off', loudness: false, limOn: false, noCeil: false, revVerb: false, bitrate: 128 },
    fullsend: { enabled: true, noCeil: true, autoBypass: false, limOn: false, loudness: true, gain: 1500, drive: 3.2, mode: 'clip', compOn: false, bitrate: 128 },
    cinema: { enabled: true, eightD: true, eightDRate: 0.18, eightDDepth: 80, revVerb: true, revMix: 35, wider: 1.5, limOn: true, limCeil: -1.5, gain: 200 },
    space: { enabled: true, revVerb: true, revMix: 40, room: true, roomAmt: 45, hdelay: true, hdelayAmt: 30, wider: 1.4, limOn: true, limCeil: -1.5, gain: 200 },
    bass: { enabled: true, bassQuake: true, quakeAmt: 65, subBass: true, subBassAmt: 40, limOn: true, limCeil: -1.5, gain: 250 },
  };
  const SET_LABEL = { clearloud: 'Clear loud', best: 'Best of all', clean: 'Clean stereo', loud: 'Loud', hellfire: 'Hell Fire', fullsend: 'FULL SEND', raze4x: '4x GAIN + 100% VERB', razemax: 'RAZE MAX', razeraw: 'RAZE RAW', bloodmoon: 'Blood Moon', rms: 'RMS Max', cinema: 'Cinematic 8D', space: 'Big space', bass: 'Bass quake' };

  /* used by the QUICK bar in the main widget */
  window.__dcGodPreset = function (n) {
    try {
      if (n === 'off') { setCfg({ enabled: false }); return; }
      if (!engineLoaded()) return;
      const c = getCfg(), p = {};
      Object.keys(c).forEach((k) => { if (typeof c[k] === 'boolean' && !CORE.has(k)) p[k] = false; });
      setCfg(Object.assign(p, PRESETS[n]));
    } catch (e) { console.warn('GxnstaCord GOD preset', e); }
  };

  function bind(pane) {
    const reload = () => location.reload();
    $('#dg-reload', pane).onclick = reload;
    $('#dg-engine-sw', pane).onchange = (e) => { lsSet(LS_ENGINE, e.target.checked ? 'on' : 'off'); toast('GOD engine ' + (e.target.checked ? 'ON' : 'OFF') + ' — reload Discord to apply'); };
    $('#dg-equi-sw', pane).onchange = (e) => { lsSet(LS_EQUI, e.target.checked ? 'on' : 'off'); toast('GxnstaCord Mods ' + (e.target.checked ? 'ON' : 'OFF') + ' — reload Discord to apply'); };
    $('#dg-equi-open', pane).onclick = () => {
      const b = document.querySelector('button[aria-label="User Settings"]');
      if (b) b.click(); else toast('Open User Settings from the gear next to your name, then pick GxnstaCord.');
    };
    $('#dg-fm-btn', pane).onclick = () => (document.getElementById('kc-fakemute') || {}).click?.();
    $('#dg-fd-btn', pane).onclick = () => (document.getElementById('kc-fakedeaf') || {}).click?.();

    /* mic test (ported from the APK's mic-diag.js) */
    $('#dg-diag', pane).onclick = async () => {
      const out = $('#dg-diag-out', pane); out.textContent = 'Testing…';
      const lines = [];
      try {
        const devs = await navigator.mediaDevices.enumerateDevices();
        lines.push('Input devices: ' + devs.filter((d) => d.kind === 'audioinput').length);
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        const t = s.getAudioTracks()[0], st = (t && t.getSettings && t.getSettings()) || {};
        lines.push('Mic OK — ' + (window.__dw11_stereoActive ? '2ch stereo (GOD engine)' : (st.channelCount || '?') + 'ch'));
        lines.push('Sample rate: ' + (st.sampleRate || '?') + ' Hz');
        s.getTracks().forEach((x) => x.stop());
      } catch (e) { lines.push('Mic blocked: ' + (e && e.name || 'unknown') + (e && e.constraint ? ' (' + e.constraint + ')' : '')); }
      out.textContent = lines.join('\n');
    };

    /* backup */
    $('#dg-export', pane).onclick = () => {
      const data = { gxnstacordGod: 1, engine: lsGet(LS_ENGINE), equicord: lsGet(LS_EQUI), config: engineLoaded() ? getCfg() : null };
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      a.download = 'gxnstacord-god-config.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    };
    $('#dg-import', pane).onclick = () => $('#dg-import-file', pane).click();
    $('#dg-import-file', pane).onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return; const msg = $('#dg-backup-msg', pane);
      try {
        const d = JSON.parse(await f.text()); if (!d || d.gxnstacordGod !== 1) throw new Error('Not a GxnstaCord GOD config.');
        if (d.engine) lsSet(LS_ENGINE, d.engine === 'on' ? 'on' : 'off');
        if (d.equicord) lsSet(LS_EQUI, d.equicord === 'off' ? 'off' : 'on');
        if (d.config && engineLoaded()) setCfg(d.config);
        msg.textContent = 'Imported. Reload Discord to apply everything.';
      } catch (err) { msg.textContent = 'Import failed: ' + err.message; }
      e.target.value = '';
    };

    $('#dg-byp', pane).onclick = () => { if (window.DCLoud) { window.DCLoud.toggle(); toast(window.DCLoud.get().on ? 'BYPASS ON — clean mic, loud skipped' : 'Bypass off — loud active'); } };
    $('#dg-heal', pane).onclick = () => { try { window.DCRtc && window.DCRtc.heal(); toast('Mic re-attached to the call'); } catch (_) {} };
    $('#dg-auto', pane).onchange = (e) => { if (engineLoaded()) setCfg({ autoBypass: e.target.checked }); else toast('Needs the GOD engine'); };

    pane.querySelectorAll('.dg-tabs button').forEach((b) => {
      b.onclick = () => {
        lsSet(LS_TAB, b.dataset.sec);
        pane.querySelectorAll('.dg-tabs button').forEach((x) => x.classList.toggle('on', x === b));
        pane.querySelectorAll('.dg-sec').forEach((x) => { x.hidden = x.dataset.sec !== b.dataset.sec; });
        pane.scrollTop = 0;
      };
    });
    const brSel = $('#dg-bitrate', pane); if (brSel) brSel.onchange = () => { if (engineLoaded()) { setCfg({ bitrate: +brSel.value }); toast('Voice bitrate ' + brSel.value + ' kbps'); } else toast('Needs the GOD engine'); };
    const dkS = $('#dg-duck', pane), dkR = $('#dg-duck-l', pane), dkN = $('#dg-duck-l-n', pane);
    if (dkS && window.DCDuck) {
      dkS.onchange = () => { window.DCDuck.set(dkS.checked, dkR.value); toast(dkS.checked ? 'Other voices ducked to ' + dkR.value + '%' : 'Other voices back to normal'); };
      dkR.oninput = () => { dkN.value = dkR.value; window.DCDuck.set(dkS.checked, dkR.value); };
      dkN.onchange = () => { const v = parseFloat(dkN.value); if (!isFinite(v)) return; dkR.value = Math.min(100, Math.max(0, v)); dkR.oninput(); };
    }
    const br2 = $('#dg-bitrate2', pane); if (br2) br2.onchange = () => applyCfg({ bitrate: +br2.value });
    const desk = $('#dg-desk', pane); if (desk) desk.onclick = () => { if (!window.DCPlatform) return; toast(window.DCPlatform.on ? 'Desktop site OFF — reloading…' : 'Desktop site ON (PC sign) — reloading…'); setTimeout(() => window.DCPlatform.toggle(), 600); };
    const plAdd = $('#dg-pl-add', pane); if (plAdd) {
      plAdd.onclick = () => { const u = $('#dg-pl-url', pane).value.trim(); if (!u) return toast('Paste a plugin URL first'); window.DCPlugins && window.DCPlugins.add(u) ? (toast('Plugin added — loading…'), setTimeout(() => build(pane), 400)) : toast('Already added'); };
      $('#dg-pl-file', pane).onclick = () => $('#dg-pl-file-in', pane).click();
      $('#dg-pl-file-in', pane).onchange = async (e) => {
        const f = e.target.files[0]; if (!f || !window.DCPlugins) return;
        const url = URL.createObjectURL(new Blob([await f.text()], { type: 'text/javascript' }));
        window.DCPlugins.add(url, f.name.replace(/\.m?js$/i, '')); toast('Plugin loaded for this session'); setTimeout(() => build(pane), 400); e.target.value = '';
      };
      pane.querySelectorAll('[data-pldel]').forEach((b) => { b.onclick = () => { window.DCPlugins.remove(+b.dataset.pldel); build(pane); }; });
      pane.querySelectorAll('input[id^="dg-pl-on-"]').forEach((i) => { i.onchange = () => { window.DCPlugins.toggle(+i.id.slice(9)); setTimeout(() => build(pane), 300); }; });
      $('#dg-pl-wr', pane).onclick = () => {
        const txt = '# GxnstaCord: Wider + ReverbSolo (real DLLs run in the Windows VST host; the app uses a built-in approximation otherwise)\nVSTPlugin: Library Wider.dll\nVSTPlugin: Library ReverbSolo_1.dll\n';
        toast(window.DCApoLoadText && window.DCApoLoadText(txt, 'Wider + ReverbSolo') ? 'Wider + ReverbSolo chain active' : 'Chain not loaded');
      };
      $('#dg-pl-sets', pane).onclick = () => { const t = document.querySelector('.kc-tab[data-tab="presets"]'); if (t) { t.click(); toast('PRESETS → Sets → APO chain engine'); } else toast('Open the PRESETS tab'); };
    }
    const saveBtn = $('#dg-set-save', pane); if (saveBtn) {
      saveBtn.onclick = () => {
        if (!engineLoaded()) return toast('Needs the GOD engine');
        const name = ($('#dg-set-name', pane).value || '').trim() || ('Set ' + (loadSets().length + 1));
        const l = loadSets(); l.push({ name, cfg: getCfg() }); lsSet(LS_SETS, JSON.stringify(l.slice(-20))); toast('Saved: ' + name); build(pane);
      };
      pane.querySelectorAll('[data-myset]').forEach((b) => { b.onclick = () => { const m = loadSets()[+b.dataset.myset]; if (m) { setCfg(Object.assign({}, m.cfg, { enabled: true })); build(pane); toast('Applied: ' + m.name); } }; });
      pane.querySelectorAll('[data-mydel]').forEach((b) => { b.onclick = () => { const l = loadSets(); l.splice(+b.dataset.mydel, 1); lsSet(LS_SETS, JSON.stringify(l)); build(pane); }; });
    }

    if (!engineLoaded()) return;

    /* generic controls */
    pane.querySelectorAll('input[type=checkbox][id^="dg-c-"]').forEach((i) => { i.onchange = () => applyCfg({ [i.id.slice(5)]: i.checked }); });
    pane.querySelectorAll('input[type=checkbox][id^="dg-m-"]').forEach((i) => { i.onchange = () => { applyCfg({ [i.id.slice(5)]: i.checked }); applyFilter(); }; });
    pane.querySelectorAll('.dg-sel').forEach((s) => { s.onchange = () => applyCfg({ [s.dataset.key]: s.value }); });
    pane.querySelectorAll('.dg-range').forEach((r) => {
      r.oninput = () => {
        const v = parseFloat(r.value); applyCfg({ [r.dataset.key]: v });
        const lab = pane.querySelector(`[data-val="${r.dataset.key}"]`); if (lab) lab.textContent = v + (r.dataset.unit || '');
        const nb = pane.querySelector(`[data-numkey="${r.dataset.key}"]`); if (nb && document.activeElement !== nb) nb.value = v;
      };
    });
    /* NO LIMIT: type any value in the number box — the slider range stretches to fit it */
    pane.querySelectorAll('.dg-num').forEach((n) => {
      n.onchange = () => {
        const v = parseFloat(n.value); if (!isFinite(v)) return;
        const r = pane.querySelector(`.dg-range[data-key="${n.dataset.numkey}"]`); if (!r) return;
        if (v > +r.max) r.max = v; if (v < +r.min) r.min = v; r.step = 'any';
        r.value = v; r.oninput();
      };
    });
    /* WIDER + REVERB on BOTH engines */
    const bothPush = () => {
      const w = parseFloat(($('#dg-bw', pane) || {}).value), mx = parseFloat(($('#dg-brv', pane) || {}).value), dc = parseFloat(($('#dg-bdec', pane) || {}).value);
      const ty = ($('#dg-bty', pane) || {}).value || 'hall';
      if (![w, mx, dc].every(isFinite)) return;
      if (engineLoaded()) applyCfg({ wider: w, revVerb: mx > 0, revMix: mx, revDecay: Math.round(dc * 20) });
      if (window.DCMain) window.DCMain.set({ width: Math.max(0, (w - 1) / 2), reverbOn: mx > 0, reverbAmt: mx / 100, reverbDecay: dc, reverbType: ty });
      const l = $('#dg-bwv', pane); if (l) l.textContent = 'Wider ×' + w + ' · Reverb ' + mx + '% · ' + dc + 's';
    };
    ['dg-bw', 'dg-brv', 'dg-bdec'].forEach((id) => { const r = $('#' + id, pane), n = $('#' + id + '-n', pane); if (!r) return;
      r.oninput = () => { if (n && document.activeElement !== n) n.value = r.value; bothPush(); };
      if (n) n.onchange = () => { const v = parseFloat(n.value); if (!isFinite(v)) return; if (v > +r.max) r.max = v; if (v < +r.min) r.min = v; r.step = 'any'; r.value = v; r.oninput(); };
    });
    const bty = $('#dg-bty', pane); if (bty) bty.onchange = bothPush;
    const flat = $('#dg-eq-flat', pane);
    if (flat) flat.onclick = () => {
      const p = {}; ['eq32', 'eq64', 'eq125', 'eq250', 'eq500', 'eq1k', 'eq2k', 'eq4k', 'eq8k', 'eq16k'].forEach((k) => { p[k] = 0; });
      applyCfg(p); build(pane); toast('EQ flat');
    };

    /* presets */
    pane.querySelectorAll('[data-preset]').forEach((b) => {
      b.onclick = () => {
        const n = b.dataset.preset;
        if (n === 'off') { setCfg({ enabled: false }); }
        else if (n === 'reset') { const c = getCfg(), p = {}; Object.keys(c).forEach((k) => { if (typeof c[k] === 'boolean' && !CORE.has(k)) p[k] = false; }); setCfg(p); }
        else { const c = getCfg(), p = {}; Object.keys(c).forEach((k) => { if (typeof c[k] === 'boolean' && !CORE.has(k)) p[k] = false; }); setCfg(Object.assign(p, PRESETS[n])); }
        build(pane); toast('Set applied: ' + (SET_LABEL[n] || n));
      };
    });

    /* module search / filter */
    const search = $('#dg-search', pane) || { value: '' }, only = $('#dg-only-on', pane) || { checked: false };
    function applyFilter() {
      const q = (search.value || '').trim().toLowerCase();
      pane.querySelectorAll('.dg-mod').forEach((m) => {
        const on = m.querySelector('input[type=checkbox]').checked;
        m.style.display = ((!q || m.dataset.name.includes(q)) && (!only.checked || on)) ? '' : 'none';
      });
    }
    search.oninput = applyFilter; only.onchange = applyFilter;
    applyFilter();
  }

  /* ---------- live status poll (only while the GOD pane is visible) ---------- */
  function poll(pane) {
    if (!pane.isConnected || !pane.offsetParent) return;
    const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    set('dg-active', window.__dw11_stereoActive ? 'active' : 'idle');
    set('dg-fm', window.KCFakeMute ? 'ON' : 'off'); set('dg-fd', window.KCFakeDeafen ? 'ON' : 'off');
    const mm = window.__dw11_meter || {};
    set('dg-load', mm.load != null ? Math.round(mm.load * 100) + ' %' : (window.DCLoud && window.DCLoud.get().on ? 'bypassed' : '–'));
    set('dg-drops', String(mm.drops | 0));
    if (window.DCRtc) set('dg-rtc', window.DCRtc.pcs.length + ' open · ' + window.DCRtc.regionChanges + ' region switches · ' + window.DCRtc.heals + ' re-attached');
    if (window.DCPlugins) pane.querySelectorAll('[data-plst]').forEach((e) => { e.textContent = window.DCPlugins.status[e.dataset.plst] || ''; });
    const m = window.__dw11_meter; const bar = document.getElementById('dg-meter-bar');
    if (m && bar) { const p = Math.max(0, Math.min(1, m.peak || 0)); bar.style.width = (p * 100).toFixed(0) + '%'; bar.style.background = p > 0.95 ? '#ef4444' : '#22c55e'; set('dg-peak', p ? (20 * Math.log10(p)).toFixed(1) + ' dB' : '–'); }
    try {
      if (window.Vencord && window.Vencord.Plugins) {
        set('dg-equi-status', 'running');
        const P = window.Vencord.Plugins.plugins || {}, n = Object.keys(P).length;
        const on = Object.keys(P).filter((k) => { try { return window.Vencord.Plugins.isPluginEnabled(k); } catch (_) { return false; } }).length;
        set('dg-equi-count', n + ' (' + on + ' enabled)');
      }
    } catch (_) {}
  }

  /* ---------- mount into the GxnstaCord widget ---------- */
  function mount() {
    const nav = $('.dc-main-nav'), content = $('#kc-content'), widget = $('#kc-widget');
    if (!nav || !content || !widget || $('#pane-god')) return !!$('#pane-god');
    const style = el('style'); style.textContent = STYLE; document.head.appendChild(style);
    const tab = el('button', 'dc-main-tab', 'GOD'); tab.type = 'button'; tab.dataset.section = 'god'; nav.appendChild(tab);
    const pane = el('div', 'kc-pane'); pane.id = 'pane-god'; content.appendChild(pane);

    // The 4.8 "unified" layout hides the tab bars and shows every pane stacked, so the GOD section is built right away
    // and placed first; the (hidden-by-CSS) tab simply scrolls to it for layouts that do show the nav.
    tab.addEventListener('click', () => { pane.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    pane.classList.add('active'); content.insertBefore(pane, content.firstChild); build(pane);
    setInterval(() => poll(pane), 250);
    return true;
  }

  function start() {
    if (mount()) return;
    const mo = new MutationObserver(() => { if (mount()) mo.disconnect(); });
    mo.observe(document.documentElement, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();

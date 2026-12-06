/* =============================================================================
 * audio.js —— 让仓鼠飞 音效模块
 * 全部声音由 Web Audio API 实时合成：无外部音频文件、无库、无网络请求。
 * 对外暴露 window.SFX（见文件末尾）。
 * ========================================================================== */
(function (global) {
  'use strict';

  /* ---------- 0. 内部状态 ---------- */

  var ctx = null;              // AudioContext，只在 init() 里懒创建
  var master = null;           // 总音量 0.25，留足动态余量
  var noiseBuf = null;         // 预生成的 1 秒白噪声缓冲，所有噪声音共用
  var enabled = true;          // 静音开关（仅内存布尔，不持久化）

  // 蓄力音效的常驻节点：chargeStart 建一次，chargeUpdate 只改参数
  var chOsc = null, chFilt = null, chGain = null, charging = false;

  // 弹跳总线：常驻的循环噪声源 + 高通 + 包络增益（bounce 零节点分配）
  var bncSrc = null, bncFilt = null, bncGain = null;

  var lastBounce = 0;          // 上次 bounce 的时间戳（毫秒）
  var BOUNCE_MIN_MS = 18;      // 限流：40Hz 弹跳也不会爆音 / CPU 飙升

  /* ---------- 1. 工具函数 ---------- */

  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
  function num(v, d) { return typeof v === 'number' && isFinite(v) ? v : d; }
  function at() { return ctx.currentTime; }

  // 包一层：未初始化 / 已静音 / 内部异常 都不允许冒泡到游戏主循环
  function safe(fn) {
    return function () {
      if (!ctx || !enabled) return;
      try { fn.apply(null, arguments); } catch (e) { /* 静默忽略 */ }
    };
  }

  // 打击包络：从 0.0001 起跳（exponentialRamp 不能从 0 开始）
  function env(gain, t, peak, atk, dur) {
    gain.setValueAtTime(0.0001, t);
    gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + atk);
    gain.exponentialRampToValueAtTime(0.0001, t + dur);
  }

  // 播放结束自动断开，避免节点泄漏
  function cleanup(src, nodes) {
    src.onended = function () {
      for (var i = 0; i < nodes.length; i++) {
        try { nodes[i].disconnect(); } catch (e) {}
      }
    };
  }

  // 一段噪声音（launch / explode 用，调用频率低）
  function noiseHit(t, peak, atk, dur, type, f0, f1, q) {
    var src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    var flt = ctx.createBiquadFilter();
    flt.type = type;
    flt.Q.value = q;
    flt.frequency.setValueAtTime(f0, t);
    if (f1 && f1 !== f0) flt.frequency.exponentialRampToValueAtTime(f1, t + dur);
    var g = ctx.createGain();
    env(g.gain, t, peak, atk, dur);
    src.connect(flt); flt.connect(g); g.connect(master);
    src.start(t); src.stop(t + dur + 0.02);
    cleanup(src, [src, flt, g]);
  }

  // 一个简单振荡器音（click / error / explode 低频 / upgrade 音符）
  function tone(t, type, f0, f1, peak, atk, dur, cutoff) {
    var osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    if (f1 && f1 !== f0) osc.frequency.exponentialRampToValueAtTime(f1, t + dur);
    var g = ctx.createGain();
    env(g.gain, t, peak, atk, dur);
    var nodes = [osc, g];
    if (cutoff) {
      var lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = cutoff;
      osc.connect(lp); lp.connect(g); nodes.push(lp);
    } else {
      osc.connect(g);
    }
    g.connect(master);
    osc.start(t); osc.stop(t + dur + 0.02);
    cleanup(osc, nodes);
  }

  /* ---------- 2. 初始化 / 静音开关 ---------- */

  function init() {
    if (ctx) {                                  // 重复调用安全：只补一次 resume
      if (ctx.state === 'suspended') ctx.resume();
      return;
    }
    var AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) return;                             // 环境不支持 → 整个模块退化为 no-op
    try { ctx = new AC(); } catch (e) { ctx = null; return; }

    master = ctx.createGain();
    master.gain.value = 0.25;
    master.connect(ctx.destination);

    noiseBuf = buildNoise();
    buildBounceBus();

    if (ctx.state === 'suspended') ctx.resume(); // 自动播放策略
  }

  // 1 秒白噪声，只生成一次
  function buildNoise() {
    var len = Math.floor(ctx.sampleRate);
    var buf = ctx.createBuffer(1, len, ctx.sampleRate);
    var d = buf.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  // 常驻弹跳总线：一个循环噪声源，bounce() 只重排它的增益包络
  function buildBounceBus() {
    bncSrc = ctx.createBufferSource();
    bncSrc.buffer = noiseBuf;
    bncSrc.loop = true;
    bncFilt = ctx.createBiquadFilter();
    bncFilt.type = 'highpass';
    bncFilt.frequency.value = 1200;
    bncGain = ctx.createGain();
    bncGain.gain.value = 0.0001;                 // 静默待命
    bncSrc.connect(bncFilt); bncFilt.connect(bncGain); bncGain.connect(master);
    bncSrc.start();
  }

  function setEnabled(on) {
    enabled = !!on;
    if (!enabled && charging) chargeStop();      // 静音时顺手掐掉蓄力音
  }

  function isEnabled() { return enabled; }

  /* ---------- 3. 蓄力音效（start / update / stop） ---------- */

  function chargeStart() {
    if (charging) return;

    chOsc = ctx.createOscillator();
    chOsc.type = 'sawtooth';
    chOsc.frequency.value = 90;                  // 起始低沉，像弓弦绷紧

    chFilt = ctx.createBiquadFilter();
    chFilt.type = 'lowpass';
    chFilt.frequency.value = 400;                // 蓄力越满，滤波开得越大
    chFilt.Q.value = 6;

    chGain = ctx.createGain();
    chGain.gain.value = 0.0001;

    chOsc.connect(chFilt); chFilt.connect(chGain); chGain.connect(master);
    chOsc.start();
    charging = true;

    // 起手淡入，避免爆音
    var now = at();
    chGain.gain.cancelScheduledValues(now);
    chGain.gain.setValueAtTime(0.0001, now);
    chGain.gain.exponentialRampToValueAtTime(0.06, now + 0.08);
  }

  // t = 0..1，可每帧调用；这里只改已有节点的参数，绝不创建节点
  function chargeUpdate(t) {
    if (!charging || !ctx) return;
    var k = clamp01(num(t, 0));
    var now = at();
    chOsc.frequency.setTargetAtTime(90 + k * 520, now, 0.02);        // 90 → 610Hz 上扬
    chFilt.frequency.setTargetAtTime(400 + k * 3600, now, 0.02);      // 400 → 4000Hz
    chGain.gain.setTargetAtTime(0.06 + k * 0.10, now, 0.05);          // 音量递增
  }

  function chargeStop() {
    if (!ctx || !charging) return;
    charging = false;

    var now = at(), g = chGain, osc = chOsc;
    g.gain.cancelScheduledValues(now);
    g.gain.setValueAtTime(Math.max(g.gain.value, 0.0001), now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);          // 60ms 快速淡出

    try { osc.stop(now + 0.09); } catch (e) {}
    osc.onended = function () {
      try { osc.disconnect(); } catch (e) {}
      try { g.disconnect(); } catch (e) {}
    };

    chOsc = null; chFilt = null; chGain = null;
  }

  /* ---------- 4. 发射 / 弹跳 / 爆炸 ---------- */

  // 发射：带通扫频噪声 whoosh，power 越大起点越高、音量越响
  function launch(power) {
    var p = clamp01(num(power, 0.5));
    noiseHit(at(), 0.10 + p * 0.14, 0.02, 0.32, 'bandpass',
             700 + p * 1400, 180 + p * 120, 1.2);
  }

  // 弹跳：廉价打击音 —— 零节点分配，只重排常驻总线上的增益包络
  function bounce(intensity) {
    var now = at(), ms = (now * 1000) | 0;
    if (ms - lastBounce < BOUNCE_MIN_MS) return;   // 全局限流，杜绝叠音爆音
    lastBounce = ms;

    var i = clamp01(num(intensity, 0.5));
    var g = bncGain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(0.0001, now);
    g.exponentialRampToValueAtTime(0.05 + i * 0.12, now + 0.001);     // 强度 → 音量
    g.exponentialRampToValueAtTime(0.0001, now + 0.045 + i * 0.035);  // 强度 → 长度
    bncFilt.frequency.setValueAtTime(900 + i * 1200, now);            // 强度 → 音色
  }

  // 爆炸：噪声爆裂 + 向下俯冲的正弦低频
  function explode() {
    var now = at();
    noiseHit(now, 0.22, 0.015, 0.85, 'lowpass', 6000, 220, 1);
    tone(now, 'sine', 320, 45, 0.16, 0.02, 0.7);
  }

  /* ---------- 5. UI 音效：升级 / 点击 / 错误 ---------- */

  // 升级：上行大调琶音 C5-E5-G5-C6
  function upgrade() {
    var notes = [523.25, 659.25, 783.99, 1046.5], now = at();
    for (var i = 0; i < notes.length; i++) {
      tone(now + i * 0.075, 'triangle', notes[i], 0, 0.09, 0.012, 0.22);
    }
  }

  // 点击：极短的方波“哒”
  function click() {
    tone(at(), 'square', 1400, 700, 0.045, 0.004, 0.05);
  }

  // 错误：短促低音蜂鸣（买不起）
  function error() {
    tone(at(), 'sawtooth', 150, 110, 0.07, 0.01, 0.18, 800);
  }

  /* ---------- 6. 对外接口 ---------- */

  global.SFX = {
    init: init,
    setEnabled: setEnabled,
    isEnabled: isEnabled,
    chargeStart: safe(chargeStart),
    chargeStop: chargeStop,        // 不受静音限制：始终允许立即掐断
    chargeUpdate: chargeUpdate,
    launch: safe(launch),
    bounce: safe(bounce),
    explode: safe(explode),
    upgrade: safe(upgrade),
    click: safe(click),
    error: safe(error)
  };

  // enabled 以只读 getter 暴露，避免与内部状态不同步
  try {
    Object.defineProperty(global.SFX, 'enabled', { get: isEnabled, enumerable: true });
  } catch (e) { /* 极老环境不支持时退化为 isEnabled() */ }

})(typeof window !== 'undefined' ? window : this);

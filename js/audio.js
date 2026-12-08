/* =============================================================================
 * audio.js —— 让仓鼠飞 音效模块
 * 两种声源：
 *   1. 撞墙萌音 —— 真实录音采样，以 base64 内嵌在 js/sfx-data.js，启动时解码成
 *      AudioBuffer。解码失败则整体回退到合成音，不会混着播。
 *   2. 其余音效 —— Web Audio API 实时合成（蓄力/发射/爆炸/升级）。
 * 无库、无网络请求（采样随脚本一起加载）。对外暴露 window.SFX（见文件末尾）。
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

  var lastBounce = -1e9;       // 上次 bounce 的时间戳（毫秒）。用极小值初始化，
                               // 否则 AudioContext 时钟从 0 起算时，头 18ms 内的第一次撞墙会被误限流。
  var BOUNCE_MIN_MS = 18;      // 合成音的限流下限（40Hz 弹跳也不爆音）

  // 撞墙萌音：从 js/sfx-data.js 的 base64 WAV 解码出的采样
  var hitBufs = [];            // AudioBuffer[]，解码完成前是空数组
  var hitReady = false;        // 全部解码完成才启用采样路径
  var lastHit = -1;            // 上次用的变体下标，避免连着播同一个
  var lastHitAt = -1e9;        // 上次播采样音的时间戳（毫秒）
  var hitEnds = [];            // 每个在响的采样的结束时刻（秒）。用时间戳而不是
                               // onended 回调计数：标签页切后台时 AudioContext 会被挂起，
                               // 回调不触发，计数器会永久卡死导致彻底静音。
  var hitSampleCount = 0;      // 自检计数：走采样路径的次数
  var hitFallbackCount = 0;    // 自检计数：回退合成音的次数
  var hitThrottledCount = 0;   // 自检计数：被限流拦下的次数

  // 采样是 94~218ms 的长音，而 Lv9 满蓄时撞墙间隔中位数只有 33ms
  // （实测 202 次撞击里 143 次间隔 <60ms）。若沿用 18ms 限流，
  // 会同时叠十几层采样 → 削顶 + 糊成一片嗡鸣。
  // 所以采样路径单独用一个更长的最小间隔，并限制同时发声的层数。
  var HIT_MIN_MS = 62;         // 采样最小间隔：保证每声 squeak 还能听出轮廓
  var HIT_MAX_VOICES = 4;      // 同时最多 4 层，超出就丢掉新的（保老的声音不被截断）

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

  // resume 在 OfflineAudioContext 上会抛 InvalidStateError，统一包一层吞掉：
  // 音频初始化绝不能把游戏主循环拖垮。
  function tryResume(c) {
    if (!c || c.state !== 'suspended') return;
    try {
      var p = c.resume();
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) { /* 离线上下文 / 老浏览器 */ }
  }

  function init() {
    if (ctx) {                                  // 重复调用安全：只补一次 resume
      tryResume(ctx);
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
    loadHitSounds();

    if (ctx.state === 'suspended') tryResume(ctx);  // 自动播放策略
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

  /* ---------- 2.5 撞墙萌音采样（js/sfx-data.js → AudioBuffer） ---------- */

  // base64 → ArrayBuffer。不用 fetch/atob 之外的东西，保持零网络请求。
  function b64ToBuffer(b64) {
    var bin = global.atob(b64);
    var len = bin.length;
    var bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  // 懒解码：init() 之后调用一次；三个小 WAV（共约 20KB）解码耗时可以忽略。
  // 任何一个失败就整体回退到合成音（hitReady 保持 false），保证不出无声的坑。
  function loadHitSounds() {
    var data = global.SFX_DATA;
    if (!data || hitBufs.length) return;

    var ids = Object.keys(data);
    if (!ids.length) return;

    var pending = ids.length, failed = false;

    function done() {
      if (failed) return;
      if (--pending > 0) return;
      hitReady = hitBufs.length > 0;
    }

    for (var i = 0; i < ids.length; i++) {
      (function (id, slot) {
        var buf;
        try { buf = b64ToBuffer(data[id]); } catch (e) { failed = true; return; }

        var settled = false;
        function ok(decoded) {
          if (settled) return;
          settled = true;
          if (decoded) hitBufs[slot] = decoded;
          done();
        }
        function fail() {
          if (settled) return;
          settled = true;
          failed = true;
        }

        try {
          var r = ctx.decodeAudioData(buf, ok, fail);
          if (r && typeof r.then === 'function') r.then(ok, fail);   // 新版返回 Promise
        } catch (e) {
          fail();
        }
      })(ids[i], i);
    }
  }

  // 当前正在响的采样层数。按时间戳算，不依赖 onended —— 后台标签页里
  // AudioContext 挂起后回调不会来，用回调计数会永久卡住。
  function activeVoices(now) {
    var n = 0;
    for (var i = 0; i < hitEnds.length; i++) if (hitEnds[i] > now) n++;
    return n;
  }

  // 采样播放：随机变体 + 音高抖动 + 强度映射音量。
  // 返回 false 表示这次没播（未就绪 / 被限流 / 声部已满）。
  function playHit(i, now) {
    if (!hitReady) return false;

    // 长音限流 + 声部上限：高等级高频撞墙时宁可少几声，也不要糊成嗡鸣
    if (now * 1000 - lastHitAt < HIT_MIN_MS) return false;
    if (activeVoices(now) >= HIT_MAX_VOICES) return false;

    var n = hitBufs.length;
    var slot = (Math.random() * n) | 0;
    if (n > 1 && slot === lastHit) slot = (slot + 1 + ((Math.random() * (n - 1)) | 0)) % n;

    var buf = hitBufs[slot];
    if (!buf) return false;

    lastHit = slot;
    lastHitAt = now * 1000;

    var src = ctx.createBufferSource();
    src.buffer = buf;

    // 音高抖动：同一段采样连播十几次也不会听出机械重复。
    // 强度越大音高越高（撞得越狠叫得越尖），范围 0.94~1.12。
    var rate = (0.94 + i * 0.18) * (0.97 + Math.random() * 0.06);
    src.playbackRate.value = rate;

    // 采样自带完整包络，这里只做「整体音量」+ 尾部淡出（防爆音），
    // 绝不覆盖采样本身的起音与衰减形状。
    var dur = buf.duration / rate;
    var fade = Math.min(0.012, dur * 0.4);
    var g = ctx.createGain();
    // 采样已归一化到 -3dBFS 左右，这里按强度再压一次，弱撞明显更轻。
    var peak = 0.20 + i * 0.52;
    g.gain.setValueAtTime(peak, now);
    g.gain.setValueAtTime(peak, now + Math.max(0, dur - fade));
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(g); g.connect(master);
    src.start(now);
    cleanup(src, [src, g]);

    // 记账：把结束时刻推进去，顺手丢掉已经过期的条目（数组因此不会长）
    var end = now + dur + 0.01;
    hitEnds.push(end);
    if (hitEnds.length > 16) {
      var keep = [];
      for (var k = 0; k < hitEnds.length; k++) if (hitEnds[k] > now) keep.push(hitEnds[k]);
      hitEnds = keep;
    }

    return true;
  }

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

  // 弹跳：优先播「萌音」采样（带随机变体与音高抖动）。
  // 采样就绪后就不再叠合成噪声了 —— 长音采样再叠一层噪声只会糊掉，
  // 被长音限流拦下的那几次就干脆静音（这本身就是「打得太密，来不及叫」的听感）。
  // 只有在采样整体不可用（解码失败 / 老浏览器 / 无 sfx-data.js）时，
  // 才退回原来那套零分配的噪声总线，保证任何环境都有撞击反馈。
  function bounce(intensity) {
    var now = at(), ms = (now * 1000) | 0;
    if (ms - lastBounce < BOUNCE_MIN_MS) { hitThrottledCount++; return; }  // 全局硬限流
    lastBounce = ms;

    var i = clamp01(num(intensity, 0.5));

    if (hitReady) {
      if (playHit(i, now)) hitSampleCount++;
      return;                                     // 采样模式下绝不混入噪声
    }

    hitFallbackCount++;                            // 回退：合成噪声总线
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
    error: safe(error),

    // 仅供 tools/check-sfx.js 自检用：暴露采样加载状态，不影响游戏逻辑
    __debug: function () {
      return {
        ready: hitReady,
        enabled: enabled,
        variants: hitBufs.length,
        durations: hitBufs.map(function (b) { return b ? +b.duration.toFixed(3) : null; }),
        sampleRates: hitBufs.map(function (b) { return b ? b.sampleRate : null; }),
        lastHit: lastHit,
        voices: ctx ? activeVoices(ctx.currentTime) : 0,
        ctxState: ctx ? ctx.state : null,
        stats: { sample: hitSampleCount, fallback: hitFallbackCount, throttled: hitThrottledCount },
        limits: { bounceMinMs: BOUNCE_MIN_MS, hitMinMs: HIT_MIN_MS, maxVoices: HIT_MAX_VOICES }
      };
    }
  };

  // enabled 以只读 getter 暴露，避免与内部状态不同步
  try {
    Object.defineProperty(global.SFX, 'enabled', { get: isEnabled, enumerable: true });
  } catch (e) { /* 极老环境不支持时退化为 isEnabled() */ }

})(typeof window !== 'undefined' ? window : this);

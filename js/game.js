/* =============================================================================
 *  game.js —— 让仓鼠飞 主逻辑
 *  · 渲染（弹弓 / 仓鼠 / 拖尾 / 粒子 / 屏幕震动）
 *  · 拖动蓄力 → 松手发射
 *  · 撞墙反弹 + 音效 + 特效
 *  · 升级面板、存档、结束界面
 * ========================================================================== */
(function () {
  'use strict';

  var CFG = window.CFG;
  var Physics = window.Physics;
  var SFX = window.SFX;

  /* ======================================================================
   *  0. 常量
   * ==================================================================== */
  var SAVE_KEY = 'hamster-slingshot.save.v1';
  var MAX_PARTICLES = 900;
  var TRAIL_MAX = 90;

  /* ======================================================================
   *  1. 存档
   * ==================================================================== */
  var save = {
    total: 0,        // 累计反弹次数（货币）
    lv: 1,
    best: 0,         // 单局最高反弹次数
    sound: true,
    runs: 0
  };

  function loadSave() {
    try {
      var raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return;
      var o = JSON.parse(raw);
      if (!o || typeof o !== 'object') return;
      save.total = Math.max(0, Math.floor(Number(o.total) || 0));
      save.lv = CFG.clamp(Math.floor(Number(o.lv) || 1), 1, CFG.MAXLV);
      save.best = Math.max(0, Math.floor(Number(o.best) || 0));
      save.sound = o.sound !== false;
      save.runs = Math.max(0, Math.floor(Number(o.runs) || 0));
    } catch (e) { /* 存档损坏就当新档 */ }
  }

  function persist() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch (e) { }
  }

  /* ======================================================================
   *  2. DOM
   * ==================================================================== */
  var $ = function (id) { return document.getElementById(id); };

  var canvas = $('stage');
  var ctx = canvas.getContext('2d');

  var ui = {
    total: $('hud-total'),
    run: $('hud-run'),
    runChip: $('hud-run-chip'),
    lv: $('hud-lv'),

    panel: $('panel'),
    balance: $('balance'),
    curLv: $('cur-lv'),
    curName: $('cur-name'),
    stCharge: $('st-charge'),
    stChargeD: $('st-charge-d'),
    stBounce: $('st-bounce'),
    stBounceD: $('st-bounce-d'),
    stSpeed: $('st-speed'),
    stSpeedD: $('st-speed-d'),
    upMain: $('up-main'),
    upCost: $('up-cost'),
    upBtn: $('btn-upgrade'),
    ladder: $('ladder'),

    over: $('over'),
    overBounces: $('over-bounces'),
    overTime: $('over-time'),
    overHits: $('over-hits'),
    overEarn: $('over-earn'),

    toast: $('toast'),
    hint: $('hint'),
    soundBtn: $('btn-sound')
  };

  /* ======================================================================
   *  3. 画布尺寸 / 世界坐标
   * ==================================================================== */
  // 世界坐标 = 游戏区实际像素，所以「网页边缘」就是真正的屏幕边缘
  var W = 1280, H = 720;
  var view = { dpr: 1 };
  var stageW = 0, stageH = 0;

  var U = 1;                    // 统一缩放（相对 1280x720）
  var S_U = 6.4;                // 弹弓精灵缩放（32px → 205px）
  var HAM_U = 4.6;              // 仓鼠精灵缩放（16px → 74px）
  var BALL_R = 26;
  var GROUND = 62;              // 地面高度
  var SLING = { x: 150, y: 570 };   // 弹弓「叉口中心」世界坐标

  // 弹弓精灵几何（以 32×32 图为准）
  var SPR = { crotchY: 10.5, tipY: 2, tipDX: 5.5, bottomY: 28.5 };

  function layout() {
    U = Math.min(Math.max(Math.min(W / 1280, H / 720), 0.62), 1.5);
    S_U = 6.4 * U;
    HAM_U = 4.6 * U;
    BALL_R = Math.round(26 * U);
    GROUND = Math.max(26, 62 * U);

    SLING.x = Math.max(230 * U, W * 0.29);
    if (SLING.x > W * 0.44) SLING.x = W * 0.44;
    // 握把底部落在地面上
    SLING.y = H - GROUND + 3 * U - (SPR.bottomY - SPR.crotchY) * S_U;
    if (SLING.y < H * 0.40) SLING.y = H * 0.40;
  }

  function resize() {
    var dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    var cw = Math.max(1, Math.round(canvas.clientWidth || window.innerWidth));
    var ch = Math.max(1, Math.round(canvas.clientHeight || window.innerHeight));

    W = cw; H = ch;
    stageW = cw; stageH = ch;
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    view.dpr = dpr;
    layout();
  }

  function screenToWorld(px, py) { return { x: px, y: py }; }

  /* ======================================================================
   *  4. 精灵
   * ==================================================================== */
  var sprites = {};

  /** 精灵优先用 assets/ 下的文件；取不到就回落到内嵌的 base64（保证离线也能跑） */
  function loadSprite(name, file, fallback) {
    var img = new Image();
    img.onload = function () { sprites[name] = img; };
    img.onerror = function () {
      if (fallback) {
        var img2 = new Image();
        img2.onload = function () { sprites[name] = img2; };
        img2.onerror = function () { sprites[name] = null; };
        img2.src = fallback;
      } else {
        sprites[name] = null;
      }
    };
    img.src = file;
  }

  /* ======================================================================
   *  6. 状态
   * ==================================================================== */
  var state = {
    phase: 'idle',      // idle | charge | fly | dead
    ball: null,
    charge: 0,          // 0..1
    charging: false,
    hits: [],           // 本局撞墙事件（用于特效）
    runBounces: 0,
    runTime: 0,
    runMaxSpeed: 0,
    shake: 0,
    time: 0,
    lastTs: 0
  };

  var particles = [];
  var trail = [];
  var ripples = [];        // 撞墙涟漪
  var floatingTexts = [];
  var predCache = { key: '', value: 0 };

  /* ======================================================================
   *  7. 粒子
   * ==================================================================== */
  function spawnParticles(x, y, n, opt) {
    opt = opt || {};
    var count = Math.min(n, MAX_PARTICLES - particles.length);
    for (var i = 0; i < count; i++) {
      var a = opt.dir != null
        ? opt.dir + (Math.random() - 0.5) * (opt.spread == null ? Math.PI : opt.spread)
        : Math.random() * Math.PI * 2;
      var sp = (opt.speed == null ? 220 : opt.speed) * (0.35 + Math.random() * 0.9);
      particles.push({
        x: x, y: y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: (opt.life == null ? 0.55 : opt.life) * (0.65 + Math.random() * 0.7),
        age: 0,
        size: (opt.size == null ? 4 : opt.size) * (0.6 + Math.random() * 0.9),
        color: opt.colors ? opt.colors[(Math.random() * opt.colors.length) | 0] : '#ffcf6b',
        gravity: opt.gravity == null ? 520 : opt.gravity,
        drag: opt.drag == null ? 2.4 : opt.drag,
        shape: opt.shape || 'dot'
      });
    }
  }

  function updateParticles(dt) {
    for (var i = particles.length - 1; i >= 0; i--) {
      var p = particles[i];
      p.age += dt;
      if (p.age >= p.life) { particles.splice(i, 1); continue; }
      var k = Math.exp(-p.drag * dt);
      p.vx *= k;
      p.vy = p.vy * k + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  function drawParticles() {
    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];
      var t = p.age / p.life;
      var alpha = t < 0.15 ? t / 0.15 : 1 - (t - 0.15) / 0.85;
      var sz = p.size * (1 - t * 0.55);
      ctx.globalAlpha = Math.max(0, alpha);
      ctx.fillStyle = p.color;
      if (p.shape === 'star') {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(t * 7 + i);
        ctx.fillRect(-sz, -sz * 0.32, sz * 2, sz * 0.64);
        ctx.fillRect(-sz * 0.32, -sz, sz * 0.64, sz * 2);
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, sz, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /* ======================================================================
   *  8. 涟漪 / 飘字
   * ==================================================================== */
  function spawnRipple(x, y, color, maxR) {
    if (ripples.length > 14) ripples.shift();
    ripples.push({ x: x, y: y, r: 6, maxR: maxR || 90, life: 0.42, age: 0, color: color || 'rgba(255,190,90,' });
  }

  function updateRipples(dt) {
    for (var i = ripples.length - 1; i >= 0; i--) {
      var r = ripples[i];
      r.age += dt;
      if (r.age >= r.life) { ripples.splice(i, 1); continue; }
      var t = r.age / r.life;
      r.r = 6 + (r.maxR - 6) * (1 - Math.pow(1 - t, 2.4));
    }
  }

  function drawRipples() {
    for (var i = 0; i < ripples.length; i++) {
      var r = ripples[i];
      var t = r.age / r.life;
      ctx.globalAlpha = (1 - t) * 0.7;
      ctx.strokeStyle = r.color + '1)';
      ctx.lineWidth = 3.5 * (1 - t) + 0.6;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function spawnText(x, y, text, color) {
    floatingTexts.push({ x: x, y: y, text: text, color: color || '#ffd166', age: 0, life: 0.95 });
  }

  function updateTexts(dt) {
    for (var i = floatingTexts.length - 1; i >= 0; i--) {
      var f = floatingTexts[i];
      f.age += dt;
      f.y -= 52 * dt;
      if (f.age >= f.life) floatingTexts.splice(i, 1);
    }
  }

  function drawTexts() {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (var i = 0; i < floatingTexts.length; i++) {
      var f = floatingTexts[i];
      var t = f.age / f.life;
      ctx.globalAlpha = t < 0.2 ? t / 0.2 : 1 - (t - 0.2) / 0.8;
      ctx.font = '800 26px "PingFang SC","Microsoft YaHei",system-ui,sans-serif';
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(60,40,20,.55)';
      ctx.strokeText(f.text, f.x, f.y);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y);
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  /* ======================================================================
   *  9. 背景
   * ==================================================================== */
  var bgGrad = null;

  function buildBg() {
    bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, '#fff3d8');
    bgGrad.addColorStop(0.45, '#ffe6bd');
    bgGrad.addColorStop(1, '#ffd7a8');
  }

  function drawBackground() {
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // 大光晕
    var g = ctx.createRadialGradient(W * 0.62, H * 0.3, 20, W * 0.62, H * 0.3, W * 0.62);
    g.addColorStop(0, 'rgba(255,255,255,.55)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // 斜条纹
    ctx.save();
    ctx.globalAlpha = 0.05;
    ctx.strokeStyle = '#a9743a';
    ctx.lineWidth = 12;
    for (var x = -H; x < W + H; x += 78) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + H, H);
      ctx.stroke();
    }
    ctx.restore();

    // 地面
    var gh = Math.max(26, 62 * U);
    ctx.fillStyle = 'rgba(160,110,60,.13)';
    ctx.fillRect(0, H - gh, W, gh);
    ctx.fillStyle = 'rgba(160,110,60,.2)';
    ctx.fillRect(0, H - gh, W, 3);
  }

  function drawFrame() {
    // 内描边，强调「网页边缘」
    ctx.strokeStyle = 'rgba(150,100,50,.22)';
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, W - 6, H - 6);
  }

  /* ======================================================================
   * 10. 弹弓
   * ==================================================================== */
  function drawSlingshot() {
    var s = sprites.slingshot;
    var dw = 32 * S_U, dh = 32 * S_U;
    var dx = SLING.x - 16 * S_U;
    var dy = SLING.y - SPR.crotchY * S_U;

    // 影子（落在握把底部）
    ctx.save();
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = '#4a2c12';
    ctx.beginPath();
    ctx.ellipse(SLING.x + 6 * U, dy + (SPR.bottomY + 1) * S_U, 26 * U, 7 * U, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (s) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(s, dx, dy, dw, dh);
      ctx.imageSmoothingEnabled = true;
    } else {
      // 占位
      ctx.strokeStyle = '#8a5a2b';
      ctx.lineWidth = 12 * U;
      ctx.beginPath();
      ctx.moveTo(SLING.x - 40 * U, SLING.y - 46 * U);
      ctx.lineTo(SLING.x, SLING.y + 30 * U);
      ctx.lineTo(SLING.x + 40 * U, SLING.y - 46 * U);
      ctx.stroke();
    }
  }

  /* ======================================================================
   * 11. 皮筋（连接弹弓两叉与仓鼠）
   * ==================================================================== */
  function forkTips() {
    // 精灵内两叉顶端：(16 ± 5.5, 2)
    return {
      left: { x: SLING.x - SPR.tipDX * S_U, y: SLING.y - (SPR.crotchY - SPR.tipY) * S_U },
      right: { x: SLING.x + SPR.tipDX * S_U, y: SLING.y - (SPR.crotchY - SPR.tipY) * S_U }
    };
  }

  function drawBands(bx, by) {
    var f = forkTips();
    var lw = 6.5 * U;

    ctx.lineCap = 'round';

    // 待机：皮筋松弛，从两个叉口垂到叉口的兜里（仓鼠坐在兜里）
    if (state.phase === 'idle') {
      var px = SLING.x, py = SLING.y + 6 * U;
      ctx.strokeStyle = 'rgba(150,78,40,.85)';
      ctx.lineWidth = lw * 0.8;
      ctx.beginPath();
      ctx.moveTo(f.left.x, f.left.y);
      ctx.quadraticCurveTo(f.left.x + 2 * U, py - 10 * U, px, py);
      ctx.moveTo(f.right.x, f.right.y);
      ctx.quadraticCurveTo(f.right.x - 2 * U, py - 10 * U, px, py);
      ctx.stroke();
      return;
    }

    var pull = state.charge / Math.max(1e-6, CFG.chargeCap(save.lv));
    var sag = (1 - CFG.clamp(pull, 0, 1) * 0.55) * U;

    // 后皮筋（深色）
    ctx.strokeStyle = 'rgba(96,52,28,.85)';
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(f.left.x, f.left.y);
    ctx.quadraticCurveTo(
      (f.left.x + bx) / 2, (f.left.y + by) / 2 + 22 * sag,
      bx - 6 * U, by
    );
    ctx.stroke();

    // 前皮筋（亮色）
    ctx.strokeStyle = 'rgba(196,96,52,.9)';
    ctx.lineWidth = lw * 0.85;
    ctx.beginPath();
    ctx.moveTo(f.right.x, f.right.y);
    ctx.quadraticCurveTo(
      (f.right.x + bx) / 2, (f.right.y + by) / 2 + 22 * sag,
      bx + 6 * U, by
    );
    ctx.stroke();
  }

  /* ======================================================================
   * 12. 仓鼠
   * ==================================================================== */
  function hamsterPos() {
    if (state.phase === 'charge') {
      // 用「蓄力比例」而非原始蓄力值，保证各级拉距一致
      var cap = CFG.chargeCap(save.lv) || 1;
      var ratio = CFG.clamp(state.charge / cap, 0, 1);
      var pull = ratio * CFG.PULL_MAX * U;
      var rad = state.aimAngle;
      // 360° 都能拉：拉向发射方向的反面。
      // 但垂直方向压扁到 55%，否则往上/下拖时仓鼠会跑出画面。
      return {
        x: SLING.x - Math.cos(rad) * pull,
        y: SLING.y + Math.sin(rad) * pull * 0.55
      };
    }
    if (state.ball) return { x: state.ball.x, y: state.ball.y };
    // 待机：坐在弹弓叉口中间偏上
    return { x: SLING.x, y: SLING.y - 16 * U };
  }

  /** 仓鼠大小：待机时缩小以正好嵌进叉口，飞行/蓄力时与球同尺寸 */
  function hamsterScale() {
    return state.phase === 'idle' ? HAM_U * 0.86 : HAM_U;
  }

  function drawHamster(x, y, scale, rot) {
    var img = sprites.hamster;
    var s = scale == null ? HAM_U : scale;
    var dw = 16 * s, dh = 16 * s;

    ctx.save();
    ctx.translate(x, y);

    // 影子
    ctx.globalAlpha = 0.14;
    ctx.fillStyle = '#4a2c12';
    ctx.beginPath();
    ctx.ellipse(3, dh * 0.42, dw * 0.34, dh * 0.11, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;

    if (rot) ctx.rotate(rot);

    if (img) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      ctx.imageSmoothingEnabled = true;
    } else {
      ctx.fillStyle = '#e8a04a';
      ctx.beginPath();
      ctx.arc(0, 0, dw * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /* ======================================================================
   * 13. 蓄力指示
   * ==================================================================== */
  function drawChargeUI() {
    if (state.phase !== 'charge') return;

    var pos = hamsterPos();
    var cap = CFG.chargeCap(save.lv);
    var ratio = cap > 0 ? CFG.clamp(state.charge / cap, 0, 1) : 0;
    var v0 = CFG.launchSpeed(state.charge, save.lv);

    // 预测次数（按蓄力比例量化缓存，避免每帧跑整局模拟）
    var key = save.lv + ':' + Math.round(ratio * 200) + ':' +
      Math.round(state.aimAngle * 180 / Math.PI);
    if (key !== predCache.key) {
      predCache.key = key;
      predCache.value = Physics.predict(
        v0, CFG.decay(save.lv), W, H,
        state.aimAngle * 180 / Math.PI, pos.x, pos.y,
        CFG.gravity(save.lv)
      );
    }
    var pred = predCache.value;
    var pulse = 1 + Math.sin(state.time * 8) * 0.03;
    ctx.save();
    ctx.globalAlpha = 0.28 + ratio * 0.42;
    ctx.strokeStyle = ratio >= 0.999 ? '#ff6b6b' : '#e8892b';
    ctx.lineWidth = 3;
    ctx.setLineDash([9, 8]);
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, (26 + ratio * 20) * U * pulse, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // 瞄准虚线（朝发射方向，屏幕坐标 y 向下）
    ctx.save();
    ctx.globalAlpha = 0.32;
    ctx.strokeStyle = '#c9762a';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([7, 10]);
    ctx.beginPath();
    ctx.moveTo(pos.x, pos.y);
    ctx.lineTo(
      pos.x + Math.cos(state.aimAngle) * 260 * U,
      pos.y - Math.sin(state.aimAngle) * 260 * U
    );
    ctx.stroke();
    ctx.restore();

    // 蓄力条（跟随仓鼠；靠近顶部时翻到下方，避免跑出画面）
    var bw = 96 * U, bh = 9 * U;
    var bx = pos.x - bw / 2;
    var by = pos.y - 52 * U;
    if (by - 20 * U < 4) by = pos.y + 40 * U;      // 上方没空间就画在下面
    if (bx < 4) bx = 4;
    if (bx + bw > W - 4) bx = W - 4 - bw;
    ctx.save();
    ctx.globalAlpha = 0.92;
    ctx.fillStyle = 'rgba(255,252,244,.9)';
    roundRect(bx - 2, by - 2, bw + 4, bh + 4, 6 * U);
    ctx.fill();

    var grd = ctx.createLinearGradient(bx, 0, bx + bw, 0);
    if (ratio >= 0.999) {
      grd.addColorStop(0, '#ff8a5b');
      grd.addColorStop(1, '#ff4d6d');
    } else {
      grd.addColorStop(0, '#ffd166');
      grd.addColorStop(1, '#f0910f');
    }
    ctx.fillStyle = grd;
    roundRect(bx, by, Math.max(3, bw * ratio), bh, 4.5 * U);
    ctx.fill();
    ctx.restore();

    // 预测次数
    if (pred > 0) {
      ctx.save();
      ctx.globalAlpha = 0.85;
      ctx.font = '800 ' + Math.round(15 * U) + 'px "PingFang SC","Microsoft YaHei",system-ui,sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(80,48,18,.8)';
      ctx.fillText('≈ ' + CFG.fmtInt(pred) + ' 次', bx + bw / 2, by - 12 * U);
      ctx.restore();
    }
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /* ======================================================================
   * 14. 拖尾
   * ==================================================================== */
  function updateTrail() {
    if (state.phase !== 'fly' || !state.ball) { trail.length = 0; return; }
    var b = state.ball;
    trail.push(b.x, b.y);
    if (trail.length > TRAIL_MAX * 2) trail.splice(0, trail.length - TRAIL_MAX * 2);
  }

  function drawTrail() {
    if (trail.length < 4) return;
    var n = trail.length / 2;
    var lv = save.lv;
    // 等级越高拖尾越亮越粗，但设上限，避免高等级糊成一团
    var wMax = 8 + Math.min(lv, 6) * 1.3;

    for (var i = 0; i < n - 1; i++) {
      var t = i / (n - 1);
      ctx.globalAlpha = t * t * 0.8;
      ctx.strokeStyle = lv >= 7 ? 'rgba(255,138,80,1)' : 'rgba(240,160,60,1)';
      ctx.lineWidth = 1.5 + t * wMax;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(trail[i * 2], trail[i * 2 + 1]);
      ctx.lineTo(trail[i * 2 + 2], trail[i * 2 + 3]);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  /* ======================================================================
   * 15. 弹弓皮筋的松手动画
   * ==================================================================== */
  function snapBands() {
    var pos = hamsterPos();
    var f = forkTips();
    for (var i = 0; i < 2; i++) {
      var tip = i === 0 ? f.left : f.right;
      spawnParticles(tip.x, tip.y, 9, {
        colors: ['#ffd166', '#f0910f', '#fff3d8'],
        speed: 260, life: 0.42, size: 3.2, gravity: 260
      });
    }
    spawnRipple(pos.x, pos.y, 'rgba(255,200,110,', 70);
  }

  /* ======================================================================
   * 16. 游戏流程
   * ==================================================================== */
  function aimAngle() {
    // 方向由拖动决定（见 onMove），默认 55° 抛射角
    return state.aimAngle;
  }

  function resetRun() {
    state.phase = 'idle';
    state.ball = null;
    state.charge = 0;
    state.charging = false;
    state.hits.length = 0;
    state.runBounces = 0;
    state.runTime = 0;
    state.runMaxSpeed = 0;
    trail.length = 0;
    particles.length = 0;
    ripples.length = 0;
    floatingTexts.length = 0;
    state.aimAngle = 55 * Math.PI / 180;
    updateHud();
  }

  function startCharge() {
    if (state.phase === 'fly') return;
    if (state.phase === 'dead') return;
    state.phase = 'charge';
    state.charging = true;
    state.charge = 0;
    state.aimAngle = 55 * Math.PI / 180;
    trail.length = 0;
    if (ui.hint) ui.hint.classList.add('gone');
    if (SFX) SFX.chargeStart();
  }

  function updateCharge(dt) {
    if (!state.charging) return;
    var cap = CFG.chargeCap(save.lv);
    state.charge = Math.min(cap, state.charge + CFG.CHARGE_RATE * dt);
    state.aimAngle = aimAngle();
    if (SFX) SFX.chargeUpdate(cap > 0 ? state.charge / cap : 0);

    // 蓄满时的火花
    if (state.charge >= cap - 1e-6 && Math.random() < dt * 18) {
      var pos = hamsterPos();
      spawnParticles(pos.x, pos.y, 1, {
        colors: ['#ff6b6b', '#ffd166', '#fff'],
        speed: 150, life: 0.45, size: 2.6, gravity: 40
      });
    }
  }

  function releaseCharge() {
    if (!state.charging) return;
    state.charging = false;
    if (SFX) SFX.chargeStop();

    var c = Math.max(state.charge, CFG.MIN_CHARGE);
    var v0 = CFG.launchSpeed(c, save.lv);
    var rad = state.aimAngle;
    var pos = hamsterPos();

    state.ball = Physics.makeBall(
      pos.x, pos.y,
      Math.cos(rad) * v0, -Math.sin(rad) * v0,
      {
        r: BALL_R,
        decay: CFG.decay(save.lv),
        lambda: CFG.DRAG,
        gravity: CFG.gravity(save.lv),
        vStop: CFG.V_STOP,
        w: W, h: H
      }
    );

    state.phase = 'fly';
    state.charge = 0;
    state.runBounces = 0;
    state.runTime = 0;
    state.runMaxSpeed = v0;
    trail.length = 0;

    snapBands();
    if (SFX) SFX.launch(CFG.clamp(c / Math.max(0.001, CFG.chargeCap(save.lv)), 0, 1));
    updateHud();
  }

  var pendingHits = [];

  function updateFly(dt) {
    var b = state.ball;
    if (!b) return;

    pendingHits.length = 0;
    Physics.stepBall(b, dt, pendingHits);

    // 撞墙处理
    for (var i = 0; i < pendingHits.length; i++) {
      var h = pendingHits[i];
      onBounce(h);
    }

    updateTrail();

    if (b.v0 > state.runMaxSpeed) state.runMaxSpeed = b.v0;
    state.runTime = b.time;

    if (b.dead) {
      b.x = CFG.clamp(b.x, b.r, W - b.r);
      b.y = CFG.clamp(b.y, b.r, H - b.r);
      explode();
    }
    updateHud();
  }

  function onBounce(h) {
    var b = state.ball;
    state.runBounces++;
    state.hits.push(h);

    var power = CFG.clamp(h.speed / Math.max(1, state.runMaxSpeed), 0, 1);
    var lv = save.lv;

    // 音效
    if (SFX) SFX.bounce(power);

    // 粒子
    var colors = ['#ffd166', '#ffb03a', '#fff0c8'];
    if (lv >= 6) colors = ['#ff8a5b', '#ffd166', '#fff'];
    spawnParticles(h.x, h.y, 6 + Math.round(power * 7), {
      dir: h.side === 'left' ? 0 : h.side === 'right' ? Math.PI : h.side === 'top' ? Math.PI / 2 : -Math.PI / 2,
      spread: Math.PI * 0.85,
      colors: colors,
      speed: 180 + power * 260,
      life: 0.42, size: 3.4, gravity: 340
    });

    // 涟漪（高频反弹时限流，避免画面糊成一片）
    if (power > 0.22 || state.runBounces % 3 === 0) {
      spawnRipple(h.x, h.y, 'rgba(255,190,90,', 46 + power * 60);
    }

    // 屏幕震动
    state.shake = Math.min(16, state.shake + 2 + power * 7);

    // 每 25 次飘一次字
    if (state.runBounces % 25 === 0) {
      spawnText(h.x, h.y - 30, '×' + state.runBounces, '#ff8a3d');
    }
  }

  function explode() {
    var b = state.ball;
    state.phase = 'dead';

    if (SFX) SFX.explode();

    spawnParticles(b.x, b.y, 60, {
      colors: ['#ff6b6b', '#ffd166', '#ff9f1c', '#fff3d8', '#e85d3d'],
      speed: 420, life: 0.95, size: 6.5, gravity: 620, shape: 'star'
    });
    spawnParticles(b.x, b.y, 30, {
      colors: ['#fff', '#ffe9c0'],
      speed: 220, life: 0.7, size: 9, gravity: 120
    });
    spawnRipple(b.x, b.y, 'rgba(255,120,80,', 190);
    spawnRipple(b.x, b.y, 'rgba(255,200,120,', 130);

    state.shake = 22;

    // 结算：撞墙 1 次 = 计 10 次反弹
    var earned = state.runBounces * CFG.BOUNCE_VALUE;
    save.total += earned;
    save.runs++;
    if (state.runBounces > save.best) save.best = state.runBounces;
    persist();

    showOver(earned);
    updateHud();
  }

  /* ======================================================================
   * 17. 结束界面
   * ==================================================================== */
  function showOver(earned) {
    ui.overBounces.textContent = CFG.fmtInt(state.runBounces);
    ui.overTime.textContent = state.runTime.toFixed(1);
    ui.overHits.textContent = CFG.fmtInt(state.runBounces);
    ui.overEarn.textContent = CFG.fmt(earned);
    ui.over.classList.remove('hidden');
    updatePanel();
  }

  function hideOver() {
    ui.over.classList.add('hidden');
  }

  /* ======================================================================
   * 18. 升级 / 面板
   * ==================================================================== */
  function canUpgrade() {
    return save.lv < CFG.MAXLV && save.total >= CFG.costTo(save.lv);
  }

  function doUpgrade() {
    if (save.lv >= CFG.MAXLV) return;
    var cost = CFG.costTo(save.lv);
    if (save.total < cost) {
      if (SFX) SFX.error();
      toast('还差 ' + CFG.fmt(cost - save.total) + ' 次反弹');
      return;
    }
    save.total -= cost;
    save.lv++;
    persist();
    if (SFX) SFX.upgrade();

    // 升级特效
    spawnParticles(SLING.x, SLING.y - 60, 34, {
      colors: ['#ffd166', '#7ee08a', '#fff', '#a8e6b8'],
      speed: 320, life: 0.9, size: 5, gravity: 420, shape: 'star'
    });
    spawnRipple(SLING.x, SLING.y - 60, 'rgba(140,230,160,', 150);
    toast('升级成功 · ' + CFG.lvName(save.lv));

    updatePanel();
    updateHud();
    renderLadder();
  }

  function updatePanel() {
    var lv = save.lv;
    ui.balance.textContent = CFG.fmt(save.total);
    ui.curLv.textContent = 'Lv.' + lv;
    ui.curName.textContent = CFG.lvName(lv);

    ui.stCharge.textContent = CFG.chargeTime(lv).toFixed(2) + 's';
    ui.stChargeD.textContent = '上限 ' + Math.round(CFG.chargeCap(lv) * 100) + '%';

    ui.stBounce.textContent = '×' + CFG.BOUNCE_VALUE;
    ui.stBounceD.textContent = '衰减 ' + (CFG.decay(lv) * 100).toFixed(2) + '%';

    ui.stSpeed.textContent = CFG.fmtInt(Math.round(CFG.maxSpeed(lv)));
    ui.stSpeedD.textContent = 'px/s 满蓄';

    if (lv >= CFG.MAXLV) {
      ui.upBtn.disabled = true;
      ui.upBtn.classList.add('max');
      ui.upMain.textContent = '已达最高等级';
      ui.upCost.textContent = '究极仓鼠';
    } else {
      var cost = CFG.costTo(lv);
      ui.upBtn.classList.remove('max');
      ui.upMain.textContent = '升级到 Lv.' + (lv + 1);
      ui.upCost.textContent = CFG.fmt(cost) + ' 次反弹';
      ui.upBtn.disabled = save.total < cost;
    }
    ui.soundBtn.textContent = save.sound ? '🔊 音效开' : '🔇 音效关';
  }

  function renderLadder() {
    var html = '';
    for (var lv = 1; lv <= CFG.MAXLV; lv++) {
      var cls = 'rung';
      if (lv < save.lv) cls += ' done';
      else if (lv === save.lv) cls += ' now';
      else cls += ' locked';
      var need = lv === 1 ? '起点' : '需 ' + CFG.fmt(CFG.COSTS[lv - 2]) + ' 次';
      html += '<div class="' + cls + '">' +
        '<span class="r-lv">Lv' + lv + '</span>' +
        '<span class="r-name">' + CFG.lvName(lv) + '</span>' +
        '<span class="r-need">' + need + '</span>' +
        '</div>';
    }
    ui.ladder.innerHTML = html;
  }

  function updateHud() {
    ui.total.textContent = CFG.fmt(save.total);
    ui.lv.textContent = save.lv;
    ui.run.textContent = state.phase === 'fly' || state.phase === 'dead'
      ? String(state.runBounces)
      : '0';
    if (state.phase === 'fly') ui.runChip.classList.remove('dim');
    else ui.runChip.classList.add('dim');
  }

  var toastTimer = 0;
  function toast(msg) {
    ui.toast.textContent = msg;
    ui.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      ui.toast.classList.remove('show');
    }, 1600);
  }

  /* ======================================================================
   * 19. 主循环
   * ==================================================================== */
  function frame(ts) {
    requestAnimationFrame(frame);

    if (!state.lastTs) state.lastTs = ts;
    var dt = (ts - state.lastTs) / 1000;
    state.lastTs = ts;
    if (dt > 0.06) dt = 0.06;          // 切标签页回来不要跳帧
    if (dt <= 0) return;
    state.time += dt;

    /* ---- 更新 ---- */
    if (state.phase === 'charge') updateCharge(dt);
    if (state.phase === 'fly') updateFly(dt);

    updateParticles(dt);
    updateRipples(dt);
    updateTexts(dt);

    if (state.shake > 0) state.shake = Math.max(0, state.shake - dt * 46);

    /* ---- 渲染 ---- */
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.clearRect(0, 0, stageW, stageH);

    ctx.save();

    var sh = state.shake;
    if (sh > 0.3) {
      ctx.translate((Math.random() - 0.5) * sh, (Math.random() - 0.5) * sh);
    }

    drawBackground();
    drawTrail();

    var hp = hamsterPos();
    if (state.phase === 'charge' || state.phase === 'idle') {
      drawBands(hp.x, hp.y);
    }

    drawSlingshot();
    drawRipples();
    drawParticles();

    if (state.phase === 'dead' && state.ball) {
      // 爆炸后残影
      ctx.globalAlpha = 0.35;
      drawHamster(state.ball.x, state.ball.y, HAM_U * 1.15, 0);
      ctx.globalAlpha = 1;
    } else if (state.phase === 'fly' && state.ball) {
      drawHamster(hp.x, hp.y, HAM_U, 0);
    } else {
      // 蓄力/待机：待机时轻微上下浮动
      var bob = state.phase === 'idle' ? Math.sin(state.time * 2.4) * 2.0 * U : 0;
      drawHamster(hp.x, hp.y + bob, hamsterScale(), 0);
    }

    drawChargeUI();
    drawTexts();
    drawFrame();

    ctx.restore();
  }

  /* ======================================================================
   * 20. 输入
   * ==================================================================== */
  var pointerId = null;
  var pointerPos = { x: 0, y: 0 };

  function localPoint(e) {
    var r = canvas.getBoundingClientRect();
    return screenToWorld(e.clientX - r.left, e.clientY - r.top);
  }

  /**
   * 由鼠标/手指位置算出「发射方向」：360° 任意方向都能发射。
   * 拖动方向的反向就是发射方向，所以往地面拖 → 朝上射，
   * 往天上拖 → 直接往地面射（仓鼠会砸到地面再弹起来）。
   */
  function aimFromPoint(p) {
    var dx = p.x - SLING.x;
    var dy = p.y - SLING.y;
    if (Math.abs(dx) + Math.abs(dy) < 8 * U) return null;
    // 发射向量 = 拖动向量的反向（屏幕坐标 y 向下）
    var ax = -dx, ay = -dy;
    // atan2 用屏幕坐标算出的角度，取负号换算成「数学角度」
    return Math.atan2(-ay, ax);
  }

  function onDown(e) {
    if (pointerId !== null) return;
    if (state.phase === 'fly' || state.phase === 'dead') return;
    // 点在仓鼠附近或空白处都能起手
    pointerId = e.pointerId;
    pointerPos = localPoint(e);
    canvas.classList.add('dragging');
    canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
    hideOver();
    startCharge();
    if (SFX) SFX.init();
    if (e.cancelable) e.preventDefault();
  }

  function onMove(e) {
    if (pointerId === null || e.pointerId !== pointerId) return;
    pointerPos = localPoint(e);
    var a = aimFromPoint(pointerPos);
    if (a != null && state.phase === 'charge') state.aimAngle = a;
  }

  function onUp(e) {
    if (pointerId === null) return;
    if (e && e.pointerId !== pointerId) return;
    pointerId = null;
    canvas.classList.remove('dragging');
    if (state.phase === 'charge') releaseCharge();
  }

  /* ======================================================================
   * 21. 绑定
   * ==================================================================== */
  var panelOpen = true;

  /** 窄屏（≤900px）时面板是覆盖式抽屉，默认收起，避免挡住整个游戏区 */
  function isNarrow() { return window.innerWidth <= 900; }

  function setPanelOpen(open) {
    panelOpen = open;
    var app = $('app');
    if (open) app.classList.remove('panel-hidden');
    else app.classList.add('panel-hidden');
    // 等 CSS 过渡结束再重算画布尺寸，避免世界坐标抖动
    clearTimeout(setPanelOpen._t);
    setPanelOpen._t = setTimeout(function () {
      resize();
      buildBg();
    }, 360);
  }

  function bindUI() {
    ui.upBtn.addEventListener('click', function () {
      if (SFX) SFX.click();
      doUpgrade();
    });

    $('btn-again').addEventListener('click', function () {
      if (SFX) SFX.click();
      hideOver();
      resetRun();
    });

    $('btn-menu').addEventListener('click', function () {
      if (SFX) SFX.click();
      hideOver();
      resetRun();
      setPanelOpen(true);
      updatePanel();
    });

    $('btn-collapse').addEventListener('click', function () {
      if (SFX) SFX.click();
      setPanelOpen(false);
    });

    $('btn-panel').addEventListener('click', function () {
      if (SFX) SFX.click();
      setPanelOpen(!panelOpen);
      updatePanel();
    });

    ui.soundBtn.addEventListener('click', function () {
      save.sound = !save.sound;
      persist();
      if (SFX) {
        SFX.setEnabled(save.sound);
        if (save.sound) SFX.click();
      }
      updatePanel();
    });

    $('btn-reset').addEventListener('click', function () {
      if (!confirm('确定要清空存档吗？所有反弹次数和等级都会消失。')) return;
      save.total = 0; save.lv = 1; save.best = 0; save.runs = 0;
      persist();
      resetRun();
      updatePanel();
      renderLadder();
      updateHud();
      toast('存档已重置');
    });

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);

    var wasNarrow = isNarrow();
    window.addEventListener('resize', function () {
      resize();
      buildBg();
      // 从宽屏缩到窄屏时自动收起面板（窄屏是覆盖式抽屉，展开会挡住游戏）
      var nowNarrow = isNarrow();
      if (nowNarrow !== wasNarrow) {
        wasNarrow = nowNarrow;
        setPanelOpen(!nowNarrow);
      }
    });

    // 首次进入：窄屏默认收起面板，宽屏默认展开
    setPanelOpen(!isNarrow());

    window.addEventListener('keydown', function (e) {
      if (e.code === 'Space') {
        e.preventDefault();
        if (state.phase === 'idle' || state.phase === 'charge') {
          if (state.phase === 'idle') { hideOver(); startCharge(); }
        }
      }
    });

    window.addEventListener('keyup', function (e) {
      if (e.code === 'Space') {
        e.preventDefault();
        if (state.phase === 'charge') releaseCharge();
      }
    });
  }

  /* ======================================================================
   * 22. 启动
   * ==================================================================== */
  function boot() {
    loadSave();

    loadSprite('hamster', 'assets/hamster.png',
      window.SPRITE_DATA && window.SPRITE_DATA.hamster);
    loadSprite('slingshot', 'assets/slingshot.png',
      window.SPRITE_DATA && window.SPRITE_DATA.slingshot);

    resize();
    buildBg();

    if (SFX) {
      SFX.setEnabled(save.sound);
    }

    resetRun();
    updatePanel();
    renderLadder();
    updateHud();
    bindUI();

    requestAnimationFrame(frame);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  // 调试用
  window.__game = {
    state: state, save: save, CFG: CFG, Physics: Physics,
    get W() { return W; }, get H() { return H; },
    get sling() { return SLING; }, get U() { return U; },
    get ballR() { return BALL_R; },
    resetRun: resetRun, explode: explode, showOver: showOver,
    updatePanel: updatePanel, renderLadder: renderLadder, updateHud: updateHud,
    forkTips: forkTips, hamsterPos: hamsterPos, setPanelOpen: setPanelOpen
  };
})();

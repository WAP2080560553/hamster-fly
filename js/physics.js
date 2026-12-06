/* ===========================================================
 *  让仓鼠飞 · 物理内核（重力抛体 + 四面反弹，可在 Node 中运行）
 *
 *  规则：
 *   1) 仓鼠受重力影响，飞出去后划出抛物线，逐渐掉回地面
 *   2) 碰到左/右/上/下任意一面就反弹，速度 × (1 - decay)
 *      decay 由「反弹」等级决定，Lv.9 只有 Lv.1 的 1%
 *   3) 撞地面时额外损失垂直速度（GROUND_BOUNCE），
 *      所以越弹越低，最后贴地滑行
 *   4) 空气阻力让水平速度持续衰减
 *   5) 彻底停下（贴地且速度低于阈值一段时间）才自爆
 * =========================================================== */
(function (root) {
  'use strict';

  var CFG = root.CFG;
  if (!CFG && typeof require === 'function') CFG = require('./config.js');

  function speedOf(b) { return Math.sqrt(b.vx * b.vx + b.vy * b.vy); }

  function makeBall(x, y, vx, vy, p) {
    return {
      x: x, y: y, vx: vx, vy: vy,
      r: p.r,
      v0: Math.sqrt(vx * vx + vy * vy),
      decay: p.decay,
      lambda: p.lambda,
      gravity: p.gravity != null ? p.gravity : CFG.GRAVITY[0],
      groundBounce: p.groundBounce != null ? p.groundBounce : CFG.GROUND_BOUNCE,
      vStop: p.vStop,
      w: p.w, h: p.h,
      bounces: 0,
      time: 0,
      dist: 0,
      restTime: 0,       // 速度低于阈值已持续多久
      grounded: false,   // 已贴地滑行
      dead: false,
      trail: []
    };
  }

  /**
   * 推进 dt 秒。hits 收集撞墙事件 {side,x,y,speed}。
   * 按当前速度自适应切子步，保证高速也不穿墙。
   */
  function stepBall(b, dt, hits) {
    hits = hits || [];
    if (b.dead) return hits;
    if (dt > 0.05) dt = 0.05;

    b.trail.length = 0;
    b.trail.push(b.x, b.y);

    var sp = speedOf(b);
    var steps = Math.max(1, Math.ceil((sp * dt) / (b.r * 0.7)));
    if (steps > 400) steps = 400;
    var h = dt / steps;

    for (var i = 0; i < steps && !b.dead; i++) {
      // ---- 重力（贴地时不再下坠）----
      if (!b.grounded) b.vy += b.gravity * h;

      // ---- 位移 ----
      var ox = b.x, oy = b.y;
      b.x += b.vx * h;
      b.y += b.vy * h;
      b.dist += Math.sqrt((b.x - ox) * (b.x - ox) + (b.y - oy) * (b.y - oy));

      // ---- 左右墙 ----
      var side = null;
      if (b.x - b.r < 0) {
        b.x = b.r + (b.r - b.x); b.vx = -b.vx; side = 'left';
      } else if (b.x + b.r > b.w) {
        b.x = (b.w - b.r) - (b.x + b.r - b.w); b.vx = -b.vx; side = 'right';
      }

      // ---- 天花板 ----
      if (b.y - b.r < 0) {
        b.y = b.r + (b.r - b.y); b.vy = -b.vy; side = side || 'top';
      }

      // ---- 地面：额外损失垂直速度，越弹越低 ----
      var hitGround = false;
      if (b.y + b.r > b.h) {
        b.y = (b.h - b.r) - (b.y + b.r - b.h);
        b.vy = -b.vy * b.groundBounce;
        if (Math.abs(b.vy) < CFG.GROUND_STOP_V) {
          b.vy = 0;
          b.grounded = true;      // 贴地滑行
          b.y = b.h - b.r;
        }
        side = side || 'bottom';
        hitGround = true;
      }

      if (side) {
        b.bounces++;
        var k = 1 - b.decay;
        b.vx *= k;
        if (!hitGround) b.vy *= k;
        hits.push({ side: side, x: b.x, y: b.y, speed: speedOf(b) });
        if (b.bounces >= CFG.MAX_BOUNCES) { b.dead = true; break; }
      }

      // ---- 空气阻力 ----
      var f = Math.exp(-b.lambda * h);
      b.vx *= f;
      b.vy *= f;

      // 贴地后加一点地面摩擦，让它稳稳停下
      if (b.grounded) b.vx *= Math.exp(-CFG.GROUND_FRICTION * h);

      b.time += h;

      // ---- 静止判定：彻底没速度才自爆 ----
      if (speedOf(b) < b.vStop) b.restTime += h;
      else b.restTime = 0;
      if (b.restTime >= CFG.REST_SEC) { b.dead = true; break; }
    }

    if (!b.dead && b.time >= CFG.MAX_RUN_SEC) b.dead = true;
    b.trail.push(b.x, b.y);
    return hits;
  }

  /** 整局跑完（调参 / 预估用） */
  function simulate(o) {
    var b = makeBall(o.x, o.y, o.vx, o.vy, {
      r: o.r || CFG.BALL_R,
      decay: o.decay,
      lambda: o.lambda != null ? o.lambda : CFG.DRAG,
      gravity: o.gravity,
      groundBounce: o.groundBounce,
      vStop: o.vStop != null ? o.vStop : CFG.V_STOP,
      w: o.w, h: o.h
    });
    var dt = o.dt || 1 / 60, guard = 0;
    var cap = Math.ceil((o.maxSec || CFG.MAX_RUN_SEC) / dt) + 2;
    while (!b.dead && guard++ < cap) stepBall(b, dt);
    return {
      bounces: b.bounces,
      seconds: b.time,
      dist: b.dist,
      v0: b.v0,
      dead: b.dead
    };
  }

  /** 预估反弹次数（蓄力时显示）：直接跑一次模拟，与真实结果完全一致 */
  function predict(v0, decay, w, h, angleDeg, sx, sy, gravity) {
    w = w || 1280; h = h || 720;
    if (v0 <= CFG.V_STOP) return 0;
    var rad = ((angleDeg == null ? 58 : angleDeg) * Math.PI) / 180;
    var r = simulate({
      x: sx == null ? 210 : sx,
      y: sy == null ? h - 135 : sy,
      vx: Math.cos(rad) * v0, vy: -Math.sin(rad) * v0,
      w: w, h: h, decay: decay,
      lambda: CFG.DRAG,
      gravity: gravity != null ? gravity : CFG.GRAVITY[0],
      vStop: CFG.V_STOP,
      dt: 1 / 60                      // 与游戏主循环一致
    });
    return Math.max(1, r.bounces);
  }

  root.Physics = {
    makeBall: makeBall,
    stepBall: stepBall,
    speedOf: speedOf,
    simulate: simulate,
    predict: predict
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Physics;
})(typeof globalThis !== 'undefined' ? globalThis : this);

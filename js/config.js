/* ===========================================================
 *  让仓鼠飞 · 数值配置
 *  数组索引 0 = Lv.1，索引 8 = Lv.9
 *
 *  ── 三项可升级 ──────────────────────────────────────
 *  1) 蓄力时间：按住蓄力，蓄力值以 CHARGE_RATE/秒 累积，
 *     上限 CHARGE_CAP[lv]。等级越高，能蓄得越满（也越久）。
 *  2) 反弹次数：每撞一次墙，速度 ×(1 - DECAY[lv])。
 *     Lv.9 的衰减只有 Lv.1 的 1%（0.003 / 0.30）。
 *  3) 飞行速度：初速 = V_MIN × (V_REF/V_MIN)^c × SPEED_MULT[lv]。
 * =========================================================== */
(function (root) {
  'use strict';

  var MAXLV = 9;

  /* ---------- 1. 蓄力 ---------- */
  var CHARGE_RATE = 0.42;                       // 蓄力速度（1.0 = 满力）
  var CHARGE_CAP = [0.500, 0.5625, 0.625, 0.6875, 0.750, 0.8125, 0.875, 0.9375, 1.000];
  var CHARGE_TIME = CHARGE_CAP.map(function (c) { return c / CHARGE_RATE; });

  /* ---------- 3. 飞行速度 ---------- */
  var V_MIN = 1420;                             // 蓄力 0 时的初速
  var V_REF = 11440;                            // 蓄力 1.0 的基准初速（再乘 SPEED_MULT）
  var SPEED_MULT = [1.000, 1.300, 1.690, 2.197, 2.856, 3.713, 4.827, 6.275, 8.157];

  /* ---------- 2. 反弹 ---------- */
  var DECAY = [0.30000, 0.16870, 0.09487, 0.05335, 0.03000, 0.01687, 0.00949, 0.00533, 0.00300];

  /* ---------- 重力：等级越高，仓鼠越"轻"，滞空越久 ----------
   * 固定重力会让「蓄力越久弹得越多」的增益被压到 1.3 倍以内，
   * 因为滞空时间主要由起跳高度决定。让重力随等级递减，
   * 蓄力与升级两条线才都能拉出明显的反弹增长。 */
  var GRAVITY_TOP = 900;                        // Lv1 的重力
  var GRAVITY_LOW = 315;                        // Lv9 的重力
  var GRAVITY = [];
  for (var gi = 0; gi < MAXLV; gi++) {
    GRAVITY.push(GRAVITY_TOP * Math.pow(GRAVITY_LOW / GRAVITY_TOP, gi / (MAXLV - 1)));
  }

  var CFG = {
    MAXLV: MAXLV,

    CHARGE_RATE: CHARGE_RATE,
    CHARGE_CAP: CHARGE_CAP,
    CHARGE_TIME: CHARGE_TIME,

    V_MIN: V_MIN,
    V_REF: V_REF,
    SPEED_MULT: SPEED_MULT,

    DECAY: DECAY,
    DRAG: 0.20,                                  // 空气阻力系数 λ
    GRAVITY: GRAVITY,                            // 重力加速度（按等级递减）
    GROUND_BOUNCE: 0.72,                         // 落地时垂直速度保留比例（越弹越低）
    GROUND_STOP_V: 130,                          // 垂直速度低于此值 → 贴地滑行
    GROUND_FRICTION: 2.6,                        // 贴地后的地面摩擦
    V_STOP: 110,                                 // 低于此速度开始「快要停了」
    REST_SEC: 0.30,                              // 持续低于 vStop 多久 → 自爆

    /* ---------- 计分：每次撞墙计入的反弹次数 ---------- */
    BOUNCE_VALUE: 10,

    /* ---------- 升级花费 ----------
     * 一次撞墙计 10 次。花费跟着「一局能拿多少」走，
     * 每级约 3 局满蓄即可升级，后期依然是越升越吃力。 */
    COSTS: [400, 500, 650, 900, 1300, 1800, 2600, 3800],

    /* ---------- 物理 / 手感 ---------- */
    BALL_R: 20,
    MAX_BOUNCES: 4000,
    MAX_RUN_SEC: 45,
    PULL_MAX: 168,                               // 拉满时仓鼠离弹弓叉口的距离（px）
    MIN_CHARGE: 0.05,                            // 松手最小蓄力，避免「点了没反应」

    LV_NAME: [
      '新手仓鼠', '见习仓鼠', '熟练仓鼠', '精锐仓鼠', '弹跳大师',
      '弹弓宗师', '音速仓鼠', '超音速仓鼠', '究极仓鼠'
    ]
  };

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function idx(lv) { return clamp((lv | 0) - 1, 0, MAXLV - 1); }

  CFG.clamp = clamp;
  CFG.idx = idx;

  CFG.chargeCap = function (lv) { return CHARGE_CAP[idx(lv)]; };
  CFG.chargeTime = function (lv) { return CHARGE_TIME[idx(lv)]; };
  CFG.decay = function (lv) { return DECAY[idx(lv)]; };
  CFG.gravity = function (lv) { return GRAVITY[idx(lv)]; };
  CFG.speedMult = function (lv) { return SPEED_MULT[idx(lv)]; };
  /** 每次撞墙计入的反弹次数（固定 10 次） */
  CFG.bounceValue = function () { return CFG.BOUNCE_VALUE; };
  CFG.lvName = function (lv) { return CFG.LV_NAME[idx(lv)]; };

  /** 蓄力 c ∈ [0,1] → 初速（指数映射 × 速度倍率） */
  CFG.launchSpeed = function (c, lv) {
    var u = clamp(c, 0, 1);
    return V_MIN * Math.pow(V_REF / V_MIN, u) * CFG.speedMult(lv);
  };

  /** 满蓄时的初速（展示用） */
  CFG.maxSpeed = function (lv) { return CFG.launchSpeed(CFG.chargeCap(lv), lv); };

  CFG.costTo = function (lv) {
    if (lv >= MAXLV) return Infinity;
    return CFG.COSTS[idx(lv)];
  };

  /* ---------- 数字格式化：1.2万 / 3.4亿 / 5.6万亿 ---------- */
  function trim(s) { return s.replace(/\.0+$/, '').replace(/(\.\d)0$/, '$1'); }
  function unit(v) {
    return trim(v >= 100 ? String(Math.floor(v)) : v.toFixed(v < 10 ? 2 : 1));
  }

  CFG.fmt = function (n) {
    n = Math.floor(n);
    if (!isFinite(n)) return '∞';
    if (n < 0) return '-' + CFG.fmt(-n);
    if (n < 1e4) return String(n);
    if (n < 1e8) return unit(n / 1e4) + '万';
    if (n < 1e12) return unit(n / 1e8) + '亿';
    if (n < 1e16) return unit(n / 1e12) + '万亿';
    return n.toExponential(2).replace('e+', 'e');
  };

  CFG.fmtInt = function (n) {
    return Math.floor(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  };

  root.CFG = CFG;
  if (typeof module !== 'undefined' && module.exports) module.exports = CFG;
})(typeof globalThis !== 'undefined' ? globalThis : this);

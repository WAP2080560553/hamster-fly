# 让仓鼠飞 · Hamster Fly

一只萌萌的小仓鼠趴在弹弓上，拉满弓弦松手——它就会像弹珠一样在网页边缘疯狂弹跳。
蓄力越久，反弹次数越多；每撞一次墙速度衰减一点点，重力会把它慢慢拉回地面，速度耗尽时仓鼠自爆，结算这一局弹了多少次。

🎮 **在线试玩**：<https://wap2080560553.github.io/hamster-fly/>

纯前端、零依赖、双击 `index.html` 即可玩。

## 许可证

本项目的源代码以 **GNU Lesser General Public License v3.0（LGPL-3.0）** 授权发布，
完整条款见 [LICENSE](LICENSE)（LGPL-3.0 内含 GPL-3.0 条款）。

```
让仓鼠飞 · Hamster Fly
Copyright (C) 2026 WAP2080560553

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Lesser General Public License as published
by the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU Lesser General Public License for more details.

You should have received a copy of the GNU Lesser General Public License
along with this program.  If not, see <https://www.gnu.org/licenses/>.
```

> **素材与代码分开授权**：游戏内的两张像素精灵（弹弓、仓鼠）均为 **CC0**，不属于本项目代码，
> LGPL-3.0 不覆盖它们；素材来源与授权详见 [CREDITS.md](CREDITS.md)。
> 面板上那个仓鼠头像来自 OpenMoji（**CC BY-SA 4.0**），同样独立于 LGPL。
> 撞墙萌音使用了 1 项 **CC-BY 3.0** 音频素材（作者 bart），**必须在游戏内保留署名** —— 页脚已有对应文字，请勿删除。

---

## 怎么玩

| 操作 | 说明 |
|---|---|
| **按住仓鼠拖动** | 拉弓蓄力，拖得越远蓄力越多；360° 任意方向都能发射 |
| **松手** | 发射 |
| **空格键** | 也能蓄力 / 发射（方向为上次瞄准角度） |
| 面板上的 **升级** 按钮 | 花反弹次数升级三项属性 |
| 面板上的 **☰ / ✕** | 收起 / 展开右侧面板（手机上变为抽屉） |

### 360° 全方向发射

拖动方向的反向就是发射方向，**没有角度限制**：

| 拖动方向 | 发射方向 | 效果 |
|---|---|---|
| 往左下拖 | 右上 45° | 标准抛射 |
| 往正下方拖 | 正上方 90° | 垂直起跳，左右基本不移动 |
| 往正上方拖 | 正下方 -90° | 直接砸向地面，撞地反弹后再弹到天花板 |
| 往右上拖 | 左下 -135° | 朝左下斜射 |
| 往正右方拖 | 正左方 180° | 水平向左贴地滑射 |

往地面射也完全有效：仓鼠先砸到地面，被地面弹起后冲向天花板，然后继续在四面之间弹跳，最后动能耗尽才自爆。

蓄力时仓鼠头顶会显示预测反弹次数，方便判断这一发值不值。

---

## 撞墙萌音

仓鼠每撞一次墙都会「吱」一声，用的是**真实录音采样**，不是合成音。三个变体随机轮换，
音高随撞击强度升高（`rate = (0.94 + i × 0.18) × 随机抖动`），越猛的撞击叫得越尖：

| 变体 | 音色 | 时长 | 来源 |
|---|---|---|---|
| `hit1` | 真仓鼠吱叫 | 130ms | Freesound #815243（lusania，CC0） |
| `hit2` | 橡皮玩具 squeak | 218ms | Squeak toy sounds（bart，CC0） |
| `hit3` | 萌系「嗷呜」 | 114ms | 24 cute fighting voices（bart，**CC-BY 3.0**） |

采样以 base64 内嵌在 `js/sfx-data.js`（22050Hz 单声道，三个合计约 31KB，gzip 后更小），
**不额外发请求、无跨域问题**，双击 `index.html` 也能出声。

### 为什么需要限流

满蓄 Lv9 时，一局会撞墙 **203 次**，间隔中位数只有 **33ms**（p10 = 17ms）。而采样长达 94–218ms，
若沿用原来合成音的 18ms 限流，会同时叠十几层、削顶并糊成一片嗡鸣。所以：

- `HIT_MIN_MS = 62` —— 采样最小间隔，避免重叠
- `HIT_MAX_VOICES = 4` —— 同时最多 4 层，超出直接丢弃（不排队）

压测结果：Lv9 的 143 次撞击 → 播放 69 次采样、0 次回退、并发峰值 3 层（未触顶）。

### 采样加载失败时

`decodeAudioData` 任一失败就整体回退到原来的噪声合成音（`bncGain` / `bncFilt` 总线），
不会出现「一半采样一半噪声」的混杂。可用 `SFX.__debug()` 查看当前状态：

```js
SFX.__debug()
// { ready: true, variants: 3, durations: [...], voices: 0,
//   stats: { sample: 69, fallback: 0, throttled: 0 }, ... }
```

---

## 三项升级（1 → 9 级）

| 属性 | 作用 | Lv1 → Lv9 |
|---|---|---|
| **蓄力时间** | 蓄力上限提高，满蓄初速更高 | 1.19s → 2.38s |
| **反弹次数** | 每次撞墙的速度衰减率下降 | 衰减 30% → 0.3%（恰好 1/100） |
| **飞行速度** | 所有蓄力档位的初速整体放大 | 4,030 → 93,316 px/s |

- 蓄力到初速是**指数映射**：`v = V_MIN * (V_REF/V_MIN)^u * speedMult(lv)`，`u` 为蓄力比例。
- 反弹衰减是**指数衰减**：每撞一次墙 `v *= (1 - decay)`，另外叠加连续空气阻力 `v *= e^(-λt)`，`λ = 0.20`。
- 重力让仓鼠划出抛物线、逐渐掉回地面（见下节），等级越高重力越弱、滞空越久。
- **每次撞墙计 10 次反弹**，所以界面上「撞墙 11 次」= 计入 110 次。

### 数值表（1280×720、58° 发射角实测）

| 等级 | 重力 | 蓄满耗时 | 满蓄初速 | 25% 蓄力 | 50% | 75% | 满蓄撞墙 | 局时长 | 计入次数 | 升级花费 |
|---|---|---|---|---|---|---|---|---|---|---|
| Lv1 | 900 | 1.19s | 4,030 | 8 | 9 | 9 | **10** | 6.5s | 100 | — |
| Lv2 | 789 | 1.34s | 5,969 | 10 | 11 | 12 | **14** | 7.2s | 140 | 400 |
| Lv3 | 692 | 1.49s | 8,841 | 12 | 15 | 16 | **19** | 8.2s | 190 | 500 |
| Lv4 | 607 | 1.64s | 13,094 | 15 | 18 | 22 | **25** | 9.2s | 250 | 650 |
| Lv5 | 532 | 1.79s | 19,393 | 19 | 24 | 30 | **37** | 10.3s | 370 | 900 |
| Lv6 | 467 | 1.93s | 28,724 | 25 | 32 | 39 | **51** | 10.3s | 510 | 1300 |
| Lv7 | 410 | 2.08s | 42,544 | 33 | 43 | 57 | **75** | 11.5s | 750 | 2600 |
| Lv8 | 359 | 2.23s | 63,010 | 42 | 58 | 80 | **109** | 11.3s | 1090 | 3800 |
| Lv9 | 315 | 2.38s | 93,316 | 54 | 78 | 112 | **164** | 12.8s | 1640 | — |

- 每一级大约需要 **3.5 局满蓄** 才能攒够，从 Lv1 升到 Lv9 全程约 **29 局**。
- 单局 6.5~12.8 秒，不会出现「一局弹到天荒地老」。
- 蓄力增益：Lv1 是 1.3 倍，Lv9 是 3 倍（重力越弱，蓄力越值钱）。

重新生成这张表：`node tools/eval.js`

### 全方向发射实测

11 个角度各真发一局，全部都能正常弹跳收尾：

| 发射角 | 撞墙 | 撞地 | 撞顶 | 撞左右 | 时长 |
|---|---|---|---|---|---|
| 90°（正上） | 10 | 8 | 2 | 0 | 7.0s |
| 45° | 11 | 7 | 1 | 3 | 6.5s |
| 0°（水平） | 6 | 3 | 0 | 3 | 2.0s |
| -45° | 10 | 7 | 1 | 2 | 5.8s |
| -90°（朝地面） | 10 | 8 | 2 | 0 | 6.1s |
| 180°（正左） | 6 | 3 | 0 | 3 | 2.1s |

朝地面射（-90°）时会撞地 8 次、撞顶 2 次 —— 正是「先砸地面，弹到顶上，再慢慢耗尽动能」的效果。

---

## 物理实现

### 重力抛体 + 四面反弹

`js/physics.js` 每帧按当前速度自适应切子步，逐步做：

```js
vy += gravity * h;          // 重力
x += vx * h;  y += vy * h;  // 位移
// 四面墙：撞到就反射并 ×(1 - decay)
// 地面额外处理：vy = -vy * GROUND_BOUNCE，越弹越低
vx *= exp(-lambda * h);     // 空气阻力
```

几个关键点：

- **会掉回地面**：重力持续把仓鼠往下拉，所以轨迹是抛物线，撞几次之后越弹越低。
- **落地会损失能量**：地面反弹只保留 72% 的垂直速度，垂直速度低于 130 px/s 就贴地滑行，再加地面摩擦，最后稳稳停住。
- **彻底没速度才自爆**：速度低于阈值并持续 0.3 秒才判定死亡，不是一碰到就炸。
- **高速不穿墙**：子步按位移切分（每步不超过半径的 0.7 倍），Lv9 的 93,316 px/s 也不会穿透。
- **重力随等级递减**（900 → 315）：固定重力会让滞空时间由起跳高度决定，把「蓄力越久弹得越多」压到 1.3 倍以内；让重力随等级减弱后，蓄力和升级两条线都能拉出明显的反弹增长。

蓄力时的「预测次数」直接跑一遍同样的模拟，实测与真实结果**完全一致**（9 个等级全部吻合）。

---

## 文件结构

```
hamster-fly/
├── index.html            页面骨架（图标已内联，不依赖 assets/）
├── css/style.css         暖色纸质风格、响应式布局
├── js/
│   ├── sprites.js        内嵌 base64 精灵（图片加载失败时回落）
│   ├── config.js         全部数值（等级曲线、花费、物理常数）
│   ├── physics.js        重力抛体 + 四面反弹 + 预测模拟
│   ├── sfx-data.js       内嵌 base64 撞墙音效采样（3 个变体，约 31KB）
│   ├── audio.js          WebAudio：采样播放 + 合成音效（蓄力/发射/反弹/爆炸/升级）
│   └── game.js           渲染、交互、存档、升级、粒子特效
├── favicon.svg           页面图标
├── assets/               两张 CC0 像素素材（开发用；发布子集不含，页面回落 js/sprites.js 的内嵌副本）
├── raw-assets/           素材原始下载副本（开发用，游戏不加载）
├── dist/index.html       打包产物（单文件版，由 tools/bundle.js 生成）
├── tools/                开发辅助脚本（见下；开发用，不随页面发布）
├── LICENSE               LGPL-3.0 全文
├── CREDITS.md            素材来源与授权
└── .github/workflows/deploy.yml   GitHub Pages 部署说明
```

### 开发辅助脚本

| 脚本 | 用途 |
|---|---|
| `node tools/eval.js` | 打印上面那张数值表（反弹次数、时长、升级节奏、预测误差） |
| `node tools/probe.js <场景>` | 用 CDP 驱动 headless Chrome 截图验证。场景见 `tools/scenes.js`：`idle` / `charge` / `chargeFull` / `drag` / `dragall` / `dragdown` / `dragup` / `alldirs` / `downdir` / `fly` / `gravity` / `over` / `highlv` / `upgrade` / `play` / `buttons` / `persist` / `responsive` / `narrow` / `collapsed` |
| `node tools/regress.js [场景...]` | 依次跑全部（或指定）probe 场景，汇总异常。全绿才算通过 |
| `node tools/crop.js in.png out.png x y w h zoom` | 放大截图局部，检查像素细节 |
| `node tools/png-map.js <png>` | 打印 PNG 的 alpha / 亮度字符图 |
| `node tools/make-sprites.js` | 从 `raw-assets` 重新生成抠好背景的 `assets/hamster.png` |
| `node tools/build-sfx.js` | 从 `raw-assets/sfx` 重新生成 `js/sfx-data.js`（裁剪/升调/滤波/编码） |
| `node tools/check-sfx.js` | 校验音效解码状态、变体数、突发 200 次不报错 |
| `node tools/check-sfx-timing.js` | 40ms 间隔连打 30 次，检查变体轮换与限流 |
| `node tools/check-sfx-density.js` | 逐级模拟，统计撞墙间隔分布（限流阈值的依据） |
| `node tools/check-sfx-game.js` | 走真实游戏主循环，确认 onBounce 真的触发采样 |
| `node tools/render-sfx.js [强度]` | 离线渲染音效为 WAV 落到 `_sfx-out/`，输出 peak/rms/削顶 |
| `node tools/stress-sfx.js` | 用 Lv9 真实撞击时间序列压测并发 |
| `node tools/audio-analyze.js <wav>` | 分析 WAV 的峰值频率/频谱重心 |
| `node tools/bundle.js` | 把外链 CSS/JS 内联成 `dist/index.html` |
| `node tools/verify-dist.js` | 校验 `dist/index.html` 引用的文件都存在 |
| `node tools/tune.js` | 重力 / 地面弹性 / 空气阻力的参数扫描 |
| `node tools/charge.js` | 对比不同重力方案下的蓄力增益 |

`probe.js` 需要本机装有 Chrome（路径写在脚本顶部）。

---

## 素材

游戏内两张像素素材都是 **CC0（公共领域）**，来自互联网免费素材库（独立于本项目代码的 LGPL 授权）：

- **弹弓** — [Pixor Free Library](https://pixor.art/library/weapons/slingshot/)，作者 Frakassets，CC0。
- **仓鼠** — [OpenGameArt: World's Strongest Hamster](https://opengameart.org/content/worlds-strongest-hamster-in-the-underground-empire-gfx)，作者 mutantleg，CC0。原始精灵带绿幕背景，本项目抠成透明通道后使用。

撞墙音效素材：

- **hamster Squeak** — [Freesound #815243](https://freesound.org/people/lusania/sounds/815243/)，作者 lusania，CC0。
- **Squeak toy sounds** — [OpenGameArt](https://opengameart.org/content/squeak-toy-sounds)，作者 bart，CC0。
- **24 cute fighting game voice recordings** — [OpenGameArt](https://opengameart.org/content/24-cute-fighting-game-voice-recordings)，作者 bart，**CC-BY 3.0**（需署名，页脚已注明）。

CC0 不强制署名，但仍在此致谢。完整的授权说明与文件对应关系见 [CREDITS.md](CREDITS.md)。

---

## 存档

进度存在 `localStorage` 的 `hamster-slingshot.save.v1` 里（累计反弹次数、当前等级、最高单局、音效开关、总局数）。
点面板底部的「重置存档」可清空。

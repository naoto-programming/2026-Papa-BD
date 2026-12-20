// ==================== レンダラー ====================
// 描画ループは start() で1本だけ動かす。演出の進み具合はすべて performance.now() からの経過時間で決める。
// playMove / showReveal / playResolution / playPickups / playShowdown は、同じ種類を重ねて呼ぶと前のものを打ち切る（前の Promise はその場で resolve）。
// 何も動いていないフレームは描かない（タブレットの電池のため）。駒の顔も、何か動いているときだけまばたきする。
// 当たった瞬間は弾の時間を少し止める（ヒットストップ）。止めている分も playResolution の長さに入る。
class GameRenderer {
  constructor(canvas, game) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.game = game;
    this.cellSize = 40;
    this.padding = 16;
    this.viewSize = 0;
    this.dpr = 1;
    this.focusId = null;
    this.rafId = null;
    // 進行中の演出（種類ごとに1つだけ）
    this.move = null;
    this.reveal = null;
    this.resolution = null;
    this.pickup = null;
    this.showdown = null;
    // 盤の ⭐ が最初に見えた時刻（新しい ⭐ をぽんと出すため）
    this.starSeen = new Map();
    this.lastSig = null;
    this.wasBusy = false;
    // 時間で消えるエフェクト（{ type, t0, dur, ... }）とパーティクル
    this.effects = [];
    this.particles = [];
    // 端末の「視差効果を減らす」設定なら、盤のゆれと光は出さない
    this.reduced = GameRenderer.prefersReducedMotion();
    this.resize();
  }

  // ---------- ループと Promise ----------
  start() {
    if (this.rafId !== null) return;
    // アプリを切り替えて戻ったとき、iPad は描いた盤を消していることがあるので、次のフレームで必ず描く
    if (!this.redrawHooked && typeof document !== 'undefined') {
      this.redrawHooked = true;
      const again = () => { this.lastSig = null; };
      document.addEventListener('visibilitychange', again);
      window.addEventListener('pageshow', again);
    }
    const loop = () => { this.rafId = requestAnimationFrame(loop); if (this.needsFrame(performance.now())) this.draw(); };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }

  // 動いている演出があるか、前に描いたときから盤の中身が変わったときだけ描く。
  // 演出が終わった直後の1フレームは、消えかけのエフェクトを消すために描く。
  needsFrame(now) {
    const busy = this.animating() || this.effects.length > 0 || this.particles.length > 0
      || this.focusId !== null || [...this.starSeen.values()].some(t0 => now - t0 < GameRenderer.STAR_POP_MS);
    const need = busy || this.wasBusy || this.signature() !== this.lastSig;
    this.wasBusy = busy;
    return need;
  }

  // 時間で進む演出（move / reveal / resolution / pickup / showdown）のどれかが動いているか
  animating() { return !!(this.move || this.reveal || this.resolution || this.pickup || this.showdown); }

  signature() {
    const parts = [this.cellSize, this.viewSize, this.dpr, this.game.mapSize, this.isSpurt()];
    for (const p of this.game.players.values()) parts.push(`${p.id}:${p.pos.x},${p.pos.y}:${p.ammo}:${p.name}`);
    for (const st of this.game.stars || []) parts.push(`*${st.x},${st.y}`);
    return parts.join('|');
  }

  static pointsText(n) { return '+' + n + '⭐'; }

  isSpurt() { return typeof this.game.isLastSpurt === 'function' && this.game.isLastSpurt(); }

  // 盤のゆれ（ピクセル）。shake エフェクト（{ t0, dur, mag }）を足し、終わりに向けて弱める。
  // 動きを減らす設定（reduced）なら揺らさない。
  static shakeOffset(effects, now, reduced) {
    if (reduced) return { x: 0, y: 0 };
    let x = 0, y = 0, lim = 0;
    for (const e of effects) {
      if (e.type !== 'shake' || now < e.t0 || now >= e.t0 + e.dur) continue;
      const t = (now - e.t0) / e.dur;
      const amp = e.mag * (1 - t) * (1 - t);
      x += Math.sin(now * 0.09 + e.t0) * amp;
      y += Math.cos(now * 0.11 + e.t0 * 1.3) * amp;
      lim = Math.max(lim, e.mag);
    }
    const clamp = v => Math.max(-lim, Math.min(lim, v));
    return { x: clamp(x), y: clamp(y) };
  }

  // 前に盤を光らせてから FLASH_GAP_MS たっていれば、また光らせてよい（チカチカさせない）
  static flashAllowed(effects, now) {
    return !effects.some(e => e.type === 'flash' && now - e.t0 < GameRenderer.FLASH_GAP_MS);
  }

  // 跳ねる高さの割合（t=0 と 1 で地面、t=0.5 でいちばん上）
  static hopLift(t) {
    const u = Math.min(1, Math.max(0, t));
    return 4 * u * (1 - u);
  }

  // 少し行き過ぎて戻る動き（0→1）
  static easeOutBack(t) {
    const c1 = 1.70158, c3 = c1 + 1, u = Math.min(1, Math.max(0, t));
    return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
  }

  // ---------- ヒットストップ ----------
  // freezes: [{ at, dur }]。at は止めないときの経過時間（ms）、dur は止める長さ。
  // 時間の順に並べ、同じ時刻のものは1つにまとめる（長いほうを使う）。dur が 0 以下のものは捨てる
  static freezePlan(list) {
    const out = [];
    for (const f of [...(list || [])].sort((a, b) => a.at - b.at)) {
      if (!(f.dur > 0)) continue;
      const last = out[out.length - 1];
      if (last && Math.abs(last.at - f.at) < 1e-6) last.dur = Math.max(last.dur, f.dur);
      else out.push({ at: f.at, dur: f.dur });
    }
    return out;
  }

  // 実際の経過時間 → 演出の時間。止めている間は at のまま進まない
  static stopTime(elapsed, freezes) {
    let shift = 0;
    for (const f of freezes) {
      const start = f.at + shift;
      if (elapsed < start) break;
      if (elapsed < start + f.dur) return f.at;
      shift += f.dur;
    }
    return elapsed - shift;
  }

  // 演出の時間 at になる実際の経過時間（at で止めるなら、その止め始め）
  static stopStart(at, freezes) {
    let shift = 0;
    for (const f of freezes) {
      if (f.at >= at) break;
      shift += f.dur;
    }
    return at + shift;
  }

  // カメラの寄り。zoom エフェクト（{ t0, hold, dur, mag, x, y }、x, y は寄る先のピクセル）を足す。
  // ZOOM_IN_MS でぐっと寄り、hold（ヒットストップ）の間はそのまま、残りで元に戻る。動きを減らす設定なら寄らない
  static zoomAt(effects, now, reduced) {
    const none = { scale: 1, x: 0, y: 0 };
    if (reduced) return none;
    const IN = GameRenderer.ZOOM_IN_MS;
    let sum = 0, wx = 0, wy = 0;
    for (const e of effects) {
      if (e.type !== 'zoom' || now < e.t0 || now >= e.t0 + e.dur) continue;
      const u = now - e.t0, hold = Math.max(IN, e.hold || 0);
      let k;
      if (u < IN) k = 1 - Math.pow(1 - u / IN, 2);
      else if (u < hold) k = 1;
      else { const v = Math.min(1, (u - hold) / Math.max(1, e.dur - hold)); k = (1 - v) * (1 - v); }
      const w = k * e.mag;
      sum += w; wx += w * e.x; wy += w * e.y;
    }
    if (sum <= 0) return none;
    return { scale: 1 + Math.min(GameRenderer.ZOOM_MAX, sum), x: wx / sum, y: wy / sum };
  }

  // ぴょんと跳ぶときの伸び縮み（t: 0→1、HOP_AIR までが空中、そのあと着地）。
  // 飛び立ちと着く直前は縦にのび、着地でぺしゃんとつぶれて、ぷるんと戻る。amp で強さを変える
  static squash(t, amp = 1) {
    const A = GameRenderer.HOP_AIR, u = Math.min(1, Math.max(0, t));
    if (u < A) {
      const a = u / A;
      const s = 0.16 * amp * Math.abs(1 - 2 * a) * Math.min(1, a / 0.08);
      return { sx: 1 - s * 0.6, sy: 1 + s };
    }
    const b = (u - A) / (1 - A);
    const q = 0.24 * amp * (1 - b) * Math.cos(b * Math.PI * 1.5);
    return { sx: 1 + q * 0.7, sy: 1 - q };
  }

  // 顔をどこまで描くか（駒の半径ピクセル）。0: 描かない、1: 目と口だけ、2: 目の光・ほっぺなども
  static faceDetail(radius) {
    if (radius < GameRenderer.FACE_MIN_R) return 0;
    return radius < GameRenderer.FACE_FULL_R ? 1 : 2;
  }

  // 0〜1 の決まった乱数（同じ n なら同じ値。稲妻の形などに使う）
  static hash(n) {
    const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
    return x - Math.floor(x);
  }

  // ぎざぎざの星形（まんがの「バーン」）。jit の数だけとげを出す。rx と ry を変えると横長になる
  static burstPath(ctx, x, y, rx, ry, inner, jit, rot) {
    const n = jit.length;
    ctx.beginPath();
    for (let i = 0; i < n * 2; i++) {
      const a = rot + Math.PI * i / n;
      const k = i % 2 === 0 ? 0.8 + 0.4 * jit[i / 2] : inner;
      const px = x + Math.cos(a) * rx * k, py = y + Math.sin(a) * ry * k;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }

  // 星形（★ は n=5）
  static starPath(ctx, x, y, outer, inner, n, rot = -Math.PI / 2) {
    ctx.beginPath();
    for (let i = 0; i < n * 2; i++) {
      const r = i % 2 === 0 ? outer : inner, a = rot + Math.PI * i / n;
      if (i === 0) ctx.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r); else ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
    ctx.closePath();
  }

  static prefersReducedMotion() {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  // '#rrggbb' を 'rgba(r,g,b,a)' に
  static rgba(hex, a) {
    const n = parseInt(String(hex).slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  // slot（'move' | 'reveal' | 'resolution' | 'pickup' | 'showdown'）に state を置き、ms 後に外して resolve する
  runTimed(slot, state, ms) {
    this.cancel(slot);
    return new Promise(resolve => {
      state.resolve = resolve;
      state.timer = setTimeout(() => {
        if (this[slot] === state) this[slot] = null;
        resolve();
      }, Math.max(0, ms));
      this[slot] = state;
    });
  }

  cancel(slot) {
    const s = this[slot];
    if (!s) return;
    clearTimeout(s.timer);
    this[slot] = null;
    s.resolve();
  }

  // 駒はすでに新しい pos にいる。prev から pos へ ms かけて、ぴょんと跳ねて動かす。
  // ms の HOP_AIR までが空中で、そのあとは着地でつぶれて戻る。着地で土ぼこり。
  playMove(prev, moves, ms = GameRenderer.MOVE_MS) {
    const t0 = performance.now();
    const state = { prev: new Map(), moves: new Map(moves || []), t0, ms: Math.max(1, ms) };
    for (const [id, p] of (prev || [])) state.prev.set(id, { x: p.x, y: p.y });
    for (const [id, a] of state.prev) {
      const player = this.game.players.get(id);
      if (!player || (a.x === player.pos.x && a.y === player.pos.y)) continue;
      this.addParticles(player.pos, 'rgba(200,200,220,0.7)', 8, t0 + ms * GameRenderer.HOP_AIR, { spread: 0.45, size: 2.5, dur: 450, dust: true });
    }
    return this.runTimed('move', state, ms);
  }

  // 各駒の上に、選んだ行動を吹き出しで出す
  showReveal(actions, ms = 1200) {
    const state = { actions: new Map(actions || []), t0: performance.now(), ms: Math.max(1, ms) };
    return this.runTimed('reveal', state, ms);
  }

  // ⭐ を拾ったところに「+N⭐」ときらきらを出す。pickups: [{ id, pos, points }]
  playPickups(pickups, ms = 700) {
    const list = pickups || [];
    const t0 = performance.now();
    for (const k of list) {
      this.effects.push({ type: 'points', pos: { x: k.pos.x, y: k.pos.y }, text: GameRenderer.pointsText(k.points), t0, dur: GameRenderer.FX.points });
      this.effects.push({ type: 'ring', pos: { x: k.pos.x, y: k.pos.y }, rgb: [254, 202, 87], t0, dur: GameRenderer.FX.ring });
      this.addParticles(k.pos, '#feca57', 22, t0, { spread: 1.1, streak: true });
      this.addParticles(k.pos, '#fff3c4', 8, t0, { spread: 0.6 });
      this.effects.push({ type: 'happy', id: k.id, t0, dur: GameRenderer.HAPPY_MS });
    }
    return this.runTimed('pickup', { t0 }, list.length ? ms : 0);
  }

  // 向かい合った2人のあいだに、両はしからばちばちの稲妻をのばして にらみ合わせる。
  // pairs: game.getShowdownPairs()（[['p0','p1'], ...]）。opts.final（さいごのターン）なら金と赤で強めに。
  // 組がなければすぐ resolve する。真ん中の火花は SHOWDOWN_BURST のころに いちばん大きくはじける。
  // VS の帯の下に隠れないよう、アプリは帯が引いてから呼ぶ
  playShowdown(pairs, opts = {}, ms = (opts && opts.final) ? GameRenderer.SHOWDOWN_FINAL_MS : GameRenderer.SHOWDOWN_MS) {
    const players = this.game.players;
    const list = (pairs || []).filter(p => p && p[0] !== p[1] && players.has(p[0]) && players.has(p[1]));
    if (list.length === 0) { this.cancel('showdown'); return Promise.resolve(); }
    const t0 = performance.now(), final = !!(opts && opts.final), dur = Math.max(1, ms);
    const foes = new Map();
    for (const [a, b] of list) {
      if (!foes.has(a)) foes.set(a, b);
      if (!foes.has(b)) foes.set(b, a);
    }
    const per = (list.length <= 2 ? 4 : 2) + (final ? 1 : 0);
    const tb = t0 + dur * GameRenderer.SHOWDOWN_BURST;
    for (const [a, b] of list) {
      const pa = players.get(a).pos, pb = players.get(b).pos;
      const mid = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
      const ca = final ? '#feca57' : this.colorOf(a), cb = final ? '#ff4757' : this.colorOf(b);
      for (let k = 0; k < 5; k++) this.addParticles(mid, k % 2 ? cb : ca, per, t0 + dur * (0.14 + 0.11 * k), { spread: 0.55, streak: true, size: 2, dur: 320 });
      this.effects.push({ type: 'ring', pos: mid, rgb: final ? [254, 202, 87] : [255, 255, 255], t0: tb, dur: GameRenderer.FX.ring });
      this.addParticles(mid, final ? '#feca57' : '#ffffff', final ? 14 : 8, tb, { spread: final ? 1.2 : 0.9, streak: true, dur: 500 });
    }
    if (final) this.shake(tb, this.cellSize * 0.06, GameRenderer.FX.shake);
    const state = { pairs: list.map(([a, b], i) => ({ a, b, seed: i * 17.3 + 3.1 })), foes, final, t0, ms: dur };
    return this.runTimed('showdown', state, dur);
  }

  // うつ人が LAUNCH_MS ねらってから、弾を全部同じ速さ（1マス STEP_MS）で進め、
  // step に達した命中・相殺の演出を1回ずつ出す。その瞬間は弾の時間を HITSTOP_MS だけ止める。
  // さいごのターン（resolveTurn のあとなので result.turn で見る）は FINAL_SLOW 倍ゆっくり、止めも FINAL_STOP 倍
  playResolution(result) {
    const final = !!(this.game && Number.isFinite(this.game.maxTurns) && result.turn === this.game.maxTurns - 1);
    const slow = final ? GameRenderer.FINAL_SLOW : 1;
    const STEP = GameRenderer.STEP_MS * slow, LAUNCH = GameRenderer.LAUNCH_MS * slow;
    const t0 = performance.now();
    this.effects = [];
    this.particles = [];
    const hits = result.hits || [];
    const clashes = result.clashes || [];
    const trails = [];
    let maxLen = 1;
    for (const tr of result.bulletTrails || []) {
      const path = tr.path || [];
      if (path.length === 0) continue;
      maxLen = Math.max(maxLen, path.length);
      const points = path.map(p => ({ x: p.x, y: p.y }));
      // times[i] は points[i] に着くステップ。すれ違いの相殺点（0.5 マス）は半ステップで着く。
      const times = points.map((_, i) => i);
      const last = points[points.length - 1];
      if (tr.end === 'clash' && points.length >= 2 && this.isHalf(last)) times[times.length - 1] -= 0.5;
      const realEnd = times[times.length - 1];
      if (tr.end === 'out') {
        // 盤外に出た弾は、端から外へ飛んでいくように少しだけ延ばす
        const dir = this.exitDir(points, tr, result);
        if (dir) { points.push({ x: last.x + dir.x * 0.8, y: last.y + dir.y * 0.8 }); times.push(realEnd + 0.8); }
      }
      const rh = hits.find(h => h.kind === 'reflect' && h.bulletId === tr.bulletId);
      trails.push({ points, times, realEnd, reflectAt: rh ? rh.step : (tr.isReflected ? 0 : Infinity), color: this.colorOf(tr.firedBy || tr.ownerId) });
    }
    // うつ人（ねらいの矢印と、弾が出る瞬間の光）
    const shooters = [];
    for (const [id, a] of (result.actions || [])) {
      if (!a || a.type !== 'shoot' || !DIR_VEC[a.direction]) continue;
      const player = this.game.players.get(id);
      if (!player) continue;
      shooters.push({ id, dir: DIR_VEC[a.direction], color: this.colorOf(id) });
      this.effects.push({ type: 'muzzle', id, dir: DIR_VEC[a.direction], color: this.colorOf(id), t0: t0 + LAUNCH, dur: GameRenderer.FX.muzzle });
      const tip = { x: player.pos.x + DIR_VEC[a.direction].x * 0.35, y: player.pos.y + DIR_VEC[a.direction].y * 0.35 };
      this.addParticles(tip, this.colorOf(id), 10, t0 + LAUNCH, { spread: 0.55, streak: true, dur: 450 });
    }
    const events = [];
    for (const h of hits) events.push({ time: LAUNCH + h.step * STEP, hit: h });
    for (const c of clashes) events.push({ time: LAUNCH + (this.isHalf(c) ? c.step - 0.5 : c.step) * STEP, clash: c });
    events.sort((a, b) => a.time - b.time);
    for (const id of result.charges || []) {
      this.effects.push({ type: 'charge', id, t0, dur: GameRenderer.FX.charge });
      const player = this.game.players.get(id);
      if (player) this.addParticles(player.pos, '#48dbfb', 10, t0, { spread: 0.7, inward: true, dur: 600 });
    }
    const k = final ? GameRenderer.FINAL_STOP : 1;
    const freezes = GameRenderer.freezePlan(events.map(ev => ({ at: ev.time, dur: (GameRenderer.HITSTOP_MS[ev.clash ? 'clash' : ev.hit.kind] || 0) * k })));
    const stopTotal = freezes.reduce((s, f) => s + f.dur, 0);
    const shots = trails.length > 0 ? LAUNCH : 0;
    const ms = shots + (maxLen - 1) * STEP + GameRenderer.RESOLUTION_TAIL_MS + stopTotal;
    const state = {
      t0, launch: LAUNCH, step: STEP, final, freezes, ms, trails, events, next: 0, textOffsets: new Map(), shooters,
      actions: new Map(result.actions || []), guards: [...(result.guards || [])], reflects: [...(result.reflects || [])],
    };
    return this.runTimed('resolution', state, ms);
  }

  // time（演出の時間）で止める長さ
  stopFor(r, time) {
    const f = r.freezes.find(x => Math.abs(x.at - time) < 1e-6);
    return f ? f.dur : 0;
  }

  isHalf(p) { return !Number.isInteger(p.x) || !Number.isInteger(p.y); }

  exitDir(points, tr, result) {
    if (points.length >= 2) {
      const a = points[points.length - 2], b = points[points.length - 1];
      return { x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) };
    }
    const a = result.actions && result.actions.get ? result.actions.get(tr.ownerId) : null;
    return a && DIR_VEC[a.direction] ? DIR_VEC[a.direction] : null;
  }

  // ---------- サイズと座標 ----------
  resize() {
    const container = document.getElementById('game-container');
    const ms = this.game.mapSize;
    const maxW = (container ? container.clientWidth : 0) - 16 - this.padding * 2;
    const maxH = (container ? container.clientHeight : 0) - 16 - this.padding * 2;
    let cs = Math.min(Math.floor(maxW / ms), Math.floor(maxH / ms), 180);
    cs = Math.max(cs, 10); // 枠が小さいときも縦横比を保ったまま収める
    this.cellSize = cs;
    const size = cs * ms + this.padding * 2;
    const dpr = window.devicePixelRatio || 1;
    const px = Math.round(size * dpr);
    if (this.canvas.width !== px) this.canvas.width = px;
    if (this.canvas.height !== px) this.canvas.height = px;
    this.canvas.style.width = size + 'px';
    this.canvas.style.height = size + 'px';
    this.viewSize = size;
    this.dpr = dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  toCanvas(pos) { return { x: this.padding + pos.x * this.cellSize, y: this.padding + pos.y * this.cellSize }; }
  toCenter(pos) { const c = this.toCanvas(pos); return { x: c.x + this.cellSize / 2, y: c.y + this.cellSize / 2 }; }

  // 'p3' → 3（席の番号）
  seatOf(id) {
    const n = parseInt(String(id).slice(1), 10);
    return Number.isFinite(n) ? n : 0;
  }

  colorOf(id) { return PLAYER_COLORS[this.seatOf(id) % PLAYER_COLORS.length]; }

  prog(e, now) { return Math.min(1, Math.max(0, (now - e.t0) / e.dur)); }

  // 移動アニメーション中は prev から pos へ補間した位置。lift は跳ねている高さ（マス）、sq は伸び縮み。
  // 吹き出しが出た瞬間と、うれしいときは小さくぴょん。当てられた駒は少しの間 横にぶるぶる揺れて、ぷるんとつぶれる。
  // 向かい合っている間は、ふたりとも小きざみにふるえる。
  piecePos(player, now) {
    let x = player.pos.x, y = player.pos.y, lift = 0, sx = 1, sy = 1;
    const hop = (t, height, amp) => {
      lift += height * GameRenderer.hopLift(Math.min(1, t / GameRenderer.HOP_AIR));
      const q = GameRenderer.squash(t, amp);
      sx *= q.sx; sy *= q.sy;
    };
    const m = this.move;
    if (m && m.prev.has(player.id)) {
      const t = Math.min(1, Math.max(0, (now - m.t0) / m.ms));
      const air = Math.min(1, t / GameRenderer.HOP_AIR);
      const e = air < 0.5 ? 2 * air * air : 1 - Math.pow(-2 * air + 2, 2) / 2;
      const a = m.prev.get(player.id), b = player.pos;
      x = a.x + (b.x - a.x) * e; y = a.y + (b.y - a.y) * e;
      if (a.x !== b.x || a.y !== b.y) hop(t, GameRenderer.HOP, 1);
    }
    const rv = this.reveal;
    if (rv && rv.actions.has(player.id)) {
      const t = (now - rv.t0) / GameRenderer.REVEAL_HOP_MS;
      if (t >= 0 && t < 1) hop(t, GameRenderer.REVEAL_HOP, 0.6);
    }
    for (const d of this.effects) {
      if (d.id !== player.id || now < d.t0) continue;
      if (d.type === 'happy') {
        const t = (now - d.t0) / GameRenderer.JOY_HOP_MS;
        if (t < 1) hop(t, GameRenderer.JOY_HOP, 0.7);
      } else if (!this.reduced && d.type === 'damage') {
        const t = this.prog(d, now);
        x += Math.sin(t * Math.PI * 8) * (1 - t) * 0.12;
        if (t < 0.6) { const k = 0.22 * Math.sin(t / 0.6 * Math.PI * 3) * (1 - t / 0.6); sx *= 1 + k; sy *= 1 - k; }
      } else if (!this.reduced && d.type === 'impact' && d.kind === 'hit' && now < d.t0 + d.stop) {
        x += Math.sin(now * 1.7) * 0.05; // 止めている間も、当たった駒だけはがたがた
      }
    }
    const sd = this.showdown;
    if (sd && !this.reduced && sd.foes.has(player.id)) {
      x += Math.sin(now * 0.07 + this.seatOf(player.id) * 2.1) * (sd.final ? 0.025 : 0.012);
    }
    return { x, y, lift, sq: { sx, sy } };
  }

  // 駒の表情。mood: normal | hop | aim | brace | sparkle | happy | dizzy、look: 目を向ける向き（x, y は -1, 0, 1）
  // 強い順に、×× → にっこり → ガードで ＞＜ → にらみ合い → 選んだ行動 → 跳んでいる → ふつう
  faceOf(player, now) {
    const id = player.id, still = { x: 0, y: 0 };
    const has = type => this.effects.some(e => e.type === type && e.id === id && now >= e.t0 && now < e.t0 + e.dur);
    if (has('dizzy')) return { mood: 'dizzy', look: still };
    if (has('happy')) return { mood: 'happy', look: still };
    if (has('guard')) return { mood: 'brace', look: still };
    const sd = this.showdown;
    if (sd && sd.foes.has(id)) return { mood: 'aim', look: this.lookAt(player, sd.foes.get(id)) };
    const acts = this.resolution ? this.resolution.actions : this.reveal ? this.reveal.actions : null;
    const a = acts && acts.get(id);
    if (a) {
      if (a.type === 'shoot' && DIR_VEC[a.direction]) return { mood: 'aim', look: { x: DIR_VEC[a.direction].x, y: DIR_VEC[a.direction].y } };
      if (a.type === 'guard') return { mood: 'brace', look: still };
      if (a.type === 'reflect') return { mood: 'aim', look: this.lookAt(player, this.nearestFoe(id)) };
      if (a.type === 'charge') return { mood: 'sparkle', look: still };
    }
    const m = this.move;
    if (m && m.moves.has(id) && now < m.t0 + m.ms) {
      const mv = m.moves.get(id), dir = typeof mv === 'string' ? mv : mv && mv.dir;
      if (DIR_VEC[dir]) return { mood: 'hop', look: { x: DIR_VEC[dir].x, y: DIR_VEC[dir].y } };
    }
    return { mood: 'normal', look: still };
  }

  // foeId のいる向き（同じ行か列にいる相手なら上下左右のどれか）
  lookAt(player, foeId) {
    const o = foeId ? this.game.players.get(foeId) : null;
    if (!o) return { x: 0, y: 0 };
    return { x: Math.sign(o.pos.x - player.pos.x) || 0, y: Math.sign(o.pos.y - player.pos.y) || 0 };
  }

  // 一直線に並んだ、いちばん近い相手の id
  nearestFoe(id) {
    if (typeof this.game.getAlignedOpponents !== 'function') return null;
    const list = this.game.getAlignedOpponents(id);
    return list.length ? list.reduce((a, b) => (b.dist < a.dist ? b : a)).id : null;
  }

  // ---------- 毎フレーム ----------
  update(now) {
    const r = this.resolution;
    if (r) {
      // 演出の時間で見て、届いた命中・相殺を出す（ヒットストップの止め始めに出る）
      const at = GameRenderer.stopTime(now - r.t0, r.freezes);
      while (r.next < r.events.length && at >= r.events[r.next].time) {
        const ev = r.events[r.next++];
        this.fireEvent(r, ev, r.t0 + GameRenderer.stopStart(ev.time, r.freezes), this.stopFor(r, ev.time));
      }
    }
    if (this.effects.length) this.effects = this.effects.filter(e => now < e.t0 + e.dur);
    if (this.particles.length) this.particles = this.particles.filter(p => now < p.t0 + p.dur);
  }

  // 命中・相殺の演出。tImp（当たった瞬間）からヒットストップの stop ミリ秒は止め絵（衝撃コマ・集中線・寄り・ゆれ）、
  // 止めが終わった tRel に、いつもの爆発（文字・輪・粒・光）がはじける
  fireEvent(r, ev, tImp, stop) {
    const FX = GameRenderer.FX, cs = this.cellSize, big = r.final ? 1.3 : 1;
    const tRel = tImp + stop;
    if (ev.clash) {
      const pos = { x: ev.clash.x, y: ev.clash.y };
      this.impact(r, 'clash', pos, null, tImp, stop);
      this.pushText(r, pos, tRel, 'ドカン！', [254, 202, 87], 'clash');
      this.effects.push({ type: 'boom', pos, t0: tRel, dur: FX.boom });
      this.effects.push({ type: 'ring', pos, rgb: [254, 202, 87], t0: tRel, dur: FX.ring });
      this.addParticles(pos, '#feca57', 24, tRel, { spread: 1.2 * big, streak: true });
      this.addParticles(pos, '#ff6b35', 10, tRel, { spread: 0.8 * big });
      this.shake(tImp, cs * 0.07 * big, FX.shake * 0.7 + stop);
      this.flash(tRel, [254, 202, 87], 0.18);
      return;
    }
    const h = ev.hit;
    const target = this.game.players.get(h.targetId);
    if (!target) return;
    const pos = { x: target.pos.x, y: target.pos.y };
    this.impact(r, h.kind, pos, h.targetId, tImp, stop);
    if (h.kind === 'blocked') {
      this.effects.push({ type: 'guard', id: h.targetId, t0: tRel, dur: FX.guard });
      this.effects.push({ type: 'ring', pos, rgb: [46, 213, 115], t0: tRel, dur: FX.ring });
      this.pushText(r, pos, tRel, 'ガード！', [46, 213, 115], 'guard');
      this.addParticles(pos, '#2ed573', 16, tRel, { spread: 1, streak: true });
      this.addParticles(pos, '#ffffff', 6, tRel, { spread: 0.7 });
      this.shake(tImp, cs * 0.035 * big, FX.shake * 0.6 + stop);
    } else if (h.kind === 'reflect') {
      this.effects.push({ type: 'reflect', id: h.targetId, t0: tRel, dur: FX.reflect });
      this.effects.push({ type: 'ring', pos, rgb: [255, 165, 2], t0: tRel, dur: FX.ring });
      this.pushText(r, pos, tRel, 'はねかえし！', [255, 165, 2], 'reflect');
      this.addParticles(pos, '#ffa502', 18, tRel, { spread: 1.1, streak: true });
      this.addParticles(pos, '#ffffff', 6, tRel, { spread: 0.7 });
      this.shake(tImp, cs * 0.05 * big, FX.shake * 0.7 + stop);
      this.flash(tRel, [255, 165, 2], 0.14);
    } else {
      this.effects.push({ type: 'damage', id: h.targetId, t0: tRel, dur: FX.damage });
      this.effects.push({ type: 'dizzy', id: h.targetId, t0: tRel, dur: GameRenderer.DIZZY_MS });
      this.effects.push({ type: 'ring', pos, rgb: [255, 71, 87], t0: tRel, dur: FX.ring });
      this.pushText(r, pos, tRel, 'ヒット！', [255, 71, 87], 'hit');
      this.addParticles(pos, '#ff4757', 26, tRel, { spread: 1.4 * big, streak: true });
      this.addParticles(pos, '#ffffff', 10, tRel, { spread: 0.9 * big });
      this.addParticles(pos, '#ffa502', 8, tRel, { spread: 1 * big });
      this.shake(tImp, cs * 0.12 * big, FX.shake + stop);
      this.flash(tRel, [255, 71, 87], 0.26);
      // 当てた人（はね返した弾ならはね返した人）の上に「+N⭐」。当てた人はにっこり
      const scorer = this.game.players.get(h.shooterId);
      if (scorer) {
        this.effects.push({ type: 'points', pos: { x: scorer.pos.x, y: scorer.pos.y }, text: GameRenderer.pointsText(h.points || 1), t0: tRel, dur: GameRenderer.FX.points });
        this.effects.push({ type: 'happy', id: h.shooterId, t0: tRel, dur: GameRenderer.HAPPY_MS });
      }
    }
  }

  // 当たった瞬間の止め絵: ぎざぎざの衝撃コマ（kind の色）、まわりを暗く、集中線、カメラの寄り。
  // 動きを減らす設定なら、衝撃コマだけにする（寄り・集中線・暗くするのはなし）
  impact(r, kind, pos, id, tImp, stop) {
    const look = GameRenderer.IMPACT[kind] || GameRenderer.IMPACT.hit, big = r.final;
    const jit = Array.from({ length: 12 }, () => Math.random());
    this.effects.push({
      type: 'impact', kind, pos, id, rgb: look.rgb, size: look.size * (big ? 1.35 : 1), jit, rot: Math.random() * Math.PI,
      stop, t0: tImp, dur: stop + GameRenderer.IMPACT_FADE_MS,
    });
    if (this.reduced) return;
    const c = this.toCenter(pos);
    this.effects.push({ type: 'zoom', x: c.x, y: c.y, mag: look.zoom * (big ? 1.6 : 1), hold: stop, t0: tImp, dur: stop + GameRenderer.ZOOM_OUT_MS });
    if (kind === 'hit' || big) {
      const n = big ? 34 : 26;
      const rays = Array.from({ length: n }, (_, i) => ({ a: (i + Math.random() * 0.8) / n * Math.PI * 2, w: 0.004 + Math.random() * 0.008, r: Math.random(), c: i % 3 === 0 }));
      this.effects.push({ type: 'speedlines', pos, rgb: look.rgb, rays, big, t0: tImp, dur: GameRenderer.SPEEDLINE_MS + (big ? 120 : 0) });
    }
    // 暗くするのも盤の光と同じ数え方で、チカチカさせない
    const dimmed = this.effects.some(e => e.type === 'dim' && Math.abs(tImp - e.t0) < GameRenderer.FLASH_GAP_MS);
    if (look.dim > 0 && !dimmed && GameRenderer.flashAllowed(this.effects, tImp)) {
      this.effects.push({ type: 'dim', alpha: Math.min(0.6, look.dim * (big ? 1.2 : 1)), t0: tImp, dur: stop });
    }
  }

  // 同じマスに文字が重なるときは、中央・左・右・その上の段…の順にずらす（マス単位）
  pushText(r, pos, t0, text, rgb, style) {
    const key = `${pos.x},${pos.y}`;
    const n = r.textOffsets.get(key) || 0;
    r.textOffsets.set(key, n + 1);
    const col = [0, -1, 1][n % 3];
    const offset = { x: col * 0.4, y: Math.floor(n / 3) * -0.5 };
    const jit = Array.from({ length: 14 }, () => Math.random());
    this.effects.push({ type: 'hit', style, pos, t0, dur: GameRenderer.FX.hit, text, rgb, offset, big: !!r.final, jit });
  }

  // 盤を揺らす（mag ピクセル、dur ミリ秒）
  shake(t0, mag, dur) {
    if (!this.reduced) this.effects.push({ type: 'shake', t0, dur, mag });
  }

  // 盤全体を一瞬（FX.flash）だけ光らせる。前の光から FLASH_GAP_MS たっていないときは光らせない。
  // 光り終わっても FLASH_GAP_MS までは effects に残し、次の光を止める目印にする
  flash(t0, rgb, alpha) {
    if (this.reduced || !GameRenderer.flashAllowed(this.effects, t0)) return;
    this.effects.push({ type: 'flash', t0, dur: GameRenderer.FLASH_GAP_MS, show: GameRenderer.FX.flash, rgb, alpha });
  }

  // 飛び散る粒。opts: spread（マス）、size、dur、streak（線で描く）、inward（外から集まる）、dust（足もとから横に広がる土ぼこり）
  // 生きている粒は MAX_PARTICLES までにする（iPad で重くならないように）
  addParticles(pos, color, count, t0, opts = {}) {
    const spread = opts.spread || 0.8;
    const n = Math.min(count, GameRenderer.MAX_PARTICLES - this.particles.length);
    for (let i = 0; i < n; i++) {
      let angle = (Math.PI * 2 / count) * i + Math.random() * 0.8;
      if (opts.dust) angle = -Math.PI * (0.05 + 0.9 * i / Math.max(1, count - 1));
      const speed = spread * (0.6 + Math.random() * 0.6);
      this.particles.push({
        pos: { x: pos.x, y: pos.y + (opts.dust ? 0.3 : 0) }, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed * (opts.dust ? 0.35 : 1),
        color, size: (opts.size || 3) + Math.random() * (opts.size || 3), t0, dur: opts.dur || GameRenderer.FX.particle,
        streak: !!opts.streak, inward: !!opts.inward,
      });
    }
  }

  draw() {
    const now = performance.now();
    this.update(now);
    const ctx = this.ctx, cs = this.cellSize, pad = this.padding, ms = this.game.mapSize, size = this.viewSize;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = '#07070a'; ctx.fillRect(0, 0, size, size);
    const sh = GameRenderer.shakeOffset(this.effects, now, this.reduced);
    const cam = GameRenderer.zoomAt(this.effects, now, this.reduced);
    ctx.save();
    ctx.translate(sh.x, sh.y);
    if (cam.scale !== 1) { ctx.translate(cam.x, cam.y); ctx.scale(cam.scale, cam.scale); ctx.translate(-cam.x, -cam.y); }
    for (let y = 0; y < ms; y++) {
      for (let x = 0; x < ms; x++) {
        const px = pad + x * cs, py = pad + y * cs;
        ctx.fillStyle = ((x + y) % 2 === 0) ? '#0a0a10' : '#0e0e16';
        ctx.fillRect(px, py, cs, cs);
        ctx.strokeStyle = '#1a1a28'; ctx.lineWidth = 1; ctx.strokeRect(px, py, cs, cs);
      }
    }
    if (this.isSpurt()) {
      // ラストスパート中は盤のふちが燃える色に光る
      ctx.save();
      ctx.strokeStyle = '#ff6b35'; ctx.lineWidth = 4; ctx.shadowColor = '#ff4500'; ctx.shadowBlur = 18;
      ctx.strokeRect(pad, pad, ms * cs, ms * cs);
      ctx.restore();
    } else {
      ctx.strokeStyle = '#2a2a3a'; ctx.lineWidth = 3; ctx.strokeRect(pad, pad, ms * cs, ms * cs);
    }
    ctx.fillStyle = '#3a3a4a'; ctx.font = `${Math.max(8, cs * 0.18)}px monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < ms; i++) { ctx.fillText(i.toString(), pad + i * cs + cs / 2, pad - 5); ctx.fillText(i.toString(), pad - 5, pad + i * cs + cs / 2); }

    this.drawFinalMood(ctx, now);
    this.drawStars(ctx, now);
    this.drawMoveArrows(ctx, now);
    this.drawDim(ctx, now);
    this.drawSpeedLines(ctx, now);
    this.drawImpacts(ctx, now);
    this.drawShowdown(ctx, now);
    this.drawBullets(ctx, now);
    this.drawAuras(ctx, now);
    this.drawGuardEffects(ctx, now);
    this.drawReflectEffects(ctx, now);
    // まばたきは、ほかに何か動いていて描き続けているときだけ（止まった絵が目を閉じたままにならないように）
    this.blinkOK = this.focusId !== null || this.animating();
    for (const player of this.game.players.values()) this.drawPlayer(ctx, player, now);
    this.drawImpactFlash(ctx, now);
    this.drawMuzzle(ctx, now);
    this.drawChargeEffects(ctx, now);
    this.drawDamageEffects(ctx, now);
    this.drawRings(ctx, now);
    this.drawParticles(ctx, now);
    this.drawHitEffects(ctx, now);
    this.drawPointEffects(ctx, now);
    this.drawRevealBubbles(ctx, now);
    ctx.restore();
    this.drawFlash(ctx, now);
    this.lastSig = this.signature();
  }

  // 盤の ⭐。新しく出た ⭐ は STAR_POP_MS かけて大きくなる
  drawStars(ctx, now) {
    const stars = this.game.stars || [];
    const keys = new Set(stars.map(st => `${st.x},${st.y}`));
    for (const k of [...this.starSeen.keys()]) if (!keys.has(k)) this.starSeen.delete(k);
    const cs = this.cellSize;
    for (const st of stars) {
      const k = `${st.x},${st.y}`;
      if (!this.starSeen.has(k)) this.starSeen.set(k, now);
      const t = Math.min(1, (now - this.starSeen.get(k)) / GameRenderer.STAR_POP_MS);
      const c1 = 1.70158, c3 = c1 + 1;
      const pop = Math.max(0.01, 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2));
      const c = this.toCenter(st);
      const outer = cs * 0.26 * pop, inner = outer * 0.45;
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? outer : inner;
        const a = -Math.PI / 2 + (Math.PI / 5) * i;
        if (i === 0) ctx.moveTo(c.x + Math.cos(a) * r, c.y + Math.sin(a) * r); else ctx.lineTo(c.x + Math.cos(a) * r, c.y + Math.sin(a) * r);
      }
      ctx.closePath();
      ctx.shadowColor = 'rgba(254,202,87,0.9)'; ctx.shadowBlur = cs * 0.25;
      ctx.fillStyle = '#feca57'; ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#fff3c4'; ctx.lineWidth = Math.max(1, cs * 0.025); ctx.stroke();
      ctx.restore();
    }
  }

  // 「+N⭐」が上に浮かんで消える
  drawPointEffects(ctx, now) {
    const cs = this.cellSize, size = this.viewSize;
    for (const e of this.effects) {
      if (e.type !== 'points' || now < e.t0) continue;
      const t = this.prog(e, now);
      const c = this.toCenter(e.pos);
      const alpha = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
      const pop = t < 0.15 ? Math.max(0.01, GameRenderer.easeOutBack(t / 0.15)) : 1;
      const fs = Math.max(16, Math.round(cs * 0.5));
      ctx.save();
      ctx.font = `900 ${fs}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const tw = ctx.measureText(e.text).width;
      const x = Math.min(Math.max(c.x, tw / 2 + 2), size - tw / 2 - 2);
      const y = Math.max(c.y - cs * 0.5 - t * cs * 0.7, fs * 0.6);
      ctx.globalAlpha = alpha;
      ctx.translate(x, y); ctx.scale(pop, pop);
      ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(4, fs * 0.2); ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.strokeText(e.text, 0, 0);
      ctx.shadowColor = 'rgba(254,202,87,0.9)'; ctx.shadowBlur = 14;
      ctx.fillStyle = '#feca57'; ctx.fillText(e.text, 0, 0);
      ctx.restore();
    }
  }

  drawPlayer(ctx, player, now) {
    const pp = this.piecePos(player, now), cs = this.cellSize;
    const ground = this.toCenter(pp), lift = (pp.lift || 0) * cs;
    const cx = ground.x, cy = ground.y - lift;
    const radius = cs * 0.3, color = this.colorOf(player.id);
    const isFocus = this.focusId !== null && player.id === this.focusId;
    // 影は地面に残し、跳ねている間は小さく薄くする
    const shrink = 1 - 0.35 * (lift / (cs * GameRenderer.HOP || 1));
    ctx.fillStyle = `rgba(0,0,0,${0.5 * shrink})`;
    ctx.beginPath(); ctx.ellipse(ground.x + 2, ground.y + 4, radius * shrink, radius * shrink * (lift > 0 ? 0.6 : 1), 0, 0, Math.PI * 2); ctx.fill();
    if (isFocus) {
      const gr = radius + 8 + Math.sin(now / 200) * 4;
      ctx.strokeStyle = 'rgba(255,71,87,0.6)'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(cx, cy, gr, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,71,87,0.3)'; ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(cx, cy, gr + 4, 0, Math.PI * 2); ctx.stroke();
    }
    // 体と顔は足もとを中心に伸び縮みさせる（名前とたまは伸び縮みさせない）
    const sq = pp.sq || { sx: 1, sy: 1 }, foot = cy + radius, detail = GameRenderer.faceDetail(radius);
    ctx.save();
    ctx.translate(cx, foot); ctx.scale(sq.sx, sq.sy); ctx.translate(-cx, -foot);
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.fill();
    // つやは、顔があるときは目にかからないよう左上に小さく
    ctx.fillStyle = 'rgba(255,255,255,0.3)'; ctx.beginPath();
    if (detail) ctx.ellipse(cx - radius * 0.5, cy - radius * 0.55, radius * 0.22, radius * 0.14, -0.7, 0, Math.PI * 2);
    else ctx.arc(cx - radius * 0.25, cy - radius * 0.25, radius * 0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = isFocus ? '#fff' : (player.isCPU ? 'rgba(255,255,255,0.4)' : 'rgba(255,255,255,0.7)'); ctx.lineWidth = isFocus ? 3 : 1.5;
    ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.stroke();
    if (detail) this.drawFace(ctx, player, cx, cy, radius, detail, now);
    ctx.restore();
    const top = foot - radius * 2 * sq.sy;
    const label = this.labelFor(ctx, player.name);
    ctx.fillStyle = '#fff'; ctx.font = `bold ${label.size}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label.text, cx, cy + radius + 11);
    this.drawAmmo(ctx, player, cx, top);
    if (detail) this.drawDizzyStars(ctx, player, cx, top, radius, detail, now);
  }

  // 駒の顔（目2つと口）。faceOf の表情で描き分ける。detail 1（小さい駒）は目の光・まゆ・ほっぺを省く
  drawFace(ctx, player, cx, cy, R, detail, now) {
    const f = this.faceOf(player, now), mood = f.mood;
    const ink = '#1d1d2b', lw = Math.max(1.2, R * 0.1);
    // 顔ぜんたいを見る向きに少しずらす（小さい駒でも、どっちを見ているか分かる）
    const fx = cx + f.look.x * R * 0.18, fy = cy + f.look.y * R * 0.14;
    const ex = R * 0.36, ey = fy - R * 0.1;
    const er = Math.max(1.5, R * (mood === 'sparkle' ? 0.15 : 0.12));
    ctx.save();
    ctx.strokeStyle = ink; ctx.fillStyle = ink; ctx.lineWidth = lw; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (mood === 'dizzy') {
      // ×× の目、ぐにゃっとした口
      const s = Math.max(1.6, R * 0.13);
      ctx.beginPath();
      for (const side of [-1, 1]) {
        const x = fx + side * ex;
        ctx.moveTo(x - s, ey - s); ctx.lineTo(x + s, ey + s); ctx.moveTo(x + s, ey - s); ctx.lineTo(x - s, ey + s);
      }
      ctx.stroke();
      ctx.beginPath();
      if (detail === 2) {
        const w = R * 0.4, y = fy + R * 0.38;
        ctx.moveTo(fx - w / 2, y);
        for (let i = 1; i <= 4; i++) ctx.quadraticCurveTo(fx - w / 2 + w * (i - 0.5) / 4, y + (i % 2 ? -1 : 1) * R * 0.09, fx - w / 2 + w * i / 4, y);
        ctx.stroke();
      } else { ctx.ellipse(fx, fy + R * 0.38, R * 0.1, R * 0.12, 0, 0, Math.PI * 2); ctx.fill(); }
    } else if (mood === 'happy') {
      // ^^ の目と、大きく開けた口
      ctx.beginPath();
      for (const side of [-1, 1]) {
        const x = fx + side * ex;
        ctx.moveTo(x - er * 1.1, ey + er * 0.5); ctx.quadraticCurveTo(x, ey - er * 1.4, x + er * 1.1, ey + er * 0.5);
      }
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(fx - R * 0.28, fy + R * 0.14); ctx.quadraticCurveTo(fx, fy + R * 0.72, fx + R * 0.28, fy + R * 0.14); ctx.closePath();
      ctx.fill();
      if (detail === 2) {
        ctx.fillStyle = '#ff6b81';
        ctx.beginPath(); ctx.ellipse(fx, fy + R * 0.36, R * 0.11, R * 0.06, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(255,107,129,0.55)';
        for (const side of [-1, 1]) { ctx.beginPath(); ctx.ellipse(fx + side * R * 0.62, fy + R * 0.14, R * 0.14, R * 0.08, 0, 0, Math.PI * 2); ctx.fill(); }
      }
    } else if (mood === 'brace') {
      // ＞＜ でぎゅっと目をつぶる。口はくいしばる
      const s = Math.max(1.6, R * 0.14);
      ctx.beginPath();
      for (const side of [-1, 1]) {
        const x = fx + side * ex;
        ctx.moveTo(x + side * s, ey - s); ctx.lineTo(x - side * s * 0.9, ey); ctx.lineTo(x + side * s, ey + s);
      }
      ctx.stroke();
      ctx.beginPath();
      const y = fy + R * 0.36, w = R * 0.34;
      ctx.moveTo(fx - w / 2, y);
      if (detail === 2) for (let i = 1; i <= 4; i++) ctx.lineTo(fx - w / 2 + w * i / 4, y + (i % 2 ? -1 : 0) * R * 0.08);
      else ctx.lineTo(fx + w / 2, y);
      ctx.stroke();
    } else {
      // ふつうの目（aim は目を細めてまゆをつり上げる、sparkle はきらきらの大きな目）
      const lx = f.look.x * R * 0.06, ly = f.look.y * R * 0.06;
      const blink = this.blinkOK && mood === 'normal' && (now + this.seatOf(player.id) * 1170) % 3300 < 120;
      for (const side of [-1, 1]) {
        const x = fx + side * ex + lx, y = ey + ly;
        ctx.fillStyle = ink;
        if (blink) { ctx.beginPath(); ctx.moveTo(x - er, y); ctx.lineTo(x + er, y); ctx.stroke(); continue; }
        ctx.beginPath();
        if (mood === 'aim') ctx.ellipse(x, y + er * 0.15, er * 0.95, er * 0.7, 0, 0, Math.PI * 2);
        else ctx.ellipse(x, y, er * 0.8, er, 0, 0, Math.PI * 2);
        ctx.fill();
        if (detail === 2) {
          ctx.fillStyle = '#fff';
          ctx.beginPath(); ctx.arc(x - er * 0.28, y - er * 0.35, er * (mood === 'sparkle' ? 0.38 : 0.3), 0, Math.PI * 2); ctx.fill();
          if (mood === 'sparkle') { ctx.beginPath(); ctx.arc(x + er * 0.3, y + er * 0.4, er * 0.18, 0, Math.PI * 2); ctx.fill(); }
        }
        if (mood === 'aim') {
          // まゆ: 外から内へ下がる（きりっと）
          ctx.beginPath();
          ctx.moveTo(fx + side * R * 0.6, fy - R * 0.44); ctx.lineTo(fx + side * R * 0.14, fy - R * 0.27);
          ctx.stroke();
        }
      }
      ctx.fillStyle = ink;
      const mx = fx + lx, my = fy + ly;
      ctx.beginPath();
      if (mood === 'aim') {
        ctx.moveTo(mx - R * 0.17, my + R * 0.4); ctx.quadraticCurveTo(mx, my + R * 0.3, mx + R * 0.17, my + R * 0.4); ctx.stroke();
      } else if (mood === 'hop') {
        ctx.ellipse(mx, my + R * 0.36, R * 0.09, R * 0.12, 0, 0, Math.PI * 2); ctx.fill();
      } else if (mood === 'sparkle') {
        ctx.moveTo(mx - R * 0.2, my + R * 0.2); ctx.quadraticCurveTo(mx, my + R * 0.6, mx + R * 0.2, my + R * 0.2); ctx.closePath(); ctx.fill();
      } else {
        ctx.arc(mx, my + R * 0.12, R * 0.2, Math.PI * 0.2, Math.PI * 0.8); ctx.stroke();
      }
      if (mood === 'sparkle' && detail === 2) {
        // 頭の横で ✦ がきらっ
        const tw = 0.6 + 0.4 * Math.sin(now / 90 + this.seatOf(player.id));
        ctx.fillStyle = '#fff';
        GameRenderer.starPath(ctx, cx + R * 0.82, cy - R * 0.78, R * 0.24 * tw, R * 0.07 * tw, 4, 0);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // 当てられた駒の頭のまわりを ★ がくるくる（DIZZY_MS のあいだ）。うしろ側の ★ は小さく薄く
  drawDizzyStars(ctx, player, cx, top, R, detail, now) {
    const e = this.effects.find(d => d.type === 'dizzy' && d.id === player.id && now >= d.t0 && now < d.t0 + d.dur);
    if (!e) return;
    const t = (now - e.t0) / e.dur, n = detail === 2 ? 3 : 2;
    const alpha = t < 0.8 ? 1 : (1 - t) / 0.2;
    const rx = R * 1.1, ry = R * 0.3, oy = top + R * 0.2, sr = Math.max(3.4, R * 0.22);
    ctx.save();
    ctx.strokeStyle = 'rgba(0,0,0,0.7)'; ctx.lineWidth = 1; ctx.lineJoin = 'round';
    for (let i = 0; i < n; i++) {
      const a = (now - e.t0) / 1000 * Math.PI * 2 * 1.3 + i * Math.PI * 2 / n;
      const back = Math.sin(a) < 0;
      ctx.globalAlpha = alpha * (back ? 0.6 : 1);
      GameRenderer.starPath(ctx, cx + Math.cos(a) * rx, oy + Math.sin(a) * ry, sr * (back ? 0.75 : 1), sr * (back ? 0.32 : 0.42), 5, a);
      ctx.fillStyle = '#feca57'; ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  }

  // 駒の上に たま（●＝ある、○＝ない）
  drawAmmo(ctx, player, cx, top) {
    const max = typeof MAX_AMMO !== 'undefined' ? MAX_AMMO : 3;
    const ammo = Math.max(0, Math.min(max, player.ammo || 0));
    const r = Math.max(2.5, this.cellSize * 0.055), gap = r * 2.8;
    const y = top - r - Math.max(2, this.cellSize * 0.03);
    for (let i = 0; i < max; i++) {
      const x = cx + (i - (max - 1) / 2) * gap;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      if (i < ammo) {
        ctx.fillStyle = '#48dbfb'; ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1; ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.lineWidth = 1; ctx.stroke();
      }
    }
  }

  // 駒の下の名前。マスの幅に収まるよう文字を小さくし、計算結果はマスの大きさごとに覚えておく
  labelFor(ctx, name) {
    const cs = this.cellSize;
    const key = `${cs}|${name}`;
    if (!this.labelCache || this.labelCache.cs !== cs) this.labelCache = { cs, map: new Map() };
    let label = this.labelCache.map.get(key);
    if (!label) {
      const measure = (text, size) => { ctx.font = `bold ${size}px sans-serif`; return ctx.measureText(text).width; };
      label = GameRenderer.fitLabel(name, cs * 0.96, measure, Math.max(9, cs * 0.22), 8);
      this.labelCache.map.set(key, label);
    }
    return label;
  }

  // 名前全体が maxWidth に収まる最大の文字サイズを探す。最小サイズでも入らなければ、
  // 最後の1文字を残して真ん中を「…」で省略する（「プレイヤー1」と「プレイヤー2」を区別できるように）。
  static fitLabel(text, maxWidth, measure, maxSize, minSize) {
    for (let size = Math.floor(maxSize); size >= minSize; size--) {
      if (measure(text, size) <= maxWidth) return { text, size };
    }
    const chars = [...text];
    for (let k = chars.length - 2; k >= 1; k--) {
      const t = chars.slice(0, k).join('') + '…' + chars[chars.length - 1];
      if (measure(t, minSize) <= maxWidth) return { text: t, size: minSize };
    }
    return { text: chars[0], size: minSize };
  }

  drawMoveArrows(ctx, now) {
    const m = this.move;
    if (!m) return;
    const cs = this.cellSize;
    for (const [id, move] of m.moves) {
      const prev = m.prev.get(id); if (!prev || !move) continue;
      const c = this.toCenter(prev), cx = c.x, cy = c.y;
      const dir = typeof move === 'string' ? move : move.dir;
      const dist = typeof move === 'string' ? 1 : (move.dist || 1);
      const arrowLen = cs * 0.4 * dist; let dx = 0, dy = 0;
      switch (dir) { case 'up': dy = -arrowLen; break; case 'down': dy = arrowLen; break; case 'left': dx = -arrowLen; break; case 'right': dx = arrowLen; break; default: continue; }
      const color = this.colorOf(id);
      ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.globalAlpha = 0.7;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + dx, cy + dy); ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.moveTo(cx + dx, cy + dy);
      ctx.lineTo(cx + dx - dy * 0.3 - dx * 0.15, cy + dy + dx * 0.3 - dy * 0.15);
      ctx.lineTo(cx + dx + dy * 0.3 - dx * 0.15, cy + dy - dx * 0.3 - dy * 0.15);
      ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
    }
  }

  // 軌跡上の s ステップ目の位置（points の間を補間。最後の点で止まる）
  trailPoint(tr, s) {
    const { points, times } = tr;
    let i = 0;
    while (i < points.length - 2 && times[i + 1] <= s) i++;
    const span = times[i + 1] - times[i];
    const f = span > 0 ? Math.min(1, Math.max(0, (s - times[i]) / span)) : 1;
    const a = points[i], b = points[i + 1];
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, seg: i };
  }

  // 弾は うった人の色（はね返った後はオレンジ）。頭のうしろに尾を引く
  drawBullets(ctx, now) {
    const r = this.resolution;
    if (!r) return;
    const cs = this.cellSize, pad = this.padding;
    // ヒットストップの間は弾も止まる（演出の時間で動かす）
    const elapsed = GameRenderer.stopTime(now - r.t0, r.freezes);
    if (elapsed < r.launch) { this.drawAim(ctx, r, elapsed / r.launch, now); return; }
    const s = (elapsed - r.launch) / r.step;
    const px = p => pad + p.x * cs + cs / 2, py = p => pad + p.y * cs + cs / 2;
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const tr of r.trails) {
      if (tr.points.length < 2) continue;
      const fade = s <= tr.realEnd ? 1 : 1 - (s - tr.realEnd) * r.step / GameRenderer.BULLET_FADE_MS;
      if (fade <= 0) continue;
      const at = Math.min(s, tr.times[tr.times.length - 1]);
      const head = this.trailPoint(tr, at);
      // 軌跡の線
      ctx.globalAlpha = fade * 0.5;
      ctx.lineWidth = Math.max(4, cs * 0.07);
      for (let i = 0; i <= head.seg; i++) {
        const a = tr.points[i], b = i === head.seg ? head : tr.points[i + 1];
        ctx.strokeStyle = i >= tr.reflectAt ? '#ffa657' : tr.color;
        ctx.beginPath(); ctx.moveTo(px(a), py(a)); ctx.lineTo(px(b), py(b)); ctx.stroke();
      }
      const color = s >= tr.reflectAt ? '#ffa657' : tr.color;
      // 尾（うしろほど小さく薄い）
      ctx.fillStyle = color;
      for (let k = 7; k >= 1; k--) {
        const back = at - k * 0.08;
        if (back < 0) continue;
        const p = this.trailPoint(tr, back);
        ctx.globalAlpha = fade * (1 - k / 8) * 0.8;
        ctx.beginPath(); ctx.arc(px(p), py(p), cs * 0.17 * (1 - k / 9), 0, Math.PI * 2); ctx.fill();
      }
      // 頭
      const bx = px(head), by = py(head);
      ctx.globalAlpha = fade;
      ctx.shadowColor = color; ctx.shadowBlur = 24;
      ctx.beginPath(); ctx.arc(bx, by, cs * 0.2, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(bx, by, cs * 0.1, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  // 弾が出る前: うつ人のまわりに光がたまり、ねらう方向に点線の矢印がのびる（e: 0→1）
  drawAim(ctx, r, e, now) {
    const cs = this.cellSize;
    for (const sh of r.shooters) {
      const player = this.game.players.get(sh.id);
      if (!player) continue;
      const c = this.toCenter(this.piecePos(player, now));
      const pulse = 0.6 + 0.4 * Math.sin(now / 45);
      ctx.save();
      ctx.globalAlpha = Math.min(1, e * 1.5) * pulse;
      ctx.strokeStyle = sh.color; ctx.fillStyle = sh.color;
      ctx.shadowColor = sh.color; ctx.shadowBlur = 18;
      ctx.lineWidth = Math.max(2, cs * 0.05);
      ctx.beginPath(); ctx.arc(c.x, c.y, cs * (0.52 - 0.14 * e), 0, Math.PI * 2); ctx.stroke();
      const len = cs * (0.45 + 0.6 * e);
      const x0 = c.x + sh.dir.x * cs * 0.35, y0 = c.y + sh.dir.y * cs * 0.35;
      const x1 = c.x + sh.dir.x * len, y1 = c.y + sh.dir.y * len;
      ctx.setLineDash([cs * 0.08, cs * 0.06]); ctx.lineDashOffset = -now / 20;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      ctx.setLineDash([]);
      const ah = cs * 0.13, nx = -sh.dir.y, ny = sh.dir.x;
      ctx.beginPath();
      ctx.moveTo(x1 + sh.dir.x * ah, y1 + sh.dir.y * ah);
      ctx.lineTo(x1 + nx * ah * 0.8, y1 + ny * ah * 0.8);
      ctx.lineTo(x1 - nx * ah * 0.8, y1 - ny * ah * 0.8);
      ctx.closePath(); ctx.fill();
      ctx.restore();
    }
  }

  // 弾が出る瞬間の光
  drawMuzzle(ctx, now) {
    const cs = this.cellSize;
    for (const e of this.effects) {
      if (e.type !== 'muzzle' || now < e.t0) continue;
      const player = this.game.players.get(e.id);
      if (!player) continue;
      const t = this.prog(e, now), a = 1 - t;
      const c = this.toCenter(this.piecePos(player, now));
      const x = c.x + e.dir.x * cs * 0.38, y = c.y + e.dir.y * cs * 0.38;
      const rad = cs * (0.14 + 0.3 * t);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = '#fff'; ctx.shadowColor = e.color; ctx.shadowBlur = 26;
      ctx.beginPath(); ctx.arc(x, y, rad * (1 - t * 0.5), 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = e.color; ctx.lineWidth = Math.max(2, cs * 0.07 * a);
      ctx.beginPath(); ctx.arc(x, y, rad * 1.6, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }
  }

  // 広がる輪（ring）と、ドカン！の火の玉（boom）
  drawRings(ctx, now) {
    const cs = this.cellSize;
    for (const e of this.effects) {
      if ((e.type !== 'ring' && e.type !== 'boom') || now < e.t0) continue;
      const t = this.prog(e, now), c = this.toCenter(e.pos);
      if (e.type === 'ring') {
        const [r, g, b] = e.rgb, ease = 1 - Math.pow(1 - t, 3);
        ctx.strokeStyle = `rgba(${r},${g},${b},${(1 - t) * 0.9})`;
        ctx.lineWidth = Math.max(1, cs * 0.12 * (1 - t));
        ctx.beginPath(); ctx.arc(c.x, c.y, cs * (0.25 + 1.1 * ease), 0, Math.PI * 2); ctx.stroke();
      } else {
        const rad = cs * (0.2 + 0.6 * Math.min(1, t * 3));
        const a = t < 0.3 ? 1 : 1 - (t - 0.3) / 0.7;
        const gr = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, rad);
        gr.addColorStop(0, `rgba(255,255,230,${a})`);
        gr.addColorStop(0.35, `rgba(254,202,87,${a * 0.9})`);
        gr.addColorStop(0.7, `rgba(255,107,53,${a * 0.6})`);
        gr.addColorStop(1, 'rgba(255,71,87,0)');
        ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(c.x, c.y, rad, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  // 盤全体が一瞬光る（ゆれの外側に描く）
  drawFlash(ctx, now) {
    for (const e of this.effects) {
      if (e.type !== 'flash' || now < e.t0 || now >= e.t0 + e.show) continue;
      const t = (now - e.t0) / e.show, [r, g, b] = e.rgb;
      ctx.fillStyle = `rgba(${r},${g},${b},${e.alpha * (1 - t)})`;
      ctx.fillRect(0, 0, this.viewSize, this.viewSize);
    }
  }

  // さいごのターンの向かい合いと解決中は、盤のまわりを暗くしてスローモーションの空気に（ゆっくり出て、ゆっくり消える）
  drawFinalMood(ctx, now) {
    const r = this.resolution && this.resolution.final ? this.resolution : this.showdown && this.showdown.final ? this.showdown : null;
    if (!r) return;
    const el = now - r.t0, size = this.viewSize;
    const a = 0.5 * Math.min(1, Math.max(0, el / 250)) * Math.min(1, Math.max(0, (r.ms - el) / 400));
    if (a <= 0) return;
    const gr = ctx.createRadialGradient(size / 2, size / 2, size * 0.3, size / 2, size / 2, size * 0.75);
    gr.addColorStop(0, 'rgba(0,0,0,0)');
    gr.addColorStop(1, `rgba(40,0,12,${a})`);
    ctx.fillStyle = gr; ctx.fillRect(-size, -size, size * 3, size * 3);
  }

  // ヒットストップの間、盤を暗くして衝撃コマを目立たせる（駒と弾はこのあとに描くので暗くならない）
  drawDim(ctx, now) {
    const size = this.viewSize;
    for (const e of this.effects) {
      if (e.type !== 'dim' || now < e.t0 || now >= e.t0 + e.dur) continue;
      ctx.fillStyle = `rgba(4,4,12,${e.alpha})`;
      ctx.fillRect(-size, -size, size * 3, size * 3);
    }
  }

  // 集中線: 盤の外から当たったところへ向かう細いとげ。白と、当たった色の2色
  drawSpeedLines(ctx, now) {
    const cs = this.cellSize, far = Math.max(this.viewSize, cs * 4) * 1.5;
    for (const e of this.effects) {
      if (e.type !== 'speedlines' || now < e.t0) continue;
      const t = this.prog(e, now), c = this.toCenter(e.pos), [r, g, b] = e.rgb;
      const alpha = t < 0.4 ? 0.6 : 0.6 * (1 - (t - 0.4) / 0.6);
      if (alpha <= 0) continue;
      for (const colored of [false, true]) {
        ctx.beginPath();
        for (const ray of e.rays) {
          if (ray.c !== colored) continue;
          // 内側のはしは当たったところから少しはなす（まんなかは あけておく）。だんだん内へ寄る
          const r0 = cs * (1.1 + 1.1 * ray.r) * (e.big ? 1.15 : 1) * (1 - 0.2 * t);
          ctx.moveTo(c.x + Math.cos(ray.a) * r0, c.y + Math.sin(ray.a) * r0);
          ctx.lineTo(c.x + Math.cos(ray.a - ray.w) * far, c.y + Math.sin(ray.a - ray.w) * far);
          ctx.lineTo(c.x + Math.cos(ray.a + ray.w) * far, c.y + Math.sin(ray.a + ray.w) * far);
          ctx.closePath();
        }
        ctx.fillStyle = colored ? `rgba(${r},${g},${b},${alpha})` : `rgba(255,255,255,${alpha * 0.8})`;
        ctx.fill();
      }
    }
  }

  // 衝撃コマ: 当たったところにぎざぎざの星（kind の色＋白、黒いふち）。止めている間は大きく、離すと広がって消える
  drawImpacts(ctx, now) {
    const cs = this.cellSize;
    for (const e of this.effects) {
      if (e.type !== 'impact' || now < e.t0) continue;
      const tt = now - e.t0, held = tt < e.stop;
      const v = held ? 0 : Math.min(1, (tt - e.stop) / Math.max(1, e.dur - e.stop));
      const scale = held ? 0.75 + 0.25 * Math.min(1, tt / 40) : 1 + 0.4 * v;
      const c = this.toCenter(e.pos), rad = cs * e.size * scale, [r, g, b] = e.rgb;
      ctx.save();
      ctx.globalAlpha = held ? 1 : 1 - v;
      GameRenderer.burstPath(ctx, c.x, c.y, rad, rad, 0.5, e.jit, e.rot);
      ctx.fillStyle = `rgb(${r},${g},${b})`; ctx.fill();
      ctx.lineJoin = 'miter'; ctx.strokeStyle = '#1d1d2b'; ctx.lineWidth = Math.max(2, cs * 0.04); ctx.stroke();
      GameRenderer.burstPath(ctx, c.x, c.y, rad * 0.62, rad * 0.62, 0.55, e.jit, e.rot + 0.25);
      ctx.fillStyle = '#fff'; ctx.fill();
      ctx.restore();
    }
  }

  // 当てられた駒は、止めている間だけ白く光る（白い衝撃コマ）
  drawImpactFlash(ctx, now) {
    const cs = this.cellSize;
    for (const e of this.effects) {
      if (e.type !== 'impact' || e.kind !== 'hit' || !e.id || now < e.t0 || now >= e.t0 + e.stop) continue;
      const player = this.game.players.get(e.id); if (!player) continue;
      const pp = this.piecePos(player, now), c = this.toCenter(pp), y = c.y - (pp.lift || 0) * cs;
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.beginPath(); ctx.arc(c.x, y, cs * 0.31, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgb(${e.rgb.join(',')})`; ctx.lineWidth = Math.max(2, cs * 0.05); ctx.stroke();
    }
  }

  // 向かい合い: 2人それぞれの色の稲妻が両はしからのびて、真ん中でばちばちぶつかる。
  // 稲妻の形は 55ms ごとに変わる（動きを減らす設定なら変えない）。final は金と赤で太く、枝わかれも出す
  drawShowdown(ctx, now) {
    const sd = this.showdown;
    if (!sd || now < sd.t0) return;
    const cs = this.cellSize, u = Math.min(1, (now - sd.t0) / sd.ms);
    const grow = Math.min(1, u / 0.14);
    const fade = u < 0.86 ? 1 : Math.max(0, 1 - (u - 0.86) / 0.14);
    const bucket = this.reduced ? 0 : Math.floor(now / 55);
    const burstAt = GameRenderer.SHOWDOWN_BURST;
    const boost = u > burstAt && u < burstAt + 0.12 ? 1 + 0.5 * (1 - (u - burstAt) / 0.12) : 1;
    const thick = (sd.final ? 1.35 : 1) * boost;
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const pr of sd.pairs) {
      const A = this.game.players.get(pr.a), B = this.game.players.get(pr.b);
      if (!A || !B) continue;
      const pa = this.piecePos(A, now), pb = this.piecePos(B, now);
      const a = this.toCenter(pa), b = this.toCenter(pb);
      a.y -= (pa.lift || 0) * cs; b.y -= (pb.lift || 0) * cs;
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const sides = [
        { from: { x: a.x + ux * cs * 0.3, y: a.y + uy * cs * 0.3 }, color: sd.final ? '#feca57' : this.colorOf(pr.a), seed: 1 },
        { from: { x: b.x - ux * cs * 0.3, y: b.y - uy * cs * 0.3 }, color: sd.final ? '#ff4757' : this.colorOf(pr.b), seed: 2 },
      ];
      // それぞれの駒のまわりに、自分の色の気合いの輪
      ctx.globalAlpha = 0.7 * fade;
      for (const [p, s] of [[a, sides[0]], [b, sides[1]]]) {
        ctx.strokeStyle = s.color; ctx.lineWidth = Math.max(2, cs * 0.05 * thick);
        ctx.beginPath(); ctx.arc(p.x, p.y, cs * (0.42 + 0.04 * Math.sin(now / 60 + s.seed)), 0, Math.PI * 2); ctx.stroke();
      }
      for (const s of sides) {
        const to = { x: s.from.x + (mid.x - s.from.x) * grow, y: s.from.y + (mid.y - s.from.y) * grow };
        const segs = Math.max(3, Math.round(Math.hypot(to.x - s.from.x, to.y - s.from.y) / (cs * 0.22)));
        const seed = pr.seed * 101 + s.seed * 31 + bucket * 7.77;
        const amp = cs * 0.14 * thick;
        const layers = [[cs * 0.22 * thick, s.color, 0.35], [Math.max(2.5, cs * 0.09 * thick), s.color, 1], [Math.max(1.5, cs * 0.03 * thick), '#fff', 1]];
        for (const [w, col, al] of layers) {
          ctx.globalAlpha = al * fade; ctx.strokeStyle = col; ctx.lineWidth = w;
          this.boltPath(ctx, s.from, to, segs, amp, seed);
          ctx.stroke();
        }
        if (sd.final || GameRenderer.hash(seed + 5) > 0.5) {
          // 細い枝
          ctx.globalAlpha = 0.75 * fade; ctx.strokeStyle = sd.final ? '#fff3c4' : s.color; ctx.lineWidth = Math.max(1, cs * 0.025);
          this.boltPath(ctx, s.from, to, segs + 2, amp * 1.6, seed + 50);
          ctx.stroke();
        }
      }
      if (grow >= 1) {
        // 真ん中でぶつかる火花
        const flick = 0.8 + 0.4 * GameRenderer.hash(bucket + pr.seed);
        const rad = Math.max(8, cs * 0.3) * flick * thick;
        ctx.globalAlpha = fade;
        GameRenderer.starPath(ctx, mid.x, mid.y, rad, rad * 0.35, sd.final ? 8 : 6, bucket * 0.7);
        ctx.fillStyle = sd.final ? '#feca57' : '#fff'; ctx.fill();
        GameRenderer.starPath(ctx, mid.x, mid.y, rad * 0.55, rad * 0.2, 4, bucket * 0.7 + 0.4);
        ctx.fillStyle = '#fff'; ctx.fill();
      }
    }
    ctx.restore();
  }

  // from から to へのぎざぎざの線（seed が同じなら同じ形）
  boltPath(ctx, from, to, segs, amp, seed) {
    const dx = to.x - from.x, dy = to.y - from.y, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
    ctx.beginPath(); ctx.moveTo(from.x, from.y);
    for (let i = 1; i < segs; i++) {
      const f = i / segs, o = (GameRenderer.hash(seed + i * 13.7) - 0.5) * 2 * amp;
      ctx.lineTo(from.x + dx * f + nx * o, from.y + dy * f + ny * o);
    }
    ctx.lineTo(to.x, to.y);
  }

  // 解決中、ガード・リフレクトした人に薄い盾を出しておく（何に弾かれたか分かるように）
  drawAuras(ctx, now) {
    const r = this.resolution;
    if (!r) return;
    const cs = this.cellSize;
    for (const id of r.guards) {
      const player = this.game.players.get(id); if (!player) continue;
      const c = this.toCenter(this.piecePos(player, now));
      ctx.strokeStyle = 'rgba(46,213,115,0.45)'; ctx.lineWidth = 2; ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const angle = (Math.PI * 2 / 6) * i - Math.PI / 2, rr = cs * 0.45;
        const x = c.x + Math.cos(angle) * rr, y = c.y + Math.sin(angle) * rr;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath(); ctx.stroke();
      ctx.fillStyle = 'rgba(46,213,115,0.08)'; ctx.fill();
    }
    for (const id of r.reflects) {
      const player = this.game.players.get(id); if (!player) continue;
      const c = this.toCenter(this.piecePos(player, now));
      ctx.save();
      ctx.strokeStyle = 'rgba(255,165,2,0.5)'; ctx.lineWidth = 2; ctx.setLineDash([cs * 0.08, cs * 0.06]);
      ctx.lineDashOffset = -now / 40;
      ctx.beginPath(); ctx.arc(c.x, c.y, cs * 0.45, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }
  }

  // 粒は最初に速く飛び、だんだん止まる。streak は線、inward は外から中へ集まる
  drawParticles(ctx, now) {
    const cs = this.cellSize;
    ctx.save();
    ctx.lineCap = 'round';
    for (const p of this.particles) {
      if (now < p.t0) continue;
      const t = this.prog(p, now), life = 1 - t;
      if (life <= 0) continue;
      const c = this.toCenter(p.pos);
      const d = p.inward ? 1 - t : 1 - (1 - t) * (1 - t);
      const x = c.x + p.vx * d * cs, y = c.y + p.vy * d * cs;
      ctx.globalAlpha = p.inward ? Math.sin(t * Math.PI) : life;
      if (p.streak) {
        const n = Math.hypot(p.vx, p.vy) || 1, len = cs * 0.2 * life + 2;
        ctx.strokeStyle = p.color; ctx.lineWidth = Math.max(1.5, p.size * 0.6 * life + 1);
        ctx.beginPath(); ctx.moveTo(x - p.vx / n * len, y - p.vy / n * len); ctx.lineTo(x, y); ctx.stroke();
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath(); ctx.arc(x, y, Math.max(0.5, p.size * (p.inward ? 0.7 : life)), 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();
  }

  drawGuardEffects(ctx, now) {
    const cs = this.cellSize;
    for (const e of this.effects) {
      if (e.type !== 'guard' || now < e.t0) continue;
      const player = this.game.players.get(e.id); if (!player) continue;
      const progress = this.prog(e, now);
      const c = this.toCenter(this.piecePos(player, now));
      const alpha = 1 - progress;
      const grow = progress < 0.2 ? GameRenderer.easeOutBack(progress / 0.2) : 1;
      ctx.save();
      ctx.shadowColor = '#2ed573'; ctx.shadowBlur = 20;
      ctx.strokeStyle = `rgba(46,213,115,${alpha})`; ctx.lineWidth = Math.max(3, cs * 0.08 * alpha + 2); ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const angle = (Math.PI * 2 / 6) * i - Math.PI / 2 + progress * Math.PI * 0.5;
        const r = cs * 0.5 * grow + progress * cs * 0.12;
        const x = c.x + Math.cos(angle) * r, y = c.y + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath(); ctx.stroke();
      ctx.fillStyle = `rgba(46,213,115,${0.3 * alpha})`; ctx.fill();
      ctx.restore();
    }
  }

  drawReflectEffects(ctx, now) {
    const cs = this.cellSize;
    for (const e of this.effects) {
      if (e.type !== 'reflect' || now < e.t0) continue;
      const player = this.game.players.get(e.id); if (!player) continue;
      const progress = this.prog(e, now);
      const c = this.toCenter(this.piecePos(player, now));
      const alpha = 1 - progress;
      ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(-progress * Math.PI * 6);
      ctx.strokeStyle = `rgba(255,165,2,${alpha})`; ctx.lineWidth = Math.max(3, cs * 0.06);
      ctx.shadowColor = '#ffa502'; ctx.shadowBlur = 16;
      for (let i = 0; i < 8; i++) {
        ctx.save(); ctx.rotate((Math.PI * 2 / 8) * i);
        ctx.beginPath(); ctx.moveTo(0, -cs * 0.35); ctx.lineTo(0, -cs * 0.55);
        ctx.lineTo(-cs * 0.1, -cs * 0.45); ctx.moveTo(0, -cs * 0.55); ctx.lineTo(cs * 0.1, -cs * 0.45);
        ctx.stroke(); ctx.restore();
      }
      ctx.restore();
      ctx.strokeStyle = `rgba(255,165,2,${0.6 * alpha})`; ctx.lineWidth = Math.max(2, cs * 0.05);
      ctx.beginPath(); ctx.arc(c.x, c.y, cs * 0.55 + progress * cs * 0.3, 0, Math.PI * 2); ctx.stroke();
    }
  }

  drawChargeEffects(ctx, now) {
    const cs = this.cellSize;
    for (const e of this.effects) {
      if (e.type !== 'charge' || now < e.t0) continue;
      const player = this.game.players.get(e.id); if (!player) continue;
      const progress = this.prog(e, now);
      const c = this.toCenter(this.piecePos(player, now));
      const alpha = Math.sin(progress * Math.PI); // 0 -> 1 -> 0
      const scale = 0.5 + progress * 0.5;          // 0.5 -> 1.0
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.scale(scale, scale);
      ctx.rotate(progress * Math.PI * 2);
      // 稲妻のようなエフェクト（たまの ● と同じ水色）
      ctx.strokeStyle = `rgba(72,219,251,${alpha})`;
      ctx.shadowColor = '#48dbfb'; ctx.shadowBlur = 14;
      ctx.lineWidth = Math.max(3, cs * 0.05) + progress * 2;
      ctx.lineCap = 'round';
      for (let i = 0; i < 4; i++) {
        ctx.beginPath();
        const startAngle = (Math.PI / 2) * i + progress * Math.PI;
        const endAngle = startAngle + Math.PI / 4;
        const r1 = cs * 0.3, r2 = cs * 0.45;
        ctx.moveTo(Math.cos(startAngle) * r1, Math.sin(startAngle) * r1);
        ctx.lineTo(Math.cos(startAngle + Math.PI / 8) * r2, Math.sin(startAngle + Math.PI / 8) * r2);
        ctx.lineTo(Math.cos(endAngle) * r1, Math.sin(endAngle) * r1);
        ctx.stroke();
      }
      ctx.restore();
      // 中央の光る円
      ctx.fillStyle = `rgba(72,219,251,${alpha * 0.35})`;
      ctx.beginPath(); ctx.arc(c.x, c.y, cs * 0.3 * scale, 0, Math.PI * 2); ctx.fill();
    }
  }

  drawDamageEffects(ctx, now) {
    const cs = this.cellSize;
    for (const e of this.effects) {
      if (e.type !== 'damage' || now < e.t0) continue;
      const player = this.game.players.get(e.id); if (!player) continue;
      const life = 1 - this.prog(e, now);
      const c = this.toCenter(this.piecePos(player, now));
      const flash = Math.sin(life * Math.PI * 6) * 0.5 + 0.5;
      // 当たった瞬間は駒が白く光り、そのあと赤く点滅する（×× の顔が透けて見えるくらいの濃さ）
      if (life > 0.88) {
        ctx.fillStyle = `rgba(255,255,255,${(life - 0.88) / 0.12 * 0.85})`;
        ctx.beginPath(); ctx.arc(c.x, c.y, cs * 0.36, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = `rgba(255,71,87,${life * flash * 0.4})`;
      ctx.beginPath(); ctx.arc(c.x, c.y, cs * 0.36, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgba(255,255,255,${life * flash * 0.8})`; ctx.lineWidth = Math.max(4, cs * 0.06);
      ctx.beginPath(); ctx.arc(c.x, c.y, cs * 0.36, 0, Math.PI * 2); ctx.stroke();
    }
  }

  drawHitEffects(ctx, now) {
    const cs = this.cellSize, size = this.viewSize;
    for (const h of this.effects) {
      if (h.type !== 'hit' || now < h.t0) continue;
      const life = 1 - this.prog(h, now);
      if (life <= 0) continue;
      const c = this.toCenter(h.pos);
      const [cr, cg, cb] = h.rgb;
      const bounce = Math.sin(life * Math.PI * 4) * 0.1;
      const scale = 1 + (1 - life) * 0.8 + bounce;
      // 拡大する円
      ctx.strokeStyle = `rgba(${cr},${cg},${cb},${life})`; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(c.x, c.y, (cs * 0.3 + (1 - life) * cs * 0.9) * scale, 0, Math.PI * 2); ctx.stroke();
      if (h.style === 'hit') {
        if (life < 0.8) {
          ctx.strokeStyle = `rgba(255,165,2,${life * 0.7})`; ctx.lineWidth = 3;
          ctx.beginPath(); ctx.arc(c.x, c.y, (cs * 0.2 + (0.8 - life) * cs * 0.7) * scale, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.fillStyle = `rgba(255,255,255,${life})`;
        for (let j = 0; j < 16; j++) {
          const angle = (Math.PI * 2 / 16) * j + life * Math.PI * 3;
          const dist = cs * 0.2 + (1 - life) * cs * 0.7;
          ctx.beginPath(); ctx.arc(c.x + Math.cos(angle) * dist, c.y + Math.sin(angle) * dist, 4 * life * scale, 0, Math.PI * 2); ctx.fill();
        }
      } else if (h.style === 'clash') {
        // 相殺: 放射状の光線
        ctx.strokeStyle = `rgba(255,255,255,${life})`; ctx.lineWidth = 3; ctx.lineCap = 'round';
        for (let j = 0; j < 10; j++) {
          const angle = (Math.PI * 2 / 10) * j + 0.3;
          const r1 = cs * 0.1 + (1 - life) * cs * 0.3, r2 = r1 + cs * 0.25 * life + cs * 0.1;
          ctx.beginPath();
          ctx.moveTo(c.x + Math.cos(angle) * r1, c.y + Math.sin(angle) * r1);
          ctx.lineTo(c.x + Math.cos(angle) * r2, c.y + Math.sin(angle) * r2);
          ctx.stroke();
        }
        ctx.lineCap = 'butt';
        ctx.fillStyle = `rgba(${cr},${cg},${cb},${life * 0.6})`;
        ctx.beginPath(); ctx.arc(c.x, c.y, cs * 0.18 * scale, 0, Math.PI * 2); ctx.fill();
      }
      // 文字（ヒット！ / ガード！ / はねかえし！ / ドカン！）。ぽんと大きく出て、少し浮かんで消える。
      // 黒い縁取りで、どんな背景の上でも読める。盤面の外にはみ出さないようにする
      const t = 1 - life;
      const pop = t < 0.18 ? Math.max(0.01, GameRenderer.easeOutBack(t / 0.18)) : 1;
      const fontSize = Math.max(18, cs * (h.text.length > 4 ? 0.42 : 0.56)) * (h.big ? 1.15 : 1);
      ctx.font = `900 ${fontSize}px sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const tw = ctx.measureText(h.text).width;
      const alpha = t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25;
      // 「バーン」があるときは、その幅で盤面の中に収める
      const burst = GameRenderer.TEXT_BURST[h.style] && h.jit ? GameRenderer.TEXT_BURST[h.style] : null;
      const halfW = burst ? tw / 2 + fontSize * 0.55 : tw / 2 + 4, halfH = burst ? fontSize * 0.8 : fontSize * 0.7;
      const textX = Math.min(Math.max(c.x + h.offset.x * cs, halfW), Math.max(halfW, size - halfW));
      // ヒット！は「バーン」が駒の顔と ★ くるくるにかからないよう、少し高めに出す
      const rise = h.style === 'hit' ? Math.max(cs * 0.55, cs * 0.32 + fontSize * 0.8) : cs * 0.55;
      const textY = Math.max(c.y - rise - cs * 0.45 * t + h.offset.y * cs, halfH);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(textX, textY); ctx.rotate(h.style === 'hit' ? -0.08 : 0); ctx.scale(pop, pop);
      if (burst) {
        // 文字のうしろに、まんがの「バーン」（パーティの色、黒いふち）。ゆっくり回る
        const rx = tw / 2 + fontSize * 0.55, ry = fontSize * 0.85, rot = t * 0.6;
        GameRenderer.burstPath(ctx, 0, 0, rx, ry, 0.74, h.jit, rot);
        ctx.fillStyle = burst[0]; ctx.fill();
        ctx.lineJoin = 'miter'; ctx.lineWidth = Math.max(2, fontSize * 0.1); ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.stroke();
        GameRenderer.burstPath(ctx, 0, 0, rx * 0.8, ry * 0.78, 0.8, h.jit, rot + 0.12);
        ctx.fillStyle = burst[1]; ctx.fill();
      }
      ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(4, fontSize * 0.22); ctx.strokeStyle = 'rgba(0,0,0,0.9)';
      ctx.strokeText(h.text, 0, 0);
      const grad = ctx.createLinearGradient(0, -fontSize / 2, 0, fontSize / 2);
      grad.addColorStop(0, '#ffffff'); grad.addColorStop(0.55, `rgb(${cr},${cg},${cb})`);
      ctx.fillStyle = grad; ctx.shadowColor = `rgb(${cr},${cg},${cb})`; ctx.shadowBlur = 20;
      ctx.fillText(h.text, 0, 0);
      ctx.restore();
    }
  }

  // 行動の吹き出し: 🔋 / 🔫+矢印 / 🛡️ / 🔁
  drawRevealBubbles(ctx, now) {
    const rv = this.reveal;
    if (!rv) return;
    const cs = this.cellSize, size = this.viewSize;
    const t = Math.min(1, Math.max(0, (now - rv.t0) / 260));
    const c1 = 1.70158, c3 = c1 + 1;
    const pop = Math.max(0.01, 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2)); // easeOutBack
    const fs = Math.max(14, Math.round(cs * 0.4));
    const emojiFont = `${fs}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
    const arrowFont = `bold ${fs}px sans-serif`;
    for (const [id, action] of rv.actions) {
      const player = this.game.players.get(id);
      if (!player || !action) continue;
      const icon = GameRenderer.ACTION_ICONS[action.type];
      if (!icon) continue;
      const arrow = action.type === 'shoot' ? (GameRenderer.DIR_ARROWS[action.direction] || '') : '';
      ctx.font = emojiFont;
      const iconW = ctx.measureText(icon).width;
      ctx.font = arrowFont;
      const arrowW = arrow ? ctx.measureText(arrow).width + fs * 0.1 : 0;
      const contentW = iconW + arrowW;
      const bw = contentW + fs * 0.7, bh = fs * 1.5, br = Math.min(bh / 2, fs * 0.5);
      const c = this.toCenter(this.piecePos(player, now));
      const radius = cs * 0.3, tail = Math.max(6, cs * 0.12), tw = Math.max(4, fs * 0.28);
      // 上に置く場所がなければ（上端の行）駒の下に出す
      const above = c.y - radius - 2 - tail - bh >= 1;
      const tipY = above ? c.y - radius - 2 : c.y + radius + 2;
      const top = above ? tipY - tail - bh : tipY + tail;
      const left = Math.min(Math.max(c.x - bw / 2, 1), size - bw - 1);
      const tx = Math.min(Math.max(c.x, left + br + tw), left + bw - br - tw);
      ctx.save();
      ctx.translate(c.x, tipY); ctx.scale(pop, pop); ctx.translate(-c.x, -tipY);
      this.bubblePath(ctx, left, top, bw, bh, br, tx, tipY, tw, above);
      ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 2;
      ctx.fillStyle = '#f5f6fa'; ctx.fill();
      ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
      ctx.strokeStyle = this.colorOf(id); ctx.lineWidth = 3; ctx.stroke();
      const midY = top + bh / 2;
      let x = left + (bw - contentW) / 2;
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.font = emojiFont; ctx.fillStyle = '#111';
      ctx.fillText(icon, x, midY);
      if (arrow) {
        x += iconW + fs * 0.1;
        ctx.font = arrowFont; ctx.fillStyle = '#e8394a';
        ctx.fillText(arrow, x, midY);
      }
      ctx.restore();
    }
  }

  // 角丸の吹き出し。tailOnBottom なら下辺から (tx, tipY) へしっぽを出す
  bubblePath(ctx, x, y, w, h, r, tx, tipY, tw, tailOnBottom) {
    const L = x, R = x + w, T = y, B = y + h;
    ctx.beginPath();
    ctx.moveTo(L + r, T);
    if (!tailOnBottom) { ctx.lineTo(tx - tw, T); ctx.lineTo(tx, tipY); ctx.lineTo(tx + tw, T); }
    ctx.lineTo(R - r, T); ctx.arcTo(R, T, R, T + r, r);
    ctx.lineTo(R, B - r); ctx.arcTo(R, B, R - r, B, r);
    if (tailOnBottom) { ctx.lineTo(tx + tw, B); ctx.lineTo(tx, tipY); ctx.lineTo(tx - tw, B); }
    ctx.lineTo(L + r, B); ctx.arcTo(L, B, L, B - r, r);
    ctx.lineTo(L, T + r); ctx.arcTo(L, T, L + r, T, r);
    ctx.closePath();
  }
}

GameRenderer.STEP_MS = 190;             // 弾が1マス進む時間（目で追えるよう、ゆっくりめ）
GameRenderer.LAUNCH_MS = 300;           // うつ人が ねらってから 弾が出るまでの時間
GameRenderer.RESOLUTION_TAIL_MS = 1000; // 最後のステップから resolve までの時間（文字を読めるように）
GameRenderer.BULLET_FADE_MS = 250;      // 弾が止まってから消えるまでの時間
GameRenderer.MOVE_MS = 600;             // 駒が ぴょんと動く時間
GameRenderer.HOP = 0.28;                // ぴょんと跳ねる高さ（マス）
GameRenderer.FLASH_GAP_MS = 350;        // 盤を光らせる間隔の最小値（1秒に3回より多く光らせない）
GameRenderer.FX = {
  particle: 800, guard: 750, reflect: 750, charge: 800, damage: 700, hit: 1100, points: 1300,
  shake: 380, flash: 170, ring: 600, boom: 650, muzzle: 380,
};
GameRenderer.STAR_POP_MS = 300;        // 新しい ⭐ が出てくる時間
GameRenderer.HITSTOP_MS = { hit: 110, clash: 90, reflect: 60, blocked: 60 }; // 当たった瞬間に弾を止める時間
GameRenderer.FINAL_SLOW = 1.6;          // さいごのターンは弾も ねらいも この倍ゆっくり（スローモーション）
GameRenderer.FINAL_STOP = 1.6;          // さいごのターンのヒットストップは この倍長い
// 衝撃コマの色と大きさ（マス）、カメラの寄り（割合）、止めている間に盤を暗くする濃さ
GameRenderer.IMPACT = {
  hit: { rgb: [255, 71, 87], size: 0.95, zoom: 0.07, dim: 0.45 },
  clash: { rgb: [254, 202, 87], size: 0.8, zoom: 0.05, dim: 0.3 },
  reflect: { rgb: [255, 165, 2], size: 0.85, zoom: 0.035, dim: 0 },
  blocked: { rgb: [46, 213, 115], size: 0.85, zoom: 0.035, dim: 0 },
};
GameRenderer.IMPACT_FADE_MS = 90;       // ヒットストップのあと衝撃コマが消えるまで
GameRenderer.ZOOM_IN_MS = 50;           // カメラが寄りきるまで
GameRenderer.ZOOM_OUT_MS = 320;         // ヒットストップのあと元に戻るまで
GameRenderer.ZOOM_MAX = 0.12;           // 寄りの上限（いくつ重なっても 12% まで）
GameRenderer.SPEEDLINE_MS = 250;        // 集中線の長さ
GameRenderer.TEXT_BURST = { hit: ['#feca57', '#fff3c4'], clash: ['#54a0ff', '#a6d2ff'] }; // 文字のうしろの「バーン」（外・内）
GameRenderer.DIZZY_MS = 1200;           // 当てられて ×× の目と ★ くるくるの時間
GameRenderer.HAPPY_MS = 1100;           // 当てた・⭐ を拾ったときの にっこりの時間
GameRenderer.HOP_AIR = 0.82;            // 移動の時間のうち空中にいる割合（のこりは着地でつぶれる）
GameRenderer.REVEAL_HOP_MS = 320;       // 吹き出しが出たときの小さなぴょん
GameRenderer.REVEAL_HOP = 0.12;
GameRenderer.JOY_HOP_MS = 380;          // うれしいときのぴょん
GameRenderer.JOY_HOP = 0.18;
GameRenderer.FACE_MIN_R = 6;            // 駒の半径がこれより小さいと顔を描かない
GameRenderer.FACE_FULL_R = 15;          // これ以上なら目の光やほっぺも描く
GameRenderer.SHOWDOWN_MS = 800;         // 向かい合いの稲妻の長さ（VS の帯のあと）
GameRenderer.SHOWDOWN_FINAL_MS = 1000;  // さいごのターンの稲妻の長さ
GameRenderer.SHOWDOWN_BURST = 0.72;     // 真ん中の火花がいちばん大きくはじける時（長さに対する割合）
GameRenderer.MAX_PARTICLES = 150;       // 一度に出しておく粒の上限
GameRenderer.ACTION_ICONS = { charge: '🔋', shoot: '🔫', guard: '🛡️', reflect: '🔁' };
GameRenderer.DIR_ARROWS = { up: '↑', down: '↓', left: '←', right: '→' };

if (typeof module !== 'undefined' && module.exports) module.exports = { GameRenderer };

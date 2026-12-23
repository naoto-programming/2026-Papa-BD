// ==================== レンダラー ====================
// 描画ループは start() で1本だけ動かす。演出の進み具合はすべて performance.now() からの経過時間で決める。
// playMove / showReveal / playResolution / playShowdown / playHappening は、
// 同じ種類を重ねて呼ぶと前のものを打ち切る（前の Promise はその場で resolve）。
// 盤に ⭐ は おかない（2026-12-23）。⭐ は 当てたとき・だれとも ならんでいない ターンの ⭐（たま1こと こうかん）・ハプニングで ふえる。
// でか⭐（ギミック）は もっている人の 駒の右下に 出し、うつるときは 当てた人へ とんでいく。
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
    this.showdown = null;
    this.happening = null;
    // 行動を決めた CPU（人間が選んでいるあいだ、駒の上に ふせたカード）と、カードが出た時刻
    this.cpuReady = null;
    this.cardSeen = new Map();
    // 駒ごとの盤の順位と、それが変わった時刻（{ rank, t0 }。しるしを ぽんと出すため）
    this.rankSeen = new Map();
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
      || this.focusId !== null || this.rankPopping(now) || (!!this.cpuReady && GameRenderer.popping(this.cardSeen, now, GameRenderer.CARD_POP_MS));
    const need = busy || this.wasBusy || this.signature() !== this.lastSig;
    this.wasBusy = busy;
    return need;
  }

  // 時間で進む演出（move / reveal / resolution / showdown / happening）のどれかが動いているか
  animating() { return !!(this.move || this.reveal || this.resolution || this.showdown || this.happening); }

  // seen（Map: もの → 出た時刻）のどれかが、まだ ms のあいだ ぽんと出ている途中か
  static popping(seen, now, ms) {
    if (!seen) return false;
    for (const t0 of seen.values()) if (now - t0 < ms) return true;
    return false;
  }

  signature() {
    const g = this.game, parts = [this.cellSize, this.viewSize, this.dpr, g.mapSize, this.heat()];
    for (const p of g.players.values()) parts.push(`${p.id}:${p.pos.x},${p.pos.y}:${p.ammo}:${p.name}:${p.score}:${this.guardsOf(p.id)}`);
    if (g.gimmicks && g.gimmicks.bigStar) parts.push('!' + (g.bigStarHolder || ''));
    if (this.cpuReady) parts.push('?' + [...this.cpuReady].join(','));
    return parts.join('|');
  }

  // まもるを続けて使える最大ターン数（エンジンの MAX_GUARD_STREAK）と、その人が あと何ターン まもれるか
  static maxGuards() { return typeof MAX_GUARD_STREAK !== 'undefined' ? MAX_GUARD_STREAK : 2; }
  guardsOf(id) {
    const g = this.game;
    return g && typeof g.guardsLeft === 'function' ? g.guardsLeft(id) : GameRenderer.maxGuards();
  }

  static pointsText(n) { return '+' + n + '⭐'; }

  // ---------- 盤の熱さ（ラストスパートに向けて盛り上がる） ----------
  // 盤の熱さ（0: 落ち着いた青 … 1: さいごのターンの炎）。turn は 0 始まり、spurtTurns はラストスパートのターン数。
  // ラストスパートの前は 0 から HEAT_PRE まで毎ターン少しずつ上がり、ラストスパートで HEAT_SPURT から 1 へ
  static heatLevel(turn, maxTurns, spurtTurns = 2) {
    if (!Number.isFinite(turn) || !(maxTurns > 0)) return 0;
    const t = Math.min(Math.max(0, Math.floor(turn)), maxTurns - 1);
    const first = Math.max(0, maxTurns - Math.max(1, spurtTurns)); // ラストスパートの最初のターン
    if (t >= first) {
      const n = maxTurns - 1 - first;
      return n <= 0 ? 1 : GameRenderer.HEAT_SPURT + (1 - GameRenderer.HEAT_SPURT) * (t - first) / n;
    }
    return first <= 1 ? 0 : GameRenderer.HEAT_PRE * t / (first - 1);
  }

  // 熱さ level の盤の色（HEAT_STOPS のあいだを混ぜる）。値はすべて '#rrggbb'
  static heatColors(level) {
    const S = GameRenderer.HEAT_STOPS, h = Math.min(1, Math.max(0, level || 0));
    let i = 0;
    while (i < S.length - 2 && h > S[i + 1].at) i++;
    const a = S[i], b = S[i + 1];
    const f = b.at > a.at ? Math.min(1, Math.max(0, (h - a.at) / (b.at - a.at))) : 1;
    const out = {};
    for (const k of Object.keys(a)) if (k !== 'at') out[k] = GameRenderer.mixHex(a[k], b[k], f);
    return out;
  }

  // '#rrggbb' どうしを f（0→a、1→b）で混ぜる
  static mixHex(a, b, f) {
    const x = parseInt(a.slice(1), 16), y = parseInt(b.slice(1), 16);
    let s = '#';
    for (const sh of [16, 8, 0]) s += Math.round(((x >> sh) & 255) * (1 - f) + ((y >> sh) & 255) * f).toString(16).padStart(2, '0');
    return s;
  }

  // いま盤に見せているターン（0 始まり）。resolveTurn で currentTurn が先に進むので、公開と解決の演出中はそのターン
  shownTurn() {
    const s = this.resolution || this.reveal;
    return s && Number.isFinite(s.turn) ? s.turn : this.game.currentTurn;
  }

  heat() {
    const n = typeof LAST_SPURT_TURNS !== 'undefined' ? LAST_SPURT_TURNS : 2;
    return GameRenderer.heatLevel(this.shownTurn(), this.game.maxTurns, n);
  }

  isSpurt() { return this.heat() >= GameRenderer.HEAT_SPURT; }

  // 熱さごとの色（熱さはターンごとにしか変わらないので覚えておく）
  heatPalette(heat) {
    if (!this.paletteCache || this.paletteCache.heat !== heat) this.paletteCache = { heat, colors: GameRenderer.heatColors(heat) };
    return this.paletteCache.colors;
  }

  // ---------- 順位 ----------
  // 盤に出す順位。entries: [[id, 点数], ...]。同じ点は同じ順位（1,1,3…、getRankings と同じ）、全員同じ点なら出さない（null）
  static boardRanks(entries) {
    const list = [...(entries || [])], out = new Map();
    const tied = list.every(e => e[1] === list[0][1]);
    for (const [id, s] of list) out.set(id, tied ? null : 1 + list.filter(e => e[1] > s).length);
    return out;
  }

  // その結果で 当てた人に入る ⭐: [{ id, points, hit }]（ふせいでも ⭐ は入らない。2026-12-23 から たまが ふえる）
  static pendingStars(hits) {
    const out = [];
    for (const h of hits || []) if (h.kind === 'hit' && h.shooterId && h.points > 0) out.push({ id: h.shooterId, points: h.points, hit: h });
    return out;
  }

  // だれとも ならんでいない ターンの ⭐ で へった たま（負の数。ammoChanges がなければ −1）
  static starAmmo(result, id) {
    const ch = result && result.ammoChanges, d = ch && typeof ch.get === 'function' ? ch.get(id) : undefined;
    return Number.isFinite(d) ? d : -1;
  }

  // 盤に出す点数。公開と解決の演出中（と ぎゃくてん チャンス）は、まだ「+N⭐」が出ていない ⭐ を引いておく（結果を先に見せない）
  shownScores(now) {
    const out = new Map();
    for (const p of this.game.players.values()) out.set(p.id, p.score || 0);
    for (const s of [this.resolution || this.reveal, this.happening]) {
      if (!s || !s.holds) continue;
      for (const h of s.holds) if (now < h.at && out.has(h.id)) out.set(h.id, out.get(h.id) - h.points);
    }
    return out;
  }

  // 駒の上に出す たまの数。たま まんたん・ラストスパートで ふせいだ たま は「+N」が出るまで 前の数、
  // ⭐ に かえた たま は ⭐ に かわるまで 前の数のまま（ammoHolds: [{ id, gain, at }]）
  shownAmmo(player, now) {
    const a = (player.ammo || 0) - GameRenderer.heldAmmo(this.resolution || this.reveal, player.id, now) - GameRenderer.heldAmmo(this.happening, player.id, now);
    return Math.max(0, a);
  }

  static heldAmmo(s, id, now) {
    let n = 0;
    if (s && s.ammoHolds) for (const h of s.ammoHolds) if (h.id === id && now < h.at) n += h.gain;
    return n;
  }

  boardRanksAt(now) { return GameRenderer.boardRanks([...this.shownScores(now)]); }

  // 順位を覚えておき、変わった駒は t0 を now にする（しるしが RANK_POP_MS かけてぽんと出る）。
  // 順位が消えたとき（全員同じ点）と、動きを減らす設定のときは ぽんとしない
  trackRanks(now) {
    if (!this.rankSeen) this.rankSeen = new Map();
    const ranks = this.boardRanksAt(now);
    for (const [id, rank] of ranks) {
      const seen = this.rankSeen.get(id);
      if (!seen || seen.rank !== rank) this.rankSeen.set(id, { rank, t0: this.reduced || rank === null ? -Infinity : now });
    }
    for (const id of [...this.rankSeen.keys()]) if (!ranks.has(id)) this.rankSeen.delete(id);
    return this.rankSeen;
  }

  rankPopping(now) {
    if (!this.rankSeen) return false;
    for (const v of this.rankSeen.values()) if (now - v.t0 < GameRenderer.RANK_POP_MS) return true;
    return false;
  }

  // showReveal に渡された行動の Map を返した resolveTurn の結果（app は result.actions をそのまま渡す）
  resultFor(actions) {
    const list = this.game && this.game.turnResults;
    if (!actions || !Array.isArray(list)) return null;
    for (let i = list.length - 1; i >= Math.max(0, list.length - 3); i--) if (list[i] && list[i].actions === actions) return list[i];
    return null;
  }

  // 盤のゆれ（ピクセル）。shake エフェクト（{ t0, dur, mag, hold, rate }）を足し、終わりに向けて弱める。
  // hold があれば そこまでは 強いまま（さいごのターンの 当たり）、rate は ゆれの はやさの 倍率。
  // 動きを減らす設定（reduced）なら揺らさない。
  static shakeOffset(effects, now, reduced) {
    if (reduced) return { x: 0, y: 0 };
    let x = 0, y = 0, lim = 0;
    for (const e of effects) {
      if (e.type !== 'shake' || now < e.t0 || now >= e.t0 + e.dur) continue;
      const amp = e.mag * GameRenderer.fadeAfter(now - e.t0, e.dur, e.hold), w = e.rate || 1;
      x += Math.sin(now * 0.09 * w + e.t0) * amp;
      y += Math.cos(now * 0.11 * w + e.t0 * 1.3) * amp;
      lim = Math.max(lim, e.mag);
    }
    const clamp = v => Math.max(-lim, Math.min(lim, v));
    return { x: clamp(x), y: clamp(y) };
  }

  // ゆれの強さ（1 → 0）。u: はじまってからの ミリ秒、dur: 長さ。hold までは 1 のまま、そのあと だんだん 弱める
  static fadeAfter(u, dur, hold = 0) {
    const h = Math.max(0, Math.min(hold || 0, dur));
    if (u < h) return 1;
    const v = Math.min(1, Math.max(0, (u - h) / Math.max(1, dur - h)));
    return (1 - v) * (1 - v);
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

  // slot（'move' | 'reveal' | 'resolution' | 'showdown' | 'happening'）に state を置き、ms 後に外して resolve する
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

  // 各駒の上に、選んだ行動を吹き出しで出す。ラストスパートのターンなら吹き出しに 🔥。
  // opts.spurt（true / false）を渡さないときは、actions を返した resolveTurn の結果（game.turnResults）の spurt で決める
  // （公開は resolveTurn のあとなので、game.isLastSpurt() は次のターンを見てしまう）。
  // その結果で入る ⭐ は、解決の演出で「+N⭐」が出るまで盤の順位に入れない。たまも 同じで、⭐ に かえた たま と
  // ラストスパートで ふせいで ふえた たま、うった たま と うつで 当てて もどる たま は 解決の演出まで 前の数。
  // でか⭐ も 解決の演出で うつるまで 前の人のまま。
  // CPU の ふせたカードは、吹き出しと入れかわりに消す
  showReveal(actions, ms = 1200, opts = {}) {
    this.setCpuReady(null);
    const res = (opts && opts.result) || this.resultFor(actions);
    const spurt = opts && typeof opts.spurt === 'boolean' ? opts.spurt : !!(res && res.spurt);
    const holds = [], ammoHolds = [];
    if (res) {
      for (const s of GameRenderer.pendingStars(res.hits)) holds.push({ id: s.id, points: s.points, at: Infinity });
      for (const st of res.stars || []) {
        holds.push({ id: st.id, points: st.points, at: Infinity });
        ammoHolds.push({ id: st.id, gain: GameRenderer.starAmmo(res, st.id), at: Infinity });
      }
      for (const h of res.hits || []) {
        if (h.kind === 'blocked' && h.gain > 0) ammoHolds.push({ id: h.targetId, gain: h.gain, at: Infinity });
        if (h.kind === 'hit' && h.refund > 0 && h.shooterId) ammoHolds.push({ id: h.shooterId, gain: h.refund, at: Infinity });
      }
      // うつ・つらぬく の たまは 弾が 出るまで へらさない（エンジンは もう へらしている）
      for (const [id, a] of res.actions || []) {
        const cost = a && (a.type === 'shoot' || a.type === 'pierce') ? GameRenderer.shotCost(a.type) : 0;
        if (cost > 0) ammoHolds.push({ id, gain: -cost, at: Infinity });
      }
    }
    const mv = res && res.bigStarMove;
    const bigStar = mv && mv.to ? { from: mv.from || null, to: mv.to, start: Infinity, end: Infinity } : null;
    const state = { actions: new Map(actions || []), t0: performance.now(), ms: Math.max(1, ms), spurt, turn: res ? res.turn : undefined, holds, ammoHolds, bigStar };
    return this.runTimed('reveal', state, ms);
  }

  // ハプニングの演出。detail: game.applyHappening() の返り値（エンジンはもう たま・場所・点数を変えている）。
  // ほし 2ばい: 盤の まんなかに ✨「⭐×2」が ぽんと出る / たま まんたん: みんなに ためるの輪と「+N」
  // せきがえ: 駒が 前のマスから 新しいマスへ 少しずつずらして ぴょーんと飛ぶ / ぎゃくてん チャンス: 少しためてから「+2⭐」。
  // だいたい 1.2〜1.8秒（動きを減らす設定なら短く、ゆれと光なし）。見せるものがなければ すぐ resolve
  playHappening(detail) {
    const build = detail && GameRenderer.HAPPENING_BUILDERS[detail.key];
    const t0 = performance.now();
    const state = build ? this[build](detail, t0) : null;
    if (!state) { this.cancel('happening'); return Promise.resolve(); }
    Object.assign(state, { key: detail.key, t0 });
    return this.runTimed('happening', state, state.ms);
  }

  // ほし 2ばい: 盤の まんなかに 金の ⭐ と「×2」と「ほし 2ばい！」が ぽんと出て、金の輪と きらきらが はじける。
  // 動きを減らす設定なら ふわっと出て 消えるだけ（輪・粒・光なし）。multiplier が 1 以下なら 見せるものはない
  happeningDouble(d, t0) {
    const n = Number.isFinite(d.multiplier) ? d.multiplier : 2;
    if (!(n > 1)) return null;
    const T = this.reduced ? GameRenderer.DOUBLE_REDUCED : GameRenderer.DOUBLE;
    const pop = t0 + T.pop;
    if (!this.reduced) {
      const m = this.game.mapSize, mid = { x: (m - 1) / 2, y: (m - 1) / 2 };
      this.effects.push({ type: 'ring', pos: mid, rgb: [254, 202, 87], size: 1.6, t0: pop, dur: GameRenderer.FX.ring * 1.3 });
      this.effects.push({ type: 'starring', pos: mid, t0: pop, dur: GameRenderer.FX.ring * 1.4 });
      this.addParticles(mid, '#feca57', 24, pop, { spread: 2.2, streak: true, dur: 700 });
      this.addParticles(mid, '#fff3c4', 12, pop, { spread: 1.4, dur: 700 });
      this.flash(pop, [254, 202, 87], 0.16);
    }
    return { banner: { text: '×' + n, label: `ほし ${n}ばい！`, t0: pop, dur: T.ms - T.pop - T.tail }, ms: T.ms };
  }

  // たま まんたん: みんなに 少しずつずらして 水色の ためるの輪。たまが増えた人には「+N」（増えるまで ● は前の数）
  happeningFullAmmo(d, t0) {
    const gains = d.gains instanceof Map ? d.gains : new Map(Object.entries(d.gains || {}));
    const ids = [...gains.keys()].filter(id => this.game.players.has(id));
    if (ids.length === 0) return null;
    const T = this.reduced ? GameRenderer.FULL_AMMO_REDUCED : GameRenderer.FULL_AMMO;
    const ammoHolds = [];
    ids.forEach((id, i) => {
      const p = this.game.players.get(id), pos = { x: p.pos.x, y: p.pos.y }, gain = gains.get(id) || 0;
      const tb = t0 + T.start + i * T.stagger;
      this.effects.push({ type: 'charge', id, t0: tb, dur: GameRenderer.FX.charge });
      this.effects.push({ type: 'ring', pos, rgb: [72, 219, 251], size: 0.55, t0: tb, dur: GameRenderer.FX.ring });
      this.addParticles(pos, '#48dbfb', 12, tb, { spread: 0.8, inward: true, dur: 600 });
      if (gain > 0) {
        this.effects.push({ type: 'points', pos, text: '+' + gain, ammo: true, t0: tb + T.pop, dur: GameRenderer.FX.ammo });
        this.addParticles(pos, '#48dbfb', 10, tb + T.pop, { spread: 0.9, streak: true, dur: 500 });
        ammoHolds.push({ id, gain, at: tb + T.pop });
      }
    });
    this.flash(t0 + T.start, [72, 219, 251], 0.14);
    const last = t0 + T.start + (ids.length - 1) * T.stagger;
    return { ammoHolds, ms: Math.min(1800, Math.max(T.min, last - t0 + T.tail)) };
  }

  // せきがえ: 駒を 1人ずつ ずらして、前のマス（from）から 新しいマス（to）へ 山なりに飛ばす。
  // 飛びたつところで ぽふっ、着くところで 自分の色の粒。飛ぶ前は 前のマスにいるように描く（piecePos）
  happeningShuffle(d, t0) {
    const from = d.from instanceof Map ? d.from : new Map(), to = d.to instanceof Map ? d.to : new Map();
    const ids = [...from.keys()].filter(id => to.has(id) && this.game.players.has(id));
    if (ids.length === 0) return null;
    const T = this.reduced ? GameRenderer.SHUFFLE_REDUCED : GameRenderer.SHUFFLE;
    const flights = new Map();
    ids.forEach((id, i) => {
      const a = from.get(id), b = to.get(id);
      const start = t0 + T.start + i * T.stagger, end = start + T.fly;
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      // 上のはしの行では、いちばん高いところでも 体が キャンバスから出ない高さまで
      const room = (a.y + b.y) / 2 + 0.5 + this.padding / Math.max(1, this.cellSize) - 0.32;
      const height = Math.max(0.15, Math.min(T.maxHeight, T.height + 0.12 * dist, room));
      flights.set(id, { from: { x: a.x, y: a.y }, to: { x: b.x, y: b.y }, start, end, height });
      this.addParticles(a, 'rgba(230,232,255,0.9)', 10, start, { spread: 0.5, size: 3, dur: 420 });
      this.addParticles(b, this.colorOf(id), 10, end, { spread: 0.65, streak: true, dur: 450 });
      this.addParticles(b, 'rgba(200,200,220,0.7)', 6, end, { spread: 0.45, size: 2.5, dur: 420, dust: true });
      this.effects.push({ type: 'ring', pos: { x: b.x, y: b.y }, rgb: GameRenderer.hexRgb(this.colorOf(id)), size: 0.5, t0: end, dur: GameRenderer.FX.ring * 0.8 });
    });
    const last = t0 + T.start + (ids.length - 1) * T.stagger + T.fly;
    return { flights, ms: Math.min(1800, Math.max(T.min, last - t0 + T.tail)) };
  }

  // ぎゃくてん チャンス: もらう人に 金の粒が集まってから「+2⭐」と 金の はじけ。⭐ は そのときまで盤の順位に入れない
  happeningComeback(d, t0) {
    const winners = (d.winners || []).filter(id => this.game.players.has(id));
    if (winners.length === 0) return null;
    const T = this.reduced ? GameRenderer.COMEBACK_REDUCED : GameRenderer.COMEBACK;
    const points = d.points || 2, pop = t0 + T.pop;
    for (const id of winners) {
      const p = this.game.players.get(id), pos = { x: p.pos.x, y: p.pos.y };
      if (!this.reduced) this.addParticles(pos, '#feca57', 14, t0, { spread: 1.1, inward: true, dur: T.pop });
      this.effects.push({ type: 'points', pos, text: GameRenderer.pointsText(points), big: true, t0: pop, dur: GameRenderer.FX.points });
      this.effects.push({ type: 'ring', pos, rgb: [254, 202, 87], t0: pop, dur: GameRenderer.FX.ring });
      this.effects.push({ type: 'starring', pos, t0: pop, dur: GameRenderer.FX.ring * 1.2 });
      this.addParticles(pos, '#feca57', 24, pop, { spread: 1.3, streak: true });
      this.addParticles(pos, '#fff3c4', 8, pop, { spread: 0.7 });
      this.effects.push({ type: 'happy', id, t0: pop, dur: GameRenderer.HAPPY_MS });
    }
    this.flash(pop, [254, 202, 87], 0.14);
    return { holds: winners.map(id => ({ id, points, at: pop })), ms: T.ms };
  }

  // 人間が選んでいるあいだ、もう行動を決めた CPU の駒の上に ふせたカード（「？」）を出す。ids: CPU の id（null で消す）。
  // カードは CARD_POP_MS かけて 1回だけ ぽんと出て、あとは止まったまま（同じ CPU をもう一度わたしても ぽんとしない）
  setCpuReady(ids) {
    const list = ids ? [...ids] : [];
    const now = performance.now(), prev = this.cardSeen || new Map();
    this.cardSeen = new Map(list.map(id => [id, prev.has(id) ? prev.get(id) : (this.reduced ? -Infinity : now)]));
    this.cpuReady = list.length ? new Set(list) : null;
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
  // さいごのターン（resolveTurn のあとなので result.turn で見る）は かなりの スローモーション（finalSlow 倍。ふつうは FINAL_SLOW）、
  // 止めも FINAL_STOP 倍、爆発も FINAL_FX_SLOW 倍 ゆっくり。当たったら スローの まま 盤が はげしく ゆれる（FINAL_QUAKE）。
  // ラストスパート（result.spurt）は、弾が炎のほうき星に、ためるは2倍、ふせいだら「+1」（たま）、はねかえしは炎。
  // つらぬく（pierce）の弾は 光の やり。まもるを わったら（brokeGuard）盾が くだける。ふつうの弾と ぶつかったら
  // やりだけ くだけて「パリーン！」、ふつうの弾は 白く光って つきぬける（clash.through）。
  // うつ・つらぬく の たまの ● は 弾が 出るときに へり、うつで 当てたら（hit.refund）「+1」と いっしょに もどる。
  // だれとも ならんでいない人の ⭐（result.stars）は たまの ● が ⭐ に かわって「+N⭐」。
  // でか⭐ が うつるとき（result.bigStarMove）は、きめての 弾が 当たったあと 当てた人へ とんでいく
  playResolution(result) {
    const final = !!(this.game && Number.isFinite(this.game.maxTurns) && result.turn === this.game.maxTurns - 1);
    const spurt = !!result.spurt;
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
      // burstAt: つらぬく が くだけた ステップ（くだけなければ undefined）、breaks: ふつうの弾が やりを つきぬけた ステップ
      trails.push({
        bulletId: tr.bulletId, end: tr.end, points, times, realEnd, reflectAt: rh ? rh.step : (tr.isReflected ? 0 : Infinity),
        color: this.colorOf(tr.firedBy || tr.ownerId), pierce: !!tr.pierce, burstAt: undefined, breaks: [],
      });
    }
    // さいごのターンは スローモーション（長い ターンは 少し はやめる）
    const slow = final ? GameRenderer.finalSlow(maxLen - 1) : 1;
    const STEP = GameRenderer.STEP_MS * slow, LAUNCH = GameRenderer.LAUNCH_MS * slow;
    // さいごのターンの 爆発の 長さの 倍率（はじめからの 光や 輪も）
    const fxk = final ? GameRenderer.FINAL_FX_SLOW : 1;
    // うつ人（ねらいの矢印と、弾が出る瞬間の光）。つらぬく も 同じように ねらう
    const shooters = [];
    for (const [id, a] of (result.actions || [])) {
      if (!a || (a.type !== 'shoot' && a.type !== 'pierce') || !DIR_VEC[a.direction]) continue;
      const player = this.game.players.get(id);
      if (!player) continue;
      const pierce = a.type === 'pierce';
      shooters.push({ id, dir: DIR_VEC[a.direction], color: this.colorOf(id), pierce, cost: GameRenderer.shotCost(a.type) });
      this.effects.push({ type: 'muzzle', id, dir: DIR_VEC[a.direction], color: this.colorOf(id), fire: spurt, pierce, t0: t0 + LAUNCH, dur: GameRenderer.FX.muzzle * fxk });
      const tip = { x: player.pos.x + DIR_VEC[a.direction].x * 0.35, y: player.pos.y + DIR_VEC[a.direction].y * 0.35 };
      this.addParticles(tip, this.colorOf(id), 10, t0 + LAUNCH, { spread: 0.55, streak: true, dur: 450 * fxk });
      if (spurt) this.addParticles(tip, '#ff6b35', 8, t0 + LAUNCH, { spread: 0.75, streak: true, dur: 500 * fxk });
      if (pierce && !this.reduced) this.addParticles(tip, GameRenderer.PIERCE.spark, 8, t0 + LAUNCH, { spread: 0.7, streak: true, dur: 380 * fxk });
    }
    const events = [];
    for (const h of hits) events.push({ time: LAUNCH + h.step * STEP, hit: h });
    for (const c of clashes) {
      const at = this.isHalf(c) ? c.step - 0.5 : c.step, ev = { time: LAUNCH + at * STEP, clash: c };
      if (c.through && c.through.length > 0) {
        // つらぬく が くだけて、ふつうの弾が つきぬける（くだけた やりは そこで おわっている 弾）
        const near = (a, b) => Math.abs(a - b) < 1e-6;
        const lances = trails.filter(tr => tr.pierce && tr.end === 'clash' && near(tr.realEnd, at)
          && near(tr.points[tr.points.length - 1].x, c.x) && near(tr.points[tr.points.length - 1].y, c.y));
        const survivors = trails.filter(tr => c.through.includes(tr.bulletId));
        for (const tr of lances) tr.burstAt = at;
        for (const tr of survivors) tr.breaks.push(at);
        ev.burst = { lances, survivors };
      }
      events.push(ev);
    }
    events.sort((a, b) => a.time - b.time);
    for (const id of result.charges || []) {
      // ラストスパートは2倍ためる（power 2）。増えた数を「+2」で出す（上限でへったときはその数、増えなければ出さない）
      this.effects.push({ type: 'charge', id, t0, dur: GameRenderer.FX.charge * (spurt ? 1.25 : 1) * fxk, power: spurt ? 2 : 0 });
      const player = this.game.players.get(id);
      if (!player) continue;
      this.addParticles(player.pos, '#48dbfb', 10, t0, { spread: 0.7, inward: true, dur: 600 * fxk });
      if (!spurt) continue;
      this.addParticles(player.pos, '#feca57', 10, t0, { spread: 1, inward: true, dur: 650 * fxk });
      const ch = result.ammoChanges;
      const gain = ch && typeof ch.get === 'function' ? (ch.get(id) || 0) : 2;
      if (gain > 0) this.effects.push({ type: 'points', pos: { x: player.pos.x, y: player.pos.y }, text: '+' + gain, ammo: true, t0: t0 + 120, dur: GameRenderer.FX.ammo });
    }
    const k = final ? GameRenderer.FINAL_STOP : 1;
    const freezes = GameRenderer.freezePlan(events.map(ev => ({ at: ev.time, dur: (GameRenderer.HITSTOP_MS[GameRenderer.stopKind(ev)] || 0) * k })));
    const stopTotal = freezes.reduce((s, f) => s + f.dur, 0);
    const shots = trails.length > 0 ? LAUNCH : 0;
    let ms = shots + (maxLen - 1) * STEP + GameRenderer.RESOLUTION_TAIL_MS + stopTotal;
    // ev が 当たった瞬間（ヒットストップの止め始め）と、止めが終わって 爆発が はじける時刻
    const impactAt = (ev) => t0 + GameRenderer.stopStart(ev.time, freezes);
    const releaseAt = (ev) => { const f = freezes.find(x => Math.abs(x.at - ev.time) < 1e-6); return impactAt(ev) + (f ? f.dur : 0); };
    // そのターンの ⭐ は「+N⭐」が出る瞬間（ヒットストップが終わったところ）まで盤の順位に入れない。
    // ふせいで ふえた たま は「+1」が出るまで 前の数。まもるを わられた人の 盾は 当たった瞬間に消す。
    // うった たまの ● は 弾が 出るまで のこし、うつで 当てて もどる たまは「+1」が出るまで 入れない
    const holds = [], ammoHolds = [], brokenAt = new Map();
    for (const sh of shooters) if (sh.cost > 0) ammoHolds.push({ id: sh.id, gain: -sh.cost, at: t0 + LAUNCH });
    for (const ev of events) {
      if (!ev.hit) continue;
      for (const s of GameRenderer.pendingStars([ev.hit])) holds.push({ id: s.id, points: s.points, at: releaseAt(ev) });
      if (ev.hit.kind === 'blocked' && ev.hit.gain > 0) ammoHolds.push({ id: ev.hit.targetId, gain: ev.hit.gain, at: releaseAt(ev) + GameRenderer.BLOCK_POP_MS });
      if (ev.hit.kind === 'hit' && ev.hit.refund > 0 && ev.hit.shooterId) ammoHolds.push({ id: ev.hit.shooterId, gain: ev.hit.refund, at: releaseAt(ev) + GameRenderer.REFUND_POP_MS });
      if (ev.hit.brokeGuard && !brokenAt.has(ev.hit.targetId)) brokenAt.set(ev.hit.targetId, impactAt(ev));
      // さいごのターンの 当たりは、はげしい ゆれが おさまるまで 待つ（動きを減らす設定でも 長さは 同じ）
      if (final && ev.hit.kind === 'hit') ms = Math.max(ms, releaseAt(ev) - t0 + GameRenderer.FINAL_QUAKE.ms + GameRenderer.FINAL_QUAKE.settle);
    }
    // だれとも ならんでいない人の ⭐: いちばん右の たまの ● が ⭐ に かわり（そこで ● が へる）、上へ ぽんと出て「+N⭐」（そこで ⭐ がふえる）
    const G = this.reduced ? GameRenderer.GATHER_REDUCED : GameRenderer.GATHER;
    for (const st of result.stars || []) {
      const p = this.game.players.get(st.id);
      if (!p) continue;
      const pos = { x: p.pos.x, y: p.pos.y }, tb = t0 + G.start, pop = tb + G.morph, gain = GameRenderer.starAmmo(result, st.id);
      this.effects.push({ type: 'gather', id: st.id, slot: Math.max(0, p.ammo || 0), t0: tb, morph: G.morph, dur: G.morph + G.rise });
      this.effects.push({ type: 'points', pos, text: GameRenderer.pointsText(st.points), t0: pop, dur: GameRenderer.FX.points });
      this.effects.push({ type: 'happy', id: st.id, t0: pop, dur: GameRenderer.HAPPY_MS });
      if (!this.reduced) this.addParticles(pos, '#feca57', 12, pop, { spread: 0.8, streak: true, dur: 500 });
      holds.push({ id: st.id, points: st.points, at: pop });
      if (gain) ammoHolds.push({ id: st.id, gain, at: tb });
    }
    // でか⭐: きめての 当たり（エンジンの passBigStar と同じ。いちばん はやく、もっている人に 当てた弾）の 爆発のあと とぶ
    let bigStar = null;
    const mv = result.bigStarMove;
    if (mv && mv.to) {
      const from = mv.from || null, T = this.reduced ? GameRenderer.BIG_STAR_FLY_REDUCED : GameRenderer.BIG_STAR_FLY;
      const ev = events.find(e => e.hit && e.hit.kind === 'hit' && e.hit.shooterId === mv.to && e.hit.targetId !== mv.to && (!from || e.hit.targetId === from)) || null;
      const start = (ev ? releaseAt(ev) : t0 + LAUNCH) + T.delay;
      bigStar = { from, to: mv.to, start, end: start + (from ? T.fly : T.pop), ev };
      ms = Math.max(ms, bigStar.end - t0 + GameRenderer.BIG_STAR_FLY.settle);
    }
    const state = {
      t0, launch: LAUNCH, step: STEP, slow, final, spurt, turn: result.turn, holds, ammoHolds, brokenAt, bigStar, freezes, ms, trails, events, next: 0, textOffsets: new Map(), shooters,
      actions: new Map(result.actions || []), guards: [...(result.guards || [])], reflects: [...(result.reflects || [])],
    };
    return this.runTimed('resolution', state, ms);
  }

  // さいごのターンの スローの 倍率。steps は いちばん 長く とぶ 弾の ステップ数。ねらいと 弾の 時間が
  // FINAL_SLOW 倍で FINAL_TRAVEL_MS を こえるなら、こえないところまで はやめる（でも FINAL_SLOW_MIN 倍より はやくしない）
  static finalSlow(steps) {
    const base = GameRenderer.LAUNCH_MS + Math.max(0, steps || 0) * GameRenderer.STEP_MS;
    return Math.max(GameRenderer.FINAL_SLOW_MIN, Math.min(GameRenderer.FINAL_SLOW, GameRenderer.FINAL_TRAVEL_MS / base));
  }

  // うつ・つらぬく で へる たまの数（エンジンの ACTION_COSTS）
  static shotCost(type) {
    if (typeof ACTION_COSTS !== 'undefined' && Number.isFinite(ACTION_COSTS[type])) return ACTION_COSTS[type];
    return type === 'pierce' ? 2 : type === 'shoot' ? 1 : 0;
  }

  // ヒットストップの長さを決める種類（まもるを わった当たりは 少し長く止めて ひびを見せる。つらぬく が くだけるのは burst）
  static stopKind(ev) {
    if (ev.clash) return ev.clash.through && ev.clash.through.length > 0 ? 'burst' : 'clash';
    return ev.hit.brokeGuard ? 'break' : ev.hit.kind;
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
  // 吹き出しが出た瞬間と、うれしいときは小さくぴょん。当てられた駒は少しの間 横にぶるぶる揺れて、ぷるんとつぶれる
  // （さいごのターンは もっと 長く はげしく ふるえる: tremble）。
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
    // せきがえ: 飛ぶ前は前のマス、飛んでいるあいだは山なり、着いたら ぷるんとつぶれる（エンジンはもう新しいマスに動かしている）
    const fl = this.flightOf(player.id);
    if (fl) {
      if (now < fl.start) { x = fl.from.x; y = fl.from.y; }
      else if (now < fl.end) {
        const u = (now - fl.start) / (fl.end - fl.start), e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
        x = fl.from.x + (fl.to.x - fl.from.x) * e; y = fl.from.y + (fl.to.y - fl.from.y) * e;
        lift += fl.height * GameRenderer.hopLift(u);
        const q = GameRenderer.squash(u * GameRenderer.HOP_AIR, 0.9);
        sx *= q.sx; sy *= q.sy;
      } else if (now - fl.end < GameRenderer.LAND_MS) {
        const q = GameRenderer.squash(GameRenderer.HOP_AIR + (now - fl.end) / GameRenderer.LAND_MS * (1 - GameRenderer.HOP_AIR), 0.9);
        sx *= q.sx; sy *= q.sy;
      }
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
      } else if (!this.reduced && d.type === 'tremble' && now < d.t0 + d.dur) {
        // さいごのターンに 当てられた駒は、盤と いっしょに たて・よこに はげしく ふるえる
        const k = GameRenderer.FINAL_QUAKE.piece * GameRenderer.fadeAfter(now - d.t0, d.dur, d.hold);
        x += Math.sin(now * 0.47 + 1.3) * k;
        y += Math.cos(now * 0.61) * k * 0.8;
      }
    }
    const sd = this.showdown;
    if (sd && !this.reduced && sd.foes.has(player.id)) {
      x += Math.sin(now * 0.07 + this.seatOf(player.id) * 2.1) * (sd.final ? 0.025 : 0.012);
    }
    return { x, y, lift, sq: { sx, sy } };
  }

  // せきがえで その駒が飛ぶ予定（{ from, to, start, end, height }）。せきがえ中でなければ null
  flightOf(id) {
    const hp = this.happening;
    return (hp && hp.flights && hp.flights.get(id)) || null;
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
      if ((a.type === 'shoot' || a.type === 'pierce') && DIR_VEC[a.direction]) return { mood: 'aim', look: { x: DIR_VEC[a.direction].x, y: DIR_VEC[a.direction].y } };
      if (a.type === 'guard') return { mood: 'brace', look: still };
      if (a.type === 'reflect') return { mood: 'aim', look: this.lookAt(player, this.nearestFoe(id)) };
      if (a.type === 'charge' || a.type === 'star') return { mood: 'sparkle', look: still };
    }
    const fl = this.flightOf(id);
    if (fl && now >= fl.start && now < fl.end) return { mood: 'hop', look: { x: Math.sign(fl.to.x - fl.from.x), y: Math.sign(fl.to.y - fl.from.y) } };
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
  // ラストスパート（r.spurt）は少し大きく: ふせいだら「+1」（たま）、はねかえしは炎、当たったら火の玉と大きな「+3⭐」。
  // まもるを わった当たり（brokeGuard）は 盾が くだけて「ガード ブレイク！」。1いに 当てたら「+N⭐」の下に「1いボーナス +1」。
  // うつで 当てたら（refund）うった人の 横に たまの「+1」。つらぬく が ふつうの弾に くだけたら「パリーン！」（lanceBurst）。
  // さいごのターン（r.final）は、爆発も スローで（FINAL_FX_SLOW 倍の 長さ）
  fireEvent(r, ev, tImp, stop) {
    const ne = this.effects.length, np = this.particles.length;
    if (ev.clash && ev.burst) this.lanceBurst(r, ev, tImp, stop);
    else if (ev.clash) this.clashFx(r, ev, tImp, stop);
    else this.hitFx(r, ev, tImp, stop);
    if (r.final) this.slowFx(ne, np, GameRenderer.FINAL_FX_SLOW);
  }

  // ne ばんめ・np ばんめ から あとに 出た 粒と、爆発の エフェクト（SLOW_FX）を k 倍 長くする（はじまる時刻は そのまま）
  slowFx(ne, np, k) {
    for (let i = np; i < this.particles.length; i++) this.particles[i].dur *= k;
    for (let i = ne; i < this.effects.length; i++) if (GameRenderer.SLOW_FX.includes(this.effects[i].type)) this.effects[i].dur *= k;
  }

  // ふつうの 相殺（ふつうの弾どうし・つらぬく どうし）: 「ドカン！」と 火の玉
  clashFx(r, ev, tImp, stop) {
    const FX = GameRenderer.FX, cs = this.cellSize, big = r.final ? 1.3 : r.spurt ? 1.15 : 1, tRel = tImp + stop;
    const pos = { x: ev.clash.x, y: ev.clash.y };
    this.impact(r, 'clash', pos, null, tImp, stop);
    this.pushText(r, pos, tRel, 'ドカン！', [254, 202, 87], 'clash');
    this.effects.push({ type: 'boom', pos, t0: tRel, dur: FX.boom });
    this.effects.push({ type: 'ring', pos, rgb: [254, 202, 87], t0: tRel, dur: FX.ring });
    this.addParticles(pos, '#feca57', 24, tRel, { spread: 1.2 * big, streak: true });
    this.addParticles(pos, '#ff6b35', 10, tRel, { spread: 0.8 * big });
    this.shake(tImp, cs * 0.07 * big, FX.shake * 0.7 + stop);
    this.flash(tRel, [254, 202, 87], 0.18);
  }

  // つらぬく が ふつうの弾と ぶつかって くだける（ev.burst: { lances: くだけた やり, survivors: つきぬける ふつうの弾 }）。
  // 止めている間は やりに ひびが入り（drawLance）、止めが おわると やりが かけらに なって うしろへ とびちり「パリーン！」。
  // ふつうの弾は とまらずに 白く光って つきぬけ（drawBullets）、その まま エンジンの とおりに 当たる。
  // 動きを減らす設定なら かけらは とばさず、ひびの入った やりが その場で うすれて消える（粒・ゆれ・光なし）
  lanceBurst(r, ev, tImp, stop) {
    const FX = GameRenderer.FX, P = GameRenderer.PIERCE, cs = this.cellSize, big = r.final ? 1.3 : r.spurt ? 1.15 : 1, tRel = tImp + stop;
    const pos = { x: ev.clash.x, y: ev.clash.y };
    this.impact(r, 'burst', pos, null, tImp, stop);
    // 「パリーン！」は 弾の とおり道の よこ（よこ向きなら 下、たて向きなら 右か左）に出して、
    // あとから 駒の上に 出る「ヒット！」と かさならないように
    const d0 = ev.burst.lances.length ? this.headDir(ev.burst.lances[0], ev.burst.lances[0].points.length - 2) : { x: 1, y: 0 };
    const m = this.game.mapSize;
    const aside = d0.x !== 0 ? { x: 0, y: pos.y < m - 1.5 ? GameRenderer.BURST_TEXT_ASIDE : 0 } : { x: pos.x < (m - 1) / 2 ? 1.4 : -1.4, y: 0.55 };
    this.pushText(r, pos, tRel, 'パリーン！', [255, 242, 0], 'burst', aside);
    for (const tr of ev.burst.lances) {
      const dir = this.headDir(tr, tr.points.length - 2);
      const shards = Array.from({ length: 7 }, (_, i) => ({
        // うしろ（来た向き）を まんなかに ±75° の おうぎ形。いくつかは よこへ
        a: Math.PI + (i / 6 - 0.5) * 2.6 + (Math.random() - 0.5) * 0.4, v: 0.45 + Math.random() * 0.5,
        len: 0.12 + Math.random() * 0.1, w: 0.04 + Math.random() * 0.035, spin: (Math.random() - 0.5) * 14, r0: Math.random() * Math.PI, drop: 0.15 + Math.random() * 0.35,
      }));
      const bolts = Array.from({ length: 5 }, (_, i) => ({ a: (i / 5) * Math.PI * 2 + Math.random() * 0.9, len: 0.35 + Math.random() * 0.3, seed: Math.random() * 100 }));
      this.effects.push({ type: 'lanceburst', pos, dir, color: tr.color, t0: tRel, dur: FX.lanceBurst, fly: !this.reduced, shards, bolts });
    }
    this.effects.push({ type: 'ring', pos, rgb: [255, 242, 0], size: 0.8, t0: tRel, dur: FX.ring });
    for (const tr of ev.burst.survivors) this.effects.push({ type: 'ring', pos, rgb: GameRenderer.hexRgb(tr.color), size: 0.5, t0: tRel, dur: FX.ring * 0.8 });
    if (!this.reduced) {
      this.addParticles(pos, P.spark, 18, tRel, { spread: 1.1 * big, streak: true, dur: 520 });
      this.addParticles(pos, '#ffffff', 8, tRel, { spread: 0.7 * big, dur: 450 });
    }
    this.shake(tImp, cs * 0.06 * big, FX.shake * 0.6 + stop);
    this.flash(tRel, [255, 242, 0], 0.14);
  }

  // 駒に とどいた 弾（ふせいだ・はねかえした・当たった）
  hitFx(r, ev, tImp, stop) {
    const FX = GameRenderer.FX, cs = this.cellSize, big = r.final ? 1.3 : r.spurt ? 1.15 : 1;
    const tRel = tImp + stop;
    const h = ev.hit;
    const target = this.game.players.get(h.targetId);
    if (!target) return;
    const pos = { x: target.pos.x, y: target.pos.y };
    this.impact(r, h.kind, pos, h.targetId, tImp, stop);
    if (h.kind === 'blocked') {
      // ラストスパートで ふせぐと たまが ふえる（gain。⭐ は もらえない）。盾の中が たまの水色に光り、
      // 「+1」（たまの色と ●）は「ガード！」の文字と重ならないよう駒の横に出す
      const gain = h.gain > 0 ? h.gain : 0, tg = tRel + GameRenderer.BLOCK_POP_MS;
      this.effects.push({ type: 'guard', id: h.targetId, charged: gain > 0, t0: tRel, dur: FX.guard * (gain ? 1.15 : 1) });
      this.effects.push({ type: 'ring', pos, rgb: [46, 213, 115], t0: tRel, dur: FX.ring });
      this.pushText(r, pos, tRel, 'ガード！', [46, 213, 115], 'guard');
      this.addParticles(pos, '#2ed573', 16, tRel, { spread: 1, streak: true });
      this.addParticles(pos, '#ffffff', 6, tRel, { spread: 0.7 });
      this.shake(tImp, cs * 0.035 * big, FX.shake * 0.6 + stop);
      if (gain) this.ammoPop(pos, gain, tg);
    } else if (h.kind === 'reflect') {
      const fire = !!r.spurt;
      this.effects.push({ type: 'reflect', id: h.targetId, fire, t0: tRel, dur: FX.reflect * (fire ? 1.2 : 1) });
      this.effects.push({ type: 'ring', pos, rgb: fire ? [255, 69, 0] : [255, 165, 2], t0: tRel, dur: FX.ring });
      this.pushText(r, pos, tRel, 'はねかえし！', [255, 165, 2], 'reflect');
      this.addParticles(pos, fire ? '#ff4500' : '#ffa502', 18, tRel, { spread: 1.1 * big, streak: true });
      this.addParticles(pos, fire ? '#feca57' : '#ffffff', fire ? 10 : 6, tRel, { spread: 0.8 });
      if (fire) this.effects.push({ type: 'boom', pos, t0: tRel, dur: FX.boom * 0.8 });
      this.shake(tImp, cs * 0.05 * big, FX.shake * 0.7 + stop);
      this.flash(tRel, fire ? [255, 69, 0] : [255, 165, 2], 0.14);
    } else {
      const broke = !!h.brokeGuard;
      this.effects.push({ type: 'damage', id: h.targetId, t0: tRel, dur: FX.damage });
      this.effects.push({ type: 'dizzy', id: h.targetId, t0: tRel, dur: GameRenderer.DIZZY_MS });
      this.effects.push({ type: 'ring', pos, rgb: [255, 71, 87], t0: tRel, dur: FX.ring });
      this.pushText(r, pos, tRel, broke ? 'ガード ブレイク！' : 'ヒット！', [255, 71, 87], broke ? 'break' : 'hit');
      this.addParticles(pos, '#ff4757', 26, tRel, { spread: 1.4 * big, streak: true });
      this.addParticles(pos, '#ffffff', 10, tRel, { spread: 0.9 * big });
      this.addParticles(pos, '#ffa502', 8, tRel, { spread: 1 * big });
      if (broke) this.shatter(h.targetId, pos, tImp, stop);
      if (h.pierce && !this.reduced) this.addParticles(pos, GameRenderer.PIERCE.spark, 10, tRel, { spread: 1.2 * big, streak: true, dur: 450 });
      if (r.spurt) {
        // ラストスパートの命中は火の玉
        this.effects.push({ type: 'boom', pos, t0: tRel, dur: FX.boom });
        this.addParticles(pos, '#ff6b35', 10, tRel, { spread: 1.2 * big });
      }
      if (r.final) this.quake(h.targetId, tImp, stop);
      else this.shake(tImp, cs * 0.12 * big, FX.shake + stop);
      this.flash(tRel, [255, 71, 87], 0.26);
      // 当てた人（はね返した弾ならはね返した人）の上に「+N⭐」（ラストスパートは大きく）。当てた人はにっこり。
      // 1いに 当てた ボーナス（bounty）は 下の行に、なぜ 多いのかを 出す。うつで 当てたら 少しあとに 横に たまの「+1」
      const scorer = this.game.players.get(h.shooterId);
      if (scorer) {
        const sp = { x: scorer.pos.x, y: scorer.pos.y };
        const sub = h.bounty > 0 ? GameRenderer.bountyText(h.bounty) : null;
        this.effects.push({ type: 'points', pos: sp, text: GameRenderer.pointsText(h.points || 1), sub, big: !!r.spurt, t0: tRel, dur: GameRenderer.FX.points });
        this.effects.push({ type: 'happy', id: h.shooterId, t0: tRel, dur: GameRenderer.HAPPY_MS });
        if (h.refund > 0) this.ammoPop(sp, h.refund, tRel + GameRenderer.REFUND_POP_MS);
      }
      if (r.bigStar && r.bigStar.ev === ev) this.bigStarLanding(r.bigStar);
    }
  }

  // たまが ふえた ところ（pos）の 横に、たまの「+N」（● つき）と 水色の 輪、まわりから 集まる 水色の粒（t0 に）
  ammoPop(pos, gain, t0) {
    const FX = GameRenderer.FX;
    this.effects.push({ type: 'points', pos, text: '+' + gain, ammo: true, side: true, t0, dur: FX.ammo });
    this.effects.push({ type: 'ring', pos, rgb: [72, 219, 251], size: 0.55, t0, dur: FX.ring });
    if (!this.reduced) this.addParticles(pos, '#48dbfb', 10, t0, { spread: 0.8, inward: true, dur: 450 });
  }

  // さいごのターンの 当たり: スローの まま 盤が はげしく 長く ゆれ（FINAL_QUAKE）、当たった駒も がたがた ふるえる。
  // 止めている間（stop）から ゆれはじめ、止めのあと hold まで 強いまま、のこりで おさまる。動きを減らす設定なら ゆらさない
  quake(id, tImp, stop) {
    if (this.reduced) return;
    const Q = GameRenderer.FINAL_QUAKE, cs = this.cellSize;
    this.shake(tImp, cs * Q.mag, stop + Q.ms, { hold: stop + Q.hold, rate: Q.rate });
    this.effects.push({ type: 'tremble', id, t0: tImp, dur: stop + Q.ms, hold: stop + Q.hold });
  }

  static bountyText(n) { return '1いボーナス +' + n; }

  // まもるを わられた盾: 当たった瞬間（ヒットストップの間）に ひびが入り、止めが終わると 6まいの かけらに なって とびちる。
  // 動きを減らす設定なら とばさず、ひびの入った盾が うすれて消えるだけ（緑の粒も出さない）
  shatter(id, pos, tImp, stop) {
    const shards = Array.from({ length: 6 }, () => ({ spin: (Math.random() - 0.5) * 9, v: 0.75 + Math.random() * 0.5, drop: 0.5 + Math.random() * 0.6 }));
    const cracks = Array.from({ length: 6 }, () => Math.random() - 0.5);
    this.effects.push({ type: 'shatter', id, pos, t0: tImp, stop, dur: stop + GameRenderer.FX.shatter, fly: !this.reduced, shards, cracks });
    if (this.reduced) return;
    this.addParticles(pos, '#2ed573', 14, tImp + stop, { spread: 1.3, streak: true, dur: 550 });
    this.addParticles(pos, '#eafff0', 8, tImp + stop, { spread: 0.9, dur: 500 });
  }

  // でか⭐ が 着いたところ（だれも もっていなかったときは 出てきたところ）で 金の輪・星の輪と、にっこりの ぴょん。
  // 動きを減らす設定なら 粒と光は出さない
  bigStarLanding(mv) {
    const to = this.game.players.get(mv.to);
    if (!to) return;
    const pos = { x: to.pos.x, y: to.pos.y }, at = mv.from ? mv.end : mv.start, FX = GameRenderer.FX;
    this.effects.push({ type: 'starring', pos, t0: at, dur: FX.ring * 1.2 });
    this.effects.push({ type: 'ring', pos, rgb: [254, 202, 87], t0: at, dur: FX.ring });
    this.effects.push({ type: 'happy', id: mv.to, t0: at, dur: GameRenderer.HAPPY_MS });
    if (this.reduced) return;
    this.addParticles(pos, '#feca57', 16, at, { spread: 1.1, streak: true, dur: 600 });
    GameRenderer.RAINBOW.forEach((c, i) => this.addParticles(pos, c, 3, at, { spread: 1.2 + 0.05 * i, size: 2.5, dur: 650 }));
    this.flash(at, [254, 202, 87], 0.12);
  }

  // 当たった瞬間の止め絵: ぎざぎざの衝撃コマ（kind の色）、まわりを暗く、集中線、カメラの寄り。
  // さいごのターンの 当たりは、はげしい ゆれ（FINAL_QUAKE.hold）が つづく間 寄ったまま。
  // 動きを減らす設定なら、衝撃コマだけにする（寄り・集中線・暗くするのはなし）
  impact(r, kind, pos, id, tImp, stop) {
    const look = GameRenderer.IMPACT[kind] || GameRenderer.IMPACT.hit, big = r.final;
    const jit = Array.from({ length: 12 }, () => Math.random());
    this.effects.push({
      type: 'impact', kind, pos, id, rgb: look.rgb, size: look.size * (big ? 1.35 : 1), jit, rot: Math.random() * Math.PI,
      stop, t0: tImp, dur: stop + GameRenderer.IMPACT_FADE_MS,
    });
    if (this.reduced) return;
    const c = this.toCenter(pos), held = big && kind === 'hit';
    const hold = stop + (held ? GameRenderer.FINAL_QUAKE.hold : 0), out = GameRenderer.ZOOM_OUT_MS * (held ? 2 : 1);
    this.effects.push({ type: 'zoom', x: c.x, y: c.y, mag: look.zoom * (big ? 1.6 : 1), hold, t0: tImp, dur: hold + out });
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

  // 同じマスに文字が重なるときは、中央・左・右・その上の段…の順にずらす（マス単位）。base は さいしょから ずらす ぶん
  pushText(r, pos, t0, text, rgb, style, base = null) {
    const key = `${pos.x},${pos.y}`;
    const n = r.textOffsets.get(key) || 0;
    r.textOffsets.set(key, n + 1);
    const col = [0, -1, 1][n % 3];
    const offset = { x: col * 0.4 + ((base && base.x) || 0), y: Math.floor(n / 3) * -0.5 + ((base && base.y) || 0) };
    const jit = Array.from({ length: 14 }, () => Math.random());
    this.effects.push({ type: 'hit', style, pos, t0, dur: GameRenderer.FX.hit, text, rgb, offset, big: !!r.final, jit });
  }

  // 盤を揺らす（mag ピクセル、dur ミリ秒）。opts.hold（ミリ秒）までは 強いまま、opts.rate は ゆれの はやさの 倍率
  shake(t0, mag, dur, opts = {}) {
    if (this.reduced) return;
    const e = { type: 'shake', t0, dur, mag };
    if (opts.hold > 0) e.hold = opts.hold;
    if (opts.rate > 0) e.rate = opts.rate;
    this.effects.push(e);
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
    // 盤の色はターンごとに、落ち着いた青からラストスパートの炎の色へ（heatLevel）
    const heat = this.heat(), hc = this.heatPalette(heat);
    ctx.fillStyle = hc.bg; ctx.fillRect(0, 0, size, size);
    const sh = GameRenderer.shakeOffset(this.effects, now, this.reduced);
    const cam = GameRenderer.zoomAt(this.effects, now, this.reduced);
    ctx.save();
    ctx.translate(sh.x, sh.y);
    if (cam.scale !== 1) { ctx.translate(cam.x, cam.y); ctx.scale(cam.scale, cam.scale); ctx.translate(-cam.x, -cam.y); }
    ctx.lineWidth = 1; ctx.strokeStyle = hc.grid;
    for (let y = 0; y < ms; y++) {
      for (let x = 0; x < ms; x++) {
        const px = pad + x * cs, py = pad + y * cs;
        ctx.fillStyle = ((x + y) % 2 === 0) ? hc.cellA : hc.cellB;
        ctx.fillRect(px, py, cs, cs);
        ctx.strokeRect(px, py, cs, cs);
      }
    }
    // 火の粉と炎のゆらめきは、ほかに何か動いていて描き続けているときだけ動く
    const live = !this.reduced && (this.animating() || this.effects.length > 0 || this.particles.length > 0 || this.focusId !== null);
    this.drawHeat(ctx, now, heat, hc, live);
    ctx.fillStyle = hc.label; ctx.font = `${Math.max(8, cs * 0.18)}px monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < ms; i++) { ctx.fillText(i.toString(), pad + i * cs + cs / 2, pad - 5); ctx.fillText(i.toString(), pad - 5, pad + i * cs + cs / 2); }

    this.drawFinalMood(ctx, now);
    this.drawMoveArrows(ctx, now);
    this.drawDim(ctx, now);
    this.drawSpeedLines(ctx, now);
    this.drawImpacts(ctx, now);
    this.drawShowdown(ctx, now);
    this.drawBullets(ctx, now);
    this.drawLanceBursts(ctx, now);
    this.drawAuras(ctx, now);
    this.drawGuardEffects(ctx, now);
    this.drawReflectEffects(ctx, now);
    // まばたきは、ほかに何か動いていて描き続けているときだけ（止まった絵が目を閉じたままにならないように）
    this.blinkOK = this.focusId !== null || this.animating();
    this.trackRanks(now);
    const names = [], bigId = this.bigStarHeldBy(now);
    for (const player of this.game.players.values()) names.push(this.drawPlayer(ctx, player, now));
    for (const n of names) this.drawMarks(ctx, n.marks, now, bigId);
    // CPU のカードは駒の上、名前の下（上の行の駒の名前を隠さないように）
    this.drawCpuCards(ctx, now);
    for (const n of names) this.drawName(ctx, n);
    this.drawImpactFlash(ctx, now);
    this.drawShatter(ctx, now);
    this.drawMuzzle(ctx, now);
    this.drawChargeEffects(ctx, now);
    this.drawDamageEffects(ctx, now);
    this.drawRings(ctx, now);
    this.drawParticles(ctx, now);
    this.drawGather(ctx, now);
    this.drawHitEffects(ctx, now);
    // とんでいる でか⭐ は「ヒット！」の文字より上（文字の上を とおっても 見えるように）
    this.drawBigStarFlight(ctx, now);
    this.drawPointEffects(ctx, now);
    this.drawDoubleBanner(ctx, now);
    this.drawRevealBubbles(ctx, now);
    ctx.restore();
    this.drawFlash(ctx, now);
    this.lastSig = this.signature();
  }

  // 盤の熱さの演出（マスの上、駒の下）。熱いほど まわりが光り、下から赤くなり、ふちが燃える色に光る。
  // 熱さ EMBER_FROM からは火の粉が左右のふちにそって上っていき、ラストスパートは下のふちに炎。
  // live でないとき（何も動いていない）は、そのときの形のまま止まる。動きを減らす設定なら火の粉は出さず、炎は止めた形
  drawHeat(ctx, now, heat, hc, live) {
    const cs = this.cellSize, pad = this.padding, W = this.game.mapSize * cs;
    const g = this.heatGradients(ctx, heat, hc);
    ctx.fillStyle = g.vignette; ctx.fillRect(pad, pad, W, W);
    if (g.haze) { ctx.fillStyle = g.haze; ctx.fillRect(pad, pad + W - g.hazeH, W, g.hazeH); }
    if (!this.reduced && heat >= GameRenderer.EMBER_FROM) this.drawEmbers(ctx, now, heat);
    // ふち（ラストスパートは ゆっくり明るくなったり暗くなったり）
    const pulse = live && heat >= GameRenderer.HEAT_SPURT ? 0.75 + 0.25 * Math.sin(now / 260) : 1;
    const blur = heat < 0.3 ? 0 : (heat - 0.3) / 0.7 * 20 * pulse;
    ctx.save();
    ctx.strokeStyle = hc.border; ctx.lineWidth = 3 + 2 * heat;
    if (blur > 0) { ctx.shadowColor = hc.glow; ctx.shadowBlur = blur; }
    ctx.strokeRect(pad, pad, W, W);
    ctx.restore();
    if (heat >= GameRenderer.HEAT_SPURT) this.drawFlames(ctx, this.reduced ? 0 : now, heat, g);
  }

  // 熱さの光と炎のグラデーション（熱さと盤の大きさが変わったときだけ作り直す）
  heatGradients(ctx, heat, hc) {
    const cs = this.cellSize, pad = this.padding, W = this.game.mapSize * cs;
    const key = `${heat}|${cs}|${pad}|${W}`;
    const c = this.heatCache;
    if (c && c.key === key && c.ctx === ctx) return c;
    const mid = pad + W / 2, rgba = GameRenderer.rgba;
    const vignette = ctx.createRadialGradient(mid, mid, W * 0.3, mid, mid, W * 0.75);
    vignette.addColorStop(0, rgba(hc.glow, 0));
    vignette.addColorStop(1, rgba(hc.glow, 0.06 + 0.3 * heat));
    let haze = null;
    const hazeH = Math.min(W, cs * 3);
    if (heat > 0.5) {
      haze = ctx.createLinearGradient(0, pad + W, 0, pad + W - hazeH);
      haze.addColorStop(0, rgba(hc.glow, (heat - 0.5) / 0.5 * 0.3));
      haze.addColorStop(1, rgba(hc.glow, 0));
    }
    // 炎のグラデーションは 0 から -100 の長さで作り、ぬるときに高さに合わせて伸ばす（fillRising）
    const unit = (stops) => { const gr = ctx.createLinearGradient(0, 0, 0, -100); for (const [at, col] of stops) gr.addColorStop(at, col); return gr; };
    const flameOuter = unit([[0, 'rgba(255,69,0,0.95)'], [0.5, 'rgba(255,107,53,0.8)'], [1, 'rgba(255,140,26,0)']]);
    const flameInner = unit([[0, 'rgba(255,243,196,0.95)'], [0.45, 'rgba(254,202,87,0.8)'], [1, 'rgba(254,202,87,0)']]);
    const side = unit([[0, 'rgba(255,90,20,0.85)'], [0.5, 'rgba(255,69,0,0.35)'], [1, 'rgba(255,69,0,0)']]);
    this.heatCache = { key, ctx, vignette, haze, hazeH, flameOuter, flameInner, side };
    return this.heatCache;
  }

  // 炎の高さ（キャンバスの下のはしから、ピクセル）。盤の中には マスの 0.28〜0.48 くらい入る（k: ラストスパートの中の強さ 0→1）
  static flameReach(cs, pad, k) { return pad + Math.max(cs * (0.28 + 0.2 * k), 9 + 6 * k); }

  // いま作ったパスを、0 から -100 へのグラデーション grad を base から上へ高さ h に伸ばしてぬる
  // （パスは作ったときの座標のまま。グラデーションだけが ぬるときの変換で伸びる）
  fillRising(ctx, grad, base, h) {
    ctx.save(); ctx.translate(0, base); ctx.scale(1, Math.max(1, h) / 100); ctx.fillStyle = grad; ctx.fill(); ctx.restore();
  }

  // 炎の舌をならべたパス（下が丸く、先が細くゆれる）。list: [{ x, h, hw, sway }]
  static tonguePath(ctx, base, list) {
    ctx.beginPath();
    for (const { x, h, hw, sway } of list) {
      ctx.moveTo(x - hw, base);
      ctx.bezierCurveTo(x - hw, base - h * 0.45, x - hw * 0.25 + sway * 0.5, base - h * 0.72, x + sway, base - h);
      ctx.bezierCurveTo(x + hw * 0.3 + sway * 0.5, base - h * 0.66, x + hw, base - h * 0.42, x + hw, base);
      ctx.closePath();
    }
  }

  // 火の粉: 左右のふちにそって下から上へ、下のふちからも少し。熱いほど多く速い（t が同じなら同じ位置）
  drawEmbers(ctx, t, heat) {
    const cs = this.cellSize, pad = this.padding, W = this.game.mapSize * cs, H = GameRenderer.hash;
    const f = Math.min(1, (heat - GameRenderer.EMBER_FROM) / (1 - GameRenderer.EMBER_FROM));
    const n = Math.max(3, Math.round(GameRenderer.EMBER_MAX * f));
    const bottom = pad + W, r0 = Math.max(1.3, cs * 0.035);
    ctx.save();
    for (let i = 0; i < n; i++) {
      const a = H(i * 3.1 + 1), b = H(i * 7.7 + 2), c = H(i * 1.9 + 3), side = i % 3; // 0: 左、1: 右、2: 下
      const period = (side === 2 ? 1500 : 3400) * (0.75 + 0.5 * b) / (0.7 + 0.5 * heat);
      const u = (t / period + c) % 1;
      const travel = side === 2 ? cs * (1 + a) : W * (0.55 + 0.45 * a);
      const x0 = side === 0 ? pad + a * cs * 0.6 : side === 1 ? pad + W - a * cs * 0.6 : pad + a * W;
      const x = x0 + Math.sin(t / 380 + i * 2.3) * cs * 0.12 * u, y = bottom - u * travel;
      ctx.globalAlpha = Math.sin(u * Math.PI) * (0.55 + 0.45 * f);
      ctx.fillStyle = u < 0.3 ? '#fff3c4' : u < 0.65 ? '#feca57' : '#ff6b35';
      ctx.beginPath(); ctx.arc(x, y, r0 * (1.2 - 0.6 * u) * (0.7 + 0.6 * b), 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  // ラストスパートの炎。下のふちに炎の舌がならび、左右の角の炎は高く、左右のすきまには下から熱がのぼる。
  // 外の赤い炎と内の黄色い炎の2枚。さいごのターンがいちばん高い（t が同じなら同じ形）
  drawFlames(ctx, t, heat, g) {
    const cs = this.cellSize, pad = this.padding, W = this.game.mapSize * cs, H = GameRenderer.hash;
    const k = Math.min(1, Math.max(0, (heat - GameRenderer.HEAT_SPURT) / (1 - GameRenderer.HEAT_SPURT)));
    const base = pad + W + pad + 12; // ゆれても下のはしにすきまが出ないよう、少し下から
    const reach = GameRenderer.flameReach(cs, pad, k) + 12, corner = reach * (1.8 + 0.8 * k);
    const n = Math.max(6, Math.round(W / Math.max(18, cs * 0.5))), w = W / n;
    const wave = (seed, ms) => { const ph = H(seed); return 0.5 + 0.5 * Math.sin(t / (ms * (0.7 + 0.6 * ph)) + ph * 6.283); };
    // 左右のすきま: 下から のぼる熱
    const sideH = W * (0.25 + 0.3 * k) * (0.88 + 0.12 * wave(91, 170));
    ctx.beginPath(); ctx.rect(0, base - sideH, pad, sideH); ctx.rect(pad + W, base - sideH, pad + 4, sideH);
    this.fillRising(ctx, g.side, base, sideH);
    for (const [layer, grad, size] of [[0, g.flameOuter, 1], [1, g.flameInner, 0.6]]) {
      // 下のふち
      const row = [];
      for (let i = 0; i < n; i++) {
        const h = reach * size * (0.5 + 0.5 * wave(i * 5.3 + layer * 11, 110)) * (0.55 + 0.75 * H(i * 2.1 + layer * 5 + 4));
        row.push({ x: pad + (i + 0.5) * w, h, hw: w * 0.62 * (layer ? 0.6 : 1), sway: (wave(i * 3.7 + layer, 190) - 0.5) * w * 0.5 });
      }
      GameRenderer.tonguePath(ctx, base, row);
      ctx.rect(pad - w, base - 12 - pad * 0.4, W + w * 2, 12 + pad * 0.4);
      this.fillRising(ctx, grad, base, reach * size);
      // 左右の角
      const tall = [];
      for (const side of [0, 1]) {
        for (let j = 0; j < 3; j++) {
          const x = side ? pad + W - j * w * 0.6 : pad + j * w * 0.6;
          const h = corner * size * (1 - 0.22 * j) * (0.8 + 0.2 * wave(side * 17 + j * 4.1 + layer * 7, 130));
          tall.push({ x, h, hw: w * 0.8 * (layer ? 0.6 : 1), sway: (wave(side * 9 + j + layer * 3, 230) - 0.5) * w * 0.6 });
        }
      }
      GameRenderer.tonguePath(ctx, base, tall);
      this.fillRising(ctx, grad, base, corner * size);
    }
  }

  // 出てくるときの大きさ（t: 0→1。少し行き過ぎて戻る）
  static popIn(t) { return Math.max(0.01, GameRenderer.easeOutBack(Math.min(1, Math.max(0, t)))); }

  // 0→1 を ゆっくり出て ゆっくり止まる動きに
  static easeInOut(t) {
    const u = Math.min(1, Math.max(0, t));
    return u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
  }

  // ---------- でか⭐（ギミック。もっている人の 駒の右下） ----------
  // いま でか⭐ を 駒に出す人の id（だれも もっていない・とんでいる途中・ギミックが オフなら null）。
  // 公開と解決の演出中は、きめての 弾が 当たって とびたつまで 前の人のまま（エンジンは もう うつしている）
  bigStarHeldBy(now) {
    const g = this.game;
    if (!g || !g.gimmicks || !g.gimmicks.bigStar) return null;
    const s = this.resolution || this.reveal, mv = s && s.bigStar;
    if (mv && now < mv.end) return now < mv.start ? mv.from : null;
    return g.players.has(g.bigStarHolder) ? g.bigStarHolder : null;
  }

  // 駒（中心 cx, cy、マス cs）が もつ でか⭐ の 中心と 半径。顔（目は 中心から 0.69R まで）の右、
  // たまと盾のしるしの列より下、名前より上。順位のしるしは 左上なので 重ならない
  static heldStarAt(cx, cy, cs) {
    const R = cs * 0.3, outer = Math.max(4.5, cs * GameRenderer.BIG_STAR_HELD);
    return { x: cx + Math.max(cs * 0.38, R * 0.7 + outer), y: cy + cs * 0.05, outer };
  }

  // その駒の いまの でか⭐ の場所（跳ねていれば いっしょに上がる。キャンバスの右はしからは 出さない）
  heldStarOf(player, now) {
    const pp = this.piecePos(player, now), c = this.toCenter(pp);
    return this.heldSpot(c.x, c.y - (pp.lift || 0) * this.cellSize);
  }

  heldSpot(cx, cy) {
    const s = GameRenderer.heldStarAt(cx, cy, this.cellSize);
    if (this.viewSize > 0) s.x = Math.min(s.x, this.viewSize - s.outer - 1);
    return s;
  }

  // でか⭐ が とぶ（from の駒から to の駒へ、山なりに くるっと回って 大きくなりながら。うしろに きらきら）。
  // だれも もっていなかったときは to の駒に ぽんと出る。動きを減らす設定なら まっすぐ、回らず、ふわっと出る
  drawBigStarFlight(ctx, now) {
    const s = this.resolution, mv = s && s.bigStar;
    if (!mv || now < mv.start || now >= mv.end) return;
    const to = this.game.players.get(mv.to);
    if (!to) return;
    const u = (now - mv.start) / (mv.end - mv.start), b = this.heldStarOf(to, now);
    const from = mv.from ? this.game.players.get(mv.from) : null;
    if (!from) {
      ctx.save();
      if (this.reduced) ctx.globalAlpha = Math.min(1, u * 2);
      this.drawBigStar(ctx, b.x, b.y, b.outer * (this.reduced ? 1 : GameRenderer.popIn(u)));
      ctx.restore();
      return;
    }
    const a = this.heldStarOf(from, now), cs = this.cellSize, E = GameRenderer.easeInOut, L = GameRenderer.hopLift;
    const arc = this.reduced ? 0 : Math.min(cs * 0.9, cs * 0.4 + Math.hypot(b.x - a.x, b.y - a.y) * 0.15);
    if (!this.reduced) {
      ctx.save();
      ctx.fillStyle = '#fff3c4';
      for (let k = 1; k <= 4; k++) {
        const v = u - k * 0.07;
        if (v <= 0) break;
        const e = E(v), sz = b.outer * (1 - k / 6);
        ctx.globalAlpha = 0.75 * (1 - k / 5);
        GameRenderer.starPath(ctx, a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e - arc * L(v), sz * 0.6, sz * 0.2, 4, now / 120 + k);
        ctx.fill();
      }
      ctx.restore();
    }
    const e = E(u);
    const grow = this.reduced ? 1 : 1 + 0.7 * Math.sin(u * Math.PI);
    this.drawBigStar(ctx, a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e - arc * L(u), b.outer * grow, this.reduced ? 0 : u * Math.PI * 2);
  }

  // でか⭐（中心 x, y、とがりまでの半径 outer、回転 rot）: うしろの光、金のグラデーション、虹色のふち、まんなかに「3」、右上に きらっ。
  // 形は いまのマスの大きさの でか⭐（BIG_STAR_HELD）で作って のばす（グラデーションは マスの大きさが かわったときだけ作る）。
  // 小さくて「3」が読めないときは 数字を書かない
  drawBigStar(ctx, x, y, outer, rot = 0) {
    if (!(outer > 0.5)) return;
    const base = Math.max(4.5, this.cellSize * GameRenderer.BIG_STAR_HELD), look = this.bigStarLook(ctx, base), k = outer / base;
    ctx.save();
    ctx.translate(x, y);
    if (rot) ctx.rotate(rot);
    ctx.scale(k, k);
    ctx.fillStyle = look.halo; ctx.beginPath(); ctx.arc(0, 0, base * 1.35, 0, Math.PI * 2); ctx.fill();
    GameRenderer.starPath(ctx, 0, 0, base, base * 0.55, 5);
    ctx.shadowColor = 'rgba(254,202,87,0.95)'; ctx.shadowBlur = outer * 0.6;
    ctx.fillStyle = look.body; ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(1.5, base * 0.13); ctx.strokeStyle = look.rim; ctx.stroke();
    const fs = Math.max(1, Math.round(base * 0.78));
    if (fs * k >= GameRenderer.BIG_STAR_MIN_FONT) {
      const ty = base * 0.1;
      ctx.font = `900 ${fs}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = Math.max(1.5, fs * 0.22); ctx.strokeStyle = '#8a4b00'; ctx.strokeText(look.text, 0, ty);
      ctx.fillStyle = '#fff'; ctx.fillText(look.text, 0, ty);
    }
    ctx.fillStyle = '#fff';
    GameRenderer.starPath(ctx, base * 0.8, -base * 0.72, base * 0.24, base * 0.07, 4, 0);
    ctx.fill();
    ctx.restore();
  }

  // でか⭐ の グラデーション（原点が 中心、半径 base）。ctx と base が同じなら 作りなおさない
  bigStarLook(ctx, base) {
    const c = this.bigStarCache;
    if (c && c.ctx === ctx && c.base === base) return c;
    const halo = ctx.createRadialGradient(0, 0, base * 0.3, 0, 0, base * 1.35);
    halo.addColorStop(0, 'rgba(255,243,196,0.6)'); halo.addColorStop(1, 'rgba(254,202,87,0)');
    const body = ctx.createRadialGradient(-base * 0.2, -base * 0.3, base * 0.05, 0, 0, base);
    body.addColorStop(0, '#fffbe0'); body.addColorStop(0.45, '#feca57'); body.addColorStop(1, '#ff9f1a');
    const rim = ctx.createLinearGradient(-base, -base, base, base);
    GameRenderer.RAINBOW.forEach((col, i, a) => rim.addColorStop(i / (a.length - 1), col));
    const text = String(typeof BIG_STAR_POINTS !== 'undefined' ? BIG_STAR_POINTS : 3);
    this.bigStarCache = { ctx, base, halo, body, rim, text };
    return this.bigStarCache;
  }

  // 行動を決めた CPU の駒の上に、ふせたカード（うらに「？」）。ぽんと出たあとは止まったまま
  drawCpuCards(ctx, now) {
    if (!this.cpuReady) return;
    for (const id of this.cpuReady) {
      const player = this.game.players.get(id);
      if (!player) continue;
      const t0 = this.cardSeen && this.cardSeen.has(id) ? this.cardSeen.get(id) : -Infinity;
      const u = (now - t0) / GameRenderer.CARD_POP_MS;
      if (u < 0) continue;
      const pop = u < 1 ? Math.max(0.01, GameRenderer.easeOutBack(u)) : 1;
      this.drawCard(ctx, this.cardRect(player, now), pop, this.colorOf(id), this.seatOf(id) % 2 ? 0.08 : -0.08);
    }
  }

  // カードの場所と大きさ（{ x, y, w, h }）。ふつうは たまと盾のしるしの すぐ上（吹き出しが出るところ）。
  // 上のはしの行で上に入らないときは、少し小さくして入れる。それでも入らなければ（大きいマス）、
  // しるしを隠さないよう 駒が手に持っているように 体の右はし（キャンバスの右はしなら左はし）に重ねる
  cardRect(player, now) {
    const cs = this.cellSize, size = this.viewSize, pp = this.piecePos(player, now);
    const c = this.toCenter(pp), cy = c.y - (pp.lift || 0) * cs, R = cs * 0.3;
    const L = this.guardLayout();
    const marksTop = cy - R - L.lift - L.r - Math.max(L.r, L.h / 2);
    const full = Math.max(15, cs * 0.32), bottom = marksTop - Math.max(1.5, cs * 0.02);
    const h = Math.min(full, bottom - 1);
    if (h >= full * 0.75) {
      const w = h * 0.74;
      return { x: Math.min(Math.max(c.x - w / 2, 1), size - w - 1), y: bottom - h, w, h };
    }
    const w = full * 0.74;
    let x = c.x + R * 0.7;
    if (x + w > size - 1) x = c.x - R * 0.7 - w;
    return { x, y: Math.max(1, cy - R * 0.15 - full / 2), w, h: full };
  }

  // ふせたカード（紫のうら、ふちは その人の色、まんなかに「？」）。pop で大きさ、tilt で少しかたむける
  drawCard(ctx, rc, pop, color, tilt) {
    const { x, y, w, h } = rc, mx = x + w / 2, my = y + h / 2, r = Math.max(2, w * 0.16);
    ctx.save();
    ctx.translate(mx, my); ctx.rotate(tilt); ctx.scale(pop, pop); ctx.translate(-mx, -my);
    GameRenderer.roundRectPath(ctx, x, y, w, h, r);
    ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 2;
    const back = ctx.createLinearGradient(x, y, x + w, y + h);
    back.addColorStop(0, '#7d5fff'); back.addColorStop(1, '#3c2a9e');
    ctx.fillStyle = back; ctx.fill();
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    ctx.lineWidth = Math.max(1.5, w * 0.08); ctx.strokeStyle = color; ctx.stroke();
    const ins = Math.max(2, w * 0.15);
    GameRenderer.roundRectPath(ctx, x + ins, y + ins, w - ins * 2, h - ins * 2, Math.max(1, r * 0.6));
    ctx.lineWidth = Math.max(1, w * 0.04); ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.stroke();
    const fs = Math.max(8, Math.round(h * 0.52));
    ctx.font = `900 ${fs}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff'; ctx.fillText('？', mx, my + fs * 0.04);
    ctx.restore();
  }

  // 角の丸い長方形
  static roundRectPath(ctx, x, y, w, h, r) {
    const q = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + q, y);
    ctx.arcTo(x + w, y, x + w, y + h, q); ctx.arcTo(x + w, y + h, x, y + h, q);
    ctx.arcTo(x, y + h, x, y, q); ctx.arcTo(x, y, x + w, y, q);
    ctx.closePath();
  }

  // 盾のしるし（中心 x, y、はば w、高さ h）: 上は少しふくらみ、下は とがる
  static shieldPath(ctx, x, y, w, h) {
    const L = x - w / 2, R = x + w / 2, T = y - h / 2, B = y + h / 2;
    ctx.beginPath();
    ctx.moveTo(L, T + h * 0.12);
    ctx.quadraticCurveTo(x, T - h * 0.08, R, T + h * 0.12);
    ctx.lineTo(R, T + h * 0.48);
    ctx.quadraticCurveTo(R, T + h * 0.86, x, B);
    ctx.quadraticCurveTo(L, T + h * 0.86, L, T + h * 0.48);
    ctx.closePath();
  }

  // '#rrggbb' → [r, g, b]
  static hexRgb(hex) {
    const n = parseInt(String(hex).slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  // 「+N⭐」が上に浮かんで消える。big（ラストスパートの命中）は大きく炎の色の光、ammo（ためる・ふせいだ たまの「+N」）は
  // たまの水色で小さく ● つき、side（ふせいだ人の「+1」）は「ガード！」と重ならないよう駒の横で少しだけ浮かぶ。
  // sub（1いに 当てた ボーナス）は 下の行に 小さく 王冠つきで
  drawPointEffects(ctx, now) {
    const cs = this.cellSize, size = this.viewSize;
    for (const e of this.effects) {
      if (e.type !== 'points' || now < e.t0) continue;
      const t = this.prog(e, now);
      const c = this.toCenter(e.pos);
      const alpha = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
      const pop = t < 0.15 ? Math.max(0.01, GameRenderer.easeOutBack(t / 0.15)) : 1;
      const fs = Math.round(Math.max(16, cs * 0.5) * (e.big ? 1.3 : e.ammo ? 0.85 : 1));
      ctx.save();
      const sf = e.sub ? Math.max(10, Math.round(fs * 0.46)) : 0;
      let sw = 0;
      if (e.sub) { ctx.font = `900 ${sf}px sans-serif`; sw = ctx.measureText(e.sub).width + sf * 1.55; } // 王冠と すきま
      ctx.font = `900 ${fs}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const dot = e.ammo ? fs * 0.22 : 0;
      const mw = ctx.measureText(e.text).width + (dot ? dot * 2.6 : 0), tw = Math.max(mw, sw);
      let x, y;
      if (e.side) {
        x = c.x + cs * 0.5 + tw / 2 + 2;
        if (x + tw / 2 > size - 2) x = c.x - cs * 0.5 - tw / 2 - 2;
        x = Math.min(Math.max(x, tw / 2 + 2), size - tw / 2 - 2);
        y = c.y - t * cs * 0.2;
      } else {
        const m = e.sub ? 6 : 2; // 下の行の 王冠の ふちが はみ出さないように
        x = Math.min(Math.max(c.x, tw / 2 + m), size - tw / 2 - m);
        // 下の行があるときは そのぶん上から（下の行が 駒の顔に かからないように）
        y = Math.max(c.y - cs * 0.5 - sf * 0.9 - t * cs * 0.7, fs * 0.6);
      }
      ctx.globalAlpha = alpha;
      ctx.translate(x, y); ctx.scale(pop, pop);
      const tx = dot ? -dot * 1.3 : 0;
      ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(4, fs * 0.2); ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.strokeText(e.text, tx, 0);
      ctx.shadowColor = e.ammo ? 'rgba(72,219,251,0.9)' : e.big ? 'rgba(255,107,53,0.95)' : 'rgba(254,202,87,0.9)';
      ctx.shadowBlur = e.big ? 22 : 14;
      ctx.fillStyle = e.ammo ? '#48dbfb' : '#feca57'; ctx.fillText(e.text, tx, 0);
      if (dot) {
        // たまの ● （駒の上のたまと同じ色）
        ctx.shadowBlur = 0;
        const dx = tx + (mw - dot * 2.6) / 2 + dot * 1.5;
        ctx.beginPath(); ctx.arc(dx, 0, dot, 0, Math.PI * 2);
        ctx.fillStyle = '#48dbfb'; ctx.fill();
        ctx.lineWidth = Math.max(1.5, dot * 0.35); ctx.stroke();
      }
      if (e.sub) {
        // 下の行: 王冠と「1いボーナス +1」（王冠は 盤の 1いの しるしと同じ）
        ctx.shadowBlur = 0;
        const sy = fs * 0.8, left = -sw / 2, crownW = sf * 1.2;
        ctx.save();
        this.drawCrown(ctx, left + crownW, sy + sf * 0.45, sf * 0.8, 1, 1, false);
        ctx.restore();
        ctx.font = `900 ${sf}px sans-serif`; ctx.textAlign = 'left';
        ctx.lineWidth = Math.max(3, sf * 0.3); ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.strokeText(e.sub, left + sf * 1.55, sy);
        ctx.fillStyle = '#fff3c4'; ctx.fillText(e.sub, left + sf * 1.55, sy);
      }
      ctx.restore();
    }
  }

  drawPlayer(ctx, player, now) {
    const pp = this.piecePos(player, now), cs = this.cellSize;
    const ground = this.toCenter(pp), lift = (pp.lift || 0) * cs;
    const cx = ground.x, cy = ground.y - lift;
    const radius = cs * 0.3, color = this.colorOf(player.id);
    const isFocus = this.focusId !== null && player.id === this.focusId;
    // 影は地面に残し、跳ねている間は小さく薄くする（せきがえで高く飛んでも 小さくなりすぎない）
    const shrink = Math.max(0.35, 1 - 0.35 * (lift / (cs * GameRenderer.HOP || 1)));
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
    this.drawRank(ctx, player, cx, cy, radius, now);
    // たま・盾のしるし・★ くるくる（drawMarks）と名前は、全員の駒と順位を描いたあとに描く
    // （となりの駒の順位のしるしや たま に隠れないように。小さいマスでは右どなりの順位のしるしが たまの上に来るため）
    return { label: this.labelFor(ctx, player.name), x: cx, y: cy + radius + 11, marks: { player, cx, cy, top, radius, detail } };
  }

  // 駒の上の たま と 盾のしるし、当てられた駒の ★ くるくる、でか⭐ を もっている駒（bigId）の 右下の でか⭐
  // （m: drawPlayer の返り値の marks）
  drawMarks(ctx, m, now, bigId) {
    if (!m) return;
    this.drawAmmo(ctx, m.player, m.cx, m.top, now);
    this.drawGuards(ctx, m.player, m.cx, m.top);
    if (m.detail) this.drawDizzyStars(ctx, m.player, m.cx, m.top, m.radius, m.detail, now);
    if (bigId && m.player.id === bigId) {
      const s = this.heldSpot(m.cx, m.cy);
      this.drawBigStar(ctx, s.x, s.y, s.outer);
    }
  }

  // 駒の下の名前。黒いふちどりで、炎や ⭐ の上でも読めるように
  drawName(ctx, n) {
    ctx.font = `bold ${n.label.size}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(2.5, n.label.size * 0.28); ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    ctx.strokeText(n.label.text, n.x, n.y);
    ctx.fillStyle = '#fff'; ctx.fillText(n.label.text, n.x, n.y);
  }

  // 順位のしるし（駒の左上）。1位は金の王冠、2位から下は「2い」のバッジ（2位 銀・3位 銅・ほかは黒）。
  // 顔（まゆより上）・たま（左はしの ● より左）・名前（下）にかからない場所に置く。順位が変わると ぽんと出る
  drawRank(ctx, player, cx, cy, R, now) {
    const seen = this.rankSeen && this.rankSeen.get(player.id);
    if (!seen || !seen.rank) return;
    const cs = this.cellSize, max = typeof MAX_AMMO !== 'undefined' ? MAX_AMMO : 3;
    const ar = Math.max(2.5, cs * 0.055), ammoHalf = (max - 1) / 2 * ar * 2.8 + ar;
    const right = cx - Math.max(ammoHalf + 1.5, R * 0.62), bottom = cy - R * 0.56;
    const fs = Math.max(9, Math.round(cs * 0.15)), bh = Math.round(fs * 1.3);
    const u = (now - seen.t0) / GameRenderer.RANK_POP_MS;
    const pop = u >= 0 && u < 1 ? Math.max(0.01, GameRenderer.easeOutBack(u)) : 1;
    ctx.save();
    if (seen.rank === 1) this.drawCrown(ctx, right, bottom, bh, pop, u);
    else this.drawRankBadge(ctx, seen.rank, right, bottom, fs, bh, pop);
    ctx.restore();
  }

  // 金の王冠（右下が right, bottom、高さの目安 h）。ぽんと出るときは白い輪がきらっと広がる。
  // clamp（ふつうは true）なら キャンバスの左はしから 出さない（ずらした座標で描くときは false）
  drawCrown(ctx, right, bottom, h, pop, u, clamp = true) {
    const ch = h * 1.12, cw = h * 1.5, ink = '#1d1d2b', lw = Math.max(1.2, h * 0.1);
    ctx.translate((clamp ? Math.max(right, cw + 2) : right) - cw / 2, bottom - ch / 2);
    if (u >= 0 && u < 1) {
      ctx.strokeStyle = `rgba(255,243,196,${1 - u})`; ctx.lineWidth = Math.max(1.5, h * 0.14);
      ctx.beginPath(); ctx.arc(0, 0, ch * (0.5 + 1.1 * u), 0, Math.PI * 2); ctx.stroke();
    }
    ctx.rotate(-0.12); ctx.scale(pop, pop);
    const L = -cw / 2, Rt = cw / 2, T = -ch / 2, B = ch / 2, band = ch * 0.3, side = T + ch * 0.2;
    ctx.beginPath();
    ctx.moveTo(L, B); ctx.lineTo(L, side); ctx.lineTo(L + cw * 0.27, B - band - ch * 0.12);
    ctx.lineTo(0, T); ctx.lineTo(Rt - cw * 0.27, B - band - ch * 0.12); ctx.lineTo(Rt, side); ctx.lineTo(Rt, B);
    ctx.closePath();
    ctx.fillStyle = '#feca57'; ctx.fill();
    ctx.lineJoin = 'round'; ctx.lineWidth = lw; ctx.strokeStyle = ink; ctx.stroke();
    // 下の帯と、まんなかの赤い宝石
    ctx.fillStyle = '#f0a500';
    ctx.fillRect(L + lw / 2, B - band, cw - lw, band - lw / 2);
    ctx.beginPath(); ctx.moveTo(L, B - band); ctx.lineTo(Rt, B - band); ctx.stroke();
    ctx.fillStyle = '#ff4757';
    ctx.beginPath(); ctx.arc(0, B - band / 2, Math.max(1, band * 0.3), 0, Math.PI * 2); ctx.fill();
    // とがったところの玉
    const br = Math.max(1.3, ch * 0.1);
    ctx.fillStyle = '#fff3c4'; ctx.lineWidth = Math.max(1, lw * 0.8);
    for (const [x, y] of [[L, side], [0, T], [Rt, side]]) { ctx.beginPath(); ctx.arc(x, y, br, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
  }

  // 「2い」のバッジ（右下が right, bottom）
  drawRankBadge(ctx, rank, right, bottom, fs, bh, pop) {
    const look = GameRenderer.RANK_LOOK[rank] || GameRenderer.RANK_LOOK.other;
    const text = rank + 'い';
    ctx.font = `900 ${fs}px sans-serif`;
    const key = `${fs}|${text}`;
    if (!this.rankTextCache) this.rankTextCache = new Map();
    if (!this.rankTextCache.has(key)) this.rankTextCache.set(key, ctx.measureText(text).width);
    const bw = Math.max(bh, this.rankTextCache.get(key) + fs * 0.55), x = Math.max(right, bw + 1); // キャンバスの外に出さない
    ctx.translate(x - bw / 2, bottom - bh / 2); ctx.scale(pop, pop);
    GameRenderer.pillPath(ctx, -bw / 2, -bh / 2, bw, bh);
    ctx.fillStyle = look.fill; ctx.fill();
    ctx.lineWidth = Math.max(1.2, fs * 0.12); ctx.strokeStyle = look.edge; ctx.stroke();
    ctx.fillStyle = look.ink; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, 0, fs * 0.05);
  }

  // 両はしが丸い長方形
  static pillPath(ctx, x, y, w, h) {
    const r = Math.min(h, w) / 2;
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
    ctx.lineTo(x + r, y + h); ctx.arc(x + r, y + r, r, Math.PI / 2, Math.PI * 1.5);
    ctx.closePath();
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

  // 駒の上に たま（●＝ある、○＝ない）。now を渡すと、たま まんたん の「+N」が出るまでは前の数
  drawAmmo(ctx, player, cx, top, now) {
    const max = typeof MAX_AMMO !== 'undefined' ? MAX_AMMO : 3;
    const ammo = Math.max(0, Math.min(max, now === undefined ? (player.ammo || 0) : this.shownAmmo(player, now)));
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

  // たまの ● の右に、まもるの のこり（盾のしるし MAX_GUARD_STREAK こ。緑＝まだ使える、うすい わく＝もう使った）。
  // たまと同じ高さで、マスのはばに収まる大きさ（いちばん小さいマスだけ少しはみ出す。順位のしるしは左なので重ならない）
  drawGuards(ctx, player, cx, top) {
    const L = this.guardLayout();
    if (!(L.n > 0)) return;
    const left = Math.max(0, Math.min(L.n, this.guardsOf(player.id)));
    const y = top - L.r - L.lift;
    for (let i = 0; i < L.n; i++) {
      const x = cx + L.x0 + i * (L.w + L.gap);
      GameRenderer.shieldPath(ctx, x, y, L.w, L.h);
      if (i < left) {
        ctx.fillStyle = '#2ed573'; ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1; ctx.stroke();
        if (L.h >= 12) {
          // 大きいときは つやを入れる
          ctx.fillStyle = 'rgba(255,255,255,0.45)';
          ctx.beginPath(); ctx.ellipse(x - L.w * 0.18, y - L.h * 0.12, L.w * 0.12, L.h * 0.22, 0, 0, Math.PI * 2); ctx.fill();
        }
      } else {
        ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.lineWidth = 1; ctx.stroke();
      }
    }
  }

  // 盾のしるしの大きさと場所。r・lift は たまの ● の半径と、駒の上からの すきま（drawAmmo と同じ）。
  // x0 は駒の中心から 1つめの盾の中心まで、right は いちばん右のはしまで
  guardLayout() {
    const cs = this.cellSize, max = typeof MAX_AMMO !== 'undefined' ? MAX_AMMO : 3, n = GameRenderer.maxGuards();
    const r = Math.max(2.5, cs * 0.055), lift = Math.max(2, cs * 0.03);
    const h = Math.max(6.5, r * 2.4), w = h * 0.8, gap = Math.max(1.2, r * 0.45);
    const x0 = (max - 1) / 2 * r * 2.8 + r + Math.max(2, r * 0.9) + w / 2;
    return { n, r, lift, w, h, gap, x0, right: x0 + (n - 1) * (w + gap) + w / 2 };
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

  // 弾は うった人の色（はね返った後はオレンジ）。頭のうしろに尾を引く。
  // ラストスパートは炎のほうき星: 下に炎の帯、赤〜黄の長い尾、うしろに火の粉、頭のまわりに炎の光（まんなかは うった人の色のまま）。
  // つらぬく の弾（tr.pierce）は 丸い弾ではなく、進む向きに とがった 光の やりと、うしろに ばちばちの いなずま（drawLance）。
  // ふつうの弾と ぶつかった やりは、止めている間 ひびが入り、そのあとは 頭を 描かない（かけらは drawLanceBursts）。
  // やりを つきぬけた ふつうの弾は、しばらく 白く 光って うしろに 白い 線を ひく（drawBreakGlow）
  drawBullets(ctx, now) {
    const r = this.resolution;
    if (!r) return;
    const cs = this.cellSize, pad = this.padding, fire = !!r.spurt;
    // ヒットストップの間は弾も止まる（演出の時間で動かす）
    const elapsed = GameRenderer.stopTime(now - r.t0, r.freezes);
    if (elapsed < r.launch) { this.drawAim(ctx, r, elapsed / r.launch, now); return; }
    const s = (elapsed - r.launch) / r.step;
    const px = p => pad + p.x * cs + cs / 2, py = p => pad + p.y * cs + cs / 2;
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    // ひびの入った やりは、同じ ところに いる ふつうの弾より 上に 描く（くだける ところが 見えるように）
    const order = r.trails.map((_, i) => i);
    if (r.trails.some(tr => tr.burstAt !== undefined)) order.sort((a, b) => (GameRenderer.lanceState(r.trails[a], s) === 'crack') - (GameRenderer.lanceState(r.trails[b], s) === 'crack'));
    for (const ti of order) {
      const tr = r.trails[ti];
      if (tr.points.length < 2) continue;
      const fade = s <= tr.realEnd ? 1 : 1 - (s - tr.realEnd) * r.step / GameRenderer.BULLET_FADE_MS;
      if (fade <= 0) continue;
      const at = Math.min(s, tr.times[tr.times.length - 1]);
      const head = this.trailPoint(tr, at);
      const lance = tr.pierce ? GameRenderer.lanceState(tr, s) : 'fly';
      if (fire && lance !== 'gone') this.drawCometFire(ctx, tr, head, at, fade, ti, px, py);
      // 軌跡の線
      ctx.globalAlpha = fade * 0.5;
      ctx.lineWidth = Math.max(4, cs * 0.07);
      for (let i = 0; i <= head.seg; i++) {
        const a = tr.points[i], b = i === head.seg ? head : tr.points[i + 1];
        ctx.strokeStyle = i >= tr.reflectAt ? '#ffa657' : tr.color;
        ctx.beginPath(); ctx.moveTo(px(a), py(a)); ctx.lineTo(px(b), py(b)); ctx.stroke();
      }
      const color = s >= tr.reflectAt ? '#ffa657' : tr.color;
      if (tr.pierce) {
        if (lance !== 'gone') this.drawLance(ctx, tr, head, at, fade, color, ti, px, py, now, lance === 'crack');
        continue;
      }
      const glow = GameRenderer.breakGlow(tr, s);
      if (glow > 0) this.drawBreakGlow(ctx, tr, head, at, glow, px, py, false);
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
      ctx.shadowColor = fire ? '#ff4500' : color; ctx.shadowBlur = 24;
      ctx.beginPath(); ctx.arc(bx, by, cs * (fire ? 0.23 : 0.2), 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
      if (fire) { ctx.fillStyle = '#feca57'; ctx.beginPath(); ctx.arc(bx, by, cs * 0.13, 0, Math.PI * 2); ctx.fill(); }
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(bx, by, cs * (fire ? 0.08 : 0.1), 0, Math.PI * 2); ctx.fill();
      if (glow > 0) this.drawBreakGlow(ctx, tr, head, at, glow, px, py, true);
    }
    ctx.restore();
  }

  // つらぬく の やりの ようす（s: 演出の ステップ）。fly: とんでいる、crack: ふつうの弾と ぶつかって 止まっている間（ひび）、
  // gone: くだけたあと（頭は 描かない）。くだけない やり（と ふつうの弾）は いつも fly
  static lanceState(tr, s) {
    if (!tr || tr.burstAt === undefined || s < tr.burstAt - 1e-6) return 'fly';
    return s <= tr.burstAt + 1e-6 ? 'crack' : 'gone';
  }

  // やりを つきぬけた ふつうの弾の 光の強さ（1 → 0）。ぶつかった ステップ（tr.breaks）から BREAK_GLOW_STEPS の間
  static breakGlow(tr, s) {
    let k = 0;
    for (const b of (tr && tr.breaks) || []) {
      const u = (s - b) / GameRenderer.BREAK_GLOW_STEPS;
      if (u >= 0 && u < 1) k = Math.max(k, 1 - u);
    }
    return k;
  }

  // つきぬけた弾の 光: front でないときは 頭の うしろに 白い 線（3本。いきおいよく とびだした しるし）、
  // front のときは 頭の まわりに 白い 輪（だんだん 大きく うすく）
  drawBreakGlow(ctx, tr, head, at, glow, px, py, front) {
    const cs = this.cellSize, d = this.headDir(tr, head.seg), nx = -d.y, ny = d.x, hx = px(head), hy = py(head);
    ctx.save();
    ctx.strokeStyle = '#ffffff'; ctx.shadowColor = '#ffffff'; ctx.shadowBlur = 12;
    if (front) {
      ctx.globalAlpha = glow;
      ctx.lineWidth = Math.max(2, cs * 0.06 * glow + 1);
      ctx.beginPath(); ctx.arc(hx, hy, cs * (0.27 + 0.15 * (1 - glow)), 0, Math.PI * 2); ctx.stroke();
    } else {
      ctx.globalAlpha = 0.85 * glow;
      ctx.lineWidth = Math.max(1.5, cs * 0.035);
      for (const o of [-0.13, 0, 0.13]) {
        const len = cs * (o ? 0.55 : 0.8) * (0.5 + 0.5 * glow), x0 = hx - d.x * cs * 0.22 + nx * o * cs, y0 = hy - d.y * cs * 0.22 + ny * o * cs;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 - d.x * len, y0 - d.y * len); ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 弾が s ステップ目の線分（seg）で進んでいる向き（{ x, y } は -1, 0, 1）。止まった線分なら その前の線分を見る
  headDir(tr, seg) {
    const P = tr.points;
    for (let i = Math.min(seg, P.length - 2); i >= 0; i--) {
      const dx = Math.sign(P[i + 1].x - P[i].x), dy = Math.sign(P[i + 1].y - P[i].y);
      if (dx || dy) return { x: dx, y: dy };
    }
    return { x: 1, y: 0 };
  }

  // つらぬく の弾: うしろに 黄色と白の ぎざぎざの いなずま（1.4マスぶん。45ms ごとに形が かわる。さいごのターンは スローに あわせて ゆっくり。
  // 動きを減らす設定なら かわらない）、頭は 進む向きに とがった ひし形の やり（lanceHead）。小さいスマホの盤でも 丸い弾と見分けられる。
  // cracked: ふつうの弾と ぶつかって ひびが 入っている
  drawLance(ctx, tr, head, at, fade, color, seed, px, py, now, cracked = false) {
    const cs = this.cellSize, H = GameRenderer.hash, P = GameRenderer.PIERCE;
    const d = this.headDir(tr, head.seg), nx = -d.y, ny = d.x;
    const slow = (this.resolution && this.resolution.slow) || 1;
    const back = Math.max(0, at - 1.4), n = 8, bucket = this.reduced ? 0 : Math.floor(now / (45 * slow));
    for (let layer = 0; layer < 2; layer++) {
      ctx.globalAlpha = fade * (layer ? 1 : 0.45);
      ctx.strokeStyle = layer ? P.bolt : P.glow;
      ctx.lineWidth = layer ? Math.max(1.5, cs * 0.035) : Math.max(4, cs * 0.11);
      ctx.beginPath();
      for (let i = 0; i <= n; i++) {
        const p = this.trailPoint(tr, back + (at - back) * i / n);
        const o = i === 0 || i === n ? 0 : (H(seed * 31 + i * 7.3 + bucket * 3.1) - 0.5) * cs * 0.24 * (0.4 + 0.6 * i / n);
        if (i === 0) ctx.moveTo(px(p) + nx * o, py(p) + ny * o); else ctx.lineTo(px(p) + nx * o, py(p) + ny * o);
      }
      ctx.stroke();
    }
    ctx.save();
    ctx.globalAlpha = fade;
    ctx.translate(px(head), py(head)); ctx.rotate(Math.atan2(d.y, d.x));
    this.lanceHead(ctx, color, cracked);
    ctx.restore();
  }

  // やりの 頭（原点が 中心、+x の向きに とがる）: 白く光る ひし形、ふちは うった人の色。
  // cracked なら まんなかの 線の かわりに 黒と白の ひび（ぎざぎざ）
  lanceHead(ctx, color, cracked) {
    const cs = this.cellSize, P = GameRenderer.PIERCE, L = cs * 0.34, W = cs * 0.13;
    ctx.beginPath();
    ctx.moveTo(L * 1.15, 0); ctx.lineTo(0, -W); ctx.lineTo(-L * 0.55, -W * 0.45); ctx.lineTo(-L * 0.9, 0);
    ctx.lineTo(-L * 0.55, W * 0.45); ctx.lineTo(0, W); ctx.closePath();
    ctx.shadowColor = P.glow; ctx.shadowBlur = 20;
    ctx.fillStyle = P.core; ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineJoin = 'miter'; ctx.lineWidth = Math.max(1.5, cs * 0.035); ctx.strokeStyle = color; ctx.stroke();
    ctx.beginPath();
    if (!cracked) {
      ctx.moveTo(-L * 0.5, 0); ctx.lineTo(L * 0.8, 0);
      ctx.lineWidth = Math.max(1, cs * 0.025); ctx.stroke();
      return;
    }
    // ひび: さきから うしろへ ぎざぎざに 1本、とちゅうから 2本 わかれる
    ctx.moveTo(L * 1.05, 0); ctx.lineTo(L * 0.55, -W * 0.5); ctx.lineTo(L * 0.2, W * 0.35); ctx.lineTo(-L * 0.25, -W * 0.3); ctx.lineTo(-L * 0.75, W * 0.12);
    ctx.moveTo(L * 0.2, W * 0.35); ctx.lineTo(L * 0.05, W * 0.95);
    ctx.moveTo(-L * 0.25, -W * 0.3); ctx.lineTo(-L * 0.3, -W * 0.85);
    ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(1.5, cs * 0.035); ctx.strokeStyle = '#1d1d2b'; ctx.stroke();
    ctx.lineWidth = Math.max(0.8, cs * 0.012); ctx.strokeStyle = '#ffffff'; ctx.stroke();
  }

  // くだけた やり（lanceburst）: やりの かけら（細い 三角）が 来た向きの うしろと よこへ 回りながら とびちり、
  // まわりに 黄色い いなずまが ばちっと はしる（はじめの 4割）。fly でない（動きを減らす設定）なら、
  // ひびの入った やりが その場で うすれて消える
  drawLanceBursts(ctx, now) {
    const cs = this.cellSize, P = GameRenderer.PIERCE;
    for (const e of this.effects) {
      if (e.type !== 'lanceburst' || now < e.t0) continue;
      const v = this.prog(e, now), c = this.toCenter(e.pos), ang = Math.atan2(e.dir.y, e.dir.x);
      ctx.save();
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      if (!e.fly) {
        ctx.globalAlpha = 1 - v;
        ctx.translate(c.x, c.y); ctx.rotate(ang);
        this.lanceHead(ctx, e.color, true);
        ctx.restore();
        continue;
      }
      const out = 1 - (1 - v) * (1 - v);
      if (v < 0.4) {
        const a = 1 - v / 0.4;
        for (const b of e.bolts) {
          const to = { x: c.x + Math.cos(b.a) * cs * b.len * (0.6 + 0.6 * out), y: c.y + Math.sin(b.a) * cs * b.len * (0.6 + 0.6 * out) };
          for (const [w, col, al] of [[Math.max(3, cs * 0.07), P.glow, 0.5], [Math.max(1.2, cs * 0.025), P.bolt, 1]]) {
            ctx.globalAlpha = a * al; ctx.strokeStyle = col; ctx.lineWidth = w;
            this.boltPath(ctx, c, to, 4, cs * 0.07, b.seed);
            ctx.stroke();
          }
        }
      }
      ctx.globalAlpha = Math.max(0, 1 - v);
      ctx.fillStyle = P.core; ctx.strokeStyle = e.color; ctx.lineWidth = Math.max(1, cs * 0.02);
      ctx.shadowColor = P.glow; ctx.shadowBlur = 8;
      for (const sh of e.shards) {
        const a = ang + sh.a, d = cs * (0.12 + sh.v * out), len = cs * sh.len, w = cs * sh.w;
        ctx.save();
        ctx.translate(c.x + Math.cos(a) * d, c.y + Math.sin(a) * d + cs * sh.drop * v * v);
        ctx.rotate(ang + sh.r0 + sh.spin * v);
        ctx.beginPath(); ctx.moveTo(len, 0); ctx.lineTo(-len * 0.6, -w); ctx.lineTo(-len * 0.35, w); ctx.closePath();
        ctx.fill(); ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    }
  }

  // ラストスパートの弾の炎（うった人の色の弾の下に描く）: 炎の帯、赤→オレンジ→黄の太い尾、うしろの火の粉、頭のまわりの光
  drawCometFire(ctx, tr, head, at, fade, seed, px, py) {
    const cs = this.cellSize, H = GameRenderer.hash;
    ctx.globalAlpha = fade * 0.3; ctx.strokeStyle = '#ff6b35'; ctx.lineWidth = Math.max(7, cs * 0.17);
    ctx.beginPath(); ctx.moveTo(px(tr.points[0]), py(tr.points[0]));
    for (let i = 1; i <= head.seg; i++) ctx.lineTo(px(tr.points[i]), py(tr.points[i]));
    ctx.lineTo(px(head), py(head)); ctx.stroke();
    const N = 11;
    for (let k = N; k >= 1; k--) {
      const back = at - k * 0.075;
      if (back < 0) continue;
      const p = this.trailPoint(tr, back);
      ctx.globalAlpha = fade * (1 - k / (N + 1)) * 0.75;
      ctx.fillStyle = k > 7 ? '#ff4500' : k > 3 ? '#ff8c1a' : '#feca57';
      ctx.beginPath(); ctx.arc(px(p), py(p), cs * 0.27 * (1 - k / (N + 3)), 0, Math.PI * 2); ctx.fill();
    }
    // 火の粉（進む向きの横に散り、少し上へ）
    const a = tr.points[head.seg], b = tr.points[Math.min(head.seg + 1, tr.points.length - 1)];
    const nx = -Math.sign(b.y - a.y), ny = Math.sign(b.x - a.x);
    for (let j = 0; j < 8; j++) {
      const back = at - 0.12 - j * 0.1;
      if (back < 0) continue;
      const p = this.trailPoint(tr, back), off = (H(j * 7.1 + seed * 3.3) - 0.5) * cs * 0.5 * (0.4 + j / 8);
      ctx.globalAlpha = fade * (1 - j / 9);
      ctx.fillStyle = j % 2 ? '#feca57' : '#ff6b35';
      ctx.beginPath(); ctx.arc(px(p) + nx * off, py(p) + ny * off - j * cs * 0.025, Math.max(1.2, cs * 0.035), 0, Math.PI * 2); ctx.fill();
    }
    // 頭のまわりの炎の光
    ctx.globalAlpha = fade * 0.5; ctx.fillStyle = '#ff6b35';
    ctx.beginPath(); ctx.arc(px(head), py(head), cs * 0.34, 0, Math.PI * 2); ctx.fill();
  }

  // 弾が出る前: うつ人のまわりに光がたまり、ねらう方向に点線の矢印がのびる（e: 0→1）。
  // さいごのターンは 光の ちらつきと 点線の 流れも スローに あわせて ゆっくり
  drawAim(ctx, r, e, now) {
    const cs = this.cellSize, slow = r.slow || 1;
    for (const sh of r.shooters) {
      const player = this.game.players.get(sh.id);
      if (!player) continue;
      const c = this.toCenter(this.piecePos(player, now));
      const pulse = 0.6 + 0.4 * Math.sin(now / (45 * slow));
      ctx.save();
      ctx.globalAlpha = Math.min(1, e * 1.5) * pulse;
      ctx.strokeStyle = sh.color; ctx.fillStyle = sh.color;
      ctx.shadowColor = sh.color; ctx.shadowBlur = 18;
      ctx.lineWidth = Math.max(2, cs * 0.05);
      ctx.beginPath(); ctx.arc(c.x, c.y, cs * (0.52 - 0.14 * e), 0, Math.PI * 2); ctx.stroke();
      if (r.spurt) {
        // ラストスパートは外にもう1つ、炎の色の輪
        ctx.strokeStyle = '#ff6b35'; ctx.shadowColor = '#ff4500';
        ctx.beginPath(); ctx.arc(c.x, c.y, cs * (0.64 - 0.16 * e), 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = sh.color; ctx.shadowColor = sh.color;
      }
      if (sh.pierce) {
        // つらぬく は 内側に 黄色い いなずまの輪。ねらいの点線と矢じりも いなずまの色
        ctx.strokeStyle = GameRenderer.PIERCE.glow; ctx.fillStyle = GameRenderer.PIERCE.glow; ctx.shadowColor = GameRenderer.PIERCE.glow;
        ctx.beginPath(); ctx.arc(c.x, c.y, cs * (0.4 - 0.1 * e), 0, Math.PI * 2); ctx.stroke();
      }
      const len = cs * (0.45 + 0.6 * e);
      const x0 = c.x + sh.dir.x * cs * 0.35, y0 = c.y + sh.dir.y * cs * 0.35;
      const x1 = c.x + sh.dir.x * len, y1 = c.y + sh.dir.y * len;
      ctx.setLineDash([cs * 0.08, cs * 0.06]); ctx.lineDashOffset = -now / (20 * slow);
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
      const rad = cs * (0.14 + 0.3 * t) * (e.fire ? 1.35 : 1);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = '#fff'; ctx.shadowColor = e.fire ? '#ff4500' : e.pierce ? GameRenderer.PIERCE.glow : e.color; ctx.shadowBlur = 26;
      ctx.beginPath(); ctx.arc(x, y, rad * (1 - t * 0.5), 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = e.color; ctx.lineWidth = Math.max(2, cs * 0.07 * a);
      ctx.beginPath(); ctx.arc(x, y, rad * 1.6, 0, Math.PI * 2); ctx.stroke();
      if (e.fire) { ctx.strokeStyle = '#ff6b35'; ctx.beginPath(); ctx.arc(x, y, rad * 2.1, 0, Math.PI * 2); ctx.stroke(); }
      if (e.pierce) { ctx.strokeStyle = GameRenderer.PIERCE.glow; ctx.beginPath(); ctx.arc(x, y, rad * 1.15, 0, Math.PI * 2); ctx.stroke(); }
      ctx.restore();
    }
  }

  // 広がる輪（ring）と、ドカン！の火の玉（boom）、でか⭐ や ぎゃくてん の 金の星の輪（starring）
  drawRings(ctx, now) {
    const cs = this.cellSize;
    for (const e of this.effects) {
      if ((e.type !== 'ring' && e.type !== 'boom' && e.type !== 'starring') || now < e.t0) continue;
      const t = this.prog(e, now), c = this.toCenter(e.pos);
      if (e.type === 'starring') {
        const rad = cs * (0.35 + 0.95 * (1 - Math.pow(1 - t, 3)));
        ctx.save();
        ctx.globalAlpha = 1 - t;
        GameRenderer.starPath(ctx, c.x, c.y, rad, rad * 0.55, 5, -Math.PI / 2 + t * 0.8);
        ctx.lineJoin = 'round'; ctx.strokeStyle = '#feca57'; ctx.lineWidth = Math.max(2, cs * 0.09 * (1 - t)); ctx.stroke();
        ctx.restore();
      } else if (e.type === 'ring') {
        // size（ないときは 1）で 広がる大きさを変える
        const [r, g, b] = e.rgb, ease = 1 - Math.pow(1 - t, 3), k = e.size || 1;
        ctx.strokeStyle = `rgba(${r},${g},${b},${(1 - t) * 0.9})`;
        ctx.lineWidth = Math.max(1, cs * 0.12 * (1 - t));
        ctx.beginPath(); ctx.arc(c.x, c.y, cs * (0.25 + 1.1 * ease * k), 0, Math.PI * 2); ctx.stroke();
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

  // 六角形（とがりが上。中心 x, y、半径 r、rot だけ回す）
  static hexPath(ctx, x, y, r, rot = 0) {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI * 2 / 6) * i - Math.PI / 2 + rot;
      if (i === 0) ctx.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r); else ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
    ctx.closePath();
  }

  // 解決中、その人の まもるの 盾が 出ているか（つらぬく に わられたら、当たった瞬間から 出さない）
  shieldUp(id, now) {
    const r = this.resolution;
    if (!r || !r.guards.includes(id)) return false;
    const at = r.brokenAt && r.brokenAt.get(id);
    return !(at !== undefined && now >= at);
  }

  // 解決中、ガード・リフレクトした人に薄い盾を出しておく（何に弾かれたか分かるように）。
  // ラストスパートは、盾を こく（ふせげば たまが ふえる）、はねかえしを炎の色に。わられた盾は 消す（drawShatter が くだく）
  drawAuras(ctx, now) {
    const r = this.resolution;
    if (!r) return;
    const cs = this.cellSize;
    for (const id of r.guards) {
      const player = this.game.players.get(id); if (!player || !this.shieldUp(id, now)) continue;
      const c = this.toCenter(this.piecePos(player, now));
      ctx.strokeStyle = r.spurt ? 'rgba(46,213,115,0.75)' : 'rgba(46,213,115,0.45)'; ctx.lineWidth = r.spurt ? 2.5 : 2;
      GameRenderer.hexPath(ctx, c.x, c.y, cs * 0.45);
      ctx.stroke();
      ctx.fillStyle = r.spurt ? 'rgba(72,219,251,0.1)' : 'rgba(46,213,115,0.08)'; ctx.fill();
    }
    for (const id of r.reflects) {
      const player = this.game.players.get(id); if (!player) continue;
      const c = this.toCenter(this.piecePos(player, now));
      ctx.save();
      ctx.strokeStyle = r.spurt ? 'rgba(255,107,53,0.7)' : 'rgba(255,165,2,0.5)'; ctx.lineWidth = r.spurt ? 2.5 : 2; ctx.setLineDash([cs * 0.08, cs * 0.06]);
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

  // ガードの盾（六角形）。charged（ラストスパートで ふせいで たまが ふえた）は 出た瞬間に 中が たまの水色に光る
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
      ctx.strokeStyle = `rgba(46,213,115,${alpha})`; ctx.lineWidth = Math.max(3, cs * 0.08 * alpha + 2);
      GameRenderer.hexPath(ctx, c.x, c.y, cs * 0.5 * grow + progress * cs * 0.12, progress * Math.PI * 0.5);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = `rgba(46,213,115,${0.3 * alpha})`; ctx.fill();
      if (e.charged && progress < 0.35) { ctx.fillStyle = `rgba(72,219,251,${0.5 * (1 - progress / 0.35)})`; ctx.fill(); }
      ctx.restore();
    }
  }

  // わられた盾（shatter）: ヒットストップの間は 盾ぜんたいに 中から ひびが のびる。止めが終わると 6まいの かけらが
  // 回りながら とびちって 少し落ちる。fly でない（動きを減らす設定）なら、ひびの入った盾が その場で うすれて消える
  drawShatter(ctx, now) {
    const cs = this.cellSize, R = cs * 0.5;
    for (const e of this.effects) {
      if (e.type !== 'shatter' || now < e.t0) continue;
      const player = this.game.players.get(e.id); if (!player) continue;
      const pp = this.piecePos(player, now), c = this.toCenter(pp), cy = c.y - (pp.lift || 0) * cs, tt = now - e.t0;
      ctx.save();
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      if (tt < e.stop || !e.fly) {
        const k = tt < e.stop ? tt / Math.max(1, e.stop) : 1;
        ctx.globalAlpha = tt < e.stop ? 1 : Math.max(0, 1 - (tt - e.stop) / Math.max(1, e.dur - e.stop));
        GameRenderer.hexPath(ctx, c.x, cy, R);
        ctx.fillStyle = 'rgba(46,213,115,0.3)'; ctx.fill();
        ctx.shadowColor = '#2ed573'; ctx.shadowBlur = 16;
        ctx.strokeStyle = '#2ed573'; ctx.lineWidth = Math.max(3, cs * 0.08); ctx.stroke();
        ctx.shadowBlur = 0;
        // ひび: 中から 6つの角へ、少し折れまがって のびる
        const len = R * Math.min(1, 0.3 + 0.9 * k);
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(1.5, cs * 0.03);
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI * 2 / 6) * i - Math.PI / 2, j = a + e.cracks[i] * 0.6;
          ctx.moveTo(c.x, cy);
          ctx.lineTo(c.x + Math.cos(j) * len * 0.5, cy + Math.sin(j) * len * 0.5);
          ctx.lineTo(c.x + Math.cos(a) * len, cy + Math.sin(a) * len);
        }
        ctx.stroke();
      } else {
        const v = Math.min(1, (tt - e.stop) / Math.max(1, e.dur - e.stop)), out = 1 - (1 - v) * (1 - v);
        ctx.globalAlpha = 1 - v;
        ctx.fillStyle = 'rgba(46,213,115,0.6)'; ctx.strokeStyle = '#eafff0'; ctx.lineWidth = Math.max(1.5, cs * 0.03);
        for (let i = 0; i < 6; i++) {
          const sh = e.shards[i], a0 = (Math.PI * 2 / 6) * i - Math.PI / 2, a1 = a0 + Math.PI / 3, am = a0 + Math.PI / 6;
          // かけら（中・角 a0・角 a1 の 三角）を その重心の まわりに 描く
          const ax = Math.cos(a0) * R, ay = Math.sin(a0) * R, bx = Math.cos(a1) * R, by = Math.sin(a1) * R;
          const gx = (ax + bx) / 3, gy = (ay + by) / 3, d = R * 0.9 * out * sh.v;
          ctx.save();
          ctx.translate(c.x + gx + Math.cos(am) * d, cy + gy + Math.sin(am) * d + cs * sh.drop * v * v);
          ctx.rotate(sh.spin * v);
          ctx.beginPath(); ctx.moveTo(-gx, -gy); ctx.lineTo(ax - gx, ay - gy); ctx.lineTo(bx - gx, by - gy); ctx.closePath();
          ctx.fill(); ctx.stroke();
          ctx.restore();
        }
      }
      ctx.restore();
    }
  }

  // だれとも ならんでいない ターンの ⭐（gather）: 駒の上の たまの ●（slot ばんめ）が 光って ちぢみ、そこから 金の ⭐ が ぽんと出て、
  // 上へ のぼりながら「+N⭐」に かわって消える。動きを減らす設定なら その場で ふわっと かわって 消えるだけ
  drawGather(ctx, now) {
    const cs = this.cellSize, max = typeof MAX_AMMO !== 'undefined' ? MAX_AMMO : 3;
    for (const e of this.effects) {
      if (e.type !== 'gather' || now < e.t0) continue;
      const player = this.game.players.get(e.id); if (!player) continue;
      const pp = this.piecePos(player, now), c = this.toCenter(pp), cy = c.y - (pp.lift || 0) * cs;
      const r = Math.max(2.5, cs * 0.055), x = c.x + (e.slot - (max - 1) / 2) * r * 2.8;
      const y = cy - cs * 0.3 - r - Math.max(2, cs * 0.03), tt = now - e.t0;
      ctx.save();
      let sy = y, outer = r * 2.3, alpha = 1;
      if (tt < e.morph) {
        const k = tt / Math.max(1, e.morph);
        ctx.globalAlpha = 1 - k;
        ctx.fillStyle = '#48dbfb'; ctx.shadowColor = '#48dbfb'; ctx.shadowBlur = 10;
        ctx.beginPath(); ctx.arc(x, y, r * (1 + 0.5 * k), 0, Math.PI * 2); ctx.fill();
        ctx.shadowBlur = 0;
        if (this.reduced) alpha = k; else outer *= GameRenderer.popIn(k);
      } else {
        const v = Math.min(1, (tt - e.morph) / Math.max(1, e.dur - e.morph));
        alpha = 1 - v;
        if (!this.reduced) { sy = y - cs * 0.35 * (1 - (1 - v) * (1 - v)); outer *= 1 + 0.35 * v; }
      }
      ctx.globalAlpha = alpha;
      GameRenderer.starPath(ctx, x, sy, outer, outer * 0.45, 5);
      ctx.shadowColor = 'rgba(254,202,87,0.95)'; ctx.shadowBlur = cs * 0.2;
      ctx.fillStyle = '#feca57'; ctx.fill();
      ctx.shadowBlur = 0;
      ctx.lineJoin = 'round'; ctx.strokeStyle = '#fff3c4'; ctx.lineWidth = Math.max(1, cs * 0.025); ctx.stroke();
      ctx.restore();
    }
  }

  // ほし 2ばい（ハプニング）: 盤の まんなかに 金の ⭐ と「×2」、下に「ほし 2ばい！」。ぽんと出て（少し かたむく）、
  // まわりで ✦ が きらきら、おわりに うすれて消える。動きを減らす設定なら 大きさは そのまま ふわっと出て消えるだけ
  drawDoubleBanner(ctx, now) {
    const hp = this.happening, b = hp && hp.banner;
    if (!b || now < b.t0) return;
    const u = (now - b.t0) / b.dur;
    if (u >= 1) return;
    const cs = this.cellSize, W = this.game.mapSize * cs, mid = this.padding + W / 2;
    const pop = this.reduced ? 1 : GameRenderer.popIn(u / 0.2);
    const alpha = Math.max(0, Math.min(1, this.reduced ? u / 0.2 : 1, (1 - u) / 0.25));
    const S = Math.max(14, Math.min(W * 0.17, cs * 1.2)), fs = Math.round(S * 1.25);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(mid, mid - S * 0.25); ctx.scale(pop, pop);
    if (!this.reduced) ctx.rotate(-0.06);
    ctx.font = `900 ${fs}px sans-serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    const tw = ctx.measureText(b.text).width, gap = S * 0.2, total = S * 2 + gap + tw, sx = -total / 2 + S, tx = sx + S + gap;
    // ⭐
    GameRenderer.starPath(ctx, sx, 0, S, S * 0.5, 5);
    ctx.shadowColor = 'rgba(254,202,87,0.95)'; ctx.shadowBlur = S * 0.6;
    ctx.fillStyle = '#feca57'; ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(2, S * 0.1); ctx.strokeStyle = '#1d1d2b'; ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    GameRenderer.starPath(ctx, sx - S * 0.15, -S * 0.2, S * 0.35, S * 0.16, 5); ctx.fill();
    // ×2
    ctx.lineWidth = Math.max(4, fs * 0.16); ctx.strokeStyle = 'rgba(0,0,0,0.9)'; ctx.strokeText(b.text, tx, S * 0.05);
    ctx.shadowColor = 'rgba(254,202,87,0.95)'; ctx.shadowBlur = 18;
    ctx.fillStyle = '#fff3c4'; ctx.fillText(b.text, tx, S * 0.05);
    ctx.shadowBlur = 0;
    // ほし 2ばい！
    const lf = Math.max(12, Math.round(S * 0.42));
    ctx.font = `900 ${lf}px sans-serif`; ctx.textAlign = 'center';
    ctx.lineWidth = Math.max(3, lf * 0.25); ctx.strokeStyle = 'rgba(0,0,0,0.9)'; ctx.strokeText(b.label, 0, S * 1.35);
    ctx.fillStyle = '#ffffff'; ctx.fillText(b.label, 0, S * 1.35);
    if (!this.reduced) {
      // ✨ まわりで きらきら（大きさが 少しずつ ずれて ゆれる）
      ctx.fillStyle = '#fff3c4';
      for (let i = 0; i < GameRenderer.TWINKLES.length; i++) {
        const [kx, ky, ks] = GameRenderer.TWINKLES[i], tw2 = 0.55 + 0.45 * Math.sin(now / 110 + i * 1.7);
        GameRenderer.starPath(ctx, kx * total * 0.5, ky * S, S * ks * tw2, S * ks * 0.28 * tw2, 4, 0);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // はねかえしの矢じりの輪。fire（ラストスパート）は赤い炎の色で大きく、内側に黄色い輪
  drawReflectEffects(ctx, now) {
    const cs = this.cellSize;
    for (const e of this.effects) {
      if (e.type !== 'reflect' || now < e.t0) continue;
      const player = this.game.players.get(e.id); if (!player) continue;
      const progress = this.prog(e, now);
      const c = this.toCenter(this.piecePos(player, now));
      const alpha = 1 - progress, rgb = e.fire ? '255,69,0' : '255,165,2', k = e.fire ? 1.2 : 1;
      ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(-progress * Math.PI * 6); ctx.scale(k, k);
      ctx.strokeStyle = `rgba(${rgb},${alpha})`; ctx.lineWidth = Math.max(3, cs * 0.06) / k;
      ctx.shadowColor = e.fire ? '#ff4500' : '#ffa502'; ctx.shadowBlur = 16;
      for (let i = 0; i < 8; i++) {
        ctx.save(); ctx.rotate((Math.PI * 2 / 8) * i);
        ctx.beginPath(); ctx.moveTo(0, -cs * 0.35); ctx.lineTo(0, -cs * 0.55);
        ctx.lineTo(-cs * 0.1, -cs * 0.45); ctx.moveTo(0, -cs * 0.55); ctx.lineTo(cs * 0.1, -cs * 0.45);
        ctx.stroke(); ctx.restore();
      }
      ctx.restore();
      ctx.strokeStyle = `rgba(${rgb},${0.6 * alpha})`; ctx.lineWidth = Math.max(2, cs * 0.05);
      ctx.beginPath(); ctx.arc(c.x, c.y, (cs * 0.55 + progress * cs * 0.3) * k, 0, Math.PI * 2); ctx.stroke();
      if (e.fire) {
        ctx.strokeStyle = `rgba(254,202,87,${0.8 * alpha})`;
        ctx.beginPath(); ctx.arc(c.x, c.y, cs * (0.42 + progress * 0.2), 0, Math.PI * 2); ctx.stroke();
      }
    }
  }

  // ためるの稲妻の輪（たまの ● と同じ水色）。power 2（ラストスパート）は大きく、金の輪が逆向きにもう1つ回る
  drawChargeEffects(ctx, now) {
    const cs = this.cellSize;
    for (const e of this.effects) {
      if (e.type !== 'charge' || now < e.t0) continue;
      const player = this.game.players.get(e.id); if (!player) continue;
      const progress = this.prog(e, now);
      const c = this.toCenter(this.piecePos(player, now));
      const alpha = Math.sin(progress * Math.PI); // 0 -> 1 -> 0
      const double = e.power >= 2;
      const scale = (0.5 + progress * 0.5) * (double ? 1.25 : 1); // 0.5 -> 1.0
      const rings = double ? [['72,219,251', '#48dbfb', 1, 1], ['254,202,87', '#feca57', -1, 1.3]] : [['72,219,251', '#48dbfb', 1, 1]];
      for (const [rgb, glow, dir, size] of rings) {
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.scale(scale * size, scale * size);
        ctx.rotate(dir * progress * Math.PI * 2);
        ctx.strokeStyle = `rgba(${rgb},${alpha})`;
        ctx.shadowColor = glow; ctx.shadowBlur = 14;
        ctx.lineWidth = (Math.max(3, cs * 0.05) + progress * 2) / size;
        ctx.lineCap = 'round';
        for (let i = 0; i < 4; i++) {
          ctx.beginPath();
          const startAngle = (Math.PI / 2) * i + dir * progress * Math.PI + (dir < 0 ? Math.PI / 4 : 0);
          const endAngle = startAngle + Math.PI / 4;
          const r1 = cs * 0.3, r2 = cs * 0.45;
          ctx.moveTo(Math.cos(startAngle) * r1, Math.sin(startAngle) * r1);
          ctx.lineTo(Math.cos(startAngle + Math.PI / 8) * r2, Math.sin(startAngle + Math.PI / 8) * r2);
          ctx.lineTo(Math.cos(endAngle) * r1, Math.sin(endAngle) * r1);
          ctx.stroke();
        }
        ctx.restore();
      }
      // 中央の光る円
      ctx.fillStyle = `rgba(72,219,251,${alpha * (double ? 0.45 : 0.35)})`;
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
      const hitLike = h.style === 'hit' || h.style === 'break';
      if (hitLike) {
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
      // 文字（ヒット！ / ガード ブレイク！ / ガード！ / はねかえし！ / ドカン！ / パリーン！）。ぽんと大きく出て、少し浮かんで消える。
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
      // ヒット！（と ガード ブレイク！）は「バーン」が駒の顔と ★ くるくるにかからないよう、少し高めに出す
      const rise = hitLike ? Math.max(cs * 0.55, cs * 0.32 + fontSize * 0.8) : cs * 0.55;
      const textY = Math.min(Math.max(c.y - rise - cs * 0.45 * t + h.offset.y * cs, halfH), Math.max(halfH, size - halfH));
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(textX, textY); ctx.rotate(h.style === 'hit' ? -0.08 : h.style === 'break' ? 0.06 : h.style === 'burst' ? -0.05 : 0); ctx.scale(pop, pop);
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

  // 行動の吹き出し: 🔋 / 🔫+矢印 / ⚡+矢印 / 🛡️ / 🔁 / ⭐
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
    const fireFont = `${Math.round(fs * 0.72)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
    for (const [id, action] of rv.actions) {
      const player = this.game.players.get(id);
      if (!player || !action) continue;
      const icon = GameRenderer.ACTION_ICONS[action.type];
      if (!icon) continue;
      const arrow = action.type === 'shoot' || action.type === 'pierce' ? (GameRenderer.DIR_ARROWS[action.direction] || '') : '';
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
      if (rv.spurt) {
        // ラストスパートは吹き出しの右上に 🔥（パワーアップした わざ）
        ctx.font = fireFont; ctx.textAlign = 'center';
        ctx.fillText('🔥', left + bw - fs * 0.1, top + fs * 0.05);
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
  shake: 380, flash: 170, ring: 600, boom: 650, muzzle: 380, ammo: 950, shatter: 650, lanceBurst: 650,
};
GameRenderer.BLOCK_POP_MS = 120;        // ふせいだ爆発から、ラストスパートの「+1」（たま）が出るまで
GameRenderer.REFUND_POP_MS = 250;       // うつで 当てた 爆発から、うった人の たまの「+1」が出るまで（「+N⭐」の すぐあと）
GameRenderer.BREAK_GLOW_STEPS = 1.2;    // つらぬく を つきぬけた ふつうの弾が 白く 光る長さ（ステップ）
GameRenderer.BURST_TEXT_ASIDE = 1.2;    // よこ向きの 弾で くだけたとき「パリーン！」を とおり道から 下へ ずらす（マス）
// だれとも ならんでいない ターンの ⭐（ms）。start: ● が ⭐ に かわりはじめる、morph: かわる時間（おわりに「+N⭐」）、rise: ⭐ が 上へ ぽんと出て消える時間
GameRenderer.GATHER = { start: 120, morph: 260, rise: 420 };
GameRenderer.GATHER_REDUCED = { start: 0, morph: 160, rise: 300 };
// つらぬく の弾（光の やり）: glow 光、bolt いなずまの しっぽ、spark 粒、core やりの なか
GameRenderer.PIERCE = { glow: '#fff200', bolt: '#fffbd1', spark: '#fff27a', core: '#fffbe6' };
// 盤の熱さ（heatLevel）: ラストスパートの前のさいごのターンは HEAT_PRE、ラストスパートは HEAT_SPURT から 1（さいごのターン）
GameRenderer.HEAT_PRE = 0.7;
GameRenderer.HEAT_SPURT = 0.85;
GameRenderer.EMBER_FROM = 0.5;          // この熱さから火の粉が出はじめる
GameRenderer.EMBER_MAX = 28;            // さいごのターンの火の粉の数
// 熱さごとの盤の色（あいだは混ぜる）。マスはどの熱さでも暗いままにして、駒と ⭐ と文字を目立たせる。
// bg: 盤のまわり、cellA / cellB: マス、grid: マスの線、border: ふち、label: 座標の数字、glow: ふちの光とまわりの色
GameRenderer.HEAT_STOPS = [
  { at: 0, bg: '#060a14', cellA: '#0a0f1c', cellB: '#0e1426', grid: '#1c2842', border: '#2f4a7a', label: '#3c4c6c', glow: '#3d6dd8' },
  { at: 0.35, bg: '#0b0814', cellA: '#0f0b1b', cellB: '#140f24', grid: '#2b1f40', border: '#6c3f96', label: '#56446e', glow: '#8a4fd0' },
  { at: 0.7, bg: '#160805', cellA: '#180c0a', cellB: '#20100d', grid: '#43201a', border: '#e0581e', label: '#7a4030', glow: '#ff5a1f' },
  { at: 0.85, bg: '#1e0703', cellA: '#1b0b07', cellB: '#25100a', grid: '#5a2414', border: '#ff6b35', label: '#94482a', glow: '#ff4500' },
  { at: 1, bg: '#280502', cellA: '#200a05', cellB: '#2b0e07', grid: '#74280f', border: '#ff8c1a', label: '#b0562a', glow: '#ff3000' },
];
GameRenderer.RANK_POP_MS = 450;         // 順位が変わったとき、しるしが ぽんと出る時間
// 順位のバッジの色（1位は王冠）。2位 銀、3位 銅、ほかは黒
GameRenderer.RANK_LOOK = {
  2: { fill: '#dfe4ea', edge: '#1d1d2b', ink: '#2f3542' },
  3: { fill: '#e0954f', edge: '#1d1d2b', ink: '#2b1608' },
  other: { fill: 'rgba(24,26,38,0.92)', edge: 'rgba(255,255,255,0.8)', ink: '#f1f2f6' },
};
GameRenderer.BIG_STAR_HELD = 0.19;     // 駒が もつ でか⭐ の大きさ（とがりまでの半径、マス。小さいマスでも 4.5px より小さくしない）
GameRenderer.BIG_STAR_MIN_FONT = 7;    // でか⭐ の「3」は この px より小さくなるなら 書かない
// でか⭐ が うつるとき（ms）。delay: きめての 爆発から とびたつまで、fly: とぶ時間、pop: だれも もっていなかったときに ぽんと出る時間、
// settle: 着いてから 解決の演出が おわるまで（すくなくとも）
GameRenderer.BIG_STAR_FLY = { delay: 150, fly: 650, pop: 450, settle: 250 };
GameRenderer.BIG_STAR_FLY_REDUCED = { delay: 100, fly: 380, pop: 300, settle: 150 };
GameRenderer.CARD_POP_MS = 250;        // CPU の ふせたカードが ぽんと出る時間
GameRenderer.LAND_MS = 160;            // せきがえで着いたあと ぷるんとする時間
GameRenderer.RAINBOW = ['#ff4757', '#ffa502', '#feca57', '#2ed573', '#48dbfb', '#a55eea'];
// ハプニングの時間（ms）。start: 最初の動きまで、stagger: 1つずつ ずらす間、そのあと tail で resolve。min より短くしない。
// _REDUCED は動きを減らす設定のとき（短く、ゆれと光なし）
// ほし 2ばい: pop で ⭐×2 が出て、ms - tail で消える
GameRenderer.DOUBLE = { pop: 150, tail: 100, ms: 1450 };
GameRenderer.DOUBLE_REDUCED = { pop: 0, tail: 50, ms: 850 };
GameRenderer.FULL_AMMO = { start: 120, stagger: 100, pop: 150, tail: 1000, min: 1300 };
GameRenderer.FULL_AMMO_REDUCED = { start: 0, stagger: 40, pop: 100, tail: 600, min: 700 };
GameRenderer.SHUFFLE = { start: 150, stagger: 110, fly: 620, tail: 350, min: 1250, height: 0.6, maxHeight: 1.5 };
GameRenderer.SHUFFLE_REDUCED = { start: 0, stagger: 50, fly: 360, tail: 200, min: 600, height: 0.3, maxHeight: 0.6 };
GameRenderer.COMEBACK = { pop: 500, ms: 1500 };
GameRenderer.COMEBACK_REDUCED = { pop: 150, ms: 850 };
GameRenderer.HAPPENING_BUILDERS = { double: 'happeningDouble', fullAmmo: 'happeningFullAmmo', shuffle: 'happeningShuffle', comeback: 'happeningComeback' };
// 当たった瞬間に弾を止める時間（break: まもるを わった、burst: つらぬく が ふつうの弾に くだけた。ふつうの弾も いっしょに 止まって また とぶ）
GameRenderer.HITSTOP_MS = { hit: 110, clash: 90, reflect: 60, blocked: 60, break: 150, burst: 120 };
// さいごのターンは弾も ねらいも この倍ゆっくり（2026-12-24 ユーザーの希望「かなりスローモーション」で 1.6 → 3）。
// ねらいと 弾の 時間が FINAL_TRAVEL_MS を こえる 長い ターンは、FINAL_SLOW_MIN 倍まで はやめる（みんなを またせすぎない）
GameRenderer.FINAL_SLOW = 3;
GameRenderer.FINAL_SLOW_MIN = 2;
GameRenderer.FINAL_TRAVEL_MS = 6000;
GameRenderer.FINAL_STOP = 1.6;          // さいごのターンのヒットストップは この倍長い
GameRenderer.FINAL_FX_SLOW = 2;         // さいごのターンの 爆発（粒・輪・文字・×× など SLOW_FX）は この倍の 長さで ゆっくり
GameRenderer.SLOW_FX = ['ring', 'boom', 'hit', 'damage', 'dizzy', 'speedlines', 'lanceburst', 'guard', 'reflect', 'shatter', 'starring'];
// さいごのターンに 当たったら スローの まま 盤が はげしく ゆれる（「スローモーションのまま激しく振動」）。mag: ゆれ（マス）、
// hold: 止めのあと 強いまま ゆれる ms、ms: 止めのあと おさまるまでの ms、rate: ゆれの はやさ（ふつうの 何倍）、
// piece: 当たった駒の ふるえ（マス）、settle: おさまってから 解決の演出が おわるまで（すくなくとも）
GameRenderer.FINAL_QUAKE = { mag: 0.26, hold: 700, ms: 1600, rate: 2.2, piece: 0.09, settle: 300 };
// 衝撃コマの色と大きさ（マス）、カメラの寄り（割合）、止めている間に盤を暗くする濃さ
GameRenderer.IMPACT = {
  hit: { rgb: [255, 71, 87], size: 0.95, zoom: 0.07, dim: 0.45 },
  clash: { rgb: [254, 202, 87], size: 0.8, zoom: 0.05, dim: 0.3 },
  reflect: { rgb: [255, 165, 2], size: 0.85, zoom: 0.035, dim: 0 },
  blocked: { rgb: [46, 213, 115], size: 0.85, zoom: 0.035, dim: 0 },
  burst: { rgb: [255, 242, 0], size: 0.75, zoom: 0.045, dim: 0.3 },
};
GameRenderer.IMPACT_FADE_MS = 90;       // ヒットストップのあと衝撃コマが消えるまで
GameRenderer.ZOOM_IN_MS = 50;           // カメラが寄りきるまで
GameRenderer.ZOOM_OUT_MS = 320;         // ヒットストップのあと元に戻るまで
GameRenderer.ZOOM_MAX = 0.12;           // 寄りの上限（いくつ重なっても 12% まで）
GameRenderer.SPEEDLINE_MS = 250;        // 集中線の長さ
// 文字のうしろの「バーン」（外・内）。break（ガード ブレイク！）は 盾の 緑。
// burst（パリーン！）は いなずまの 黄色の 文字が うかぶ むらさき（ドカン！の 青・ヒット！の 金と 見分ける）
GameRenderer.TEXT_BURST = { hit: ['#feca57', '#fff3c4'], clash: ['#54a0ff', '#a6d2ff'], break: ['#2ed573', '#c8ffd9'], burst: ['#8854d0', '#c9a7ff'] };
GameRenderer.DIZZY_MS = 1200;           // 当てられて ×× の目と ★ くるくるの時間
GameRenderer.HAPPY_MS = 1100;           // 当てた・⭐ に かえた・でか⭐ を とったときの にっこりの時間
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
GameRenderer.ACTION_ICONS = { charge: '🔋', shoot: '🔫', pierce: '⚡', guard: '🛡️', reflect: '🔁', star: '⭐' };
GameRenderer.DIR_ARROWS = { up: '↑', down: '↓', left: '←', right: '→' };
// ほし 2ばい の まわりの ✦（x は ⭐×2 の はばの半分、y は ⭐ の半径が 1、大きさ）
GameRenderer.TWINKLES = [[-1.1, -0.95, 0.26], [1.05, -0.8, 0.2], [-0.95, 0.9, 0.17], [1.12, 0.55, 0.24], [0.1, -1.3, 0.17]];

if (typeof module !== 'undefined' && module.exports) module.exports = { GameRenderer };

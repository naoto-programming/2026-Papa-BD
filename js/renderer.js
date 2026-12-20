// ==================== レンダラー ====================
// 描画ループは start() で1本だけ動かす。演出の進み具合はすべて performance.now() からの経過時間で決める。
// playMove / showReveal / playResolution / playPickups は、同じ種類を重ねて呼ぶと前のものを打ち切る（前の Promise はその場で resolve）。
// 何も動いていないフレームは描かない（タブレットの電池のため）。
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
    const busy = !!(this.move || this.reveal || this.resolution || this.pickup) || this.effects.length > 0 || this.particles.length > 0
      || this.focusId !== null || [...this.starSeen.values()].some(t0 => now - t0 < GameRenderer.STAR_POP_MS);
    const need = busy || this.wasBusy || this.signature() !== this.lastSig;
    this.wasBusy = busy;
    return need;
  }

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

  static prefersReducedMotion() {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  // '#rrggbb' を 'rgba(r,g,b,a)' に
  static rgba(hex, a) {
    const n = parseInt(String(hex).slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  // slot（'move' | 'reveal' | 'resolution' | 'pickup'）に state を置き、ms 後に外して resolve する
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

  // 駒はすでに新しい pos にいる。prev から pos へ ms かけて、ぴょんと跳ねて動かす。着地で土ぼこり。
  playMove(prev, moves, ms = GameRenderer.MOVE_MS) {
    const t0 = performance.now();
    const state = { prev: new Map(), moves: new Map(moves || []), t0, ms: Math.max(1, ms) };
    for (const [id, p] of (prev || [])) state.prev.set(id, { x: p.x, y: p.y });
    for (const [id, a] of state.prev) {
      const player = this.game.players.get(id);
      if (!player || (a.x === player.pos.x && a.y === player.pos.y)) continue;
      this.addParticles(player.pos, 'rgba(200,200,220,0.7)', 8, t0 + ms * 0.92, { spread: 0.45, size: 2.5, dur: 450, dust: true });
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
    }
    return this.runTimed('pickup', { t0 }, list.length ? ms : 0);
  }

  // うつ人が LAUNCH_MS ねらってから、弾を全部同じ速さ（1マス STEP_MS）で進め、
  // step に達した命中・相殺の演出を1回ずつ出す
  playResolution(result) {
    const STEP = GameRenderer.STEP_MS, LAUNCH = GameRenderer.LAUNCH_MS;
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
    const state = {
      t0, launch: LAUNCH, trails, events, next: 0, textOffsets: new Map(), shooters,
      guards: [...(result.guards || [])], reflects: [...(result.reflects || [])],
    };
    const shots = trails.length > 0 ? LAUNCH : 0;
    return this.runTimed('resolution', state, shots + (maxLen - 1) * STEP + GameRenderer.RESOLUTION_TAIL_MS);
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

  colorOf(id) {
    const n = parseInt(String(id).slice(1), 10);
    return PLAYER_COLORS[(Number.isFinite(n) ? n : 0) % PLAYER_COLORS.length];
  }

  prog(e, now) { return Math.min(1, Math.max(0, (now - e.t0) / e.dur)); }

  // 移動アニメーション中は prev から pos へ補間した位置。lift は跳ねている高さ（マス）。
  // 当てられた駒は少しの間 横にぶるぶる揺れる。
  piecePos(player, now) {
    let x = player.pos.x, y = player.pos.y, lift = 0;
    const m = this.move;
    if (m && m.prev.has(player.id)) {
      const t = Math.min(1, Math.max(0, (now - m.t0) / m.ms));
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const a = m.prev.get(player.id), b = player.pos;
      x = a.x + (b.x - a.x) * e; y = a.y + (b.y - a.y) * e;
      if (a.x !== b.x || a.y !== b.y) lift = GameRenderer.HOP * GameRenderer.hopLift(t);
    }
    if (!this.reduced) {
      for (const d of this.effects) {
        if (d.type !== 'damage' || d.id !== player.id || now < d.t0) continue;
        const t = this.prog(d, now);
        x += Math.sin(t * Math.PI * 8) * (1 - t) * 0.12;
      }
    }
    return { x, y, lift };
  }

  // ---------- 毎フレーム ----------
  update(now) {
    const r = this.resolution;
    if (r) {
      while (r.next < r.events.length && now >= r.t0 + r.events[r.next].time) {
        const ev = r.events[r.next++];
        this.fireEvent(r, ev, r.t0 + ev.time);
      }
    }
    if (this.effects.length) this.effects = this.effects.filter(e => now < e.t0 + e.dur);
    if (this.particles.length) this.particles = this.particles.filter(p => now < p.t0 + p.dur);
  }

  fireEvent(r, ev, t0) {
    const FX = GameRenderer.FX, cs = this.cellSize;
    if (ev.clash) {
      const pos = { x: ev.clash.x, y: ev.clash.y };
      this.pushText(r, pos, t0, 'ドカン！', [254, 202, 87], 'clash');
      this.effects.push({ type: 'boom', pos, t0, dur: FX.boom });
      this.effects.push({ type: 'ring', pos, rgb: [254, 202, 87], t0, dur: FX.ring });
      this.addParticles(pos, '#feca57', 24, t0, { spread: 1.2, streak: true });
      this.addParticles(pos, '#ff6b35', 10, t0, { spread: 0.8 });
      this.shake(t0, cs * 0.07, FX.shake * 0.7);
      this.flash(t0, [254, 202, 87], 0.18);
      return;
    }
    const h = ev.hit;
    const target = this.game.players.get(h.targetId);
    if (!target) return;
    const pos = { x: target.pos.x, y: target.pos.y };
    if (h.kind === 'blocked') {
      this.effects.push({ type: 'guard', id: h.targetId, t0, dur: FX.guard });
      this.effects.push({ type: 'ring', pos, rgb: [46, 213, 115], t0, dur: FX.ring });
      this.pushText(r, pos, t0, 'ガード！', [46, 213, 115], 'guard');
      this.addParticles(pos, '#2ed573', 16, t0, { spread: 1, streak: true });
      this.addParticles(pos, '#ffffff', 6, t0, { spread: 0.7 });
      this.shake(t0, cs * 0.035, FX.shake * 0.6);
    } else if (h.kind === 'reflect') {
      this.effects.push({ type: 'reflect', id: h.targetId, t0, dur: FX.reflect });
      this.effects.push({ type: 'ring', pos, rgb: [255, 165, 2], t0, dur: FX.ring });
      this.pushText(r, pos, t0, 'はねかえし！', [255, 165, 2], 'reflect');
      this.addParticles(pos, '#ffa502', 18, t0, { spread: 1.1, streak: true });
      this.addParticles(pos, '#ffffff', 6, t0, { spread: 0.7 });
      this.shake(t0, cs * 0.05, FX.shake * 0.7);
      this.flash(t0, [255, 165, 2], 0.14);
    } else {
      this.effects.push({ type: 'damage', id: h.targetId, t0, dur: FX.damage });
      this.effects.push({ type: 'ring', pos, rgb: [255, 71, 87], t0, dur: FX.ring });
      this.pushText(r, pos, t0, 'ヒット！', [255, 71, 87], 'hit');
      this.addParticles(pos, '#ff4757', 26, t0, { spread: 1.4, streak: true });
      this.addParticles(pos, '#ffffff', 10, t0, { spread: 0.9 });
      this.addParticles(pos, '#ffa502', 8, t0, { spread: 1 });
      this.shake(t0, cs * 0.12, FX.shake);
      this.flash(t0, [255, 71, 87], 0.26);
      // 当てた人（はね返した弾ならはね返した人）の上に「+N⭐」
      const scorer = this.game.players.get(h.shooterId);
      if (scorer) this.effects.push({ type: 'points', pos: { x: scorer.pos.x, y: scorer.pos.y }, text: GameRenderer.pointsText(h.points || 1), t0, dur: GameRenderer.FX.points });
    }
  }

  // 同じマスに文字が重なるときは、中央・左・右・その上の段…の順にずらす（マス単位）
  pushText(r, pos, t0, text, rgb, style) {
    const key = `${pos.x},${pos.y}`;
    const n = r.textOffsets.get(key) || 0;
    r.textOffsets.set(key, n + 1);
    const col = [0, -1, 1][n % 3];
    const offset = { x: col * 0.4, y: Math.floor(n / 3) * -0.5 };
    this.effects.push({ type: 'hit', style, pos, t0, dur: GameRenderer.FX.hit, text, rgb, offset });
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
  addParticles(pos, color, count, t0, opts = {}) {
    const spread = opts.spread || 0.8;
    for (let i = 0; i < count; i++) {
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
    ctx.save();
    ctx.translate(sh.x, sh.y);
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

    this.drawStars(ctx, now);
    this.drawMoveArrows(ctx, now);
    this.drawBullets(ctx, now);
    this.drawAuras(ctx, now);
    this.drawGuardEffects(ctx, now);
    this.drawReflectEffects(ctx, now);
    for (const player of this.game.players.values()) this.drawPlayer(ctx, player, now);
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
      if (e.type !== 'points') continue;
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
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.beginPath(); ctx.arc(cx - radius * 0.25, cy - radius * 0.25, radius * 0.4, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = isFocus ? '#fff' : (player.isCPU ? 'rgba(255,255,255,0.4)' : 'rgba(255,255,255,0.7)'); ctx.lineWidth = isFocus ? 3 : 1.5;
    ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.stroke();
    const label = this.labelFor(ctx, player.name);
    ctx.fillStyle = '#fff'; ctx.font = `bold ${label.size}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label.text, cx, cy + radius + 11);
    this.drawAmmo(ctx, player, cx, cy - radius);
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
    const elapsed = now - r.t0;
    if (elapsed < r.launch) { this.drawAim(ctx, r, elapsed / r.launch, now); return; }
    const s = (elapsed - r.launch) / GameRenderer.STEP_MS;
    const px = p => pad + p.x * cs + cs / 2, py = p => pad + p.y * cs + cs / 2;
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const tr of r.trails) {
      if (tr.points.length < 2) continue;
      const fade = s <= tr.realEnd ? 1 : 1 - (s - tr.realEnd) * GameRenderer.STEP_MS / GameRenderer.BULLET_FADE_MS;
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
      if (e.type !== 'guard') continue;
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
      if (e.type !== 'reflect') continue;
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
      if (e.type !== 'charge') continue;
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
      if (e.type !== 'damage') continue;
      const player = this.game.players.get(e.id); if (!player) continue;
      const life = 1 - this.prog(e, now);
      const c = this.toCenter(this.piecePos(player, now));
      const flash = Math.sin(life * Math.PI * 6) * 0.5 + 0.5;
      // 当たった瞬間は駒が白く光り、そのあと赤く点滅する
      if (life > 0.8) {
        ctx.fillStyle = `rgba(255,255,255,${(life - 0.8) * 5 * 0.9})`;
        ctx.beginPath(); ctx.arc(c.x, c.y, cs * 0.36, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = `rgba(255,71,87,${life * flash * 0.85})`;
      ctx.beginPath(); ctx.arc(c.x, c.y, cs * 0.36, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgba(255,255,255,${life * flash * 0.8})`; ctx.lineWidth = Math.max(4, cs * 0.06);
      ctx.beginPath(); ctx.arc(c.x, c.y, cs * 0.36, 0, Math.PI * 2); ctx.stroke();
    }
  }

  drawHitEffects(ctx, now) {
    const cs = this.cellSize, size = this.viewSize;
    for (const h of this.effects) {
      if (h.type !== 'hit') continue;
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
        ctx.strokeStyle = `rgba(255,71,87,${life * 0.8})`; ctx.lineWidth = 4;
        const crossSize = cs * 0.4 * (1 - life) * scale;
        ctx.beginPath(); ctx.moveTo(c.x - crossSize, c.y - crossSize); ctx.lineTo(c.x + crossSize, c.y + crossSize); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(c.x + crossSize, c.y - crossSize); ctx.lineTo(c.x - crossSize, c.y + crossSize); ctx.stroke();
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
      const fontSize = Math.max(18, cs * (h.text.length > 4 ? 0.42 : 0.56));
      ctx.font = `900 ${fontSize}px sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const tw = ctx.measureText(h.text).width;
      const alpha = t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25;
      const textX = Math.min(Math.max(c.x + h.offset.x * cs, tw / 2 + 4), size - tw / 2 - 4);
      const textY = Math.max(c.y - cs * 0.55 - cs * 0.45 * t + h.offset.y * cs, fontSize * 0.7);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(textX, textY); ctx.rotate(h.style === 'hit' ? -0.08 : 0); ctx.scale(pop, pop);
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
GameRenderer.ACTION_ICONS = { charge: '🔋', shoot: '🔫', guard: '🛡️', reflect: '🔁' };
GameRenderer.DIR_ARROWS = { up: '↑', down: '↓', left: '←', right: '→' };

if (typeof module !== 'undefined' && module.exports) module.exports = { GameRenderer };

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
    const parts = [this.cellSize, this.viewSize, this.dpr, this.game.mapSize];
    for (const p of this.game.players.values()) parts.push(`${p.id}:${p.pos.x},${p.pos.y}:${p.ammo}:${p.name}`);
    for (const st of this.game.stars || []) parts.push(`*${st.x},${st.y}`);
    return parts.join('|');
  }

  static pointsText(n) { return '+' + n + '⭐'; }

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

  // 駒はすでに新しい pos にいる。prev から pos へ ms かけて動かす。
  playMove(prev, moves, ms = 400) {
    const state = { prev: new Map(), moves: new Map(moves || []), t0: performance.now(), ms: Math.max(1, ms) };
    for (const [id, p] of (prev || [])) state.prev.set(id, { x: p.x, y: p.y });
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
      this.addParticles(k.pos, '#feca57', 12, t0);
    }
    return this.runTimed('pickup', { t0 }, list.length ? ms : 0);
  }

  // 弾を全部同じ速さ（1マス STEP_MS）で進め、step に達した命中・相殺の演出を1回ずつ出す
  playResolution(result) {
    const STEP = GameRenderer.STEP_MS;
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
      trails.push({ points, times, realEnd, reflectAt: rh ? rh.step : (tr.isReflected ? 0 : Infinity) });
    }
    const events = [];
    for (const h of hits) events.push({ time: h.step * STEP, hit: h });
    for (const c of clashes) events.push({ time: (this.isHalf(c) ? c.step - 0.5 : c.step) * STEP, clash: c });
    events.sort((a, b) => a.time - b.time);
    for (const id of result.charges || []) this.effects.push({ type: 'charge', id, t0, dur: GameRenderer.FX.charge });
    const state = {
      t0, trails, events, next: 0, textOffsets: new Map(),
      guards: [...(result.guards || [])], reflects: [...(result.reflects || [])],
    };
    return this.runTimed('resolution', state, (maxLen - 1) * STEP + GameRenderer.RESOLUTION_TAIL_MS);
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

  // 移動アニメーション中は prev から pos へ補間した位置
  piecePos(player, now) {
    const m = this.move;
    if (!m || !m.prev.has(player.id)) return player.pos;
    const t = Math.min(1, Math.max(0, (now - m.t0) / m.ms));
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const a = m.prev.get(player.id), b = player.pos;
    return { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e };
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
    const FX = GameRenderer.FX;
    if (ev.clash) {
      const pos = { x: ev.clash.x, y: ev.clash.y };
      this.pushText(r, pos, t0, 'ドカン！', [254, 202, 87], 'clash');
      this.addParticles(pos, '#feca57', 12, t0);
      return;
    }
    const h = ev.hit;
    const target = this.game.players.get(h.targetId);
    if (!target) return;
    const pos = { x: target.pos.x, y: target.pos.y };
    if (h.kind === 'blocked') {
      this.effects.push({ type: 'guard', id: h.targetId, t0, dur: FX.guard });
      this.pushText(r, pos, t0, 'ガード！', [46, 213, 115], 'guard');
      this.addParticles(pos, '#2ed573', 10, t0);
    } else if (h.kind === 'reflect') {
      this.effects.push({ type: 'reflect', id: h.targetId, t0, dur: FX.reflect });
      this.pushText(r, pos, t0, 'はねかえし！', [255, 165, 2], 'reflect');
      this.addParticles(pos, '#ffa502', 10, t0);
    } else {
      this.effects.push({ type: 'damage', id: h.targetId, t0, dur: FX.damage });
      this.pushText(r, pos, t0, 'ヒット！', [255, 71, 87], 'hit');
      this.addParticles(pos, '#ff4757', 14, t0);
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

  addParticles(pos, color, count, t0) {
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 / count) * i + Math.random() * 0.8;
      this.particles.push({ pos: { x: pos.x, y: pos.y }, vx: Math.cos(angle), vy: Math.sin(angle), color, size: 3 + Math.random() * 4, t0, dur: GameRenderer.FX.particle });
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
    for (let y = 0; y < ms; y++) {
      for (let x = 0; x < ms; x++) {
        const px = pad + x * cs, py = pad + y * cs;
        ctx.fillStyle = ((x + y) % 2 === 0) ? '#0a0a10' : '#0e0e16';
        ctx.fillRect(px, py, cs, cs);
        ctx.strokeStyle = '#1a1a28'; ctx.lineWidth = 1; ctx.strokeRect(px, py, cs, cs);
      }
    }
    ctx.strokeStyle = '#2a2a3a'; ctx.lineWidth = 3; ctx.strokeRect(pad, pad, ms * cs, ms * cs);
    ctx.fillStyle = '#3a3a4a'; ctx.font = `${Math.max(8, cs * 0.18)}px monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < ms; i++) { ctx.fillText(i.toString(), pad + i * cs + cs / 2, pad - 5); ctx.fillText(i.toString(), pad - 5, pad + i * cs + cs / 2); }

    this.drawStars(ctx, now);
    this.drawMoveArrows(ctx, now);
    this.drawBullets(ctx, now);
    this.drawAuras(ctx, now);
    this.drawParticles(ctx, now);
    this.drawGuardEffects(ctx, now);
    this.drawReflectEffects(ctx, now);
    for (const player of this.game.players.values()) this.drawPlayer(ctx, player, now);
    this.drawChargeEffects(ctx, now);
    this.drawDamageEffects(ctx, now);
    this.drawHitEffects(ctx, now);
    this.drawPointEffects(ctx, now);
    this.drawRevealBubbles(ctx, now);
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
      const fs = Math.max(13, Math.round(cs * 0.36));
      ctx.save();
      ctx.font = `bold ${fs}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const tw = ctx.measureText(e.text).width;
      const x = Math.min(Math.max(c.x, tw / 2 + 2), size - tw / 2 - 2);
      const y = Math.max(c.y - cs * 0.45 - t * cs * 0.8, fs * 0.6);
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,0.75)'; ctx.strokeText(e.text, x, y);
      ctx.fillStyle = '#feca57'; ctx.fillText(e.text, x, y);
      ctx.restore();
    }
  }

  drawPlayer(ctx, player, now) {
    const c = this.toCenter(this.piecePos(player, now)), cx = c.x, cy = c.y, cs = this.cellSize;
    const radius = cs * 0.3, color = this.colorOf(player.id);
    const isFocus = this.focusId !== null && player.id === this.focusId;
    ctx.fillStyle = 'rgba(0,0,0,0.5)'; ctx.beginPath(); ctx.arc(cx + 2, cy + 4, radius, 0, Math.PI * 2); ctx.fill();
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

  drawBullets(ctx, now) {
    const r = this.resolution;
    if (!r) return;
    const cs = this.cellSize, pad = this.padding;
    const s = Math.max(0, (now - r.t0) / GameRenderer.STEP_MS);
    const px = p => pad + p.x * cs + cs / 2, py = p => pad + p.y * cs + cs / 2;
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const tr of r.trails) {
      if (tr.points.length < 2) continue;
      const fade = s <= tr.realEnd ? 1 : 1 - (s - tr.realEnd) * GameRenderer.STEP_MS / GameRenderer.BULLET_FADE_MS;
      if (fade <= 0) continue;
      const head = this.trailPoint(tr, Math.min(s, tr.times[tr.times.length - 1]));
      ctx.globalAlpha = fade;
      ctx.lineWidth = 5;
      // 軌跡: 反射した後の区間はオレンジ
      for (let i = 0; i <= head.seg; i++) {
        const a = tr.points[i], b = i === head.seg ? head : tr.points[i + 1];
        ctx.strokeStyle = i >= tr.reflectAt ? 'rgba(255,166,87,0.6)' : 'rgba(255,71,87,0.6)';
        ctx.beginPath(); ctx.moveTo(px(a), py(a)); ctx.lineTo(px(b), py(b)); ctx.stroke();
      }
      const color = s >= tr.reflectAt ? '#ffa657' : '#ff4757';
      const bx = px(head), by = py(head);
      ctx.fillStyle = color; ctx.shadowColor = color; ctx.shadowBlur = 12;
      ctx.beginPath(); ctx.arc(bx, by, cs * 0.15, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(bx, by, cs * 0.08, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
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

  drawParticles(ctx, now) {
    const spread = Math.max(35, this.cellSize * 0.5);
    for (const p of this.particles) {
      const life = 1 - this.prog(p, now);
      if (life <= 0) continue;
      const c = this.toCenter(p.pos);
      ctx.globalAlpha = life; ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(c.x + p.vx * (1 - life) * spread, c.y + p.vy * (1 - life) * spread, p.size * life, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  drawGuardEffects(ctx, now) {
    const cs = this.cellSize;
    for (const e of this.effects) {
      if (e.type !== 'guard') continue;
      const player = this.game.players.get(e.id); if (!player) continue;
      const progress = this.prog(e, now);
      const c = this.toCenter(this.piecePos(player, now));
      const alpha = 1 - progress;
      ctx.strokeStyle = `rgba(46,213,115,${alpha})`; ctx.lineWidth = 3; ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const angle = (Math.PI * 2 / 6) * i - Math.PI / 2 + progress * Math.PI;
        const r = cs * 0.45 + progress * cs * 0.15;
        const x = c.x + Math.cos(angle) * r, y = c.y + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath(); ctx.stroke();
      ctx.fillStyle = `rgba(46,213,115,${0.15 * alpha})`; ctx.fill();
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
      ctx.strokeStyle = `rgba(255,165,2,${alpha})`; ctx.lineWidth = 2.5;
      for (let i = 0; i < 8; i++) {
        ctx.save(); ctx.rotate((Math.PI * 2 / 8) * i);
        ctx.beginPath(); ctx.moveTo(0, -cs * 0.35); ctx.lineTo(0, -cs * 0.55);
        ctx.lineTo(-cs * 0.1, -cs * 0.45); ctx.moveTo(0, -cs * 0.55); ctx.lineTo(cs * 0.1, -cs * 0.45);
        ctx.stroke(); ctx.restore();
      }
      ctx.restore();
      ctx.strokeStyle = `rgba(255,165,2,${0.4 * alpha})`; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(c.x, c.y, cs * 0.55 + progress * cs * 0.2, 0, Math.PI * 2); ctx.stroke();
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
      // 稲妻のようなエフェクト
      ctx.strokeStyle = `rgba(46,213,115,${alpha * 0.8})`;
      ctx.lineWidth = 2 + progress * 2;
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
      ctx.fillStyle = `rgba(46,213,115,${alpha * 0.3})`;
      ctx.beginPath(); ctx.arc(c.x, c.y, cs * 0.2 * scale, 0, Math.PI * 2); ctx.fill();
    }
  }

  drawDamageEffects(ctx, now) {
    const cs = this.cellSize;
    for (const e of this.effects) {
      if (e.type !== 'damage') continue;
      const player = this.game.players.get(e.id); if (!player) continue;
      const life = 1 - this.prog(e, now);
      const c = this.toCenter(this.piecePos(player, now));
      const flash = Math.sin(life * Math.PI * 4) * 0.5 + 0.5;
      ctx.fillStyle = `rgba(255,71,87,${life * flash * 0.8})`;
      ctx.beginPath(); ctx.arc(c.x, c.y, cs * 0.35, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgba(255,255,255,${life * flash * 0.6})`; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(c.x, c.y, cs * 0.35, 0, Math.PI * 2); ctx.stroke();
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
      // 文字（ヒット！ / ガード！ / はねかえし！ / ドカン！）。盤面の外にはみ出さないようにする
      const fontSize = Math.max(14, cs * (h.text.length > 4 ? 0.34 : 0.45) * Math.min(scale, 1.3));
      ctx.font = `bold ${fontSize}px sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const tw = ctx.measureText(h.text).width;
      const floatDistance = cs * 1.5 * (1 - life);
      const textX = Math.min(Math.max(c.x + h.offset.x * cs, tw / 2 + 2), size - tw / 2 - 2);
      const textY = Math.max(c.y - floatDistance + h.offset.y * cs, fontSize * 0.6);
      ctx.fillStyle = `rgba(${cr},${cg},${cb},${life * 0.3})`;
      ctx.beginPath(); ctx.arc(textX, textY, fontSize * 0.8, 0, Math.PI * 2); ctx.fill();
      ctx.save();
      ctx.fillStyle = `rgba(255,255,255,${life})`;
      ctx.shadowColor = `rgb(${cr},${cg},${cb})`; ctx.shadowBlur = 30;
      ctx.fillText(h.text, textX, textY);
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
    const fs = Math.max(12, Math.round(cs * 0.34));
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

GameRenderer.STEP_MS = 120;            // 弾が1マス進む時間
GameRenderer.RESOLUTION_TAIL_MS = 700; // 最後のステップから resolve までの時間
GameRenderer.BULLET_FADE_MS = 200;     // 弾が止まってから消えるまでの時間
GameRenderer.FX = { particle: 650, guard: 500, reflect: 500, charge: 500, damage: 400, hit: 680, points: 1100 };
GameRenderer.STAR_POP_MS = 300;        // 新しい ⭐ が出てくる時間
GameRenderer.ACTION_ICONS = { charge: '🔋', shoot: '🔫', guard: '🛡️', reflect: '🔁' };
GameRenderer.DIR_ARROWS = { up: '↑', down: '↓', left: '←', right: '→' };

if (typeof module !== 'undefined' && module.exports) module.exports = { GameRenderer };

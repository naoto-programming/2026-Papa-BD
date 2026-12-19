// ==================== レンダラー ====================
class GameRenderer {
  constructor(canvas, game) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.game = game;
    this.cellSize = 40;
    this.padding = 16;
    this.animating = false;
    this.animationPhase = 'idle';
    this.animationProgress = 0;
    this.currentResult = null;
    this.particles = [];
    this.playerPrevPos = new Map();
    this.guardEffects = new Map();
    this.reflectEffects = new Map();
    this.chargeEffects = new Map();
    this.bulletProgress = new Map();
    this.hitEffects = [];
    this.damageEffects = [];
    this.moveArrows = new Map();
    this.animatedImpacts = new Set(); // 新規追加
    this.lastFrameTime = performance.now(); // 新規追加
    this.resize();
  }
   resize() {
     const container = document.getElementById('game-container');
     const maxW = container.clientWidth - 16;
     const maxH = container.clientHeight - 16;
     this.cellSize = Math.min(Math.floor(maxW / this.game.mapSize), Math.floor(maxH / this.game.mapSize), 180);
     this.cellSize = Math.max(this.cellSize, 30);
    const size = this.cellSize * this.game.mapSize + this.padding * 2;
    this.canvas.width = size * window.devicePixelRatio;
    this.canvas.height = size * window.devicePixelRatio;
    this.canvas.style.width = size + 'px';
    this.canvas.style.height = size + 'px';
    this.ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
  }
  toCanvas(pos) { return { x: this.padding + pos.x * this.cellSize, y: this.padding + pos.y * this.cellSize }; }
  toCenter(pos) { const c = this.toCanvas(pos); return { x: c.x + this.cellSize / 2, y: c.y + this.cellSize / 2 }; }

  draw() {
    const ctx = this.ctx, cs = this.cellSize, pad = this.padding, ms = this.game.mapSize;
    const w = this.canvas.width / window.devicePixelRatio, h = this.canvas.height / window.devicePixelRatio;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#07070a'; ctx.fillRect(0, 0, w, h);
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
    this.drawParticles(ctx);
    this.drawGuardEffects(ctx);
    this.drawReflectEffects(ctx);
    this.drawChargeEffects(ctx);
    this.drawHitEffects(ctx);
    this.drawDamageEffects(ctx);
    if (this.animating && this.currentResult) { this.drawMoveArrows(ctx); this.drawAnimatedBullets(ctx); }
    for (const [id, player] of this.game.players) this.drawPlayer(ctx, player);
  }

  drawPlayer(ctx, player) {
    let pos = player.pos;
    if (this.animationPhase === 'movement' && this.playerPrevPos.has(player.id)) {
      const prev = this.playerPrevPos.get(player.id);
      const t = this.animationProgress;
      pos = { x: prev.x + (player.pos.x - prev.x) * t, y: prev.y + (player.pos.y - prev.y) * t };
    }
    const c = this.toCenter(pos), cx = c.x, cy = c.y, cs = this.cellSize;
    const radius = cs * 0.3, color = PLAYER_COLORS[parseInt(player.id.slice(1)) % PLAYER_COLORS.length];
    const isLocal = player.id === this.game.localPlayerId;
    const isHuman = this.game.humanPlayers.has(player.id);
    ctx.fillStyle = 'rgba(0,0,0,0.5)'; ctx.beginPath(); ctx.arc(cx + 2, cy + 4, radius, 0, Math.PI * 2); ctx.fill();
    if (isLocal) {
      const gr = radius + 8 + Math.sin(Date.now() / 200) * 4;
      ctx.strokeStyle = 'rgba(255,71,87,0.6)'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(cx, cy, gr, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,71,87,0.3)'; ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(cx, cy, gr + 4, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.beginPath(); ctx.arc(cx - radius * 0.25, cy - radius * 0.25, radius * 0.4, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = isLocal ? '#fff' : (isHuman ? 'rgba(255,255,255,0.7)' : 'rgba(255,255,255,0.4)'); ctx.lineWidth = isLocal ? 3 : 1.5;
    ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.stroke();
    const shortName = player.name.length > 3 ? player.name.slice(0, 3) : player.name;
    ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.max(9, cs * 0.22)}px sans-serif`; ctx.textAlign = 'center';
    ctx.fillText(shortName, cx, cy + radius + 11);
  }

  drawMoveArrows(ctx) {
    const cs = this.cellSize;
    for (const [id, move] of this.moveArrows) {
      const prev = this.playerPrevPos.get(id); if (!prev) continue;
      const c = this.toCenter(prev), cx = c.x, cy = c.y;
      const dir = typeof move === 'string' ? move : move.dir;
      const dist = typeof move === 'string' ? 1 : move.dist;
      const arrowLen = cs * 0.4 * dist; let dx = 0, dy = 0;
      switch (dir) { case 'up': dy = -arrowLen; break; case 'down': dy = arrowLen; break; case 'left': dx = -arrowLen; break; case 'right': dx = arrowLen; break; }
      const color = PLAYER_COLORS[parseInt(id.slice(1)) % PLAYER_COLORS.length];
      ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.globalAlpha = 0.7;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + dx, cy + dy); ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.moveTo(cx + dx, cy + dy);
      ctx.lineTo(cx + dx - dy * 0.3 - dx * 0.15, cy + dy + dx * 0.3 - dy * 0.15);
      ctx.lineTo(cx + dx + dy * 0.3 - dx * 0.15, cy + dy - dx * 0.3 - dy * 0.15);
      ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
    }
  }

  drawAnimatedBullets(ctx) {
    const cs = this.cellSize;
    for (const trail of this.currentResult.bulletTrails) {
      const path = trail.path; if (path.length < 2) continue;
      const key = trail.bulletId; // bulletIdを使用
      const progress = this.bulletProgress.get(key) || 0;
      const segIdx = Math.min(Math.floor(progress), path.length - 2);
      const segProg = progress - segIdx;
      if (segIdx >= path.length - 1) continue;
      const from = path[segIdx], to = path[segIdx + 1];
      const bx = this.padding + (from.x + (to.x - from.x) * segProg) * cs + cs / 2;
      const by = this.padding + (from.y + (to.y - from.y) * segProg) * cs + cs / 2;
      ctx.strokeStyle = trail.isReflected ? 'rgba(255,166,87,0.6)' : 'rgba(255,71,87,0.6)'; // 不透明度を0.6に
      ctx.lineWidth = 5; // 線幅を5に
      ctx.beginPath();
      ctx.moveTo(this.padding + path[0].x * cs + cs / 2, this.padding + path[0].y * cs + cs / 2);
      for (let i = 1; i <= segIdx + 1; i++) ctx.lineTo(this.padding + path[i].x * cs + cs / 2, this.padding + path[i].y * cs + cs / 2);
      ctx.stroke();
      const color = trail.isReflected ? '#ffa657' : '#ff4757';
      ctx.fillStyle = color; ctx.shadowColor = color; ctx.shadowBlur = 12;
      ctx.beginPath(); ctx.arc(bx, by, cs * 0.15, 0, Math.PI * 2); ctx.fill(); // 半径を0.15に
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(bx, by, cs * 0.08, 0, Math.PI * 2); ctx.fill(); // 半径を0.08に
    }
  }

  drawParticles(ctx) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i]; p.life -= 0.025;
      if (p.life <= 0) { this.particles.splice(i, 1); continue; }
      const c = this.toCenter(p.pos);
      ctx.globalAlpha = p.life; ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(c.x + p.vx * (1 - p.life) * 35, c.y + p.vy * (1 - p.life) * 35, p.size * p.life, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  drawGuardEffects(ctx) {
    for (const [id, progress] of this.guardEffects) {
      const player = this.game.players.get(id); if (!player) continue;
      const c = this.toCenter(player.pos), cs = this.cellSize;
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

  drawReflectEffects(ctx) {
    for (const [id, progress] of this.reflectEffects) {
      const player = this.game.players.get(id); if (!player) continue;
      const c = this.toCenter(player.pos), cs = this.cellSize;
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

  // チャージエフェクトの描画関数
  drawChargeEffects(ctx) {
    for (const [id, progress] of this.chargeEffects) {
      const player = this.game.players.get(id);
      if (!player) continue;

      const c = this.toCenter(player.pos);
      const cs = this.cellSize;
      const alpha = Math.sin(progress * Math.PI); // 0 -> 1 -> 0
      const scale = 0.5 + progress * 0.5; // 0.5 -> 1.0

      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.scale(scale, scale);
      ctx.rotate(progress * Math.PI * 2); // 回転

      // 稲妻のようなエフェクト
      ctx.strokeStyle = `rgba(46,213,115,${alpha * 0.8})`; // 緑色
      ctx.lineWidth = 2 + progress * 2;
      ctx.lineCap = 'round';

      for (let i = 0; i < 4; i++) {
        ctx.beginPath();
        const startAngle = (Math.PI / 2) * i + progress * Math.PI;
        const endAngle = startAngle + Math.PI / 4;
        const r1 = cs * 0.3;
        const r2 = cs * 0.45;

        ctx.moveTo(Math.cos(startAngle) * r1, Math.sin(startAngle) * r1);
        ctx.lineTo(Math.cos(startAngle + Math.PI / 8) * r2, Math.sin(startAngle + Math.PI / 8) * r2);
        ctx.lineTo(Math.cos(endAngle) * r1, Math.sin(endAngle) * r1);
        ctx.stroke();
      }

      ctx.restore();

      // 中央の光る円
      ctx.fillStyle = `rgba(46,213,115,${alpha * 0.3})`;
      ctx.beginPath();
      ctx.arc(c.x, c.y, cs * 0.2 * scale, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawHitEffects(ctx) {
    for (let i = this.hitEffects.length - 1; i >= 0; i--) {
      const h = this.hitEffects[i]; h.life -= 0.025;
      if (h.life <= 0) { this.hitEffects.splice(i, 1); continue; }
      const c = this.toCenter(h.pos), cs = this.cellSize;
      
      // バウンス効果を追加
      const bounce = Math.sin(h.life * Math.PI * 4) * 0.1;
      const scale = 1 + (1 - h.life) * 0.8 + bounce;
      
      // 拡大する円（より大きく）
      ctx.strokeStyle = `rgba(255,71,87,${h.life})`; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(c.x, c.y, (cs * 0.3 + (1 - h.life) * cs * 0.9) * scale, 0, Math.PI * 2); ctx.stroke();
      
      // 2つ目の円（遅れて表示）
      if (h.life < 0.8) {
        ctx.strokeStyle = `rgba(255,165,2,${h.life * 0.7})`; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(c.x, c.y, (cs * 0.2 + (0.8 - h.life) * cs * 0.7) * scale, 0, Math.PI * 2); ctx.stroke();
      }
      
      // 爆発パーティクル（より多く、より大きく）
      ctx.fillStyle = `rgba(255,255,255,${h.life})`;
      for (let j = 0; j < 16; j++) {
        const angle = (Math.PI * 2 / 16) * j + h.life * Math.PI * 3;
        const dist = cs * 0.2 + (1 - h.life) * cs * 0.7;
        const size = 4 * h.life * scale;
        ctx.beginPath(); ctx.arc(c.x + Math.cos(angle) * dist, c.y + Math.sin(angle) * dist, size, 0, Math.PI * 2); ctx.fill();
      }
      
      // 十字マーク（より大きく）
      ctx.strokeStyle = `rgba(255,71,87,${h.life * 0.8})`; ctx.lineWidth = 4;
      const crossSize = cs * 0.4 * (1 - h.life) * scale;
      ctx.beginPath(); ctx.moveTo(c.x - crossSize, c.y - crossSize); ctx.lineTo(c.x + crossSize, c.y + crossSize); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(c.x + crossSize, c.y - crossSize); ctx.lineTo(c.x - crossSize, c.y + crossSize); ctx.stroke();

      // テキスト表示（命中/ガード/リフレクト）- より大きく、より目立つ
      if (h.text) {
        const floatDistance = cs * 1.5 * (1 - h.life);
        const offsetX = h.textOffset ? h.textOffset.x : 0;
        const offsetY = h.textOffset ? h.textOffset.y : 0;
        const textX = c.x + offsetX;
        const textY = c.y - floatDistance + offsetY;
        const fontSize = cs * 0.5 * scale;
        ctx.font = `bold ${fontSize}px sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = `rgba(255,255,255,${h.life})`;
        ctx.shadowColor = h.textColor || '#ff4757';
        ctx.shadowBlur = 30;
        ctx.fillText(h.text, textX, textY);
        ctx.shadowBlur = 0;
        
        // テキストの背景光
        ctx.fillStyle = `rgba(${h.textColor === '#2ed573' ? '46,213,115' : h.textColor === '#ffa502' ? '255,165,2' : '255,71,87'},${h.life * 0.3})`;
        ctx.beginPath(); ctx.arc(textX, textY, fontSize * 0.8, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  drawDamageEffects(ctx) {
    const cs = this.cellSize;
    for (let i = this.damageEffects.length - 1; i >= 0; i--) {
      const d = this.damageEffects[i];
      d.life -= 0.05;
      if (d.life <= 0) {
        this.damageEffects.splice(i, 1);
        continue;
      }
      const player = this.game.players.get(d.playerId);
      if (!player) continue;
      const c = this.toCenter(player.pos);
      const flashIntensity = Math.sin(d.life * Math.PI * 4) * 0.5 + 0.5;
      ctx.fillStyle = `rgba(255, 71, 87, ${d.life * flashIntensity * 0.8})`;
      ctx.beginPath();
      ctx.arc(c.x, c.y, cs * 0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(255, 255, 255, ${d.life * flashIntensity * 0.6})`;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(c.x, c.y, cs * 0.35, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  addParticles(pos, color, count = 10) {
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 / count) * i + Math.random() * 0.8;
      this.particles.push({ pos: { ...pos }, vx: Math.cos(angle), vy: Math.sin(angle), color, size: 3 + Math.random() * 4, life: 1 });
    }
  }

  startAnimation(result) {
    this.currentResult = result; this.animating = true; this.animationPhase = 'idle'; this.animationProgress = 0;
    this.bulletProgress.clear(); this.chargeEffects.clear();
    this.hitEffects = []; this.damageEffects = []; this.moveArrows.clear();
    this.animatedImpacts.clear(); // 新規追加
    this.playerPrevPos.clear();
    for (const [id, player] of this.game.players) this.playerPrevPos.set(id, { ...player.pos });
    for (const trail of result.bulletTrails) { const key = trail.bulletId; this.bulletProgress.set(key, 0); } // bulletIdで管理
    for (const [id, dir] of result.autoMoves) this.moveArrows.set(id, dir);
    this.hitTextOffsets = new Map();
    this.lastFrameTime = performance.now(); // 新規追加
    this.runAnimationSequence(result);
  }

  runAnimationSequence(result) {
    const phases = [
        { name: 'movement', duration: 400 },
        { name: 'charge_animation', duration: 500 },
        { name: 'bullet_impacts', duration: 1000 }
    ];
    let phaseIdx = 0;
    const guardReflectEffectDuration = 500; // ガード/リフレクトエフェクトの持続時間

    const runPhase = () => {
      if (phaseIdx >= phases.length) { this.animating = false; this.draw(); return; }
      const phase = phases[phaseIdx]; this.animationPhase = phase.name; this.animationProgress = 0;
      const startTime = performance.now();
      const animate = (now) => {
        const elapsed = now - startTime;
        this.lastFrameTime = now;

        // 独立して進行するエフェクトの更新
        // Mapを直接イテレートして削除すると問題があるため、一度配列に変換して処理
        const currentGuardEffects = Array.from(this.guardEffects.entries());
        for (const [id, progress] of currentGuardEffects) {
            const newProgress = progress + deltaTime / guardReflectEffectDuration;
            if (newProgress >= 1) this.guardEffects.delete(id);
            else this.guardEffects.set(id, newProgress);
        }
        const currentReflectEffects = Array.from(this.reflectEffects.entries());
        for (const [id, progress] of currentReflectEffects) {
            const newProgress = progress + deltaTime / guardReflectEffectDuration;
            if (newProgress >= 1) this.reflectEffects.delete(id);
            else this.reflectEffects.set(id, newProgress);
        }


        // フェーズごとの処理
        if (phase.name === 'charge_animation') {
          for (const id of result.charges) {
            this.chargeEffects.set(id, this.animationProgress);
          }
        } else if (phase.name === 'bullet_impacts') {
          for (const trail of result.bulletTrails) {
            const bulletKey = trail.bulletId;
            // フェーズの進行度に合わせて銃弾のパスをアニメーション
            const targetProgress = (trail.path.length - 1) * this.animationProgress;
            this.bulletProgress.set(bulletKey, targetProgress);

            // 銃弾の現在のグリッド位置を特定
            const currentSegIdx = Math.floor(targetProgress);
            // pathの範囲を超えないようにMath.minを使用
            const currentBulletGridPos = trail.path[Math.min(currentSegIdx, trail.path.length - 1)];

            // 衝突判定とエフェクトのトリガー
            for (const hit of result.hits) {
                // このヒットイベントが現在の銃弾によるものか、かつターゲットプレイヤーが存在するか
                const targetPlayer = this.game.players.get(hit.targetId);
                if (hit.bulletId === bulletKey && targetPlayer &&
                    currentBulletGridPos.x === targetPlayer.pos.x &&
                    currentBulletGridPos.y === targetPlayer.pos.y) {

                    const impactKey = bulletKey + '_' + hit.targetId;
                    if (!this.animatedImpacts.has(impactKey)) {
                        this.animatedImpacts.add(impactKey);

                        // テキストオフセットの計算 (既存ロジックを流用)
                        const posKey = targetPlayer.pos.x + ',' + targetPlayer.pos.y;
                        const offsetCount = (this.hitTextOffsets.get(posKey) || 0);
                        this.hitTextOffsets.set(posKey, offsetCount + 1);
                        const offsetX = (offsetCount % 3 - 1) * this.cellSize * 0.4;
                        const offsetY = Math.floor(offsetCount / 3) * -this.cellSize * 0.5;

                        if (hit.blocked) {
                            this.guardEffects.set(hit.targetId, 0); // ガードアニメーション開始
                            this.hitEffects.push({ pos: { ...targetPlayer.pos }, life: 1, text: 'GUARD!', textColor: '#2ed573', textOffset: { x: offsetX, y: offsetY } });
                            this.addParticles(targetPlayer.pos, '#2ed573', 10);
                        } else if (hit.isReflected) {
                            this.reflectEffects.set(hit.targetId, 0); // リフレクトアニメーション開始
                            this.hitEffects.push({ pos: { ...targetPlayer.pos }, life: 1, text: 'REFLECT!', textColor: '#ffa502', textOffset: { x: offsetX, y: offsetY } });
                            this.addParticles(targetPlayer.pos, '#ffa502', 10);
                        } else {
                            this.hitEffects.push({ pos: { ...targetPlayer.pos }, life: 1, text: 'HIT!', textColor: '#ff4757', textOffset: { x: offsetX, y: offsetY } });
                            this.addParticles(targetPlayer.pos, '#ff4757', 14);
                            this.damageEffects.push({ playerId: hit.targetId, life: 1 });
                        }
                    }
                }
            }
          }
        }
        this.draw();
        if (this.animationProgress < 1) requestAnimationFrame(animate);
        else { phaseIdx++; setTimeout(runPhase, 200); }
      };
      requestAnimationFrame(animate);
    };
    runPhase();
  }
}

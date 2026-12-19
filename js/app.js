// ==================== メインアプリケーション ====================
// 1台の端末を順番に回して遊ぶ。ターンは async 関数で直列に進むので、
// 1ターンが二重に処理されることはない。

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 6;
const COVER_GUARD_MS = 400; // 目隠し画面のボタンは表示直後のこの時間は反応しない（2度押し対策）
const ACTION_LABELS = { charge: 'チャージ', shoot: '射撃', guard: 'ガード', reflect: 'リフレクト' };
const DIR_LABELS = { up: '上', down: '下', left: '左', right: '右' };
const LOG_LIMIT = 200;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const playerColor = (id) => PLAYER_COLORS[parseInt(id.slice(1), 10) % PLAYER_COLORS.length];
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

class GameApp {
  constructor() {
    this.game = new GameManager();
    this.canvas = document.getElementById('game-canvas');
    this.renderer = new GameRenderer(this.canvas, this.game);
    this.inGame = false;
    this.gameToken = 0;
    this.lastSetup = null;
    this.timeLimit = 0;
    this.turnNumber = 1;
    this.timerId = null;
    this.currentChoice = null;
    this.coverPromise = null;
    this.noticeTimer = null;
    this.historyTrap = false;
    this.setupEventListeners();
    this.addPlayerRow('human');
    this.addPlayerRow('human');
    this.renderer.start();
  }

  setupEventListeners() {
    document.getElementById('add-player-btn').addEventListener('click', () => this.addPlayerRow('human'));
    document.getElementById('start-btn').addEventListener('click', () => this.startGame(this.readSetup()));
    document.getElementById('replay-btn').addEventListener('click', () => this.startGame(this.lastSetup));
    document.getElementById('back-to-setup-btn').addEventListener('click', () => {
      document.getElementById('result-overlay').classList.add('hidden');
      document.getElementById('setup-overlay').classList.remove('hidden');
    });
    document.querySelectorAll('.action-btn').forEach((btn) => btn.addEventListener('click', () => this.onActionButton(btn.dataset.action)));
    document.querySelectorAll('.dir-btn').forEach((btn) => btn.addEventListener('click', () => this.onDirButton(btn.dataset.dir)));
    window.addEventListener('resize', () => this.renderer.resize());
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => this.renderer.resize()).observe(document.getElementById('game-container'));
    }
    // iPad の Safari は beforeunload に対応していないので、「戻る」操作は履歴を1つ積んで受け止める
    window.addEventListener('popstate', () => {
      this.historyTrap = false;
      if (!this.inGame) return;
      if (confirm('対戦をやめて前のページに戻りますか？')) {
        this.inGame = false;
        history.back();
      } else {
        history.pushState({ gridBattle: true }, '');
        this.historyTrap = true;
      }
    });
    // 対戦中にページを離れようとしたら確認を出す（引っぱって再読み込み・スワイプで戻る対策）
    window.addEventListener('beforeunload', (e) => {
      if (!this.inGame) return;
      e.preventDefault();
      e.returnValue = '';
    });
  }

  // ==================== 開始画面 ====================
  defaultName(type, index) { return type === 'cpu' ? `CPU${index + 1}` : `プレイヤー${index + 1}`; }

  addPlayerRow(type) {
    const rows = document.getElementById('player-rows');
    if (rows.children.length >= MAX_PLAYERS) return;
    const row = el('div', 'player-row');
    const dot = el('span', 'player-row-color');
    const input = el('input', 'player-name');
    input.type = 'text';
    input.maxLength = 8;
    const typeBtn = el('button', 'player-type');
    typeBtn.type = 'button';
    const setType = (t) => { typeBtn.dataset.type = t; typeBtn.textContent = t === 'cpu' ? 'CPU' : '人'; };
    setType(type);
    typeBtn.addEventListener('click', () => { setType(typeBtn.dataset.type === 'cpu' ? 'human' : 'cpu'); this.refreshSetupControls(); });
    const remove = el('button', 'remove-player', '✕');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'このプレイヤーを削除');
    remove.addEventListener('click', () => {
      if (rows.children.length <= MIN_PLAYERS) return;
      row.remove();
      this.refreshSetupControls();
    });
    row.append(dot, input, typeBtn, remove);
    rows.appendChild(row);
    this.refreshSetupControls();
  }

  refreshSetupControls() {
    const rows = [...document.querySelectorAll('#player-rows .player-row')];
    const types = rows.map((r) => r.querySelector('.player-type').dataset.type);
    rows.forEach((row, i) => {
      row.querySelector('.player-row-color').style.background = PLAYER_COLORS[i % PLAYER_COLORS.length];
      row.querySelector('.player-name').placeholder = this.defaultName(types[i], i);
      row.querySelector('.remove-player').style.visibility = rows.length > MIN_PLAYERS ? 'visible' : 'hidden';
    });
    document.getElementById('add-player-btn').disabled = rows.length >= MAX_PLAYERS;
    document.getElementById('start-btn').disabled = rows.length < MIN_PLAYERS || !types.includes('human');
    document.getElementById('cpu-difficulty-label').style.display = types.includes('cpu') ? '' : 'none';
  }

  readSetup() {
    const rows = [...document.querySelectorAll('#player-rows .player-row')];
    const defs = rows.map((row, i) => {
      const isCPU = row.querySelector('.player-type').dataset.type === 'cpu';
      const name = row.querySelector('.player-name').value.trim() || this.defaultName(isCPU ? 'cpu' : 'human', i);
      return { name, isCPU };
    });
    const num = (id) => parseInt(document.getElementById(id).value, 10);
    return {
      defs,
      settings: { mapSize: num('map-size'), maxTurns: num('max-turns'), timeLimit: num('time-limit'), difficulty: document.getElementById('cpu-difficulty').value },
    };
  }

  startGame(setup) {
    if (!setup) return;
    this.lastSetup = setup;
    const { defs, settings } = setup;
    document.getElementById('setup-overlay').classList.add('hidden');
    document.getElementById('result-overlay').classList.add('hidden');
    this.game.setupGame(defs, settings.mapSize, { difficulty: settings.difficulty, maxTurns: settings.maxTurns });
    this.timeLimit = settings.timeLimit;
    const timerEl = document.getElementById('timer');
    timerEl.classList.toggle('no-limit', this.timeLimit === 0);
    timerEl.textContent = this.timeLimit.toFixed(1);
    document.getElementById('log-panel').replaceChildren();
    document.getElementById('chooser-name').textContent = '';
    document.getElementById('cover').classList.add('hidden');
    this.renderer.focusId = null;
    this.renderer.resize();
    this.setActionsEnabled(false);
    this.updatePlayerInfo();
    this.inGame = true;
    if (!this.historyTrap) {
      history.pushState({ gridBattle: true }, '');
      this.historyTrap = true;
    }
    const token = ++this.gameToken;
    this.runGame(token).catch((e) => console.error(e));
  }

  // ==================== ターン進行 ====================
  async runGame(token) {
    while (token === this.gameToken && this.game.currentTurn < this.game.maxTurns) await this.playTurn();
    if (token === this.gameToken) this.showResults();
  }

  async playTurn() {
    const g = this.game;
    const n = g.currentTurn + 1;
    this.turnNumber = n;
    document.getElementById('turn-info').textContent = `ターン ${n} / ${g.maxTurns}`;
    this.log(`--- ターン ${n} ---`, 'system');
    this.showTurnBanner(n);
    await sleep(400);

    // 移動（1回だけ）
    this.setPhase('移動中', '#70a1ff');
    const prev = new Map([...g.players].map(([id, p]) => [id, { ...p.pos }]));
    const moves = g.computeAutoMoves();
    g.applyMoves(moves);
    await this.renderer.playMove(prev, moves);

    // 選ぶ人・自動で決まる人を分ける
    const actions = new Map();
    const choosers = [];
    const unaligned = [];
    const noMp = [];
    for (const [id, p] of g.players) {
      if (p.isCPU) { actions.set(id, g.getCPUAction(id)); continue; }
      if (g.needsChoice(id)) { choosers.push(id); continue; }
      actions.set(id, { type: 'charge' });
      (g.getAlignedOpponents(id).length === 0 ? unaligned : noMp).push(p.name);
    }
    const notes = [];
    if (unaligned.length) notes.push(`${unaligned.join('・')} は誰とも一直線にいないので自動チャージ`);
    if (noMp.length) notes.push(`${noMp.join('・')} は MP がないので自動チャージ`);
    if (notes.length) {
      this.showNotice(notes.join(' / '));
      notes.forEach((t) => this.log(t, 'charge'));
    }

    // 選ぶ人に順番に端末を回す
    for (let i = 0; i < choosers.length; i++) {
      const next = i + 1 < choosers.length ? g.players.get(choosers[i + 1]) : null;
      actions.set(choosers[i], await this.askPlayer(choosers[i], next, i === 0));
    }
    if (choosers.length) await this.coverPromise; // 「結果を見る」を待つ

    // 公開と解決
    this.renderer.focusId = null;
    document.getElementById('chooser-name').textContent = '';
    this.setPhase('結果発表', '#ffa502');
    const result = g.resolveTurn(actions);
    for (const [id, a] of result.actions) this.log(`${g.players.get(id).name}: ${this.actionName(a)}`, 'move');
    await this.renderer.showReveal(result.actions);
    await this.renderer.playResolution(result);
    this.logResult(result);
    this.updatePlayerInfo();
  }

  // 1人分の選択。最初の人は「○○ の番」を出してから、2人目以降は前の人が出した目隠し画面を待ってから選ぶ。
  async askPlayer(id, next, isFirst) {
    const p = this.game.players.get(id);
    if (isFirst) this.coverPromise = this.showCover(`${p.name} の番`, '他の人は見ないでね', '準備OK', p);
    await this.coverPromise;
    const action = await this.choose(id);
    this.coverPromise = next
      ? this.showCover(`次は ${next.name} の番`, `決定しました。${next.name} に渡してね`, '準備OK', next)
      : this.showCover('全員そろいました', 'みんなで画面を見よう', '結果を見る', null);
    return action;
  }

  // 目隠し画面を出し、ボタンが押されたら消して resolve する
  showCover(title, sub, label, player) {
    const cover = document.getElementById('cover');
    const btn = document.getElementById('cover-btn');
    const color = player ? playerColor(player.id) : '#70a1ff';
    document.getElementById('cover-title').textContent = title;
    document.getElementById('cover-sub').textContent = sub;
    btn.textContent = label;
    btn.style.background = color;
    cover.style.borderTopColor = color;
    cover.classList.remove('hidden');
    this.setActionsEnabled(false);
    this.renderer.focusId = player ? player.id : null;
    this.setPhase(player ? `${player.name} に渡してね` : '結果発表の準備OK？', color);
    const shownAt = performance.now();
    btn.classList.add('wait');
    setTimeout(() => btn.classList.remove('wait'), COVER_GUARD_MS);
    return new Promise((resolve) => {
      const onTap = () => {
        if (performance.now() - shownAt < COVER_GUARD_MS) return;
        btn.removeEventListener('click', onTap);
        cover.classList.add('hidden');
        resolve();
      };
      btn.addEventListener('click', onTap);
    });
  }

  // 選択画面を出し、行動が決まったら（または時間切れで）1回だけ resolve する
  choose(id) {
    const g = this.game;
    const p = g.players.get(id);
    const color = playerColor(id);
    this.renderer.focusId = id;
    this.setPhase(`${p.name} が選んでいます`, color);
    const nameEl = document.getElementById('chooser-name');
    nameEl.textContent = p.name;
    nameEl.style.color = color;
    document.getElementById('mp-display').textContent = `${p.mp}/10`;
    document.getElementById('st-display').textContent = `${p.stamina}/10`;
    document.querySelectorAll('.action-btn').forEach((btn) => {
      const cost = ACTION_COSTS[btn.dataset.action];
      btn.classList.toggle('cannot-afford', p.mp < cost.mp || p.stamina < cost.st);
    });
    const targets = new Set(g.getAlignedOpponents(id).map((o) => o.dir));
    document.querySelectorAll('.dir-btn').forEach((btn) => btn.classList.toggle('has-target', targets.has(btn.dataset.dir)));
    // 「準備OK」の2度押しが下の行動ボタンに当たらないよう、少し待ってから押せるようにする
    this.setActionsEnabled(false);
    return new Promise((resolve) => {
      let settled = false;
      const enableTimer = setTimeout(() => { if (!settled) this.setActionsEnabled(true); }, COVER_GUARD_MS);
      const finish = (action, timedOut) => {
        if (settled) return;
        settled = true;
        clearTimeout(enableTimer);
        this.stopTimer();
        this.currentChoice = null;
        this.setActionsEnabled(false);
        if (timedOut) this.log(`${p.name}: 時間切れでチャージ`, 'system');
        resolve(action);
      };
      this.currentChoice = { playerId: id, finish, selected: null };
      if (this.timeLimit > 0) this.startTimer(this.timeLimit, () => finish({ type: 'charge' }, true));
    });
  }

  onActionButton(action) {
    const c = this.currentChoice;
    if (!c) return;
    const p = this.game.players.get(c.playerId);
    const cost = ACTION_COSTS[action];
    if (p.mp < cost.mp || p.stamina < cost.st) {
      const msg = p.mp < cost.mp ? `MPが${cost.mp - p.mp}足りないので使えません` : `STが${cost.st - p.stamina}足りないので使えません`;
      document.getElementById('error-text').textContent = msg;
      document.getElementById('error-message').classList.remove('hidden');
      return;
    }
    if (action === 'shoot') {
      c.selected = 'shoot';
      document.querySelectorAll('.action-btn').forEach((btn) => btn.classList.toggle('selected', btn.dataset.action === 'shoot'));
      document.getElementById('direction-pad').classList.add('show');
      return;
    }
    c.finish({ type: action }, false);
  }

  onDirButton(dir) {
    const c = this.currentChoice;
    if (!c || c.selected !== 'shoot') return;
    c.finish({ type: 'shoot', direction: dir }, false);
  }

  setActionsEnabled(enabled) {
    document.querySelectorAll('.action-btn, .dir-btn').forEach((btn) => { btn.disabled = !enabled; btn.classList.remove('selected'); });
    if (!enabled) document.getElementById('direction-pad').classList.remove('show');
  }

  // ==================== 制限時間 ====================
  startTimer(seconds, onExpire) {
    this.stopTimer();
    const timerEl = document.getElementById('timer');
    const end = performance.now() + seconds * 1000;
    const tick = () => {
      const left = Math.max(0, end - performance.now()) / 1000;
      timerEl.textContent = left.toFixed(1);
      timerEl.classList.toggle('urgent', left <= 3);
      if (left <= 0) {
        this.timerId = null;
        timerEl.classList.remove('urgent');
        onExpire();
        return;
      }
      this.timerId = requestAnimationFrame(tick);
    };
    this.timerId = requestAnimationFrame(tick);
  }

  stopTimer() {
    if (this.timerId) cancelAnimationFrame(this.timerId);
    this.timerId = null;
    const timerEl = document.getElementById('timer');
    timerEl.classList.remove('urgent');
    timerEl.textContent = this.timeLimit.toFixed(1);
  }

  // ==================== 表示 ====================
  setPhase(text, color) {
    document.getElementById('phase-text').textContent = text;
    document.getElementById('phase-display-large').style.borderColor = color;
  }

  showTurnBanner(n) {
    const notif = document.getElementById('turn-notification');
    notif.textContent = `ターン ${n}`;
    notif.classList.add('show');
    setTimeout(() => notif.classList.remove('show'), 700);
  }

  showNotice(text) {
    const notice = document.getElementById('notice');
    notice.textContent = text;
    notice.classList.add('show');
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => notice.classList.remove('show'), 2500);
  }

  updatePlayerInfo() {
    const panel = document.getElementById('players-info');
    panel.replaceChildren();
    for (const [id, p] of this.game.players) {
      const item = el('div', 'player-info-item');
      const nameRow = el('div', 'player-info-name');
      const dot = el('div', 'player-info-color');
      dot.style.background = playerColor(id);
      nameRow.append(dot, el('span', '', p.name + (p.isCPU ? ' 🤖' : '')));
      const stats = el('div', 'player-info-stats');
      for (const [cls, icon, word, value] of [['mp', '⚡', 'MP', `${p.mp}/10`], ['st', '🔥', 'ST', `${p.stamina}/10`], ['score', '★', 'スコア', String(p.score)]]) {
        const line = el('div', `stat-line ${cls}`);
        const label = el('span', 'stat-label');
        label.append(el('span', '', icon), el('span', 'stat-word', ` ${word}`));
        line.append(label, el('span', 'stat-value', value));
        stats.append(line);
      }
      item.append(nameRow, stats);
      panel.append(item);
    }
  }

  actionName(action) {
    let name = ACTION_LABELS[action.type] || action.type;
    if (action.direction) name += `(${DIR_LABELS[action.direction]})`;
    return name;
  }

  logResult(result) {
    const name = (id) => this.game.players.get(id).name;
    for (const h of result.hits) {
      if (h.kind === 'blocked') this.log(`🛡️ ${name(h.targetId)} が ${name(h.shooterId)} の弾をガード！`, 'block');
      else if (h.kind === 'reflect') this.log(`🔁 ${name(h.targetId)} が ${name(h.shooterId)} の弾をリフレクト！`, 'reflect');
      else if (h.byReflection) this.log(`💥 ${name(h.shooterId)} が跳ね返した弾が ${name(h.targetId)} に命中！`, 'hit');
      else this.log(`💥 ${name(h.shooterId)} が ${name(h.targetId)} に命中！`, 'hit');
    }
    for (let i = 0; i < result.clashes.length; i++) this.log('⚡ 弾どうしがぶつかって相殺！', 'system');
  }

  showResults() {
    this.inGame = false;
    this.renderer.focusId = null;
    this.setPhase('試合終了', '#ff4757');
    const list = document.getElementById('result-list');
    list.replaceChildren();
    const medals = ['🥇', '🥈', '🥉'];
    for (const { player, rank } of this.game.getRankings()) {
      const row = el('div', 'result-row');
      row.append(
        el('span', 'result-rank', rank <= 3 ? medals[rank - 1] : `${rank}位`),
        el('span', 'result-name', player.name),
        el('span', 'result-stats', `得点:${player.score} | 被弾:${player.hitCount} | 発射:${player.shotCount}`),
      );
      list.append(row);
    }
    document.getElementById('result-overlay').classList.remove('hidden');
  }

  log(msg, type = '') {
    const panel = document.getElementById('log-panel');
    const entry = el('div', 'log-entry' + (type ? ' log-' + type : ''), `[T${this.turnNumber}] ${msg}`);
    panel.appendChild(entry);
    panel.scrollTop = panel.scrollHeight;
    while (panel.children.length > LOG_LIMIT) panel.removeChild(panel.firstChild);
  }
}

window.addEventListener('DOMContentLoaded', () => { new GameApp(); });

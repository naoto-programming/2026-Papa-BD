// ==================== メインアプリケーション ====================
// 1台の端末を順番に回して遊ぶパーティゲーム。ターンは async 関数で直列に進むので、
// 1ターンが二重に処理されることはない。

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 6;
const COVER_GUARD_MS = 400; // 目隠し画面・ボーナス発表のボタンは表示直後のこの時間は反応しない（2度押し対策）
const ACTION_LABELS = { charge: 'ためる', shoot: 'うつ', pierce: 'つらぬく', guard: 'まもる', reflect: 'はねかえす', star: 'ほしに かえる' };
// まもるは のこりの数を書く（選ぶときは その人の数。Stage.guardNote）。⭐ に かえるは そのターンの 倍率（Stage.starNote）。
// うつは 当てたら たまが もどる（2026-12-24。Stage.shootNote）
const ACTION_NOTES = { charge: 'たま +1', shoot: Stage.shootNote(ACTION_COSTS.shoot, SHOT_HIT_AMMO), pierce: 'たま 2こ', guard: Stage.guardLeftText(MAX_GUARD_STREAK), reflect: 'たま 2こ', star: Stage.starNote(1) };
// ラストスパートの わざ パワーアップ（ボタン・カード・あそびかた・ログ。うつは 当てたら ⭐ と たま+1）
const spurtPowers = () => Stage.powerUps(SPURT_BONUS, SHOT_HIT_AMMO);
const REASON_NOTES = { ammo: 'たまが たりない', tired: 'つづけて 2かいまで' };
// だれとも ならんでいない ターン（みんなの前で えらぶ）に 出す ボタン。ほかの ターンは ⭐ 以外の 5つ
const CALM_ACTIONS = ['charge', 'star'];
// ねらう わざ（ねらえる相手が 2人以上なら「だれを ねらう？」）
const AIM_ICONS = { shoot: '🔫', pierce: '⚡' };
const GIMMICK_STORE = 'gridBattle.gimmicks'; // ギミックの オン・オフを おぼえておく場所（localStorage）
const DIR_LABELS = { up: 'うえ', down: 'した', left: 'ひだり', right: 'みぎ' };
const DIR_ARROWS = { up: '↑', down: '↓', left: '←', right: '→' };
const LOG_LIMIT = 200;

const playerColor = (id) => PLAYER_COLORS[parseInt(id.slice(1), 10) % PLAYER_COLORS.length];
const ammoText = (n) => '●'.repeat(n) + '○'.repeat(Math.max(0, MAX_AMMO - n));
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
// のこりの まもる「あと N かい」。せまい ところ（スマホ・縦持ちの一覧）では「あと」「かい」を CSS で かくして 数だけ
const guardParts = (left) => [el('span', 'gw', 'あと '), document.createTextNode(String(left)), el('span', 'gw', 'かい')];
// ラストスパートの まもるボタンの すみの 小さな札（あと N かい）。ボタンが せまいと「かい」を CSS で かくす（index.html）
function guardSub(left) {
  const sub = el('span', 'note-sub', 'あと ');
  sub.append(String(left), el('span', 'gw', 'かい'));
  return sub;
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
    this.stage = new Stage(document.getElementById('stage'), document.getElementById('confetti'));
    this.shownScores = new Map(); // 左の一覧に出している ⭐（変わった人のチップを ぽよんと させるため）
    this.shownRanks = new Map();  // 左の一覧に出している順位（変わった札を ぽんと させるため）
    this.historyTrap = false;
    this.bonusStep = null;
    this.finalShownAt = 0;      // 順位が出た時刻（「けっかを 見る」の2度押し対策）
    this.padShownAt = 0;        // 「だれを うつ？」が出た時刻（「うつ」の2度押し対策）
    this.actionGuardUntil = 0;  // 「やめる」の2度押しが下の行動ボタンに当たらないように
    this.cpuReady = null;       // 人間が選んでいるあいだ「きめた！」を はる CPU（Set）。公開で はがす
    this.gimmickOn = this.loadGimmicks(); // 開始画面の ギミックの オン・オフ（前に えらんだもの）
    this.setupEventListeners();
    this.buildGimmickToggles();
    this.buildGimmickRules();
    this.buildPowerRules();
    this.addPlayerRow('human');
    this.addPlayerRow('human');
    this.renderer.start();
  }

  setupEventListeners() {
    document.getElementById('add-player-btn').addEventListener('click', () => this.addPlayerRow('human'));
    document.getElementById('start-btn').addEventListener('click', () => this.startGame(this.readSetup()));
    const finalReady = () => performance.now() - this.finalShownAt >= COVER_GUARD_MS;
    document.getElementById('replay-btn').addEventListener('click', () => { if (finalReady()) this.startGame(this.lastSetup); });
    document.getElementById('back-to-setup-btn').addEventListener('click', () => {
      if (!finalReady()) return;
      this.stage.clear(); // 結果画面の紙吹雪を 設定画面に のこさない
      this.showHeat(null);
      this.showGimmickChips([]); // ギミックの チップと「きめた！」も のこさない（次の試合で 作りなおす）
      this.setCpuReady(null);
      document.getElementById('result-overlay').classList.add('hidden');
      document.getElementById('setup-overlay').classList.remove('hidden');
    });
    document.getElementById('bonus-next-btn').addEventListener('click', () => { if (this.bonusStep) this.bonusStep(); });
    document.querySelectorAll('.action-btn').forEach((btn) => btn.addEventListener('click', () => this.onActionButton(btn.dataset.action)));
    document.getElementById('target-cancel').addEventListener('click', () => {
      if (!this.padReady()) return;
      this.hideTargetPad();
      this.actionGuardUntil = performance.now() + COVER_GUARD_MS;
    });
    // お知らせは ヘッダーの すぐ下に出す。ヘッダーは 縦持ちや ラストスパートで 2だんに のびるので、下の はしを CSS（--header-bottom）に わたす
    const header = document.getElementById('header');
    const placeNotice = () => document.documentElement.style.setProperty('--header-bottom', `${Math.ceil(header.getBoundingClientRect().bottom)}px`);
    placeNotice();
    window.addEventListener('resize', () => { this.renderer.resize(); placeNotice(); });
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => this.renderer.resize()).observe(document.getElementById('game-container'));
      new ResizeObserver(placeNotice).observe(header);
    }
    // iPad の Safari は beforeunload に対応していないので、「戻る」操作は履歴を1つ積んで受け止める
    window.addEventListener('popstate', () => {
      this.historyTrap = false;
      if (!this.inGame) return;
      if (confirm('ゲームを やめて まえの ページに もどりますか？')) {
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
    remove.setAttribute('aria-label', 'このプレイヤーを けす');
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
    const sizeValue = document.getElementById('map-size').value;
    const mapSize = sizeValue === 'auto' ? GameManager.mapSizeFor(defs.length) : parseInt(sizeValue, 10);
    return {
      defs,
      settings: { mapSize, maxTurns: num('max-turns'), timeLimit: num('time-limit'), difficulty: document.getElementById('cpu-difficulty').value,
        gimmicks: { ...this.gimmickOn } },
    };
  }

  // ==================== ギミック（設定で オン・オフ） ====================
  // 前に えらんだ オン・オフ。localStorage が使えない・こわれているときは ぜんぶ オフ。
  // もう ない ギミック（2026-12-24 に なくした たまボックス など）の 書きこみは、読んだら けしておく
  loadGimmicks() {
    let raw = null;
    try { raw = localStorage.getItem(GIMMICK_STORE); } catch (e) { raw = null; }
    const on = Stage.parseGimmicks(raw, GIMMICKS);
    if (raw !== null && raw !== JSON.stringify(on)) {
      try { localStorage.setItem(GIMMICK_STORE, JSON.stringify(on)); } catch (e) { /* おぼえられなくても あそべる */ }
    }
    return on;
  }

  saveGimmicks() {
    try { localStorage.setItem(GIMMICK_STORE, JSON.stringify(this.gimmickOn)); } catch (e) { /* おぼえられなくても あそべる */ }
  }

  // 開始画面の ギミックの ボタン（GIMMICKS から作る）。押すたびに オン・オフして おぼえておく
  buildGimmickToggles() {
    const box = document.getElementById('gimmick-toggles');
    box.replaceChildren(...GIMMICKS.map((g) => {
      const btn = el('button', 'gimmick-toggle');
      btn.type = 'button';
      btn.dataset.key = g.key;
      const text = el('span', 'gimmick-text');
      text.append(el('span', 'gimmick-name', g.name), el('span', 'gimmick-desc', g.desc));
      const sw = el('span', 'gimmick-switch');
      btn.append(el('span', 'gimmick-emoji', g.emoji), text, sw);
      const paint = () => {
        const on = !!this.gimmickOn[g.key];
        btn.setAttribute('aria-pressed', String(on));
        sw.textContent = on ? 'オン' : 'オフ';
      };
      paint();
      btn.addEventListener('click', () => {
        this.gimmickOn = { ...this.gimmickOn, [g.key]: !this.gimmickOn[g.key] };
        paint();
        this.saveGimmicks();
      });
      return btn;
    }));
  }

  // あそびかた の ギミックの行（GIMMICKS から作るので、ふやしたら ここにも出る）
  buildGimmickRules() {
    document.getElementById('rules-gimmicks').replaceChildren(...Stage.gimmickRules(GIMMICKS, HAPPENINGS).map((t) => el('li', '', t)));
  }

  // あそびかた の ラストスパートの わざ パワーアップ（ボタン・カードと 同じ 書き方。SPURT_BONUS から作る）
  buildPowerRules() {
    document.getElementById('rules-power').replaceChildren(...spurtPowers().map((u) => el('li', '', `${u.icon} ${u.name}：${u.note}`)));
  }

  // ヘッダーの ギミックの チップ（絵だけ。名前は title と 読み上げ）。ギミックのない試合では 何も出さない。
  // せまい画面では「Grid Battle」の文字を かくして、チップの はばを つくる（ヘッダーが 2だんに のびないように）
  showGimmickChips(chips) {
    document.getElementById('gimmick-chips').replaceChildren(...chips.map((c) => {
      const chip = el('span', 'gimmick-chip', c.emoji);
      chip.dataset.key = c.key;
      chip.title = c.name;
      chip.setAttribute('role', 'img');
      chip.setAttribute('aria-label', c.name);
      return chip;
    }));
    document.getElementById('header').classList.toggle('with-gimmicks', chips.length > 0);
  }

  startGame(setup) {
    if (!setup) return;
    this.lastSetup = setup;
    const { defs, settings } = setup;
    document.getElementById('setup-overlay').classList.add('hidden');
    document.getElementById('result-overlay').classList.add('hidden');
    this.bonusStep = null;
    this.stage.clear(); // 前の試合のコール・紙吹雪・ルーレットを消す
    this.game.setupGame(defs, settings.mapSize, { difficulty: settings.difficulty, maxTurns: settings.maxTurns, gimmicks: settings.gimmicks });
    this.timeLimit = settings.timeLimit;
    const timerEl = document.getElementById('timer');
    timerEl.classList.toggle('no-limit', this.timeLimit === 0);
    timerEl.textContent = this.timeLimit.toFixed(1);
    document.getElementById('log-panel').replaceChildren();
    document.getElementById('spurt-badge').classList.add('hidden');
    document.getElementById('cover').classList.add('hidden');
    this.showHeat(0); // 前の試合の あつさを さます
    this.clearChooser();
    this.resetActionButtons();
    this.renderer.focusId = null;
    this.cpuReady = null; // 前の試合の「きめた！」を のこさない（一覧は 下の updatePlayerInfo で 作りなおす）
    this.renderer.setCpuReady(null);
    // この試合の ギミック（エンジンに わたったもの）を ヘッダーの チップと ログの1行目に
    this.turnNumber = 1;
    const chips = Stage.gimmickChips(this.game.gimmicks, GIMMICKS);
    this.showGimmickChips(chips);
    if (chips.length) this.log(Stage.gimmickLine(chips), 'system');
    this.renderer.resize();
    this.setActionsEnabled(false);
    this.shownScores = new Map();
    this.shownRanks = new Map();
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
    while (token === this.gameToken && this.game.currentTurn < this.game.maxTurns) await this.playTurn(token);
    if (token !== this.gameToken) return;
    // 「しゅうりょう〜！」のコールのあとで、ボーナス発表と順位
    this.setPhase('しあい しゅうりょう！', '#ff4757');
    await this.stage.gameSet();
    if (token === this.gameToken) this.showResults();
  }

  // 1ターン分。token は この試合の番号（演出を待っているあいだに新しい試合が始まったら、古い試合の続きは出さない）
  async playTurn(token) {
    const g = this.game;
    const alive = () => token === this.gameToken;
    const n = g.currentTurn + 1;
    const final = g.isFinalTurn();
    this.turnNumber = n;
    document.getElementById('turn-info').textContent = `ターン ${n} / ${g.maxTurns}`;
    document.getElementById('spurt-badge').classList.toggle('hidden', !g.isLastSpurt());
    this.showHeat(g.currentTurn);
    this.log(`--- ターン ${n} ---`, 'system');
    // ターンのはじめのコール（1ターン目は「よーい… スタート！」、ラストスパート（わざ パワーアップつき）、さいごのターン）
    const call = Stage.callFor(g.currentTurn, g.maxTurns, LAST_SPURT_TURNS, SPURT_BONUS, SHOT_HIT_AMMO);
    if (call.kind === 'spurt') {
      this.log(`${call.text} ${call.sub}`, 'system');
      this.log(`🔥 わざ パワーアップ！ ${call.powers.map((u) => `${u.name} ${u.note}`).join('・')}`, 'system');
    }
    if (call.kind === 'final') this.log('🏁 ファイナル ターン！ さいごは みんな たいけつ！', 'system');
    await this.stage.turnCall(call);
    if (!alive()) return;

    // ハプニング（ギミック）：3ターンごとに、移動の前に ルーレット
    if (g.isHappeningTurn()) {
      await this.playHappening(alive);
      if (!alive()) return;
    }

    // 移動（1回だけ。盤の ⭐ は 2026-12-23、たまボックスは 2026-12-24 で なくなった）
    this.setPhase('いどう中', '#70a1ff');
    const prev = new Map([...g.players].map(([id, p]) => [id, { ...p.pos }]));
    g.applyMoves(g.computeAutoMoves());
    await this.renderer.playMove(prev, this.actualMoves(prev));
    if (!alive()) return;

    // CPU は 人間が選ぶ前に、その場に合わせて まとめて きめておく（シード・ターン・席で決まるので、人間が何を選んでも かわらない）。
    // 人間は 3つに 分ける：ならんだ相手と ないしょで えらぶ人（choosers）・だれとも ならんでいなくて たまが 1〜2こ で、
    // ためるか ⭐ に かえるかを みんなの前で えらぶ人（calm）・じどうで きまる人
    const actions = new Map(g.decideCPUActions());
    const choosers = [];
    const calm = [];
    const unaligned = [];
    const full = [];
    const onlyCharge = [];
    for (const [id, p] of g.players) {
      if (p.isCPU) continue;
      if (g.needsChoice(id)) { choosers.push(id); continue; }
      if (g.needsCalmChoice(id)) { calm.push(id); continue; }
      // じどうで ためる（だれとも ならんでいなくて たまが いっぱいなら、エンジンが たま1こを ⭐ に かえる）
      actions.set(id, { type: 'charge' });
      if (g.getAlignedOpponents(id).length) onlyCharge.push(p.name);
      else if (p.ammo >= MAX_AMMO) full.push(p.name);
      else unaligned.push(p.name);
    }

    // だれとも ならんでいない人は、ないしょの えらびより 先に、みんなの前で えらぶ（見られても よいので 目隠し画面なし）
    if (calm.length) {
      this.showNotice(Stage.calmHint(calm.map((id) => g.players.get(id).name)));
      for (const id of calm) {
        actions.set(id, await this.choose(id, { calm: true }));
        if (!alive()) return;
      }
      this.renderer.focusId = null;
    }

    // 人間が入った向かい合いの組があれば VS カットイン。帯が引いてから、盤の上で いなずま
    // （帯は盤の真ん中を覆うので、同時に出すと いなずまが隠れてしまう）
    const pairs = g.getShowdownPairs();
    const isHuman = (id) => !g.players.get(id).isCPU;
    const showdown = Stage.humanShowdown(pairs, isHuman);
    if (showdown) {
      const { shown, rest } = Stage.pickVsPairs(pairs, isHuman);
      const side = (id) => ({ name: g.players.get(id).name, color: playerColor(id) });
      this.setPhase(final ? 'ファイナル たいけつ！' : 'たいけつ！', '#feca57');
      await this.stage.vs(shown.map(([a, b]) => [side(a), side(b)]), { final, rest });
      if (!alive()) return;
      await this.renderer.playShowdown(pairs, { final });
      if (!alive()) return;
    }

    // じどうで きまった人の お知らせ
    const notes = Stage.autoNotes({ unaligned, full, onlyCharge });
    if (notes.length) {
      this.showNotice(notes.join(' / '));
      notes.forEach((t) => this.log(t, 'charge'));
    }

    // 人間が選んでいるあいだ、だれかと ならんだ CPU に「きめた！」（盤には ふせたカード）。なにを えらんだかは 公開まで出さない
    if (choosers.length) this.setCpuReady([...g.players.values()].filter((p) => p.isCPU && g.getAlignedOpponents(p.id).length > 0).map((p) => p.id));

    // 選ぶ人に順番に端末を回す
    for (let i = 0; i < choosers.length; i++) {
      const next = i + 1 < choosers.length ? g.players.get(choosers[i + 1]) : null;
      actions.set(choosers[i], await this.askPlayer(choosers[i], next, i === 0));
    }
    if (choosers.length) await this.coverPromise; // 「けっかを 見る」を待つ
    if (!alive()) return;

    // 公開と解決（「きめた！」は ここで はがす）
    this.renderer.focusId = null;
    this.clearChooser();
    if (this.cpuReady) this.setCpuReady(null);
    this.setPhase('けっか はっぴょう', '#ffa502');
    // 人間が向かい合ったターンは「せーの… ドン！」で いっせいに見せる
    if (showdown) {
      await this.stage.sene();
      if (!alive()) return;
    }
    const before = new Map([...g.players].map(([id, p]) => [id, p.ammo]));
    const result = g.resolveTurn(actions);
    for (const [id, a] of result.actions) this.log(`${g.players.get(id).name}: ${this.actionName(a)}`, 'move');
    // 公開で つかった たまを 一覧に。うつで 当てて もどる たま・ためた たま・⭐ は 解決の 演出の あとで 出す（1 → 0 → 1）
    this.showListAmmo(Stage.spentAmmo(before, result.actions, ACTION_COSTS));
    await this.renderer.showReveal(result.actions);
    await this.renderer.playResolution(result);
    this.logResult(result);
    this.updatePlayerInfo();
  }

  // 実際に動いた駒だけの {dir, dist}（ぶつかって動けなかった駒には矢印を出さない）
  actualMoves(prev) {
    const moves = new Map();
    for (const [id, p] of this.game.players) {
      const a = prev.get(id);
      const dx = p.pos.x - a.x, dy = p.pos.y - a.y;
      if (dx === 0 && dy === 0) continue;
      const dir = dx > 0 ? 'right' : dx < 0 ? 'left' : dy > 0 ? 'down' : 'up';
      moves.set(id, { dir, dist: Math.abs(dx) + Math.abs(dy) });
    }
    return moves;
  }

  // ハプニング：ルーレットが まわって とまってから おこす。盤の演出のあとで ログと 一覧
  // （ぎゃくてん チャンスの ⭐ も、盤で ぽんと出てから 一覧の ⭐ を ふやす）
  async playHappening(alive) {
    const g = this.game;
    const h = g.rollHappening();
    this.setPhase('🎲 ハプニング！', '#a29bfe');
    await this.stage.roulette(HAPPENINGS, h);
    if (!alive()) return;
    const detail = g.applyHappening(h.key);
    await this.renderer.playHappening(detail);
    if (!alive()) return;
    const [head, what] = Stage.happeningLog(h, detail, (id) => g.players.get(id).name);
    this.log(head, 'system');
    this.log(what, 'charge');
    this.updatePlayerInfo();
  }

  // 「きめた！」を はる CPU（ids）。盤には ふせたカード（renderer）、一覧には シール。null で はがす
  setCpuReady(ids) {
    this.cpuReady = ids && ids.length ? new Set(ids) : null;
    this.renderer.setCpuReady(this.cpuReady ? [...this.cpuReady] : null);
    this.updatePlayerInfo();
  }

  // 1人分の選択。最初の人は「○○ の ばん」を出してから、2人目以降は前の人が出した目隠し画面を待ってから選ぶ。
  async askPlayer(id, next, isFirst) {
    const p = this.game.players.get(id);
    if (isFirst) this.coverPromise = this.showCover(`${p.name} の ばん`, 'ほかの人は 見ないでね', 'じゅんびOK', p);
    await this.coverPromise;
    const action = await this.choose(id);
    this.coverPromise = next
      ? this.showCover(`つぎは ${next.name} の ばん`, `きまったよ。${next.name} に わたしてね`, 'じゅんびOK', next)
      : this.showCover('みんな きまった！', 'みんなで 画面を 見よう', 'けっかを 見る', null);
    return action;
  }

  // 目隠し画面を出し、ボタンが押されたら消して resolve する
  showCover(title, sub, label, player) {
    const cover = document.getElementById('cover');
    const btn = document.getElementById('cover-btn');
    const color = player ? playerColor(player.id) : '#70a1ff';
    const titleEl = document.getElementById('cover-title');
    titleEl.textContent = title;
    document.getElementById('cover-sub').textContent = sub;
    btn.textContent = label;
    btn.style.background = color;
    cover.style.borderTopColor = color;
    cover.classList.remove('hidden');
    Stage.pop(titleEl);
    this.setActionsEnabled(false);
    this.renderer.focusId = player ? player.id : null;
    this.setPhase(player ? `${player.name} に わたしてね` : 'みんなで 見る じゅんびOK？', color);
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

  // 選択画面を出し、行動が決まったら（または時間切れで）1回だけ resolve する。
  // calm: だれとも ならんでいない人が みんなの前で えらぶ（🔋 ためる と ⭐ に かえる の 2つだけを 大きく出す）
  choose(id, { calm = false } = {}) {
    const g = this.game;
    const p = g.players.get(id);
    const color = playerColor(id);
    this.renderer.focusId = id;
    this.setPhase(calm ? `${p.name} は どっちに する？` : `${p.name} が えらんでいます`, color);
    this.showChooser(p);
    const panel = document.getElementById('action-panel');
    panel.classList.toggle('calm', calm);
    // つづけて えらぶときも 人が かわったのが わかるように（calm は 目隠し画面が ないので）
    if (calm) Stage.pop(document.getElementById('chooser-name'));
    // 出す ボタン（calm は ためる と ⭐、ふつうは ⭐ 以外の 5つ）
    const allowed = new Set(calm ? CALM_ACTIONS : Object.keys(ACTION_LABELS).filter((t) => t !== 'star'));
    // ラストスパートは 使える わざが パワーアップ（🔥 と つよくなったことを書く）。使えないわざは 理由のまま
    const spurt = g.isLastSpurt();
    const boosted = new Map(spurtPowers().map((u) => [u.type, u.note]));
    document.querySelectorAll('.action-btn').forEach((btn) => {
      const type = btn.dataset.action;
      // この ばめんで 出さない ボタン（CSS で かくす）は 押せなく するだけ（書き方は そのまま）
      if (!allowed.has(type)) { btn.dataset.usable = '0'; return; }
      const { ok, reason } = g.canUse(id, type);
      const full = type === 'charge' && p.ammo >= MAX_AMMO;
      // たまは 3こ まで。2こ から ためても +1・いっぱいで まもっても ふえないので、パワーアップとは 書かない（ふつうの書き方）
      const capped = (type === 'charge' && p.ammo + SPURT_BONUS.chargeGain > MAX_AMMO) || (type === 'guard' && p.ammo >= MAX_AMMO);
      const powered = ok && spurt && boosted.has(type) && !capped;
      btn.dataset.usable = ok ? '1' : '0';
      btn.classList.toggle('unusable', !ok);
      btn.classList.toggle('powered', powered);
      let note = ok ? ACTION_NOTES[type] : REASON_NOTES[reason];
      if (type === 'star') note = Stage.starNote(g.pointMultiplier());
      if (powered) note = boosted.get(type);
      if (ok && full) note = 'もう いっぱい';
      // まもるは その人の のこりの数（ラストスパートは パワーアップの書き方のまま、のこりの数は すみの 小さな札）。つかれていたら 理由のまま
      let sub = '';
      if (type === 'guard' && ok) ({ text: note, sub } = Stage.guardNote(g.guardsLeft(id), powered ? boosted.get(type) : ''));
      const noteEl = btn.querySelector('.action-note');
      noteEl.textContent = note;
      if (sub) noteEl.append(guardSub(g.guardsLeft(id)));
    });
    this.hideTargetPad();
    Stage.bounceIn(document.querySelectorAll('.action-btn')); // COVER_GUARD_MS より早く終わる
    // 「じゅんびOK」の2度押しが下の行動ボタンに当たらないよう、少し待ってから押せるようにする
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
        this.clearChooser();
        panel.classList.remove('calm');
        if (timedOut) this.log(`${p.name}: じかんぎれで ためる`, 'system');
        resolve(action);
      };
      this.currentChoice = { playerId: id, finish, allowed };
      if (this.timeLimit > 0) this.startTimer(this.timeLimit, () => finish({ type: 'charge' }, true));
    });
  }

  onActionButton(action) {
    const c = this.currentChoice;
    if (!c || performance.now() < this.actionGuardUntil || !c.allowed.has(action) || !this.game.canUse(c.playerId, action).ok) return;
    // うつ・つらぬく は ねらう：相手が 1人なら 押すだけ、2人以上なら「だれを ねらう？」
    if (AIM_ICONS[action]) {
      const targets = this.game.getAlignedOpponents(c.playerId);
      if (targets.length === 1) c.finish({ type: action, direction: targets[0].dir }, false);
      else if (targets.length > 1) this.showTargetPad(targets, action);
      return;
    }
    c.finish({ type: action }, false);
  }

  // 「だれを ねらう？」。ねらえる相手ごとに名前のボタンを出す（type は うつ か つらぬく。見出しに その絵）
  showTargetPad(targets, type = 'shoot') {
    document.getElementById('target-title').textContent = `${AIM_ICONS[type] || ''} だれを ねらう？`.trim();
    const box = document.getElementById('target-buttons');
    box.replaceChildren();
    for (const t of targets) {
      const target = this.game.players.get(t.id);
      const btn = el('button', 'target-btn', `${DIR_ARROWS[t.dir]} ${target.name}`);
      btn.type = 'button';
      btn.dataset.dir = t.dir;
      btn.style.borderColor = playerColor(t.id);
      btn.addEventListener('click', () => {
        const c = this.currentChoice;
        if (c && this.padReady()) c.finish({ type, direction: t.dir }, false);
      });
      box.append(btn);
    }
    document.getElementById('action-panel').classList.add('targeting');
    document.getElementById('target-pad').classList.add('show');
    this.padShownAt = performance.now();
  }

  // 「だれを ねらう？」は出た直後の2度押しに反応しない（「うつ」「つらぬく」と同じ場所に相手のボタンが出るため）
  padReady() { return performance.now() - this.padShownAt >= COVER_GUARD_MS; }

  hideTargetPad() {
    document.getElementById('action-panel').classList.remove('targeting');
    document.getElementById('target-pad').classList.remove('show');
    document.getElementById('target-buttons').replaceChildren();
  }

  setActionsEnabled(enabled) {
    document.querySelectorAll('.action-btn').forEach((btn) => { btn.disabled = !enabled || btn.dataset.usable === '0'; });
    if (!enabled) this.hideTargetPad();
  }

  // 行動ボタンを ふつうの書き方に戻す（前の試合の ラストスパートの 🔥 や理由・⭐ に かえる の 形を残さない）
  resetActionButtons() {
    document.getElementById('action-panel').classList.remove('calm');
    document.querySelectorAll('.action-btn').forEach((btn) => {
      delete btn.dataset.usable;
      btn.classList.remove('unusable', 'powered');
      btn.querySelector('.action-note').textContent = ACTION_NOTES[btn.dataset.action];
    });
  }

  showChooser(p) {
    const nameEl = document.getElementById('chooser-name');
    nameEl.textContent = p.name;
    nameEl.style.color = playerColor(p.id);
    document.getElementById('ammo-display').textContent = ammoText(p.ammo);
    // のこりの まもる（たまの となり）
    const left = this.game.guardsLeft(p.id);
    const guardEl = document.getElementById('guard-display');
    guardEl.replaceChildren(...guardParts(left));
    guardEl.dataset.guards = String(left);
    guardEl.classList.toggle('tired', left === 0);
    document.getElementById('score-display').textContent = String(p.score);
    const stats = document.getElementById('player-stats-display');
    stats.dataset.id = p.id;
    stats.classList.remove('idle');
  }

  // 選んでいる人がいないときは、前の人の たま・まもる・⭐ を残さない
  clearChooser() {
    document.getElementById('chooser-name').textContent = '';
    document.getElementById('ammo-display').textContent = '';
    const guardEl = document.getElementById('guard-display');
    guardEl.replaceChildren();
    delete guardEl.dataset.guards;
    guardEl.classList.remove('tired');
    document.getElementById('score-display').textContent = '';
    const stats = document.getElementById('player-stats-display');
    delete stats.dataset.id;
    stats.classList.add('idle');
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

  // もり上がり：ラストスパートに向けて 画面のまわりが ターンごとに あつくなる（CSS の --heat と data-heat）。
  // ヘッダーのターンゲージも ここで描く。turn は いまのターン（0から）。null なら試合の外（さめた色・ゲージなし）
  showHeat(turn) {
    const body = document.body;
    const gauge = document.getElementById('turn-gauge');
    if (turn === null) {
      body.style.setProperty('--heat', '0');
      body.dataset.heat = 'calm';
      gauge.replaceChildren();
      return;
    }
    const { heat, level } = Stage.heatFor(turn, this.game.maxTurns, LAST_SPURT_TURNS);
    body.style.setProperty('--heat', String(heat));
    body.dataset.heat = level;
    const pips = Stage.turnGauge(turn, this.game.maxTurns, LAST_SPURT_TURNS);
    const lit = pips.some((p) => p.spurt && p.state !== 'next'); // ラストスパートに入ったら 🔥 の旗が ともる
    gauge.replaceChildren(...pips.flatMap((p) => {
      const pip = el('i', ['pip', p.state, p.spurt ? 'spurt' : '', p.final ? 'final' : ''].filter(Boolean).join(' '));
      pip.style.setProperty('--h', String(p.heat));
      return p.flag ? [el('b', lit ? 'gauge-flag lit' : 'gauge-flag', '🔥'), pip] : [pip];
    }));
  }

  showNotice(text) {
    const notice = document.getElementById('notice');
    notice.textContent = text;
    notice.classList.add('show');
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => notice.classList.remove('show'), 3000);
  }

  // 左の一覧（名前・順位・⭐・たま・のこりの まもる・CPU の「きめた！」）。
  // ターンの けっかは 解決の演出が おわってから 呼んで 出す（playTurn）
  updatePlayerInfo() {
    const panel = document.getElementById('players-info');
    panel.replaceChildren();
    // 順位の札（👑・2い・3い…）。みんな同じ ⭐ のあいだは出さない。並びは席の順のまま
    const ranks = Stage.rankLabels(this.game.getRankings());
    const rankClass = { '👑': 'first', '2い': 'r2', '3い': 'r3' };
    for (const [id, p] of this.game.players) {
      // ⭐ が変わった人のチップは ぽよんと させる
      const bumped = this.shownScores.has(id) && this.shownScores.get(id) !== p.score;
      const rank = ranks.get(id);
      const ready = !!(this.cpuReady && this.cpuReady.has(id));
      const guards = this.game.guardsLeft(id);
      const item = el('div', ['player-info-item', bumped ? 'bump' : '', rank === '👑' ? 'lead' : '', ready ? 'ready' : ''].filter(Boolean).join(' '));
      item.dataset.id = id;
      item.dataset.guards = String(guards);
      const nameRow = el('div', 'player-info-name');
      const dot = el('div', 'player-info-color');
      dot.style.background = playerColor(id);
      nameRow.append(dot, el('span', 'pname', p.name + (p.isCPU ? ' 🤖' : '')));
      if (rank) {
        const badge = el('span', ['rank-badge', rankClass[rank] || '', this.shownRanks.get(id) !== rank ? 'pop' : ''].filter(Boolean).join(' '), rank);
        badge.dataset.rank = rank;
        nameRow.append(badge);
      }
      const stats = el('div', 'player-info-stats');
      const lines = [
        ['score', '⭐', '', [String(p.score)]],
        ['ammo', '', 'たま', [ammoText(p.ammo)]],
        [guards === 0 ? 'guard tired' : 'guard', '🛡️', '', guardParts(guards)], // のこりの まもる（みんなに見える。盤にも出る）
      ];
      for (const [cls, icon, word, value] of lines) {
        const line = el('div', `stat-line ${cls}${bumped && cls === 'score' ? ' bump' : ''}`);
        const label = el('span', 'stat-label');
        if (icon) label.append(el('span', '', icon));
        if (word) label.append(el('span', 'stat-word', word));
        const v = el('span', 'stat-value');
        v.append(...value);
        line.append(label, v);
        stats.append(line);
      }
      item.append(nameRow, stats);
      if (ready) item.append(el('span', 'ready-sticker', 'きめた！'));
      panel.append(item);
    }
    this.shownScores = new Map([...this.game.players].map(([id, p]) => [id, p.score]));
    this.shownRanks = ranks;
  }

  // 一覧の たまだけを かきかえる（ammo: id → 数。公開で つかった たま。ほかは updatePlayerInfo のまま）
  showListAmmo(ammo) {
    for (const [id, n] of ammo) {
      const v = document.querySelector(`#players-info .player-info-item[data-id="${id}"] .stat-line.ammo .stat-value`);
      if (v) v.textContent = ammoText(n);
    }
  }

  actionName(action) {
    let name = ACTION_LABELS[action.type] || action.type;
    if (action.direction) name += `（${DIR_LABELS[action.direction]}）`;
    return name;
  }

  logResult(result) {
    const name = (id) => this.game.players.get(id).name;
    // 当たりと 弾どうしの ぶつかりを おきた順に（つらぬく・まもりを わった・1いボーナス・ふせいで ふえた たま・
    // うつで 当てて もどった たま・つらぬく だけ くだけて うつが とんでいった も）
    for (const line of Stage.resultLines(result, name)) this.log(line.text, line.type);
    // だれとも ならんでいない人が たまを ⭐ に かえた
    for (const st of result.stars || []) this.log(Stage.starLog(name(st.id), st), 'charge');
    // ラストスパートの ためるは たま +2（3こまでなので、+1 しか ふえなかった人は書かない）
    if (result.spurt) {
      for (const id of result.charges) {
        const gain = result.ammoChanges.get(id) || 0;
        if (gain >= SPURT_BONUS.chargeGain) this.log(`🔋 ${name(id)} は たま +${gain}！ 🔥パワーアップ`, 'charge');
      }
    }
    // でか⭐（ギミック）が うつった
    const big = Stage.bigStarLog(result.bigStarMove, name);
    if (big) this.log(big, 'system');
  }

  // 試合終了: さいごの 賞（称号。でか⭐ だけ ⭐+3）を 1つずつ発表してから順位を出す
  showResults() {
    this.inGame = false;
    this.renderer.focusId = null;
    this.clearChooser();
    document.getElementById('spurt-badge').classList.add('hidden');
    document.body.dataset.heat = 'calm'; // 試合が終わったら ふちの ゆらめきを止める（色は あついまま）
    this.setPhase('しあい しゅうりょう！', '#ff4757');
    const awards = this.game.applyBonusAwards();
    const name = (id) => this.game.players.get(id).name;
    for (const a of awards) this.log(`${a.emoji} ${a.title}: ${a.winners.map(name).join('・')} ${Stage.awardPlus(a)}`, 'system');
    this.renderRanking();
    const bonus = document.getElementById('bonus-stage');
    const final = document.getElementById('final-stage');
    document.getElementById('result-overlay').classList.remove('hidden');
    // 発表が終わるまで、まわりの ⭐ はボーナス前のままにしておく
    const showFinal = () => {
      this.bonusStep = null;
      bonus.classList.add('hidden');
      final.classList.remove('hidden');
      this.finalShownAt = performance.now();
      this.updatePlayerInfo();
      // 紙吹雪を降らせて、かった人の1行から ぱっと
      this.stage.rain(Stage.RAIN_MS);
      this.stage.later(() => this.stage.burstFrom(document.getElementById('winner-line'), 40), 350);
    };
    if (awards.length === 0) { showFinal(); return; }
    final.classList.add('hidden');
    bonus.classList.remove('hidden');
    const nextBtn = document.getElementById('bonus-next-btn');
    let i = 0;
    let shownAt = 0;
    const showCard = () => {
      const a = awards[i];
      const card = document.getElementById('bonus-card');
      const winners = el('div', 'bonus-winners');
      a.winners.forEach((id, k) => {
        const chip = el('span', 'bonus-winner', name(id));
        chip.style.borderColor = playerColor(id);
        chip.style.setProperty('--i', k);
        winners.append(chip);
      });
      card.replaceChildren(
        el('div', 'bonus-emoji', a.emoji),
        el('div', 'bonus-title', a.title),
        el('div', 'bonus-desc', Stage.awardDesc(a)),
        winners,
        el('div', a.points > 0 ? 'bonus-plus' : 'bonus-plus title-only', Stage.awardPlus(a)), // 賞ごとの ⭐（でか⭐ は +3。ほかは 称号だけ）
      );
      // カードの出てくるアニメーションをやり直す
      card.style.animation = 'none';
      void card.offsetWidth;
      card.style.animation = '';
      nextBtn.textContent = i === awards.length - 1 ? 'けっかを 見る' : 'つぎへ';
      shownAt = performance.now();
      this.stage.later(() => this.stage.burstFrom(card, 32), 330); // カードが回りきったところで紙吹雪
    };
    this.bonusStep = () => {
      if (performance.now() - shownAt < COVER_GUARD_MS) return;
      i++;
      if (i < awards.length) showCard(); else showFinal();
    };
    showCard();
  }

  renderRanking() {
    const list = document.getElementById('result-list');
    list.replaceChildren();
    const medals = ['🥇', '🥈', '🥉'];
    const rankings = this.game.getRankings();
    const winnerLine = document.getElementById('winner-line');
    winnerLine.textContent = Stage.winnerLine(rankings);
    winnerLine.style.setProperty('--n', Stage.textUnits(winnerLine.textContent, 8)); // 1行に収まる大きさに
    rankings.forEach(({ player, rank }, i) => {
      const row = el('div', rank === 1 ? 'result-row first' : 'result-row');
      row.style.setProperty('--i', i); // 上から順番に すべりこむ
      const nameBox = el('div', 'result-name');
      nameBox.append(el('div', 'result-player', player.name),
        el('div', 'result-stats', Stage.resultStats(player)));
      nameBox.firstChild.style.color = playerColor(player.id);
      row.append(
        el('span', 'result-rank', rank <= 3 ? medals[rank - 1] : `${rank}い`),
        nameBox,
        el('span', 'result-score', `⭐${player.score}`),
      );
      list.append(row);
    });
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

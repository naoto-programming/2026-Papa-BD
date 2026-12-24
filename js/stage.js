// ==================== 演出（コール・VS カットイン・紙吹雪） ====================
// 画面の上に重ねる DOM の演出。重ねる層（#stage・#confetti）は指で押せない（pointer-events: none）ので、
// どのボタンのじゃまもしない。出したものは決まった時間で自分で消える。新しい試合を始めるときは clear() でまとめて消す。
// 動きはすべて CSS のアニメーション（transform と opacity だけ）。ずっと動き続けるものは作らない（タブレットの電池のため）。
// 端末の「視差効果を減らす」設定なら、コールはふわっと出して消すだけ（CSS）、紙吹雪と ぴょん は出さない。

class Stage {
  constructor(layer, confettiLayer) {
    this.layer = layer;
    this.confettiLayer = confettiLayer;
    this.timers = new Set();
    this.epoch = 0; // clear() のたびに増える。古い試合の続きの演出を出さないため
  }

  // ---------- 決まりごと（DOM を使わない。テストあり） ----------

  // ターンのはじめのコール。さいご > ラストスパート > スタート > ふつう の順に優先する。
  // bonus（SPURT_BONUS）を渡すと、ラストスパートのコールに わざ パワーアップ（powers。shotAmmo は powerUps と おなじ）をつける。
  // ラストスパートは のこりの ターン ぜんぶ みんな だれかと たいけつ（2026-12-23 から ⭐2ばい は なし）
  static callFor(currentTurn, maxTurns, spurtTurns, bonus = null, shotAmmo = 0) {
    if (currentTurn === maxTurns - 1) return { kind: 'final', text: 'ファイナル ターン！', sub: 'さいごは みんな たいけつ！' };
    if (currentTurn === maxTurns - spurtTurns) {
      const c = { kind: 'spurt', text: '🔥 ラストスパート！', sub: `のこり ${spurtTurns}ターン みんな たいけつ！` };
      if (bonus) c.powers = Stage.powerUps(bonus, shotAmmo);
      return c;
    }
    if (currentTurn === 0) return { kind: 'start', text: 'スタート！', sub: 'ターン 1' };
    return { kind: 'round', text: `ターン ${currentTurn + 1}`, sub: '' };
  }

  // ラストスパートで つよくなる わざ（ボタンの順）。bonus は SPURT_BONUS の形（chargeGain・hitPoints・guardAmmo）。
  // note はボタン・「わざ パワーアップ！」のカード・あそびかた に そのまま出す（せまい ボタンに 入るように みじかく）。
  // うつ・つらぬく・はねかえす は 当てたら（はねかえすは はねかえした たまが 当たったら）⭐、まもるは ふせいだら たまが ふえる。
  // shotAmmo（SHOT_HIT_AMMO）は うつで 当てたら もどる たま（2026-12-24。ラストスパートも。うつ だけに 書く）
  static powerUps(bonus, shotAmmo = 0) {
    const hit = `あてたら ⭐${bonus.hitPoints}`;
    return [
      { type: 'charge', icon: '🔋', name: 'ためる', note: `たま +${bonus.chargeGain}` },
      { type: 'shoot', icon: '🔫', name: 'うつ', note: shotAmmo > 0 ? `${hit} たま+${shotAmmo}` : hit },
      { type: 'pierce', icon: '⚡', name: 'つらぬく', note: hit },
      { type: 'guard', icon: '🛡️', name: 'まもる', note: `ふせいだら たま+${bonus.guardAmmo}` },
      { type: 'reflect', icon: '🔁', name: 'はねかえす', note: hit },
    ];
  }

  // もり上がりぐあい。heat は 1ターン目 0 → ラストスパート 1（CSS の --heat）。
  // level は 'calm'（ふつう）・'spurt'（ラストスパート）・'final'（さいごのターン。いちばん あつい）
  static heatFor(currentTurn, maxTurns, spurtTurns) {
    const spurtAt = Math.max(0, maxTurns - spurtTurns);
    if (currentTurn >= maxTurns - 1) return { heat: 1, level: 'final' };
    if (currentTurn >= spurtAt) return { heat: 1, level: 'spurt' };
    return { heat: Math.round((currentTurn / spurtAt) * 1000) / 1000, level: 'calm' };
  }

  // ヘッダーのターンゲージ。1ターン1こ。state は 'done'（おわった）・'now'（いま）・'next'（これから）。
  // ラストスパートのターンは spurt、その1こ目に 🔥 の旗（flag）、さいごのターンは final
  static turnGauge(currentTurn, maxTurns, spurtTurns) {
    const spurtAt = Math.max(0, maxTurns - spurtTurns);
    return Array.from({ length: maxTurns }, (_, t) => ({
      turn: t + 1,
      state: t < currentTurn ? 'done' : t === currentTurn ? 'now' : 'next',
      spurt: t >= spurtAt,
      flag: t === spurtAt,
      final: t === maxTurns - 1,
      heat: Stage.heatFor(t, maxTurns, spurtTurns).heat,
    }));
  }

  // プレイヤー一覧の順位。rankings は getRankings() の形（[{ player, rank }]）。
  // id → '👑'（1い）・'2い'・'3い'…。みんな同じ ⭐ のあいだは出さない（空の Map）
  static rankLabels(rankings) {
    const labels = new Map();
    if (rankings.every((r) => r.rank === 1)) return labels;
    for (const { player, rank } of rankings) labels.set(player.id, rank === 1 ? '👑' : `${rank}い`);
    return labels;
  }

  // VS に出す組。人間が入っている組を先に、あとはエンジンの順のまま。max 組まで出して、残りは数だけ
  static pickVsPairs(pairs, isHuman, max = Stage.VS_MAX) {
    const withHuman = pairs.filter((p) => p.some(isHuman));
    const others = pairs.filter((p) => !p.some(isHuman));
    const ordered = [...withHuman, ...others];
    return { shown: ordered.slice(0, max), rest: Math.max(0, ordered.length - max) };
  }

  // VS カットイン・いなずま・「せーの」を出すか。人間が入った組があるときだけ出す
  // （CPU どうしの組は盤の上で撃ち合うだけ。向かい合いの確率も人間で数えているので、それに合わせる）
  static humanShowdown(pairs, isHuman) {
    return pairs.some((p) => p.some(isHuman));
  }

  // 結果画面の1行目。rankings は getRankings() の形（[{ player, rank }]）
  static winnerLine(rankings) {
    const top = rankings.filter((r) => r.rank === 1).map((r) => r.player.name);
    if (top.length === 0) return '';
    if (top.length === 1) return `🏆 ${top[0]} の かち！`;
    if (top.length === rankings.length && top.length >= 3) return '🎉 みんな 1い！';
    return `🏆 ${top.join('・')} が 1い！`;
  }

  // 文字の大きさを合わせるための長さ。空白は半分、絵文字の見た目を変える記号は数えない
  static textUnits(text, min = 0) {
    let units = 0;
    for (const ch of String(text)) {
      if (ch === '\uFE0F') continue;
      units += ch === ' ' || ch === '　' ? 0.5 : 1;
    }
    return Math.max(min, units);
  }

  // ---------- のこりの まもる・ギミック・ハプニング（2026-12-20。DOM を使わない。テストあり） ----------

  // のこりの まもる（一覧・選ぶ画面・まもるボタン）
  static guardLeftText(left) { return `あと ${left}かい`; }

  // うつボタンの書き方（cost は ACTION_COSTS.shoot、back は SHOT_HIT_AMMO。2026-12-24 から 当てたら たまが もどる）
  static shootNote(cost, back) {
    if (!(back > 0)) return `たま ${cost}こ`;
    return `たま ${cost}こ ${back === cost ? 'あてたら もどる' : `あてたら たま+${back}`}`;
  }

  // まもるボタンの書き方（使えるとき）。ふつうは のこりの数。ラストスパートは パワーアップの書き方のまま、
  // のこりの数は sub（ボタンの すみの 小さな札。ボタンの高さを かえないように）
  static guardNote(left, powerNote = '') {
    if (powerNote) return { text: powerNote, sub: Stage.guardLeftText(left) };
    return { text: Stage.guardLeftText(left), sub: '' };
  }

  // 試合中に出す ギミックのチップ。on は game.gimmicks（{ bigStar: true, … }）、list は GIMMICKS。オンのものだけ、list の順
  static gimmickChips(on, list) {
    return (list || []).filter((g) => !!(on && on[g.key])).map((g) => ({ key: g.key, emoji: g.emoji, name: g.name }));
  }

  // ログの1行目（オンの ギミック）。なにも オンでなければ ''
  static gimmickLine(chips) {
    return chips.length ? `🎛️ ギミック： ${chips.map((c) => `${c.emoji} ${c.name}`).join('・')}` : '';
  }

  // おぼえておいた ギミックの オン・オフ（localStorage の文字）を読む。list の key が ぜんぶそろう。true だけが オン。
  // 何もない・こわれているときは ぜんぶ オフ
  static parseGimmicks(raw, list) {
    let data = null;
    try { data = JSON.parse(raw); } catch (e) { data = null; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
    return Object.fromEntries((list || []).map((g) => [g.key, data[g.key] === true]));
  }

  // あそびかた の ギミックの行（GIMMICKS から作る。ハプニングは ルーレットに出るものも書く）
  static gimmickRules(gimmicks, happenings = []) {
    return gimmicks.map((g) => {
      const line = `${g.emoji} ${g.name}：${g.desc}`;
      if (g.key !== 'happening' || !happenings.length) return line;
      return `${line}（${happenings.map((h) => `${h.emoji} ${h.name}`).join('・')}）`;
    });
  }

  // ハプニングの ルーレットの こま送り。count こを じゅんばんに 2しゅう以上 まわして target で とまる。
  // at は はじめからの ms（さいごが spin）。だんだん ゆっくりに なる
  static rouletteSteps(count, target, spin = Stage.ROULETTE_SPIN) {
    if (count <= 0) return [];
    const n = 2 * count + target + 1;
    return Array.from({ length: n }, (_, k) => ({ index: k % count, at: Math.round(spin * Math.pow(k / (n - 1), 1.7)) }));
  }

  // ハプニングの ログ（見出しと、なにが おきたか）。h は HAPPENINGS の1つ、detail は applyHappening の結果
  static happeningLog(h, detail, nameOf) {
    const head = `🎲 ハプニング！ ${h.emoji} ${h.name}`;
    const d = detail || {};
    let what = h.desc;
    if (h.key === 'double') what = `この ターンは ⭐が ぜんぶ ${d.multiplier || 2}ばい！`;
    else if (h.key === 'fullAmmo') what = 'みんなの たまが まんたんに なった！';
    else if (h.key === 'shuffle') what = 'みんなの ばしょが いれかわった！';
    else if (h.key === 'comeback') what = `${(d.winners || []).map(nameOf).join('・')} に ⭐+${d.points}！`;
    return [head, what];
  }

  // ---------- けっかの ログ・さいごの 賞・けっか画面（2026-12-23。DOM を使わない。テストあり） ----------

  // 当たり 1つぶんの ログ（[{ type, text }]。type は ログの色）。h は result.hits の1つ、nameOf は id → 名前。
  // つらぬく（h.pierce）・まもりを わった（h.brokeGuard）・1いボーナス（h.bounty。h.points の なかみ）・
  // ラストスパートの まもるで ふえた たま（h.gain）・うつで 当てて もどった たま（h.refund。2026-12-24）も 書く。
  // 1いボーナスは べつの行にして、⭐ の数は 2行で h.points に なる
  static hitLogs(h, nameOf) {
    const s = nameOf(h.shooterId), t = nameOf(h.targetId);
    const tama = h.pierce ? 'つらぬく たま' : 'たま';
    if (h.kind === 'blocked') return [{ type: 'block', text: `🛡️ ${t} が ${s} の たまを ふせいだ！${h.gain ? ` たま+${h.gain}` : ''}` }];
    if (h.kind === 'reflect') return [{ type: 'reflect', text: `🔁 ${t} が ${s} の ${tama}を はねかえした！` }];
    const bounty = h.bounty || 0;
    const plus = `⭐+${(h.points || 0) - bounty}${h.refund > 0 ? ` たま+${h.refund}` : ''}`;
    let text;
    if (h.byReflection) text = `💥 ${s} が はねかえした たまが ${t} に あたった！ ${plus}`;
    else if (h.brokeGuard) text = `💥 ${s} が ${t} の まもりを つらぬいた！ ${plus}`;
    else text = `${h.pierce ? '⚡' : '💥'} ${s} の ${tama}が ${t} に あたった！ ${plus}`;
    const lines = [{ type: 'hit', text }];
    if (bounty) lines.push({ type: 'hit', text: `👑 ${s} は 1いに あてた！ ⭐+${bounty}` });
    return lines;
  }

  // 弾どうしが ぶつかったときの ログ。c は result.clashes の1つ、trails は result.bulletTrails。
  // c.through（そのまま とぶ ふつうの弾の bulletId）が あれば、つらぬく だけ くだけて うつは とんでいった（2026-12-24）。
  // くだけた つらぬく は、その ステップに その ところで おわった 線（path の 長さは ステップ + 1）。名前は うった人（firedBy）
  static clashLog(c, trails = [], nameOf = (id) => id) {
    const through = (c && c.through) || [];
    if (!through.length) return '💥 たまどうしが ぶつかって きえた！';
    const who = (list) => [...new Set(list.map((tr) => tr.firedBy || tr.ownerId))].map(nameOf).join('・');
    const burst = trails.filter((tr) => {
      const end = tr.path && tr.path[tr.path.length - 1];
      return tr.pierce && tr.end === 'clash' && end && end.x === c.x && end.y === c.y && tr.path.length === c.step + 1;
    });
    const flying = through.map((id) => trails.find((tr) => tr.bulletId === id)).filter(Boolean);
    const a = burst.length ? `${who(burst)} の つらぬくが` : 'つらぬくが';
    const b = flying.length ? `${who(flying)} の たまは` : 'うつの たまは';
    return `💥 ${a} くだけた！ ${b} そのまま とぶ！`;
  }

  // 1ターンの 当たりと 弾どうしの ぶつかりの ログ（[{ type, text }]）。おきた ステップの 順。
  // 同じ ステップなら ぶつかりが 先（エンジンも 先に 見る）、当たりどうしは エンジンの 順のまま（sort は 安定）
  static resultLines(result, nameOf) {
    const trails = result.bulletTrails || [];
    const events = [
      ...(result.clashes || []).map((c) => ({ step: c.step || 0, order: 0, lines: [{ type: 'system', text: Stage.clashLog(c, trails, nameOf) }] })),
      ...(result.hits || []).map((h) => ({ step: h.step || 0, order: 1, lines: Stage.hitLogs(h, nameOf) })),
    ];
    events.sort((x, y) => x.step - y.step || x.order - y.order);
    return events.flatMap((e) => e.lines);
  }

  // 公開のときに 一覧に出す たま（id → 数）。before は ターンの はじめの たま、actions は result.actions、costs は ACTION_COSTS。
  // つかった たまだけ ひく（ためた・当てて もどった・ふせいで ふえた たまは 解決の あとで 一覧に 出る）
  static spentAmmo(before, actions, costs) {
    const out = new Map();
    for (const [id, n] of before) {
      const a = actions && actions.get(id);
      out.set(id, Math.max(0, n - ((a && costs[a.type]) || 0)));
    }
    return out;
  }

  // だれとも ならんでいない ターンに たまを ⭐ に かえたときの ログ。s は result.stars の1つ（{ id, points }）
  static starLog(name, s) { return `⭐ ${name} は たまを ⭐に かえた！ ⭐+${s.points}`; }

  // ⭐ に かえる ボタンの 書き方（mult は このターンの ⭐ の 倍率）
  static starNote(mult) { return `たま 1こ → ⭐${mult}`; }

  // でか⭐ が うつったときの ログ（move は result.bigStarMove。うつらなければ ''）
  static bigStarLog(move, nameOf) {
    if (!move) return '';
    if (move.from === null || move.from === undefined) return `🌟 ${nameOf(move.to)} が でか⭐を ゲット！`;
    return `🌟 ${nameOf(move.to)} が ${nameOf(move.from)} から でか⭐を うばった！`;
  }

  // じどうで きまった 人の お知らせ（ログにも 出す）。どれも 名前の ならび
  static autoNotes({ unaligned = [], full = [], onlyCharge = [] } = {}) {
    const notes = [];
    if (unaligned.length) notes.push(`${unaligned.join('・')} は だれとも ならんでいないので じどうで ためる`);
    if (full.length) notes.push(`${full.join('・')} は たまが いっぱいなので たま1こを ⭐に かえる`);
    if (onlyCharge.length) notes.push(`${onlyCharge.join('・')} は ためるしか できないので じどうで ためる`);
    return notes;
  }

  // だれとも ならんでいない人が みんなの前で えらぶときの お知らせ
  static calmHint(names) { return `${names.join('・')} は だれとも ならんでいない！ ためる？ ⭐に かえる？`; }

  // しあいの さいごの 賞で もらえる ⭐（賞ごとの points。でか⭐ は +3）。⭐ の ない 賞（2026-12-24 から うちまくり・
  // まもり名人・ドンマイ は 称号だけ）は「しょうごう ゲット！」
  static awardPlus(a) {
    const n = Number.isFinite(a.points) ? a.points : 1;
    return n > 0 ? `⭐+${n}` : 'しょうごう ゲット！';
  }

  // 賞の せつめい。かぞえた賞は 回数も（でか⭐ の value は ⭐ の数なので 書かない）
  static awardDesc(a) { return a.key === 'bigStar' ? a.desc : `${a.desc}（${a.value}かい）`; }

  // けっか画面の 1人ぶんの 数（あつめた は たまを ⭐ に かえた回数）
  static resultStats(p) { return `あてた ${p.landedCount}・あてられた ${p.hitCount}・あつめた ${p.gatherCount || 0}`; }

  static reducedMotion() {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  static wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

  static div(className, text) {
    const node = document.createElement('div');
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // ---------- 出す・消す ----------

  // ms 後に fn。clear() で取り消される
  later(fn, ms) {
    const id = setTimeout(() => { this.timers.delete(id); fn(); }, ms);
    this.timers.add(id);
  }

  // node を ms のあいだだけ演出の層に出す
  showFor(node, ms) {
    this.layer.append(node);
    this.later(() => node.remove(), ms);
  }

  // 出ている演出と予定をすべて消す（新しい試合を始めるとき）
  clear() {
    this.epoch++;
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
    this.layer.replaceChildren();
    this.confettiLayer.replaceChildren();
  }

  // ---------- コール ----------

  // ななめの帯に大きな文字を出すコール。hold ミリ秒たったら resolve する（コールはそのあと消えながら少し残る）
  call(kind, { text, sub = '', tag = '' }) {
    const t = Stage.TIMES[kind];
    const root = Stage.div(`call call-${kind}`);
    root.style.setProperty('--d', `${t.ms}ms`);
    root.style.setProperty('--n', Stage.textUnits(text, 4));
    root.append(Stage.div('call-slash'), Stage.div('call-line'));
    const body = Stage.div('call-body');
    if (tag) body.append(Stage.div('call-tag', tag));
    const textEl = Stage.div('call-text', text);
    // スマホでは、長いコールは空白のところで2行にする（いちばん長いことばに大きさを合わせる）
    const words = String(text).split(' ');
    if (words.length > 1 && Stage.textUnits(text) > 7) {
      textEl.classList.add('can-wrap');
      root.style.setProperty('--nw', Math.max(3, ...words.map((w) => Stage.textUnits(w))));
    }
    body.append(textEl);
    if (sub) body.append(Stage.div('call-sub', sub));
    root.append(body);
    this.showFor(root, t.ms);
    return Stage.wait(t.hold);
  }

  // ターンのはじめのコール（callFor の結果を出す）。1ターン目は「よーい…」から「スタート！」。
  // ラストスパートは、ほのおの帯のあとに「わざ パワーアップ！」のカード
  async turnCall(c) {
    const epoch = this.epoch;
    if (c.kind === 'spurt' && c.powers) {
      await this.call('spurt', c);
      if (epoch !== this.epoch) return undefined;
      return this.powerUp(c.powers);
    }
    if (c.kind !== 'start') return this.call(c.kind, c);
    await this.call('ready', { text: 'よーい…' });
    if (epoch !== this.epoch) return undefined;
    this.later(() => this.burst(innerWidth / 2, innerHeight / 2, 30), 120);
    return this.call('start', c);
  }

  // 「わざ パワーアップ！」のカード。items は powerUps() の形（アイコン・わざの名前・つよくなったこと）。
  // カードが ぽんと出て、5つの わざが 順番に ぴょん。hold ミリ秒たったら resolve する
  powerUp(items) {
    const t = Stage.TIMES.power;
    const root = Stage.div('power');
    root.style.setProperty('--d', `${t.ms}ms`);
    const card = Stage.div('power-card');
    card.append(Stage.div('power-head', 'わざ パワーアップ！'));
    const grid = Stage.div('power-grid');
    items.forEach((it, i) => {
      const tile = Stage.div('power-tile');
      tile.style.setProperty('--i', i);
      tile.append(Stage.div('power-icon', it.icon), Stage.div('power-name', it.name), Stage.div('power-note', it.note));
      grid.append(tile);
    });
    card.append(grid);
    root.append(card);
    this.showFor(root, t.ms);
    // カードが ひらいたところで、左右のはしから 外へ 紙吹雪（まん中の文字に かぶらないように）
    this.later(() => {
      const r = card.getBoundingClientRect();
      this.burst(r.left, r.top + r.height / 2, 16, 'left');
      this.burst(r.right, r.top + r.height / 2, 16, 'right');
    }, 200);
    return Stage.wait(t.hold);
  }

  // 「せーの… ドン！」（行動を同時に見せる直前）
  sene() {
    const t = Stage.TIMES.sene;
    const root = Stage.div('call call-sene');
    root.style.setProperty('--d', `${t.ms}ms`);
    const body = Stage.div('call-body');
    body.append(Stage.div('sene-a', 'せーの…'), Stage.div('sene-burst'), Stage.div('sene-b', 'ドン！'));
    root.append(body);
    this.showFor(root, t.ms);
    return Stage.wait(t.hold);
  }

  // 試合終了のコール。紙吹雪を左右から飛ばす
  gameSet() {
    const done = this.call('gameset', { text: 'しゅうりょう〜！', tag: 'GAME SET' });
    this.later(() => {
      this.burst(0, innerHeight * 0.62, 40, 'right');
      this.burst(innerWidth, innerHeight * 0.62, 40, 'left');
    }, 260);
    return done;
  }

  // ---------- VS カットイン ----------

  // pairs: [[{ name, color }, { name, color }], ...]（左・右）。rest は出しきれなかった組の数
  vs(pairs, { final = false, rest = 0 } = {}) {
    const t = Stage.TIMES[final ? 'vsFinal' : 'vs'];
    const root = Stage.div(final ? 'vs final' : 'vs');
    root.style.setProperty('--d', `${t.ms}ms`);
    root.style.setProperty('--rows', Math.max(1, pairs.length));
    const band = Stage.div('vs-band');
    if (final) band.append(Stage.div('vs-head', 'ファイナル たいけつ！'));
    const rows = Stage.div('vs-rows');
    const side = (cls, p) => {
      const box = Stage.div(`vs-side ${cls}`);
      box.style.setProperty('--c', p.color);
      const name = Stage.div('vs-name', p.name);
      const units = Stage.textUnits(p.name, 3);
      name.style.setProperty('--n', units);
      name.style.setProperty('--n2', Math.ceil(units / 2)); // スマホで2行にするとき
      if (units > 5) name.classList.add('long');
      box.append(name);
      return box;
    };
    pairs.forEach(([a, b], i) => {
      const row = Stage.div('vs-row');
      row.style.setProperty('--i', i);
      row.append(side('vs-left', a), Stage.div('vs-mark', 'VS'), side('vs-right', b));
      rows.append(row);
    });
    band.append(rows);
    const wrap = Stage.div('vs-wrap');
    wrap.append(band);
    if (rest > 0) wrap.append(Stage.div('vs-more', `ほか ${rest}くみ`));
    root.append(wrap);
    this.showFor(root, t.ms + Stage.VS_ROW_DELAY * pairs.length);
    return Stage.wait(t.hold);
  }

  // ---------- ハプニングの ルーレット ----------

  // カードの まどで items（HAPPENINGS）の アイコンと名前が まわって、result で とまり、なにが おこるか（desc）を出す。
  // 「視差効果を減らす」なら まわさずに けっかだけ。hold ミリ秒たったら resolve する
  roulette(items, result) {
    const still = Stage.reducedMotion();
    const t = Stage.TIMES[still ? 'rouletteStill' : 'roulette'];
    const root = Stage.div('roulette');
    root.style.setProperty('--d', `${t.ms}ms`);
    // 名前の大きさは いちばん長い名前に合わせる（まわっているあいだに 大きさが かわらないように）
    root.style.setProperty('--n', Math.max(4, ...[...items, result].map((it) => Stage.textUnits(it.name))));
    const card = Stage.div('roulette-card');
    const win = Stage.div('roulette-window');
    const item = Stage.div('roulette-item');
    const emoji = Stage.div('roulette-emoji');
    const name = Stage.div('roulette-name');
    item.append(emoji, name);
    win.append(item);
    card.append(Stage.div('roulette-head', '🎲 ハプニング！'), win, Stage.div('roulette-desc', result.desc));
    root.append(card);
    const show = (it) => { emoji.textContent = it.emoji; name.textContent = it.name; };
    const land = () => {
      show(result);
      root.dataset.result = result.key;
      root.classList.add('landed');
    };
    if (still) {
      land();
    } else {
      const steps = Stage.rouletteSteps(items.length, Math.max(0, items.findIndex((it) => it.key === result.key)));
      show(steps.length ? items[steps[0].index] : result);
      steps.slice(1, -1).forEach((s) => this.later(() => {
        show(items[s.index]);
        // こま送りのたびに 上から すとんと
        item.animate?.([{ transform: 'translateY(-30%)', opacity: 0.3 }, { transform: 'none', opacity: 1 }], { duration: 90, easing: 'ease-out' });
      }, s.at));
      this.later(() => {
        land();
        this.burstFrom(win, 24);
      }, Stage.ROULETTE_SPIN);
    }
    this.showFor(root, t.ms);
    return Stage.wait(t.hold);
  }

  // ---------- 紙吹雪 ----------

  // 紙1まい。たまに ⭐ や ✨ の絵文字にする
  static piece(extra) {
    const p = document.createElement('i');
    const r = Math.random();
    if (r < 0.1) {
      p.className = `cf emoji ${extra}`;
      p.textContent = Stage.CONFETTI_EMOJI[Math.floor(Math.random() * Stage.CONFETTI_EMOJI.length)];
    } else {
      p.className = `cf ${r < 0.35 ? 'round' : r < 0.55 ? 'ribbon' : ''} ${extra}`;
      p.style.background = Stage.CONFETTI_COLORS[Math.floor(Math.random() * Stage.CONFETTI_COLORS.length)];
    }
    return p;
  }

  // (x, y) から紙吹雪をぱっと飛ばす。dir: 'up'（上に広がる）・'right'・'left'（その向きへ斜め上に）
  burst(x, y, count = 36, dir = 'up') {
    if (!this.confettiLayer || Stage.reducedMotion()) return;
    const batch = Stage.div('cf-batch');
    const reach = Math.min(1, Math.max(0.55, innerWidth / 900)); // 小さな画面では近くに
    let longest = 0;
    for (let i = 0; i < count; i++) {
      const p = Stage.piece('burst');
      const base = dir === 'right' ? -55 : dir === 'left' ? -125 : -90;
      const spread = dir === 'up' ? 75 : 30;
      const ang = (base + (Math.random() * 2 - 1) * spread) * Math.PI / 180;
      const dist = (140 + Math.random() * 260) * reach;
      const t = 1000 + Math.random() * 600;
      longest = Math.max(longest, t);
      p.style.left = `${x}px`;
      p.style.top = `${y}px`;
      p.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
      p.style.setProperty('--dy', `${Math.sin(ang) * dist}px`);
      p.style.setProperty('--fall', `${(120 + Math.random() * 160) * reach}px`);
      p.style.setProperty('--r', `${Math.round((Math.random() * 2 - 1) * 720)}deg`);
      p.style.setProperty('--t', `${Math.round(t)}ms`);
      batch.append(p);
    }
    this.confettiLayer.append(batch);
    this.later(() => batch.remove(), longest + 100);
  }

  // node のまん中から紙吹雪
  burstFrom(node, count = 30) {
    if (!node) return;
    const r = node.getBoundingClientRect();
    this.burst(r.left + r.width / 2, r.top + r.height / 2, count);
  }

  // 上から紙吹雪を ms のあいだ降らせる（そのあと降りきったら消える）
  rain(ms = Stage.RAIN_MS) {
    if (!this.confettiLayer || Stage.reducedMotion()) return;
    const epoch = this.epoch;
    const end = performance.now() + ms;
    const perWave = innerWidth < 600 ? 6 : 10;
    const wave = () => {
      if (epoch !== this.epoch) return;
      const batch = Stage.div('cf-batch');
      let longest = 0;
      for (let i = 0; i < perWave; i++) {
        const p = Stage.piece('rain');
        const t = 2200 + Math.random() * 1400;
        const delay = Math.random() * 200;
        longest = Math.max(longest, t + delay);
        p.style.left = `${Math.random() * 100}%`;
        p.style.setProperty('--dx', `${Math.round((Math.random() * 2 - 1) * 80)}px`);
        p.style.setProperty('--r', `${Math.round((Math.random() * 2 - 1) * 900)}deg`);
        p.style.setProperty('--t', `${Math.round(t)}ms`);
        p.style.animationDelay = `${Math.round(delay)}ms`;
        batch.append(p);
      }
      this.confettiLayer.append(batch);
      this.later(() => batch.remove(), longest + 100);
      if (performance.now() + Stage.RAIN_GAP_MS < end) this.later(wave, Stage.RAIN_GAP_MS);
    };
    wave();
  }

  // ---------- 小さな ぴょん（Web Animations。終わったら何も残らない） ----------

  // 出てきたボタンなどを順番に はずませる
  static bounceIn(nodes, step = 30) {
    if (Stage.reducedMotion()) return;
    // 明るさ（opacity）は動かさない。押せないあいだの暗さはボタン自身の見た目にまかせる
    // （ここで明るさも動かすと、押せないボタンが一瞬 明るく見えて ちらつく）
    [...nodes].forEach((n, i) => n.animate?.([
      { transform: 'translateY(18px) scale(.6)' },
      { transform: 'translateY(-4px) scale(1.06)', offset: 0.65 },
      { transform: 'none' },
    ], { duration: 280, delay: i * step, easing: 'cubic-bezier(.2,.9,.3,1)', fill: 'backwards' }));
  }

  // 1つを ぽんと大きくして戻す
  static pop(node) {
    if (!node || Stage.reducedMotion()) return;
    node.animate?.([
      { transform: 'scale(.6)', opacity: 0 },
      { transform: 'scale(1.12)', opacity: 1, offset: 0.6 },
      { transform: 'none', opacity: 1 },
    ], { duration: 320, easing: 'ease-out' });
  }
}

// 出している時間（ms）と、ゲームを待たせる時間（hold）。hold のあとは消えながら次へ進む
Stage.TIMES = {
  ready: { ms: 700, hold: 550 },      // よーい…
  start: { ms: 950, hold: 700 },      // スタート！（1ターン目）
  round: { ms: 800, hold: 620 },      // ターン N（帯が出ていくのと同時に駒が動きだす）
  spurt: { ms: 1250, hold: 950 },     // 🔥 ラストスパート！（帯が出ていくところで「わざ パワーアップ！」）
  power: { ms: 1750, hold: 1500 },    // わざ パワーアップ！（ラストスパートの コール全体で 約2.5秒）
  final: { ms: 2100, hold: 1900 },    // ファイナル ターン！
  vs: { ms: 950, hold: 880 },         // VS カットイン（帯が引きはじめたら、盤の上の いなずまへ）
  vsFinal: { ms: 1200, hold: 1120 },  // ファイナル たいけつ！
  sene: { ms: 650, hold: 420 },       // せーの… ドン！（ドン！のところで吹き出しが出はじめる）
  gameset: { ms: 1800, hold: 1650 },  // しゅうりょう〜！
  roulette: { ms: 2400, hold: 2150 }, // ハプニングの ルーレット（ROULETTE_SPIN まわって とまり、なにが おこるかを 読む。ぜんぶで 約2秒）
  rouletteStill: { ms: 1600, hold: 1350 }, // 視差効果を減らす: まわさずに けっかだけ
};
Stage.ROULETTE_SPIN = 1150; // ルーレットが まわっている時間
Stage.VS_MAX = 3;           // VS に並べる組の数（ほかは「ほか Nくみ」）
Stage.VS_ROW_DELAY = 70;    // VS の2組目からの ずらし（CSS と同じ）
Stage.RAIN_GAP_MS = 220;    // 紙吹雪を降らせる間隔
Stage.RAIN_MS = 3000;       // 結果画面で紙吹雪を降らせる時間
Stage.CONFETTI_COLORS = ['#ff4fa3', '#feca57', '#48dbfb', '#2ed573', '#a29bfe', '#ff9f43', '#ffffff', '#ff6b81'];
Stage.CONFETTI_EMOJI = ['⭐', '✨', '🎉'];

if (typeof module !== 'undefined' && module.exports) module.exports = { Stage };

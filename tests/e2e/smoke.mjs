// 画面の通し確認。インストール済みの Google Chrome を playwright-core で動かす。
// 使い方: node tests/e2e/smoke.mjs [シナリオ名]
//   BASE_URL があればその URL を開く（なければ file:// で index.html）。
//   SCRATCH があればスクリーンショットをそこへ保存する。
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BASE = process.env.BASE_URL || pathToFileURL(resolve(ROOT, 'index.html')).href;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function assert(cond, msg) { if (!cond) throw new Error(msg); }


// ==================== 共通ヘルパー ====================
// 開始画面で人数・種類・設定を入れて開始する。names[i] が '' なら名前欄を空にする。
// mapSize は 'auto'（おまかせ）か 5/7/9。盤の大きさと持ち時間は「こまかい設定」の中にある。
// gimmicks は オンにする ギミックの key の配列（ほかは オフにする）。null なら さわらない（おぼえているまま）。
// onReady は スタートを押す前に呼ぶ（開始画面を しらべるため）
async function setup(page, { names = ['', ''], types = [], mapSize = 'auto', maxTurns = 6, timeLimit = 0, gimmicks = null, onReady = null } = {}) {
  await page.goto(BASE);
  await page.waitForSelector('#start-btn');
  let rows = await page.locator('.player-row').count();
  while (rows < names.length) { await page.click('#add-player-btn'); rows++; }
  for (let i = 0; i < names.length; i++) {
    const row = page.locator('.player-row').nth(i);
    await row.locator('input.player-name').fill(names[i]);
    const want = types[i] || 'human';
    if ((await row.locator('button.player-type').getAttribute('data-type')) !== want) await row.locator('button.player-type').click();
  }
  await page.selectOption('#max-turns', String(maxTurns));
  if (mapSize !== 'auto' || timeLimit !== 0) {
    await page.locator('details.advanced summary').click();
    await page.selectOption('#map-size', String(mapSize));
    await page.selectOption('#time-limit', String(timeLimit));
  }
  if (gimmicks) {
    const toggles = page.locator('.gimmick-toggle');
    const n = await toggles.count();
    assert(n > 0, 'ギミックの ボタンがない');
    for (let i = 0; i < n; i++) {
      const t = toggles.nth(i);
      const on = (await t.getAttribute('aria-pressed')) === 'true';
      if (on !== gimmicks.includes(await t.getAttribute('data-key'))) await t.click();
    }
  }
  if (onReady) await onReady();
  await page.click('#start-btn');
}

const coverVisible = (page) => page.locator('#cover').isVisible();
async function tapCover(page) { await sleep(450); await page.locator('#cover-btn').click({ timeout: 2000 }).catch(() => {}); await sleep(100); }
const enabledActions = (page) => page.locator('.action-btn:not([disabled])');
const targetPadShown = (page) => page.locator('#target-pad.show').isVisible();
// だれとも ならんでいない ターンの 2たく（🔋 ためる・⭐ に かえる。みんなの前で えらぶ）が 出ているか。出ていれば ためるで すすめる
const calmShown = async (page) => (await page.locator('#action-panel.calm').count()) > 0;
async function passCalm(page) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1500 }).catch(() => {}); await sleep(100); }

// 結果画面が出ていればボーナス発表を進めて、順位が見えたら true
async function stepResult(page) {
  if (!(await page.locator('#result-overlay').isVisible())) return false;
  if (await page.locator('#final-stage').isVisible()) return true;
  await sleep(450);
  await page.locator('#bonus-next-btn').click({ timeout: 1000 }).catch(() => {});
  return false;
}

// 結果画面（順位）が出るまで、目隠し画面を進め、使える行動をランダムに選び続ける
async function playUntilResult(page, { maxMs = 150000, onBonus = null } = {}) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (onBonus && await page.locator('#bonus-stage').isVisible()) { await onBonus(); onBonus = null; }
    if (await stepResult(page)) return Date.now() - start;
    if (await page.locator('#result-overlay').isVisible()) continue;
    if (await coverVisible(page)) { await tapCover(page); continue; }
    if (await targetPadShown(page)) { await page.locator('.target-btn').first().click({ timeout: 1000 }).catch(() => {}); continue; }
    const acts = enabledActions(page);
    const n = await acts.count();
    if (n > 0) {
      await acts.nth(Math.floor(Math.random() * n)).click({ timeout: 1000 }).catch(() => {});
      await sleep(100);
      continue;
    }
    await sleep(150);
  }
  throw new Error(`${maxMs}ms 以内に結果画面にたどり着かない`);
}

// 結果画面（ボーナス発表か順位）が出るまで遊ぶ。うてるときは うつ を選ぶ（うちまくり賞が出るように）
async function playUntilOverlay(page, maxMs = 150000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (await page.locator('#result-overlay').isVisible()) return;
    if (await coverVisible(page)) { await tapCover(page); continue; }
    if (await targetPadShown(page)) { await sleep(450); await page.locator('.target-btn').first().click({ timeout: 1000 }).catch(() => {}); continue; }
    if (await enabledActions(page).count() > 0) {
      const shoot = page.locator('.action-btn[data-action=shoot]:not([disabled])');
      await (await shoot.count() ? shoot : page.locator('.action-btn[data-action=charge]')).click({ timeout: 1000 }).catch(() => {});
      await sleep(150);
      continue;
    }
    await sleep(150);
  }
  throw new Error(`${maxMs}ms 以内に結果画面が出ない`);
}

// 目隠し画面を進めて、最初に ないしょの 選択画面（押せる行動ボタン）が出るまで待つ。
// だれとも ならんでいない ターンの 2たくは ためるで すすめる
async function waitForChoice(page, maxMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (await coverVisible(page)) { await tapCover(page); continue; }
    if (await calmShown(page)) { await passCalm(page); continue; }
    if (await enabledActions(page).count() > 0) return;
    if (await page.locator('#result-overlay').isVisible()) throw new Error('選択画面が出ないまま終わった');
    await sleep(150);
  }
  throw new Error('選択画面が出ない');
}

// 「うつ」を押し続けて、「だれを ねらう？」が出るまで進める（うてなければ ためる で次へ）。
// 1試合で出ないこともある（1%ほど）ので、そのときは「もう1回」で続ける。
async function untilTargetPad(page, maxMs = 240000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (await targetPadShown(page)) return;
    if (await page.locator('#result-overlay').isVisible()) {
      if (await stepResult(page)) await page.locator('#replay-btn').click();
      continue;
    }
    if (await coverVisible(page)) { await tapCover(page); continue; }
    if (await enabledActions(page).count() > 0) {
      const shoot = page.locator('.action-btn[data-action=shoot]:not([disabled])');
      if (await shoot.count()) await shoot.click();
      else await page.locator('.action-btn[data-action=charge]').click();
      await sleep(150);
      continue;
    }
    await sleep(150);
  }
  throw new Error('「だれを ねらう？」が出ない');
}
const logText = (page) => page.locator('#log-panel').innerText();

// 演出の層（#stage）に出たものと、結果画面が出た時刻を window.__stageLog に記録する（page.goto より前に呼ぶ）
async function recordStage(page) {
  await page.addInitScript(() => {
    window.__stageLog = [];
    document.addEventListener('DOMContentLoaded', () => {
      const turn = () => document.getElementById('turn-info').textContent;
      new MutationObserver((muts) => {
        for (const m of muts) for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          window.__stageLog.push({ kind: 'stage', cls: n.className, text: n.textContent, turn: turn(), t: performance.now(),
            names: [...n.querySelectorAll('.vs-name')].map((e) => e.textContent) });
        }
      }).observe(document.getElementById('stage'), { childList: true });
      const ov = document.getElementById('result-overlay');
      new MutationObserver(() => window.__stageLog.push({ kind: 'overlay', shown: !ov.classList.contains('hidden'),
        bonus: !document.getElementById('bonus-stage').classList.contains('hidden'), t: performance.now() }))
        .observe(ov, { attributes: true, attributeFilter: ['class'] });
    });
  });
}
const stageLog = (page) => page.evaluate(() => window.__stageLog);

// 演出の層の中が どれも押せない（pointer-events: none）か、画面のあちこちを押しても演出に当たらないか
// （ラストスパートの ほのおの ふち #heat-edge も 演出の層）
const overlaysBlockNothing = (page) => page.evaluate(() => {
  const layers = [document.getElementById('stage'), document.getElementById('confetti'), document.getElementById('heat-edge')];
  const all = layers.flatMap((l) => [l, ...l.querySelectorAll('*')]);
  const catching = all.filter((e) => getComputedStyle(e).pointerEvents !== 'none').map((e) => e.className || e.id);
  const hits = [];
  for (let i = 1; i < 10; i++) {
    for (let j = 1; j < 10; j++) {
      const t = document.elementFromPoint(innerWidth * i / 10, innerHeight * j / 10);
      if (t && layers.some((l) => l.contains(t))) hits.push(t.className || t.id);
    }
  }
  return { shown: all.length - layers.length, catching, hits };
});

// ==================== シナリオ ====================
const scenarios = {
  async loadCheck(page) {
    await page.goto(BASE);
    await sleep(2000);
    const ok = await page.evaluate(() => typeof GameManager === 'function' && typeof GameRenderer === 'function');
    assert(ok, 'GameManager / GameRenderer がグローバルにない');
  },

  // 2人で6ターン: ラストスパートは5ターン目に1回だけ、ボーナス発表のあとに順位
  async fullGame2Humans(page) {
    await setup(page, { names: ['あ', 'い'], maxTurns: 6 });
    let bonusTitle = null;
    const ms = await playUntilResult(page, { maxMs: 150000, onBonus: async () => {
      bonusTitle = await page.locator('#bonus-card .bonus-title').innerText();
      if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/bonus.png` });
    } });
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/result.png` });
    assert(await page.locator('.result-row').count() === 2, '結果の行数が 2 ではない');
    const rows = await page.locator('.result-row').allInnerTexts();
    assert(rows.every((t) => t.includes('⭐')), `順位に ⭐ がない: ${rows.join(' / ')}`);
    // けっかの 数は あてた・あてられた・あつめた（盤の ⭐ を ひろう は なくなった）
    const stats = await page.locator('.result-stats').allInnerTexts();
    assert(stats.every((t) => /^あてた \d+・あてられた \d+・あつめた \d+$/.test(t)), `けっかの 数が ちがう: ${stats.join(' / ')}`);
    const text = await logText(page);
    assert(!/ひろった|ふってきた|2ばい/.test(text), `ログに 盤の ⭐・⭐2ばい の ことばが のこっている`);
    const spurts = text.split('\n').filter((l) => l.includes('ラストスパート'));
    assert(spurts.length === 1 && spurts[0].startsWith('[T5]'), `ラストスパートの告知が5ターン目に1回ではない: ${spurts.join(' / ')}`);
    const awarded = text.includes('賞:');
    assert(awarded === (bonusTitle !== null), `ボーナスの記録 (${awarded}) と発表画面 (${bonusTitle}) が合わない`);
    console.log(`  (${Math.round(ms / 1000)} 秒で終了、ボーナス: ${bonusTitle || 'なし'})`);
  },

  // 6人で 6ターン（ふつう 約60秒。さいごの ターンは スローモーションで ながいので、ほかの しごとで おそいときの ために よゆうを とる）
  async oneHumanFiveCpu(page) {
    await setup(page, { names: ['', '', '', '', '', ''], types: ['human', 'cpu', 'cpu', 'cpu', 'cpu', 'cpu'], mapSize: 9, maxTurns: 6 });
    await playUntilResult(page, { maxMs: 240000 });
    assert(await page.locator('.result-row').count() === 6, '結果の行数が 6 ではない');
  },

  async doubleTapDoesNotSkip(page) {
    await setup(page, { names: ['', '', ''], mapSize: 5 });
    await waitForChoice(page);
    await page.locator('.action-btn[data-action=charge]').dblclick();
    await sleep(200);
    assert(await coverVisible(page), '2度押しのあと目隠し画面が出ていない');
    assert(await page.locator('.action-btn[data-action=charge]').isDisabled(), '2度押しのあとも行動ボタンが押せる');
  },

  async timeLimitAutoCharges(page) {
    await setup(page, { names: ['', '', '', ''], mapSize: 5, timeLimit: 5 });
    const start = Date.now();
    let doneTurn = null;
    while (Date.now() - start < 60000) {
      const text = await logText(page);
      const m = text.match(/\[T(\d+)\][^\n]*じかんぎれ/);
      if (m) doneTurn = Number(m[1]);
      if (doneTurn !== null && text.includes(`--- ターン ${doneTurn + 1} ---`)) break;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      await sleep(200);
    }
    const text = await logText(page);
    assert(doneTurn !== null, '「じかんぎれ」が出なかった');
    const heads = [...text.matchAll(/--- ターン (\d+) ---/g)].map(m => Number(m[1]));
    assert(heads.length >= 2 && heads.every((n, i) => n === i + 1), `ターン見出しが重複または欠落: ${heads.join(',')}`);
  },

  async emptyNameGetsDefault(page) {
    await setup(page, { names: ['', ''], types: ['human', 'cpu'] });
    await sleep(800);
    const info = await page.locator('#players-info').innerText();
    assert(info.includes('プレイヤー1') && info.includes('CPU2'), `既定の名前が入っていない: ${info}`);
  },

  async layoutPortraitLandscape(page, ctx) {
    for (const [label, w, h] of [['portrait', 820, 1180], ['landscape', 1180, 820]]) {
      const p = await ctx.context.newPage();
      p.on('pageerror', (e) => ctx.errors.push(`pageerror(${label}): ${e.message}`));
      await p.setViewportSize({ width: w, height: h });
      await setup(p, { names: ['', ''], mapSize: 7 });
      await waitForChoice(p);
      const canvas = await p.locator('#game-canvas').boundingBox();
      const panel = await p.locator('#action-panel').boundingBox();
      const m = await p.evaluate(() => ({ sw: document.scrollingElement.scrollWidth, iw: innerWidth, ih: innerHeight,
        logShown: getComputedStyle(document.getElementById('right-panel')).display !== 'none' }));
      if (process.env.SCRATCH) await p.screenshot({ path: `${process.env.SCRATCH}/${label}.png` });
      assert(canvas.width >= 300, `${label}: 盤面が小さすぎる (${canvas.width}px)`);
      assert(m.sw <= m.iw, `${label}: 横にはみ出している (${m.sw} > ${m.iw})`);
      assert(panel.y >= 0 && panel.y + panel.height <= m.ih + 1, `${label}: 行動パネルが画面からはみ出している`);
      if (label === 'portrait') {
        assert(canvas.width >= 0.75 * m.iw, `portrait: 盤面が画面幅の 75% 未満 (${canvas.width}/${m.iw})`);
        assert(!m.logShown, 'portrait: ログが表示されたまま');
      }
      await p.close();
    }
  },

  async resizeMidGame(page) {
    await page.setViewportSize({ width: 820, height: 1180 });
    await setup(page, { names: ['', ''], mapSize: 7 });
    await sleep(600);
    await page.setViewportSize({ width: 1180, height: 820 });
    await sleep(2000);
    const canvas = await page.locator('#game-canvas').boundingBox();
    const box = await page.locator('#game-container').boundingBox();
    assert(canvas.width <= box.width + 1 && canvas.height <= box.height + 1, `盤面が枠からはみ出している (${canvas.width}x${canvas.height} > ${box.width}x${box.height})`);
  },

  async tabletMeta(page) {
    await page.goto(BASE);
    const r = await page.evaluate(() => ({
      apple: !!document.querySelector('meta[name="apple-mobile-web-app-capable"][content="yes"]'),
      mobile: !!document.querySelector('meta[name="mobile-web-app-capable"][content="yes"]'),
      overscroll: getComputedStyle(document.documentElement).overscrollBehaviorY,
    }));
    assert(r.apple && r.mobile, 'ホーム画面用の meta タグがない');
    assert(r.overscroll === 'none', `overscroll-behavior が none ではない (${r.overscroll})`);
  },

  // 「じゅんびOK」の2度押しが、その下に ある 行動ボタン（5つの まん中あたり）に 当たって 行動が きまらない。
  // 下の ボタンが どれでも 使えるように、たまは 2こ にしておく
  async coverDoubleTapDoesNotChoose(page) {
    await ammoOneEachTurn(page, 2);
    await setup(page, { names: ['', '', ''], mapSize: 5 });
    const start = Date.now();
    while (!(await coverVisible(page))) {
      assert(Date.now() - start < 60000, '目隠し画面が出ない');
      if (await calmShown(page)) { await passCalm(page); continue; }
      await sleep(150);
    }
    await sleep(450);
    const cb = await page.locator('#cover-btn').boundingBox();
    const boxes = await page.locator('#action-buttons .action-btn').evaluateAll((els) => els.filter((e) => getComputedStyle(e).display !== 'none')
      .map((e) => { const r = e.getBoundingClientRect(); return { action: e.dataset.action, x: r.x, y: r.y, width: r.width, height: r.height }; }));
    const hit = boxes.map((gb) => ({ action: gb.action, x1: Math.max(cb.x, gb.x), x2: Math.min(cb.x + cb.width, gb.x + gb.width),
      y1: Math.max(cb.y, gb.y), y2: Math.min(cb.y + cb.height, gb.y + gb.height) })).find((o) => o.x1 < o.x2 && o.y1 < o.y2);
    assert(hit, '「じゅんびOK」と 行動ボタンが重なっていない（テストの前提が崩れた）');
    await page.mouse.dblclick((hit.x1 + hit.x2) / 2, (hit.y1 + hit.y2) / 2);
    await sleep(600);
    assert(!(await coverVisible(page)), `「じゅんびOK」の2度押しで行動が決まってしまった（下の ボタン: ${hit.action}）`);
    assert(await page.locator(`.action-btn[data-action=${hit.action}]`).isEnabled(), `テストの前提が崩れた: 下の ${hit.action} が 使えない`);
    assert(await enabledActions(page).count() > 0, '選択画面が開いていない');
  },

  async boardStaysSquare(page, ctx) {
    for (const [label, w, h] of [['portrait', 820, 1180], ['landscape', 1180, 820]]) {
      const p = await ctx.context.newPage();
      p.on('pageerror', (e) => ctx.errors.push(`pageerror(${label}): ${e.message}`));
      await p.setViewportSize({ width: w, height: h });
      // 5人（人数が 奇数なら、まんなかの人が 2人を ねらえる 3人組が できる）
      await setup(p, { names: ['', '', '', '', ''], types: ['human', 'cpu', 'cpu', 'cpu', 'cpu'], mapSize: 5, maxTurns: 12 });
      await waitForChoice(p);
      const square = async (when) => {
        await sleep(450);
        const b = await p.locator('#game-canvas').boundingBox();
        assert(Math.abs(b.width - b.height) <= 1, `${label} ${when}: 盤面が正方形でない (${b.width}x${b.height})`);
      };
      await square('選択画面');
      await untilTargetPad(p);
      await square('「だれを うつ？」表示中');
      await p.close();
    }
  },

  async confirmBackDuringGame(page) {
    await setup(page, { names: ['', ''], mapSize: 7 });
    await sleep(500);
    let seen = null;
    page.on('dialog', (d) => { seen = d.type(); d.dismiss().catch(() => {}); });
    await page.evaluate(() => history.back());
    await sleep(1000);
    assert(seen === 'confirm', `対戦中に「戻る」をしても確認が出ない (dialog: ${seen})`);
    assert(await page.locator('#setup-overlay').isHidden(), '対戦画面から離れてしまった');
  },

  async confirmLeaveDuringGame(page, ctx) {
    const closeAndWatch = async (p) => {
      let seen = null;
      p.on('dialog', (d) => { seen = d.type(); d.accept().catch(() => {}); });
      await p.close({ runBeforeUnload: true });
      await sleep(1000);
      return seen;
    };
    const idle = await ctx.context.newPage();
    await idle.goto(BASE);
    await idle.locator('.player-name').first().click();
    assert(await closeAndWatch(idle) === null, '開始画面で離れようとしても確認が出てしまう');
    await setup(page, { names: ['', ''], mapSize: 7 });
    await sleep(500);
    assert(await closeAndWatch(page) === 'beforeunload', '対戦中に離れようとしても確認が出ない');
  },

  // ねらえる相手が2人以上なら名前のボタンが出て、「やめる」で5つのボタンに戻る。
  // ⚡ つらぬく も うつ と おなじ「だれを ねらう？」で 相手を えらび、公開で つらぬく が 出る（たまは いつも 2こ）
  async targetPadNamesTargets(page) {
    await ammoOneEachTurn(page, 2);
    // 2026-12-24 から 人数が 偶数なら いつも 1対1。2人を ねらえるのは 3人組の まんなかの人だけなので、5人で ためす
    const names = ['あか', 'みどり', 'きいろ', 'あお', 'ぴんく'];
    await setup(page, { names, types: ['human', 'cpu', 'cpu', 'cpu', 'cpu'], mapSize: 5, maxTurns: 12 });
    await untilTargetPad(page);
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/target-pad.png` });
    const labels = await page.locator('.target-btn').allInnerTexts();
    assert(labels.length >= 2, `相手のボタンが2つ以上ない: ${labels.join(',')}`);
    assert(labels.every((t) => names.slice(1).some((n) => t.includes(n))), `ボタンに相手の名前がない: ${labels.join(',')}`);
    assert(await page.locator('#action-buttons').isHidden(), '「だれを ねらう？」のあいだも5つのボタンが見えている');
    assert((await page.locator('#target-title').innerText()) === '🔫 だれを ねらう？', `うつ の 見出しが ちがう: ${await page.locator('#target-title').innerText()}`);
    await sleep(450); // 出た直後は2度押し対策で反応しない
    await page.locator('#target-cancel').click();
    await sleep(150);
    assert(!(await targetPadShown(page)), '「やめる」で閉じない');
    assert(await page.locator('.action-btn[data-action=charge]').isEnabled(), '「やめる」のあと ためる が押せない');
    // つらぬく も おなじ 相手の ボタン
    await sleep(450);
    const pierce = page.locator('.action-btn[data-action=pierce]');
    assert(await pierce.isEnabled(), 'たま 2こ なのに つらぬく が押せない');
    await pierce.click();
    await sleep(450);
    assert(await targetPadShown(page), 'つらぬく で「だれを ねらう？」が出ない');
    assert((await page.locator('#target-title').innerText()) === '⚡ だれを ねらう？', `つらぬく の 見出しが ちがう: ${await page.locator('#target-title').innerText()}`);
    const again = await page.locator('.target-btn').allInnerTexts();
    assert(JSON.stringify(again) === JSON.stringify(labels), `つらぬく の 相手が うつ と ちがう: ${again.join(',')} / ${labels.join(',')}`);
    const turn = Number((await page.locator('#turn-info').innerText()).match(/ターン (\d+)/)[1]);
    await page.locator('.target-btn').first().click();
    await sleep(300);
    assert(await coverVisible(page), '相手を選んでも決まらない');
    // 公開で あか の つらぬく が ログに出る（方向つき）
    const start = Date.now();
    let line = null;
    while (Date.now() - start < 20000 && !line) {
      line = (await logText(page)).split('\n').find((l) => l.startsWith(`[T${turn}] あか: つらぬく（`));
      if (!line && await coverVisible(page)) await tapCover(page);
      await sleep(150);
    }
    assert(line, `${turn}ターン目の 公開に あか の つらぬく が出ない`);
  },

  // ボーナス発表の最後「けっかを 見る」を2度押ししても、順位が見えたまま（次の試合が始まらない）
  async bonusDoubleTapShowsRanking(page) {
    for (let attempt = 0; attempt < 3; attempt++) {
      await setup(page, { names: ['', ''], maxTurns: 6 });
      await playUntilOverlay(page);
      if (!(await page.locator('#bonus-stage').isVisible())) continue; // 賞なしの試合だった
      while ((await page.locator('#bonus-next-btn').innerText()) !== 'けっかを 見る') { await sleep(450); await page.click('#bonus-next-btn'); }
      await sleep(450);
      // 1回目で順位が出たあと、同じボタンの上で次のボタンと重なる場所を2回目として押す
      const second = await page.evaluate(() => {
        const btn = document.getElementById('bonus-next-btn');
        const r = btn.getBoundingClientRect();
        btn.click();
        for (let y = r.top + 2; y < r.bottom - 1; y += 3) {
          for (const x of [r.left + 4, r.left + r.width / 2, r.right - 4]) {
            const t = document.elementFromPoint(x, y);
            if (t && (t.id === 'replay-btn' || t.id === 'back-to-setup-btn')) { t.click(); return t.id; }
          }
        }
        return null;
      });
      assert(second !== null, 'テストの前提が崩れた: 「けっかを 見る」と次のボタンが重なっていない');
      await sleep(600);
      assert(await page.locator('#final-stage').isVisible(), '2度押しで順位が見えなくなった');
      assert(await page.locator('#setup-overlay').isHidden(), '2度押しで設定画面に戻ってしまった');
      assert((await page.locator('#turn-info').innerText()).startsWith('ターン 6'), '2度押しで次の試合が始まってしまった');
      return;
    }
    throw new Error('3試合やってもボーナス発表が出なかった');
  },

  // ねらえる相手が2人以上のとき、「うつ」の2度押しで相手が勝手に決まらない。
  // 「やめる」の2度押しで、下にある行動ボタンが押されない。
  async shootDoubleTapOpensPad(page) {
    await setup(page, { names: ['', '', '', '', ''], types: ['human', 'cpu', 'cpu', 'cpu', 'cpu'], mapSize: 5, maxTurns: 12 });
    await untilTargetPad(page);
    await sleep(450);
    await page.locator('#target-cancel').click();
    await sleep(450);
    const shoot = page.locator('.action-btn[data-action=shoot]');
    const boxes = await page.locator('.action-btn').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
    await shoot.dblclick();
    await sleep(300);
    assert(!(await coverVisible(page)), 'うつ の2度押しで相手が勝手に決まった');
    assert(await targetPadShown(page), 'うつ の2度押しで「だれを うつ？」が閉じた');
    await sleep(450);
    const cb = await page.locator('#target-cancel').boundingBox();
    const hit = boxes.map((b) => ({ x1: Math.max(b.x, cb.x), x2: Math.min(b.x + b.w, cb.x + cb.width), y1: Math.max(b.y, cb.y), y2: Math.min(b.y + b.h, cb.y + cb.height) }))
      .find((o) => o.x1 < o.x2 && o.y1 < o.y2);
    const at = hit ? { x: (hit.x1 + hit.x2) / 2, y: (hit.y1 + hit.y2) / 2 } : { x: cb.x + cb.width / 2, y: cb.y + cb.height / 2 };
    await page.mouse.dblclick(at.x, at.y);
    await sleep(300);
    assert(!(await targetPadShown(page)), '「やめる」で閉じない');
    assert(!(await coverVisible(page)), '「やめる」の2度押しで行動が決まってしまった');
  },

  // アプリを切り替えて戻ったら（visibilitychange）、何も動いていなくても盤を描き直す
  async redrawAfterVisibilityChange(page) {
    await page.goto(BASE);
    await sleep(500);
    const alpha = () => page.evaluate(() => {
      const c = document.getElementById('game-canvas');
      return c.getContext('2d').getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data[3];
    });
    assert(await alpha() > 0, '最初から盤が描かれていない');
    await page.evaluate(() => {
      const c = document.getElementById('game-canvas');
      const ctx = c.getContext('2d');
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height); ctx.restore();
    });
    await sleep(300);
    assert(await alpha() === 0, 'テストの前提が崩れた: 止まっているのに毎フレーム描いている');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await sleep(300);
    assert(await alpha() > 0, 'アプリに戻っても盤が描き直されない');
  },

  // 最初のターンは たま 1こ: はねかえす・つらぬく は押せず、理由が書いてある。つらぬく は うつ と まもる の あいだ
  async disabledButtonsExplain(page) {
    // 1ターン目に向かい合わない試合（2%ほど）は、たまが2こになってから選ぶことがあるので、たま 1こ で選ぶまで やり直す
    // （対戦中に開き直すと「離れますか？」が出るので、そのときは はいを押す）
    page.on('dialog', (d) => d.accept().catch(() => {}));
    for (let tries = 0; tries < 5; tries++) {
      await setup(page, { names: ['', ''] });
      await waitForChoice(page);
      if ((await page.locator('#ammo-display').innerText()) === '●○○') break;
    }
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/choice.png` });
    const reflect = page.locator('.action-btn[data-action=reflect]');
    assert(await reflect.isDisabled(), 'たま 1こ なのに はねかえす が押せる');
    assert((await reflect.locator('.action-note').innerText()).includes('たまが たりない'), 'はねかえす に理由が出ていない');
    const shown = await page.locator('#action-buttons .action-btn').evaluateAll((els) => els.filter((e) => getComputedStyle(e).display !== 'none')
      .map((e) => `${e.dataset.action}:${e.querySelector('.action-icon').textContent}${e.querySelector('.action-name').textContent}`));
    assert(shown.join(',') === 'charge:🔋ためる,shoot:🔫うつ,pierce:⚡つらぬく,guard:🛡️まもる,reflect:🔁はねかえす', `ボタンの ならびが ちがう: ${shown.join(',')}`);
    const pierce = page.locator('.action-btn[data-action=pierce]');
    assert(await pierce.isDisabled(), 'たま 1こ なのに つらぬく が押せる');
    assert((await pierce.locator('.action-note').innerText()).includes('たまが たりない'), 'つらぬく に理由が出ていない');
    assert(await page.locator('.action-btn[data-action=shoot]').isEnabled(), 'たま 1こ なのに うつ が押せない');
    assert((await page.locator('#ammo-display').innerText()) === '●○○', 'たまの表示が ●○○ ではない');
  },

  // 「じゅんびOK」のあと、行動ボタンが ぽんと出るときに ちらつかない（明るく→暗く→明るく にならない）。
  // 使えないボタンは ずっと暗いまま（一瞬でも使えそうに見えない）
  async actionButtonsDoNotFlicker(page) {
    await setup(page, { names: ['', ''], mapSize: 5 });
    const start = Date.now();
    while (!(await coverVisible(page))) {
      assert(Date.now() - start < 60000, '目隠し画面が出ない');
      if (await calmShown(page)) { await passCalm(page); continue; }
      await sleep(100);
    }
    await sleep(500);
    const sampling = page.evaluate(() => new Promise((res) => {
      const btns = [...document.querySelectorAll('.action-btn')];
      const out = btns.map(() => []);
      document.getElementById('cover-btn').addEventListener('click', () => {
        const t0 = performance.now();
        const tick = () => {
          btns.forEach((b, i) => out[i].push({ o: Number(getComputedStyle(b).opacity), usable: b.dataset.usable !== '0' }));
          if (performance.now() - t0 < 700) requestAnimationFrame(tick); else res(out.map((s, i) => ({ action: btns[i].dataset.action, s })));
        };
        requestAnimationFrame(tick);
      }, { once: true });
    }));
    await page.click('#cover-btn');
    const buttons = await sampling;
    for (const { action, s } of buttons) {
      const usable = s[s.length - 1].usable;
      if (!usable) assert(s.every((x) => x.o <= 0.5), `使えない ${action} が一瞬 明るくなる: ${s.map((x) => x.o.toFixed(2)).join(' ')}`);
      for (let i = 1; i < s.length; i++) {
        assert(s[i].o >= s[i - 1].o - 0.05, `${action} が ちらつく: ${s.map((x) => x.o.toFixed(2)).join(' ')}`);
      }
    }
  },

  // 向かい合ったターンは、移動のあとに2人の名前の VS カットインが出て、公開の前に「せーの… ドン！」が出る
  async vsCutInShowsNames(page) {
    await recordStage(page);
    const names = ['おじいちゃんだよ', 'ママ'];
    await setup(page, { names, mapSize: 5, maxTurns: 6 });
    const start = Date.now();
    let vs = null;
    while (Date.now() - start < 60000 && !vs) {
      const live = await page.evaluate(() => {
        const box = document.querySelector('#stage .vs');
        if (!box) return null;
        return {
          names: [...box.querySelectorAll('.vs-name')].map((e) => e.textContent),
          fits: [...box.querySelectorAll('.vs-name')].every((e) => e.scrollWidth <= e.clientWidth + 1),
          final: !!box.querySelector('.vs-head'),
          phase: document.getElementById('phase-text').textContent,
        };
      });
      if (live) { vs = live; break; }
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {}); continue; }
      await sleep(50);
    }
    assert(vs, 'VS カットインが出ない');
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/vs.png` });
    assert(vs.names.length === 2 && names.every((n) => vs.names.includes(n)), `VS の名前がちがう: ${vs.names.join(' / ')}`);
    assert(vs.fits, 'VS の名前が枠に収まっていない');
    assert(vs.phase.includes('たいけつ'), `VS のあいだの表示が たいけつ ではない: ${vs.phase}`);
    const vsTurn = (await stageLog(page)).find((e) => e.kind === 'stage' && e.cls.startsWith('vs')).turn;
    // 同じターンの公開の前に「せーの… ドン！」
    while (Date.now() - start < 90000) {
      if ((await stageLog(page)).some((e) => e.kind === 'stage' && e.cls.includes('call-sene') && e.turn === vsTurn)) break;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {}); continue; }
      await sleep(100);
    }
    const sene = (await stageLog(page)).find((e) => e.kind === 'stage' && e.cls.includes('call-sene') && e.turn === vsTurn);
    assert(sene && sene.text.includes('せーの') && sene.text.includes('ドン'), `「せーの… ドン！」が出ない (${vsTurn})`);
  },

  // 盤の上の いなずま（playShowdown）は、VS の帯が引いてから始まる（帯の下に隠れて見えない、を防ぐ）。
  // 最初に VS が出たターンで見る（ファイナル たいけつ の帯は もっと長いので、ふつうの VS の hold を下限にする）
  async lightningAfterVsBand(page) {
    await recordStage(page);
    await page.addInitScript(() => {
      window.__showdowns = [];
      document.addEventListener('DOMContentLoaded', () => {
        const orig = GameRenderer.prototype.playShowdown;
        GameRenderer.prototype.playShowdown = function (pairs, ...rest) {
          if (pairs.length) window.__showdowns.push(performance.now());
          return orig.call(this, pairs, ...rest);
        };
      });
    });
    await setup(page, { names: ['パパ', 'ママ'], mapSize: 5, maxTurns: 6 });
    const start = Date.now();
    let log = [];
    while (Date.now() - start < 90000) {
      log = await stageLog(page);
      const shows = await page.evaluate(() => window.__showdowns.length);
      if (log.some((e) => e.kind === 'stage' && e.cls.startsWith('vs')) && shows > 0) break;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {}); continue; }
      await sleep(50);
    }
    const vsAt = log.find((e) => e.kind === 'stage' && e.cls.startsWith('vs'))?.t;
    const [sdAt] = await page.evaluate(() => window.__showdowns);
    assert(vsAt !== undefined && sdAt !== undefined, 'VS か いなずま が出ない');
    const hold = await page.evaluate(() => Stage.TIMES.vs.hold);
    assert(sdAt - vsAt >= hold - 50, `いなずまが VS の帯の下で始まっている（VS から ${Math.round(sdAt - vsAt)}ms、帯は ${hold}ms）`);
  },

  // 1試合のコール: よーい→スタート、ターン N、ラストスパート、ファイナル ターン と ファイナル たいけつ、
  // 「しゅうりょう〜！」は ボーナス発表より前、結果画面に かった人の1行
  async callsThroughAGame(page) {
    await recordStage(page);
    await setup(page, { names: ['あか', 'あお'], maxTurns: 6 });
    let bonusSeen = false;
    await playUntilResult(page, { maxMs: 150000, onBonus: async () => { bonusSeen = true; } });
    const log = await stageLog(page);
    const calls = log.filter((e) => e.kind === 'stage');
    const at = (turn) => calls.filter((e) => e.turn === `ターン ${turn} / 6`);
    const has = (turn, cls, text) => at(turn).some((e) => e.cls.split(' ').includes(cls) && e.text.includes(text));
    assert(has(1, 'call-ready', 'よーい') && has(1, 'call-start', 'スタート'), '1ターン目に「よーい… スタート！」が出ない');
    for (const n of [2, 3, 4]) assert(has(n, 'call-round', `ターン ${n}`), `${n}ターン目のコールが出ない`);
    assert(has(5, 'call-spurt', 'ラストスパート'), '5ターン目に ラストスパート のコールが出ない');
    assert(calls.filter((e) => e.cls.includes('call-spurt')).length === 1, 'ラストスパート のコールが1回ではない');
    assert(at(5).some((e) => e.cls === 'power' && e.text.includes('わざ パワーアップ')), '5ターン目に「わざ パワーアップ！」が出ない');
    assert(has(6, 'call-final', 'ファイナル ターン') && at(6).some((e) => e.text.includes('みんな たいけつ')), '6ターン目に ファイナル ターン のコールが出ない');
    assert(at(6).some((e) => e.cls === 'vs final' && e.text.includes('ファイナル たいけつ') && e.names.length >= 2), 'さいごのターンに ファイナル たいけつ の VS が出ない');
    const set = calls.find((e) => e.cls.includes('call-gameset'));
    const shown = log.find((e) => e.kind === 'overlay' && e.shown);
    assert(set && set.text.includes('しゅうりょう'), '「しゅうりょう〜！」が出ない');
    assert(shown && set.t < shown.t, '「しゅうりょう〜！」が 結果画面より前に出ていない');
    assert(shown.t - set.t >= 1000, `「しゅうりょう〜！」のあと すぐに結果画面が出た (${Math.round(shown.t - set.t)}ms)`);
    assert(shown.bonus === bonusSeen, `ボーナス発表の有無が合わない (${shown.bonus} / ${bonusSeen})`);
    // かった人の1行は、いちばん ⭐ が多い人（同点なら全員）
    const rows = await page.locator('.result-row').evaluateAll((els) => els.map((e) => ({
      name: e.querySelector('.result-player').textContent, score: Number(e.querySelector('.result-score').textContent.replace('⭐', '')),
      first: e.classList.contains('first') })));
    const top = Math.max(...rows.map((r) => r.score));
    const winners = rows.filter((r) => r.score === top).map((r) => r.name);
    const line = await page.locator('#winner-line').innerText();
    if (winners.length === 1) assert(line === `🏆 ${winners[0]} の かち！`, `かった人の1行がちがう: ${line}`);
    else assert(line === `🏆 ${winners.join('・')} が 1い！`, `同点の1行がちがう: ${line}`);
    assert(rows.every((r) => r.first === (r.score === top)), '1いの行だけが光っていない');
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/winner.png` });
  },

  // コール・VS・紙吹雪は どのボタンも じゃましない。紙吹雪の中で「もう1回」を押せて、前の試合の演出は消える
  async callsDoNotBlockTaps(page) {
    await setup(page, { names: ['', ''], mapSize: 5, maxTurns: 6 });
    let checked = 0;
    const start = Date.now();
    while (Date.now() - start < 150000) {
      const o = await overlaysBlockNothing(page);
      assert(o.catching.length === 0, `演出が押せてしまう: ${o.catching.slice(0, 5).join(',')}`);
      assert(o.hits.length === 0, `演出に指が当たる: ${o.hits.slice(0, 5).join(',')}`);
      if (o.shown > 0) checked++;
      if (await page.locator('#result-overlay').isVisible()) break;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await enabledActions(page).first().click({ timeout: 1000 }); continue; }
      await sleep(100);
    }
    assert(checked >= 5, `演出が出ているところを確かめられなかった (${checked})`);
    // ボーナス発表: 紙吹雪の上からでも「つぎへ」が押せる（timeout つきの click は、上に何かあると失敗する）
    while (await page.locator('#bonus-stage').isVisible()) {
      await sleep(450);
      const o = await overlaysBlockNothing(page);
      assert(o.hits.length === 0 && o.catching.length === 0, 'ボーナス発表の紙吹雪に指が当たる');
      await page.locator('#bonus-next-btn').click({ timeout: 2000 });
    }
    assert(await page.locator('#final-stage').isVisible(), '順位が出ない');
    await sleep(450);
    assert(await page.locator('#confetti .cf').count() > 0, '結果画面で紙吹雪が降っていない');
    const o = await overlaysBlockNothing(page);
    assert(o.hits.length === 0 && o.catching.length === 0, '結果画面の紙吹雪に指が当たる');
    await page.locator('#replay-btn').click({ timeout: 2000 });
    await sleep(100);
    assert(await page.locator('#result-overlay').isHidden(), '紙吹雪の中で「もう1回」が押せない');
    assert(await page.locator('#confetti .cf').count() === 0, '新しい試合でも前の紙吹雪が残っている');
    const left = await page.locator('#stage > *').evaluateAll((els) => els.map((e) => e.className));
    assert(left.every((c) => c === 'call call-ready'), `前の試合の演出が残っている: ${left.join(',')}`);
    assert((await page.locator('#turn-info').innerText()).startsWith('ターン 1'), '新しい試合が始まらない');
  },

  // 「視差効果を減らす」なら紙吹雪を出さず、コールは ふわっと出すだけ
  async reducedMotionCalls(page) {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setup(page, { names: ['', ''], mapSize: 5 });
    const start = Date.now();
    let anim = null;
    while (Date.now() - start < 5000) {
      anim = await page.evaluate(() => {
        const c = document.querySelector('#stage .call-start');
        if (!c) return null;
        return { root: getComputedStyle(c).animationName, text: getComputedStyle(c.querySelector('.call-text')).animationName };
      });
      if (anim) break;
      await sleep(50);
    }
    assert(anim, '「スタート！」が出ない');
    assert(anim.root === 'stage-fade' && anim.text === 'none', `コールが すべったり 落ちたり している: ${JSON.stringify(anim)}`);
    await sleep(400);
    assert(await page.locator('#confetti .cf').count() === 0, '紙吹雪が出ている');
    // ラストスパートの ふちは 光るだけで ゆらめかない（色は出す）
    const edge = await page.evaluate(() => {
      document.body.dataset.heat = 'spurt';
      const e = document.getElementById('heat-edge');
      return { anim: getComputedStyle(e, '::before').animationName, glow: getComputedStyle(e).boxShadow };
    });
    assert(edge.anim === 'none' && edge.glow !== 'none', `ラストスパートの ふちが ゆらめいている: ${JSON.stringify(edge)}`);
  },

  // ラストスパートでは 使える わざが パワーアップ（🔥 と つよくなったことを書く）。
  // はねかえす・つらぬく は たま 2こ なので、たま 1こ では スパートでも 使えない（2026-12-23 から はねかえすも 安くならない）
  async spurtButtonsPowered(page) {
    await ammoOneEachTurn(page);
    await setup(page, { names: ['あか', 'あお'], mapSize: 5, maxTurns: 6 });
    const seen = { before: [], spurt: [] };
    const start = Date.now();
    while (Date.now() - start < 150000) {
      if (await page.locator('#result-overlay').isVisible()) break;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await calmShown(page)) { await passCalm(page); continue; }
      if (await enabledActions(page).count() > 0) {
        const s = await buttonsNow(page);
        (s.spurt ? seen.spurt : seen.before).push(s);
        if (s.spurt && seen.spurt.length === 1 && process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/spurt-buttons.png` });
        await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {});
        await sleep(150);
        continue;
      }
      await sleep(100);
    }
    assert(seen.before.length > 0, 'スパートの前に 選ぶ画面が出なかった');
    assert(seen.spurt.length > 0, 'スパートで 選ぶ画面が出なかった');
    for (const s of seen.before) {
      const b = s.btns;
      assert(s.ammo === '●○○', `テストの前提が崩れた: たまが 1こ ではない (${s.ammo})`);
      assert(Object.values(b).every((x) => !x.powered), `スパートの前なのに 🔥 がついている (ターン ${s.turn})`);
      assert(b.charge.note === 'たま +1' && b.shoot.note === 'たま 1こ あてたら もどる', `スパートの前の書き方がちがう: ${b.charge.note} / ${b.shoot.note}`);
      assert(!b.reflect.enabled && b.reflect.note === 'たまが たりない', `スパートの前に たま 1こで はねかえす が使える (${b.reflect.note})`);
      assert(!b.pierce.enabled && b.pierce.note === 'たまが たりない', `スパートの前に たま 1こで つらぬく が使える (${b.pierce.note})`);
      assert(!b.star.enabled, 'ならんでいるのに ⭐ に かえる が押せる');
    }
    for (const s of seen.spurt) {
      const b = s.btns;
      assert(s.ammo === '●○○', `テストの前提が崩れた: たまが 1こ ではない (${s.ammo})`);
      const want = { charge: 'たま +2', shoot: 'あてたら ⭐2 たま+1', guard: 'ふせいだら たま+1' };
      for (const [action, note] of Object.entries(want)) {
        assert(b[action].powered && b[action].enabled && b[action].note === note, `スパートの ${action} が パワーアップしていない: ${JSON.stringify(b[action])}`);
      }
      for (const action of ['pierce', 'reflect']) {
        assert(!b[action].enabled && !b[action].powered && b[action].note === 'たまが たりない', `スパートで たま 1こなのに ${action} が使える: ${JSON.stringify(b[action])}`);
      }
      assert(b.charge.flame, 'パワーアップした ボタンに 🔥 が出ていない');
      assert(!Object.values(b).some((x) => x.note.includes('2ばい')), 'スパートの ボタンに ⭐2ばい が のこっている');
    }
    console.log(`  (スパートの前 ${seen.before.length}かい・スパート ${seen.spurt.length}かい 選んだ)`);
  },

  // たまが 2こ のときは ためても +1 しか ふえない（上限 3）。スパートでも 「たま +2」🔥 と うそを 書かない。
  // ほかの わざは ちゃんと パワーアップしたまま（うつ・つらぬく・はねかえす は あてたら ⭐2（うつは たま+1 も）、まもるは ふせいだら たま+1）
  async spurtChargeAtTwoAmmo(page) {
    await ammoOneEachTurn(page, 2);
    await setup(page, { names: ['あか', 'あお'], mapSize: 5, maxTurns: 6 });
    const seen = [];
    const start = Date.now();
    while (Date.now() - start < 150000) {
      if (await page.locator('#result-overlay').isVisible()) break;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await calmShown(page)) { await passCalm(page); continue; }
      if (await enabledActions(page).count() > 0) {
        const s = await buttonsNow(page);
        if (s.spurt) seen.push(s);
        await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {});
        await sleep(150);
        continue;
      }
      await sleep(100);
    }
    assert(seen.length > 0, 'スパートで 選ぶ画面が出なかった');
    for (const s of seen) {
      const b = s.btns;
      assert(s.ammo === '●●○', `テストの前提が崩れた: たまが 2こ ではない (${s.ammo})`);
      assert(b.charge.enabled && !b.charge.powered && b.charge.note === 'たま +1', `たま 2こ なのに ためるが「+2」と書いている: ${JSON.stringify(b.charge)}`);
      for (const action of ['shoot', 'pierce', 'reflect']) {
        const note = action === 'shoot' ? 'あてたら ⭐2 たま+1' : 'あてたら ⭐2';
        assert(b[action].enabled && b[action].powered && b[action].note === note, `${action} が パワーアップしていない: ${JSON.stringify(b[action])}`);
      }
      assert(b.guard.powered && b.guard.note === 'ふせいだら たま+1', `まもる が パワーアップしていない: ${JSON.stringify(b.guard)}`);
    }
    console.log(`  (スパートで ${seen.length}かい 選んだ)`);
  },

  // ヘッダーが 2だんになる 縦持ち（iPad）でも、お知らせは ヘッダーの下に出て かさならない
  async noticeBelowHeader(page) {
    for (const [w, h] of [[820, 1180], [744, 1133], [1180, 820], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await setup(page, { names: ['おじいちゃんだよ', 'ママ', 'たろう', 'はなこ', 'じろう', 'さぶろう'], types: ['human', 'cpu', 'cpu', 'cpu', 'cpu', 'cpu'], maxTurns: 12 });
      await page.waitForSelector('#turn-gauge .pip');
      // ふつうの ターンと、ラストスパートの 🔥 バッジが出て ヘッダーが のびた ターン の 両方で はかる
      for (const spurt of [false, true]) {
        if (spurt) await page.evaluate(() => document.getElementById('spurt-badge').classList.remove('hidden'));
        // ヘッダーの 大きさが きまった 次の こま まで まつ
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        // ゲームの中で 出る お知らせと 同じ形（showNotice は 文字を入れて show を つけるだけ）
        const r = await page.evaluate(() => {
          const n = document.getElementById('notice');
          n.textContent = 'たろう は だれとも ならんでいないので じどうで ためる';
          n.classList.add('show');
          return { hdr: document.getElementById('header').getBoundingClientRect().bottom, top: n.getBoundingClientRect().top };
        });
        assert(r.top >= r.hdr, `${w}x${h}${spurt ? ' スパート' : ''}: お知らせ（上 ${r.top}px）が ヘッダー（下 ${r.hdr}px）に かさなっている`);
      }
    }
  },

  // 画面のまわりが ターンごとに あつくなり（--heat 0 → スパートで 1、さいごは final）、ヘッダーのゲージが 🔥 まで うまる。
  // ふちの ゆらめきは スパートのあいだだけ（ほかのときは ずっと動くものがない）。新しい試合で もとにもどる
  async heatBuildsUp(page) {
    await setup(page, { names: ['', ''], types: ['human', 'cpu'], mapSize: 5, maxTurns: 6 });
    const byTurn = new Map();
    const start = Date.now();
    while (Date.now() - start < 150000) {
      const s = await heatNow(page);
      if (!byTurn.has(s.turn)) byTurn.set(s.turn, s);
      if (await stepResult(page)) break;
      if (await page.locator('#result-overlay').isVisible()) continue;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {}); continue; }
      await sleep(100);
    }
    const t = (n) => byTurn.get(n);
    for (let n = 1; n <= 6; n++) assert(t(n), `${n}ターン目を 見られなかった`);
    assert(t(1).heat === 0 && t(1).level === 'calm', `1ターン目が さめていない: ${JSON.stringify(t(1))}`);
    for (let n = 2; n <= 5; n++) assert(t(n).heat > t(n - 1).heat, `${n}ターン目で あつくならない: ${t(n - 1).heat} → ${t(n).heat}`);
    assert(t(5).heat === 1 && t(5).level === 'spurt' && t(6).heat === 1 && t(6).level === 'final', `スパートと さいごの あつさがちがう: ${JSON.stringify([t(5), t(6)])}`);
    assert(t(1).line !== t(5).line, 'ヘッダーの ふちの色が 変わっていない');
    for (let n = 1; n <= 6; n++) {
      assert(t(n).pips === 6 && t(n).filled === n, `${n}ターン目の ゲージがちがう (${t(n).filled}/${t(n).pips})`);
      assert(t(n).lit === (n >= 5), `${n}ターン目の 🔥 の旗がちがう`);
      assert((t(n).edge !== 'none') === (n >= 5), `${n}ターン目の ふちの ゆらめきがちがう (${t(n).edge})`);
      if (n < 5) assert(t(n).forever.length === 0, `${n}ターン目に ずっと動くものがある: ${t(n).forever.join(',')}`);
    }
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/heat-result.png` });
    await sleep(450);
    await page.locator('#replay-btn').click({ timeout: 2000 });
    await sleep(300);
    const again = await heatNow(page);
    assert(again.turn === 1 && again.heat === 0 && again.level === 'calm' && again.filled === 1 && again.edge === 'none',
      `新しい試合で もとにもどらない: ${JSON.stringify(again)}`);
  },

  // ラストスパートの帯のあとに「わざ パワーアップ！」のカード（5つの わざ）。スマホでも はみ出さない
  async powerUpCardWithSpurtCall(page) {
    await page.setViewportSize({ width: 390, height: 844 });
    await recordStage(page);
    await setup(page, { names: ['', ''], types: ['human', 'cpu'], mapSize: 5, maxTurns: 6 });
    const start = Date.now();
    let found = false;
    while (Date.now() - start < 120000) {
      if (await page.locator('#stage .power').count()) { found = true; break; }
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {}); continue; }
      await sleep(40);
    }
    assert(found, '「わざ パワーアップ！」が出ない');
    await sleep(500); // カードが ひらききるまで
    const card = await page.evaluate(() => {
      const c = document.querySelector('#stage .power-card');
      if (!c) return null;
      return {
        head: c.querySelector('.power-head').textContent,
        w: c.offsetWidth, h: c.offsetHeight, iw: innerWidth, ih: innerHeight,
        notes: [...c.querySelectorAll('.power-note')].map((e) => e.textContent),
        names: [...c.querySelectorAll('.power-name')].map((e) => e.textContent),
        fits: [...c.querySelectorAll('.power-note, .power-name, .power-head')].every((e) => e.scrollWidth <= e.clientWidth + 1),
        tilesInside: [...c.querySelectorAll('.power-tile')].every((t) => { const r = t.getBoundingClientRect(), q = c.getBoundingClientRect(); return r.left >= q.left && r.right <= q.right && r.bottom <= q.bottom; }),
        ...window.__wordsWhole(c.querySelectorAll('.power-note, .power-name')),
        noteSize: parseFloat(getComputedStyle(c.querySelector('.power-note')).fontSize),
      };
    });
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/power-card-phone.png` });
    assert(card, 'カードが すぐに消えた');
    assert(card.head.includes('わざ パワーアップ'), `カードの見出しがちがう: ${card.head}`);
    assert(JSON.stringify(card.notes) === JSON.stringify(['たま +2', 'あてたら ⭐2 たま+1', 'あてたら ⭐2', 'ふせいだら たま+1', 'あてたら ⭐2']), `カードの わざがちがう: ${card.notes.join(' / ')}`);
    assert(card.names.join(',') === 'ためる,うつ,つらぬく,まもる,はねかえす', `カードの わざの ならびが ちがう: ${card.names.join(',')}`);
    assert(card.tilesInside, 'カードの わざが カードから はみ出している');
    assert(card.wordsWhole, `カードの ことばが とちゅうで おれている: ${card.broken.join(' / ')}`);
    assert(card.w <= card.iw && card.h <= card.ih, `カードが 画面からはみ出す (${card.w}x${card.h})`);
    assert(card.fits, 'カードの文字が はみ出している');
    assert(card.noteSize >= 16, `スマホで カードの文字が小さすぎる (${card.noteSize}px)`);
    const log = await stageLog(page);
    const spurt = log.find((e) => e.kind === 'stage' && e.cls.includes('call-spurt'));
    const power = log.find((e) => e.kind === 'stage' && e.cls === 'power');
    assert(spurt && power && spurt.turn === power.turn && spurt.turn.startsWith('ターン 5'), 'カードが ラストスパートの ターンに出ていない');
    const hold = await page.evaluate(() => Stage.TIMES.spurt.hold);
    assert(power.t - spurt.t >= hold - 50 && power.t - spurt.t <= hold + 400, `カードが ラストスパートの帯のあとに出ていない (${Math.round(power.t - spurt.t)}ms)`);
    const text = await logText(page);
    assert(text.includes('わざ パワーアップ！') && text.includes('うつ あてたら ⭐2 たま+1') && text.includes('つらぬく あてたら ⭐2') && text.includes('まもる ふせいだら たま+1'), 'ログに パワーアップが書かれていない');
    assert(!text.includes('2ばい'), 'ログに ⭐2ばい が のこっている');
  },

  // ⭐ に差がついたら、左の一覧に順位（👑・2い…）。みんな同じ ⭐ のあいだは出さない。
  // 縦持ちの小さなチップでも 札（チップの左上の シール）は 切れず、名前に かぶらない
  async rankInPlayerList(page) {
    await page.setViewportSize({ width: 820, height: 1180 });
    await setup(page, { names: ['おじいちゃんだよ', 'ママ', 'たろう', 'はなこ'], types: ['human', 'cpu', 'cpu', 'cpu'], maxTurns: 8 });
    let differed = 0, tied = 0;
    const start = Date.now();
    while (Date.now() - start < 150000 && differed < 6) {
      if (await page.locator('#result-overlay').isVisible()) break;
      const s = await page.evaluate(() => [...document.querySelectorAll('#players-info .player-info-item')].map((it) => {
        const b = it.querySelector('.rank-badge');
        // 札は ぽんと出てくる（はじめは scale(0)）ので、動きの入らない 置き場所（offset）で はかる
        const ir = it.getBoundingClientRect(), pr = document.getElementById('left-panel').getBoundingClientRect();
        const nr = it.querySelector('.pname').getBoundingClientRect();
        const r = b && { left: ir.left + it.clientLeft + b.offsetLeft, top: ir.top + it.clientTop + b.offsetTop };
        if (r) { r.width = b.offsetWidth; r.right = r.left + r.width; r.bottom = r.top + b.offsetHeight; }
        return { score: Number(it.querySelector('.stat-line.score .stat-value').textContent), rank: b ? b.dataset.rank : null,
          lead: it.classList.contains('lead'),
          inside: !b || (r.width > 0 && r.left >= pr.left + 1 && r.top >= pr.top + 1 && r.right <= pr.right - 1),
          clear: !b || r.right <= nr.left + 2 || r.bottom <= nr.top + 4 };
      }));
      const scores = s.map((x) => x.score);
      if (scores.every((v) => v === scores[0])) {
        tied++;
        assert(s.every((x) => x.rank === null && !x.lead), `みんな同じ ⭐ なのに 順位が出ている: ${JSON.stringify(s)}`);
      } else {
        differed++;
        for (const x of s) {
          const r = 1 + scores.filter((v) => v > x.score).length;
          assert(x.rank === (r === 1 ? '👑' : `${r}い`), `順位の札がちがう (⭐${x.score} → ${x.rank}、正しくは ${r}い): ${JSON.stringify(s)}`);
          assert(x.lead === (r === 1), '1いの チップだけが 金色ではない');
          assert(x.inside, '順位の札が 一覧の枠で 切れている');
          assert(x.clear, '順位の札が 名前に かぶっている');
        }
        if (differed === 1 && process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/ranks-portrait.png` });
      }
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) {
        const shoot = page.locator('.action-btn[data-action=shoot]:not([disabled])');
        await (await shoot.count() ? shoot : page.locator('.action-btn[data-action=charge]')).click({ timeout: 1000 }).catch(() => {});
        if (await targetPadShown(page)) { await sleep(450); await page.locator('.target-btn').first().click({ timeout: 1000 }).catch(() => {}); }
        continue;
      }
      await sleep(150);
    }
    assert(tied > 0, 'はじめの みんな 0 の ところを 見られなかった');
    assert(differed > 0, '⭐ に差がつかなかった');
  },

  // ==================== ギミック・のこりの まもる・CPU の「きめた！」（2026-12-20） ====================

  // ギミックは 開始画面で オン・オフ（はじめは ぜんぶ オフ、こまかい設定を ひらかなくても見える）。
  // 再読み込みしても おぼえていて、試合に とどく（ヘッダーの チップと ログの1行目は 試合の ギミックから作る）
  async gimmickTogglesPersist(page) {
    page.on('dialog', (d) => d.accept().catch(() => {}));
    await page.goto(BASE);
    await page.waitForSelector('#start-btn');
    const toggles = () => page.locator('.gimmick-toggle').evaluateAll((els) => els.map((e) => ({
      key: e.dataset.key, on: e.getAttribute('aria-pressed') === 'true', text: e.innerText, shown: e.getBoundingClientRect().height > 0 })));
    const onKeys = (arr) => arr.filter((x) => x.on).map((x) => x.key).join(',');
    const list = await page.evaluate(() => GIMMICKS.map(({ key, emoji, name, desc }) => ({ key, emoji, name, desc })));
    let t = await toggles();
    assert(t.length === list.length, `ギミックの ボタンが ${list.length}こ ない (${t.length})`);
    assert(t.every((x) => !x.on), `はじめから オンの ギミックがある: ${onKeys(t)}`);
    assert(!(await page.locator('details.advanced').evaluate((d) => d.open)) && t.every((x) => x.shown), 'こまかい設定を ひらかないと ギミックが見えない');
    for (const g of list) {
      const x = t.find((y) => y.key === g.key);
      assert(x && x.text.includes(g.emoji) && x.text.includes(g.name) && x.text.includes(g.desc), `${g.name} の ボタンに 絵・名前・せつめいがない: ${x && x.text}`);
    }
    await page.click('.gimmick-toggle[data-key=bigStar]');
    await page.click('.gimmick-toggle[data-key=happening]');
    t = await toggles();
    assert(onKeys(t) === 'bigStar,happening', `押しても オンに ならない: ${onKeys(t)}`);
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/gimmick-setup.png` });
    await page.reload();
    await page.waitForSelector('.gimmick-toggle');
    t = await toggles();
    assert(onKeys(t) === 'bigStar,happening', `再読み込みで おぼえていない: ${onKeys(t)}`);
    // setup() は ページを開き直す。ギミックには さわらないので、おぼえているものが 試合に とどく
    await setup(page, { names: ['あか', 'あお'], maxTurns: 6 });
    await page.waitForSelector('#gimmick-chips .gimmick-chip', { timeout: 5000 });
    const chips = await page.locator('#gimmick-chips .gimmick-chip').evaluateAll((els) => els.map((e) => e.dataset.key));
    assert(chips.join(',') === 'bigStar,happening', `試合の チップが ちがう: ${chips.join(',')}`);
    assert(await page.locator('#gimmick-chips').isVisible(), 'ヘッダーの チップが 見えない');
    const first = await page.locator('#log-panel .log-entry').first().innerText();
    assert(first.includes('でか⭐') && first.includes('ハプニング') && !first.includes('たまボックス'), `ログの1行目が ギミックではない: ${first}`);
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/gimmick-chips.png` });
    // オフに もどしても おぼえている
    await page.goto(BASE);
    await page.waitForSelector('.gimmick-toggle');
    await page.click('.gimmick-toggle[data-key=bigStar]');
    await page.reload();
    await page.waitForSelector('.gimmick-toggle');
    assert(onKeys(await toggles()) === 'happening', `オフに したのを おぼえていない: ${onKeys(await toggles())}`);
  },

  // ハプニング オン: 3ターン目の コールのあとに ルーレットが まわって とまり、読んでから 盤の演出（playHappening）、そのあと ログ。
  // 6ターンの試合では 1回だけ（さいごのターンには出ない）。「おなじ メンバーで もう1回」でも ギミックは そのまま
  async happeningRoulette(page) {
    await recordStage(page);
    await page.addInitScript(() => {
      window.__spin = []; window.__happen = []; window.__logs = [];
      document.addEventListener('DOMContentLoaded', () => {
        const stage = document.getElementById('stage');
        new MutationObserver(() => {
          const r = stage.querySelector('.roulette');
          if (!r) return;
          const name = r.querySelector('.roulette-name').textContent;
          const landed = r.classList.contains('landed');
          const last = window.__spin[window.__spin.length - 1];
          if (!last || last.name !== name || last.landed !== landed) window.__spin.push({ name, landed, t: performance.now() });
        }).observe(stage, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        const orig = GameRenderer.prototype.playHappening;
        GameRenderer.prototype.playHappening = function (detail) {
          window.__happen.push({ key: detail && detail.key, t: performance.now(), turn: document.getElementById('turn-info').textContent });
          return orig.call(this, detail);
        };
        new MutationObserver((muts) => { for (const m of muts) for (const n of m.addedNodes) window.__logs.push({ text: n.textContent, t: performance.now() }); })
          .observe(document.getElementById('log-panel'), { childList: true });
      });
    });
    await setup(page, { names: ['あか', 'あお'], types: ['human', 'cpu'], maxTurns: 6, gimmicks: ['happening'] });
    let shot = false;
    const start = Date.now();
    while (Date.now() - start < 150000) {
      if (!shot && await page.locator('#stage .roulette.landed').count()) {
        if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/roulette.png` });
        shot = true;
      }
      if (await stepResult(page)) break;
      if (await page.locator('#result-overlay').isVisible()) continue;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {}); continue; }
      await sleep(60);
    }
    assert(await page.locator('#final-stage').isVisible(), '試合が おわらない');
    const log = await stageLog(page);
    const roulettes = log.filter((e) => e.kind === 'stage' && e.cls.split(' ').includes('roulette'));
    assert(roulettes.length === 1 && roulettes[0].turn === 'ターン 3 / 6', `ルーレットが 3ターン目に 1回ではない: ${roulettes.map((e) => e.turn).join(',') || 'なし'}`);
    const call3 = log.find((e) => e.kind === 'stage' && e.cls.includes('call-round') && e.turn === 'ターン 3 / 6');
    assert(call3 && call3.t < roulettes[0].t, 'ルーレットが ターンの コールより前に出た');
    const spin = await page.evaluate(() => window.__spin);
    const all = await page.evaluate(() => HAPPENINGS.map(({ key, emoji, name }) => ({ key, emoji, name })));
    const landed = spin.find((s) => s.landed);
    assert(landed, 'ルーレットが とまらない');
    const turning = spin.filter((s) => !s.landed);
    assert(turning.length >= all.length * 2, `ルーレットが まわらない (${turning.length}こま)`);
    assert(all.every((h) => turning.some((s) => s.name === h.name)), `ルーレットに 出ないものがある: ${[...new Set(turning.map((s) => s.name))].join(',')}`);
    const spun = landed.t - roulettes[0].t;
    assert(spun >= 900 && spun <= 1700, `まわっている時間が ちがう (${Math.round(spun)}ms)`);
    const happen = await page.evaluate(() => window.__happen);
    assert(happen.length === 1 && happen[0].turn === 'ターン 3 / 6', `盤の ハプニング演出が 3ターン目に 1回ではない: ${JSON.stringify(happen)}`);
    const h = all.find((x) => x.key === happen[0].key);
    assert(h && h.name === landed.name, `とまったもの (${landed.name}) と おきたこと (${happen[0].key}) が ちがう`);
    const hold = await page.evaluate(() => Stage.TIMES.roulette.hold);
    assert(happen[0].t - roulettes[0].t >= hold - 50, `ルーレットを 読むまえに 盤の演出が はじまった (${Math.round(happen[0].t - roulettes[0].t)}ms)`);
    const logs = await page.evaluate(() => window.__logs);
    const lines = logs.filter((l) => l.text.includes('ハプニング！'));
    assert(lines.length === 1, `ハプニングの ログが 1行ではない: ${lines.map((l) => l.text).join(' / ')}`);
    assert(lines[0].text.startsWith('[T3]') && lines[0].text.includes(`${h.emoji} ${h.name}`), `ハプニングの ログが ちがう: ${lines[0].text}`);
    assert(lines[0].t >= happen[0].t, 'ログが 盤の演出より前に出た');
    const next = logs[logs.indexOf(lines[0]) + 1];
    assert(next && next.text.startsWith('[T3]') && /2ばい|まんたん|いれかわった|⭐\+/.test(next.text), `なにが おきたかの ログがない: ${next && next.text}`);
    // 「おなじ メンバーで もう1回」でも ギミックは そのまま
    await sleep(450);
    await page.locator('#replay-btn').click({ timeout: 2000 });
    await sleep(300);
    const chips = await page.locator('#gimmick-chips .gimmick-chip').evaluateAll((els) => els.map((e) => e.dataset.key));
    assert(chips.join(',') === 'happening', `「もう1回」で ギミックが かわった: ${chips.join(',')}`);
    assert(await page.locator('#stage .roulette').count() === 0, '新しい試合に ルーレットが のこっている');
  },

  // 「視差効果を減らす」なら ルーレットは まわさずに けっかだけ（ふわっと出る）。押しても 当たらない
  async rouletteReducedMotion(page) {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(BASE);
    await page.waitForSelector('#start-btn');
    const r = await page.evaluate(async () => {
      const st = new Stage(document.getElementById('stage'), document.getElementById('confetti'));
      const target = HAPPENINGS[HAPPENINGS.length - 1];
      st.roulette(HAPPENINGS, target);
      const root = document.querySelector('#stage .roulette');
      const seen = new Set();
      const t0 = performance.now();
      while (performance.now() - t0 < 1300) {
        seen.add(`${root.querySelector('.roulette-name').textContent}${root.classList.contains('landed') ? '（とまった）' : ''}`);
        await new Promise((res) => requestAnimationFrame(res));
      }
      return { seen: [...seen], want: `${target.name}（とまった）`, desc: root.querySelector('.roulette-desc').textContent, wantDesc: target.desc,
        anim: getComputedStyle(root).animationName, card: getComputedStyle(root.querySelector('.roulette-card')).animationName,
        pe: [root, ...root.querySelectorAll('*')].every((e) => getComputedStyle(e).pointerEvents === 'none') };
    });
    assert(r.seen.length === 1 && r.seen[0] === r.want, `まわっている: ${r.seen.join(' → ')}`);
    assert(r.desc === r.wantDesc, `せつめいが ちがう: ${r.desc}`);
    assert(r.anim === 'stage-fade' && r.card === 'none', `ふわっと 出るだけ ではない: ${r.anim} / ${r.card}`);
    assert(r.pe, 'ルーレットが 押せてしまう');
    assert(await page.locator('#confetti .cf').count() === 0, '紙吹雪が出ている');
  },

  // のこりの まもる: 一覧・選ぶ画面・まもるボタンに「あと N かい」。2かい つづけて まもると「つづけて 2かいまで」。
  // ラストスパートは パワーアップの書き方の下に のこりの数。数は ログの 行動から 数えたものと 合う
  async guardCountShown(page) {
    const seen = { one: 0, tired: 0, spurt: 0, listAfterGuard: 0 };
    for (let game = 0; game < 3 && !(seen.one && seen.tired && seen.spurt && seen.listAfterGuard); game++) {
      // たまは 毎ターン 1こ（まもってばかりだと スパートまでに たまが いっぱいになり、ふせいでも ふえないので パワーアップと 書かない）
      if (game === 0) { await ammoOneEachTurn(page, 1); await setup(page, { names: ['あか', 'あお'], mapSize: 5, maxTurns: 6 }); }
      else { await sleep(450); await page.locator('#replay-btn').click({ timeout: 2000 }); }
      const start = Date.now();
      let checkedTurn = 0;
      while (Date.now() - start < 240000) { // 1試合は ふつう 約50秒
        if (await stepResult(page)) break;
        if (await page.locator('#result-overlay').isVisible()) continue;
        // まもった つぎのターンの はじめ: 一覧に あと 1かい（選ぶ前でも見える）
        const top = await guardListNow(page);
        if (top.turn > checkedTurn && top.turn > 1) {
          for (const p of top.items) {
            const want = guardsFromLog(top.moves, p.name, top.turn);
            assert(p.n === want && p.text === `あと ${want}かい`, `${top.turn}ターン目: 一覧の ${p.name} が「${p.text}」(${p.n})、ログからは あと ${want}かい`);
            if (want === 1) seen.listAfterGuard++;
          }
          checkedTurn = top.turn;
        }
        if (await coverVisible(page)) { await tapCover(page); continue; }
        if (await calmShown(page)) { await passCalm(page); continue; }
        if (await enabledActions(page).count() > 0) {
          const s = await guardNow(page);
          const want = guardsFromLog(s.moves, s.name, s.turn);
          const where = `${s.turn}ターン目の ${s.name}`;
          assert(s.listN === want && s.chooserN === want, `${where}: 一覧 ${s.listN}・選ぶ画面 ${s.chooserN}、ログからは ${want}`);
          assert(s.chooserText.replace(/\s+/g, ' ').includes(`${want}`), `${where}: 選ぶ画面に のこりの数がない (${s.chooserText})`);
          if (!s.enabled) {
            assert(want === 0 && s.main === 'つづけて 2かいまで' && s.sub === '', `${where}: まもれないのに 書き方が ちがう (${s.main} / ${s.sub})`);
            seen.tired++;
          } else if (s.spurt && s.ammo !== '●●●') {
            assert(s.main === 'ふせいだら たま+1' && s.sub === `あと ${want}かい`, `${where}: スパートの まもるが ちがう (${s.main} / ${s.sub})`);
            seen.spurt++;
          } else {
            // たまが いっぱいなら ふせいでも たまは ふえないので、スパートでも ふつうの 書き方
            assert(s.main === `あと ${want}かい` && s.sub === '', `${where}: まもるの 書き方が ちがう (${s.main} / ${s.sub})`);
          }
          if (s.enabled && want === 1) {
            seen.one++;
            if (seen.one === 1 && process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/guard-one.png` });
          }
          const guard = page.locator('.action-btn[data-action=guard]:not([disabled])');
          await (await guard.count() ? guard : page.locator('.action-btn[data-action=charge]')).click({ timeout: 1000 }).catch(() => {});
          await sleep(150);
          continue;
        }
        await sleep(100);
      }
      const where = await page.evaluate(() => `${document.getElementById('turn-info').textContent}・${document.getElementById('phase-text').textContent}`);
      console.log(`  (${game + 1}試合目: ${Math.round((Date.now() - start) / 1000)}秒・${where})`);
      assert(await page.locator('#final-stage').isVisible(), `${game + 1}試合目が おわらない (${where})`);
    }
    console.log(`  (あと 1かい ${seen.one}・つづけて 2かいまで ${seen.tired}・スパート ${seen.spurt}・一覧 あと 1かい ${seen.listAfterGuard})`);
    assert(seen.one > 0, 'まもった あとに ボタンの「あと 1かい」を 見られなかった');
    assert(seen.listAfterGuard > 0, 'まもった あとに 一覧の「あと 1かい」を 見られなかった');
    assert(seen.tired > 0, '「つづけて 2かいまで」を 見られなかった');
    assert(seen.spurt > 0, 'スパートの まもるを 見られなかった');
  },

  // CPU は 人間が選ぶ前に きめている: 人間が選んでいるあいだ、だれかと ならんだ CPU に「きめた！」のシール（盤にも renderer.setCpuReady）。
  // 公開のときに消える。公開の前に CPU の行動は ログにも どこにも出ない。スマホの縦でも シールは 一覧の枠で切れない
  async cpuReadyStickers(page) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      window.__ready = [];
      document.addEventListener('DOMContentLoaded', () => {
        const orig = GameRenderer.prototype.setCpuReady;
        GameRenderer.prototype.setCpuReady = function (ids) {
          window.__ready.push({ ids: ids ? [...ids] : null, turn: document.getElementById('turn-info').textContent, moves: document.querySelectorAll('#log-panel .log-move').length });
          return orig.call(this, ids);
        };
      });
    });
    const names = ['あか', 'みどり', 'きいろ', 'あお', 'ぴんく', 'みずいろ'];
    await setup(page, { names, types: ['human', 'cpu', 'cpu', 'cpu', 'cpu', 'cpu'], mapSize: 5, maxTurns: 12 });
    let withStickers = 0, cleared = 0, pending = null;
    const start = Date.now();
    while (Date.now() - start < 150000 && cleared < 2) {
      if (await page.locator('#result-overlay').isVisible()) break;
      // シールが出ていた ターンの 公開（ログに 行動が出た）あとは、シールも 盤の しるしも 消えている
      if (pending) {
        const after = await page.evaluate((turn) => ({
          moves: [...document.querySelectorAll('#log-panel .log-move')].filter((e) => e.textContent.startsWith(`[T${turn}]`)).length,
          stickers: document.querySelectorAll('#players-info .ready-sticker').length,
          last: window.__ready[window.__ready.length - 1],
        }), pending);
        if (after.moves > 0) {
          assert(after.stickers === 0, `${pending}ターン目の 公開のあとも「きめた！」が のこっている`);
          assert(after.last && after.last.ids === null, `${pending}ターン目の 公開で 盤の しるしを 消していない`);
          cleared++;
          pending = null;
        }
      }
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) {
        const s = await page.evaluate(() => {
          const turn = Number(document.getElementById('turn-info').textContent.match(/ターン (\d+)/)[1]);
          const panel = document.getElementById('left-panel').getBoundingClientRect();
          const stickers = [...document.querySelectorAll('#players-info .ready-sticker')].map((st) => {
            const item = st.closest('.player-info-item');
            const r = st.getBoundingClientRect();
            return { id: item.dataset.id, cpu: item.querySelector('.pname').textContent.includes('🤖'), text: st.textContent,
              inside: r.width > 0 && r.left >= panel.left && r.right <= panel.right && r.top >= panel.top && r.bottom <= panel.bottom,
              visible: getComputedStyle(st).visibility !== 'hidden' && Number(getComputedStyle(st).opacity) > 0 };
          });
          const log = [...document.querySelectorAll('#log-panel .log-entry')].map((e) => e.textContent).filter((t) => t.startsWith(`[T${turn}]`));
          return { turn, stickers, log, last: window.__ready[window.__ready.length - 1] };
        });
        const cpuNames = names.slice(1);
        const leaked = s.log.filter((l) => cpuNames.some((n) => l.includes(`${n}:`) || l.includes(`${n} 🤖:`)));
        assert(leaked.length === 0, `${s.turn}ターン目: 公開の前に CPU の行動が ログに出た: ${leaked.join(' / ')}`);
        assert(!s.log.some((l) => /: (ためる|うつ|つらぬく|まもる|はねかえす|ほしに かえる)/.test(l)), `${s.turn}ターン目: 公開の前に 行動が ログに出た: ${s.log.join(' / ')}`);
        if (s.stickers.length) {
          assert(s.stickers.every((x) => x.cpu && x.text === 'きめた！' && x.visible), `「きめた！」が CPU ではない人に ついている・見えない: ${JSON.stringify(s.stickers)}`);
          assert(s.stickers.every((x) => x.inside), `「きめた！」が 一覧の枠で 切れている: ${JSON.stringify(s.stickers)}`);
          const ids = s.stickers.map((x) => x.id).sort().join(',');
          assert(s.last && s.last.ids && s.last.ids.slice().sort().join(',') === ids, `盤の しるし (${s.last && s.last.ids}) と 一覧の シール (${ids}) が ちがう`);
          if (withStickers === 0 && process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/cpu-ready-phone.png` });
          withStickers++;
          pending = s.turn;
        }
        await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {});
        await sleep(150);
        continue;
      }
      await sleep(80);
    }
    console.log(`  (「きめた！」を 見た ${withStickers}かい・公開で 消えた ${cleared}かい)`);
    assert(withStickers > 0, '人間が選んでいるあいだに「きめた！」が 出なかった');
    assert(cleared > 0, '公開のあとの「きめた！」を たしかめられなかった');
  },

  // ギミックが ぜんぶ オフ（はじめのまま）なら、ギミックの ものは 何も出ない（チップ・ログ・ルーレット・盤の演出）
  async gimmicksOffNoUI(page) {
    await recordStage(page);
    await page.addInitScript(() => {
      window.__gimmickCalls = [];
      document.addEventListener('DOMContentLoaded', () => {
        const orig = GameRenderer.prototype.playHappening;
        GameRenderer.prototype.playHappening = function (...args) {
          window.__gimmickCalls.push('playHappening');
          return orig.apply(this, args);
        };
      });
    });
    await setup(page, { names: ['', ''], types: ['human', 'cpu'], maxTurns: 6 });
    const pressed = await page.locator('.gimmick-toggle').evaluateAll((els) => els.map((e) => e.getAttribute('aria-pressed')));
    assert(pressed.length > 0 && pressed.every((p) => p === 'false'), `はじめから オンの ギミックがある: ${pressed.join(',')}`);
    const start = Date.now();
    while (Date.now() - start < 120000) {
      if ((await logText(page)).includes('--- ターン 5 ---')) break;
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {}); continue; }
      await sleep(100);
    }
    const text = await logText(page);
    assert(text.includes('--- ターン 5 ---'), '5ターン目まで すすまない');
    assert(await page.locator('#gimmick-chips .gimmick-chip').count() === 0 && !(await page.locator('#gimmick-chips').isVisible()), 'オフなのに チップが出ている');
    assert(!(await page.locator('#header').evaluate((h) => h.classList.contains('with-gimmicks'))), 'オフなのに ヘッダーが ギミックの形');
    assert(await page.locator('#header .title-word').isVisible(), 'オフなのに タイトルの文字が 消えている');
    for (const word of ['ギミック', 'ハプニング', '📦', '🌟', 'でか⭐', 'たまボックス']) assert(!text.includes(word), `オフなのに ログに「${word}」`);
    const roulettes = (await stageLog(page)).filter((e) => e.kind === 'stage' && e.cls.includes('roulette'));
    assert(roulettes.length === 0, 'オフなのに ルーレットが出た');
    const calls = await page.evaluate(() => window.__gimmickCalls);
    assert(calls.length === 0, `オフなのに 盤の ギミック演出: ${calls.join(',')}`);
  },

  // 一覧に のこりの まもるの 行を足しても、横持ちの iPad で 4人ぶんが スクロールなしで 見える（前と同じ）
  async landscapeListFitsFour(page) {
    await setup(page, { names: ['おじいちゃんだよ', 'ママ', 'たろう', 'はなこ'], types: ['human', 'cpu', 'cpu', 'cpu'], maxTurns: 8, gimmicks: [] });
    await page.waitForSelector('#players-info .stat-line.guard');
    const m = await page.evaluate(() => {
      const p = document.getElementById('left-panel');
      const last = [...document.querySelectorAll('#players-info .player-info-item')].pop().getBoundingClientRect();
      return { need: p.scrollHeight, has: p.clientHeight, lastBottom: last.bottom, panelBottom: p.getBoundingClientRect().bottom };
    });
    assert(m.need <= m.has && m.lastBottom <= m.panelBottom, `4人目が 一覧に 入りきらない (${m.need} > ${m.has}px)`);
  },

  // ギミック・のこりの まもる・ルーレットを足しても、スマホと iPad の 縦・横で はみ出さず、ヘッダーが のびない
  // （ギミック オフと くらべる。ふつうのターンと、ラストスパートの 🔥 札が出たときの 両方）
  async gimmickLayouts(page) {
    page.on('dialog', (d) => d.accept().catch(() => {}));
    const names = ['おじいちゃんだよ', 'ママ', 'たろう', 'はなこ', 'じろう', 'さぶろう'];
    await page.goto(BASE);
    const all = await page.evaluate(() => GIMMICKS.map((g) => g.key));
    for (const [w, h] of [[390, 844], [844, 390], [820, 1180], [1180, 820], [744, 1133]]) {
      const size = `${w}x${h}`;
      await page.setViewportSize({ width: w, height: h });
      const heights = {};
      for (const on of [false, true]) {
        const onReady = on ? async () => {
          const m = await page.evaluate(() => {
            const modal = document.querySelector('#setup-overlay .modal');
            const tg = [...document.querySelectorAll('.gimmick-toggle')];
            return { over: modal.scrollWidth > modal.clientWidth + 1, fits: tg.every((t) => t.scrollWidth <= t.clientWidth + 1 && t.getBoundingClientRect().right <= modal.getBoundingClientRect().right) };
          });
          assert(!m.over && m.fits, `${size}: 開始画面の ギミックが はみ出している`);
          if (process.env.SCRATCH) {
            await page.locator('#gimmick-toggles').scrollIntoViewIfNeeded();
            await page.screenshot({ path: `${process.env.SCRATCH}/layout-setup-${size}.png` });
          }
        } : null;
        await setup(page, { names, types: ['human', 'cpu', 'cpu', 'cpu', 'cpu', 'cpu'], maxTurns: 12, timeLimit: 10, gimmicks: on ? all : [], onReady });
        await waitForChoice(page);
        heights[on] = await headerNow(page);
        assert(!heights[on].overflow, `${size}${on ? ' ギミック' : ''}: ヘッダーの中身が はみ出している: ${heights[on].overflow}`);
        if (!on) continue;
        const m = await page.evaluate(() => {
          const r = (e) => e.getBoundingClientRect();
          const stats = document.getElementById('player-stats-display');
          const gd = document.getElementById('guard-display');
          const note = document.querySelector('.action-btn[data-action=guard] .action-note');
          const items = [...document.querySelectorAll('#players-info .player-info-item')];
          return {
            sw: document.scrollingElement.scrollWidth, iw: innerWidth, ih: innerHeight,
            chips: document.querySelectorAll('#gimmick-chips .gimmick-chip').length,
            statsFit: stats.scrollWidth <= stats.clientWidth + 1,
            guardShown: r(gd).width > 0 && r(gd).right <= r(stats).right + 1,
            noteFits: note.scrollWidth <= note.clientWidth + 1,
            listGuard: items.every((it) => { const g = it.querySelector('.stat-line.guard'); return g && r(g).width > 0 && r(g).right <= r(it).right + 1 && r(g).bottom <= r(it).bottom + 1; }),
            panelBottom: r(document.getElementById('action-panel')).bottom,
          };
        });
        assert(m.sw <= m.iw, `${size}: 横に はみ出している (${m.sw} > ${m.iw})`);
        assert(m.chips === all.length, `${size}: チップが ${all.length}こ ない (${m.chips})`);
        assert(m.statsFit && m.guardShown, `${size}: 選ぶ画面の のこりの まもるが はみ出している`);
        assert(m.noteFits, `${size}: まもるボタンの 書き方が はみ出している`);
        assert(m.listGuard, `${size}: 一覧の のこりの まもるが チップから はみ出している`);
        assert(m.panelBottom <= m.ih + 1, `${size}: 行動パネルが 画面から はみ出している`);
        if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/layout-${size}.png` });
        // ⭐ が 2けたに なっても 一覧の高さ（＝盤の大きさ）が かわらない（縦持ちの チップの 行の わけかた）
        const grow = await page.evaluate(async () => {
          const frame = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
          const panel = document.getElementById('left-panel');
          const before = panel.getBoundingClientRect().height;
          document.querySelectorAll('#players-info .stat-line.score .stat-value').forEach((e) => { e.textContent = '88'; });
          await frame();
          const after = panel.getBoundingClientRect().height;
          const fit = [...document.querySelectorAll('#players-info .player-info-item')].every((it) => it.scrollWidth <= it.clientWidth + 1);
          return { before, after, fit };
        });
        assert(grow.after === grow.before, `${size}: ⭐ が 2けたに なると 一覧が のびる (${grow.before} → ${grow.after}px)`);
        if (w < h) assert(grow.fit, `${size}: ⭐ が 2けたに なると 一覧の チップから はみ出す`);
        // ラストスパートの まもるボタン（パワーアップの書き方の下に のこりの数）でも はみ出さない。盤は ほとんど 小さくならない
        const sp = await page.evaluate(async () => {
          const frame = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
          const btn = document.querySelector('.action-btn[data-action=guard]');
          const note = btn.querySelector('.action-note');
          // まず パワーアップの書き方だけ（前からの ラストスパートの形）。そこに のこりの数を足しても 盤の大きさが かわらないか
          const { text } = Stage.guardNote(2, Stage.powerUps(SPURT_BONUS, SHOT_HIT_AMMO).find((u) => u.type === 'guard').note);
          note.textContent = text;
          btn.classList.add('powered');
          await frame();
          const before = document.getElementById('game-canvas').getBoundingClientRect().width;
          // app.js の guardSub と おなじ形（せまい画面では「かい」を かくす）
          const s = document.createElement('span');
          s.className = 'note-sub';
          s.textContent = 'あと ';
          const gw = document.createElement('span');
          gw.className = 'gw';
          gw.textContent = 'かい';
          s.append('2', gw);
          note.append(s);
          await frame();
          const after = document.getElementById('game-canvas').getBoundingClientRect().width;
          const b = btn.getBoundingClientRect(), r = s.getBoundingClientRect(), icon = btn.querySelector('.action-icon').getBoundingClientRect();
          const fire = getComputedStyle(btn, '::after');
          const fw = parseFloat(fire.width), fh = parseFloat(fire.height);
          const fireBox = { left: b.right - parseFloat(fire.right) - fw, right: b.right - parseFloat(fire.right), top: b.top + parseFloat(fire.top), bottom: b.top + parseFloat(fire.top) + fh };
          const apart = (p, q) => p.right <= q.left || q.right <= p.left || p.bottom <= q.top || q.bottom <= p.top;
          // ボタンの ことばが とちゅうで おれていない（5つの ボタン ぜんぶ）
          const words = window.__wordsWhole(document.querySelectorAll('#action-buttons .action-name, #action-buttons .action-note'));
          return { before, after, fits: note.scrollWidth <= note.clientWidth + 1 && note.getBoundingClientRect().bottom <= btn.getBoundingClientRect().bottom,
            subShown: getComputedStyle(s).display !== 'none' && r.width > 0,
            sub: r.width > 0 && r.left >= b.left && r.top >= b.top && r.right <= b.right && r.bottom <= b.bottom && apart(r, icon) && apart(r, fireBox),
            ...words,
            bottom: document.getElementById('action-panel').getBoundingClientRect().bottom, ih: innerHeight };
        });
        assert(sp.fits, `${size}: スパートの まもるボタンの 書き方が はみ出している`);
        assert(sp.wordsWhole, `${size}: スパートの ボタンの ことばが とちゅうで おれている: ${sp.broken.join(' / ')}`);
        // スマホ（はば 600 まで）は ボタンが せまいので すみの 札を 出さない（のこりの数は 上の 🛡️ の 数で 見える）
        if (w <= 600) assert(!sp.subShown, `${size}: せまい ボタンに のこりの数の 札が 出ている`);
        else assert(sp.sub, `${size}: スパートの のこりの数が ボタンから はみ出すか、絵・🔥 に かさなっている`);
        assert(sp.bottom <= sp.ih + 1, `${size}: スパートで 行動パネルが 画面から はみ出している`);
        assert(Math.abs(sp.after - sp.before) <= 1, `${size}: スパートの まもるで 盤が 小さくなる (${Math.round(sp.before)} → ${Math.round(sp.after)}px)`);
        if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/layout-spurt-${size}.png` });
        // ルーレットの カード（いちばん長い名前）も 画面に おさまる
        const card = await page.evaluate(async () => {
          const st = new Stage(document.getElementById('stage'), document.getElementById('confetti'));
          const longest = HAPPENINGS.reduce((a, b) => (Stage.textUnits(b.name) > Stage.textUnits(a.name) ? b : a));
          st.roulette(HAPPENINGS, longest);
          await new Promise((res) => setTimeout(res, Stage.ROULETTE_SPIN + 450));
          const c = document.querySelector('#stage .roulette-card');
          const r = c.getBoundingClientRect();
          const parts = [...c.querySelectorAll('.roulette-name, .roulette-head, .roulette-desc')];
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, iw: innerWidth, ih: innerHeight,
            fits: parts.every((e) => e.scrollWidth <= e.clientWidth + 1), name: c.querySelector('.roulette-name').textContent, want: longest.name };
        });
        if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/layout-roulette-${size}.png` });
        assert(card.name === card.want, `${size}: ルーレットが とまらない (${card.name})`);
        assert(card.left >= 0 && card.top >= 0 && card.right <= card.iw && card.bottom <= card.ih, `${size}: ルーレットの カードが 画面から はみ出す ${JSON.stringify(card)}`);
        assert(card.fits, `${size}: ルーレットの 文字が はみ出している`);
      }
      for (const k of ['normal', 'spurt']) {
        assert(heights.true[k] <= heights.false[k], `${size}: ギミックを オンにすると ヘッダーが のびる（${k}: ${heights.false[k]} → ${heights.true[k]}px）`);
      }
    }
  },

  // ==================== つらぬく・のんびりターンの ⭐・でか⭐（2026-12-23） ====================

  // ⚡ つらぬく：たま 1こ では 押せない（理由つき）。たま 2こ で えらべて、まもった あいてにも あたる（まもりを つらぬいた！）
  async pierceBreaksGuard(page) {
    await ammoOneEachTurn(page, 1);
    await setup(page, { names: ['あか', 'あお'], mapSize: 5, maxTurns: 12 });
    await waitForChoice(page);
    const pierce = page.locator('.action-btn[data-action=pierce]');
    assert(await pierce.isVisible() && await pierce.isDisabled(), 'たま 1こ なのに つらぬく が押せる（か 見えない）');
    assert((await pierce.locator('.action-note').innerText()) === 'たまが たりない', `つらぬく の 理由が ちがう: ${await pierce.locator('.action-note').innerText()}`);
    // つぎの ターンから たま 2こ。あか は つらぬく、あお は まもる
    await setHumanAmmo(page, 2);
    let piercedTurn = 0;
    let line = null;
    const start = Date.now();
    while (Date.now() - start < 150000 && !line) {
      if (await page.locator('#result-overlay').isVisible()) throw new Error('つらぬく を ためせないまま おわった');
      if (piercedTurn) {
        line = (await logLines(page)).find((l) => l.startsWith(`[T${piercedTurn}]`) && l.includes('まもりを つらぬいた'));
        if (line) break;
      }
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await calmShown(page)) { await passCalm(page); continue; }
      if (await enabledActions(page).count() > 0) {
        const who = await page.locator('#chooser-name').innerText();
        const ammo = await page.locator('#ammo-display').innerText();
        if (ammo !== '●●○' || (piercedTurn && piercedTurn !== await turnNow(page))) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1500 }).catch(() => {}); continue; }
        if (who === 'あか') {
          const pNote = await pierce.locator('.action-note').innerText();
          assert(await pierce.isEnabled() && (pNote === 'たま 2こ' || pNote === 'あてたら ⭐2'), `たま 2こ なのに つらぬく が押せない (${pNote})`);
          await pierce.click({ timeout: 1500 });
          await sleep(200);
          if (await targetPadShown(page)) { await sleep(450); await page.locator('.target-btn').first().click({ timeout: 1000 }); }
          piercedTurn = await turnNow(page);
        } else {
          const guard = page.locator('.action-btn[data-action=guard]:not([disabled])');
          await (await guard.count() ? guard : page.locator('.action-btn[data-action=charge]')).click({ timeout: 1500 }).catch(() => {});
        }
        await sleep(150);
        continue;
      }
      await sleep(100);
    }
    assert(line, `つらぬく が まもりを わらない（${piercedTurn}ターン目）: ${(await logLines(page)).filter((l) => l.startsWith(`[T${piercedTurn}]`)).join(' / ')}`);
    const turnLines = (await logLines(page)).filter((l) => l.startsWith(`[T${piercedTurn}]`));
    assert(turnLines.some((l) => l.startsWith(`[T${piercedTurn}] あか: つらぬく（`)) && turnLines.some((l) => l === `[T${piercedTurn}] あお: まもる`),
      `公開の 行動が ちがう: ${turnLines.join(' / ')}`);
    assert(/💥 あか が あお の まもりを つらぬいた！ ⭐\+\d/.test(line), `ログが ちがう: ${line}`);
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/pierce.png` });
  },

  // だれとも ならんでいない ターン：たま 1〜2こ の 人は、目隠し画面なしで「🔋 ためる」と「⭐ ほしに かえる」の 2つから えらぶ。
  // どちらの ボタンも きく（⭐ は たま 1こ → ⭐1）。たまが いっぱいなら じどうで ⭐ に かえる（お知らせと ログ）
  async calmChoicePublic(page) {
    await ammoOneEachTurn(page, 1);
    await setup(page, { names: ['あか', 'あお'], mapSize: 7, maxTurns: 12 });
    const picked = []; // { turn, name, action, score }
    const start = Date.now();
    const done = () => picked.some((x) => x.action === 'star') && picked.some((x) => x.action === 'charge');
    while (Date.now() - start < 150000 && !done()) {
      if (await page.locator('#result-overlay').isVisible()) { await stepResult(page); if (await page.locator('#final-stage').isVisible()) { await sleep(450); await page.locator('#replay-btn').click(); } continue; }
      if (await calmShown(page)) {
        await sleep(450); // 出た直後は 2度押し対策で 押せない
        const v = await page.evaluate(() => {
          const shown = [...document.querySelectorAll('#action-buttons .action-btn')].filter((b) => getComputedStyle(b).display !== 'none');
          const name = document.getElementById('chooser-name').textContent;
          const item = [...document.querySelectorAll('#players-info .player-info-item')].find((it) => it.querySelector('.pname').textContent === name);
          return {
            shown: shown.map((b) => b.dataset.action), enabled: shown.filter((b) => !b.disabled).map((b) => b.dataset.action),
            star: shown.find((b) => b.dataset.action === 'star')?.innerText.replace(/\s+/g, ' ').trim(),
            charge: shown.find((b) => b.dataset.action === 'charge')?.innerText.replace(/\s+/g, ' ').trim(),
            wide: shown.every((b) => b.getBoundingClientRect().width >= innerWidth * 0.4),
            name, phase: document.getElementById('phase-text').textContent,
            cover: !document.getElementById('cover').classList.contains('hidden'),
            ammo: document.getElementById('ammo-display').textContent,
            score: item ? Number(item.querySelector('.stat-line.score .stat-value').textContent) : NaN,
            turn: Number(document.getElementById('turn-info').textContent.match(/ターン (\d+)/)[1]),
          };
        });
        assert(v.shown.join(',') === 'charge,star' && v.enabled.join(',') === 'charge,star', `2たくの ボタンが ちがう: ${v.shown.join(',')} / ${v.enabled.join(',')}`);
        assert(v.star === '⭐ ほしに かえる たま 1こ → ⭐1' && v.charge === '🔋 ためる たま +1', `2たくの 書き方が ちがう: ${v.charge} / ${v.star}`);
        assert(v.wide, '2たくの ボタンが 大きくない');
        assert(!v.cover, '2たくに 目隠し画面が 出ている');
        assert(v.name && v.phase.includes(v.name) && v.phase.includes('どっちに する'), `だれが えらぶのか 出ていない: ${v.name} / ${v.phase}`);
        assert(v.ammo === '●○○', `テストの前提が崩れた: たまが 1こ ではない (${v.ammo})`);
        if (picked.length === 0 && process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/calm-choice.png` });
        const action = picked.some((x) => x.action === 'star') ? 'charge' : 'star';
        await page.locator(`.action-btn[data-action=${action}]`).click({ timeout: 1500 });
        picked.push({ turn: v.turn, name: v.name, action, score: v.score });
        await sleep(150);
        continue;
      }
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1500 }).catch(() => {}); continue; }
      await sleep(100);
    }
    assert(done(), `2たくで 両方を ためせなかった: ${JSON.stringify(picked)}`);
    // 公開の ログ: ⭐ に かえた人は ⭐+1、ためた人は ためる
    const waitLine = async (pred, what) => {
      const t0 = Date.now();
      while (Date.now() - t0 < 30000) {
        const l = (await logLines(page)).find(pred);
        if (l) return l;
        if (await coverVisible(page)) await tapCover(page);
        else if (await calmShown(page)) await passCalm(page);
        else if (await enabledActions(page).count() > 0) await page.locator('.action-btn[data-action=charge]').click({ timeout: 1500 }).catch(() => {});
        await sleep(150);
      }
      throw new Error(`ログに 出ない: ${what}`);
    };
    const star = picked.find((x) => x.action === 'star');
    await waitLine((l) => l === `[T${star.turn}] ${star.name}: ほしに かえる`, `${star.name}: ほしに かえる`);
    await waitLine((l) => l === `[T${star.turn}] ⭐ ${star.name} は たまを ⭐に かえた！ ⭐+1`, `${star.name} の ⭐+1`);
    const charge = picked.find((x) => x.action === 'charge');
    await waitLine((l) => l === `[T${charge.turn}] ${charge.name}: ためる`, `${charge.name}: ためる`);
    // たまが いっぱいなら えらばずに ⭐ に かえる
    await setHumanAmmo(page, 3);
    const fullLine = await waitLine((l) => l.includes('は たまが いっぱいなので たま1こを ⭐に かえる'), 'たまが いっぱい の お知らせ');
    const fullTurn = Number(fullLine.match(/^\[T(\d+)\]/)[1]);
    const who = fullLine.replace(/^\[T\d+\] /, '').split(' は ')[0].split('・');
    for (const name of who) {
      await waitLine((l) => l === `[T${fullTurn}] ${name}: ほしに かえる`, `${name} の じどうの ⭐`);
      await waitLine((l) => l === `[T${fullTurn}] ⭐ ${name} は たまを ⭐に かえた！ ⭐+1`, `${name} の じどうの ⭐+1`);
    }
    console.log(`  (えらんだ: ${picked.map((x) => `${x.turn}:${x.name}:${x.action}`).join(' ')}・いっぱい: ${fullTurn}ターン目 ${who.join('・')})`);
  },

  // 2たくも 時間切れは ためる
  async calmTimeoutCharges(page) {
    await ammoOneEachTurn(page, 1);
    await setup(page, { names: ['あか', 'あお'], mapSize: 7, maxTurns: 12, timeLimit: 5 });
    const start = Date.now();
    let seen = null;
    while (Date.now() - start < 120000 && !seen) {
      if (await calmShown(page)) {
        seen = { turn: await turnNow(page), name: await page.locator('#chooser-name').innerText() };
        break;
      }
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1500 }).catch(() => {}); continue; }
      await sleep(100);
    }
    assert(seen, '2たくが 出なかった');
    const t0 = Date.now();
    let lines = [];
    while (Date.now() - t0 < 20000) {
      lines = (await logLines(page)).filter((l) => l.startsWith(`[T${seen.turn}]`));
      if (lines.includes(`[T${seen.turn}] ${seen.name}: ためる`)) break;
      await sleep(200);
    }
    assert(lines.includes(`[T${seen.turn}] ${seen.name}: じかんぎれで ためる`), `時間切れの ログがない: ${lines.join(' / ')}`);
    assert(lines.includes(`[T${seen.turn}] ${seen.name}: ためる`), `時間切れで ためるに ならない: ${lines.join(' / ')}`);
  },

  // ギミック「でか⭐」：さいごに もっていた人は しょうごう はっぴょうで ⭐+3（ほかの 賞は 称号だけで ⭐ は ふえない。2026-12-24）。
  // 当たりが あれば ログに でか⭐の ゲット
  async bigStarBonus(page) {
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        // だれにも 当たらなかった 試合でも でか⭐の 賞を 見られるように、さいごまで だれも もっていなければ 1人目に もたせる
        const orig = GameManager.prototype.applyBonusAwards;
        GameManager.prototype.applyBonusAwards = function () {
          window.__heldNaturally = this.bigStarHolder !== null;
          if (this.gimmicks.bigStar && !this.players.has(this.bigStarHolder)) this.bigStarHolder = 'p0';
          window.__holder = this.players.get(this.bigStarHolder).name;
          window.__before = Object.fromEntries([...this.players.values()].map((p) => [p.name, p.score]));
          return orig.call(this);
        };
      });
    });
    await setup(page, { names: ['あか', 'あお'], types: ['human', 'cpu'], maxTurns: 6, gimmicks: ['bigStar'] });
    const cards = [];
    const start = Date.now();
    while (Date.now() - start < 150000) {
      if (await page.locator('#final-stage').isVisible() && await page.locator('#result-overlay').isVisible()) break;
      if (await page.locator('#bonus-stage').isVisible()) {
        const c = await page.evaluate(() => {
          const card = document.getElementById('bonus-card');
          return { title: card.querySelector('.bonus-title')?.textContent, plus: card.querySelector('.bonus-plus')?.textContent,
            desc: card.querySelector('.bonus-desc')?.textContent, winners: [...card.querySelectorAll('.bonus-winner')].map((e) => e.textContent) };
        });
        if (c.title && (!cards.length || cards[cards.length - 1].title !== c.title)) {
          cards.push(c);
          if (c.title === 'でか⭐' && process.env.SCRATCH) { await sleep(700); await page.screenshot({ path: `${process.env.SCRATCH}/bonus-big-star.png` }); }
        }
        await sleep(450);
        await page.locator('#bonus-next-btn').click({ timeout: 1000 }).catch(() => {});
        continue;
      }
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await calmShown(page)) { await passCalm(page); continue; }
      if (await targetPadShown(page)) { await sleep(450); await page.locator('.target-btn').first().click({ timeout: 1000 }).catch(() => {}); continue; }
      if (await enabledActions(page).count() > 0) {
        const shoot = page.locator('.action-btn[data-action=shoot]:not([disabled])');
        await (await shoot.count() ? shoot : page.locator('.action-btn[data-action=charge]')).click({ timeout: 1000 }).catch(() => {});
        await sleep(150);
        continue;
      }
      await sleep(150);
    }
    assert(await page.locator('#final-stage').isVisible(), '順位が出ない');
    const holder = await page.evaluate(() => window.__holder);
    const big = cards.find((c) => c.title === 'でか⭐');
    assert(big, `でか⭐の 賞が 出ない: ${cards.map((c) => c.title).join(',')}`);
    assert(big.plus === '⭐+3' && big.winners.join(',') === holder && big.desc === 'さいごに でか⭐を もっていた', `でか⭐の 賞が ちがう: ${JSON.stringify(big)}（もっていた人 ${holder}）`);
    assert(cards.filter((c) => c !== big).every((c) => c.plus === 'しょうごう ゲット！' && /（\d+かい）$/.test(c.desc)), `ほかの 賞が 称号だけ ではない: ${JSON.stringify(cards)}`);
    // さいごの ⭐ = 発表の前 + もらった賞の ⭐
    const before = await page.evaluate(() => window.__before);
    const rows = await page.locator('.result-row').evaluateAll((els) => Object.fromEntries(els.map((e) => [e.querySelector('.result-player').textContent, Number(e.querySelector('.result-score').textContent.replace('⭐', ''))])));
    for (const [name, score] of Object.entries(rows)) {
      const plus = cards.filter((c) => c.winners.includes(name) && c.plus.startsWith('⭐+')).reduce((n, c) => n + Number(c.plus.replace('⭐+', '')), 0);
      assert(score === before[name] + plus, `${name} の ⭐ が ちがう: ${before[name]} + ${plus} ≠ ${score}`);
    }
    const text = await logText(page);
    assert(text.includes(`🌟 でか⭐: ${holder} ⭐+3`), 'ログに でか⭐の 賞が ない');
    // 当たりが あった 試合なら、さいしょの 当たりで でか⭐を ゲット
    const hit = /あたった！|つらぬいた！/.test(text);
    if (hit) assert(text.includes('でか⭐を ゲット！'), '当たったのに でか⭐を ゲット が ログにない');
    assert(!text.includes('ひろった'), 'でか⭐を ひろう ログが のこっている');
    console.log(`  (賞: ${cards.map((c) => `${c.title} ${c.plus}`).join('・')}、もっていた人 ${holder}${(await page.evaluate(() => window.__heldNaturally)) ? '（あてて ゲット）' : '（テストで もたせた）'})`);
  },

  // 5つの ボタンが 1行に ならび、スマホの 縦でも iPad でも 押せる 大きさで、名前と 書き方が とちゅうで おれない。
  // ラストスパートの 書き方（パワーアップ）と、2たく（ためる・⭐）でも おなじ
  async fiveButtonsFit(page) {
    page.on('dialog', (d) => d.accept().catch(() => {}));
    for (const [w, h] of [[390, 844], [360, 740], [844, 390], [744, 1133], [820, 1180], [1180, 820], [1366, 1024]]) {
      const size = `${w}x${h}`;
      await page.setViewportSize({ width: w, height: h });
      await setup(page, { names: ['おじいちゃんだよ', 'ママ', 'たろう', 'はなこ'], types: ['human', 'cpu', 'cpu', 'cpu'], maxTurns: 8 });
      await waitForChoice(page);
      await sleep(450);
      const measure = () => page.evaluate(() => {
        const btns = [...document.querySelectorAll('#action-buttons .action-btn')].filter((b) => getComputedStyle(b).display !== 'none');
        const rs = btns.map((b) => b.getBoundingClientRect());
        return {
          actions: btns.map((b) => b.dataset.action),
          oneRow: rs.every((r) => Math.abs(r.top - rs[0].top) < 1),
          inside: rs.every((r) => r.left >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5),
          minW: Math.min(...rs.map((r) => r.width)), minH: Math.min(...rs.map((r) => r.height)),
          fits: btns.every((b) => [...b.querySelectorAll('.action-name, .action-note')].every((e) => e.scrollWidth <= e.clientWidth + 1)),
          ...window.__wordsWhole(btns.flatMap((b) => [...b.querySelectorAll('.action-name, .action-note')])),
          board: document.getElementById('game-canvas').getBoundingClientRect().width,
        };
      });
      const normal = await measure();
      assert(normal.actions.join(',') === 'charge,shoot,pierce,guard,reflect', `${size}: ボタンが ちがう: ${normal.actions.join(',')}`);
      assert(normal.oneRow && normal.inside, `${size}: ボタンが 1行に ならばないか 画面から はみ出す`);
      assert(normal.minW >= 56 && normal.minH >= 56, `${size}: ボタンが 小さすぎる (${Math.round(normal.minW)}x${Math.round(normal.minH)})`);
      assert(normal.fits && normal.wordsWhole, `${size}: ボタンの ことばが はみ出すか おれている: ${normal.broken.join(' / ')}`);
      if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/buttons-${size}.png` });
      // ラストスパートの 書き方（ぜんぶ パワーアップ、まもるは すみの 札つき）にしても はみ出さず、おれない
      await page.evaluate(() => {
        for (const u of Stage.powerUps(SPURT_BONUS, SHOT_HIT_AMMO)) {
          const b = document.querySelector(`.action-btn[data-action=${u.type}]`);
          b.classList.add('powered');
          const note = b.querySelector('.action-note');
          note.textContent = u.note;
          if (u.type === 'guard') {
            const s = document.createElement('span');
            s.className = 'note-sub';
            s.textContent = 'あと ';
            const gw = document.createElement('span');
            gw.className = 'gw';
            gw.textContent = 'かい';
            s.append('2', gw);
            note.append(s);
          }
        }
      });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const spurt = await measure();
      assert(spurt.oneRow && spurt.inside && spurt.fits && spurt.wordsWhole, `${size}: スパートの ボタンが はみ出すか おれている: ${spurt.broken.join(' / ')}`);
      if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/buttons-spurt-${size}.png` });
      // 2たく（ためる と ⭐）：2つが 大きく、盤は 小さく ならない
      const calm = await page.evaluate(async () => {
        const panel = document.getElementById('action-panel');
        const before = document.getElementById('game-canvas').getBoundingClientRect().width;
        panel.classList.add('calm');
        const star = document.querySelector('.action-btn[data-action=star] .action-note');
        star.textContent = Stage.starNote(1);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const btns = [...document.querySelectorAll('#action-buttons .action-btn')].filter((b) => getComputedStyle(b).display !== 'none');
        const out = { actions: btns.map((b) => b.dataset.action), minW: Math.min(...btns.map((b) => b.getBoundingClientRect().width)),
          fits: btns.every((b) => [...b.querySelectorAll('.action-name, .action-note')].every((e) => e.scrollWidth <= e.clientWidth + 1)),
          ...window.__wordsWhole(btns.flatMap((b) => [...b.querySelectorAll('.action-name, .action-note')])),
          before, after: document.getElementById('game-canvas').getBoundingClientRect().width };
        panel.classList.remove('calm');
        return out;
      });
      assert(calm.actions.join(',') === 'charge,star', `${size}: 2たくの ボタンが ちがう: ${calm.actions.join(',')}`);
      assert(calm.minW >= w * 0.4 && calm.fits && calm.wordsWhole, `${size}: 2たくの ボタンが 小さいか はみ出す (${Math.round(calm.minW)}px)`);
      assert(calm.after >= calm.before - 1, `${size}: 2たくで 盤が 小さくなる (${Math.round(calm.before)} → ${Math.round(calm.after)}px)`);
    }
  },

  // ==================== つらぬくが くだける・うつで たま+1・たまボックスなし（2026-12-24） ====================

  // あか の うつ と CPU の つらぬく が まっすぐ ぶつかると、つらぬく だけ くだけて、うつ は そのまま あお に あたる。
  // ログは くだけた → あたった（たま+1）の 順。⭐ は あか だけ ふえる
  async pierceBurstsOnShot(page) {
    await ammoOneEachTurn(page, 1);
    await forceCpu(page, { type: 'pierce', ammo: 2 });
    await setup(page, { names: ['あか', 'あお'], types: ['human', 'cpu'], mapSize: 5, maxTurns: 6 });
    let shotTurn = 0;
    let before = null;
    const start = Date.now();
    while (Date.now() - start < 150000) {
      if (shotTurn && await turnLogged(page, shotTurn)) break;
      if (await page.locator('#result-overlay').isVisible()) throw new Error('うつ を ためせないまま おわった');
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await calmShown(page)) { await passCalm(page); continue; }
      if (await enabledActions(page).count() > 0) {
        if (shotTurn) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1500 }).catch(() => {}); continue; }
        before = await listScores(page);
        await page.locator('.action-btn[data-action=shoot]').click({ timeout: 1500 }); // あいては 1人なので 押すだけ
        shotTurn = await turnNow(page);
        await sleep(150);
        continue;
      }
      await sleep(100);
    }
    assert(shotTurn && await turnLogged(page, shotTurn), `うった ターン（${shotTurn}）の けっかが 出ない`);
    const after = await listScores(page);
    const lines = (await logLines(page)).filter((l) => l.startsWith(`[T${shotTurn}] `)).map((l) => l.replace(/^\[T\d+\] /, ''));
    const burst = lines.indexOf('💥 あお の つらぬくが くだけた！ あか の たまは そのまま とぶ！');
    const hit = lines.findIndex((l) => /^💥 あか の たまが あお に あたった！ ⭐\+\d+ たま\+1$/.test(l));
    assert(lines.some((l) => l.startsWith('あか: うつ（')) && lines.some((l) => l.startsWith('あお: つらぬく（')), `公開の 行動が ちがう: ${lines.join(' / ')}`);
    assert(burst >= 0, `つらぬく が くだけた ログがない: ${lines.join(' / ')}`);
    assert(hit > burst, `うつ が あたった ログが（くだけた あとに）ない: ${lines.join(' / ')}`);
    assert(!lines.some((l) => l.includes('ぶつかって きえた') || l.includes('あお の つらぬく たまが')), `つらぬく が のこっている: ${lines.join(' / ')}`);
    // ⭐ は うつ の 人だけ（1いボーナスの 行が あれば その ぶんも）
    const plus = lines.filter((l) => l.startsWith('💥 あか の たまが') || l.startsWith('👑 あか は'))
      .reduce((n, l) => n + Number((l.match(/⭐\+(\d+)/) || [0, 0])[1]), 0);
    assert(after.p0 === before.p0 + plus && after.p1 === before.p1, `⭐ が ちがう: あか ${before.p0} → ${after.p0}（+${plus}）・あお ${before.p1} → ${after.p1}`);
    if (process.env.SCRATCH) await page.screenshot({ path: `${process.env.SCRATCH}/pierce-burst.png` });
    console.log(`  (${shotTurn}ターン目: ${lines.slice(-3).join(' / ')})`);
  },

  // うつで 当てたら たまが もどる：一覧の あか の たまが ●○○（えらぶとき）→ ○○○（公開で うった）→ ●○○（当たって もどった）。
  // もどるのは 当たった ターンの けっか（つぎの ターンの はじめの たまの 書きかえ ではない）
  async shotHitRefundsAmmo(page) {
    await ammoOneEachTurn(page, 1);
    await forceCpu(page, { type: 'charge' }); // あお は まもらない・はねかえさない・うたない
    await page.addInitScript(() => {
      window.__ammoSeen = [];
      document.addEventListener('DOMContentLoaded', () => {
        const rec = () => {
          const v = document.querySelector('#players-info .player-info-item[data-id="p0"] .stat-line.ammo .stat-value');
          const logs = [...document.querySelectorAll('#log-panel .log-entry')].map((e) => e.textContent);
          const now = { ammo: v ? v.textContent : '', refunds: logs.filter((l) => /あか の たまが あお に あたった！ .*たま\+1$/.test(l)).length,
            turns: logs.filter((l) => l.includes('--- ターン')).length };
          const last = window.__ammoSeen[window.__ammoSeen.length - 1];
          if (!last || last.ammo !== now.ammo || last.refunds !== now.refunds || last.turns !== now.turns) window.__ammoSeen.push(now);
        };
        const mo = new MutationObserver(rec);
        mo.observe(document.getElementById('players-info'), { childList: true, subtree: true, characterData: true });
        mo.observe(document.getElementById('log-panel'), { childList: true });
      });
    });
    await setup(page, { names: ['あか', 'あお'], types: ['human', 'cpu'], mapSize: 5, maxTurns: 6 });
    const refunded = () => page.evaluate(() => window.__ammoSeen.some((e) => e.refunds > 0));
    const start = Date.now();
    while (Date.now() - start < 150000 && !(await refunded())) {
      if (await page.locator('#result-overlay').isVisible()) throw new Error('うつ が あたらないまま おわった');
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await calmShown(page)) { await passCalm(page); continue; }
      if (await enabledActions(page).count() > 0) {
        await page.locator('.action-btn[data-action=shoot]').click({ timeout: 1500 }).catch(() => {});
        await sleep(150);
        continue;
      }
      await sleep(100);
    }
    const seen = await page.evaluate(() => window.__ammoSeen);
    const i = seen.findIndex((e) => e.refunds > 0);
    assert(i > 0, `うつが あたって たま+1 の ログが 出ない: ${(await logLines(page)).slice(-6).join(' / ')}`);
    const turn = seen[i].turns;
    const same = seen.slice(0, i).filter((e) => e.turns === turn).map((e) => e.ammo);
    const shot = same.lastIndexOf('○○○');
    assert(shot > 0 && same.slice(0, shot).includes('●○○'), `公開で たまが へらない（${turn}ターン目: ${same.join(' → ')}）`);
    assert(seen[i].ammo === '●○○', `あたっても たまが もどらない（${[...same, seen[i].ammo].join(' → ')}）`);
    const line = (await logLines(page)).find((l) => /あか の たまが あお に あたった！ .*たま\+1$/.test(l));
    assert(/^\[T\d+\] 💥 あか の たまが あお に あたった！ ⭐\+\d+ たま\+1$/.test(line), `ログが ちがう: ${line}`);
    console.log(`  (${turn}ターン目: ${[...same, seen[i].ammo].join(' → ')}・${line})`);
  },

  // たまボックスは なくなった：開始画面に ボタンも せつめいも ない。まえに オンで 保存した 設定は 読みこむと きえる
  // （でか⭐ と いっしょに オンだったら でか⭐ だけ のこり、試合も ふつうに すすむ）
  async ammoBoxSettingIgnored(page) {
    page.on('dialog', (d) => d.accept().catch(() => {}));
    await page.goto(BASE);
    await page.waitForSelector('.gimmick-toggle');
    const seed = async (v) => {
      await page.evaluate((x) => localStorage.setItem('gridBattle.gimmicks', x), v);
      await page.reload();
      await page.waitForSelector('.gimmick-toggle');
    };
    const look = () => page.evaluate(() => {
      const tg = [...document.querySelectorAll('.gimmick-toggle')];
      return { keys: tg.map((e) => e.dataset.key), on: tg.filter((e) => e.getAttribute('aria-pressed') === 'true').map((e) => e.dataset.key),
        text: document.getElementById('setup-overlay').textContent, saved: localStorage.getItem('gridBattle.gimmicks'),
        engine: GIMMICKS.map((g) => g.key), rules: document.querySelectorAll('#rules-gimmicks li').length };
    });
    await seed(JSON.stringify({ ammoBox: true }));
    let v = await look();
    assert(v.engine.join(',') === 'bigStar,happening' && v.keys.join(',') === v.engine.join(','), `ギミックの ボタンが ちがう: ${v.keys.join(',')}`);
    assert(v.on.length === 0, `たまボックスだけ オンだったのに オンの ボタンがある: ${v.on.join(',')}`);
    assert(v.rules === v.engine.length, `あそびかた の ギミックの 行が ちがう (${v.rules})`);
    assert(!v.text.includes('たまボックス') && !v.text.includes('📦'), '開始画面に たまボックスが のこっている');
    assert(v.saved && !v.saved.includes('ammoBox'), `まえの たまボックスの 設定が のこっている: ${v.saved}`);
    await seed(JSON.stringify({ ammoBox: true, bigStar: true }));
    v = await look();
    assert(v.on.join(',') === 'bigStar', `でか⭐ だけ オンに ならない: ${v.on.join(',')}`);
    assert(!v.saved.includes('ammoBox') && JSON.parse(v.saved).bigStar === true, `設定の のこりかたが ちがう: ${v.saved}`);
    // setup() は ギミックに さわらない（おぼえているまま）。試合の チップと ログは でか⭐ だけ
    await setup(page, { names: ['あか', 'あお'], types: ['human', 'cpu'], mapSize: 5, maxTurns: 6 });
    await page.waitForSelector('#gimmick-chips .gimmick-chip', { timeout: 5000 });
    const chips = await page.locator('#gimmick-chips .gimmick-chip').evaluateAll((els) => els.map((e) => e.dataset.key));
    assert(chips.join(',') === 'bigStar', `試合の チップが ちがう: ${chips.join(',')}`);
    const start = Date.now();
    while (Date.now() - start < 90000 && !(await logText(page)).includes('--- ターン 3 ---')) {
      if (await coverVisible(page)) { await tapCover(page); continue; }
      if (await calmShown(page)) { await passCalm(page); continue; }
      if (await enabledActions(page).count() > 0) { await page.locator('.action-btn[data-action=charge]').click({ timeout: 1000 }).catch(() => {}); continue; }
      await sleep(100);
    }
    const text = await logText(page);
    assert(text.includes('--- ターン 3 ---'), '3ターン目まで すすまない');
    assert(text.split('\n')[0].endsWith('🎛️ ギミック： 🌟 でか⭐'), `ログの1行目が ちがう: ${text.split('\n')[0]}`);
    assert(!text.includes('たまボックス') && !text.includes('📦'), 'ログに たまボックスが 出た');
  },
};

// 一覧の のこりの まもる（ターンの はじめ）。ログの 行動も いっしょに
const guardListNow = (page) => page.evaluate(() => ({
  turn: Number((document.getElementById('turn-info').textContent.match(/ターン (\d+)/) || [0, 0])[1]),
  items: [...document.querySelectorAll('#players-info .player-info-item')].map((it) => ({
    name: it.querySelector('.pname').textContent, n: Number(it.dataset.guards),
    text: (it.querySelector('.stat-line.guard .stat-value') || { innerText: '' }).innerText.replace(/\s+/g, ' ').trim() })),
  moves: [...document.querySelectorAll('#log-panel .log-move')].map((e) => e.textContent),
}));

// いま選んでいる人の のこりの まもる（一覧・選ぶ画面・まもるボタン）
const guardNow = (page) => page.evaluate(() => {
  const id = document.getElementById('player-stats-display').dataset.id;
  const item = document.querySelector(`#players-info .player-info-item[data-id="${id}"]`);
  const btn = document.querySelector('.action-btn[data-action=guard]');
  const note = btn.querySelector('.action-note');
  const gd = document.getElementById('guard-display');
  return {
    turn: Number(document.getElementById('turn-info').textContent.match(/ターン (\d+)/)[1]),
    name: document.getElementById('chooser-name').textContent,
    spurt: !document.getElementById('spurt-badge').classList.contains('hidden'),
    ammo: document.getElementById('ammo-display').textContent,
    listN: item ? Number(item.dataset.guards) : NaN,
    chooserN: Number(gd.dataset.guards), chooserText: gd.innerText,
    main: [...note.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(''),
    sub: note.querySelector('.note-sub')?.textContent || '',
    enabled: !btn.disabled,
    moves: [...document.querySelectorAll('#log-panel .log-move')].map((e) => e.textContent),
  };
});

// ログの 行動（「[T3] あか: まもる」）から、turn ターン目の はじめの のこりの まもるを 数える（2 から 続けて まもった数を ひく）
function guardsFromLog(moves, name, turn) {
  let streak = 0;
  for (let t = turn - 1; t >= 1; t--) {
    const line = moves.find((l) => l.startsWith(`[T${t}] ${name}: `));
    if (line && line.endsWith(': まもる')) streak++;
    else break;
  }
  return Math.max(0, 2 - streak);
}

// ヘッダーの高さ（ふつうと、ラストスパートの 🔥 札を出したとき）。中身が はみ出していれば その名前
const headerNow = (page) => page.evaluate(async () => {
  const frame = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
  const hdr = document.getElementById('header');
  const badge = document.getElementById('spurt-badge');
  const hidden = badge.classList.contains('hidden');
  const out = {};
  const box = hdr.getBoundingClientRect();
  for (const [k, hide] of [['normal', true], ['spurt', false]]) {
    badge.classList.toggle('hidden', hide);
    await frame();
    out[k] = hdr.getBoundingClientRect().height;
    const bad = [...hdr.querySelectorAll('*')].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && (r.left < box.left - 1 || r.right > box.right + 1);
    }).map((e) => e.id || e.className);
    const gauge = document.getElementById('turn-gauge');
    // ななめの ゲージの こまは 1〜2px はみ出して見えるので、それより大きく つまっていたら
    if (gauge.scrollWidth > gauge.clientWidth + 3) bad.push('turn-gauge（つまっている）');
    const chips = document.getElementById('gimmick-chips');
    const turnBox = document.getElementById('turn-box');
    if (chips && chips.getBoundingClientRect().width > 0 && chips.getBoundingClientRect().right > turnBox.getBoundingClientRect().left + 1) bad.push('gimmick-chips（ターンに かさなる）');
    if (bad.length && !out.overflow) out.overflow = `${k}: ${bad.join(',')}`;
  }
  badge.classList.toggle('hidden', hidden);
  await frame();
  return out;
});

// 人間の たまを 毎ターンの はじめ（移動の前）に ammo こにする（page.goto より前に呼ぶ）。
// とちゅうで かえるときは setHumanAmmo（つぎの ターンから）
async function ammoOneEachTurn(page, ammo = 1) {
  await page.addInitScript((n) => {
    window.__humanAmmo = n;
    document.addEventListener('DOMContentLoaded', () => {
      const orig = GameManager.prototype.applyMoves;
      GameManager.prototype.applyMoves = function (...args) {
        for (const p of this.players.values()) if (!p.isCPU) p.ammo = window.__humanAmmo;
        return orig.apply(this, args);
      };
    });
  }, ammo);
}
const setHumanAmmo = (page, n) => page.evaluate((x) => { window.__humanAmmo = x; }, n);

// だれかと ならんだ CPU の 行動を type に きめる（page.goto より前に呼ぶ）。うつ・つらぬく は いちばん はじめの 向きの 相手を ねらう。
// ammo を わたすと 毎ターンの はじめ（移動の前）に CPU の たまを その数にする。だれとも ならんでいない CPU は じぶんで えらぶ
async function forceCpu(page, { type, ammo = null }) {
  await page.addInitScript(({ type, ammo }) => {
    document.addEventListener('DOMContentLoaded', () => {
      const moves = GameManager.prototype.applyMoves;
      GameManager.prototype.applyMoves = function (...args) {
        if (ammo !== null) for (const p of this.players.values()) if (p.isCPU) p.ammo = ammo;
        return moves.apply(this, args);
      };
      const decide = GameManager.prototype.decideCPUActions;
      GameManager.prototype.decideCPUActions = function (...args) {
        const out = decide.apply(this, args);
        for (const id of out.keys()) {
          const foes = this.getAlignedOpponents(id);
          if (foes.length) out.set(id, type === 'shoot' || type === 'pierce' ? { type, direction: foes[0].dir } : { type });
        }
        return out;
      };
    });
  }, { type, ammo });
}
// 一覧の ⭐（id → 数）
const listScores = (page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#players-info .player-info-item')]
  .map((it) => [it.dataset.id, Number(it.querySelector('.stat-line.score .stat-value').textContent)])));
// turn ターン目の けっか（当たり・ぶつかり）が ログに 出たか、その ターンが おわったか
const turnLogged = async (page, turn) => {
  const lines = (await logLines(page)).filter((l) => l.startsWith(`[T${turn}] `));
  return lines.some((l) => /あたった|ぶつかって|くだけた|ふせいだ|はねかえした|つらぬいた/.test(l))
    || (await logText(page)).includes(`--- ターン ${turn + 1} ---`) || await page.locator('#result-overlay').isVisible();
};
const turnNow = async (page) => Number(((await page.locator('#turn-info').innerText()).match(/ターン (\d+)/) || [0, 0])[1]);
const logLines = async (page) => (await logText(page)).split('\n');

// いまの 行動ボタンの ようす（書いてあること・🔥・押せるか）。
// note は 大きな書き方だけ、sub は その下の 小さな行（まもるの のこりの数。ラストスパートのとき）
const buttonsNow = (page) => page.evaluate(() => ({
  turn: document.getElementById('turn-info').textContent,
  spurt: !document.getElementById('spurt-badge').classList.contains('hidden'),
  ammo: document.getElementById('ammo-display').textContent,
  btns: Object.fromEntries([...document.querySelectorAll('.action-btn')].map((b) => [b.dataset.action, {
    note: [...b.querySelector('.action-note').childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(''),
    sub: b.querySelector('.action-note .note-sub')?.textContent || '',
    powered: b.classList.contains('powered'), enabled: !b.disabled,
    flame: getComputedStyle(b, '::after').content.includes('🔥'),
  }])),
}));

// いまの あつさ（--heat・data-heat・ヘッダーのふちの色・ゲージ・ふちの ゆらめき・ずっと動いているアニメーション）
const heatNow = (page) => page.evaluate(() => {
  const b = document.body;
  return {
    turn: Number(document.getElementById('turn-info').textContent.match(/ターン (\d+)/)[1]),
    heat: Number(b.style.getPropertyValue('--heat')),
    level: b.dataset.heat,
    line: getComputedStyle(document.getElementById('header')).borderBottomColor,
    pips: document.querySelectorAll('#turn-gauge .pip').length,
    filled: document.querySelectorAll('#turn-gauge .pip.done, #turn-gauge .pip.now').length,
    lit: !!document.querySelector('#turn-gauge .gauge-flag.lit'),
    edge: getComputedStyle(document.getElementById('heat-edge'), '::before').animationName,
    forever: document.getAnimations().filter((a) => a.effect && a.effect.getTiming().iterations === Infinity)
      .map((a) => `${a.animationName || '?'}@${a.effect.target?.id || a.effect.target?.className || '?'}`),
  };
});

// ==================== 実行 ====================
const only = process.argv[2];
const names = only ? [only] : Object.keys(scenarios);
for (const n of names) assert(scenarios[n], `シナリオ ${n} がない`);

const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0;
for (const name of names) {
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  // ことばが とちゅうで おれていないか（「ふせいだ／ら」「たま／+1」）。文字は ことばの きれめ（空白）でだけ おれるはず。
  // els の 中の 文字（じかに 入っている 文字だけ）を 空白で わけて、1つの ことばが 2行に またがっていたら おれている。{ wordsWhole, broken }
  await context.addInitScript(() => {
    window.__wordsWhole = (els) => {
      const broken = [];
      for (const e of els) {
        if (!e.getClientRects().length) continue; // かくれている
        const fs = parseFloat(getComputedStyle(e).fontSize);
        for (const node of e.childNodes) {
          if (node.nodeType !== 3) continue;
          let i = 0;
          for (const word of node.textContent.split(' ')) {
            if (word) {
              const r = document.createRange();
              r.setStart(node, i);
              r.setEnd(node, i + word.length);
              const tops = [...r.getClientRects()].filter((q) => q.width > 0).map((q) => q.top);
              if (tops.length && Math.max(...tops) - Math.min(...tops) > fs * 0.5) broken.push(word);
            }
            i += word.length + 1;
          }
        }
      }
      return { wordsWhole: broken.length === 0, broken };
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`http ${r.status()}: ${r.url()}`); });
  try {
    await scenarios[name](page, { errors, context, browser });
    assert(errors.length === 0, errors.join(' | '));
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    // ページの エラーも いっしょに出す（とまった わけが わかるように）
    console.log(`FAIL ${name}: ${e.message}${errors.length ? `\n  ページの エラー: ${errors.slice(0, 5).join(' | ')}` : ''}`);
  } finally {
    await context.close().catch(() => {});
  }
}
await browser.close();
process.exit(failed ? 1 : 0);

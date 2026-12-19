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

// ==================== シナリオ ====================
const scenarios = {
  async loadCheck(page) {
    await page.goto(BASE);
    await sleep(2000);
    const ok = await page.evaluate(() => typeof GameManager === 'function' && typeof GameRenderer === 'function');
    assert(ok, 'GameManager / GameRenderer がグローバルにない');
  },
};

// ==================== 実行 ====================
const only = process.argv[2];
const names = only ? [only] : Object.keys(scenarios);
for (const n of names) assert(scenarios[n], `シナリオ ${n} がない`);

const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0;
for (const name of names) {
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  try {
    await scenarios[name](page, { errors, context, browser });
    assert(errors.length === 0, errors.join(' | '));
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  } finally {
    await context.close().catch(() => {});
  }
}
await browser.close();
process.exit(failed ? 1 : 0);

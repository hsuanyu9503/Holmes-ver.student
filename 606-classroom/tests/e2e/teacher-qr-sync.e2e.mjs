// 雙教師裝置：QR Code 對話框隨即時資料同步
//   A 平板保持 QR Code 對話框開啟，B 裝置操作：
//   1. B 開啟投影 QR Code → A 自動改成「從大螢幕收起」
//   2. B 收起 → A 自動改成「顯示在大螢幕」
//   3. B 啟動身分認證 → A 按鈕立即停用、提示改為階段限制
//   4. B 作廢本輪回到集結 → A 按鈕恢復可用、顯示正確狀態
//   5. A 關閉並重開對話框 → 仍能同步與操作；送出中按鈕停用，送出值與按鈕標示一致
// 環境變數同 classroom.e2e.mjs。用法：node tests/e2e/teacher-qr-sync.e2e.mjs [截圖資料夾]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createStaticServer } from '../../tools/serve.mjs';
import { createGateway, anonKey } from './local-gateway.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const SHOTS = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

let SUPABASE_URL = process.env.SUPABASE_URL;
let ANON = process.env.SUPABASE_ANON_KEY;
let gateway = null;
if (!SUPABASE_URL) {
  gateway = createGateway();
  await new Promise((r) => gateway.listen(0, '127.0.0.1', r));
  SUPABASE_URL = `http://127.0.0.1:${gateway.address().port}`;
  ANON = anonKey(process.env.JWT_SECRET || 'super-secret-jwt-token-with-at-least-32-characters-long');
}
const web = createStaticServer({ supabaseUrl: SUPABASE_URL, supabaseAnonKey: ANON });
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${web.address().port}`;
const browser = await chromium.launch();
const log = (...a) => console.log('•', ...a);
const shot = async (p, n) => SHOTS && p.screenshot({ path: path.join(SHOTS, `${n}.png`) });
// Realtime 通知應在數秒內抵達；備援輪詢為 15 秒，這裡給 5 秒以確認走的是即時通道
const LIVE = 5000;
let failed = false;

async function rpc(fn, args) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: `Bearer ${ANON}` },
    body: JSON.stringify(args),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || JSON.stringify(data));
  return data;
}

/** A 的對話框按鈕狀態 */
const modalState = (page) => page.evaluate(() => {
  const b = document.querySelector('#qrModalScreen');
  return b && {
    text: b.textContent.trim(),
    disabled: b.disabled,
    cls: b.className,
    target: b.dataset.target,
    hint: document.querySelector('.qr-modal .qr-hint').textContent.trim(),
    modals: document.querySelectorAll('.qr-modal').length,
  };
});
async function waitModal(page, expect, label) {
  try {
    await page.waitForFunction((e) => {
      const b = document.querySelector('#qrModalScreen');
      if (!b) return false;
      const hint = document.querySelector('.qr-modal .qr-hint').textContent;
      return b.textContent.trim() === e.text && b.disabled === e.disabled && (!e.hint || hint.includes(e.hint));
    }, expect, { timeout: LIVE });
  } catch {
    throw new Error(`${label}：A 對話框未同步，目前 ${JSON.stringify(await modalState(page))}`);
  }
  return modalState(page);
}

try {
  const { code, teacherKey } = await rpc('c606_create_room', { p_passcode: null });
  log('課堂', code);
  // 六組各一名玩家（API 報到）
  const players = [];
  for (const g of [1, 2, 3, 4, 5, 6]) players.push(await rpc('c606_join', { p_code: code, p_name: `玩家${g}`, p_group: g }));

  const errors = [];
  const open = async (label, viewport) => {
    const ctx = await browser.newContext({ viewport });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    p.on('console', (m) => m.type() === 'error' && !/fonts\.(googleapis|gstatic)/.test(m.text()) && errors.push(`${label}: ${m.text()}`));
    await p.goto(`${BASE}/teacher.html?room=${code}#k=${teacherKey}`);
    await p.waitForSelector('.gcol');
    await p.waitForFunction(() => document.querySelector('.conn')?.textContent === '已連線', null, { timeout: 10000 });
    return p;
  };
  const A = await open('A 平板', { width: 1180, height: 820 });
  const B = await open('B 裝置', { width: 1280, height: 800 });
  const sctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const screen = await sctx.newPage();
  await screen.goto(`${BASE}/screen.html?room=${code}`);
  await screen.waitForSelector('.count .num');

  // B 選好六名玩家
  for (const s of players) await B.click(`.stu[data-id="${s.studentId}"]`), await B.waitForSelector(`.stu.sel[data-id="${s.studentId}"]`);
  await B.waitForSelector('#startBtn:not([disabled])');

  // A 開啟 QR Code 對話框
  await A.click('#bar button:has-text("QR Code")');
  let st = await waitModal(A, { text: '顯示在大螢幕', disabled: false }, '初始');
  assert.equal(st.cls, 'btn-gold');
  assert.equal(st.target, 'show');
  assert.equal(st.hint, '');
  log('A 開啟對話框：「顯示在大螢幕」 ✓');

  // 1. B 開啟投影 QR Code
  await B.click('#qrScreenToggle');
  await screen.waitForSelector('.qr-card img', { timeout: LIVE });
  st = await waitModal(A, { text: '從大螢幕收起', disabled: false, hint: '大螢幕正在顯示' }, 'B 開啟 QR');
  assert.equal(st.cls, 'btn-line');
  assert.equal(st.target, 'hide');
  await shot(A, 'qr-sync-1-a-after-b-show');
  log('B 開啟投影 QR → A 自動改成「從大螢幕收起」 ✓');

  // 2. B 收起
  await B.click('#qrScreenToggle');
  await screen.waitForSelector('.qr-card', { state: 'detached', timeout: LIVE });
  st = await waitModal(A, { text: '顯示在大螢幕', disabled: false }, 'B 收起 QR');
  assert.equal(st.cls, 'btn-gold');
  assert.equal(st.target, 'show');
  assert.equal(st.hint, '');
  log('B 收起 → A 自動改成「顯示在大螢幕」 ✓');

  // 3. 先開啟投影，再由 B 啟動身分認證（資料庫自動收起）
  await B.click('#qrScreenToggle');
  await waitModal(A, { text: '從大螢幕收起', disabled: false }, 'B 再次開啟 QR');
  await B.click('#startBtn');
  await screen.waitForSelector('.auth-plaque', { timeout: LIVE });
  st = await waitModal(A, { text: '顯示在大螢幕', disabled: true, hint: '只在集結階段' }, 'B 啟動身分認證');
  assert.equal(st.target, '');
  assert.equal(await screen.locator('.qr-card').count(), 0);
  await A.click('#qrModalScreen', { force: true }).catch(() => {});
  await A.waitForTimeout(400);
  st = await modalState(A);
  assert.equal(st.disabled, true, '停用中點擊無作用');
  await shot(A, 'qr-sync-3-a-after-b-start');
  log('B 啟動身分認證 → A 按鈕立即停用、提示改為階段限制 ✓');

  // 4. B 作廢本輪回到集結
  await B.click('.danger-link:has-text("作廢本輪")');
  await B.click('#confirmOk');
  await B.waitForSelector('#startBtn');
  st = await waitModal(A, { text: '顯示在大螢幕', disabled: false }, 'B 作廢本輪');
  assert.equal(st.target, 'show');
  assert.equal(st.hint, '');
  log('B 作廢本輪回到集結 → A 按鈕恢復「顯示在大螢幕」 ✓');

  // 5. A 關閉並重新開啟對話框
  await A.click('#qrModalClose');
  await A.waitForSelector('.qr-modal', { state: 'detached' });
  await B.click('#qrScreenToggle'); // 關閉期間狀態改變
  await screen.waitForSelector('.qr-card img', { timeout: LIVE });
  await A.waitForSelector('#qrScreenToggle:has-text("顯示中")', { timeout: LIVE });
  assert.equal(await A.locator('.qr-modal').count(), 0, '關閉後的對話框不會被更新重新加入');
  await A.click('#bar button:has-text("QR Code")');
  st = await waitModal(A, { text: '從大螢幕收起', disabled: false }, '重開對話框');
  assert.equal(st.modals, 1, '只有一個 QR 對話框');
  log('A 關閉期間 B 開啟 → 重開後顯示「從大螢幕收起」 ✓');

  // 重開後仍同步：B 收起 → A 更新
  await B.click('#qrScreenToggle');
  await waitModal(A, { text: '顯示在大螢幕', disabled: false }, '重開後 B 收起');

  // A 自己操作：送出中停用，送出值＝按鈕標示，完成後依最新狀態恢復
  const sent = [];
  await A.route('**/rest/v1/rpc/c606_teacher_qr', async (route) => {
    sent.push(JSON.parse(route.request().postData()).p_show);
    await new Promise((r) => setTimeout(r, 800));
    await route.continue();
  });
  await A.click('#qrModalScreen');
  await A.waitForFunction(() => document.querySelector('#qrModalScreen').disabled, null, { timeout: 500 });
  st = await modalState(A);
  assert.equal(st.disabled, true, '送出中停用');
  st = await waitModal(A, { text: '從大螢幕收起', disabled: false }, 'A 顯示完成');
  await screen.waitForSelector('.qr-card img', { timeout: LIVE });
  await A.click('#qrModalScreen');
  st = await waitModal(A, { text: '顯示在大螢幕', disabled: false }, 'A 收起完成');
  await screen.waitForSelector('.qr-card', { state: 'detached', timeout: LIVE });
  assert.deepEqual(sent, [true, false], '送出的目標與按鈕標示一致');
  log('A 重開後操作：送出中停用、送出「顯示」→「收起」與標示一致 ✓');

  // A 用背景點擊關閉後，B 的更新不會讓已移除的元件出錯
  await A.unroute('**/rest/v1/rpc/c606_teacher_qr');
  await A.mouse.click(5, 400);
  await A.waitForSelector('.qr-modal', { state: 'detached' });
  await B.click('#qrScreenToggle');
  await A.waitForSelector('#qrScreenToggle:has-text("顯示中")', { timeout: LIVE });
  assert.equal(await A.locator('.qr-modal').count(), 0);
  await B.click('#qrScreenToggle');
  await A.waitForSelector('#qrScreenToggle:not(:has-text("顯示中"))', { timeout: LIVE });

  if (errors.length) throw new Error('頁面錯誤：' + errors.join('; '));
  log('全部通過');
} catch (err) {
  failed = true;
  console.error('✗ 失敗：', err);
} finally {
  await browser.close();
  web.close();
  gateway?.close();
  process.exit(failed ? 1 : 0);
}

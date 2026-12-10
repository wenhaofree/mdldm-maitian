import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { browserUserDataRoots, detectBrowser, findEgoCli, isBrowserRunning, resolveBrowserBin, resolveMacOpenApp } from '../src/browser.mjs';

test('macOS 默认优先使用 EGO 浏览器（ego lite），即便同时存在 Google Chrome', () => {
  const present = new Set([
    '/Applications/ego lite.app',
    '/Applications/ego lite.app/Contents/MacOS/ego lite',
    '/Applications/Google Chrome.app',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ]);
  const res = detectBrowser({ platform: 'darwin', env: {}, homeDir: '/Users/u', exists: (p) => present.has(p) });
  assert.equal(res.found, true);
  assert.equal(res.isEgo, true);
  assert.equal(res.app, '/Applications/ego lite.app');
  assert.equal(res.bin, '/Applications/ego lite.app/Contents/MacOS/ego lite');
  assert.equal(resolveMacOpenApp({ env: {}, homeDir: '/Users/u', exists: (p) => present.has(p) }), '/Applications/ego lite.app');
});

test('macOS 支持用户目录中的 ego lite，未装 EGO 时回退到 Google Chrome，都未装时默认指向 EGO', () => {
  const userEgo = new Set(['/Users/u/Applications/ego lite.app/Contents/MacOS/ego lite']);
  const r1 = detectBrowser({ platform: 'darwin', env: {}, homeDir: '/Users/u', exists: (p) => userEgo.has(p) });
  assert.equal(r1.found, true);
  assert.equal(r1.isEgo, true);
  assert.equal(r1.bin, '/Users/u/Applications/ego lite.app/Contents/MacOS/ego lite');

  const chromeOnly = new Set(['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']);
  const r2 = detectBrowser({ platform: 'darwin', env: {}, homeDir: '/Users/u', exists: (p) => chromeOnly.has(p) });
  assert.equal(r2.found, true);
  assert.equal(r2.isEgo, false);
  assert.equal(r2.bin, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');

  const r3 = detectBrowser({ platform: 'darwin', env: {}, homeDir: '/Users/u', exists: () => false });
  assert.equal(r3.found, false);
  assert.equal(r3.isEgo, true);
  assert.equal(r3.bin, '/Applications/ego lite.app/Contents/MacOS/ego lite');
});

test('Windows 默认优先使用 EGO 浏览器，未装时回退到 chrome.exe', () => {
  const env = { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', ProgramFiles: 'C:\\Program Files' };
  const egoWin = new Set(['C:\\Users\\u\\AppData\\Local\\ego lite\\Application\\ego lite.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe']);
  const r1 = detectBrowser({ platform: 'win32', env, exists: (p) => egoWin.has(p) });
  assert.equal(r1.found, true);
  assert.equal(r1.isEgo, true);
  assert.equal(r1.bin, 'C:\\Users\\u\\AppData\\Local\\ego lite\\Application\\ego lite.exe');

  const chromeWin = new Set(['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe']);
  const r2 = detectBrowser({ platform: 'win32', env, exists: (p) => chromeWin.has(p) });
  assert.equal(r2.found, true);
  assert.equal(r2.isEgo, false);
  assert.equal(r2.bin, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
});

test('显式 browserPath 与 MAITIAN_BROWSER 覆盖默认探测', () => {
  const r1 = detectBrowser({ platform: 'darwin', env: {}, homeDir: '/Users/u', browserPath: '/Applications/Google Chrome.app', exists: (p) => p.includes('Google Chrome') });
  assert.equal(r1.found, true);
  assert.equal(r1.isEgo, false);
  assert.equal(r1.bin, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  assert.equal(r1.app, '/Applications/Google Chrome.app');

  const bin = resolveBrowserBin({ platform: 'darwin', env: { MAITIAN_BROWSER: '~/Applications/Custom.app/Contents/MacOS/Custom' }, homeDir: '/Users/u', exists: () => true });
  assert.equal(bin, '/Users/u/Applications/Custom.app/Contents/MacOS/Custom');
});

test('isBrowserRunning 按默认 EGO 或回退浏览器检测进程运行状态', () => {
  const calls = [];
  const egoPresent = new Set(['/Applications/ego lite.app/Contents/MacOS/ego lite']);
  const okMac = isBrowserRunning({
    platform: 'darwin', homeDir: '/Users/u', exists: (p) => egoPresent.has(p),
    run: (cmd, args) => { calls.push([cmd, args]); return ''; },
  });
  assert.equal(okMac, true);
  assert.deepEqual(calls[0], ['pgrep', ['-x', 'ego lite']]);

  const notRunning = isBrowserRunning({
    platform: 'darwin', homeDir: '/Users/u', exists: (p) => egoPresent.has(p),
    run: () => { throw new Error('not running'); },
  });
  assert.equal(notRunning, false);

  const okWin = isBrowserRunning({
    platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
    exists: (p) => p.includes('ego lite.exe'),
    run: (cmd, args) => args.some((a) => a.includes('ego lite.exe')) ? 'ego lite.exe 1234 Console' : '',
  });
  assert.equal(okWin, true);
});

test('browserUserDataRoots 与 plugin.mjs 支持从 EGO 多 Profile 目录中发现扩展', async (t) => {
  const macRoots = browserUserDataRoots({ platform: 'darwin', homeDir: '/Users/u' });
  assert.deepEqual(macRoots, [
    '/Users/u/Library/Application Support/Citro Labs/ego lite',
    '/Users/u/Library/Application Support/Google/Chrome',
  ]);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-plugin-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dedicated = path.join(dir, 'dedicated');
  const egoRoot = path.join(dir, 'ego-lite');
  const extVer = path.join(egoRoot, 'Profile 6', 'Extensions', 'eaaipbilkhibicihiollecmbpneikpnj', '0.7.1_0');
  fs.mkdirSync(path.join(extVer, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(extVer, 'lib', 'publish.js'), '');
  fs.writeFileSync(path.join(extVer, 'manifest.json'), JSON.stringify({ version: '0.7.1' }));

  const cfg = path.join(dir, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ chromeProfile: dedicated }));
  process.env.MAITIAN_CONFIG = cfg;
  process.env.MAITIAN_DB = path.join(dir, 'hub.db');

  const { storeDir, findExtensionInRoot } = await import('../src/plugin.mjs');
  assert.equal(findExtensionInRoot(egoRoot), extVer);
  assert.equal(storeDir([dedicated, egoRoot]), extVer);
});

test('findEgoCli 支持从 PATH 与 ~/.local/bin 解析 ego-browser', () => {
  const hit1 = findEgoCli({ platform: 'darwin', env: { PATH: '/usr/bin:/custom/bin' }, homeDir: '/Users/u', exists: (p) => p === '/Users/u/.local/bin/ego-browser' });
  assert.equal(hit1, '/Users/u/.local/bin/ego-browser');

  const hit2 = findEgoCli({ platform: 'win32', env: { PATH: 'C:\\Tools;C:\\Ego' }, exists: (p) => p === 'C:\\Ego\\ego-browser.exe' });
  assert.equal(hit2, 'C:\\Ego\\ego-browser.exe');

  assert.equal(findEgoCli({ platform: 'darwin', env: { PATH: '/usr/bin' }, homeDir: '/Users/u', exists: () => false }), null);
});

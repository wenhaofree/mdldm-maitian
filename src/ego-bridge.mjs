// 通过 ego-browser CLI 桥接本机已打开的 EGO 浏览器（复用现有登录态，不额外拉起新浏览器）。
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isBrowserRunning, resolveMacOpenApp } from './browser.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function buildWorkerScript({ readyFile, token, spaceName, profileId, parentPid }) {
  return `
const http = await import("node:http");
const fs = await import("node:fs");
const TOKEN = ${JSON.stringify(token)};
const READY = ${JSON.stringify(readyFile)};
const PARENT = ${Number(parentPid)};
const PROFILE_ID = ${JSON.stringify(profileId || '')};
const task = await taskSpace(${JSON.stringify(spaceName)}, PROFILE_ID ? { profileId: PROFILE_ID } : undefined);
const initial = (await task.pages())[0] || null;
let initialUnused = !!initial;
const pages = new Map();
const byLabel = new Map();
let nextId = 1000;
let closed = false;

function trackPage(page) {
  if (byLabel.has(page.label)) return byLabel.get(page.label);
  const id = nextId++;
  pages.set(id, page);
  byLabel.set(page.label, id);
  return id;
}

async function shutdown(keep = []) {
  if (closed) return;
  closed = true;
  clearInterval(watchdog);
  try { await task.finish({ keep }); } catch {}
  try { srv.close(); } catch {}
}

const watchdog = setInterval(() => {
  try { process.kill(PARENT, 0); } catch { shutdown([]).finally(() => process.exit(0)); }
}, 5000);
watchdog.unref?.();

const srv = http.createServer(async (req, res) => {
  if (req.headers["x-token"] !== TOKEN) { res.writeHead(401); res.end(); return; }
  let body = "";
  for await (const chunk of req) body += chunk;
  const msg = JSON.parse(body || "{}");
  const reply = (payload) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  };
  try {
    let result = null;
    if (msg.op === "create") {
      let page;
      if (initialUnused && initial) {
        const curUrl = await initial.url().catch(() => "");
        if (!curUrl || curUrl === "about:blank" || curUrl.startsWith("chrome://newtab")) {
          page = initial;
          initialUnused = false;
        }
      }
      if (!page) {
        initialUnused = false;
        page = await task.newPage();
      }
      if (msg.url && msg.url !== "about:blank") {
        await page.goto(msg.url, { waitUntil: "commit", timeout: 30000 }).catch(() => {});
      }
      if (msg.active) await page.cdp("Page.bringToFront").catch(() => {});
      const id = trackPage(page);
      result = { id, url: await page.url().catch(() => msg.url || "about:blank"), windowId: task.spaceId };
    } else if (msg.op === "get") {
      const page = pages.get(msg.tabId);
      if (!page) throw new Error("No tab with id: " + msg.tabId + ".");
      result = { id: msg.tabId, url: await page.url(), title: await page.title().catch(() => ""), windowId: task.spaceId };
    } else if (msg.op === "query") {
      result = [];
      for (const [id, page] of pages.entries()) {
        const url = await page.url().catch(() => null);
        if (url != null) result.push({ id, url, title: await page.title().catch(() => ""), windowId: task.spaceId });
      }
    } else if (msg.op === "update") {
      const page = pages.get(msg.tabId);
      if (!page) throw new Error("No tab with id: " + msg.tabId + ".");
      if (msg.active) await page.cdp("Page.bringToFront").catch(() => {});
      result = { id: msg.tabId };
    } else if (msg.op === "remove") {
      const page = pages.get(msg.tabId);
      if (page) {
        await page.close().catch(() => {});
        pages.delete(msg.tabId);
        byLabel.delete(page.label);
      }
      result = true;
    } else if (msg.op === "cdp") {
      const page = pages.get(msg.tabId);
      if (!page) throw new Error("No tab with id: " + msg.tabId + ".");
      result = await page.cdp(msg.method, msg.params || {}, { timeout: 180000 });
    } else if (msg.op === "adopt") {
      const re = new RegExp(msg.source, msg.flags || "");
      const tabs = await task.tabs();
      const ids = [];
      for (const t of tabs) {
        if (!re.test(t.url || "")) continue;
        const page = t.label ? task.page(t.label) : await task.adopt(t.page);
        ids.push(trackPage(page));
      }
      result = ids;
    } else if (msg.op === "finish") {
      const keep = msg.keepTabs ? "all" : [];
      reply({ ok: true, result: true });
      setTimeout(() => shutdown(keep).finally(() => process.exit(0)), 20);
      return;
    }
    reply({ ok: true, result });
  } catch (e) {
    reply({ ok: false, error: e?.message || String(e) });
  }
});

await new Promise((r) => srv.listen(0, "127.0.0.1", r));
fs.writeFileSync(READY, String(srv.address().port));
await new Promise((r) => srv.on("close", r));
`;
}

/**
 * 创建基于本机已登录 EGO 浏览器的 shim 连接（不启动第二份隔离浏览器）。
 */
export function createEgoConnection({ cli, profileId, browserPath, owners, nextTabRef }) {
  let state = null;
  let starting = null;
  let retainTabs = false;

  async function ensureEgoApp({ foreground = false } = {}) {
    if (process.platform !== 'darwin') return;
    const app = resolveMacOpenApp({ browserPath });
    if (!isBrowserRunning({ browserPath })) {
      try { execFileSync('open', foreground ? ['-a', app] : ['-g', '-a', app], { stdio: 'ignore' }); } catch {}
      for (let i = 0; i < 20; i++) {
        if (isBrowserRunning({ browserPath })) break;
        await sleep(300);
      }
    } else if (foreground) {
      try { execFileSync('open', ['-a', app], { stdio: 'ignore' }); } catch {}
    }
  }

  async function start() {
    if (state) return state;
    if (starting) return starting;
    starting = (async () => {
      await ensureEgoApp();
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-ego-'));
      const readyFile = path.join(dir, 'port');
      const token = crypto.randomBytes(16).toString('hex');
      const spaceName = `maitian-${process.pid}-${Date.now()}`;
      const script = buildWorkerScript({ readyFile, token, spaceName, profileId, parentPid: process.pid });
      const child = spawn(cli, ['nodejs', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      let exited = null;
      child.stdout.on('data', (d) => { stderr = (stderr + d).slice(-1200); });
      child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-1200); });
      const exitPromise = new Promise((res) => child.on('close', (code) => { exited = code ?? 0; state = null; res(); }));
      let port = 0;
      for (let i = 0; i < 80; i++) {
        if (exited !== null) break;
        if (fs.existsSync(readyFile)) {
          port = Number(fs.readFileSync(readyFile, 'utf8').trim());
          if (port) break;
        }
        await sleep(150);
      }
      if (!port) {
        try { child.kill('SIGKILL'); } catch {}
        fs.rmSync(dir, { recursive: true, force: true });
        throw new Error(`连接 EGO 浏览器失败：${stderr.trim() || '超时未就绪'}`);
      }
      state = { dir, port, token, child, exitPromise, remoteToLocal: new Map(), localToRemote: new Map() };
      return state;
    })().finally(() => { starting = null; });
    return starting;
  }

  async function call(body, timeout = 190000) {
    const s = await start();
    const res = await fetch(`http://127.0.0.1:${s.port}/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-token': s.token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    const j = await res.json();
    if (!j.ok) throw new Error(j.error || 'EGO 浏览器操作失败');
    return j.result;
  }

  function mapTab(remoteId) {
    const s = state;
    if (s.remoteToLocal.has(remoteId)) return s.remoteToLocal.get(remoteId);
    const localId = nextTabRef();
    s.remoteToLocal.set(remoteId, localId);
    s.localToRemote.set(localId, remoteId);
    owners.set(localId, api);
    return localId;
  }

  function remoteOf(localId) {
    const remoteId = state?.localToRemote.get(localId);
    if (remoteId == null) throw new Error(`No tab with id: ${localId}.`);
    return remoteId;
  }

  const chrome = {
    runtime: { id: 'publish-hub' },
    scripting: { executeScript: async () => { throw new Error('EGO 直连里不支持 scripting'); } },
    tabs: {
      async create({ url, active = false } = {}) {
        const r = await call({ op: 'create', url: url || 'about:blank', active: !!active });
        const id = mapTab(r.id);
        return { id, url: r.url, windowId: r.windowId };
      },
      async get(id) {
        const r = await call({ op: 'get', tabId: remoteOf(id) });
        return { id, url: r.url, title: r.title, windowId: r.windowId };
      },
      async query() {
        const rows = await call({ op: 'query' });
        return rows.map((r) => ({ id: mapTab(r.id), url: r.url, title: r.title, windowId: r.windowId }));
      },
      async update(id, { active } = {}) {
        await call({ op: 'update', tabId: remoteOf(id), active: !!active });
        return { id };
      },
      async remove(ids) {
        for (const id of [].concat(ids)) {
          const remoteId = state?.localToRemote.get(id);
          if (remoteId == null) continue;
          await call({ op: 'remove', tabId: remoteId }).catch(() => {});
          state?.localToRemote.delete(id);
          state?.remoteToLocal.delete(remoteId);
          owners.delete(id);
        }
      },
    },
    debugger: {
      onDetach: { addListener() {} },
      async attach({ tabId }) { remoteOf(tabId); },
      async detach() {},
      async sendCommand({ tabId }, method, params = {}) {
        return call({ op: 'cdp', tabId: remoteOf(tabId), method, params });
      },
    },
  };

  async function launchChrome({ foreground = false } = {}) {
    await ensureEgoApp({ foreground });
    await start();
  }

  async function adoptTargets(re) {
    const ids = await call({ op: 'adopt', source: re.source, flags: re.flags });
    return ids.map(mapTab);
  }

  function keepTabsOnClose(keep = true) {
    retainTabs = !!keep;
  }

  async function closeConnection({ keepTabs } = {}) {
    const s = state;
    if (!s) return;
    const keep = keepTabs ?? retainTabs;
    try { await call({ op: 'finish', keepTabs: !!keep }, 15000); } catch {}
    await Promise.race([s.exitPromise, sleep(3000)]);
    try { s.child.kill('SIGKILL'); } catch {}
    for (const id of s.localToRemote.keys()) owners.delete(id);
    fs.rmSync(s.dir, { recursive: true, force: true });
    state = null;
    retainTabs = false;
  }

  const api = { chrome, launchChrome, adoptTargets, closeConnection, keepTabsOnClose };
  return api;
}

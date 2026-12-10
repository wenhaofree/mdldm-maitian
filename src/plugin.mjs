// 麦田发布助手（各平台填写引擎）在哪：
//   默认用专用 Chrome 里从 Chrome 应用商店装的那份。Chrome 会自动更新它，麦田每次发布读最新版本的代码。
//   config.plugin = 'local' 时用 config.pluginDir（插件开发者自己调试用）。
import fs from 'node:fs'; import path from 'node:path';
import { config } from './feishu.mjs';
import { PROFILE } from './chrome-shim.mjs';
import { browserUserDataRoots } from './browser.mjs';

export const STORE_ID = 'eaaipbilkhibicihiollecmbpneikpnj';
export const STORE_URL = `https://chromewebstore.google.com/detail/${STORE_ID}`;

const ver = (s) => s.split(/[._]/).map(Number);
const newer = (a, b) => { const x = ver(a), y = ver(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
const usable = (d) => d && fs.existsSync(path.join(d, 'lib', 'publish.js'));

function findExtensionInBase(base) {
  let dirs = []; try { dirs = fs.readdirSync(base).filter(n => /^\d+(\.\d+)*_\d+$/.test(n)); } catch { return null; }
  return dirs.sort(newer).reverse().map(n => path.join(base, n)).find(usable) || null;
}

// 在给定用户数据目录里查找扩展（兼容 Default、Profile 1/6 等多配置目录）
export function findExtensionInRoot(root, storeId = STORE_ID) {
  if (!root || !fs.existsSync(root)) return null;
  const bases = [path.join(root, 'Default', 'Extensions', storeId)];
  try {
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (ent.isDirectory() && ent.name !== 'Default') bases.push(path.join(root, ent.name, 'Extensions', storeId));
    }
  } catch {}
  bases.push(path.join(root, 'Extensions', storeId));
  let best = null, bestVer = null;
  for (const base of new Set(bases)) {
    const dir = findExtensionInBase(base);
    if (!dir) continue;
    const v = path.basename(dir);
    if (!bestVer || newer(v, bestVer) > 0) { best = dir; bestVer = v; }
  }
  return best;
}

// 专用浏览器或本机 EGO/Chrome 用户目录里商店版的最新版本目录（形如 Extensions/<id>/0.4.0_0）
export function storeDir(roots = [PROFILE, ...browserUserDataRoots()]) {
  for (const root of new Set(roots.filter(Boolean))) {
    const hit = findExtensionInRoot(root);
    if (hit) return hit;
  }
  return null;
}

function versionOf(dir) { try { return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).version; } catch { return null; } }

// 返回 { source: 'store' | 'local' | null, dir, version }
export function pluginInfo() {
  const local = config.pluginDir && usable(config.pluginDir) ? config.pluginDir : null;
  if (config.plugin === 'local') return local ? { source: 'local', dir: local, version: versionOf(local) } : { source: null };
  const store = storeDir();
  if (store) return { source: 'store', dir: store, version: versionOf(store) };
  // 老配置：没装商店版但有本地插件目录，先接着用本地的
  return local ? { source: 'local', dir: local, version: versionOf(local) } : { source: null };
}

export function pluginDir() {
  const p = pluginInfo();
  if (!p.dir) throw new Error(`还没装麦田发布助手：运行 node src/hub.mjs login，在打开的专用 EGO 浏览器里从应用商店点「添加至 Chrome」（${STORE_URL}）`);
  return p.dir;
}

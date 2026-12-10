// 浏览器可执行文件与 macOS 应用解析：默认优先使用 EGO 浏览器（ego lite），未安装时回退到 Google Chrome。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const expandHome = (p, homeDir) => String(p).replace(/^~(?=\/|$|\\)/, homeDir);

function resolveExplicit(raw, { platform, homeDir, exists }) {
  const expanded = expandHome(raw.trim(), homeDir);
  const isWin = platform === 'win32';
  const p = isWin ? path.win32 : path.posix;
  if (!isWin && expanded.endsWith('.app')) {
    const appName = p.basename(expanded, '.app');
    const bin = p.join(expanded, 'Contents', 'MacOS', appName);
    return { found: exists(bin) || exists(expanded), isEgo: /ego/i.test(appName), name: appName, bin, app: expanded };
  }
  const appMatch = !isWin ? expanded.match(/^(.+?\.app)\/Contents\/MacOS\//) : null;
  const app = appMatch ? appMatch[1] : null;
  const name = p.basename(app || expanded, '.app');
  return { found: exists(expanded), isEgo: /ego/i.test(name), name, bin: expanded, app };
}

function macCandidates(homeDir) {
  const roots = ['/Applications', path.posix.join(homeDir, 'Applications')];
  const specs = [
    { bundle: 'ego lite.app', exec: 'ego lite', label: 'EGO 浏览器 (ego lite)', isEgo: true },
    { bundle: 'Google Chrome.app', exec: 'Google Chrome', label: 'Google Chrome（已回退）', isEgo: false },
  ];
  return specs.flatMap((s) => roots.map((r) => {
    const app = path.posix.join(r, s.bundle);
    return { app, bin: path.posix.join(app, 'Contents', 'MacOS', s.exec), name: s.label, isEgo: s.isEgo };
  }));
}

function winCandidates(env) {
  const dirs = [env.LOCALAPPDATA, env.ProgramFiles, env['ProgramFiles(x86)'], 'C:\\Program Files'].filter(Boolean);
  const unique = [...new Set(dirs)];
  const egoSpecs = [
    ['ego lite', 'Application', 'ego lite.exe'],
    ['Programs', 'ego lite', 'ego lite.exe'],
    ['ego', 'Application', 'ego.exe'],
    ['Programs', 'ego', 'ego.exe'],
  ];
  const ego = egoSpecs.flatMap((parts) => unique.map((d) => ({
    app: null, bin: path.win32.join(d, ...parts), name: 'EGO 浏览器 (ego lite)', isEgo: true,
  })));
  const chrome = unique.map((d) => ({
    app: null, bin: path.win32.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Google Chrome（已回退）', isEgo: false,
  }));
  return [...ego, ...chrome];
}

/**
 * 探测可用的 Chromium 浏览器，默认优先 EGO 浏览器（ego lite），不存在时回退至 Google Chrome。
 */
export function detectBrowser({ platform = process.platform, env = process.env, homeDir = os.homedir(), exists = fs.existsSync, browserPath } = {}) {
  const explicit = (browserPath || env.MAITIAN_BROWSER || '').trim();
  if (explicit) return resolveExplicit(explicit, { platform, homeDir, exists });

  const candidates = platform === 'win32' ? winCandidates(env) : platform === 'darwin' ? macCandidates(homeDir) : [];
  const hit = candidates.find((c) => exists(c.bin) || (c.app && exists(c.app)));
  if (hit) return { found: true, ...hit };

  if (platform === 'darwin') {
    return { found: false, isEgo: true, name: 'EGO 浏览器 (ego lite)', bin: '/Applications/ego lite.app/Contents/MacOS/ego lite', app: '/Applications/ego lite.app' };
  }
  if (platform === 'win32') {
    return { found: false, isEgo: true, name: 'EGO 浏览器 (ego lite)', bin: 'ego lite.exe', app: null };
  }
  return { found: false, isEgo: true, name: 'EGO 浏览器 (ego lite)', bin: 'ego-browser', app: null };
}

/**
 * 返回启动专用浏览器所使用的可执行文件路径。
 */
export const resolveBrowserBin = (options) => detectBrowser(options).bin;

/**
 * 返回 macOS `open -a` 使用的应用路径或名称（优先 EGO 浏览器）。
 */
export const resolveMacOpenApp = (options) => detectBrowser({ ...options, platform: 'darwin' }).app || 'ego lite';

/**
 * 返回系统默认浏览器（优先 EGO 浏览器，其次 Google Chrome）的用户数据根目录列表。
 */
export function browserUserDataRoots({ platform = process.platform, env = process.env, homeDir = os.homedir() } = {}) {
  const roots = platform === 'win32'
    ? [
        env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Citro Labs', 'ego lite', 'User Data'),
        env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'ego lite', 'User Data'),
        env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data'),
      ]
    : platform === 'darwin'
      ? [
          path.posix.join(homeDir, 'Library', 'Application Support', 'Citro Labs', 'ego lite'),
          path.posix.join(homeDir, 'Library', 'Application Support', 'Google', 'Chrome'),
        ]
      : [];
  return [...new Set(roots.filter(Boolean))];
}

/**
 * 查找本机已安装的 ego-browser CLI 路径；未找到返回 null。
 */
export function findEgoCli({ platform = process.platform, env = process.env, homeDir = os.homedir(), exists = fs.existsSync } = {}) {
  const names = platform === 'win32' ? ['ego-browser.exe', 'ego-browser.cmd', 'ego-browser.bat'] : ['ego-browser'];
  const p = platform === 'win32' ? path.win32 : path.posix;
  const dirs = String(env.PATH || '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
  if (platform !== 'win32') dirs.push(p.join(homeDir, '.local', 'bin'));
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = p.join(dir, name);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * 检测目标浏览器进程是否正在本机运行（优先按 EGO 浏览器检测）。
 */
export function isBrowserRunning({ platform = process.platform, env = process.env, homeDir = os.homedir(), exists = fs.existsSync, browserPath, run = execFileSync } = {}) {
  const info = detectBrowser({ platform, env, homeDir, exists, browserPath });
  const macProc = info.isEgo ? 'ego lite' : 'Google Chrome';
  try {
    if (platform === 'darwin') {
      run('pgrep', ['-x', macProc], { stdio: 'ignore', timeout: 1000 });
      return true;
    }
    if (platform === 'win32') {
      const images = info.isEgo ? ['ego lite.exe', 'ego.exe'] : ['chrome.exe'];
      return images.some((img) => {
        const out = String(run('tasklist', ['/FI', `IMAGENAME eq ${img}`, '/NH'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000 }) || '');
        return out.toLowerCase().includes(img.toLowerCase());
      });
    }
    return false;
  } catch {
    return false;
  }
}

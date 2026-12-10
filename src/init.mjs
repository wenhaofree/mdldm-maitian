// 安装向导：检查环境 → 问几个问题 → 生成 config.json → 可选装开机自启、打开登录页
//   node src/init.mjs
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { learnUrl, GROUP_URL } from './learn.mjs';
import { detectBrowser } from './browser.mjs';
const STORE_URL = 'https://chromewebstore.google.com/detail/eaaipbilkhibicihiollecmbpneikpnj';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = path.join(ROOT, 'config.json');
// TTY 下用 rl.question：readline 把终端切到 raw 模式并逐字回显输入；
// 管道输入时 readline 会在提问前把行读完、rl.question 会丢行，所以非 TTY 时自己排队读行
const tty = !!process.stdin.isTTY;
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: tty });
const lines = [], waiters = []; let closed = false;
if (!tty) {
  rl.on('line', (l) => { const w = waiters.shift(); w ? w(l) : lines.push(l); });
  rl.on('close', () => { closed = true; while (waiters.length) waiters.shift()(''); });
}
const readLine = () => lines.length ? Promise.resolve(lines.shift()) : closed ? Promise.resolve('') : new Promise(r => waiters.push(r));
const prompt = async (q) => {
  if (tty) return await rl.question(q);
  process.stdout.write(q); const l = await readLine(); process.stdout.write(l + '\n'); return l;
};
const ask = async (q, def = '') => (await prompt(`${q}${def ? `（回车用：${def}）` : ''}\n> `)).trim() || def;
// 非终端（管道或无输入）时默认一律「否」，免得误装开机自启
const yes = async (q, def = true) => { def = def && !!process.stdin.isTTY; const a = (await prompt(`${q} ${def ? '[Y/n]' : '[y/N]'} `)).trim() || (def ? 'y' : 'n'); return /^(y|yes|是|好)$/i.test(a); };
const ok = (t) => console.log(`  ✅ ${t}`), bad = (t) => console.log(`  ❌ ${t}`), tip = (t) => console.log(`  ·  ${t}`);
const home = (p) => p.replace(/^~(?=\/|$)/, os.homedir());

const WIN = process.platform === 'win32';
// 保留管道安装的答题顺序，登录自启通过交互确认或单独运行脚本启用。
const askWindowsAutostart = () => WIN && tty && yes('启用 Windows 登录自启，并现在启动麦田？', false);
function installWindowsAutostart() {
  const { status, error, signal } = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(ROOT, 'scripts', 'install-windows-autostart.ps1'), '-StartNow', '-NodePath', process.execPath], { stdio: 'inherit' });
  if (status === 0) return true;
  bad(`Windows 登录自启注册失败：${error?.message || `PowerShell 退出状态 ${status ?? signal}`}`);
  tip('可继续手动启动麦田，或按 README 的 Windows 安装说明重试。');
  return false;
}
// 用系统默认浏览器打开大屏。macOS 用 open；Windows 用 cmd /c start "" <url>。
// start 把第一个引号参数当成窗口标题，所以先给一个空标题。
// cmd 会把 & | < > ^ % 拆成别的命令，用 ^ 转义。其他系统不打开。
function boardLaunch(url, platform = process.platform) {
  if (platform === 'darwin') return { file: 'open', args: [url], opts: { stdio: 'ignore' } };
  if (platform !== 'win32') return null;
  const escaped = url.replace(/[&|^<>%]/g, (ch) => `^${ch}`);
  return {
    file: 'cmd.exe',
    args: ['/c', 'start', '""', escaped],
    opts: { stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true },
  };
}
// 打开失败不打断向导；打不开时用户仍能从终端里复制地址
function openBoard(url) {
  const spec = boardLaunch(url);
  if (!spec) return false;
  const r = spawnSync(spec.file, spec.args, spec.opts);
  return !r.error && r.status === 0;
}
console.log('\n麦田 · 安装向导\n');
console.log('一、检查环境');
const [maj, min] = process.versions.node.split('.').map(Number);
if (maj > 22 || (maj === 22 && min >= 5)) ok(`Node.js ${process.versions.node}`); else { bad(`Node.js ${process.versions.node}，需要 22.5 以上（用到内置 node:sqlite）`); tip(`卡住了看这里：${GROUP_URL}`); process.exit(1); }
if (!WIN && process.platform !== 'darwin') tip('目前只在 macOS 和 Windows 上实测过；其他系统需要自己改开机自启和 NAS 挂载部分');
const browser = detectBrowser();
browser.found ? ok(browser.name) : bad('没找到 EGO 浏览器 (ego lite) 或 Google Chrome，请先安装');
let cf = false; try { execFileSync('which', ['cloudflared'], { stdio: 'pipe' }); cf = true; ok('cloudflared（可选，远程访问用）'); } catch { tip('没装 cloudflared：想在手机上远程看麦田，之后 brew install cloudflared'); }

if (fs.existsSync(CFG) && !(await yes('\n已经有 config.json，要重新生成吗？（旧的会备份成 config.json.bak）', false))) {
  console.log('\n保留现有配置。');
  if (await askWindowsAutostart()) installWindowsAutostart();
  else if (WIN) tip('可按 README 的 Windows 安装说明单独启用登录自启。');
  rl.close(); process.exit(0);
}

console.log('\n二、几个问题（不知道的直接回车，之后可以改 config.json）');
const ex = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.example.json'), 'utf8'));
const cfg = { ...ex };
// 麦田发布助手默认用 Chrome 应用商店版：装进麦田的专用 Chrome，Chrome 自动更新，最后一步「打开专用 Chrome 去登录」时会一起打开商店页
cfg.plugin = 'store'; delete cfg.pluginDir;
tip(`1. 麦田发布助手（Chrome 插件）从应用商店装：${STORE_URL}（最后一步会在麦田的专用 Chrome 里打开，点「添加至 Chrome」）`);
cfg.rootPath = home(await ask('2. 发布工程放在哪个文件夹？（每期一个子目录，里面有成片、封面、publish.json；NAS 或本地都行）', path.join(os.homedir(), 'Movies/发布工程')));
fs.mkdirSync(cfg.rootPath, { recursive: true });
const nas = await ask('3. 如果发布工程在 NAS 上，填 SMB 地址，掉线时自动重挂（比如 smb://用户名@192.168.1.10/共享名；不用就回车）');
if (nas) cfg.nasUrl = nas; else delete cfg.nasUrl;
const hook = await ask('4. 飞书群机器人的 Webhook 地址（通知卡片发到这里；不用就回车）');
if (hook) cfg.feishuWebhook = hook; else delete cfg.feishuWebhook;
const xh = await ask('5. 你的 X 用户名（不带 @，用来采粉丝；不用就回车）');
if (xh) cfg.xHandle = xh.replace(/^@/, ''); else delete cfg.xHandle;
cfg.web = { port: +(await ask('6. 麦田网页用哪个端口？', '8787')), key: crypto.randomBytes(12).toString('base64url') };
if (await yes('7. 有自己的网站（课程站/会员站）要看转化吗？', false)) {
  cfg.site = { name: await ask('   站点叫什么？', '知识站'), base: await ask('   站点地址', 'https://example.com'), adminPath: await ask('   管理后台路径', '/admin'),
    coursesApi: await ask('   课程列表接口', '/api/courses?admin=1'), dashboardApi: await ask('   数据汇总接口', '/api/admin/dashboard'), coursePath: '/series/{seriesId}?courseId={id}' };
  tip('接口返回格式见 src/site.mjs 顶部注释；站点要记下访客第一次带来的 utm_campaign 才能按期看转化');
} else delete cfg.site;
delete cfg.board; delete cfg.extensionId;
cfg.chromeProfile = path.join(ROOT, 'chrome-profile');

if (fs.existsSync(CFG)) fs.copyFileSync(CFG, CFG + '.bak');
fs.writeFileSync(CFG, JSON.stringify(cfg, null, 2) + '\n');
ok(`已写入 config.json（网页口令：${cfg.web.key}；只在这次向导里显示，之后看 config.json 的 web.key）`);

console.log('\n三、收尾');
if (process.platform === 'darwin' && await yes('装成开机自启的守护进程？（推荐，之后自动采数据、发通知）')) {
  spawnSync(path.join(ROOT, 'scripts/install-launchd.sh'), cf && await yes('顺带装远程访问隧道（cloudflared）？', false) ? ['--tunnel'] : [], { stdio: 'inherit' });
}
const enableWindowsAutostart = await askWindowsAutostart();
if (browser.found && await yes('现在打开专用浏览器（默认 EGO）：先从应用商店添加麦田发布助手，再登录各平台？（每个平台扫码或登录一次）')) {
  spawnSync(process.execPath, [path.join(ROOT, 'src/hub.mjs'), 'login'], { stdio: 'inherit' });
}
const windowsStart = enableWindowsAutostart && installWindowsAutostart()
  ? '登录自启已启用，本次启动结果见上方'
  : '双击安装目录里的 4-start.bat 启动麦田（窗口别关）';
const boardUrl = `http://127.0.0.1:${cfg.web.port}/?key=${cfg.web.key}`;
if (openBoard(boardUrl)) console.log('\n已用默认浏览器打开大屏。');
console.log(`
完成。接下来：
  · 打开 ${boardUrl}
    口令只出现在本机这次向导里。守护进程日志、隧道文件和飞书通知都不带口令。网页默认只监听本机；要给局域网用，把 web.host 改成 0.0.0.0。远程请走隧道，并打开 Cloudflare Access 或飞书验证码。
  · 登录完各平台后跑一次体检，只查登录了的平台更快：node src/hub.mjs doctor --only bilibili,xhs${WIN ? `\n  · Windows：${windowsStart}，双击 2-login.bat 可重新打开专用 Chrome 登录` : ''}
  · 只看数据（L1）：已经发过的期用 node src/hub.mjs adopt <工程目录> 登记
  · 分发（L2）：按 skills/maitian-publish 准备发布工程，node src/hub.mjs plan <工程目录>，到点前 node src/hub.mjs run <工程目录>
  · 想先看看效果：node src/demo.mjs（假数据，不碰你的配置）

卡住了：
  · 交流群和各平台踩坑：${GROUP_URL}
  · 作者的完整安装和使用视频（知识站，免费注册）：${learnUrl('maitian-install')}
`);
rl.close();

const { app, BrowserWindow, ipcMain, dialog, shell, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');

// 固定应用名，保证开发版与打包版使用同一个 userData 目录
app.setName('workbench');

/* ---------- 绿色便携：所有文件留在软件同目录 ---------- */
const OLD_USER_DATA = app.getPath('userData');
function canWrite(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const t = path.join(dir, '.wt');
    fs.writeFileSync(t, 'ok');
    fs.unlinkSync(t);
    return true;
  } catch (_) { return false; }
}
let BASE_DIR = process.env.PORTABLE_EXECUTABLE_DIR;
if (!BASE_DIR) {
  // 打包后 __dirname 位于 app.asar 内不可写，改用 exe 所在目录
  BASE_DIR = __dirname.indexOf('app.asar') >= 0 ? path.dirname(process.execPath) : __dirname;
}
let DATA_ROOT = path.join(BASE_DIR, 'WorkbenchData');
if (!canWrite(DATA_ROOT)) DATA_ROOT = OLD_USER_DATA; // 只读位置时退回系统目录
try { app.setPath('userData', path.join(DATA_ROOT, 'runtime')); } catch (_) { /* 忽略 */ }

// 单实例：第二个进程直接唤起已有窗口，避免两个实例互相覆盖数据
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

// 旧版本数据（AppData）迁移到软件目录，仅首次
(function migrateLegacy() {
  try {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
    const pairs = [['tasks.json', 'tasks.json'], ['config.json', 'config.json']];
    pairs.forEach(([a, b]) => {
      const src = path.join(OLD_USER_DATA, a);
      const dst = path.join(DATA_ROOT, b);
      if (!fs.existsSync(dst) && fs.existsSync(src)) fs.copyFileSync(src, dst);
    });
  } catch (_) { /* 忽略 */ }
})();

let mainWindow = null;
let miniWindow = null;

function configPath() {
  return path.join(DATA_ROOT, 'config.json');
}
function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath(), 'utf8')) || {};
  } catch (_) {
    return {};
  }
}
function writeConfig(cfg) {
  try {
    fs.writeFileSync(configPath(), JSON.stringify(cfg), 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

// 数据目录：用户自选目录优先，否则用默认 userData
function dataDir() {
  const cfg = readConfig();
  if (cfg && typeof cfg.dataDir === 'string' && cfg.dataDir && fs.existsSync(cfg.dataDir)) {
    return cfg.dataDir;
  }
  return DATA_ROOT;
}

// 数据文件放在数据目录，随应用走，不依赖浏览器
function storePath() {
  return path.join(dataDir(), 'tasks.json');
}

function locationInfo() {
  const cfg = readConfig();
  const custom = !!(cfg && typeof cfg.dataDir === 'string' && cfg.dataDir && fs.existsSync(cfg.dataDir));
  return {
    dir: dataDir(),
    file: storePath(),
    backup: backupDir(dataDir()),
    custom: custom,
    city: (cfg && typeof cfg.weatherCity === 'string') ? cfg.weatherCity : '',
    version: app.getVersion()
  };
}

function normalizeRaw(data) {
  if (Array.isArray(data)) return { v: 0, tasks: data, habits: [], projects: [], legacy: true };
  const legacy = !(data && Object.prototype.hasOwnProperty.call(data, 'habits'));
  return {
    v: Number(data && data.v) || 0,
    tasks: Array.isArray(data && data.tasks) ? data.tasks : [],
    habits: Array.isArray(data && data.habits) ? data.habits : [],
    projects: Array.isArray(data && data.projects) ? data.projects : [],
    legacy: legacy
  };
}

// 返回 null 表示首次运行（尚未创建数据文件）；文件损坏时自动回退到最近备份
function readData() {
  const file = storePath();
  try {
    return normalizeRaw(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (_) {
    const rec = latestBackup(path.dirname(file));
    if (rec) {
      try {
        const data = normalizeRaw(JSON.parse(fs.readFileSync(rec, 'utf8')));
        data.recovered = rec;
        return data;
      } catch (_) { /* 备份也坏 */ }
    }
    return null;
  }
}

function backupDir(dir) { return path.join(dir, 'backups'); }

function pad2(n) { return (n < 10 ? '0' : '') + n; }
function dayKey(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }

// 每天第一次写入前留一份快照，最多保留 7 份
function dailyBackup(file) {
  try {
    if (!fs.existsSync(file)) return;
    const dir = backupDir(path.dirname(file));
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'tasks-' + dayKey(new Date()) + '.json');
    if (!fs.existsSync(target)) fs.copyFileSync(file, target);
    const files = fs.readdirSync(dir).filter(f => /^tasks-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
    while (files.length > 7) fs.unlinkSync(path.join(dir, files.shift()));
  } catch (_) { /* 备份失败不阻断保存 */ }
}

function latestBackup(dir) {
  try {
    const files = fs.readdirSync(backupDir(dir))
      .filter(f => /^tasks-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
    return files.length ? path.join(backupDir(dir), files[files.length - 1]) : null;
  } catch (_) { return null; }
}

// 首次从旧版写入 v4 前保留原文件，已有备份则不覆盖
function preV4Backup(file) {
  const target = file + '.pre-v4.bak';
  if (!fs.existsSync(file) || fs.existsSync(target)) return;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) { return; }
  const version = Array.isArray(raw) ? 0 : Number(raw && raw.v) || 0;
  if (version < 4) fs.copyFileSync(file, target);
}

// 原子写：先写临时文件，再改名覆盖，避免写一半损坏
function writeData(data) {
  const file = storePath();
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  preV4Backup(file);
  dailyBackup(file);
  const payload = JSON.stringify({
    v: 4,
    tasks: (data && data.tasks) || [],
    habits: (data && data.habits) || [],
    projects: (data && data.projects) || []
  });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, payload, 'utf8');
  fs.renameSync(tmp, file);
  return true;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 460,
    minHeight: 380,
    backgroundColor: '#E9EDEA',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.loadFile('index.html');
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
    if (miniWindow && !miniWindow.isDestroyed()) miniWindow.close();
  });
}

// 小窗：置顶显示某一列
function openMini(status) {
  const st = ['todo', 'doing', 'done'].includes(status) ? status : 'todo';

  if (miniWindow && !miniWindow.isDestroyed()) {
    miniWindow._status = st;
    const c = readConfig();
    c.miniStatus = st;
    writeConfig(c);
    miniWindow.webContents.send('mini:column', st);
    miniWindow.show();
    miniWindow.focus();
    return true;
  }

  const width = 330;
  const height = 450;
  let x, y, w = width, h = height;
  const cfg = readConfig();
  const saved = cfg.miniBounds;
  try {
    const wa = screen.getPrimaryDisplay().workArea;
    if (saved && typeof saved.x === 'number') {
      w = Math.min(Math.max(saved.width || width, 250), wa.width);
      h = Math.min(Math.max(saved.height || height, 300), wa.height);
      x = Math.min(Math.max(saved.x, wa.x), wa.x + wa.width - w);
      y = Math.min(Math.max(saved.y, wa.y), wa.y + wa.height - h);
    } else {
      x = Math.round(wa.x + wa.width - width - 26);
      y = Math.round(wa.y + wa.height - height - 26);
    }
  } catch (_) { x = undefined; y = undefined; }

  miniWindow = new BrowserWindow({
    width: w,
    height: h,
    x: x,
    y: y,
    minWidth: 250,
    minHeight: 300,
    frame: false,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#EDF1EE',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  miniWindow._status = st;
  miniWindow.loadFile('index.html', { query: { mini: st } });
  miniWindow.once('ready-to-show', () => miniWindow.show());
  miniWindow.on('close', () => {
    try {
      const c = readConfig();
      c.miniBounds = miniWindow.getBounds();
      c.miniStatus = miniWindow._status || c.miniStatus;
      writeConfig(c);
    } catch (_) { /* 忽略保存失败 */ }
  });
  miniWindow.on('closed', () => { miniWindow = null; });
  return true;
}

// 天气：wttr.in 免密钥；可指定城市，留空按 IP 自动定位
let weatherCache = { at: 0, data: null };
function weatherUrl() {
  const cfg = readConfig();
  const city = (cfg && typeof cfg.weatherCity === 'string') ? cfg.weatherCity.trim() : '';
  return 'https://wttr.in/' + (city ? encodeURIComponent(city) : '') + '?format=j1&lang=zh';
}
function fetchWeather() {
  return new Promise(resolve => {
    if (Date.now() - weatherCache.at < 15 * 60 * 1000) { resolve(weatherCache.data); return; }

    const req = https.get(weatherUrl(), {
      timeout: 8000,
      headers: { 'User-Agent': 'curl/8.0' }
    }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { if (body.length < 300000) body += c; });
      res.on('end', () => {
        try {
          const j = JSON.parse(body);
          const cur = j.current_condition && j.current_condition[0];
          if (!cur) throw new Error('empty');
          const area = j.nearest_area && j.nearest_area[0];
          const data = {
            city: area && area.areaName && area.areaName[0] ? area.areaName[0].value : '',
            temp: cur.temp_C || '--',
            desc: (cur.lang_zh && cur.lang_zh[0] && cur.lang_zh[0].value)
              || (cur.weatherDesc && cur.weatherDesc[0] && cur.weatherDesc[0].value)
              || ''
          };
          weatherCache = { at: Date.now(), data: data };
          resolve(data);
        } catch (_) {
          resolve(weatherCache.data || null);
        }
      });
    });

    req.on('timeout', () => { req.destroy(); resolve(weatherCache.data || null); });
    req.on('error', () => resolve(weatherCache.data || null));
  });
}

ipcMain.handle('data:get', () => readData());
ipcMain.handle('data:save', (_evt, data) => {
  writeData(data); // 失败会抛出，渲染层负责提示
  try {
    BrowserWindow.getAllWindows().forEach(w => {
      if (!w.isDestroyed()) w.webContents.send('data:changed');
    });
  } catch (_) { /* 忽略广播失败 */ }
  return { ok: true, file: storePath() };
});
ipcMain.handle('app:dataPath', () => storePath());
ipcMain.handle('data:location', () => locationInfo());

ipcMain.handle('mini:open', (_evt, status) => openMini(status));
ipcMain.handle('mini:close', () => {
  if (miniWindow && !miniWindow.isDestroyed()) miniWindow.close();
  return true;
});
ipcMain.handle('weather:get', () => fetchWeather());
ipcMain.handle('weather:setCity', (_evt, city) => {
  const cfg = readConfig();
  cfg.weatherCity = String(city || '').trim().slice(0, 40);
  writeConfig(cfg);
  weatherCache = { at: 0, data: null };
  return cfg.weatherCity;
});

// 启动项 / 小窗常驻 / 视图偏好
function normalizeViewPrefs(prefs, fallback) {
  const base = fallback || { activeView: 'board', quadrantShowDone: false, timelineDays: 14 };
  const raw = prefs && typeof prefs === 'object' ? prefs : {};
  return {
    activeView: ['board', 'quadrant', 'timeline', 'calendar'].includes(raw.activeView)
      ? raw.activeView : base.activeView,
    quadrantShowDone: typeof raw.quadrantShowDone === 'boolean'
      ? raw.quadrantShowDone : base.quadrantShowDone,
    timelineDays: raw.timelineDays === 14 || raw.timelineDays === 30
      ? raw.timelineDays : base.timelineDays
  };
}
function prefsInfo() {
  const cfg = readConfig();
  let auto = false;
  try { auto = app.getLoginItemSettings().openAtLogin; } catch (_) { /* 忽略 */ }
  return {
    autoLaunch: auto,
    miniOnBoot: !!cfg.miniOnBoot,
    miniStatus: cfg.miniStatus || 'doing',
    viewPrefs: normalizeViewPrefs(cfg.viewPrefs),
    portable: !!process.env.PORTABLE_EXECUTABLE_FILE
  };
}
ipcMain.handle('app:prefs', () => prefsInfo());
ipcMain.handle('app:setViewPrefs', (_evt, prefs) => {
  const cfg = readConfig();
  cfg.viewPrefs = normalizeViewPrefs(prefs, normalizeViewPrefs(cfg.viewPrefs));
  writeConfig(cfg);
  return prefsInfo();
});
ipcMain.handle('app:openGuide', () => {
  try {
    // asar 内的文件不能直接被系统打开，先复制到用户目录
    const src = path.join(__dirname, '使用指南.md');
    const dst = path.join(DATA_ROOT, '使用指南.md');
    if (fs.existsSync(src)) {
      const needCopy = !fs.existsSync(dst) || fs.statSync(dst).size !== fs.statSync(src).size;
      if (needCopy) fs.copyFileSync(src, dst);
    }
    if (!fs.existsSync(dst)) return false;
    shell.openPath(dst);
    return true;
  } catch (_) {
    return false;
  }
});
ipcMain.handle('app:setAutoLaunch', (_evt, v) => {
  // 便携版每次启动都要解压，开机自启会明显拖慢，直接不允许
  if (process.env.PORTABLE_EXECUTABLE_FILE) return prefsInfo();
  const target = process.execPath;
  try { app.setLoginItemSettings({ openAtLogin: !!v, path: target, args: [] }); } catch (_) { /* 忽略 */ }
  return prefsInfo();
});
ipcMain.handle('app:setMiniOnBoot', (_evt, v, status) => {
  const cfg = readConfig();
  cfg.miniOnBoot = !!v;
  if (status) cfg.miniStatus = status;
  writeConfig(cfg);
  return prefsInfo();
});

// 数据导出 / 导入
ipcMain.handle('data:export', async (_evt, content, format) => {
  const ext = format === 'md' ? 'md' : (format === 'ics' ? 'ics' : 'json');
  const label = format === 'md' ? 'Markdown' : (format === 'ics' ? 'iCalendar' : 'JSON');
  const stamp = new Date().toISOString().slice(0, 10);
  const r = await dialog.showSaveDialog({
    title: '导出数据',
    defaultPath: path.join(app.getPath('documents'), 'workbench-' + stamp + '.' + ext),
    filters: [{ name: label, extensions: [ext] }]
  });
  if (r.canceled || !r.filePath) return { ok: false, canceled: true };
  try {
    fs.writeFileSync(r.filePath, content, 'utf8');
    return { ok: true, file: r.filePath };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});
ipcMain.handle('data:import', async () => {
  const r = await dialog.showOpenDialog({
    title: '导入备份',
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }]
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  try {
    const raw = fs.readFileSync(r.filePaths[0], 'utf8');
    JSON.parse(raw); // 先校验能否解析
    try {
      if (fs.existsSync(storePath())) fs.copyFileSync(storePath(), storePath() + '.bak');
    } catch (_) { /* 备份失败不阻断 */ }
    return { ok: true, raw: raw, file: r.filePaths[0] };
  } catch (err) {
    return { ok: false, error: '文件解析失败：' + String(err.message || err) };
  }
});

ipcMain.handle('data:chooseDir', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择数据存储文件夹',
    buttonLabel: '使用此文件夹',
    properties: ['openDirectory', 'createDirectory']
  });
  if (res.canceled || !res.filePaths || !res.filePaths.length) return null;

  const dir = res.filePaths[0];
  try {
    const oldFile = storePath();
    const newFile = path.join(dir, 'tasks.json');
    // 新目录没有数据时才复制，避免覆盖已有数据
    if (fs.existsSync(oldFile) && !fs.existsSync(newFile)) fs.copyFileSync(oldFile, newFile);
  } catch (_) { /* 复制失败不阻断切换 */ }

  const cfg = readConfig();
  cfg.dataDir = dir;
  writeConfig(cfg);
  return locationInfo();
});

ipcMain.handle('data:resetDir', () => {
  const currentFile = storePath();
  const cfg = readConfig();
  cfg.dataDir = '';
  writeConfig(cfg);
  try {
    const target = storePath();
    if (fs.existsSync(currentFile) && !fs.existsSync(target)) fs.copyFileSync(currentFile, target);
  } catch (_) { /* 忽略 */ }
  return locationInfo();
});

ipcMain.handle('data:openFolder', () => {
  shell.showItemInFolder(storePath());
  return true;
});

app.whenReady().then(() => {
  createWindow();
  // 便携版若曾被写入开机启动，主动清理，避免拉慢开机与首次打开
  try {
    if (process.env.PORTABLE_EXECUTABLE_FILE && app.getLoginItemSettings().openAtLogin) {
      app.setLoginItemSettings({ openAtLogin: false });
    }
  } catch (_) { /* 忽略 */ }
  // 小窗常驻：开机后自动挂起上次那一列
  try {
    const cfg = readConfig();
    if (cfg.miniOnBoot) {
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) openMini(cfg.miniStatus || 'doing');
      }, 1400);
    }
  } catch (_) { /* 忽略 */ }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

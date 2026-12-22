// WiseBase CRM — desktop-обёртка (Electron).
//
// Приложение — один статический index.html (веб-версия), рассчитанный на показ
// из настоящего http(s)-источника (там используется Service Worker для офлайн-
// кеша и локальных напоминаний, а Service Worker не работает по протоколу
// file://). Поэтому здесь поднимается локальный HTTP-сервер на 127.0.0.1 и
// окно грузит страницу оттуда — для браузерного движка это обычный "секурный"
// источник (как localhost), и всё, что уже работает в вебе (SW, кеш, уведомления
// Notification API), работает и тут без переделок кода приложения.
const { app, BrowserWindow, Tray, Menu, shell, nativeImage, session, dialog, ipcMain } = require('electron');
const path = require('path');
const http = require('http');
const fs = require('fs');
const { autoUpdater } = require('electron-updater');

const APP_DIR = path.join(__dirname, 'app');
const ICON_PNG = path.join(__dirname, 'build', 'icon.png');

// Настройки десктоп-обёртки (режим окна и т.п.) — хранятся у пользователя в
// папке данных приложения, переживают обновления и перезапуски.
const SETTINGS_FILE = path.join(app.getPath('userData'), 'desktop-settings.json');
function loadDesktopSettings() {
  try { return Object.assign({ windowMode: 'windowed' }, JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'))); }
  catch (_) { return { windowMode: 'windowed' }; }
}
function saveDesktopSettings() {
  try { fs.writeFileSync(SETTINGS_FILE, JSON.stringify(desktopSettings, null, 2)); } catch (_) {}
}
const desktopSettings = loadDesktopSettings();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

let server = null;
let serverPort = 0;
let mainWindow = null;
let tray = null;
let isQuitting = false;

// Локальный статик-сервер: раздаёт файлы из ./app (index.html, sw.js) на
// 127.0.0.1:<порт>.
//
// ПОРТ ДОЛЖЕН БЫТЬ ПОСТОЯННЫМ. Для браузерного движка адрес
// http://127.0.0.1:<порт> — это «сайт» (origin), и всё, что приложение хранит
// у себя (вход в Supabase, офлайн-очередь неотправленных правок, настройки,
// загруженные отчёты, Service Worker), привязано именно к нему. Раньше порт
// выбирался случайно (listen(0)) — и при каждом запуске приложение оказывалось
// «новым сайтом»: приходилось заново входить, а данные localStorage терялись.
// Теперь: сначала порт прошлого запуска, затем фиксированный список, и только
// если всё занято — любой свободный (выбор запоминается на следующие запуски).
const PREFERRED_PORTS = [47329, 47330, 47331, 47332, 47333];

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => { server.removeListener('listening', onListening); reject(err); };
    const onListening = () => { server.removeListener('error', onError); resolve(server.address().port); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

async function startServer() {
  const root = APP_DIR + path.sep;
  server = http.createServer((req, res) => {
    try {
      if(req.headers.host !== `127.0.0.1:${serverPort}`){res.writeHead(403);return res.end('Forbidden');}
      if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);return res.end('Method not allowed');}
      const urlPath = decodeURIComponent(req.url.split('?')[0]);
      const filePath = path.normalize(path.join(APP_DIR, urlPath === '/' ? 'index.html' : urlPath));
      // Защита от выхода за пределы папки приложения (path traversal).
      // Сравниваем с «APP_DIR + разделитель», иначе прошла бы соседняя папка app-xxx.
      if (!filePath.startsWith(root)) { res.writeHead(403); return res.end('Forbidden'); }
      fs.readFile(filePath, (err, data) => {
        if (err) { res.writeHead(404); return res.end('Not found'); }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          // После обновления приложения файлы на диске новые — не даём движку
          // подставить из своего HTTP-кеша старый index.html / sw.js.
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "frame-ancestors 'none'",
          'Referrer-Policy': 'no-referrer',
          'Cross-Origin-Resource-Policy': 'same-origin',
        });
        res.end(req.method==='HEAD'?undefined:data);
      });
    } catch (e) {
      res.writeHead(500); res.end('Server error');
    }
  });

  const candidates = [...new Set([desktopSettings.port, ...PREFERRED_PORTS].filter(p => Number.isInteger(p) && p > 0))];
  for (const port of candidates) {
    try {
      serverPort = await listenOn(port);
      break;
    } catch (_) { /* порт занят другой программой — пробуем следующий */ }
  }
  if (!serverPort) serverPort = await listenOn(0);
  if (desktopSettings.port !== serverPort) {
    desktopSettings.port = serverPort;
    saveDesktopSettings();
  }
  return serverPort;
}

function isTrustedAppUrl(value){
  try{const u=new URL(value);return u.origin===`http://127.0.0.1:${serverPort}` && ['/', '/index.html'].includes(u.pathname);}catch(_){return false;}
}
function isTrustedDesktopSender(event){
  return !!mainWindow && event.sender===mainWindow.webContents && event.senderFrame===mainWindow.webContents.mainFrame && isTrustedAppUrl(event.senderFrame.url);
}

function createWindow() {
  const icon = nativeImage.createFromPath(ICON_PNG);
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'WiseBase CRM',
    icon,
    backgroundColor: '#0F766E',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      // Не «усыплять» страницу, когда окно свёрнуто в трей: иначе Chromium
      // замедляет таймеры, realtime-соединение с Supabase рвётся по таймауту
      // пульса, а напоминания о задачах перестают проверяться. С этим флагом
      // данные продолжают обновляться в фоне и окно открывается уже актуальным.
      backgroundThrottling: false,
    },
    show: false,
    autoHideMenuBar: true,
    // «Полный экран» из Настройки → Приложение → Режим окна: без рамки с
    // заголовком и без панели задач. Выбор запоминается между запусками.
    fullscreen: desktopSettings.windowMode === 'fullscreen',
  });

  // Любая смена режима (F11, настройка, кнопка в панели) запоминается и
  // сообщается странице — чтобы обновить настройку и выезжающую панель.
  const onFsChange = () => {
    if (isQuitting) return;
    desktopSettings.windowMode = mainWindow.isFullScreen() ? 'fullscreen' : 'windowed';
    saveDesktopSettings();
    sendDesktopState();
  };
  mainWindow.on('enter-full-screen', onFsChange);
  mainWindow.on('leave-full-screen', onFsChange);
  mainWindow.on('maximize', sendDesktopState);
  mainWindow.on('unmaximize', sendDesktopState);
  mainWindow.setMenuBarVisibility(false);
  attachShortcuts(mainWindow.webContents);

  mainWindow.once('ready-to-show', () => mainWindow.show());
  // Обновление скачалось, пока окно было в трее — спрашиваем при открытии.
  mainWindow.on('show', () => setTimeout(() => promptUpdate(false), 800));
  mainWindow.webContents.on('will-navigate',(event,url)=>{if(!isTrustedAppUrl(url))event.preventDefault();});
  mainWindow.webContents.on('will-redirect',(event,url)=>{if(!isTrustedAppUrl(url))event.preventDefault();});
  mainWindow.webContents.on('will-attach-webview',event=>event.preventDefault());
  mainWindow.loadURL(`http://127.0.0.1:${serverPort}/index.html`);

  // Ссылки на внешние карты/Telegram/почту (target=_blank в приложении) должны
  // открываться в обычном системном браузере, а не в новом окне Electron.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:|^tel:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Разрешаем запрос на показ уведомлений (Notification API) без диалога —
  // приложение и так спрашивает разрешение внутри своего интерфейса.
  // Буфер обмена (кнопка «Написать в MAX» копирует номер → navigator.clipboard.writeText)
  // тоже требует разрешения — без него копирование в десктоп-версии молча не работало.
  // Разрешения выдаём только своей странице (127.0.0.1:<наш порт>).
  const ALLOWED_PERMISSIONS = new Set(['notifications', 'clipboard-sanitized-write']);
  const isOwnOrigin = (url) => { try { return new URL(url).origin === `http://127.0.0.1:${serverPort}`; } catch (_) { return false; } };
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const url = (details && details.requestingUrl) || (wc && wc.getURL()) || '';
    callback(ALLOWED_PERMISSIONS.has(permission) && isOwnOrigin(url));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, requestingOrigin) =>
    ALLOWED_PERMISSIONS.has(permission) && isOwnOrigin(requestingOrigin || (wc && wc.getURL()) || ''));

  // Свернуть в трей вместо закрытия — чтобы локальные напоминания о задачах
  // (проверяются раз в 30 секунд внутри страницы) продолжали работать, пока
  // приложение открыто в фоне, а не завершались вместе с закрытием окна.
  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

function createTray() {
  const icon = nativeImage.createFromPath(ICON_PNG).resize({ width: 32, height: 32 });
  tray = new Tray(icon);
  tray.setToolTip('WiseBase CRM');
  const menu = Menu.buildFromTemplate([
    { label: 'Открыть WiseBase CRM', click: () => { mainWindow.show(); mainWindow.focus(); } },
    { label: 'Проверить обновления', click: () => checkForUpdates(true) },
    { type: 'separator' },
    { label: 'Выход', click: () => { isQuitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => { mainWindow.show(); mainWindow.focus(); });
}

function createAppMenu() {
  // Windows/Linux: полоску меню «Файл / Правка / Вид / Окно / Справка» над
  // приложением убираем совсем — у CRM свой интерфейс, а «Проверить обновления»
  // есть в трее. Копировать/вставить/отменить (Ctrl+C/V/X/Z/A) в полях ввода
  // работают и без меню — их обрабатывает сам Chromium. Остальные полезные
  // сочетания (F5, масштаб, F11) добавлены вручную в attachShortcuts().
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  // macOS: меню там не внутри окна, а в системной строке сверху экрана, и без
  // пункта «Правка» Cmd+C/V в полях ввода не работают — оставляем минимум.
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, role: 'appMenu' },
    { label: 'Правка', role: 'editMenu' },
    { label: 'Окно', role: 'windowMenu' },
  ]));
}

// ============================================================
// Раздел «🖥️ Приложение» в Настройках CRM (вместо убранной строки меню).
// Страница вызывает window.wisebaseDesktop.action('...') из preload.js —
// здесь выполняются только действия из белого списка и только для главного окна.
// ============================================================
const ZOOM_STEP = 0.5;
function zoomPercent(wc) { return Math.round(Math.pow(1.2, wc.getZoomLevel()) * 100); }

function openIsolated(){
  const partition='demo-'+require('crypto').randomUUID();
  const isolated=session.fromPartition(partition,{cache:false});
  const base='http://127.0.0.1:'+serverPort;
  isolated.webRequest.onBeforeRequest((d,cb)=>cb({cancel:![base+'/index.html?isolated',base+'/vault.js'].includes(d.url)}));
  isolated.setPermissionRequestHandler((wc,p,cb)=>cb(false));
  isolated.setPermissionCheckHandler(()=>false);
  isolated.on('will-download',e=>e.preventDefault());
  const demo=new BrowserWindow({parent:mainWindow,width:1240,height:820,autoHideMenuBar:true,
    webPreferences:{partition,sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false}});
  demo.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  demo.webContents.on('will-navigate',e=>e.preventDefault());
  demo.on('closed',()=>isolated.clearStorageData().catch(()=>{}));
  demo.loadURL(base+'/index.html?isolated');
}
const DESKTOP_ACTIONS = {
  sandbox:openIsolated,
  reload:        (w) => w.webContents.reload(),
  forceReload:   (w) => w.webContents.reloadIgnoringCache(),
  zoomIn:        (w) => w.webContents.setZoomLevel(w.webContents.getZoomLevel() + ZOOM_STEP),
  zoomOut:       (w) => w.webContents.setZoomLevel(w.webContents.getZoomLevel() - ZOOM_STEP),
  zoomReset:     (w) => w.webContents.setZoomLevel(0),
  fullscreen:    (w) => w.setFullScreen(!w.isFullScreen()),
  setFullscreen: (w) => w.setFullScreen(true),
  setWindowed:   (w) => w.setFullScreen(false),
  devtools:      (w) => w.webContents.toggleDevTools(),
  minimize:      (w) => w.minimize(),
  maximize:      (w) => (w.isMaximized() ? w.unmaximize() : w.maximize()),
  hideToTray:    (w) => w.hide(),
  checkUpdates:  ()  => checkForUpdates(true),
  quit:          ()  => { isQuitting = true; app.quit(); },
};

function desktopInfo(w) {
  return {
    version: app.getVersion(),
    zoom: zoomPercent(w.webContents),
    fullscreen: w.isFullScreen(),
    maximized: w.isMaximized(),
    windowMode: desktopSettings.windowMode,
    platform: process.platform,
    updatesSupported: updatesSupported(),
    portable: isPortable,
  };
}

function sendDesktopState() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('wb:state', desktopInfo(mainWindow));
}

ipcMain.handle('wb:action', (event, name) => {
  if (!isTrustedDesktopSender(event)) return null;
  const fn = DESKTOP_ACTIONS[name];
  if (!fn) return null;
  fn(mainWindow);
  return desktopInfo(mainWindow);
});
ipcMain.handle('wb:info', (event) => {
  if (!isTrustedDesktopSender(event)) return null;
  return desktopInfo(mainWindow);
});

// Горячие клавиши, которые раньше давало меню «Вид».
function attachShortcuts(wc) {
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const mod = input.control || input.meta;
    const key = input.key;
    let handled = true;
    if (key === 'F5' || (mod && key.toLowerCase() === 'r')) {
      (input.shift ? wc.reloadIgnoringCache() : wc.reload());
    } else if (key === 'F11') {
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
    } else if (key === 'F12' || (mod && input.shift && key.toLowerCase() === 'i')) {
      wc.toggleDevTools();
    } else if (mod && (key === '=' || key === '+')) {
      wc.setZoomLevel(wc.getZoomLevel() + 0.5);
    } else if (mod && key === '-') {
      wc.setZoomLevel(wc.getZoomLevel() - 0.5);
    } else if (mod && key === '0') {
      wc.setZoomLevel(0);
    } else {
      handled = false;
    }
    if (handled) event.preventDefault();
  });
}

// ============================================================
// АВТООБНОВЛЕНИЯ (electron-updater → GitHub Releases)
//
// Как это видит пользователь:
//   1. Вы публикуете новую версию на GitHub (publish-update.bat).
//   2. Приложение у каждого пользователя само замечает её (при запуске и
//      потом каждый час) и тихо скачивает в фоне — работать это не мешает.
//   3. Появляется окно «Доступна новая версия приложения. Обновить?»
//        • «Обновить» — приложение перезапускается уже новой версией
//          (секунд 10). Ничего скачивать и переустанавливать вручную не нужно,
//          все данные и вход в аккаунт сохраняются.
//        • «Позже» — напомним через 4 часа; а если человек просто выйдет из
//          приложения, обновление тихо применится при выходе.
//   Если окно было свёрнуто в трей — вопрос покажется, когда его откроют.
//
// macOS без платной подписи Apple обновляться «на месте» не умеет (система
// запрещает), поэтому там окно предлагает скачать новую версию со страницы
// релиза. Portable-версия Windows не обновляется (нет места установки).
// ============================================================
const RELEASES_URL = 'https://github.com/Busya228/wisebase-desktop/releases/latest';
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;   // проверка раз в час
const REMIND_LATER_MS = 4 * 60 * 60 * 1000;        // «Позже» = напомнить через 4 часа
const isPortable = !!process.env.PORTABLE_EXECUTABLE_DIR;
const isMacOS = process.platform === 'darwin';

let updateReady = null;      // Windows: скачанное обновление, ждёт подтверждения
let updateForMac = null;     // macOS: найдено обновление (скачивается вручную)
let promptOpen = false;
let remindAfter = 0;
let manualCheck = false;     // проверку запустили кнопкой → показать результат

autoUpdater.autoDownload = !isMacOS;
autoUpdater.autoInstallOnAppQuit = true;

function updatesSupported() {
  return app.isPackaged && !isPortable;
}

function checkForUpdates(manual) {
  if (!updatesSupported()) {
    if (manual) dialog.showMessageBox({
      message: isPortable
        ? 'Portable-версия не обновляется сама. Установите WiseBase CRM через установщик (WiseBase-CRM-Setup) — дальше обновления будут приходить автоматически.'
        : 'Проверка обновлений доступна только в установленном приложении.',
    });
    return;
  }
  // Обновление уже найдено/скачано — не качаем заново, просто спрашиваем.
  if (updateReady || updateForMac) { promptUpdate(!!manual); return; }
  manualCheck = !!manual;
  autoUpdater.checkForUpdates().catch(() => {});
}

// «Что нового» из описания релиза на GitHub (RELEASE_NOTES.md) — приходит
// как HTML или текст; превращаем в короткий список для окна обновления.
function formatReleaseNotes(raw) {
  if (!raw) return '';
  if (Array.isArray(raw)) raw = raw.map(n => (n && n.note) || '').join('\n');
  const text = String(raw)
    .replace(/<li[^>]*>/gi, '\n• ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .split('\n').map(l => l.trim().replace(/^[-*]\s+/, '• ')).filter(Boolean).join('\n');
  if (!text) return '';
  return '\n\nЧто нового:\n' + (text.length > 700 ? text.slice(0, 700) + '…' : text);
}

async function promptUpdate(force) {
  const info = updateReady || updateForMac;
  if (!info || promptOpen) return;
  if (!force && Date.now() < remindAfter) return;
  // Окно в трее — спросим, когда пользователь его откроет (см. 'show' ниже).
  if (!mainWindow || !mainWindow.isVisible()) return;

  promptOpen = true;
  const ready = !!updateReady;
  const notes = formatReleaseNotes(info.releaseNotes);
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Обновление WiseBase CRM',
    message: 'Доступна новая версия приложения. Обновить?',
    detail: ready
      ? `Новая версия: ${info.version} (у вас ${app.getVersion()}).\nПриложение перезапустится примерно за 10 секунд — переустанавливать ничего не нужно, все данные сохранятся.${notes}`
      : `Новая версия: ${info.version} (у вас ${app.getVersion()}).\nОткроется страница загрузки — скачайте архив и замените приложение в папке «Программы».${notes}`,
    buttons: ready ? ['Обновить', 'Позже'] : ['Скачать', 'Позже'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  promptOpen = false;

  if (response === 0) {
    if (ready) {
      isQuitting = true;
      // isSilent=true — без окон мастера установки (пользователь уже согласился),
      // isForceRunAfter=true — сразу запустить новую версию.
      autoUpdater.quitAndInstall(true, true);
    } else {
      shell.openExternal(RELEASES_URL);
      remindAfter = Date.now() + REMIND_LATER_MS;
    }
  } else {
    remindAfter = Date.now() + REMIND_LATER_MS;
  }
}

autoUpdater.on('update-available', (info) => {
  if (isMacOS) { updateForMac = info; promptUpdate(manualCheck); manualCheck = false; return; }
  if (manualCheck) dialog.showMessageBox(mainWindow, {
    message: `Найдена новая версия ${info.version}. Скачиваю — спрошу, когда будет готово.`,
  });
});

// Полоска прогресса скачивания на значке в панели задач.
autoUpdater.on('download-progress', (p) => {
  if (mainWindow) mainWindow.setProgressBar(Math.max(0, Math.min(1, (p.percent || 0) / 100)));
});

autoUpdater.on('update-not-available', () => {
  if (manualCheck) dialog.showMessageBox(mainWindow, { message: 'У вас установлена последняя версия WiseBase CRM.' });
  manualCheck = false;
});

autoUpdater.on('error', (err) => {
  if (mainWindow) mainWindow.setProgressBar(-1);
  if (manualCheck) dialog.showErrorBox('Не удалось проверить обновления', String((err && err.message) || err));
  manualCheck = false;
});

autoUpdater.on('update-downloaded', (info) => {
  updateReady = info;
  if (mainWindow) mainWindow.setProgressBar(-1);
  if (tray) tray.setToolTip(`WiseBase CRM — доступна версия ${info.version}`);
  promptUpdate(manualCheck);
  manualCheck = false;
});

function startUpdateLoop() {
  if (!updatesSupported()) return;
  setTimeout(() => checkForUpdates(false), 5000);
  setInterval(() => checkForUpdates(false), UPDATE_CHECK_INTERVAL_MS);
}

// Не даём запускать вторую копию приложения — второй экземпляр просто
// переключит фокус на уже открытое окно первого.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) { if (!mainWindow.isVisible()) mainWindow.show(); mainWindow.focus(); }
  });

  // Нужен Windows, чтобы системные уведомления показывались от имени приложения.
  if (process.platform === 'win32') app.setAppUserModelId('com.wisebase.crm');

  app.whenReady().then(async () => {
    await startServer();
    createAppMenu();
    createWindow();
    createTray();
    startUpdateLoop();
  });

  app.on('window-all-closed', () => {
    // На Windows/Linux при полном закрытии (не в трей) — выходим; на macOS
    // принято оставлять процесс в доке, пока пользователь явно не выйдет (Cmd+Q).
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('activate', () => {
    if (mainWindow) mainWindow.show();
  });

  app.on('before-quit', () => { isQuitting = true; });
}

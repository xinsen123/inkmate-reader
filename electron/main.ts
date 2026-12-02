import { app, BrowserWindow, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReaderServer, type ReaderServerHandle } from '../server/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');

// Enforce single instance
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let serverHandle: ReaderServerHandle | null = null;
let isQuitting = false;

function resolvePaths() {
  const isPackaged = app.isPackaged;
  const exeDir = isPackaged ? path.dirname(app.getPath('exe')) : APP_ROOT;
  const isPortable =
    process.env.AI_READER_PORTABLE === '1' || fs.existsSync(path.join(exeDir, 'portable.flag'));

  const dataBaseDir = isPortable ? exeDir : app.getPath('userData');
  const dbPath = process.env.AI_READER_DB || path.join(dataBaseDir, 'data', 'ai-reader.db');

  // Seamless first-run migration from legacy workspace or previous appName data directories
  const appDataDir = app.getPath('appData');
  const legacyCandidates = [
    path.join(appDataDir, 'ai-reader', 'data', 'ai-reader.db'),
    path.join(appDataDir, 'mo-ban', 'data', 'ai-reader.db'),
    path.join(APP_ROOT, 'data', 'ai-reader.db'),
  ];
  if (!fs.existsSync(dbPath)) {
    for (const legacyDbPath of legacyCandidates) {
      if (path.resolve(legacyDbPath) !== path.resolve(dbPath) && fs.existsSync(legacyDbPath)) {
        try {
          fs.mkdirSync(path.dirname(dbPath), { recursive: true });
          fs.copyFileSync(legacyDbPath, dbPath);
          for (const suffix of ['-wal', '-shm']) {
            if (fs.existsSync(legacyDbPath + suffix)) {
              fs.copyFileSync(legacyDbPath + suffix, dbPath + suffix);
            }
          }
          console.log(`[inkmate-desktop] Migrated existing DB from ${legacyDbPath} to ${dbPath}`);
          break;
        } catch (err) {
          console.error('[inkmate-desktop] DB migration failed:', err);
        }
      }
    }
  }

  const envSearchDirs = Array.from(
    new Set([dataBaseDir, exeDir, APP_ROOT].filter((d) => Boolean(d)))
  );
  const distDir = path.join(APP_ROOT, 'dist');
  const iconPath = path.join(APP_ROOT, 'build', 'icon.png');

  return { dbPath, distDir, envSearchDirs, iconPath };
}

async function createWindow() {
  const { dbPath, distDir, envSearchDirs, iconPath } = resolvePaths();

  serverHandle = await createReaderServer({
    dbPath,
    distDir,
    envSearchDirs,
    isDesktop: true,
  });

  const port = serverHandle.getPort();
  const url = `http://127.0.0.1:${port}`;

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: '墨伴 · AI 深度陪读',
    backgroundColor: '#f7f3eb',
    show: false,
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // Open external links in system browser instead of navigating away from reader
  mainWindow.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (targetUrl.startsWith('http://127.0.0.1:') || targetUrl.startsWith('http://localhost:')) {
      return { action: 'allow' };
    }
    void shell.openExternal(targetUrl);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(url);
}

app.setName('mo-ban');

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  void createWindow().catch((err) => {
    console.error('[moban-desktop] Failed to start:', err);
    app.quit();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', (event) => {
  if (isQuitting || !serverHandle) return;
  event.preventDefault();
  isQuitting = true;
  const handle = serverHandle;
  serverHandle = null;
  const timer = setTimeout(() => app.exit(0), 3000);
  void handle
    .close()
    .catch((err) => console.error('[moban-desktop] Error closing server:', err))
    .finally(() => {
      clearTimeout(timer);
      app.exit(0);
    });
});

import pkg from 'electron';
const { app } = pkg as typeof import('electron');
const { BrowserWindow } = pkg as any;
import path from 'node:path';

let mainWindow: any | null = null;

async function createWindow() {
  process.env.ELECTRON_APP = '1';
  const { startServer }: { startServer: (port?: number) => Promise<{ port: number }> } = await import('../dist/server.js');
  const { port } = await startServer();

  mainWindow = new BrowserWindow({
    width: 1000,
    height: 800,
    webPreferences: {
      contextIsolation: true,
    },
    title: 'GLB Kompressor',
  });

  await mainWindow.loadURL(`http://localhost:${port}`);

  mainWindow.on('closed', () => { mainWindow = null; });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.whenReady().then(createWindow).catch((e) => {
  console.error(e);
  app.quit();
});



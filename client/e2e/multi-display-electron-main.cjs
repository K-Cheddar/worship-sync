const { app, BrowserWindow } = require("electron");
const path = require("node:path");

if (process.env.WORSHIPSYNC_E2E_USER_DATA) {
  app.setPath("userData", process.env.WORSHIPSYNC_E2E_USER_DATA);
  app.setPath("cache", path.join(process.env.WORSHIPSYNC_E2E_USER_DATA, "cache"));
}
app.commandLine.appendSwitch("remote-debugging-port", "39213");
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("no-sandbox");

app.whenReady().then(() => {
  const window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  void window.loadURL(process.argv[2]);
});

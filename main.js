"use strict";
// ═══════════════════════════════════════════════════════════════════
//  MIKE THE BIN MAN — main.js
//  Voice-activated session logger. Say "bin man" / "mike" / "michael"
//  to start a new entry via Wispr. Say "bin man done" to end the
//  session and copy the JSON to clipboard.
// ═══════════════════════════════════════════════════════════════════
const { app, BrowserWindow, Tray, Menu, nativeImage,
        ipcMain, clipboard, screen } = require("electron");
const path    = require("path");
const fs      = require("fs");
const { spawn } = require("child_process");
const readline  = require("readline");

// ── Performance: raise Electron priority ─────────────────────────
try {
  const k32 = require("child_process").execSync;
  if (process.platform === "win32") {
    const ffi = require("child_process");
    process.nextTick(() => {
      try {
        const { execSync } = require("child_process");
        execSync(`wmic process where processid="${process.pid}" CALL setpriority "above normal"`,
                 { stdio: "ignore" });
        console.log("[PERF] Electron process set to above-normal priority");
      } catch (_) {}
    });
  }
} catch (_) {}

// ── State ─────────────────────────────────────────────────────────
let win          = null;
let tray         = null;
let kwsProcess   = null;
let kwsRunning   = false;
let awaitingEntry = false;
let cooldownUntil = 0;
let lastClipText  = "";
let clipPollTimer = null;

// ── Session data ──────────────────────────────────────────────────
let sessionEntries = [];
let sessionStart   = null;
let sessionId      = null;

function newSession() {
  const now   = new Date();
  sessionStart = now;
  const pad    = n => String(n).padStart(2, "0");
  sessionId    = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}_` +
                 `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  sessionEntries = [];
  console.log("[SESSION] New session:", sessionId);
}

function addEntry(text) {
  if (!sessionStart) newSession();
  const now  = new Date();
  const pad  = n => String(n).padStart(2, "0");
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  const entry = { seq: sessionEntries.length + 1, time, text: text.trim() };
  sessionEntries.push(entry);
  console.log(`[SESSION] Entry ${entry.seq}: "${text.slice(0, 60)}"`);
  if (win && !win.isDestroyed())
    win.webContents.send("entry-added", entry);
  return entry;
}

function buildJson() {
  const now = new Date();
  return {
    session_id:   sessionId || "unknown",
    started:      sessionStart ? sessionStart.toISOString() : now.toISOString(),
    ended:        now.toISOString(),
    source:       "binman-voice-session",
    app:          "Mike the Bin Man v0.1",
    entry_count:  sessionEntries.length,
    entries:      sessionEntries,
    for_claude:   "Voice feedback session — paste into Claude Co-Works for enhancement review"
  };
}

function endSession() {
  if (sessionEntries.length === 0) {
    sendStatus("idle", "Nothing recorded yet — say \"bin man\" to start");
    return null;
  }
  const json = buildJson();
  const jsonStr = JSON.stringify(json, null, 2);
  clipboard.writeText(jsonStr);
  console.log("[SESSION] Ended. JSON copied to clipboard. Entries:", sessionEntries.length);

  if (win && !win.isDestroyed())
    win.webContents.send("session-done", { json: jsonStr, count: sessionEntries.length });

  sendStatus("done", `Session done — ${sessionEntries.length} entries copied to clipboard`);
  // Reset for next session
  sessionEntries = [];
  sessionStart   = null;
  sessionId      = null;
  return jsonStr;
}

// ── Status helper ─────────────────────────────────────────────────
function sendStatus(state, text) {
  if (win && !win.isDestroyed())
    win.webContents.send("status", { state, text });
}

// ── Wispr trigger ─────────────────────────────────────────────────
function triggerWisprHandsFree() {
  try {
    const ps = `
Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public class KBD {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk,byte bScan,uint dwFlags,UIntPtr dwExtraInfo);
  public const byte VK_CONTROL=0x11,VK_LWIN=0x5B,VK_SPACE=0x20;
  public const uint KEYEVENTF_KEYUP=0x0002;
  public static void Press(){
    keybd_event(VK_CONTROL,0,0,UIntPtr.Zero);
    keybd_event(VK_LWIN,0,0,UIntPtr.Zero);
    keybd_event(VK_SPACE,0,0,UIntPtr.Zero);
    System.Threading.Thread.Sleep(60);
    keybd_event(VK_SPACE,0,KEYEVENTF_KEYUP,UIntPtr.Zero);
    keybd_event(VK_LWIN,0,KEYEVENTF_KEYUP,UIntPtr.Zero);
    keybd_event(VK_CONTROL,0,KEYEVENTF_KEYUP,UIntPtr.Zero);
  }
}
'@
[KBD]::Press()`;
    const child = spawn("powershell.exe", ["-NoProfile", "-Command", ps],
                        { stdio: "ignore" });
    child.unref();
    console.log("[WISPR] Trigger sent");
  } catch (e) {
    console.error("[WISPR] Trigger error:", e.message);
  }
}

// ── Clipboard monitor ─────────────────────────────────────────────
function startClipboardMonitor() {
  if (clipPollTimer) clearInterval(clipPollTimer);
  clipPollTimer = setInterval(() => {
    if (!awaitingEntry) return;
    if (Date.now() < cooldownUntil) return;

    const text = clipboard.readText() || "";
    if (text && text !== lastClipText && text.length > 1) {
      lastClipText = text;
      awaitingEntry = false;
      addEntry(text);
      sendStatus("idle", `Got it — ${sessionEntries.length} entr${sessionEntries.length === 1 ? "y" : "ies"} logged`);
    }
  }, 150);
}

// ── Wake word handler ─────────────────────────────────────────────
function onWakeDetected(keyword, isDone) {
  if (isDone) {
    console.log(`[WAKE] Done keyword: "${keyword}"`);
    awaitingEntry = false;
    endSession();
    return;
  }

  console.log(`[WAKE] Entry keyword: "${keyword}"`);
  if (win && !win.isDestroyed()) win.show();
  lastClipText = clipboard.readText() || "";
  awaitingEntry = true;
  cooldownUntil = Date.now() + 400;

  sendStatus("listening", "Listening — speak your entry…");
  if (win && !win.isDestroyed())
    win.webContents.send("wake", { keyword, ts: Date.now() });

  setTimeout(() => triggerWisprHandsFree(), 300);

  // 20s safety timeout
  setTimeout(() => {
    if (awaitingEntry) {
      awaitingEntry = false;
      sendStatus("idle", "Timed out — say \"bin man\" to try again");
    }
  }, 20000);
}

// ── IPC handlers ──────────────────────────────────────────────────
ipcMain.handle("end-session",  () => endSession());
ipcMain.handle("clear-session",() => { sessionEntries = []; sessionStart = null; sessionId = null; return true; });
ipcMain.handle("get-entries",  () => sessionEntries);
ipcMain.handle("copy-json",    () => {
  if (sessionEntries.length === 0) return null;
  const js = JSON.stringify(buildJson(), null, 2);
  clipboard.writeText(js);
  return js;
});

// ── KWS — Python sidecar ──────────────────────────────────────────
function startWakeWordEngine() {
  const workerPath = path.join(__dirname, "kws_listener.py");
  if (!fs.existsSync(workerPath)) {
    console.log("[KWS] kws_listener.py not found");
    return;
  }
  console.log("[KWS] Spawning Python KWS listener…");
  kwsProcess = spawn("python", [workerPath], {
    stdio: ["pipe", "pipe", "pipe"],
    cwd: __dirname
  });

  const rl = readline.createInterface({ input: kwsProcess.stdout });
  rl.on("line", line => {
    try {
      const msg = JSON.parse(line);
      if (msg.event === "ready") {
        kwsRunning = true;
        console.log("[KWS] Ready — mic:", msg.mic, "| keywords:", (msg.keywords||[]).join(", "));
        if (win && !win.isDestroyed()) {
          win.webContents.send("kws-ready", {
            mic: msg.mic, keywords: msg.keywords, done_keywords: msg.done_keywords
          });
        }
        sendStatus("idle", "Ready — say \"bin man\" or \"mike\" to record");
        startClipboardMonitor();

      } else if (msg.event === "level") {
        if (win && !win.isDestroyed())
          win.webContents.send("audio-level", { amp: msg.amp, boosted: msg.boosted });

      } else if (msg.event === "wake") {
        onWakeDetected(msg.keyword, msg.is_done === true);

      } else if (msg.event === "error") {
        console.error("[KWS] Error:", msg.message);
        if (win && !win.isDestroyed())
          win.webContents.send("kws-error", { message: msg.message });
      }
    } catch (_) {}
  });

  kwsProcess.stderr.on("data", d => {
    const s = d.toString().trim();
    if (!s) return;
    console.log("[KWS-err]", s);
    if (s.includes("Error") || s.includes("Cannot find") || s.includes("failed")) {
      if (win && !win.isDestroyed())
        win.webContents.send("kws-error", { message: s.slice(0, 200) });
    }
  });

  kwsProcess.on("exit", code => {
    kwsRunning = false;
    kwsProcess = null;
    console.log("[KWS] Worker exited:", code);
    if (!app.isQuitting) setTimeout(startWakeWordEngine, 3000);
  });
}

// ── Tray ──────────────────────────────────────────────────────────
function createTrayIcon() {
  // Orange bin icon
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">
    <rect x="3" y="5" width="10" height="9" rx="1" fill="#f59e0b"/>
    <rect x="2" y="3" width="12" height="2" rx="1" fill="#d97706"/>
    <rect x="6" y="1" width="4" height="2" rx="1" fill="#d97706"/>
    <line x1="6" y1="7" x2="6" y2="12" stroke="#92400e" stroke-width="1.2"/>
    <line x1="8" y1="7" x2="8" y2="12" stroke="#92400e" stroke-width="1.2"/>
    <line x1="10" y1="7" x2="10" y2="12" stroke="#92400e" stroke-width="1.2"/>
  </svg>`;
  const dataUrl = "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
  return nativeImage.createFromDataURL(dataUrl);
}

// ── Window ────────────────────────────────────────────────────────
function createWindow() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: 480, height: 620,
    x: width - 500, y: height - 650,
    frame: false,
    transparent: false,
    resizable: true,
    skipTaskbar: false,
    alwaysOnTop: false,
    backgroundColor: "#0a0f1a",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
    icon: createTrayIcon(),
  });

  win.loadFile(path.join(__dirname, "renderer", "index.html"));
  win.on("close", e => { e.preventDefault(); win.hide(); });
}

// ── App lifecycle ─────────────────────────────────────────────────
app.whenReady().then(() => {
  const icon = createTrayIcon();
  tray = new Tray(icon);
  tray.setToolTip("Mike the Bin Man — Voice Logger");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Show Bin Man",  click: () => { win.show(); win.focus(); } },
    { label: "End Session",   click: () => endSession() },
    { label: "Clear Session", click: () => {
        sessionEntries = []; sessionStart = null; sessionId = null;
        sendStatus("idle", "Session cleared — say \"bin man\" to start");
        if (win && !win.isDestroyed()) win.webContents.send("session-cleared");
      }
    },
    { type: "separator" },
    { label: "Quit", click: () => { app.isQuitting = true; app.quit(); } }
  ]));
  tray.on("click", () => { win.isVisible() ? win.hide() : (win.show(), win.focus()); });

  createWindow();
  startWakeWordEngine();
  newSession();
});

app.on("before-quit", () => {
  app.isQuitting = true;
  if (kwsProcess) { try { kwsProcess.kill(); } catch (_) {} }
  if (clipPollTimer) clearInterval(clipPollTimer);
});

app.on("window-all-closed", e => e.preventDefault());

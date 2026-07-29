const { app, BrowserWindow, screen, ipcMain, Tray, Menu, nativeImage, clipboard } = require('electron');
const path = require('node:path');
const { SidecarBridge } = require('./sidecar.cjs');
const { recordEvent } = require('./telemetry.cjs');
const { registerAcpHandlers, brain: acpBrain } = require('./acp/index.cjs');
const { edition, rendererEntryFile } = require('./edition.cjs');
const { openApp, availableAppIds } = require('./openApp.cjs');

/** The C# OS bridge — push-to-talk, capture, UI Automation, speech. */
const sidecar = new SidecarBridge();

/**
 * The notch window. Frameless, transparent, always-on-top, and click-through
 * wherever it is transparent — the Electron equivalent of the macOS
 * non-activating NSPanel that hosts the notch.
 *
 * The window stays at the OPEN notch size at all times and the renderer
 * animates the silhouette inside it. That mirrors the Mac, where the NSPanel
 * is fixed at ClickyNotchSizing.windowSize and SwiftUI animates the shape.
 */
let notchWindow = null;
let overlayWindow = null;
let cursorPollTimer = null;
let trayIcon = null;
/** DIP origin of the overlay window — cursor + point-at coords are converted to this space. */
let overlayOrigin = { x: 0, y: 0 };

/**
 * Union of every connected display in DIP. The companion overlay must cover
 * this whole rectangle — if it only sits on the primary monitor, cursor
 * trailing and pointing break the moment the learner moves to a second screen.
 */
function virtualScreenBounds() {
  const displays = screen.getAllDisplays();
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const display of displays) {
    const { x, y, width, height } = display.bounds;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + width);
    maxY = Math.max(maxY, y + height);
  }
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

function applyOverlayBounds() {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    return;
  }
  const bounds = virtualScreenBounds();
  overlayOrigin = { x: bounds.x, y: bounds.y };
  overlayWindow.setBounds(bounds);
}

/**
 * Physical capture/UIA pixels → DIP, using the scale factor of the display
 * nearest the approximate point instead of always the primary's.
 */
function physicalPointToOverlayDip(physicalX, physicalY) {
  const primaryScale = screen.getPrimaryDisplay().scaleFactor || 1;
  const approximateDip = {
    x: physicalX / primaryScale,
    y: physicalY / primaryScale,
  };
  const nearestDisplay = screen.getDisplayNearestPoint(approximateDip);
  const scaleFactor = nearestDisplay.scaleFactor || 1;
  return {
    x: physicalX / scaleFactor - overlayOrigin.x,
    y: physicalY / scaleFactor - overlayOrigin.y,
  };
}

/**
 * Rasterizes the Teachy mark into a tray bitmap.
 *
 * Electron's nativeImage does NOT decode SVG on Windows — createFromDataURL
 * with an SVG silently yields an empty image and the tray shows nothing. So the
 * triangle is filled directly into a BGRA buffer instead.
 */
function buildTeachyTrayImage() {
  const iconSize = 16;
  const centerX = iconSize / 2;
  const centerY = iconSize / 2;
  const triangleHeight = (iconSize * Math.sqrt(3)) / 2;

  // Same equilateral-rotated-(-35°) geometry as the Mac's Triangle shape.
  const rotationRadians = (-35 * Math.PI) / 180;
  const vertices = [
    [centerX, centerY - triangleHeight / 1.5],
    [centerX - iconSize / 2, centerY + triangleHeight / 3],
    [centerX + iconSize / 2, centerY + triangleHeight / 3],
  ].map(([x, y]) => {
    const deltaX = x - centerX;
    const deltaY = y - centerY;
    return [
      centerX + deltaX * Math.cos(rotationRadians) - deltaY * Math.sin(rotationRadians),
      centerY + deltaX * Math.sin(rotationRadians) + deltaY * Math.cos(rotationRadians),
    ];
  });

  function signedArea(a, b, c) {
    return (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
  }

  const pixelBuffer = Buffer.alloc(iconSize * iconSize * 4);
  for (let pixelY = 0; pixelY < iconSize; pixelY++) {
    for (let pixelX = 0; pixelX < iconSize; pixelX++) {
      const samplePoint = [pixelX + 0.5, pixelY + 0.5];
      const d1 = signedArea(vertices[0], vertices[1], samplePoint);
      const d2 = signedArea(vertices[1], vertices[2], samplePoint);
      const d3 = signedArea(vertices[2], vertices[0], samplePoint);
      const hasNegative = d1 < 0 || d2 < 0 || d3 < 0;
      const hasPositive = d1 > 0 || d2 > 0 || d3 > 0;
      const isInsideTriangle = !(hasNegative && hasPositive);

      if (isInsideTriangle) {
        const offset = (pixelY * iconSize + pixelX) * 4;
        pixelBuffer[offset + 0] = 0x81; // B — Teachy green #16B981
        pixelBuffer[offset + 1] = 0xb9; // G
        pixelBuffer[offset + 2] = 0x16; // R
        pixelBuffer[offset + 3] = 0xff; // A
      }
    }
  }

  return nativeImage.createFromBitmap(pixelBuffer, { width: iconSize, height: iconSize });
}

/**
 * Tray presence — the Windows stand-in for the macOS menu-bar status item.
 * The icon is drawn at runtime as the Teachy triangle so there is no asset
 * pipeline to keep in sync.
 */
function createTrayIcon() {
  trayIcon = new Tray(buildTeachyTrayImage());
  trayIcon.setToolTip(
    process.platform === 'darwin'
      ? 'Teachy — Ctrl+Option+Space to talk (or type in Ask)'
      : 'Teachy — hold Ctrl+Alt to talk',
  );

  trayIcon.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Teachy', click: () => notchWindow?.webContents.send('notch:open') },
      { type: 'separator' },
      { label: 'Quit Teachy', click: () => app.quit() },
    ]),
  );

  trayIcon.on('click', () => notchWindow?.webContents.send('notch:open'));
}

const NOTCH_WINDOW_WIDTH = 640;
const NOTCH_WINDOW_HEIGHT = 400; // open height plus room for the shadow

/**
 * Keeps a panel visible over another app's fullscreen Space.
 *
 * `setAlwaysOnTop(true, 'screen-saver')` is not enough on its own. Since macOS
 * 10.14 a window may only float above someone else's fullscreen window when it
 * joins every Space AND declares itself fullscreen-auxiliary — otherwise the
 * system keeps it on the desktop Space and the fullscreen app covers it
 * completely. Teachy was simply not there for anyone working fullscreen, which
 * on a laptop is most people most of the time: no notch, no companion cursor,
 * no way to tell the app apart from one that had crashed.
 *
 * The paired half of this is the accessory activation policy set at startup —
 * the same macOS release also refuses to float windows out of a process that
 * owns a Dock icon. Neither piece works without the other.
 *
 * Deliberately not passing `skipTransformProcessType`: letting Electron run its
 * transform also sets `canHide: NO`, which stops another app's "Hide Others"
 * from taking the notch away. The transform itself is a no-op here because the
 * process is already accessory.
 *
 * No-op off macOS — `setVisibleOnAllWorkspaces` does nothing on Windows, where
 * the shell is already an LSUIElement tray app.
 */
function keepVisibleOverFullscreenApps(browserWindow) {
  if (process.platform !== 'darwin') {
    return;
  }
  browserWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
}

/**
 * Full-screen, transparent, permanently click-through overlay that hosts the
 * companion cursor, its response bubble, and the pointing animation — the
 * Electron equivalent of the macOS OverlayWindow NSPanel.
 */
function createOverlayWindow() {
  const bounds = virtualScreenBounds();
  overlayOrigin = { x: bounds.x, y: bounds.y };

  overlayWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // The overlay must never intercept a click — it is pure decoration.
  overlayWindow.setIgnoreMouseEvents(true, { forward: true });
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  // Pointing at something the learner is doing fullscreen is the case that
  // matters most, so the companion has to reach there too.
  keepVisibleOverFullscreenApps(overlayWindow);

  const developmentServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (developmentServerUrl) {
    overlayWindow.loadURL(`${developmentServerUrl}?window=overlay`);
  } else {
    overlayWindow.loadFile(rendererEntryFile(), {
      query: { window: 'overlay' },
    });
  }

  overlayWindow.once('ready-to-show', () => {
    overlayWindow.showInactive();
    startCursorPolling();
  });

  // Hot-plug / resolution changes: rebuild the virtual desktop cover.
  screen.on('display-added', applyOverlayBounds);
  screen.on('display-removed', applyOverlayBounds);
  screen.on('display-metrics-changed', applyOverlayBounds);
}

/**
 * Pushes the global cursor position to the overlay so the companion can trail
 * it. Only the main process can read the cursor outside its own windows.
 */
function startCursorPolling() {
  if (cursorPollTimer) {
    return;
  }
  cursorPollTimer = setInterval(() => {
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      return;
    }
    const cursorPoint = screen.getCursorScreenPoint();
    overlayWindow.webContents.send('overlay:cursor', {
      x: cursorPoint.x - overlayOrigin.x,
      y: cursorPoint.y - overlayOrigin.y,
    });
  }, 16); // ~60fps
}

function createNotchWindow() {
  const primaryDisplay = screen.getPrimaryDisplay();
  const { x: workAreaX, y: workAreaY, width: workAreaWidth } = primaryDisplay.workArea;

  notchWindow = new BrowserWindow({
    width: NOTCH_WINDOW_WIDTH,
    height: NOTCH_WINDOW_HEIGHT,
    x: Math.round(workAreaX + (workAreaWidth - NOTCH_WINDOW_WIDTH) / 2),
    y: workAreaY,
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  notchWindow.setAlwaysOnTop(true, 'screen-saver');
  keepVisibleOverFullscreenApps(notchWindow);

  /**
   * Start click-through, exactly as the overlay does.
   *
   * A transparent window still swallows clicks over its transparent pixels, and
   * this one is 640x400 parked at the top-centre of the screen while the notch
   * inside it is 185x36. Without this the app opened as an invisible slab across
   * the top of the display: the browser toolbar under it stopped responding and
   * there was nothing on screen to explain why. The renderer hands interactivity
   * back on `notch:set-interactive` the moment the pointer is genuinely over
   * notch chrome — `forward: true` is what keeps those hover events arriving
   * while we are ignoring clicks.
   */
  notchWindow.setIgnoreMouseEvents(true, { forward: true });

  const developmentServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (developmentServerUrl) {
    notchWindow.loadURL(developmentServerUrl);
  } else {
    notchWindow.loadFile(rendererEntryFile());
  }

  notchWindow.once('ready-to-show', () => {
    notchWindow.showInactive(); // appear without stealing focus
  });
}

/**
 * The renderer reports whether the pointer is over real notch chrome. When it
 * is not, the window goes click-through so the desktop underneath stays usable.
 */
ipcMain.on('notch:set-interactive', (_event, isInteractive) => {
  if (notchWindow) {
    notchWindow.setIgnoreMouseEvents(!isInteractive, { forward: true });
  }
});

/**
 * Renderer -> sidecar passthrough. The renderer names a command; the main
 * process forwards it. Errors come back as rejected promises the UI can show.
 */
ipcMain.handle('sidecar:send', async (_event, command, args) => {
  // Handled here rather than in macHost/the C# sidecar so there is exactly one
  // implementation for both platforms — launching an app is something Electron
  // can do everywhere, and a second copy is how the desktop trees drifted before.
  if (command === 'open-app') {
    return openApp((args ?? {}).app);
  }
  if (command === 'list-apps') {
    return availableAppIds();
  }
  return sidecar.send(command, args ?? {});
});

/**
 * Clipboard read for key setup.
 *
 * Ctrl+V into a frameless, non-activating window is genuinely awkward — the
 * window does not take focus the way a normal one does — so the flow offers the
 * key it just told the learner to copy. Read-only, and only when the renderer
 * asks: nothing here lets it poll the clipboard in the background.
 */
ipcMain.handle('clipboard:read-text', () => clipboard.readText());

// Borrowed-subscription brain (Claude Pro / ChatGPT via ACP). Same channels on
// both platforms — everything OS-specific is resolved inside main/acp/.
registerAcpHandlers(ipcMain, () => BrowserWindow.getAllWindows());

/**
 * Local event log. Fire-and-forget by design: the renderer sends and never
 * waits, because nothing a learner is doing should ever be slowed down or
 * broken by measurement. The sink drops anything outside its allow-list, so a
 * careless caller cannot leak screen content or learner speech into it.
 */
ipcMain.on('telemetry:record', (_event, eventName, fields) => {
  recordEvent(eventName, fields);
});

/**
 * Manual notch dragging. `-webkit-app-region: drag` would be simpler but it
 * swallows mouse events on the dragged element, which breaks hover-to-open —
 * so the renderer tracks the pointer and reports deltas instead.
 */
ipcMain.on('notch:move-by', (_event, delta) => {
  if (!notchWindow || notchWindow.isDestroyed()) {
    return;
  }
  const [currentX, currentY] = notchWindow.getPosition();
  notchWindow.setPosition(Math.round(currentX + delta.dx), Math.round(currentY + delta.dy));
});

ipcMain.handle('notch:get-position', () => {
  if (!notchWindow || notchWindow.isDestroyed()) {
    return { x: 0, y: 0 };
  }
  const [x, y] = notchWindow.getPosition();
  return { x, y };
});

/** Applies a placement preset by moving the window to that screen edge. */
ipcMain.on('notch:apply-placement', (_event, placement) => {
  if (!notchWindow || notchWindow.isDestroyed()) {
    return;
  }
  const { workArea } = screen.getPrimaryDisplay();
  const [windowWidth] = notchWindow.getSize();

  let targetX = workArea.x + Math.round((workArea.width - windowWidth) / 2);
  if (placement === 'TopLeft') {
    targetX = workArea.x;
  } else if (placement === 'TopRight') {
    targetX = workArea.x + workArea.width - windowWidth;
  }
  notchWindow.setPosition(targetX, workArea.y);
});

/** Forwards a sidecar event to the renderer so the UI can react to it. */
function forwardSidecarEventToRenderer(eventName) {
  sidecar.on(eventName, (payload) => {
    notchWindow?.webContents.send(`sidecar:${eventName}`, payload);
  });
}

/**
 * Overlay control, driven by the notch window's companion loop. Screen points
 * arrive in PHYSICAL pixels (that is what the C# capture and UI Automation
 * report), so convert to the DIP space Electron windows live in.
 */
ipcMain.on('overlay:command', (_event, command) => {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    return;
  }

  if (command.type === 'point-at' && command.point) {
    const overlayPoint = physicalPointToOverlayDip(command.point.x, command.point.y);
    overlayWindow.webContents.send('overlay:point-at', {
      x: overlayPoint.x,
      y: overlayPoint.y,
      label: command.label ?? null,
    });
    return;
  }

  overlayWindow.webContents.send('overlay:state', command);
});

// Edition identity has to be set before any window or tray exists — it drives the
// name macOS shows in the menu bar and the Windows taskbar grouping id, and it is
// what lets B2C and B2B sit on one machine without colliding.
app.setName(edition.productName);
if (process.platform === 'win32') {
  app.setAppUserModelId(edition.appId);
}

app.whenReady().then(async () => {
  /**
   * Teachy is a menu-bar app, not a windowed one — the same shape the Windows
   * shell states outright ("LSUIElement menu-bar app. No main window; a tray
   * icon toggles the panel."). The Mac build had drifted into being an ordinary
   * foreground app with a Dock icon that opens nothing.
   *
   * Beyond matching intent, this is load-bearing: macOS will not let a window
   * float over another app's fullscreen Space while its process owns a Dock
   * icon, so `keepVisibleOverFullscreenApps` does nothing without it.
   *
   * Visible cost: no Teachy icon in the Dock. The tray icon is the way in, and
   * Cmd+Tab no longer reaches Teachy — neither did anything, since there is no
   * main window to switch to.
   */
  if (process.platform === 'darwin') {
    app.setActivationPolicy('accessory');
  }

  sidecar.start();
  for (const eventName of ['ready', 'ptt-pressed', 'ptt-released', 'ptt-error', 'transcript']) {
    forwardSidecarEventToRenderer(eventName);
  }
  createNotchWindow();
  createOverlayWindow();
  createTrayIcon();

  // One-shot CI/agent smoke: capture a frame, log size, quit.
  if (process.env.TEACHY_MAC_SMOKE === '1') {
    try {
      const shot = await sidecar.send('capture-screen', {});
      const jpegLength =
        typeof shot?.jpegBase64 === 'string' ? shot.jpegBase64.length : 0;
      console.log(
        `[smoke] capture-screen ok width=${shot?.width ?? '?'} height=${shot?.height ?? '?'} b64=${jpegLength}`,
      );
      console.log('TEACHY_MAC_SMOKE_PASS');
      app.quit();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[smoke] capture-screen failed', message);
      // "Failed to get sources" is Electron's own wording when macOS denies the
      // permission; kept here as a backstop in case it surfaces from a path that
      // hasn't been wrapped.
      if (/Screen Recording|No screen sources|Failed to get sources/i.test(message)) {
        console.log('TEACHY_MAC_SMOKE_NEED_PERMISSION');
        app.exit(2);
        return;
      }
      app.exit(1);
    }
  }
});

app.on('before-quit', () => {
  if (cursorPollTimer) {
    clearInterval(cursorPollTimer);
    cursorPollTimer = null;
  }
  sidecar.stop();
  // Otherwise the adapter's node process outlives Teachy.
  acpBrain.teardown();
});

app.on('window-all-closed', () => {
  app.quit();
});

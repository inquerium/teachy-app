const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { app, desktopCapturer, screen, shell, globalShortcut, clipboard } = require('electron');

/**
 * In-process macOS stand-in for Teachy.Sidecar.exe.
 *
 * Same command + event surface the Windows C# sidecar speaks, so the React
 * renderer stays identical. Capture uses Electron desktopCapturer; config and
 * progress live under ~/.teachy/; speech uses `say`; push-to-talk is a
 * Ctrl+Option toggle (hold-to-talk needs a native hook — typed Ask still works).
 */

function teachyHomeDirectory() {
  return process.env.TEACHY_HOME || path.join(os.homedir(), '.teachy');
}

function ensureTeachyHome() {
  fs.mkdirSync(teachyHomeDirectory(), { recursive: true });
}

function configFilePath() {
  return path.join(teachyHomeDirectory(), 'mac-desktop-config.json');
}

function progressFilePath() {
  return path.join(teachyHomeDirectory(), 'mac-learner.json');
}

function agentStateFilePath() {
  return path.join(teachyHomeDirectory(), 'mac-agent-state.json');
}

function loadJsonFile(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (loadError) {
    console.error('[mac-host] failed to load', filePath, loadError.message);
  }
  return fallback;
}

function saveJsonFileAtomic(filePath, value) {
  ensureTeachyHome();
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(value, null, 2));
  fs.renameSync(temporaryPath, filePath);
}

class MacSidecarHost {
  constructor() {
    this.eventListeners = new Map();
    this.isShuttingDown = false;
    this.isPushToTalkLatched = false;
    this.configuration = loadJsonFile(configFilePath(), {
      openRouterApiKey: '',
      chatModel: 'google/gemini-2.5-flash',
      showTeachyCursor: true,
      notchPlacement: 'TopCenter',
    });
    this.learnerProgress = loadJsonFile(progressFilePath(), {
      courses: {},
      skillNodes: [],
      portfolio: [],
    });
    this.agentState = loadJsonFile(agentStateFilePath(), {
      askPath: null,
      plan: null,
      conversation: [],
      memoryLog: [],
      updatedAt: new Date(0).toISOString(),
    });
  }

  start() {
    this.isShuttingDown = false;
    this.installPushToTalkShortcut();
    this.emit('ready', { hasApiKey: Boolean(this.configuration.openRouterApiKey) });
    console.log('[mac-host] ready — React Teachy on macOS');
  }

  stop() {
    this.isShuttingDown = true;
    try {
      globalShortcut.unregisterAll();
    } catch {
      // ignore
    }
  }

  on(eventName, listener) {
    if (!this.eventListeners.has(eventName)) {
      this.eventListeners.set(eventName, new Set());
    }
    this.eventListeners.get(eventName).add(listener);
  }

  emit(eventName, payload = {}) {
    const listeners = this.eventListeners.get(eventName);
    if (!listeners) {
      return;
    }
    for (const listener of listeners) {
      listener(payload);
    }
  }

  /**
   * Toggle PTT on Ctrl+Option+Space. True hold-to-talk needs a CGEvent hook;
   * this gets voice/coach testing unblocked and matches the tray hint closely.
   * Typed Ask in Settings still works without any of this.
   */
  installPushToTalkShortcut() {
    const shortcut = 'Control+Alt+Space';
    try {
      globalShortcut.unregister(shortcut);
    } catch {
      // ignore
    }

    const registered = globalShortcut.register(shortcut, () => {
      if (this.isPushToTalkLatched) {
        this.releasePushToTalk();
      } else {
        this.pressPushToTalk();
      }
    });

    if (!registered) {
      console.error('[mac-host] could not register', shortcut);
      this.emit('ptt-error', {
        message: 'Could not register Ctrl+Option+Space for push-to-talk. Use Ask Teachy to type instead.',
      });
    }
  }

  pressPushToTalk() {
    this.isPushToTalkLatched = true;
    this.emit('ptt-pressed', {});
  }

  releasePushToTalk() {
    this.isPushToTalkLatched = false;
    this.emit('ptt-released', {});
    // Mic transcription lands later — for now tell the learner to type,
    // unless the clipboard looks like they already wrote the question.
    const clipboardText = clipboard.readText().trim();
    if (clipboardText.length >= 3 && clipboardText.length < 500 && !clipboardText.includes('\n')) {
      this.emit('transcript', { ok: true, text: clipboardText, message: null });
      return;
    }
    this.emit('transcript', {
      ok: false,
      text: '',
      message:
        'Voice on Mac Electron is still landing — type in Ask Teachy, or copy a short question and press Ctrl+Option+Space again.',
    });
  }

  async send(command, args = {}) {
    if (this.isShuttingDown) {
      throw new Error('Teachy background service is not running.');
    }
    return this.executeCommand(command, args);
  }

  async executeCommand(commandName, commandArguments) {
    switch (commandName) {
      case 'capture-screen':
        return this.captureScreen(Boolean(commandArguments.includeElements ?? true));

      case 'inspect-elements':
        return [];

      case 'click-element':
        // No AX tree on Mac host yet — fall through to point click if coords given.
        if (commandArguments.x != null && commandArguments.y != null) {
          await this.clickAtPoint(Number(commandArguments.x), Number(commandArguments.y));
          return true;
        }
        console.warn('[mac-host] click-element needs Accessibility AX ids — use click-point');
        return true;

      case 'click-point':
        await this.clickAtPoint(Number(commandArguments.x), Number(commandArguments.y));
        return true;

      case 'type-text':
        await this.typeTextViaSystemEvents(String(commandArguments.text ?? ''));
        return true;

      case 'press-key':
        await this.pressKeyViaSystemEvents(String(commandArguments.key ?? ''));
        return true;

      case 'scroll':
        await this.scrollViaSystemEvents(Number(commandArguments.notches ?? -3));
        return true;

      case 'get-agent-state':
        return this.agentState;

      case 'set-agent-state': {
        this.agentState = {
          askPath: commandArguments.askPath ?? null,
          plan: commandArguments.plan ?? null,
          conversation: Array.isArray(commandArguments.conversation)
            ? commandArguments.conversation.slice(-40)
            : [],
          memoryLog: Array.isArray(commandArguments.memoryLog)
            ? commandArguments.memoryLog.slice(-80)
            : [],
          updatedAt: new Date().toISOString(),
        };
        this.saveAgentState();
        return true;
      }

      case 'append-memory': {
        const entry = {
          at: new Date().toISOString(),
          kind: String(commandArguments.kind ?? 'turn'),
          text: String(commandArguments.text ?? '').slice(0, 280),
          toolId: commandArguments.toolId ?? null,
        };
        this.agentState.memoryLog = [...(this.agentState.memoryLog ?? []), entry].slice(-80);
        this.agentState.updatedAt = entry.at;
        this.saveAgentState();
        return entry;
      }

      case 'speak':
        this.speak(String(commandArguments.text ?? ''));
        return true;

      case 'stop-speaking':
        spawn('killall', ['say'], { stdio: 'ignore' });
        return true;

      case 'get-config':
        return {
          hasApiKey: Boolean(this.configuration.openRouterApiKey),
          chatModel: this.configuration.chatModel,
          showTeachyCursor: this.configuration.showTeachyCursor !== false,
          notchPlacement: this.configuration.notchPlacement || 'TopCenter',
        };

      case 'get-api-key':
        return this.configuration.openRouterApiKey || null;

      case 'set-api-key':
        this.configuration.openRouterApiKey = String(commandArguments.key ?? '');
        this.saveConfiguration();
        return true;

      case 'set-config':
        if (commandArguments.chatModel != null) {
          this.configuration.chatModel = String(commandArguments.chatModel);
        }
        if (commandArguments.showTeachyCursor != null) {
          this.configuration.showTeachyCursor = Boolean(commandArguments.showTeachyCursor);
        }
        if (commandArguments.notchPlacement != null) {
          this.configuration.notchPlacement = String(commandArguments.notchPlacement);
        }
        this.saveConfiguration();
        return true;

      case 'open-url': {
        const requestedUrl = String(commandArguments.url ?? '');
        const parsedUrl = new URL(requestedUrl);
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          throw new Error(`Refused to open "${requestedUrl}" — only http/https URLs are allowed.`);
        }
        await shell.openExternal(parsedUrl.toString());
        return true;
      }

      case 'get-progress':
        return this.buildProgressObject();

      case 'get-learner-model':
        return {
          skillNodes: this.learnerProgress.skillNodes ?? [],
          portfolio: this.learnerProgress.portfolio ?? [],
        };

      case 'record-goal-completed':
        this.recordGoalCompleted(
          String(commandArguments.courseId ?? ''),
          Number(commandArguments.completedGoals ?? 0),
          Number(commandArguments.totalGoals ?? 0),
          commandArguments.courseTitle ? String(commandArguments.courseTitle) : null,
        );
        return true;

      case 'get-screen-info': {
        const primaryDisplay = screen.getPrimaryDisplay();
        return {
          width: primaryDisplay.size.width * primaryDisplay.scaleFactor,
          height: primaryDisplay.size.height * primaryDisplay.scaleFactor,
        };
      }

      case 'quit':
        app.quit();
        return true;

      default:
        throw new Error(`Unknown command "${commandName}".`);
    }
  }

  saveConfiguration() {
    saveJsonFileAtomic(configFilePath(), this.configuration);
  }

  saveProgress() {
    saveJsonFileAtomic(progressFilePath(), this.learnerProgress);
  }

  buildProgressObject() {
    const progressObject = {};
    for (const [courseId, courseProgress] of Object.entries(this.learnerProgress.courses ?? {})) {
      progressObject[courseId] = {
        completedGoals: courseProgress.completedGoals,
        totalGoals: courseProgress.totalGoals,
        completed: courseProgress.completed,
        lastActivityUtc: courseProgress.lastActivityUtc,
      };
    }
    return progressObject;
  }

  recordGoalCompleted(courseId, completedGoals, totalGoals, courseTitle) {
    if (!courseId) {
      return;
    }
    const existing = this.learnerProgress.courses[courseId];
    const completedGoalCount = Math.max(completedGoals, existing?.completedGoals ?? 0);
    const isCourseCompleted =
      Boolean(existing?.completed) || (totalGoals > 0 && completedGoalCount >= totalGoals);
    const lastActivityUtc = new Date().toISOString();

    this.learnerProgress.courses[courseId] = {
      completedGoals: completedGoalCount,
      totalGoals,
      completed: isCourseCompleted,
      lastActivityUtc,
    };

    const skillId = `course:${courseId}`;
    const proficiency = isCourseCompleted
      ? 'proficient'
      : completedGoalCount >= Math.max(1, totalGoals) / 2
        ? 'developing'
        : 'learning';
    const existingSkill = (this.learnerProgress.skillNodes ?? []).find((node) => node.id === skillId);
    if (!existingSkill) {
      this.learnerProgress.skillNodes = this.learnerProgress.skillNodes ?? [];
      this.learnerProgress.skillNodes.push({
        id: skillId,
        skillName: courseTitle || courseId,
        domain: courseId,
        proficiencyLevel: proficiency,
        completedGoals: completedGoalCount,
        totalGoals,
        lastPracticedUtc: lastActivityUtc,
        firstLearnedUtc: lastActivityUtc,
      });
    } else {
      existingSkill.skillName = courseTitle || existingSkill.skillName;
      existingSkill.completedGoals = Math.max(existingSkill.completedGoals, completedGoalCount);
      existingSkill.totalGoals = totalGoals;
      existingSkill.lastPracticedUtc = lastActivityUtc;
      if (proficiencyRank(proficiency) > proficiencyRank(existingSkill.proficiencyLevel)) {
        existingSkill.proficiencyLevel = proficiency;
      }
    }

    if (isCourseCompleted) {
      this.learnerProgress.portfolio = this.learnerProgress.portfolio ?? [];
      if (!this.learnerProgress.portfolio.some((item) => item.courseId === courseId)) {
        this.learnerProgress.portfolio.push({
          courseId,
          title: courseTitle || courseId,
          completedUtc: lastActivityUtc,
        });
      }
    }

    this.saveProgress();
  }

  speak(text) {
    const trimmed = text.trim();
    if (!trimmed) {
      return;
    }
    spawn('killall', ['say'], { stdio: 'ignore' });
    spawn('say', [trimmed], { stdio: 'ignore' });
  }

  saveAgentState() {
    saveJsonFileAtomic(agentStateFilePath(), this.agentState);
  }

  /**
   * Best-effort Mac "hands" via System Events. Requires Accessibility permission
   * for Electron/Teachy — same bar OpenClaw needs for desktop control.
   */
  runOsascript(source) {
    return new Promise((resolve, reject) => {
      const child = spawn('osascript', ['-e', source], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });
      child.on('close', (code) => {
        if (code === 0) {
          resolve(true);
          return;
        }
        reject(
          new Error(
            stderr.trim() ||
              'macOS Accessibility blocked the action. Enable Teachy/Electron under Privacy → Accessibility.',
          ),
        );
      });
    });
  }

  async clickAtPoint(x, y) {
    const safeX = Math.round(Number(x));
    const safeY = Math.round(Number(y));
    if (!Number.isFinite(safeX) || !Number.isFinite(safeY)) {
      throw new Error('click-point needs numeric x and y.');
    }
    await this.runOsascript(`tell application "System Events" to click at {${safeX}, ${safeY}}`);
  }

  async typeTextViaSystemEvents(text) {
    const escaped = String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    await this.runOsascript(`tell application "System Events" to keystroke "${escaped}"`);
  }

  async pressKeyViaSystemEvents(keyName) {
    const keyMap = {
      enter: 36,
      return: 36,
      tab: 48,
      escape: 53,
      esc: 53,
      backspace: 51,
      delete: 51,
      space: 49,
      up: 126,
      down: 125,
      left: 123,
      right: 124,
      home: 115,
      end: 119,
    };
    const code = keyMap[String(keyName).toLowerCase()];
    if (code == null) {
      throw new Error(`Unsupported key "${keyName}".`);
    }
    await this.runOsascript(`tell application "System Events" to key code ${code}`);
  }

  async scrollViaSystemEvents(notches) {
    const amount = Math.round(Number(notches) || -3);
    // System Events scroll: positive is up.
    await this.runOsascript(
      `tell application "System Events" to scroll area 1 of window 1 of (first process whose frontmost is true)`,
    ).catch(async () => {
      // Fallback: arrow keys
      const key = amount > 0 ? 126 : 125;
      const times = Math.min(8, Math.abs(amount));
      for (let index = 0; index < times; index++) {
        await this.runOsascript(`tell application "System Events" to key code ${key}`);
      }
    });
  }

  async captureScreen(_includeElements) {
    const primaryDisplay = screen.getPrimaryDisplay();
    const width = Math.round(primaryDisplay.size.width * primaryDisplay.scaleFactor);
    const height = Math.round(primaryDisplay.size.height * primaryDisplay.scaleFactor);

    // Without Screen Recording permission macOS does not hand back an empty list —
    // Electron throws "Failed to get sources." So the empty-list branch below never
    // fires on the case it was written for, and that raw string is what a first-run
    // learner sees. Both paths now produce the one message that says what to do.
    let sources;
    try {
      sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width, height },
      });
    } catch (captureError) {
      throw new Error(
        'No screen sources available. Grant Screen Recording permission to Teachy in ' +
          'System Settings → Privacy & Security → Screen Recording, then reopen Teachy.',
      );
    }

    if (sources.length === 0) {
      throw new Error(
        'No screen sources available. Grant Screen Recording permission to Teachy in ' +
          'System Settings → Privacy & Security → Screen Recording, then reopen Teachy.',
      );
    }

    // Prefer the primary display source when Electron labels it.
    const primarySource =
      sources.find((source) => source.display_id === String(primaryDisplay.id)) ?? sources[0];

    const jpegBuffer = primarySource.thumbnail.toJPEG(72);
    return {
      jpegBase64: jpegBuffer.toString('base64'),
      width,
      height,
      circledGridCells: [],
      elements: null,
    };
  }
}

function proficiencyRank(level) {
  if (level === 'proficient') return 3;
  if (level === 'developing') return 2;
  return 1;
}

module.exports = { MacSidecarHost };

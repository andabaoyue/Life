const fs = require('fs');
const path = require('path');
const secureCreds = require('./secure-credentials');
const { writeFileAtomic } = require('./atomic');
const { isLocalHost } = require('./provider-policy');

const TTS_CREDENTIAL_REF = 'cred:tts_api_key';
const TTS_CFG_FILE = 'tts-config.json';
const TTS_MODES = new Set(['off', 'cloud', 'local', 'browser']);
const TTS_PROVIDERS = new Set(['openai', 'bailian']);

function getUrlOrigin(raw) {
  try { return typeof raw === 'string' && raw.trim() ? new URL(raw.trim()).origin : ''; } catch { return ''; }
}

function defaultConfig() {
  return {
    mode: 'off',
    provider: 'openai',
    // mode === 'off' 时 autoSpeak 一律无效（绝不触发浏览器兜底朗读），仅作切到 cloud/local/browser 后的默认自动朗读开关
    autoSpeak: true,
    endpoint: '',
    model: '',
    voice: '',
    speed: 1.0,
    responseFormat: 'mp3',
    browserVoice: '',
    browserRate: 1.0,
    browserPitch: 1.0
  };
}

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeConfig(raw) {
  const def = defaultConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return def;
  const mode = typeof raw.mode === 'string' && TTS_MODES.has(raw.mode.trim()) ? raw.mode.trim() : def.mode;
  const rawProvider = typeof raw.provider === 'string' ? raw.provider.trim().toLowerCase() : '';
  const provider = TTS_PROVIDERS.has(rawProvider) ? rawProvider : def.provider;
  return {
    mode,
    provider,
    autoSpeak: raw.autoSpeak === undefined ? def.autoSpeak : Boolean(raw.autoSpeak),
    endpoint: typeof raw.endpoint === 'string' ? raw.endpoint.trim() : def.endpoint,
    model: typeof raw.model === 'string' ? raw.model.trim() : def.model,
    voice: typeof raw.voice === 'string' ? raw.voice.trim() : def.voice,
    speed: clampNum(raw.speed, 0.25, 4.0, def.speed),
    responseFormat: typeof raw.responseFormat === 'string' && raw.responseFormat.trim()
      ? raw.responseFormat.trim().toLowerCase()
      : def.responseFormat,
    browserVoice: typeof raw.browserVoice === 'string' ? raw.browserVoice.trim() : def.browserVoice,
    browserRate: clampNum(raw.browserRate, 0.25, 4.0, def.browserRate),
    browserPitch: clampNum(raw.browserPitch, 0, 2.0, def.browserPitch)
  };
}

/**
 * TTS 语音输出配置、加密凭据与二进制合成 IPC 注册器（v2.2.3-a 第 2 步）。
 * 全部通道经注入的 ipcGuard 注册，绝不绕过守卫直接调 ipcMain。
 */
function registerTtsIpc(ipcGuard, ctx) {
  const { app, getSS, broadcastToWindows } = ctx;
  const activeControllers = new Set();

  function readTtsConfig() {
    try {
      const p = path.join(app.getPath('userData'), TTS_CFG_FILE);
      if (!fs.existsSync(p)) return defaultConfig();
      const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
      return normalizeConfig(raw);
    } catch {
      return defaultConfig();
    }
  }

  function writeTtsConfig(patch) {
    const dir = app.getPath('userData');
    const cur = readTtsConfig();
    const merged = {
      ...cur,
      ...(patch && typeof patch === 'object' ? patch : {})
    };
    const next = normalizeConfig(merged);
    try {
      writeFileAtomic(path.join(dir, TTS_CFG_FILE), JSON.stringify(next, null, 2) + '\n');
      return next;
    } catch {
      return null;
    }
  }

  function readTtsSecret() {
    try {
      return secureCreds.getCredential(TTS_CREDENTIAL_REF, { dir: app.getPath('userData'), getSS });
    } catch {
      return null;
    }
  }

  ipcGuard.handle('tts:get-config', () => {
    const c = readTtsConfig();
    let desc = { present: false, encrypted: false };
    try {
      desc = secureCreds.describeCredential(TTS_CREDENTIAL_REF, { dir: app.getPath('userData'), getSS });
    } catch { /* 读不到就是没有，不抛 */ }
    return {
      ok: true,
      ...c,
      hasKey: desc.present === true,
      encrypted: desc.encrypted === true
    };
  });

  ipcGuard.handle('tts:set-config', (e, opts = {}) => {
    const safeOpts = (opts && typeof opts === 'object' && !Array.isArray(opts)) ? opts : {};
    const cur = readTtsConfig();

    let nextMode = cur.mode;
    if (safeOpts.mode !== undefined) {
      const m = typeof safeOpts.mode === 'string' ? safeOpts.mode.trim() : '';
      if (!TTS_MODES.has(m)) {
        return { ok: false, errorType: 'bad_mode', error: '未知 TTS 模式' };
      }
      nextMode = m;
    }

    let nextProvider = cur.provider;
    if (safeOpts.provider !== undefined) {
      const p = typeof safeOpts.provider === 'string' ? safeOpts.provider.trim().toLowerCase() : '';
      if (!TTS_PROVIDERS.has(p)) {
        return { ok: false, errorType: 'bad_provider', error: '未知 TTS 服务商类型' };
      }
      nextProvider = p;
    }

    const patch = {
      mode: nextMode,
      provider: nextProvider,
      autoSpeak: safeOpts.autoSpeak !== undefined ? Boolean(safeOpts.autoSpeak) : cur.autoSpeak,
      endpoint: typeof safeOpts.endpoint === 'string' ? safeOpts.endpoint.trim() : cur.endpoint,
      model: typeof safeOpts.model === 'string' ? safeOpts.model.trim() : cur.model,
      voice: typeof safeOpts.voice === 'string' ? safeOpts.voice.trim() : cur.voice,
      speed: safeOpts.speed !== undefined ? safeOpts.speed : cur.speed,
      responseFormat: typeof safeOpts.responseFormat === 'string' ? safeOpts.responseFormat.trim().toLowerCase() : cur.responseFormat,
      browserVoice: typeof safeOpts.browserVoice === 'string' ? safeOpts.browserVoice.trim() : cur.browserVoice,
      browserRate: safeOpts.browserRate !== undefined ? safeOpts.browserRate : cur.browserRate,
      browserPitch: safeOpts.browserPitch !== undefined ? safeOpts.browserPitch : cur.browserPitch
    };

    if ((nextMode === 'cloud' || nextMode === 'local') && patch.endpoint) {
      let hostLocal = false;
      try { hostLocal = isLocalHost(new URL(patch.endpoint).hostname); } catch {}
      const isBailian = patch.provider === 'bailian';
      const v = require('./tts-transport').validateConfig({
        provider: patch.provider,
        endpoint: patch.endpoint,
        // 百炼永远需要密钥；此处保存口只校验端点/格式等静态合法性，真正合成时再取磁盘密钥
        apiKey: (!isBailian && hostLocal) ? '' : 'v',
        model: patch.model || 'v',
        voice: patch.voice || 'v',
        speed: patch.speed,
        responseFormat: patch.responseFormat
      });
      if (!v.ok) {
        return { ok: false, errorType: v.errorType, error: v.detail || v.errorType };
      }
    }

    const prevOrigin = getUrlOrigin(cur.endpoint);
    const saved = writeTtsConfig(patch);
    if (!saved) return { ok: false, errorType: 'config_write_failed' };

    const hasNewCred = typeof safeOpts.credential === 'string' && safeOpts.credential.trim().length > 0;
    if (prevOrigin && prevOrigin !== getUrlOrigin(saved.endpoint) && !hasNewCred) {
      try { secureCreds.deleteCredential(TTS_CREDENTIAL_REF, { dir: app.getPath('userData'), getSS }); } catch {}
    }

    let encrypted = null;
    if (hasNewCred) {
      const w = secureCreds.setCredential(TTS_CREDENTIAL_REF, safeOpts.credential.trim(), {
        dir: app.getPath('userData'), getSS
      });
      if (!w.ok) return { ok: false, error: 'CREDENTIAL_WRITE_FAILED: ' + (w.error || '') };
      encrypted = w.encrypted === true;
    }

    const turnedOff = saved.mode === 'off' || (cur.autoSpeak !== false && saved.autoSpeak === false);
    if (turnedOff) {
      for (const ctrl of activeControllers) {
        try { ctrl.abort(); } catch {}
      }
      activeControllers.clear();
      if (typeof broadcastToWindows === 'function') {
        const stopReason = saved.mode === 'off' ? 'mode_off' : 'autospeak_off';
        try { broadcastToWindows('tts-stop', { reason: stopReason }); } catch {}
      }
    }

    if (typeof broadcastToWindows === 'function') {
      try { broadcastToWindows('tts-config-changed', { mode: saved.mode, autoSpeak: saved.autoSpeak }); } catch {}
    }

    return { ok: true, config: saved, encrypted };
  });

  ipcGuard.handle('tts:clear-key', () => {
    try {
      const r = secureCreds.deleteCredential(TTS_CREDENTIAL_REF, { dir: app.getPath('userData'), getSS });
      return { ok: true, deleted: r && r.deleted !== false };
    } catch {
      return { ok: false, error: 'CREDENTIAL_DELETE_FAILED' };
    }
  });

  ipcGuard.handle('tts:synthesize', async (e, opts = {}) => {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) return { ok: false, errorType: 'invalid_input' };
    const c = readTtsConfig();
    if (c.mode !== 'cloud' && c.mode !== 'local') {
      return { ok: false, errorType: 'not_configured' };
    }
    const secret = readTtsSecret() || '';

    let ttsMod;
    try {
      ttsMod = require('./tts-transport');
    } catch {
      return { ok: false, errorType: 'transport_unavailable' };
    }

    // 只取渲染层传入的待合成文本，端点与凭据严格取自磁盘存储（防 SSRF / 凭据外送）
    const ctrl = new AbortController();
    activeControllers.add(ctrl);
    try {
      const r = await ttsMod.synthesize({
        text: typeof opts.text === 'string' ? opts.text : '',
        signal: ctrl.signal,
        cfg: {
          provider: c.provider,
          endpoint: c.endpoint,
          apiKey: secret,
          model: c.model,
          voice: c.voice,
          speed: c.speed,
          responseFormat: c.responseFormat
        }
      });
      if (r.ok) {
        return {
          ok: true,
          audio: new Uint8Array(r.audio),
          mimeType: r.mimeType,
          bytes: r.bytes,
          elapsedMs: r.elapsedMs
        };
      }
      return { ok: false, errorType: r.errorType };
    } finally {
      activeControllers.delete(ctrl);
    }
  });

  ipcGuard.on('tts:stop', (e, payload = {}) => {
    for (const ctrl of activeControllers) {
      try { ctrl.abort(); } catch {}
    }
    activeControllers.clear();
    if (typeof broadcastToWindows === 'function') {
      const reason = payload && typeof payload.reason === 'string' ? payload.reason.slice(0, 32) : 'user';
      // 排除发起静音的当前窗口，防止 speakPreview() 同步发 tts:stop 后被异步回声杀停自己刚起播的声音
      const excludeWebContents = e && e.sender ? e.sender : null;
      try {
        broadcastToWindows('tts-stop', { reason }, excludeWebContents ? { excludeWebContents } : undefined);
      } catch {}
    }
  });
}

module.exports = {
  registerTtsIpc,
  TTS_CREDENTIAL_REF,
  TTS_CFG_FILE,
  TTS_MODES,
  TTS_PROVIDERS,
  getUrlOrigin
};

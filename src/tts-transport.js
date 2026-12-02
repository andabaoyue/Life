/**
 * src/tts-transport.js — 语音合成（TTS）传输层（v2.2.3-a 第 1 步）
 *
 * ## 定位
 *   **纯净的 OpenAI `/v1/audio/speech` 兼容客户端**：不绑定任何厂商。
 *   一套协议同时兼容云端 API（硅基流动 / OpenAI / 自定义网关）与本地服务
 *   （GPT-SoVITS / CosyVoice / IndexTTS / Kokoro-FastAPI 的 OpenAI 兼容端点）。
 *   「浏览器内置 speechSynthesis」运行在渲染进程，由独立播放器模块承担，不混入本模块。
 *
 * ## 四条硬约束
 *   1. **本地允许免 Key**：遵循阿查复核口径，`isLocalHost` 允许不填 `apiKey`（且不发 Authorization 头），
 *      公网端点继续强制 HTTPS + 必填 Key + 拦截链路本地 SSRF（复用 `provider-policy`）。
 *   2. **二进制绝不走文本解码器**：严禁复用 `openai-transport.js` 的 `TextDecoder` 版 `readBodyCapped`，
 *      必须使用 `readBinaryBodyCapped` 按原始字节组装 `Buffer` 并设硬上限。
 *   3. **绝不抛 & 音频绝不落盘**：所有失败归为 `{ ok: false, errorType, safeDetail }`；
 *      音频字节仅在内存流转，不写任何文件。
 *   4. **不记内容**：错误信息绝不带输入正文或完整 Key。
 */

'use strict';

const { isLocalHost, isLinkLocalHost } = require('./provider-policy');

const MAX_TTS_INPUT_CHARS = 4000;
const MAX_TTS_AUDIO_BYTES = 10 * 1024 * 1024; // 单段音频 10MB 硬上限，防 OOM
const DEFAULT_TIMEOUT_MS = 30 * 1000;

const MIN_SPEED = 0.25;
const MAX_SPEED = 4.0;
const DEFAULT_SPEED = 1.0;

const SUPPORTED_FORMATS = Object.freeze(['mp3', 'wav', 'opus', 'aac', 'flac', 'pcm']);
const DEFAULT_FORMAT = 'mp3';

const FORMAT_MIME = Object.freeze({
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  opus: 'audio/opus',
  aac: 'audio/aac',
  flac: 'audio/flac',
  pcm: 'audio/pcm'
});

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/opus',
  'audio/ogg',
  'audio/aac',
  'audio/flac',
  'audio/x-flac',
  'audio/pcm',
  'audio/l16',
  'application/octet-stream'
]);

/**
 * 把任意失败归成统一形状。**绝不抛**。
 * @param {string} errorType
 * @param {string} [detail] 仅限不含正文与密钥的安全元数据
 */
function fail(errorType, detail) {
  return {
    ok: false,
    errorType,
    safeDetail: typeof detail === 'string' ? detail.slice(0, 200) : null
  };
}

/**
 * 校验 TTS 配置（不猜端点、不补默认 URL）。
 * 与 `stt-transport.validateConfig` 的关键差异：本地端点允许无 apiKey 与无 voice。
 *
 * @param {object} cfg { endpoint, apiKey, model, voice, speed, responseFormat }
 * @returns {{ok:true, cfg:object} | {ok:false, errorType:string, detail?:string}}
 */
function validateConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return { ok: false, errorType: 'not_configured' };

  const endpoint = typeof cfg.endpoint === 'string' ? cfg.endpoint.trim() : '';
  if (!endpoint) return { ok: false, errorType: 'not_configured' };

  let u;
  try {
    u = new URL(endpoint);
  } catch {
    return { ok: false, errorType: 'bad_endpoint', detail: 'URL 解析失败' };
  }
  if (!/^https?:$/.test(u.protocol)) {
    return { ok: false, errorType: 'bad_endpoint', detail: '协议必须是 http(s)' };
  }
  if (isLinkLocalHost(u.hostname)) {
    return { ok: false, errorType: 'insecure_endpoint', detail: '禁止访问链路本地地址 (169.254.0.0/16 / fe80::)' };
  }

  const isLocal = isLocalHost(u.hostname);
  if (u.protocol === 'http:' && !isLocal) {
    return { ok: false, errorType: 'insecure_endpoint', detail: '公网端点必须使用 HTTPS' };
  }

  const apiKey = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
  if (!apiKey && !isLocal) {
    return { ok: false, errorType: 'not_configured', detail: '缺少 TTS 密钥' };
  }

  const model = typeof cfg.model === 'string' && cfg.model.trim() ? cfg.model.trim() : '';
  if (!model) return { ok: false, errorType: 'not_configured', detail: '缺少模型名' };

  const voice = typeof cfg.voice === 'string' ? cfg.voice.trim() : '';
  if (!voice && !isLocal) {
    return { ok: false, errorType: 'not_configured', detail: '缺少音色名' };
  }

  let speed = DEFAULT_SPEED;
  if (cfg.speed !== undefined && cfg.speed !== null && cfg.speed !== '') {
    const n = Number(cfg.speed);
    if (!Number.isFinite(n) || n < MIN_SPEED || n > MAX_SPEED) {
      return { ok: false, errorType: 'bad_speed', detail: `语速必须在 ${MIN_SPEED}..${MAX_SPEED} 之间` };
    }
    speed = n;
  }

  let responseFormat = DEFAULT_FORMAT;
  if (cfg.responseFormat !== undefined && cfg.responseFormat !== null && cfg.responseFormat !== '') {
    const fmt = String(cfg.responseFormat).trim().toLowerCase();
    if (!SUPPORTED_FORMATS.includes(fmt)) {
      return { ok: false, errorType: 'bad_format', detail: '不支持的音频格式' };
    }
    responseFormat = fmt;
  }

  return {
    ok: true,
    cfg: { endpoint, apiKey, model, voice, speed, responseFormat, isLocal }
  };
}

/**
 * 将 HTTP 状态码映射为稳定错误分类（与 stt-transport 同族语义）。
 */
function classifyStatus(status) {
  if (status === 401 || status === 403) return 'auth_failed';
  if (status === 413) return 'text_too_long';
  if (status === 415) return 'unsupported_format';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server_error';
  if (status >= 400) return 'request_rejected';
  return 'http_error';
}

/**
 * 流式有界读取二进制音频体（严禁走 UTF-8 TextDecoder）。
 */
async function readBinaryBodyCapped(res, maxBytes = MAX_TTS_AUDIO_BYTES) {
  if (res && res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
        total += buf.length;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          throw Object.assign(new Error('TTS audio too large'), { code: 'AUDIO_TOO_LARGE' });
        }
        chunks.push(buf);
      }
      return Buffer.concat(chunks, total);
    } catch (e) {
      if (e && e.code === 'AUDIO_TOO_LARGE') throw e;
      try { await reader.cancel(); } catch {}
      throw e;
    }
  }
  if (res && typeof res.arrayBuffer === 'function') {
    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    if (buf.length > maxBytes) {
      throw Object.assign(new Error('TTS audio too large'), { code: 'AUDIO_TOO_LARGE' });
    }
    return buf;
  }
  throw new Error('NO_BINARY_READER');
}

/**
 * 检查响应体前部是否实为 HTML / JSON 错误页（防网关以 200 + 缺省 MIME 返回错误页面）。
 */
function looksLikeNonAudioPayload(buf) {
  if (!buf || buf.length === 0) return false;
  const head = buf.subarray(0, 256).toString('utf8').replace(/^\s+/, '').toLowerCase();
  if (!head) return false;
  return head.startsWith('<!doctype')
    || head.startsWith('<html')
    || head.startsWith('<?xml')
    || head.startsWith('{"error"')
    || head.startsWith('{"detail"')
    || head.startsWith('{"message"');
}

function buildRequestSignal(timeoutMs, externalSignal) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  const ctrl = new AbortController();
  const abortWith = (sig) => {
    try { ctrl.abort(sig && sig.reason); } catch { ctrl.abort(); }
  };
  if (externalSignal.aborted) { abortWith(externalSignal); return ctrl.signal; }
  timeoutSignal.addEventListener('abort', () => abortWith(timeoutSignal), { once: true });
  externalSignal.addEventListener('abort', () => abortWith(externalSignal), { once: true });
  return ctrl.signal;
}

/**
 * 执行一次语音合成。
 *
 * @param {object} input
 * @param {string} input.text          待合成文本（<= 4000 字）
 * @param {object} input.cfg           { endpoint, apiKey, model, voice, speed, responseFormat }
 * @param {AbortSignal} [input.signal] 外部取消信号（Barge-in）
 * @param {Function} [input.fetchImpl] 测试注入用
 * @param {number} [input.timeoutMs]
 * @param {number} [input.maxAudioBytes]
 * @returns {Promise<{ok:true, audio:Buffer, mimeType:string, bytes:number, elapsedMs:number, model:string} | {ok:false, errorType:string, safeDetail:string|null}>}
 */
async function synthesize(input) {
  const started = Date.now();
  const req = input || {};

  if (req.signal && req.signal.aborted) {
    return fail('aborted');
  }

  const v = validateConfig(req.cfg);
  if (!v.ok) return fail(v.errorType, v.detail);
  const cfg = v.cfg;

  const rawText = typeof req.text === 'string' ? req.text.trim() : '';
  if (!rawText) return fail('no_text');
  if (rawText.length > MAX_TTS_INPUT_CHARS) {
    return fail('text_too_long', 'len=' + rawText.length);
  }

  const fetchImpl = typeof req.fetchImpl === 'function' ? req.fetchImpl : globalThis.fetch;
  if (typeof fetchImpl !== 'function') return fail('fetch_unavailable');

  const bodyObj = {
    model: cfg.model,
    input: rawText,
    response_format: cfg.responseFormat,
    speed: cfg.speed
  };
  if (cfg.voice) {
    bodyObj.voice = cfg.voice;
  }

  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) {
    headers.Authorization = 'Bearer ' + cfg.apiKey;
  }

  const timeoutMs = Number.isFinite(req.timeoutMs) && req.timeoutMs > 0
    ? req.timeoutMs : DEFAULT_TIMEOUT_MS;
  const maxBytes = Number.isFinite(req.maxAudioBytes) && req.maxAudioBytes > 0
    ? req.maxAudioBytes : MAX_TTS_AUDIO_BYTES;

  const signal = buildRequestSignal(timeoutMs, req.signal);

  let res;
  try {
    res = await fetchImpl(cfg.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyObj),
      redirect: 'error',
      signal
    });
  } catch (e) {
    if (req.signal && req.signal.aborted) return fail('aborted');
    const name = e && e.name;
    if (name === 'TimeoutError' || name === 'AbortError') return fail('timeout');
    return fail('network', name || 'network');
  }

  if (!res || !res.ok) {
    try {
      if (res && res.body && typeof res.body.cancel === 'function') await res.body.cancel();
    } catch {}
    return fail(classifyStatus(res ? res.status : 0), 'HTTP ' + (res ? res.status : 0));
  }

  const rawCt = res.headers && typeof res.headers.get === 'function'
    ? String(res.headers.get('content-type') || '')
    : '';
  const baseCt = rawCt.split(';')[0].trim().toLowerCase();
  if (baseCt && !ALLOWED_AUDIO_MIMES.has(baseCt)) {
    try {
      if (res.body && typeof res.body.cancel === 'function') await res.body.cancel();
    } catch {}
    return fail('invalid_response', 'ct=' + baseCt.slice(0, 40));
  }

  let audio;
  try {
    audio = await readBinaryBodyCapped(res, maxBytes);
  } catch (e) {
    if (e && e.code === 'AUDIO_TOO_LARGE') return fail('audio_too_large');
    if (req.signal && req.signal.aborted) return fail('aborted');
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return fail('timeout');
    return fail('read_failed');
  }

  if (!audio || audio.length === 0) return fail('empty_audio');
  if (looksLikeNonAudioPayload(audio)) {
    return fail('invalid_response', 'non_audio_payload');
  }

  const mimeType = (baseCt && baseCt !== 'application/octet-stream')
    ? baseCt
    : (FORMAT_MIME[cfg.responseFormat] || 'audio/mpeg');

  return {
    ok: true,
    audio,
    mimeType,
    bytes: audio.length,
    elapsedMs: Date.now() - started,
    model: cfg.model
  };
}

module.exports = {
  synthesize,
  validateConfig,
  classifyStatus,
  readBinaryBodyCapped,
  MAX_TTS_INPUT_CHARS,
  MAX_TTS_AUDIO_BYTES,
  DEFAULT_TIMEOUT_MS,
  MIN_SPEED,
  MAX_SPEED,
  DEFAULT_SPEED,
  SUPPORTED_FORMATS,
  DEFAULT_FORMAT,
  FORMAT_MIME,
  ALLOWED_AUDIO_MIMES
};

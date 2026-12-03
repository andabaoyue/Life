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

const SUPPORTED_PROVIDERS = Object.freeze(['openai', 'bailian']);
const DEFAULT_PROVIDER = 'openai';

// 百炼域名记录（§3.2）：2026-10-27 实测 dashscope.aliyuncs.com 返回 200，
// 而 {ws}.cn-beijing.maas.aliyuncs.com（含 X-DashScope-WorkSpace 头）曾返回 403；
// 本机无真实百炼密钥/工作空间未做线上复测，两类域名在配置为 HTTPS 且路径以 /SpeechSynthesizer 结尾时均放行。
const BAILIAN_SYNTH_PATH = '/api/v1/services/audio/tts/SpeechSynthesizer';
const BAILIAN_DEFAULT_SAMPLE_RATE = 22050;
const BAILIAN_OPUS_DEFAULT_SAMPLE_RATE = 24000;
const BAILIAN_SUPPORTED_FORMATS = Object.freeze(['mp3', 'wav', 'pcm', 'opus']);
const MAX_BAILIAN_META_BYTES = 256 * 1024; // 百炼首跳 JSON 响应体积上限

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
 * 与 `stt-transport.validateConfig` 的关键差异：
 *   - OpenAI 本地端点允许无 apiKey 与无 voice；
 *   - 百炼 (`provider === 'bailian'`) 是公网服务，永远强制 HTTPS、必填 apiKey 与 voice_id，
 *     且合成端点路径须严格以 `/SpeechSynthesizer` 结尾（区分大小写）。
 *
 * @param {object} cfg { provider, endpoint, apiKey, model, voice, speed, responseFormat, sampleRate }
 * @returns {{ok:true, cfg:object} | {ok:false, errorType:string, detail?:string}}
 */
function validateConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return { ok: false, errorType: 'not_configured' };

  let provider = DEFAULT_PROVIDER;
  if (cfg.provider !== undefined && cfg.provider !== null && cfg.provider !== '') {
    provider = typeof cfg.provider === 'string' ? cfg.provider.trim().toLowerCase() : '';
    if (!SUPPORTED_PROVIDERS.includes(provider)) {
      return { ok: false, errorType: 'bad_provider', detail: '不支持的 TTS 服务商类型' };
    }
  }
  const isBailian = provider === 'bailian';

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
  if (isBailian) {
    if (u.protocol !== 'https:') {
      return { ok: false, errorType: 'insecure_endpoint', detail: '百炼端点必须使用 HTTPS' };
    }
    // 合成端点 SpeechSynthesizer 区分大小写；误打 /customization 会返回晦涩的 url error
    if (!u.pathname.endsWith('/SpeechSynthesizer')) {
      return {
        ok: false,
        errorType: 'bad_endpoint',
        detail: '百炼合成端点路径须以 /SpeechSynthesizer 结尾（区分大小写，不可误用 /customization）'
      };
    }
  } else if (u.protocol === 'http:' && !isLocal) {
    return { ok: false, errorType: 'insecure_endpoint', detail: '公网端点必须使用 HTTPS' };
  }

  const apiKey = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
  if (isBailian) {
    if (!apiKey) return { ok: false, errorType: 'not_configured', detail: '缺少百炼 TTS 密钥' };
  } else if (!apiKey && !isLocal) {
    return { ok: false, errorType: 'not_configured', detail: '缺少 TTS 密钥' };
  }

  const model = typeof cfg.model === 'string' && cfg.model.trim() ? cfg.model.trim() : '';
  if (!model) return { ok: false, errorType: 'not_configured', detail: '缺少模型名' };

  const voice = typeof cfg.voice === 'string' ? cfg.voice.trim() : '';
  if (isBailian) {
    if (!voice) return { ok: false, errorType: 'not_configured', detail: '缺少百炼音色 voice_id' };
  } else if (!voice && !isLocal) {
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
    if (isBailian && !BAILIAN_SUPPORTED_FORMATS.includes(fmt)) {
      return { ok: false, errorType: 'bad_format', detail: '百炼仅支持 mp3 / wav / opus / pcm 格式' };
    }
    responseFormat = fmt;
  } else if (isBailian && !BAILIAN_SUPPORTED_FORMATS.includes(responseFormat)) {
    return { ok: false, errorType: 'bad_format', detail: '百炼仅支持 mp3 / wav / opus / pcm 格式' };
  }

  let sampleRate = responseFormat === 'opus' ? BAILIAN_OPUS_DEFAULT_SAMPLE_RATE : BAILIAN_DEFAULT_SAMPLE_RATE;
  if (cfg.sampleRate !== undefined && cfg.sampleRate !== null && cfg.sampleRate !== '') {
    const sr = Number(cfg.sampleRate);
    if (!Number.isInteger(sr) || sr <= 0) {
      return { ok: false, errorType: 'bad_sample_rate', detail: '无效的采样率' };
    }
    sampleRate = sr;
  }

  return {
    ok: true,
    cfg: { provider, endpoint, apiKey, model, voice, speed, responseFormat, sampleRate, isLocal }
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
 * 修正 WAV 头里的长度字段。
 *
 * 🔴 为什么需要：百炼（阿里云 CosyVoice）返回的 WAV，RIFF 与 data 的长度字段
 *    是流式占位值（实测 `0x7FFFFFBF` / `0x7FFFFF9B`，即 INT32_MAX 减常数），从未回填真实长度。
 *    Chromium 的 `<audio>` 容忍它（实测 duration=9.439955s、readyState=4、播到 ended），
 *    但 ffmpeg 系工具一律报 `Packet corrupt`——接 RVC / 转码 / 剪辑时会莫名失败，
 *    且错误信息完全不指向这里。
 *
 * 只改长度字段，不动任何音频数据字节（返回等长新 Buffer，不改调用方持有的原 Buffer）。
 * 非 WAV 格式（mp3 / opus / pcm）原样返回。
 *
 * ⚠️ data 长度只在**声明值明显不可能**时才改写（判据见下方注释）：
 *    声明值可信时一律不动——否则会把尾部 chunk（LIST/INFO）算进音频。
 *    声明值不可信时只能取「文件剩余字节」，其不可判定边界见下方注释。
 *
 * @param {Buffer} buf
 * @returns {Buffer} 修正后的 Buffer（无需修正时返回原对象）
 */
function fixWavHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return buf;
  if (buf.toString('latin1', 0, 4) !== 'RIFF') return buf;
  if (buf.toString('latin1', 8, 12) !== 'WAVE') return buf;

  // data chunk 不保证在标准偏移 36，必须遍历 chunk 找（fmt 可能带扩展、前面可能有 JUNK）
  let dataOff = -1;
  let declaredDataSize = 0;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('latin1', off, off + 4);
    const sz = buf.readUInt32LE(off + 4);
    if (id === 'data') {
      dataOff = off;
      declaredDataSize = sz;
      break;
    }
    // size 本身可能就是假的：next 不前进或越过文件尾就停，绝不死循环
    const next = off + 8 + sz + (sz % 2);
    if (next <= off || next > buf.length) break;
    off = next;
  }
  if (dataOff < 0) return buf;

  const bodyStart = dataOff + 8;
  const remaining = buf.length - bodyStart;

  /* 声明值「明显不可能」的两种形态才改：
   *   ① 大于文件剩余字节 —— 百炼的 0x7FFFFF9B 属这类，物理上装不下；
   *   ② 为 0 但实际有负载 —— 空 data 块等于没有音频。
   * 声明值 <= 剩余时**不动**：那是「data 后面还有合法尾部 chunk」的正常形态，
   * 一律写成剩余会把 LIST/INFO 的字节当成 PCM 播出去（听感是尾巴上一段噪声）。
   */
  const dataIsBogus = declaredDataSize > remaining
    || (declaredDataSize === 0 && remaining > 0);

  const riffOk = buf.readUInt32LE(4) === buf.length - 8;
  if (!dataIsBogus && riffOk) return buf;   // 已是正确头：幂等，原样返回

  const out = Buffer.from(buf);
  // RIFF 长度定义上恒等于「文件总长 - 8」（覆盖 offset 8 之后的一切），与 chunk 顺序无关
  out.writeUInt32LE(out.length - 8, 4);
  if (dataIsBogus) {
    /* 声明值不可信时取「文件剩余字节」。这里有一个**已知不可判定**的边界：
     * 若 data 声明值是假的、同时文件尾还挂着 LIST/INFO 之类的尾部 chunk，
     * 那么下一个 chunk 的起点 = bodyStart + declaredDataSize 本身不可信，
     * 无法据此区分「音频到哪结束」。两种信息互相依赖，原理上无解。
     * 百炼的真实形态是「假 data 长度 + 无尾部 chunk」，此时 remaining 恰好正确（已实测）。
     * 反之，data 声明值正确时我们根本不改它（见上方 dataIsBogus 判据），尾部 chunk 不受影响。
     * 所以这个不可判定组合只出现在「服务器既写假长度、又挂尾部 chunk」——
     * 那种服务器连 data 多长都不知道，不可能正确放置尾部 chunk，实测样本里也未出现。 */
    out.writeUInt32LE(remaining, dataOff + 4);
  }
  return out;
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
 * 校验百炼返回的临时 OSS 音频下载链接（防 SSRF 指向内网），并对阿里云 OSS 返回的 http 链接
 * 主动升级为 https 后再执行全套五层校验（仅放行 https://*.aliyuncs.com，排除本地/链路本地地址与内嵌凭据）。
 *
 * @param {string} rawUrl
 * @returns {{ok:true, url:string} | {ok:false, errorType:string, detail:string}}
 */
function validateBailianAudioUrl(rawUrl) {
  const s = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!s) return { ok: false, errorType: 'invalid_response', detail: 'missing_audio_url' };

  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, errorType: 'invalid_response', detail: 'bad_audio_url' };
  }

  // 🔴 百炼（阿里云 OSS）返回的是 http 链接，但同路径 https 同样可用
  //    （2026-12-03 实测：合成结果 46124 字节、预览 440320 字节，http/https 逐字节一致）。
  //    这里主动升级为 https，而不是放宽校验——安全防线一条不拆。
  //    ⚠️ 这依赖「同路径双协议」这一当前特性；若阿里云将来不支持，会表现为下载失败，
  //       绝不会静默降级成明文传输。
  if (u.protocol === 'http:') {
    u.protocol = 'https:';
  }

  if (u.protocol !== 'https:') {
    return { ok: false, errorType: 'insecure_audio_url', detail: '百炼音频下载链接必须使用 HTTPS' };
  }
  if (u.username || u.password) {
    return { ok: false, errorType: 'insecure_audio_url', detail: '音频下载链接禁止包含凭据' };
  }

  const host = String(u.hostname || '').toLowerCase();
  if (isLocalHost(host) || isLinkLocalHost(host)) {
    return { ok: false, errorType: 'insecure_audio_url', detail: '禁止下载本地或链路本地地址' };
  }
  if (!(host.endsWith('.aliyuncs.com')
    && host.length > '.aliyuncs.com'.length
    && !host.startsWith('.')
    && !host.includes('..')
    && /^[a-z0-9.-]+$/.test(host))) {
    return { ok: false, errorType: 'insecure_audio_url', detail: '音频下载域名不在 *.aliyuncs.com 白名单内' };
  }

  return { ok: true, url: u.href };
}

/**
 * 两条路径共享的二进制音频响应读取与校验（统一复用 readBinaryBodyCapped）。
 */
async function _readAudioResponse(res, cfg, ctx) {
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
    audio = await readBinaryBodyCapped(res, ctx.maxBytes);
  } catch (e) {
    if (e && e.code === 'AUDIO_TOO_LARGE') return fail('audio_too_large');
    if (ctx.externalSignal && ctx.externalSignal.aborted) return fail('aborted');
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
    elapsedMs: Date.now() - ctx.started,
    model: cfg.model
  };
}

/**
 * OpenAI `/v1/audio/speech` 兼容合成路径（保持既有行为零变化）。
 */
async function _synthOpenAi(cfg, ctx) {
  const bodyObj = {
    model: cfg.model,
    input: ctx.rawText,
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

  let res;
  try {
    res = await ctx.fetchImpl(cfg.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyObj),
      redirect: 'error',
      signal: ctx.signal
    });
  } catch (e) {
    if (ctx.externalSignal && ctx.externalSignal.aborted) return fail('aborted');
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

  return _readAudioResponse(res, cfg, ctx);
}

/**
 * 阿里云百炼 SpeechSynthesizer 兼容路径：
 *   1. POST 嵌套请求体 `{ model, input: { text, voice, format, sample_rate } }`；
 *   2. 校验 `output.audio.url` 仅限 `https://*.aliyuncs.com` 后立即 GET 二次下载。
 */
async function _synthBailian(cfg, ctx) {
  const bodyObj = {
    model: cfg.model,
    input: {
      text: ctx.rawText,
      voice: cfg.voice,
      format: cfg.responseFormat,
      sample_rate: cfg.sampleRate
    }
  };
  // 2026-12-03 probe-rate 实测：parameters.rate 与 input.rate 等效（0.7x=8.098s / 1.0x=6.640s / 1.5x=4.427s），
  // input.speech_rate 被静默忽略；选 parameters.rate 按参数与输入分离惯例，非因后者不可用。
  // 仅在非默认语速（!== 1）时携带；MIN_SPEED..MAX_SPEED (0.25..4.0) 沿用 OpenAI 惯例，未经百炼边界实测，超界交由服务端明确报错。
  if (Number.isFinite(cfg.speed) && cfg.speed !== 1) {
    bodyObj.parameters = { rate: cfg.speed };
  }
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + cfg.apiKey
  };

  let res;
  try {
    res = await ctx.fetchImpl(cfg.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyObj),
      redirect: 'error',
      signal: ctx.signal
    });
  } catch (e) {
    if (ctx.externalSignal && ctx.externalSignal.aborted) return fail('aborted');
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

  let metaBuf;
  try {
    metaBuf = await readBinaryBodyCapped(res, MAX_BAILIAN_META_BYTES);
  } catch (e) {
    if (e && e.code === 'AUDIO_TOO_LARGE') return fail('invalid_response', 'meta_too_large');
    if (ctx.externalSignal && ctx.externalSignal.aborted) return fail('aborted');
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return fail('timeout');
    return fail('read_failed');
  }

  let data;
  try {
    data = JSON.parse(metaBuf.toString('utf8'));
  } catch {
    return fail('invalid_response', 'bailian_bad_json');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return fail('invalid_response', 'bailian_bad_json');
  }
  // DashScope 逻辑错误可能以 200 JSON 携带 code 返回；绝不回显 message 以防正文泄漏
  if (typeof data.code === 'string' && data.code.trim()) {
    return fail('request_rejected', 'code=' + data.code.trim().slice(0, 40));
  }

  const audioUrl = data.output && data.output.audio && typeof data.output.audio.url === 'string'
    ? data.output.audio.url.trim()
    : '';
  const urlCheck = validateBailianAudioUrl(audioUrl);
  if (!urlCheck.ok) {
    return fail(urlCheck.errorType, urlCheck.detail);
  }

  if (ctx.externalSignal && ctx.externalSignal.aborted) {
    return fail('aborted');
  }

  // 二次下载 OSS 签名 URL（不携带 DashScope Authorization 头，防止凭据外送第三方域名）
  let dlRes;
  try {
    dlRes = await ctx.fetchImpl(urlCheck.url, {
      method: 'GET',
      redirect: 'error',
      signal: ctx.signal
    });
  } catch (e) {
    if (ctx.externalSignal && ctx.externalSignal.aborted) return fail('aborted');
    const name = e && e.name;
    if (name === 'TimeoutError' || name === 'AbortError') return fail('timeout');
    return fail('network', name || 'network');
  }

  if (!dlRes || !dlRes.ok) {
    try {
      if (dlRes && dlRes.body && typeof dlRes.body.cancel === 'function') await dlRes.body.cancel();
    } catch {}
    return fail(classifyStatus(dlRes ? dlRes.status : 0), 'OSS HTTP ' + (dlRes ? dlRes.status : 0));
  }

  const result = await _readAudioResponse(dlRes, cfg, ctx);
  /* 🔴 只在百炼分支修 WAV 头（见 fixWavHeader 注释）。
   *    不套用到 OpenAI 兼容分支：那条路径的 WAV 头是好的，改了反而多一份风险，
   *    而且本地 GPT-SoVITS / Kokoro 之类返回的容器格式我们无权假设。 */
  if (result.ok && cfg.responseFormat === 'wav') {
    const fixed = fixWavHeader(result.audio);
    if (fixed !== result.audio) {
      result.audio = fixed;
      result.bytes = fixed.length;
    }
  }
  return result;
}

/**
 * 执行一次语音合成。
 *
 * @param {object} input
 * @param {string} input.text          待合成文本（<= 4000 字）
 * @param {object} input.cfg           { provider, endpoint, apiKey, model, voice, speed, responseFormat, sampleRate }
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

  const timeoutMs = Number.isFinite(req.timeoutMs) && req.timeoutMs > 0
    ? req.timeoutMs : DEFAULT_TIMEOUT_MS;
  const maxBytes = Number.isFinite(req.maxAudioBytes) && req.maxAudioBytes > 0
    ? req.maxAudioBytes : MAX_TTS_AUDIO_BYTES;

  const signal = buildRequestSignal(timeoutMs, req.signal);
  const ctx = {
    started,
    rawText,
    fetchImpl,
    maxBytes,
    signal,
    externalSignal: req.signal
  };

  return cfg.provider === 'bailian'
    ? _synthBailian(cfg, ctx)
    : _synthOpenAi(cfg, ctx);
}

module.exports = {
  synthesize,
  validateConfig,
  validateBailianAudioUrl,
  fixWavHeader,
  classifyStatus,
  readBinaryBodyCapped,
  SUPPORTED_PROVIDERS,
  DEFAULT_PROVIDER,
  BAILIAN_SYNTH_PATH,
  BAILIAN_DEFAULT_SAMPLE_RATE,
  BAILIAN_SUPPORTED_FORMATS,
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

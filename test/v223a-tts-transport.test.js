/**
 * test/v223a-tts-transport.test.js
 *
 * v2.2.3-a 第 1 步门禁（24 项）：**TTS 传输层**（OpenAI `/v1/audio/speech` 兼容）。
 *
 * 硬约束覆盖：
 *   1. 本地端点免 Key / 免 voice 放行，公网强制 HTTPS + 必填 Key + 拦截链路本地 SSRF；
 *   2. 二进制音频严格走字节读取（不经 TextDecoder，非 UTF-8 原始字节无损保真 + 字节上限防 OOM）；
 *   3. 绝不抛、绝不写盘、错误对象零泄漏 Key 与正文、支持外部 AbortSignal 打断。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const tts = require('../src/tts-transport');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}

console.log('--- v2.2.3-a TTS 传输层门禁 ---');

const GOOD_CLOUD_CFG = {
  endpoint: 'https://api.example.com/v1/audio/speech',
  apiKey: 'sk-tts-secret-not-real-1234',
  model: 'FunAudioLLM/CosyVoice2-0.5B',
  voice: 'FunAudioLLM/CosyVoice2-0.5B:alex',
  speed: 1.0,
  responseFormat: 'mp3'
};

const GOOD_LOCAL_CFG = {
  endpoint: 'http://127.0.0.1:9880/v1/audio/speech',
  apiKey: '',
  model: 'gpt-sovits-chulan',
  voice: ''
};

// 含非法 UTF-8 序列 (0xFF, 0xFB, 0x90, 0x00, 0x80) 的真实二进制样本：
// 若错误地经过 TextDecoder('utf-8') 再编码，字节会被替换为 EF BF BD 并毁坏音频
const RAW_MP3_BYTES = Buffer.from([0xFF, 0xFB, 0x90, 0x00, 0x80, 0xFE, 0x49, 0x44, 0x33]);

function fakeStreamRes({
  ok = true,
  status = 200,
  chunks = [RAW_MP3_BYTES],
  contentType = 'audio/mpeg',
  onCancel = null
} = {}) {
  let idx = 0;
  let cancelled = false;
  return {
    ok,
    status,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? contentType : null) },
    body: {
      getReader() {
        return {
          async read() {
            if (cancelled || idx >= chunks.length) return { done: true, value: undefined };
            return { done: false, value: chunks[idx++] };
          },
          async cancel() {
            cancelled = true;
            if (onCancel) onCancel();
          }
        };
      },
      async cancel() {
        cancelled = true;
        if (onCancel) onCancel();
      }
    }
  };
}

function fakeArrayBufferRes({ ok = true, status = 200, buffer = RAW_MP3_BYTES, contentType = 'audio/mpeg' } = {}) {
  return {
    ok,
    status,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? contentType : null) },
    async arrayBuffer() {
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    }
  };
}

function fakeFetch(resOrFn) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    if (resOrFn instanceof Error) throw resOrFn;
    if (typeof resOrFn === 'function') return resOrFn(url, opts);
    return resOrFn;
  };
  fn.calls = calls;
  return fn;
}

(async () => {
  /* ============ 1–8. 配置校验 ============ */
  check('1 缺 endpoint / model / 空对象 / null → not_configured',
    tts.validateConfig(null).errorType === 'not_configured'
    && tts.validateConfig({}).errorType === 'not_configured'
    && tts.validateConfig({ apiKey: 'k', model: 'm', voice: 'v' }).errorType === 'not_configured'
    && tts.validateConfig({ endpoint: GOOD_CLOUD_CFG.endpoint, apiKey: 'k', voice: 'v' }).errorType === 'not_configured');

  check('2 公网缺 apiKey 或缺 voice → not_configured',
    tts.validateConfig({ endpoint: GOOD_CLOUD_CFG.endpoint, model: 'm', voice: 'v' }).errorType === 'not_configured'
    && tts.validateConfig({ endpoint: GOOD_CLOUD_CFG.endpoint, apiKey: 'k', model: 'm' }).errorType === 'not_configured');

  check('3 🔴 本地 127.0.0.1 / localhost / [::1] 允许无 apiKey 且无 voice 放行',
    tts.validateConfig(GOOD_LOCAL_CFG).ok === true
    && tts.validateConfig({ endpoint: 'http://localhost:8080/v1/audio/speech', model: 'kokoro' }).ok === true
    && tts.validateConfig({ endpoint: 'http://[::1]:5000/v1/audio/speech', model: 'cosyvoice' }).ok === true);

  check('4 公网明文 HTTP 一律拒 → insecure_endpoint',
    tts.validateConfig({ endpoint: 'http://api.example.com/v1/audio/speech', apiKey: 'k', model: 'm', voice: 'v' }).errorType === 'insecure_endpoint');

  check('5 SSRF 防护：拦截 169.254.169.254 / fe80::1 / ::ffff:169.254.169.254',
    tts.validateConfig({ endpoint: 'https://169.254.169.254/v1/audio/speech', apiKey: 'k', model: 'm', voice: 'v' }).errorType === 'insecure_endpoint'
    && tts.validateConfig({ endpoint: 'http://[fe80::1]:8080/v1/audio/speech', model: 'm' }).errorType === 'insecure_endpoint'
    && tts.validateConfig({ endpoint: 'https://[::ffff:169.254.169.254]/v1/audio/speech', apiKey: 'k', model: 'm', voice: 'v' }).errorType === 'insecure_endpoint');

  check('6 非法 URL 与非 http(s) 协议 → bad_endpoint',
    tts.validateConfig({ endpoint: 'not-a-url', apiKey: 'k', model: 'm', voice: 'v' }).errorType === 'bad_endpoint'
    && tts.validateConfig({ endpoint: 'file:///tmp/x', apiKey: 'k', model: 'm', voice: 'v' }).errorType === 'bad_endpoint');

  check('7 语速 speed 范围 [0.25, 4.0] 边界校验与坏值拒收',
    tts.validateConfig({ ...GOOD_CLOUD_CFG, speed: 0.25 }).ok === true
    && tts.validateConfig({ ...GOOD_CLOUD_CFG, speed: 4.0 }).ok === true
    && tts.validateConfig({ ...GOOD_CLOUD_CFG, speed: 0.24 }).errorType === 'bad_speed'
    && tts.validateConfig({ ...GOOD_CLOUD_CFG, speed: 4.1 }).errorType === 'bad_speed'
    && tts.validateConfig({ ...GOOD_CLOUD_CFG, speed: 'fast' }).errorType === 'bad_speed');

  check('8 responseFormat 白名单校验（mp3/wav/opus/aac/flac/pcm）',
    tts.validateConfig({ ...GOOD_CLOUD_CFG, responseFormat: 'WAV' }).cfg.responseFormat === 'wav'
    && tts.validateConfig({ ...GOOD_CLOUD_CFG, responseFormat: 'exe' }).errorType === 'bad_format');

  /* ============ 9–10. 文本校验 ============ */
  let r = await tts.synthesize({ text: '   \n\t ', cfg: GOOD_CLOUD_CFG, fetchImpl: fakeFetch(fakeStreamRes()) });
  check('9 空串 / 纯空白文本 → no_text 且不发请求', r.ok === false && r.errorType === 'no_text');

  const tooLongText = '早'.repeat(tts.MAX_TTS_INPUT_CHARS + 1);
  r = await tts.synthesize({ text: tooLongText, cfg: GOOD_CLOUD_CFG, fetchImpl: fakeFetch(fakeStreamRes()) });
  check('10 超出 4000 字 → text_too_long 且不发请求', r.ok === false && r.errorType === 'text_too_long');

  /* ============ 11–12. 请求组装（云端 vs 本地无 Key） ============ */
  const cloudFetch = fakeFetch(fakeStreamRes());
  r = await tts.synthesize({ text: '早安呀', cfg: GOOD_CLOUD_CFG, fetchImpl: cloudFetch });
  const cloudCall = cloudFetch.calls[0];
  const cloudBody = JSON.parse(cloudCall.opts.body);
  check('11 云端请求带 Authorization Bearer、redirect:error 与完整 JSON 参数',
    r.ok === true
    && cloudCall.url === GOOD_CLOUD_CFG.endpoint
    && cloudCall.opts.method === 'POST'
    && cloudCall.opts.redirect === 'error'
    && cloudCall.opts.headers.Authorization === 'Bearer ' + GOOD_CLOUD_CFG.apiKey
    && cloudBody.model === GOOD_CLOUD_CFG.model
    && cloudBody.voice === GOOD_CLOUD_CFG.voice
    && cloudBody.input === '早安呀'
    && cloudBody.response_format === 'mp3'
    && cloudBody.speed === 1);

  const localFetch = fakeFetch(fakeStreamRes());
  r = await tts.synthesize({ text: '本地试听', cfg: GOOD_LOCAL_CFG, fetchImpl: localFetch });
  const localCall = localFetch.calls[0];
  const localBody = JSON.parse(localCall.opts.body);
  check('12 🔴 本地无 Key 时不发送 Authorization 头，且 voice 为空时不强塞空字段',
    r.ok === true
    && !('Authorization' in localCall.opts.headers)
    && !('voice' in localBody)
    && localBody.input === '本地试听');

  /* ============ 13–16. 二进制流读取（非 UTF-8 保真 & 上限防 OOM） ============ */
  const multiChunks = [RAW_MP3_BYTES.subarray(0, 4), RAW_MP3_BYTES.subarray(4)];
  r = await tts.synthesize({ text: '测试二进制', cfg: GOOD_CLOUD_CFG, fetchImpl: fakeFetch(fakeStreamRes({ chunks: multiChunks })) });
  check('13 🔴 非 UTF-8 原始字节 (0xFF 0xFB 0x90 0x00 0x80) 逐字节无损保真（绝不走 TextDecoder）',
    r.ok === true && Buffer.isBuffer(r.audio) && Buffer.compare(r.audio, RAW_MP3_BYTES) === 0 && r.bytes === RAW_MP3_BYTES.length,
    `bytes=${r.bytes}`);

  let canceledOnOverflow = false;
  const bigChunkA = Buffer.alloc(60, 0x41);
  const bigChunkB = Buffer.alloc(60, 0x42);
  r = await tts.synthesize({
    text: '超大音频',
    cfg: GOOD_CLOUD_CFG,
    maxAudioBytes: 100,
    fetchImpl: fakeFetch(fakeStreamRes({
      chunks: [bigChunkA, bigChunkB],
      onCancel: () => { canceledOnOverflow = true; }
    }))
  });
  check('14 流式超出 maxAudioBytes 立即 cancel 流并返回 audio_too_large',
    r.ok === false && r.errorType === 'audio_too_large' && canceledOnOverflow === true);

  r = await tts.synthesize({
    text: '回退超限',
    cfg: GOOD_CLOUD_CFG,
    maxAudioBytes: 5,
    fetchImpl: fakeFetch(fakeArrayBufferRes({ buffer: RAW_MP3_BYTES }))
  });
  check('15 无 ReadableStream 时 arrayBuffer() 回退同样遵守字节上限 → audio_too_large',
    r.ok === false && r.errorType === 'audio_too_large');

  r = await tts.synthesize({
    text: '空音频',
    cfg: GOOD_CLOUD_CFG,
    fetchImpl: fakeFetch(fakeStreamRes({ chunks: [] }))
  });
  check('16 0 字节响应体 → empty_audio', r.ok === false && r.errorType === 'empty_audio');

  /* ============ 17–20. HTTP 错误分类 & 假音频拦截 ============ */
  const statusMap = [
    [401, 'auth_failed'],
    [403, 'auth_failed'],
    [413, 'text_too_long'],
    [415, 'unsupported_format'],
    [429, 'rate_limited'],
    [502, 'server_error'],
    [400, 'request_rejected']
  ];
  let statusAllOk = true;
  for (const [st, expected] of statusMap) {
    const resSt = await tts.synthesize({
      text: '状态测试',
      cfg: GOOD_CLOUD_CFG,
      fetchImpl: fakeFetch(fakeStreamRes({ ok: false, status: st }))
    });
    if (resSt.ok !== false || resSt.errorType !== expected) statusAllOk = false;
  }
  check('17 HTTP 状态码分类映射精确（401/403/413/415/429/5xx/400）', statusAllOk);

  const htmlRes = await tts.synthesize({
    text: '假页面',
    cfg: GOOD_CLOUD_CFG,
    fetchImpl: fakeFetch(fakeStreamRes({ contentType: 'text/html; charset=utf-8', chunks: [Buffer.from('<html>502</html>')] }))
  });
  const jsonRes = await tts.synthesize({
    text: '假JSON',
    cfg: GOOD_CLOUD_CFG,
    fetchImpl: fakeFetch(fakeStreamRes({ contentType: 'application/json', chunks: [Buffer.from('{"error":"bad"}')] }))
  });
  check('18 HTTP 200 返回 text/html 或 application/json 一律拒收 → invalid_response',
    htmlRes.errorType === 'invalid_response' && jsonRes.errorType === 'invalid_response');

  const disguisedHtml = await tts.synthesize({
    text: '缺MIME伪装',
    cfg: GOOD_CLOUD_CFG,
    fetchImpl: fakeFetch(fakeStreamRes({ contentType: '', chunks: [Buffer.from('  <!DOCTYPE html><html>err</html>')] }))
  });
  const disguisedJson = await tts.synthesize({
    text: 'octet伪装JSON',
    cfg: GOOD_CLOUD_CFG,
    fetchImpl: fakeFetch(fakeStreamRes({ contentType: 'application/octet-stream', chunks: [Buffer.from('{"error":{"message":"bad"}}')] }))
  });
  check('19 缺 MIME 或 octet-stream 伪装 HTML/JSON 错误体拦截 → invalid_response',
    disguisedHtml.errorType === 'invalid_response' && disguisedJson.errorType === 'invalid_response');

  const wavRes = await tts.synthesize({
    text: 'wav格式',
    cfg: { ...GOOD_CLOUD_CFG, responseFormat: 'wav' },
    fetchImpl: fakeFetch(fakeStreamRes({ contentType: 'audio/wav; charset=binary' }))
  });
  const octetRes = await tts.synthesize({
    text: 'octet回落格式',
    cfg: { ...GOOD_LOCAL_CFG, responseFormat: 'opus' },
    fetchImpl: fakeFetch(fakeStreamRes({ contentType: 'application/octet-stream' }))
  });
  check('20 剥离 Content-Type 参数并在 octet-stream 时回落请求格式的真实 MIME',
    wavRes.ok === true && wavRes.mimeType === 'audio/wav'
    && octetRes.ok === true && octetRes.mimeType === 'audio/opus');

  /* ============ 21–22. Barge-in 取消、超时、网络故障 ============ */
  const preAborted = new AbortController();
  preAborted.abort();
  const rPreAbort = await tts.synthesize({
    text: '已取消',
    cfg: GOOD_CLOUD_CFG,
    signal: preAborted.signal,
    fetchImpl: fakeFetch(fakeStreamRes())
  });
  const liveCtrl = new AbortController();
  const rLiveAbort = await tts.synthesize({
    text: '运行中打断',
    cfg: GOOD_CLOUD_CFG,
    signal: liveCtrl.signal,
    fetchImpl: async (_url, opts) => {
      liveCtrl.abort();
      const err = new Error('The operation was aborted');
      err.name = opts.signal && opts.signal.aborted ? 'AbortError' : 'OtherError';
      throw err;
    }
  });
  check('21 外部 AbortSignal（提前取消 / 传输中打断）均返回 aborted 且永不抛',
    rPreAbort.ok === false && rPreAbort.errorType === 'aborted'
    && rLiveAbort.ok === false && rLiveAbort.errorType === 'aborted');

  const timeoutErr = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  const rTimeout = await tts.synthesize({ text: '超时', cfg: GOOD_CLOUD_CFG, fetchImpl: fakeFetch(timeoutErr) });
  const netErr = Object.assign(new Error('ECONNREFUSED https://secret.example/key'), { name: 'TypeError' });
  const rNet = await tts.synthesize({ text: '断网', cfg: GOOD_CLOUD_CFG, fetchImpl: fakeFetch(netErr) });
  check('22 超时返回 timeout，网络故障返回 network 且不透传底层敏感 Error.message',
    rTimeout.errorType === 'timeout'
    && rNet.errorType === 'network'
    && !JSON.stringify(rNet).includes('secret.example'));

  /* ============ 23–24. 源码硬边界与敏感信息零泄漏 ============ */
  const srcText = fs.readFileSync(path.join(__dirname, '..', 'src', 'tts-transport.js'), 'utf8');
  check('23 源码边界：src/tts-transport.js 零 fs / connections / brain / memory 引用',
    !/require\s*\(\s*['"](?:fs|path|\.\/brain|\.\/memory|\.\/connections)/.test(srcText));

  const secretText = '绝密朗读正文_不应出现在错误对象中';
  const leakRes = await tts.synthesize({
    text: secretText,
    cfg: GOOD_CLOUD_CFG,
    fetchImpl: fakeFetch(fakeStreamRes({ ok: false, status: 500 }))
  });
  const leakStr = JSON.stringify(leakRes);
  check('24 错误返回体绝不泄漏 apiKey 与输入正文',
    leakRes.ok === false
    && !leakStr.includes(GOOD_CLOUD_CFG.apiKey)
    && !leakStr.includes(secretText));

  console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
  process.exit(failures ? 1 : 0);
})();

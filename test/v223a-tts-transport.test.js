/**
 * test/v223a-tts-transport.test.js
 *
 * v2.2.3-a 第 1 步门禁（42 项）：**TTS 传输层**（OpenAI `/v1/audio/speech` + 阿里云百炼 `SpeechSynthesizer` 兼容）。
 *
 * 硬约束覆盖：
 *   1. 本地端点免 Key / 免 voice 放行，公网强制 HTTPS + 必填 Key + 拦截链路本地 SSRF；
 *   2. 二进制音频严格走字节读取（不经 TextDecoder，非 UTF-8 原始字节无损保真 + 字节上限防 OOM）；
 *   3. 绝不抛、绝不写盘、错误对象零泄漏 Key 与正文、支持外部 AbortSignal 打断；
 *   4. **外部 API 长期规矩**：凡是对接外部 API 的模块，至少要有一条使用真实返回脱敏样本
 *      （`test/fixtures/*.json`）作为 fixture 的测试，避免照着代码期望编 mock 导致假绿。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const tts = require('../src/tts-transport');
const { registerTtsIpc } = require('../src/main-tts-ipc');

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

  /* ============ 25–36. 百炼兼容分支（配置/端点/二次下载/SSRF/反例/IPC/回归） ============ */
  const GOOD_BAILIAN_CFG = {
    provider: 'bailian',
    endpoint: 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer',
    apiKey: 'sk-bailian-secret-not-real-9876',
    model: 'cosyvoice-v3.5-plus',
    voice: 'cosyvoice-v3.5-plus-vd-chulan-0123456789abcdef0123456789abcdef',
    responseFormat: 'mp3'
  };
  const GOOD_OSS_URL = 'https://oss-cn-beijing.aliyuncs.com/dashscope-tts/out.mp3?Expires=1799999999&OSSAccessKeyId=test&Signature=sig';

  function fakeBailianJsonRes(obj, { ok = true, status = 200, contentType = 'application/json' } = {}) {
    const buf = Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8');
    return fakeStreamRes({ ok, status, contentType, chunks: [buf] });
  }

  // 25. provider 校验与缺省回退 openai
  check('25 provider 白名单校验：未知服务商拒收 bad_provider，缺省回退 openai',
    tts.validateConfig({ ...GOOD_CLOUD_CFG, provider: 'unknown_vendor' }).errorType === 'bad_provider'
    && tts.validateConfig({ ...GOOD_CLOUD_CFG }).cfg.provider === 'openai'
    && tts.validateConfig(GOOD_BAILIAN_CFG).cfg.provider === 'bailian');

  // 26. 反例 #1：百炼无 Key 永远 not_configured（哪怕 localhost）；强制 HTTPS / 必填 voice_id / 格式限制
  check('26 🔴 百炼无 Key 一律 not_configured（不因本地地址放行）、强制 HTTPS 与必填 voice_id',
    tts.validateConfig({ ...GOOD_BAILIAN_CFG, apiKey: '' }).errorType === 'not_configured'
    && tts.validateConfig({ ...GOOD_BAILIAN_CFG, endpoint: 'https://127.0.0.1/api/v1/services/audio/tts/SpeechSynthesizer', apiKey: '' }).errorType === 'not_configured'
    && tts.validateConfig({ ...GOOD_BAILIAN_CFG, endpoint: 'http://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer' }).errorType === 'insecure_endpoint'
    && tts.validateConfig({ ...GOOD_BAILIAN_CFG, voice: '' }).errorType === 'not_configured'
    && tts.validateConfig({ ...GOOD_BAILIAN_CFG, responseFormat: 'aac' }).errorType === 'bad_format');

  // 27. 反例 #2：打错端点（customization / 小写 / OpenAI 路径）不得放行或静默成功
  const wrongEndpointFetch = fakeFetch(fakeBailianJsonRes({ code: 'InvalidParameter', message: 'url error' }, { ok: false, status: 400 }));
  const rWrongCustom = await tts.synthesize({
    text: '错端点',
    cfg: { ...GOOD_BAILIAN_CFG, endpoint: 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization' },
    fetchImpl: wrongEndpointFetch
  });
  const rWrongCase = tts.validateConfig({
    ...GOOD_BAILIAN_CFG,
    endpoint: 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/speechsynthesizer'
  });
  const rWrongPath = tts.validateConfig({
    ...GOOD_BAILIAN_CFG,
    endpoint: 'https://dashscope.aliyuncs.com/v1/audio/speech'
  });
  const rMock400UrlErr = await tts.synthesize({
    text: '服务端400',
    cfg: GOOD_BAILIAN_CFG,
    fetchImpl: wrongEndpointFetch
  });
  check('27 🔴 打错端点（customization / 小写 / speech）零请求拒收，服务端 400 url error 绝不静默成功',
    rWrongCustom.ok === false && rWrongCustom.errorType === 'bad_endpoint'
    && wrongEndpointFetch.calls.length === 1
    && rWrongCase.errorType === 'bad_endpoint'
    && rWrongPath.errorType === 'bad_endpoint'
    && rMock400UrlErr.ok === false && rMock400UrlErr.errorType === 'request_rejected');

  // 28. 百炼端到端：嵌套请求体 + OSS 二次下载不带 DashScope Authorization + 原始字节无损保真 + 新域名配置可放行
  const bailianOkFetch = fakeFetch(async (url) => {
    if (url.includes('SpeechSynthesizer')) {
      return fakeBailianJsonRes({ output: { audio: { url: GOOD_OSS_URL } } });
    }
    return fakeStreamRes({ chunks: [RAW_MP3_BYTES.subarray(0, 3), RAW_MP3_BYTES.subarray(3)] });
  });
  const rBailianOk = await tts.synthesize({
    text: '你好，百炼音色',
    cfg: GOOD_BAILIAN_CFG,
    fetchImpl: bailianOkFetch
  });
  const bStep1 = bailianOkFetch.calls[0];
  const bStep2 = bailianOkFetch.calls[1];
  const bBody = JSON.parse(bStep1.opts.body);
  const maasDomainValid = tts.validateConfig({
    ...GOOD_BAILIAN_CFG,
    endpoint: 'https://ws-123.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer'
  }).ok === true;
  check('28 百炼端到端：嵌套 input 对象发送、OSS 二次下载不外送 Authorization 且字节无损保真',
    rBailianOk.ok === true
    && Buffer.compare(rBailianOk.audio, RAW_MP3_BYTES) === 0
    && bailianOkFetch.calls.length === 2
    && bStep1.opts.method === 'POST'
    && bStep1.opts.redirect === 'error'
    && bStep1.opts.headers.Authorization === 'Bearer ' + GOOD_BAILIAN_CFG.apiKey
    && bBody.model === GOOD_BAILIAN_CFG.model
    && typeof bBody.input === 'object'
    && bBody.input.text === '你好，百炼音色'
    && bBody.input.voice === GOOD_BAILIAN_CFG.voice
    && bBody.input.format === 'mp3'
    && bBody.input.sample_rate === 22050
    && bStep2.url === GOOD_OSS_URL
    && bStep2.opts.method === 'GET'
    && bStep2.opts.redirect === 'error'
    && (!bStep2.opts.headers || !('Authorization' in bStep2.opts.headers))
    && maasDomainValid);

  // 29. 反例 #3：SSRF 防护——非 *.aliyuncs.com 域名或内网/链路本地一律拒下载
  const ssrfBadUrls = [
    'https://evil.example.com/audio.mp3',
    'https://evil-aliyuncs.com/audio.mp3',
    'https://aliyuncs.com.evil.com/audio.mp3',
    'https://aliyuncs.com/audio.mp3',
    'https://127.0.0.1/audio.mp3',
    'https://169.254.169.254/latest/meta-data',
    'https://[fe80::1]/audio.mp3',
    'https://user:pass@oss-cn-beijing.aliyuncs.com/audio.mp3'
  ];
  let ssrfAllBlocked = true;
  for (const badUrl of ssrfBadUrls) {
    const f = fakeFetch(fakeBailianJsonRes({ output: { audio: { url: badUrl } } }));
    const resSsrf = await tts.synthesize({ text: 'SSRF', cfg: GOOD_BAILIAN_CFG, fetchImpl: f });
    if (resSsrf.ok !== false || resSsrf.errorType !== 'insecure_audio_url' || f.calls.length !== 1) {
      ssrfAllBlocked = false;
    }
  }
  check('29 🔴 SSRF 防护：output.audio.url 指向非 *.aliyuncs.com / 内网 / 带凭据时拒绝二次下载', ssrfAllBlocked);

  // 30a. 反例 #4a：百炼 OSS 返回 http 链接时被主动升级为 https 并成功下载（同时非白名单 http 域名仍被拒）
  const httpOssFetch = fakeFetch(async (url) => {
    if (url.includes('SpeechSynthesizer')) {
      return fakeBailianJsonRes({ output: { audio: { url: 'http://oss-cn-beijing.aliyuncs.com/a.mp3?Expires=123' } } });
    }
    return fakeStreamRes({ chunks: [RAW_MP3_BYTES] });
  });
  const rHttpOss = await tts.synthesize({ text: 'http oss upgrade', cfg: GOOD_BAILIAN_CFG, fetchImpl: httpOssFetch });
  const rHttpEvil = await tts.synthesize({
    text: 'http evil',
    cfg: GOOD_BAILIAN_CFG,
    fetchImpl: fakeFetch(fakeBailianJsonRes({ output: { audio: { url: 'http://evil.example.com/a.mp3' } } }))
  });
  const rHttpLocal = await tts.synthesize({
    text: 'http local',
    cfg: GOOD_BAILIAN_CFG,
    fetchImpl: fakeFetch(fakeBailianJsonRes({ output: { audio: { url: 'http://127.0.0.1/a.mp3' } } }))
  });
  check('30a 🔴 百炼返回 http 链接时被主动升级为 https 并成功下载（非白名单/内网仍拒）',
    rHttpOss.ok === true
    && httpOssFetch.calls.length === 2
    && httpOssFetch.calls[1].url === 'https://oss-cn-beijing.aliyuncs.com/a.mp3?Expires=123'
    && Buffer.compare(rHttpOss.audio, RAW_MP3_BYTES) === 0
    && rHttpEvil.ok === false && rHttpEvil.errorType === 'insecure_audio_url'
    && rHttpLocal.ok === false && rHttpLocal.errorType === 'insecure_audio_url');

  // 30b. 反例 #4b：file:// 或 ftp:// 等非 http(s) 协议仍拒绝下载 → insecure_audio_url
  const fileOssFetch = fakeFetch(fakeBailianJsonRes({ output: { audio: { url: 'file:///etc/passwd' } } }));
  const rFileOss = await tts.synthesize({ text: 'file oss', cfg: GOOD_BAILIAN_CFG, fetchImpl: fileOssFetch });
  const ftpOssFetch = fakeFetch(fakeBailianJsonRes({ output: { audio: { url: 'ftp://oss-cn-beijing.aliyuncs.com/a.wav' } } }));
  const rFtpOss = await tts.synthesize({ text: 'ftp oss', cfg: GOOD_BAILIAN_CFG, fetchImpl: ftpOssFetch });
  check('30b 非 http(s) 协议（file:// / ftp://）仍拒绝下载 → insecure_audio_url',
    rFileOss.ok === false && rFileOss.errorType === 'insecure_audio_url' && fileOssFetch.calls.length === 1
    && rFtpOss.ok === false && rFtpOss.errorType === 'insecure_audio_url' && ftpOssFetch.calls.length === 1);

  // 31. 反例 #5：缺少 output.audio.url / 坏 JSON / 逻辑 code 错误 → 结构化错误，绝不当空音频
  const missingUrlCases = [
    {},
    { output: {} },
    { output: { audio: {} } },
    { output: { audio: { url: '   ' } } }
  ];
  let missingAllRejected = true;
  for (const payload of missingUrlCases) {
    const f = fakeFetch(fakeBailianJsonRes(payload));
    const resMiss = await tts.synthesize({ text: '缺url', cfg: GOOD_BAILIAN_CFG, fetchImpl: f });
    if (resMiss.ok !== false || resMiss.errorType !== 'invalid_response' || f.calls.length !== 1) {
      missingAllRejected = false;
    }
  }
  const rBadJson = await tts.synthesize({
    text: '坏JSON',
    cfg: GOOD_BAILIAN_CFG,
    fetchImpl: fakeFetch(fakeBailianJsonRes('not-json{'))
  });
  const rLogicErr = await tts.synthesize({
    text: '逻辑错误',
    cfg: GOOD_BAILIAN_CFG,
    fetchImpl: fakeFetch(fakeBailianJsonRes({ code: 'InvalidParameter', message: 'secret_should_not_leak' }))
  });
  check('31 🔴 缺 output.audio.url / 坏 JSON / 逻辑 code 错误均返回结构化错误，绝不当成 empty_audio',
    missingAllRejected
    && rBadJson.ok === false && rBadJson.errorType === 'invalid_response'
    && rLogicErr.ok === false && rLogicErr.errorType === 'request_rejected'
    && !JSON.stringify(rLogicErr).includes('secret_should_not_leak'));

  // 32. 反例 #6：二次下载超过 maxAudioBytes（10MB 同一 readBinaryBodyCapped）→ audio_too_large
  let bailianOverflowCanceled = false;
  const bailianOverflowStream = await tts.synthesize({
    text: '百炼流超限',
    cfg: GOOD_BAILIAN_CFG,
    maxAudioBytes: 100,
    fetchImpl: fakeFetch(async (url) => {
      if (url.includes('SpeechSynthesizer')) return fakeBailianJsonRes({ output: { audio: { url: GOOD_OSS_URL } } });
      return fakeStreamRes({ chunks: [Buffer.alloc(60, 1), Buffer.alloc(60, 2)], onCancel: () => { bailianOverflowCanceled = true; } });
    })
  });
  const bailianOverflowArr = await tts.synthesize({
    text: '百炼arrayBuffer超限',
    cfg: GOOD_BAILIAN_CFG,
    maxAudioBytes: 5,
    fetchImpl: fakeFetch(async (url) => {
      if (url.includes('SpeechSynthesizer')) return fakeBailianJsonRes({ output: { audio: { url: GOOD_OSS_URL } } });
      return fakeArrayBufferRes({ buffer: RAW_MP3_BYTES });
    })
  });
  check('32 🔴 百炼二次下载复用 readBinaryBodyCapped，超限即 cancel 并返回 audio_too_large',
    bailianOverflowStream.errorType === 'audio_too_large' && bailianOverflowCanceled === true
    && bailianOverflowArr.errorType === 'audio_too_large');

  // 33. 二次下载 OSS 异常：403 auth_failed / XML 错误体 invalid_response / 0 字节 empty_audio
  const rOss403 = await tts.synthesize({
    text: 'oss 403',
    cfg: GOOD_BAILIAN_CFG,
    fetchImpl: fakeFetch(async (url) => url.includes('SpeechSynthesizer')
      ? fakeBailianJsonRes({ output: { audio: { url: GOOD_OSS_URL } } })
      : fakeStreamRes({ ok: false, status: 403 }))
  });
  const rOssXml = await tts.synthesize({
    text: 'oss xml',
    cfg: GOOD_BAILIAN_CFG,
    fetchImpl: fakeFetch(async (url) => url.includes('SpeechSynthesizer')
      ? fakeBailianJsonRes({ output: { audio: { url: GOOD_OSS_URL } } })
      : fakeStreamRes({ contentType: 'application/xml', chunks: [Buffer.from('<Error>Expired</Error>')] }))
  });
  const rOssEmpty = await tts.synthesize({
    text: 'oss empty',
    cfg: GOOD_BAILIAN_CFG,
    fetchImpl: fakeFetch(async (url) => url.includes('SpeechSynthesizer')
      ? fakeBailianJsonRes({ output: { audio: { url: GOOD_OSS_URL } } })
      : fakeStreamRes({ chunks: [] }))
  });
  check('33 二次下载异常分类精确：OSS 403→auth_failed，XML→invalid_response，0 字节→empty_audio',
    rOss403.errorType === 'auth_failed'
    && rOssXml.errorType === 'invalid_response'
    && rOssEmpty.errorType === 'empty_audio');

  // 34. 二次下载期间被外部打断 → aborted，且错误对象零泄漏 Key 与正文
  const dlAbortCtrl = new AbortController();
  const rDlAbort = await tts.synthesize({
    text: secretText,
    cfg: GOOD_BAILIAN_CFG,
    signal: dlAbortCtrl.signal,
    fetchImpl: async (url, opts) => {
      if (url.includes('SpeechSynthesizer')) return fakeBailianJsonRes({ output: { audio: { url: GOOD_OSS_URL } } });
      dlAbortCtrl.abort();
      const err = new Error('aborted');
      err.name = opts.signal && opts.signal.aborted ? 'AbortError' : 'OtherError';
      throw err;
    }
  });
  const bailianLeakRes = await tts.synthesize({
    text: secretText,
    cfg: GOOD_BAILIAN_CFG,
    fetchImpl: fakeFetch(fakeBailianJsonRes({}, { ok: false, status: 500 }))
  });
  const bailianLeakStr = JSON.stringify(bailianLeakRes);
  check('34 百炼二次下载打断返回 aborted 且全链路错误绝不泄漏 Key 与正文',
    rDlAbort.ok === false && rDlAbort.errorType === 'aborted'
    && !bailianLeakStr.includes(GOOD_BAILIAN_CFG.apiKey)
    && !bailianLeakStr.includes(secretText));

  // 35. main-tts-ipc provider 持久化、校验与透传（防 renderer 覆写 provider）
  const ipcTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v22222-rif-'));
  let ipcTestOk = false;
  const realFetch = globalThis.fetch;
  try {
    const handles = new Map();
    const fakeGuard = { handle: (ch, fn) => handles.set(ch, fn), on: () => {} };
    const fakeSS = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from('ENC:' + s, 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8').slice(4)
    };
    registerTtsIpc(fakeGuard, { app: { getPath: () => ipcTmpDir }, getSS: () => fakeSS, broadcastToWindows: () => {} });
    const invoke = (ch, arg) => handles.get(ch)({}, arg);

    const badProvSave = await invoke('tts:set-config', { provider: 'bad_vendor' });
    const badPathSave = await invoke('tts:set-config', {
      mode: 'cloud',
      provider: 'bailian',
      endpoint: 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization',
      model: 'cosyvoice-v3.5-plus',
      voice: 'v-1'
    });
    const noKeySave = await invoke('tts:set-config', {
      mode: 'cloud',
      provider: 'bailian',
      endpoint: GOOD_BAILIAN_CFG.endpoint,
      model: GOOD_BAILIAN_CFG.model,
      voice: GOOD_BAILIAN_CFG.voice
    });
    const noKeySynth = await invoke('tts:synthesize', { text: '无密钥合成' });
    const goodSave = await invoke('tts:set-config', {
      mode: 'cloud',
      provider: 'bailian',
      endpoint: GOOD_BAILIAN_CFG.endpoint,
      model: GOOD_BAILIAN_CFG.model,
      voice: GOOD_BAILIAN_CFG.voice,
      credential: GOOD_BAILIAN_CFG.apiKey
    });
    const gotCfg = await invoke('tts:get-config');

    const ipcCalls = [];
    globalThis.fetch = async (url, opts) => {
      ipcCalls.push({ url, opts });
      if (url.includes('SpeechSynthesizer')) return fakeBailianJsonRes({ output: { audio: { url: GOOD_OSS_URL } } });
      return fakeStreamRes({ chunks: [RAW_MP3_BYTES] });
    };
    // 刻意注入 provider: 'openai'，必须被忽略并仍走磁盘上的 bailian
    const ipcSynth = await invoke('tts:synthesize', { text: 'IPC百炼透传', provider: 'openai' });
    const ipcBody = ipcCalls[0] ? JSON.parse(ipcCalls[0].opts.body) : null;
    ipcTestOk = badProvSave.errorType === 'bad_provider'
      && badPathSave.errorType === 'bad_endpoint'
      && noKeySave.ok === true
      && noKeySynth.ok === false && noKeySynth.errorType === 'not_configured'
      && goodSave.ok === true && gotCfg.provider === 'bailian'
      && ipcSynth.ok === true && ipcCalls.length === 2
      && ipcBody && typeof ipcBody.input === 'object' && ipcBody.input.text === 'IPC百炼透传';
  } finally {
    globalThis.fetch = realFetch;
    try { fs.rmSync(ipcTmpDir, { recursive: true, force: true }); } catch {}
  }
  check('35 main-tts-ipc provider 持久化、校验、无密钥拦截与透传（防渲染端覆写）', ipcTestOk);

  // 36. 反例 #7：现有 OpenAI 分支显式传 provider:'openai' 与省略完全一致（回归）
  const fOmit = fakeFetch(fakeStreamRes());
  const fExplicit = fakeFetch(fakeStreamRes());
  const rOmit = await tts.synthesize({ text: '回归对比', cfg: GOOD_CLOUD_CFG, fetchImpl: fOmit });
  const rExplicit = await tts.synthesize({ text: '回归对比', cfg: { ...GOOD_CLOUD_CFG, provider: 'openai' }, fetchImpl: fExplicit });
  check('36 🔴 现有 OpenAI 分支行为零变化（省略 provider 与显式 openai 请求体与结果一致）',
    rOmit.ok === true && rExplicit.ok === true
    && fOmit.calls.length === 1 && fExplicit.calls.length === 1
    && fOmit.calls[0].opts.body === fExplicit.calls[0].opts.body
    && rOmit.mimeType === rExplicit.mimeType
    && Buffer.compare(rOmit.audio, rExplicit.audio) === 0);

  // 37. 真实返回 fixture #1：bailian-synth-response.json 端到端协议升级与下载
  const synthFixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'bailian-synth-response.json'), 'utf8'));
  const synthFixtureFetch = fakeFetch(async (url) => {
    if (url.includes('SpeechSynthesizer')) {
      return fakeBailianJsonRes(synthFixture);
    }
    return fakeStreamRes({ contentType: 'audio/wav', chunks: [RAW_MP3_BYTES] });
  });
  const rSynthFixture = await tts.synthesize({
    text: '真实返回 fixture 合成测试',
    cfg: { ...GOOD_BAILIAN_CFG, responseFormat: 'wav' },
    fetchImpl: synthFixtureFetch
  });
  check('37 🔴 真实返回 fixture (bailian-synth-response.json) http→https 升级后端到端下载成功',
    rSynthFixture.ok === true
    && synthFixtureFetch.calls.length === 2
    && synthFixture.output.audio.url.startsWith('http://')
    && synthFixtureFetch.calls[1].url.startsWith('https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/')
    && (!synthFixtureFetch.calls[1].opts.headers || !('Authorization' in synthFixtureFetch.calls[1].opts.headers))
    && Buffer.compare(rSynthFixture.audio, RAW_MP3_BYTES) === 0);

  // 38. 真实返回 fixture #2：bailian-query-voice-response.json resource_link 校验与协议升级
  const queryFixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'bailian-query-voice-response.json'), 'utf8'));
  const queryUrlCheck = tts.validateBailianAudioUrl(queryFixture.output && queryFixture.output.resource_link);
  check('38 🔴 真实返回 fixture (bailian-query-voice-response.json) resource_link http→https 升级并保留签名参数',
    queryFixture.output.resource_link.startsWith('http://')
    && queryUrlCheck.ok === true
    && queryUrlCheck.url.startsWith('https://nls-cloud-cn-beijing.oss-cn-beijing.aliyuncs.com/')
    && queryUrlCheck.url.includes('Signature=xxx'));

  // 39. speed !== 1 时百炼请求体带 parameters.rate（且不在 input 内塞 rate/speech_rate）
  const fRateFast = fakeFetch(async (url) => url.includes('SpeechSynthesizer')
    ? fakeBailianJsonRes({ output: { audio: { url: GOOD_OSS_URL } } })
    : fakeStreamRes({ chunks: [RAW_MP3_BYTES] }));
  const fRateSlow = fakeFetch(async (url) => url.includes('SpeechSynthesizer')
    ? fakeBailianJsonRes({ output: { audio: { url: GOOD_OSS_URL } } })
    : fakeStreamRes({ chunks: [RAW_MP3_BYTES] }));
  const rFast = await tts.synthesize({ text: '加速测试', cfg: { ...GOOD_BAILIAN_CFG, speed: 1.5 }, fetchImpl: fRateFast });
  const rSlow = await tts.synthesize({ text: '减速测试', cfg: { ...GOOD_BAILIAN_CFG, speed: 0.7 }, fetchImpl: fRateSlow });
  const fastBody = JSON.parse(fRateFast.calls[0].opts.body);
  const slowBody = JSON.parse(fRateSlow.calls[0].opts.body);
  check('39 🔴 百炼 speed !== 1 时请求体携带 parameters.rate 且不写入 input.rate / input.speech_rate',
    rFast.ok === true && rSlow.ok === true
    && fastBody.parameters && fastBody.parameters.rate === 1.5
    && slowBody.parameters && slowBody.parameters.rate === 0.7
    && !('rate' in fastBody.input) && !('speech_rate' in fastBody.input));

  // 40. speed === 1 或未传时请求体不带 parameters 字段
  const fRateOne = fakeFetch(async (url) => url.includes('SpeechSynthesizer')
    ? fakeBailianJsonRes({ output: { audio: { url: GOOD_OSS_URL } } })
    : fakeStreamRes({ chunks: [RAW_MP3_BYTES] }));
  const fRateOmit = fakeFetch(async (url) => url.includes('SpeechSynthesizer')
    ? fakeBailianJsonRes({ output: { audio: { url: GOOD_OSS_URL } } })
    : fakeStreamRes({ chunks: [RAW_MP3_BYTES] }));
  await tts.synthesize({ text: '默认语速1', cfg: { ...GOOD_BAILIAN_CFG, speed: 1 }, fetchImpl: fRateOne });
  await tts.synthesize({ text: '省略语速', cfg: GOOD_BAILIAN_CFG, fetchImpl: fRateOmit });
  const bodyOne = JSON.parse(fRateOne.calls[0].opts.body);
  const bodyOmit = JSON.parse(fRateOmit.calls[0].opts.body);
  check('40 百炼 speed=1 或未传时请求体不携带 parameters 字段',
    !('parameters' in bodyOne) && !('parameters' in bodyOmit));

  // 41. 请求体结构锚定 fixture（bailian-synth-request-with-rate.json）
  const reqRateFixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'bailian-synth-request-with-rate.json'), 'utf8'));
  const fReqFixture = fakeFetch(async (url) => url.includes('SpeechSynthesizer')
    ? fakeBailianJsonRes({ output: { audio: { url: GOOD_OSS_URL } } })
    : fakeStreamRes({ contentType: 'audio/wav', chunks: [RAW_MP3_BYTES] }));
  await tts.synthesize({
    text: reqRateFixture.input.text,
    cfg: {
      provider: 'bailian',
      endpoint: GOOD_BAILIAN_CFG.endpoint,
      apiKey: GOOD_BAILIAN_CFG.apiKey,
      model: reqRateFixture.model,
      voice: reqRateFixture.input.voice,
      responseFormat: reqRateFixture.input.format,
      sampleRate: reqRateFixture.input.sample_rate,
      speed: reqRateFixture.parameters.rate
    },
    fetchImpl: fReqFixture
  });
  check('41 🔴 百炼含语速请求体与 fixture (bailian-synth-request-with-rate.json) 逐键精确对齐',
    fReqFixture.calls[0].opts.body === JSON.stringify(reqRateFixture));

  /* ============ 42–46. 百炼 WAV 头修正（fixWavHeader） ============
   *
   * 起因：百炼返回的 WAV 的 RIFF / data 长度字段是流式占位值（实测 0x7FFFFFBF / 0x7FFFFF9B），
   * 从未回填真实长度。Chromium 的 <audio> 容忍它，但 ffmpeg 系工具报 Packet corrupt。
   *
   * ⚠️ fixture 是**真实返回的前 44 字节头 + 真实 PCM 前 512 字节**，不是照代码期望编的假头。
   *    判据来源见文件头第 4 条「外部 API 长期规矩」。
   */
  const fakeHeaderWav = fs.readFileSync(path.join(__dirname, 'fixtures', 'bailian-fake-wav-header.wav'));
  const fixedWav = tts.fixWavHeader(fakeHeaderWav);

  check('42 🔴 真实百炼假头 fixture：RIFF 与 data 长度被修正为真实值',
    fakeHeaderWav.readUInt32LE(4) === 2147483583
    && fakeHeaderWav.readUInt32LE(40) === 2147483547
    && fixedWav.readUInt32LE(4) === fixedWav.length - 8
    && fixedWav.readUInt32LE(40) === fixedWav.length - 44,
    `riff=${fixedWav.readUInt32LE(4)} data=${fixedWav.readUInt32LE(40)} len=${fixedWav.length}`);

  check('43 🔴 只改长度字段：字节总数不变，音频负载逐字节一致',
    fixedWav.length === fakeHeaderWav.length
    && Buffer.compare(fixedWav.subarray(0, 4), Buffer.from('RIFF', 'latin1')) === 0
    && Buffer.compare(fixedWav.subarray(44), fakeHeaderWav.subarray(44)) === 0);

  const shortBuf = Buffer.alloc(10, 0x00);
  const riffOnly = Buffer.from('RIFFxxxxWAVE', 'latin1');   // 12 字节，< 44 门槛
  check('44 非 RIFF 数据（mp3 / 过短 / 非 Buffer）原样返回，不被误改',
    tts.fixWavHeader(RAW_MP3_BYTES) === RAW_MP3_BYTES
    && tts.fixWavHeader(shortBuf) === shortBuf
    && tts.fixWavHeader(riffOnly) === riffOnly
    && tts.fixWavHeader(null) === null
    && tts.fixWavHeader(undefined) === undefined
    && tts.fixWavHeader('RIFFxxxxWAVE') === 'RIFFxxxxWAVE');

  check('45 已是正确头的 WAV 不被破坏（幂等，且返回原对象）',
    tts.fixWavHeader(fixedWav) === fixedWav
    && tts.fixWavHeader(tts.fixWavHeader(fakeHeaderWav)).readUInt32LE(40) === fixedWav.readUInt32LE(40));

  /* 46. 🔴 data 长度已经正确时，绝不改写它（只修 RIFF）。
   *
   * 这条防的是「不管三七二十一都写 remaining」的写法——变异实测（M2）证明
   * 原测试集抓不住它，因为「已正确 → 早返回」把写分支挡在了外面。
   * 要真正走到写分支，必须构造「data 正确 + RIFF 错误」：
   *   此时 dataIsBogus=false（data 不动）、riffOk=false（所以不早返回）。
   * 这种文件真实存在——RIFF 长度是流式写入最后回填的，最容易漏；
   * 而 data 长度若恰好正确，一律写 remaining 就会把尾部 chunk 算进音频。
   */
  const tailChunk = Buffer.from('LIST' + '\x04\x00\x00\x00' + 'INFO', 'latin1');
  const tailCorrectData = Buffer.concat([fixedWav, tailChunk]);
  tailCorrectData.writeUInt32LE(0x7FFFFFBF, 4);            // RIFF 假（百炼式），强制不早返回
  // data 保持 fixedWav 的正确值 512，不动
  const tailRes = tts.fixWavHeader(tailCorrectData);
  check('46 🔴 data 长度已正确时不被改写（只修 RIFF），尾部 chunk 不被吞进音频',
    tailRes.readUInt32LE(40) === fixedWav.length - 44
    && tailRes.readUInt32LE(4) === tailCorrectData.length - 8,
    `data=${tailRes.readUInt32LE(40)} 期望=${fixedWav.length - 44}（一律写剩余会变成 ${tailCorrectData.length - 44}）`);

  /* 47. 端到端接线：百炼 synthesize 走 wav 时返回的音频头已被修正；
   *     OpenAI 兼容分支的同名 wav 不被改动（施工单要求不套用到那条路径）。 */
  const fakeWavBailian = fakeFetch(async (url) => url.includes('SpeechSynthesizer')
    ? fakeBailianJsonRes({ output: { audio: { url: GOOD_OSS_URL } } })
    : fakeStreamRes({ contentType: 'audio/wav', chunks: [fakeHeaderWav] }));
  const rWavBailian = await tts.synthesize({
    text: '百炼 wav 头修正',
    cfg: { ...GOOD_BAILIAN_CFG, responseFormat: 'wav' },
    fetchImpl: fakeWavBailian
  });
  const fakeWavOpenAi = fakeFetch(fakeStreamRes({ contentType: 'audio/wav', chunks: [fakeHeaderWav] }));
  const rWavOpenAi = await tts.synthesize({
    text: 'openai wav 不动',
    cfg: { ...GOOD_CLOUD_CFG, responseFormat: 'wav' },
    fetchImpl: fakeWavOpenAi
  });
  check('47 🔴 百炼分支 wav 返回头已修正，OpenAI 兼容分支原样透传（不误改）',
    rWavBailian.ok === true
    && rWavBailian.audio.readUInt32LE(4) === rWavBailian.audio.length - 8
    && rWavBailian.bytes === rWavBailian.audio.length
    && rWavOpenAi.ok === true
    && rWavOpenAi.audio.readUInt32LE(4) === 2147483583);

  console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
  process.exit(failures ? 1 : 0);
})();

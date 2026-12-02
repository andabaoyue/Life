/**
 * test/v223a-tts-wiring.test.js
 *
 * v2.2.3-a 第 2–5 步门禁（22 项）：
 *   1. main-tts-ipc：加密凭据隔离、换 origin 清旧密钥、本地免 Key 合成、防 renderer 覆写端点、tts:stop 中止与跨窗广播；
 *   2. ui-tts-player：句末白名单（避开小数点/缩写、逗号累积、超长软切）、stripState 剥标记、双后端（audio/browser）、流式增量与代际号丢弃；
 *   3. 静态接线与打包闭包：preload 零密钥词、main.js 注册、chat.js 双入口 Barge-in、试听绕开 api.send、四份打包闭包与双语 i18n。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { registerTtsIpc } = require('../src/main-tts-ipc');
const { splitSentences, sanitizeForSpeech, createTtsPlayer } = require('../ui-tts-player');
const { stripState, setMarkContext } = require('../ui-chat-render');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}

const tempDirs = [];
function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v22222-rif-'));
  tempDirs.push(d);
  return d;
}
process.on('exit', () => {
  for (const d of tempDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

function fnBody(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{');
  const m = re.exec(src);
  if (!m) return '';
  const start = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  return src.slice(start);
}

function stripComments(src) {
  return String(src || '').replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

function makeFakeSafeStorage(available = true) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (s) => Buffer.from('ENC:' + s, 'utf8'),
    decryptString: (b) => {
      const s = Buffer.from(b).toString('utf8');
      if (!s.startsWith('ENC:')) throw new Error('bad cipher');
      return s.slice(4);
    }
  };
}

function makeFakeIpcGuard() {
  const handles = new Map();
  const listeners = new Map();
  return {
    handle: (ch, fn) => handles.set(ch, fn),
    on: (ch, fn) => listeners.set(ch, fn),
    invoke: (ch, arg, sender) => handles.get(ch)({ sender }, arg),
    emit: (ch, arg, sender) => listeners.get(ch)({ sender }, arg)
  };
}

(async () => {
  console.log('--- v2.2.3-a TTS IPC + 播放器 + 接线门禁 ---');

  /* ============ 一、main-tts-ipc 运行时契约（8 项） ============ */
  const dir = tmpDir();
  const guard = makeFakeIpcGuard();
  const broadcasts = [];
  registerTtsIpc(guard, {
    app: { getPath: () => dir },
    getSS: () => makeFakeSafeStorage(true),
    broadcastToWindows: (ch, payload, opts) => broadcasts.push({ ch, payload, opts })
  });

  const initCfg = await guard.invoke('tts:get-config');
  check('1 tts:get-config 默认关闭且无密钥',
    initCfg.ok === true && initCfg.mode === 'off' && initCfg.hasKey === false);

  const cloudSave = await guard.invoke('tts:set-config', {
    mode: 'cloud',
    endpoint: 'https://api.example.com/v1/audio/speech',
    model: 'tts-1',
    voice: 'alloy',
    credential: 'sk-tts-live-secret-999'
  });
  const afterCloudCfg = await guard.invoke('tts:get-config');
  check('2 云端配置加密存盘且 get-config 绝不回显明文密钥',
    cloudSave.ok === true && cloudSave.encrypted === true
    && afterCloudCfg.hasKey === true && afterCloudCfg.encrypted === true
    && !JSON.stringify(afterCloudCfg).includes('sk-tts-live-secret-999'));

  const badMode = await guard.invoke('tts:set-config', { mode: 'invalid_mode' });
  const badHttp = await guard.invoke('tts:set-config', { mode: 'cloud', endpoint: 'http://api.example.com/v1/audio/speech' });
  check('3 非法 mode 与公网明文 HTTP 均被配置保存口拦截',
    badMode.ok === false && badMode.errorType === 'bad_mode'
    && badHttp.ok === false && badHttp.errorType === 'insecure_endpoint');

  await guard.invoke('tts:set-config', {
    mode: 'cloud',
    endpoint: 'https://other.example.com/v1/audio/speech',
    model: 'tts-1',
    voice: 'nova'
  });
  const afterOriginSwitch = await guard.invoke('tts:get-config');
  check('4 切换云端 origin 且未传新凭据时自动清除旧密钥（防跨源外泄）',
    afterOriginSwitch.hasKey === false);

  // 5. 云端缺密钥时 tts:synthesize 拒收；且渲染端传 endpoint/apiKey 无法覆盖磁盘配置
  const cloudNoKeySynth = await guard.invoke('tts:synthesize', {
    text: '你好',
    endpoint: 'http://127.0.0.1:9880/v1/audio/speech',
    apiKey: 'injected'
  });
  check('5 云端无 Key 时合成拒收 not_configured，且无法被渲染端注入 endpoint 绕过',
    cloudNoKeySynth.ok === false && cloudNoKeySynth.errorType === 'not_configured');

  // 6. 本地部署无需密钥即可合成
  await guard.invoke('tts:set-config', {
    mode: 'local',
    endpoint: 'http://127.0.0.1:9880/v1/audio/speech',
    model: 'kokoro',
    voice: ''
  });
  const realFetch = globalThis.fetch;
  const fetchCalls = [];
  const sampleMp3 = Buffer.from([0xFF, 0xFB, 0x90, 0x00, 0x41]);
  globalThis.fetch = async (url, opts) => {
    fetchCalls.push({ url, opts });
    return {
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'audio/mpeg' : null) },
      async arrayBuffer() { return sampleMp3.buffer.slice(sampleMp3.byteOffset, sampleMp3.byteOffset + sampleMp3.byteLength); }
    };
  };
  let localSynth;
  try {
    localSynth = await guard.invoke('tts:synthesize', { text: '本地合成测试' });
  } finally {
    globalThis.fetch = realFetch;
  }
  check('6 🔴 本地模式无 Key 可直接合成并返回二进制音频（无 Authorization 头）',
    localSynth.ok === true
    && localSynth.bytes === sampleMp3.length
    && fetchCalls.length === 1
    && fetchCalls[0].url === 'http://127.0.0.1:9880/v1/audio/speech'
    && !('Authorization' in fetchCalls[0].opts.headers));

  // 7. clear-key 清理凭据
  await guard.invoke('tts:set-config', {
    mode: 'cloud',
    endpoint: 'https://api.example.com/v1/audio/speech',
    model: 'tts-1',
    voice: 'alloy',
    credential: 'sk-clear-me'
  });
  const cleared = await guard.invoke('tts:clear-key');
  const afterClear = await guard.invoke('tts:get-config');
  check('7 tts:clear-key 彻底清除凭据', cleared.ok === true && afterClear.hasKey === false);

  // 8. tts:stop 中止在飞合成请求并向全部窗口广播 tts-stop
  await guard.invoke('tts:set-config', {
    mode: 'local',
    endpoint: 'http://127.0.0.1:9880/v1/audio/speech',
    model: 'kokoro'
  });
  broadcasts.length = 0;
  globalThis.fetch = (_url, opts) => new Promise((_resolve, reject) => {
    if (opts.signal.aborted) {
      const e = new Error('aborted'); e.name = 'AbortError'; reject(e); return;
    }
    opts.signal.addEventListener('abort', () => {
      const e = new Error('aborted'); e.name = 'AbortError'; reject(e);
    }, { once: true });
  });
  let abortedSynth;
  try {
    const p = guard.invoke('tts:synthesize', { text: '会被打断的一句' });
    setTimeout(() => { guard.emit('tts:stop', { reason: 'user_mic' }); }, 20);
    abortedSynth = await p;
  } finally {
    globalThis.fetch = realFetch;
  }
  const hasStopBroadcast = broadcasts.some((b) => b.ch === 'tts-stop' && b.payload && b.payload.reason === 'user_mic');
  check('8 tts:stop 中止在飞请求返回 aborted 并向双窗广播 tts-stop',
    abortedSynth.ok === false && abortedSynth.errorType === 'aborted' && hasStopBroadcast);

  /* ============ 二、ui-tts-player 播放器与切句（9 项） ============ */
  const sp1 = splitSentences('今天天气真好。我们去散步吧！好不好？', { flush: false });
  check('9 splitSentences 按中文句末白名单（。！？）切分',
    sp1.sentences.length === 3 && sp1.rest === '');

  const sp2 = splitSentences('现在是 v2.2.3 版本，圆周率约 3.14，Mr. Li 说得对，虽然有点长但我先用逗号接着看，', { flush: false });
  const longText = '这是一个没有句号但超过一百二十个字的连续段落，中间包含逗号，'.repeat(5);
  const spLong = splitSentences(longText, { flush: false, maxSoftLen: 120 });
  check('10 splitSentences 避开小数点/版本号/缩写、逗号累积不切、超 120 字软切',
    sp2.sentences.length === 0 && spLong.sentences.length >= 1 && spLong.sentences[0].length <= 120);

  setMarkContext({
    STATES: ['happy', 'thinking'],
    knownWear: new Set(['gothic_black_01']),
    wearCandidates: ['wear:gothic_black_01']
  });
  const cleaned = sanitizeForSpeech('**你好**呀，看看 `代码` [wear:gothic_black_01][state:happy]', stripState);
  check('11 sanitizeForSpeech 复用 stripState 剥离内部标记并清 Markdown 装饰符',
    cleaned === '你好呀，看看 代码',
    cleaned);

  // 12. audio 后端播放与 Blob URL 自动回收
  const revokedUrls = [];
  let playedCount = 0;
  let onStopCb = null;
  const mockApi = {
    sendCount: 0,
    stopCount: 0,
    send: async () => { mockApi.sendCount++; return { ok: true }; },
    tts: {
      getConfig: async () => ({ ok: true, mode: 'local', autoSpeak: true }),
      synthesize: async () => ({ ok: true, audio: new Uint8Array([1, 2, 3]), mimeType: 'audio/mpeg' }),
      stop: () => { mockApi.stopCount++; },
      onStop: (cb) => { onStopCb = cb; return () => {}; },
      onConfigChanged: () => () => {}
    }
  };
  class FakeAudio {
    constructor(src) { this.src = src; }
    play() {
      playedCount++;
      setTimeout(() => { if (this.onended) this.onended(); }, 5);
      return Promise.resolve();
    }
    pause() {}
  }
  const fakeUrl = {
    createObjectURL: () => 'blob:mock-1',
    revokeObjectURL: (u) => { revokedUrls.push(u); }
  };
  const pAudio = createTtsPlayer({ api: mockApi, stripState, AudioCtor: FakeAudio, URLObj: fakeUrl, speechSynthesisObj: null, UtteranceCtor: null });
  await pAudio.refreshConfig();
  pAudio.feedStreamText('第一句完成了。第');
  await new Promise((r) => setTimeout(r, 30));
  pAudio.flushStream('第一句完成了。第二句也结束了');
  await new Promise((r) => setTimeout(r, 40));
  check('12 audio 后端流式切句播放且自动 revokeObjectURL 不泄漏内存',
    playedCount === 2 && revokedUrls.length === 2);

  // 13. browser 后端播放与无引擎诚实报错
  const spoken = [];
  class FakeUtterance { constructor(t) { this.text = t; } }
  const fakeSynth = {
    getVoices: () => [{ name: 'Microsoft Xiaoxiao', voiceURI: 'xiaoxiao', lang: 'zh-CN' }],
    speak: (u) => { spoken.push(u); setTimeout(() => { if (u.onend) u.onend(); }, 5); },
    cancel: () => {}
  };
  const browserErrors = [];
  const pBrowser = createTtsPlayer({
    api: { tts: { getConfig: async () => ({ ok: true, mode: 'browser', autoSpeak: true, browserVoice: 'xiaoxiao', browserRate: 1.2, browserPitch: 1.1 }) } },
    stripState,
    speechSynthesisObj: fakeSynth,
    UtteranceCtor: FakeUtterance,
    onError: (e) => browserErrors.push(e)
  });
  await pBrowser.refreshConfig();
  pBrowser.speakPreview('浏览器试听测试');
  await new Promise((r) => setTimeout(r, 30));
  const missingErrors = [];
  const pMissing = createTtsPlayer({
    api: { tts: { getConfig: async () => ({ ok: true, mode: 'browser', autoSpeak: true }) } },
    stripState,
    speechSynthesisObj: null,
    UtteranceCtor: null,
    onError: (e) => missingErrors.push(e)
  });
  await pMissing.refreshConfig();
  pMissing.speakPreview('不可用');
  await new Promise((r) => setTimeout(r, 20));
  check('13 browser 后端正确传参语音包并播放，无引擎时如实报 browser_unavailable',
    spoken.length === 1 && spoken[0].voice.voiceURI === 'xiaoxiao' && spoken[0].rate === 1.2
    && browserErrors.length === 0 && missingErrors.includes('browser_unavailable'));

  // 14. feedStreamText 渐进吐字不会重复朗读
  const synthInputs = [];
  const pStream = createTtsPlayer({
    api: {
      tts: {
        getConfig: async () => ({ ok: true, mode: 'local', autoSpeak: true }),
        synthesize: async ({ text }) => { synthInputs.push(text); return { ok: true, audio: new Uint8Array([9]), mimeType: 'audio/mpeg' }; }
      }
    },
    stripState,
    AudioCtor: FakeAudio,
    URLObj: fakeUrl,
    speechSynthesisObj: null,
    UtteranceCtor: null
  });
  await pStream.refreshConfig();
  pStream.feedStreamText('你好');
  pStream.feedStreamText('你好呀。再');
  pStream.feedStreamText('你好呀。再见啦');
  pStream.flushStream('你好呀。再见啦[state:happy]');
  await new Promise((r) => setTimeout(r, 50));
  check('14 feedStreamText + flushStream 渐进吐字不重复朗读且剥离尾部标记',
    synthInputs.length === 2 && synthInputs[0] === '你好呀。' && synthInputs[1] === '再见啦',
    JSON.stringify(synthInputs));

  // 15. stop() 递增 generation 丢弃过时在飞合成
  let stalePlayCount = 0;
  class CountAudio extends FakeAudio { play() { stalePlayCount++; return super.play(); } }
  const pStale = createTtsPlayer({
    api: {
      tts: {
        getConfig: async () => ({ ok: true, mode: 'local', autoSpeak: true }),
        synthesize: () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, audio: new Uint8Array([1]), mimeType: 'audio/mpeg' }), 30)),
        stop: () => {}
      }
    },
    stripState,
    AudioCtor: CountAudio,
    URLObj: fakeUrl,
    speechSynthesisObj: null,
    UtteranceCtor: null
  });
  await pStale.refreshConfig();
  pStale.speakPreview('将被打断的慢音频');
  pStale.stop('barge_in');
  await new Promise((r) => setTimeout(r, 60));
  check('15 stop() 递增代际号彻底丢弃过时在飞合成结果',
    stalePlayCount === 0 && pStale.getState().generation > 0);

  // 16. 跨窗 onStop 广播仅调 stopLocal()，绝不回环发 api.tts.stop()
  const beforeStopCount = mockApi.stopCount;
  if (onStopCb) onStopCb({ reason: 'other_window' });
  check('16 跨窗 onStop 仅本地静音，不回环再发 api.tts.stop',
    mockApi.stopCount === beforeStopCount);

  // 17. speakPreview 绝不调用 api.send()
  pAudio.speakPreview('预览短句');
  await new Promise((r) => setTimeout(r, 25));
  check('17 speakPreview 试听严格绕开 api.send()（绝不污染 Brain / 记忆）',
    mockApi.sendCount === 0);

  /* ============ 三、静态接线、双入口 Barge-in 与闭包（6 项） ============ */
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const chatSrc = fs.readFileSync(path.join(ROOT, 'chat.js'), 'utf8');
  const settingsSrc = fs.readFileSync(path.join(ROOT, 'ui-settings.js'), 'utf8');
  const i18nSrc = fs.readFileSync(path.join(ROOT, 'ui-i18n.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(ROOT, 'chat.html'), 'utf8');

  check('18 preload.js 暴露 tts 通道且全文零 apiKey 等密钥字段名',
    preloadSrc.includes("ipcRenderer.invoke('tts:synthesize'")
    && preloadSrc.includes("ipcRenderer.send('tts:stop'")
    && !/\bapiKey\b/.test(preloadSrc));

  check('19 main.js 注册 registerTtsIpc 并传入 broadcastToWindows',
    mainSrc.includes("require('./src/main-tts-ipc')")
    && /registerTtsIpc\s*\(\s*ipcGuard\s*,\s*\{\s*app\s*,\s*getSS\s*,\s*broadcastToWindows\s*\}\s*\)/.test(mainSrc));

  const submitBody = stripComments(fnBody(chatSrc, 'submit'));
  const startRecBody = stripComments(fnBody(chatSrc, 'startRecording'));
  check('20 🔴 chat.js 在 submit() 与 startRecording() 双入口均触发 Barge-in 打断',
    submitBody.includes('ttsPlayer.stop(')
    && startRecBody.includes('ttsPlayer.stop(')
    && chatSrc.includes('ttsPlayer.feedStreamText(')
    && chatSrc.includes('ttsPlayer.flushStream('));

  const previewBody = stripComments(fnBody(settingsSrc, 'previewTts'));
  check('21 ui-settings.js previewTts（剥注释）零 api.send() / Brain.ask() 调用',
    previewBody.length > 0 && !/api\.send|Brain|\.ask\s*\(/.test(previewBody));

  const builderYml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
  const asarCheck = fs.readFileSync(path.join(ROOT, 'tools', 'asar-check.js'), 'utf8');
  const releaseCheck = fs.readFileSync(path.join(ROOT, 'tools', 'release-check.js'), 'utf8');
  const artFresh = fs.readFileSync(path.join(ROOT, 'tools', 'artifact-freshness.js'), 'utf8');
  check('22 打包闭包 4 处 + 双 HTML + 双语 i18n 全部包含 ui-tts-player.js 与 tts.* 词条',
    builderYml.includes('ui-tts-player.js')
    && asarCheck.includes('ui-tts-player.js')
    && releaseCheck.includes('ui-tts-player.js')
    && artFresh.includes('ui-tts-player.js')
    && indexHtml.includes('ui-tts-player.js')
    && chatHtml.includes('ui-tts-player.js')
    && i18nSrc.includes("'tts.previewSample'")
    && i18nSrc.includes("'Voice Output (optional)'"));

  let offSynthCalls = 0;
  let offBrowserSpoken = 0;
  const offSynthMock = {
    getVoices: () => [{ name: 'Mock Voice', voiceURI: 'mock', lang: 'zh-CN' }],
    speak: () => { offBrowserSpoken++; },
    cancel: () => {}
  };
  const pOff = createTtsPlayer({
    api: {
      tts: {
        getConfig: async () => ({ ok: true, mode: 'off', autoSpeak: true }),
        synthesize: async () => { offSynthCalls++; return { ok: true, audio: new Uint8Array([1]), mimeType: 'audio/mpeg' }; }
      }
    },
    stripState,
    AudioCtor: FakeAudio,
    URLObj: fakeUrl,
    speechSynthesisObj: offSynthMock,
    UtteranceCtor: FakeUtterance
  });
  await pOff.refreshConfig();
  pOff.feedStreamText('你好。');
  pOff.flushStream('你好。再见。');
  const previewOk = pOff.speakPreview('试听');
  await new Promise((r) => setTimeout(r, 20));
  check('23 mode=off 时即使 autoSpeak=true 也绝不朗读且不回退浏览器引擎',
    offSynthCalls === 0 && offBrowserSpoken === 0 && previewOk === false,
    `synth=${offSynthCalls}, browser=${offBrowserSpoken}, previewOk=${previewOk}`);

  // 24. 🔴 tts:stop 广播排除发起窗口，防止 speakPreview 被自己回声杀停静音
  broadcasts.length = 0;
  const senderWin = { id: 'main-webContents' };
  const otherWin = { id: 'chat-webContents' };
  guard.emit('tts:stop', { reason: 'preview' }, senderWin);
  const stopBcast = broadcasts.find((b) => b.ch === 'tts-stop');
  const winIpcSrc = fs.readFileSync(path.join(ROOT, 'src', 'main-window-ipc.js'), 'utf8');
  const winIpcFiltersSender = /excludeWebContents/.test(winIpcSrc) && /w\.webContents !== exclude/.test(winIpcSrc);
  const mainForwardsBroadcastOpts = /const\s+broadcastToWindows\s*=\s*\(\s*channel\s*,\s*payload\s*,\s*opts\s*\)\s*=>\s*windowMgr\.broadcastToWindows\(\s*channel\s*,\s*payload\s*,\s*opts\s*\)/.test(mainSrc);

  // 模拟真实双窗异步回传：未排除 otherWin 收到 onStop，发起者 senderWin 不收到自己的 tts-stop
  let senderOnStopCb = null;
  let otherOnStopCb = null;
  let senderStartCalls = 0;
  let senderEndCalls = 0;
  const senderSpoken = [];
  let senderCanceled = 0;
  const senderSynth = {
    getVoices: () => [{ name: 'Microsoft Huihui Desktop', voiceURI: 'huihui', lang: 'zh-CN' }],
    speak: (u) => {
      senderSpoken.push(u);
      setTimeout(() => { if (u.onend) u.onend(); }, 15);
    },
    cancel: () => { senderCanceled++; },
    speaking: false,
    pending: false
  };
  let otherStoppedCount = 0;
  const senderPlayer = createTtsPlayer({
    api: {
      tts: {
        getConfig: async () => ({ ok: true, mode: 'browser', autoSpeak: true }),
        stop: (reason) => {
          setTimeout(() => {
            if (otherOnStopCb) otherOnStopCb({ reason });
            // senderPlayer 不应被自己的 tts:stop 回播打断
          }, 2);
        },
        onStop: (cb) => { senderOnStopCb = cb; return () => {}; }
      }
    },
    stripState,
    speechSynthesisObj: senderSynth,
    UtteranceCtor: FakeUtterance,
    onStart: () => { senderStartCalls++; },
    onEnd: () => { senderEndCalls++; }
  });
  const otherPlayer = createTtsPlayer({
    api: {
      tts: {
        getConfig: async () => ({ ok: true, mode: 'browser', autoSpeak: true }),
        onStop: (cb) => { otherOnStopCb = cb; return () => {}; }
      }
    },
    stripState,
    speechSynthesisObj: { cancel: () => { otherStoppedCount++; }, speaking: true, pending: false },
    UtteranceCtor: FakeUtterance
  });
  await senderPlayer.refreshConfig();
  await otherPlayer.refreshConfig();
  otherPlayer.speakPreview('对话窗原有播报');
  senderPlayer.speakPreview('你好呀，我是初澜。');
  await new Promise((r) => setTimeout(r, 40));
  check('24 🔴 tts:stop 广播排除发起窗口（防止 speakPreview 被自己回声杀停静音）',
    Boolean(stopBcast && stopBcast.opts && stopBcast.opts.excludeWebContents === senderWin)
    && winIpcFiltersSender
    && mainForwardsBroadcastOpts
    && typeof senderOnStopCb === 'function'
    && senderSpoken.length === 1
    && senderSpoken[0].voice && senderSpoken[0].voice.voiceURI === 'huihui'
    && senderStartCalls === 1 && senderEndCalls === 1 && senderCanceled === 0
    && otherStoppedCount >= 1,
    `spoken=${senderSpoken.length}, start=${senderStartCalls}, end=${senderEndCalls}, canceled=${senderCanceled}, otherStopped=${otherStoppedCount}`);

  // 25. 🔴 实时开关：切 off / 取消 autoSpeak 立即停播并同步生效，且不依赖另点保存
  await guard.invoke('tts:set-config', { mode: 'browser', autoSpeak: true });
  broadcasts.length = 0;
  await guard.invoke('tts:set-config', { mode: 'browser', autoSpeak: false });
  const autoOffStop = broadcasts.some((b) => b.ch === 'tts-stop' && b.payload && b.payload.reason === 'autospeak_off');
  const autoOffCfg = broadcasts.some((b) => b.ch === 'tts-config-changed' && b.payload && b.payload.autoSpeak === false);

  await guard.invoke('tts:set-config', { mode: 'browser', autoSpeak: true });
  broadcasts.length = 0;
  await guard.invoke('tts:set-config', { mode: 'off', autoSpeak: true });
  const modeOffStop = broadcasts.some((b) => b.ch === 'tts-stop' && b.payload && b.payload.reason === 'mode_off');
  const modeOffCfg = broadcasts.some((b) => b.ch === 'tts-config-changed' && b.payload && b.payload.mode === 'off');

  let rtCfgChangedCb = null;
  let rtCancelCalls = 0;
  let rtSpokenCalls = 0;
  const rtSynth = {
    getVoices: () => [{ name: 'Mock Voice', voiceURI: 'mock', lang: 'zh-CN' }],
    speak: (u) => { rtSpokenCalls++; setTimeout(() => { if (u.onend) u.onend(); }, 40); },
    cancel: () => { rtCancelCalls++; },
    speaking: true,
    pending: false
  };
  const rtPlayer = createTtsPlayer({
    api: {
      tts: {
        // 刻意延迟 getConfig，验证 onConfigChanged 同步字段生效不依赖异步回读
        getConfig: () => new Promise((r) => setTimeout(() => r({ ok: true, mode: 'browser', autoSpeak: true }), 80)),
        onConfigChanged: (cb) => { rtCfgChangedCb = cb; return () => {}; }
      }
    },
    stripState,
    speechSynthesisObj: rtSynth,
    UtteranceCtor: FakeUtterance
  });
  await rtPlayer.refreshConfig();
  rtPlayer.feedStreamText('正在朗读的一句话。');
  const spokenBefore = rtSpokenCalls;
  // 取消 autoSpeak：必须同步 stopLocal 且后续流式输出不再朗读
  rtCfgChangedCb({ mode: 'browser', autoSpeak: false });
  const cancelAfterAutoOff = rtCancelCalls;
  rtPlayer.feedStreamText('正在朗读的一句话。关闭后不应再播。');
  rtPlayer.flushStream('正在朗读的一句话。关闭后不应再播。尾巴也不播');
  const spokenAfterAutoOff = rtSpokenCalls;
  // 再恢复 autoSpeak 后立刻切 mode=off
  rtCfgChangedCb({ mode: 'browser', autoSpeak: true });
  rtCfgChangedCb({ mode: 'off', autoSpeak: true });
  rtPlayer.feedStreamText('彻底关闭后。');
  rtPlayer.flushStream('彻底关闭后。尾巴');
  const spokenAfterModeOff = rtSpokenCalls;

  const settingsModeAutoRealtime = /ttsModeEl\.addEventListener\('change'[\s\S]*?saveTtsConfig\(\s*\{\s*silentStatus:\s*true\s*\}\s*\)/.test(settingsSrc)
    && /ttsAutoEl\.addEventListener\('change'[\s\S]*?saveTtsConfig\(\s*\{\s*silentStatus:\s*true\s*\}\s*\)/.test(settingsSrc);

  check('25 🔴 实时开关：切 off / 取消 autoSpeak 立即停播并同步生效，且不依赖另点保存',
    autoOffStop && autoOffCfg && modeOffStop && modeOffCfg
    && spokenBefore === 1 && cancelAfterAutoOff >= 1
    && spokenAfterAutoOff === 1 && spokenAfterModeOff === 1
    && settingsModeAutoRealtime,
    `spoken=${spokenBefore}->${spokenAfterAutoOff}->${spokenAfterModeOff}, cancel=${cancelAfterAutoOff}, ui=${settingsModeAutoRealtime}`);

  console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
  process.exit(failures ? 1 : 0);
})();

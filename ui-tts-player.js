/**
 * ui-tts-player.js — 渲染层语音输出播放器（v2.2.3-a 第 4 步）
 *
 * 职责：
 *   1. 按句末白名单切段（中文 。！？；\n 与英文 .!?，避开小数点/缩写，逗号累积，超 120 字软兜底）；
 *   2. 复用 ui-chat-render.js 的 stripState() 剥离 [state:xx] / [wear:xx]，绝不另写第二份正则；
 *   3. 统一播放队列 + 代际号（generation）防过时音频回播；
 *   4. 双播放后端分离：
 *      - cloud / local：主进程 tts:synthesize 返回二进制 → Blob + <audio> 播放并立即 revokeObjectURL；
 *      - browser：渲染进程 window.speechSynthesis（检测不可用时如实回调，绝不假绿）。
 *   5. Barge-in 打断与跨窗静音广播互斥（收到 onStop 时仅本地静音，不回环发 stop）。
 *
 * 双环境导出：浏览器挂 window.TtsPlayer，Node 测试走 module.exports。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TtsPlayer = factory();
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const DEFAULT_SOFT_LIMIT = 120;
  const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'vs', 'etc', 'e.g', 'i.e']);
  const TRAILING_CLOSERS = new Set(['”', '"', '’', "'", '）', ')', '】', ']', '》', '>', '」', '』', '~', '～']);
  const SENTENCE_TERMINATORS = new Set(['。', '！', '？', '；', '\n', '.', '!', '?']);
  const SOFT_PAUSES = new Set(['，', ',', '、', '：', ':', ' ', '\t']);

  function isAbbreviationOrDecimal(text, dotIdx) {
    const prev = dotIdx > 0 ? text[dotIdx - 1] : '';
    const next = dotIdx + 1 < text.length ? text[dotIdx + 1] : '';
    // 小数点 / 版本号：前后均为数字（如 3.14 / v2.2.3）
    if (/\d/.test(prev) && /\d/.test(next)) return true;
    // 流式尚未结束时，数字后紧跟 '.' 暂等下一字符以防切碎小数
    if (/\d/.test(prev) && dotIdx === text.length - 1) return true;
    // 常见英文缩写：Mr. / Dr. / vs. 等
    const prefixMatch = text.slice(Math.max(0, dotIdx - 8), dotIdx).match(/([A-Za-z.]+)$/);
    if (prefixMatch && ABBREVIATIONS.has(prefixMatch[1].toLowerCase())) {
      return true;
    }
    return false;
  }

  /**
   * 按句末标点白名单切分流式文本，逗号累积不切，超长段才在最近停顿处软切。
   * @param {string} buffer
   * @param {{ flush?: boolean, maxSoftLen?: number }} [opts]
   * @returns {{ sentences: string[], rest: string }}
   */
  function splitSentences(buffer, opts = {}) {
    const flush = Boolean(opts && opts.flush);
    const maxSoftLen = Number.isFinite(opts && opts.maxSoftLen) && opts.maxSoftLen > 10
      ? Math.floor(opts.maxSoftLen)
      : DEFAULT_SOFT_LIMIT;
    const text = String(buffer || '');
    const sentences = [];
    let start = 0;
    let i = 0;

    while (i < text.length) {
      const ch = text[i];
      let cutAt = -1;

      if (SENTENCE_TERMINATORS.has(ch)) {
        if (ch === '.' && isAbbreviationOrDecimal(text, i)) {
          i++;
          continue;
        }
        let end = i + 1;
        while (end < text.length && TRAILING_CLOSERS.has(text[end])) {
          end++;
        }
        cutAt = end;
      } else if (i - start + 1 >= maxSoftLen) {
        let softIdx = -1;
        for (let k = i; k >= start + 12; k--) {
          if (SOFT_PAUSES.has(text[k])) {
            softIdx = k + 1;
            break;
          }
        }
        cutAt = softIdx > start ? softIdx : i + 1;
      }

      if (cutAt > start) {
        const chunk = text.slice(start, cutAt).trim();
        if (chunk) sentences.push(chunk);
        start = cutAt;
        i = cutAt;
      } else {
        i++;
      }
    }

    let rest = text.slice(start);
    if (flush) {
      const tail = rest.trim();
      if (tail) sentences.push(tail);
      rest = '';
    }
    return { sentences, rest };
  }

  /**
   * 清洗待朗读文本：强制先走 ui-chat-render.stripState() 剥内部标记，再清 Markdown 符号。
   */
  function sanitizeForSpeech(rawText, stripStateFn) {
    let s = String(rawText || '');
    if (typeof stripStateFn === 'function') {
      s = stripStateFn(s, false);
    }
    s = s
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/\s+/g, ' ')
      .trim();
    return s;
  }

  function createTtsPlayer(opts = {}) {
    const api = opts.api || (typeof window !== 'undefined' ? window.deskpet : null);
    const stripStateFn = opts.stripState || (typeof window !== 'undefined' && typeof window.stripState === 'function' ? window.stripState : null);
    const AudioCtor = opts.AudioCtor !== undefined ? opts.AudioCtor : (typeof Audio !== 'undefined' ? Audio : null);
    const URLObj = opts.URLObj !== undefined ? opts.URLObj : (typeof URL !== 'undefined' ? URL : null);
    const speechSynth = opts.speechSynthesisObj !== undefined
      ? opts.speechSynthesisObj
      : (typeof window !== 'undefined' && window.speechSynthesis ? window.speechSynthesis : null);
    const UtteranceCtor = opts.UtteranceCtor !== undefined
      ? opts.UtteranceCtor
      : (typeof SpeechSynthesisUtterance !== 'undefined' ? SpeechSynthesisUtterance : null);
    const onError = typeof opts.onError === 'function' ? opts.onError : (() => {});

    let config = {
      mode: 'off',
      autoSpeak: true,
      browserVoice: '',
      browserRate: 1.0,
      browserPitch: 1.0
    };
    const queue = [];
    let playing = false;
    let generation = 0;
    let activeAudio = null;
    let activeBlobUrl = null;
    let streamConsumedLen = 0;
    let streamPending = '';

    function revokeActiveAudio() {
      if (activeAudio) {
        try { activeAudio.onended = null; activeAudio.onerror = null; } catch {}
        try { if (typeof activeAudio.pause === 'function') activeAudio.pause(); } catch {}
        try { activeAudio.src = ''; } catch {}
        activeAudio = null;
      }
      if (activeBlobUrl && URLObj && typeof URLObj.revokeObjectURL === 'function') {
        try { URLObj.revokeObjectURL(activeBlobUrl); } catch {}
      }
      activeBlobUrl = null;
    }

    function stopLocal() {
      generation++;
      queue.length = 0;
      streamConsumedLen = 0;
      streamPending = '';
      revokeActiveAudio();
      if (speechSynth && typeof speechSynth.cancel === 'function') {
        try { speechSynth.cancel(); } catch {}
      }
      playing = false;
    }

    function stop(reason = 'user') {
      stopLocal();
      if (api && api.tts && typeof api.tts.stop === 'function') {
        try { api.tts.stop(reason); } catch {}
      }
    }

    async function refreshConfig() {
      if (!api || !api.tts || typeof api.tts.getConfig !== 'function') return config;
      try {
        const r = await api.tts.getConfig();
        if (r && r.ok) {
          config = { ...config, ...r };
        }
      } catch {}
      return config;
    }

    function playBrowserItem(text, cfg, gen) {
      return new Promise((resolve) => {
        if (!speechSynth || typeof speechSynth.speak !== 'function' || !UtteranceCtor) {
          onError('browser_unavailable');
          resolve();
          return;
        }
        let voices = [];
        try {
          if (typeof speechSynth.getVoices === 'function') voices = speechSynth.getVoices() || [];
        } catch {}
        // 若已知语音包为空且没有显式内置兼容实现，也继续尝试 speak（由 onerror 兜底）
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        try {
          const utt = new UtteranceCtor(text);
          utt.lang = 'zh-CN';
          utt.rate = Number.isFinite(Number(cfg.browserRate)) ? Number(cfg.browserRate) : 1.0;
          utt.pitch = Number.isFinite(Number(cfg.browserPitch)) ? Number(cfg.browserPitch) : 1.0;
          if (cfg.browserVoice && Array.isArray(voices)) {
            const matched = voices.find((v) => v && (v.voiceURI === cfg.browserVoice || v.name === cfg.browserVoice));
            if (matched) utt.voice = matched;
          }
          utt.onend = done;
          utt.onerror = () => {
            if (gen === generation) onError('browser_speak_failed');
            done();
          };
          if (gen !== generation) { done(); return; }
          speechSynth.speak(utt);
        } catch {
          onError('browser_unavailable');
          done();
        }
      });
    }

    async function playApiAudioItem(text, gen) {
      if (!api || !api.tts || typeof api.tts.synthesize !== 'function') {
        onError('tts_unavailable');
        return;
      }
      let res = null;
      try {
        res = await api.tts.synthesize({ text });
      } catch {
        res = { ok: false, errorType: 'ipc_failed' };
      }
      if (gen !== generation) return;
      if (!res || !res.ok || !res.audio) {
        if (res && res.errorType !== 'aborted') {
          onError((res && res.errorType) || 'tts_failed');
        }
        return;
      }
      if (!AudioCtor || !URLObj || typeof URLObj.createObjectURL !== 'function') {
        onError('audio_playback_unavailable');
        return;
      }

      const bytes = res.audio instanceof Uint8Array ? res.audio : new Uint8Array(res.audio);
      const blob = new Blob([bytes], { type: res.mimeType || 'audio/mpeg' });
      const url = URLObj.createObjectURL(blob);
      activeBlobUrl = url;

      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          revokeActiveAudio();
          resolve();
        };
        try {
          const audio = new AudioCtor(url);
          activeAudio = audio;
          audio.onended = finish;
          audio.onerror = () => {
            if (gen === generation) onError('audio_decode_failed');
            finish();
          };
          if (gen !== generation) { finish(); return; }
          const p = typeof audio.play === 'function' ? audio.play() : null;
          if (p && typeof p.catch === 'function') {
            p.catch(() => {
              if (gen === generation) onError('audio_play_rejected');
              finish();
            });
          }
        } catch {
          if (gen === generation) onError('audio_playback_unavailable');
          finish();
        }
      });
    }

    async function drainQueue() {
      if (playing) return;
      playing = true;
      const gen = generation;
      try {
        while (queue.length > 0 && gen === generation) {
          const item = queue.shift();
          if (!item || !item.text) continue;
          const itemMode = item.mode || config.mode;
          if (itemMode === 'browser') {
            await playBrowserItem(item.text, item.cfg || config, gen);
          } else if (itemMode === 'cloud' || itemMode === 'local') {
            await playApiAudioItem(item.text, gen);
          }
        }
      } finally {
        if (gen === generation) playing = false;
      }
    }

    function enqueueSentence(rawSentence, overrideCfg = null) {
      const cleaned = sanitizeForSpeech(rawSentence, stripStateFn);
      if (!cleaned) return;
      const effCfg = overrideCfg ? { ...config, ...overrideCfg } : config;
      if (!effCfg || effCfg.mode === 'off') return;
      queue.push({ text: cleaned, mode: effCfg.mode, cfg: effCfg });
      drainQueue();
    }

    function feedStreamText(fullRawText) {
      if (!config || config.mode === 'off' || config.autoSpeak === false) return;
      const visible = typeof stripStateFn === 'function'
        ? stripStateFn(String(fullRawText || ''), true)
        : String(fullRawText || '');
      if (visible.length <= streamConsumedLen) return;
      const delta = visible.slice(streamConsumedLen);
      streamConsumedLen = visible.length;
      const { sentences, rest } = splitSentences(streamPending + delta, { flush: false });
      streamPending = rest;
      for (const s of sentences) {
        enqueueSentence(s);
      }
    }

    function flushStream(finalRawText) {
      if (!config || config.mode === 'off' || config.autoSpeak === false) {
        streamConsumedLen = 0;
        streamPending = '';
        return;
      }
      const visible = typeof stripStateFn === 'function'
        ? stripStateFn(String(finalRawText || ''), false)
        : String(finalRawText || '');
      const delta = visible.length > streamConsumedLen ? visible.slice(streamConsumedLen) : '';
      const combined = streamPending + delta;
      streamConsumedLen = 0;
      streamPending = '';
      const { sentences } = splitSentences(combined, { flush: true });
      for (const s of sentences) {
        enqueueSentence(s);
      }
    }

    /**
     * 试听：严禁调用 Brain.ask() / api.send()，直接合成并播放试听短句。
     */
    function speakPreview(text, overrideCfg = null) {
      stop('preview');
      const eff = overrideCfg ? { ...config, ...overrideCfg } : config;
      if (!eff || eff.mode === 'off') return false;
      enqueueSentence(text, eff);
      return true;
    }

    if (api && api.tts) {
      if (typeof api.tts.onStop === 'function') {
        api.tts.onStop(() => { stopLocal(); });
      }
      if (typeof api.tts.onConfigChanged === 'function') {
        api.tts.onConfigChanged(() => { refreshConfig(); });
      }
    }

    return {
      refreshConfig,
      feedStreamText,
      flushStream,
      speakPreview,
      stop,
      stopLocal,
      getState: () => ({
        config: { ...config },
        playing,
        queueLength: queue.length,
        generation
      })
    };
  }

  return {
    splitSentences,
    sanitizeForSpeech,
    createTtsPlayer,
    DEFAULT_SOFT_LIMIT
  };
});

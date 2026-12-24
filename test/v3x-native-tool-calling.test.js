/**
 * test/v3x-native-tool-calling.test.js — v3.x Phase 2B 原生 Tool Calling 传输层门禁
 *
 * 16 项纯离线回归（含 M-2B1 / M-2B2 / M-2B3 三项源码级变异捕获），零外网、零临时目录。
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}
function done() {
  console.log(failures === 0 ? '\n全部通过' : `\n失败 ${failures} 项`);
  process.exit(failures === 0 ? 0 : 1);
}

const {
  resolveToolCallingCapability
} = require('../src/provider-adapter');
const {
  MAX_TOOLS_PER_REQUEST,
  MAX_TOOL_CALLS_PER_RESPONSE,
  MAX_TOOL_ARGUMENTS_CHARS,
  normalizeRequestTools,
  parseCompletionToolCalls,
  createToolCallStreamAccumulator
} = require('../src/openai-transport');
const { createDeepSeekAdapter } = require('../src/adapters/deepseek-adapter');
const { createOpenAICompatibleAdapter } = require('../src/adapters/openai-compatible-adapter');
const { getProviderInfo } = require('../src/provider-registry');
const { createFallbackAdapter } = require('../src/fallback-adapter');
const { createCircuitBreaker } = require('../src/circuit-breaker');
const { isProviderRuntimeResponse } = require('../src/provider-runtime-trust');

const realFetch = globalThis.fetch;
const SAMPLE_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'local_list',
      description: 'List files in a read-only mount',
      parameters: {
        type: 'object',
        properties: { mountId: { type: 'string' }, relPath: { type: 'string' } },
        required: ['mountId']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'local_read_range',
      description: 'Read line range',
      parameters: {
        type: 'object',
        properties: { mountId: { type: 'string' }, startLine: { type: 'number' } },
        required: ['mountId']
      }
    }
  }
];

function dsCfg(extra = {}) {
  return {
    baseURL: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    apiKey: 'sk-test-fixture-000',
    maxRetries: 0,
    requestTimeoutMs: 5000,
    streamIdleTimeoutMs: 5000,
    ...extra
  };
}

function localCfg(extra = {}) {
  return {
    baseURL: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    apiKey: '',
    maxRetries: 0,
    requestTimeoutMs: 5000,
    streamIdleTimeoutMs: 5000,
    ...extra
  };
}

function jsonRes(obj, status = 200) {
  const body = JSON.stringify(obj);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => body,
    body: null
  };
}

function sseRes(frames, opts = {}) {
  const enc = new TextEncoder();
  let idx = 0;
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: {
      getReader() {
        return {
          async read() {
            if (idx >= frames.length) return { done: true, value: undefined };
            const f = frames[idx++];
            const text = typeof f === 'string' ? f : ('data: ' + JSON.stringify(f) + '\n\n');
            return { done: false, value: enc.encode(text) };
          },
          async cancel() {
            if (opts.onCancel) opts.onCancel();
          }
        };
      }
    }
  };
}

function installMockFetch(handler) {
  const state = { calls: 0, bodies: [], signals: [] };
  globalThis.fetch = async (url, init = {}) => {
    state.calls++;
    state.bodies.push(init.body);
    state.signals.push(init.signal || null);
    return handler(url, init, state.calls);
  };
  return state;
}

function loadMutatedModule(relPath, replacer) {
  const abs = path.resolve(__dirname, '..', relPath);
  const src = fs.readFileSync(abs, 'utf8');
  const mutated = replacer(src);
  if (mutated === src) {
    throw new Error('Mutation had no effect on ' + relPath);
  }
  const mod = { exports: {} };
  const dir = path.dirname(abs);
  const localRequire = (spec) => {
    if (spec.startsWith('.')) return require(path.resolve(dir, spec));
    return require(spec);
  };
  const fn = vm.runInThisContext('(function(exports, require, module, __filename, __dirname){\n' + mutated + '\n})', { filename: abs });
  fn(mod.exports, localRequire, mod, abs, dir);
  return mod.exports;
}

(async () => {
  try {
    /* 1. 默认零回归（complete + stream） */
    {
      const m = installMockFetch(async (_url, init) => {
        const parsed = JSON.parse(init.body);
        if (parsed.stream) {
          return sseRes([
            { model: 'deepseek-chat', choices: [{ delta: { content: '你好' }, finish_reason: null }] },
            { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } },
            'data: [DONE]\n\n'
          ]);
        }
        return jsonRes({
          model: 'deepseek-chat',
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 3, completion_tokens: 1 }
        });
      });
      const ds = createDeepSeekAdapter(dsCfg());
      const loc = createOpenAICompatibleAdapter(localCfg(), { providerId: 'local' });
      const r1 = await ds.complete([{ role: 'user', content: 'hi' }]);
      const r2 = await ds.stream([{ role: 'user', content: 'hi' }], () => {});
      const r3 = await loc.complete([{ role: 'user', content: 'hi' }]);
      const r4 = await loc.stream([{ role: 'user', content: 'hi' }], () => {});
      const noToolKeys = m.bodies.every((b) => !b.includes('"tools"') && !b.includes('"tool_choice"'));
      check(
        '1. 默认零回归：未传 tools 时请求体不含 tools/tool_choice 且返回 toolCalls=[]',
        noToolKeys &&
        Array.isArray(r1.toolCalls) && r1.toolCalls.length === 0 && r1.finishReason === 'stop' &&
        Array.isArray(r2.toolCalls) && r2.toolCalls.length === 0 && r2.text === '你好' &&
        Array.isArray(r3.toolCalls) && r3.toolCalls.length === 0 &&
        Array.isArray(r4.toolCalls) && r4.toolCalls.length === 0
      );
      globalThis.fetch = realFetch;
    }

    /* 2. 能力矩阵与 Registry 声明 */
    {
      const dsChat = createDeepSeekAdapter(dsCfg({ model: 'deepseek-chat' })).capabilities();
      const dsR1 = createDeepSeekAdapter(dsCfg({ model: 'deepseek-r1' })).capabilities();
      const dsEmpty = createDeepSeekAdapter(dsCfg({ model: '' })).capabilities();
      const locDef = createOpenAICompatibleAdapter(localCfg(), { providerId: 'local' }).capabilities();
      const locOptIn = createOpenAICompatibleAdapter(localCfg({ supportsToolCalling: true }), { providerId: 'local' }).capabilities();
      const invForce = resolveToolCallingCapability({ providerId: 'invalid', cfg: { supportsToolCalling: true } });
      const regDs = getProviderInfo('deepseek').capabilities;
      const regLoc = getProviderInfo('local').capabilities;
      check(
        '2. 能力矩阵：DeepSeek 非 R1 为 true、R1/空 model 为 false、local 默认 fail-closed 可显式开启、invalid 恒 false',
        dsChat.tools === true && dsChat.toolCalling === true &&
        dsR1.tools === false && dsR1.toolCalling === false &&
        dsEmpty.toolCalling === false &&
        locDef.tools === false && locDef.toolCalling === false &&
        locOptIn.tools === true && locOptIn.toolCalling === true &&
        invForce === false &&
        regDs.tools === true && regDs.toolCalling === true &&
        regLoc.tools === false && regLoc.toolCalling === false
      );
    }

    /* 3. 能力 fail-closed 零发包 */
    {
      const m = installMockFetch(async () => jsonRes({}));
      const loc = createOpenAICompatibleAdapter(localCfg(), { providerId: 'local' });
      const dsR1 = createDeepSeekAdapter(dsCfg({ model: 'deepseek-r1' }));
      let e1 = null, e2 = null, e3 = null, e4 = null;
      try { await loc.complete([{ role: 'user', content: 'hi' }], { tools: SAMPLE_TOOLS }); } catch (e) { e1 = e; }
      try { await loc.stream([{ role: 'user', content: 'hi' }], () => {}, { tools: SAMPLE_TOOLS }); } catch (e) { e2 = e; }
      try { await dsR1.complete([{ role: 'user', content: 'hi' }], { tools: SAMPLE_TOOLS }); } catch (e) { e3 = e; }
      try { await dsR1.stream([{ role: 'user', content: 'hi' }], () => {}, { tools: SAMPLE_TOOLS }); } catch (e) { e4 = e; }
      check(
        '3. 能力 fail-closed：toolCalling=false 传 tools 在发包前拒抛 UnsupportedCapabilityError（0 次网络请求）',
        m.calls === 0 &&
        e1 && e1.name === 'UnsupportedCapabilityError' && e1.errorType === 'unsupported_capability' &&
        e2 && e2.name === 'UnsupportedCapabilityError' &&
        e3 && e3.name === 'UnsupportedCapabilityError' &&
        e4 && e4.name === 'UnsupportedCapabilityError'
      );
      globalThis.fetch = realFetch;
    }

    /* 4. normalizeRequestTools 严格校验与不可变拷贝 */
    {
      const inputTools = JSON.parse(JSON.stringify(SAMPLE_TOOLS));
      const snap = JSON.stringify(inputTools);
      const ok1 = normalizeRequestTools(inputTools, { type: 'function', function: { name: 'local_list' } });
      const mutFree = JSON.stringify(inputTools) === snap && ok1.tools !== inputTools && ok1.tools[0] !== inputTools[0];

      const expectInvalid = (fn) => {
        try { fn(); return false; } catch (e) {
          return e && e.name === 'ProviderError' && e.errorType === 'invalid_tools' &&
            e.requestStage === 'request_validation' && e.retryable === false;
        }
      };
      const tooMany = Array.from({ length: MAX_TOOLS_PER_REQUEST + 1 }, (_, i) => ({
        type: 'function', function: { name: 'tool_' + i }
      }));
      const protoParams = JSON.parse('{"type":"object","__proto__":{"polluted":true}}');
      const ctorParams = { type: 'object', nested: { constructor: {} } };

      const m = installMockFetch(async () => jsonRes({}));
      const ds = createDeepSeekAdapter(dsCfg());
      let netErr = null;
      try { await ds.complete([{ role: 'user', content: 'hi' }], { tools: [] }); } catch (e) { netErr = e; }
      globalThis.fetch = realFetch;

      check(
        '4. normalizeRequestTools：合法拷贝不变原入参，空/超32/重名/非法名/原型键/缺tools传toolChoice/未知toolChoice 全拒且 0 发包',
        mutFree && ok1.hasTools === true && ok1.toolChoice.function.name === 'local_list' &&
        expectInvalid(() => normalizeRequestTools(undefined, 'auto')) &&
        expectInvalid(() => normalizeRequestTools([], 'auto')) &&
        expectInvalid(() => normalizeRequestTools(tooMany)) &&
        expectInvalid(() => normalizeRequestTools([{ type: 'function', function: { name: 'bad name!' } }])) &&
        expectInvalid(() => normalizeRequestTools([SAMPLE_TOOLS[0], SAMPLE_TOOLS[0]])) &&
        expectInvalid(() => normalizeRequestTools([{ type: 'function', function: { name: 'ok', parameters: protoParams } }])) &&
        expectInvalid(() => normalizeRequestTools([{ type: 'function', function: { name: 'ok', parameters: ctorParams } }])) &&
        expectInvalid(() => normalizeRequestTools(SAMPLE_TOOLS, { type: 'function', function: { name: 'missing_tool' } })) &&
        m.calls === 0 && netErr && netErr.errorType === 'invalid_tools'
      );
    }

    /* 5. DeepSeek complete() 原生 Tool Calling */
    {
      const m = installMockFetch(async () => jsonRes({
        model: 'deepseek-chat',
        choices: [{
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              { id: 'call_a', type: 'function', function: { name: 'local_list', arguments: '{"mountId":"docs","relPath":"."}' } },
              { id: 'call_b', type: 'function', function: { name: 'local_read_range', arguments: '{"mountId":"docs","startLine":1}' } }
            ]
          }
        }],
        usage: { prompt_tokens: 40, completion_tokens: 20 }
      }));
      const ds = createDeepSeekAdapter(dsCfg());
      const res = await ds.complete([{ role: 'user', content: '看下目录' }], { tools: SAMPLE_TOOLS, toolChoice: 'auto' });
      const sent = JSON.parse(m.bodies[0]);
      check(
        '5. DeepSeek complete()：透传 tools/tool_choice，归一化返回 2 条 toolCalls 与 finishReason=tool_calls',
        Array.isArray(sent.tools) && sent.tools.length === 2 && sent.tool_choice === 'auto' &&
        res.finishReason === 'tool_calls' && res.toolCalls.length === 2 &&
        res.toolCalls[0].id === 'call_a' && res.toolCalls[0].name === 'local_list' &&
        res.toolCalls[0].arguments.mountId === 'docs' && res.toolCalls[0].parseError === null &&
        res.toolCalls[1].id === 'call_b' && res.toolCalls[1].arguments.startLine === 1
      );
      globalThis.fetch = realFetch;
    }

    /* 6. DeepSeek stream() 交错分片 SSE 聚合与 onDelta 隔离 */
    {
      installMockFetch(async () => sseRes([
        { model: 'deepseek-chat', choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'local_list', arguments: '{"mount' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_1', type: 'function', function: { name: 'local_read_range', arguments: '{"start' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'Id":"notes"}' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: 'Line":5,"mountId":"notes"}' } }] } }] },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 50, completion_tokens: 30 } },
        'data: [DONE]\n\n'
      ]));
      const ds = createDeepSeekAdapter(dsCfg());
      let textDeltas = 0;
      const toolDeltas = [];
      const res = await ds.stream(
        [{ role: 'user', content: '查笔记' }],
        () => { textDeltas++; },
        { tools: SAMPLE_TOOLS, onToolCallDelta: (td) => toolDeltas.push(td) }
      );
      check(
        '6. DeepSeek stream()：交错 index 与分片 JSON 精准还原，delta.tool_calls 绝不触发 onDelta 仅触发 onToolCallDelta',
        textDeltas === 0 && toolDeltas.length === 4 &&
        res.finishReason === 'tool_calls' && res.toolCalls.length === 2 &&
        res.toolCalls[0].id === 'call_0' && res.toolCalls[0].name === 'local_list' &&
        res.toolCalls[0].arguments.mountId === 'notes' &&
        res.toolCalls[1].id === 'call_1' && res.toolCalls[1].name === 'local_read_range' &&
        res.toolCalls[1].arguments.startLine === 5
      );
      globalThis.fetch = realFetch;
    }

    /* 7. OpenAI-Compatible Adapter（显式 supportsToolCalling: true）complete + stream */
    {
      const m = installMockFetch(async (_url, init) => {
        const parsed = JSON.parse(init.body);
        if (parsed.stream) {
          return sseRes([
            { model: 'qwen2.5:7b', choices: [{ delta: { tool_calls: [{ index: 0, id: 'loc_1', function: { name: 'local_list', arguments: '{"mountId":"m1"}' } }] } }] },
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 8 } },
            'data: [DONE]\n\n'
          ]);
        }
        return jsonRes({
          model: 'qwen2.5:7b',
          choices: [{
            finish_reason: 'tool_calls',
            message: { content: '', tool_calls: [{ id: 'loc_0', type: 'function', function: { name: 'local_list', arguments: '{"mountId":"m0"}' } }] }
          }],
          usage: { prompt_tokens: 10, completion_tokens: 8 }
        });
      });
      const loc = createOpenAICompatibleAdapter(localCfg({ supportsToolCalling: true }), { providerId: 'local' });
      const rc = await loc.complete([{ role: 'user', content: 'a' }], { tools: SAMPLE_TOOLS, toolChoice: 'required' });
      const rs = await loc.stream([{ role: 'user', content: 'a' }], () => {}, { tools: SAMPLE_TOOLS });
      check(
        '7. OpenAI-Compatible Adapter：显式 supportsToolCalling=true 后 complete/stream 完整透传并聚合 toolCalls',
        m.calls === 2 &&
        JSON.parse(m.bodies[0]).tool_choice === 'required' &&
        rc.toolCalls.length === 1 && rc.toolCalls[0].arguments.mountId === 'm0' && rc.finishReason === 'tool_calls' &&
        rs.toolCalls.length === 1 && rs.toolCalls[0].id === 'loc_1' && rs.toolCalls[0].arguments.mountId === 'm1'
      );
      globalThis.fetch = realFetch;
    }

    /* 8. 畸形 arguments 与原型污染剥离 */
    {
      const out = parseCompletionToolCalls({
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 't1', arguments: '{"secret":"sk-secret-999"' } },
          { id: 'c2', type: 'function', function: { name: 't2', arguments: '[1,2,3]' } },
          { id: 'c3', type: 'function', function: { name: 't3', arguments: '{"ok":1,"__proto__":{"p":1},"constructor":{"c":2},"prototype":{"pr":3}}' } }
        ]
      });
      const cleanArgs = out[2].arguments;
      check(
        '8. 畸形 arguments 兜底与原型键剥离：parseError 绝不回显原始串/密钥，非对象报 NON_OBJECT，危险键彻底剔除',
        out[0].arguments === null && out[0].parseError === 'INVALID_TOOL_ARGUMENTS_JSON' && !out[0].parseError.includes('sk-secret-999') &&
        out[1].arguments === null && out[1].parseError === 'TOOL_ARGUMENTS_NON_OBJECT' &&
        out[2].parseError === null && cleanArgs && cleanArgs.ok === 1 &&
        !Object.prototype.hasOwnProperty.call(cleanArgs, '__proto__') &&
        !Object.prototype.hasOwnProperty.call(cleanArgs, 'constructor') &&
        !Object.prototype.hasOwnProperty.call(cleanArgs, 'prototype') &&
        ({}).p === undefined
      );
    }

    /* 9. 非流式与流式硬上限（防 OOM 与 abort 中断） */
    {
      let tooManyCallsErr = null;
      try {
        parseCompletionToolCalls({
          tool_calls: Array.from({ length: MAX_TOOL_CALLS_PER_RESPONSE + 1 }, (_, i) => ({
            id: 'c' + i, type: 'function', function: { name: 't', arguments: '{}' }
          }))
        });
      } catch (e) { tooManyCallsErr = e; }

      let tooLongArgErr = null;
      try {
        parseCompletionToolCalls({
          tool_calls: [{ id: 'c0', type: 'function', function: { name: 't', arguments: 'a'.repeat(MAX_TOOL_ARGUMENTS_CHARS + 1) } }]
        });
      } catch (e) { tooLongArgErr = e; }

      const accNeg = createToolCallStreamAccumulator();
      let negErr = null;
      try { accNeg.feed([{ index: -1, function: { arguments: '{}' } }]); } catch (e) { negErr = e; }

      let canceled = false;
      const m = installMockFetch(async () => sseRes([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c0', function: { name: 't', arguments: 'x'.repeat(MAX_TOOL_ARGUMENTS_CHARS) } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'y' } }] } }] }
      ], { onCancel: () => { canceled = true; } }));
      const ds = createDeepSeekAdapter(dsCfg());
      let streamTooLarge = null;
      try {
        await ds.stream([{ role: 'user', content: 'hi' }], () => {}, { tools: SAMPLE_TOOLS });
      } catch (e) { streamTooLarge = e; }
      const aborted = Boolean(m.signals[0] && m.signals[0].aborted);
      globalThis.fetch = realFetch;

      check(
        '9. 硬上限防 OOM：超 16 条/超 64KB/负 index 抛 ResponseTooLargeError，流式超限立即 abort 并 cancel 流',
        tooManyCallsErr && tooManyCallsErr.name === 'ResponseTooLargeError' &&
        tooLongArgErr && tooLongArgErr.name === 'ResponseTooLargeError' &&
        negErr && negErr.name === 'ResponseTooLargeError' && negErr.requestStage === 'stream' &&
        streamTooLarge && streamTooLarge.errorType === 'response_too_large' && streamTooLarge.requestStage === 'stream' &&
        aborted && canceled
      );
    }

    /* 10. Fallback 能力拦截（complete + stream + breaker open） */
    {
      let secCalls = 0;
      const retryErr = Object.assign(new Error('503'), { retryable: true, errorType: 'server_error', status: 503 });
      const primary = {
        providerId: 'deepseek',
        providerType: 'cloud-direct',
        cfg: dsCfg(),
        capabilities: () => ({ streaming: true, tools: true, toolCalling: true }),
        complete: async () => { throw retryErr; },
        stream: async () => { throw retryErr; }
      };
      const secondaryNoTools = {
        providerId: 'local',
        providerType: 'local',
        cfg: localCfg(),
        capabilities: () => ({ streaming: true, tools: false, toolCalling: false }),
        complete: async () => { secCalls++; return { text: 'sec' }; },
        stream: async () => { secCalls++; return { text: 'sec' }; }
      };
      const breaker = createCircuitBreaker({ failureThreshold: 2, cooldownMs: 60000 });
      const fb = createFallbackAdapter({ primary, secondary: secondaryNoTools, breaker });

      let eComp = null, eStr = null, eOpen = null;
      try { await fb.complete([{ role: 'user', content: 'hi' }], { tools: SAMPLE_TOOLS, allowLocalFallback: true }); } catch (e) { eComp = e; }
      try { await fb.stream([{ role: 'user', content: 'hi' }], () => {}, { tools: SAMPLE_TOOLS }); } catch (e) { eStr = e; }
      // 连续 2 次失败后熔断器已 open
      try { await fb.complete([{ role: 'user', content: 'hi' }], { tools: SAMPLE_TOOLS, allowLocalFallback: true }); } catch (e) { eOpen = e; }
      // 不带 tools 时熔断器 open 正常回落
      const noToolRes = await fb.stream([{ role: 'user', content: 'hi' }], () => {});

      check(
        '10. Fallback 能力拦截：备用不支持 toolCalling 时带 tools 拒绝回落（0 次调用备用），熔断 open 抛 FALLBACK_UNSUPPORTED_TOOL_CALLING，不带 tools 正常回落',
        eComp === retryErr && eStr === retryErr &&
        eOpen && eOpen.code === 'FALLBACK_UNSUPPORTED_TOOL_CALLING' &&
        secCalls === 1 && noToolRes && noToolRes.text === 'sec'
      );
    }

    /* 11. Fallback 放行同能力备用与流式 onToolCallDelta 防重播 */
    {
      let secCalls = 0;
      const retryErr = Object.assign(new Error('503'), { retryable: true, errorType: 'server_error', status: 503 });
      let emitBeforeFail = false;
      const primary = {
        providerId: 'deepseek',
        providerType: 'cloud-direct',
        cfg: dsCfg(),
        capabilities: () => ({ streaming: true, tools: true, toolCalling: true }),
        complete: async () => { throw retryErr; },
        stream: async (_m, _onDelta, opts) => {
          if (emitBeforeFail && opts && typeof opts.onToolCallDelta === 'function') {
            opts.onToolCallDelta({ index: 0, id: 'c0', name: 'local_list', argumentsDelta: '{' });
          }
          throw retryErr;
        }
      };
      const secondaryWithTools = {
        providerId: 'generic',
        providerType: 'openai-compatible',
        cfg: { baseURL: 'https://llm.example.com', model: 'm', supportsToolCalling: true },
        capabilities: () => ({ streaming: true, tools: true, toolCalling: true }),
        complete: async () => { secCalls++; return { text: '', toolCalls: [{ id: 's1' }] }; },
        stream: async () => { secCalls++; return { text: '', toolCalls: [{ id: 's2' }] }; }
      };
      const fb = createFallbackAdapter({
        primary,
        secondary: secondaryWithTools,
        breaker: createCircuitBreaker({ failureThreshold: 10, cooldownMs: 60000 })
      });
      const r1 = await fb.complete([{ role: 'user', content: 'hi' }], { tools: SAMPLE_TOOLS });
      emitBeforeFail = true;
      let postEmitErr = null;
      try {
        await fb.stream([{ role: 'user', content: 'hi' }], () => {}, {
          tools: SAMPLE_TOOLS,
          onToolCallDelta: () => {}
        });
      } catch (e) { postEmitErr = e; }
      check(
        '11. Fallback 同能力放行与流式防重播：备用支持 toolCalling 正常回落；已产出 toolCallDelta 后失败阻断回落',
        r1 && r1.toolCalls && r1.toolCalls[0].id === 's1' && secCalls === 1 && postEmitErr === retryErr
      );
    }

    /* 12. 信任根边界（provider-runtime-trust.js） */
    {
      installMockFetch(async (_url, init) => {
        const parsed = JSON.parse(init.body);
        if (parsed.stream) {
          return sseRes([
            { model: 'deepseek-chat', choices: [{ delta: { tool_calls: [{ index: 0, id: 'c0', function: { name: 'local_list', arguments: '{}' } }] } }] },
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
            'data: [DONE]\n\n'
          ]);
        }
        return jsonRes({
          model: 'deepseek-chat',
          choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [{ id: 'c0', type: 'function', function: { name: 'local_list', arguments: '{}' } }] } }]
        });
      });
      const ds = createDeepSeekAdapter(dsCfg());
      const loc = createOpenAICompatibleAdapter(localCfg({ supportsToolCalling: true }), { providerId: 'local' });
      const dsComp = await ds.complete([{ role: 'user', content: 'a' }], { tools: SAMPLE_TOOLS });
      const dsStr = await ds.stream([{ role: 'user', content: 'a' }], () => {}, { tools: SAMPLE_TOOLS });
      const locComp = await loc.complete([{ role: 'user', content: 'a' }], { tools: SAMPLE_TOOLS });
      const locStr = await loc.stream([{ role: 'user', content: 'a' }], () => {}, { tools: SAMPLE_TOOLS });
      globalThis.fetch = realFetch;
      check(
        '12. 信任根边界：DeepSeek 带 tools 仍铸造 runtime attestation，OpenAI-Compatible 绝不铸造',
        isProviderRuntimeResponse(dsComp) === true &&
        isProviderRuntimeResponse(dsStr) === true &&
        isProviderRuntimeResponse(locComp) === false &&
        isProviderRuntimeResponse(locStr) === false
      );
    }

    /* 13. 红线零污染守卫 */
    {
      const files = [
        'src/openai-transport.js',
        'src/provider-adapter.js',
        'src/adapters/deepseek-adapter.js',
        'src/adapters/openai-compatible-adapter.js',
        'src/fallback-adapter.js'
      ];
      const contents = files.map((f) => fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8'));
      const noCrossPhase = contents.every((c) =>
        !c.includes('mcp-client') && !c.includes('local-ro-mounts') && !c.includes('excursion-session')
      );
      const oaiSrc = contents[3];
      const noTrustMintInOai = !oaiSrc.includes('provider-runtime-trust') && !oaiSrc.includes('_markProviderRuntimeResponse');
      check(
        '13. 红线零污染守卫：传输层与适配器不引入 mcp-client/local-ro-mounts/excursion-session，Generic 零引用信任根',
        noCrossPhase && noTrustMintInOai
      );
    }

    /* 14. 变异 M-2B1 捕获：移除 deepseek-adapter.js assertCapability(..., 'toolCalling') */
    {
      const mutatedMod = loadMutatedModule('src/adapters/deepseek-adapter.js', (src) =>
        src.replace(/assertCapability\(adapter,\s*'toolCalling'\);/g, '/* M-2B1 removed */')
      );
      const m = installMockFetch(async () => jsonRes({
        model: 'deepseek-r1',
        choices: [{ finish_reason: 'stop', message: { content: 'leaked' } }]
      }));
      const badAdapter = mutatedMod.createDeepSeekAdapter(dsCfg({ model: 'deepseek-r1' }));
      const leakedRes = await badAdapter.complete([{ role: 'user', content: 'hi' }], { tools: SAMPLE_TOOLS });
      const leakedCalls = m.calls;
      globalThis.fetch = realFetch;

      const mOrig = installMockFetch(async () => jsonRes({}));
      const origAdapter = createDeepSeekAdapter(dsCfg({ model: 'deepseek-r1' }));
      let origErr = null;
      try { await origAdapter.complete([{ role: 'user', content: 'hi' }], { tools: SAMPLE_TOOLS }); } catch (e) { origErr = e; }
      globalThis.fetch = realFetch;

      check(
        '14. 变异 M-2B1 捕获：删掉 assertCapability(toolCalling) 后 deepseek-r1 错误发包，原实现 0 发包硬拒',
        leakedCalls === 1 && leakedRes.text === 'leaked' &&
        mOrig.calls === 0 && origErr && origErr.name === 'UnsupportedCapabilityError'
      );
    }

    /* 15. 变异 M-2B2 捕获：移除流式聚合器 MAX_TOOL_ARGUMENTS_CHARS 校验 */
    {
      const mutatedTransport = loadMutatedModule('src/openai-transport.js', (src) =>
        src.replace(
          /if\s*\(slot\.argumentsRaw\.length\s*\+\s*argChunk\.length\s*>\s*MAX_TOOL_ARGUMENTS_CHARS\)\s*\{\s*throw\s+makeResponseTooLargeError\(MAX_TOOL_ARGUMENTS_CHARS,\s*'stream'\);\s*\}/,
          '/* M-2B2 removed */'
        )
      );
      const badAcc = mutatedTransport.createToolCallStreamAccumulator();
      let badThrew = false;
      try {
        badAcc.feed([{ index: 0, id: 'c0', function: { name: 't', arguments: 'a'.repeat(MAX_TOOL_ARGUMENTS_CHARS + 10) } }]);
      } catch { badThrew = true; }

      const origAcc = createToolCallStreamAccumulator();
      let origErr = null;
      try {
        origAcc.feed([{ index: 0, id: 'c0', function: { name: 't', arguments: 'a'.repeat(MAX_TOOL_ARGUMENTS_CHARS + 10) } }]);
      } catch (e) { origErr = e; }

      check(
        '15. 变异 M-2B2 捕获：删掉流式 64KB 硬顶后超限分片被放行，原实现抛 ResponseTooLargeError',
        badThrew === false && origErr && origErr.name === 'ResponseTooLargeError'
      );
    }

    /* 16. 变异 M-2B3 捕获：将 slot.argumentsRaw += argChunk 改为覆盖赋值 */
    {
      const mutatedTransport = loadMutatedModule('src/openai-transport.js', (src) =>
        src.replace('slot.argumentsRaw += argChunk;', 'slot.argumentsRaw = argChunk; /* M-2B3 */')
      );
      const badAcc = mutatedTransport.createToolCallStreamAccumulator();
      badAcc.feed([{ index: 0, id: 'c0', function: { name: 't', arguments: '{"a":' } }]);
      badAcc.feed([{ index: 0, function: { arguments: '1}' } }]);
      const badFinal = badAcc.finalize();

      const origAcc = createToolCallStreamAccumulator();
      origAcc.feed([{ index: 0, id: 'c0', function: { name: 't', arguments: '{"a":' } }]);
      origAcc.feed([{ index: 0, function: { arguments: '1}' } }]);
      const origFinal = origAcc.finalize();

      check(
        '16. 变异 M-2B3 捕获：将增量拼接改为覆盖后分片 JSON 损毁报 INVALID_TOOL_ARGUMENTS_JSON，原实现精准还原',
        badFinal[0].parseError === 'INVALID_TOOL_ARGUMENTS_JSON' &&
        origFinal[0].parseError === null && origFinal[0].arguments.a === 1
      );
    }
  } finally {
    globalThis.fetch = realFetch;
  }

  done();
})();

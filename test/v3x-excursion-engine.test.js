/**
 * test/v3x-excursion-engine.test.js — v3.x Phase 3A 外勤工作台核心引擎、沙盒演算与三层持久化回流门禁
 *
 * 16 项离线回归（含 M-3A1 / M-3A2 / M-3A3 三项源码级变异捕获），零外网。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const { DEFAULTS, sanitize } = require('../src/config');
const {
  HANDBACK_TTL_MS,
  MAX_HANDBACK_CHARS,
  MAX_WORKBENCH_FILE_BYTES,
  listWorkbenchFiles,
  writeWorkbenchFile,
  readWorkbenchFile,
  listExcursionLogs,
  readExcursionLog,
  savePendingHandback,
  peekPendingHandback,
  ackPendingHandback,
  ExcursionManager
} = require('../src/excursion-session');
const { listSandboxTopLevel } = require('../src/agent-sandbox');
const { AsyncOutboundExecutor } = require('../src/async-outbound-executor');
const { UserConfirmationGate } = require('../src/agent-confirmation');
const { createCircuitBreaker } = require('../src/circuit-breaker');
const { createFallbackAdapter } = require('../src/fallback-adapter');
const { Brain } = require('../src/brain');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}
function done() {
  console.log(failures === 0 ? '\n全部通过' : `\n失败 ${failures} 项`);
  process.exitCode = failures === 0 ? 0 : 1;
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
  const tmpDirs = [];
  const makeTmpDir = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v3x-excursion-'));
    tmpDirs.push(d);
    return d;
  };

  try {
    /* 1. 配置默认与边界钳位 */
    {
      const defOk = DEFAULTS.excursionMaxTokens === 15000 &&
        DEFAULTS.excursionMaxSteps === 8 &&
        DEFAULTS.excursionMaxWallClockMs === 180000;
      const lo = sanitize({ excursionMaxTokens: 1, excursionMaxSteps: 0, excursionMaxWallClockMs: 500 });
      const hi = sanitize({ excursionMaxTokens: 999999, excursionMaxSteps: 99, excursionMaxWallClockMs: 9999999 });
      check(
        '1. 配置默认与边界钳位：excursionMaxTokens/MaxSteps/MaxWallClockMs 默认值与上下界硬钳准确',
        defOk &&
        lo.excursionMaxTokens === 5000 && lo.excursionMaxSteps === 1 && lo.excursionMaxWallClockMs === 10000 &&
        hi.excursionMaxTokens === 50000 && hi.excursionMaxSteps === 15 && hi.excursionMaxWallClockMs === 600000
      );
    }

    /* 2. 不支持 toolCalling 诚实降级 */
    {
      const userDataDir = makeTmpDir();
      let calls = 0;
      const mgr = new ExcursionManager({
        userDataDir,
        getConfig: () => sanitize({}),
        adapterFactory: () => ({
          providerId: 'local',
          capabilities: () => ({ streaming: true, tools: false, toolCalling: false }),
          complete: async () => { calls++; return { text: 'should not run' }; }
        })
      });
      const r = await mgr.runExcursion({ goal: '看看文档' });
      check(
        '2. 不支持 toolCalling 诚实降级：返回 TOOL_CALLING_UNSUPPORTED，0 次调用、0 建冷存档案',
        r.ok === false && r.code === 'TOOL_CALLING_UNSUPPORTED' &&
        calls === 0 && listExcursionLogs(userDataDir).length === 0
      );
    }

    /* 3. 单并发锁与独立 Adapter 故障隔离 */
    {
      const userDataDir = makeTmpDir();
      const mainBreaker = createCircuitBreaker({ failureThreshold: 2, cooldownMs: 60000 });
      createFallbackAdapter({
        primary: { providerId: 'deepseek', capabilities: () => ({ toolCalling: true }), complete: async () => ({ text: 'ok' }) },
        secondary: null,
        breaker: mainBreaker
      });
      let releaseFirst;
      const firstGate = new Promise((r) => { releaseFirst = r; });
      let failAdapter = false;
      const mgr = new ExcursionManager({
        userDataDir,
        getConfig: () => sanitize({}),
        adapterFactory: () => ({
          providerId: 'deepseek',
          capabilities: () => ({ streaming: true, tools: true, toolCalling: true }),
          complete: async () => {
            if (failAdapter) {
              const e = new Error('503');
              e.retryable = true;
              e.errorType = 'server_error';
              throw e;
            }
            await firstGate;
            return { text: '外勤完成', toolCalls: [], finishReason: 'stop', usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
          }
        })
      });
      const p1 = mgr.runExcursion({ goal: '第一场外勤' });
      const p2 = await mgr.runExcursion({ goal: '第二场并发外勤' });
      releaseFirst();
      const r1 = await p1;

      failAdapter = true;
      const rFail1 = await mgr.runExcursion({ goal: '撞 503 测试 1' });
      const rFail2 = await mgr.runExcursion({ goal: '撞 503 测试 2' });
      const breakerState = mainBreaker.getState();

      check(
        '3. 单并发锁与独立 Adapter 故障隔离：并发第 2 场拒 EXCURSION_ALREADY_RUNNING；外勤连撞 503 绝不触发主对话熔断器',
        r1.ok === true && p2.ok === false && p2.code === 'EXCURSION_ALREADY_RUNNING' &&
        rFail1.stopReason === 'adapter_error' && rFail2.stopReason === 'adapter_error' &&
        breakerState.state === 'closed' && breakerState.consecutiveFailures === 0
      );
    }

    /* 4. 原生多步工具循环端到端（roMounts + 沙盒 _workbench/ 文本演算） */
    {
      const rootDir = makeTmpDir();
      const userDataDir = path.join(rootDir, 'userdata');
      const sandboxDir = path.join(rootDir, 'sandbox');
      const mountDir = path.join(rootDir, 'docs_mount');
      fs.mkdirSync(userDataDir, { recursive: true });
      fs.mkdirSync(sandboxDir, { recursive: true });
      fs.mkdirSync(mountDir, { recursive: true });
      fs.writeFileSync(path.join(mountDir, 'readme.md'), '第一行内容\n第二行关键事实：温度 24 度\n', 'utf8');

      let addSelfNoteCalls = 0;
      const fakeMemory = {
        data: { windowNo: 5, epoch: 1, history: [{ role: 'user', content: '帮我查一下 docs 里写了几度' }] },
        systemText: () => 'SYS_FROZEN_V3',
        addSelfNote: () => { addSelfNoteCalls++; }
      };
      const cfg = sanitize({
        localReadOnlyMounts: [{ mountId: 'docs', label: 'Docs', rootPath: mountDir }],
        agentCapabilityModes: { 'local.list': 'auto', 'local.read_range': 'auto' }
      });

      let turn = 0;
      let capturedToolNames = [];
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        memory: fakeMemory,
        getConfig: () => cfg,
        adapterFactory: () => ({
          providerId: 'deepseek',
          capabilities: () => ({ streaming: true, tools: true, toolCalling: true }),
          complete: async (_msgs, opts) => {
            if (turn === 0 && opts && Array.isArray(opts.tools)) {
              capturedToolNames = opts.tools.map((t) => t.function && t.function.name);
            }
            turn++;
            if (turn === 1) {
              return {
                text: '',
                finishReason: 'tool_calls',
                toolCalls: [{ id: 'c1', type: 'function', name: 'local_list', argumentsRaw: '{"mountId":"docs"}', arguments: { mountId: 'docs' }, parseError: null }],
                usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }
              };
            }
            if (turn === 2) {
              return {
                text: '',
                finishReason: 'tool_calls',
                toolCalls: [{ id: 'c2', type: 'function', name: 'local_read_range', argumentsRaw: '{"mountId":"docs","relPath":"readme.md","startLine":1,"lineCount":5}', arguments: { mountId: 'docs', relPath: 'readme.md', startLine: 1, lineCount: 5 }, parseError: null }],
                usage: { prompt_tokens: 150, completion_tokens: 25, total_tokens: 175 }
              };
            }
            if (turn === 3) {
              return {
                text: '',
                finishReason: 'tool_calls',
                toolCalls: [{ id: 'c3', type: 'function', name: 'workbench_write', argumentsRaw: '{"relPath":"notes.md","content":"查到温度 24 度"}', arguments: { relPath: 'notes.md', content: '查到温度 24 度' }, parseError: null }],
                usage: { prompt_tokens: 180, completion_tokens: 20, total_tokens: 200 }
              };
            }
            return {
              text: '我去 docs 里翻了下 readme.md，里面记着温度 24 度，已经顺手记在工作台 notes.md 里了。',
              finishReason: 'stop',
              toolCalls: [],
              usage: { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 }
            };
          }
        })
      });

      const res = await mgr.runExcursion({ goal: '查一下 docs 里的温度并记在工作台' });
      const log = readExcursionLog(userDataDir, res.excursionId);
      const wbRead = readWorkbenchFile(sandboxDir, res.excursionId, 'notes.md');
      check(
        '4. 原生多步工具循环端到端：local_list -> local_read_range -> workbench_write 全部 ok=true 且真实读出 24 度，零调用 addSelfNote',
        capturedToolNames.includes('local_list') && capturedToolNames.includes('local_read_range') && capturedToolNames.includes('workbench_write') &&
        res.ok === true && res.stopReason === 'completed' && res.steps.length === 3 &&
        res.steps.every((s) => s.ok === true) && res.steps[0].code === 'OK' &&
        res.steps[1].summary.includes('温度 24 度') &&
        res.workbenchFiles.includes('notes.md') && wbRead.ok && wbRead.content.includes('24 度') &&
        log && log.excursionId === res.excursionId && log.steps.length === 3 &&
        res.handback && res.handback.formattedText.length <= MAX_HANDBACK_CHARS &&
        addSelfNoteCalls === 0
      );
    }

    /* 5. 沙盒 _workbench/ 隔离与扩展名防线 */
    {
      const sandboxDir = makeTmpDir();
      fs.writeFileSync(path.join(sandboxDir, 'top.txt'), 'top level', 'utf8');
      const eid = 'exc_test_wb01';
      const badJs = writeWorkbenchFile(sandboxDir, eid, 'evil.js', 'console.log(1)');
      const badPy = writeWorkbenchFile(sandboxDir, eid, 'evil.py', 'print(1)');
      const badEsc = writeWorkbenchFile(sandboxDir, eid, '../escape.txt', 'nope');
      const badDot = writeWorkbenchFile(sandboxDir, eid, '.hidden.txt', 'nope');
      const badBig = writeWorkbenchFile(sandboxDir, eid, 'big.txt', 'A'.repeat(MAX_WORKBENCH_FILE_BYTES + 10));
      const goodMd = writeWorkbenchFile(sandboxDir, eid, 'draft.md', 'hello workbench');
      const ghostRead = readWorkbenchFile(sandboxDir, eid, 'nonexistent_sub/a.txt');
      const ghostDirCreated = fs.existsSync(path.join(sandboxDir, '_workbench', eid, 'nonexistent_sub'));
      const topFiles = listSandboxTopLevel(sandboxDir);
      const wbFiles = listWorkbenchFiles(sandboxDir, eid);
      check(
        '5. 沙盒 _workbench/ 隔离与扩展名防线：拒 .js/.py/../点文件/超64KB；只读不存在路径零建目录；listSandboxTopLevel 不受干扰',
        !badJs.ok && badJs.code === 'DISALLOWED_EXTENSION' &&
        !badPy.ok && badPy.code === 'DISALLOWED_EXTENSION' &&
        !badEsc.ok && badEsc.code === 'INVALID_WORKBENCH_PATH' &&
        !badDot.ok && badDot.code === 'INVALID_WORKBENCH_PATH' &&
        !badBig.ok && badBig.code === 'WORKBENCH_FILE_TOO_LARGE' &&
        !ghostRead.ok && ghostRead.code === 'FILE_NOT_FOUND' && !ghostDirCreated &&
        goodMd.ok === true &&
        topFiles.length === 1 && topFiles[0].name === 'top.txt' &&
        wbFiles.files.length === 1 && wbFiles.files[0].relPath === 'draft.md'
      );
    }

    /* 6. 三重硬熔断（Token 帽 / 步数帽 / 时长帽）与主动叫停 stop() */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const infiniteToolAdapter = (tokensPerCall = 100, onCall = null) => ({
        providerId: 'deepseek',
        capabilities: () => ({ streaming: true, tools: true, toolCalling: true }),
        complete: async (_msgs, opts) => {
          if (!opts || !opts.tools) {
            return { text: '收尾印象', toolCalls: [], finishReason: 'stop', usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } };
          }
          if (onCall) await onCall();
          return {
            text: '',
            finishReason: 'tool_calls',
            toolCalls: [{ id: 'tc_' + Math.random(), type: 'function', name: 'workbench_list', argumentsRaw: '{}', arguments: {}, parseError: null }],
            usage: { prompt_tokens: tokensPerCall, completion_tokens: 0, total_tokens: tokensPerCall }
          };
        }
      });

      // 步数帽
      const mStep = new ExcursionManager({
        userDataDir, sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'finalize', excursionMaxSteps: 2 }),
        adapterFactory: () => infiniteToolAdapter(100)
      });
      const rStep = await mStep.runExcursion({ goal: '步数测试' });

      // Token 帽
      const mTok = new ExcursionManager({
        userDataDir, sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'finalize', excursionMaxTokens: 5000, excursionMaxSteps: 10 }),
        adapterFactory: () => infiniteToolAdapter(3000)
      });
      const rTok = await mTok.runExcursion({ goal: 'token测试' });

      // 时长帽
      let fakeNow = 1000000;
      const mTime = new ExcursionManager({
        userDataDir, sandboxDir,
        now: () => fakeNow,
        getConfig: () => sanitize({ excursionHardStopMode: 'finalize', excursionMaxWallClockMs: 10000, excursionMaxSteps: 10 }),
        adapterFactory: () => infiniteToolAdapter(100, () => { fakeNow += 12000; })
      });
      const rTime = await mTime.runExcursion({ goal: '时长测试' });

      // 主动叫停 stop()
      let mgrStop;
      mgrStop = new ExcursionManager({
        userDataDir, sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'finalize', excursionMaxSteps: 10 }),
        adapterFactory: () => infiniteToolAdapter(100, () => { mgrStop.stop(); })
      });
      const rStop = await mgrStop.runExcursion({ goal: '叫停测试' });

      check(
        '6. 三重硬熔断与主动叫停：steps_exhausted / tokens_exhausted / wall_clock_exceeded / user_stopped 均优雅收尾并落盘',
        rStep.stopReason === 'steps_exhausted' && rStep.steps.length === 2 &&
        rTok.stopReason === 'tokens_exhausted' &&
        rTime.stopReason === 'wall_clock_exceeded' &&
        rStop.stopReason === 'user_stopped' &&
        Boolean(rStop.handback)
      );
    }

    /* 7. 受控 MCP 接入与 CONFIRMATION_REQUIRED 暂停/续跑 */
    {
      const userDataDir = makeTmpDir();
      const gate = new UserConfirmationGate({ ttlMs: 60000 });
      let mcpExecCount = 0;
      const cfg = sanitize({
        mcpServers: {
          wrSrv: { enabled: true, transport: 'stdio', riskTier: 'mutating', command: process.execPath, allowedTools: ['post'] }
        },
        agentCapabilityModes: { 'mcp.wrSrv.post': 'auto' }
      });
      const outbound = new AsyncOutboundExecutor({
        getConfig: () => cfg,
        confirmation: gate,
        clientFactory: () => ({
          callTool: async () => { mcpExecCount++; return { ok: true, code: 'OK', envelope: { content: 'posted_ok' } }; },
          close: async () => {}
        })
      });

      const runWithDecision = async (decision) => {
        let turn = 0;
        const events = [];
        const mgr = new ExcursionManager({
          userDataDir,
          getConfig: () => cfg,
          outboundExecutor: outbound,
          confirmation: gate,
          onEvent: (ev) => events.push(ev),
          adapterFactory: () => ({
            providerId: 'deepseek',
            capabilities: () => ({ streaming: true, tools: true, toolCalling: true }),
            complete: async () => {
              turn++;
              if (turn === 1) {
                return {
                  text: '',
                  finishReason: 'tool_calls',
                  toolCalls: [{ id: 'm1', type: 'function', name: 'mcp__wrSrv__post', argumentsRaw: '{"msg":"hi"}', arguments: { msg: 'hi' }, parseError: null }],
                  usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 }
                };
              }
              return { text: '完成', toolCalls: [], finishReason: 'stop', usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } };
            }
          })
        });
        const r = await mgr.runExcursion({
          goal: '测试 MCP 确认',
          requestConfirmation: async (req) => {
            if (decision === 'approved') gate.confirm(req.proposalId, 'approved');
            return decision;
          }
        });
        return { r, events };
      };

      const rej = await runWithDecision('rejected');
      const countAfterRej = mcpExecCount;
      const app = await runWithDecision('approved');
      check(
        '7. 受控 MCP 与 CONFIRMATION_REQUIRED 暂停/续跑：发出 awaiting_confirmation，拒绝 0 执行，批准后安全执行',
        rej.events.some((e) => e.type === 'awaiting_confirmation' && e.excursionId && e.proposalId) &&
        rej.r.steps[0].ok === false && rej.r.steps[0].code === 'USER_REJECTED_CONFIRMATION' &&
        countAfterRej === 0 &&
        app.r.steps[0].ok === true && mcpExecCount === 1
      );
    }

    /* 8. 跨窗版本一致防护 */
    {
      const userDataDir = makeTmpDir();
      const fakeMemory = {
        data: { windowNo: 10, epoch: 1, history: [] },
        systemText: () => 'SYS_W10'
      };
      const mgr = new ExcursionManager({
        userDataDir,
        memory: fakeMemory,
        getConfig: () => sanitize({}),
        adapterFactory: () => ({
          providerId: 'deepseek',
          capabilities: () => ({ streaming: true, tools: true, toolCalling: true }),
          complete: async () => {
            fakeMemory.data.windowNo = 11; // 模拟外勤期间主窗关窗推进
            return { text: '查完了', toolCalls: [], finishReason: 'stop', usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
          }
        })
      });
      const r = await mgr.runExcursion({ goal: '跨窗测试' });
      check(
        '8. 跨窗版本一致防护：外勤期间主窗从 W10 推进到 W11，归来手记准确记录 baseWindowNo=10/endWindowNo=11/crossWindow=true',
        r.handback.baseWindowNo === 10 && r.handback.endWindowNo === 11 && r.handback.crossWindow === true &&
        r.handback.formattedText.includes('W10→W11')
      );
    }

    /* 9-12. Brain.ask 归来手记三大补丁（owner专属 / 重启存活+24h TTL / 失败不蒸发+成功ack）+ 零破缓存 + history 纯净 */
    {
      const userDataDir = makeTmpDir();
      const brain = new Brain(userDataDir, {
        apiKey: 'sk-test-fixture-000',
        model: 'deepseek-chat',
        baseURL: 'https://api.deepseek.com',
        provider: 'deepseek'
      });
      const sysBefore = brain.memory.systemText();
      const hb = savePendingHandback(userDataDir, {
        excursionId: 'exc_brain_01',
        baseWindowNo: 1,
        endWindowNo: 1,
        goal: '帮我看下笔记',
        stopReason: 'completed',
        accessedTargets: ['local:docs/a.md'],
        workbenchFiles: ['sum.md'],
        impression: '我刚刚翻了 docs/a.md，记下重点了。'
      });

      const seenPayloads = [];
      let shouldFail = false;
      brain.api.stream = async (msgs) => {
        seenPayloads.push(JSON.parse(JSON.stringify(msgs)));
        if (shouldFail) throw new Error('network_down');
        return { text: '好的，我知道了', usage: { prompt_cache_hit_tokens: 80, prompt_cache_miss_tokens: 20, completion_tokens: 10 }, observedModel: 'deepseek-chat' };
      };

      // 9. 访客轮绝不可见且不消费
      await brain.ask('嗨，你在干嘛', () => {}, {
        peerEnvelope: {
          payload: {
            sender: { kind: 'visitor', peerId: 'acha', displayName: '阿茶' },
            kind: 'message',
            text: '嗨，你在干嘛'
          }
        }
      });
      const visitorSawHandback = JSON.stringify(seenPayloads[0]).includes('我刚刚翻了 docs/a.md');
      const stillPendingAfterVisitor = Boolean(peekPendingHandback(userDataDir, { participant: 'owner' }));

      // 11a. 主人轮失败不蒸发
      shouldFail = true;
      let errCaught = false;
      try { await brain.ask('你查得怎么样了', () => {}); } catch { errCaught = true; }
      const stillPendingAfterFail = Boolean(peekPendingHandback(userDataDir, { participant: 'owner' }));

      // 11b. 主人轮成功注入并原子 ack
      shouldFail = false;
      await brain.ask('再问一次，查得怎么样了', () => {});
      const ownerSawHandback = JSON.stringify(seenPayloads[2]).includes('我刚刚翻了 docs/a.md');
      const clearedAfterSuccess = peekPendingHandback(userDataDir, { participant: 'owner' }) === null;

      // 第 3 轮不再重复注入
      await brain.ask('下一句闲聊', () => {});
      const thirdTurnNoDup = !JSON.stringify(seenPayloads[3]).includes('我刚刚翻了 docs/a.md');

      const sysAfter = brain.memory.systemText();
      const historyHasHandback = brain.memory.data.history.some((m) => String(m.content || '').includes('外勤归来手记'));

      check(
        '9. 归来手记 P1-1 补丁 ①（owner 专属防访客劫持）：访客轮不可见且不消费，随后 owner 轮正常注入',
        !visitorSawHandback && stillPendingAfterVisitor && ownerSawHandback
      );

      // 10. 重启存活 + 24h TTL
      const t0 = 1700000000000;
      savePendingHandback(userDataDir, {
        excursionId: 'exc_ttl_01', baseWindowNo: 1, endWindowNo: 1, goal: 'ttl', stopReason: 'completed', impression: 'hi'
      }, t0);
      const alive = peekPendingHandback(userDataDir, { participant: 'owner', nowMs: t0 + HANDBACK_TTL_MS - 1000 });
      const expired = peekPendingHandback(userDataDir, { participant: 'owner', nowMs: t0 + HANDBACK_TTL_MS + 1000 });
      check(
        '10. 归来手记 P1-1 补丁 ②（重启存活 + 24h TTL）：磁盘持久化跨实例可读，超 24h 返回 null',
        Boolean(alive) && expired === null
      );

      check(
        '11. 归来手记 P1-1 补丁 ③（失败不蒸发，成功后 ack）：网络报错保留手记，成功后按 handbackId 清除且下轮不重复',
        errCaught && stillPendingAfterFail && clearedAfterSuccess && thirdTurnNoDup && Boolean(hb.handbackId)
      );

      check(
        '12. 主对话前缀缓存零破坏 + memory.history 零污染：systemText 逐字节恒等，history 不含归来手记',
        sysBefore === sysAfter && !historyHasHandback
      );
    }

    /* 13. P1-4 分桶合账与主命中率隔离 */
    {
      const userDataDir = makeTmpDir();
      const brain = new Brain(userDataDir, sanitize({
        apiKey: 'sk-test-fixture-000',
        model: 'deepseek-chat',
        baseURL: 'https://api.deepseek.com',
        provider: 'deepseek'
      }));
      brain.track({ prompt_cache_hit_tokens: 900, prompt_cache_miss_tokens: 100, completion_tokens: 50 }, false, 'chat', 'deepseek');
      const beforeHit = brain.stats.hit;
      const beforeMiss = brain.stats.miss;
      const beforeRate = brain.stats.lastHitRate;
      const beforeCost = brain.stats.cost;
      brain.pendingCacheBreakReason = 'wardrobe_change';

      brain.track({ prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 2000, completion_tokens: 200 }, true, 'excursion', 'deepseek');
      const rep = brain.report();
      check(
        '13. P1-4 分桶合账与主命中率隔离：excursionCalls/excursionCost 如实记录并合入 stats.cost，主命中率与 pendingCacheBreakReason 零污染',
        rep.excursionCalls === 1 && rep.excursionCost > 0 &&
        brain.stats.cost > beforeCost &&
        brain.stats.hit === beforeHit && brain.stats.miss === beforeMiss &&
        brain.stats.lastHitRate === beforeRate &&
        brain.pendingCacheBreakReason === 'wardrobe_change'
      );
    }

    /* 14. 变异 M-3A1 捕获：移除 peekPendingHandback 的 participant !== 'owner' 拦截 */
    {
      const userDataDir = makeTmpDir();
      savePendingHandback(userDataDir, {
        excursionId: 'exc_mut_1', baseWindowNo: 1, endWindowNo: 1, goal: 'secret', stopReason: 'completed', impression: 'owner only'
      });
      const mutMod = loadMutatedModule('src/excursion-session.js', (src) =>
        src.replace("if (participant !== 'owner') return null;", '/* M-3A1 removed */')
      );
      const hijacked = mutMod.peekPendingHandback(userDataDir, { participant: 'visitor:acha' });
      const blocked = peekPendingHandback(userDataDir, { participant: 'visitor:acha' });
      check(
        '14. 变异 M-3A1 捕获：删掉 owner 专属校验后访客劫持读出外勤手记，原实现硬拒返回 null',
        Boolean(hijacked && hijacked.impression === 'owner only') && blocked === null
      );
    }

    /* 15. 变异 M-3A2 捕获：发请求前提前 drain 手记导致失败蒸发（含源码顺序断言 + vm 变异） */
    {
      const brainSrc = fs.readFileSync(path.resolve(__dirname, '../src/brain.js'), 'utf8');
      const streamIdx = brainSrc.indexOf('this.api.stream(');
      const ackIdx = brainSrc.indexOf('ackPendingHandback(');
      const ackAfterStream = streamIdx > 0 && ackIdx > streamIdx;

      const mutBrainMod = loadMutatedModule('src/brain.js', (src) =>
        src.replace(
          'pendingExcursionHandback = peekPendingHandback(this.dir, { participant: activeParticipant });',
          'pendingExcursionHandback = peekPendingHandback(this.dir, { participant: activeParticipant }); if (pendingExcursionHandback) require("./excursion-session").ackPendingHandback(this.dir, pendingExcursionHandback.handbackId); /* M-3A2 */'
        )
      );
      const badDir = makeTmpDir();
      savePendingHandback(badDir, {
        excursionId: 'exc_mut_2b', baseWindowNo: 1, endWindowNo: 1, goal: 'keep', stopReason: 'completed', impression: 'lost'
      });
      const badBrain = new mutBrainMod.Brain(badDir, {
        apiKey: 'sk-test-fixture-000', model: 'deepseek-chat', baseURL: 'https://api.deepseek.com', provider: 'deepseek'
      });
      badBrain.api.stream = async () => { throw new Error('boom'); };
      try { await badBrain.ask('hello', () => {}); } catch {}
      const badLost = peekPendingHandback(badDir, { participant: 'owner' }) === null;

      const userDataDir = makeTmpDir();
      const hb = savePendingHandback(userDataDir, {
        excursionId: 'exc_mut_2', baseWindowNo: 1, endWindowNo: 1, goal: 'keep', stopReason: 'completed', impression: 'do not lose'
      });
      const brain = new Brain(userDataDir, {
        apiKey: 'sk-test-fixture-000', model: 'deepseek-chat', baseURL: 'https://api.deepseek.com', provider: 'deepseek'
      });
      brain.api.stream = async () => { throw new Error('boom'); };
      try { await brain.ask('hello', () => {}); } catch {}
      const origKept = peekPendingHandback(userDataDir, { participant: 'owner' });
      check(
        '15. 变异 M-3A2 捕获：vm 变异将 ack 提前到 stream 前导致失败后手记蒸发，原实现失败后完整保留',
        ackAfterStream && badLost && Boolean(origKept && origKept.handbackId === hb.handbackId)
      );
    }

    /* 16. 变异 M-3A3 捕获：移除 maxSteps 硬熔断 */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const mutMod = loadMutatedModule('src/excursion-session.js', (src) =>
        src
          .replace("if (state.stepCount >= maxSteps) { stopReason = 'steps_exhausted'; break; }", '/* M-3A3-a */')
          .replace("if (state.stepCount >= maxSteps) { stopReason = 'steps_exhausted'; break; }", '/* M-3A3-b */')
      );
      let mutCalls = 0;
      const mutMgr = new mutMod.ExcursionManager({
        userDataDir, sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'finalize', excursionMaxSteps: 2 }),
        adapterFactory: () => ({
          providerId: 'deepseek',
          capabilities: () => ({ streaming: true, tools: true, toolCalling: true }),
          complete: async (_m, opts) => {
            if (!opts || !opts.tools) return { text: 'end', toolCalls: [], finishReason: 'stop' };
            mutCalls++;
            if (mutCalls >= 5) return { text: 'escaped', toolCalls: [], finishReason: 'stop' };
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{ id: 'c' + mutCalls, type: 'function', name: 'workbench_list', argumentsRaw: '{}', arguments: {}, parseError: null }]
            };
          }
        })
      });
      const mutRes = await mutMgr.runExcursion({ goal: 'mut steps' });

      const origMgr = new ExcursionManager({
        userDataDir, sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'finalize', excursionMaxSteps: 2 }),
        adapterFactory: () => ({
          providerId: 'deepseek',
          capabilities: () => ({ streaming: true, tools: true, toolCalling: true }),
          complete: async (_m, opts) => {
            if (!opts || !opts.tools) return { text: 'end', toolCalls: [], finishReason: 'stop' };
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{ id: 'o1', type: 'function', name: 'workbench_list', argumentsRaw: '{}', arguments: {}, parseError: null }]
            };
          }
        })
      });
      const origRes = await origMgr.runExcursion({ goal: 'orig steps' });

      check(
        '16. 变异 M-3A3 捕获：删掉 maxSteps 熔断后突破 2 步上限失控跑满 5 步，原实现精确在 2 步硬熔断',
        mutRes.steps.length === 4 && origRes.stopReason === 'steps_exhausted' && origRes.steps.length === 2
      );
    }
  } finally {
    for (const d of tmpDirs) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
  }

  done();
})();

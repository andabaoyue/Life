/**
 * test/v3x-excursion-v2-checkpoint.test.js — v3.x Phase 3C Batch A
 * 外勤断点续跑、软暂停检查点与崩溃自愈门禁
 *
 * 16 项纯离线回归（含 M-3C1 / M-3C2 / M-3C3 三项源码级变异捕获）。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const { DEFAULTS, sanitize } = require('../src/config');
const {
  EXCURSION_SESSIONS_DIR,
  computeToolCallFingerprint,
  detectSemanticSpin,
  healDanglingToolCalls,
  saveExcursionSession,
  loadExcursionSession,
  listExcursionSessions,
  peekPendingHandback,
  readExcursionLog,
  ExcursionManager
} = require('../src/excursion-session');
const { registerExcursionIpc } = require('../src/main-excursion-ipc');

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

function makeMockIpcGuard() {
  const handlers = new Map();
  const listeners = new Map();
  return {
    handlers,
    listeners,
    handle: (ch, fn) => handlers.set(ch, fn),
    on: (ch, fn) => listeners.set(ch, fn)
  };
}

function makeToolAdapter(scriptFn) {
  return () => ({
    providerId: 'deepseek',
    capabilities: () => ({ streaming: true, tools: true, toolCalling: true }),
    complete: async (messages, opts) => scriptFn(messages, opts)
  });
}

(async () => {
  const tmpDirs = [];
  const makeTmpDir = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v3x-exc-ckpt-'));
    tmpDirs.push(d);
    return d;
  };

  try {
    /* 1. 配置默认与边界钳位 */
    {
      const def = sanitize({});
      const bad = sanitize({
        excursionHardStopMode: 'bogus',
        excursionCheckpointSteps: 999,
        excursionCheckpointTokens: 9999999,
        excursionSpinWindowSize: 1,
        excursionSpinRepeatThreshold: 99,
        excursionMaxConsecutiveToolErrors: 0
      });
      const zero = sanitize({
        excursionHardStopMode: 'finalize',
        excursionCheckpointSteps: -5,
        excursionCheckpointTokens: 0,
        excursionSpinWindowSize: 50,
        excursionSpinRepeatThreshold: 1,
        excursionMaxConsecutiveToolErrors: 20
      });
      const lowPos = sanitize({
        excursionCheckpointSteps: 1,
        excursionCheckpointTokens: 100
      });
      check(
        '1. 配置默认与边界钳位：6 项默认值准确，非法枚举回落 pause，各上下界硬钳且 <=0 归 0',
        DEFAULTS.excursionHardStopMode === 'pause' &&
        DEFAULTS.excursionCheckpointSteps === 0 &&
        DEFAULTS.excursionCheckpointTokens === 0 &&
        DEFAULTS.excursionSpinWindowSize === 10 &&
        DEFAULTS.excursionSpinRepeatThreshold === 3 &&
        DEFAULTS.excursionMaxConsecutiveToolErrors === 3 &&
        def.excursionHardStopMode === 'pause' &&
        bad.excursionHardStopMode === 'pause' &&
        bad.excursionCheckpointSteps === 100 &&
        bad.excursionCheckpointTokens === 500000 &&
        bad.excursionSpinWindowSize === 4 &&
        bad.excursionSpinRepeatThreshold === 10 &&
        bad.excursionMaxConsecutiveToolErrors === 1 &&
        zero.excursionHardStopMode === 'finalize' &&
        zero.excursionCheckpointSteps === 0 &&
        zero.excursionCheckpointTokens === 0 &&
        zero.excursionSpinWindowSize === 30 &&
        zero.excursionSpinRepeatThreshold === 2 &&
        zero.excursionMaxConsecutiveToolErrors === 10 &&
        lowPos.excursionCheckpointSteps === 1 &&
        lowPos.excursionCheckpointTokens === 5000
      );
    }

    /* 2. 默认 pause 模式不被旧 excursionMaxSteps 强行结案 */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      let turn = 0;
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause', excursionMaxSteps: 2 }),
        adapterFactory: makeToolAdapter(async () => {
          turn++;
          if (turn <= 4) {
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{
                id: 'tc_' + turn,
                type: 'function',
                name: 'workbench_write',
                argumentsRaw: JSON.stringify({ relPath: `note_${turn}.md`, content: `step ${turn}` }),
                arguments: { relPath: `note_${turn}.md`, content: `step ${turn}` },
                parseError: null
              }],
              usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }
            };
          }
          return {
            text: '四步全部整理完毕。',
            finishReason: 'stop',
            toolCalls: [],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }
          };
        })
      });
      const res = await mgr.runExcursion({ goal: '连续 4 步整理笔记' });
      check(
        '2. 默认 pause 模式不自动结案：excursionMaxSteps=2 时仍完整跑完 4 步并正常完成',
        res.ok === true && res.status === 'completed' && res.stopReason === 'completed' && res.steps.length === 4
      );
    }

    /* 3. 可选里程碑软暂停（绝不写半成品手记） */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const events = [];
      let turn = 0;
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        onEvent: (ev) => events.push(ev),
        getConfig: () => sanitize({ excursionHardStopMode: 'pause', excursionCheckpointSteps: 2 }),
        adapterFactory: makeToolAdapter(async () => {
          turn++;
          return {
            text: '',
            finishReason: 'tool_calls',
            toolCalls: [{
              id: 'cp_' + turn,
              type: 'function',
              name: 'workbench_write',
              argumentsRaw: JSON.stringify({ relPath: `p_${turn}.md`, content: `draft ${turn}` }),
              arguments: { relPath: `p_${turn}.md`, content: `draft ${turn}` },
              parseError: null
            }],
            usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 }
          };
        })
      });
      const res = await mgr.runExcursion({ goal: '里程碑软暂停测试' });
      const diskSession = loadExcursionSession(userDataDir, res.excursionId);
      const hb = peekPendingHandback(userDataDir, { participant: 'owner' });
      const pausedEv = events.find((e) => e.type === 'excursion_paused');
      check(
        '3. 可选里程碑软暂停：跑满 2 步软暂停落盘检查点且 peekPendingHandback 为 null（零半成品总结）',
        res.ok === true && res.status === 'paused' && res.pauseReason === 'checkpoint_steps' &&
        res.canResume === true && res.steps.length === 2 &&
        Boolean(diskSession && diskSession.status === 'paused' && diskSession.stepCount === 2) &&
        hb === null && Boolean(pausedEv && pausedEv.pauseReason === 'checkpoint_steps')
      );
    }

    /* 4. 手动 pause() 软暂停保现场 */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      let turn = 0;
      let mgr;
      mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause' }),
        adapterFactory: makeToolAdapter(async () => {
          turn++;
          if (turn === 2) {
            mgr.pause();
            throw Object.assign(new Error('user_paused'), { name: 'AbortError' });
          }
          return {
            text: '',
            finishReason: 'tool_calls',
            toolCalls: [{
              id: 'mp_' + turn,
              type: 'function',
              name: 'workbench_write',
              argumentsRaw: JSON.stringify({ relPath: 'part1.md', content: 'first step' }),
              arguments: { relPath: 'part1.md', content: 'first step' },
              parseError: null
            }],
            usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 }
          };
        })
      });
      const res = await mgr.runExcursion({ goal: '手动暂停保现场' });
      const diskSession = loadExcursionSession(userDataDir, res.excursionId);
      const hb = peekPendingHandback(userDataDir, { participant: 'owner' });
      check(
        '4. 手动 pause() 软暂停保现场：返回 user_paused、保留已跑步骤与消息栈、零写 pendingHandback',
        res.ok === true && res.status === 'paused' && res.pauseReason === 'user_paused' &&
        res.steps.length === 1 &&
        Boolean(diskSession && diskSession.status === 'paused' && diskSession.messages.length >= 4) &&
        hb === null
      );
    }

    /* 5. 跨实例磁盘断点续跑（模拟应用重启） */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      let turn1 = 0;
      const mgr1 = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause', excursionCheckpointSteps: 1 }),
        adapterFactory: makeToolAdapter(async () => {
          turn1++;
          return {
            text: '',
            finishReason: 'tool_calls',
            toolCalls: [{
              id: 'r1_' + turn1,
              type: 'function',
              name: 'workbench_write',
              argumentsRaw: JSON.stringify({ relPath: 's1.md', content: 'step1' }),
              arguments: { relPath: 's1.md', content: 'step1' },
              parseError: null
            }],
            usage: { prompt_tokens: 60, completion_tokens: 10, total_tokens: 70 }
          };
        })
      });
      const paused = await mgr1.runExcursion({ goal: '跨重启续跑测试' });

      let turn2 = 0;
      const mgr2 = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause' }),
        adapterFactory: makeToolAdapter(async () => {
          turn2++;
          if (turn2 === 1) {
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{
                id: 'r2_1',
                type: 'function',
                name: 'workbench_write',
                argumentsRaw: JSON.stringify({ relPath: 's2.md', content: 'step2' }),
                arguments: { relPath: 's2.md', content: 'step2' },
                parseError: null
              }],
              usage: { prompt_tokens: 90, completion_tokens: 15, total_tokens: 105 }
            };
          }
          return {
            text: '重启后顺利接续完成两步整理。',
            finishReason: 'stop',
            toolCalls: [],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }
          };
        })
      });
      const resumed = await mgr2.resumeExcursion({ excursionId: paused.excursionId });
      const sessions = listExcursionSessions(userDataDir, 10);
      check(
        '5. 跨实例磁盘断点续跑（模拟重启）：新实例接续 messages 与 stepCount 跑完并正常落盘',
        paused.status === 'paused' &&
        resumed.ok === true && resumed.status === 'completed' && resumed.stopReason === 'completed' &&
        resumed.steps.length === 2 &&
        resumed.workbenchFiles.includes('s1.md') && resumed.workbenchFiles.includes('s2.md') &&
        sessions.some((s) => s.excursionId === paused.excursionId && s.status === 'completed')
      );
    }

    /* 6. 尾部 role:'user' 插话纠偏与 systemPrompt 字节恒等 */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const fakeSecret = 'sk-' + 'live1234567890abcdefghijklmnop';
      let sysBefore = '';
      const mgr1 = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause', excursionCheckpointSteps: 1 }),
        adapterFactory: makeToolAdapter(async (msgs) => {
          sysBefore = msgs[0].content;
          return {
            text: '',
            finishReason: 'tool_calls',
            toolCalls: [{
              id: 'st_1',
              type: 'function',
              name: 'workbench_list',
              argumentsRaw: '{}',
              arguments: {},
              parseError: null
            }],
            usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 }
          };
        })
      });
      const paused = await mgr1.runExcursion({ goal: '插话纠偏测试' });
      const beforeSnap = loadExcursionSession(userDataDir, paused.excursionId);
      const beforeLen = beforeSnap.messages.length;

      let capturedOnResume = null;
      const mgr2 = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause' }),
        adapterFactory: makeToolAdapter(async (msgs) => {
          capturedOnResume = msgs.map((m) => ({ ...m }));
          return { text: '收到纠偏，已聚焦安全边界。', finishReason: 'stop', toolCalls: [] };
        })
      });
      const res = await mgr2.resumeExcursion({
        excursionId: paused.excursionId,
        steeringText: `换个角度，重点看安全边界（附测试串 ${fakeSecret}）`
      });
      const tail = capturedOnResume && capturedOnResume[capturedOnResume.length - 1];
      const prevMsg = capturedOnResume && capturedOnResume[capturedOnResume.length - 2];
      const historyUnchanged = beforeSnap.messages.every((m, idx) =>
        JSON.stringify(m) === JSON.stringify(capturedOnResume[idx])
      );
      check(
        '6. 尾部 user 插话纠偏与 systemPrompt 字节恒等：messages[0] 与既有历史零改动，纠偏追加尾部且脱敏',
        res.ok === true &&
        Boolean(capturedOnResume && capturedOnResume.length === beforeLen + 1) &&
        capturedOnResume[0].content === sysBefore &&
        historyUnchanged &&
        prevMsg && prevMsg.role === 'tool' &&
        tail && tail.role === 'user' &&
        tail.content.includes('换个角度，重点看安全边界') &&
        !tail.content.includes(fakeSecret)
      );
    }

    /* 7. 显式 finalizeExcursion() 主动收尾且完成后硬拒二次续跑（含并发锁防重入） */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      let releaseWrap;
      const wrapGate = new Promise((r) => { releaseWrap = r; });
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause', excursionCheckpointSteps: 1 }),
        adapterFactory: makeToolAdapter(async (_m, opts) => {
          if (!opts || !opts.tools) {
            await wrapGate;
            return { text: '这是主动结案总结。', finishReason: 'stop', toolCalls: [], usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 } };
          }
          return {
            text: '',
            finishReason: 'tool_calls',
            toolCalls: [{
              id: 'fin_1',
              type: 'function',
              name: 'workbench_write',
              argumentsRaw: JSON.stringify({ relPath: 'fin.md', content: 'ok' }),
              arguments: { relPath: 'fin.md', content: 'ok' },
              parseError: null
            }]
          };
        })
      });
      const paused = await mgr.runExcursion({ goal: '主动结案测试' });
      const finPromise = mgr.finalizeExcursion({ excursionId: paused.excursionId });
      const concurrentFin = await mgr.finalizeExcursion({ excursionId: paused.excursionId });
      releaseWrap();
      const fin = await finPromise;
      const log = readExcursionLog(userDataDir, paused.excursionId);
      const hb = peekPendingHandback(userDataDir, { participant: 'owner' });
      const retryResume = await mgr.resumeExcursion({ excursionId: paused.excursionId });
      check(
        '7. 显式 finalizeExcursion() 主动收尾：并发二次收尾拒 EXCURSION_ALREADY_RUNNING、落盘冷存与手记、状态转 completed、再次续跑硬拒 SESSION_ALREADY_COMPLETED',
        paused.status === 'paused' &&
        concurrentFin.ok === false && concurrentFin.code === 'EXCURSION_ALREADY_RUNNING' &&
        fin.ok === true && fin.stopReason === 'user_finalized' &&
        Boolean(log && log.excursionId === paused.excursionId) &&
        Boolean(hb && hb.excursionId === paused.excursionId && hb.impression.includes('主动结案总结')) &&
        retryResume.ok === false && retryResume.code === 'SESSION_ALREADY_COMPLETED'
      );
    }

    /* 8. 崩溃自愈（悬空 tool_calls 自动补合成 INTERRUPTED_BEFORE_EXECUTION） */
    {
      const userDataDir = makeTmpDir();
      const eid = 'exc_crash_heal01';
      saveExcursionSession(userDataDir, {
        schemaVersion: 1,
        excursionId: eid,
        goal: '崩溃自愈测试',
        status: 'running',
        pauseReason: null,
        epoch: 1,
        baseWindowNo: 1,
        baseEpoch: 0,
        startedAt: 1000,
        updatedAt: 2000,
        lastActiveAt: 2000,
        stepCount: 1,
        tokensUsed: 100,
        usageSummary: { calls: 1, promptTokens: 80, outputTokens: 20, totalTokens: 100 },
        consecutiveErrors: 0,
        spinWindow: [],
        accessedTargets: [],
        messages: [
          { role: 'system', content: 'SYS' },
          { role: 'user', content: 'GOAL' },
          {
            role: 'assistant',
            content: null,
            tool_calls: [
              { id: 'c1', type: 'function', function: { name: 'workbench_list', arguments: '{}' } },
              { id: 'c2', type: 'function', function: { name: 'workbench_read', arguments: '{"relPath":"a.md"}' } }
            ]
          },
          { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' }
        ],
        steps: [],
        lastAssistantText: ''
      });
      const loaded = loadExcursionSession(userDataDir, eid, { nowMs: 3000 });
      let sentMsgs = null;
      const mgr = new ExcursionManager({
        userDataDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause' }),
        adapterFactory: makeToolAdapter(async (msgs) => {
          sentMsgs = msgs.slice();
          return { text: '崩溃后恢复完成', finishReason: 'stop', toolCalls: [] };
        })
      });
      const resumed = await mgr.resumeExcursion({ excursionId: eid });
      const toolIds = (sentMsgs || []).filter((m) => m.role === 'tool').map((m) => m.tool_call_id);
      const c2Msg = (sentMsgs || []).find((m) => m.role === 'tool' && m.tool_call_id === 'c2');
      check(
        '8. 崩溃自愈（悬空 tool_calls 补合成结果）：status->paused(crash_recovered)，自动补 c2 INTERRUPTED_BEFORE_EXECUTION 且续跑 100% 配对',
        loaded && loaded.status === 'paused' && loaded.pauseReason === 'crash_recovered' &&
        loaded.healedCount === 1 && loaded.healedIds[0] === 'c2' &&
        resumed.ok === true &&
        toolIds.includes('c1') && toolIds.includes('c2') &&
        Boolean(c2Msg && c2Msg.content.includes('INTERRUPTED_BEFORE_EXECUTION'))
      );
    }

    /* 9. 冷恢复 recommendCompaction 标示 */
    {
      const userDataDir = makeTmpDir();
      const bigEid = 'exc_cold_big01';
      const smallEid = 'exc_cold_small01';
      const t0 = 1_700_000_000_000;
      saveExcursionSession(userDataDir, {
        schemaVersion: 1,
        excursionId: bigEid,
        goal: '大上下文冷恢复',
        status: 'paused',
        pauseReason: 'user_paused',
        epoch: 1,
        startedAt: t0,
        updatedAt: t0,
        lastActiveAt: t0,
        stepCount: 5,
        tokensUsed: 30000,
        messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'X'.repeat(105000) }],
        steps: []
      });
      saveExcursionSession(userDataDir, {
        schemaVersion: 1,
        excursionId: smallEid,
        goal: '短时小上下文',
        status: 'paused',
        pauseReason: 'user_paused',
        epoch: 1,
        startedAt: t0,
        updatedAt: t0,
        lastActiveAt: t0,
        stepCount: 1,
        tokensUsed: 500,
        messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'short' }],
        steps: []
      });
      const bigCold = loadExcursionSession(userDataDir, bigEid, { nowMs: t0 + 11 * 60 * 1000 });
      const bigWarm = loadExcursionSession(userDataDir, bigEid, { nowMs: t0 + 2 * 60 * 1000 });
      const smallCold = loadExcursionSession(userDataDir, smallEid, { nowMs: t0 + 20 * 60 * 1000 });
      check(
        '9. 冷恢复 recommendCompaction 标示：>10 分钟且 >=25K tokens 返回 true，短时或小体积返回 false',
        bigCold.recommendCompaction === true &&
        bigWarm.recommendCompaction === false &&
        smallCold.recommendCompaction === false
      );
    }

    /* 10. 语义空转软暂停（ok:true 照样抓，且 {a:1,b:2} === {b:2,a:1}） */
    {
      const fp1 = computeToolCallFingerprint('workbench_list', { a: 1, b: 2 });
      const fp2 = computeToolCallFingerprint('workbench_list', { b: 2, a: 1 });
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      let turn = 0;
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause', excursionSpinRepeatThreshold: 3 }),
        adapterFactory: makeToolAdapter(async () => {
          turn++;
          const args = turn % 2 === 1 ? { a: 1, b: 2 } : { b: 2, a: 1 };
          return {
            text: '',
            finishReason: 'tool_calls',
            toolCalls: [{
              id: 'sp_' + turn,
              type: 'function',
              name: 'workbench_list',
              argumentsRaw: JSON.stringify(args),
              arguments: args,
              parseError: null
            }],
            usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 }
          };
        })
      });
      const res = await mgr.runExcursion({ goal: '语义空转测试' });
      const hb = peekPendingHandback(userDataDir, { participant: 'owner' });
      check(
        '10. 语义空转软暂停：等价参数指纹一致，连续 3 次 ok=true 调同一工具命中 semantic_spin 软暂停且不结案',
        fp1.argsHash === fp2.argsHash && fp1.argsHash.length === 16 &&
        res.ok === true && res.status === 'paused' && res.pauseReason === 'semantic_spin' &&
        res.steps.length === 3 && res.steps.every((s) => s.ok === true) && hb === null
      );
    }

    /* 11. 连续报错软暂停（中途成功清零） */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      let turn = 0;
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause', excursionMaxConsecutiveToolErrors: 3 }),
        adapterFactory: makeToolAdapter(async () => {
          turn++;
          // 第 1、2 步报错，第 3 步成功清零，第 4、5、6 步连续报错触发 consecutive_errors
          if (turn === 3) {
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{ id: 'ce_ok', type: 'function', name: 'workbench_list', argumentsRaw: '{}', arguments: {}, parseError: null }]
            };
          }
          return {
            text: '',
            finishReason: 'tool_calls',
            toolCalls: [{
              id: 'ce_' + turn,
              type: 'function',
              name: 'workbench_read',
              argumentsRaw: JSON.stringify({ relPath: `missing_${turn}.md` }),
              arguments: { relPath: `missing_${turn}.md` },
              parseError: null
            }]
          };
        })
      });
      const res = await mgr.runExcursion({ goal: '连续报错测试' });
      check(
        '11. 连续报错软暂停：前 2 错后第 3 步成功清零，后续连续 3 错精准触发 consecutive_errors（共 6 步）',
        res.ok === true && res.status === 'paused' && res.pauseReason === 'consecutive_errors' &&
        res.steps.length === 6 && res.steps[2].ok === true
      );
    }

    /* 12. IPC 新通道与事件独占路由 + 非法 ID 硬拒 */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const guard = makeMockIpcGuard();
      const chatEvents = [];
      const mainEvents = [];
      const fakeChatWin = { isDestroyed: () => false, webContents: { send: (ch, ev) => chatEvents.push({ ch, ev }) } };
      const fakeMainWin = { isDestroyed: () => false, webContents: { send: (ch, ev) => mainEvents.push({ ch, ev }) } };
      const cfg = sanitize({
        baseURL: 'https://api.deepseek.com',
        provider: 'deepseek',
        model: 'deepseek-chat',
        excursionHardStopMode: 'pause',
        excursionCheckpointSteps: 1
      });
      let turn = 0;
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => cfg,
        adapterFactory: makeToolAdapter(async () => {
          turn++;
          if (turn === 1) {
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{ id: 'ipc_1', type: 'function', name: 'workbench_list', argumentsRaw: '{}', arguments: {}, parseError: null }]
            };
          }
          return { text: 'IPC 续跑收工', finishReason: 'stop', toolCalls: [] };
        })
      });
      registerExcursionIpc(guard, {
        getUserDataDir: () => userDataDir,
        getSandboxDir: () => sandboxDir,
        getConfig: () => cfg,
        getManager: () => mgr,
        getChatWin: () => fakeChatWin
      });

      const ipcSrc = fs.readFileSync(path.resolve(__dirname, '../src/main-excursion-ipc.js'), 'utf8');
      const preloadSrc = fs.readFileSync(path.resolve(__dirname, '../preload.js'), 'utf8');
      const newChannels = ['excursion:pause', 'excursion:resume', 'excursion:finalize', 'excursion:sessions'];
      const badResume = await guard.handlers.get('excursion:resume')({}, { excursionId: '../escape' });
      const badFinalize = await guard.handlers.get('excursion:finalize')({}, { excursionId: '../escape' });
      const started = await guard.handlers.get('excursion:start')({}, { goal: 'IPC 软暂停与续跑' });
      const listed = await guard.handlers.get('excursion:sessions')({}, { limit: 10 });
      const resumed = await guard.handlers.get('excursion:resume')({}, { excursionId: started.excursionId, steeringText: '继续' });
      const pauseIdle = await guard.handlers.get('excursion:pause')();
      check(
        '12. IPC 新通道与事件独占路由：4 条新通道全经 ipcGuard.handle、excursion_paused 仅推 chatWin、非法 ID 硬拒',
        newChannels.every((c) => guard.handlers.has(c)) &&
        !/ipcMain\s*\./.test(ipcSrc) &&
        preloadSrc.includes("'excursion:pause'") && preloadSrc.includes("'excursion:resume'") &&
        preloadSrc.includes("'excursion:finalize'") && preloadSrc.includes("'excursion:sessions'") &&
        badResume.ok === false && badResume.code === 'INVALID_EXCURSION_ID' &&
        badFinalize.ok === false && badFinalize.code === 'INVALID_EXCURSION_ID' &&
        started.status === 'paused' &&
        listed.ok === true && listed.sessions.some((s) => s.excursionId === started.excursionId && s.status === 'paused') &&
        resumed.ok === true && resumed.status === 'completed' &&
        pauseIdle.ok === true && pauseIdle.paused === false &&
        chatEvents.some((e) => e.ch === 'excursion:event' && e.ev.type === 'excursion_paused') &&
        mainEvents.length === 0
      );
    }

    /* 13. 遗留 finalize 模式零回归 */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'finalize', excursionMaxSteps: 2 }),
        adapterFactory: makeToolAdapter(async (_m, opts) => {
          if (!opts || !opts.tools) return { text: '遗留模式收尾', finishReason: 'stop', toolCalls: [] };
          return {
            text: '',
            finishReason: 'tool_calls',
            toolCalls: [{ id: 'leg_' + Math.random(), type: 'function', name: 'workbench_list', argumentsRaw: '{}', arguments: {}, parseError: null }]
          };
        })
      });
      const res = await mgr.runExcursion({ goal: '遗留模式测试' });
      check(
        '13. 遗留 finalize 模式零回归：显式 excursionHardStopMode=finalize 仍按 2 步硬熔断并落手记',
        res.ok === true && res.stopReason === 'steps_exhausted' && res.steps.length === 2 && Boolean(res.handback)
      );
    }

    /* 14. 变异 M-3C1 捕获：删 loadExcursionSession 中悬空 tool_calls 自愈 */
    {
      const userDataDir = makeTmpDir();
      const eid = 'exc_mut_3c1';
      saveExcursionSession(userDataDir, {
        schemaVersion: 1,
        excursionId: eid,
        goal: 'M-3C1',
        status: 'running',
        messages: [
          { role: 'system', content: 'SYS' },
          { role: 'assistant', content: null, tool_calls: [{ id: 'dangling_1', type: 'function', function: { name: 'workbench_list', arguments: '{}' } }] }
        ],
        steps: []
      });
      const mutMod = loadMutatedModule('src/excursion-session.js', (src) =>
        src.replace(
          'const healed = healDanglingToolCalls(Array.isArray(data.messages) ? data.messages : []);',
          'const healed = { messages: Array.isArray(data.messages) ? data.messages : [], healedCount: 0, healedIds: [] }; /* M-3C1 */'
        )
      );
      const mutLoaded = mutMod.loadExcursionSession(userDataDir, eid);
      const origLoaded = loadExcursionSession(userDataDir, eid);
      const mutHasTool = mutLoaded.messages.some((m) => m.role === 'tool' && m.tool_call_id === 'dangling_1');
      const origHasTool = origLoaded.messages.some((m) => m.role === 'tool' && m.tool_call_id === 'dangling_1' && m.content.includes('INTERRUPTED_BEFORE_EXECUTION'));
      check(
        '14. 变异 M-3C1 捕获：删掉崩溃自愈后悬空 tool_calls 未配对，原实现自动补 INTERRUPTED_BEFORE_EXECUTION',
        mutHasTool === false && origHasTool === true
      );
    }

    /* 15. 变异 M-3C2 捕获：删语义空转检测 */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const mutMod = loadMutatedModule('src/excursion-session.js', (src) =>
        src.replace(
          "const spin = detectSemanticSpin(spinWindow, spinRepeatThreshold);\n          if (spin.spinning) { pauseReason = 'semantic_spin'; break; }",
          '/* M-3C2 removed */'
        )
      );
      const makeSpinRunner = (MgrClass) => {
        let turns = 0;
        const m = new MgrClass({
          userDataDir,
          sandboxDir,
          getConfig: () => sanitize({ excursionHardStopMode: 'pause', excursionSpinRepeatThreshold: 3 }),
          adapterFactory: makeToolAdapter(async () => {
            turns++;
            if (turns >= 6) return { text: 'escaped spin', finishReason: 'stop', toolCalls: [] };
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{ id: 's_' + turns, type: 'function', name: 'workbench_list', argumentsRaw: '{}', arguments: {}, parseError: null }]
            };
          })
        });
        return m.runExcursion({ goal: 'M-3C2' });
      };
      const mutRes = await makeSpinRunner(mutMod.ExcursionManager);
      const origRes = await makeSpinRunner(ExcursionManager);
      check(
        '15. 变异 M-3C2 捕获：删掉语义空转检测后失控跑满 5 步，原实现在第 3 次重复精准软暂停',
        mutRes.steps.length === 5 &&
        origRes.status === 'paused' && origRes.pauseReason === 'semantic_spin' && origRes.steps.length === 3
      );
    }

    /* 16. 变异 M-3C3 捕获：插话纠偏误改 messages[0] 破坏 KV 缓存 */
    {
      const userDataDir = makeTmpDir();
      const eid = 'exc_mut_3c3';
      saveExcursionSession(userDataDir, {
        schemaVersion: 1,
        excursionId: eid,
        goal: 'M-3C3',
        status: 'paused',
        pauseReason: 'user_paused',
        messages: [
          { role: 'system', content: 'FROZEN_SYS_PREFIX' },
          { role: 'user', content: 'INITIAL_GOAL' }
        ],
        steps: []
      });
      const mutMod = loadMutatedModule('src/excursion-session.js', (src) =>
        src.replace(
          /if \(cleanSteering\) \{\s*messages\.push\(\{ role: 'user', content: cleanSteering \}\);\s*\}/,
          "if (cleanSteering) { messages[0] = { role: 'system', content: messages[0].content + '\\n' + cleanSteering }; /* M-3C3 */ }"
        )
      );
      let mutSys = '';
      const mutMgr = new mutMod.ExcursionManager({
        userDataDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause' }),
        adapterFactory: makeToolAdapter(async (msgs) => {
          mutSys = msgs[0].content;
          return { text: 'ok', finishReason: 'stop', toolCalls: [] };
        })
      });
      await mutMgr.resumeExcursion({ excursionId: eid, steeringText: '纠偏指令' });

      // 恢复为 paused 以便原实现测同一检查点
      saveExcursionSession(userDataDir, {
        schemaVersion: 1,
        excursionId: eid,
        goal: 'M-3C3',
        status: 'paused',
        pauseReason: 'user_paused',
        messages: [
          { role: 'system', content: 'FROZEN_SYS_PREFIX' },
          { role: 'user', content: 'INITIAL_GOAL' }
        ],
        steps: []
      });
      let origMsgs = null;
      const origMgr = new ExcursionManager({
        userDataDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause' }),
        adapterFactory: makeToolAdapter(async (msgs) => {
          origMsgs = msgs.slice();
          return { text: 'ok', finishReason: 'stop', toolCalls: [] };
        })
      });
      await origMgr.resumeExcursion({ excursionId: eid, steeringText: '纠偏指令' });

      check(
        '16. 变异 M-3C3 捕获：纠偏误拼进 messages[0] 破坏冻结前缀，原实现保持 messages[0] 逐字节恒等且追加尾部 user',
        mutSys !== 'FROZEN_SYS_PREFIX' &&
        origMsgs[0].content === 'FROZEN_SYS_PREFIX' &&
        origMsgs[origMsgs.length - 1].role === 'user' &&
        origMsgs[origMsgs.length - 1].content === '纠偏指令' &&
        EXCURSION_SESSIONS_DIR === 'excursion-sessions'
      );
    }
  } finally {
    for (const d of tmpDirs) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
  }

  done();
})();

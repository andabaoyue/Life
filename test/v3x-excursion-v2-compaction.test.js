/**
 * test/v3x-excursion-v2-compaction.test.js — v3.x Phase 3C Batch B
 * KV-Cache 友好型 Epoch Compaction、_obs/ 大观测卸载与 plan.md 软规划门禁
 *
 * 16 项纯离线回归（含 M-3C4 / M-3C5 / M-3C6 三项源码级变异捕获）。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const { DEFAULTS, sanitize } = require('../src/config');
const {
  OBS_SUBDIR,
  PLAN_ANCHOR_HEADER,
  offloadToolObservation,
  readObsSlice,
  readWorkbenchPlan,
  stripPlanAnchor,
  buildEpochSystemPrompt,
  splitCompleteTurns,
  maskOldObservations,
  runEpochCompaction
} = require('../src/excursion-compaction');
const {
  listWorkbenchFiles,
  writeWorkbenchFile,
  saveExcursionSession,
  loadExcursionSession,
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
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v3x-exc-cmp-'));
    tmpDirs.push(d);
    return d;
  };

  try {
    /* 1. 配置默认与边界钳位 */
    {
      const def = sanitize({});
      const low = sanitize({
        excursionObsOffloadThresholdChars: 100,
        excursionCompactionTokenThreshold: 1000,
        excursionCompactionKeepRecentTurns: 0
      });
      const high = sanitize({
        excursionObsOffloadThresholdChars: 99999,
        excursionCompactionTokenThreshold: 9999999,
        excursionCompactionKeepRecentTurns: 50
      });
      check(
        '1. 配置默认与边界钳位：3 项 Batch B 默认值与上下界硬钳准确',
        DEFAULTS.excursionObsOffloadThresholdChars === 2400 &&
        DEFAULTS.excursionCompactionTokenThreshold === 48000 &&
        DEFAULTS.excursionCompactionKeepRecentTurns === 4 &&
        def.excursionObsOffloadThresholdChars === 2400 &&
        def.excursionCompactionTokenThreshold === 48000 &&
        def.excursionCompactionKeepRecentTurns === 4 &&
        low.excursionObsOffloadThresholdChars === 800 &&
        low.excursionCompactionTokenThreshold === 12000 &&
        low.excursionCompactionKeepRecentTurns === 2 &&
        high.excursionObsOffloadThresholdChars === 8000 &&
        high.excursionCompactionTokenThreshold === 200000 &&
        high.excursionCompactionKeepRecentTurns === 10
      );
    }

    /* 2. 大观测卸载结构头契约（含脱敏与前 20 行预览） */
    {
      const sandboxDir = makeTmpDir();
      const eid = 'exc_obs_hdr01';
      const lines = Array.from({ length: 45 }, (_, i) => `line_${i + 1}: ` + 'A'.repeat(60));
      const bigBody = lines.join('\n');
      const res = offloadToolObservation({
        sandboxDir,
        excursionId: eid,
        step: 1,
        seq: 1,
        toolName: 'local_search',
        rawResult: { ok: true, matches: [{ line: 1 }, { line: 2 }, { line: 3 }] },
        redactedStr: bigBody,
        thresholdChars: 800,
        allowOffload: true
      });
      const ptr = JSON.parse(res.content);
      const diskPath = path.join(sandboxDir, '_workbench', eid, ptr.obsPath);
      const previewLineCount = ptr.previewLines.split('\n').length;
      check(
        '2. 大观测卸载结构头契约：超阈值落盘 _obs/step_*.txt，指针含 offloaded/obsPath/totalLines/matchCount/bytes 与 <=20 行且 <=1200 字预览',
        res.offloaded === true &&
        ptr.offloaded === true &&
        ptr.obsPath === '_obs/step_1_1_local_search.txt' &&
        ptr.sourceTool === 'local_search' &&
        ptr.totalLines === 45 &&
        ptr.matchCount === 3 &&
        ptr.bytes === Buffer.byteLength(bigBody, 'utf8') &&
        previewLineCount <= 20 &&
        ptr.previewLines.length <= 1200 &&
        fs.existsSync(diskPath)
      );
    }

    /* 3. workbench_read_obs 切片读与防穿越 */
    {
      const sandboxDir = makeTmpDir();
      const eid = 'exc_obs_read01';
      const manyLines = Array.from({ length: 260 }, (_, i) => `L${i + 1}: row_data_${i + 1}`).join('\n');
      const off = offloadToolObservation({
        sandboxDir,
        excursionId: eid,
        step: 2,
        seq: 1,
        toolName: 'local_read_range',
        rawResult: { ok: true },
        redactedStr: manyLines,
        thresholdChars: 800,
        allowOffload: true
      });
      const slice1 = readObsSlice(sandboxDir, eid, { obsPath: off.obsPath, startLine: 10, lineCount: 5 });
      const sliceBig = readObsSlice(sandboxDir, eid, { obsPath: off.obsPath, startLine: 1, lineCount: 999, maxChars: 99999 });
      const badEsc = readObsSlice(sandboxDir, eid, { obsPath: '../plan.md', startLine: 1, lineCount: 10 });
      const badSub = readObsSlice(sandboxDir, eid, { obsPath: 'notes.txt', startLine: 1, lineCount: 10 });
      check(
        '3. workbench_read_obs 切片读与防穿越：按行切片精确、lineCount 硬钳 <=200、maxChars 硬钳 <=4000，拒 ../ 与非 _obs 路径',
        slice1.ok === true && slice1.startLine === 10 && slice1.endLine === 14 && slice1.totalLines === 260 &&
        slice1.content.includes('L10: row_data_10') && slice1.content.includes('L14: row_data_14') &&
        sliceBig.ok === true && (sliceBig.endLine - sliceBig.startLine + 1) <= 200 && sliceBig.content.length <= 4000 &&
        badEsc.ok === false && badEsc.code === 'INVALID_OBS_PATH' &&
        badSub.ok === false && badSub.code === 'INVALID_OBS_PATH'
      );
    }

    /* 4. 防「卸载→重读→再卸载」死循环（红队 #3） */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const mountDir = makeTmpDir();
      fs.writeFileSync(path.join(mountDir, 'big.md'), Array.from({ length: 80 }, (_, i) => `row_${i + 1} ${'Z'.repeat(30)}`).join('\n'), 'utf8');
      const cfg = sanitize({
        excursionHardStopMode: 'pause',
        excursionObsOffloadThresholdChars: 800,
        localReadOnlyMounts: [{ mountId: 'docs', label: 'Docs', rootPath: mountDir }],
        agentCapabilityModes: { 'local.read_range': 'auto' }
      });
      let turn = 0;
      let capturedObsPath = '';
      let obsReadToolMsg = null;
      let wbReadObsToolMsg = null;
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => cfg,
        adapterFactory: makeToolAdapter(async (msgs) => {
          turn++;
          if (turn === 1) {
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{
                id: 'r_big',
                type: 'function',
                name: 'local_read_range',
                argumentsRaw: JSON.stringify({ mountId: 'docs', relPath: 'big.md', startLine: 1, lineCount: 80 }),
                arguments: { mountId: 'docs', relPath: 'big.md', startLine: 1, lineCount: 80 },
                parseError: null
              }]
            };
          }
          if (turn === 2) {
            const toolMsg = msgs[msgs.length - 1];
            const ptr = JSON.parse(toolMsg.content);
            capturedObsPath = ptr.obsPath;
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{
                id: 'r_obs_1',
                type: 'function',
                name: 'workbench_read_obs',
                argumentsRaw: JSON.stringify({ obsPath: capturedObsPath, startLine: 1, lineCount: 80 }),
                arguments: { obsPath: capturedObsPath, startLine: 1, lineCount: 80 },
                parseError: null
              }]
            };
          }
          if (turn === 3) {
            obsReadToolMsg = msgs[msgs.length - 1];
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{
                id: 'r_obs_2',
                type: 'function',
                name: 'workbench_read',
                argumentsRaw: JSON.stringify({ relPath: capturedObsPath }),
                arguments: { relPath: capturedObsPath },
                parseError: null
              }]
            };
          }
          wbReadObsToolMsg = msgs[msgs.length - 1];
          return { text: '已安全精读 _obs 切片，无二次卸载。', finishReason: 'stop', toolCalls: [] };
        })
      });
      const res = await mgr.runExcursion({ goal: '测试防二次卸载' });
      const obsDir = path.join(sandboxDir, '_workbench', res.excursionId, OBS_SUBDIR);
      const obsFiles = fs.existsSync(obsDir) ? fs.readdirSync(obsDir) : [];
      const wbListed = listWorkbenchFiles(sandboxDir, res.excursionId);
      const parsed1 = JSON.parse(obsReadToolMsg.content);
      const parsed2 = JSON.parse(wbReadObsToolMsg.content);
      check(
        '4. 防「卸载→重读→再卸载」死循环：workbench_read_obs 与 workbench_read(_obs/...) 均不二次落盘且 offloaded 不为 true，_obs 不计入 listWorkbenchFiles',
        res.ok === true &&
        Boolean(capturedObsPath && capturedObsPath.startsWith('_obs/')) &&
        obsFiles.length === 1 &&
        wbListed.files.every((f) => !f.relPath.startsWith('_obs/')) &&
        parsed1.offloaded !== true && parsed1.ok === true &&
        parsed2.offloaded !== true
      );
    }

    /* 5. 同 Epoch 内修改 plan.md 绝不破 systemPrompt 前缀缓存 */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const seenSystemPrompts = [];
      let turn = 0;
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause', excursionCompactionTokenThreshold: 200000 }),
        adapterFactory: makeToolAdapter(async (msgs) => {
          seenSystemPrompts.push(msgs[0].content);
          turn++;
          if (turn === 1) {
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{
                id: 'p1',
                type: 'function',
                name: 'workbench_write',
                argumentsRaw: JSON.stringify({ relPath: 'plan.md', content: '# 阶段 1\n- 盘点资料' }),
                arguments: { relPath: 'plan.md', content: '# 阶段 1\n- 盘点资料' },
                parseError: null
              }]
            };
          }
          if (turn === 2) {
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{
                id: 'p2',
                type: 'function',
                name: 'workbench_write',
                argumentsRaw: JSON.stringify({ relPath: 'plan.md', content: '# 阶段 2\n- 已改写规划' }),
                arguments: { relPath: 'plan.md', content: '# 阶段 2\n- 已改写规划' },
                parseError: null
              }]
            };
          }
          if (turn === 3) {
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{
                id: 'p3',
                type: 'function',
                name: 'workbench_read',
                argumentsRaw: JSON.stringify({ relPath: 'plan.md' }),
                arguments: { relPath: 'plan.md' },
                parseError: null
              }]
            };
          }
          return { text: '规划更新完毕。', finishReason: 'stop', toolCalls: [] };
        })
      });
      const res = await mgr.runExcursion({ goal: '测试同 Epoch 修改 plan.md 零破缓存' });
      const allIdentical = seenSystemPrompts.length === 4 &&
        seenSystemPrompts.every((s) => s === seenSystemPrompts[0]);
      const noPlanInEpoch1 = !seenSystemPrompts[0].includes('已改写规划') && !seenSystemPrompts[3].includes(PLAN_ANCHOR_HEADER);
      check(
        '5. 同 Epoch 内修改 plan.md 绝不破 systemPrompt 前缀缓存：连续 4 次请求 messages[0] 逐字节 100% 恒等',
        res.ok === true && allIdentical && noPlanInEpoch1
      );
    }

    /* 6. 完整回合切分不劈开 tool_calls 配对 */
    {
      const msgs = [
        { role: 'system', content: 'SYS' },
        { role: 'user', content: 'GOAL' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 't1', type: 'function', function: { name: 'a', arguments: '{}' } },
            { id: 't2', type: 'function', function: { name: 'b', arguments: '{}' } }
          ]
        },
        { role: 'tool', tool_call_id: 't1', content: '{"ok":true}' },
        { role: 'tool', tool_call_id: 't2', content: '{"ok":true}' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 't3', type: 'function', function: { name: 'c', arguments: '{}' } }]
        },
        { role: 'tool', tool_call_id: 't3', content: '{"ok":true}' }
      ];
      const turns = splitCompleteTurns(msgs);
      check(
        '6. 完整回合切分不劈开 tool_calls 配对：多工具回合严格归同一原子组，无孤立 tool 消息',
        turns.length === 3 &&
        turns[0].length === 1 && turns[0][0].role === 'user' &&
        turns[1].length === 3 && turns[1][0].role === 'assistant' && turns[1][1].tool_call_id === 't1' && turns[1][2].tool_call_id === 't2' &&
        turns[2].length === 2 && turns[2][0].role === 'assistant' && turns[2][1].tool_call_id === 't3'
      );
    }

    /* 7. Observation Masking 确定性折叠 */
    {
      const masked = maskOldObservations([
        { role: 'assistant', content: null, tool_calls: [{ id: 'm1' }, { id: 'm2' }] },
        {
          role: 'tool',
          tool_call_id: 'm1',
          content: JSON.stringify({
            ok: true,
            offloaded: true,
            obsPath: '_obs/step_1_1_local_search.txt',
            sourceTool: 'local_search',
            totalLines: 120,
            matchCount: 9,
            previewLines: 'VERY_LONG_PREVIEW_' + 'X'.repeat(500)
          })
        },
        { role: 'tool', tool_call_id: 'm2', content: 'PLAIN_TOOL_OUTPUT_' + 'Y'.repeat(400) }
      ]);
      const p1 = JSON.parse(masked[1].content);
      const p2 = JSON.parse(masked[2].content);
      check(
        '7. Observation Masking 确定性折叠：旧 offloaded 剥 previewLines、旧普通大 tool 折为 masked 摘要，tool_call_id 完整保留',
        masked[1].tool_call_id === 'm1' && p1.offloaded === true && p1.obsPath === '_obs/step_1_1_local_search.txt' && !('previewLines' in p1) &&
        masked[2].tool_call_id === 'm2' && p2.masked === true && p2.tool_call_id === 'm2' && p2.preview.length <= 160
      );
    }

    /* 8. 里程碑 Epoch Compaction 与新 Epoch plan.md 锚定 */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const events = [];
      const seenSysByTurn = [];
      let turn = 0;
      const hugePayload = 'B'.repeat(22000);
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        onEvent: (ev) => events.push(ev),
        getConfig: () => sanitize({
          excursionHardStopMode: 'pause',
          excursionObsOffloadThresholdChars: 8000,
          excursionCompactionTokenThreshold: 12000,
          excursionCompactionKeepRecentTurns: 2
        }),
        adapterFactory: makeToolAdapter(async (msgs, opts) => {
          if (!opts || !opts.tools) {
            return { text: '里程碑摘要：已完成前期 3 步盘点。', finishReason: 'stop', toolCalls: [] };
          }
          seenSysByTurn.push(msgs[0].content);
          turn++;
          if (turn === 1) {
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{
                id: 'ec_1',
                type: 'function',
                name: 'workbench_write',
                argumentsRaw: JSON.stringify({ relPath: 'plan.md', content: '# 规划 V1\n- 目标：验证 Epoch 2 静态锚定' }),
                arguments: { relPath: 'plan.md', content: '# 规划 V1\n- 目标：验证 Epoch 2 静态锚定' },
                parseError: null
              }]
            };
          }
          if (turn <= 4) {
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{
                id: 'ec_' + turn,
                type: 'function',
                name: 'workbench_write',
                argumentsRaw: JSON.stringify({ relPath: `big_${turn}.txt`, content: hugePayload }),
                arguments: { relPath: `big_${turn}.txt`, content: hugePayload },
                parseError: null
              }]
            };
          }
          if (turn === 5) {
            // 在 Epoch 2 内再跑一步，验证 Epoch 2 内前缀再次逐字节恒等
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{
                id: 'ec_5',
                type: 'function',
                name: 'workbench_list',
                argumentsRaw: '{}',
                arguments: {},
                parseError: null
              }]
            };
          }
          return { text: 'Epoch 2 收工。', finishReason: 'stop', toolCalls: [] };
        })
      });
      const res = await mgr.runExcursion({ goal: '触发 Epoch Compaction 并验证 Epoch 2 静态锚定' });
      const cmpEv = events.find((e) => e.type === 'excursion_compacted');
      const epoch2SysA = seenSysByTurn[seenSysByTurn.length - 2];
      const epoch2SysB = seenSysByTurn[seenSysByTurn.length - 1];
      check(
        '8. 里程碑 Epoch Compaction 与新 Epoch plan.md 锚定：自动升 epoch 2、锚定 plan.md、Token 下降且 Epoch 2 内前缀再次逐字节恒等',
        res.ok === true &&
        Boolean(cmpEv && cmpEv.epoch === 2 && cmpEv.anchoredPlan === true && cmpEv.afterTokens < cmpEv.beforeTokens) &&
        !seenSysByTurn[0].includes(PLAN_ANCHOR_HEADER) &&
        epoch2SysA.includes(PLAN_ANCHOR_HEADER) &&
        epoch2SysA.includes('验证 Epoch 2 静态锚定') &&
        epoch2SysA === epoch2SysB
      );
    }

    /* 9. 无重叠加锚定（跨多 Epoch 1->2->3 不堆叠旧 plan.md） */
    {
      const sandboxDir = makeTmpDir();
      const eid = 'exc_multi_ep01';
      writeWorkbenchFile(sandboxDir, eid, 'plan.md', 'PLAN_V1_UNIQUE');
      const s2 = buildEpochSystemPrompt('BASE_SYS', readWorkbenchPlan(sandboxDir, eid), 2);
      writeWorkbenchFile(sandboxDir, eid, 'plan.md', 'PLAN_V2_LATEST');
      const s3 = buildEpochSystemPrompt(s2, readWorkbenchPlan(sandboxDir, eid), 3);
      const headerMatches = (s3.match(new RegExp(PLAN_ANCHOR_HEADER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length;
      check(
        '9. 无重叠加锚定（跨多 Epoch 不堆叠旧 plan.md）：stripPlanAnchor 清旧锚点，仅留最新 PLAN_V2_LATEST',
        stripPlanAnchor(s2) === 'BASE_SYS' &&
        s2.includes('PLAN_V1_UNIQUE') &&
        s3.includes('PLAN_V2_LATEST') &&
        !s3.includes('PLAN_V1_UNIQUE') &&
        headerMatches === 1
      );
    }

    /* 10. 摘要 LLM 失败优雅降级 */
    {
      const sandboxDir = makeTmpDir();
      const eid = 'exc_deg_cmp01';
      const msgs = [
        { role: 'system', content: 'BASE_SYS' },
        { role: 'user', content: 'GOAL' },
        { role: 'assistant', content: 'step 1', tool_calls: [{ id: 'a1', type: 'function', function: { name: 'local_list', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'a1', content: 'result 1 ' + 'Q'.repeat(3000) },
        { role: 'assistant', content: 'step 2', tool_calls: [{ id: 'a2', type: 'function', function: { name: 'local_search', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'a2', content: 'result 2' },
        { role: 'assistant', content: 'step 3', tool_calls: [{ id: 'a3', type: 'function', function: { name: 'workbench_list', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'a3', content: 'result 3' }
      ];
      const failingAdapter = {
        complete: async () => { throw new Error('network down'); }
      };
      const cmp = await runEpochCompaction({
        messages: msgs,
        epoch: 1,
        goal: '降级测试',
        sandboxDir,
        excursionId: eid,
        adapter: failingAdapter,
        keepRecentTurns: 2
      });
      check(
        '10. 摘要 LLM 失败优雅降级：摘要抛错时退化确定性结构摘要并正常完成压缩，不崩溃不丢现场',
        cmp.ok === true && cmp.compacted === true && cmp.epoch === 2 &&
        cmp.messages[1].role === 'user' && cmp.messages[1].content.includes('里程碑压缩承接') &&
        cmp.afterTokens < cmp.beforeTokens
      );
    }

    /* 11. 显式 compactSession() 与 excursion:compact IPC */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const eid = 'exc_ipc_cmp01';
      writeWorkbenchFile(sandboxDir, eid, 'plan.md', 'IPC_COMPACT_PLAN');
      saveExcursionSession(userDataDir, {
        schemaVersion: 1,
        excursionId: eid,
        goal: '手动压缩测试',
        status: 'paused',
        pauseReason: 'user_paused',
        epoch: 1,
        startedAt: 1000,
        updatedAt: 2000,
        lastActiveAt: 2000,
        stepCount: 4,
        tokensUsed: 5000,
        messages: [
          { role: 'system', content: 'BASE_SYS' },
          { role: 'user', content: 'GOAL' },
          { role: 'assistant', content: null, tool_calls: [{ id: 'x1', type: 'function', function: { name: 'local_list', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'x1', content: 'M'.repeat(8000) },
          { role: 'assistant', content: null, tool_calls: [{ id: 'x2', type: 'function', function: { name: 'local_list', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'x2', content: 'N'.repeat(8000) },
          { role: 'assistant', content: null, tool_calls: [{ id: 'x3', type: 'function', function: { name: 'workbench_list', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'x3', content: '{"ok":true}' }
        ],
        steps: []
      });
      const guard = makeMockIpcGuard();
      const chatEvents = [];
      const cfg = sanitize({ baseURL: 'https://api.deepseek.com', provider: 'deepseek', model: 'deepseek-chat', excursionCompactionKeepRecentTurns: 2 });
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => cfg,
        adapterFactory: makeToolAdapter(async () => ({ text: '手动压缩摘要完成。', finishReason: 'stop', toolCalls: [] }))
      });
      registerExcursionIpc(guard, {
        getUserDataDir: () => userDataDir,
        getSandboxDir: () => sandboxDir,
        getConfig: () => cfg,
        getManager: () => mgr,
        getChatWin: () => ({ isDestroyed: () => false, webContents: { send: (ch, ev) => chatEvents.push({ ch, ev }) } })
      });
      const preloadSrc = fs.readFileSync(path.resolve(__dirname, '../preload.js'), 'utf8');
      const bad = await guard.handlers.get('excursion:compact')({}, { excursionId: '../bad' });
      const ok = await guard.handlers.get('excursion:compact')({}, { excursionId: eid });
      const after = loadExcursionSession(userDataDir, eid);
      check(
        '11. 显式 compactSession() 与 excursion:compact IPC：非法 ID 硬拒，合法压缩原子更新 epoch=2 且体积缩小',
        guard.handlers.has('excursion:compact') &&
        preloadSrc.includes("'excursion:compact'") &&
        bad.ok === false && bad.code === 'INVALID_EXCURSION_ID' &&
        ok.ok === true && ok.compacted === true && ok.epoch === 2 && ok.afterTokens < ok.beforeTokens &&
        after && after.epoch === 2 && after.messages[0].content.includes('IPC_COMPACT_PLAN') &&
        chatEvents.some((e) => e.ev && e.ev.type === 'excursion_compacted' && e.ev.reason === 'manual')
      );
    }

    /* 12. 冷恢复 resumeExcursion({ compactBeforeResume: true, steeringText }) */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const eid = 'exc_cold_res01';
      writeWorkbenchFile(sandboxDir, eid, 'plan.md', 'COLD_RESUME_PLAN');
      saveExcursionSession(userDataDir, {
        schemaVersion: 1,
        excursionId: eid,
        goal: '冷恢复先压缩再续跑',
        status: 'paused',
        pauseReason: 'user_paused',
        epoch: 1,
        startedAt: 1000,
        updatedAt: 2000,
        lastActiveAt: 2000,
        stepCount: 3,
        tokensUsed: 10000,
        messages: [
          { role: 'system', content: 'BASE_SYS' },
          { role: 'user', content: 'GOAL' },
          { role: 'assistant', content: null, tool_calls: [{ id: 'cr1', type: 'function', function: { name: 'local_list', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'cr1', content: 'K'.repeat(9000) },
          { role: 'assistant', content: null, tool_calls: [{ id: 'cr2', type: 'function', function: { name: 'workbench_list', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'cr2', content: '{"ok":true}' },
          { role: 'assistant', content: null, tool_calls: [{ id: 'cr3', type: 'function', function: { name: 'workbench_list', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'cr3', content: '{"ok":true}' }
        ],
        steps: []
      });
      let firstResumeMsgs = null;
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause', excursionCompactionKeepRecentTurns: 2 }),
        adapterFactory: makeToolAdapter(async (msgs, opts) => {
          if (!opts || !opts.tools) {
            return { text: '冷恢复浓缩摘要。', finishReason: 'stop', toolCalls: [] };
          }
          firstResumeMsgs = msgs.slice();
          return { text: '已轻装续跑完成。', finishReason: 'stop', toolCalls: [] };
        })
      });
      const res = await mgr.resumeExcursion({
        excursionId: eid,
        compactBeforeResume: true,
        steeringText: '优先核对安全边界'
      });
      const tail = firstResumeMsgs && firstResumeMsgs[firstResumeMsgs.length - 1];
      check(
        '12. 冷恢复 resumeExcursion({ compactBeforeResume: true, steeringText })：先压缩锚定 plan.md，再把纠偏追加在尾部 role:user',
        res.ok === true &&
        Boolean(firstResumeMsgs) &&
        firstResumeMsgs[0].content.includes('COLD_RESUME_PLAN') &&
        firstResumeMsgs[1].content.includes('Epoch 2 里程碑压缩承接') &&
        tail && tail.role === 'user' && tail.content === '优先核对安全边界'
      );
    }

    /* 13. 主对话隔离与 D-001 守卫 */
    {
      const cmpSrc = fs.readFileSync(path.resolve(__dirname, '../src/excursion-compaction.js'), 'utf8');
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      let addSelfNoteCalls = 0;
      const fakeMemory = {
        data: { windowNo: 2, epoch: 1, history: [{ role: 'user', content: 'hi' }] },
        systemText: () => 'MAIN_SYS_IMMUTABLE',
        addSelfNote: () => { addSelfNoteCalls++; }
      };
      const sysBefore = fakeMemory.systemText();
      const histBefore = JSON.stringify(fakeMemory.data.history);
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        memory: fakeMemory,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause' }),
        adapterFactory: makeToolAdapter(async () => ({ text: 'done', finishReason: 'stop', toolCalls: [] }))
      });
      await mgr.runExcursion({ goal: '主对话隔离验证' });
      check(
        '13. 主对话隔离与 D-001 守卫：memory.systemText/history 零改动，excursion-compaction.js 零 setInterval/electron，零调 addSelfNote',
        !/\bsetInterval\s*\(/.test(cmpSrc) &&
        !/require\s*\(\s*['"]electron['"]\s*\)/.test(cmpSrc) &&
        fakeMemory.systemText() === sysBefore &&
        JSON.stringify(fakeMemory.data.history) === histBefore &&
        addSelfNoteCalls === 0
      );
    }

    /* 14. 变异 M-3C4 捕获：同 Epoch 误把 plan.md 塞进 messages[0] 触发字节不可变守卫 */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const mutMod = loadMutatedModule('src/excursion-session.js', (src) =>
        src.replace(
          '// 同 Epoch 前缀缓存铁律：发请求前必须逐字节匹配当前 Epoch 锁定前缀',
          "if (state.stepCount >= 1) { messages[0] = { role: 'system', content: messages[0].content + '\\nMUTATED_PLAN' }; } /* M-3C4 */\n        // 同 Epoch 前缀缓存铁律：发请求前必须逐字节匹配当前 Epoch 锁定前缀"
        )
      );
      let mutTurn = 0;
      const mutMgr = new mutMod.ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause' }),
        adapterFactory: makeToolAdapter(async () => {
          mutTurn++;
          if (mutTurn === 1) {
            return { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'm3c4', type: 'function', name: 'workbench_list', argumentsRaw: '{}', arguments: {}, parseError: null }] };
          }
          return { text: 'should not reach', finishReason: 'stop', toolCalls: [] };
        })
      });
      let caughtCode = null;
      try {
        await mutMgr.runExcursion({ goal: 'M-3C4' });
      } catch (err) {
        caughtCode = err && err.code;
      }
      check(
        '14. 变异 M-3C4 捕获：同 Epoch 篡改 messages[0] 被字节不可变守卫精准拦停并抛 EPOCH_SYSTEM_PROMPT_MUTATED',
        caughtCode === 'EPOCH_SYSTEM_PROMPT_MUTATED'
      );
    }

    /* 15. 变异 M-3C5 捕获：删 allowOffload: false 导致读 _obs/ 二次卸载 */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const mutMod = loadMutatedModule('src/excursion-session.js', (src) =>
        src.replace('allowOffload: !isReadingObs', 'allowOffload: true /* M-3C5 */')
      );
      const runWithMgr = async (MgrClass) => {
        const sb = makeTmpDir();
        const eidSeed = 'exc_m3c5_seed';
        const bigText = Array.from({ length: 60 }, (_, i) => `row_${i + 1} ${'W'.repeat(25)}`).join('\n');
        let turn = 0;
        let obsPath = '';
        const m = new MgrClass({
          userDataDir,
          sandboxDir: sb,
          getConfig: () => sanitize({ excursionHardStopMode: 'pause', excursionObsOffloadThresholdChars: 800 }),
          adapterFactory: makeToolAdapter(async (msgs) => {
            turn++;
            if (turn === 1) {
              return {
                text: '',
                finishReason: 'tool_calls',
                toolCalls: [{ id: 'w1', type: 'function', name: 'workbench_write', argumentsRaw: JSON.stringify({ relPath: 'big.txt', content: bigText }), arguments: { relPath: 'big.txt', content: bigText }, parseError: null }]
              };
            }
            if (turn === 2) {
              return {
                text: '',
                finishReason: 'tool_calls',
                toolCalls: [{ id: 'r1', type: 'function', name: 'workbench_read', argumentsRaw: JSON.stringify({ relPath: 'big.txt' }), arguments: { relPath: 'big.txt' }, parseError: null }]
              };
            }
            if (turn === 3) {
              obsPath = JSON.parse(msgs[msgs.length - 1].content).obsPath;
              return {
                text: '',
                finishReason: 'tool_calls',
                toolCalls: [{ id: 'ro1', type: 'function', name: 'workbench_read_obs', argumentsRaw: JSON.stringify({ obsPath, startLine: 1, lineCount: 60 }), arguments: { obsPath, startLine: 1, lineCount: 60 }, parseError: null }]
              };
            }
            return { text: 'ok', finishReason: 'stop', toolCalls: [] };
          })
        });
        const r = await m.runExcursion({ goal: eidSeed });
        const obsDir = path.join(sb, '_workbench', r.excursionId, OBS_SUBDIR);
        return fs.existsSync(obsDir) ? fs.readdirSync(obsDir) : [];
      };
      const mutFiles = await runWithMgr(mutMod.ExcursionManager);
      const origFiles = await runWithMgr(ExcursionManager);
      check(
        '15. 变异 M-3C5 捕获：移除 allowOffload:false 后读 _obs 再次落盘（2 文件），原实现零二次卸载（1 文件）',
        mutFiles.length === 2 && origFiles.length === 1
      );
    }

    /* 16. 变异 M-3C6 捕获：删完整回合边界切分导致劈断 tool_calls 配对 */
    {
      const mutCmpMod = loadMutatedModule('src/excursion-compaction.js', (src) =>
        src.replace(
          'const turns = splitCompleteTurns(messages);',
          'const turns = messages.slice(1).map((m) => [m]); /* M-3C6 naive slice */'
        )
      );
      const msgs = [
        { role: 'system', content: 'SYS' },
        { role: 'user', content: 'GOAL' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'k1', type: 'function', function: { name: 'local_list', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'k1', content: 'R1' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'k2', type: 'function', function: { name: 'local_list', arguments: '{}' } },
            { id: 'k3', type: 'function', function: { name: 'local_read_range', arguments: '{}' } }
          ]
        },
        { role: 'tool', tool_call_id: 'k2', content: 'R2' },
        { role: 'tool', tool_call_id: 'k3', content: 'R3' }
      ];
      const hasOrphanTool = (arr) => {
        const declared = new Set();
        for (const m of arr) {
          if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
            for (const tc of m.tool_calls) declared.add(tc.id);
          }
          if (m.role === 'tool' && !declared.has(m.tool_call_id)) return true;
        }
        return false;
      };
      const mutRes = await mutCmpMod.runEpochCompaction({ messages: msgs, epoch: 1, goal: 'M-3C6', keepRecentTurns: 2 });
      const origRes = await runEpochCompaction({ messages: msgs, epoch: 1, goal: 'M-3C6', keepRecentTurns: 2 });
      check(
        '16. 变异 M-3C6 捕获：粗暴按条切分产生悬空 role:tool，原实现按完整回合边界切分 100% 配对完整',
        hasOrphanTool(mutRes.messages) === true && hasOrphanTool(origRes.messages) === false
      );
    }
  } finally {
    for (const d of tmpDirs) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
  }

  done();
})();

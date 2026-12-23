/**
 * test/v30-crash-recovery-idempotency.test.js
 *
 * Life v3.0 Batch 0（前置独立 Bugfix）专项回归测试（12 项）：
 *   src/brain-window-pipeline.js 崩溃幂等收尾分支：
 *     1) 缺失 internal_regulation_snapshot 时从归档载荷重算本窗 lastWindowTension 并补写快照（绝不沿用上一窗旧值）
 *     2) 已有 internal_regulation_snapshot 时整块跳过 updateOnWindowClose 与 append（防双算 interactionDensity 与重复写盘）
 *     3) internalRegulation 禁用 / baseline 模式下严格零写入零更新
 *     4) 正常关窗分支复用同源 computeWindowTensionMetrics，零回归
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { Brain } = require('../src/brain');
const { DEFAULTS } = require('../src/config');
const { computeWindowTensionMetrics } = require('../src/brain-window-pipeline');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}

const tempDirs = [];
function makeTempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'deskpet-test-'));
  tempDirs.push(d);
  return d;
}
process.on('exit', () => {
  for (const d of tempDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

function createMockBrain(dir, extraCfg = {}) {
  const brain = new Brain(dir, {
    ...DEFAULTS,
    apiKey: 'sk-mock-v30-b0',
    experimentMode: 'experimental',
    experimentModules: {
      ...DEFAULTS.experimentModules,
      internalRegulation: true,
      sleepConsolidation: false,
      ...(extraCfg.experimentModules || {})
    },
    ...extraCfg
  });
  brain.api.stream = async (_msgs, onDelta) => {
    onDelta('好的，我记下了。');
    return { text: '好的，我记下了。', observedModel: 'deepseek-flash', usage: { prompt_tokens: 40, completion_tokens: 10 } };
  };
  brain.api.complete = async (messages) => {
    const last = messages[messages.length - 1].content;
    if (last.includes('【对话】') || last.includes('小结')) {
      return {
        text: JSON.stringify({
          windowSynthesis: { stableUserFacts: ['正常关窗测试'], subjectExperiences: ['节奏起伏'] },
          segments: [{ range: '1-2', userGiven: ['测试'], chulanExperience: ['起伏'], stateEvidence: [] }]
        }),
        observedModel: 'deepseek-flash',
        usage: { prompt_tokens: 80, completion_tokens: 40 }
      };
    }
    return { text: '[]', observedModel: 'deepseek-flash', usage: { prompt_tokens: 20, completion_tokens: 5 } };
  };
  return brain;
}

/**
 * 预置「window_summary 已落盘 + subjectState 已推进到下一窗 + memory 尚未关窗」的崩溃恢复现场。
 */
function seedCrashRecoveryState(brain, { withExistingRegSnapshot = false } = {}) {
  const t0 = 1760000000000;
  brain.memory.append('user', '第一句平静对话', { t: t0 });
  brain.memory.append('assistant', '嗯，我在听。', { t: t0 + 1000 });
  brain.memory.append('user', '第二句突然剧烈情绪波动！', { t: t0 + 2000 });
  brain.memory.append('assistant', '收到，我注意到起伏了。', { t: t0 + 3000 });

  const events = [
    { eventId: 'evt-1', type: 'message', source: 'user', messageId: 'm1', timestamp: t0, windowNo: 1, payload: { content: '第一句平静对话' } },
    { eventId: 'evt-2', type: 'message', source: 'assistant', messageId: 'm2', timestamp: t0 + 1000, windowNo: 1, payload: { content: '嗯，我在听。' } },
    { eventId: 'evt-3', type: 'message', source: 'user', messageId: 'm3', timestamp: t0 + 2000, windowNo: 1, payload: { content: '第二句突然剧烈情绪波动！' } },
    { eventId: 'evt-4', type: 'message', source: 'assistant', messageId: 'm4', timestamp: t0 + 3000, windowNo: 1, payload: { content: '收到，我注意到起伏了。' } }
  ];
  const segments = [{ range: '1-2', userGiven: ['波动'], chulanExperience: ['起伏'], stateEvidence: [] }];
  const verifiedEvidence = [
    { evidenceId: 'ev-1', trait: 'emotional_depth', direction: 1, strength: 1.0, quote: '情绪波动' },
    { evidenceId: 'ev-2', trait: 'emotional_depth', direction: -1, strength: 1.0, quote: '平静对话' }
  ];

  const archived = brain.experiencesArchive.appendWindowArchive({
    windowNo: 1,
    epoch: brain.memory.data.epoch,
    turns: 2,
    messageCount: events.length,
    rawSummaryText: '崩溃前已落盘的窗口 1 小结',
    windowSynthesis: {
      stableUserFacts: ['崩溃前事实'],
      moodTone: 'warm'
    },
    events,
    segments,
    verifiedEvidence
  });
  if (!archived || !brain.experiencesArchive.hasWindowArchive(1, brain.memory.data.epoch)) {
    throw new Error('预置 window_summary 归档失败，无法进入崩溃恢复分支');
  }

  // 崩溃恢复分支绝不应调用 LLM 摘要 API；若落入正常分支立即显式失败，防假绿
  brain.api.complete = async () => {
    throw new Error('UNEXPECTED_LLM_CALL_IN_CRASH_RECOVERY');
  };

  if (withExistingRegSnapshot && brain.internalRegulation) {
    const preSnap = brain.internalRegulation.createSnapshotRecord(1);
    brain.experiencesArchive.append(preSnap);
  }

  // 模拟 SubjectState 已推进到窗口 2，触发 brain-window-pipeline 的崩溃幂等收尾分支
  if (brain.subjectState) {
    brain.subjectState.data.windowNo = 2;
  }

  return { events, segments, verifiedEvidence };
}

(async () => {
  console.log('--- Test Suite: v3.0 Batch 0 崩溃恢复分支幂等与张力快照补齐 ---');

  /* ============ 1–3. 缺失快照恢复：重算 lastWindowTension + 补写快照 + allostasis 快照保真 ============ */
  {
    const dir = makeTempDir();
    const brain = createMockBrain(dir);
    const { events, segments, verifiedEvidence } = seedCrashRecoveryState(brain, { withExistingRegSnapshot: false });

    // 构造明显的高 arousal 跳变历史，使重算张力必然非零且远离干扰旧值 0.1111
    brain.internalRegulation.history.push({ timestamp: 1760000000000 - 500, nextValues: { arousal: 18 } });
    brain.internalRegulation.history.push({ timestamp: 1760000002000, nextValues: { arousal: 94 } });
    brain.internalRegulation.lastWindowTension = 0.1111;
    if (brain.internalRegulation.allostasisEnabled && brain.internalRegulation.allostasisPrior) {
      brain.internalRegulation.allostasisPrior.lastSurprise = 2.25;
    }

    const recoveryItems = events.map((evt) => ({
      role: evt.source || 'user',
      content: (evt.payload && evt.payload.content) || '',
      messageId: evt.messageId,
      t: evt.timestamp,
      windowNo: 1
    }));
    const expectedRaw = computeWindowTensionMetrics(
      recoveryItems, verifiedEvidence, segments, brain.internalRegulation.history, 1, brain.dreamHistory || []
    ).lastWindowTension;
    const expectedTension = Number(expectedRaw.toFixed(4));

    const ok = await brain.closeWindow({ closeReason: 'turn_limit' });
    const regSnaps = brain.experiencesArchive.getByWindow(1).filter(
      (r) => r && (r.recordType === 'internal_regulation_snapshot' || r.type === 'internal_regulation_snapshot')
    );

    check('1 缺失快照恢复：补写恰好 1 条 internal_regulation_snapshot',
      ok === true && regSnaps.length === 1,
      `ok=${ok}, regSnaps=${regSnaps.length}`);

    const snapTension = regSnaps[0] && regSnaps[0].payload && regSnaps[0].payload.lastWindowTension;
    const memTension = brain.internalRegulation.getLastWindowTension();
    check('2 缺失快照恢复：写入重算的本窗 lastWindowTension 且绝不等于旧干扰值 0.1111',
      expectedTension > 0
        && expectedTension !== 0.1111
        && snapTension === expectedTension
        && memTension === expectedTension,
      `expected=${expectedTension}, snap=${snapTension}, mem=${memTension}`);

    const snapSurprise = regSnaps[0] && regSnaps[0].payload && regSnaps[0].payload.allostasis && regSnaps[0].payload.allostasis.lastSurprise;
    const afterSurprise = brain.internalRegulation.allostasisPrior && brain.internalRegulation.allostasisPrior.lastSurprise;
    check('3 缺失快照恢复：先捕获 allostasis 摘要再执行 updateOnWindowClose 清零 lastSurprise',
      snapSurprise === 2.25 && afterSurprise === 0,
      `snapSurprise=${snapSurprise}, afterSurprise=${afterSurprise}`);
  }

  /* ============ 4–6. 已有快照防双算（变异靶点） ============ */
  {
    const dir = makeTempDir();
    const brain = createMockBrain(dir);
    seedCrashRecoveryState(brain, { withExistingRegSnapshot: true });

    brain.internalRegulation.interactionDensity = 6;
    const histBefore = brain.internalRegulation.history.length;

    const ok = await brain.closeWindow({ closeReason: 'turn_limit' });
    const regSnaps = brain.experiencesArchive.getByWindow(1).filter(
      (r) => r && (r.recordType === 'internal_regulation_snapshot' || r.type === 'internal_regulation_snapshot')
    );

    check('4 已有快照防双算：internal_regulation_snapshot 数量保持为 1（零重复写）',
      ok === true && regSnaps.length === 1,
      `ok=${ok}, regSnaps=${regSnaps.length}`);

    check('5 已有快照防双算：interactionDensity 保持 6（未被二次减半为 3）',
      brain.internalRegulation.interactionDensity === 6,
      `interactionDensity=${brain.internalRegulation.interactionDensity}`);

    check('6 已有快照防双算：history.length 零增长（未重复追加 window_close_1）',
      brain.internalRegulation.history.length === histBefore,
      `before=${histBefore}, after=${brain.internalRegulation.history.length}`);
  }

  /* ============ 7. 基线/关闭隔离 ============ */
  {
    const dir = makeTempDir();
    const brain = createMockBrain(dir, {
      experimentMode: 'baseline',
      experimentModules: { internalRegulation: false, sleepConsolidation: false }
    });
    seedCrashRecoveryState(brain, { withExistingRegSnapshot: false });

    const beforeTension = brain.internalRegulation ? brain.internalRegulation.lastWindowTension : null;
    const beforeHist = brain.internalRegulation ? brain.internalRegulation.history.length : 0;

    const ok = await brain.closeWindow({ closeReason: 'turn_limit' });
    const regSnaps = brain.experiencesArchive.getByWindow(1).filter(
      (r) => r && (r.recordType === 'internal_regulation_snapshot' || r.type === 'internal_regulation_snapshot')
    );
    const afterTension = brain.internalRegulation ? brain.internalRegulation.lastWindowTension : null;
    const afterHist = brain.internalRegulation ? brain.internalRegulation.history.length : 0;

    check('7 基线/关闭隔离：internalRegulation 禁用时恢复分支零更新且零写快照',
      ok === true && regSnaps.length === 0 && beforeTension === afterTension && beforeHist === afterHist,
      `ok=${ok}, regSnaps=${regSnaps.length}`);
  }

  /* ============ 8–9. 正常分支零回归 ============ */
  {
    const dir = makeTempDir();
    const brain = createMockBrain(dir);

    await brain.ask('第一句平稳对话', () => {});
    brain.internalRegulation.history.push({ timestamp: Date.now() - 1000, nextValues: { arousal: 20 } });
    brain.internalRegulation.arousal = 92;
    await brain.ask('第二句突然强烈情绪刺激！', () => {});

    const snapBefore = brain.memory.windowSnapshot({ closeReason: 'turn_limit' });
    const expectedNormal = Number(computeWindowTensionMetrics(
      snapBefore.activeItems || [],
      [],
      [{ range: '1-2', userGiven: ['测试'], chulanExperience: ['起伏'], stateEvidence: [] }],
      brain.internalRegulation.history,
      snapBefore.windowNo,
      brain.dreamHistory || []
    ).lastWindowTension.toFixed(4));

    const ok = await brain.closeWindow({ closeReason: 'turn_limit' });
    const regSnaps = brain.experiencesArchive.getByWindow(1).filter(
      (r) => r && (r.recordType === 'internal_regulation_snapshot' || r.type === 'internal_regulation_snapshot')
    );
    const actualTension = regSnaps[0] && regSnaps[0].payload && regSnaps[0].payload.lastWindowTension;

    check('8 正常分支零回归：正常关窗写入恰好 1 条 internal_regulation_snapshot',
      ok === true && regSnaps.length === 1,
      `ok=${ok}, regSnaps=${regSnaps.length}`);

    check('9 正常分支零回归：正常关窗 lastWindowTension 与 computeWindowTensionMetrics 同口径一致且非零',
      expectedNormal > 0 && actualTension === expectedNormal && brain.internalRegulation.getLastWindowTension() === expectedNormal,
      `expected=${expectedNormal}, actual=${actualTension}`);
  }

  /* ============ 10. 第二幂等锚：崩在 updateOnWindowClose().save() 与 append(regSnapshot) 之间 ============ */
  {
    const dir = makeTempDir();
    const brain = createMockBrain(dir);
    seedCrashRecoveryState(brain, { withExistingRegSnapshot: false });

    // 模拟崩溃前已完成 updateOnWindowClose(1) 落盘（history 已含 window_close_1），但尚未 append 快照
    brain.internalRegulation.history.push({
      transitionId: 'reg-precrash-1',
      trigger: 'window_close_1',
      timestamp: 1760000004000,
      deltas: {},
      previousValues: {},
      nextValues: brain.internalRegulation.getState()
    });
    brain.internalRegulation.interactionDensity = 6;
    const histBefore = brain.internalRegulation.history.length;

    const ok = await brain.closeWindow({ closeReason: 'turn_limit' });
    const regSnaps = brain.experiencesArchive.getByWindow(1).filter(
      (r) => r && (r.recordType === 'internal_regulation_snapshot' || r.type === 'internal_regulation_snapshot')
    );

    check('10 第二幂等锚：缺失快照但 history 已含 window_close_1 时仅补写 1 条快照，不二次减半 interactionDensity 且不追加 history',
      ok === true
        && regSnaps.length === 1
        && brain.internalRegulation.interactionDensity === 6
        && brain.internalRegulation.history.length === histBefore,
      `ok=${ok}, regSnaps=${regSnaps.length}, density=${brain.internalRegulation.interactionDensity}, hist=${histBefore}->${brain.internalRegulation.history.length}`);
  }

  /* ============ 11–12. Batch M2 (P1-01): 跨 epoch 崩溃恢复隔离（正向同代匹配 + 反向旧代不误回填） ============ */
  {
    const dir = makeTempDir();
    const brain = createMockBrain(dir);
    // 先写入 epoch=0 的 W1 归档与旧代 internal_regulation_snapshot
    brain.experiencesArchive.appendWindowArchive({
      windowNo: 1,
      epoch: 0,
      turns: 2,
      messageCount: 2,
      rawSummaryText: '旧代 epoch=0 小结',
      windowSynthesis: { stableUserFacts: ['旧代事实'] },
      events: [{ eventId: 'old-e1', type: 'message', source: 'user', messageId: 'old-m1', timestamp: 1750000000000, windowNo: 1, payload: { content: '旧代对话' } }],
      segments: [],
      verifiedEvidence: []
    });
    brain.experiencesArchive.append(brain.internalRegulation.createSnapshotRecord(1));

    // 模拟 memory.reset() 进入 epoch=1，新代 W1 已归档但缺少新代 internal_regulation_snapshot
    brain.memory.data.epoch = 1;
    brain.memory.data.windowNo = 1;
    seedCrashRecoveryState(brain, { withExistingRegSnapshot: false });
    const snapsBefore = brain.experiencesArchive.getByWindow(1).filter(
      (r) => r && (r.recordType === 'internal_regulation_snapshot' || r.type === 'internal_regulation_snapshot')
    ).length;

    const ok = await brain.closeWindow({ closeReason: 'turn_limit' });
    const snapsAfter = brain.experiencesArchive.getByWindow(1).filter(
      (r) => r && (r.recordType === 'internal_regulation_snapshot' || r.type === 'internal_regulation_snapshot')
    ).length;

    check('11 BatchM2-P1-01 正向：跨 epoch 崩溃恢复命中同代 epoch=1 归档（零 LLM 调用）且不被旧代快照误导跳过新代快照补写',
      ok === true && snapsBefore === 1 && snapsAfter === 2 && brain.memory.data.windowNo === 2,
      `ok=${ok}, snaps=${snapsBefore}->${snapsAfter}, win=${brain.memory.data.windowNo}`);
  }

  {
    const dir = makeTempDir();
    const brain = createMockBrain(dir);
    // 仅有 epoch=0 归档，无 epoch=1 归档；memory 处于 epoch=1 时绝不误回填旧代内容
    brain.experiencesArchive.appendWindowArchive({
      windowNo: 1,
      epoch: 0,
      turns: 2,
      messageCount: 2,
      rawSummaryText: '旧代 epoch=0 小结',
      windowSynthesis: { stableUserFacts: ['旧代事实'] },
      events: [{ eventId: 'old-e1', type: 'message', source: 'user', messageId: 'old-m1', timestamp: 1750000000000, windowNo: 1, payload: { content: '旧代对话' } }],
      segments: [],
      verifiedEvidence: []
    });
    brain.memory.data.epoch = 1;
    brain.memory.data.windowNo = 1;
    brain.memory.append('user', '新代第一句', { t: 1760000000000 });
    brain.memory.append('assistant', '新代回复', { t: 1760000001000 });
    brain.subjectState.data.windowNo = 2;
    let llmCalled = false;
    const origComplete = brain.api.complete;
    brain.api.complete = async (...args) => { llmCalled = true; return origComplete(...args); };

    await brain.closeWindow({ closeReason: 'turn_limit' });
    check('12 BatchM2-P1-01 反向：仅有旧代 epoch=0 归档而当前 epoch=1 时不走旧代幂等回填（正常调 LLM 关窗）',
      llmCalled === true,
      `llmCalled=${llmCalled}`);
  }

  console.log(`\n总计：${failures === 0 ? '全部通过' : failures + ' 项失败'}`);
  process.exitCode = failures === 0 ? 0 : 1;
})();

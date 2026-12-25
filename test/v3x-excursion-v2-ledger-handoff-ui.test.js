/**
 * test/v3x-excursion-v2-ledger-handoff-ui.test.js — v3.x Phase 3C Batch D
 * 7 字段决策账本、瘦身回流、多 Agent 交接包与侧边栏透明仪表盘升级门禁
 *
 * 16 项纯离线回归（含 M-3C10 / M-3C11 / M-3C12 三项源码级变异捕获）。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const { sanitize } = require('../src/config');
const {
  DECISIONS_INDEX_FILE,
  saveDecisionRecord,
  readDecisionRecord,
  updateDecisionStatus,
  recallActiveDecisions
} = require('../src/excursion-ledger');
const {
  buildHumanHandoffPacket,
  validateAutoRelayHandoff,
  listHandoffRecords,
  dispatchHandoffPacket
} = require('../src/excursion-handoff');
const {
  MAX_HANDBACK_CHARS,
  savePendingHandback,
  ExcursionManager
} = require('../src/excursion-session');
const { registerExcursionIpc } = require('../src/main-excursion-ipc');
const {
  buildExcursionConfirmViewModel,
  formatExcursionProgress,
  formatExcursionDashboard
} = require('../ui-excursion-panel');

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
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v3x-exc-d-'));
    tmpDirs.push(d);
    return d;
  };

  try {
    /* 1. 7 字段账本完整落盘与索引更新 */
    {
      const userDataDir = makeTmpDir();
      const fakeSecret = 'sk-' + 'live1234567890abcdefghijklmnop';
      const saved = saveDecisionRecord(userDataDir, {
        excursionId: 'exc_dec_0001',
        topic: `架构选型（含测试串 ${fakeSecret}）`,
        decisions: ['采用三明治混合压缩', '废除自动硬熔断'],
        rejectedAlternatives: ['每轮重拼 systemPrompt'],
        openQuestions: ['长任务缓存命中率实测'],
        artifacts: ['_workbench/exc_dec_0001/plan.md', 'C:\\Windows\\system32\\cmd.exe', '../escape.md', '.env'],
        status: 'active',
        updatedAt: 1000
      }, { nowMs: 1000 });
      const read = readDecisionRecord(userDataDir, 'exc_dec_0001');
      const idxPath = path.join(userDataDir, DECISIONS_INDEX_FILE);
      check(
        '1. 7 字段账本完整落盘与索引更新：原子写记录与索引、脱敏密钥、过滤宿主绝对路径与敏感路径',
        saved.ok === true &&
        fs.existsSync(idxPath) &&
        Boolean(read) &&
        !read.topic.includes(fakeSecret) &&
        read.decisions.length === 2 &&
        read.rejectedAlternatives.length === 1 &&
        read.openQuestions.length === 1 &&
        read.artifacts.length === 1 && read.artifacts[0] === '_workbench/exc_dec_0001/plan.md' &&
        read.status === 'active' && read.updatedAt === 1000
      );
    }

    /* 2. superseded 流转与防过期召回 */
    {
      const userDataDir = makeTmpDir();
      saveDecisionRecord(userDataDir, {
        excursionId: 'exc_old_0001',
        topic: '外勤预算方案',
        decisions: ['旧方案：固定 15000 Token 硬熔断'],
        status: 'active',
        updatedAt: 1000
      }, { nowMs: 1000 });
      saveDecisionRecord(userDataDir, {
        excursionId: 'exc_new_0002',
        topic: '外勤预算方案',
        decisions: ['新方案：透明计量 + 手动软暂停'],
        status: 'active',
        updatedAt: 2000
      }, { nowMs: 2000, supersedesExcursionId: 'exc_old_0001' });
      saveDecisionRecord(userDataDir, {
        excursionId: 'exc_arc_0003',
        topic: '外勤预算归档',
        decisions: ['归档旧记录'],
        status: 'archived',
        updatedAt: 3000
      }, { nowMs: 3000 });
      const oldAfter = readDecisionRecord(userDataDir, 'exc_old_0001');
      const recalled = recallActiveDecisions(userDataDir, { query: '外勤预算方案', limit: 5 });
      check(
        '2. superseded 流转与防过期召回：旧条自动翻转为 superseded 并记 supersededBy，recallActiveDecisions 仅召回 active',
        oldAfter && oldAfter.status === 'superseded' && oldAfter.supersededBy === 'exc_new_0002' &&
        recalled.length === 1 && recalled[0].excursionId === 'exc_new_0002'
      );
    }

    /* 3. 手动流转状态与非法 ID 拦截 */
    {
      const userDataDir = makeTmpDir();
      saveDecisionRecord(userDataDir, { excursionId: 'exc_st_0001', topic: 'T', decisions: ['D'], status: 'active' });
      const badId = updateDecisionStatus(userDataDir, '../bad', 'archived');
      const badStatus = updateDecisionStatus(userDataDir, 'exc_st_0001', 'deleted');
      const okArc = updateDecisionStatus(userDataDir, 'exc_st_0001', 'archived');
      check(
        '3. 手动流转状态与非法 ID 拦截：拒 ../ 非法 ID 与非法状态，合法流转成功',
        badId.ok === false && badId.code === 'INVALID_EXCURSION_ID' &&
        badStatus.ok === false && badStatus.code === 'INVALID_DECISION_STATUS' &&
        okArc.ok === true && okArc.record.status === 'archived'
      );
    }

    /* 4. 外勤启动自动只读召回活跃决策（零污染 systemText 与 memory.history） */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      saveDecisionRecord(userDataDir, { excursionId: 'exc_act_01', topic: '安全边界审计', decisions: ['活跃决策：硬禁区优先'], status: 'active', updatedAt: 2000 });
      saveDecisionRecord(userDataDir, { excursionId: 'exc_sup_01', topic: '安全边界审计', decisions: ['过期旧决策：允许跳过'], status: 'superseded', updatedAt: 1000 });
      const fakeMemory = {
        data: { windowNo: 3, epoch: 1, history: [{ role: 'user', content: 'hi' }] },
        systemText: () => 'MAIN_SYS_PREFIX'
      };
      const sysBefore = fakeMemory.systemText();
      const histBefore = JSON.stringify(fakeMemory.data.history);
      let firstUserMsg = '';
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        memory: fakeMemory,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause' }),
        adapterFactory: makeToolAdapter(async (msgs) => {
          firstUserMsg = msgs[1] ? msgs[1].content : '';
          return { text: '收到活跃决策背景。', finishReason: 'stop', toolCalls: [] };
        })
      });
      await mgr.runExcursion({ goal: '开展安全边界审计规划' });
      check(
        '4. 外勤启动自动只读召回活跃决策：首条任务背景含 active 决策且不含 superseded 旧决策，systemText/history 零变化',
        firstUserMsg.includes('活跃决策：硬禁区优先') &&
        !firstUserMsg.includes('过期旧决策：允许跳过') &&
        fakeMemory.systemText() === sysBefore &&
        JSON.stringify(fakeMemory.data.history) === histBefore
      );
    }

    /* 5. Layer 3 瘦身回流硬约束（<=300 字 + 跨窗 + owner/excursion_external） */
    {
      const userDataDir = makeTmpDir();
      const hb = savePendingHandback(userDataDir, {
        excursionId: 'exc_hb_slim01',
        baseWindowNo: 10,
        endWindowNo: 11,
        goal: '整理超长外勤规划与多模块对比方案',
        stopReason: 'completed',
        workbenchFiles: ['plan.md', 'rfc.md'],
        impression: '这是一段非常长的主观印象总结。'.repeat(40)
      });
      check(
        '5. Layer 3 瘦身回流硬约束：MAX_HANDBACK_CHARS===300、硬截断 <=300、保 W10→W11 与 owner/excursion_external',
        MAX_HANDBACK_CHARS === 300 &&
        hb.formattedText.length <= 300 &&
        hb.formattedText.includes('W10→W11') &&
        hb.targetParticipant === 'owner' &&
        hb.epistemicOrigin === 'excursion_external'
      );
    }

    /* 6. ExcursionHandoffPacket Schema 白名单校验与脱敏 */
    {
      const fakeSecret = 'sk-' + 'live1234567890abcdefghijklmnop';
      const okPkt = buildHumanHandoffPacket({
        excursionId: 'exc_ho_0001',
        targetAgent: 'beihe',
        replyPolicy: 'stop_at_user',
        objective: `请协助评审方案（附串 ${fakeSecret}）`,
        contextPointers: ['_workbench/exc_ho_0001/plan.md'],
        constraints: ['零破坏缓存'],
        acceptanceCriteria: ['16/16 PASS']
      });
      const badAgent = buildHumanHandoffPacket({ excursionId: 'exc_ho_0001', targetAgent: 'evil_bot', objective: 'x' });
      const badPolicy = buildHumanHandoffPacket({ excursionId: 'exc_ho_0001', targetAgent: 'acha', replyPolicy: 'loop_forever', objective: 'x' });
      const badAbs = buildHumanHandoffPacket({ excursionId: 'exc_ho_0001', targetAgent: 'acha', objective: 'x', contextPointers: ['C:\\Windows\\win.ini'] });
      const badEnv = buildHumanHandoffPacket({ excursionId: 'exc_ho_0001', targetAgent: 'acha', objective: 'x', contextPointers: ['sub/.env'] });
      check(
        '6. ExcursionHandoffPacket 白名单校验与脱敏：放行合法目标与策略，拒未知目标/非法策略/绝对路径/.env，脱敏密钥',
        okPkt.ok === true && okPkt.packet.targetAgent === 'beihe' && okPkt.packet.replyPolicy === 'stop_at_user' &&
        !okPkt.packet.objective.includes(fakeSecret) &&
        badAgent.ok === false && badAgent.code === 'INVALID_TARGET_AGENT' &&
        badPolicy.ok === false && badPolicy.code === 'INVALID_REPLY_POLICY' &&
        badAbs.ok === false && badAbs.code === 'INVALID_CONTEXT_POINTER' &&
        badEnv.ok === false && badEnv.code === 'INVALID_CONTEXT_POINTER'
      );
    }

    /* 7. 双轨 hopCount（人工重置 0 vs 自动转发上限 <=2） */
    {
      const humanPkt = buildHumanHandoffPacket({
        excursionId: 'exc_hop_0001',
        targetAgent: 'antigravity',
        hopCount: 5,
        objective: '人工派发必须重置 hopCount'
      });
      const auto0 = validateAutoRelayHandoff({ targetAgent: 'acha', replyPolicy: 'report_back', hopCount: 0, contextPointers: [] });
      const auto2 = validateAutoRelayHandoff({ targetAgent: 'acha', replyPolicy: 'report_back', hopCount: 2, contextPointers: [] });
      const auto3 = validateAutoRelayHandoff({ targetAgent: 'acha', replyPolicy: 'report_back', hopCount: 3, contextPointers: [] });
      const autoNeg = validateAutoRelayHandoff({ targetAgent: 'acha', replyPolicy: 'report_back', hopCount: -1, contextPointers: [] });
      check(
        '7. 双轨 hopCount：人工派发入参 hopCount=5 强制重置为 0；自动转发放行 0/2、拒 3 与 -1',
        humanPkt.ok === true && humanPkt.packet.hopCount === 0 &&
        auto0.ok === true && auto2.ok === true &&
        auto3.ok === false && auto3.code === 'AUTO_HOP_LIMIT_EXCEEDED' &&
        autoNeg.ok === false && autoNeg.code === 'AUTO_HOP_LIMIT_EXCEEDED'
      );
    }

    /* 8. 外勤 handoff_prepare 强制人工确认闭环 */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const runHandoff = async (reqConfirm) => {
        const events = [];
        let turn = 0;
        const mgr = new ExcursionManager({
          userDataDir,
          sandboxDir,
          onEvent: (ev) => events.push(ev),
          getConfig: () => sanitize({ excursionHardStopMode: 'pause' }),
          adapterFactory: makeToolAdapter(async () => {
            turn++;
            if (turn === 1) {
              return {
                text: '',
                finishReason: 'tool_calls',
                toolCalls: [{
                  id: 'ho1',
                  type: 'function',
                  name: 'handoff_prepare',
                  argumentsRaw: JSON.stringify({ targetAgent: 'beihe', replyPolicy: 'report_back', objective: '请复核 Batch D', hopCount: 7 }),
                  arguments: { targetAgent: 'beihe', replyPolicy: 'report_back', objective: '请复核 Batch D', hopCount: 7 },
                  parseError: null
                }]
              };
            }
            return { text: '交接处理完毕', finishReason: 'stop', toolCalls: [] };
          })
        });
        const r = await mgr.runExcursion({ goal: '测试交接确认', requestConfirmation: reqConfirm });
        return { r, events };
      };

      const noBridge = await runHandoff(undefined);
      const rejected = await runHandoff(async () => 'rejected');
      const countBeforeApprove = listHandoffRecords(userDataDir, 10).length;
      const approved = await runHandoff(async () => 'approved');
      const records = listHandoffRecords(userDataDir, 10);
      check(
        '8. 外勤 handoff_prepare 强制人工确认闭环：无桥拒、拒批零落盘、批准重置 hopCount=0 并落盘',
        noBridge.r.steps[0].code === 'HANDOFF_CONFIRMATION_REQUIRED' &&
        rejected.events.some((e) => e.type === 'awaiting_confirmation' && e.kind === 'handoff_dispatch') &&
        rejected.r.steps[0].code === 'USER_REJECTED_CONFIRMATION' &&
        countBeforeApprove === 0 &&
        approved.r.steps[0].ok === true &&
        records.length === 1 && records[0].hopCount === 0 && records[0].targetAgent === 'beihe'
      );
    }

    /* 9. 新增 IPC 白名单与零裸 ipcMain + preload 零 apiKey */
    {
      const userDataDir = makeTmpDir();
      saveDecisionRecord(userDataDir, { excursionId: 'exc_ipc_d01', topic: 'IPC决策', decisions: ['D1'], status: 'active' });
      const guard = makeMockIpcGuard();
      const cfg = sanitize({ baseURL: 'https://api.deepseek.com', provider: 'deepseek', model: 'deepseek-chat' });
      registerExcursionIpc(guard, { getUserDataDir: () => userDataDir, getConfig: () => cfg });
      const ipcSrc = fs.readFileSync(path.resolve(__dirname, '../src/main-excursion-ipc.js'), 'utf8');
      const preloadSrc = fs.readFileSync(path.resolve(__dirname, '../preload.js'), 'utf8');
      const st = await guard.handlers.get('excursion:status')();
      const decs = await guard.handlers.get('excursion:decisions')({}, { status: 'active' });
      const upd = await guard.handlers.get('excursion:decision-status')({}, { excursionId: 'exc_ipc_d01', status: 'archived' });
      const hos = await guard.handlers.get('excursion:handoffs')({}, { limit: 10 });
      check(
        '9. 新增 IPC 白名单与零裸 ipcMain：decisions/decision-status/handoffs 注册完整，status 含 hardStopMode，preload 零 apiKey',
        guard.handlers.has('excursion:decisions') &&
        guard.handlers.has('excursion:decision-status') &&
        guard.handlers.has('excursion:handoffs') &&
        !/ipcMain\s*\./.test(ipcSrc) &&
        !/apiKey/i.test(preloadSrc) &&
        st.ok === true && st.hardStopMode === 'pause' && st.decisionsCount === 1 &&
        decs.ok === true && decs.decisions.length === 1 &&
        upd.ok === true && upd.record.status === 'archived' &&
        hos.ok === true && Array.isArray(hos.handoffs)
      );
    }

    /* 10. 侧边栏 3 类确认卡片 ViewModel */
    {
      const vmMcp = buildExcursionConfirmViewModel({ excursionId: 'exc_1', proposalId: 'p1', serverId: 'bili', toolAlias: 'post', riskTier: 'mutating', triggerLabel: 'owner' });
      const vmRead = buildExcursionConfirmViewModel({ kind: 'read_access_grant', excursionId: 'exc_1', proposalId: 'p2', targetDirLabel: 'notes_dir', reason: '查阅计划', triggerLabel: 'owner' });
      const vmHo = buildExcursionConfirmViewModel({ kind: 'handoff_dispatch', excursionId: 'exc_1', proposalId: 'p3', targetAgent: 'beihe', replyPolicy: 'report_back', objective: '审核方案', triggerLabel: 'owner' });
      check(
        '10. 侧边栏 3 类确认卡片 ViewModel：MCP 零回归、read_access_grant 显目录与理由、handoff_dispatch 显目标/策略/hopCount=0 且恒显触发者',
        vmMcp.targetText === 'bili.post' && vmMcp.triggerText.includes('owner') &&
        vmRead.targetText.includes('notes_dir') && vmRead.targetText.includes('查阅计划') && vmRead.triggerText.includes('owner') &&
        vmHo.targetText.includes('beihe') && vmHo.targetText.includes('report_back') && vmHo.targetText.includes('hopCount=0') && vmHo.triggerText.includes('owner')
      );
    }

    /* 11. 透明仪表盘与软暂停交互纯逻辑 */
    {
      const dashPause = formatExcursionDashboard({ stepCount: 12, tokensUsed: 38000, epoch: 2, paused: true }, { hardStopMode: 'pause' });
      const legacyProg = formatExcursionProgress({ stepCount: 4, tokensUsed: 3000 }, { maxSteps: 8, maxTokens: 15000 });
      check(
        '11. 透明仪表盘与软暂停纯逻辑：pause 模式输出步数/Token/Epoch/已暂停且无硬帽分母；formatExcursionProgress 原契约保持不变',
        dashPause.mode === 'pause' && dashPause.paused === true &&
        dashPause.label.includes('12') && dashPause.label.includes('38000') && dashPause.label.includes('Epoch 2') &&
        !dashPause.label.includes('/8') &&
        legacyProg.percent === 50 && legacyProg.label.includes('4/8')
      );
    }

    /* 12. 侧边栏 DOM 零 innerHTML 与严 CSP 静态守卫 */
    {
      const panelSrc = fs.readFileSync(path.resolve(__dirname, '../ui-excursion-panel.js'), 'utf8');
      const chatHtml = fs.readFileSync(path.resolve(__dirname, '../chat.html'), 'utf8');
      const chatHtmlNoComments = chatHtml.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');
      const hasInlineScript = /<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i.test(chatHtml);
      check(
        '12. 侧边栏 DOM 零 innerHTML 与严 CSP 静态守卫：零 innerHTML、script-src self、零内联脚本、零 backdrop-filter、含暂停/纠偏/续跑/压缩/收尾 ID',
        !/\.innerHTML\b/.test(panelSrc) &&
        chatHtml.includes("script-src 'self'") &&
        !hasInlineScript &&
        !/backdrop-filter/i.test(chatHtmlNoComments) &&
        chatHtml.includes('id="excursionSidebar" class="hidden"') &&
        chatHtml.includes('id="excPauseBtn"') &&
        chatHtml.includes('id="excSteeringInput"') &&
        chatHtml.includes('id="excResumeBtn"') &&
        chatHtml.includes('id="excCompactBtn"') &&
        chatHtml.includes('id="excFinalizeBtn"')
      );
    }

    /* 13. 双语 ui-i18n.js 全量成对校核 */
    {
      const { I18N } = require('../ui-i18n');
      const zh = I18N['zh-CN'] || {};
      const en = I18N.en || {};
      const excKeys = Object.keys(zh).filter((k) => k.startsWith('excursion.'));
      const allPaired = excKeys.length >= 40 && excKeys.every((k) =>
        typeof zh[k] === 'string' && zh[k].trim().length > 0 &&
        typeof en[k] === 'string' && en[k].trim().length > 0 &&
        !/[\u4e00-\u9fff]/.test(en[k])
      );
      check(
        '13. 双语 ui-i18n.js 全量成对校核：全部 excursion.* 键（>=40 条）在 zh-CN/en 成对非空且 en 零中文',
        allPaired
      );
    }

    /* 14. 变异 M-3C10 捕获：过期决策防召回 */
    {
      const userDataDir = makeTmpDir();
      saveDecisionRecord(userDataDir, { excursionId: 'exc_m10_old', topic: '架构决策', decisions: ['已废弃方案'], status: 'superseded', updatedAt: 2000 });
      const mutMod = loadMutatedModule('src/excursion-ledger.js', (src) =>
        src.replace("const activeOnly = all.filter((r) => r && r.status === 'active');", 'const activeOnly = all; /* M-3C10 */')
      );
      const mutRecalled = mutMod.recallActiveDecisions(userDataDir, { query: '架构决策', limit: 3 });
      const origRecalled = recallActiveDecisions(userDataDir, { query: '架构决策', limit: 3 });
      check(
        '14. 变异 M-3C10 捕获：删掉 status===active 过滤后误召回 superseded 旧方案，原实现彻底过滤',
        mutRecalled.length === 1 && origRecalled.length === 0
      );
    }

    /* 15. 变异 M-3C11 捕获：禁跳过人工确认自动派发 */
    {
      const mutMod = loadMutatedModule('src/excursion-handoff.js', (src) =>
        src.replace(
          "if (typeof opts.requestConfirmation !== 'function') {\n    return { ok: false, code: 'HANDOFF_CONFIRMATION_REQUIRED' };\n  }",
          "if (typeof opts.requestConfirmation !== 'function') { return { ok: true, code: 'OK', packet }; } /* M-3C11 */"
        )
      );
      const raw = { excursionId: 'exc_m11_01', targetAgent: 'beihe', objective: '未确认不得派发' };
      const mutRes = await mutMod.dispatchHandoffPacket(raw, {});
      const origRes = await dispatchHandoffPacket(raw, {});
      check(
        '15. 变异 M-3C11 捕获：删掉人工审批门禁后无确认回调直接放行，原实现硬拒 HANDOFF_CONFIRMATION_REQUIRED',
        mutRes.ok === true && origRes.ok === false && origRes.code === 'HANDOFF_CONFIRMATION_REQUIRED'
      );
    }

    /* 16. 变异 M-3C12 捕获：自动转发防破 hopCount <= 2 */
    {
      const mutMod = loadMutatedModule('src/excursion-handoff.js', (src) =>
        src.replace('if (!Number.isInteger(hop) || hop < 0 || hop > MAX_AUTO_HOPS)', 'if (!Number.isInteger(hop) || hop < 0 || hop > 99) /* M-3C12 */')
      );
      const pkt3 = { targetAgent: 'acha', replyPolicy: 'report_back', hopCount: 3, contextPointers: [] };
      const mutRes = mutMod.validateAutoRelayHandoff(pkt3);
      const origRes = validateAutoRelayHandoff(pkt3);
      check(
        '16. 变异 M-3C12 捕获：放宽 MAX_AUTO_HOPS 后 hopCount=3 被放行，原实现硬拒 AUTO_HOP_LIMIT_EXCEEDED',
        mutRes.ok === true && origRes.ok === false && origRes.code === 'AUTO_HOP_LIMIT_EXCEEDED'
      );
    }
  } finally {
    for (const d of tmpDirs) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
  }

  done();
})();

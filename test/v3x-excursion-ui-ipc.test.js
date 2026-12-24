/**
 * test/v3x-excursion-ui-ipc.test.js — v3.x Phase 3B 外勤侧边栏 UI、窗口几何分离与独占确认路由门禁
 *
 * 14 项纯离线回归（含 M-3B1 / M-3B2 / M-3B3 三项源码级变异捕获）。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const {
  createWindowManager,
  computeChatExpandedBounds
} = require('../src/main-window-ipc');
const { registerExcursionIpc } = require('../src/main-excursion-ipc');
const {
  ExcursionManager,
  savePendingHandback,
  peekPendingHandback,
  saveExcursionLog,
  writeWorkbenchFile
} = require('../src/excursion-session');
const { AsyncOutboundExecutor } = require('../src/async-outbound-executor');
const { UserConfirmationGate } = require('../src/agent-confirmation');
const { sanitize } = require('../src/config');
const {
  buildExcursionConfirmViewModel,
  formatExcursionProgress,
  buildStepSummaryLine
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
    on: (ch, fn) => listeners.set(ch, fn),
    attachNavigationGuard: () => {}
  };
}

function makeFakeWindowManager(userDataDir, winMod = { createWindowManager }) {
  const ipcGuard = makeMockIpcGuard();
  let curBounds = { x: 100, y: 100, width: 420, height: 520 };
  const fakeChatWin = {
    isDestroyed: () => false,
    isVisible: () => true,
    getBounds: () => ({ ...curBounds }),
    setBounds: (b) => { curBounds = { ...curBounds, ...b }; },
    loadFile: () => {},
    on: () => {},
    webContents: { on: () => {}, send: () => {} }
  };
  const mgr = winMod.createWindowManager({
    app: { getPath: () => userDataDir, quit: () => {} },
    BrowserWindow: function () { return fakeChatWin; },
    screen: {
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })
    },
    layout: { BASE_W: 256, BASE_H: 320, anchorBottom: (y) => y },
    ipcGuard,
    appDir: path.resolve(__dirname, '..'),
    getWin: () => null,
    getBrain: () => null,
    getMotion: () => null,
    isAppQuitting: () => false,
    syncMotionBlock: () => {},
    reconfigureMotion: () => {}
  });
  mgr.registerMainWindowIpc();
  mgr.createChatWindow();
  return { mgr, ipcGuard, getBounds: () => curBounds, setBounds: (b) => { curBounds = { ...curBounds, ...b }; } };
}

(async () => {
  const tmpDirs = [];
  const makeTmpDir = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v3x-exc-ui-'));
    tmpDirs.push(d);
    return d;
  };

  try {
    /* 1. computeChatExpandedBounds 纯函数 */
    {
      const area = { x: 0, y: 0, width: 1280, height: 800 };
      const b1 = computeChatExpandedBounds({ x: 100, y: 100, width: 400, height: 520 }, 360, area);
      const bRight = computeChatExpandedBounds({ x: 860, y: 100, width: 400, height: 520 }, 360, area);
      const bSmall = computeChatExpandedBounds({ x: 10, y: 10, width: 640, height: 520 }, 420, { x: 0, y: 0, width: 900, height: 700 });
      check(
        '1. computeChatExpandedBounds：正常扩宽 baseW+sidebarW、靠右贴边自动左移不越屏、超工作区按屏宽安全钳位',
        b1.width === 760 && b1.x === 100 && b1.sidebarWidth === 360 &&
        bRight.x + bRight.width <= area.width - 8 &&
        bSmall.width <= 900 - 16
      );
    }

    /* 2. 几何物理分离与零污染 chat-window.json */
    {
      const userDataDir = makeTmpDir();
      const { mgr, getBounds, setBounds } = makeFakeWindowManager(userDataDir);
      setBounds({ x: 120, y: 100, width: 440, height: 520 });
      mgr.saveChatBoundsImmediate();
      const exp = mgr.setChatExcursionSidebar(true, 360);
      const expandedW = getBounds().width;
      mgr.saveChatBoundsImmediate();
      const savedWhileOpen = JSON.parse(fs.readFileSync(path.join(userDataDir, 'chat-window.json'), 'utf8'));
      const collapsed = mgr.setChatExcursionSidebar(false);
      check(
        '2. 几何物理分离与零污染 chat-window.json：展开态落盘 width 仍 <=640 且等于基准宽 440，收起精确还原 440',
        exp.ok === true && expandedW === 440 + 360 &&
        savedWhileOpen.width === 440 && savedWhileOpen.width <= 640 &&
        collapsed.ok === true && getBounds().width === 440
      );
    }

    /* 3. IPC 白名单与零裸 ipcMain */
    {
      const guard = makeMockIpcGuard();
      registerExcursionIpc(guard, {});
      const src = fs.readFileSync(path.resolve(__dirname, '../src/main-excursion-ipc.js'), 'utf8');
      const expectedChannels = [
        'excursion:status', 'excursion:start', 'excursion:stop', 'excursion:confirm',
        'excursion:logs', 'excursion:log-detail', 'excursion:dismiss-handback', 'excursion:open-workbench'
      ];
      check(
        '3. IPC 白名单与零裸 ipcMain：全部 8 条通道经 ipcGuard.handle 注册且源码零裸 ipcMain',
        expectedChannels.every((c) => guard.handlers.has(c)) &&
        !/ipcMain\s*\./.test(src)
      );
    }

    /* 4. 不支持 toolCalling 诚实回报 */
    {
      const userDataDir = makeTmpDir();
      const guard = makeMockIpcGuard();
      const cfg = sanitize({ baseURL: 'http://127.0.0.1:11434/v1', provider: 'local', model: 'qwen2.5:7b' });
      registerExcursionIpc(guard, { getUserDataDir: () => userDataDir, getConfig: () => cfg });
      const st = await guard.handlers.get('excursion:status')();
      const started = await guard.handlers.get('excursion:start')({}, { goal: 'test' });
      check(
        '4. 不支持 toolCalling 诚实回报：status 返 supported=false，start 返 TOOL_CALLING_UNSUPPORTED',
        st.ok === true && st.supported === false && st.unsupportedReason === 'TOOL_CALLING_UNSUPPORTED' &&
        started.ok === false && started.code === 'TOOL_CALLING_UNSUPPORTED'
      );
    }

    /* 5-6. 事件独占路由（绝不漏给 mainWin）+ excursion:confirm 强校验与审批闭环 */
    {
      const userDataDir = makeTmpDir();
      const guard = makeMockIpcGuard();
      const chatEvents = [];
      const mainEvents = [];
      const fakeChatWin = { isDestroyed: () => false, webContents: { send: (ch, ev) => chatEvents.push({ ch, ev }) } };
      const fakeMainWin = { isDestroyed: () => false, webContents: { send: (ch, ev) => mainEvents.push({ ch, ev }) } };
      const gate = new UserConfirmationGate({ ttlMs: 60000 });
      const cfg = sanitize({
        baseURL: 'https://api.deepseek.com',
        provider: 'deepseek',
        model: 'deepseek-chat',
        mcpServers: {
          wrSrv: { enabled: true, transport: 'stdio', riskTier: 'mutating', command: process.execPath, allowedTools: ['post'] }
        },
        agentCapabilityModes: { 'mcp.wrSrv.post': 'auto' }
      });
      const outbound = new AsyncOutboundExecutor({
        getConfig: () => cfg,
        confirmation: gate,
        clientFactory: () => ({ callTool: async () => ({ ok: true, code: 'OK', envelope: { content: 'ok' } }), close: async () => {} })
      });
      let turn = 0;
      const mgr = new ExcursionManager({
        userDataDir,
        getConfig: () => cfg,
        outboundExecutor: outbound,
        confirmation: gate,
        adapterFactory: () => ({
          providerId: 'deepseek',
          capabilities: () => ({ streaming: true, tools: true, toolCalling: true }),
          complete: async () => {
            turn++;
            if (turn === 1) {
              return {
                text: '',
                finishReason: 'tool_calls',
                toolCalls: [{ id: 'm1', type: 'function', name: 'mcp__wrSrv__post', argumentsRaw: '{}', arguments: {}, parseError: null }]
              };
            }
            return { text: 'done', toolCalls: [], finishReason: 'stop' };
          }
        })
      });
      const excIpc = registerExcursionIpc(guard, {
        getUserDataDir: () => userDataDir,
        getConfig: () => cfg,
        getManager: () => mgr,
        getConfirmation: () => gate,
        getChatWin: () => fakeChatWin
      });

      const startPromise = guard.handlers.get('excursion:start')({}, { goal: '审批测试' });
      // 等事件流发出 awaiting_confirmation
      await new Promise((r) => setTimeout(r, 30));
      const pending = excIpc.getPendingConfirmation();

      const badDecision = guard.handlers.get('excursion:confirm')({}, {
        excursionId: pending.excursionId, proposalId: pending.proposalId, decision: ' approved '
      });
      const badExcId = guard.handlers.get('excursion:confirm')({}, {
        excursionId: 'exc_wrong_id', proposalId: pending.proposalId, decision: 'approved'
      });
      const badPropId = guard.handlers.get('excursion:confirm')({}, {
        excursionId: pending.excursionId, proposalId: 'prop_wrong', decision: 'approved'
      });
      const goodApprove = guard.handlers.get('excursion:confirm')({}, {
        excursionId: pending.excursionId, proposalId: pending.proposalId, decision: 'approved'
      });
      const finalRes = await startPromise;

      const eventTypes = chatEvents.map((x) => x.ev && x.ev.type);
      const stepEv = chatEvents.map((x) => x.ev).find((e) => e && e.type === 'excursion_step');
      const doneEv = chatEvents.map((x) => x.ev).find((e) => e && e.type === 'excursion_completed');
      check(
        '5. 事件独占路由：started/awaiting_confirmation/step/completed 全推 chatWin（含实时 tokensUsed），mainWin 收到 0 条',
        mainEvents.length === 0 && Boolean(fakeMainWin) &&
        eventTypes.includes('excursion_started') &&
        eventTypes.includes('awaiting_confirmation') &&
        eventTypes.includes('excursion_step') &&
        eventTypes.includes('excursion_completed') &&
        stepEv && Number.isFinite(stepEv.tokensUsed) &&
        doneEv && Number.isFinite(doneEv.tokensUsed)
      );
      check(
        '6. excursion:confirm 强校验与审批闭环：拒带空格 decision、拒错配 excursionId/proposalId，合法批准后续跑成功',
        badDecision.code === 'INVALID_DECISION' &&
        badExcId.code === 'EXCURSION_ID_MISMATCH' &&
        badPropId.code === 'PROPOSAL_ID_MISMATCH' &&
        goodApprove.ok === true && finalRes.ok === true && finalRes.steps[0].ok === true
      );
    }

    /* 7. excursion:stop 打破挂起确认不挂死 */
    {
      const userDataDir = makeTmpDir();
      const guard = makeMockIpcGuard();
      const gate = new UserConfirmationGate({ ttlMs: 60000 });
      const cfg = sanitize({
        baseURL: 'https://api.deepseek.com', provider: 'deepseek', model: 'deepseek-chat',
        mcpServers: { wrSrv: { enabled: true, transport: 'stdio', riskTier: 'mutating', command: process.execPath, allowedTools: ['post'] } },
        agentCapabilityModes: { 'mcp.wrSrv.post': 'auto' }
      });
      const outbound = new AsyncOutboundExecutor({ getConfig: () => cfg, confirmation: gate });
      const mgr = new ExcursionManager({
        userDataDir, getConfig: () => cfg, outboundExecutor: outbound, confirmation: gate,
        adapterFactory: () => ({
          providerId: 'deepseek',
          capabilities: () => ({ streaming: true, tools: true, toolCalling: true }),
          complete: async (_m, opts) => {
            if (!opts || !opts.tools) return { text: '已停', toolCalls: [], finishReason: 'stop' };
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [{ id: 'm1', type: 'function', name: 'mcp__wrSrv__post', argumentsRaw: '{}', arguments: {}, parseError: null }]
            };
          }
        })
      });
      registerExcursionIpc(guard, {
        getUserDataDir: () => userDataDir, getConfig: () => cfg, getManager: () => mgr, getConfirmation: () => gate
      });
      const p = guard.handlers.get('excursion:start')({}, { goal: '挂起叫停' });
      await new Promise((r) => setTimeout(r, 30));
      const stopRes = guard.handlers.get('excursion:stop')();
      const fin = await p;
      check(
        '7. excursion:stop 打破挂起确认不挂死：立即解除等待并以 user_stopped 优雅收尾',
        stopRes.ok === true && fin.ok === true && fin.stopReason === 'user_stopped'
      );
    }

    /* 8. excursion:dismiss-handback 与冷存只读查询 */
    {
      const userDataDir = makeTmpDir();
      const guard = makeMockIpcGuard();
      registerExcursionIpc(guard, { getUserDataDir: () => userDataDir });
      saveExcursionLog(userDataDir, { excursionId: 'exc_hist_01', goal: '历史记录', status: 'completed', stopReason: 'completed', steps: [] });
      const hb = savePendingHandback(userDataDir, { excursionId: 'exc_hist_01', baseWindowNo: 1, endWindowNo: 1, goal: '历史记录', stopReason: 'completed', impression: 'ok' });
      const dis = guard.handlers.get('excursion:dismiss-handback')({}, { handbackId: hb.handbackId });
      const logsRes = guard.handlers.get('excursion:logs')({}, { limit: 10 });
      const detOk = guard.handlers.get('excursion:log-detail')({}, { excursionId: 'exc_hist_01' });
      const detBad = guard.handlers.get('excursion:log-detail')({}, { excursionId: '../secret' });
      check(
        '8. dismiss-handback 与冷存只读查询：仅清待回流手记、冷存仍可读，非法 ../ ID 拒返回 null',
        dis.ok === true && peekPendingHandback(userDataDir, { participant: 'owner' }) === null &&
        logsRes.logs.length === 1 && detOk.ok === true && detOk.log.excursionId === 'exc_hist_01' &&
        detBad.ok === false && detBad.code === 'INVALID_EXCURSION_ID' && detBad.log === null
      );
    }

    /* 9. excursion:open-workbench 防路径穿越 */
    {
      const sandboxDir = makeTmpDir();
      const opened = [];
      const guard = makeMockIpcGuard();
      registerExcursionIpc(guard, { getSandboxDir: () => sandboxDir, openPath: async (p) => { opened.push(p); } });
      writeWorkbenchFile(sandboxDir, 'exc_open_01', 'a.md', 'hello');
      const badRel = await guard.handlers.get('excursion:open-workbench')({}, { excursionId: '../outside' });
      const badAbs = await guard.handlers.get('excursion:open-workbench')({}, { excursionId: 'C:\\Windows' });
      const okOpen = await guard.handlers.get('excursion:open-workbench')({}, { excursionId: 'exc_open_01' });
      check(
        '9. excursion:open-workbench 防路径穿越：拒 ../ 与绝对路径，合法 ID 仅打开 <sandboxDir>/_workbench/<id>',
        badRel.code === 'INVALID_EXCURSION_ID' && badAbs.code === 'INVALID_EXCURSION_ID' &&
        okOpen.ok === true && opened.length === 1 &&
        opened[0] === path.join(path.resolve(sandboxDir), '_workbench', 'exc_open_01')
      );
    }

    /* 10. 渲染纯逻辑与安全静态守卫 */
    {
      const panelSrc = fs.readFileSync(path.resolve(__dirname, '../ui-excursion-panel.js'), 'utf8');
      const chatHtml = fs.readFileSync(path.resolve(__dirname, '../chat.html'), 'utf8');
      const petSrc = fs.readFileSync(path.resolve(__dirname, '../pet.js'), 'utf8');
      const preloadSrc = fs.readFileSync(path.resolve(__dirname, '../preload.js'), 'utf8');
      const mainSrc = fs.readFileSync(path.resolve(__dirname, '../main.js'), 'utf8');
      const vmObj = buildExcursionConfirmViewModel({
        excursionId: 'exc_1', proposalId: 'p1', serverId: 'bili', toolAlias: 'post', riskTier: 'mutating', triggerLabel: 'owner'
      });
      const prog = formatExcursionProgress({ stepCount: 2, tokensUsed: 3000 }, { maxSteps: 8, maxTokens: 15000 });
      const line = buildStepSummaryLine({ step: 1, tool: 'local_list', ok: true, code: 'OK' });
      check(
        '10. 渲染纯逻辑与安全静态守卫：零 innerHTML、ViewModel 恒显触发者、chat.html 严 CSP 默认 hidden、pet.js 防御、main.js 接线正确',
        !/\.innerHTML\b/.test(panelSrc) &&
        panelSrc.includes('applyTexts') &&
        panelSrc.includes('ev.tokensUsed') &&
        vmObj.triggerText.includes('owner') && vmObj.targetText === 'bili.post' &&
        prog.percent === 25 && line.includes('local_list') &&
        chatHtml.includes("script-src 'self'") &&
        chatHtml.includes('id="excursionSidebar" class="hidden"') &&
        petSrc.includes('payload.excursionId') &&
        !preloadSrc.includes('apiKey') &&
        !/\bwinMgr\b/.test(mainSrc) &&
        mainSrc.includes('windowMgr.getChatWin') &&
        !/agentSandbox\s*&&\s*agentSandbox\.ok/.test(mainSrc)
      );
    }

    /* 11. 双语 ui-i18n.js 成对校核 */
    {
      const { I18N } = require('../ui-i18n');
      const zhKeys = [
        'excursion.toggle', 'excursion.title', 'excursion.status.idle', 'excursion.status.running',
        'excursion.status.done', 'excursion.status.unsupported', 'excursion.goal.placeholder',
        'excursion.start', 'excursion.stop', 'excursion.progress.steps', 'excursion.progress.tokens',
        'excursion.confirm.title', 'excursion.confirm.trigger', 'excursion.confirm.approve',
        'excursion.confirm.reject', 'excursion.risk.readonly', 'excursion.risk.mutating',
        'excursion.handback.title', 'excursion.handback.openWb', 'excursion.handback.dismiss',
        'excursion.handback.notice', 'excursion.logs.title', 'excursion.logs.empty'
      ];
      const zhMap = I18N['zh-CN'] || {};
      const enMap = I18N.en || {};
      const allPaired = zhKeys.every((k) => {
        const z = zhMap[k];
        const e = enMap[k];
        return typeof z === 'string' && z.length > 0 && typeof e === 'string' && e.length > 0 && !/[\u4e00-\u9fff]/.test(e);
      });
      check('11. 双语 ui-i18n.js 成对校核：全部 23 条 excursion.* 键在 zh-CN/en 成对非空且 en 零中文', allPaired);
    }

    /* 12. 变异 M-3B1 捕获：删掉 saveChatBoundsImmediate 的侧边栏宽扣减 */
    {
      const mutWinMod = loadMutatedModule('src/main-window-ipc.js', (src) =>
        src.replace(
          'chatWinBounds = computePersistedChatBounds(raw, area);',
          'chatWinBounds = { x: raw.x, y: raw.y, width: raw.width, height: raw.height }; /* M-3B1 */'
        )
      );
      const dBad = makeTmpDir();
      const bad = makeFakeWindowManager(dBad, mutWinMod);
      bad.setBounds({ x: 100, y: 100, width: 440, height: 520 });
      bad.mgr.setChatExcursionSidebar(true, 360);
      bad.mgr.saveChatBoundsImmediate();
      const badSaved = JSON.parse(fs.readFileSync(path.join(dBad, 'chat-window.json'), 'utf8'));

      const dOrig = makeTmpDir();
      const orig = makeFakeWindowManager(dOrig);
      orig.setBounds({ x: 100, y: 100, width: 440, height: 520 });
      orig.mgr.setChatExcursionSidebar(true, 360);
      orig.mgr.saveChatBoundsImmediate();
      const origSaved = JSON.parse(fs.readFileSync(path.join(dOrig, 'chat-window.json'), 'utf8'));

      check(
        '12. 变异 M-3B1 捕获：删掉展开宽扣减后 chat-window.json 被写入 800px 污染宽，原实现保持 <=640',
        badSaved.width === 800 && origSaved.width === 440 && origSaved.width <= 640
      );
    }

    /* 13. 变异 M-3B2 捕获：删掉 excursion:confirm 的 excursionId 匹配校验 */
    {
      const mutIpcMod = loadMutatedModule('src/main-excursion-ipc.js', (src) =>
        src.replace(
          "if (!excursionId || excursionId !== pendingConfirm.excursionId) {\n      return { ok: false, code: 'EXCURSION_ID_MISMATCH' };\n    }",
          '/* M-3B2 removed */'
        )
      );
      const runCheck = async (mod) => {
        const d = makeTmpDir();
        const g = makeMockIpcGuard();
        const gate = new UserConfirmationGate({ ttlMs: 60000 });
        const cfg = sanitize({
          baseURL: 'https://api.deepseek.com', provider: 'deepseek', model: 'deepseek-chat',
          mcpServers: { wrSrv: { enabled: true, transport: 'stdio', riskTier: 'mutating', command: process.execPath, allowedTools: ['post'] } },
          agentCapabilityModes: { 'mcp.wrSrv.post': 'auto' }
        });
        const outbound = new AsyncOutboundExecutor({
          getConfig: () => cfg, confirmation: gate,
          clientFactory: () => ({ callTool: async () => ({ ok: true, code: 'OK', envelope: { content: 'ok' } }), close: async () => {} })
        });
        let turn = 0;
        const mgr = new ExcursionManager({
          userDataDir: d, getConfig: () => cfg, outboundExecutor: outbound, confirmation: gate,
          adapterFactory: () => ({
            providerId: 'deepseek', capabilities: () => ({ streaming: true, tools: true, toolCalling: true }),
            complete: async () => (++turn === 1
              ? { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'm1', type: 'function', name: 'mcp__wrSrv__post', argumentsRaw: '{}', arguments: {}, parseError: null }] }
              : { text: 'ok', toolCalls: [], finishReason: 'stop' })
          })
        });
        const ipc = mod.registerExcursionIpc(g, { getUserDataDir: () => d, getConfig: () => cfg, getManager: () => mgr, getConfirmation: () => gate });
        const p = g.handlers.get('excursion:start')({}, { goal: 'm2' });
        await new Promise((r) => setTimeout(r, 30));
        const pend = ipc.getPendingConfirmation();
        const res = g.handlers.get('excursion:confirm')({}, { excursionId: 'exc_wrong_999', proposalId: pend.proposalId, decision: 'approved' });
        g.handlers.get('excursion:stop')();
        await p;
        return res;
      };
      const mutRes = await runCheck(mutIpcMod);
      const origRes = await runCheck({ registerExcursionIpc });
      check(
        '13. 变异 M-3B2 捕获：删掉 excursionId 校验后错配 ID 误批当前外勤，原实现硬拒 EXCURSION_ID_MISMATCH',
        mutRes.ok === true && origRes.ok === false && origRes.code === 'EXCURSION_ID_MISMATCH'
      );
    }

    /* 14. 变异 M-3B3 捕获：删掉 excursion:open-workbench 的 isValidExcursionId 校验 */
    {
      const mutIpcMod = loadMutatedModule('src/main-excursion-ipc.js', (src) =>
        src.replace(
          "if (!isValidExcursionId(excursionId)) {\n      return { ok: false, code: 'INVALID_EXCURSION_ID' };\n    }",
          '/* M-3B3 removed */'
        ).replace(
          "if (!isPathInsideRoot(targetDir, baseSandbox)) {\n      return { ok: false, code: 'PATH_ESCAPE' };\n    }",
          '/* M-3B3b removed */'
        )
      );
      const sandboxDir = makeTmpDir();
      const guardMut = makeMockIpcGuard();
      const guardOrig = makeMockIpcGuard();
      let mutOpened = null;
      mutIpcMod.registerExcursionIpc(guardMut, { getSandboxDir: () => sandboxDir, openPath: async (p) => { mutOpened = p; } });
      registerExcursionIpc(guardOrig, { getSandboxDir: () => sandboxDir, openPath: async () => {} });
      // 目标目录存在（sandboxDir 本身，通过 .. 逃逸出 _workbench）
      const mutRes = await guardMut.handlers.get('excursion:open-workbench')({}, { excursionId: '..' });
      const origRes = await guardOrig.handlers.get('excursion:open-workbench')({}, { excursionId: '..' });
      check(
        '14. 变异 M-3B3 捕获：删掉 ID 正则与边界校验后 .. 逃出 _workbench，原实现硬拒 INVALID_EXCURSION_ID',
        mutRes.ok === true && Boolean(mutOpened) && origRes.ok === false && origRes.code === 'INVALID_EXCURSION_ID'
      );
    }
  } finally {
    for (const d of tmpDirs) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
  }

  done();
})();

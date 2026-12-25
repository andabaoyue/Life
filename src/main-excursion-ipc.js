/**
 * src/main-excursion-ipc.js — v3.x Phase 3B 外勤工作台 IPC 路由与独占确认通道
 *
 * 安全红线：
 *   1. 全部 8 条通道统一经 ipcGuard.handle 注册（零裸 ipcMain）；
 *   2. 外勤事件与确认请求独占推送至 chatWin（绝不向 index.html / mainWin 发送）；
 *   3. excursion:confirm 严格校验 decision === 'approved' | 'rejected' 与 excursionId / proposalId 精确匹配；
 *   4. excursion:open-workbench 仅接受经 EXCURSION_ID_RE 校验的 excursionId，绝不接受渲染端路径。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const {
  isValidExcursionId,
  listExcursionLogs,
  readExcursionLog,
  listExcursionSessions,
  peekPendingHandback,
  ackPendingHandback
} = require('./excursion-session');
const { listDecisions, updateDecisionStatus } = require('./excursion-ledger');
const { listHandoffRecords } = require('./excursion-handoff');
const { resolveToolCallingCapability } = require('./provider-adapter');
const { providerFor } = require('./provider-policy');
const { sanitizeMcpServers } = require('./mcp-client');
const { isPathInsideRoot } = require('./agent-executor');

function safeObj(v) {
  return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
}

function registerExcursionIpc(ipcGuard, deps = {}) {
  if (!ipcGuard || typeof ipcGuard.handle !== 'function') return null;

  const {
    getUserDataDir,
    getSandboxDir,
    getConfig,
    getManager,
    getConfirmation,
    getChatWin,
    openPath
  } = deps;

  let pendingConfirm = null;

  function sendToChatWin(channel, payload) {
    try {
      const cw = typeof getChatWin === 'function' ? getChatWin() : null;
      if (cw && (!cw.isDestroyed || !cw.isDestroyed()) && cw.webContents && typeof cw.webContents.send === 'function') {
        cw.webContents.send(channel, payload);
        return true;
      }
    } catch {}
    return false;
  }

  function forwardExcursionEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    sendToChatWin('excursion:event', ev);
  }

  function resolveToolCallingStatus(cfg) {
    const providerId = (cfg && cfg.provider) || providerFor(cfg && cfg.baseURL);
    const supported = resolveToolCallingCapability({ providerId, cfg });
    return {
      supported,
      providerId,
      unsupportedReason: supported ? null : 'TOOL_CALLING_UNSUPPORTED'
    };
  }

  // 1. 只读状态查询（绝不泄露 apiKey 或宿主机绝对路径）
  ipcGuard.handle('excursion:status', () => {
    const cfg = (typeof getConfig === 'function' ? getConfig() : {}) || {};
    const userDataDir = typeof getUserDataDir === 'function' ? getUserDataDir() : null;
    const mgr = typeof getManager === 'function' ? getManager() : null;
    const cap = resolveToolCallingStatus(cfg);
    const mountsCount = Array.isArray(cfg.localReadOnlyMounts) ? cfg.localReadOnlyMounts.length : 0;
    const mcpMap = sanitizeMcpServers(cfg.mcpServers);
    const mcpServersCount = Object.values(mcpMap).filter((s) => s && s.enabled === true).length;
    const pendingHandback = userDataDir
      ? peekPendingHandback(userDataDir, { participant: 'owner' })
      : null;
    const pausedSessionsCount = userDataDir
      ? listExcursionSessions(userDataDir, 50).filter((s) => s && s.status === 'paused').length
      : 0;
    const decisionsCount = userDataDir
      ? listDecisions(userDataDir, { status: 'active', limit: 100 }).length
      : 0;
    return {
      ok: true,
      supported: cap.supported,
      unsupportedReason: cap.unsupportedReason,
      hardStopMode: cfg.excursionHardStopMode === 'finalize' ? 'finalize' : 'pause',
      active: mgr && typeof mgr.getActiveState === 'function' ? mgr.getActiveState() : null,
      limits: {
        maxTokens: cfg.excursionMaxTokens || 15000,
        maxSteps: cfg.excursionMaxSteps || 8,
        maxWallClockMs: cfg.excursionMaxWallClockMs || 180000
      },
      pendingHandback,
      pausedSessionsCount,
      decisionsCount,
      mountsCount,
      mcpServersCount
    };
  });

  function bindManagerEventForwarder(mgr) {
    if (!mgr) return;
    if (mgr._excursionIpcForwarderBound === forwardExcursionEvent) return;
    const prevOnEvent = mgr.onEvent;
    const wrapped = (ev) => {
      forwardExcursionEvent(ev);
      if (typeof prevOnEvent === 'function' && prevOnEvent !== forwardExcursionEvent && prevOnEvent !== wrapped) {
        try { prevOnEvent(ev); } catch {}
      }
    };
    mgr.onEvent = wrapped;
    mgr._excursionIpcForwarderBound = forwardExcursionEvent;
  }

  function makeConfirmationBridge() {
    return (confirmReq, signal) => new Promise((resolve) => {
      const cleanup = () => {
        if (pendingConfirm && pendingConfirm.proposalId === confirmReq.proposalId) {
          pendingConfirm = null;
        }
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
        }
      };
      const finish = (decision) => {
        cleanup();
        resolve(decision);
      };
      const onAbort = () => finish('aborted');
      pendingConfirm = {
        kind: confirmReq.kind || 'mcp',
        excursionId: confirmReq.excursionId,
        proposalId: confirmReq.proposalId,
        resolve: finish
      };
      if (signal && signal.aborted) {
        finish('aborted');
        return;
      }
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  // 2. 启动单场外勤（仅显式点击触发）
  ipcGuard.handle('excursion:start', async (_e, rawPayload = {}) => {
    const p = safeObj(rawPayload);
    const goal = typeof p.goal === 'string' ? p.goal.trim() : '';
    if (!goal) return { ok: false, code: 'GOAL_REQUIRED' };
    const cfg = (typeof getConfig === 'function' ? getConfig() : {}) || {};
    const cap = resolveToolCallingStatus(cfg);
    if (!cap.supported) return { ok: false, code: 'TOOL_CALLING_UNSUPPORTED' };
    const mgr = typeof getManager === 'function' ? getManager() : null;
    if (!mgr || typeof mgr.runExcursion !== 'function') {
      return { ok: false, code: 'EXCURSION_UNAVAILABLE' };
    }
    bindManagerEventForwarder(mgr);
    return mgr.runExcursion({
      goal,
      requestConfirmation: makeConfirmationBridge()
    });
  });

  // 3. 立即叫停当前外勤（自动打破挂起确认不挂死）
  ipcGuard.handle('excursion:stop', () => {
    const mgr = typeof getManager === 'function' ? getManager() : null;
    if (pendingConfirm && typeof pendingConfirm.resolve === 'function') {
      pendingConfirm.resolve('aborted');
      pendingConfirm = null;
    }
    const stopped = Boolean(mgr && typeof mgr.stop === 'function' && mgr.stop());
    return { ok: true, stopped };
  });

  // 4. 审批外勤内嵌确认卡片（严格校验 decision 与 excursionId/proposalId 匹配）
  ipcGuard.handle('excursion:confirm', (_e, rawPayload = {}) => {
    const p = safeObj(rawPayload);
    const decision = p.decision;
    if (decision !== 'approved' && decision !== 'rejected') {
      return { ok: false, code: 'INVALID_DECISION' };
    }
    if (!pendingConfirm) {
      return { ok: false, code: 'NO_PENDING_CONFIRMATION' };
    }
    const excursionId = typeof p.excursionId === 'string' ? p.excursionId.trim() : '';
    const proposalId = typeof p.proposalId === 'string' ? p.proposalId.trim() : '';
    if (!excursionId || excursionId !== pendingConfirm.excursionId) {
      return { ok: false, code: 'EXCURSION_ID_MISMATCH' };
    }
    if (!proposalId || proposalId !== pendingConfirm.proposalId) {
      return { ok: false, code: 'PROPOSAL_ID_MISMATCH' };
    }
    const gate = typeof getConfirmation === 'function' ? getConfirmation() : null;
    if (gate && typeof gate.confirm === 'function' && (!pendingConfirm.kind || pendingConfirm.kind === 'mcp')) {
      const cRes = gate.confirm(proposalId, decision);
      if (!cRes || cRes.ok !== true) {
        return { ok: false, code: (cRes && cRes.code) || 'CONFIRM_FAILED' };
      }
    }
    const resolver = pendingConfirm.resolve;
    pendingConfirm = null;
    resolver(decision);
    return { ok: true, excursionId, proposalId, decision };
  });

  // 5. 只读列举冷存档案
  ipcGuard.handle('excursion:logs', (_e, rawPayload = {}) => {
    const p = safeObj(rawPayload);
    const userDataDir = typeof getUserDataDir === 'function' ? getUserDataDir() : null;
    const limit = Number.isFinite(p.limit) ? p.limit : 20;
    return { ok: true, logs: listExcursionLogs(userDataDir, limit) };
  });

  // 6. 只读查单场档案（严格校核 EXCURSION_ID_RE）
  ipcGuard.handle('excursion:log-detail', (_e, rawPayload = {}) => {
    const p = safeObj(rawPayload);
    const excursionId = typeof p.excursionId === 'string' ? p.excursionId.trim() : '';
    if (!isValidExcursionId(excursionId)) {
      return { ok: false, code: 'INVALID_EXCURSION_ID', log: null };
    }
    const userDataDir = typeof getUserDataDir === 'function' ? getUserDataDir() : null;
    const log = readExcursionLog(userDataDir, excursionId);
    return { ok: Boolean(log), code: log ? 'OK' : 'NOT_FOUND', log };
  });

  // 7. 仅留档不打扰（消费待回流手记，保留 excursion-logs/ 冷存）
  ipcGuard.handle('excursion:dismiss-handback', (_e, rawPayload = {}) => {
    const p = safeObj(rawPayload);
    const handbackId = typeof p.handbackId === 'string' ? p.handbackId.trim() : '';
    if (!handbackId) return { ok: false, code: 'HANDBACK_ID_REQUIRED' };
    const userDataDir = typeof getUserDataDir === 'function' ? getUserDataDir() : null;
    const dismissed = ackPendingHandback(userDataDir, handbackId);
    return { ok: dismissed, code: dismissed ? 'OK' : 'NOT_FOUND' };
  });

  // 8. 打开本次暂存目录（绝不接受渲染端路径，仅认合法 excursionId）
  ipcGuard.handle('excursion:open-workbench', async (_e, rawPayload = {}) => {
    const p = safeObj(rawPayload);
    const excursionId = typeof p.excursionId === 'string' ? p.excursionId.trim() : '';
    if (!isValidExcursionId(excursionId)) {
      return { ok: false, code: 'INVALID_EXCURSION_ID' };
    }
    const sandboxDir = typeof getSandboxDir === 'function' ? getSandboxDir() : null;
    if (!sandboxDir || typeof sandboxDir !== 'string') {
      return { ok: false, code: 'SANDBOX_UNAVAILABLE' };
    }
    const baseSandbox = path.resolve(sandboxDir);
    const targetDir = path.join(baseSandbox, '_workbench', excursionId);
    if (!isPathInsideRoot(targetDir, baseSandbox)) {
      return { ok: false, code: 'PATH_ESCAPE' };
    }
    if (!fs.existsSync(targetDir)) {
      return { ok: false, code: 'WORKBENCH_NOT_FOUND' };
    }
    if (typeof openPath === 'function') {
      await openPath(targetDir);
    }
    return { ok: true, code: 'OK', excursionId };
  });

  // 9. 软暂停当前外勤并保留完整磁盘检查点（不结案、不丢进度）
  ipcGuard.handle('excursion:pause', () => {
    const mgr = typeof getManager === 'function' ? getManager() : null;
    if (pendingConfirm && typeof pendingConfirm.resolve === 'function') {
      pendingConfirm.resolve('aborted');
      pendingConfirm = null;
    }
    const paused = Boolean(mgr && typeof mgr.pause === 'function' && mgr.pause());
    return { ok: true, paused };
  });

  // 10. 从磁盘检查点断点续跑（支持冷恢复压缩与尾部 user 插话纠偏）
  ipcGuard.handle('excursion:resume', async (_e, rawPayload = {}) => {
    const p = safeObj(rawPayload);
    const excursionId = typeof p.excursionId === 'string' ? p.excursionId.trim() : '';
    if (!isValidExcursionId(excursionId)) {
      return { ok: false, code: 'INVALID_EXCURSION_ID' };
    }
    const cfg = (typeof getConfig === 'function' ? getConfig() : {}) || {};
    const cap = resolveToolCallingStatus(cfg);
    if (!cap.supported) return { ok: false, code: 'TOOL_CALLING_UNSUPPORTED' };
    const mgr = typeof getManager === 'function' ? getManager() : null;
    if (!mgr || typeof mgr.resumeExcursion !== 'function') {
      return { ok: false, code: 'EXCURSION_UNAVAILABLE' };
    }
    bindManagerEventForwarder(mgr);
    const steeringText = typeof p.steeringText === 'string' ? p.steeringText : '';
    const compactBeforeResume = Boolean(p.compactBeforeResume);
    return mgr.resumeExcursion({
      excursionId,
      steeringText,
      compactBeforeResume,
      requestConfirmation: makeConfirmationBridge()
    });
  });

  // 10b. 对暂停会话手动执行里程碑式 Epoch Compaction 并落盘
  ipcGuard.handle('excursion:compact', async (_e, rawPayload = {}) => {
    const p = safeObj(rawPayload);
    const excursionId = typeof p.excursionId === 'string' ? p.excursionId.trim() : '';
    if (!isValidExcursionId(excursionId)) {
      return { ok: false, code: 'INVALID_EXCURSION_ID' };
    }
    const mgr = typeof getManager === 'function' ? getManager() : null;
    if (!mgr || typeof mgr.compactSession !== 'function') {
      return { ok: false, code: 'EXCURSION_UNAVAILABLE' };
    }
    bindManagerEventForwarder(mgr);
    return mgr.compactSession({ excursionId });
  });

  // 11. 对已暂停会话执行显式主动结案并回流手记
  ipcGuard.handle('excursion:finalize', async (_e, rawPayload = {}) => {
    const p = safeObj(rawPayload);
    const excursionId = typeof p.excursionId === 'string' ? p.excursionId.trim() : '';
    if (!isValidExcursionId(excursionId)) {
      return { ok: false, code: 'INVALID_EXCURSION_ID' };
    }
    const mgr = typeof getManager === 'function' ? getManager() : null;
    if (!mgr || typeof mgr.finalizeExcursion !== 'function') {
      return { ok: false, code: 'EXCURSION_UNAVAILABLE' };
    }
    bindManagerEventForwarder(mgr);
    return mgr.finalizeExcursion({ excursionId });
  });

  // 12. 只读列举可续跑/历史会话检查点摘要
  ipcGuard.handle('excursion:sessions', (_e, rawPayload = {}) => {
    const p = safeObj(rawPayload);
    const userDataDir = typeof getUserDataDir === 'function' ? getUserDataDir() : null;
    const limit = Number.isFinite(p.limit) ? p.limit : 20;
    return { ok: true, sessions: listExcursionSessions(userDataDir, limit) };
  });

  // 13. 只读列举 Layer 2 决策账本（支持 status 与 query 过滤）
  ipcGuard.handle('excursion:decisions', (_e, rawPayload = {}) => {
    const p = safeObj(rawPayload);
    const userDataDir = typeof getUserDataDir === 'function' ? getUserDataDir() : null;
    return {
      ok: true,
      decisions: listDecisions(userDataDir, {
        status: typeof p.status === 'string' ? p.status : undefined,
        query: typeof p.query === 'string' ? p.query : undefined,
        limit: Number.isFinite(p.limit) ? p.limit : 20
      })
    };
  });

  // 14. 显式流转决策账本状态（active / superseded / archived）
  ipcGuard.handle('excursion:decision-status', (_e, rawPayload = {}) => {
    const p = safeObj(rawPayload);
    const userDataDir = typeof getUserDataDir === 'function' ? getUserDataDir() : null;
    return updateDecisionStatus(userDataDir, p.excursionId, p.status, {
      supersededBy: typeof p.supersededBy === 'string' ? p.supersededBy : undefined
    });
  });

  // 15. 只读列举已批准的多 Agent 交接包记录
  ipcGuard.handle('excursion:handoffs', (_e, rawPayload = {}) => {
    const p = safeObj(rawPayload);
    const userDataDir = typeof getUserDataDir === 'function' ? getUserDataDir() : null;
    const limit = Number.isFinite(p.limit) ? p.limit : 20;
    return { ok: true, handoffs: listHandoffRecords(userDataDir, limit) };
  });

  return {
    forwardExcursionEvent,
    getPendingConfirmation: () => pendingConfirm ? {
      excursionId: pendingConfirm.excursionId,
      proposalId: pendingConfirm.proposalId
    } : null
  };
}

module.exports = { registerExcursionIpc };

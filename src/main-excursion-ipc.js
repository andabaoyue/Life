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
  peekPendingHandback,
  ackPendingHandback
} = require('./excursion-session');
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
    return {
      ok: true,
      supported: cap.supported,
      unsupportedReason: cap.unsupportedReason,
      active: mgr && typeof mgr.getActiveState === 'function' ? mgr.getActiveState() : null,
      limits: {
        maxTokens: cfg.excursionMaxTokens || 15000,
        maxSteps: cfg.excursionMaxSteps || 8,
        maxWallClockMs: cfg.excursionMaxWallClockMs || 180000
      },
      pendingHandback,
      mountsCount,
      mcpServersCount
    };
  });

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
    const prevOnEvent = mgr.onEvent;
    mgr.onEvent = (ev) => {
      forwardExcursionEvent(ev);
      if (typeof prevOnEvent === 'function' && prevOnEvent !== forwardExcursionEvent) {
        try { prevOnEvent(ev); } catch {}
      }
    };
    return mgr.runExcursion({
      goal,
      requestConfirmation: (confirmReq, signal) => new Promise((resolve) => {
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
      })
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
    if (gate && typeof gate.confirm === 'function') {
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

  return {
    forwardExcursionEvent,
    getPendingConfirmation: () => pendingConfirm ? {
      excursionId: pendingConfirm.excursionId,
      proposalId: pendingConfirm.proposalId
    } : null
  };
}

module.exports = { registerExcursionIpc };

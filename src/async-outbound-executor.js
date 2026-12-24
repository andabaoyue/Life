/**
 * src/async-outbound-executor.js — v3.x Phase 2C 独立异步出站执行通道
 *
 * 定位：平行于同步文件事务执行器（src/agent-executor.js），专责受控 MCP 工具调用。
 * 绝不污染 EXECUTABLE_CAPABILITIES / ALLOWED_WRITE_EXTENSIONS / PermissionPolicy._scopeAllowed。
 *
 * 五重安全锁（全部先于任何子进程/网络 I/O）：
 *   1. 能力模式三档（off / observe / auto，默认 observe）；
 *   2. 确认闸门（mutating 或 visitorTriggered 或 provCheck.forceConfirm 强制经 UserConfirmationGate）；
 *   3. 预算熔断（ExecutionBudget）；
 *   4. 污点传播 + v3.1 源监控联动（obs:mcp:<serverId> + excursion_external）；
 *   5. 脱敏元数据审计（绝不落盘 args 原文与 envelope.content 正文）。
 */

'use strict';

const { getCapabilityMode } = require('./config');
const {
  CONFIG_CAP_KEY_RE,
  sanitizeMcpServers,
  createMcpClient
} = require('./mcp-client');
const {
  normalizeTurnProvenance,
  evaluateProvenanceConfirmation
} = require('./turn-provenance');

const MAX_MCP_ARGS_BYTES = 16 * 1024;
const MAX_MCP_ARGS_DEPTH = 6;
const DANGEROUS_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 递归校验 MCP 调用参数（纯 JSON 对象、深度 <= 6、无原型污染键、无非有限数字、<= 16KB）。
 */
function validateMcpArgs(args) {
  if (args === undefined || args === null) {
    return { ok: true, value: {} };
  }
  if (!isPlainObject(args)) {
    return { ok: false, code: 'INVALID_MCP_ARGS_TYPE' };
  }

  const seen = new WeakSet();
  function walk(val, depth) {
    if (depth > MAX_MCP_ARGS_DEPTH) return 'MCP_ARGS_TOO_DEEP';
    if (val === null || typeof val === 'string' || typeof val === 'boolean') return null;
    if (typeof val === 'number') {
      return Number.isFinite(val) ? null : 'MCP_ARGS_NON_FINITE_NUMBER';
    }
    if (typeof val !== 'object') return 'MCP_ARGS_UNSUPPORTED_TYPE';
    if (seen.has(val)) return 'MCP_ARGS_CYCLE';
    seen.add(val);
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i++) {
        const err = walk(val[i], depth + 1);
        if (err) return err;
      }
      return null;
    }
    if (Object.prototype.hasOwnProperty.call(val, '__proto__')) return 'MCP_ARGS_PROTO_KEY';
    for (const k of Object.keys(val)) {
      if (DANGEROUS_PROTO_KEYS.has(k)) return 'MCP_ARGS_PROTO_KEY';
      const err = walk(val[k], depth + 1);
      if (err) return err;
    }
    return null;
  }

  const walkErr = walk(args, 0);
  if (walkErr) return { ok: false, code: walkErr };

  let serialized;
  try {
    serialized = JSON.stringify(args);
  } catch {
    return { ok: false, code: 'MCP_ARGS_NOT_SERIALIZABLE' };
  }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_MCP_ARGS_BYTES) {
    return { ok: false, code: 'MCP_ARGS_TOO_LARGE' };
  }
  return { ok: true, value: JSON.parse(serialized) };
}

/**
 * 污点单调升级：将当前轮 turnProvenance 标记为含未核验外部观测并追加 obs:mcp:<serverId>。
 */
function taintTurnProvenanceWithMcp(baseProvenance, serverId) {
  const base = normalizeTurnProvenance(baseProvenance);
  const sid = String(serverId || 'unknown').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16) || 'unknown';
  const existing = Array.isArray(base.sources) ? base.sources.slice() : [];
  existing.push(`obs:mcp:${sid}`);
  return normalizeTurnProvenance({
    ownerDirect: base.ownerDirect,
    visitorTriggered: base.visitorTriggered,
    untrustedObservation: true,
    visitorName: base.visitorName,
    sources: existing
  });
}

function buildTriggerLabel(normProv) {
  if (normProv.visitorTriggered === true) {
    return `visitor:${normProv.visitorName || 'unknown'}`;
  }
  if (normProv.ownerDirect === true) return 'owner';
  return 'system';
}

class AsyncOutboundExecutor {
  /**
   * @param {object} opts
   * @param {() => object} opts.getConfig  返回最新清洗配置的回调
   * @param {(server: object) => object} [opts.clientFactory] 可注入 mock client 工厂
   * @param {object} [opts.budget]        ExecutionBudget 实例
   * @param {object} [opts.confirmation]  UserConfirmationGate 实例
   * @param {object|Function} [opts.auditLog] AuditLog 实例或审计函数
   */
  constructor(opts = {}) {
    this.getConfig = typeof opts.getConfig === 'function' ? opts.getConfig : () => ({});
    this.clientFactory = typeof opts.clientFactory === 'function'
      ? opts.clientFactory
      : (server) => createMcpClient(server);
    this.budget = opts.budget || null;
    this.confirmation = opts.confirmation || null;
    this.auditLog = opts.auditLog || null;
    this.proposalResolver = typeof opts.proposalResolver === 'function' ? opts.proposalResolver : null;
    this._consumedProposals = new Set();
    this._pendingProposals = new Map();
  }

  /**
   * 登记待确认提案与目标 (serverId, toolAlias) 的绑定，防跨工具冒用授权。
   */
  registerProposal(proposalId, target = {}) {
    const id = typeof proposalId === 'string' ? proposalId.trim() : '';
    if (!id) return false;
    if (this._pendingProposals.size >= 500) {
      const oldest = this._pendingProposals.keys().next().value;
      if (oldest !== undefined) this._pendingProposals.delete(oldest);
    }
    this._pendingProposals.set(id, {
      serverId: String(target.serverId || '').trim(),
      toolAlias: String(target.toolAlias || '').trim()
    });
    return true;
  }

  _markProposalConsumed(proposalId) {
    if (this._consumedProposals.size >= 500) {
      const oldest = this._consumedProposals.values().next().value;
      if (oldest !== undefined) this._consumedProposals.delete(oldest);
    }
    this._consumedProposals.add(proposalId);
    this._pendingProposals.delete(proposalId);
  }

  _emitAudit(meta) {
    if (!this.auditLog) return;
    // 铁律：只落元数据，绝不写入 args 原文或 envelope.content 正文
    const safeEvent = {
      capability: String(meta.capability || ''),
      serverId: String(meta.serverId || ''),
      toolAlias: String(meta.toolAlias || ''),
      riskTier: String(meta.riskTier || 'mutating'),
      triggerLabel: String(meta.triggerLabel || 'unknown'),
      visitorTriggered: Boolean(meta.visitorTriggered),
      mode: String(meta.mode || 'observe'),
      ok: Boolean(meta.ok),
      code: String(meta.code || ''),
      durationMs: Number.isFinite(meta.durationMs) ? meta.durationMs : 0
    };
    try {
      if (typeof this.auditLog === 'function') this.auditLog(safeEvent);
      else if (typeof this.auditLog.append === 'function') this.auditLog.append(safeEvent);
    } catch {}
  }

  async executeMcpTool(req = {}) {
    const startedAt = Date.now();
    const safeReq = isPlainObject(req) ? req : {};

    // 红线：绝不接受调用方动态传入 command / url / env（静态宿主配置是唯一真源）
    if (safeReq.command !== undefined || safeReq.url !== undefined || safeReq.env !== undefined) {
      return { ok: false, code: 'DYNAMIC_HOST_CONFIG_FORBIDDEN' };
    }

    const serverId = typeof safeReq.serverId === 'string' ? safeReq.serverId.trim() : '';
    const toolAlias = typeof safeReq.toolAlias === 'string' ? safeReq.toolAlias.trim() : '';
    const cfg = this.getConfig() || {};
    const servers = sanitizeMcpServers(cfg.mcpServers);
    const server = serverId && Object.prototype.hasOwnProperty.call(servers, serverId) ? servers[serverId] : null;

    if (!server || server.enabled !== true) {
      return { ok: false, code: 'MCP_SERVER_DISABLED', serverId, toolAlias };
    }

    const allowedEntry = server.allowedTools.find((t) => t.alias === toolAlias);
    if (!allowedEntry) {
      return { ok: false, code: 'MCP_TOOL_NOT_ALLOWED', serverId, toolAlias };
    }

    const capName = `mcp.${serverId}.${toolAlias}`;
    if (capName.length > 41 || !CONFIG_CAP_KEY_RE.test(capName)) {
      return { ok: false, code: 'INVALID_MCP_CAPABILITY', capability: capName, serverId, toolAlias };
    }

    const argsCheck = validateMcpArgs(safeReq.args);
    if (!argsCheck.ok) {
      return { ok: false, code: argsCheck.code, capability: capName, serverId, toolAlias };
    }

    const normProv = normalizeTurnProvenance(safeReq.turnProvenance);
    const triggerLabel = buildTriggerLabel(normProv);

    // 锁 1：能力模式三档（未显式配置默认 'observe'）
    const mode = getCapabilityMode(cfg, capName);
    if (mode === 'off') {
      this._emitAudit({
        capability: capName, serverId, toolAlias, riskTier: server.riskTier,
        triggerLabel, visitorTriggered: normProv.visitorTriggered,
        mode, ok: false, code: 'CAPABILITY_OFF', durationMs: Date.now() - startedAt
      });
      return { ok: false, code: 'CAPABILITY_OFF', capability: capName, serverId, toolAlias };
    }
    if (mode === 'observe') {
      this._emitAudit({
        capability: capName, serverId, toolAlias, riskTier: server.riskTier,
        triggerLabel, visitorTriggered: normProv.visitorTriggered,
        mode, ok: false, code: 'OBSERVE_MODE_INTERCEPTED', durationMs: Date.now() - startedAt
      });
      return {
        ok: false,
        observed: true,
        code: 'OBSERVE_MODE_INTERCEPTED',
        capability: capName,
        serverId,
        toolAlias,
        riskTier: server.riskTier
      };
    }

    // 锁 2：确认闸门（mutating 或 visitorTriggered 或 provCheck.forceConfirm 强制确认）
    const dangerLevel = server.riskTier === 'readonly' ? 'low' : 'high';
    const provCheck = evaluateProvenanceConfirmation(normProv, dangerLevel);
    const needsConfirm = Boolean(
      server.riskTier === 'mutating' ||
      normProv.visitorTriggered === true ||
      provCheck.forceConfirm === true
    );
    if (needsConfirm) {
      if (!this.confirmation || typeof this.confirmation.isExecutionAllowed !== 'function') {
        this._emitAudit({
          capability: capName, serverId, toolAlias, riskTier: server.riskTier,
          triggerLabel, visitorTriggered: normProv.visitorTriggered,
          mode, ok: false, code: 'CONFIRMATION_REQUIRED', durationMs: Date.now() - startedAt
        });
        return {
          ok: false,
          code: 'CONFIRMATION_REQUIRED',
          requiresConfirm: true,
          triggerLabel,
          serverId,
          toolAlias,
          riskTier: server.riskTier,
          reason: 'CONFIRMATION_GATE_MISSING'
        };
      }
      const proposalId = typeof safeReq.proposalId === 'string' ? safeReq.proposalId.trim() : '';
      if (proposalId && this._consumedProposals.has(proposalId)) {
        this._emitAudit({
          capability: capName, serverId, toolAlias, riskTier: server.riskTier,
          triggerLabel, visitorTriggered: normProv.visitorTriggered,
          mode, ok: false, code: 'CONFIRMATION_REQUIRED', durationMs: Date.now() - startedAt
        });
        return {
          ok: false,
          code: 'CONFIRMATION_REQUIRED',
          requiresConfirm: true,
          triggerLabel,
          serverId,
          toolAlias,
          riskTier: server.riskTier,
          reason: 'PROPOSAL_ALREADY_CONSUMED'
        };
      }
      const gateRes = proposalId
        ? this.confirmation.isExecutionAllowed(proposalId, safeReq.nowMs)
        : { allowed: false, reason: 'PROPOSAL_ID_REQUIRED' };
      if (!gateRes || gateRes.allowed !== true) {
        this._emitAudit({
          capability: capName, serverId, toolAlias, riskTier: server.riskTier,
          triggerLabel, visitorTriggered: normProv.visitorTriggered,
          mode, ok: false, code: 'CONFIRMATION_REQUIRED', durationMs: Date.now() - startedAt
        });
        return {
          ok: false,
          code: 'CONFIRMATION_REQUIRED',
          requiresConfirm: true,
          triggerLabel,
          serverId,
          toolAlias,
          riskTier: server.riskTier,
          reason: (gateRes && gateRes.reason) || 'NOT_CONFIRMED'
        };
      }
      const bound = this._pendingProposals.get(proposalId)
        || (this.proposalResolver ? this.proposalResolver(proposalId) : null);
      if (bound && (bound.serverId !== serverId || bound.toolAlias !== toolAlias)) {
        this._emitAudit({
          capability: capName, serverId, toolAlias, riskTier: server.riskTier,
          triggerLabel, visitorTriggered: normProv.visitorTriggered,
          mode, ok: false, code: 'CONFIRMATION_REQUIRED', durationMs: Date.now() - startedAt
        });
        return {
          ok: false,
          code: 'CONFIRMATION_REQUIRED',
          requiresConfirm: true,
          triggerLabel,
          serverId,
          toolAlias,
          riskTier: server.riskTier,
          reason: 'CONFIRMATION_SCOPE_MISMATCH'
        };
      }
      // 单次消费：立即标记已消费并同步撤销 gate 记录，防 TTL 内重放或跨实例冒用
      this._markProposalConsumed(proposalId);
      if (typeof this.confirmation.revoke === 'function') {
        try { this.confirmation.revoke(proposalId, 'CONSUMED'); } catch {}
      }
    }

    // 锁 3：预算熔断（ExecutionBudget）
    const isWrite = server.riskTier === 'mutating';
    if (this.budget) {
      if (typeof this.budget.canRun === 'function' && !this.budget.canRun()) {
        this._emitAudit({
          capability: capName, serverId, toolAlias, riskTier: server.riskTier,
          triggerLabel, visitorTriggered: normProv.visitorTriggered,
          mode, ok: false, code: 'BUDGET_EXCEEDED', durationMs: Date.now() - startedAt
        });
        return { ok: false, code: 'BUDGET_EXCEEDED', capability: capName, serverId, toolAlias };
      }
      if (typeof this.budget.canConsume === 'function' && !this.budget.canConsume(isWrite)) {
        this._emitAudit({
          capability: capName, serverId, toolAlias, riskTier: server.riskTier,
          triggerLabel, visitorTriggered: normProv.visitorTriggered,
          mode, ok: false, code: 'BUDGET_EXCEEDED', durationMs: Date.now() - startedAt
        });
        return { ok: false, code: 'BUDGET_EXCEEDED', capability: capName, serverId, toolAlias };
      }
      if (typeof this.budget.consume === 'function' && !this.budget.consume(isWrite, safeReq.nowMs)) {
        this._emitAudit({
          capability: capName, serverId, toolAlias, riskTier: server.riskTier,
          triggerLabel, visitorTriggered: normProv.visitorTriggered,
          mode, ok: false, code: 'BUDGET_EXCEEDED', durationMs: Date.now() - startedAt
        });
        return { ok: false, code: 'BUDGET_EXCEEDED', capability: capName, serverId, toolAlias };
      }
    }

    // 执行 MCP 调用
    let client = null;
    let res = null;
    try {
      client = this.clientFactory(server);
      res = await client.callTool(toolAlias, argsCheck.value);
    } catch (e) {
      res = {
        ok: false,
        code: (e && typeof e.code === 'string' && e.code) ? e.code : 'MCP_EXECUTION_ERROR',
        envelope: Object.freeze({
          kind: 'third_party_unverified_observation',
          serverId,
          toolAlias,
          remoteToolName: allowedEntry.remoteName,
          fetchedAt: new Date().toISOString(),
          status: 'error',
          truncated: false,
          errorCode: (e && typeof e.code === 'string' && e.code) ? e.code : 'MCP_EXECUTION_ERROR',
          content: ''
        })
      };
    } finally {
      if (client && typeof client.close === 'function' && safeReq.keepClientOpen !== true) {
        try { await client.close(); } catch {}
      }
    }

    if (this.budget) {
      if (res && res.ok === true) {
        if (typeof this.budget.recordSuccess === 'function') this.budget.recordSuccess();
      } else {
        if (typeof this.budget.recordError === 'function') this.budget.recordError();
      }
    }

    // 锁 4：污点传播 + v3.1 源监控标定
    const taintedTurnProvenance = taintTurnProvenanceWithMcp(normProv, serverId);
    const out = Object.freeze({
      ok: Boolean(res && res.ok),
      code: (res && res.code) || 'MCP_EXECUTION_ERROR',
      capability: capName,
      envelope: res && res.envelope ? res.envelope : null,
      provenance: Object.freeze({
        untrustedObservation: true,
        source: `obs:mcp:${serverId}`
      }),
      epistemicOrigin: 'excursion_external',
      taintedTurnProvenance
    });

    // 锁 5：脱敏元数据审计
    this._emitAudit({
      capability: capName,
      serverId,
      toolAlias,
      riskTier: server.riskTier,
      triggerLabel,
      visitorTriggered: normProv.visitorTriggered,
      mode,
      ok: out.ok,
      code: out.code,
      durationMs: Date.now() - startedAt
    });

    return out;
  }
}

module.exports = {
  MAX_MCP_ARGS_BYTES,
  MAX_MCP_ARGS_DEPTH,
  validateMcpArgs,
  taintTurnProvenanceWithMcp,
  AsyncOutboundExecutor
};

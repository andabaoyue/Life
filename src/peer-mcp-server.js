/**
 * src/peer-mcp-server.js — v2.2.3-b 零依赖薄本地 MCP Server 壳（stdio JSON-RPC 2.0）
 *
 * 定位：供支持 MCP 的外部 Agent（如 Claude Code / Antigravity / 其他本地 Agent）
 *       通过标准 MCP 工具直接给初澜发消息或查询在线状态。
 *
 * 安全红线：
 *   1. gatewayUrl 严格限制为 http://127.0.0.1:<port> 或 http://localhost:<port>（防 SSRF）；
 *   2. Token 只走 Authorization Bearer 头送往本地网关，任何错误提示绝不回显 Token。
 */
const readline = require('readline');

const SUPPORTED_MCP_VERSIONS = Object.freeze(['2024-11-05', '2025-06-18', '2025-11-25', '2026-07-28']);
const LATEST_MCP_VERSION = '2026-07-28';
const MCP_PROTOCOL_VERSION = LATEST_MCP_VERSION;
const SERVER_INFO = { name: 'life-chulan-peer-mcp', version: '0.2.0' };
const ALLOWED_LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function negotiateMcpVersion(requested) {
  if (typeof requested === 'string' && SUPPORTED_MCP_VERSIONS.includes(requested.trim())) {
    return requested.trim();
  }
  return LATEST_MCP_VERSION;
}

function validateLocalGatewayUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, errorType: 'MISSING_GATEWAY_URL', error: '缺少本地网关 URL' };
  }
  let u;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    return { ok: false, errorType: 'BAD_GATEWAY_URL', error: '网关 URL 非法' };
  }
  if (u.protocol !== 'http:') {
    return { ok: false, errorType: 'NON_LOCAL_GATEWAY', error: '本地 MCP 仅支持 http://127.0.0.1 或 http://localhost' };
  }
  if (u.username || u.password) {
    return { ok: false, errorType: 'CREDENTIALS_IN_URL', error: 'URL 中禁止包含凭据' };
  }
  if (!ALLOWED_LOCAL_HOSTS.has(String(u.hostname || '').toLowerCase())) {
    return { ok: false, errorType: 'NON_LOOPBACK_GATEWAY', error: '拒绝连接非回环地址（SSRF 防护）' };
  }
  return { ok: true, origin: u.origin };
}

function scrubTokenFromText(text, token) {
  const s = String(text || '');
  if (!token) return s;
  return s.split(token).join('[REDACTED]');
}

const TOOL_DEFINITIONS = [
  {
    name: 'send_message_to_chulan',
    description: '以受核验外部 Agent 身份向初澜发送消息、观测或设备回执（走本地回环网关，成为她的真实经历与记忆，但不可冒充主人）。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['message', 'observation', 'event', 'receipt'], description: '载荷类型，默认 message' },
        text: { type: 'string', description: '自然语言消息/摘要（kind=message 时必填，1–2000 字）' },
        data: { type: 'object', description: '可选结构化原始载荷（纯 JSON 对象，最高 6 层嵌套）' },
        idempotencyKey: { type: 'string', description: '可选幂等键（防网络重试重复投递）' },
        hopCount: { type: 'integer', minimum: 0, description: '可选转发跳数，用于防互回死循环' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_chulan_peer_status',
    description: '查询初澜本地来信网关当前就绪状态、本 Token 授予的能力清单，以及客观来访次数记录。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  }
];

const DEFAULT_GATEWAY_TIMEOUT_MS = 60000;
const DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024;

/**
 * 有界读取响应文本（P3-03）：优先流式 getReader() 按字节封顶；
 * 兼容无 body.getReader() 的轻量 mock 响应对象。
 */
async function readBoundedText(resp, maxBytes) {
  if (resp && resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
        total += buf.length;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          const err = new Error(`响应体超过上限 (${maxBytes} bytes)`);
          err.code = 'RESPONSE_TOO_LARGE';
          throw err;
        }
        chunks.push(buf);
      }
    } finally {
      try { if (typeof reader.releaseLock === 'function') reader.releaseLock(); } catch {}
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  const text = await resp.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    const err = new Error(`响应体超过上限 (${maxBytes} bytes)`);
    err.code = 'RESPONSE_TOO_LARGE';
    throw err;
  }
  return text;
}

function createPeerMcpHandler(opts = {}) {
  const urlCheck = validateLocalGatewayUrl(opts.gatewayUrl || 'http://127.0.0.1:0');
  const token = typeof opts.token === 'string' ? opts.token.trim() : '';
  const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch;
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
    ? Math.floor(opts.timeoutMs)
    : DEFAULT_GATEWAY_TIMEOUT_MS;
  const maxResponseBytes = Number.isFinite(opts.maxResponseBytes) && opts.maxResponseBytes > 0
    ? Math.floor(opts.maxResponseBytes)
    : DEFAULT_MAX_RESPONSE_BYTES;

  async function callGateway(method, apiPath, bodyObj, extraHeaders = {}) {
    if (!urlCheck.ok) {
      return { ok: false, errorType: urlCheck.errorType, error: urlCheck.error };
    }
    if (!token) {
      return { ok: false, errorType: 'MISSING_TOKEN', error: '未配置访客 Bearer Token' };
    }
    if (typeof fetchImpl !== 'function') {
      return { ok: false, errorType: 'FETCH_UNAVAILABLE', error: '当前运行环境无可用 fetch' };
    }
    const headers = {
      'Authorization': 'Bearer ' + token,
      'Life-Peer-Version': '1.0',
      ...extraHeaders
    };
    const reqOpts = {
      method,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs)
    };
    if (bodyObj !== undefined) {
      headers['Content-Type'] = 'application/json';
      reqOpts.body = JSON.stringify(bodyObj);
    }
    try {
      const resp = await fetchImpl(urlCheck.origin + apiPath, reqOpts);
      const text = await readBoundedText(resp, maxResponseBytes);
      let parsed = null;
      try { parsed = JSON.parse(text); } catch {}
      if (!resp.ok) {
        return {
          ok: false,
          status: resp.status,
          errorType: (parsed && parsed.errorType) || ('HTTP_' + resp.status),
          error: scrubTokenFromText((parsed && parsed.error) || `HTTP ${resp.status}`, token)
        };
      }
      return { ok: true, data: parsed || { raw: text } };
    } catch (e) {
      const isTimeout = Boolean(e && (e.name === 'TimeoutError' || e.name === 'AbortError' || e.code === 'ABORT_ERR'));
      const isTooLarge = Boolean(e && e.code === 'RESPONSE_TOO_LARGE');
      const errorType = isTooLarge ? 'RESPONSE_TOO_LARGE' : (isTimeout ? 'GATEWAY_TIMEOUT' : 'GATEWAY_UNREACHABLE');
      return {
        ok: false,
        errorType,
        error: scrubTokenFromText((e && e.message) || '无法连接本地网关', token)
      };
    }
  }

  async function handleRequest(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: msg && msg.id !== undefined ? msg.id : null,
        error: { code: -32600, message: 'Invalid Request' }
      };
    }

    const hasId = msg.id !== undefined && msg.id !== null;
    if (msg.method === 'notifications/initialized' || !hasId) {
      return null;
    }

    if (msg.method === 'initialize') {
      const reqVer = msg.params && typeof msg.params === 'object' ? msg.params.protocolVersion : '';
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: negotiateMcpVersion(reqVer),
          supportedProtocolVersions: [...SUPPORTED_MCP_VERSIONS],
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO
        }
      };
    }

    if (msg.method === 'server/discover') {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: LATEST_MCP_VERSION,
          supportedProtocolVersions: [...SUPPORTED_MCP_VERSIONS],
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          tools: TOOL_DEFINITIONS
        }
      };
    }

    if (msg.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: { tools: TOOL_DEFINITIONS }
      };
    }

    if (msg.method === 'tools/call') {
      const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
      const name = typeof params.name === 'string' ? params.name : '';
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};

      if (name === 'get_chulan_peer_status') {
        const res = await callGateway('GET', '/v1/status');
        if (!res.ok) {
          return {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              isError: true,
              content: [{ type: 'text', text: JSON.stringify({ ok: false, errorType: res.errorType, error: res.error }) }]
            }
          };
        }
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            isError: false,
            content: [{ type: 'text', text: JSON.stringify(res.data) }],
            structuredContent: res.data
          }
        };
      }

      if (name === 'send_message_to_chulan') {
        const kind = typeof args.kind === 'string' && args.kind.trim() ? args.kind.trim() : 'message';
        const text = typeof args.text === 'string' ? args.text.trim() : '';
        if (kind === 'message' && !text) {
          return {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              isError: true,
              content: [{ type: 'text', text: JSON.stringify({ ok: false, errorType: 'MISSING_TEXT', error: 'text 不能为空' }) }]
            }
          };
        }
        const payload = { kind };
        if (text) payload.text = text;
        if (args.data !== undefined) payload.data = args.data;
        if (Number.isInteger(args.hopCount) && args.hopCount >= 0) payload.hopCount = args.hopCount;
        const extraHeaders = {};
        if (typeof args.idempotencyKey === 'string' && args.idempotencyKey.trim()) {
          payload.idempotencyKey = args.idempotencyKey.trim();
          extraHeaders['Idempotency-Key'] = args.idempotencyKey.trim();
        }
        const res = await callGateway('POST', '/v1/peers/message', payload, extraHeaders);
        if (!res.ok) {
          return {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              isError: true,
              content: [{ type: 'text', text: JSON.stringify({ ok: false, errorType: res.errorType, error: res.error }) }]
            }
          };
        }
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            isError: false,
            content: [{ type: 'text', text: JSON.stringify(res.data) }],
            structuredContent: res.data
          }
        };
      }

      return {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: `Unknown tool: ${name}` }
      };
    }

    return {
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: `Method not found: ${msg.method}` }
    };
  }

  return {
    validateLocalGatewayUrl: () => urlCheck,
    handleRequest
  };
}

function startStdioServer(opts = {}) {
  const gatewayUrl = opts.gatewayUrl || process.env.LIFE_PEER_GATEWAY_URL || 'http://127.0.0.1:0';
  const token = opts.token || process.env.LIFE_PEER_TOKEN || '';
  const handler = createPeerMcpHandler({ gatewayUrl, token });

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' }
      }) + '\n');
      return;
    }
    const reply = await handler.handleRequest(parsed);
    if (reply !== null) {
      process.stdout.write(JSON.stringify(reply) + '\n');
    }
  });
  return handler;
}

if (require.main === module) {
  startStdioServer();
}

module.exports = {
  SUPPORTED_MCP_VERSIONS,
  LATEST_MCP_VERSION,
  MCP_PROTOCOL_VERSION,
  SERVER_INFO,
  TOOL_DEFINITIONS,
  negotiateMcpVersion,
  validateLocalGatewayUrl,
  createPeerMcpHandler,
  startStdioServer
};

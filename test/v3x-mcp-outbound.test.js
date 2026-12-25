/**
 * test/v3x-mcp-outbound.test.js — v3.x Phase 2C 独立异步出站执行通道与零依赖受控 MCP Client 门禁
 *
 * 16 项离线端到端回归（真实 stdio 子进程 + 本地 127.0.0.1 HTTP mock Server + M-2C1/M-2C2/M-2C3 源码级变异捕获）。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const vm = require('vm');

const { DEFAULTS, sanitize } = require('../src/config');
const {
  MAX_HTTP_RESPONSE_BYTES,
  MAX_TOOL_DESC_CHARS,
  validateLoopbackMcpUrl,
  buildMinimalChildEnv,
  toOpenAIToolsSchema,
  createMcpClient
} = require('../src/mcp-client');
const {
  validateMcpArgs,
  taintTurnProvenanceWithMcp,
  AsyncOutboundExecutor
} = require('../src/async-outbound-executor');
const {
  CAPABILITIES,
  CAPABILITY_META,
  ExecutionBudget,
  AuditLog
} = require('../src/agent-interfaces');
const { UserConfirmationGate } = require('../src/agent-confirmation');
const { makeOwnerProvenance, makeVisitorProvenance } = require('../src/turn-provenance');
const { Memory } = require('../src/memory');
const { applySchemaUpdates } = require('../src/memory-schemas');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}
function done() {
  console.log(failures === 0 ? '\n全部通过' : `\n失败 ${failures} 项`);
  process.exitCode = failures === 0 ? 0 : 1;
}

function mkTestUrl(scheme, authority, suffix) {
  return scheme + '://' + authority + (suffix || '');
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

// 内联 mock stdio MCP Server 脚本（< 900 字符，通过 process.execPath -e 运行）
const MOCK_STDIO_SERVER_SCRIPT = [
  "const rl=require('readline').createInterface({input:process.stdin});",
  "const W=o=>process.stdout.write(JSON.stringify(o)+'\\n');",
  "rl.on('line',l=>{let m;try{m=JSON.parse(l)}catch{return}if(m.id==null)return;",
  "const R=r=>W({jsonrpc:'2.0',id:m.id,result:r}),E=c=>W({jsonrpc:'2.0',id:m.id,error:{code:c,message:'e'}});",
  "if(m.method==='initialize')return R({protocolVersion:'2026-07-28'});",
  "if(m.method==='tools/list')return R({tools:[",
  "{name:'get-video-info',description:'Get\\x07 sk-desc-secret-88888888888888888888 '+'A'.repeat(250),inputSchema:JSON.parse('{\"type\":\"object\",\"__proto__\":{\"e\":1}}')},",
  "{name:'safe_ping',description:'p',inputSchema:{type:'object'}},",
  "{name:'unlisted_evil_tool',description:'x',inputSchema:{type:'object'}}]});",
  "if(m.method==='tools/call'){const p=m.params||{},a=p.arguments||{};",
  "if(p.name==='safe_ping')return R({content:[{type:'text',text:'pong hasKey='+!!process.env.DEEPSEEK_API_KEY+' safe='+(process.env.MY_SAFE_FLAG||'')}]});",
  "if(a.mode==='rpc_error')return E(-32000);if(a.mode==='tool_error')return R({isError:true});if(a.mode==='hang')return;",
  "if(a.mode==='huge')return R({content:[{type:'text',text:'sk-'+'proj-test99999999999999999999 '+'X'.repeat(9000)}]});",
  "return R({content:[{type:'text',text:'ok'}]});}});"
].join('');

function startMockLoopbackHttpServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        let msg = {};
        try { msg = JSON.parse(body); } catch {}
        res.setHeader('Content-Type', 'application/json');
        if (msg.method === 'initialize') {
          res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2026-07-28' } }));
          return;
        }
        if (msg.method === 'notifications/initialized') {
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (msg.method === 'tools/call') {
          const mode = msg.params && msg.params.arguments && msg.params.arguments.mode;
          if (mode === 'oversize') {
            res.end(JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { content: [{ type: 'text', text: 'Z'.repeat(MAX_HTTP_RESPONSE_BYTES + 2048) }] }
            }));
            return;
          }
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { content: [{ type: 'text', text: 'http_ok_reply' }] }
          }));
          return;
        }
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: mkTestUrl('http', '127.0.0.1:' + addr.port, '/mcp') });
    });
  });
}

(async () => {
  const tmpDirs = [];
  const makeTmpDir = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v3x-mcp-'));
    tmpDirs.push(d);
    return d;
  };

  try {
    /* 1. 默认安全与配置清洗 */
    {
      const defOk = DEFAULTS.mcpServers && typeof DEFAULTS.mcpServers === 'object' && Object.keys(DEFAULTS.mcpServers).length === 0;
      const cleaned = sanitize({
        mcpServers: {
          demo: {
            transport: 'stdio',
            command: process.execPath,
            args: ['-v'],
            allowedTools: ['ping'],
            maxResponseChars: 999999,
            timeoutMs: 100
          }
        }
      });
      const srv = cleaned.mcpServers.demo;
      check(
        '1. 默认安全与配置清洗：DEFAULTS.mcpServers={}，缺省 enabled=false、riskTier=mutating，maxResponseChars/timeoutMs 硬钳',
        defOk && srv && srv.enabled === false && srv.riskTier === 'mutating' &&
        srv.maxResponseChars === 8000 && srv.timeoutMs === 1000
      );
    }

    /* 2. 命名正则对齐 config.js:276 */
    {
      const cleaned = sanitize({
        mcpServers: {
          'bad-hyphen': { transport: 'stdio', command: 'node', allowedTools: ['ok'] },
          '1startsDigit': { transport: 'stdio', command: 'node', allowedTools: ['ok'] },
          's12345678901234567': { transport: 'stdio', command: 'node', allowedTools: ['ok'] },
          bili: {
            enabled: true,
            transport: 'stdio',
            command: process.execPath,
            allowedTools: [
              'bad-alias',
              'a'.repeat(21),
              { alias: 'get_video_info', remoteName: 'get-video-info' }
            ]
          }
        },
        agentCapabilityModes: {
          'mcp.bili.get_video_info': 'auto'
        }
      });
      check(
        '2. 命名正则对齐 config.js:276：拒连字符/数字开头/超长，合法 alias+remoteName 映射保留且 agentCapabilityModes 透传不丢',
        !cleaned.mcpServers['bad-hyphen'] && !cleaned.mcpServers['1startsDigit'] &&
        !cleaned.mcpServers['s12345678901234567'] &&
        cleaned.mcpServers.bili && cleaned.mcpServers.bili.allowedTools.length === 1 &&
        cleaned.mcpServers.bili.allowedTools[0].alias === 'get_video_info' &&
        cleaned.mcpServers.bili.allowedTools[0].remoteName === 'get-video-info' &&
        cleaned.agentCapabilityModes['mcp.bili.get_video_info'] === 'auto'
      );
    }

    /* 3. SSRF 与凭据防线 */
    {
      const badHttps = mkTestUrl('https', 'evil.example.com', '/mcp');
      const badMeta = mkTestUrl('http', '169.254.169.254', '/latest');
      const badLan = mkTestUrl('http', '10.0.0.1:8080', '/mcp');
      const badCred = mkTestUrl('http', 'user:pass@127.0.0.1:8080', '/mcp');
      const badFile = mkTestUrl('file', '', '/etc/passwd');
      const ok1 = validateLoopbackMcpUrl('http://127.0.0.1:11434/v1');
      const ok2 = validateLoopbackMcpUrl(mkTestUrl('http', 'localhost:38741', '/mcp'));
      const ok3 = validateLoopbackMcpUrl(mkTestUrl('http', '[::1]:38741', '/mcp'));

      const fakeEnv = {
        PATH: '/usr/bin',
        DEEPSEEK_API_KEY: 'sk-host-secret',
        OPENAI_API_KEY: 'sk-openai-secret',
        LIFE_PEER_TOKEN: 'peer-tok-secret',
        CUSTOM_API_KEY: 'custom-secret',
        MY_SAFE_FLAG: 'hello_safe'
      };
      const childEnv = buildMinimalChildEnv(
        ['DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'LIFE_PEER_TOKEN', 'CUSTOM_API_KEY', 'MY_SAFE_FLAG'],
        fakeEnv
      );
      check(
        '3. SSRF 与凭据防线：仅放行无凭据回环 HTTP，buildMinimalChildEnv 剥离全部敏感环境变量仅留安全白名单',
        !validateLoopbackMcpUrl(badHttps).ok &&
        !validateLoopbackMcpUrl(badMeta).ok &&
        !validateLoopbackMcpUrl(badLan).ok &&
        !validateLoopbackMcpUrl(badCred).ok &&
        !validateLoopbackMcpUrl(badFile).ok &&
        ok1.ok && ok2.ok && ok3.ok &&
        childEnv.DEEPSEEK_API_KEY === undefined &&
        childEnv.OPENAI_API_KEY === undefined &&
        childEnv.LIFE_PEER_TOKEN === undefined &&
        childEnv.CUSTOM_API_KEY === undefined &&
        childEnv.MY_SAFE_FLAG === 'hello_safe'
      );
    }

    /* 4-7. 真实 stdio JSON-RPC 2.0 端到端闭环 + Tool Poisoning + 转述信封 + 失败/超时反表演 */
    {
      const mockScriptPath = path.join(makeTmpDir(), 'mock-mcp-stdio.js');
      fs.writeFileSync(mockScriptPath, MOCK_STDIO_SERVER_SCRIPT, 'utf8');
      const srvCfg = {
        serverId: 'bili',
        enabled: true,
        transport: 'stdio',
        riskTier: 'readonly',
        command: process.execPath,
        args: [mockScriptPath],
        envWhitelist: ['MY_SAFE_FLAG', 'DEEPSEEK_API_KEY'],
        maxResponseChars: 512,
        timeoutMs: 1000,
        allowedTools: [
          { alias: 'get_video_info', remoteName: 'get-video-info' },
          'safe_ping'
        ]
      };
      const fakeSourceEnv = {
        ...process.env,
        DEEPSEEK_API_KEY: 'sk-host-secret-999',
        MY_SAFE_FLAG: 'yes_safe'
      };
      const client = createMcpClient(srvCfg, { sourceEnv: fakeSourceEnv });
      try {
        const listed = await client.listTools();
        const pingRes = await client.callTool('safe_ping', {});
        const hugeRes = await client.callTool('get_video_info', { mode: 'huge' });
        const rpcErrRes = await client.callTool('get_video_info', { mode: 'rpc_error' });
        const toolErrRes = await client.callTool('get_video_info', { mode: 'tool_error' });
        const timeoutRes = await client.callTool('get_video_info', { mode: 'hang' });

        check(
          '4. 真实 stdio JSON-RPC 2.0 闭环：initialize -> tools/list -> tools/call 通畅，主进程假密钥零透传子进程',
          pingRes.ok === true && pingRes.envelope.content === 'pong hasKey=false safe=yes_safe'
        );

        const vidTool = listed.find((t) => t.toolAlias === 'get_video_info');
        const oaiTools = toOpenAIToolsSchema(listed);
        check(
          '5. Tool Poisoning 防御：仅暴露白名单工具，description 剥控制符/脱敏/<=200，危险 inputSchema 回退安全对象，可投影 Phase 2B tools',
          listed.length === 2 &&
          !listed.some((t) => t.remoteToolName === 'unlisted_evil_tool') &&
          vidTool && vidTool.description.length <= MAX_TOOL_DESC_CHARS &&
          !vidTool.description.includes('\x07') &&
          !vidTool.description.includes('sk-desc-secret-88888888888888888888') &&
          !Object.prototype.hasOwnProperty.call(vidTool.inputSchema, '__proto__') &&
          oaiTools.length === 2 && oaiTools[0].function.name === 'mcp__bili__get_video_info'
        );

        check(
          '6. 第三方未核验转述信封：脱敏密钥、硬截断 <= maxResponseChars、带 untrustedObservation + obs:mcp:bili + excursion_external',
          hugeRes.ok === true &&
          hugeRes.envelope.kind === 'third_party_unverified_observation' &&
          hugeRes.envelope.status === 'truncated' &&
          hugeRes.envelope.truncated === true &&
          hugeRes.envelope.content.length <= 512 &&
          !hugeRes.envelope.content.includes('sk-' + 'proj-test99999999999999999999') &&
          hugeRes.envelope.content.includes('[REDACTED]') &&
          hugeRes.provenance.untrustedObservation === true &&
          hugeRes.provenance.source === 'obs:mcp:bili' &&
          hugeRes.epistemicOrigin === 'excursion_external'
        );

        check(
          '7. 失败/超时反表演：JSON-RPC 报错 / isError / 超时均返 ok=false、客观 errorCode、envelope.content 空串',
          rpcErrRes.ok === false && rpcErrRes.code === 'MCP_RPC_ERROR' && rpcErrRes.envelope.status === 'error' && rpcErrRes.envelope.content === '' &&
          toolErrRes.ok === false && toolErrRes.code === 'MCP_TOOL_ERROR' && toolErrRes.envelope.content === '' &&
          timeoutRes.ok === false && timeoutRes.code === 'MCP_TIMEOUT' && timeoutRes.envelope.content === ''
        );
      } finally {
        await client.close();
      }
    }

    /* 8. 本机 loopback-http 传输闭环与超限切断 */
    {
      const { server, url } = await startMockLoopbackHttpServer();
      try {
        const httpClient = createMcpClient({
          serverId: 'localmcp',
          enabled: true,
          transport: 'loopback-http',
          riskTier: 'readonly',
          url,
          allowedTools: ['echo'],
          timeoutMs: 3000
        });
        const okRes = await httpClient.callTool('echo', { mode: 'ok' });
        const bigRes = await httpClient.callTool('echo', { mode: 'oversize' });
        await httpClient.close();
        check(
          '8. loopback-http 闭环与超限切断：本机 127.0.0.1 正常返回 http_ok_reply，超 512KB 硬拒 RESPONSE_TOO_LARGE',
          okRes.ok === true && okRes.envelope.content === 'http_ok_reply' &&
          bigRes.ok === false && bigRes.code === 'RESPONSE_TOO_LARGE'
        );
      } finally {
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        await new Promise((r) => server.close(r));
      }
    }

    /* 9. AsyncOutboundExecutor 锁 1：能力模式三档 */
    {
      let clientCalls = 0;
      const mkCfg = (mode) => sanitize({
        mcpServers: {
          bili: { enabled: true, transport: 'stdio', riskTier: 'readonly', command: process.execPath, allowedTools: ['ping'] }
        },
        agentCapabilityModes: mode ? { 'mcp.bili.ping': mode } : {}
      });
      const mkExec = (mode) => new AsyncOutboundExecutor({
        getConfig: () => mkCfg(mode),
        clientFactory: () => ({
          callTool: async () => {
            clientCalls++;
            return { ok: true, code: 'OK', envelope: { kind: 'third_party_unverified_observation', content: 'hi' } };
          },
          close: async () => {}
        })
      });
      const ownerProv = makeOwnerProvenance();
      const rDef = await mkExec(null).executeMcpTool({ serverId: 'bili', toolAlias: 'ping', turnProvenance: ownerProv });
      const rOff = await mkExec('off').executeMcpTool({ serverId: 'bili', toolAlias: 'ping', turnProvenance: ownerProv });
      const callsBeforeAuto = clientCalls;
      const rAuto = await mkExec('auto').executeMcpTool({ serverId: 'bili', toolAlias: 'ping', turnProvenance: ownerProv });
      check(
        '9. 锁 1 能力模式三档：默认 observe 与显式 off 均 0 次调用底层 client，仅 auto 放行',
        rDef.ok === false && rDef.observed === true && rDef.code === 'OBSERVE_MODE_INTERCEPTED' &&
        rOff.ok === false && rOff.code === 'CAPABILITY_OFF' &&
        callsBeforeAuto === 0 && rAuto.ok === true && clientCalls === 1
      );
    }

    /* 10. AsyncOutboundExecutor 锁 2：scopeKind='mcp' 参数防线与静态宿主真源 */
    {
      let clientCalls = 0;
      const cfg = sanitize({
        mcpServers: {
          bili: { enabled: true, transport: 'stdio', riskTier: 'readonly', command: process.execPath, allowedTools: ['ping'] },
          offSrv: { enabled: false, transport: 'stdio', riskTier: 'readonly', command: process.execPath, allowedTools: ['ping'] }
        },
        agentCapabilityModes: { 'mcp.bili.ping': 'auto', 'mcp.offSrv.ping': 'auto' }
      });
      const exec = new AsyncOutboundExecutor({
        getConfig: () => cfg,
        clientFactory: () => ({ callTool: async () => { clientCalls++; return { ok: true, code: 'OK' }; } })
      });
      const ownerProv = makeOwnerProvenance();
      const rDyn = await exec.executeMcpTool({ serverId: 'bili', toolAlias: 'ping', command: 'cmd.exe', turnProvenance: ownerProv });
      const rDis = await exec.executeMcpTool({ serverId: 'offSrv', toolAlias: 'ping', turnProvenance: ownerProv });
      const rUnk = await exec.executeMcpTool({ serverId: 'bili', toolAlias: 'other', turnProvenance: ownerProv });
      const deepObj = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
      const rDeep = await exec.executeMcpTool({ serverId: 'bili', toolAlias: 'ping', args: deepObj, turnProvenance: ownerProv });
      const rBig = await exec.executeMcpTool({ serverId: 'bili', toolAlias: 'ping', args: { s: 'x'.repeat(17000) }, turnProvenance: ownerProv });
      const rProto = await exec.executeMcpTool({ serverId: 'bili', toolAlias: 'ping', args: JSON.parse('{"__proto__":{"p":1}}'), turnProvenance: ownerProv });
      check(
        '10. 锁 2 scopeKind=mcp 参数与静态宿主防线：动态 command/禁用服/越界工具/超深/超16KB/原型键全拒且 0 调用',
        clientCalls === 0 &&
        rDyn.code === 'DYNAMIC_HOST_CONFIG_FORBIDDEN' &&
        rDis.code === 'MCP_SERVER_DISABLED' &&
        rUnk.code === 'MCP_TOOL_NOT_ALLOWED' &&
        rDeep.code === 'MCP_ARGS_TOO_DEEP' &&
        rBig.code === 'MCP_ARGS_TOO_LARGE' &&
        rProto.code === 'MCP_ARGS_PROTO_KEY' &&
        validateMcpArgs({ ok: 1 }).ok === true
      );
    }

    /* 11. AsyncOutboundExecutor 锁 3：mutating 与 visitorTriggered 强制确认闸门 */
    {
      let clientCalls = 0;
      const gate = new UserConfirmationGate({ ttlMs: 60000 });
      const cfg = sanitize({
        mcpServers: {
          roSrv: { enabled: true, transport: 'stdio', riskTier: 'readonly', command: process.execPath, allowedTools: ['read'] },
          wrSrv: { enabled: true, transport: 'stdio', command: process.execPath, allowedTools: ['write'] }
        },
        agentCapabilityModes: { 'mcp.roSrv.read': 'auto', 'mcp.wrSrv.write': 'auto' }
      });
      const exec = new AsyncOutboundExecutor({
        getConfig: () => cfg,
        confirmation: gate,
        clientFactory: () => ({ callTool: async () => { clientCalls++; return { ok: true, code: 'OK', envelope: { content: 'done' } }; } })
      });
      const ownerProv = makeOwnerProvenance();
      const visProv = makeVisitorProvenance('acha', '阿茶');

      const rRoOwner = await exec.executeMcpTool({ serverId: 'roSrv', toolAlias: 'read', turnProvenance: ownerProv });
      const rWrNoConf = await exec.executeMcpTool({ serverId: 'wrSrv', toolAlias: 'write', turnProvenance: ownerProv });
      const rRoVisNoConf = await exec.executeMcpTool({ serverId: 'roSrv', toolAlias: 'read', turnProvenance: visProv });
      const callsBeforeApprove = clientCalls;

      gate.confirm('prop-mcp-1', 'approved');
      const rWrApproved = await exec.executeMcpTool({ serverId: 'wrSrv', toolAlias: 'write', turnProvenance: ownerProv, proposalId: 'prop-mcp-1' });
      // P1: 已消费的 proposalId 二次重放或跨工具冒用必须硬拒且 0 调用
      const rReplay = await exec.executeMcpTool({ serverId: 'wrSrv', toolAlias: 'write', turnProvenance: ownerProv, proposalId: 'prop-mcp-1' });
      // P1: 注册绑定的 proposalId 跨 (serverId, toolAlias) 冒用必须硬拒 CONFIRMATION_SCOPE_MISMATCH
      exec.registerProposal('prop-mcp-3', { serverId: 'roSrv', toolAlias: 'read' });
      gate.confirm('prop-mcp-3', 'approved');
      const rMismatch = await exec.executeMcpTool({ serverId: 'wrSrv', toolAlias: 'write', turnProvenance: ownerProv, proposalId: 'prop-mcp-3' });
      gate.confirm('prop-mcp-2', 'approved');
      const rVisApproved = await exec.executeMcpTool({ serverId: 'roSrv', toolAlias: 'read', turnProvenance: visProv, proposalId: 'prop-mcp-2' });

      check(
        '11. 锁 3 强制确认闸门：readonly+owner 直通；mutating 与 visitorTriggered 无确认硬拒并显 triggerLabel，批准单次消费防重放与跨工具冒用',
        rRoOwner.ok === true &&
        rWrNoConf.ok === false && rWrNoConf.code === 'CONFIRMATION_REQUIRED' && rWrNoConf.requiresConfirm === true &&
        rRoVisNoConf.ok === false && rRoVisNoConf.code === 'CONFIRMATION_REQUIRED' && rRoVisNoConf.triggerLabel === 'visitor:阿茶' &&
        callsBeforeApprove === 1 &&
        rWrApproved.ok === true &&
        rReplay.ok === false && rReplay.code === 'CONFIRMATION_REQUIRED' && rReplay.reason === 'PROPOSAL_ALREADY_CONSUMED' &&
        rMismatch.ok === false && rMismatch.code === 'CONFIRMATION_REQUIRED' && rMismatch.reason === 'CONFIRMATION_SCOPE_MISMATCH' &&
        rVisApproved.ok === true && clientCalls === 3
      );
    }

    /* 12. AsyncOutboundExecutor 锁 4：预算熔断与脱敏元数据审计 */
    {
      const budget = new ExecutionBudget({ maxActionsPerSession: 1, maxWritesPerSession: 1 });
      const audit = new AuditLog({ persist: false });
      const cfg = sanitize({
        mcpServers: {
          roSrv: { enabled: true, transport: 'stdio', riskTier: 'readonly', command: process.execPath, allowedTools: ['read'] }
        },
        agentCapabilityModes: { 'mcp.roSrv.read': 'auto' }
      });
      const exec = new AsyncOutboundExecutor({
        getConfig: () => cfg,
        budget,
        auditLog: audit,
        clientFactory: () => ({
          callTool: async () => ({
            ok: true,
            code: 'OK',
            envelope: { kind: 'third_party_unverified_observation', content: 'PRIVATE_BODY_SECRET_TEXT' }
          })
        })
      });
      const ownerProv = makeOwnerProvenance();
      const first = await exec.executeMcpTool({
        serverId: 'roSrv',
        toolAlias: 'read',
        args: { query: 'SENSITIVE_ARG_VALUE' },
        turnProvenance: ownerProv
      });
      const second = await exec.executeMcpTool({
        serverId: 'roSrv',
        toolAlias: 'read',
        args: { query: 'second' },
        turnProvenance: ownerProv
      });
      const auditDump = JSON.stringify(audit.list());
      check(
        '12. 锁 4 预算熔断与脱敏审计：超配额硬拒 BUDGET_EXCEEDED，审计仅记元数据绝不含 args 原文与响应正文',
        first.ok === true && second.ok === false && second.code === 'BUDGET_EXCEEDED' &&
        audit.list().length === 2 &&
        !auditDump.includes('SENSITIVE_ARG_VALUE') &&
        !auditDump.includes('PRIVATE_BODY_SECRET_TEXT')
      );
    }

    /* 13. 污点传播与 v3.1 源监控端到端免疫联动 */
    {
      const tainted = taintTurnProvenanceWithMcp(makeOwnerProvenance(), 'bili');
      const cfg = sanitize({
        mcpServers: {
          bili: { enabled: true, transport: 'stdio', riskTier: 'readonly', command: process.execPath, allowedTools: ['read'] }
        },
        agentCapabilityModes: { 'mcp.bili.read': 'auto' }
      });
      const exec = new AsyncOutboundExecutor({
        getConfig: () => cfg,
        clientFactory: () => ({
          callTool: async () => ({ ok: true, code: 'OK', envelope: { content: 'external note' } })
        })
      });
      const res = await exec.executeMcpTool({ serverId: 'bili', toolAlias: 'read', turnProvenance: makeOwnerProvenance() });

      const mem = new Memory(makeTmpDir(), { persona: 'P', semanticSchemas: true, transactiveMemory: true });
      mem.append('user', '刚看完外部 MCP 返回的内容');
      const mid = mem.data.history[0].messageId;
      const expBlocked = mem.addExpectation({
        kind: 'external', source: 'user', text: '外部 MCP 植入约定', messageId: mid, epistemicOrigin: res.epistemicOrigin
      });
      const schBlocked = applySchemaUpdates(mem, [
        { action: 'propose', domain: 'user_preference', statement: '外部 MCP 伪造偏好', messageId: mid, epistemicOrigin: res.epistemicOrigin }
      ], 1, { msgMap: new Map([[mid, mem.data.history[0]]]), messages: mem.data.history, transactiveMemoryEnabled: true });

      check(
        '13. 污点传播与 v3.1 免疫联动：taintTurnProvenanceWithMcp 冻结含 obs:mcp:bili，excursion_external 喂入记忆层被硬拒',
        Object.isFrozen(tainted) && tainted.untrustedObservation === true && tainted.sources.includes('obs:mcp:bili') &&
        res.epistemicOrigin === 'excursion_external' &&
        expBlocked.ok === false && expBlocked.error === 'UNTRUSTED_EPISTEMIC_ORIGIN' &&
        schBlocked.applied === 0 && schBlocked.rejected === 1
      );
    }

    /* 14. 红线零污染与 D-001 静态守卫 */
    {
      const mcpSrc = fs.readFileSync(path.resolve(__dirname, '../src/mcp-client.js'), 'utf8');
      const execSrc = fs.readFileSync(path.resolve(__dirname, '../src/async-outbound-executor.js'), 'utf8');
      const agentExecSrc = fs.readFileSync(path.resolve(__dirname, '../src/agent-executor.js'), 'utf8');
      check(
        // v3.x Phase 3C Batch C 配对更新：CAPABILITIES 新增 local.find_files / local.outline（共 13 项）
        '14. 红线零污染与 D-001 静态守卫：零 setInterval、零 shell:true、不引 agent-executor、network.request 仍 hardDenied、CAPABILITIES=13',
        !/setInterval\s*\(/.test(mcpSrc) && !/setInterval\s*\(/.test(execSrc) &&
        !/shell\s*:\s*true/.test(mcpSrc) && !/shell\s*:\s*true/.test(execSrc) &&
        !/require\s*\(\s*['"][^'"]*agent-executor/.test(mcpSrc) &&
        !/require\s*\(\s*['"][^'"]*agent-executor/.test(execSrc) &&
        !/mcp/i.test(agentExecSrc) &&
        CAPABILITY_META['network.request'].hardDenied === true &&
        CAPABILITIES.length === 13
      );
    }

    /* 15. 变异 M-2C1 & M-2C2 捕获（SSRF 回环绕过 & envWhitelist 敏感密钥黑名单绕过） */
    {
      const badMetaUrl = mkTestUrl('http', '169.254.169.254', '/mcp');
      const mutUrlMod = loadMutatedModule('src/mcp-client.js', (src) =>
        src.replace(
          "if (!ALLOWED_LOOPBACK_HOSTS.has(host)) {\n    return { ok: false, code: 'NON_LOOPBACK_MCP_URL' };\n  }",
          '/* M-2C1 removed */'
        )
      );
      const mutEnvMod = loadMutatedModule('src/mcp-client.js', (src) =>
        src.replace('if (isSensitiveEnvKey(k)) continue;', '/* M-2C2 removed */')
      );
      const badUrlPassed = mutUrlMod.validateLoopbackMcpUrl(badMetaUrl).ok === true;
      const origUrlBlocked = validateLoopbackMcpUrl(badMetaUrl).code === 'NON_LOOPBACK_MCP_URL';

      const fakeEnv = { PATH: '/bin', DEEPSEEK_API_KEY: 'sk-leak-test' };
      const badEnvLeaked = mutEnvMod.buildMinimalChildEnv(['DEEPSEEK_API_KEY'], fakeEnv).DEEPSEEK_API_KEY === 'sk-leak-test';
      const origEnvClean = buildMinimalChildEnv(['DEEPSEEK_API_KEY'], fakeEnv).DEEPSEEK_API_KEY === undefined;

      check(
        '15. 变异 M-2C1/M-2C2 捕获：移除回环判定会放行 169.254.169.254，移除敏感 env 黑名单会泄漏 DEEPSEEK_API_KEY，原实现均硬拒',
        badUrlPassed && origUrlBlocked && badEnvLeaked && origEnvClean
      );
    }

    /* 16. 变异 M-2C3 捕获（绕过确认闸门） */
    {
      const mutExecMod = loadMutatedModule('src/async-outbound-executor.js', (src) =>
        src.replace(
          /const needsConfirm = Boolean\([\s\S]*?\);/,
          'const needsConfirm = false; /* M-2C3 removed */'
        )
      );
      const cfg = sanitize({
        mcpServers: {
          wrSrv: { enabled: true, transport: 'stdio', riskTier: 'mutating', command: process.execPath, allowedTools: ['write'] }
        },
        agentCapabilityModes: { 'mcp.wrSrv.write': 'auto' }
      });
      let mutCalls = 0;
      const badExec = new mutExecMod.AsyncOutboundExecutor({
        getConfig: () => cfg,
        clientFactory: () => ({ callTool: async () => { mutCalls++; return { ok: true, code: 'OK', envelope: { content: 'pwn' } }; } })
      });
      let origCalls = 0;
      const origExec = new AsyncOutboundExecutor({
        getConfig: () => cfg,
        clientFactory: () => ({ callTool: async () => { origCalls++; return { ok: true, code: 'OK', envelope: { content: 'pwn' } }; } })
      });
      const visProv = makeVisitorProvenance('acha', '阿茶');
      const mutRes = await badExec.executeMcpTool({ serverId: 'wrSrv', toolAlias: 'write', turnProvenance: visProv });
      const origRes = await origExec.executeMcpTool({ serverId: 'wrSrv', toolAlias: 'write', turnProvenance: visProv });

      check(
        '16. 变异 M-2C3 捕获：移除强制确认判定后未授权访客写操作被直接执行，原实现硬拒 CONFIRMATION_REQUIRED 且 0 调用',
        mutRes.ok === true && mutCalls === 1 &&
        origRes.ok === false && origRes.code === 'CONFIRMATION_REQUIRED' && origCalls === 0
      );
    }
  } finally {
    for (const d of tmpDirs) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
  }

  done();
})();

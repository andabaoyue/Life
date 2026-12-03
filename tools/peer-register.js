#!/usr/bin/env node
/**
 * tools/peer-register.js — v2.2.3-b 本地访客注册与 Bearer Token 签发工具
 *
 * 设计目的：
 *   - 复用 src/peer-visitors.js 的 createVisitorStore() 管理 visitors.json 与凭据；
 *   - 在用户自己的本地终端运行，让一次性明文 Token 仅打印在用户终端并随即清屏，
 *     避免任何真实凭据经由 Agent 日志、对话历史或配置文件明文扩散。
 *
 * 注意：
 *   - 纯 Node 环境下无 Electron safeStorage，新签发凭据会按 src/secure-credentials.js
 *     契约以 plain:v1:（0600）降级格式落盘；当 Life 启动后首次校验该 Token 时，
 *     src/secure.js 会自动将其无缝迁移为系统加密（如 Windows DPAPI）密文。
 */
const os = require('os');
const path = require('path');
const { createVisitorStore } = require('../src/peer-visitors');

/**
 * 解析 Life 的 userData 数据目录。
 * 优先级：显式参数 --data-dir > 环境变量 LIFE_DATA_DIR > 各平台默认 userData 目录。
 * @param {string} [explicitDir]
 * @returns {string}
 */
function resolveDefaultDataDir(explicitDir) {
  if (typeof explicitDir === 'string' && explicitDir.trim()) {
    return path.resolve(explicitDir.trim());
  }
  const envDir = process.env.LIFE_DATA_DIR;
  if (typeof envDir === 'string' && envDir.trim()) {
    return path.resolve(envDir.trim());
  }
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(base, 'Life');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Life');
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdg, 'Life');
}

const VALUE_FLAGS = new Set(['name', 'role', 'kind', 'caps', 'data-dir']);

/**
 * 解析命令行参数，支持位置参数、--flag value 与 --flag=value 形式。
 * @param {string[]} argv
 * @returns {{ positional: string[], flags: Record<string, string|boolean>, error?: string }}
 */
function parseArgs(argv) {
  const list = Array.isArray(argv) ? argv : [];
  const positional = [];
  const flags = {};

  for (let i = 0; i < list.length; i++) {
    const arg = String(list[i]);
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        const key = arg.slice(2, eqIdx);
        const val = arg.slice(eqIdx + 1);
        if (!VALUE_FLAGS.has(key)) {
          return { positional, flags, error: `未知选项: --${key}` };
        }
        flags[key] = val;
        continue;
      }
      const key = arg.slice(2);
      if (!VALUE_FLAGS.has(key)) {
        return { positional, flags, error: `未知选项: --${key}` };
      }
      if (i + 1 >= list.length || String(list[i + 1]).startsWith('-')) {
        return { positional, flags, error: `选项 --${key} 缺少参数值` };
      }
      flags[key] = String(list[++i]);
      continue;
    }
    positional.push(arg);
  }

  return { positional, flags };
}

function formatUsage() {
  return [
    '用法:',
    '  node tools/peer-register.js list [--data-dir <dir>]',
    '  node tools/peer-register.js register <peerId> --name <displayName> [--role <roleHint>] [--kind <actorKind>] [--caps <c1,c2>] [--data-dir <dir>]',
    '  node tools/peer-register.js rotate <peerId> [--data-dir <dir>]',
    '  node tools/peer-register.js revoke <peerId> [--data-dir <dir>]',
    '  node tools/peer-register.js --help',
    '',
    '说明:',
    '  - <peerId>: 2~40 位小写字母/数字/下划线/连字符（禁止 owner/user/system 等保留词）',
    '  - --kind: 可选 external_agent | sensor | device | robot（默认 external_agent）',
    '  - --caps: 逗号分隔的能力列表；缺省使用默认最小权限 peer.status.read,peer.message.send',
    '  - --data-dir: 覆盖数据目录（也可通过环境变量 LIFE_DATA_DIR 指定）'
  ].join('\n');
}

function printTokenGuidance(writeOut, encrypted) {
  writeOut('');
  writeOut('⚠️ 安全提示：以上 Bearer Token 仅在本次签发时显示一次，请立即复制保存并清空终端（PowerShell 可执行 Clear-Host 或 cls）。');
  if (!encrypted) {
    writeOut('ℹ️ 存储说明：当前处于纯 Node 环境（无 Electron safeStorage），凭据已按 plain:v1: 降级格式（0600）写入；Life 启动后首次验证该 Token 时，src/secure.js 会自动将其迁移为系统加密（如 Windows DPAPI）密文。');
  }
}

/**
 * 执行 CLI 子命令并返回进程退出码（0 表示成功，非 0 表示失败）。
 * @param {string[]} argv
 * @param {{ stdout?: (line: string) => void, stderr?: (line: string) => void }} [io]
 * @returns {number}
 */
function runCli(argv, io = {}) {
  const writeOut = typeof io.stdout === 'function'
    ? io.stdout
    : (line) => process.stdout.write(String(line) + '\n');
  const writeErr = typeof io.stderr === 'function'
    ? io.stderr
    : (line) => process.stderr.write(String(line) + '\n');

  const parsed = parseArgs(argv);
  if (parsed.error) {
    writeErr(`[错误] ${parsed.error}`);
    writeOut(formatUsage());
    return 1;
  }

  const { positional, flags } = parsed;
  if (flags.help || positional.length === 0) {
    writeOut(formatUsage());
    return 0;
  }

  const cmd = positional[0];
  const dataDir = resolveDefaultDataDir(typeof flags['data-dir'] === 'string' ? flags['data-dir'] : undefined);
  const store = createVisitorStore({ dataDir, getSS: () => null });

  if (cmd === 'list') {
    const peers = store.listPeers();
    writeOut(`数据目录: ${dataDir}`);
    writeOut(`档案文件: ${store.filePath}`);
    if (peers.length === 0) {
      writeOut('当前尚无已注册访客。');
      return 0;
    }
    writeOut(`共 ${peers.length} 个访客档案:`);
    for (const p of peers) {
      const caps = Array.isArray(p.capabilities) ? p.capabilities.join(',') : '';
      writeOut(
        `- peerId=${p.peerId} | displayName=${p.displayName} | actorKind=${p.actorKind} | status=${p.status}` +
        ` | capabilities=[${caps}] | interactionCount=${p.interactionCount}` +
        ` | hasToken=${p.hasToken} | encrypted=${p.encrypted}`
      );
    }
    return 0;
  }

  if (cmd === 'register') {
    const peerId = positional[1];
    if (!peerId) {
      writeErr('[错误] MISSING_PEER_ID: register 子命令需要提供 <peerId>');
      writeOut(formatUsage());
      return 1;
    }
    const input = { peerId };
    if (typeof flags.name === 'string') input.displayName = flags.name;
    if (typeof flags.role === 'string') input.roleHint = flags.role;
    if (typeof flags.kind === 'string') input.actorKind = flags.kind;
    if (typeof flags.caps === 'string') {
      input.capabilities = flags.caps.split(',').map((s) => s.trim()).filter(Boolean);
    }

    const res = store.registerPeer(input);
    if (!res || !res.ok) {
      writeErr(`[错误] ${(res && res.errorType) || 'REGISTER_FAILED'}: ${(res && res.error) || '注册访客失败'}`);
      return 1;
    }

    const p = res.peer;
    writeOut('访客注册成功:');
    writeOut(`  peerId:       ${p.peerId}`);
    writeOut(`  displayName:  ${p.displayName}`);
    writeOut(`  actorKind:    ${p.actorKind}`);
    writeOut(`  roleHint:     ${p.roleHint || '(空)'}`);
    writeOut(`  capabilities: ${(p.capabilities || []).join(', ')}`);
    writeOut(`  visitors.json: ${store.filePath}`);
    writeOut(`  Bearer Token: ${res.token}`);
    printTokenGuidance(writeOut, res.encrypted === true);
    return 0;
  }

  if (cmd === 'rotate') {
    const peerId = positional[1];
    if (!peerId) {
      writeErr('[错误] MISSING_PEER_ID: rotate 子命令需要提供 <peerId>');
      writeOut(formatUsage());
      return 1;
    }
    const res = store.issuePeerToken(peerId);
    if (!res || !res.ok) {
      writeErr(`[错误] ${(res && res.errorType) || 'ROTATE_FAILED'}: ${(res && res.error) || '重新签发 Token 失败'}`);
      return 1;
    }
    writeOut(`已为 ${res.peerId} 重新签发 Bearer Token:`);
    writeOut(`  Bearer Token: ${res.token}`);
    printTokenGuidance(writeOut, res.encrypted === true);
    return 0;
  }

  if (cmd === 'revoke') {
    const peerId = positional[1];
    if (!peerId) {
      writeErr('[错误] MISSING_PEER_ID: revoke 子命令需要提供 <peerId>');
      writeOut(formatUsage());
      return 1;
    }
    const res = store.revokePeer(peerId);
    if (!res || !res.ok) {
      writeErr(`[错误] ${(res && res.errorType) || 'REVOKE_FAILED'}: 吊销访客失败`);
      return 1;
    }
    const p = res.peer || { peerId, status: 'revoked', hasToken: false };
    writeOut(`已吊销访客: peerId=${p.peerId} | status=${p.status} | hasToken=${p.hasToken}`);
    return 0;
  }

  writeErr(`[错误] 未知子命令: ${cmd}`);
  writeOut(formatUsage());
  return 1;
}

module.exports = {
  resolveDefaultDataDir,
  parseArgs,
  runCli
};

if (require.main === module) {
  process.exit(runCli(process.argv.slice(2)));
}

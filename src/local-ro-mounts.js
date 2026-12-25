/**
 * src/local-ro-mounts.js — v3.x Phase 2A 原生本地只读挂载（roMounts）与强制分片阅读三能力
 *
 * 铁律：
 * 1. 纯只读、零写盘、零第三方依赖、零后台定时器（守 D-001）；
 * 2. 复用 agent-executor.js 的 resolveRealPath / isPathInsideRoot / isMalformedWindowsPath /
 *    ALLOWED_READ_EXTENSIONS / DEFAULT_MAX_READ_BYTES 与 redact.js 的 redactSecrets；
 * 3. 严禁挂载文件系统根、高危系统目录、以及与 userDataDir 重叠或互为祖先的目录（防自读凭据）；
 * 4. 全部返回结果强制携带 provenance: { untrustedObservation: true, source: 'obs:local:' + mountId }
 *    与 epistemicOrigin: 'excursion_external'，绝不返回宿主绝对路径，绝不提供全文件倾倒接口。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const {
  resolveRealPath,
  isPathInsideRoot,
  isMalformedWindowsPath,
  ALLOWED_READ_EXTENSIONS,
  DEFAULT_MAX_READ_BYTES
} = require('./agent-executor');
const { redactSecrets } = require('./redact');
const { EPISTEMIC_ORIGINS } = require('./memory-participant');

const MAX_RO_MOUNTS = 8;
const MOUNT_ID_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,23}$/;
const MAX_LABEL_CHARS = 40;

const LOCAL_RO_CAPABILITIES = Object.freeze([
  'local.list',
  'local.search',
  'local.read_range',
  'local.find_files',
  'local.outline'
]);

const LOCAL_RO_READ_EXTENSIONS = Object.freeze(Array.from(new Set([
  ...ALLOWED_READ_EXTENSIONS,
  '.yml', '.yaml', '.js', '.mjs', '.cjs', '.ts',
  '.py', '.html', '.css', '.xml', '.ini', '.toml'
])));
const LOCAL_RO_READ_EXT_SET = new Set(LOCAL_RO_READ_EXTENSIONS);

const EXTENSIONLESS_RO_ALLOWLIST = new Set([
  'readme', 'license', 'changelog', 'todo', 'notes', 'makefile', 'dockerfile'
]);

const ENV_TEMPLATE_ALLOWLIST = new Set([
  '.env.example', '.env.sample', '.env.template'
]);

const SENSITIVE_ENTRY_NAMES = new Set([
  '.git', 'node_modules', '.ssh', '.gnupg', '.aws', '.kube', 'life-key',
  '.git-credentials', '.credentials.yaml', '_netrc', '.netrc', '.npmrc',
  'login data', 'cookies', 'local state'
]);

const PRIVATE_KEY_NAME_RE = /^id_(?:rsa|ed25519|ecdsa|dsa)(?:\.[^.]+)?$/i;

const DEFAULT_FIND_IGNORED_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'win-unpacked', 'build', '.venv', 'venv',
  '__pycache__', '.next', '.nuxt', 'target', 'out', '$recycle.bin',
  'system volume information', '.ssh', '.aws', '.gnupg', '.kube'
]);

const BINARY_PACKAGE_EXTENSIONS = new Set([
  '.exe', '.dll', '.pak', '.asar', '.zip', '.7z', '.rar', '.tar', '.gz',
  '.iso', '.mp4', '.mkv', '.avi', '.png', '.jpg', '.jpeg', '.webp',
  '.bin', '.dat', '.db', '.sqlite'
]);

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 100;
const MAX_SEARCH_DEPTH = 5;
const DEFAULT_SEARCH_FILES = 200;
const MAX_SEARCH_FILES = 200;
const DEFAULT_SEARCH_MATCHES = 20;
const MAX_SEARCH_MATCHES = 50;
const MAX_SEARCH_SNIPPET_CHARS = 160;
const DEFAULT_READ_LINES = 80;
const MAX_READ_LINES = 200;
const DEFAULT_READ_CHARS = 3000;
const MAX_READ_CHARS = 4000;
const MAX_SEARCH_OUTPUT_CHARS = 4000;
const DEFAULT_FIND_DEPTH = 6;
const MAX_FIND_DEPTH = 8;
const MAX_FIND_VISITED = 2000;
const DEFAULT_FIND_MATCHES = 100;
const MAX_FIND_MATCHES = 200;
const DEFAULT_OUTLINE_ENTRIES = 80;
const MAX_OUTLINE_ENTRIES = 200;
const MAX_OUTLINE_CHARS = 4000;
const MAX_FILE_BYTES = DEFAULT_MAX_READ_BYTES;

function isSensitiveEntryName(name) {
  if (typeof name !== 'string') return true;
  const lower = name.trim().toLowerCase();
  if (!lower) return true;
  if (ENV_TEMPLATE_ALLOWLIST.has(lower)) return false;
  if (SENSITIVE_ENTRY_NAMES.has(lower)) return true;
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  if (PRIVATE_KEY_NAME_RE.test(lower)) return true;
  if (
    lower.endsWith('.key') || lower.endsWith('.pem') ||
    lower.endsWith('.p12') || lower.endsWith('.pfx') ||
    lower.endsWith('.jks') || lower.endsWith('.kdbx')
  ) return true;
  return false;
}

function isReadableFileName(fileName) {
  if (typeof fileName !== 'string') return false;
  const lower = fileName.trim().toLowerCase();
  if (ENV_TEMPLATE_ALLOWLIST.has(lower)) return true;
  if (isSensitiveEntryName(fileName)) return false;
  const ext = path.extname(fileName).toLowerCase();
  if (!ext) {
    return EXTENSIONLESS_RO_ALLOWLIST.has(lower);
  }
  return LOCAL_RO_READ_EXT_SET.has(ext);
}

const WIN_DRIVE_ABS_RE = /^[a-zA-Z]:[\\/]/;

function resolveCrossPlatformPath(rawPath) {
  const trimmed = String(rawPath || '').trim();
  return WIN_DRIVE_ABS_RE.test(trimmed) ? path.win32.resolve(trimmed) : path.resolve(trimmed);
}

function parseCrossPlatformPath(resolvedPath) {
  return WIN_DRIVE_ABS_RE.test(resolvedPath) ? path.win32.parse(resolvedPath) : path.parse(resolvedPath);
}

function hasMalformedAbsoluteRoot(rawPath) {
  if (typeof rawPath !== 'string') return true;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0') || /[\u0000-\u001F\u007F]/.test(trimmed)) return true;
  if (!path.isAbsolute(trimmed) && !WIN_DRIVE_ABS_RE.test(trimmed)) return true;
  // 拒绝 UNC 网络共享路径 \\server\share
  if (/^\\\\/.test(trimmed) || /^\/\//.test(trimmed)) return true;
  // 剥离合法 Windows 盘符前缀（如 C:\）后再检查 ADS 冒号、保留名与畸形尾部
  const body = WIN_DRIVE_ABS_RE.test(trimmed) ? trimmed.slice(3) : trimmed.replace(/^\/+/, '');
  if (body.includes(':')) return true;
  if (body && isMalformedWindowsPath(body)) return true;
  const segs = body.split(/[\\/]+/).filter(Boolean);
  for (const seg of segs) {
    if (seg === '..' || seg === '.') return true;
    if (WINDOWS_RESERVED_NAME_RE.test(seg)) return true;
  }
  return false;
}

function isHardForbiddenTargetPath(realAbsPath, opts = {}) {
  if (typeof realAbsPath !== 'string' || !realAbsPath.trim()) return true;
  const resolved = resolveCrossPlatformPath(realAbsPath);
  const slashNorm = resolved.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

  // 1. 高危 Windows 系统目录及其任意深层子路径
  if (/^[a-z]:\/(?:windows|program files|program files \(x86\)|programdata|system volume information|\$recycle\.bin)(?:\/|$)/.test(slashNorm)) {
    return true;
  }
  // 2. 任意深层 AppData（覆盖浏览器 Login Data / Cookies / Local State / Roaming / LocalLow / 凭据库等；
  //    仅放行 AppData/Local/Temp/<子目录> 以兼容 Windows 临时测试工作目录，Temp 根自身仍禁）
  if (/^[a-z]:\/users\/[^/]+\/appdata(?:\/|$)/.test(slashNorm)) {
    if (!/^[a-z]:\/users\/[^/]+\/appdata\/local\/temp\/[^/]+/.test(slashNorm)) {
      return true;
    }
  }
  // 3. 任意位置的敏感凭据子目录或凭据文件
  if (/(?:^|\/)(?:\.ssh|\.aws|\.gnupg|\.kube)(?:\/|$)/.test(slashNorm)) {
    return true;
  }
  if (/(?:^|\/)\.dsh\/\.credentials\.yaml$/.test(slashNorm)) {
    return true;
  }
  // 4. 高危 POSIX 系统目录及其任意深层子路径
  if (/^\/(?:etc|var|usr|bin|sbin|lib|lib64|proc|sys|dev|boot|root|system|library)(?:\/|$)/.test(slashNorm)) {
    return true;
  }
  // 5. 若提供 userDataDir，双向绝不允许重叠（词法 + realPath 双重防护）
  if (opts && typeof opts.userDataDir === 'string' && opts.userDataDir.trim()) {
    const fsImpl = opts.fs || fs;
    const lexicalUserData = path.resolve(opts.userDataDir.trim());
    const realUserData = safeRealPath(opts.userDataDir.trim(), fsImpl);
    if (
      isPathInsideRoot(resolved, lexicalUserData) ||
      isPathInsideRoot(lexicalUserData, resolved) ||
      isPathInsideRoot(resolved, realUserData) ||
      isPathInsideRoot(realUserData, resolved)
    ) {
      return true;
    }
  }
  return false;
}

function isForbiddenRootPath(absPath, opts = {}) {
  if (typeof absPath !== 'string' || !absPath.trim()) return true;
  const resolved = resolveCrossPlatformPath(absPath);
  const parsed = parseCrossPlatformPath(resolved);
  const allowDriveRoot = Boolean(opts && opts.allowDriveRoot === true);

  // 1. 文件系统根：默认全拒；仅显式 allowDriveRoot: true 且为非系统数据盘根（绝非 / 与 C:\ / SystemDrive）时放行
  if (parsed.root === resolved) {
    if (!allowDriveRoot) return true;
    if (/^[a-zA-Z]:[\\/]?$/.test(resolved)) {
      const driveLetter = resolved.slice(0, 2).toUpperCase();
      const sysDrive = String(process.env.SystemDrive || 'C:').slice(0, 2).toUpperCase();
      if (driveLetter === 'C:' || driveLetter === sysDrive) return true;
      return false;
    }
    return true;
  }

  if (isHardForbiddenTargetPath(resolved)) return true;

  const slashNorm = resolved.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  if (/^[a-z]:\/users(?:\/[^/]+)?$/.test(slashNorm)) {
    return true;
  }
  if (/^\/(?:home|users)(?:\/[^/]+)?$/.test(slashNorm)) {
    return true;
  }
  return false;
}

function sanitizeMountLabel(raw, fallback) {
  const s = typeof raw === 'string'
    ? raw.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim()
    : '';
  const val = s || fallback;
  return val.length > MAX_LABEL_CHARS ? val.slice(0, MAX_LABEL_CHARS) : val;
}

/**
 * 纯词法清洗 localReadOnlyMounts 配置列表（供 config.js 复用，零磁盘 I/O）。
 */
function sanitizeLocalReadOnlyMounts(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seenIds = new Set();
  for (const item of raw) {
    if (out.length >= MAX_RO_MOUNTS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const mountId = typeof item.mountId === 'string' ? item.mountId.trim() : '';
    if (!MOUNT_ID_RE.test(mountId) || seenIds.has(mountId)) continue;
    const rawRoot = typeof item.rootPath === 'string' ? item.rootPath.trim() : '';
    if (hasMalformedAbsoluteRoot(rawRoot)) continue;
    const normalizedRoot = resolveCrossPlatformPath(rawRoot);
    const allowDriveRoot = item.allowDriveRoot === true;
    if (isForbiddenRootPath(normalizedRoot, { allowDriveRoot })) continue;
    seenIds.add(mountId);
    const entry = {
      mountId,
      rootPath: normalizedRoot,
      label: sanitizeMountLabel(item.label, mountId)
    };
    if (allowDriveRoot) entry.allowDriveRoot = true;
    out.push(entry);
  }
  return out;
}

function makeProvenance(mountId) {
  return Object.freeze({
    untrustedObservation: true,
    source: 'obs:local:' + mountId
  });
}

function safeRealPath(p, fsImpl) {
  try {
    const rp = resolveRealPath(p, fsImpl);
    return rp || path.resolve(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * 运行时物理校验挂载点：校验非符号链接真实目录、realPath 穿透、非高危系统目录、
 * 以及与 userDataDir 双向绝不重叠（既不能在 userDataDir 内，也不能包含 userDataDir）。
 */
function resolveValidatedMount(mounts, mountId, opts = {}) {
  const fsImpl = (opts && opts.fs) ? opts.fs : fs;
  const cleanId = typeof mountId === 'string' ? mountId.trim() : '';
  if (!MOUNT_ID_RE.test(cleanId)) {
    return { ok: false, code: 'INVALID_MOUNT_ID', error: 'INVALID_MOUNT_ID' };
  }
  const cleanList = sanitizeLocalReadOnlyMounts(mounts);
  const found = cleanList.find((m) => m.mountId === cleanId);
  if (!found) {
    return { ok: false, code: 'MOUNT_NOT_FOUND', error: 'MOUNT_NOT_FOUND' };
  }

  let lst;
  try {
    lst = fsImpl.lstatSync(found.rootPath);
  } catch {
    return { ok: false, code: 'MOUNT_UNAVAILABLE', error: 'MOUNT_UNAVAILABLE' };
  }
  if (!lst || (typeof lst.isSymbolicLink === 'function' && lst.isSymbolicLink())) {
    return { ok: false, code: 'SYMLINK_ESCAPE', error: 'SYMLINK_ESCAPE' };
  }
  if (typeof lst.isDirectory !== 'function' || !lst.isDirectory()) {
    return { ok: false, code: 'MOUNT_NOT_DIRECTORY', error: 'MOUNT_NOT_DIRECTORY' };
  }

  let realRoot;
  try {
    realRoot = resolveRealPath(found.rootPath, fsImpl);
  } catch {
    return { ok: false, code: 'MOUNT_UNAVAILABLE', error: 'MOUNT_UNAVAILABLE' };
  }
  if (!realRoot) {
    return { ok: false, code: 'MOUNT_UNAVAILABLE', error: 'MOUNT_UNAVAILABLE' };
  }
  if (isForbiddenRootPath(realRoot, { allowDriveRoot: Boolean(found.allowDriveRoot) })) {
    return { ok: false, code: 'FORBIDDEN_MOUNT_ROOT', error: 'FORBIDDEN_MOUNT_ROOT' };
  }

  if (opts && typeof opts.userDataDir === 'string' && opts.userDataDir.trim()) {
    const lexicalUserData = path.resolve(opts.userDataDir.trim());
    const realUserData = safeRealPath(opts.userDataDir.trim(), fsImpl);
    const lexicalOverlap = isPathInsideRoot(found.rootPath, lexicalUserData)
      || isPathInsideRoot(lexicalUserData, found.rootPath)
      || isPathInsideRoot(realRoot, lexicalUserData)
      || isPathInsideRoot(lexicalUserData, realRoot);
    const realOverlap = isPathInsideRoot(realRoot, realUserData)
      || isPathInsideRoot(realUserData, realRoot)
      || isPathInsideRoot(found.rootPath, realUserData)
      || isPathInsideRoot(realUserData, found.rootPath);
    if (lexicalOverlap || realOverlap) {
      return { ok: false, code: 'FORBIDDEN_USERDATA_OVERLAP', error: 'FORBIDDEN_USERDATA_OVERLAP' };
    }
  }

  if (isHardForbiddenTargetPath(realRoot)) {
    return { ok: false, code: 'HARD_FORBIDDEN_PATH', error: 'HARD_FORBIDDEN_PATH' };
  }

  return {
    ok: true,
    mountId: found.mountId,
    label: found.label,
    realRoot
  };
}

/**
 * 校验并解析挂载点内的相对目标路径（防 .. 穿越、绝对路径、ADS 冒号、保留名、敏感段、软链接逃逸）。
 */
function resolveMountRelativeTarget(mountRealRoot, relPath, fsImpl = fs, opts = {}) {
  const raw = relPath == null ? '' : String(relPath).trim();
  if (!raw || raw === '.') {
    return { ok: true, relPath: '', absPath: mountRealRoot, isRoot: true };
  }
  if (raw.includes('\0') || /[\u0000-\u001F\u007F]/.test(raw)) {
    return { ok: false, code: 'INVALID_REL_PATH', error: 'INVALID_REL_PATH' };
  }
  if (path.isAbsolute(raw) || raw.startsWith('/') || raw.startsWith('\\') || /^[a-zA-Z]:/.test(raw)) {
    return { ok: false, code: 'ABSOLUTE_PATH_DENIED', error: 'ABSOLUTE_PATH_DENIED' };
  }
  if (raw.includes(':') || isMalformedWindowsPath(raw)) {
    return { ok: false, code: 'MALFORMED_PATH', error: 'MALFORMED_PATH' };
  }

  const segs = raw.replace(/\\/g, '/').split('/').filter((s) => s.length > 0);
  if (segs.length === 0) {
    return { ok: true, relPath: '', absPath: mountRealRoot, isRoot: true };
  }
  for (const seg of segs) {
    if (seg === '.' || seg === '..') {
      return { ok: false, code: 'PATH_TRAVERSAL_DENIED', error: 'PATH_TRAVERSAL_DENIED' };
    }
    if (WINDOWS_RESERVED_NAME_RE.test(seg)) {
      return { ok: false, code: 'WINDOWS_RESERVED_NAME', error: 'WINDOWS_RESERVED_NAME' };
    }
    if (isSensitiveEntryName(seg)) {
      return { ok: false, code: 'SENSITIVE_PATH_DENIED', error: 'SENSITIVE_PATH_DENIED' };
    }
  }

  // 逐级检查符号链接（防止中间目录或末级文件为 symlink / Junction）
  let cursor = mountRealRoot;
  for (const seg of segs) {
    cursor = path.join(cursor, seg);
    let st;
    try {
      st = fsImpl.lstatSync(cursor);
    } catch {
      return { ok: false, code: 'NOT_FOUND', error: 'NOT_FOUND' };
    }
    if (st && typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) {
      return { ok: false, code: 'SYMLINK_ESCAPE', error: 'SYMLINK_ESCAPE' };
    }
  }

  let realTarget;
  try {
    realTarget = resolveRealPath(cursor, fsImpl);
  } catch {
    return { ok: false, code: 'NOT_FOUND', error: 'NOT_FOUND' };
  }
  if (isHardForbiddenTargetPath(realTarget, { userDataDir: opts && opts.userDataDir, fs: fsImpl })) {
    return { ok: false, code: 'HARD_FORBIDDEN_PATH', error: 'HARD_FORBIDDEN_PATH' };
  }
  if (!isPathInsideRoot(realTarget, mountRealRoot)) {
    return { ok: false, code: 'PATH_ESCAPE', error: 'PATH_ESCAPE' };
  }

  return {
    ok: true,
    relPath: segs.join('/'),
    absPath: realTarget,
    isRoot: false
  };
}

function decodeUtf8TextStrict(buf) {
  if (!Buffer.isBuffer(buf)) return { ok: false, reason: 'NOT_BUFFER' };
  // NUL 字节快速识别二进制文件
  if (buf.indexOf(0) !== -1) return { ok: false, reason: 'BINARY_FILE' };
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    return { ok: true, text: decoder.decode(buf) };
  } catch {
    return { ok: false, reason: 'INVALID_UTF8' };
  }
}

/**
 * 能力 1：local.list — 单层目录列举（跳过符号链接与敏感项，绝不暴露宿主绝对路径）。
 */
function localList(mounts, params = {}, opts = {}) {
  const fsImpl = (opts && opts.fs) ? opts.fs : fs;
  const mv = resolveValidatedMount(mounts, params && params.mountId, opts);
  if (!mv.ok) return mv;

  const target = resolveMountRelativeTarget(mv.realRoot, params && params.relPath, fsImpl, opts);
  if (!target.ok) return target;

  let dirStat;
  try {
    dirStat = fsImpl.lstatSync(target.absPath);
  } catch {
    return { ok: false, code: 'NOT_FOUND', error: 'NOT_FOUND' };
  }
  if (!dirStat || typeof dirStat.isDirectory !== 'function' || !dirStat.isDirectory()) {
    return { ok: false, code: 'NOT_A_DIRECTORY', error: 'NOT_A_DIRECTORY' };
  }

  const rawLimit = Number(params && params.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(MAX_LIST_LIMIT, Math.floor(rawLimit))
    : DEFAULT_LIST_LIMIT;

  let names;
  try {
    names = fsImpl.readdirSync(target.absPath);
  } catch {
    return { ok: false, code: 'READ_DIR_FAILED', error: 'READ_DIR_FAILED' };
  }

  const sortedNames = Array.isArray(names)
    ? names.map((n) => (typeof n === 'string' ? n : (n && n.name ? String(n.name) : ''))).filter(Boolean).sort()
    : [];

  const allEntries = [];
  for (const name of sortedNames) {
    if (isSensitiveEntryName(name) || WINDOWS_RESERVED_NAME_RE.test(name)) continue;
    const childPath = path.join(target.absPath, name);
    let st;
    try {
      st = fsImpl.lstatSync(childPath);
    } catch {
      continue;
    }
    if (!st || (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink())) continue;
    const isDir = typeof st.isDirectory === 'function' && st.isDirectory();
    const isFile = typeof st.isFile === 'function' && st.isFile();
    if (!isDir && !isFile) continue;
    allEntries.push({
      name,
      kind: isDir ? 'dir' : 'file',
      bytes: isFile && Number.isFinite(st.size) ? st.size : 0,
      mtime: Number.isFinite(st.mtimeMs) ? Math.floor(st.mtimeMs) : null
    });
  }

  const truncated = allEntries.length > limit;
  const entries = truncated ? allEntries.slice(0, limit) : allEntries;

  return {
    ok: true,
    mountId: mv.mountId,
    relPath: target.relPath,
    entries,
    truncated,
    totalCount: allEntries.length,
    provenance: makeProvenance(mv.mountId),
    epistemicOrigin: EPISTEMIC_ORIGINS.EXCURSION_EXTERNAL
  };
}

/**
 * 能力 2：local.search — 有界字面不区分大小写检索（禁用正则防 ReDoS，全出口过 redactSecrets）。
 */
function localSearch(mounts, params = {}, opts = {}) {
  const fsImpl = (opts && opts.fs) ? opts.fs : fs;
  const mv = resolveValidatedMount(mounts, params && params.mountId, opts);
  if (!mv.ok) return mv;

  const queryRaw = typeof (params && params.query) === 'string' ? params.query.trim() : '';
  if (!queryRaw || queryRaw.length > 200) {
    return { ok: false, code: 'INVALID_QUERY', error: 'INVALID_QUERY' };
  }
  const queryLower = queryRaw.toLowerCase();

  const target = resolveMountRelativeTarget(mv.realRoot, params && params.relPath, fsImpl, opts);
  if (!target.ok) return target;

  const rawMaxMatches = Number(params && params.maxMatches);
  const maxMatches = Number.isFinite(rawMaxMatches) && rawMaxMatches > 0
    ? Math.min(MAX_SEARCH_MATCHES, Math.floor(rawMaxMatches))
    : DEFAULT_SEARCH_MATCHES;
  const rawMaxFiles = Number(params && params.maxFiles);
  const maxFiles = Number.isFinite(rawMaxFiles) && rawMaxFiles > 0
    ? Math.min(MAX_SEARCH_FILES, Math.floor(rawMaxFiles))
    : DEFAULT_SEARCH_FILES;

  const matches = [];
  let scannedFiles = 0;
  let totalOutputChars = 0;
  let truncated = false;

  const scanFile = (absFile, relFile) => {
    if (scannedFiles >= maxFiles || matches.length >= maxMatches || totalOutputChars >= MAX_SEARCH_OUTPUT_CHARS) {
      truncated = true;
      return;
    }
    const baseName = path.basename(relFile);
    if (!isReadableFileName(baseName)) return;
    let st;
    try {
      st = fsImpl.lstatSync(absFile);
    } catch {
      return;
    }
    if (!st || (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink())) return;
    if (typeof st.isFile !== 'function' || !st.isFile()) return;
    if (!Number.isFinite(st.size) || st.size > MAX_FILE_BYTES) return;

    let realFile;
    try {
      realFile = resolveRealPath(absFile, fsImpl);
    } catch {
      return;
    }
    if (!isPathInsideRoot(realFile, mv.realRoot)) return;

    scannedFiles++;
    let buf;
    try {
      buf = fsImpl.readFileSync(realFile);
    } catch {
      return;
    }
    const dec = decodeUtf8TextStrict(buf);
    if (!dec.ok) return;

    const lines = dec.text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (matches.length >= maxMatches || totalOutputChars >= MAX_SEARCH_OUTPUT_CHARS) {
        truncated = true;
        return;
      }
      const line = lines[i];
      if (line.toLowerCase().indexOf(queryLower) === -1) continue;
      // 先整行脱敏再切片，防止长密钥跨 160 字切口丢失前缀逃过脱敏正则
      const safeLine = redactSecrets(line.trim());
      const safeIdx = safeLine.toLowerCase().indexOf(queryLower);
      let snippet = safeLine;
      if (snippet.length > MAX_SEARCH_SNIPPET_CHARS) {
        const start = safeIdx >= 0 ? Math.max(0, safeIdx - 40) : 0;
        snippet = snippet.slice(start, start + MAX_SEARCH_SNIPPET_CHARS);
      }
      const remaining = MAX_SEARCH_OUTPUT_CHARS - totalOutputChars;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      if (snippet.length > remaining) {
        snippet = snippet.slice(0, remaining);
        truncated = true;
      }
      totalOutputChars += snippet.length;
      matches.push({
        relPath: relFile,
        lineNo: i + 1,
        snippet
      });
    }
  };

  const walk = (absDir, relDir, depth) => {
    if (depth > MAX_SEARCH_DEPTH) {
      truncated = true;
      return;
    }
    if (scannedFiles >= maxFiles || matches.length >= maxMatches || totalOutputChars >= MAX_SEARCH_OUTPUT_CHARS) {
      truncated = true;
      return;
    }
    let names;
    try {
      names = fsImpl.readdirSync(absDir);
    } catch {
      return;
    }
    const sorted = Array.isArray(names)
      ? names.map((n) => (typeof n === 'string' ? n : (n && n.name ? String(n.name) : ''))).filter(Boolean).sort()
      : [];
    for (const name of sorted) {
      if (scannedFiles >= maxFiles || matches.length >= maxMatches || totalOutputChars >= MAX_SEARCH_OUTPUT_CHARS) {
        truncated = true;
        return;
      }
      if (isSensitiveEntryName(name) || WINDOWS_RESERVED_NAME_RE.test(name)) continue;
      const childAbs = path.join(absDir, name);
      const childRel = relDir ? (relDir + '/' + name) : name;
      let st;
      try {
        st = fsImpl.lstatSync(childAbs);
      } catch {
        continue;
      }
      if (!st || (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink())) continue;
      if (typeof st.isDirectory === 'function' && st.isDirectory()) {
        walk(childAbs, childRel, depth + 1);
      } else if (typeof st.isFile === 'function' && st.isFile()) {
        scanFile(childAbs, childRel);
      }
    }
  };

  let targetStat;
  try {
    targetStat = fsImpl.lstatSync(target.absPath);
  } catch {
    return { ok: false, code: 'NOT_FOUND', error: 'NOT_FOUND' };
  }
  if (targetStat && typeof targetStat.isFile === 'function' && targetStat.isFile()) {
    scanFile(target.absPath, target.relPath);
  } else if (targetStat && typeof targetStat.isDirectory === 'function' && targetStat.isDirectory()) {
    walk(target.absPath, target.relPath, 0);
  } else {
    return { ok: false, code: 'NOT_FOUND', error: 'NOT_FOUND' };
  }

  return {
    ok: true,
    mountId: mv.mountId,
    relPath: target.relPath,
    query: queryRaw,
    matches,
    scannedFiles,
    truncated,
    provenance: makeProvenance(mv.mountId),
    epistemicOrigin: EPISTEMIC_ORIGINS.EXCURSION_EXTERNAL
  };
}

/**
 * 能力 3：local.read_range — 强制按行号与字符上限分片阅读（绝不倾倒整文件，全出口过 redactSecrets）。
 */
function localReadRange(mounts, params = {}, opts = {}) {
  const fsImpl = (opts && opts.fs) ? opts.fs : fs;
  const mv = resolveValidatedMount(mounts, params && params.mountId, opts);
  if (!mv.ok) return mv;

  const rawRel = params && params.relPath;
  if (typeof rawRel !== 'string' || !rawRel.trim()) {
    return { ok: false, code: 'MISSING_REL_PATH', error: 'MISSING_REL_PATH' };
  }
  const target = resolveMountRelativeTarget(mv.realRoot, rawRel, fsImpl, opts);
  if (!target.ok) return target;
  if (target.isRoot) {
    return { ok: false, code: 'NOT_A_FILE', error: 'NOT_A_FILE' };
  }

  const baseName = path.basename(target.relPath);
  if (!isReadableFileName(baseName)) {
    return { ok: false, code: 'DISALLOWED_EXTENSION', error: 'DISALLOWED_EXTENSION' };
  }

  let st;
  try {
    st = fsImpl.lstatSync(target.absPath);
  } catch {
    return { ok: false, code: 'NOT_FOUND', error: 'NOT_FOUND' };
  }
  if (!st || (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink())) {
    return { ok: false, code: 'SYMLINK_ESCAPE', error: 'SYMLINK_ESCAPE' };
  }
  if (typeof st.isFile !== 'function' || !st.isFile()) {
    return { ok: false, code: 'NOT_A_FILE', error: 'NOT_A_FILE' };
  }
  if (!Number.isFinite(st.size) || st.size > MAX_FILE_BYTES) {
    return { ok: false, code: 'FILE_TOO_LARGE', error: 'FILE_TOO_LARGE' };
  }

  let buf;
  try {
    buf = fsImpl.readFileSync(target.absPath);
  } catch {
    return { ok: false, code: 'READ_FAILED', error: 'READ_FAILED' };
  }
  const dec = decodeUtf8TextStrict(buf);
  if (!dec.ok) {
    return { ok: false, code: dec.reason, error: dec.reason };
  }

  const lines = dec.text.split(/\r?\n/);
  const totalLines = lines.length;
  const totalChars = dec.text.length;

  const rawStart = Number(params && params.startLine);
  const startLine = Number.isFinite(rawStart) && rawStart >= 1 ? Math.floor(rawStart) : 1;
  const rawLineCount = Number(params && params.lineCount);
  const lineCount = Number.isFinite(rawLineCount) && rawLineCount > 0
    ? Math.min(MAX_READ_LINES, Math.floor(rawLineCount))
    : DEFAULT_READ_LINES;
  const rawMaxChars = Number(params && params.maxChars);
  const maxChars = Number.isFinite(rawMaxChars) && rawMaxChars > 0
    ? Math.min(MAX_READ_CHARS, Math.floor(rawMaxChars))
    : DEFAULT_READ_CHARS;

  const sliceStart = Math.min(startLine - 1, totalLines);
  const sliceEnd = Math.min(sliceStart + lineCount, totalLines);
  let content = lines.slice(sliceStart, sliceEnd).join('\n');
  let truncated = sliceEnd < totalLines;
  content = redactSecrets(content);
  if (content.length > maxChars) {
    content = content.slice(0, maxChars);
    truncated = true;
  }
  const endLine = sliceEnd > sliceStart ? sliceEnd : startLine;

  return {
    ok: true,
    mountId: mv.mountId,
    relPath: target.relPath,
    startLine,
    endLine,
    totalLines,
    totalChars,
    truncated,
    content,
    provenance: makeProvenance(mv.mountId),
    epistemicOrigin: EPISTEMIC_ORIGINS.EXCURSION_EXTERNAL
  };
}

/**
 * 纯确定性通配符匹配（仅支持 * 与 ?，合并连续 * 防止 ReDoS，长度 <=80，不区分大小写）。
 */
function matchSimpleGlob(name, pattern) {
  if (!pattern || typeof pattern !== 'string') return true;
  const trimmed = pattern.trim().slice(0, 80);
  if (!trimmed || trimmed === '*') return true;
  const collapsed = trimmed.replace(/\*+/g, '*');
  const escaped = collapsed.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  try {
    return new RegExp('^' + escaped + '$', 'i').test(String(name || ''));
  } catch {
    return false;
  }
}

/**
 * 能力 4：local.find_files — 多盘防卡死文件定位（忽略重型目录与二进制大包，深度/条目/命中 200 硬上限）。
 */
function localFindFiles(mounts, params = {}, opts = {}) {
  const fsImpl = (opts && opts.fs) ? opts.fs : fs;
  const mv = resolveValidatedMount(mounts, params && params.mountId, opts);
  if (!mv.ok) return mv;

  const target = resolveMountRelativeTarget(mv.realRoot, params && params.relPath, fsImpl, opts);
  if (!target.ok) return target;

  let dirStat;
  try {
    dirStat = fsImpl.lstatSync(target.absPath);
  } catch {
    return { ok: false, code: 'NOT_FOUND', error: 'NOT_FOUND' };
  }
  if (!dirStat || typeof dirStat.isDirectory !== 'function' || !dirStat.isDirectory()) {
    return { ok: false, code: 'NOT_A_DIRECTORY', error: 'NOT_A_DIRECTORY' };
  }

  const namePattern = typeof (params && params.namePattern) === 'string' ? params.namePattern.trim().slice(0, 80) : '';
  const extFilter = Array.isArray(params && params.extensions) && params.extensions.length > 0
    ? new Set(params.extensions
        .filter((e) => typeof e === 'string' && e.trim())
        .map((e) => {
          const s = e.trim().toLowerCase();
          return s.startsWith('.') ? s : ('.' + s);
        }))
    : null;
  const rawMaxDepth = Number(params && params.maxDepth);
  const maxDepth = Number.isFinite(rawMaxDepth) && rawMaxDepth > 0
    ? Math.max(1, Math.min(MAX_FIND_DEPTH, Math.floor(rawMaxDepth)))
    : DEFAULT_FIND_DEPTH;
  const rawMaxMatches = Number(params && params.maxMatches);
  const maxMatches = Number.isFinite(rawMaxMatches) && rawMaxMatches > 0
    ? Math.max(1, Math.min(MAX_FIND_MATCHES, Math.floor(rawMaxMatches)))
    : DEFAULT_FIND_MATCHES;

  const matches = [];
  let visitedCount = 0;
  let truncated = false;

  const walk = (absDir, relDir, depth) => {
    if (depth > maxDepth || visitedCount >= MAX_FIND_VISITED || matches.length >= maxMatches) {
      truncated = true;
      return;
    }
    let names;
    try {
      names = fsImpl.readdirSync(absDir);
    } catch {
      return;
    }
    const sorted = Array.isArray(names)
      ? names.map((n) => (typeof n === 'string' ? n : (n && n.name ? String(n.name) : ''))).filter(Boolean).sort()
      : [];
    for (const name of sorted) {
      if (visitedCount >= MAX_FIND_VISITED || matches.length >= maxMatches) {
        truncated = true;
        return;
      }
      const lower = name.toLowerCase();
      if (isSensitiveEntryName(name) || WINDOWS_RESERVED_NAME_RE.test(name)) continue;
      const childAbs = path.join(absDir, name);
      const childRel = relDir ? (relDir + '/' + name) : name;
      let st;
      try {
        st = fsImpl.lstatSync(childAbs);
      } catch {
        continue;
      }
      if (!st || (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink())) continue;
      visitedCount += 1;
      if (typeof st.isDirectory === 'function' && st.isDirectory()) {
        if (DEFAULT_FIND_IGNORED_DIRS.has(lower)) continue;
        walk(childAbs, childRel, depth + 1);
      } else if (typeof st.isFile === 'function' && st.isFile()) {
        const ext = path.extname(name).toLowerCase();
        if (BINARY_PACKAGE_EXTENSIONS.has(ext)) continue;
        if (extFilter && !extFilter.has(ext)) continue;
        if (namePattern && !matchSimpleGlob(name, namePattern)) continue;
        let realFile;
        try {
          realFile = resolveRealPath(childAbs, fsImpl);
        } catch {
          continue;
        }
        if (isHardForbiddenTargetPath(realFile, { userDataDir: opts && opts.userDataDir, fs: fsImpl })) continue;
        if (!isPathInsideRoot(realFile, mv.realRoot)) continue;
        matches.push({
          relPath: childRel,
          name,
          bytes: Number.isFinite(st.size) ? st.size : 0,
          ext
        });
      }
    }
  };

  walk(target.absPath, target.relPath, 0);

  return {
    ok: true,
    mountId: mv.mountId,
    relPath: target.relPath,
    matches,
    visitedCount,
    truncated,
    hint: truncated ? '结果已按深度/条目或 200 条上限截断，请指定更具体的 relPath、namePattern 或 extensions。' : null,
    provenance: makeProvenance(mv.mountId),
    epistemicOrigin: EPISTEMIC_ORIGINS.EXCURSION_EXTERNAL
  };
}

/**
 * 能力 5：local.outline — 确定性文档/代码大纲速览（Markdown 标题 / 代码签名 / 文本首尾，<=4000 字）。
 */
function localOutline(mounts, params = {}, opts = {}) {
  const fsImpl = (opts && opts.fs) ? opts.fs : fs;
  const mv = resolveValidatedMount(mounts, params && params.mountId, opts);
  if (!mv.ok) return mv;

  const rawRel = params && params.relPath;
  if (typeof rawRel !== 'string' || !rawRel.trim()) {
    return { ok: false, code: 'MISSING_REL_PATH', error: 'MISSING_REL_PATH' };
  }
  const target = resolveMountRelativeTarget(mv.realRoot, rawRel, fsImpl, opts);
  if (!target.ok) return target;
  if (target.isRoot) {
    return { ok: false, code: 'NOT_A_FILE', error: 'NOT_A_FILE' };
  }

  const baseName = path.basename(target.relPath);
  if (!isReadableFileName(baseName)) {
    return { ok: false, code: 'DISALLOWED_EXTENSION', error: 'DISALLOWED_EXTENSION' };
  }

  let st;
  try {
    st = fsImpl.lstatSync(target.absPath);
  } catch {
    return { ok: false, code: 'NOT_FOUND', error: 'NOT_FOUND' };
  }
  if (!st || (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink())) {
    return { ok: false, code: 'SYMLINK_ESCAPE', error: 'SYMLINK_ESCAPE' };
  }
  if (typeof st.isFile !== 'function' || !st.isFile()) {
    return { ok: false, code: 'NOT_A_FILE', error: 'NOT_A_FILE' };
  }
  if (!Number.isFinite(st.size) || st.size > MAX_FILE_BYTES) {
    return { ok: false, code: 'FILE_TOO_LARGE', error: 'FILE_TOO_LARGE' };
  }

  let buf;
  try {
    buf = fsImpl.readFileSync(target.absPath);
  } catch {
    return { ok: false, code: 'READ_FAILED', error: 'READ_FAILED' };
  }
  const dec = decodeUtf8TextStrict(buf);
  if (!dec.ok) {
    return { ok: false, code: dec.reason, error: dec.reason };
  }

  const rawMaxEntries = Number(params && params.maxEntries);
  const maxEntries = Number.isFinite(rawMaxEntries) && rawMaxEntries > 0
    ? Math.max(10, Math.min(MAX_OUTLINE_ENTRIES, Math.floor(rawMaxEntries)))
    : DEFAULT_OUTLINE_ENTRIES;
  const rawMaxChars = Number(params && params.maxChars);
  const maxChars = Number.isFinite(rawMaxChars) && rawMaxChars > 0
    ? Math.max(256, Math.min(MAX_OUTLINE_CHARS, Math.floor(rawMaxChars)))
    : MAX_OUTLINE_CHARS;

  const lines = dec.text.split(/\r?\n/);
  const totalLines = lines.length;
  const ext = path.extname(baseName).toLowerCase();
  const entries = [];
  let usedChars = 0;
  let truncated = false;

  const pushEntry = (lineNo, kind, rawText) => {
    if (entries.length >= maxEntries || usedChars >= maxChars) {
      truncated = true;
      return false;
    }
    let clean = redactSecrets(String(rawText || '').trim()).slice(0, 200);
    const remain = maxChars - usedChars;
    if (clean.length > remain) {
      clean = clean.slice(0, remain);
      truncated = true;
    }
    usedChars += clean.length;
    entries.push({ lineNo, kind, text: clean });
    return true;
  };

  if (ext === '.md' || ext === '.markdown') {
    let inFence = false;
    let fenceMarker = '';
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      const fenceMatch = /^(```+|~~~+)/.exec(trimmed);
      if (fenceMatch) {
        const ch = fenceMatch[1][0];
        if (!inFence) {
          inFence = true;
          fenceMarker = ch;
        } else if (ch === fenceMarker) {
          inFence = false;
          fenceMarker = '';
        }
        continue;
      }
      if (inFence) continue;
      if (/^#{1,4}\s+\S/.test(trimmed)) {
        if (!pushEntry(i + 1, 'heading', trimmed)) break;
      }
    }
  } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs' || ext === '.ts' || ext === '.py') {
    const codeRe = ext === '.py'
      ? /^\s*(?:async\s+def|def|class)\s+[A-Za-z_][A-Za-z0-9_]*\b/
      : /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+function|function|class)\s+[A-Za-z_$][A-Za-z0-9_$]*\b|^\s*module\.exports\b|^\s*export\s+(?:const|let|var|interface|type)\s+[A-Za-z_$][A-Za-z0-9_$]*\b/;
    for (let i = 0; i < lines.length; i++) {
      if (codeRe.test(lines[i])) {
        if (!pushEntry(i + 1, 'symbol', lines[i])) break;
      }
    }
  } else {
    const headEnd = Math.min(10, totalLines);
    for (let i = 0; i < headEnd; i++) {
      if (!pushEntry(i + 1, 'head', lines[i])) break;
    }
    const tailStart = Math.max(headEnd, totalLines - 5);
    for (let i = tailStart; i < totalLines; i++) {
      if (!pushEntry(i + 1, 'tail', lines[i])) break;
    }
  }

  return {
    ok: true,
    mountId: mv.mountId,
    relPath: target.relPath,
    totalLines,
    entries,
    truncated,
    provenance: makeProvenance(mv.mountId),
    epistemicOrigin: EPISTEMIC_ORIGINS.EXCURSION_EXTERNAL
  };
}

/**
 * 观察档门控包装：按 config.getCapabilityMode(cfg, capability) 执行三档分流（off / observe / auto）。
 */
function executeLocalRoAction(capability, params = {}, opts = {}) {
  const cap = typeof capability === 'string' ? capability.trim() : '';
  if (!LOCAL_RO_CAPABILITIES.includes(cap)) {
    return { ok: false, code: 'UNKNOWN_LOCAL_RO_CAPABILITY', error: 'UNKNOWN_LOCAL_RO_CAPABILITY' };
  }
  const { getCapabilityMode } = require('./config');
  const cfg = (opts && opts.cfg) || {};
  const mode = getCapabilityMode(cfg, cap);
  if (mode === 'off') {
    return { ok: false, code: 'CAPABILITY_OFF', error: 'CAPABILITY_OFF', capability: cap };
  }
  if (mode === 'observe') {
    return {
      ok: false,
      observed: true,
      code: 'OBSERVE_MODE_INTERCEPTED',
      error: 'OBSERVE_MODE_INTERCEPTED',
      capability: cap
    };
  }
  const mounts = (opts && Array.isArray(opts.mounts))
    ? opts.mounts
    : (Array.isArray(cfg.localReadOnlyMounts) ? cfg.localReadOnlyMounts : []);
  const execOpts = {
    fs: opts && opts.fs,
    userDataDir: opts && opts.userDataDir
  };
  if (cap === 'local.list') return localList(mounts, params, execOpts);
  if (cap === 'local.search') return localSearch(mounts, params, execOpts);
  if (cap === 'local.find_files') return localFindFiles(mounts, params, execOpts);
  if (cap === 'local.outline') return localOutline(mounts, params, execOpts);
  return localReadRange(mounts, params, execOpts);
}

module.exports = {
  MAX_RO_MOUNTS,
  MOUNT_ID_RE,
  MAX_LABEL_CHARS,
  LOCAL_RO_CAPABILITIES,
  LOCAL_RO_READ_EXTENSIONS,
  DEFAULT_FIND_IGNORED_DIRS,
  BINARY_PACKAGE_EXTENSIONS,
  MAX_LIST_LIMIT,
  MAX_SEARCH_DEPTH,
  MAX_SEARCH_FILES,
  MAX_SEARCH_MATCHES,
  MAX_SEARCH_OUTPUT_CHARS,
  MAX_FIND_DEPTH,
  MAX_FIND_VISITED,
  MAX_FIND_MATCHES,
  MAX_OUTLINE_ENTRIES,
  MAX_OUTLINE_CHARS,
  MAX_READ_LINES,
  MAX_READ_CHARS,
  MAX_FILE_BYTES,
  isSensitiveEntryName,
  hasMalformedAbsoluteRoot,
  isHardForbiddenTargetPath,
  isForbiddenRootPath,
  sanitizeLocalReadOnlyMounts,
  resolveValidatedMount,
  resolveMountRelativeTarget,
  localList,
  localSearch,
  localReadRange,
  localFindFiles,
  localOutline,
  executeLocalRoAction
};

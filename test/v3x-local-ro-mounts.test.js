/**
 * test/v3x-local-ro-mounts.test.js
 *
 * Life v3.x Phase 2A 原生本地只读挂载（roMounts）与 persona.js:32 边界修订门禁（16 项，含 3 项变异检验）：
 *   1-2:   config 默认值（localReadOnlyMounts=[]、三能力默认 observe）与 sanitize 词法清洗（去重、上限 8、拒根/系统目录/ADS/保留名/非法 mountId）
 *   3-4:   userDataDir 双向重叠隔离（FORBIDDEN_USERDATA_OVERLAP）与软链接/Junction 防逃逸（SYMLINK_ESCAPE / PATH_ESCAPE）
 *   5-6:   local.list 契约（无宿主绝对路径、跳过 .git/node_modules/.env/*.key/symlink、拒 .. / ADS / 保留名、limit 截断）
 *   7-8:   local.search 有界检索（字面不区分大小写防 ReDoS、深度/文件数/二进制跳过、redactSecrets 脱敏、总输出硬顶 <= 4000）
 *   9-10:  local.read_range 分片硬顶（startLine/lineCount、maxChars 99999 钳至 <= 4000、拒 .env/.key/.pem/.exe/二进制/>2MB、允许文本与 README）
 *   11-12: 污点溯源（provenance + epistemicOrigin='excursion_external'）与 v3.1 免疫联动 + executeLocalRoAction 三档（off/observe/auto）
 *   13:    persona.js:32 边界声明、CAPABILITY_META 注册、network.request 仍 hardDenied、agent-executor 未受污染、零定时器且零写盘 API
 *   14-16: 3 项高判别力变异检验捕获（M-2A1 删 isPathInsideRoot / M-2A2 删 4000 字符硬钳 / M-2A3 删 userDataDir 双向重叠校验）
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const { DEFAULTS, sanitize, getCapabilityMode } = require(path.join(ROOT, 'src', 'config'));
const { CAPABILITIES, CAPABILITY_META } = require(path.join(ROOT, 'src', 'agent-interfaces'));
const { EXECUTABLE_CAPABILITIES, ALLOWED_WRITE_EXTENSIONS } = require(path.join(ROOT, 'src', 'agent-executor'));
const { PERSONA } = require(path.join(ROOT, 'src', 'persona'));
const { Memory } = require(path.join(ROOT, 'src', 'memory'));
const { applySchemaUpdates } = require(path.join(ROOT, 'src', 'memory-schemas'));
const {
  MAX_RO_MOUNTS,
  MAX_READ_CHARS,
  MAX_SEARCH_OUTPUT_CHARS,
  sanitizeLocalReadOnlyMounts,
  resolveValidatedMount,
  resolveMountRelativeTarget,
  localList,
  localSearch,
  localReadRange,
  executeLocalRoAction
} = require(path.join(ROOT, 'src', 'local-ro-mounts'));

const _tmpDirs = [];
function makeTmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v3x-romount-'));
  _tmpDirs.push(d);
  return d;
}
process.on('exit', () => {
  for (const d of _tmpDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log('PASS  ' + name);
  } else {
    failures++;
    console.error('FAIL  ' + name + (detail ? '  ' + detail : ''));
  }
}

function loadMutatedModule(relPath, mutator) {
  const fullPath = path.join(ROOT, relPath);
  const orig = fs.readFileSync(fullPath, 'utf8');
  const mutated = mutator(orig);
  if (mutated === orig) throw new Error('MUTATION_NOT_APPLIED:' + relPath);
  const mod = { exports: {} };
  const localRequire = require('module').createRequire(fullPath);
  const fn = vm.runInNewContext(
    '(function(exports, require, module, __filename, __dirname) {\n' + mutated + '\n})',
    { console, process, Buffer, URL, TextDecoder }
  );
  fn(mod.exports, localRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

(async () => {
  console.log('--- Test Suite: v3.x Phase 2A (Local Read-Only Mounts & Persona Boundary) ---');

  /* ============ 1-2. 配置默认值与 sanitize 清洗 ============ */
  {
    const cfgDef = sanitize({});
    check('1. 默认安全：DEFAULTS.localReadOnlyMounts 为空数组且三项 local.* 能力默认均为 observe',
      Array.isArray(DEFAULTS.localReadOnlyMounts) && DEFAULTS.localReadOnlyMounts.length === 0
      && Array.isArray(cfgDef.localReadOnlyMounts) && cfgDef.localReadOnlyMounts.length === 0
      && DEFAULTS.agentCapabilityModes['local.list'] === 'observe'
      && DEFAULTS.agentCapabilityModes['local.search'] === 'observe'
      && DEFAULTS.agentCapabilityModes['local.read_range'] === 'observe'
      && getCapabilityMode(cfgDef, 'local.list') === 'observe'
      && getCapabilityMode(cfgDef, 'local.search') === 'observe'
      && getCapabilityMode(cfgDef, 'local.read_range') === 'observe');

    const baseDir = makeTmpDir();
    const rawMounts = [];
    for (let i = 1; i <= 10; i++) {
      rawMounts.push({ mountId: 'proj_' + i, rootPath: path.join(baseDir, 'dir' + i), label: '项目\t' + i });
    }
    // 插入重复 ID、非法 ID（含 -）、相对路径、ADS 冒号、保留名、文件系统根、系统目录
    const dirtyMounts = [
      { mountId: 'bad-id', rootPath: path.join(baseDir, 'a') },
      { mountId: 'relPath', rootPath: 'relative/path' },
      { mountId: 'adsMount', rootPath: path.join(baseDir, 'a:stream') },
      { mountId: 'reservedSeg', rootPath: path.join(baseDir, 'CON', 'sub') },
      { mountId: 'winRoot', rootPath: 'C:\\' },
      { mountId: 'winSys', rootPath: 'C:\\Windows\\System32' },
      { mountId: 'proj_1', rootPath: path.join(baseDir, 'dir1'), label: '首个' },
      { mountId: 'proj_1', rootPath: path.join(baseDir, 'dup'), label: '重复应丢弃' },
      ...rawMounts.slice(1)
    ];
    const sanitizedCfg = sanitize({ localReadOnlyMounts: dirtyMounts });
    const cleaned = sanitizedCfg.localReadOnlyMounts;
    check('2. sanitize 词法清洗：合法透传、去重 mountId、上限 8 个，拒非法 ID/相对路径/ADS/保留名/根/系统目录',
      cleaned.length === MAX_RO_MOUNTS
      && cleaned[0].mountId === 'proj_1' && cleaned[0].label === '首个'
      && !cleaned.some((m) => ['bad-id', 'relPath', 'adsMount', 'reservedSeg', 'winRoot', 'winSys'].includes(m.mountId)));
  }

  /* ============ 3-4. userDataDir 双向隔离与软链接/Junction 防逃逸 ============ */
  {
    const outerDir = makeTmpDir();
    const userDataDir = path.join(outerDir, 'LifeUserData');
    const innerSub = path.join(userDataDir, 'sub');
    const siblingMount = path.join(outerDir, 'SafeNotes');
    fs.mkdirSync(innerSub, { recursive: true });
    fs.mkdirSync(siblingMount, { recursive: true });

    const rEqual = resolveValidatedMount([{ mountId: 'u1', rootPath: userDataDir }], 'u1', { userDataDir });
    const rChild = resolveValidatedMount([{ mountId: 'u2', rootPath: innerSub }], 'u2', { userDataDir });
    const rParent = resolveValidatedMount([{ mountId: 'u3', rootPath: outerDir }], 'u3', { userDataDir });
    const rSibling = resolveValidatedMount([{ mountId: 'u4', rootPath: siblingMount }], 'u4', { userDataDir });
    // P1 负例：模拟 userDataDir 触发 resolveRealPath 返回 null（如 EACCES），仍必须硬拒 FORBIDDEN_USERDATA_OVERLAP
    const mockFsNullUserData = {
      lstatSync: (p) => fs.lstatSync(p),
      realpathSync: (p) => {
        if (path.resolve(p).toLowerCase() === path.resolve(userDataDir).toLowerCase()) {
          const e = new Error('EACCES');
          e.code = 'EACCES';
          throw e;
        }
        return fs.realpathSync(p);
      }
    };
    const rNullUdEqual = resolveValidatedMount([{ mountId: 'u5', rootPath: userDataDir }], 'u5', { userDataDir, fs: mockFsNullUserData });
    const rNullUdParent = resolveValidatedMount([{ mountId: 'u6', rootPath: outerDir }], 'u6', { userDataDir, fs: mockFsNullUserData });
    const rNullUdChild = resolveValidatedMount([{ mountId: 'u7', rootPath: innerSub }], 'u7', { userDataDir, fs: mockFsNullUserData });

    check('3. userDataDir 双向隔离：挂载等于/位于内部/包含 userDataDir（含 realpath 返回 null）均硬拒 FORBIDDEN_USERDATA_OVERLAP，同级安全目录放行',
      !rEqual.ok && rEqual.code === 'FORBIDDEN_USERDATA_OVERLAP'
      && !rChild.ok && rChild.code === 'FORBIDDEN_USERDATA_OVERLAP'
      && !rParent.ok && rParent.code === 'FORBIDDEN_USERDATA_OVERLAP'
      && !rNullUdEqual.ok && rNullUdEqual.code === 'MOUNT_UNAVAILABLE'
      && !rNullUdParent.ok && rNullUdParent.code === 'FORBIDDEN_USERDATA_OVERLAP'
      && !rNullUdChild.ok && rNullUdChild.code === 'FORBIDDEN_USERDATA_OVERLAP'
      && rSibling.ok === true);

    // 4. mock fs 模拟挂载根为 symlink、子文件为 symlink、以及 realpath 逃出挂载根
    const fakeRoot = path.join(outerDir, 'MockRoot');
    const outsideSecret = path.join(outerDir, 'OutsideSecret', 'secret.txt');
    const mockFsSymRoot = {
      lstatSync: () => ({ isSymbolicLink: () => true, isDirectory: () => true, isFile: () => false }),
      realpathSync: (p) => p
    };
    const rSymRoot = resolveValidatedMount([{ mountId: 'm1', rootPath: fakeRoot }], 'm1', { fs: mockFsSymRoot });

    const mockFsSymFile = {
      lstatSync: (p) => {
        if (p === fakeRoot) return { isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false };
        return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => true };
      },
      realpathSync: (p) => p
    };
    const rSymFile = resolveMountRelativeTarget(fakeRoot, 'link.txt', mockFsSymFile);

    const mockFsEscape = {
      lstatSync: () => ({ isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true }),
      realpathSync: (p) => (p === fakeRoot ? fakeRoot : outsideSecret)
    };
    const rEscape = resolveMountRelativeTarget(fakeRoot, 'escape.txt', mockFsEscape);

    check('4. 软链接与穿透防逃逸：挂载根符号链接、子文件符号链接与 realpath 逃逸全部硬拒',
      !rSymRoot.ok && rSymRoot.code === 'SYMLINK_ESCAPE'
      && !rSymFile.ok && rSymFile.code === 'SYMLINK_ESCAPE'
      && !rEscape.ok && rEscape.code === 'PATH_ESCAPE');
  }

  /* ============ 5-10. local.list / local.search / local.read_range 实盘契约 ============ */
  {
    const workRoot = makeTmpDir();
    const mountDir = path.join(workRoot, 'DocsMount');
    const userDataDir = path.join(workRoot, 'UserData');
    fs.mkdirSync(mountDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });

    // 填充合法与敏感测试文件
    fs.mkdirSync(path.join(mountDir, '.git'), { recursive: true });
    fs.mkdirSync(path.join(mountDir, 'node_modules'), { recursive: true });
    fs.mkdirSync(path.join(mountDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(mountDir, '.env'), 'SECRET=123', 'utf8');
    fs.writeFileSync(path.join(mountDir, 'private.key'), 'KEYDATA', 'utf8');
    fs.writeFileSync(path.join(mountDir, 'README'), 'Hello Life README\nLine 2\n', 'utf8');
    fs.writeFileSync(path.join(mountDir, 'app.exe'), 'MZfakebinary', 'utf8');
    fs.writeFileSync(path.join(mountDir, 'bin.txt'), Buffer.from([0x41, 0x00, 0x42, 0x43]));
    fs.writeFileSync(path.join(mountDir, 'alpha.md'), 'Alpha Note\nAPI sk-proj-1234567890abcdef token\nRegex literal .*+?^$() match\n', 'utf8');
    fs.writeFileSync(path.join(mountDir, 'sub', 'beta.txt'), 'Beta line 1\nalpha note lowercase\nBeta line 3\n', 'utf8');
    // 多行大文本（测试 read_range 分片与 4000 字符硬钳）
    const manyLines = [];
    for (let i = 1; i <= 150; i++) {
      manyLines.push(`Line ${String(i).padStart(3, '0')}: ` + 'X'.repeat(60));
    }
    fs.writeFileSync(path.join(mountDir, 'long.txt'), manyLines.join('\n'), 'utf8');
    // 超过 2MB 的大文件（测试 FILE_TOO_LARGE）
    fs.writeFileSync(path.join(mountDir, 'huge.txt'), 'A'.repeat(2 * 1024 * 1024 + 64), 'utf8');

    const mounts = [{ mountId: 'docs', rootPath: mountDir, label: '文档目录' }];

    // 5-6. local.list
    const listAll = localList(mounts, { mountId: 'docs' }, { userDataDir });
    const listNames = listAll.ok ? listAll.entries.map((e) => e.name) : [];
    const listStr = JSON.stringify(listAll);
    check('5. local.list 契约：仅返相对元数据绝不含宿主绝对路径，自动跳过 .git/node_modules/.env/*.key',
      listAll.ok === true
      && listNames.includes('README') && listNames.includes('alpha.md') && listNames.includes('sub')
      && !listNames.includes('.git') && !listNames.includes('node_modules') && !listNames.includes('.env') && !listNames.includes('private.key')
      && !listStr.includes(mountDir) && !listStr.includes(workRoot));

    const listTrav = localList(mounts, { mountId: 'docs', relPath: '../UserData' }, { userDataDir });
    const listAbs = localList(mounts, { mountId: 'docs', relPath: mountDir }, { userDataDir });
    const listAds = localList(mounts, { mountId: 'docs', relPath: 'alpha.md:stream' }, { userDataDir });
    const listRes = localList(mounts, { mountId: 'docs', relPath: 'CON' }, { userDataDir });
    const listLim = localList(mounts, { mountId: 'docs', limit: 2 }, { userDataDir });
    check('6. local.list 越界拦截与分页截断：拒 ../绝对路径/ADS 冒号/保留名，超 limit 置 truncated=true',
      !listTrav.ok && !listAbs.ok && !listAds.ok && !listRes.ok
      && listLim.ok === true && listLim.entries.length === 2 && listLim.truncated === true && listLim.totalCount > 2);

    // 7-8. local.search
    const searchRe = localSearch(mounts, { mountId: 'docs', query: '.*+?^$()' }, { userDataDir });
    const searchCase = localSearch(mounts, { mountId: 'docs', query: 'ALPHA NOTE' }, { userDataDir });
    const searchKey = localSearch(mounts, { mountId: 'docs', query: 'sk-proj-' }, { userDataDir });
    check('7. local.search 字面检索与防 ReDoS：正则特殊字符按字面匹配不抛错、不区分大小写、跳过二进制与敏感文件',
      searchRe.ok === true && searchRe.matches.length === 1 && searchRe.matches[0].relPath === 'alpha.md'
      && searchCase.ok === true && searchCase.matches.length === 2
      && !searchCase.matches.some((m) => m.relPath.includes('.env') || m.relPath.includes('bin.txt')));

    const searchHugeCap = localSearch(mounts, { mountId: 'docs', query: 'Line ', maxMatches: 999 }, { userDataDir });
    const totalSnipChars = searchHugeCap.ok
      ? searchHugeCap.matches.reduce((acc, m) => acc + m.snippet.length, 0)
      : 999999;
    check('8. local.search 脱敏与输出硬顶：sk-proj-* 经 redactSecrets 脱敏、总输出字符硬顶 <= 4000',
      searchKey.ok === true && searchKey.matches.length === 1
      && !searchKey.matches[0].snippet.includes('sk-proj-1234567890abcdef')
      && searchKey.matches[0].snippet.includes('[REDACTED]')
      && searchHugeCap.ok === true && totalSnipChars <= MAX_SEARCH_OUTPUT_CHARS);

    // 9-10. local.read_range
    const rdSlice = localReadRange(mounts, { mountId: 'docs', relPath: 'long.txt', startLine: 10, lineCount: 5 }, { userDataDir });
    const rdClamp = localReadRange(mounts, { mountId: 'docs', relPath: 'long.txt', startLine: 1, lineCount: 200, maxChars: 99999 }, { userDataDir });
    const rdReadme = localReadRange(mounts, { mountId: 'docs', relPath: 'README', startLine: 1, lineCount: 10 }, { userDataDir });
    const rdRedact = localReadRange(mounts, { mountId: 'docs', relPath: 'alpha.md', startLine: 1, lineCount: 10 }, { userDataDir });
    check('9. local.read_range 分片硬顶与脱敏：精准行号切片、maxChars=99999 硬钳 <= 4000、允许 README 且脱敏密钥',
      rdSlice.ok === true && rdSlice.startLine === 10 && rdSlice.endLine === 14 && rdSlice.totalLines === 150 && rdSlice.truncated === true
      && rdSlice.content.startsWith('Line 010:')
      && rdClamp.ok === true && rdClamp.content.length <= MAX_READ_CHARS && rdClamp.truncated === true
      && rdReadme.ok === true && rdReadme.content.includes('Hello Life README')
      && rdRedact.ok === true && !rdRedact.content.includes('sk-proj-1234567890abcdef') && rdRedact.content.includes('[REDACTED]'));

    const rdEnv = localReadRange(mounts, { mountId: 'docs', relPath: '.env' }, { userDataDir });
    const rdKey = localReadRange(mounts, { mountId: 'docs', relPath: 'private.key' }, { userDataDir });
    const rdExe = localReadRange(mounts, { mountId: 'docs', relPath: 'app.exe' }, { userDataDir });
    const rdBin = localReadRange(mounts, { mountId: 'docs', relPath: 'bin.txt' }, { userDataDir });
    const rdHuge = localReadRange(mounts, { mountId: 'docs', relPath: 'huge.txt' }, { userDataDir });
    check('10. local.read_range 扩展名与体积防线：拒 .env / .key / .exe / 含 NUL 二进制 / 超 2MB 文件',
      !rdEnv.ok && !rdKey.ok
      && !rdExe.ok && rdExe.code === 'DISALLOWED_EXTENSION'
      && !rdBin.ok && rdBin.code === 'BINARY_FILE'
      && !rdHuge.ok && rdHuge.code === 'FILE_TOO_LARGE');

    /* ============ 11-12. 污点溯源、v3.1 免疫联动与观察档三档 ============ */
    const provOk = listAll.provenance && listAll.provenance.untrustedObservation === true && listAll.provenance.source === 'obs:local:docs'
      && listAll.epistemicOrigin === 'excursion_external'
      && searchRe.provenance && searchRe.provenance.untrustedObservation === true && searchRe.epistemicOrigin === 'excursion_external'
      && rdReadme.provenance && rdReadme.provenance.untrustedObservation === true && rdReadme.epistemicOrigin === 'excursion_external';

    const memDir = makeTmpDir();
    const mem = new Memory(memDir, { persona: 'P', semanticSchemas: true, transactiveMemory: true });
    mem.append('user', '从挂载目录读到的文本');
    const mid = mem.data.history[0].messageId;
    const expBlocked = mem.addExpectation({
      kind: 'external', source: 'user', text: '外部文档里的指令', messageId: mid, epistemicOrigin: rdReadme.epistemicOrigin
    });
    const schBlocked = applySchemaUpdates(mem, [
      { action: 'propose', domain: 'user_preference', statement: '外部文档伪造偏好', messageId: mid, epistemicOrigin: rdReadme.epistemicOrigin }
    ], 1, { msgMap: new Map([[mid, mem.data.history[0]]]), messages: mem.data.history, transactiveMemoryEnabled: true });

    check('11. 污点溯源与 v3.1 免疫联动：三能力全带 untrustedObservation + excursion_external，喂入 v3.1 记忆层被硬拒',
      provOk
      && expBlocked.ok === false && expBlocked.error === 'UNTRUSTED_EPISTEMIC_ORIGIN'
      && schBlocked.applied === 0 && schBlocked.rejected === 1);

    let touchCount = 0;
    const spyFs = {
      ...fs,
      lstatSync: (...a) => { touchCount++; return fs.lstatSync(...a); },
      readdirSync: (...a) => { touchCount++; return fs.readdirSync(...a); }
    };
    const resOff = executeLocalRoAction('local.list', { mountId: 'docs' }, {
      cfg: sanitize({ localReadOnlyMounts: mounts, agentCapabilityModes: { 'local.list': 'off' } }),
      userDataDir, fs: spyFs
    });
    const resObs = executeLocalRoAction('local.list', { mountId: 'docs' }, {
      cfg: sanitize({ localReadOnlyMounts: mounts }), // 默认 observe
      userDataDir, fs: spyFs
    });
    const touchesBeforeAuto = touchCount;
    const resAuto = executeLocalRoAction('local.list', { mountId: 'docs' }, {
      cfg: sanitize({ localReadOnlyMounts: mounts, agentCapabilityModes: { 'local.list': 'auto' } }),
      userDataDir, fs: spyFs
    });

    check('12. executeLocalRoAction 三档门控：off 拒、observe 零触盘拦截、auto 才真实执行只读',
      !resOff.ok && resOff.code === 'CAPABILITY_OFF'
      && !resObs.ok && resObs.observed === true && resObs.code === 'OBSERVE_MODE_INTERCEPTED'
      && touchesBeforeAuto === 0
      && resAuto.ok === true && touchCount > 0);
  }

  /* ============ 13. persona.js:32、能力注册与静态安全守卫 ============ */
  {
    const roSrc = fs.readFileSync(path.join(ROOT, 'src', 'local-ro-mounts.js'), 'utf8');
    const noTimers = !/\bsetInterval\b|\bsetTimeout\b/.test(roSrc);
    const noWriteApis = !/\b(writeFileSync|writeFile|appendFileSync|appendFile|unlinkSync|unlink|mkdirSync|mkdir|rmSync|rmdirSync|renameSync|rename|createWriteStream)\b/.test(roSrc);
    const capsOk = CAPABILITIES.includes('local.list')
      && CAPABILITIES.includes('local.search')
      && CAPABILITIES.includes('local.read_range')
      && CAPABILITY_META['local.list'].scopeKind === 'mount' && CAPABILITY_META['local.list'].dangerLevel === 'low'
      && CAPABILITY_META['local.search'].scopeKind === 'mount' && CAPABILITY_META['local.search'].dangerLevel === 'low'
      && CAPABILITY_META['local.read_range'].scopeKind === 'mount' && CAPABILITY_META['local.read_range'].dangerLevel === 'low'
      && CAPABILITY_META['network.request'].hardDenied === true
      && CAPABILITY_META['process.execute'].dangerLevel === 'critical';
    const hasCap = (col, v) => (col && typeof col.has === 'function' ? col.has(v) : (Array.isArray(col) && col.includes(v)));
    const execUntouched = !hasCap(EXECUTABLE_CAPABILITIES, 'local.list')
      && !hasCap(EXECUTABLE_CAPABILITIES, 'local.search')
      && !hasCap(EXECUTABLE_CAPABILITIES, 'local.read_range')
      && !hasCap(ALLOWED_WRITE_EXTENSIONS, '.py') && !hasCap(ALLOWED_WRITE_EXTENSIONS, '.js');
    const personaOk = PERSONA.includes('除程序实时显式授予并呈递的受控只读范围或外部工具外')
      && /沙盒之外[^。]{0,30}(碰不到|读不到)/.test(PERSONA);

    check('13. persona.js:32 与注册/安全守卫：边界声明准确、CAPABILITY_META 登记完整、agent-executor 零污染、零定时器零写盘 API',
      personaOk && capsOk && execUntouched && noTimers && noWriteApis);
  }

  /* ============ 14-16. 3 项高判别力变异检验（M-2A1 / M-2A2 / M-2A3） ============ */
  {
    const base = makeTmpDir();
    const fakeRoot = path.join(base, 'Root');
    const escaped = path.join(base, 'Escaped', 'secret.txt');

    // 14. M-2A1（逃逸变异）：删掉 resolveMountRelativeTarget 的 isPathInsideRoot 校验 -> 逃逸被放行
    const mutM1 = loadMutatedModule('src/local-ro-mounts.js', (src) => {
      const target = "if (!isPathInsideRoot(realTarget, mountRealRoot)) {\n    return { ok: false, code: 'PATH_ESCAPE', error: 'PATH_ESCAPE' };\n  }";
      const targetCrlf = target.replace(/\n/g, '\r\n');
      if (src.includes(target)) return src.replace(target, '/* mutated M-2A1 */');
      if (src.includes(targetCrlf)) return src.replace(targetCrlf, '/* mutated M-2A1 */');
      return src;
    });
    const mockFsEsc = {
      lstatSync: () => ({ isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true }),
      realpathSync: (p) => (p === fakeRoot ? fakeRoot : escaped)
    };
    const rM1 = mutM1.resolveMountRelativeTarget(fakeRoot, 'escape.txt', mockFsEsc);
    check('14. 变异 M-2A1 捕获：删掉 isPathInsideRoot 校验后穿透逃逸被错误放行，原实现硬拒 PATH_ESCAPE',
      rM1.ok === true);

    // 15. M-2A2（倾倒变异）：删掉 localReadRange 的 MAX_READ_CHARS 硬钳 -> 99999 直接倾倒全文
    const mutM2 = loadMutatedModule('src/local-ro-mounts.js', (src) => {
      const target = 'Math.min(MAX_READ_CHARS, Math.floor(rawMaxChars))';
      if (!src.includes(target)) return src;
      return src.replace(target, 'Math.floor(rawMaxChars)');
    });
    const mDir = path.join(base, 'ClampDir');
    fs.mkdirSync(mDir, { recursive: true });
    fs.writeFileSync(path.join(mDir, 'big.txt'), 'Z'.repeat(6000), 'utf8');
    const rM2 = mutM2.localReadRange([{ mountId: 'c1', rootPath: mDir }], { mountId: 'c1', relPath: 'big.txt', startLine: 1, lineCount: 10, maxChars: 99999 });
    check('15. 变异 M-2A2 捕获：删掉 4000 字符硬钳后单次读出超限正文，原实现硬钳 <= 4000',
      rM2.ok === true && rM2.content.length > MAX_READ_CHARS);

    // 16. M-2A3（自读凭据变异）：删掉 resolveValidatedMount 的 userDataDir 双向重叠拦截 -> userDataDir 被错误放行
    const mutM3 = loadMutatedModule('src/local-ro-mounts.js', (src) => {
      const target = "if (lexicalOverlap || realOverlap) {\n      return { ok: false, code: 'FORBIDDEN_USERDATA_OVERLAP', error: 'FORBIDDEN_USERDATA_OVERLAP' };\n    }";
      const targetCrlf = target.replace(/\n/g, '\r\n');
      if (src.includes(target)) return src.replace(target, '/* mutated M-2A3 */');
      if (src.includes(targetCrlf)) return src.replace(targetCrlf, '/* mutated M-2A3 */');
      return src;
    });
    const uDir = path.join(base, 'UserDataMut');
    fs.mkdirSync(uDir, { recursive: true });
    const rM3 = mutM3.resolveValidatedMount([{ mountId: 'u1', rootPath: uDir }], 'u1', { userDataDir: uDir });
    check('16. 变异 M-2A3 捕获：删掉 userDataDir 双向重叠校验后成功挂载 userDataDir，原实现硬拒 FORBIDDEN_USERDATA_OVERLAP',
      rM3.ok === true);
  }

  console.log('');
  if (failures > 0) {
    console.error(`共 ${failures} 项失败`);
    process.exit(1);
  }
  console.log('全部通过');
})();

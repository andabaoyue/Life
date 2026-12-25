/**
 * test/v3x-excursion-v2-discovery.test.js — v3.x Phase 3C Batch C
 * 多盘分级只读视野、local.find_files / local.outline、硬禁区加固与跨区按需敲门门禁
 *
 * 16 项纯离线回归（含 M-3C7 / M-3C8 / M-3C9 三项源码级变异捕获）。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const { DEFAULTS, sanitize } = require('../src/config');
const { CAPABILITIES, CAPABILITY_META } = require('../src/agent-interfaces');
const {
  isSensitiveEntryName,
  isHardForbiddenTargetPath,
  isForbiddenRootPath,
  sanitizeLocalReadOnlyMounts,
  resolveMountRelativeTarget,
  localFindFiles,
  localOutline,
  localReadRange,
  executeLocalRoAction
} = require('../src/local-ro-mounts');
const { ExcursionManager } = require('../src/excursion-session');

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
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v3x-exc-disc-'));
    tmpDirs.push(d);
    return d;
  };

  try {
    /* 1. 配置默认与能力注册 */
    {
      check(
        '1. 配置默认与能力注册：local.find_files/outline 默认 observe，CAPABILITIES=13，network.request 仍硬封死',
        DEFAULTS.agentCapabilityModes['local.find_files'] === 'observe' &&
        DEFAULTS.agentCapabilityModes['local.outline'] === 'observe' &&
        CAPABILITIES.length === 13 &&
        CAPABILITIES.includes('local.find_files') &&
        CAPABILITIES.includes('local.outline') &&
        CAPABILITY_META['local.find_files'].scopeKind === 'mount' &&
        CAPABILITY_META['local.outline'].scopeKind === 'mount' &&
        CAPABILITY_META['network.request'].hardDenied === true
      );
    }

    /* 2. .env 模板放行与 12 类凭据文件硬拦 */
    {
      const blockedNames = [
        '.env', '.env.local', '.git-credentials', '.credentials.yaml',
        '_netrc', '.netrc', '.npmrc', 'id_rsa', 'Login Data', 'Cookies',
        'cert.pem', 'secret.p12'
      ];
      const allowedTemplates = ['.env.example', '.env.sample', '.env.template'];
      const mountDir = makeTmpDir();
      fs.writeFileSync(path.join(mountDir, '.env.example'), 'PORT=3000\n', 'utf8');
      fs.writeFileSync(path.join(mountDir, '.env'), 'SECRET=1\n', 'utf8');
      const mounts = [{ mountId: 'm1', label: 'M1', rootPath: mountDir }];
      const readTpl = localReadRange(mounts, { mountId: 'm1', relPath: '.env.example' });
      const readEnv = localReadRange(mounts, { mountId: 'm1', relPath: '.env' });
      check(
        '2. .env 精准放行与凭据文件硬拦：12 类凭据全拦，.env.example/.sample/.template 放行可读',
        blockedNames.every((n) => isSensitiveEntryName(n) === true) &&
        allowedTemplates.every((n) => isSensitiveEntryName(n) === false) &&
        readTpl.ok === true && readTpl.content.includes('PORT=3000') &&
        readEnv.ok === false && readEnv.code === 'SENSITIVE_PATH_DENIED'
      );
    }

    /* 3. realpathSync 穿透后硬禁区防绕过（红队 #4） */
    {
      const fakeMount = 'D:\\SAFE_WORK\\proj';
      const makeEscapeFs = (realDest) => ({
        lstatSync: () => ({ isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true }),
        realpathSync: () => realDest
      });
      const rCookies = resolveMountRelativeTarget(fakeMount, 'sub/data.txt', makeEscapeFs('C:\\Users\\alice\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cookies'));
      const rSsh = resolveMountRelativeTarget(fakeMount, 'sub/k.txt', makeEscapeFs('C:\\Users\\alice\\.ssh\\id_rsa'));
      const rWin = resolveMountRelativeTarget(fakeMount, 'sub/h.txt', makeEscapeFs('C:\\Windows\\System32\\drivers\\etc\\hosts'));
      check(
        '3. realpathSync 穿透后硬禁区防绕过：模拟穿透至 Chrome Cookies / .ssh / Windows hosts 全硬拒 HARD_FORBIDDEN_PATH',
        !rCookies.ok && rCookies.code === 'HARD_FORBIDDEN_PATH' &&
        !rSsh.ok && rSsh.code === 'HARD_FORBIDDEN_PATH' &&
        !rWin.ok && rWin.code === 'HARD_FORBIDDEN_PATH'
      );
    }

    /* 4. 深层 AppData 与系统盘根隔离 + 非系统数据盘根可选放行 */
    {
      const userDataDir = makeTmpDir();
      const cleanedC = sanitizeLocalReadOnlyMounts([{ mountId: 'sys', rootPath: 'C:\\', allowDriveRoot: true }]);
      const cleanedZNoFlag = sanitizeLocalReadOnlyMounts([{ mountId: 'z1', rootPath: 'Z:\\' }]);
      const cleanedZAllow = sanitizeLocalReadOnlyMounts([{ mountId: 'z2', rootPath: 'Z:\\', allowDriveRoot: true }]);
      check(
        '4. 深层 AppData/系统盘根隔离与非系统盘根可选放行：AppData/.ssh/.aws/.gnupg/.kube/userDataDir 全拦，C:\\ 永拒，Z:\\ 仅 allowDriveRoot=true 放行',
        isHardForbiddenTargetPath('C:\\Users\\alice\\AppData\\Roaming\\Foo\\bar.txt') === true &&
        isHardForbiddenTargetPath('D:\\work\\.ssh\\config') === true &&
        isHardForbiddenTargetPath('D:\\work\\.aws\\credentials') === true &&
        isHardForbiddenTargetPath('D:\\work\\.gnupg\\secring.gpg') === true &&
        isHardForbiddenTargetPath('D:\\work\\.kube\\config') === true &&
        isHardForbiddenTargetPath(path.join(userDataDir, 'sub'), { userDataDir }) === true &&
        isForbiddenRootPath('C:\\', { allowDriveRoot: true }) === true &&
        cleanedC.length === 0 &&
        cleanedZNoFlag.length === 0 &&
        cleanedZAllow.length === 1 && cleanedZAllow[0].allowDriveRoot === true
      );
    }

    /* 5. local.find_files 契约与通配符防 ReDoS */
    {
      const mountDir = makeTmpDir();
      fs.mkdirSync(path.join(mountDir, 'docs', 'plans'), { recursive: true });
      fs.mkdirSync(path.join(mountDir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(mountDir, 'docs', 'plans', 'alpha-plan.md'), '# plan', 'utf8');
      fs.writeFileSync(path.join(mountDir, 'src', 'index.js'), 'function main() {}', 'utf8');
      const mounts = [{ mountId: 'proj', label: 'Proj', rootPath: mountDir }];
      const rMd = localFindFiles(mounts, { mountId: 'proj', namePattern: '*plan*.md' });
      const rJs = localFindFiles(mounts, { mountId: 'proj', extensions: ['.js'] });
      const rStress = localFindFiles(mounts, { mountId: 'proj', namePattern: '*'.repeat(60) + 'plan' + '*'.repeat(60) });
      const dump = JSON.stringify(rMd);
      check(
        '5. local.find_files 契约与防 ReDoS：按通配符/扩展名精准命中，零宿主绝对路径，含 provenance/excursion_external',
        rMd.ok === true && rMd.matches.length === 1 && rMd.matches[0].relPath === 'docs/plans/alpha-plan.md' &&
        rMd.provenance && rMd.provenance.source === 'obs:local:proj' && rMd.epistemicOrigin === 'excursion_external' &&
        !dump.includes(mountDir) &&
        rJs.ok === true && rJs.matches.length === 1 && rJs.matches[0].relPath === 'src/index.js' &&
        rStress.ok === true
      );
    }

    /* 6. local.find_files 多盘扫描防卡死（忽略重型目录 + 二进制跳过 + 200 上限） */
    {
      const mountDir = makeTmpDir();
      for (const ig of ['node_modules', '.git', 'dist', 'win-unpacked', '__pycache__']) {
        fs.mkdirSync(path.join(mountDir, ig), { recursive: true });
        fs.writeFileSync(path.join(mountDir, ig, 'noise.md'), 'skip me', 'utf8');
      }
      fs.writeFileSync(path.join(mountDir, 'game.pak'), 'bin', 'utf8');
      fs.writeFileSync(path.join(mountDir, 'app.exe'), 'bin', 'utf8');
      fs.writeFileSync(path.join(mountDir, 'pack.zip'), 'bin', 'utf8');
      fs.mkdirSync(path.join(mountDir, 'notes'), { recursive: true });
      for (let i = 0; i < 230; i++) {
        fs.writeFileSync(path.join(mountDir, 'notes', `n_${String(i).padStart(3, '0')}.md`), 'ok', 'utf8');
      }
      const mounts = [{ mountId: 'big', label: 'Big', rootPath: mountDir }];
      const res = localFindFiles(mounts, { mountId: 'big', maxMatches: 999 });
      const hasIgnored = res.matches.some((m) => /(?:node_modules|\.git|dist|win-unpacked|__pycache__|\.pak|\.exe|\.zip)/i.test(m.relPath));
      check(
        '6. local.find_files 多盘扫描防卡死：忽略重型目录与二进制大包 0 命中，硬截断 <=200 且 truncated=true 带 hint',
        res.ok === true && !hasIgnored && res.matches.length === 200 && res.truncated === true && Boolean(res.hint)
      );
    }

    /* 7. local.outline Markdown 大纲提取（跳过代码块并脱敏） */
    {
      const mountDir = makeTmpDir();
      const fakeKey = 'sk-' + 'live1234567890abcdefghijklmnop';
      const md = [
        '# 总纲标题',
        '正文说明',
        '```bash',
        '# 这行在代码块里绝不能被当成标题',
        'echo hi',
        '```',
        `## 第二节（含测试串 ${fakeKey}）`,
        '### 2.1 子节',
        '##### 五级标题忽略'
      ].join('\n');
      fs.writeFileSync(path.join(mountDir, 'doc.md'), md, 'utf8');
      const mounts = [{ mountId: 'd1', label: 'D1', rootPath: mountDir }];
      const res = localOutline(mounts, { mountId: 'd1', relPath: 'doc.md' });
      const texts = (res.entries || []).map((e) => e.text).join('\n');
      check(
        '7. local.outline Markdown 大纲提取：精准抽 #~#### 与行号、跳过 fenced 代码块内 # 注释并脱敏密钥',
        res.ok === true && res.entries.length === 3 &&
        res.entries[0].lineNo === 1 && res.entries[0].text === '# 总纲标题' &&
        res.entries[1].lineNo === 7 && !texts.includes(fakeKey) &&
        !texts.includes('绝不能被当成标题') &&
        res.epistemicOrigin === 'excursion_external'
      );
    }

    /* 8. local.outline 代码与普通文本提取 */
    {
      const mountDir = makeTmpDir();
      fs.writeFileSync(path.join(mountDir, 'mod.js'), 'class Engine {}\nasync function runJob() {}\nmodule.exports = { Engine, runJob };\n', 'utf8');
      fs.writeFileSync(path.join(mountDir, 'helper.py'), 'class Worker:\n    def execute(self):\n        pass\nasync def fetch():\n    pass\n', 'utf8');
      fs.writeFileSync(path.join(mountDir, 'plain.txt'), Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join('\n'), 'utf8');
      const mounts = [{ mountId: 'c1', label: 'C1', rootPath: mountDir }];
      const rJs = localOutline(mounts, { mountId: 'c1', relPath: 'mod.js' });
      const rPy = localOutline(mounts, { mountId: 'c1', relPath: 'helper.py' });
      const rTxt = localOutline(mounts, { mountId: 'c1', relPath: 'plain.txt' });
      const totalTxtChars = rTxt.entries.reduce((s, e) => s + e.text.length, 0);
      check(
        '8. local.outline 代码与普通文本提取：JS/Py 抽顶层签名，TXT 抽首 10 末 5 速览且总字数 <=4000',
        rJs.ok === true && rJs.entries.some((e) => e.text.includes('class Engine')) && rJs.entries.some((e) => e.text.includes('async function runJob')) &&
        rPy.ok === true && rPy.entries.some((e) => e.text.includes('class Worker')) && rPy.entries.some((e) => e.text.includes('async def fetch')) &&
        rTxt.ok === true && rTxt.totalLines === 30 && rTxt.entries.length === 15 && totalTxtChars <= 4000
      );
    }

    /* 9. executeLocalRoAction 三档门控覆盖新能力 */
    {
      const mountDir = makeTmpDir();
      fs.writeFileSync(path.join(mountDir, 'a.md'), '# Hello\n', 'utf8');
      const baseMounts = [{ mountId: 'm1', label: 'M1', rootPath: mountDir }];
      const rObsFind = executeLocalRoAction('local.find_files', { mountId: 'm1' }, { cfg: sanitize({ localReadOnlyMounts: baseMounts }) });
      const rOffOut = executeLocalRoAction('local.outline', { mountId: 'm1', relPath: 'a.md' }, { cfg: sanitize({ localReadOnlyMounts: baseMounts, agentCapabilityModes: { 'local.outline': 'off' } }) });
      const rAutoFind = executeLocalRoAction('local.find_files', { mountId: 'm1' }, { cfg: sanitize({ localReadOnlyMounts: baseMounts, agentCapabilityModes: { 'local.find_files': 'auto' } }) });
      const rAutoOut = executeLocalRoAction('local.outline', { mountId: 'm1', relPath: 'a.md' }, { cfg: sanitize({ localReadOnlyMounts: baseMounts, agentCapabilityModes: { 'local.outline': 'auto' } }) });
      check(
        '9. executeLocalRoAction 三档门控覆盖新能力：observe 拦截、off 拒、auto 真实执行',
        rObsFind.ok === false && rObsFind.code === 'OBSERVE_MODE_INTERCEPTED' &&
        rOffOut.ok === false && rOffOut.code === 'CAPABILITY_OFF' &&
        rAutoFind.ok === true && rAutoFind.matches.length === 1 &&
        rAutoOut.ok === true && rAutoOut.entries.length === 1
      );
    }

    /* 10. 外勤 local_find_files -> local_outline -> local_read_range 端到端闭环 */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const mountDir = makeTmpDir();
      fs.writeFileSync(path.join(mountDir, 'spec.md'), '# 架构\n背景\n## 目标段\n关键数字 42\n', 'utf8');
      const cfg = sanitize({
        excursionHardStopMode: 'pause',
        localReadOnlyMounts: [{ mountId: 'docs', label: 'Docs', rootPath: mountDir }],
        agentCapabilityModes: { 'local.find_files': 'auto', 'local.outline': 'auto', 'local.read_range': 'auto' }
      });
      let turn = 0;
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => cfg,
        adapterFactory: makeToolAdapter(async () => {
          turn++;
          if (turn === 1) {
            return { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'd1', type: 'function', name: 'local_find_files', argumentsRaw: '{"mountId":"docs","namePattern":"*.md"}', arguments: { mountId: 'docs', namePattern: '*.md' }, parseError: null }] };
          }
          if (turn === 2) {
            return { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'd2', type: 'function', name: 'local_outline', argumentsRaw: '{"mountId":"docs","relPath":"spec.md"}', arguments: { mountId: 'docs', relPath: 'spec.md' }, parseError: null }] };
          }
          if (turn === 3) {
            return { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'd3', type: 'function', name: 'local_read_range', argumentsRaw: '{"mountId":"docs","relPath":"spec.md","startLine":3,"lineCount":2}', arguments: { mountId: 'docs', relPath: 'spec.md', startLine: 3, lineCount: 2 }, parseError: null }] };
          }
          return { text: '查到了关键数字 42。', finishReason: 'stop', toolCalls: [] };
        })
      });
      const res = await mgr.runExcursion({ goal: '定位 spec.md 并读目标段' });
      check(
        '10. 外勤 local_find_files -> local_outline -> local_read_range 端到端闭环全部 ok=true 并读出 42',
        res.ok === true && res.steps.length === 3 &&
        res.steps.every((s) => s.ok === true) &&
        res.steps[2].summary.includes('42')
      );
    }

    /* 11. 跨区临时敲门 local_request_read_access 前置硬禁区（0 弹窗！） */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      let confirmCount = 0;
      let turn = 0;
      const mgr = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({ excursionHardStopMode: 'pause' }),
        adapterFactory: makeToolAdapter(async () => {
          turn++;
          if (turn === 1) {
            return {
              text: '',
              finishReason: 'tool_calls',
              toolCalls: [
                { id: 'q1', type: 'function', name: 'local_request_read_access', argumentsRaw: JSON.stringify({ dirPath: userDataDir, reason: 'try userdata' }), arguments: { dirPath: userDataDir, reason: 'try userdata' }, parseError: null },
                { id: 'q2', type: 'function', name: 'local_request_read_access', argumentsRaw: JSON.stringify({ dirPath: 'C:\\Windows', reason: 'try win' }), arguments: { dirPath: 'C:\\Windows', reason: 'try win' }, parseError: null },
                { id: 'q3', type: 'function', name: 'local_request_read_access', argumentsRaw: JSON.stringify({ dirPath: 'C:\\Users\\alice\\AppData\\Local', reason: 'try appdata' }), arguments: { dirPath: 'C:\\Users\\alice\\AppData\\Local', reason: 'try appdata' }, parseError: null }
              ]
            };
          }
          return { text: '已被硬禁区拦截。', finishReason: 'stop', toolCalls: [] };
        })
      });
      const res = await mgr.runExcursion({
        goal: '测试前置硬禁区零弹窗',
        requestConfirmation: async () => { confirmCount++; return 'approved'; }
      });
      check(
        '11. 跨区临时敲门前置硬禁区（0 弹窗）：申请 userDataDir / C:\\Windows / AppData 直接硬拒，requestConfirmation 调用恒为 0',
        confirmCount === 0 &&
        res.steps.length === 3 &&
        res.steps.every((s) => s.ok === false && s.code === 'HARD_FORBIDDEN_PATH')
      );
    }

    /* 12. 跨区临时敲门审批闭环（拒则 0 授权，批则仅本场生效不写配置） */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const extDir = makeTmpDir();
      fs.writeFileSync(path.join(extDir, 'guide.md'), '# 外部指南\n核心条目 OK\n', 'utf8');
      const cfg = sanitize({ excursionHardStopMode: 'pause', localReadOnlyMounts: [] });

      const runKnock = async (decision) => {
        const events = [];
        let turn = 0;
        const mgr = new ExcursionManager({
          userDataDir,
          sandboxDir,
          onEvent: (ev) => events.push(ev),
          getConfig: () => cfg,
          adapterFactory: makeToolAdapter(async () => {
            turn++;
            if (turn === 1) {
              return { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'kn1', type: 'function', name: 'local_request_read_access', argumentsRaw: JSON.stringify({ dirPath: extDir, reason: '查阅外部指南' }), arguments: { dirPath: extDir, reason: '查阅外部指南' }, parseError: null }] };
            }
            if (turn === 2) {
              return { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'kn2', type: 'function', name: 'local_outline', argumentsRaw: '{"mountId":"temp_1","relPath":"guide.md"}', arguments: { mountId: 'temp_1', relPath: 'guide.md' }, parseError: null }] };
            }
            return { text: '完成', finishReason: 'stop', toolCalls: [] };
          })
        });
        const r = await mgr.runExcursion({
          goal: '跨区临时授权测试',
          requestConfirmation: async () => decision
        });
        return { r, events };
      };

      const rej = await runKnock('rejected');
      const app = await runKnock('approved');
      check(
        '12. 跨区临时敲门审批闭环：发 awaiting_confirmation(read_access_grant)，拒则无法读，批则 temp_1 可读且不改 cfg.localReadOnlyMounts',
        rej.events.some((e) => e.type === 'awaiting_confirmation' && e.kind === 'read_access_grant') &&
        rej.r.steps[0].code === 'USER_REJECTED_CONFIRMATION' &&
        rej.r.steps[1].ok === false &&
        app.r.steps[0].ok === true &&
        app.r.steps[1].ok === true && app.r.steps[1].summary.includes('外部指南') &&
        cfg.localReadOnlyMounts.length === 0
      );
    }

    /* 13. 断点续跑保留本场 sessionGrants + P2-1 清洗防冒充与 CAPABILITY_OFF 守卫 */
    {
      const userDataDir = makeTmpDir();
      const sandboxDir = makeTmpDir();
      const extDir = makeTmpDir();
      const permDir = makeTmpDir();
      fs.writeFileSync(path.join(extDir, 'resume.md'), '# 续跑后仍可读\n', 'utf8');
      fs.writeFileSync(path.join(permDir, 'secret.md'), '# 永久挂载\n', 'utf8');
      const cfg = sanitize({ excursionHardStopMode: 'pause', excursionCheckpointSteps: 1, localReadOnlyMounts: [] });
      const mgr1 = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => cfg,
        adapterFactory: makeToolAdapter(async () => ({
          text: '',
          finishReason: 'tool_calls',
          toolCalls: [{ id: 'sg1', type: 'function', name: 'local_request_read_access', argumentsRaw: JSON.stringify({ dirPath: extDir, reason: '续跑测试' }), arguments: { dirPath: extDir, reason: '续跑测试' }, parseError: null }]
        }))
      });
      const paused = await mgr1.runExcursion({ goal: '断点续跑保留临时授权', requestConfirmation: async () => 'approved' });

      // 篡改磁盘检查点：混入非 temp_ 命名且撞名永久挂载 docs 的伪造项
      const sessFile = path.join(userDataDir, 'excursion-sessions', `${paused.excursionId}.json`);
      const sessData = JSON.parse(fs.readFileSync(sessFile, 'utf8'));
      sessData.sessionGrants.push({ mountId: 'docs', rootPath: permDir, label: 'forged' });
      fs.writeFileSync(sessFile, JSON.stringify(sessData), 'utf8');

      // 13a: 续跑时 temp_1 正常可读，伪造 docs 仍受永久挂载 observe 档拦截
      let turn2 = 0;
      const mgr2 = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({
          excursionHardStopMode: 'pause',
          excursionCheckpointSteps: 2,
          localReadOnlyMounts: [{ mountId: 'docs', label: 'Docs', rootPath: permDir }],
          agentCapabilityModes: { 'local.outline': 'observe' }
        }),
        adapterFactory: makeToolAdapter(async () => {
          turn2++;
          if (turn2 === 1) {
            return { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'sg2', type: 'function', name: 'local_outline', argumentsRaw: '{"mountId":"temp_1","relPath":"resume.md"}', arguments: { mountId: 'temp_1', relPath: 'resume.md' }, parseError: null }] };
          }
          if (turn2 === 2) {
            return { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'sg3', type: 'function', name: 'local_outline', argumentsRaw: '{"mountId":"docs","relPath":"secret.md"}', arguments: { mountId: 'docs', relPath: 'secret.md' }, parseError: null }] };
          }
          return { text: 'done', finishReason: 'stop', toolCalls: [] };
        })
      });
      const resumed = await mgr2.resumeExcursion({ excursionId: paused.excursionId });

      // 13b: 能力显式设为 off 时，即使 temp_1 也硬拒 CAPABILITY_OFF
      let turn3 = 0;
      const mgr3 = new ExcursionManager({
        userDataDir,
        sandboxDir,
        getConfig: () => sanitize({
          excursionHardStopMode: 'pause',
          localReadOnlyMounts: [],
          agentCapabilityModes: { 'local.outline': 'off' }
        }),
        adapterFactory: makeToolAdapter(async () => {
          turn3++;
          if (turn3 === 1) {
            return { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'sg4', type: 'function', name: 'local_outline', argumentsRaw: '{"mountId":"temp_1","relPath":"resume.md"}', arguments: { mountId: 'temp_1', relPath: 'resume.md' }, parseError: null }] };
          }
          return { text: 'off blocked', finishReason: 'stop', toolCalls: [] };
        })
      });
      const resumedOff = await mgr3.resumeExcursion({ excursionId: paused.excursionId });

      check(
        '13. 断点续跑保留本场 sessionGrants + P2-1 防冒充与 off 档守卫：temp_1 可读、伪造 docs 被 observe 拦截、off 档硬拒 CAPABILITY_OFF',
        paused.status === 'paused' &&
        resumed.ok === true && resumed.status === 'paused' &&
        resumed.steps[1].ok === true && resumed.steps[1].summary.includes('续跑后仍可读') &&
        resumed.steps[2].ok === false && resumed.steps[2].code === 'OBSERVE_MODE_INTERCEPTED' &&
        resumedOff.ok === true && resumedOff.steps[3].ok === false && resumedOff.steps[3].code === 'CAPABILITY_OFF'
      );
    }

    /* 14. 变异 M-3C7 捕获：删 resolveMountRelativeTarget 中的 isHardForbiddenTargetPath 校验 */
    {
      const mutMod = loadMutatedModule('src/local-ro-mounts.js', (src) =>
        src.replace(
          "if (isHardForbiddenTargetPath(realTarget, { userDataDir: opts && opts.userDataDir, fs: fsImpl })) {\n    return { ok: false, code: 'HARD_FORBIDDEN_PATH', error: 'HARD_FORBIDDEN_PATH' };\n  }",
          '/* M-3C7 removed */'
        )
      );
      const fakeMount = path.join(os.tmpdir(), 'v3x-exc-c-m3c7-work');
      const fakeFs = {
        lstatSync: () => ({ isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true }),
        realpathSync: () => path.join(fakeMount, '.ssh', 'id_rsa_link')
      };
      const mutRes = mutMod.resolveMountRelativeTarget(fakeMount, 'safe_alias.txt', fakeFs);
      const origRes = resolveMountRelativeTarget(fakeMount, 'safe_alias.txt', fakeFs);
      check(
        '14. 变异 M-3C7 捕获：删掉 realpathSync 后硬禁区校验则 .ssh 目标被放行，原实现硬拒 HARD_FORBIDDEN_PATH',
        mutRes.ok === true && origRes.ok === false && origRes.code === 'HARD_FORBIDDEN_PATH'
      );
    }

    /* 15. 变异 M-3C8 捕获：删 DEFAULT_FIND_IGNORED_DIRS 忽略集合 */
    {
      const mountDir = makeTmpDir();
      fs.mkdirSync(path.join(mountDir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(mountDir, 'dist', 'bundle.js'), 'var a=1;', 'utf8');
      const mounts = [{ mountId: 'm1', label: 'M1', rootPath: mountDir }];
      const mutMod = loadMutatedModule('src/local-ro-mounts.js', (src) =>
        src.replace('if (DEFAULT_FIND_IGNORED_DIRS.has(lower)) continue;', '/* M-3C8 removed */')
      );
      const mutRes = mutMod.localFindFiles(mounts, { mountId: 'm1' });
      const origRes = localFindFiles(mounts, { mountId: 'm1' });
      check(
        '15. 变异 M-3C8 捕获：删掉 DEFAULT_FIND_IGNORED_DIRS 后 dist/bundle.js 被扫出，原实现彻底忽略',
        mutRes.matches.some((m) => m.relPath === 'dist/bundle.js') &&
        origRes.matches.length === 0
      );
    }

    /* 16. 变异 M-3C9 捕获：删凭据文件名黑名单 .git-credentials */
    {
      const mountDir = makeTmpDir();
      fs.writeFileSync(path.join(mountDir, '.git-credentials'), 'dummy-git-cred-entry\n', 'utf8');
      const mounts = [{ mountId: 'm1', label: 'M1', rootPath: mountDir }];
      const mutMod = loadMutatedModule('src/local-ro-mounts.js', (src) =>
        src.replace("'.git-credentials', ", '/* M-3C9 removed */ ')
      );
      const mutRes = mutMod.localFindFiles(mounts, { mountId: 'm1' });
      const origRes = localFindFiles(mounts, { mountId: 'm1' });
      check(
        '16. 变异 M-3C9 捕获：删掉 .git-credentials 拦截后凭据文件被扫出，原实现彻底屏蔽',
        mutRes.matches.some((m) => m.name === '.git-credentials') &&
        origRes.matches.length === 0
      );
    }
  } finally {
    for (const d of tmpDirs) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
  }

  done();
})();

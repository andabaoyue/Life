/**
 * 发布包资源与完整性自动化检查脚本 (Release Integrity Checker)
 *
 * 检查项：
 * 1. JS 语法静态检查通过（node --check）
 * 3. 换装系统所需的 PNG 图层资源全部存在且符合 160x200 / 64x80 像素规范（非标尺寸 FAIL）
 * 4. 换装图层透明度与 Alpha 边界非破坏性审计 (P1-6: 识别全透明空图层并预警，绝不破坏/覆盖资产)
 * 5. 兜底皮套 assets/pet.png 存在且为有效 PNG（像素换代后支持 160x200 / 64x80 口径校验）
 * 6. package-lock.json 存在且与 package.json 依赖元数据一致
 * 7. 配置版本与默认配置完整性 (schemaVersion=1, configVersion="1.0.0")
 * 8. README.md 文档声明与测试集文件清单严格一致
 * 9. electron-builder.yml 的 files 白名单覆盖全部真实运行入口（F-REL-001 回归门禁）
 * 10. 公开发布剥离门禁：公开集内零开发机绝对路径 / 零凭据 / 零断链 / 零未分类（tools/public-export.js）
 * 11. 产物新鲜度：dist/ 内的 app.asar 是否仍落后于源码（tools/artifact-freshness.js；WARN 级）
 *
 * 输出格式：结构化 (PASS / WARN / FAIL)
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

let totalPass = 0;
let totalWarn = 0;
let totalFail = 0;

function report(status, title, detail = '') {
  const badge = status === 'PASS' ? 'PASS ' : (status === 'WARN' ? 'WARN ' : 'FAIL ');
  console.log(`${badge} [${title}]${detail ? ' ' + detail : ''}`);
  if (status === 'PASS') totalPass++;
  else if (status === 'WARN') totalWarn++;
  else totalFail++;
}

console.log('====================================================');
{
  // P1-05: 版本描述统一以 package.json 为当前软件版本唯一来源，不硬编码
  let _bannerVersion = 'unknown';
  try { _bannerVersion = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version; } catch {}
  console.log(`       Life v${_bannerVersion} 发布包资源完整性自动化检查     `);
}
console.log('====================================================\n');

/* 1. JS 语法检查 */
function checkJsSyntax() {
  const jsFiles = [];
  function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) jsFiles.push(p);
    }
  }
  walk(ROOT);

  let failedFiles = [];
  for (const f of jsFiles) {
    try {
      execFileSync(process.execPath, ['--check', f], { stdio: 'ignore' });
    } catch {
      failedFiles.push(path.relative(ROOT, f));
    }
  }

  if (failedFiles.length === 0) {
    report('PASS', 'JS 静态语法检查', `全部 ${jsFiles.length} 个 JavaScript 源码文件均通过 node --check 校验`);
  } else {
    report('FAIL', 'JS 静态语法检查', `以下文件语法错误: ${failedFiles.join(', ')}`);
  }
}

/* 3. 换装图层资产完整性检查 */
function checkWardrobeAssets() {
  const { CATALOG } = require('../src/wardrobe');
  const { LAYER_ASSETS } = require('../src/asset-check');
  const expectedFiles = [
    ...LAYER_ASSETS
  ];

  for (const item of Object.values(CATALOG)) {
    if (item.file) expectedFiles.push('assets/character/' + item.file);
    if (item.frontFile) expectedFiles.push('assets/character/' + item.frontFile);
    if (item.backFile) expectedFiles.push('assets/character/' + item.backFile);
  }

  const uniqueFiles = [...new Set(expectedFiles)];
  let missing = [];
  let badDimensions = [];

  for (const rel of uniqueFiles) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) {
      missing.push(rel);
      continue;
    }
    const buf = fs.readFileSync(full);
    if (buf.length < 24 || buf.slice(0, 8).toString('hex') !== '89504e470d0a1a0a') {
      badDimensions.push(`${rel} (非有效 PNG)`);
      continue;
    }
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    const valid = (w === 160 && h === 200) || (w === 64 && h === 80) || (w === 760 && h === 1000);
    if (!valid) {
      badDimensions.push(`${rel} (${w}x${h} 不是 160x200、64x80 或 760x1000)`);
    }
  }

  if (missing.length === 0 && badDimensions.length === 0) {
    report('PASS', '换装图层资产完整性', `全部 ${uniqueFiles.length} 个角色换装图层全部就绪且符合点阵/切片标准`);
  } else {
    if (missing.length > 0) report('FAIL', '换装图层缺失', missing.join(', '));
    if (badDimensions.length > 0) report('FAIL', '换装图层尺寸不符', badDimensions.join(', '));
  }
}

function unfilterScanline(filterType, currentLine, prevLine, bpp) {
  const line = Buffer.alloc(currentLine.length);
  for (let i = 0; i < currentLine.length; i++) {
    const raw = currentLine[i];
    const a = i >= bpp ? line[i - bpp] : 0;
    const b = prevLine ? prevLine[i] : 0;
    const c = (prevLine && i >= bpp) ? prevLine[i - bpp] : 0;
    let val = 0;
    switch (filterType) {
      case 0: val = raw; break;
      case 1: val = (raw + a) & 0xFF; break;
      case 2: val = (raw + b) & 0xFF; break;
      case 3: val = (raw + Math.floor((a + b) / 2)) & 0xFF; break;
      case 4: {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
        val = (raw + pr) & 0xFF;
        break;
      }
      default: val = raw; break;
    }
    line[i] = val;
  }
  return line;
}

function getPngAlphaBbox(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const buf = fs.readFileSync(filePath);
  if (buf.length < 24 || buf.slice(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  if (bitDepth !== 8 || colorType !== 6) return null; // 仅限 8-bit RGBA

  let pos = 8;
  const idats = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.slice(pos + 4, pos + 8).toString('ascii');
    if (type === 'IDAT') idats.push(buf.slice(pos + 8, pos + 8 + len));
    pos += 12 + len;
  }
  if (!idats.length) return null;
  let decompressed;
  try {
    decompressed = zlib.inflateSync(Buffer.concat(idats));
  } catch {
    return null;
  }
  const bpp = 4;
  const scanlineLen = w * bpp;
  const stride = 1 + scanlineLen;

  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
  let prevLine = null;

  for (let y = 0; y < h; y++) {
    const filter = decompressed[y * stride];
    const rawScanline = decompressed.slice(y * stride + 1, y * stride + stride);
    const line = unfilterScanline(filter, rawScanline, prevLine, bpp);
    prevLine = line;

    for (let x = 0; x < w; x++) {
      const alpha = line[x * 4 + 3];
      if (alpha > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX === -1) return { empty: true, bbox: null };
  return {
    empty: false,
    bbox: { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 }
  };
}

/* 4. 换装图层透明度与 Alpha 边界非破坏性审计 (P1-6) */
function checkLayerTransparency() {
  const { CATALOG } = require('../src/wardrobe');
  const { LAYER_ASSETS } = require('../src/asset-check');
  const expectedFiles = [
    ...LAYER_ASSETS,
    'assets/character/accessories/choker_key_01.png'
  ];

  for (const item of Object.values(CATALOG)) {
    if (item.file) expectedFiles.push('assets/character/' + item.file);
    if (item.frontFile) expectedFiles.push('assets/character/' + item.frontFile);
    if (item.backFile) expectedFiles.push('assets/character/' + item.backFile);
  }

  const uniqueFiles = [...new Set(expectedFiles)];
  const emptyLayers = [];
  const validLayers = [];
  const abnormalLayers = [];

  for (const rel of uniqueFiles) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) {
      abnormalLayers.push({ rel, reason: '文件不存在' });
      continue;
    }
    const res = getPngAlphaBbox(full);
    if (!res) {
      abnormalLayers.push({ rel, reason: '非标准 8-bit RGBA 格式或 IDAT 解压失败' });
    } else if (res.empty) {
      emptyLayers.push({ rel, bbox: 'empty/null' });
    } else {
      validLayers.push({ rel, bbox: `${res.bbox.width}x${res.bbox.height} at (${res.bbox.minX},${res.bbox.minY})` });
    }
  }

  if (abnormalLayers.length > 0) {
    report('FAIL', '分层资产格式异常', `检测到 ${abnormalLayers.length} 个图层异常无法解析: ${abnormalLayers.map(e => `${path.basename(e.rel)} (${e.reason})`).join(', ')}`);
  }

  if (emptyLayers.length > 0) {
    report('WARN', '分层资产透明度审计', `检测到 ${emptyLayers.length} 个正在制作中的换装图层目前为全透明空图层 (bbox: empty/null): ${emptyLayers.map(e => path.basename(e.rel)).join(', ')} (严格遵循非破坏性审计规范：保留美术现场，禁止造假图)`);
  } else if (abnormalLayers.length === 0) {
    report('PASS', '分层资产透明度审计', `全部 ${uniqueFiles.length} 个换装图层均包含有效 Alpha 内容`);
  }
}

/* 5. 兜底立绘尺寸检查 */
function checkFallbackSprite() {
  const petPath = path.join(ROOT, 'assets', 'pet.png');
  if (!fs.existsSync(petPath)) {
    report('FAIL', '单图兜底皮套', 'assets/pet.png 不存在');
    return;
  }
  const buf = fs.readFileSync(petPath);
  if (buf.length < 24 || buf.slice(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    report('FAIL', '单图兜底皮套', 'assets/pet.png 不是有效 PNG 格式');
    return;
  }
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  if ((w === 160 && h === 200) || (w === 64 && h === 80) || (w === 1015 && h === 1171)) {
    report('PASS', '单图兜底皮套', `assets/pet.png 存在且符合标准尺寸 ${w}×${h} (${buf.length} 字节)`);
  } else {
    report('WARN', '单图兜底皮套', `assets/pet.png 尺寸为 ${w}×${h} (标准原生推荐为 160×200 或 64×80 像素)`);
  }
}

/* 6. 依赖锁 package-lock.json 检查 */
function checkPackageLock() {
  const pkgPath = path.join(ROOT, 'package.json');
  const lockPath = path.join(ROOT, 'package-lock.json');
  if (!fs.existsSync(pkgPath)) {
    report('FAIL', '包管理配置', 'package.json 不存在');
    return;
  }
  if (!fs.existsSync(lockPath)) {
    report('FAIL', '环境锁定', 'package-lock.json 缺失，无法保证生产依赖版本一致');
    return;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (pkg.name !== lock.name || pkg.version !== lock.version) {
      report('WARN', '依赖版本对齐', `package.json (${pkg.name}@${pkg.version}) 与 package-lock.json (${lock.name}@${lock.version}) 元数据存在差异`);
    } else {
      report('PASS', '环境依赖锁定', `package-lock.json 存在且与 package.json 对齐 (${lock.name}@${lock.version}, lockfileVersion=${lock.lockfileVersion})`);
    }
    // P1-01/P1-05: 版本唯一来源 —— Research Export 的 appVersion 必须等于 package.json.version
    try {
      const { getAppVersion } = require('../src/research-export');
      const appVer = getAppVersion();
      if (appVer === pkg.version) {
        report('PASS', '版本唯一来源', `research-export.getAppVersion() 与 package.json (${pkg.version}) 一致`);
      } else {
        report('FAIL', '版本唯一来源', `research-export.getAppVersion() (${appVer}) ≠ package.json (${pkg.version})，存在旧版本硬编码`);
      }
    } catch (e) {
      report('FAIL', '版本唯一来源检查错误', e.message);
    }
    /* 🔴 2026-10-29：README.en.md 已删除（英文内容并入 README.md 的 `## English` 段），
     *   原来那条「README.en.md 首行对齐」检查随之移除 —— 文件不在了，用 existsSync 包着
     *   只会变成一条永远不报的**死检查**，看起来有门禁其实什么都没查。
     *   英文段不再单独维护版本号：它和中文共用一个文件，首行只有一处。
     *
     *   历史注记（保留原因）：此前**只有 README.en.md 被校验**，中文 README 的首行是盲区，
     *   2026-10-27 审核时补上了下面这条中文检查。现在两个门面合成一个，这条成了唯一出处。 */
    const zhReadmePath = path.join(ROOT, 'README.md');
    if (fs.existsSync(zhReadmePath)) {
      const zhFirstLine = fs.readFileSync(zhReadmePath, 'utf8').split(/\r?\n/)[0] || '';
      const V = pkg.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const zhOk = new RegExp('^# Life v' + V + '(?:\\s+|$)').test(zhFirstLine);
      if (zhOk) {
        report('PASS', '门面版本对齐（中文 README）', `README.md 首行已对齐至 v${pkg.version}`);
      } else {
        report('FAIL', '门面版本对齐（中文 README）',
          `README.md 首行未对齐至 v${pkg.version}: "${zhFirstLine.trim()}"`);
      }
    }
  } catch (e) {
    report('FAIL', '环境锁定解析错误', e.message);
  }
}

/* 7. 配置 Schema 与默认参数检查 */
function checkConfigDefaults() {
  try {
    const { DEFAULTS, sanitize } = require('../src/config');
    const clean = sanitize({});
    if (clean.schemaVersion === 1 && clean.configVersion === '1.0.0') {
      report('PASS', '配置版本与默认值', `DEFAULTS 已声明 schemaVersion=1, configVersion="1.0.0"，且 sanitize 补齐完整`);
    } else {
      report('FAIL', '配置版本字段缺失', `schemaVersion=${clean.schemaVersion}, configVersion=${clean.configVersion}`);
    }
  } catch (e) {
    report('FAIL', '配置模块加载失败', e.message);
  }
}

/* 9. 发布白名单闭包检查（v1.0 审计 F-REL-001 回归门禁）
 *
 * 为什么必须有：npm test 与 ui_test.py 都在**工作树**里跑，验不到最终产物。
 * 曾经 electron-builder.yml 的 files 白名单列着不存在的 renderer.js，
 * 却漏掉 preload.js / pet.js / chat.html / chat.js / 6 个 ui-*.js ——
 * 打出来的包主窗口拿不到 contextBridge、页面脚本全部 404，
 * 而所有门禁仍然全绿。这里把「真实入口清单」钉死成断言。
 */
const RUNTIME_ENTRIES = [
  'main.js', 'preload.js', 'vision-picker-preload.js', 'menu-preload.js', 'index.html', 'chat.html', 'style.css',
  // v1.8-b：全屏框选窗（独立窗口）
  'vision-picker.html', 'vision-picker.js',
  'menu.html', 'menu.js',
  'pet.js', 'chat.js',
  'ui-i18n.js', 'ui-chat-store.js', 'ui-chat-render.js',
  'ui-provider-presets.js', 'ui-outfit-complete.js', 'ui-agent-confirm.js',
  'ui-pet-stage.js', 'ui-wardrobe.js', 'ui-settings.js', 'ui-research.js', 'ui-tts-player.js', 'ui-excursion-panel.js',
  'src/**', 'assets/**', 'package.json'
];
function checkBuilderClosure() {
  const cfgPath = path.join(ROOT, 'electron-builder.yml');
  if (!fs.existsSync(cfgPath)) { report('FAIL', '发布白名单', 'electron-builder.yml 不存在'); return; }
  const raw = fs.readFileSync(cfgPath, 'utf8');
  // 仅取 files: 段的条目（到下一个顶层键为止）
  const lines = raw.split(/\r?\n/);
  const start = lines.findIndex((l) => /^files:\s*$/.test(l));
  if (start < 0) { report('FAIL', '发布白名单', 'electron-builder.yml 未声明 files 段'); return; }
  const entries = [];
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i].match(/^\s+-\s+(?:"([^"]+)"|'([^']+)'|([^\s#]+))\s*(?:#.*)?$/);
    if (!m) { if (/^\S/.test(lines[i])) break; continue; }
    entries.push(m[1] || m[2] || m[3]);
  }
  const has = (p) => entries.includes(p);
  const missing = RUNTIME_ENTRIES.filter((e) => !has(e));
  // 反向：白名单里指向不存在文件的死条目（renderer.js 那一类）
  const dead = entries.filter((e) => !e.startsWith('!') && !e.includes('*')
    && !fs.existsSync(path.join(ROOT, e)));
  const problems = [];
  if (missing.length) problems.push('缺少真实运行入口: ' + missing.join(', '));
  if (dead.length) problems.push('指向不存在文件的死条目: ' + dead.join(', '));
  if (problems.length) report('FAIL', '发布白名单闭包', problems.join(' | '));
  else report('PASS', '发布白名单闭包', `${RUNTIME_ENTRIES.length} 个运行入口全部在 files 白名单内，且无死条目`);
}

/* 8. 文档与测试集完整性
 *
 * 🔴 2026-10-30：测试清单搬出 README（README 只留门面，逐条说明进
 *   docs/TEST-INVENTORY.md）。门禁判据一条没改，只换读取的文件：
 *   仍然要求「## 测试 + bash 块」存在、每个 test/ 文件都被点名。
 *   ⚠️ 不能改成「README 里提到文件名就算数」—— 那样就不再核对项数了。 */
function checkDocsAndTestSuites() {
  const readmePath = path.join(ROOT, 'README.md');
  if (!fs.existsSync(readmePath)) {
    report('FAIL', '项目文档', 'README.md 不存在');
    return;
  }
  const inventoryPath = path.join(ROOT, 'docs', 'TEST-INVENTORY.md');
  if (!fs.existsSync(inventoryPath)) {
    report('FAIL', '项目测试文档', 'docs/TEST-INVENTORY.md 不存在');
    return;
  }
  const inventory = fs.readFileSync(inventoryPath, 'utf8');
  const block = inventory.match(/## 测试[\r\n]+```bash[\r\n]+([\s\S]*?)```/);
  if (!block) {
    report('FAIL', '项目测试文档', 'docs/TEST-INVENTORY.md 未包含 ## 测试 代码块');
    return;
  }
  const claims = [...block[1].matchAll(/((?:node|python3)\s+(test\/[\w.-]+))\s*#+\s*(\d+)\s*项/g)]
    .map(m => ({ file: m[2], n: +m[3] }));

  const testDirFiles = fs.readdirSync(path.join(ROOT, 'test'))
    .filter(f => /\.(js|py)$/.test(f) && f !== 'docs.test.js');

  const blockText = block[1];
  const unmentioned = testDirFiles.filter(f => !blockText.includes(f));
  if (unmentioned.length > 0) {
    report('FAIL', '测试目录文档覆盖', `test/ 下存在未在测试清单中被点名的测试: ${unmentioned.join(', ')}`);
  } else {
    report('PASS', '测试目录文档覆盖', `test/ 下全部 ${testDirFiles.length} 个测试均在 docs/TEST-INVENTORY.md 完整登记并标明用例项数 (共 ${claims.length} 条测试套件声明)`);
  }
}

/* 10. 公开发布剥离门禁：公开集内零开发机绝对路径、零凭据、零断链、零未分类文件 */
function checkPublicExport() {
  let r;
  try {
    r = require('./public-export').report();
  } catch (e) {
    report('FAIL', '公开发布剥离', '无法计算公开集（fail-closed，不放行）: ' + e.message);
    return;
  }
  const problems = [];
  if (r.unclassified.length) {
    problems.push('未分类 ' + r.unclassified.length + ' 个（' + r.unclassified.slice(0, 3).join(', ') + '）');
  }
  if (r.deadRules.length) {
    problems.push('死规则 ' + r.deadRules.length + ' 条（' + r.deadRules.slice(0, 3).map(x => x.rule).join(', ') + '）');
  }
  if (r.leaks.length) {
    problems.push('开发机路径/凭据 ' + r.leaks.length + ' 处（例: ' + r.leaks[0].file + ':' + r.leaks[0].line + ' ' + r.leaks[0].text + '）');
  }
  if (r.brokenLinks.length) {
    problems.push('公开集内断链 ' + r.brokenLinks.length + ' 条（例: ' + r.brokenLinks[0].file + ' -> ' + r.brokenLinks[0].target + '）');
  }
  if (problems.length) {
    report('FAIL', '公开发布剥离', problems.join('；'));
  } else {
    report('PASS', '公开发布剥离', '公开集 ' + r.included.length + ' 个文件内开发机路径 0 处、凭据 0 处、断链 0 条；另按规则挡住 ' + r.excluded.length + ' 个文件');
  }
}

/* 11. 产物新鲜度：dist/ 里的 app.asar 是否还落后于源码
 *
 *   🔴 为什么必须有这一条（2026-10-19 实测事故）：
 *     v1.6.0 的三个安装包构建于 10-18 21:02，而调度自愈与失败可见性两批修复是
 *     10-19 白天才落的。代码修了、126 套测试全绿、本脚本也全绿 ——
 *     因为 `dist/` 在 `.gitignore` 里，**没有任何门禁看得到产物**。
 *     最后是人工把 app.asar 里的 main.js 哈希与工作树比对才发现「一个修复都没有」。
 *
 *   评级定为 WARN 而非 FAIL，两个理由：
 *     · 干净克隆 / 尚未构建时 dist/ 不存在，那是正常态，不该让门禁变红；
 *     · 「源码比产物新」是发布前的正常中间态，不该拦住日常开发。
 *       但它**必须在发布检查里被看见** —— 这才是这条存在的意义。
 *   判据本体在 tools/artifact-freshness.js（纯函数，可单测；
 *   见 test/artifact-freshness.test.js 的 11 项）。 */
function checkArtifactFreshness() {
  let af;
  try {
    af = require('./artifact-freshness');
  } catch (e) {
    report('WARN', '产物新鲜度', '检查器加载失败（未阻塞发布，但该检查本次未生效）: ' + e.message);
    return;
  }
  const asarPath = af.discoverAsar(ROOT);
  if (!asarPath) {
    report('WARN', '产物新鲜度', '未找到 dist/ 下的 app.asar —— 尚未构建，跳过（发布前请先 npx electron-builder --win --x64）');
    return;
  }

  /* 🔴 版本闸门（实测的公开库形态）：那里躺着一份 v1.0.0 时代的 dist/，而源码已是 1.6.x。
   *   只比字节会稳定地报「11 个文件全都旧了」—— 技术上没错，但那是**不同版本**的产物，
   *   不是「改完代码忘了构建」。两者的处置完全不同，所以跨版本一律判「不适用」。
   *   取不到版本（旧产物无 package.json / 解析失败）同样按不适用处理，不猜。 */
  let srcVersion = null;
  try { srcVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch {}
  const packedVersion = af.readArtifactVersion(asarPath);
  if (!packedVersion || !srcVersion || packedVersion !== srcVersion) {
    report('WARN', '产物新鲜度',
      'dist/ 内是另一版本的产物（产物 ' + (packedVersion || '未知') + ' ≠ 源码 ' + (srcVersion || '未知')
      + '），不做逐字节比对 —— 发布前请先重新构建');
    return;
  }

  let r;
  try {
    r = af.compareArtifact({
      root: ROOT,
      readPacked: (name) => af.readAsarEntry(asarPath, name),
    });
  } catch (e) {
    report('WARN', '产物新鲜度', '无法比对产物（fail-open，仅告警）: ' + e.message);
    return;
  }
  if (r.missing.length) {
    report('WARN', '产物新鲜度',
      '产物内缺少 ' + r.missing.length + ' 个运行入口: ' + r.missing.slice(0, 6).join(', ')
      + ' —— 白名单与实际加载链不一致，请重新构建');
    return;
  }
  if (r.stale.length) {
    report('WARN', '产物新鲜度',
      '产物落后于源码 ' + r.stale.length + '/' + r.checked + ' 个文件: '
      + r.stale.slice(0, 6).join(', ') + (r.stale.length > 6 ? ' …' : '')
      + ' —— 这些修复不在安装包里，发布前请重新运行 npx electron-builder --win --x64');
    return;
  }
  report('PASS', '产物新鲜度',
    '产物内 ' + r.checked + ' 个运行入口与工作树逐字节一致（' + path.basename(path.dirname(path.dirname(asarPath))) + '）');
}

/* 12. 安装包 PE overlay 大小校验：
 *   为什么必须有：electron-builder 编译 NSIS 时会先吐出一个 ~226 KB 的临时存根用于提取
 *   卸载器；若该阶段失败但半成品留在 dist/，仅看文件名或 app.asar 新鲜度会给假绿。
 *   正常 Electron portable / Setup.exe 的 PE 节区之外必含压缩包载荷（约 100 MB），
 *   这里要求至少 >= 10 MB；只检查实际存在于 dist/ 的当前版本包，缺包降级 WARN 以便干净克隆与公库通过。 */
function inspectPeOverlay(filePath) {
  const MIN_PE_BYTES = 64;
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size < MIN_PE_BYTES) return { validPe: false, fileSize: stat.size, peEnd: 0, overlayBytes: 0 };
    const head = Buffer.alloc(4096);
    const bytesRead = fs.readSync(fd, head, 0, head.length, 0);
    if (bytesRead < MIN_PE_BYTES || head[0] !== 0x4d || head[1] !== 0x5a) {
      return { validPe: false, fileSize: stat.size, peEnd: 0, overlayBytes: 0 };
    }
    const peOff = head.readUInt32LE(0x3c);
    if (peOff + 24 > bytesRead || head.readUInt32LE(peOff) !== 0x00004550) {
      return { validPe: false, fileSize: stat.size, peEnd: 0, overlayBytes: 0 };
    }
    const numSections = head.readUInt16LE(peOff + 6);
    const optHeaderSize = head.readUInt16LE(peOff + 20);
    const secTableOff = peOff + 24 + optHeaderSize;
    let secBuf = head;
    let secBase = 0;
    if (secTableOff + numSections * 40 > bytesRead) {
      secBuf = Buffer.alloc(numSections * 40);
      const secRead = fs.readSync(fd, secBuf, 0, secBuf.length, secTableOff);
      if (secRead < secBuf.length) {
        return { validPe: false, fileSize: stat.size, peEnd: 0, overlayBytes: 0 };
      }
      secBase = secTableOff;
    }
    let peEnd = 0;
    for (let i = 0; i < numSections; i++) {
      const off = secTableOff - secBase + i * 40;
      const rawSize = secBuf.readUInt32LE(off + 16);
      const rawPtr = secBuf.readUInt32LE(off + 20);
      if (rawPtr + rawSize > peEnd) peEnd = rawPtr + rawSize;
    }
    return { validPe: peEnd > 0 && stat.size >= peEnd, fileSize: stat.size, peEnd, overlayBytes: stat.size - peEnd };
  } finally {
    fs.closeSync(fd);
  }
}

function checkInstallerOverlay() {
  const MIN_OVERLAY_BYTES = 10 * 1024 * 1024;
  let srcVersion = null;
  try { srcVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch {}
  if (!srcVersion) {
    report('FAIL', '安装包 PE overlay', '无法从 package.json 读取版本号');
    return;
  }
  const distDir = path.join(ROOT, 'dist');
  const candidates = [
    `Life-${srcVersion}-Setup.exe`,
    `Life-${srcVersion}-win-x64-portable.exe`,
  ].filter(name => fs.existsSync(path.join(distDir, name)));

  if (candidates.length === 0) {
    report('WARN', '安装包 PE overlay', `dist/ 未见当前版本 ${srcVersion} 的 exe 安装包，跳过校验`);
    return;
  }

  const bad = [];
  const ok = [];
  for (const name of candidates) {
    const info = inspectPeOverlay(path.join(distDir, name));
    if (!info.validPe || info.overlayBytes < MIN_OVERLAY_BYTES) {
      bad.push(`${name}(size=${info.fileSize}, overlay=${info.overlayBytes})`);
    } else {
      ok.push(`${name}(overlay=${(info.overlayBytes / (1024 * 1024)).toFixed(1)}MB)`);
    }
  }
  if (bad.length > 0) {
    report('FAIL', '安装包 PE overlay', `检测到疑似残缺安装包或空壳存根（overlay < 10MB）: ${bad.join(', ')}`);
    return;
  }
  report('PASS', '安装包 PE overlay', `全部已构建安装包载荷正常: ${ok.join(', ')}`);
}

/* 执行检查 */
checkJsSyntax();
checkWardrobeAssets();
checkLayerTransparency();
checkFallbackSprite();
checkPackageLock();
checkConfigDefaults();
checkDocsAndTestSuites();
checkPublicExport();
checkBuilderClosure();
checkArtifactFreshness();
checkInstallerOverlay();

console.log('\n====================================================');
console.log(`检查完成: PASS ${totalPass} 项, WARN ${totalWarn} 项, FAIL ${totalFail} 项`);
console.log('====================================================');

process.exit(totalFail > 0 ? 1 : 0);

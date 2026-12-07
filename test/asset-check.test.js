/**
 * 启动资源完整性检查器（src/asset-check.js）单元测试
 *
 * 覆盖：
 * 1. 真实仓库全量 160×200 素体/表情/动作/FX/道具与衣柜双层拆图校验全绿
 * 2. 缺失核心像素素体 base_pixel_chibi.png 时正确告警并置 hasLayers=false
 * 3. 缺失单个 fx 或 props PNG 时不再静默吞掉，准确写入 missing 与 warnings
 * 4. 缺失双层头发 frontFile / backFile 时准确写入 missing 与 warnings
 * 5. 缺失兜底图 assets/pet.png 时 ok=false、hasFallback=false 并给出告警
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { checkAssets, CRITICAL_ASSETS, LAYER_ASSETS } = require('../src/asset-check');
const { CATALOG } = require('../src/wardrobe');

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log('PASS  ' + name);
  } catch (e) {
    failures++;
    console.log('FAIL  ' + name + '  ' + e.message);
  }
}

function createPopulatedAssetDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskpet-test-'));
  const files = new Set([...CRITICAL_ASSETS, ...LAYER_ASSETS]);
  for (const item of Object.values(CATALOG)) {
    if (!item || typeof item.file !== 'string') continue;
    for (const f of [item.file, item.frontFile, item.backFile]) {
      if (typeof f === 'string' && f.length > 0) files.add(`assets/character/${f}`);
    }
  }
  for (const rel of files) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, 'stub');
  }
  return dir;
}

check('真实仓库调用 checkAssets(ROOT, CATALOG) 返回 ok:true、hasLayers:true 且零缺失零告警', () => {
  const r = checkAssets(ROOT, CATALOG);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.hasFallback, true);
  assert.strictEqual(r.hasLayers, true);
  assert.deepStrictEqual(r.missing, []);
  assert.deepStrictEqual(r.warnings, []);
});

check('缺失核心像素素体 base_pixel_chibi.png 时写入 missing 与 warnings 且 hasLayers=false', () => {
  const dir = createPopulatedAssetDir();
  try {
    const target = 'assets/character/base/base_pixel_chibi.png';
    fs.unlinkSync(path.join(dir, target));
    const r = checkAssets(dir, CATALOG);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.hasLayers, false);
    assert(r.missing.includes(target));
    assert(r.warnings.some(w => w.includes('base_pixel_chibi.png')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

check('缺失单个 fx 或 props PNG 时准确写入 missing 与 warnings（不再静默吞掉）', () => {
  const dir = createPopulatedAssetDir();
  try {
    const fxTarget = 'assets/character/fx/sleep_zzz_0.png';
    const propTarget = 'assets/character/props/sit_cushion_front_0.png';
    fs.unlinkSync(path.join(dir, fxTarget));
    fs.unlinkSync(path.join(dir, propTarget));
    const r = checkAssets(dir, CATALOG);
    assert.strictEqual(r.ok, true);
    assert(r.missing.includes(fxTarget));
    assert(r.missing.includes(propTarget));
    assert(r.warnings.some(w => w.includes(fxTarget)));
    assert(r.warnings.some(w => w.includes(propTarget)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

check('缺失双层头发 frontFile 或 backFile 时准确写入 missing 与 warnings', () => {
  const dir = createPopulatedAssetDir();
  try {
    const frontRel = 'assets/character/hair/silver_wavy_01_front.png';
    const backRel = 'assets/character/hair/silver_wavy_01_back.png';
    fs.unlinkSync(path.join(dir, frontRel));
    fs.unlinkSync(path.join(dir, backRel));
    const r = checkAssets(dir, CATALOG);
    assert(r.missing.includes(frontRel));
    assert(r.missing.includes(backRel));
    assert(r.warnings.some(w => w.includes('silver_wavy_01_front.png')));
    assert(r.warnings.some(w => w.includes('silver_wavy_01_back.png')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

check('缺失兜底图 assets/pet.png 时 ok=false、hasFallback=false 并给出兜底告警', () => {
  const dir = createPopulatedAssetDir();
  try {
    fs.unlinkSync(path.join(dir, 'assets/pet.png'));
    const r = checkAssets(dir, CATALOG);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.hasFallback, false);
    assert(r.missing.includes('assets/pet.png'));
    assert(r.warnings.some(w => w.includes('assets/pet.png')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

console.log('\n' + (failures ? failures + ' 项失败' : 'AssetCheck 测试全部通过'));
process.exit(failures ? 1 : 0);

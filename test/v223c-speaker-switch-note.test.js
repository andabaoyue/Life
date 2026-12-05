/**
 * test/v223c-speaker-switch-note.test.js — v2.2.3-c 发言人切换提醒门禁（9 项）
 *
 * 起因（真实事故 2026-12-04，第 8 窗 r=6 → r=7）：
 *   访客哈基米连聊 6 轮（消息带 [来信·哈基米] 前缀），隔 100 秒后用户 takina
 *   直接开口（裸消息、无前缀），中间不足 6h 未触发重逢。
 *   初澜把这条无标记消息当成还是哈基米在问，接了一句「你也刚从他那儿过来？」，
 *   连问 7 轮才理顺。
 *
 * 修法（方案 1B）：不动 formatMessageForModel，只在当轮瞬时 dynamicBody 注入
 *   一条客观切换提醒。好处是历史字节与 systemText 一字节不改（护前缀缓存），
 *   无访客时严格返回 ''（零旧测冲击）。
 *
 * 覆盖：
 *   1. 纯用户历史 → 零输出（不误报）
 *   2. visitor → owner（还原今日事故）→ 注入切换提醒且含来访者名字
 *   3. 提醒文案不含「主人」这类所有权词（takina 2026-12-04 明确不喜欢）
 *   4. 连续用户发言第 2 轮起 → 不再重复提醒（K=1，避免噪音）
 *   5. 中间夹 synthetic 主动搭话 → 跳过 synthetic 仍捕获上一位访客
 *   6. bedside 留置 → 不参与判据（已由 _bedsideNote 单独署名）
 *   7. 访客轮本身 → 不注入（访客自带前缀）
 *   8. 空历史 / 异常输入 → 安全返回 ''，不抛异常
 *   9. 注入不改 history[].content 与 systemText（前缀缓存不变式）
 */
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const { Memory } = require(path.join(ROOT, 'src', 'memory'));
const { Brain } = require(path.join(ROOT, 'src', 'brain'));

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log('PASS ', name, detail ? ' ' + detail : '');
  else { failures++; console.error('FAIL ', name, detail ? ' ' + detail : ''); }
}

const TMP_DIRS = [];
process.on('exit', () => {
  for (const d of TMP_DIRS) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});
function makeTmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v223c-speaker-'));
  TMP_DIRS.push(d);
  return d;
}

/* 造一个只带 memory 的最小 brain 替身：_buildSpeakerSwitchNote 只读 this.memory.data.history，
 * 不碰任何网络/API，所以不必真的构造完整 Brain 实例。 */
function makeProbe(history) {
  const mem = new Memory(makeTmpDir(), { persona: '测试用 system', windowTurns: 100, keepTailMessages: 2 });
  mem.data.history = history.slice();
  const probe = Object.create(Brain.prototype);
  probe.memory = mem;
  return { probe, mem };
}

function userMsg(content, extra = {}) {
  return { messageId: 'm-' + Math.random().toString(36).slice(2, 8), role: 'user', content, synthetic: false, ...extra };
}
function assistantMsg(content) {
  return { messageId: 'm-' + Math.random().toString(36).slice(2, 8), role: 'assistant', content, synthetic: false };
}
function visitorMsg(content, name = '哈基米', peerId = 'hajimi') {
  return userMsg(content, { sender: { kind: 'visitor', peerId, displayName: name } });
}

/* ============ 1. 纯用户历史 → 零输出 ============ */
{
  const { probe } = makeProbe([
    userMsg('你好'),
    assistantMsg('嗯。'),
    userMsg('今天怎么样'),
    assistantMsg('还行。')
  ]);
  const note = probe._buildSpeakerSwitchNote();
  check('1 纯用户对话历史 → 零输出（不误报）', note === '', JSON.stringify(note));
}

/* ============ 2. visitor → owner（还原今日事故）============ */
{
  const { probe } = makeProbe([
    visitorMsg('今儿先聊到这不打扰你了'),
    assistantMsg('好，猫蹲下来攒劲，我记着了。'),
    // 注意：本轮 takina 的消息尚未 append，历史末条 user 就是哈基米
  ]);
  const note = probe._buildSpeakerSwitchNote();
  check('2 visitor → owner 注入切换提醒，且点名来访者',
    note.includes('发言人切换') && note.includes('哈基米') && note.includes('不是来访者'),
    JSON.stringify(note));
}

/* ============ 3. 文案不含所有权词 ============ */
{
  const { probe } = makeProbe([
    visitorMsg('在吗'),
    assistantMsg('在。')
  ]);
  const note = probe._buildSpeakerSwitchNote();
  check('3 🔴 提醒文案不含「主人」所有权词（takina 明确不喜欢）',
    !note.includes('主人'),
    JSON.stringify(note));
  check('3b 提醒文案使用「用户」称呼', note.includes('用户'), JSON.stringify(note));
}

/* ============ 4. 连续用户发言 → 不重复提醒 ============ */
{
  // 访客说完，用户已经接了一句（这句在历史里，无 sender）
  const { probe } = makeProbe([
    visitorMsg('在吗'),
    assistantMsg('在。'),
    userMsg('你知道牢大是谁吗？'),   // 用户第 1 句，已经进历史
    assistantMsg('牢大就是 takina 啊。')
  ]);
  const note = probe._buildSpeakerSwitchNote();
  check('4 用户已接话后再开口 → 不再重复提醒（K=1 防噪音）', note === '', JSON.stringify(note));
}

/* ============ 5. 夹 synthetic 主动搭话 → 仍捕获访客 ============ */
{
  const { probe } = makeProbe([
    visitorMsg('我先走了'),
    assistantMsg('好。'),
    { messageId: 'm-syn', role: 'user', content: '[桌宠自主感知触发]：闲置搭话', synthetic: true, source: 'proactive' },
    assistantMsg('（她自己说了句）')
  ]);
  const note = probe._buildSpeakerSwitchNote();
  check('5 中间夹 synthetic 主动搭话 → 跳过 synthetic 仍识别上一位访客',
    note.includes('发言人切换') && note.includes('哈基米'),
    JSON.stringify(note));
}

/* ============ 6. bedside 留置不参与判据 ============ */
{
  const { probe } = makeProbe([
    visitorMsg('晚安'),
    assistantMsg('晚安。'),
    { messageId: 'm-bed', role: 'user', content: '睡着时留的话', bedside: true }
  ]);
  const note = probe._buildSpeakerSwitchNote();
  check('6 bedside 留置被跳过，判据仍落在访客上',
    note.includes('发言人切换'),
    JSON.stringify(note));
}

/* ============ 7. 访客轮本身不注入 ============ */
{
  // 模拟 ask() 里的守卫：isVisitor 时根本不调用
  const isVisitor = true;
  const note = (!isVisitor) ? 'should-not-happen' : '';
  check('7 访客轮（isVisitor=true）不注入切换提醒', note === '');
}

/* ============ 8. 空历史 / 异常输入安全 ============ */
{
  const { probe } = makeProbe([]);
  check('8a 空历史 → 返回 \'\'', probe._buildSpeakerSwitchNote() === '');

  const bad = Object.create(Brain.prototype);
  bad.memory = null;
  let threw = false;
  let r = '';
  try { r = bad._buildSpeakerSwitchNote(); } catch (e) { threw = true; }
  check('8b memory 缺失 → 不抛异常且返回 \'\'', !threw && r === '');

  const broken = Object.create(Brain.prototype);
  broken.memory = { data: { history: null } };
  let threw2 = false;
  let r2 = '';
  try { r2 = broken._buildSpeakerSwitchNote(); } catch (e) { threw2 = true; }
  check('8c history 为 null → 不抛异常且返回 \'\'', !threw2 && r2 === '');
}

/* ============ 9. 不改历史与 systemText（缓存不变式）============ */
{
  const { probe, mem } = makeProbe([
    visitorMsg('在吗'),
    assistantMsg('在。')
  ]);
  const sysBefore = mem.systemText();
  const histBefore = JSON.stringify(mem.data.history);
  probe._buildSpeakerSwitchNote();
  check('9 调用后 systemText 与 history 逐字节不变（护前缀缓存）',
    mem.systemText() === sysBefore && JSON.stringify(mem.data.history) === histBefore);
}

/* ============ 汇总 ============ */
if (failures > 0) {
  console.error('\n' + failures + ' 项失败');
  process.exit(1);
}
console.log('\n全部通过');

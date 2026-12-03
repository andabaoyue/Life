/**
 * test/v223b-visitor-ui.test.js — v2.2.3-b 第 3 批（访客 UI 层）门禁（14 项）
 *
 * 覆盖（纯 UI 层，绝不引入或接线 peer-gateway / peer-visitors / peer-mcp-server）：
 *   1-10: ui-chat-render.js 气泡分流、仅名字无后缀铭牌、首字安全切片、bedside/bridge 组合、
 *         synthetic/assistant 边界守卫、owner/assistant 反向对照、零伪造时间戳、纯函数边界
 *   11-12: chat.js buildBubble 真实 DOM 渲染与反向对照（textContent 防注入、.b-badge 位置）
 *   13-14: style.css 左侧专属色样式守卫 + 采数期零接线隔离
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const {
  setMarkContext,
  decideBubble,
  bubbleView,
  dividerNeeded
} = require(path.join(ROOT, 'ui-chat-render.js'));

setMarkContext({
  STATES: ['idle', 'happy'],
  knownWear: new Set(['gray_tee_01']),
  wearCandidates: ['wear:gray_tee_01']
});

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log('PASS ', name, detail ? ' ' + detail : '');
  else { failures++; console.error('FAIL ', name, detail ? ' ' + detail : ''); }
}

function makeMockDocument() {
  const makeNode = (tag) => {
    const node = {
      tagName: tag.toUpperCase(),
      className: '',
      children: [],
      _text: '',
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v == null ? '' : v); }
    };
    return node;
  };
  return { createElement: (tag) => makeNode(tag) };
}

function extractBuildBubbleFn() {
  const chatSrc = fs.readFileSync(path.join(ROOT, 'chat.js'), 'utf8');
  const start = chatSrc.indexOf('function buildBubble(v, extraCls) {');
  const end = chatSrc.indexOf('\nfunction renderChat()', start);
  if (start < 0 || end < 0) throw new Error('CANNOT_LOCATE_BUILD_BUBBLE');
  const fnSrc = chatSrc.slice(start, end);
  const ctx = {
    document: makeMockDocument(),
    t: (k, def) => def || k,
    formatDisplayTime: (ts) => 'T:' + ts
  };
  vm.runInNewContext(fnSrc, ctx);
  return ctx.buildBubble;
}

/* 1. decideBubble 识别访客 */
const dVis = decideBubble({
  role: 'user',
  content: '明天日志怎么看[state:happy]',
  t: 1001,
  sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' }
}, 'note');
check('1 decideBubble 识别 sender.kind === visitor 并剥除尾部标记',
  dVis.kind === 'visitor' && dVis.senderName === '阿查' && dVis.peerId === 'acha' && dVis.text === '明天日志怎么看');

/* 2. bubbleView 类名 / 首字头像 / 纯名字铭牌 */
const vVis = bubbleView({
  role: 'user',
  content: '你好初澜',
  t: 2002,
  sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' }
}, 'note');
check('2 bubbleView 映射 visitor 为 b-visitor + 首字头像「阿」+ 纯名字铭牌',
  vVis.cls === 'b-visitor' && vVis.avatar === '阿' && vVis.badge === '阿查' && vVis.peerId === 'acha');

/* 3. 定案红线：铭牌仅名字，绝不带任何关系等级词或连接符 */
const vHajimi = bubbleView({
  role: 'user',
  content: '测试中',
  t: 2003,
  sender: { kind: 'visitor', peerId: 'hajimi', displayName: '哈基米' }
}, 'note');
const forbiddenSuffixes = ['外部', '来访', '访客', '·'];
check('3 🔴 铭牌定案红线：仅显示纯名字，不含「外部」「来访」「访客」「·」',
  vVis.badge === '阿查' && vHajimi.badge === '哈基米'
  && forbiddenSuffixes.every((w) => !vVis.badge.includes(w) && !vHajimi.badge.includes(w)));

/* 4. displayName 缺失回退 peerId + 多字节 Unicode 首字安全切片 */
const vFallback = bubbleView({
  role: 'user',
  content: 'hi',
  t: 1,
  sender: { kind: 'visitor', peerId: 'bot_x' }
}, 'note');
const vEmoji = bubbleView({
  role: 'user',
  content: 'hi',
  t: 1,
  sender: { kind: 'visitor', peerId: 'robo', displayName: '🤖小助手' }
}, 'note');
check('4 缺 displayName 回退 peerId，多字节 emoji 首字切片不裂开',
  vFallback.badge === 'bot_x' && vFallback.avatar === 'b'
  && vEmoji.avatar === '🤖' && vEmoji.badge === '🤖小助手');

/* 5. visitor + bedside 组合 */
const vBedside = bubbleView({
  role: 'user',
  content: '睡着了先留言',
  t: 3003,
  bedside: true,
  sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' }
}, 'note');
check('5 visitor + bedside 保持 b-visitor 身份与铭牌且透传 bedside: true',
  vBedside.kind === 'visitor' && vBedside.cls === 'b-visitor'
  && vBedside.badge === '阿查' && vBedside.bedside === true);

/* 6. visitor + bridge 组合与窗口分界 */
const mBridgeVis = {
  role: 'user',
  content: '上一窗结尾',
  t: 1,
  bridge: true,
  sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' }
};
const vBridgeVis = bubbleView(mBridgeVis, 'note');
check('6 visitor + bridge 正常透传且 dividerNeeded 分界判定准确',
  vBridgeVis.bridge === true
  && dividerNeeded(mBridgeVis, { role: 'user', bridge: false }) === true);

/* 7. synthetic 与 assistant 边界守卫 */
const vSynWithSender = bubbleView({
  role: 'user',
  synthetic: true,
  content: '[自主感知触发]：观察周围',
  t: 1,
  sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' }
}, 'note');
const vSynHide = decideBubble({
  role: 'user',
  synthetic: true,
  content: '[自主感知触发]：x',
  sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' }
}, 'hide');
const vAsstWithSender = bubbleView({
  role: 'assistant',
  content: '我在呢',
  t: 1,
  sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' }
}, 'note');
check('7 synthetic 即使带 visitor 也绝不冒充访客，assistant 即使误带 sender 仍归 b-ai',
  vSynWithSender.kind === 'note' && vSynWithSender.cls === 'b-note' && vSynWithSender.badge === null
  && vSynHide.kind === 'skip'
  && vAsstWithSender.kind === 'assistant' && vAsstWithSender.cls === 'b-ai' && vAsstWithSender.badge === null);

/* 8. 反向对照：owner 与 assistant 行为零回归 */
const vOwnerDefault = bubbleView({ role: 'user', content: '你好', t: 10 }, 'note');
const vOwnerExplicit = bubbleView({ role: 'user', content: '你好', t: 10, sender: { kind: 'owner', displayName: 'takina' } }, 'note');
const vAssistant = bubbleView({ role: 'assistant', content: '你好呀', t: 11 }, 'note');
check('8 反向对照：owner（缺省与显式）映射 b-user/你/badge=null，assistant 映射 b-ai/初/badge=null',
  vOwnerDefault.cls === 'b-user' && vOwnerDefault.avatar === '你' && vOwnerDefault.badge === null
  && vOwnerExplicit.cls === 'b-user' && vOwnerExplicit.avatar === '你' && vOwnerExplicit.badge === null
  && vAssistant.cls === 'b-ai' && vAssistant.avatar === '初' && vAssistant.badge === null);

/* 9. 零伪造时间戳 */
const vNoTs = bubbleView({
  role: 'user',
  content: '无时间戳',
  t: null,
  sender: { kind: 'visitor', peerId: 'acha', displayName: '阿查' }
}, 'note');
check('9 visitor 缺失 t 时 ts === null（零伪造），有效 t 原样透传',
  vNoTs.ts === null && vVis.ts === 2002);

/* 10. ui-chat-render.js 纯函数与无写口守卫 */
const renderRaw = fs.readFileSync(path.join(ROOT, 'ui-chat-render.js'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
check('10 ui-chat-render.js 纯函数境界未退化（无 electron 引用、无写盘接口）',
  renderRaw.includes('module.exports')
  && !/require\(['"]electron['"]\)/.test(renderRaw)
  && !/\.append\(|\.save\(|writeJson|splice\(/.test(renderRaw));

/* 11. chat.js buildBubble DOM 实测：b-visitor 含 .b-av、.b-badge（位于 .b-text 之前）且用 textContent 防注入 */
const buildBubble = extractBuildBubbleFn();
const rowVis = buildBubble(vVis);
const rowXss = buildBubble(bubbleView({
  role: 'user',
  content: '正文',
  t: 1,
  sender: { kind: 'visitor', peerId: 'x', displayName: '<img src=x onerror=1>' }
}, 'note'));
const colChildren = rowVis.children[1].children;
check('11 chat.js buildBubble 正确生成 b-visitor DOM（.b-badge 在 .b-text 前，textContent 防注入）',
  rowVis.className.includes('b-visitor')
  && rowVis.children[0].className === 'b-av' && rowVis.children[0].textContent === '阿'
  && colChildren[0].className === 'b-badge' && colChildren[0].textContent === '阿查'
  && colChildren[1].className === 'b-text' && colChildren[1].textContent === '你好初澜'
  && rowXss.children[1].children[0].textContent === '<img src=x onerror=1>');

/* 12. chat.js buildBubble 反向对照：user / assistant 不生成 .b-badge */
const rowUser = buildBubble(vOwnerDefault);
const rowAi = buildBubble(vAssistant);
check('12 反向对照：chat.js buildBubble 对 user / assistant 不生成 .b-badge 节点',
  !rowUser.children[1].children.some((c) => c.className === 'b-badge')
  && !rowAi.children[1].children.some((c) => c.className === 'b-badge'));

/* 13. style.css 左侧专属色样式守卫 */
const cssSrc = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
check('13 style.css 定义 .b-visitor 专属头像/铭牌/气泡色，且绝不设 row-reverse（稳居左侧）',
  /\.b-visitor\s+\.b-av\s*\{/.test(cssSrc)
  && /\.b-visitor\s+\.b-badge\s*\{/.test(cssSrc)
  && /\.b-visitor\s+\.b-text\s*\{/.test(cssSrc)
  && !/\.b-visitor\s*\{[^}]*row-reverse/.test(cssSrc));

/* 14. 采数期零接线隔离守卫 */
const chatRaw = fs.readFileSync(path.join(ROOT, 'chat.js'), 'utf8');
check('14 采数期零接线隔离：ui-chat-render.js 与 chat.js 零引用 peer-* 模块',
  ![renderRaw, chatRaw].some((s) => s.includes('peer-gateway') || s.includes('peer-visitors') || s.includes('peer-mcp-server')));

console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
process.exit(failures ? 1 : 0);

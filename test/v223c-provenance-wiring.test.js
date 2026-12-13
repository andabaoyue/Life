/**
 * v2.2.3-c（批 2）：turnProvenance 五道闸门接线 + 确认弹窗恒显示触发者 专项门禁。
 *
 * 覆盖：
 *   1. 访客触发原本免确认能力（workspace.mkdir / readOnly）→ 未确认必拒 EXECUTION_NOT_ALLOWED（附 provenanceReason），
 *      经用户确认后放行；快照 requiresConfirm 同步翻 true 且嵌套 turnProvenance 冻结；
 *   2. 访客污染的 selfNote → 覆盖 SELF_NOTE_EXEMPT 强制确认；纯自主 selfNote → 仍正常免确认落盘（防误杀 D-17）；
 *   3. 高危 workspace.write + untrustedObservation=true → 强制确认；低危 workspace.list + untrustedObservation=true（无访客）→ 不误杀；
 *   4. 渲染端在 agent:propose-action 的 raw 中伪造 turnProvenance → 被彻底忽略；createActionProposal 忽略 input.turnProvenance；
 *   5. 方案 A 向后兼容：createActionProposal 省略 trustedOpts.turnProvenance 落 null，显式传畸形对象立即 fail-closed；
 *      proposeInternal 显式传 null/畸形对象或 user 漏传 → fail-closed；
 *   6. 确认弹窗 buildViewModel() + show() 恒显示 triggerLabel（主人 / 访客 / 自主 / 缺省未核验）、
 *      恶意访客名 XSS 纯 textContent 防注入、warn-untrusted 独立渲染且不污染 warn、hide() 清空隐藏；
 *   7. ui-i18n.js 中英双语齐备且 en 零中文残留、index.html 与 ui-settings.js 真实载体接线；
 *   8. 源码接线断言：全仓 5 个 proposeInternal 生产入口均显式传入第 5 参数，且不触碰 systemText()。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const {
  CapabilityRegistry,
  PermissionPolicy,
  ExecutionBudget,
  AuditLog,
  createActionProposal,
} = require(path.join(ROOT, 'src', 'agent-interfaces'));
const { UserConfirmationGate } = require(path.join(ROOT, 'src', 'agent-confirmation'));
const { WriteTransactionManager } = require(path.join(ROOT, 'src', 'agent-transaction'));
const { ControlledAgentExecutor } = require(path.join(ROOT, 'src', 'agent-executor'));
const { registerAgentIpc } = require(path.join(ROOT, 'src', 'agent-ipc'));
const {
  makeOwnerProvenance,
  makeVisitorProvenance,
  makeSubjectProvenance,
} = require(path.join(ROOT, 'src', 'turn-provenance'));
const { runPreChatSandboxRead } = require(path.join(ROOT, 'src', 'agent-sandbox'));
const { buildViewModel, bind } = require(path.join(ROOT, 'ui-agent-confirm'));
const { I18N } = require(path.join(ROOT, 'ui-i18n'));

let failures = 0;
function check(name, cond, detail) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  ' + detail : ''));
  if (!cond) failures++;
}

function makeHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v22222-rif-'));
  const sandbox = path.join(dir, 'LifeSandbox');
  fs.mkdirSync(sandbox, { recursive: true });
  const registry = new CapabilityRegistry();
  const policy = new PermissionPolicy({
    killSwitch: false,
    allowed: ['workspace.read', 'workspace.list', 'workspace.write', 'workspace.mkdir'],
  });
  for (const cap of ['workspace.read', 'workspace.list', 'workspace.write', 'workspace.mkdir']) {
    policy.setScopeRoots(cap, [sandbox]);
  }
  const budget = new ExecutionBudget({ maxActions: 50, maxWrites: 20 });
  const auditLog = new AuditLog({ dir });
  const confirmation = new UserConfirmationGate();
  const txManager = new WriteTransactionManager({ dir, allowedRoots: [sandbox] });
  const proposalStore = new Map();
  const executor = new ControlledAgentExecutor({
    registry,
    policy,
    budget,
    confirmation,
    auditLog,
    transactionManager: txManager,
    proposalStore,
  });
  const handlers = {};
  const ipcGuard = {
    handle(ch, fn) { handlers[ch] = fn; },
    assertTrustedRenderer() {},
    isTrustedRenderer: () => true,
  };
  const api = registerAgentIpc(ipcGuard, {
    registry, policy, budget, auditLog, confirmation, executor,
  }, { proposalStore });
  const trustedEvent = { sender: { id: 1 } };
  const call = (ch, raw) => handlers[ch](trustedEvent, raw);
  const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} };
  return { dir, sandbox, registry, policy, budget, auditLog, confirmation, executor, api, call, cleanup };
}

function fakeCardEl() {
  const nodes = {};
  const mk = (tag) => {
    const n = {
      tag,
      textContent: '',
      disabled: false,
      children: [],
      _attrs: {},
      _cls: new Set(),
      _h: {},
      setAttribute(k, v) { this._attrs[k] = String(v); },
      getAttribute(k) { return this._attrs[k] || null; },
      addEventListener(ev, fn) { this._h[ev] = fn; },
      appendChild(c) { this.children.push(c); return c; },
    };
    n.classList = {
      add(...c) { c.forEach((x) => n._cls.add(x)); },
      remove(...c) { c.forEach((x) => n._cls.delete(x)); },
      contains(c) { return n._cls.has(c); },
    };
    return n;
  };
  [
    '[data-agent-field="capability"]', '[data-agent-field="danger"]',
    '[data-agent-field="trigger"]', '[data-agent-field="scope"]',
    '[data-agent-field="reason"]', '[data-agent-field="budget"]',
    '[data-agent-field="warn"]', '[data-agent-field="warn-untrusted"]',
    '[data-agent-field="content-preview"]', '[data-agent-field="content-hash"]',
    '[data-agent-field="content-bytes"]', '[data-agent-field="content-truncated"]',
    '[data-agent-action="expand-content"]', '[data-agent-box="content-full"]',
    '[data-agent-field="content-full"]', '.ac-meta-row', '.ac-content-preview-box',
    '[data-agent-actions]',
  ].forEach((s) => { nodes[s] = mk(s); });
  nodes['[data-agent-field="warn-untrusted"]']._cls.add('hidden');
  const root = mk('root');
  root._cls.add('hidden');
  root.querySelector = (s) => nodes[s] || null;
  return { root, nodes };
}

/* ============ 1. 访客触发免确认能力 → 强制确认并联动快照 ============ */
{
  const h = makeHarness();
  try {
    const dirTarget = path.join(h.sandbox, 'visitor-dir');
    const visProv = makeVisitorProvenance('acha', '阿查');
    const prop = h.api.proposeInternal(
      { capability: 'workspace.mkdir', scope: dirTarget, reason: '访客请求建目录' },
      'main', 'readOnly', undefined, visProv
    );
    const snap = h.call('agent:get-pending-proposal', { proposalId: prop.proposal.id });
    const execUnconfirmed = h.api.executeInternal({ proposalId: prop.proposal.id });
    const dirExistsBefore = fs.existsSync(dirTarget);

    // 经用户显式确认后应能正常放行
    const conf = h.call('agent:confirm-action', { proposalId: prop.proposal.id, decision: 'approved' });
    const execConfirmed = h.api.executeInternal({ proposalId: prop.proposal.id });
    const dirExistsAfter = fs.existsSync(dirTarget);

    check('1 访客触发 readOnly 免确认能力（mkdir）必须被拦 EXECUTION_NOT_ALLOWED，确认后放行',
      prop.ok === true
      && snap.ok === true && snap.proposal.requiresConfirm === true
      && Object.isFrozen(snap.proposal.turnProvenance)
      && snap.proposal.turnProvenance.visitorTriggered === true
      && snap.proposal.turnProvenance.visitorName === '阿查'
      && execUnconfirmed.ok === false
      && execUnconfirmed.error === 'EXECUTION_NOT_ALLOWED'
      && execUnconfirmed.provenanceReason === 'VISITOR_TRIGGERED_CONFIRM_REQUIRED'
      && !dirExistsBefore
      && conf.ok === true
      && execConfirmed.ok === true
      && dirExistsAfter,
      JSON.stringify({ snap: snap && snap.proposal, execUnconfirmed, execConfirmed }));
  } finally { h.cleanup(); }
}

/* ============ 2. 访客污染的 selfNote 被拦 vs 纯自主 selfNote 仍免确认 ============ */
{
  const h = makeHarness();
  try {
    const pollutedTarget = path.join(h.sandbox, 'polluted-note.txt');
    const visNote = h.api.proposeInternal(
      { capability: 'workspace.write', scope: pollutedTarget, reason: '受访客触发留条' },
      'main', 'selfNote', '不应该直接写盘',
      makeVisitorProvenance('acha', '阿查')
    );
    const execPolluted = h.api.executeInternal({ proposalId: visNote.proposal.id });

    const pureTarget = path.join(h.sandbox, 'pure-note.txt');
    const pureNote = h.api.proposeInternal(
      { capability: 'workspace.write', scope: pureTarget, reason: '她自己想留一句' },
      'main', 'selfNote', '今天的风很轻',
      makeSubjectProvenance('subject:self_note')
    );
    const execPure = h.api.executeInternal({ proposalId: pureNote.proposal.id });

    check('2 访客污染 selfNote 覆盖 SELF_NOTE_EXEMPT 必拦；纯自主 selfNote 照常免确认落盘（防误杀 D-17）',
      visNote.ok === true
      && execPolluted.ok === false
      && execPolluted.error === 'EXECUTION_NOT_ALLOWED'
      && execPolluted.provenanceReason === 'VISITOR_TRIGGERED_CONFIRM_REQUIRED'
      && !fs.existsSync(pollutedTarget)
      && pureNote.ok === true
      && execPure.ok === true
      && fs.existsSync(pureTarget)
      && fs.readFileSync(pureTarget, 'utf8') === '今天的风很轻',
      JSON.stringify({ execPolluted, execPure }));
  } finally { h.cleanup(); }
}

/* ============ 3. 未核验外部观测按危险等级分层（高危拦 vs 低危不误杀） ============ */
{
  const h = makeHarness();
  try {
    const highTarget = path.join(h.sandbox, 'obs-write.txt');
    const obsProv = makeSubjectProvenance('subject:self_note', {
      untrustedObservation: true,
      extraSources: ['obs:external'],
    });
    const pHigh = h.api.proposeInternal(
      { capability: 'workspace.write', scope: highTarget, reason: '依据外部观测写入' },
      'main', 'selfNote', '外部观测内容', obsProv
    );
    const eHigh = h.api.executeInternal({ proposalId: pHigh.proposal.id });

    const pLow = h.api.proposeInternal(
      { capability: 'workspace.list', scope: h.sandbox, reason: '列目录' },
      'main', 'readOnly', undefined,
      makeOwnerProvenance('owner:chat', { untrustedObservation: true, extraSources: ['obs:external'] })
    );
    const eLow = h.api.executeInternal({ proposalId: pLow.proposal.id });

    check('3 高危+untrustedObservation 覆盖免确认必拦；低危+untrustedObservation（无访客）不误杀',
      eHigh.ok === false
      && eHigh.error === 'EXECUTION_NOT_ALLOWED'
      && eHigh.provenanceReason === 'UNTRUSTED_OBSERVATION_HIGH_RISK'
      && !fs.existsSync(highTarget)
      && eLow.ok === true,
      JSON.stringify({ eHigh, eLow }));
  } finally { h.cleanup(); }
}

/* ============ 4. 伪造拦截：渲染端 raw.turnProvenance 彻底忽略 ============ */
{
  const h = makeHarness();
  try {
    const spoofedInput = {
      capability: 'workspace.read',
      scope: path.join(h.sandbox, 'a.txt'),
      reason: 'r',
      turnProvenance: {
        ownerDirect: true,
        visitorTriggered: false,
        untrustedObservation: false,
        visitorName: '假名字',
        sources: ['owner:spoof'],
      },
    };
    const directProp = createActionProposal(spoofedInput, null, 'user');
    const directWithBadTrusted = createActionProposal(spoofedInput, null, 'user', null, { turnProvenance: null });
    const ipcRes = h.call('agent:propose-action', {
      capability: 'workspace.read',
      scope: path.join(h.sandbox, 'a.txt'),
      reason: 'ipc',
      turnProvenance: {
        ownerDirect: false,
        visitorTriggered: true,
        untrustedObservation: true,
        visitorName: '恶意注入',
      },
    });
    check('4 createActionProposal 与 agent:propose-action 彻底忽略 raw/input.turnProvenance（方案 A 兼容 + 防伪造）',
      directProp.turnProvenance === null
      && directWithBadTrusted.turnProvenance !== null
      && directWithBadTrusted.turnProvenance.failClosed === true
      && ipcRes.ok === true
      && ipcRes.proposal.turnProvenance.ownerDirect === true
      && ipcRes.proposal.turnProvenance.visitorTriggered === false
      && ipcRes.proposal.turnProvenance.visitorName === null
      && ipcRes.proposal.turnProvenance.sources[0] === 'owner:ipc',
      JSON.stringify({ directPropTp: directProp.turnProvenance, ipcTp: ipcRes.proposal && ipcRes.proposal.turnProvenance }));
  } finally { h.cleanup(); }
}

/* ============ 5. proposeInternal 显式传 null/畸形对象或 user 漏传 → fail-closed ============ */
{
  const h = makeHarness();
  try {
    const pBad = h.api.proposeInternal(
      { capability: 'workspace.mkdir', scope: path.join(h.sandbox, 'bad-prov-dir'), reason: 'r' },
      'main', 'readOnly', undefined, null
    );
    const eBad = h.api.executeInternal({ proposalId: pBad.proposal.id });

    const pUserMissing = h.api.proposeInternal(
      { capability: 'workspace.read', scope: path.join(h.sandbox, 'u.txt'), reason: 'r' },
      'main'
    );
    check('5 proposeInternal 显式传 null 或 user 漏传第 5 参数均严格 fail-closed',
      pBad.ok === true && pBad.proposal.turnProvenance.failClosed === true
      && eBad.ok === false && eBad.error === 'EXECUTION_NOT_ALLOWED'
      && eBad.provenanceReason === 'PROVENANCE_FAIL_CLOSED'
      && pUserMissing.ok === true && pUserMissing.proposal.turnProvenance.failClosed === true,
      JSON.stringify({ pBadTp: pBad.proposal.turnProvenance, eBad, pUserTp: pUserMissing.proposal.turnProvenance }));
  } finally { h.cleanup(); }
}

/* ============ 6. runPreChatSandboxRead 传入访客溯源被阻断（不静默读盘） ============ */
{
  const h = makeHarness();
  try {
    fs.writeFileSync(path.join(h.sandbox, 'README'), '机密测试内容', 'utf8');
    let readSlot = null;
    const fakeBrain = { setPendingSandboxRead: (v) => { readSlot = v; }, memory: null };
    const rVis = runPreChatSandboxRead({
      text: '读一下沙盒里的 README',
      proactive: false,
      cfg: { agentTriggerEnabled: true, agentCapabilityModes: { 'workspace.read': 'auto' } },
      brain: fakeBrain,
      agentIpc: h.api,
      sandboxDir: h.sandbox,
      evaluateTrigger: () => ({ ran: true, decision: { shouldPropose: true, capability: 'workspace.read', hint: 'README' } }),
      buildReadScope: () => ({ name: 'README', scope: path.join(h.sandbox, 'README') }),
      getCapabilityMode: () => 'auto',
      turnProvenance: makeVisitorProvenance('acha', '阿查'),
    });
    const rOwner = runPreChatSandboxRead({
      text: '读一下沙盒里的 README',
      proactive: false,
      cfg: { agentTriggerEnabled: true, agentCapabilityModes: { 'workspace.read': 'auto' } },
      brain: fakeBrain,
      agentIpc: h.api,
      sandboxDir: h.sandbox,
      evaluateTrigger: () => ({ ran: true, decision: { shouldPropose: true, capability: 'workspace.read', hint: 'README' } }),
      buildReadScope: () => ({ name: 'README', scope: path.join(h.sandbox, 'README') }),
      getCapabilityMode: () => 'auto',
      turnProvenance: makeOwnerProvenance('owner:chat'),
    });
    check('6 runPreChatSandboxRead：访客溯源被拦截且不填槽；主人溯源正常读取',
      rVis.executed === false && rVis.reason === 'EXECUTION_NOT_ALLOWED'
      && rOwner.executed === true && readSlot && readSlot.content === '机密测试内容',
      JSON.stringify({ rVis, rOwner }));
  } finally { h.cleanup(); }
}

/* ============ 7. 确认弹窗恒显示触发者 + 防 XSS + 独立 warn-untrusted ============ */
{
  const origDoc = global.document;
  global.document = { createElement: () => fakeCardEl().root };
  try {
    const base = { id: 'p-ui-1', capability: 'workspace.write', scope: 'D:/s/a.md', reason: 'r' };

    const vmOwner = buildViewModel({ ...base, turnProvenance: makeOwnerProvenance('owner:chat') }, { dangerLevel: 'low' });
    const vmIncompleteOwner = buildViewModel({ ...base, turnProvenance: { ownerDirect: true } }, { dangerLevel: 'low' });
    const vmSubject = buildViewModel({ ...base, turnProvenance: makeSubjectProvenance('subject:self_note') }, { dangerLevel: 'low' });
    const vmMissing = buildViewModel(base, { dangerLevel: 'low' });
    const xssName = '<img src=x onerror=alert(1)>';
    const vmVisitor = buildViewModel({
      ...base,
      turnProvenance: makeVisitorProvenance('acha', xssName),
    }, { dangerLevel: 'low' });
    const dollarName = 'evil$&name';
    const vmDollarVisitor = buildViewModel({
      ...base,
      turnProvenance: makeVisitorProvenance('acha', dollarName),
    }, { dangerLevel: 'low' });

    const f = fakeCardEl();
    const ctrl = bind(f.root, () => {});
    ctrl.show({ ...base, turnProvenance: makeVisitorProvenance('acha', xssName) }, { dangerLevel: 'low' });
    const triggerEl = f.nodes['[data-agent-field="trigger"]'];
    const warnEl = f.nodes['[data-agent-field="warn"]'];
    const warnUntrustedEl = f.nodes['[data-agent-field="warn-untrusted"]'];
    const shownVisitorOk = triggerEl.textContent === `由访客「${xssName}」触发`
      && warnEl.textContent === ''
      && warnUntrustedEl.textContent.includes('未核验的外部观测')
      && !warnUntrustedEl.classList.contains('hidden');

    ctrl.hide();
    const hiddenResetOk = warnUntrustedEl.textContent === '' && warnUntrustedEl.classList.contains('hidden');

    check('7 buildViewModel() 与 show() 恒显示触发者、防 XSS 纯 textContent、warn-untrusted 独立渲染且 hide 清空',
      vmOwner.triggerLabel === '由你本人发起' && vmOwner.warnUntrusted === false
      && vmIncompleteOwner.triggerLabel === '触发来源未核验'
      && vmSubject.triggerLabel === '由初澜自主发起' && vmSubject.warnUntrusted === false
      && vmMissing.triggerLabel === '触发来源未核验'
      && vmVisitor.triggerLabel.includes(xssName) && vmVisitor.warnUntrusted === true
      && vmDollarVisitor.triggerLabel === `由访客「${dollarName}」触发`
      && shownVisitorOk && hiddenResetOk,
      JSON.stringify({
        vmOwner: vmOwner.triggerLabel,
        vmIncompleteOwner: vmIncompleteOwner.triggerLabel,
        vmDollarVisitor: vmDollarVisitor.triggerLabel,
        vmMissing: vmMissing.triggerLabel,
        shownVisitorOk,
        hiddenResetOk,
      }));
  } finally {
    global.document = origDoc;
  }
}

/* ============ 8. i18n 双语对称、en 零中文与 HTML/ui-settings 载体核对 ============ */
{
  const zh = I18N['zh-CN'];
  const en = I18N.en;
  const keys = [
    'agent.label.trigger',
    'agent.trigger.owner',
    'agent.trigger.visitor',
    'agent.trigger.visitorUnknown',
    'agent.trigger.subject',
    'agent.trigger.untrusted',
    'agent.warn.untrusted',
  ];
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const settingsSrc = fs.readFileSync(path.join(ROOT, 'ui-settings.js'), 'utf8');
  check('8 i18n 7 条新键中英双语齐备且 en 零中文残留，index.html 与 ui-settings.js 载体到位',
    keys.every((k) => typeof zh[k] === 'string' && zh[k].length > 0 && typeof en[k] === 'string' && en[k].length > 0)
    && keys.every((k) => !/[\u4e00-\u9fa5]/.test(en[k]))
    && htmlSrc.includes('data-agent-field="trigger"')
    && htmlSrc.includes('data-agent-field="warn-untrusted"')
    && htmlSrc.includes('id="acLabelTrigger"')
    && settingsSrc.includes("setText('acLabelTrigger', 'agent.label.trigger')"));
}

/* ============ 9. 源码接线断言：全仓 5 个生产建案入口全部传入 turnProvenance，且不碰 systemText ============ */
{
  const ipcSrc = fs.readFileSync(path.join(ROOT, 'src', 'agent-ipc.js'), 'utf8');
  const mainAgentSrc = fs.readFileSync(path.join(ROOT, 'src', 'main-agent-ipc.js'), 'utf8');
  const sandboxSrc = fs.readFileSync(path.join(ROOT, 'src', 'agent-sandbox.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const memSrc = fs.readFileSync(path.join(ROOT, 'src', 'memory.js'), 'utf8');

  check('9 全仓 5 个 proposeInternal 生产建案入口均显式传第 5 参数，且 memory.js 零引用 turn-provenance',
    ipcSrc.includes("proposeInternal(raw, 'ipc', undefined, undefined, makeOwnerProvenance('owner:ipc'))")
    && mainAgentSrc.includes("}, 'main', 'user', undefined, turnProvenance);")
    && mainAgentSrc.includes("makeSubjectProvenance('subject:self_note')")
    && mainAgentSrc.includes("makeSubjectProvenance('subject:observer_journal')")
    && sandboxSrc.includes("}, 'main', 'readOnly', undefined, resolvedReadProvenance);")
    && mainSrc.includes("turnProvenance: makeOwnerProvenance('owner:chat')")
    && !memSrc.includes('turn-provenance') && !memSrc.includes('turnProvenance'));
}

console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
process.exit(failures ? 1 : 0);

/**
 * v2.2.3-c（批 1）：turnProvenance 纯离线底座正反双向门禁。
 *
 * 覆盖：
 *   1. 正例：主人直发、主体自发（selfNote/observerJournal 不误杀）、外部观测按危险等级分层、
 *      访客触发全等级强制确认、sources 白名单/去重/上界、visitorName 清洗与截断、100 次幂等；
 *   2. 反例：null/undefined/数组/空对象 fail-closed、非严格布尔值（'true'/'false'/1/0）fail-closed、
 *      互斥伪造（ownerDirect && visitorTriggered）强制降级、自由文本与未知前缀丢弃、
 *      非访客伪造 visitorName 清零、缺失/未知 dangerLevel 按 unknown fail-closed、深度冻结不可篡改；
 *   3. 批 1 隔离守卫：纯函数零依赖（不碰 fs/electron/brain/memory/intentMotive）。
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const mod = require(path.join(ROOT, 'src', 'turn-provenance.js'));

const {
  ALLOWED_SOURCE_PREFIXES,
  MAX_PROVENANCE_SOURCES,
  MAX_VISITOR_NAME_LEN,
  HIGH_RISK_DANGER_LEVELS,
  DEFAULT_UNTRUSTED_PROVENANCE,
  normalizeTurnProvenance,
  makeOwnerProvenance,
  makeVisitorProvenance,
  makeSubjectProvenance,
  evaluateProvenanceConfirmation,
} = mod;

let failures = 0;
function check(name, cond, detail) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  ' + detail : ''));
  if (!cond) failures++;
}

/* ============ 1. 常量与只读导出 ============ */
check('1 常量白名单与默认 fail-closed 常量齐备且深度冻结',
  Object.isFrozen(ALLOWED_SOURCE_PREFIXES)
  && ALLOWED_SOURCE_PREFIXES.join(',') === 'owner:,visitor:,subject:,obs:'
  && MAX_PROVENANCE_SOURCES === 16
  && MAX_VISITOR_NAME_LEN === 40
  && Object.isFrozen(HIGH_RISK_DANGER_LEVELS)
  && HIGH_RISK_DANGER_LEVELS.join(',') === 'high,critical,unknown'
  && Object.isFrozen(DEFAULT_UNTRUSTED_PROVENANCE)
  && Object.isFrozen(DEFAULT_UNTRUSTED_PROVENANCE.sources)
  && DEFAULT_UNTRUSTED_PROVENANCE.failClosed === true
  && DEFAULT_UNTRUSTED_PROVENANCE.ownerDirect === false
  && DEFAULT_UNTRUSTED_PROVENANCE.untrustedObservation === true);

/* ============ 2. 正例：权威工厂与闸门分层判定 ============ */
{
  const owner = makeOwnerProvenance('owner:chat');
  const vLow = evaluateProvenanceConfirmation(owner, 'low');
  const vHigh = evaluateProvenanceConfirmation(owner, 'high');
  check('2 正例：主人直发（无外部观测）低危与高危均不触发 forceConfirm',
    owner.ownerDirect === true && owner.visitorTriggered === false
    && owner.untrustedObservation === false && owner.failClosed === false
    && owner.visitorName === null && owner.sources[0] === 'owner:chat'
    && vLow.forceConfirm === false && vLow.reason === 'OWNER_DIRECT_TRUSTED'
    && vHigh.forceConfirm === false && vHigh.reason === 'OWNER_DIRECT_TRUSTED',
    JSON.stringify({ owner, vLow, vHigh }));
}

{
  const selfNote = makeSubjectProvenance('subject:self_note');
  const journal = makeSubjectProvenance('subject:observer_journal');
  const vSelf = evaluateProvenanceConfirmation(selfNote, 'high');
  const vJournal = evaluateProvenanceConfirmation(journal, 'high');
  check('3 正例：主体自发 selfNote/observerJournal（无外部观测）返回 NORMAL_GATE，保住 D-17 不被误杀',
    selfNote.ownerDirect === false && selfNote.visitorTriggered === false
    && selfNote.untrustedObservation === false && selfNote.failClosed === false
    && vSelf.forceConfirm === false && vSelf.reason === 'NORMAL_GATE'
    && vJournal.forceConfirm === false && vJournal.reason === 'NORMAL_GATE',
    JSON.stringify({ vSelf, vJournal }));
}

{
  const ownerWithObs = makeOwnerProvenance('owner:chat', {
    untrustedObservation: true,
    extraSources: ['obs:external'],
  });
  const vLow = evaluateProvenanceConfirmation(ownerWithObs, 'low');
  const vMed = evaluateProvenanceConfirmation(ownerWithObs, 'medium');
  const vHigh = evaluateProvenanceConfirmation(ownerWithObs, 'high');
  const vCrit = evaluateProvenanceConfirmation(ownerWithObs, 'critical');
  const vUnk = evaluateProvenanceConfirmation(ownerWithObs, 'unknown');
  check('4 正例：含未核验外部观测时低/中危交回原闸门，高/极高/未知危强制确认',
    vLow.forceConfirm === false && vMed.forceConfirm === false
    && vHigh.forceConfirm === true && vHigh.reason === 'UNTRUSTED_OBSERVATION_HIGH_RISK'
    && vCrit.forceConfirm === true && vCrit.reason === 'UNTRUSTED_OBSERVATION_HIGH_RISK'
    && vUnk.forceConfirm === true && vUnk.reason === 'UNTRUSTED_OBSERVATION_HIGH_RISK'
    && ownerWithObs.sources.includes('obs:external'),
    JSON.stringify({ vLow, vMed, vHigh, vCrit, vUnk }));
}

{
  const visitor = makeVisitorProvenance('acha', '阿查');
  const vLow = evaluateProvenanceConfirmation(visitor, 'low');
  const vHigh = evaluateProvenanceConfirmation(visitor, 'high');
  check('5 正例：访客触发即使 dangerLevel=low 也必须 forceConfirm=true',
    visitor.ownerDirect === false && visitor.visitorTriggered === true
    && visitor.untrustedObservation === true && visitor.failClosed === false
    && visitor.visitorName === '阿查' && visitor.sources[0] === 'visitor:acha'
    && vLow.forceConfirm === true && vLow.reason === 'VISITOR_TRIGGERED_CONFIRM_REQUIRED'
    && vHigh.forceConfirm === true && vHigh.reason === 'VISITOR_TRIGGERED_CONFIRM_REQUIRED',
    JSON.stringify({ visitor, vLow }));
}

{
  const visitorLowObs = makeVisitorProvenance('acha', '阿查', { untrustedObservation: false });
  const vLow = evaluateProvenanceConfirmation(visitorLowObs, 'low');
  check('6 正例：访客触发即便显式关掉 untrustedObservation 仍受规则 2 强制确认',
    visitorLowObs.visitorTriggered === true && visitorLowObs.untrustedObservation === false
    && vLow.forceConfirm === true && vLow.reason === 'VISITOR_TRIGGERED_CONFIRM_REQUIRED',
    JSON.stringify({ visitorLowObs, vLow }));
}

{
  const subPolluted = makeSubjectProvenance('subject:self_note', {
    untrustedObservation: true,
    extraSources: ['obs:external'],
  });
  const vHigh = evaluateProvenanceConfirmation(subPolluted, 'high');
  check('7 正例：沾染未核验外部观测的自主 high 动作强制确认',
    vHigh.forceConfirm === true && vHigh.reason === 'UNTRUSTED_OBSERVATION_HIGH_RISK',
    JSON.stringify(vHigh));
}

/* ============ 3. 反例：fail-closed、类型伪造与互斥冲突 ============ */
{
  const badInputs = [null, undefined, [], 'owner', 123, true, {}];
  const results = badInputs.map((x) => normalizeTurnProvenance(x));
  const verdicts = badInputs.map((x) => evaluateProvenanceConfirmation(x, 'low'));
  check('8 反例：null/undefined/数组/原始值/空对象全部 fail-closed 且低危亦强制确认',
    results.every((r) => r.failClosed === true && r.ownerDirect === false && r.untrustedObservation === true)
    && verdicts.every((v) => v.forceConfirm === true && v.reason === 'PROVENANCE_FAIL_CLOSED'));
}

{
  const spoofedTypes = [
    { ownerDirect: 'true', visitorTriggered: false, untrustedObservation: false },
    { ownerDirect: 1, visitorTriggered: false, untrustedObservation: false },
    { ownerDirect: true, visitorTriggered: 'false', untrustedObservation: false },
    { ownerDirect: true, visitorTriggered: 0, untrustedObservation: false },
    { ownerDirect: true, visitorTriggered: false, untrustedObservation: 'false' },
    { ownerDirect: true, visitorTriggered: false, untrustedObservation: null },
    { ownerDirect: true, visitorTriggered: false }, // 缺 untrustedObservation
  ];
  const results = spoofedTypes.map((x) => normalizeTurnProvenance(x));
  const verdicts = spoofedTypes.map((x) => evaluateProvenanceConfirmation(x, 'low'));
  check('9 反例：字符串 "true"/"false"、数字 1/0、缺字段等非严格布尔一律 fail-closed',
    results.every((r) => r.failClosed === true && r.ownerDirect === false && r.untrustedObservation === true)
    && verdicts.every((v) => v.forceConfirm === true && v.reason === 'PROVENANCE_FAIL_CLOSED'),
    JSON.stringify(results));
}

{
  const conflict = normalizeTurnProvenance({
    ownerDirect: true,
    visitorTriggered: true,
    untrustedObservation: false,
    visitorName: '冒充者',
    sources: ['owner:chat', 'visitor:spoof'],
  });
  const vLow = evaluateProvenanceConfirmation(conflict, 'low');
  check('10 反例：互斥伪造（ownerDirect=true && visitorTriggered=true）强制降级并 fail-closed',
    conflict.ownerDirect === false && conflict.visitorTriggered === true
    && conflict.untrustedObservation === true && conflict.failClosed === true
    && conflict.visitorName === '冒充者'
    && vLow.forceConfirm === true && vLow.reason === 'PROVENANCE_FAIL_CLOSED',
    JSON.stringify({ conflict, vLow }));
}

{
  const ownerWithObs = makeOwnerProvenance('owner:chat', { untrustedObservation: true });
  const vMissing = evaluateProvenanceConfirmation(ownerWithObs);
  const vEmpty = evaluateProvenanceConfirmation(ownerWithObs, '');
  const vBad = evaluateProvenanceConfirmation(ownerWithObs, 'super_safe');
  const vNum = evaluateProvenanceConfirmation(ownerWithObs, 0);
  const vForb = evaluateProvenanceConfirmation(ownerWithObs, 'forbidden');
  check('11 反例：缺失/非法/未知 dangerLevel 一律归一为 unknown 命中高危强制确认',
    [vMissing, vEmpty, vBad, vNum, vForb].every(
      (v) => v.forceConfirm === true && v.reason === 'UNTRUSTED_OBSERVATION_HIGH_RISK'));
}

/* ============ 4. sources 白名单与 visitorName 清洗边界 ============ */
{
  const many = Array.from({ length: 25 }, (_, i) => `obs:sensor_${i}`);
  const p = normalizeTurnProvenance({
    ownerDirect: true,
    visitorTriggered: false,
    untrustedObservation: false,
    sources: [
      'owner:chat',
      'owner:chat', // 重复
      '自由文本注入',
      'admin:root',
      'owner:', // 裸前缀无内容
      'obs:' + 'x'.repeat(70), // 超 64 字
      '  subject:self_note\r\n ', // 含控制符与空白
      123,
      null,
      ...many,
    ],
  });
  check('12 正反：sources 仅保留白名单合法前缀、去重、去控制符、丢弃自由文本/裸前缀/超长并截断至 16 条',
    p.sources.length === MAX_PROVENANCE_SOURCES
    && p.sources[0] === 'owner:chat'
    && p.sources[1] === 'subject:self_note'
    && !p.sources.includes('自由文本注入')
    && !p.sources.includes('admin:root')
    && !p.sources.includes('owner:')
    && p.sources.every((s) => s.length <= 64),
    JSON.stringify(p.sources));
}

{
  const longName = '  \x00\x07阿查'.repeat(15) + '\x1f\x7f  ';
  const v = makeVisitorProvenance('acha', longName);
  check('13 正反：visitorName 剥离控制符并截断至 <=40 字',
    typeof v.visitorName === 'string'
    && v.visitorName.length === MAX_VISITOR_NAME_LEN
    && !/[\u0000-\u001f\u007f]/.test(v.visitorName),
    'len=' + (v.visitorName && v.visitorName.length));
}

{
  const p = normalizeTurnProvenance({
    ownerDirect: true,
    visitorTriggered: false,
    untrustedObservation: false,
    visitorName: '伪造访客名',
    sources: ['owner:chat'],
  });
  check('14 反例：visitorTriggered=false 时传入的 visitorName 强制清空为 null',
    p.visitorName === null, JSON.stringify(p));
}

{
  const vBlank = makeVisitorProvenance('acha', '   \x00\x1f  ');
  const vEmptyAll = makeVisitorProvenance('', '');
  check('15 边界：访客展示名纯控制符/空白时回落 peerId，均空时 visitorName=null 且 source 兜底 visitor:unknown',
    vBlank.visitorName === 'acha' && vBlank.sources[0] === 'visitor:acha'
    && vEmptyAll.visitorName === null && vEmptyAll.sources[0] === 'visitor:unknown',
    JSON.stringify({ vBlank, vEmptyAll }));
}

/* ============ 5. 深度冻结与 100 次幂等确定性 ============ */
{
  const p = makeVisitorProvenance('acha', '阿查', { extraSources: ['obs:gateway'] });
  const v = evaluateProvenanceConfirmation(p, 'low');
  let mutated = false;
  try { p.ownerDirect = true; } catch { /* strict mode throws */ }
  try { p.sources.push('owner:fake'); } catch { /* strict mode throws */ }
  try { v.forceConfirm = false; } catch { /* strict mode throws */ }
  if (p.ownerDirect === true || p.sources.includes('owner:fake') || v.forceConfirm === false) {
    mutated = true;
  }
  check('16 反例：返回值、sources 数组与判定结果均 Object.freeze 不可篡改',
    Object.isFrozen(p) && Object.isFrozen(p.sources) && Object.isFrozen(v) && !mutated);
}

{
  const seed = makeVisitorProvenance('acha', '阿查', { extraSources: ['obs:external'] });
  const snap = JSON.stringify(seed);
  let cur = seed;
  let allSame = true;
  for (let i = 0; i < 100; i++) {
    cur = normalizeTurnProvenance(cur);
    if (JSON.stringify(cur) !== snap) { allSame = false; break; }
  }
  const fcSnap = JSON.stringify(DEFAULT_UNTRUSTED_PROVENANCE);
  const fcAgain = JSON.stringify(normalizeTurnProvenance(DEFAULT_UNTRUSTED_PROVENANCE));
  check('17 正例：100 次连续规范化幂等且 fail-closed 对象再规范化不漂移',
    allSame && fcSnap === fcAgain);
}

/* ============ 6. 批 1 离线隔离守卫（纯函数零耦合） ============ */
{
  const src = fs.readFileSync(path.join(ROOT, 'src', 'turn-provenance.js'), 'utf8');
  check('18 批 1 纯函数隔离守卫：不依赖 fs/electron/brain/memory 且不读不写 intentMotive/intentOrigin',
    !/require\s*\(\s*['"](fs|electron|path|\.\/brain|\.\/memory)['"]/.test(src)
    && !/\b(intentMotive|intentOrigin)\b/.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')));
}

console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
process.exit(failures ? 1 : 0);

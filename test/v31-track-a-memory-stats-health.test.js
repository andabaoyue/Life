/**
 * v3.1 轨道 A（纯只读）：tools/memory-stats.js 第 7 块「静默空转与归属纯度体检」回归门禁。
 *
 * 覆盖 15 项正反双向断言：
 *   1. indexCuesAudit 五态互斥精确拆分与重复窗号取末条去重；
 *   2. subsystems 四大子系统精确手算（expectations / curiosityQueue / selfNotes / schemas）；
 *   3. visitorPurity 洁净样本（合法 OBSERVATION 不误判违规、byPeerCounts 字典序精确）；
 *   4. 反例：归档侧 verifiedEvidence 显式 sourceType='USER' 引用访客 messageId 必检出违规；
 *   5. 反例：账本侧 self-ledger.json sourceType='USER' 引用访客 messageId 必检出违规 + 跨窗同 ID 不误判；
 *   6. 反例：全空目录全部诚实报 NOT_FOUND（绝不伪造 0）；
 *   7. 反例：合法空数组报 OK + 计数 0 + 除零均值/比例均为 null（零 NaN）；
 *   8. 反例：存在归档但无访客事件报 NO_VISITOR_DATA；
 *   9. 反例：坏 JSONL 行、非法 windowNo、坏 memory.json 与坏 self-ledger.json 容错；
 *  10. 反例：零对话正文泄露（5 哨兵串在 JSON 与 CLI 文本均零命中）；
 *  11. 红线：严格只读零改盘（mtime & SHA-256 不变、坏 internal-regulation.json 不抛错）；
 *  12. 红线：既有 1–6 块零回归；
 *  13. CLI 端到端：--self-test 退出码 0、--json 含 healthAudit、文本含第 7 段与中立注记；
 *  14. 源码级红线：memory-stats.js 零写盘 API 且仅引入 Node 内置模块与 ../src/memory-dynamics；
 *  15. 无主观评判词守卫：formatReport 第 7 段不含「健康/异常/警告/不达标」。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const STATS_PATH = path.join(ROOT, 'tools', 'memory-stats.js');
const {
  analyzeHealthAudit,
  analyzeMemoryStats,
  collectMemoryStats,
  formatReport,
} = require(STATS_PATH);

const tmpDirs = [];
function makeTmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v22222-rif-'));
  tmpDirs.push(d);
  return d;
}
process.on('exit', () => {
  for (const d of tmpDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

let failures = 0;
function check(name, cond, detail) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  ' + detail : ''));
  if (!cond) failures++;
}

/* ============ 1. 正例①：indexCuesAudit 五态精确拆分与去重 ============ */
{
  const experiencesRes = {
    exists: true,
    records: [
      { recordType: 'window_summary', windowNo: 1, payload: { timestamp: 1000, windowSynthesis: { summary: 's1' } } },
      { recordType: 'window_archive', windowNo: 2, payload: { timestamp: 2000, windowSynthesis: { indexCues: [] } } },
      // W3 重复两条：旧的缺键，新的有非空 indexCues → 按 timestamp 取末条落 nonEmptyWindows
      { recordType: 'window_summary', windowNo: 3, payload: { timestamp: 3000, windowSynthesis: {} } },
      { type: 'window_archive', windowNo: 3, payload: { timestamp: 3500, windowSynthesis: { indexCues: ['咖啡', '雨夜'] } } },
      { recordType: 'window_summary', windowNo: 4, payload: { timestamp: 4000, windowSynthesis: { indexCues: 'bad-string' } } },
      { recordType: 'window_summary', windowNo: 5, payload: { timestamp: 5000 } }
    ]
  };
  const ha = analyzeHealthAudit({ experiencesRes });
  const a = ha.indexCuesAudit;
  const sum = a.keyMissingCount + a.emptyArrayCount + a.nonEmptyCount + a.invalidTypeCount + a.legacyNoSynthesisCount;
  check('1 正例①：indexCuesAudit 五态互斥精确拆分与重复窗号取末条去重',
    a.status === 'OK'
    && a.totalArchiveWindows === 6
    && a.dedupedWindowCount === 5
    && sum === a.dedupedWindowCount
    && JSON.stringify(a.keyMissingWindows) === '[1]'
    && JSON.stringify(a.emptyArrayWindows) === '[2]'
    && JSON.stringify(a.nonEmptyWindows) === '[3]'
    && JSON.stringify(a.invalidTypeWindows) === '[4]'
    && JSON.stringify(a.legacyNoSynthesisWindows) === '[5]',
    JSON.stringify(a));
}

/* ============ 2. 正例②：subsystems 四大子系统精确手算 ============ */
{
  const memoryRes = {
    exists: true,
    data: {
      windowNo: 10,
      expectations: [
        { id: 'exp-1', status: 'open', windowNo: 7 },      // age 3
        { id: 'exp-2', status: 'open', windowNo: 3 },      // age 7 → avg 5
        { id: 'exp-3', status: 'fulfilled', windowNo: 2 },
        { id: 'exp-4', status: 'broken', windowNo: 4 },
        { id: 'exp-5', status: 'moot', windowNo: 5 }
      ],
      curiosityQueue: [
        { id: 'c1', mentionCount: 2, asked: false, incubated: true },
        { id: 'c2', mentionCount: 1, asked: true, incubated: false },
        { id: 'c3', mentionCount: 0, asked: false, incubated: true },
        { id: 'c4', mentionCount: 0, asked: false, incubated: true },
        { id: 'c5', mentionCount: 0, asked: false, incubated: false }
      ],
      selfNotes: [
        { id: 'n1', drained: true, engraved: true, tier: 'ACTIVE' },
        { id: 'n2', drained: true, engraved: false, tier: 'FADING' },
        { id: 'n3', drained: false, engraved: false, tier: 'DORMANT' },
        { id: 'n4', drained: true, engraved: true, tier: 'ACTIVE' }
      ],
      schemas: [
        { id: 's1', status: 'ACTIVE', assimilationCount: 2 },
        { id: 's2', status: 'ACTIVE', assimilationCount: 4 },
        { id: 's3', status: 'ACTIVE', assimilationCount: 1 },
        { id: 's4', status: 'EXPIRED', assimilationCount: 1 }
      ]
    }
  };
  const s = analyzeHealthAudit({ memoryRes }).subsystems;
  check('2 正例②：subsystems 四大子系统计数、均值与流转率精确手算相等',
    s.status === 'OK'
    && s.evaluatedWindowNo === 10
    && s.expectations.total === 5
    && s.expectations.statusCounts.open === 2
    && s.expectations.statusCounts.fulfilled === 1
    && s.expectations.statusCounts.broken === 1
    && s.expectations.statusCounts.moot === 1
    && s.expectations.openAvgWindowAge === 5
    && s.curiosityQueue.total === 5
    && s.curiosityQueue.touchedCount === 2
    && s.curiosityQueue.askedCount === 1
    && s.curiosityQueue.incubatedCount === 3
    && s.curiosityQueue.touchedRate === 0.4
    && s.curiosityQueue.askedRate === 0.2
    && s.selfNotes.total === 4
    && s.selfNotes.drainedCount === 3
    && s.selfNotes.engravedCount === 2
    && s.selfNotes.tierCounts.ACTIVE === 2
    && s.selfNotes.tierCounts.FADING === 1
    && s.selfNotes.tierCounts.DORMANT === 1
    && s.schemas.total === 4
    && s.schemas.activeCount === 3
    && s.schemas.promptVisibleCount === 2
    && s.schemas.singleWindowDraftCount === 1
    && s.schemas.supersededCount === 0
    && s.schemas.expiredCount === 1
    && s.schemas.promptVisibleRate === 0.5
    && s.schemas.expiredRate === 0.25,
    JSON.stringify(s));
}

/* ============ 3. 正例③：visitorPurity 洁净样本（合法 OBSERVATION 不误判） ============ */
{
  const experiencesRes = {
    exists: true,
    records: [
      {
        recordType: 'window_summary',
        windowNo: 7,
        payload: {
          events: [
            { messageId: 'm-1', payload: { sender: { kind: 'visitor', peerId: 'hajimi' } } },
            { messageId: 'm-2', payload: { sender: { kind: 'visitor', peerId: 'acha' } } }
          ],
          verifiedEvidence: [
            { messageId: 'm-2', sourceRole: 'user', sourceType: 'OBSERVATION' }
          ]
        }
      },
      {
        recordType: 'window_summary',
        windowNo: 8,
        payload: {
          events: [
            { messageId: 'm-3', payload: { sender: { kind: 'visitor', peerId: 'acha' } } }
          ],
          verifiedEvidence: []
        }
      }
    ]
  };
  const selfLedgerRes = {
    exists: true,
    data: {
      entries: [
        { support: [{ sourceType: 'OBSERVATION', window: 7, messageIds: ['m-2'] }], oppose: [] }
      ]
    }
  };
  const vp = analyzeHealthAudit({ experiencesRes, selfLedgerRes }).visitorPurity;
  check('3 正例③：visitorPurity 洁净样本（OBSERVATION 合法引用不误判、byPeerCounts 字典序）',
    vp.status === 'OK'
    && vp.visitorWindowCount === 2
    && JSON.stringify(vp.visitorWindows) === '[7,8]'
    && vp.visitorEventCount === 3
    && vp.visitorAsUserEvidenceViolations === 0
    && vp.archiveUserEvidenceViolations === 0
    && vp.selfLedgerUserEvidenceViolations === 0
    && vp.selfLedgerChecked === true
    && vp.visitorCitedInVerifiedEvidenceCount === 1
    && JSON.stringify(vp.byPeerCounts) === '{"acha":2,"hajimi":1}',
    JSON.stringify(vp));
}

/* ============ 4. 反例①：归档侧 verifiedEvidence 访客冒充 USER 必被检出 ============ */
{
  const experiencesRes = {
    exists: true,
    records: [
      {
        recordType: 'window_summary',
        windowNo: 7,
        payload: {
          events: [{ messageId: 'm-vis-7', payload: { sender: { kind: 'visitor', peerId: 'acha' } } }],
          verifiedEvidence: [{ messageId: 'm-vis-7', sourceRole: 'user', sourceType: 'USER' }]
        }
      }
    ]
  };
  const vp = analyzeHealthAudit({ experiencesRes }).visitorPurity;
  check('4 反例①：归档侧 verifiedEvidence 显式 sourceType=USER 引用访客 messageId 必检出违规',
    vp.status === 'OK'
    && vp.archiveUserEvidenceViolations === 1
    && vp.visitorAsUserEvidenceViolations === 1
    && vp.selfLedgerChecked === false
    && vp.selfLedgerUserEvidenceViolations === null,
    JSON.stringify(vp));
}

/* ============ 5. 反例②：账本侧 self-ledger.json 访客冒充 USER 必检出 + 跨窗同 ID 不误判 ============ */
{
  const experiencesRes = {
    exists: true,
    records: [
      {
        recordType: 'window_summary',
        windowNo: 7,
        payload: {
          events: [{ messageId: 'msg-10', payload: { sender: { kind: 'visitor', peerId: 'acha' } } }],
          verifiedEvidence: []
        }
      }
    ]
  };
  const selfLedgerRes = {
    exists: true,
    data: {
      entries: [
        {
          support: [
            // 合法：W8 的 msg-10 不是 W7 的访客消息 → 不应误判
            { sourceType: 'USER', window: 8, messageIds: ['msg-10'] },
            // 违规：W7 的 msg-10 正是访客消息且标为 USER → 必检出 1 条
            { sourceType: 'USER', window: 7, messageIds: ['msg-10'] }
          ],
          oppose: []
        }
      ]
    }
  };
  const vp = analyzeHealthAudit({ experiencesRes, selfLedgerRes }).visitorPurity;
  check('5 反例②：self-ledger.json 引用访客 messageId 且 sourceType=USER 必检出（跨窗同 ID 不误判）',
    vp.status === 'OK'
    && vp.selfLedgerChecked === true
    && vp.selfLedgerUserEvidenceViolations === 1
    && vp.archiveUserEvidenceViolations === 0
    && vp.visitorAsUserEvidenceViolations === 1,
    JSON.stringify(vp));
}

/* ============ 6. 反例③：缺失文件诚实状态码 NOT_FOUND ============ */
{
  const emptyDir = makeTmpDir();
  const stats = collectMemoryStats(emptyDir);
  const ha = stats.healthAudit;
  check('6 反例③：全空目录三子块均诚实报 NOT_FOUND（绝不伪造 0）',
    ha.indexCuesAudit.status === 'NOT_FOUND'
    && ha.subsystems.status === 'NOT_FOUND'
    && ha.visitorPurity.status === 'NOT_FOUND',
    JSON.stringify(ha));
}

/* ============ 7. 反例④：合法空数组报 OK + 计数 0 + 除零均值为 null ============ */
{
  const memoryRes = {
    exists: true,
    data: { windowNo: 3, expectations: [], curiosityQueue: [], selfNotes: [], schemas: [] }
  };
  const s = analyzeHealthAudit({ memoryRes }).subsystems;
  check('7 反例④：合法空数组报 OK、计数 0，且 5 个除零均值/比例均为 null（零 NaN）',
    s.status === 'OK'
    && s.expectations.total === 0 && s.expectations.openAvgWindowAge === null
    && s.curiosityQueue.total === 0 && s.curiosityQueue.touchedRate === null && s.curiosityQueue.askedRate === null
    && s.selfNotes.total === 0
    && s.schemas.total === 0 && s.schemas.promptVisibleRate === null && s.schemas.expiredRate === null,
    JSON.stringify(s));
}

/* ============ 8. 反例⑤：存在归档但无访客事件报 NO_VISITOR_DATA ============ */
{
  const experiencesRes = {
    exists: true,
    records: [
      {
        recordType: 'window_summary',
        windowNo: 1,
        payload: {
          windowSynthesis: { indexCues: ['散步'] },
          events: [{ messageId: 'm-owner-1', payload: { text: '主人消息' } }]
        }
      }
    ]
  };
  const vp = analyzeHealthAudit({ experiencesRes }).visitorPurity;
  check('8 反例⑤：存在归档但无访客事件诚实报 NO_VISITOR_DATA',
    vp.status === 'NO_VISITOR_DATA' && vp.visitorWindowCount === 0 && vp.visitorEventCount === 0,
    JSON.stringify(vp));
}

/* ============ 9. 反例⑥：损坏 JSONL 行、非法 windowNo、坏 memory.json / self-ledger.json 容错 ============ */
{
  const dir = makeTmpDir();
  fs.writeFileSync(path.join(dir, 'memory.json'), '{not-valid-json', 'utf8');
  fs.writeFileSync(path.join(dir, 'self-ledger.json'), '{broken-ledger', 'utf8');
  fs.writeFileSync(path.join(dir, 'experiences.jsonl'), [
    'not-a-json-line',
    JSON.stringify({ recordType: 'window_summary', windowNo: 0, payload: {} }),
    JSON.stringify({ recordType: 'window_summary', windowNo: -1, payload: {} }),
    JSON.stringify({ recordType: 'window_summary', windowNo: 1.5, payload: {} }),
    JSON.stringify({ recordType: 'window_summary', windowNo: '2', payload: {} }),
    JSON.stringify({ recordType: 'window_summary', windowNo: null, payload: {} }),
    JSON.stringify({
      recordType: 'window_summary',
      windowNo: 2,
      payload: {
        windowSynthesis: { indexCues: ['安静'] },
        events: [{ messageId: 'm-v', payload: { sender: { kind: 'visitor', peerId: 'acha' } } }]
      }
    })
  ].join('\n'), 'utf8');

  const stats = collectMemoryStats(dir);
  const ha = stats.healthAudit;
  // 额外验证 P2-1/P2-2：脏原型键（status='toString' / peerId='__proto__'）不污染，且 CANDIDATE 落入 otherCount
  const protoCheck = analyzeHealthAudit({
    memoryRes: {
      exists: true,
      data: {
        windowNo: 5,
        expectations: [{ id: 'e-bad', status: 'toString', windowNo: 4 }],
        schemas: [{ id: 's-cand', status: 'CANDIDATE', assimilationCount: 1 }]
      }
    },
    experiencesRes: {
      exists: true,
      records: [
        {
          recordType: 'window_summary',
          windowNo: 2,
          payload: {
            windowSynthesis: { indexCues: ['安静'] },
            events: [{ messageId: 'm-p', payload: { sender: { kind: 'visitor', peerId: '__proto__' } } }]
          }
        }
      ]
    }
  });
  check('9 反例⑥：坏行/非法 windowNo/坏 JSON/原型键污染与 CANDIDATE 计入 otherCount 全部容错且零 NaN',
    ha.indexCuesAudit.status === 'OK'
    && ha.indexCuesAudit.dedupedWindowCount === 1
    && ha.subsystems.status === 'INVALID_JSON'
    && ha.visitorPurity.status === 'OK'
    && ha.visitorPurity.selfLedgerChecked === false
    && ha.visitorPurity.selfLedgerUserEvidenceViolations === null
    && !JSON.stringify(ha).includes('NaN')
    && protoCheck.subsystems.expectations.statusCounts.UNKNOWN === 1
    && typeof protoCheck.subsystems.expectations.statusCounts.toString === 'function'
    && protoCheck.subsystems.schemas.otherCount === 1
    && protoCheck.visitorPurity.byPeerCounts.unknown === 1,
    JSON.stringify({ ha: ha.subsystems, proto: protoCheck.subsystems.expectations.statusCounts, peer: protoCheck.visitorPurity.byPeerCounts }));
}

/* ============ 10. 反例⑦：零对话正文泄露 ============ */
{
  const sentinels = [
    'SECRET_USER_TEXT_991',
    'SECRET_QUOTE_992',
    'SECRET_NOTE_993',
    'SECRET_SCHEMA_994',
    'SECRET_CURIOSITY_995'
  ];
  const stats = analyzeMemoryStats({
    memoryRes: {
      exists: true,
      data: {
        windowNo: 5,
        expectations: [{ id: 'e1', status: 'open', windowNo: 4, text: sentinels[0] }],
        curiosityQueue: [{ id: 'c1', q: sentinels[4], mentionCount: 1, asked: false }],
        selfNotes: [{ id: 'n1', content: sentinels[2], name: sentinels[2], drained: true, engraved: false, tier: 'ACTIVE' }],
        schemas: [{ id: 's1', status: 'ACTIVE', assimilationCount: 2, statement: sentinels[3] }]
      }
    },
    experiencesRes: {
      exists: true,
      records: [
        {
          recordType: 'window_summary',
          windowNo: 4,
          payload: {
            windowSynthesis: { indexCues: ['咖啡'] },
            events: [{ messageId: 'm1', payload: { text: sentinels[0], sender: { kind: 'visitor', peerId: 'acha', displayName: sentinels[1] } } }],
            verifiedEvidence: [{ messageId: 'm1', quote: sentinels[1], sourceType: 'OBSERVATION' }]
          }
        }
      ]
    },
    selfLedgerRes: {
      exists: true,
      data: {
        entries: [{ note: sentinels[1], support: [{ sourceType: 'USER', quote: sentinels[1], window: 3, messageIds: ['m-owner'] }] }]
      }
    }
  });
  const dumpedJson = JSON.stringify(stats.healthAudit);
  const dumpedReport = formatReport(stats);
  const leaked = sentinels.filter((s) => dumpedJson.includes(s) || dumpedReport.includes(s));
  check('10 反例⑦：5 个对话/正文哨兵串在 healthAudit JSON 与 CLI 文本报告中全部零命中',
    leaked.length === 0, 'leaked=' + JSON.stringify(leaked));
}

/* ============ 11. 红线①：严格只读零改盘且不读坏 internal-regulation.json ============ */
{
  const dir = makeTmpDir();
  const files = {
    'memory.json': JSON.stringify({ windowNo: 3, windows: [], expectations: [], curiosityQueue: [], selfNotes: [], schemas: [] }),
    'engram-graph.json': JSON.stringify({ concepts: {} }),
    'experiment-telemetry.jsonl': '',
    'experiences.jsonl': JSON.stringify({ recordType: 'window_summary', windowNo: 1, payload: { windowSynthesis: { indexCues: [] } } }) + '\n',
    'self-ledger.json': JSON.stringify({ entries: [] }),
    'internal-regulation.json': '{corrupt-must-not-be-read'
  };
  for (const [k, v] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, k), v, 'utf8');
  }
  const before = {};
  for (const k of Object.keys(files)) {
    const fp = path.join(dir, k);
    before[k] = { mtimeMs: fs.statSync(fp).mtimeMs, sha: sha256File(fp) };
  }
  const stats = collectMemoryStats(dir);
  const afterNames = fs.readdirSync(dir).sort();
  let allSame = afterNames.length === Object.keys(files).length;
  for (const k of Object.keys(files)) {
    const fp = path.join(dir, k);
    if (fs.statSync(fp).mtimeMs !== before[k].mtimeMs || sha256File(fp) !== before[k].sha) {
      allSame = false;
    }
  }
  check('11 红线①：严格只读零改盘（6 文件 mtime & SHA-256 恒等、无新文件、坏 internal-regulation.json 不抛错）',
    allSame && stats.healthAudit.indexCuesAudit.status === 'OK' && stats.healthAudit.subsystems.status === 'OK');
}

/* ============ 12. 红线②：既有 1–6 块零回归 ============ */
{
  const stats = analyzeMemoryStats({
    memoryRes: {
      exists: true,
      data: {
        windowNo: 4,
        windows: [{ no: 1, at: 1000 * 3600000 }, { no: 2, at: 1004 * 3600000 }],
        schemas: [{ id: 's1', status: 'ACTIVE', assimilationCount: 2 }]
      }
    },
    graphRes: { exists: true, data: { concepts: { 雨: [1, 2] } } },
    telemetryRes: { exists: true, records: [] },
    experiencesRes: { exists: true, records: [] }
  });
  check('12 红线②：既有 1–6 块（windowGaps/indexCues/hop2Associative/schemas/suppression/metabolicTrend）完整保留',
    stats.windowGaps.status === 'OK'
    && stats.windowGaps.p50Hours === 4
    && stats.indexCues.status === 'OK'
    && stats.hop2Associative.status === 'OK'
    && stats.schemas.status === 'OK'
    && stats.suppression.status === 'NOT_FOUND'
    && stats.metabolicTrend.status === 'NOT_ENOUGH_SAMPLES'
    && stats.healthAudit && stats.healthAudit.indexCuesAudit.status === 'OK');
}

/* ============ 13. CLI 端到端：--self-test / --json / 文本报告 ============ */
{
  const rSelf = spawnSync(process.execPath, [STATS_PATH, '--self-test'], { encoding: 'utf8' });
  const dir = makeTmpDir();
  fs.writeFileSync(path.join(dir, 'memory.json'), JSON.stringify({ windowNo: 2, expectations: [], curiosityQueue: [], selfNotes: [], schemas: [] }), 'utf8');
  fs.writeFileSync(path.join(dir, 'experiences.jsonl'), JSON.stringify({ recordType: 'window_summary', windowNo: 1, payload: { windowSynthesis: { indexCues: ['光'] } } }) + '\n', 'utf8');
  const rJson = spawnSync(process.execPath, [STATS_PATH, '--json', dir], { encoding: 'utf8' });
  const rTxt = spawnSync(process.execPath, [STATS_PATH, dir], { encoding: 'utf8' });
  let parsed = null;
  try { parsed = JSON.parse(rJson.stdout); } catch {}
  check('13 CLI 端到端：--self-test 退出码 0、--json 产出 healthAudit、文本含第 7 段与中立注记',
    rSelf.status === 0
    && rJson.status === 0 && parsed && parsed.healthAudit && parsed.healthAudit.indexCuesAudit.nonEmptyCount === 1
    && rTxt.status === 0
    && rTxt.stdout.includes('7. 静默空转与归属纯度体检（只读观测 / 不判定好坏）')
    && rTxt.stdout.includes('不判定好坏、不设阈值'),
    JSON.stringify({ selfCode: rSelf.status, jsonCode: rJson.status, txtCode: rTxt.status }));
}

/* ============ 14. 源码级红线③：memory-stats.js 零写盘 API & 最小依赖 ============ */
{
  const rawSrc = fs.readFileSync(STATS_PATH, 'utf8');
  const codeOnly = rawSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const hasWriteApi = /\b(writeFile|writeFileSync|appendFile|appendFileSync|mkdir|mkdirSync|rmSync|unlink|unlinkSync|renameSync)\b/.test(codeOnly);
  const reqs = Array.from(codeOnly.matchAll(/require\s*\(\s*['"]([^'"]+)['"]\s*\)/g)).map((m) => m[1]);
  const allowedReqs = new Set(['fs', 'os', 'path', '../src/memory-dynamics']);
  check('14 源码级红线③：tools/memory-stats.js 零写盘 API 且仅引入 fs/os/path 与 ../src/memory-dynamics',
    !hasWriteApi && reqs.every((r) => allowedReqs.has(r)),
    'reqs=' + JSON.stringify(reqs));
}

/* ============ 15. 无主观评判词守卫 ============ */
{
  const report = formatReport(analyzeMemoryStats({
    memoryRes: { exists: true, data: { windowNo: 2, expectations: [], curiosityQueue: [], selfNotes: [], schemas: [] } },
    experiencesRes: { exists: true, records: [{ recordType: 'window_summary', windowNo: 1, payload: { windowSynthesis: {} } }] }
  }));
  const idx7 = report.indexOf('7. 静默空转与归属纯度体检');
  const sec7 = idx7 >= 0 ? report.slice(idx7) : '';
  const banned = ['健康', '异常', '警告', '不达标'];
  const hit = banned.filter((w) => sec7.includes(w));
  check('15 无主观评判词守卫：formatReport 第 7 段不含「健康/异常/警告/不达标」',
    idx7 >= 0 && hit.length === 0, 'hit=' + JSON.stringify(hit));
}

console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
process.exit(failures ? 1 : 0);

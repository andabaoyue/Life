/**
 * test/v223-summary-skeleton-sync.test.js — 关窗小结 SUMMARY_SYS 提示词与 JSON 骨架双向同步门禁
 *
 * 背景（2026-12-04 第 7 窗真机实测）：
 *   SUMMARY_SYS 正文教了 windowSynthesis.indexCues 与 windowSynthesis.schemaUpdates，
 *   但文末 JSON 骨架只列了 7 个键，模型照抄骨架导致 M2 海马索引与 M3 语义图式长期 0 产出。
 *
 * 本门禁不维护手写白名单（白名单自身会漂），直接用正则从提示词提取提及字段，
 * 与文末骨架 JSON.parse 键集合及 brain-window-pipeline.js 去注释消费点做双向对账。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
let failures = 0;

function check(name, cond, extra) {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  ' + extra : ''));
  if (!cond) failures++;
}

function loadSummarySys() {
  const brainSrc = fs.readFileSync(path.join(ROOT, 'src', 'brain.js'), 'utf8');
  const start = brainSrc.indexOf('const SUMMARY_SYS =');
  const end = brainSrc.indexOf('const MERGE_SYS =');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('无法定位 src/brain.js 中的 SUMMARY_SYS 定义区间');
  }
  const snippet = brainSrc.slice(start, end) + '\nSUMMARY_SYS;';
  return vm.runInNewContext(snippet, {});
}

function stripComments(src) {
  return String(src || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function auditSummarySkeleton(summarySys, pipelineSrc) {
  const s = String(summarySys || '');
  const skelStart = s.indexOf('{"segments":');
  const skelEnd = s.indexOf('分段数以【窗口规模】');
  const skeletonText = (skelStart !== -1 && skelEnd > skelStart)
    ? s.slice(skelStart, skelEnd).trim()
    : '';

  let skeleton = null;
  let jsonValid = false;
  if (skeletonText) {
    try {
      skeleton = JSON.parse(skeletonText);
      jsonValid = Boolean(
        skeleton &&
        typeof skeleton === 'object' &&
        !Array.isArray(skeleton) &&
        Array.isArray(skeleton.segments) &&
        skeleton.windowSynthesis &&
        typeof skeleton.windowSynthesis === 'object' &&
        !Array.isArray(skeleton.windowSynthesis)
      );
    } catch {
      jsonValid = false;
    }
  }

  const prose = skelStart !== -1 ? s.slice(0, skelStart) : s;
  const mentioned = [];
  const seen = new Set();
  for (const m of prose.matchAll(/windowSynthesis\.(\w+)/g)) {
    if (!seen.has(m[1])) {
      seen.add(m[1]);
      mentioned.push(m[1]);
    }
  }

  const omittedByRule = [];
  const requiredInSkeleton = [];
  for (const key of mentioned) {
    if (new RegExp('整块省略\\s*' + key + '\\b').test(prose)) {
      omittedByRule.push(key);
    } else {
      requiredInSkeleton.push(key);
    }
  }

  const skelWs = (jsonValid && skeleton.windowSynthesis) ? skeleton.windowSynthesis : {};
  const skelKeys = Object.keys(skelWs);
  const missingFromSkeleton = jsonValid
    ? requiredInSkeleton.filter((k) => !Object.prototype.hasOwnProperty.call(skelWs, k))
    : [...requiredInSkeleton];

  const strippedPipeline = stripComments(pipelineSrc);
  const unconsumedSkeletonKeys = jsonValid
    ? skelKeys.filter((k) => !new RegExp('(?:\\bsyn|windowSynthesis)\\.' + k + '\\b').test(strippedPipeline))
    : [];

  return {
    jsonValid,
    skeleton,
    skeletonText,
    mentioned,
    omittedByRule,
    requiredInSkeleton,
    skelKeys,
    missingFromSkeleton,
    unconsumedSkeletonKeys
  };
}

const summarySys = loadSummarySys();
const pipelineSrc = fs.readFileSync(path.join(ROOT, 'src', 'brain-window-pipeline.js'), 'utf8');
const res = auditSummarySkeleton(summarySys, pipelineSrc);

// 1. 骨架提取与合法 JSON 校验
check(
  '1 骨架提取与合法 JSON 校验（segments 5 段 + windowSynthesis 对象）',
  res.jsonValid === true && res.skeleton.segments.length === 5 && res.skelKeys.length >= 9,
  `skelKeys=${res.skelKeys.length}`
);

// 2. 散文→骨架正向同步（含 indexCues / schemaUpdates）
const ws = (res.skeleton && res.skeleton.windowSynthesis) || {};
check(
  '2 散文→骨架正向同步（未声明「整块省略」的 windowSynthesis.xxx 全部入骨架，且 indexCues/schemaUpdates 默认 []）',
  res.missingFromSkeleton.length === 0
    && Array.isArray(ws.indexCues) && ws.indexCues.length === 0
    && Array.isArray(ws.schemaUpdates) && ws.schemaUpdates.length === 0,
  res.missingFromSkeleton.length ? 'missing=' + res.missingFromSkeleton.join(',') : `required=${res.requiredInSkeleton.join(',')}`
);

// 3. 选项 A 保守边界守卫（moodTone 保持省略，不破坏 v2.3 心境采数口径）
check(
  '3 选项 A 保守边界守卫（仅 moodTone 命中「整块省略」豁免且不进骨架，保护 v2.3 心境采数口径）',
  res.omittedByRule.length === 1 && res.omittedByRule[0] === 'moodTone'
    && !Object.prototype.hasOwnProperty.call(ws, 'moodTone'),
  `omittedByRule=${res.omittedByRule.join(',')}`
);

// 4. 骨架→消费端反向同步（去注释真实读取点检查）
check(
  '4 骨架→消费端反向同步（去注释后 brain-window-pipeline.js 对每个骨架键均有真实 syn./windowSynthesis. 消费点）',
  res.jsonValid && res.unconsumedSkeletonKeys.length === 0,
  res.unconsumedSkeletonKeys.length ? 'unconsumed=' + res.unconsumedSkeletonKeys.join(',') : `checked=${res.skelKeys.length}`
);

// 5. 变异判别力自检（3/3 精确捕获）
const mutMissingKey = auditSummarySkeleton(
  summarySys.replace('请只输出如下合法 JSON 对象', '9. 【测试新字段】windowSynthesis.newFutureField\n请只输出如下合法 JSON 对象'),
  pipelineSrc
);
const mutDeadSkelKey = auditSummarySkeleton(
  summarySys.replace('"schemaUpdates":[]', '"schemaUpdates":[],"ghostField":[]'),
  pipelineSrc + '\n// syn.ghostField\n/* windowSynthesis.ghostField */'
);
const mutBrokenJson = auditSummarySkeleton(
  summarySys.replace('"schemaUpdates":[]}}', '"schemaUpdates":[}}'),
  pipelineSrc
);
check(
  '5 变异判别力自检（散文漏列新键 / 骨架无人消费死键 / 破坏 JSON 语法 3/3 精确捕获）',
  mutMissingKey.missingFromSkeleton.includes('newFutureField')
    && mutDeadSkelKey.unconsumedSkeletonKeys.includes('ghostField')
    && mutBrokenJson.jsonValid === false,
  `missing=${mutMissingKey.missingFromSkeleton.join(',')} dead=${mutDeadSkelKey.unconsumedSkeletonKeys.join(',')} json=${mutBrokenJson.jsonValid}`
);

console.log('\n' + (failures ? failures + ' 项失败' : '全部通过'));
process.exit(failures ? 1 : 0);

/**
 * ui-excursion-panel.js — v3.x Phase 3B / 3C Batch D 外勤工作台侧边栏纯逻辑与零 innerHTML DOM 控制器
 *
 * UMD 兼容浏览器（window.ExcursionPanel）与 Node 单测（module.exports）。
 * 严禁使用 innerHTML；所有文本均经 textContent 渲染。
 */

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.ExcursionPanel = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function defaultT(key, fallback) {
    return fallback || key;
  }

  function buildExcursionConfirmViewModel(req, t) {
    const tr = typeof t === 'function' ? t : defaultT;
    const r = (req && typeof req === 'object') ? req : {};
    const kind = String(r.kind || 'mcp');
    const triggerLabel = String(r.triggerLabel || 'unknown');
    const excursionId = String(r.excursionId || '');
    const proposalId = String(r.proposalId || '');
    const baseTrigger = `${tr('excursion.confirm.trigger', '触发者')}: ${triggerLabel}`;
    const approveLabel = tr('excursion.confirm.approve', '同意');
    const rejectLabel = tr('excursion.confirm.reject', '拒绝');

    if (kind === 'read_access_grant') {
      const dirLabel = String(r.targetDirLabel || 'unknown');
      const reason = String(r.reason || '').trim();
      const roText = tr('excursion.risk.readonly', '只读');
      return {
        kind,
        excursionId,
        proposalId,
        title: tr('excursion.confirm.readAccessTitle', '跨区临时只读授权确认'),
        targetText: reason ? `${dirLabel} (${roText}) · ${reason}` : `${dirLabel} (${roText})`,
        riskText: roText,
        triggerText: baseTrigger,
        approveLabel,
        rejectLabel
      };
    }

    if (kind === 'handoff_dispatch') {
      const targetAgent = String(r.targetAgent || 'unknown');
      const replyPolicy = String(r.replyPolicy || 'report_back');
      const objective = String(r.objective || '').trim().slice(0, 80);
      const targetText = objective
        ? `${targetAgent} · ${replyPolicy} · hopCount=0 · ${objective}`
        : `${targetAgent} · ${replyPolicy} · hopCount=0`;
      return {
        kind,
        excursionId,
        proposalId,
        title: tr('excursion.confirm.handoffTitle', '外部伙伴交接派发确认'),
        targetText,
        riskText: tr('excursion.risk.handoff', '人工确认派发 (hopCount=0)'),
        triggerText: baseTrigger,
        approveLabel,
        rejectLabel
      };
    }

    const serverId = String(r.serverId || 'unknown');
    const toolAlias = String(r.toolAlias || 'unknown');
    const riskTier = String(r.riskTier || 'mutating');
    return {
      kind: 'mcp',
      excursionId,
      proposalId,
      title: tr('excursion.confirm.title', '外勤工具调用确认'),
      targetText: `${serverId}.${toolAlias}`,
      riskText: riskTier === 'readonly'
        ? tr('excursion.risk.readonly', '只读')
        : tr('excursion.risk.mutating', '可能产生外部变更'),
      triggerText: baseTrigger,
      approveLabel,
      rejectLabel
    };
  }

  function formatExcursionProgress(state, limits, t) {
    const tr = typeof t === 'function' ? t : defaultT;
    const s = (state && typeof state === 'object') ? state : {};
    const lim = (limits && typeof limits === 'object') ? limits : {};
    const steps = Number(s.stepCount) || 0;
    const maxSteps = Number(lim.maxSteps) || 8;
    const tokens = Number(s.tokensUsed) || 0;
    const maxTokens = Number(lim.maxTokens) || 15000;
    const pct = Math.max(0, Math.min(100, Math.round(Math.max(steps / maxSteps, tokens / maxTokens) * 100)));
    return {
      label: `${tr('excursion.progress.steps', '步数')} ${steps}/${maxSteps} · ${tr('excursion.progress.tokens', 'Token')} ${tokens}/${maxTokens}`,
      percent: pct
    };
  }

  function formatExcursionDashboard(state, meta, t) {
    const tr = typeof t === 'function' ? t : defaultT;
    const s = (state && typeof state === 'object') ? state : {};
    const m = (meta && typeof meta === 'object') ? meta : {};
    const mode = m.hardStopMode === 'finalize' ? 'finalize' : 'pause';
    const steps = Number(s.stepCount) || 0;
    const tokens = Number(s.tokensUsed) || 0;
    const epoch = Number.isFinite(s.epoch) && s.epoch >= 1 ? Math.floor(s.epoch) : 1;
    const paused = Boolean(s.paused || m.paused);
    const epochLabel = tr('excursion.dashboard.epoch', 'Epoch');

    if (mode === 'finalize') {
      const legacy = formatExcursionProgress(s, m.limits, tr);
      return {
        label: `${legacy.label} · ${epochLabel} ${epoch}`,
        percent: legacy.percent,
        mode,
        paused
      };
    }

    const parts = [
      `${tr('excursion.progress.steps', '步数')} ${steps}`,
      `${tr('excursion.progress.tokens', 'Token')} ${tokens}`,
      `${epochLabel} ${epoch}`
    ];
    if (paused) {
      parts.push(tr('excursion.dashboard.pausedTag', '已暂停'));
    }
    return {
      label: parts.join(' · '),
      percent: steps > 0 ? Math.min(100, Math.max(10, (steps % 10) * 10)) : 0,
      mode,
      paused
    };
  }

  function buildStepSummaryLine(step) {
    const s = (step && typeof step === 'object') ? step : {};
    const idx = Number.isFinite(s.step) ? `#${s.step}` : '#?';
    const tool = String(s.tool || 'tool');
    const mark = s.ok ? '✓' : '✕';
    const code = String(s.code || (s.ok ? 'OK' : 'ERROR'));
    return `${idx} ${mark} ${tool} (${code})`;
  }

  function clearEl(el) {
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function createExcursionSidebarController(opts) {
    const cfg = opts || {};
    const rootEl = cfg.root;
    const api = cfg.api;
    const tr = typeof cfg.t === 'function' ? cfg.t : defaultT;
    const onHandbackNotice = typeof cfg.onHandbackNotice === 'function' ? cfg.onHandbackNotice : null;
    if (!rootEl || typeof document === 'undefined') {
      return { refresh: async () => {}, handleEvent: () => {}, isOpen: () => false };
    }

    const q = (sel) => rootEl.querySelector(sel);
    const statusTextEl = q('#excStatusText');
    const goalInputEl = q('#excGoalInput');
    const startBtn = q('#excStartBtn');
    const pauseBtn = q('#excPauseBtn');
    const stopBtn = q('#excStopBtn');
    const progressTextEl = q('#excProgressText');
    const progressBarEl = q('#excProgressBar');
    const resumeControlsEl = q('#excResumeControls');
    const steeringInputEl = q('#excSteeringInput');
    const resumeBtn = q('#excResumeBtn');
    const compactResumeBtn = q('#excCompactResumeBtn');
    const compactBtn = q('#excCompactBtn');
    const finalizeBtn = q('#excFinalizeBtn');
    const stepsListEl = q('#excStepsList');
    const confirmBoxEl = q('#excConfirmBox');
    const confirmTitleEl = q('#excConfirmTitle');
    const confirmMetaEl = q('#excConfirmMeta');
    const confirmApproveBtn = q('#excConfirmApprove');
    const confirmRejectBtn = q('#excConfirmReject');
    const handbackBoxEl = q('#excHandbackBox');
    const handbackTitleEl = q('#excHandbackTitle');
    const handbackTextEl = q('#excHandbackText');
    const wbFilesEl = q('#excWbFiles');
    const openWbBtn = q('#excOpenWbBtn');
    const dismissHbBtn = q('#excDismissHbBtn');
    const sessionsTitleEl = q('#excSessionsTitle');
    const sessionsListEl = q('#excSessionsList');
    const decisionsTitleEl = q('#excDecisionsTitle');
    const decisionsListEl = q('#excDecisionsList');
    const logsTitleEl = q('#excLogsTitle');
    const logsListEl = q('#excLogsList');

    let activeConfirm = null;
    let currentHandback = null;
    let currentExcursionId = null;
    let pausedExcursionId = null;
    let recommendCompaction = false;
    let hardStopMode = 'pause';
    let cachedLimits = { maxSteps: 8, maxTokens: 15000 };
    let stepCount = 0;
    let tokensUsed = 0;
    let currentEpoch = 1;
    let isPaused = false;

    function setProgress(st) {
      const d = formatExcursionDashboard(
        { stepCount: st.stepCount, tokensUsed: st.tokensUsed, epoch: currentEpoch, paused: isPaused },
        { hardStopMode, limits: cachedLimits },
        tr
      );
      if (progressTextEl) progressTextEl.textContent = d.label;
      if (progressBarEl) progressBarEl.style.width = `${d.percent}%`;
    }

    function syncPausedControls() {
      const showPaused = Boolean(pausedExcursionId);
      if (resumeControlsEl) resumeControlsEl.classList.toggle('hidden', !showPaused);
      if (compactResumeBtn) compactResumeBtn.classList.toggle('hidden', !(showPaused && recommendCompaction));
    }

    function applyTexts() {
      if (rootEl && typeof rootEl.setAttribute === 'function') {
        rootEl.setAttribute('aria-label', tr('excursion.title', '外勤工作台'));
      }
      if (goalInputEl) goalInputEl.placeholder = tr('excursion.goal.placeholder', '输入本次外勤查阅或整理目标…');
      if (startBtn) startBtn.textContent = tr('excursion.start', '出发');
      if (pauseBtn) pauseBtn.textContent = tr('excursion.pause', '暂停');
      if (stopBtn) stopBtn.textContent = tr('excursion.stop', '立刻收尾回来');
      if (steeringInputEl) steeringInputEl.placeholder = tr('excursion.steering.placeholder', '补充一句纠偏或聚焦指令（可选）…');
      if (resumeBtn) resumeBtn.textContent = tr('excursion.resume', '继续推进');
      if (compactResumeBtn) compactResumeBtn.textContent = tr('excursion.compactResume', '先压缩再续跑');
      if (compactBtn) compactBtn.textContent = tr('excursion.compact', '压缩上下文');
      if (finalizeBtn) finalizeBtn.textContent = tr('excursion.finalize', '主动收尾归档');
      if (handbackTitleEl) handbackTitleEl.textContent = tr('excursion.handback.title', '归来手记');
      if (openWbBtn) openWbBtn.textContent = tr('excursion.handback.openWb', '打开暂存目录');
      if (dismissHbBtn) dismissHbBtn.textContent = tr('excursion.handback.dismiss', '仅留档不打扰');
      if (sessionsTitleEl) sessionsTitleEl.textContent = tr('excursion.sessions.title', '可续跑外勤会话');
      if (decisionsTitleEl) decisionsTitleEl.textContent = tr('excursion.decisions.title', '活跃决策账本');
      if (logsTitleEl) logsTitleEl.textContent = tr('excursion.logs.title', '历史外勤档案');
      setProgress({ stepCount, tokensUsed });
      if (activeConfirm) renderConfirm(activeConfirm);
    }

    function renderConfirm(req) {
      activeConfirm = req || null;
      if (!confirmBoxEl) return;
      if (!activeConfirm) {
        confirmBoxEl.classList.add('hidden');
        return;
      }
      const vm = buildExcursionConfirmViewModel(activeConfirm, tr);
      if (confirmTitleEl) confirmTitleEl.textContent = vm.title;
      if (confirmMetaEl) confirmMetaEl.textContent = `${vm.targetText} · ${vm.riskText} · ${vm.triggerText}`;
      if (confirmApproveBtn) confirmApproveBtn.textContent = vm.approveLabel;
      if (confirmRejectBtn) confirmRejectBtn.textContent = vm.rejectLabel;
      confirmBoxEl.classList.remove('hidden');
    }

    function renderHandback(hb) {
      currentHandback = hb || null;
      if (!handbackBoxEl) return;
      if (!currentHandback) {
        handbackBoxEl.classList.add('hidden');
        return;
      }
      currentExcursionId = currentHandback.excursionId || currentExcursionId;
      if (handbackTextEl) handbackTextEl.textContent = currentHandback.formattedText || currentHandback.impression || '';
      if (wbFilesEl) {
        clearEl(wbFilesEl);
        const files = Array.isArray(currentHandback.workbenchFiles) ? currentHandback.workbenchFiles : [];
        for (const f of files) {
          const chip = document.createElement('span');
          chip.className = 'exc-file-chip';
          chip.textContent = String(f);
          wbFilesEl.appendChild(chip);
        }
      }
      if (openWbBtn) {
        const hasFiles = Array.isArray(currentHandback.workbenchFiles) && currentHandback.workbenchFiles.length > 0;
        openWbBtn.classList.toggle('hidden', !hasFiles);
      }
      handbackBoxEl.classList.remove('hidden');
    }

    function appendStep(step) {
      if (!stepsListEl) return;
      const details = document.createElement('details');
      details.className = 'exc-step-item';
      const summary = document.createElement('summary');
      summary.textContent = buildStepSummaryLine(step);
      const body = document.createElement('div');
      body.className = 'exc-step-body';
      body.textContent = String(step.summary || step.code || '');
      details.appendChild(summary);
      details.appendChild(body);
      stepsListEl.appendChild(details);
    }

    async function refreshSessions(isRunning = false) {
      if (!sessionsListEl || !api || !api.excursion || typeof api.excursion.sessions !== 'function') return;
      try {
        const r = await api.excursion.sessions(10);
        clearEl(sessionsListEl);
        const list = (r && Array.isArray(r.sessions))
          ? r.sessions.filter((s) => s && s.status === 'paused')
          : [];
        if (list.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'exc-muted';
          empty.textContent = tr('excursion.sessions.empty', '暂无已暂停的可续跑会话');
          sessionsListEl.appendChild(empty);
          return;
        }
        if (!isRunning && !pausedExcursionId && list[0]) {
          pausedExcursionId = list[0].excursionId;
          recommendCompaction = Boolean(list[0].recommendCompaction);
          isPaused = true;
          syncPausedControls();
        }
        for (const s of list) {
          const row = document.createElement('div');
          row.className = 'exc-log-row';
          const cold = s.recommendCompaction ? ` · ${tr('excursion.sessions.coldHint', '建议先压缩再续跑')}` : '';
          row.textContent = `${String(s.goal || '').slice(0, 24)} (#${s.stepCount || 0} · E${s.epoch || 1}${cold})`;
          row.addEventListener('click', () => {
            pausedExcursionId = s.excursionId;
            recommendCompaction = Boolean(s.recommendCompaction);
            currentEpoch = s.epoch || 1;
            stepCount = s.stepCount || 0;
            tokensUsed = s.tokensUsed || 0;
            isPaused = true;
            setProgress({ stepCount, tokensUsed });
            syncPausedControls();
          });
          sessionsListEl.appendChild(row);
        }
      } catch {}
    }

    async function refreshDecisions() {
      if (!decisionsListEl || !api || !api.excursion || typeof api.excursion.decisions !== 'function') return;
      try {
        const r = await api.excursion.decisions({ status: 'active', limit: 8 });
        clearEl(decisionsListEl);
        const list = (r && Array.isArray(r.decisions)) ? r.decisions : [];
        if (list.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'exc-muted';
          empty.textContent = tr('excursion.decisions.empty', '暂无活跃决策记录');
          decisionsListEl.appendChild(empty);
          return;
        }
        for (const d of list) {
          const row = document.createElement('div');
          row.className = 'exc-log-row';
          const first = Array.isArray(d.decisions) && d.decisions[0] ? `：${d.decisions[0].slice(0, 32)}` : '';
          row.textContent = `${String(d.topic || '').slice(0, 24)}${first}`;
          decisionsListEl.appendChild(row);
        }
      } catch {}
    }

    async function refreshLogs() {
      if (!logsListEl || !api || !api.excursion || typeof api.excursion.logs !== 'function') return;
      try {
        const r = await api.excursion.logs(10);
        clearEl(logsListEl);
        const list = (r && Array.isArray(r.logs)) ? r.logs : [];
        if (list.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'exc-muted';
          empty.textContent = tr('excursion.logs.empty', '暂无历史外勤档案');
          logsListEl.appendChild(empty);
          return;
        }
        for (const item of list) {
          const row = document.createElement('div');
          row.className = 'exc-log-row';
          row.textContent = `${String(item.goal || '').slice(0, 28)} (${item.stopReason || item.status || ''})`;
          logsListEl.appendChild(row);
        }
      } catch {}
    }

    async function refresh() {
      if (!api || !api.excursion || typeof api.excursion.status !== 'function') return;
      try {
        const st = await api.excursion.status();
        if (!st || !st.ok) return;
        cachedLimits = st.limits || cachedLimits;
        hardStopMode = st.hardStopMode === 'finalize' ? 'finalize' : 'pause';
        const supported = st.supported === true;
        if (startBtn) startBtn.disabled = !supported || Boolean(st.active);
        if (pauseBtn) pauseBtn.classList.toggle('hidden', !st.active);
        if (stopBtn) stopBtn.classList.toggle('hidden', !st.active);
        if (statusTextEl) {
          if (!supported) {
            statusTextEl.textContent = tr('excursion.status.unsupported', '当前模型未启用原生工具调用，外勤暂不可用');
          } else if (st.active) {
            statusTextEl.textContent = tr('excursion.status.running', '外勤进行中…');
          } else {
            statusTextEl.textContent = tr('excursion.status.idle', '外勤工作台就绪');
          }
        }
        stepCount = st.active && Number.isFinite(st.active.stepCount) ? st.active.stepCount : 0;
        tokensUsed = st.active && Number.isFinite(st.active.tokensUsed) ? st.active.tokensUsed : 0;
        currentEpoch = st.active && Number.isFinite(st.active.epoch) ? st.active.epoch : 1;
        isPaused = false;
        setProgress({ stepCount, tokensUsed });
        renderHandback(st.pendingHandback || null);
        await refreshSessions(Boolean(st.active));
        await refreshDecisions();
        await refreshLogs();
      } catch {}
    }

    function handleEvent(ev) {
      if (!ev || typeof ev !== 'object') return;
      if (ev.type === 'excursion_started' || ev.type === 'excursion_resumed') {
        currentExcursionId = ev.excursionId || currentExcursionId;
        pausedExcursionId = null;
        recommendCompaction = false;
        isPaused = false;
        if (ev.type === 'excursion_started') {
          stepCount = 0;
          tokensUsed = 0;
          currentEpoch = 1;
          clearEl(stepsListEl);
        } else {
          if (Number.isFinite(ev.stepCount)) stepCount = ev.stepCount;
          if (Number.isFinite(ev.tokensUsed)) tokensUsed = ev.tokensUsed;
        }
        renderConfirm(null);
        if (startBtn) startBtn.disabled = true;
        if (pauseBtn) pauseBtn.classList.remove('hidden');
        if (stopBtn) stopBtn.classList.remove('hidden');
        syncPausedControls();
        if (statusTextEl) statusTextEl.textContent = tr('excursion.status.running', '外勤进行中…');
        setProgress({ stepCount, tokensUsed });
      } else if (ev.type === 'excursion_step') {
        stepCount = Number.isFinite(ev.step) ? ev.step : (stepCount + 1);
        if (Number.isFinite(ev.tokensUsed)) tokensUsed = ev.tokensUsed;
        if (Number.isFinite(ev.epoch)) currentEpoch = ev.epoch;
        appendStep(ev);
        setProgress({ stepCount, tokensUsed });
      } else if (ev.type === 'excursion_compacted') {
        if (Number.isFinite(ev.epoch)) currentEpoch = ev.epoch;
        recommendCompaction = false;
        if (statusTextEl) statusTextEl.textContent = tr('excursion.compacted.notice', '已完成 Epoch 上下文压缩');
        setProgress({ stepCount, tokensUsed });
        syncPausedControls();
      } else if (ev.type === 'excursion_paused') {
        renderConfirm(null);
        pausedExcursionId = ev.excursionId || currentExcursionId;
        recommendCompaction = Boolean(ev.recommendCompaction);
        isPaused = true;
        if (Number.isFinite(ev.stepCount)) stepCount = ev.stepCount;
        if (Number.isFinite(ev.tokensUsed)) tokensUsed = ev.tokensUsed;
        if (Number.isFinite(ev.epoch)) currentEpoch = ev.epoch;
        if (startBtn) startBtn.disabled = false;
        if (pauseBtn) pauseBtn.classList.add('hidden');
        if (stopBtn) stopBtn.classList.add('hidden');
        if (statusTextEl) statusTextEl.textContent = tr('excursion.status.paused', '外勤已暂停（现场已保存）');
        setProgress({ stepCount, tokensUsed });
        syncPausedControls();
        refreshSessions();
      } else if (ev.type === 'awaiting_confirmation') {
        renderConfirm(ev);
      } else if (ev.type === 'excursion_completed') {
        renderConfirm(null);
        pausedExcursionId = null;
        recommendCompaction = false;
        isPaused = false;
        if (Number.isFinite(ev.stepCount)) stepCount = ev.stepCount;
        if (Number.isFinite(ev.tokensUsed)) tokensUsed = ev.tokensUsed;
        if (Number.isFinite(ev.epoch)) currentEpoch = ev.epoch;
        setProgress({ stepCount, tokensUsed });
        if (startBtn) startBtn.disabled = false;
        if (pauseBtn) pauseBtn.classList.add('hidden');
        if (stopBtn) stopBtn.classList.add('hidden');
        syncPausedControls();
        if (statusTextEl) statusTextEl.textContent = tr('excursion.status.done', '外勤已收尾');
        if (ev.handback) renderHandback(ev.handback);
        refreshSessions();
        refreshDecisions();
        refreshLogs();
        if (onHandbackNotice && rootEl.classList.contains('hidden')) {
          onHandbackNotice(ev);
        }
      }
    }

    if (startBtn) {
      startBtn.addEventListener('click', async () => {
        const goal = goalInputEl ? String(goalInputEl.value || '').trim() : '';
        if (!goal || !api || !api.excursion || typeof api.excursion.start !== 'function') return;
        startBtn.disabled = true;
        try {
          const r = await api.excursion.start(goal);
          if (r && !r.ok && statusTextEl) {
            statusTextEl.textContent = String(r.code || 'EXCURSION_FAILED');
            startBtn.disabled = false;
          }
        } catch {
          startBtn.disabled = false;
        }
      });
    }

    if (pauseBtn) {
      pauseBtn.addEventListener('click', async () => {
        if (api && api.excursion && typeof api.excursion.pause === 'function') {
          await api.excursion.pause();
        }
      });
    }

    if (stopBtn) {
      stopBtn.addEventListener('click', async () => {
        if (api && api.excursion && typeof api.excursion.stop === 'function') {
          await api.excursion.stop();
        }
      });
    }

    const doResume = async (compactBefore) => {
      if (!pausedExcursionId || !api || !api.excursion || typeof api.excursion.resume !== 'function') return;
      const steeringText = steeringInputEl ? String(steeringInputEl.value || '').trim() : '';
      if (steeringInputEl) steeringInputEl.value = '';
      await api.excursion.resume(pausedExcursionId, steeringText, { compactBeforeResume: compactBefore });
    };

    if (resumeBtn) resumeBtn.addEventListener('click', () => doResume(false));
    if (compactResumeBtn) compactResumeBtn.addEventListener('click', () => doResume(true));

    if (compactBtn) {
      compactBtn.addEventListener('click', async () => {
        if (!pausedExcursionId || !api || !api.excursion || typeof api.excursion.compact !== 'function') return;
        await api.excursion.compact(pausedExcursionId);
      });
    }

    if (finalizeBtn) {
      finalizeBtn.addEventListener('click', async () => {
        if (!pausedExcursionId || !api || !api.excursion || typeof api.excursion.finalize !== 'function') return;
        await api.excursion.finalize(pausedExcursionId);
      });
    }

    if (confirmApproveBtn) {
      confirmApproveBtn.addEventListener('click', async () => {
        if (!activeConfirm || !api || !api.excursion) return;
        await api.excursion.confirm({
          excursionId: activeConfirm.excursionId,
          proposalId: activeConfirm.proposalId,
          decision: 'approved'
        });
        renderConfirm(null);
      });
    }

    if (confirmRejectBtn) {
      confirmRejectBtn.addEventListener('click', async () => {
        if (!activeConfirm || !api || !api.excursion) return;
        await api.excursion.confirm({
          excursionId: activeConfirm.excursionId,
          proposalId: activeConfirm.proposalId,
          decision: 'rejected'
        });
        renderConfirm(null);
      });
    }

    if (openWbBtn) {
      openWbBtn.addEventListener('click', async () => {
        if (!currentExcursionId || !api || !api.excursion) return;
        await api.excursion.openWorkbench(currentExcursionId);
      });
    }

    if (dismissHbBtn) {
      dismissHbBtn.addEventListener('click', async () => {
        if (!currentHandback || !currentHandback.handbackId || !api || !api.excursion) return;
        await api.excursion.dismissHandback(currentHandback.handbackId);
        renderHandback(null);
      });
    }

    if (api && api.excursion && typeof api.excursion.onEvent === 'function') {
      api.excursion.onEvent(handleEvent);
    }

    applyTexts();

    return {
      refresh,
      applyTexts,
      handleEvent,
      isOpen: () => !rootEl.classList.contains('hidden')
    };
  }

  return {
    buildExcursionConfirmViewModel,
    formatExcursionProgress,
    formatExcursionDashboard,
    buildStepSummaryLine,
    createExcursionSidebarController
  };
});

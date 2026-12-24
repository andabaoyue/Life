/**
 * ui-excursion-panel.js — v3.x Phase 3B 外勤工作台侧边栏纯逻辑与零 innerHTML DOM 控制器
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
    const serverId = String(r.serverId || 'unknown');
    const toolAlias = String(r.toolAlias || 'unknown');
    const riskTier = String(r.riskTier || 'mutating');
    const triggerLabel = String(r.triggerLabel || 'unknown');
    const excursionId = String(r.excursionId || '');
    const proposalId = String(r.proposalId || '');
    return {
      excursionId,
      proposalId,
      title: tr('excursion.confirm.title', '外勤工具调用确认'),
      targetText: `${serverId}.${toolAlias}`,
      riskText: riskTier === 'readonly'
        ? tr('excursion.risk.readonly', '只读')
        : tr('excursion.risk.mutating', '可能产生外部变更'),
      triggerText: `${tr('excursion.confirm.trigger', '触发者')}: ${triggerLabel}`,
      approveLabel: tr('excursion.confirm.approve', '同意'),
      rejectLabel: tr('excursion.confirm.reject', '拒绝')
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
    const stopBtn = q('#excStopBtn');
    const progressTextEl = q('#excProgressText');
    const progressBarEl = q('#excProgressBar');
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
    const logsTitleEl = q('#excLogsTitle');
    const logsListEl = q('#excLogsList');

    let activeConfirm = null;
    let currentHandback = null;
    let currentExcursionId = null;
    let cachedLimits = { maxSteps: 8, maxTokens: 15000 };
    let stepCount = 0;
    let tokensUsed = 0;

    function setProgress(st) {
      const p = formatExcursionProgress(st, cachedLimits, tr);
      if (progressTextEl) progressTextEl.textContent = p.label;
      if (progressBarEl) progressBarEl.style.width = `${p.percent}%`;
    }

    function applyTexts() {
      if (rootEl && typeof rootEl.setAttribute === 'function') {
        rootEl.setAttribute('aria-label', tr('excursion.title', '外勤工作台'));
      }
      if (goalInputEl) goalInputEl.placeholder = tr('excursion.goal.placeholder', '输入本次外勤查阅或整理目标…');
      if (startBtn) startBtn.textContent = tr('excursion.start', '出发');
      if (stopBtn) stopBtn.textContent = tr('excursion.stop', '立刻收尾回来');
      if (handbackTitleEl) handbackTitleEl.textContent = tr('excursion.handback.title', '归来手记');
      if (openWbBtn) openWbBtn.textContent = tr('excursion.handback.openWb', '打开暂存目录');
      if (dismissHbBtn) dismissHbBtn.textContent = tr('excursion.handback.dismiss', '仅留档不打扰');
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
        const supported = st.supported === true;
        if (startBtn) startBtn.disabled = !supported || Boolean(st.active);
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
        setProgress({ stepCount, tokensUsed });
        renderHandback(st.pendingHandback || null);
        await refreshLogs();
      } catch {}
    }

    function handleEvent(ev) {
      if (!ev || typeof ev !== 'object') return;
      if (ev.type === 'excursion_started') {
        currentExcursionId = ev.excursionId || null;
        stepCount = 0;
        tokensUsed = 0;
        clearEl(stepsListEl);
        renderConfirm(null);
        if (startBtn) startBtn.disabled = true;
        if (stopBtn) stopBtn.classList.remove('hidden');
        if (statusTextEl) statusTextEl.textContent = tr('excursion.status.running', '外勤进行中…');
        setProgress({ stepCount: 0, tokensUsed: 0 });
      } else if (ev.type === 'excursion_step') {
        stepCount = Number.isFinite(ev.step) ? ev.step : (stepCount + 1);
        if (Number.isFinite(ev.tokensUsed)) tokensUsed = ev.tokensUsed;
        appendStep(ev);
        setProgress({ stepCount, tokensUsed });
      } else if (ev.type === 'awaiting_confirmation') {
        renderConfirm(ev);
      } else if (ev.type === 'excursion_completed') {
        renderConfirm(null);
        if (Number.isFinite(ev.stepCount)) stepCount = ev.stepCount;
        if (Number.isFinite(ev.tokensUsed)) tokensUsed = ev.tokensUsed;
        setProgress({ stepCount, tokensUsed });
        if (startBtn) startBtn.disabled = false;
        if (stopBtn) stopBtn.classList.add('hidden');
        if (statusTextEl) statusTextEl.textContent = tr('excursion.status.done', '外勤已收尾');
        if (ev.handback) renderHandback(ev.handback);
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

    if (stopBtn) {
      stopBtn.addEventListener('click', async () => {
        if (api && api.excursion && typeof api.excursion.stop === 'function') {
          await api.excursion.stop();
        }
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
    buildStepSummaryLine,
    createExcursionSidebarController
  };
});

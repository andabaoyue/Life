/**
 * ui-agent-confirm.js — D-3 第四道闸门的渲染层：用户确认卡片
 *
 * 设计原则（沿用 ui-chat-store 的分层）：**纯逻辑与 DOM 分离**。
 *   buildViewModel() 是纯函数，可被Node 单测直接验证，不需要浏览器。
 *   render() 只负责把 viewModel 写进 DOM。
 * 这样「卡片在什么情况下该出现」这条安全规则才能被门禁覆盖 ——
 * 写成 if/else 混在 DOM 操作里时，没法测。
 *
 * 🔴 头号不变式：**没有待确认提案时，卡片绝不出现在 DOM 里。**
 *   这不是审美问题：桌宠常驻桌面，一个凭空出现的确认框会被当成系统弹窗，
 *   久而久之用户会闭眼点【授权】—— 那这道闸门就白设了。
 *   所以 show() 只在有真实提案时把 hidden 摘掉，且卡片默认就是 hidden。
 *
 * 边界：本模块**不执行任何动作**，confirm 回调由外部注入（通常是 pet.js 接 window.deskpet.agent）。
 * 它连 IPC 都不碰 —— 渲染层只负责"把用户的点击如实上报"。
 */

/** 危险等级 → 展示用的严重度。渲染层不自己判断危险度，只映射主进程给的定级。 */
const DANGER_LABEL = {
  low: { key: 'agent.danger.low', fallback: '低风险' },
  medium: { key: 'agent.danger.medium', fallback: '中风险' },
  high: { key: 'agent.danger.high', fallback: '高风险' },
  unknown: { key: 'agent.danger.unknown', fallback: '未定级' },
};

/** 决策值。必须与 src/agent-confirmation.js 的 DECISIONS 逐字一致 —— 不同则后端会拒。 */
const DECISIONS = Object.freeze(['approved', 'rejected']);

/** scope 展示时截断：路径可能很长，全量渲染会把卡片撑破。 */
const SCOPE_MAX = 120;

function truncate(s, max) {
  const v = String(s === null || s === undefined ? '' : s);
  return v.length > max ? v.slice(0, max - 1) + '…' : v;
}

/**
 * 能力名的展示映射。刻意只认白名单里的几个 —— 未登记的能力名**原样显示**而不是
 * 美化成"友好名称"，因为未知能力名本身就值得用户警惕。
 */
function labelForCapability(capability) {
  const c = String(capability || '');
  const map = {
    'workspace.read': { key: 'agent.cap.read', fallback: '读取文件' },
    'workspace.write': { key: 'agent.cap.write', fallback: '写入文件' },
    'process.execute': { key: 'agent.cap.exec', fallback: '执行命令' },
    'network.request': { key: 'agent.cap.net', fallback: '网络请求（已封禁）' },
  };
  const hit = map[c];
  return hit ? { key: hit.key, fallback: hit.fallback } : { key: null, fallback: c || '(未指明能力)' };
}

/**
 * 文案取值：i18n 挂了就退回 fallback。
 * 🔴 为什么必须兜：t() 是从页面全局拿的引用，它抛错（表未加载/被打包裁剪/未来改签名）
 *   不该让**确认卡片整个炸掉** —— 那是安全闸门的UI，炸了等于闸门失效。
 *   界面上出现 fallback 文案远好过出现空白卡片或异常。
 */
function safeT(t) {
  if (typeof t !== 'function') return (k, f) => f;
  return (k, f) => {
    try {
      const v = t(k, f);
      return (v === undefined || v === null || v === '') ? f : v;
    } catch (e) {
      return f;
    }
  };
}

/**
 * 构造卡片的 view model。纯函数，无副作用。
 *
 * @param {object|null} proposal 提案快照（来自 agent:propose-action）
 * @param {object} opts
 * @param {function} opts.t            i18n 取值函数（可传 null → 全部走 fallback）
 * @param {object}  opts.budget        ExecutionBudget.state()
 * @returns {object} viewModel
 */
function buildViewModel(proposal, opts = {}) {
  const t = safeT(opts.t);

  // 🔴 不变式 1：没有提案就没有卡片。
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) {
    return { visible: false, reason: 'NO_PROPOSAL' };
  }
  const capability = String(proposal.capability || '');
  if (!capability) return { visible: false, reason: 'NO_CAPABILITY' };

  const proposalId = String(proposal.id || '');
  if (!proposalId) return { visible: false, reason: 'NO_PROPOSAL_ID' };

  const budget = opts.budget && typeof opts.budget === 'object' ? opts.budget : {};
  // 熔断是终态：预算耗尽时不该再展示可点的确认卡片 —— 点了也会被主进程拒，
  // 只会让用户以为自己点成功了。所以这里直接把卡片置为不可操作。
  const tripped = budget.tripped === true;
  const reason = String(budget.tripReason || '');

  const capLabel = labelForCapability(capability);
  const danger = DANGER_LABEL[String(opts.dangerLevel || 'unknown')] || DANGER_LABEL.unknown;

  // 🔴 v2.2.3-c（批 2）：恒显示触发来源标签，杜绝「不显示标签 = 安全」的视觉后门
  const tp = (proposal.turnProvenance && typeof proposal.turnProvenance === 'object' && !Array.isArray(proposal.turnProvenance))
    ? proposal.turnProvenance
    : null;
  let triggerLabel;
  if (!tp || tp.failClosed === true) {
    triggerLabel = t('agent.trigger.untrusted', '触发来源未核验');
  } else if (tp.visitorTriggered === true) {
    const cleanName = typeof tp.visitorName === 'string' ? tp.visitorName.trim() : '';
    triggerLabel = cleanName
      ? t('agent.trigger.visitor', '由访客「{name}」触发').replace('{name}', () => cleanName)
      : t('agent.trigger.visitorUnknown', '由外部访客触发');
  } else if (
    tp.ownerDirect === true
    && tp.visitorTriggered === false
    && tp.failClosed === false
    && typeof tp.untrustedObservation === 'boolean'
  ) {
    triggerLabel = t('agent.trigger.owner', '由你本人发起');
  } else if (
    tp.ownerDirect === false
    && tp.visitorTriggered === false
    && tp.failClosed === false
    && typeof tp.untrustedObservation === 'boolean'
  ) {
    triggerLabel = t('agent.trigger.subject', '由初澜自主发起');
  } else {
    triggerLabel = t('agent.trigger.untrusted', '触发来源未核验');
  }
  const warnUntrusted = Boolean(tp && tp.untrustedObservation === true);
  const untrustedLabel = warnUntrusted
    ? t('agent.warn.untrusted', '⚠️ 本动作依据来自未核验的外部观测')
    : '';

  return {
    visible: true,
    proposalId,
    capability,
    capabilityLabel: capLabel.key ? t(capLabel.key, capLabel.fallback) : capLabel.fallback,
    capabilityLabelKey: capLabel.key,
    dangerLevel: String(opts.dangerLevel || 'unknown'),
    dangerLabel: t(danger.key, danger.fallback),
    dangerLabelKey: danger.key,
    // 高风险必须显式警示，不能只靠一个小标签。
    warnHighRisk: String(opts.dangerLevel) === 'high',
    triggerLabel,
    warnUntrusted,
    untrustedLabel,
    scope: truncate(proposal.scope, SCOPE_MAX),
    scopeTruncated: String(proposal.scope || '').length > SCOPE_MAX,
    reason: truncate(proposal.reason || t('agent.reason.empty', '（未说明理由）'), 200),
    // 🔴 UX-SEC-01：沙盒覆写风险提示
    isOverwrite: Boolean(proposal.isOverwrite),
    warnOverwrite: Boolean(proposal.isOverwrite) && capability === 'workspace.write',
    overwriteLabel: Boolean(proposal.isOverwrite) && capability === 'workspace.write'
      ? t('agent.warn.overwrite', '⚠️ 将覆盖沙盒内已存在的同名文件')
      : '',
    // 🔴 SEC-01：内容哈希与只读预览元数据
    contentHash: proposal.contentHash ? String(proposal.contentHash) : null,
    contentBytes: Number.isFinite(proposal.contentBytes) ? proposal.contentBytes : null,
    contentPreview: typeof proposal.contentPreview === 'string' ? proposal.contentPreview : null,
    isTruncated: Boolean(proposal.isTruncated),
    budget: {
      tripped,
      tripReason: reason,
      tripLabel: tripped ? t('agent.budget.tripped', '执行预算已耗尽，无法执行任何动作') : '',
      remainingActions: Number.isFinite(budget.remainingActions) ? budget.remainingActions : null,
    },
    actions: tripped
      // 熔断时**不给可点的按钮** —— 给一个必然失败的按钮是在骗用户。
      ? []
      : [
        { decision: 'approved', label: t('agent.action.approve', '授权'), primary: true },
        { decision: 'rejected', label: t('agent.action.reject', '拒绝'), primary: false },
      ],
  };
}

/**
 * 绑定到 DOM。返回一个小控制器，供外部 show/hide。
 *
 * @param {object} el   卡片根元素
 * @param {function} onDecision (decision, proposalId) => void|Promise
 * @param {function} t     i18n
 */
function bind(el, onDecision, t, bindOpts = {}) {
  if (!el) return { show() { return false; }, hide() {}, isVisible() { return false; } };

  // 🔴 t 可能不传（调用方疏忽、测试替身、单测里只想验 DOM 行为）。
  //   buildViewModel 内部已做safeT 兜底，但 show() 自己也在用 t ——
  //   漏掉这一处就会「t is not a function」直接崩掉整个卡片。
  //   安全红线不该依赖调用方自觉。
  const tr = safeT(t);

  let current = null;          // 当前展示的 viewModel
  let busy = false;            // 决策上报中：防连点导致重复确认
  let fetchingContent = false; // 正在拉取完整正文中

  const expandBtn = el.querySelector('[data-agent-action="expand-content"]');
  const fullBox = el.querySelector('[data-agent-box="content-full"]');
  const fullTextEl = el.querySelector('[data-agent-field="content-full"]');
  const metaRow = el.querySelector('.ac-meta-row');
  const previewBox = el.querySelector('.ac-content-preview-box');
  const warnUntrustedEl = el.querySelector('[data-agent-field="warn-untrusted"]');

  function resetContentDrawer() {
    fetchingContent = false;
    if (fullBox) fullBox.classList.add('hidden');
    if (fullTextEl) fullTextEl.textContent = '';
    if (expandBtn) {
      expandBtn.classList.add('hidden');
      expandBtn.disabled = false;
      expandBtn.textContent = tr('agent.content.expand', '查看完整正文');
    }
    if (warnUntrustedEl) {
      warnUntrustedEl.textContent = '';
      warnUntrustedEl.classList.add('hidden');
    }
  }

  /* 🔴 2026-12-01 审计 B6（P1）：卡片显隐必须能通知宿主，否则窗口停在 256×320 裁切正文。
   *
   * ## 原来的 bug（已复现）
   *   本模块只管把 `#agentConfirm` 的 hidden 摘掉/挂上，**对外零通知**。
   *   pet.js 那边负责「有浮层就扩窗、就暂停运动」（syncPanelViewport / syncMotionPriority），
   *   但它的调用点全挂在设置/衣橱/观测面板的开关上 —— 确认卡片亮起时两个都没被调。
   *   结果是：未打开任何面板时弹卡，窗口仍是桌宠基准尺寸，卡片正文被裁掉；
   *   而桌宠在用户审阅授权的这段时间里继续满桌面游走。
   *
   * ## 为什么用回调而不是让本模块直接去调那两个函数
   *   本模块的契约是「渲染一张卡」，它不该知道窗口、更不该知道运动优先级
   *   （与队列放在 pet.js 而不是这里同一条理由，见 pet.js 的 D-27 注释）。
   *   所以只暴露一个"我显隐了"的信号，怎么反应由宿主决定。
   */
  const notifyVisibility = (visible) => {
    if (!bindOpts || typeof bindOpts.onVisibilityChange !== 'function') return;
    try { bindOpts.onVisibilityChange(visible); } catch { /* 宿主侧异常绝不影响卡片本身 */ }
  };

  function hide() {
    const wasVisible = !!current;
    current = null;
    resetContentDrawer();
    el.classList.add('hidden');
    el.setAttribute('aria-hidden', 'true');
    if (typeof el.setAttribute === 'function') el.setAttribute('data-danger-level', 'unknown');
    if (wasVisible) notifyVisibility(false);
  }

  // 🔴 SEC-01：展开按钮单次绑定（纯 textContent 渲染防 XSS，带加载态与错误回退）
  if (expandBtn) {
    expandBtn.addEventListener('click', async () => {
      if (!current || !current.proposalId || fetchingContent) return;
      const reqProposalId = current.proposalId;
      fetchingContent = true;
      expandBtn.disabled = true;
      expandBtn.textContent = tr('agent.content.loading', '正在获取完整正文…');
      try {
        const fetchFn = (typeof current._onFetchContent === 'function')
          ? current._onFetchContent
          : ((bindOpts && typeof bindOpts.onFetchContent === 'function')
            ? bindOpts.onFetchContent
            : ((typeof window !== 'undefined' && window.deskpet && window.deskpet.agent && typeof window.deskpet.agent.getProposalContent === 'function')
              ? (id) => window.deskpet.agent.getProposalContent(id)
              : null));
        if (typeof fetchFn !== 'function') throw new Error('NO_FETCH_HANDLER');
        const res = await fetchFn(reqProposalId);
        // P1-16：等待期间用户切换/关闭了卡片则丢弃过期正文，防止 TOCTOU 错位渲染到新提案上
        if (!current || current.proposalId !== reqProposalId) return;
        let text = null;
        if (typeof res === 'string') {
          text = res;
        } else if (res && res.ok && typeof res.content === 'string') {
          text = res.content;
        } else {
          throw new Error((res && res.error) || 'FETCH_FAILED');
        }
        // 🔴 纯 textContent 渲染，严禁 innerHTML 解释（防 XSS 注入）
        if (fullTextEl && fullBox) {
          fullTextEl.textContent = text;
          fullBox.classList.remove('hidden');
        }
        expandBtn.classList.add('hidden');
      } catch (err) {
        if (!current || current.proposalId !== reqProposalId) return;
        if (fullTextEl && fullBox) {
          fullTextEl.textContent = tr('agent.content.fetch_error', '（无法加载完整正文，请谨慎授权）');
          fullBox.classList.remove('hidden');
        }
        expandBtn.disabled = false;
        expandBtn.textContent = tr('agent.content.retry_fetch', '重新获取正文');
      } finally {
        fetchingContent = false;
      }
    });
  }

  function show(proposal, opts = {}) {
    const vm = buildViewModel(proposal, Object.assign({ t: tr }, opts));
    if (!vm.visible) { hide(); return false; }
    current = vm;
    current._onFetchContent = (opts && typeof opts.onFetchContent === 'function') ? opts.onFetchContent : null;

    resetContentDrawer();

    const set = (sel, text) => {
      const n = el.querySelector(sel);
      if (n) n.textContent = text;
    };
    set('[data-agent-field="capability"]', vm.capabilityLabel);
    set('[data-agent-field="danger"]', vm.dangerLabel);
    const dangerLevelAttr = (vm.dangerLevel === 'low' || vm.dangerLevel === 'medium' || vm.dangerLevel === 'high')
      ? vm.dangerLevel
      : 'unknown';
    if (typeof el.setAttribute === 'function') el.setAttribute('data-danger-level', dangerLevelAttr);
    const dangerEl = el.querySelector('[data-agent-field="danger"]');
    if (dangerEl && typeof dangerEl.setAttribute === 'function') dangerEl.setAttribute('data-danger-level', dangerLevelAttr);
    set('[data-agent-field="trigger"]', vm.triggerLabel);
    set('[data-agent-field="scope"]', vm.scope);
    set('[data-agent-field="reason"]', vm.reason);
    set('[data-agent-field="budget"]',
      vm.budget.tripped
        ? vm.budget.tripLabel
        : (typeof vm.budget.remainingActions === 'number'
          ? tr('agent.budget.remaining', '剩余可用动作：') + vm.budget.remainingActions
          : ''));
    let warnText = '';
    if (vm.warnOverwrite) {
      warnText = vm.overwriteLabel || tr('agent.warn.overwrite', '⚠️ 将覆盖沙盒内已存在的同名文件');
    }
    if (vm.warnHighRisk) {
      const hrText = tr('agent.warn.highRisk', '这是高风险操作，请确认你要改动的确实是这个目标。');
      warnText = warnText ? `${warnText} ${hrText}` : hrText;
    }
    set('[data-agent-field="warn"]', warnText);
    if (warnUntrustedEl) {
      warnUntrustedEl.textContent = vm.untrustedLabel || '';
      if (vm.warnUntrusted && vm.untrustedLabel) warnUntrustedEl.classList.remove('hidden');
      else warnUntrustedEl.classList.add('hidden');
    }
    // 🔴 SEC-01：安全渲染内容元数据（纯 textContent，严禁 innerHTML 解释）
    set('[data-agent-field="content-preview"]', vm.contentPreview || '');
    set('[data-agent-field="content-hash"]', vm.contentHash ? `SHA-256: ${vm.contentHash.slice(0, 16)}…` : '');
    set('[data-agent-field="content-bytes"]', Number.isFinite(vm.contentBytes) ? `${vm.contentBytes} B` : '');
    set('[data-agent-field="content-truncated"]',
      vm.isTruncated ? tr('agent.content.truncated', '（内容较长，已截断显示前 300 字符）') : '');

    const hasContent = Boolean(vm.contentHash || vm.contentBytes !== null || vm.contentPreview);
    if (metaRow) {
      if (hasContent) metaRow.classList.remove('hidden'); else metaRow.classList.add('hidden');
    }
    if (previewBox) {
      if (hasContent) previewBox.classList.remove('hidden'); else previewBox.classList.add('hidden');
    }
    if (expandBtn) {
      if (vm.isTruncated) {
        expandBtn.classList.remove('hidden');
        expandBtn.disabled = false;
        expandBtn.textContent = tr('agent.content.expand', '查看完整正文');
      } else {
        expandBtn.classList.add('hidden');
      }
    }
    const setById = (id, key, fallback) => {
      const n = el.querySelector('#' + id);
      if (n) n.textContent = tr(key, fallback);
    };
    setById('acLabelTrigger', 'agent.label.trigger', '触发');
    setById('acLabelScope', 'agent.label.scope', '目标');
    setById('acLabelReason', 'agent.label.reason', '理由');
    setById('acLabelBudget', 'agent.label.budget', '预算');
    if (typeof el.querySelectorAll === 'function' && !el.querySelector('#acLabelScope')) {
      const keys = el.querySelectorAll('.ac-key');
      if (keys && keys.length >= 4) {
        keys[0].textContent = tr('agent.label.trigger', '触发');
        keys[1].textContent = tr('agent.label.scope', '目标');
        keys[2].textContent = tr('agent.label.reason', '理由');
        keys[3].textContent = tr('agent.label.budget', '预算');
      } else if (keys && keys.length >= 3) {
        keys[0].textContent = tr('agent.label.scope', '目标');
        keys[1].textContent = tr('agent.label.reason', '理由');
        keys[2].textContent = tr('agent.label.budget', '预算');
      }
    }

    // 按钮按 vm.actions 动态生成 —— 熔断时 actions 为空，卡片就只有说明没有按钮。
    const box = el.querySelector('[data-agent-actions]');
    if (box) {
      box.textContent = '';
      for (const a of vm.actions) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'agent-btn' + (a.primary ? ' agent-btn-primary' : '');
        b.textContent = a.label;
        b.addEventListener('click', async () => {
          // 🔴 反例防线：连点防护。重复确认会被主进程当重放拒掉，
          //   但那时用户看到的是"点了没反应"，体验比直接禁用更糟。
          if (busy || !current) return;
          busy = true;
          el.classList.add('agent-busy');
          try {
            if (typeof onDecision === 'function') await onDecision(a.decision, current.proposalId);
          } finally {
            busy = false;
            el.classList.remove('agent-busy');
            // 决策已上报，卡片完成使命 —— 留着会让用户以为还能再点。
            hide();
          }
        });
        box.appendChild(b);
      }
    }

    el.classList.remove('hidden');
    el.setAttribute('aria-hidden', 'false');
    // 🔴 审计 B6：卡片真的亮了才通知（`vm.visible === false` 的早退分支不会走到这里）。
    notifyVisibility(true);
    return true;
  }

  return { show, hide, isVisible: () => !!current };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { buildViewModel, bind, DANGER_LABEL, DECISIONS, SCOPE_MAX, safeT };
}

/* 浏览器侧挂全局：与 ui-i18n.js / ui-chat-render.js / ui-outfit-complete.js 同范式
   （顶层 function 声明即全局，不额外挂 window.AgentConfirm，避免与 module 导出两套出处）。 */
if (typeof window !== 'undefined') {
  window.AgentConfirm = { buildViewModel, bind, DANGER_LABEL, DECISIONS, SCOPE_MAX, safeT };
}

(() => {
  const PANEL_SECTIONS = ['conn', 'memory', 'tickets', 'voice', 'timezone', 'danger'];
  const STT_PRESETS = {
    siliconflow: {
      endpoint: 'https://api.siliconflow.cn/v1/audio/transcriptions',
      model: 'FunAudioLLM/SenseVoiceSmall'
    },
    groq: {
      endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
      model: 'whisper-large-v3-turbo'
    },
    openai: {
      endpoint: 'https://api.openai.com/v1/audio/transcriptions',
      model: 'whisper-1'
    },
    local: {
      endpoint: 'http://127.0.0.1:8080/v1/audio/transcriptions',
      model: 'whisper-1'
    }
  };
  const TTS_PRESETS = {
    bailian: {
      provider: 'bailian',
      mode: 'cloud',
      endpoint: 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer',
      model: 'cosyvoice-v3.5-plus',
      voice: ''
    },
    siliconflow: {
      provider: 'openai',
      mode: 'cloud',
      endpoint: 'https://api.siliconflow.cn/v1/audio/speech',
      model: 'FunAudioLLM/CosyVoice2-0.5B',
      voice: 'FunAudioLLM/CosyVoice2-0.5B:alex'
    },
    openai: {
      provider: 'openai',
      mode: 'cloud',
      endpoint: 'https://api.openai.com/v1/audio/speech',
      model: 'tts-1',
      voice: 'alloy'
    },
    'local-kokoro': {
      provider: 'openai',
      mode: 'local',
      endpoint: 'http://127.0.0.1:8880/v1/audio/speech',
      model: 'kokoro',
      voice: 'zf_xiaobei'
    },
    'local-gptsovits': {
      provider: 'openai',
      mode: 'local',
      endpoint: 'http://127.0.0.1:9880/v1/audio/speech',
      model: 'gpt-sovits',
      voice: ''
    },
    'local-cosyvoice': {
      provider: 'openai',
      mode: 'local',
      endpoint: 'http://127.0.0.1:50000/v1/audio/speech',
      model: 'cosyvoice',
      voice: ''
    }
  };

  /**
   * 设置面板控制器：连接管理、STT 语音设置、长期记忆/未完事项/梦境展示、
   * 声明式机制遥测渲染、时空罗盘与双语 i18n 渲染、危险区三次保险确认。
   */
  function initSettings(ctx) {
    const {
      panel, api, t, setLocale, getTimezone, formatDisplayTime,
      getPreset, detectProviderByKey,
      say, closeOtherOverlays, syncMotionPriority, syncPanelViewport,
      updateMenuI18n, getRefreshWardrobe
    } = ctx;

    const langSelect = document.getElementById('langSelect');
    const tzNote = document.getElementById('tzNote');
    const i18nTitle = document.getElementById('i18nTitle');
    const langLabel = document.getElementById('langLabel');
    const tzLabel = document.getElementById('tzLabel');
    const expandedObsGroups = new Set();
    let compassBirthAt = null;
    let connItems = [];
    let connSelectedId = null;
    let connActiveId = null;
    let pendingDetect = null;
    let pendingQuickDetect = null;
    let currentTtsProvider = 'openai';

    function formatObsValue(value, dash) {
      if (value === null || value === undefined) return dash;
      if (typeof value === 'boolean') return value ? t('obs.yes', '是') : t('obs.no', '否');
      if (typeof value === 'number') {
        if (!Number.isFinite(value)) return dash;
        return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
      }
      if (typeof value === 'string') return value || dash;
      if (Array.isArray(value)) return value.length ? value.join(', ') : dash;
      if (typeof value === 'object') {
        const parts = [];
        for (const k of Object.keys(value)) {
          const v = value[k];
          if (v === null || v === undefined) parts.push(k + '=' + dash);
          else if (typeof v === 'object') {
            if (Array.isArray(v)) parts.push(k + '=[' + v.length + ']');
            else {
              const sub = Object.keys(v).map((sk) => sk + ':' + ((v[sk] === null || v[sk] === undefined) ? dash : v[sk])).join(', ');
              parts.push(k + '={' + (sub || dash) + '}');
            }
          } else parts.push(k + '=' + v);
        }
        return parts.length ? parts.join(' · ') : dash;
      }
      return dash;
    }

    function formatObsRangeLabel(item) {
      if (item && Array.isArray(item.range) && item.range.length === 2) {
        const [lo, hi] = item.range;
        if (lo === 0 && hi === 1) return '0%–100%';
        return `${lo}..${hi}`;
      }
      return (item && item.unit) ? String(item.unit) : '';
    }

    function formatObsFieldDisplay(key, v, dash) {
      if (v === null || v === undefined) return { text: dash, kind: 'null' };
      if (typeof v === 'boolean') {
        const tone = v
          ? (key === 'tripped' ? 'danger' : (key === 'probeInFlight' ? 'warn' : 'info'))
          : 'muted';
        return { text: v ? t('obs.yes', '是') : t('obs.no', '否'), kind: 'pill', tone };
      }
      if (typeof v === 'number') {
        if (!Number.isFinite(v)) return { text: dash, kind: 'null' };
        if (key === 'confidence' || key === 'revisionPressure' || key === 'promiseFidelity'
          || key === 'closureRatio' || key === 'plasticityMultiplier'
          || key === 'expectationFulfillRate' || key === 'selfNoteEngraveRate') {
          const pct = (v * 100).toFixed(1).replace(/\.0$/, '');
          return { text: pct + '%', kind: 'num' };
        }
        if (key === 'cooldownUntil' && v > 1e12 && typeof formatDisplayTime === 'function') {
          return { text: formatDisplayTime(v) || String(v), kind: 'time' };
        }
        if (key === 'bias') {
          return { text: Number(v.toFixed(2)) + 'x', kind: 'num' };
        }
        return { text: Number.isInteger(v) ? String(v) : String(Number(v.toFixed(2))), kind: 'num' };
      }
      if (typeof v === 'string') {
        if (!v) return { text: dash, kind: 'null' };
        if (key === 'state') {
          const upper = v.toUpperCase();
          const tone = upper === 'CLOSED' ? 'ok' : (upper === 'OPEN' ? 'danger' : 'warn');
          return { text: t('obs.state.' + upper, v), kind: 'pill', tone };
        }
        return { text: v, kind: 'text' };
      }
      if (Array.isArray(v)) return { text: v.length ? v.join(', ') : dash, kind: v.length ? 'text' : 'null' };
      return { text: dash, kind: 'null' };
    }

    function resolveObsMeter(key, v, item, rootVal) {
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
      if (key === 'dims' || key === 'min' || key === 'max' || key === 'windowNo' || key === 'archiveSeq' || key === 'cooldownUntil'
        || key === 'completedWindows' || key === 'verified' || key === 'rejected' || key === 'sampleSize') {
        return null;
      }
      if (item && Array.isArray(item.range) && item.range.length === 2) {
        const [lo, hi] = item.range;
        if (hi <= lo) return null;
        if (lo < 0 && hi > 0) {
          const maxAbs = Math.max(Math.abs(lo), Math.abs(hi));
          const pct = Math.min(50, (Math.abs(v) / maxAbs) * 50);
          return { mode: 'bipolar', neg: v < 0, pct };
        }
        if (lo === 0.5 && hi === 1.5 && key === 'bias') {
          const diff = v - 1.0;
          const pct = Math.min(50, (Math.abs(diff) / 0.5) * 50);
          return { mode: 'bipolar', neg: diff < 0, pct };
        }
        const pct = Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100));
        const warn = (key === 'restPressure' || key === 'cognitiveLoadProxy' || key === 'revisionPressure') && pct >= 70;
        return { mode: 'linear', pct, tone: warn ? 'warn' : 'ok' };
      }
      if (key === 'promiseFidelity') {
        const pct = Math.max(0, Math.min(100, v * 100));
        return { mode: 'linear', pct, tone: pct < 50 ? 'warn' : 'ok' };
      }
      if (rootVal && typeof rootVal === 'object') {
        if ((key === 'runtimeCached' || key === 'count') && Number.isFinite(rootVal.capacity) && rootVal.capacity > 0) {
          const pct = Math.max(0, Math.min(100, (v / rootVal.capacity) * 100));
          return { mode: 'linear', pct, tone: pct >= 85 ? 'warn' : 'ok' };
        }
        if ((key === 'ACTIVE' || key === 'FADING' || key === 'DORMANT') && Number.isFinite(rootVal.total) && rootVal.total > 0) {
          const pct = Math.max(0, Math.min(100, (v / rootVal.total) * 100));
          return { mode: 'linear', pct, tone: key === 'DORMANT' ? 'muted' : 'ok' };
        }
        if (key === 'actions' && Number.isFinite(rootVal.remainingActions) && (v + rootVal.remainingActions) > 0) {
          const pct = Math.max(0, Math.min(100, (v / (v + rootVal.remainingActions)) * 100));
          return { mode: 'linear', pct, tone: pct >= 80 ? 'warn' : 'ok' };
        }
        if (key === 'writes' && Number.isFinite(rootVal.remainingWrites) && (v + rootVal.remainingWrites) > 0) {
          const pct = Math.max(0, Math.min(100, (v / (v + rootVal.remainingWrites)) * 100));
          return { mode: 'linear', pct, tone: pct >= 80 ? 'warn' : 'ok' };
        }
      }
      return null;
    }

    function appendObsKvTile(gridEl, fieldKey, rawVal, item, rootVal, dash, isSub) {
      const tile = document.createElement('div');
      tile.className = 'obs-kv' + (isSub ? ' obs-kv-sub' : '');

      const kEl = document.createElement('span');
      kEl.className = 'obs-k';
      kEl.textContent = t('obs.field.' + fieldKey, fieldKey);
      kEl.title = fieldKey;

      const vEl = document.createElement('span');
      const fmt = formatObsFieldDisplay(fieldKey, rawVal, dash);
      vEl.className = 'obs-v';
      if (fmt.kind === 'pill') {
        const pill = document.createElement('span');
        pill.className = 'obs-pill is-' + (fmt.tone || 'muted');
        pill.textContent = fmt.text;
        vEl.appendChild(pill);
      } else {
        if (fmt.kind === 'null') vEl.classList.add('is-null');
        else if (fmt.kind === 'time') vEl.classList.add('is-time');
        vEl.textContent = fmt.text;
      }

      tile.append(kEl, vEl);

      const meterSpec = resolveObsMeter(fieldKey, rawVal, item, rootVal);
      if (meterSpec) {
        const meter = document.createElement('div');
        meter.className = 'obs-meter';
        const fill = document.createElement('div');
        if (meterSpec.mode === 'bipolar') {
          const mid = document.createElement('div');
          mid.className = 'obs-meter-mid';
          fill.className = 'obs-meter-fill ' + (meterSpec.neg ? 'neg' : 'pos');
          fill.style.left = meterSpec.neg ? (50 - meterSpec.pct) + '%' : '50%';
          fill.style.width = meterSpec.pct + '%';
          meter.append(mid, fill);
        } else {
          fill.className = 'obs-meter-fill linear is-' + (meterSpec.tone || 'ok');
          fill.style.width = meterSpec.pct + '%';
          meter.appendChild(fill);
        }
        tile.appendChild(meter);
      }

      gridEl.appendChild(tile);
    }

    function appendObsValueContent(valEl, item, dash) {
      const value = item ? item.value : null;
      if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
        const scalar = document.createElement('span');
        scalar.className = 'obs-scalar' + ((value === null || value === undefined) ? ' is-null' : '');
        scalar.textContent = formatObsValue(value, dash);
        valEl.appendChild(scalar);
        return;
      }

      const grid = document.createElement('div');
      grid.className = 'obs-kv-grid';
      const keys = Object.keys(value);
      if (!keys.length) {
        const scalar = document.createElement('span');
        scalar.className = 'obs-scalar is-null';
        scalar.textContent = dash;
        valEl.appendChild(scalar);
        return;
      }

      for (const k of keys) {
        const v = value[k];
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          const subKeys = Object.keys(v);
          if (!subKeys.length) {
            appendObsKvTile(grid, k, null, item, value, dash, true);
          } else {
            for (const sk of subKeys) {
              appendObsKvTile(grid, sk, v[sk], item, value, dash, true);
            }
          }
        } else {
          appendObsKvTile(grid, k, v, item, value, dash, false);
        }
      }
      valEl.appendChild(grid);
    }

    function syncObsToggleAllBtn() {
      const btn = document.getElementById('rObsToggleAllBtn');
      if (!btn) return;
      if (!btn.dataset.obsToggleBound) {
        btn.dataset.obsToggleBound = '1';
        btn.addEventListener('click', () => {
          const box = document.getElementById('rObsGroups');
          if (!box) return;
          const bodies = [...box.querySelectorAll('.obs-group-body')];
          if (!bodies.length) return;
          const anyCollapsed = bodies.some((b) => b.classList.contains('hidden'));
          for (const body of bodies) {
            const gName = body.dataset.obsGroup;
            const head = body.parentElement ? body.parentElement.querySelector('[data-obs-group-toggle]') : null;
            body.classList.toggle('hidden', !anyCollapsed);
            if (head) {
              head.classList.toggle('collapsed', !anyCollapsed);
              head.setAttribute('aria-expanded', anyCollapsed ? 'true' : 'false');
            }
            if (gName) {
              if (anyCollapsed) expandedObsGroups.add(gName);
              else expandedObsGroups.delete(gName);
            }
          }
          syncObsToggleAllBtn();
        });
      }
      const box = document.getElementById('rObsGroups');
      const bodies = box ? [...box.querySelectorAll('.obs-group-body')] : [];
      const allOpen = bodies.length > 0 && bodies.every((b) => !b.classList.contains('hidden'));
      btn.textContent = allOpen ? t('research.obs.collapseAll', '收起全部') : t('research.obs.expandAll', '展开全部');
    }

    function renderObsGroups(obs) {
      const box = document.getElementById('rObsGroups');
      if (!box) return;
      box.textContent = '';

      const dash = t('obs.dash', '—');
      const tsEl = document.getElementById('rObsTimestamp');
      if (tsEl) {
        if (obs && Number.isFinite(obs.generatedAt) && typeof formatDisplayTime === 'function') {
          tsEl.textContent = t('research.obs.updatedAt', '采集于 {time}', { time: formatDisplayTime(obs.generatedAt) });
          tsEl.classList.remove('hidden');
        } else {
          tsEl.textContent = '';
          tsEl.classList.add('hidden');
        }
      }

      if (!obs || !obs.groups || typeof obs.groups !== 'object') {
        const row = document.createElement('div');
        row.className = 'r-table-container';
        row.textContent = dash;
        box.appendChild(row);
        syncObsToggleAllBtn();
        return;
      }

      const groupLabel = (g) => t('obs.group.' + g, g);
      const order = Array.isArray(obs.order) && obs.order.length ? obs.order : Object.keys(obs.groups);

      for (const g of order) {
        const items = obs.groups[g];
        if (!Array.isArray(items) || !items.length) continue;

        const isExpanded = expandedObsGroups.has(g);
        const wrap = document.createElement('div');
        wrap.className = 'r-table-container obs-group';

        const head = document.createElement('button');
        head.type = 'button';
        head.className = 'obs-group-head' + (isExpanded ? '' : ' collapsed');
        head.dataset.obsGroupToggle = g;
        head.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');

        const titleWrap = document.createElement('span');
        titleWrap.className = 'obs-group-title';
        const caret = document.createElement('span');
        caret.className = 'obs-group-caret';
        caret.textContent = '▾';
        const titleTxt = document.createElement('span');
        titleTxt.textContent = groupLabel(g);
        titleWrap.append(caret, titleTxt);

        const count = document.createElement('span');
        count.className = 'obs-group-count';
        count.textContent = t('obs.groupCount', '{n} 项', { n: items.length });

        head.append(titleWrap, count);

        const body = document.createElement('div');
        body.className = isExpanded ? 'r-table-container obs-group-body' : 'r-table-container obs-group-body hidden';
        body.dataset.obsGroup = g;

        for (const item of items) {
          const row = document.createElement('div');
          row.className = 'r-table-row obs-row';
          row.dataset.obsId = item.id;

          const top = document.createElement('div');
          top.className = 'obs-row-top';

          const kEl = document.createElement('span');
          kEl.className = 'obs-label';
          kEl.textContent = t(item.labelKey, item.id);
          top.appendChild(kEl);

          const rangeTxt = formatObsRangeLabel(item);
          if (rangeTxt) {
            const rangeEl = document.createElement('span');
            rangeEl.className = 'obs-range-chip';
            rangeEl.textContent = rangeTxt;
            top.appendChild(rangeEl);
          }

          const vEl = document.createElement('div');
          vEl.className = 'obs-value';
          appendObsValueContent(vEl, item, dash);

          row.append(top, vEl);
          body.appendChild(row);
        }

        wrap.append(head, body);
        box.appendChild(wrap);
      }

      if (!box.dataset.obsDelegate) {
        box.dataset.obsDelegate = '1';
        box.addEventListener('click', (ev) => {
          const head = ev.target && ev.target.closest
            ? ev.target.closest('[data-obs-group-toggle]') : null;
          if (!head || !box.contains(head)) return;
          const gName = head.dataset.obsGroupToggle;
          const wrap = head.parentElement;
          const body = wrap ? wrap.querySelector('.obs-group-body') : null;
          if (!body) return;
          const collapsed = body.classList.toggle('hidden');
          head.classList.toggle('collapsed', collapsed);
          head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
          if (gName) {
            if (collapsed) expandedObsGroups.delete(gName);
            else expandedObsGroups.add(gName);
          }
          syncObsToggleAllBtn();
        });
      }

      syncObsToggleAllBtn();
    }

    async function refreshLifeMechanisms() {
      if (!api || !api.lifeMechanisms) return;
      try {
        const r = await api.lifeMechanisms();
        if (!r || !r.ok) return;
        const lx = document.getElementById('rLexiconList');
        if (lx) {
          lx.textContent = '';
          (r.lexicon || []).forEach((x) => {
            const row = document.createElement('div');
            row.className = 'r-table-row r-ledger-item';

            const head = document.createElement('div');
            head.className = 'r-ledger-head';

            const left = document.createElement('div');
            left.className = 'r-ledger-left';
            const stKey = String(x.status || 'ACTIVE').toUpperCase();
            const badge = document.createElement('span');
            badge.className = 'r-badge ' + (stKey === 'ACTIVE' ? 'badge-active' : 'badge-dormant');
            badge.textContent = t('research.lexicon.status.' + stKey, String(x.status || stKey));
            const word = document.createElement('span');
            word.className = 'r-ledger-word';
            word.textContent = x.word || t('obs.dash', '—');
            left.append(badge, word);
            if (x.kind) {
              const kind = document.createElement('span');
              kind.className = 'r-chip-muted';
              kind.textContent = t('research.lexicon.kind.' + x.kind, String(x.kind));
              left.appendChild(kind);
            }

            const citeWrap = document.createElement('div');
            citeWrap.className = 'r-ledger-cite';
            const isReused = Number(x.weight) > 1
              || (Number.isFinite(Number(x.lastUsedWindow)) && Number.isFinite(Number(x.windowNo)) && Number(x.lastUsedWindow) > Number(x.windowNo));
            if (isReused) {
              const reused = document.createElement('span');
              reused.className = 'r-chip-muted';
              reused.textContent = (Number.isFinite(Number(x.lastUsedWindow)) && Number.isFinite(Number(x.windowNo)) && Number(x.lastUsedWindow) > Number(x.windowNo))
                ? t('research.lexicon.reusedWinBadge', '已复用 · #{w}', { w: x.lastUsedWindow })
                : t('research.lexicon.reusedBadge', '已复用');
              citeWrap.appendChild(reused);
            }
            const cite = document.createElement('span');
            cite.className = 'r-chip-cite';
            cite.textContent = t('research.lexicon.citeChip', '引证 {id}', { id: x.messageId || '—' });
            citeWrap.appendChild(cite);

            head.append(left, citeWrap);
            row.appendChild(head);
            if (x.gloss) {
              const sub = document.createElement('div');
              sub.className = 'r-ledger-sub';
              sub.textContent = x.gloss;
              row.appendChild(sub);
            }
            lx.appendChild(row);
          });
          if (!lx.children.length) lx.textContent = t('research.lexicon.empty', '（暂无 —— 词汇表零先验，等她自己长词）');
        }
        const ex = document.getElementById('rExpectList');
        if (ex) {
          ex.textContent = '';
          (r.expectations || []).forEach((x) => {
            const row = document.createElement('div');
            row.className = 'r-table-row r-ledger-item';

            const head = document.createElement('div');
            head.className = 'r-ledger-head';

            const left = document.createElement('div');
            left.className = 'r-ledger-left';
            const stLower = String(x.status || 'open').toLowerCase();
            const badgeCls = stLower === 'fulfilled' ? 'badge-certified'
              : (stLower === 'broken' ? 'badge-rejected' : (stLower === 'open' ? 'badge-open' : 'badge-dormant'));
            const badge = document.createElement('span');
            badge.className = 'r-badge ' + badgeCls;
            badge.textContent = t('research.expect.status.' + stLower, String(x.status || stLower));
            left.appendChild(badge);
            if (x.kind) {
              const kind = document.createElement('span');
              kind.className = 'r-chip-muted';
              kind.textContent = t('research.expect.kind.' + x.kind, String(x.kind));
              left.appendChild(kind);
            }
            if (x.dueHint) {
              const due = document.createElement('span');
              due.className = 'r-chip-muted';
              due.textContent = x.dueHint;
              left.appendChild(due);
            }

            const citeWrap = document.createElement('div');
            citeWrap.className = 'r-ledger-cite';
            const cite = document.createElement('span');
            cite.className = 'r-chip-cite';
            cite.textContent = t('research.lexicon.citeChip', '引证 {id}', { id: x.messageId || '—' });
            citeWrap.appendChild(cite);

            head.append(left, citeWrap);
            row.appendChild(head);

            const body = document.createElement('div');
            body.className = 'r-ledger-sub';
            body.textContent = x.text || t('obs.dash', '—');
            row.appendChild(body);

            ex.appendChild(row);
          });
          if (!ex.children.length) ex.textContent = t('research.expect.empty', '（暂无）');
        }
        renderObsGroups(r.obs);
      } catch (e) { /* 只读渲染失败不影响面板其余部分 */ }
    }

    function tzOffsetHours(tz) {
      try {
        const now = new Date();
        const lt = new Date(now.toLocaleString('en-US', { timeZone: tz }));
        const ut = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }));
        return Math.round((lt - ut) / 3600000 * 10) / 10;
      } catch (e) { return null; }
    }

    function fmtOff(h) {
      if (h === null || h === undefined) return '?';
      return (h >= 0 ? '+' : '') + h;
    }

    async function renderSandboxPanel() {
      const setV = (id, s) => { const el = document.getElementById(id); if (el) el.textContent = s; };
      if (!api || !api.agent || typeof api.agent.getStatus !== 'function') return;
      try {
        const res = await api.agent.getStatus();
        const roots = res && res.policy && res.policy.sandboxRoots;
        if (Array.isArray(roots) && roots.length > 0 && roots[0]) {
          setV('sandboxPath', roots[0]);
        } else {
          setV('sandboxPath', '—');
        }
      } catch {
        setV('sandboxPath', '—');
      }
    }

    async function refreshSttPanel() {
      if (!api || !api.stt || typeof api.stt.getConfig !== 'function') return;
      const statusEl = document.getElementById('sttStatus');
      const badgeEl = document.getElementById('sttKeyBadge');
      const clearBtn = document.getElementById('sttClearKey');
      let r = null;
      try { r = await api.stt.getConfig(); } catch (e) { r = null; }
      if (!r || !r.ok) {
        if (statusEl) {
          statusEl.classList.remove('is-warn');
          statusEl.textContent = t('stt.statusNone', '未配置');
        }
        if (badgeEl) {
          badgeEl.className = 'conn-key-badge';
          badgeEl.textContent = t('conn.card.keyNone', '未配 Key');
        }
        if (clearBtn) clearBtn.disabled = true;
        return;
      }
      const el = (id) => document.getElementById(id);
      if (el('sttUrl')) el('sttUrl').value = r.endpoint || '';
      if (el('sttModel')) el('sttModel').value = r.model || '';
      if (el('sttLang')) el('sttLang').value = r.lang || '';
      const keyEl = el('sttKey');
      if (keyEl) {
        keyEl.value = '';
        keyEl.placeholder = r.hasKey ? t('conn.keyReplacePlaceholder', '留空保持原 Key；输入新值将替换原凭据') : t('conn.keyPlaceholder', '仅写入，不回显');
      }
      if (badgeEl) {
        badgeEl.className = 'conn-key-badge';
        if (r.hasKey) {
          badgeEl.classList.add(r.encrypted ? 'is-ok' : 'is-warn');
          badgeEl.textContent = r.encrypted ? t('conn.card.keyEnc', 'Key 已加密') : t('conn.card.keyPlain', 'Key 明文');
        } else {
          badgeEl.textContent = t('conn.card.keyNone', '未配 Key');
        }
      }
      if (clearBtn) clearBtn.disabled = !r.hasKey;

      if (statusEl) {
        if (!r.hasKey) statusEl.textContent = t('stt.statusNone', '未配置');
        else if (r.encrypted) statusEl.textContent = t('stt.statusReadyEnc', '已配置（加密）');
        else statusEl.textContent = t('stt.statusReadyPlain', '已配置（明文降级）');
        statusEl.classList.toggle('is-warn', Boolean(r.hasKey && !r.encrypted));
      }
    }

    function populateBrowserVoices(selectedVoice) {
      const sel = document.getElementById('ttsBrowserVoice');
      if (!sel) return;
      sel.textContent = '';
      const defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = t('tts.browserVoiceDefault', '系统默认语音');
      sel.appendChild(defOpt);
      let voices = [];
      try {
        if (typeof window !== 'undefined' && window.speechSynthesis && typeof window.speechSynthesis.getVoices === 'function') {
          voices = window.speechSynthesis.getVoices() || [];
        }
      } catch {}
      if (Array.isArray(voices) && voices.length > 0) {
        for (const v of voices) {
          if (!v || !v.name) continue;
          const opt = document.createElement('option');
          opt.value = v.voiceURI || v.name;
          opt.textContent = `${v.name}${v.lang ? ' (' + v.lang + ')' : ''}`;
          sel.appendChild(opt);
        }
      }
      if (selectedVoice) sel.value = selectedVoice;
    }

    function inferTtsProviderFromUrl(rawUrl) {
      try {
        const u = new URL(String(rawUrl || '').trim());
        const host = String(u.hostname || '').toLowerCase();
        if (host === 'dashscope.aliyuncs.com' || host.endsWith('.maas.aliyuncs.com') || u.pathname.includes('/services/audio/tts/')) {
          return 'bailian';
        }
        return 'openai';
      } catch {
        return null;
      }
    }

    function syncTtsProviderPlaceholders() {
      const voiceEl = document.getElementById('ttsVoice');
      const modelEl = document.getElementById('ttsModel');
      const isBailian = currentTtsProvider === 'bailian';
      if (voiceEl) {
        voiceEl.placeholder = isBailian ? t('tts.voicePlaceholderBailian', '填百炼控制台里的 voice_id（形如 cosyvoice-v3.5-plus-vd-...）') : t('tts.voicePlaceholderDefault', '云端必填，本地可留空');
      }
      if (modelEl) {
        modelEl.placeholder = isBailian ? t('tts.modelPlaceholderBailian', 'cosyvoice-v3.5-plus / flash（须与创建音色时绑定的 target_model 一致）') : t('tts.modelPlaceholderDefault', 'tts-1 / kokoro');
      }
    }

    let ttsHasKey = false;

    function syncTtsModeVisibility() {
      const modeEl = document.getElementById('ttsMode');
      const mode = modeEl ? modeEl.value : 'off';
      const apiBox = document.getElementById('ttsApiFields');
      const browserBox = document.getElementById('ttsBrowserFields');
      if (apiBox) apiBox.classList.toggle('hidden', !(mode === 'cloud' || mode === 'local'));
      if (browserBox) {
        browserBox.classList.toggle('hidden', mode !== 'browser');
        if (mode === 'browser') {
          const voiceSel = document.getElementById('ttsBrowserVoice');
          populateBrowserVoices(voiceSel ? voiceSel.value : '');
        }
      }
      const previewBtn = document.getElementById('ttsPreview');
      if (previewBtn) previewBtn.disabled = (mode === 'off');
      const clearBtn = document.getElementById('ttsClearKey');
      if (clearBtn) clearBtn.disabled = (!ttsHasKey || mode === 'off' || mode === 'browser');
    }

    async function refreshTtsPanel() {
      if (!api || !api.tts || typeof api.tts.getConfig !== 'function') return;
      const statusEl = document.getElementById('ttsStatus');
      const badgeEl = document.getElementById('ttsKeyBadge');
      let r = null;
      try { r = await api.tts.getConfig(); } catch { r = null; }
      if (!r || !r.ok) {
        ttsHasKey = false;
        if (statusEl) {
          statusEl.classList.remove('is-warn');
          statusEl.textContent = t('tts.statusOff', '未启用');
        }
        if (badgeEl) {
          badgeEl.className = 'conn-key-badge';
          badgeEl.textContent = t('conn.card.keyNone', '未配 Key');
        }
        syncTtsModeVisibility();
        return;
      }
      const el = (id) => document.getElementById(id);
      ttsHasKey = Boolean(r.hasKey);
      currentTtsProvider = r.provider === 'bailian' ? 'bailian' : 'openai';
      if (el('ttsMode')) el('ttsMode').value = r.mode || 'off';
      if (el('ttsAutoSpeak')) el('ttsAutoSpeak').checked = r.autoSpeak !== false;
      if (el('ttsUrl')) el('ttsUrl').value = r.endpoint || '';
      if (el('ttsModel')) el('ttsModel').value = r.model || '';
      if (el('ttsVoice')) el('ttsVoice').value = r.voice || '';
      if (el('ttsSpeed')) el('ttsSpeed').value = String(r.speed ?? 1.0);
      if (el('ttsFormat')) el('ttsFormat').value = r.responseFormat || 'mp3';
      const keyEl = el('ttsKey');
      if (keyEl) {
        keyEl.value = '';
        keyEl.placeholder = r.hasKey ? t('conn.keyReplacePlaceholder', '留空保持原 Key；输入新值将替换原凭据') : t('conn.keyPlaceholder', '仅写入，不回显');
      }
      if (badgeEl) {
        badgeEl.className = 'conn-key-badge';
        if (r.hasKey) {
          badgeEl.classList.add(r.encrypted ? 'is-ok' : 'is-warn');
          badgeEl.textContent = r.encrypted ? t('conn.card.keyEnc', 'Key 已加密') : t('conn.card.keyPlain', 'Key 明文');
        } else {
          badgeEl.textContent = t('conn.card.keyNone', '未配 Key');
        }
      }
      if (el('ttsBrowserRate')) el('ttsBrowserRate').value = String(r.browserRate ?? 1.0);
      if (el('ttsBrowserPitch')) el('ttsBrowserPitch').value = String(r.browserPitch ?? 1.0);
      populateBrowserVoices(r.browserVoice || '');
      syncTtsProviderPlaceholders();
      syncTtsModeVisibility();

      if (statusEl) {
        statusEl.classList.remove('is-warn');
        if (r.mode === 'off') {
          statusEl.textContent = t('tts.statusOff', '未启用');
        } else if (r.mode === 'browser') {
          const hasSynth = typeof window !== 'undefined' && 'speechSynthesis' in window;
          statusEl.textContent = hasSynth ? t('tts.statusBrowser', '浏览器内置语音已就绪') : t('tts.statusBrowserMissing', '未检测到浏览器语音引擎');
        } else if (r.mode === 'local') {
          statusEl.textContent = (r.endpoint && r.model) ? t('tts.statusReadyLocal', '本地部署已就绪（无需密钥）') : t('tts.statusNone', '未配置');
        } else {
          if (!r.hasKey || !r.endpoint || !r.model || !r.voice) statusEl.textContent = t('tts.statusNone', '未配置');
          else if (r.encrypted) statusEl.textContent = t('tts.statusReadyEnc', '已配置（加密）');
          else {
            statusEl.textContent = t('tts.statusReadyPlain', '已配置（明文降级）');
            statusEl.classList.add('is-warn');
          }
        }
      }
    }

    function renderTimezonePanel() {
      const home = getTimezone();
      const host = (Intl.DateTimeFormat && Intl.DateTimeFormat().resolvedOptions().timeZone) || '';
      const setV = (id, s) => { const el = document.getElementById(id); if (el) el.textContent = s; };
      setV('tzZone', (home || '?') + ' (UTC' + fmtOff(tzOffsetHours(home)) + ') 🔒');
      setV('tzBirth', compassBirthAt ? formatDisplayTime(compassBirthAt) : '—');
      setV('tzUptime', compassBirthAt
        ? (t('tz.about', '约') + ' ' + ((Date.now() - compassBirthAt) / 3600000).toFixed(1) + ' ' + t('tz.hours'))
        : '—');
      if (host && home && host !== home) {
        const diff = Math.round((tzOffsetHours(home) - tzOffsetHours(host)) * 10) / 10;
        setV('tzSync', t('tz.travelA') + ' ' + host + '（UTC' + fmtOff(tzOffsetHours(host)) + '）· '
          + t('tz.travelC') + ' ' + Math.abs(diff) + ' ' + t('tz.hours') + ' · '
          + t('tz.travelD') + ' ' + new Date().toLocaleTimeString('en-GB', { timeZone: home, hour12: false }));
      } else {
        setV('tzSync', '● ' + t('tz.synced'));
      }
      renderSandboxPanel();
      refreshSttPanel();
      refreshTtsPanel();
    }

    function renderI18nPanel() {
      renderTimezonePanel();
      if (tzNote) tzNote.textContent = t('panel.tzLocked');
      if (i18nTitle) i18nTitle.textContent = t('panel.i18nTitle');
      if (langLabel) langLabel.textContent = t('panel.language');
      if (tzLabel) tzLabel.textContent = t('panel.timezone');
      const setText = (id, key) => { const el = document.getElementById(id); if (el) el.textContent = t(key); };
      const setPlaceholder = (id, key) => { const el = document.getElementById(id); if (el) el.placeholder = t(key); };
      setText('panelTitle', 'panel.title');
      setText('secConn', 'sec.conn');
      setText('secMemory', 'sec.memory');
      setText('secTickets', 'sec.tickets');
      setText('secVoice', 'sec.voice');
      setText('secTimezone', 'sec.timezone');
      setText('secDanger', 'sec.danger');
      setText('wardrobeTitle', 'sec.wardrobe');
      setText('wdPresetsTitle', 'wd.presetsTitle');
      setText('wdAccessoriesTitle', 'wd.accessoriesTitle');
      setText('wdHint', 'wd.hint');
      setText('wdSuggestBtn', 'wardrobe.applyComplete');
      setText('wdCloseHint', 'panel.closeHint');
      setText('presetLabel', 'preset.section');

      setText('acLabelTrigger', 'agent.label.trigger');
      setText('acLabelScope', 'agent.label.scope');
      setText('acLabelReason', 'agent.label.reason');
      setText('acLabelBudget', 'agent.label.budget');
      setText('acLabelContent', 'agent.label.content');
      setText('acExpandBtn', 'agent.content.expand');

      setText('connQuickTitle', 'conn.quick');
      setText('keySave', 'conn.quickSave');
      setText('keyQuickChannelNote', 'conn.quickChannelNote');
      setText('connAdvTitle', 'conn.advanced');
      setText('connListLabel', 'conn.list');
      setText('connStartNew', 'conn.card.newDraft');
      setText('connListHint', 'conn.listHint');
      setText('connNameLabel', 'conn.name');
      setText('optAnthropicNative', 'conn.anthropicNative');
      setText('connNew', 'conn.new');
      setText('connSave', 'conn.save');
      setText('connTest', 'conn.test');
      setText('connActivate', 'conn.activate');
      setText('openCfg', 'conn.openCfg');
      setText('statsTitle', 'sec.stats');

      setPlaceholder('connName', 'conn.namePlaceholder');
      setPlaceholder('connKey', 'conn.keyPlaceholder');
      setPlaceholder('connModel', 'conn.modelPlaceholder');

      setText('memTitle', 'mem.title');
      updateMemSubtabLabels();
      if (memOverviewCache) renderMemActiveTab();
      setText('ticketsTitle', 'tickets.title');
      setText('dangerHint', 'sec.dangerHint');
      setText('tzCompassTitle', 'tz.compass');
      setText('tzKBirth', 'tz.birth');
      setText('tzKZone', 'tz.zone');
      setText('tzKUptime', 'tz.uptime');
      setText('tzKSync', 'tz.sync');
      setText('sandboxTitle', 'panel.sandboxTitle');
      setText('sandboxPathLabel', 'panel.sandboxPathLabel');
      setText('sandboxWarning', 'panel.sandboxWarning');
      setText('sttTitle', 'stt.title');
      setText('sttPresetLabel', 'stt.presetLabel');
      setText('sttUrlLabel', 'stt.urlLabel');
      setText('sttModelLabel', 'stt.modelLabel');
      setText('sttKeyLabel', 'stt.keyLabel');
      setText('sttLangLabel', 'stt.langLabel');
      setText('sttHint', 'stt.hintBottom');
      setText('sttSave', 'stt.save');
      setText('sttClearKey', 'stt.clearKey');
      setText('ttsTitle', 'tts.title');
      setText('ttsHint', 'tts.hintBottom');
      setText('ttsModeLabel', 'tts.modeLabel');
      setText('ttsAutoSpeakLabel', 'tts.autoSpeakLabel');
      setText('ttsPresetLabel', 'tts.presetLabel');
      setText('ttsUrlLabel', 'tts.urlLabel');
      setText('ttsModelLabel', 'tts.modelLabel');
      setText('ttsVoiceLabel', 'tts.voiceLabel');
      setText('ttsKeyLabel', 'tts.keyLabel');
      setText('ttsSpeedLabel', 'tts.speedLabel');
      setText('ttsFormatLabel', 'tts.formatLabel');
      setText('ttsBrowserVoiceLabel', 'tts.browserVoiceLabel');
      setText('ttsBrowserRateLabel', 'tts.browserRateLabel');
      setText('ttsBrowserPitchLabel', 'tts.browserPitchLabel');
      setText('ttsBrowserNote', 'tts.browserNote');
      setText('ttsSave', 'tts.save');
      setText('ttsPreview', 'tts.preview');
      setText('ttsStopPreview', 'tts.stop');
      setText('ttsClearKey', 'tts.clearKey');
      syncTtsProviderPlaceholders();
      const ttsModeSel = document.getElementById('ttsMode');
      if (ttsModeSel) {
        const modeMap = { off: 'tts.modeOff', cloud: 'tts.modeCloud', local: 'tts.modeLocal', browser: 'tts.modeBrowser' };
        for (const opt of ttsModeSel.options) {
          if (modeMap[opt.value]) opt.textContent = t(modeMap[opt.value]);
        }
      }
      setText('panelCloseHint', 'panel.closeHint');
      setText('connDelete', 'conn.delete');
      setText('resetSelf', 'danger.resetSelf');
      setText('dangerResetDesc', 'danger.resetDesc');

      updateMenuI18n();

      setText('researchTitle', 'research.title');
      setText('rRefreshBtn', 'research.refresh');
      const rTabMap = {
        state: 'research.tab.state',
        dreams: 'research.tab.dreams',
        provenance: 'research.tab.provenance',
        replay: 'research.tab.replay',
        windows: 'research.tab.windows',
        export: 'research.tab.export'
      };
      for (const [tab, key] of Object.entries(rTabMap)) {
        const el = document.querySelector(`.r-tab[data-rtab="${tab}"]`);
        if (el) el.textContent = t(key);
      }
      setText('rFooterStatus', 'research.footer.status');
      setText('rFooterHashes', 'research.footer.hashes');

      setText('rDreamsTitle', 'research.dreams.title');
      setText('rStateTitle', 'research.state.title');
      setText('rLexiconTitle', 'research.state.lexicon');
      setText('rExpectTitle', 'research.state.expect');
      setText('rHistoryTitle', 'research.state.history');
      setText('rObsTitle', 'research.obs.title');
      const subSubject = document.querySelector('#rStateSubtabs .r-subtab[data-subtab="subject"]');
      if (subSubject) subSubject.textContent = t('research.state.subtabSubject');
      const subObs = document.querySelector('#rStateSubtabs .r-subtab[data-subtab="obs"]');
      if (subObs) subObs.textContent = t('research.state.subtabObs');
      const subTraj = document.querySelector('#rStateSubtabs .r-subtab[data-subtab="trajectory"]');
      if (subTraj) subTraj.textContent = t('research.state.subtabTrajectory');
      setText('rTrajTitle', 'research.trajectory.title');
      syncObsToggleAllBtn();
      setText('rWindowSelectLabel', 'research.windows.selectLabel');
      document.querySelectorAll('.r-seg-btn').forEach(b => {
        const seg = b.dataset.seg;
        if (seg) b.textContent = t('research.windows.seg', '分段 ') + seg;
      });

      const subProv = document.querySelector('#rPaneProvenance .r-subtab[data-subtab="prov"]');
      if (subProv) subProv.textContent = t('research.prov.tabProv');
      const subEoi = document.querySelector('#rPaneProvenance .r-subtab[data-subtab="eoi"]');
      if (subEoi) subEoi.textContent = t('research.prov.tabEoi');
      const subRej = document.querySelector('#rPaneProvenance .r-subtab[data-subtab="rejected"]');
      if (subRej) subRej.textContent = t('research.prov.tabRejected');
      setPlaceholder('rScInput', 'research.prov.scPlaceholder');
      setText('rTraceBtn', 'research.prov.traceBtn');
      const rProvRes = document.getElementById('rProvResult');
      if (rProvRes && (!rProvRes.dataset.hasResult || rProvRes.dataset.hasResult === 'false') && rProvRes.children.length === 0) {
        rProvRes.textContent = t('research.prov.resultEmpty');
      }
      setPlaceholder('rEoiInput', 'research.prov.eoiPlaceholder');
      setText('rTraceEoiBtn', 'research.prov.traceEoiBtn');
      const rEoiRes = document.getElementById('rEoiResult');
      if (rEoiRes && (!rEoiRes.dataset.hasResult || rEoiRes.dataset.hasResult === 'false') && rEoiRes.children.length === 0) {
        rEoiRes.textContent = t('research.prov.eoiEmpty');
      }

      setText('rReplayTitle', 'research.replay.title');
      setText('rReplayAllBtn', 'research.replay.allBtn');
      setText('rReplayCancelBtn', 'research.replay.cancelBtn');
      setPlaceholder('rReplayUntilWin', 'research.replay.untilPlaceholder');
      setText('rReplayUntilBtn', 'research.replay.untilBtn');
      const rProgStage = document.getElementById('rProgressStage');
      if (rProgStage && (!rProgStage.dataset.running || rProgStage.dataset.running === 'false')) {
        rProgStage.textContent = t('research.replay.ready');
      }

      setText('rExportTitle', 'research.export.title');
      setText('rExpGroupState', 'research.export.groupState');
      setText('rExpTrajJson', 'research.export.trajJson');
      setText('rExpTrajCsv', 'research.export.trajCsv');
      setText('rExpScCsv', 'research.export.scCsv');
      setText('rExpGroupEvidence', 'research.export.groupEvidence');
      setText('rExpEvCsv', 'research.export.evCsv');
      setText('rExpFullBundle', 'research.export.fullBundle');
      const rExpMeta = document.getElementById('rExportMeta');
      if (rExpMeta && (!rExpMeta.dataset.generated || rExpMeta.dataset.generated === 'false')) {
        rExpMeta.textContent = t('research.export.metaEmpty');
      }
      setText('rExportCopy', 'research.export.copyBtn');
      setText('rExportSave', 'research.export.saveBtn');
      setPlaceholder('rExportOutput', 'research.export.previewPlaceholder');
    }

    const connPresetSelect = document.getElementById('connPresetSelect');
    const presetLabel = document.getElementById('presetLabel');
    const presetHint = document.getElementById('presetHint');
    const keyDetectHint = document.getElementById('keyDetectHint');

    function renderProviderPanel() {
      if (presetLabel) presetLabel.textContent = t('preset.section');
      if (connPresetSelect) {
        for (const opt of connPresetSelect.options) {
          const p = getPreset(opt.value);
          if (p) opt.textContent = t(p.nameKey);
        }
      }
    }

    function applyPreset(id) {
      const p = getPreset(id);
      if (!p) return;
      const set = (gid, v) => { const el = document.getElementById(gid); if (el) el.value = v == null ? '' : v; };
      set('connName', t(p.nameKey));
      set('connProvider', p.providerId);
      set('connProtocol', p.protocol);
      set('connUrl', p.baseURL);
      set('connModel', p.model);
    }

    if (connPresetSelect) connPresetSelect.addEventListener('change', () => applyPreset(connPresetSelect.value));

    function onKeyDetect(e) {
      const det = detectProviderByKey(e.target.value);
      pendingDetect = det;
      if (presetHint) {
        presetHint.textContent = det
          ? (t('detect.suggest') + ' ' + t(det.reasonKey) + ' [' + t('detect.apply') + ']')
          : '';
      }
    }
    const connKeyEl = document.getElementById('connKey');
    if (connKeyEl) {
      connKeyEl.addEventListener('input', onKeyDetect);
      connKeyEl.addEventListener('paste', () => setTimeout(() => onKeyDetect({ target: connKeyEl }), 0));
    }
    if (presetHint) presetHint.addEventListener('click', () => {
      if (pendingDetect) {
        applyPreset(pendingDetect.presetId);
        if (connPresetSelect) connPresetSelect.value = pendingDetect.presetId;
        pendingDetect = null;
        presetHint.textContent = '';
      }
    });

    function onQuickKeyDetect(e) {
      const det = detectProviderByKey(e.target.value);
      pendingQuickDetect = det;
      if (keyDetectHint) {
        keyDetectHint.textContent = det
          ? (t('detect.suggest') + ' ' + t(det.reasonKey) + ' [' + t('detect.apply') + ']')
          : '';
      }
    }
    const keyInputEl = document.getElementById('keyInput');
    if (keyInputEl) {
      keyInputEl.addEventListener('input', onQuickKeyDetect);
      keyInputEl.addEventListener('paste', () => setTimeout(() => onQuickKeyDetect({ target: keyInputEl }), 0));
    }
    if (keyDetectHint) keyDetectHint.addEventListener('click', () => {
      if (pendingQuickDetect) {
        applyPreset(pendingQuickDetect.presetId);
        if (connPresetSelect) connPresetSelect.value = pendingQuickDetect.presetId;
        if (connKeyEl && keyInputEl && keyInputEl.value) {
          connKeyEl.value = keyInputEl.value.trim();
          keyInputEl.value = '';
        }
        pendingQuickDetect = null;
        keyDetectHint.textContent = '';
      }
    });

    function splitMemorySegments(text) {
      const parts = String(text || '').split(/\n+/).map(s => s.trim()).filter(Boolean);
      const her = [], you = [], other = [];
      for (const p of parts) {
        if (/^(?:用户事实|User facts?)[：:]/i.test(p)) you.push(p.replace(/^(?:用户事实|User facts?)[：:]\s*/i, ''));
        else if (/^(?:初澜经历|Chulan(?:'s)? experiences?)[：:]/i.test(p)) her.push(p.replace(/^(?:初澜经历|Chulan(?:'s)? experiences?)[：:]\s*/i, ''));
        else other.push(p);
      }
      return { her, you, other };
    }

    let memActiveSubtab = 'windows';
    let memOverviewCache = null;

    function fmtTpl(template, vars) {
      let out = String(template || '');
      if (vars && typeof vars === 'object') {
        for (const [k, v] of Object.entries(vars)) {
          out = out.split('{' + k + '}').join(String(v == null ? '' : v));
        }
      }
      return out;
    }

    function makeMemBadge(text, cls) {
      const el = document.createElement('span');
      el.className = 'mem-badge' + (cls ? (' ' + cls) : '');
      el.textContent = String(text || '');
      return el;
    }

    function updateMemSubtabLabels() {
      const d = memOverviewCache;
      const winCount = d && Array.isArray(d.windows) ? d.windows.length : 0;
      const schemaCount = d && Array.isArray(d.schemas) ? d.schemas.length : 0;
      const commitCount = d
        ? ((Array.isArray(d.expectations) ? d.expectations.length : 0)
          + (Array.isArray(d.lexicon) ? d.lexicon.length : 0)
          + (Array.isArray(d.relationalAnchors) ? d.relationalAnchors.length : 0))
        : 0;
      const visCount = d && Array.isArray(d.visitors) ? d.visitors.length : 0;

      const setTab = (id, key, count) => {
        const el = document.getElementById(id);
        if (!el) return;
        const base = t(key);
        el.textContent = d ? (base + ' (' + count + ')') : base;
      };
      setTab('memTabWindows', 'mem.tab.windows', winCount);
      setTab('memTabSchemas', 'mem.tab.schemas', schemaCount);
      setTab('memTabCommitments', 'mem.tab.commitments', commitCount);
      setTab('memTabVisitors', 'mem.tab.visitors', visCount);
    }

    function setMemSubtab(tab) {
      memActiveSubtab = tab || 'windows';
      const bar = document.getElementById('memSubtabs');
      if (bar) {
        bar.querySelectorAll('.mem-subtab').forEach((btn) => {
          const on = btn.getAttribute('data-mem-tab') === memActiveSubtab;
          btn.classList.toggle('active', on);
          btn.setAttribute('aria-selected', on ? 'true' : 'false');
        });
      }
      renderMemActiveTab();
    }

    const memSubtabsEl = document.getElementById('memSubtabs');
    if (memSubtabsEl) {
      memSubtabsEl.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('.mem-subtab') : null;
        if (!btn) return;
        const tab = btn.getAttribute('data-mem-tab');
        if (tab) setMemSubtab(tab);
      });
    }

    let memWindowTierFilter = 'all';
    let memParticipantFilter = 'all';

    function resolveParticipantBadge(part, partName, data) {
      const p = typeof part === 'string' && part ? part : 'owner';
      if (p === 'owner') return { text: t('mem.part.owner', '你与初澜'), cls: 'part-owner' };
      if (p === 'shared') return { text: t('mem.part.shared', '共同与世界'), cls: 'part-shared' };
      if (p.startsWith('visitor:')) {
        const pid = p.slice('visitor:'.length);
        let label = partName || '';
        if (!label && data && Array.isArray(data.visitors)) {
          const hit = data.visitors.find((v) => v && v.peerId === pid);
          if (hit && hit.displayName) label = hit.displayName;
        }
        return { text: label || pid, cls: 'part-visitor' };
      }
      return { text: t('mem.part.owner', '你与初澜'), cls: 'part-owner' };
    }

    function renderMemParticipantFilterBar(box, data) {
      const rawOpts = Array.isArray(data && data.participantOptions) && data.participantOptions.length
        ? data.participantOptions
        : [
            { key: 'all', kind: 'all', label: '' },
            { key: 'owner', kind: 'owner', label: '' },
            { key: 'shared', kind: 'shared', label: '' }
          ];
      if (!rawOpts.some((o) => o && o.key === memParticipantFilter)) {
        memParticipantFilter = 'all';
      }
      const bar = document.createElement('div');
      bar.className = 'mem-summary-bar mem-part-bar';
      const filters = document.createElement('div');
      filters.className = 'mem-tier-filters';
      rawOpts.forEach((opt) => {
        if (!opt || !opt.key) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mem-tier-btn' + (memParticipantFilter === opt.key ? ' active' : '');
        btn.setAttribute('data-mem-participant', opt.key);
        if (opt.key === 'all') btn.textContent = t('mem.part.all', '全部对象');
        else if (opt.key === 'owner') btn.textContent = t('mem.part.owner', '你与初澜');
        else if (opt.key === 'shared') btn.textContent = t('mem.part.shared', '共同与世界');
        else btn.textContent = opt.label || opt.key.replace(/^visitor:/, '');
        btn.addEventListener('click', () => {
          memParticipantFilter = opt.key;
          renderMemActiveTab();
        });
        filters.appendChild(btn);
      });
      bar.appendChild(filters);
      box.appendChild(bar);
    }

    function matchesMemParticipant(item) {
      if (memParticipantFilter === 'all') return true;
      const p = (item && typeof item.participant === 'string' && item.participant) ? item.participant : 'owner';
      return p === memParticipantFilter;
    }

    function renderMemWindows(box, data) {
      const list = Array.isArray(data.windows) ? data.windows : [];
      const ts = data.traceSummary || { ACTIVE: 0, FADING: 0, DORMANT: 0 };
      if (data.windowNo > 0 || (ts.ACTIVE + ts.FADING + ts.DORMANT) > 0) {
        const bar = document.createElement('div');
        bar.className = 'mem-summary-bar';
        const line = document.createElement('div');
        line.textContent = fmtTpl(t('mem.summaryBar'), {
          w: data.windowNo || 1,
          a: ts.ACTIVE || 0,
          f: ts.FADING || 0,
          d: ts.DORMANT || 0
        });
        bar.appendChild(line);

        if (list.length > 0) {
          const filters = document.createElement('div');
          filters.className = 'mem-tier-filters';
          const opts = [
            { key: 'all', label: t('mem.filter.all', '全部') + ' (' + list.length + ')' },
            { key: 'ACTIVE', label: t('mem.tier.ACTIVE') + ' (' + (ts.ACTIVE || 0) + ')' },
            { key: 'FADING', label: t('mem.tier.FADING') + ' (' + (ts.FADING || 0) + ')' },
            { key: 'DORMANT', label: t('mem.tier.DORMANT') + ' (' + (ts.DORMANT || 0) + ')' }
          ];
          opts.forEach((opt) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'mem-tier-btn' + (memWindowTierFilter === opt.key ? ' active' : '');
            btn.setAttribute('data-mem-tier', opt.key);
            btn.textContent = opt.label;
            btn.addEventListener('click', () => {
              memWindowTierFilter = opt.key;
              renderMemActiveTab();
            });
            filters.appendChild(btn);
          });
          bar.appendChild(filters);
        }
        box.appendChild(bar);
      }
      if (!list.length) {
        const p = document.createElement('div');
        p.className = 'empty';
        p.textContent = t('mem.empty');
        box.appendChild(p);
        return;
      }
      const filtered = memWindowTierFilter === 'all'
        ? list
        : list.filter((m) => m.tier === memWindowTierFilter);
      if (!filtered.length) {
        const p = document.createElement('div');
        p.className = 'empty';
        p.textContent = t('mem.filter.empty', '该层级下暂无窗口记忆');
        box.appendChild(p);
        return;
      }

      const groups = [];
      let curGroup = null;
      filtered.forEach((m) => {
        const g = m.windowNo || (String(m.label).match(/窗口\s*#(\d+)/) || [])[1] || '';
        if (!curGroup || curGroup.key !== g) {
          curGroup = { key: g, winNum: Number(g) || 0, items: [] };
          groups.push(curGroup);
        }
        curGroup.items.push(m);
      });

      const recentSet = new Set();
      if (memWindowTierFilter !== 'all' && groups.length <= 3) {
        groups.forEach((gr) => recentSet.add(gr.key));
      } else {
        const byNum = groups.slice().sort((a, b) => b.winNum - a.winNum);
        byNum.slice(0, 2).forEach((gr) => recentSet.add(gr.key));
      }

      groups.forEach((gr) => {
        const card = document.createElement('details');
        card.className = 'fgroup mem-win-card';
        if (recentSet.has(gr.key)) card.open = true;

        const first = gr.items[0] || {};
        const groupTitle = gr.key ? (t('mem.window') + ' #' + gr.key) : t('mem.other');
        const summary = document.createElement('summary');
        summary.className = 'mem-win-summary';

        const top = document.createElement('div');
        top.className = 'mem-win-summary-top';
        const titleEl = document.createElement('span');
        titleEl.className = 'mem-win-title';
        titleEl.textContent = groupTitle;
        top.appendChild(titleEl);
        if (first.tier === 'ACTIVE' || first.tier === 'FADING' || first.tier === 'DORMANT') {
          top.appendChild(makeMemBadge(
            t('mem.tier.' + first.tier),
            'tier-' + first.tier.toLowerCase()
          ));
        }
        summary.appendChild(top);

        const previewLine = String(first.text || '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .find((s) => s.length > 0) || '';
        if (previewLine) {
          const prev = document.createElement('div');
          prev.className = 'mem-win-preview';
          prev.textContent = previewLine;
          summary.appendChild(prev);
        }

        const groupBody = document.createElement('div');
        groupBody.className = 'mem-win-body';

        gr.items.forEach((m) => {
          const row = document.createElement('div');
          row.className = 'mem';

          const normLabel = String(m.label || '').replace(/^窗口\s*#/, t('mem.window') + ' #').trim();
          const showSubHead = (normLabel && normLabel !== groupTitle) || (m !== first && (m.tier === 'ACTIVE' || m.tier === 'FADING' || m.tier === 'DORMANT'));
          if (showSubHead) {
            const rowHead = document.createElement('div');
            rowHead.className = 'mem-row-head';
            if (normLabel && normLabel !== groupTitle) {
              const tag = document.createElement('span');
              tag.className = 'tag';
              tag.textContent = normLabel;
              rowHead.appendChild(tag);
            }
            if (m !== first && (m.tier === 'ACTIVE' || m.tier === 'FADING' || m.tier === 'DORMANT')) {
              rowHead.appendChild(makeMemBadge(
                t('mem.tier.' + m.tier),
                'tier-' + m.tier.toLowerCase()
              ));
            }
            row.appendChild(rowHead);
          }

          const body = document.createElement('div');
          body.className = 'mem-body';
          const segs = splitMemorySegments(m.text);
          const pushSeg = (cls, headText, items) => {
            if (!items.length) return;
            const seg = document.createElement('div');
            seg.className = 'mem-seg ' + cls;
            const h = document.createElement('div');
            h.className = 'seg-head';
            h.textContent = headText;
            const b = document.createElement('div');
            b.className = 'seg-body';
            b.textContent = items.join('\n');
            seg.append(h, b);
            body.appendChild(seg);
          };
          pushSeg('her', t('mem.her'), segs.her);
          pushSeg('you', t('mem.you'), segs.you);
          pushSeg('other', t('mem.other'), segs.other);

          row.appendChild(body);
          groupBody.appendChild(row);
        });

        card.append(summary, groupBody);
        box.appendChild(card);
      });
    }

    function renderMemSchemas(box, data) {
      const allSchemas = Array.isArray(data.schemas) ? data.schemas : [];
      if (!allSchemas.length) {
        const p = document.createElement('div');
        p.className = 'empty';
        p.textContent = t('mem.schema.empty');
        box.appendChild(p);
        return;
      }
      renderMemParticipantFilterBar(box, data);
      const schemas = allSchemas.filter(matchesMemParticipant);
      if (!schemas.length) {
        const p = document.createElement('div');
        p.className = 'empty';
        p.textContent = t('mem.part.empty', '该对象下暂无对应记录');
        box.appendChild(p);
        return;
      }
      const stages = ['prompt_visible', 'draft', 'superseded', 'expired'];
      stages.forEach((stageKey) => {
        const items = schemas.filter((s) => s.stage === stageKey);
        if (!items.length) return;
        const folded = stageKey === 'superseded' || stageKey === 'expired';
        const card = document.createElement(folded ? 'details' : 'div');
        card.className = folded ? 'fgroup mem-fold-group' : 'fgroup';
        const head = document.createElement(folded ? 'summary' : 'div');
        head.className = 'fg-title';
        head.textContent = t('mem.schema.stage.' + stageKey) + ' (' + items.length + ')';
        card.appendChild(head);
        items.forEach((s) => {
          const row = document.createElement('div');
          row.className = 'mem';
          const rh = document.createElement('div');
          rh.className = 'mem-row-head';
          const domainKey = 'mem.schema.domain.' + s.domain;
          rh.appendChild(makeMemBadge(t(domainKey, s.domain)));
          const pBadge = resolveParticipantBadge(s.participant, s.participantName, data);
          rh.appendChild(makeMemBadge(pBadge.text, pBadge.cls));
          const txt = document.createElement('div');
          txt.className = 'mem-text';
          txt.textContent = s.statement;
          const meta = document.createElement('div');
          meta.className = 'mem-meta';
          const wins = Array.isArray(s.sourceWindows) && s.sourceWindows.length
            ? s.sourceWindows.map((w) => '#' + w).join(', ')
            : '—';
          meta.textContent = fmtTpl(t('mem.schema.meta'), { n: s.assimilationCount || 1, wins });
          row.append(rh, txt, meta);
          card.appendChild(row);
        });
        box.appendChild(card);
      });
    }

    function renderMemCommitments(box, data) {
      const allExps = Array.isArray(data.expectations) ? data.expectations : [];
      const quota = data.expectationQuota || { used: allExps.length, cap: 10 };
      const allLex = Array.isArray(data.lexicon) ? data.lexicon : [];
      const allAnchors = Array.isArray(data.relationalAnchors) ? data.relationalAnchors : [];
      if (allExps.length || allLex.length || allAnchors.length) {
        renderMemParticipantFilterBar(box, data);
      }
      const exps = allExps.filter(matchesMemParticipant);
      const lex = allLex.filter(matchesMemParticipant);
      const anchors = allAnchors.filter(matchesMemParticipant);

      // 1. 约定与预期
      const expCard = document.createElement('div');
      expCard.className = 'fgroup';
      const expHead = document.createElement('div');
      expHead.className = 'fg-title';
      expHead.textContent = memParticipantFilter === 'all'
        ? (t('mem.exp.title') + ' (' + (quota.used || 0) + '/' + (quota.cap || 10) + ')')
        : (t('mem.exp.title') + ' (' + exps.length + ')');
      expCard.appendChild(expHead);
      if (!exps.length) {
        const p = document.createElement('div');
        p.className = 'empty';
        p.textContent = memParticipantFilter === 'all' ? t('mem.exp.empty') : t('mem.part.empty', '该对象下暂无对应记录');
        expCard.appendChild(p);
      } else {
        exps.forEach((x) => {
          const row = document.createElement('div');
          row.className = 'mem';
          const rh = document.createElement('div');
          rh.className = 'mem-item-head';
          const leftBadges = document.createElement('div');
          leftBadges.className = 'mem-item-badges';
          leftBadges.appendChild(makeMemBadge(t('mem.exp.status.' + x.status, x.status), 'status-' + x.status));
          const pBadge = resolveParticipantBadge(x.participant, x.participantName, data);
          leftBadges.appendChild(makeMemBadge(pBadge.text, pBadge.cls));
          rh.appendChild(leftBadges);
          if (x.windowNo != null) {
            const winEl = document.createElement('span');
            winEl.className = 'mem-item-win';
            winEl.textContent = t('mem.window') + ' #' + x.windowNo;
            rh.appendChild(winEl);
          }
          const txt = document.createElement('div');
          txt.className = 'mem-text';
          txt.textContent = x.text;
          row.append(rh, txt);
          const metaParts = [];
          if (x.source) metaParts.push(t('mem.exp.source.' + x.source, x.source));
          if (x.kind) metaParts.push(t('mem.exp.kind.' + x.kind, x.kind));
          if (x.outcome && x.outcome.note) metaParts.push(x.outcome.note);
          if (metaParts.length) {
            const meta = document.createElement('div');
            meta.className = 'mem-meta';
            meta.textContent = metaParts.join(' · ');
            row.appendChild(meta);
          }
          expCard.appendChild(row);
        });
      }
      box.appendChild(expCard);

      // 2. 专属词库
      const lexCard = document.createElement('div');
      lexCard.className = 'fgroup';
      const lexHead = document.createElement('div');
      lexHead.className = 'fg-title';
      lexHead.textContent = t('mem.lex.title') + ' (' + lex.length + ')';
      lexCard.appendChild(lexHead);
      if (!lex.length) {
        const p = document.createElement('div');
        p.className = 'empty';
        p.textContent = t('mem.lex.empty');
        lexCard.appendChild(p);
      } else {
        lex.forEach((x) => {
          const row = document.createElement('div');
          row.className = 'mem';
          const rh = document.createElement('div');
          rh.className = 'mem-item-head';
          const wordEl = document.createElement('span');
          wordEl.className = 'mem-item-title';
          wordEl.textContent = x.word;
          rh.appendChild(wordEl);
          const rightBadges = document.createElement('div');
          rightBadges.className = 'mem-item-badges';
          rightBadges.appendChild(makeMemBadge(t('mem.lex.kind.' + x.kind, x.kind)));
          const pBadge = resolveParticipantBadge(x.participant, x.participantName, data);
          rightBadges.appendChild(makeMemBadge(pBadge.text, pBadge.cls));
          if (x.status) rightBadges.appendChild(makeMemBadge(t('mem.tier.' + x.status, x.status), 'tier-' + String(x.status).toLowerCase()));
          rh.appendChild(rightBadges);
          row.appendChild(rh);
          if (x.gloss) {
            const txt = document.createElement('div');
            txt.className = 'mem-text';
            txt.textContent = x.gloss;
            row.appendChild(txt);
          }
          const parts = [];
          if (x.windowNo != null) parts.push(t('mem.window') + ' #' + x.windowNo);
          if (x.reused === true) {
            parts.push(t('mem.lex.reused', '已复用'));
            if (x.lastUsedWindow != null && x.windowNo != null && x.lastUsedWindow > x.windowNo) {
              parts.push(fmtTpl(t('mem.lex.lastWin', '最近于 #{w}'), { w: x.lastUsedWindow }));
            }
          }
          if (parts.length) {
            const meta = document.createElement('div');
            meta.className = 'mem-meta';
            meta.textContent = parts.join(' · ');
            row.appendChild(meta);
          }
          lexCard.appendChild(row);
        });
      }
      box.appendChild(lexCard);

      // 3. 关系锚定
      const ancCard = document.createElement('div');
      ancCard.className = 'fgroup';
      const ancHead = document.createElement('div');
      ancHead.className = 'fg-title';
      ancHead.textContent = t('mem.anchor.title') + ' (' + anchors.length + ')';
      ancCard.appendChild(ancHead);
      if (!anchors.length) {
        const p = document.createElement('div');
        p.className = 'empty';
        p.textContent = t('mem.anchor.empty');
        ancCard.appendChild(p);
      } else {
        anchors.forEach((a) => {
          const row = document.createElement('div');
          row.className = 'mem';
          if (a.kind === 'nickname') {
            const rh = document.createElement('div');
            rh.className = 'mem-item-head';
            const titleEl = document.createElement('span');
            titleEl.className = 'mem-item-title';
            titleEl.textContent = a.label;
            rh.appendChild(titleEl);
            const rightBadges = document.createElement('div');
            rightBadges.className = 'mem-item-badges';
            rightBadges.appendChild(makeMemBadge(t('mem.anchor.nickname')));
            const pBadge = resolveParticipantBadge(a.participant, a.participantName, data);
            rightBadges.appendChild(makeMemBadge(pBadge.text, pBadge.cls));
            rh.appendChild(rightBadges);
            row.appendChild(rh);
            if (a.gloss) {
              const txt = document.createElement('div');
              txt.className = 'mem-text';
              txt.textContent = a.gloss;
              row.appendChild(txt);
            }
            if (a.firstWindowNo != null || a.lastConfirmedWindow != null) {
              const meta = document.createElement('div');
              meta.className = 'mem-meta';
              meta.textContent = t('mem.window') + ' #' + (a.firstWindowNo || '?') + ' → #' + (a.lastConfirmedWindow || '?');
              row.appendChild(meta);
            }
          } else {
            const rh = document.createElement('div');
            rh.className = 'mem-item-head';
            const leftBadges = document.createElement('div');
            leftBadges.className = 'mem-item-badges';
            leftBadges.appendChild(makeMemBadge(t('mem.anchor.reciprocity')));
            leftBadges.appendChild(makeMemBadge(
              t('mem.exp.status.' + a.outcomeStatus, a.outcomeStatus),
              'status-' + a.outcomeStatus
            ));
            const pBadge = resolveParticipantBadge(a.participant, a.participantName, data);
            leftBadges.appendChild(makeMemBadge(pBadge.text, pBadge.cls));
            rh.appendChild(leftBadges);
            if (a.resolvedWindowNo != null) {
              const winEl = document.createElement('span');
              winEl.className = 'mem-item-win';
              winEl.textContent = t('mem.window') + ' #' + a.resolvedWindowNo;
              rh.appendChild(winEl);
            }
            const txt = document.createElement('div');
            txt.className = 'mem-text';
            txt.textContent = a.text;
            row.append(rh, txt);
          }
          ancCard.appendChild(row);
        });
      }
      box.appendChild(ancCard);
    }

    function renderMemVisitors(box, data) {
      const visitors = Array.isArray(data.visitors) ? data.visitors : [];
      if (!visitors.length) {
        const p = document.createElement('div');
        p.className = 'empty';
        p.textContent = t('mem.visitor.empty');
        box.appendChild(p);
        return;
      }
      const card = document.createElement('div');
      card.className = 'fgroup';
      const head = document.createElement('div');
      head.className = 'fg-title';
      head.textContent = t('mem.tab.visitors') + ' (' + visitors.length + ')';
      card.appendChild(head);
      visitors.forEach((v) => {
        const row = document.createElement('div');
        row.className = 'mem';
        const rh = document.createElement('div');
        rh.className = 'mem-item-head';
        const nameEl = document.createElement('span');
        nameEl.className = 'mem-item-title';
        nameEl.textContent = v.displayName || v.peerId;
        rh.appendChild(nameEl);
        rh.appendChild(makeMemBadge(t('mem.visitor.status.' + v.status, v.status), 'status-' + v.status));
        row.appendChild(rh);

        const sub = document.createElement('div');
        sub.className = 'mem-sub-badges';
        sub.appendChild(makeMemBadge(t('mem.visitor.fam.' + v.familiarity, v.familiarity)));
        sub.appendChild(makeMemBadge(t('mem.visitor.kind.' + v.actorKind, v.actorKind)));
        row.appendChild(sub);

        if (v.roleHint) {
          const txt = document.createElement('div');
          txt.className = 'mem-text';
          txt.textContent = v.roleHint;
          row.appendChild(txt);
        }

        const parts = [fmtTpl(t('mem.visitor.meta'), { n: v.interactionCount || 0 })];
        if (v.lastSeenWindow != null) parts.push(fmtTpl(t('mem.visitor.lastWin'), { w: v.lastSeenWindow }));
        if (v.lastSeenAt) {
          try {
            const ts = typeof v.lastSeenAt === 'number' ? v.lastSeenAt : new Date(v.lastSeenAt).getTime();
            if (Number.isFinite(ts)) {
              const formatted = (typeof formatDisplayTime === 'function' ? formatDisplayTime(ts) : '')
                || new Date(ts).toLocaleString(typeof UI_LOCALE === 'string' && UI_LOCALE.startsWith('en') ? 'en-US' : 'zh-CN', { hour12: false });
              if (formatted) {
                parts.push(fmtTpl(t('mem.visitor.lastAt'), { t: formatted }));
              }
            }
          } catch { /* ignore invalid date */ }
        }
        if (v.displayName && v.peerId && v.displayName !== v.peerId) {
          parts.push('(' + v.peerId + ')');
        }
        const meta = document.createElement('div');
        meta.className = 'mem-meta';
        meta.textContent = parts.join(' · ');
        row.appendChild(meta);
        card.appendChild(row);
      });
      box.appendChild(card);
    }

    function renderMemActiveTab() {
      const box = document.getElementById('memList');
      if (!box) return;
      if (!memOverviewCache) {
        // Phase 0A P2 收口：无 API 预览态切换子标签时保留预览提示而非空白
        if (!api) {
          box.textContent = '';
          const p = document.createElement('div');
          p.className = 'empty';
          p.textContent = t('mem.preview');
          box.appendChild(p);
        }
        return;
      }
      box.textContent = '';
      if (memActiveSubtab === 'schemas') renderMemSchemas(box, memOverviewCache);
      else if (memActiveSubtab === 'commitments') renderMemCommitments(box, memOverviewCache);
      else if (memActiveSubtab === 'visitors') renderMemVisitors(box, memOverviewCache);
      else renderMemWindows(box, memOverviewCache);
    }

    async function refreshMem() {
      const box = document.getElementById('memList');
      if (!box) return;
      box.textContent = '';
      if (!api) {
        memOverviewCache = null;
        updateMemSubtabLabels();
        const p = document.createElement('div');
        p.className = 'empty';
        p.textContent = t('mem.preview');
        box.appendChild(p);
        return;
      }
      let overview = null;
      if (typeof api.memoryOverview === 'function') {
        try { overview = await api.memoryOverview(); } catch { overview = null; }
      }
      if (!overview || overview.ok !== true) {
        let list = [];
        try { list = typeof api.listMemory === 'function' ? await api.listMemory() : []; } catch { list = []; }
        overview = {
          ok: true,
          readOnly: true,
          windowNo: 0,
          traceSummary: { ACTIVE: 0, FADING: 0, DORMANT: 0 },
          windows: Array.isArray(list) ? list : [],
          schemas: [],
          schemaCounts: { total: 0, promptVisible: 0, draft: 0, superseded: 0, expired: 0 },
          expectations: [],
          expectationQuota: { used: 0, cap: 10, open: 0, fulfilled: 0, broken: 0, moot: 0 },
          lexicon: [],
          relationalAnchors: [],
          visitors: []
        };
      }
      memOverviewCache = overview;
      updateMemSubtabLabels();
      renderMemActiveTab();
    }

    function ticketStateTagText(state) {
      if (state === 'paused') return t('tickets.state.paused', '暂停');
      if (state === 'ended') return t('tickets.state.ended', '已结束');
      return t('tickets.state.open', '进行中');
    }

    function renderTicketRow(ticket) {
      const row = document.createElement('div');
      row.className = 'mem';

      const st = ticket && ticket.state;
      const badgeCls = st === 'paused' ? 'status-open' : (st === 'ended' ? 'status-moot' : 'status-active');

      const head = document.createElement('div');
      head.className = 'mem-item-head';

      const titleEl = document.createElement('span');
      titleEl.className = 'mem-item-title';
      titleEl.textContent = String((ticket && ticket.title) || '');

      head.append(titleEl, makeMemBadge(ticketStateTagText(st), badgeCls));
      row.appendChild(head);

      if (ticket && ticket.note) {
        const noteEl = document.createElement('div');
        noteEl.className = 'mem-meta';
        noteEl.textContent = String(ticket.note);
        row.appendChild(noteEl);
      }

      return row;
    }

    function collapsedTicketGroup(endedTickets) {
      const details = document.createElement('details');
      details.className = 'fgroup mem-fold-group';
      const summary = document.createElement('summary');
      summary.className = 'fg-title';
      summary.textContent = t('tickets.endedGroup', { n: endedTickets.length });
      details.appendChild(summary);
      for (const tkt of endedTickets) {
        details.appendChild(renderTicketRow(tkt));
      }
      return details;
    }

    async function refreshTickets() {
      const list = document.getElementById('ticketList');
      if (!list) return;
      const agentApi = api && api.agent;
      if (!agentApi || typeof agentApi.ticketList !== 'function') {
        const p = document.createElement('div');
        p.className = 'empty';
        p.textContent = t('tickets.preview', '当前预览模式不可用');
        list.replaceChildren(p);
        return;
      }
      try {
        const r = await agentApi.ticketList();
        const tickets = (r && r.ok && Array.isArray(r.tickets)) ? r.tickets : [];
        if (!tickets.length) {
          const p = document.createElement('div');
          p.className = 'empty';
          p.textContent = t('tickets.empty', '还没有记录任何事项');
          list.replaceChildren(p);
          return;
        }
        const active = tickets
          .filter((item) => item && item.state !== 'ended')
          .slice()
          .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
        const ended = tickets
          .filter((item) => item && item.state === 'ended')
          .slice()
          .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
        list.replaceChildren(
          ...active.map(renderTicketRow),
          ...(ended.length ? [collapsedTicketGroup(ended)] : [])
        );
      } catch {
        const p = document.createElement('div');
        p.className = 'empty';
        p.textContent = t('tickets.readFailed', '读取失败');
        list.replaceChildren(p);
      }
    }

    async function refreshStats() {
      const el = document.getElementById('stats');
      if (!api) { el.textContent = t('stats.preview'); return; }
      const r = await api.report();
      const g = await api.getConfig();
      if (!r) { el.textContent = '—'; return; }
      const low = r.requests > 3 && r.rate < 90;

      el.textContent = '';

      const b = (text) => {
        const bElem = document.createElement('b');
        bElem.textContent = String(text);
        return bElem;
      };
      const span = (text, cls, id) => {
        const spanElem = document.createElement('span');
        spanElem.textContent = String(text);
        if (cls) spanElem.className = cls;
        if (id) spanElem.id = id;
        return spanElem;
      };
      const br = () => document.createElement('br');

      el.append(t('stats.requests') + ' ', b(r.requests), (t('stats.times') ? ' ' + t('stats.times') : '') + '　' + t('stats.model') + ' ', span(r.model, '', 'stModel'));
      if (r.peak) el.append(' ', span(t('stats.peak'), 'warn'));
      el.appendChild(br());

      el.append(t('stats.rate') + ' ', b(r.rate + '%'));
      if (low) el.append(' ', span(t('stats.low'), 'warn'));
      el.appendChild(br());

      el.append(t('stats.last') + ' ', b(r.lastRate + '%'), '　' + t('stats.hit') + ' ' + r.hit + ' / ' + t('stats.miss') + ' ' + r.miss + ' tok');
      el.appendChild(br());

      el.append(t('stats.output') + ' ' + r.out + ' tok　' + t('stats.cost') + ' ', b('¥' + r.cost));
      el.appendChild(br());

      el.append(
        t('stats.window') + r.windowNo + t('stats.windowSeg') + '　',
        b(r.windowTurns + '/' + r.windowTarget),
        ' ' + t('stats.turns') + '　~' + r.historyTokens + ' tok　' + t('stats.context') + ' ~' + r.contextTokens + ' tok'
      );
      el.appendChild(br());

      el.append(
        t('stats.memSummary') + ' ' + r.segments + ' ' + t('stats.memSummariesCount') + '　',
        b(r.memoryTokens + '/' + r.memoryCap),
        ' tok　' + t('stats.compressions') + ' ' + r.compressions + ' ' + t('stats.times') + '　' + t('stats.merges') + ' ' + r.merges + ' ' + t('stats.times')
      );

      document.getElementById('keyState').textContent =
        g.hasKey
          ? (g.keyEncrypted ? t('conn.keyState.enc') : t('conn.keyState.plain'))
          : t('conn.keyState.none');
    }

    async function refreshDreams() {
      const box = document.getElementById('dreamList');
      if (!box) return;
      box.textContent = '';
      if (!api || !api.dreamList) { box.textContent = '—'; return; }
      try {
        const r = await api.dreamList();
        if (!r || !r.ok) { box.textContent = t('dreams.readFailed', '（读取失败）'); return; }
        const list = r.dreams || [];
        if (!list.length) { box.textContent = t('dreams.empty', '（暂无 —— 还没有做过梦）'); return; }
        list.forEach((d, i) => {
          const card = document.createElement('div');
          card.className = 'dream-card';
          const h = document.createElement('div');
          h.className = 'dream-no';
          const when = d.generatedAt ? new Date(d.generatedAt).toLocaleString() : '';
          h.textContent = t('dreams.count', '第 {count} 次', { count: i + 1 }) + (when ? ' · ' + when : '');
          const body = document.createElement('div');
          body.className = 'dream-body';
          body.textContent = d.text || t('dreams.noText', '（无文本）');
          const meta = document.createElement('div');
          meta.className = 'dream-meta';
          const statusPart = d.epistemicStatus ? d.epistemicStatus + ' · ' : '';
          meta.textContent = t('dreams.metaPattern', '窗口 #{win} · {status}{recon}', {
            win: d.windowNo || '?',
            status: statusPart,
            recon: t('dreams.reconstructed', '（离线重组，非亲历）')
          });
          card.append(h, body, meta);
          box.appendChild(card);
        });
      } catch (e) { box.textContent = t('dreams.readException', '（读取异常）'); }
    }

    function selectPanelSection(key) {
      const k = PANEL_SECTIONS.includes(key) ? key : 'conn';
      for (const it of document.querySelectorAll('.pnav-item')) it.classList.toggle('on', it.dataset.sec === k);
      for (const sec of document.querySelectorAll('#panel .psec')) sec.classList.toggle('on', sec.dataset.sec === k);
      try { localStorage.setItem('panelSection', k); } catch (e) { /* 存不下不致命 */ }
      if (k === 'tickets') refreshTickets();
    }

    for (const it of document.querySelectorAll('.pnav-item')) {
      it.addEventListener('click', () => selectPanelSection(it.dataset.sec));
    }
    selectPanelSection((() => { try { return localStorage.getItem('panelSection'); } catch (e) { return 'conn'; } })());

    function connSay(text) {
      const el = document.getElementById('connState');
      if (el) el.textContent = text;
    }

    function syncConnEditorDecor(c) {
      const modeEl = document.getElementById('connEditorMode');
      if (modeEl) {
        if (c) modeEl.textContent = t('conn.editor.editingPrefix', '正在编辑：') + (c.displayName || c.connectionId);
        else modeEl.textContent = t('conn.editor.creating', '新建连接');
      }
      const badgeEl = document.getElementById('connKeyBadge');
      if (badgeEl) {
        badgeEl.className = 'conn-key-badge';
        if (c && c.hasCredential) {
          badgeEl.classList.add(c.keyEncrypted ? 'is-ok' : 'is-warn');
          badgeEl.textContent = c.keyEncrypted ? t('conn.card.keyEnc', 'Key 已加密') : t('conn.card.keyPlain', 'Key 明文');
        } else {
          badgeEl.textContent = t('conn.card.keyNone', '未配 Key');
        }
      }
      const keyInputEl = document.getElementById('connKey');
      if (keyInputEl) {
        keyInputEl.placeholder = (c && c.hasCredential)
          ? t('conn.keyReplacePlaceholder', '留空保持原 Key；输入新值将替换原凭据')
          : t('conn.keyPlaceholder', '仅写入，不回显');
      }
      const dangerTarget = document.getElementById('dangerConnTarget');
      if (dangerTarget) {
        dangerTarget.textContent = c ? (t('conn.dangerTargetPrefix', '当前选中连接：') + (c.displayName || c.connectionId)) : '';
      }
      const cardsBox = document.getElementById('connCards');
      if (cardsBox) {
        for (const card of cardsBox.querySelectorAll('.conn-card')) {
          card.classList.toggle('is-selected', Boolean(c) && card.dataset.connId === c.connectionId);
        }
      }
      const isEdit = Boolean(c);
      const saveBtn = document.getElementById('connSave');
      const newBtn = document.getElementById('connNew');
      const actBtn = document.getElementById('connActivate');
      if (saveBtn) {
        saveBtn.disabled = !isEdit;
        saveBtn.classList.toggle('btn-primary', isEdit);
        saveBtn.classList.toggle('btn-ghost', !isEdit);
      }
      if (newBtn) {
        newBtn.classList.toggle('btn-primary', !isEdit);
        newBtn.classList.toggle('btn-ghost', isEdit);
      }
      if (actBtn) actBtn.disabled = !isEdit;
    }

    function fillConnEditor(connectionId) {
      const c = connItems.find((x) => x.connectionId === connectionId);
      if (!c) return;
      connSelectedId = connectionId;
      const mappedProvider = ['deepseek', 'local', 'custom'].includes(c.providerId) ? c.providerId : 'custom';
      const mappedProtocol = c.protocol === 'anthropic-native' ? 'anthropic-native' : 'openai-compatible';
      document.getElementById('connName').value = c.displayName || '';
      document.getElementById('connProvider').value = mappedProvider;
      document.getElementById('connProtocol').value = mappedProtocol;
      document.getElementById('connUrl').value = c.baseURL || '';
      document.getElementById('connModel').value = c.activeModel || '';
      document.getElementById('connKey').value = '';
      if (connPresetSelect) {
        const normBase = String(c.baseURL || '').trim().replace(/\/+$/, '');
        const matched = Array.from(connPresetSelect.options)
          .map((opt) => getPreset(opt.value))
          .find((p) => p && p.id !== 'custom' && p.providerId === mappedProvider && p.baseURL &&
            p.baseURL.replace(/\/+$/, '') === normBase);
        connPresetSelect.value = matched ? matched.id : 'custom';
      }
      connSay(t('conn.credentialPrefix', '凭据：') + (c.hasCredential ? (c.keyEncrypted ? t('conn.encrypted', '已加密存储') : t('conn.plain', '明文降级存储')) : t('conn.unconfigured', '未配置')) +
        t('conn.testStatusPrefix', '；测试状态：') + ((c.testState && c.testState.status) || 'unverified'));
      if (typeof syncConnEditorDecor === 'function') syncConnEditorDecor(c);
    }

    async function activateConnectionById(id) {
      if (!api || !api.connections || !id) return;
      const r = await api.connections.activate(id);
      if (!r || r.ok === false) return connSay(t('conn.switchFailedPrefix', '切换失败（保持原连接）：') + ((r && r.error) || t('conn.unknownErr', '未知错误')));
      connSelectedId = id;
      connSay(r.swapped ? t('conn.switched', '已切换到该连接') : t('conn.alreadyActive', '该连接已是当前活动连接'));
      await refreshConnections();
      refreshStats();
    }

    async function deleteConnectionById(id) {
      if (!api || !api.connections || !id) return;
      if (id === connActiveId) {
        return connSay(t('conn.card.deleteActiveBlocked', '当前使用中的连接请先切换后再删除'));
      }
      const target = connItems.find((x) => x.connectionId === id);
      const targetName = target ? (target.displayName || id) : id;
      const ok = window.confirm('[' + targetName + '] ' + t('conn.deleteConfirm', '此操作将删除该 Connection，并在该凭据属于 exclusive credential 时删除对应凭据（legacy-mapped 凭据只删除 Connection，不删除 legacy 凭据）。确定继续吗？'));
      if (!ok) return;
      const r = await api.connections.delete(id, true);
      if (!r || r.ok === false) return connSay(t('conn.deleteFailedPrefix', '删除失败：') + ((r && r.error) || t('conn.unknownErr', '未知错误')));
      if (connSelectedId === id) connSelectedId = null;
      connSay(r.credentialDeleted ? t('conn.deletedExclusive', '连接及其独占凭据已删除') : t('conn.deletedKeepCred', '连接已删除（凭据保留：{note}）', { note: r.credentialNote || t('chat.wearUnexecuted', '未删除') }));
      await refreshConnections();
      refreshStats();
    }

    function renderConnCards() {
      const box = document.getElementById('connCards');
      if (!box) return;
      box.textContent = '';
      if (!connItems.length) {
        const empty = document.createElement('div');
        empty.className = 'hint';
        empty.textContent = t('conn.none', '尚无连接');
        box.appendChild(empty);
        return;
      }
      for (const c of connItems) {
        const isActive = c.connectionId === connActiveId;
        const isSelected = c.connectionId === connSelectedId;
        const card = document.createElement('div');
        card.className = 'conn-card' + (isActive ? ' is-active' : '') + (isSelected ? ' is-selected' : '');
        card.dataset.connId = c.connectionId;

        const top = document.createElement('div');
        top.className = 'conn-card-top';
        const nameEl = document.createElement('div');
        nameEl.className = 'conn-card-name';
        nameEl.textContent = c.displayName || c.connectionId;
        top.appendChild(nameEl);
        if (isActive) {
          const actBadge = document.createElement('span');
          actBadge.className = 'conn-pill is-active';
          actBadge.textContent = t('conn.card.active', '使用中');
          top.appendChild(actBadge);
        }
        card.appendChild(top);

        const meta = document.createElement('div');
        meta.className = 'conn-card-meta';
        meta.textContent = (c.providerId || 'custom') + (c.activeModel ? ' · ' + c.activeModel : '');
        card.appendChild(meta);

        const badges = document.createElement('div');
        badges.className = 'conn-card-badges';
        const keyPill = document.createElement('span');
        if (c.hasCredential) {
          keyPill.className = 'conn-pill ' + (c.keyEncrypted ? 'is-ok' : 'is-warn');
          keyPill.textContent = c.keyEncrypted ? t('conn.card.keyEnc', 'Key 已加密') : t('conn.card.keyPlain', 'Key 明文');
        } else {
          keyPill.className = 'conn-pill is-muted';
          keyPill.textContent = t('conn.card.keyNone', '未配 Key');
        }
        badges.appendChild(keyPill);

        const testStatus = (c.testState && c.testState.status) || 'unverified';
        const testPill = document.createElement('span');
        if (testStatus === 'verified') {
          testPill.className = 'conn-pill is-ok';
          testPill.textContent = t('conn.card.verified', '已验证');
        } else if (testStatus === 'failed') {
          testPill.className = 'conn-pill is-danger';
          testPill.textContent = t('conn.card.failed', '验证失败');
        } else {
          testPill.className = 'conn-pill is-muted';
          testPill.textContent = t('conn.card.unverified', '未验证');
        }
        badges.appendChild(testPill);
        card.appendChild(badges);

        const actions = document.createElement('div');
        actions.className = 'conn-card-actions';
        if (!isActive) {
          const btnAct = document.createElement('button');
          btnAct.type = 'button';
          btnAct.className = 'btn-ghost';
          btnAct.textContent = t('conn.activate', '设为当前');
          btnAct.addEventListener('click', () => activateConnectionById(c.connectionId));
          actions.appendChild(btnAct);
        }
        const btnEdit = document.createElement('button');
        btnEdit.type = 'button';
        btnEdit.className = 'btn-ghost';
        btnEdit.textContent = t('conn.card.edit', '编辑');
        btnEdit.addEventListener('click', () => {
          const selEl = document.getElementById('connList');
          if (selEl) selEl.value = c.connectionId;
          fillConnEditor(c.connectionId);
          const ed = document.getElementById('connEditorGroup');
          if (ed && typeof ed.scrollIntoView === 'function') ed.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
        actions.appendChild(btnEdit);

        const btnDel = document.createElement('button');
        btnDel.type = 'button';
        btnDel.className = 'conn-act-del';
        btnDel.textContent = t('conn.card.delete', '删除');
        if (isActive) {
          btnDel.disabled = true;
          btnDel.title = t('conn.card.deleteActiveBlocked', '当前使用中的连接请先切换后再删除');
        } else {
          btnDel.addEventListener('click', () => deleteConnectionById(c.connectionId));
        }
        actions.appendChild(btnDel);
        card.appendChild(actions);
        box.appendChild(card);
      }
    }

    async function refreshConnections() {
      if (!api || !api.connections) return;
      const r = await api.connections.list();
      if (!r || r.ok === false) return connSay(t('conn.listReadFailed', '连接列表读取失败：') + ((r && r.error) || t('conn.unknownErr', '未知错误')));
      connItems = Array.isArray(r.items) ? r.items : [];
      connActiveId = r.activeConnectionId || null;
      const sel = document.getElementById('connList');
      sel.textContent = '';
      for (const c of connItems) {
        const opt = document.createElement('option');
        opt.value = c.connectionId;
        opt.textContent = c.displayName + '（' + c.providerId + ' / ' + c.protocol + '）' +
          (c.connectionId === r.activeConnectionId ? t('conn.activeMarker', ' ★当前') : '');
        sel.appendChild(opt);
      }
      const act = document.getElementById('connActive');
      if (act) act.textContent = '';
      if (connItems.length > 0) {
        const pick = connItems.some((c) => c.connectionId === connSelectedId) ? connSelectedId
          : (connItems.some((c) => c.connectionId === r.activeConnectionId) ? r.activeConnectionId : connItems[0].connectionId);
        sel.value = pick;
        renderConnCards();
        fillConnEditor(pick);
      } else {
        connSelectedId = null;
        renderConnCards();
        syncConnEditorDecor(null);
        connSay(t('conn.none', '尚无连接'));
      }
    }

    function connEditorFields() {
      return {
        displayName: document.getElementById('connName').value.trim(),
        providerId: document.getElementById('connProvider').value,
        protocol: document.getElementById('connProtocol').value,
        baseURL: document.getElementById('connUrl').value.trim(),
        model: document.getElementById('connModel').value.trim()
      };
    }

    document.getElementById('connList').addEventListener('change', (e) => fillConnEditor(e.target.value));

    const connStartNewBtn = document.getElementById('connStartNew');
    if (connStartNewBtn) {
      connStartNewBtn.addEventListener('click', () => {
        connSelectedId = null;
        document.getElementById('connName').value = '';
        document.getElementById('connUrl').value = '';
        document.getElementById('connModel').value = '';
        document.getElementById('connKey').value = '';
        if (connPresetSelect) connPresetSelect.value = 'custom';
        const ph = document.getElementById('presetHint');
        if (ph) ph.textContent = '';
        connSay('');
        syncConnEditorDecor(null);
        const nameEl = document.getElementById('connName');
        if (nameEl) nameEl.focus();
      });
    }

    document.getElementById('connNew').addEventListener('click', async () => {
      if (!api || !api.connections) return;
      const key = document.getElementById('connKey').value;
      const r = await api.connections.create({ ...connEditorFields(), credential: key || undefined });
      if (!r || r.ok === false) return connSay(t('conn.createFailedPrefix', '新建失败：') + ((r && r.error) || t('conn.unknownErr', '未知错误')));
      if (r.connectionId) connSelectedId = r.connectionId;
      document.getElementById('connKey').value = '';
      connSay(t('conn.created', '已新建连接（credential 仅写入，不回显）'));
      await refreshConnections();
    });

    document.getElementById('connSave').addEventListener('click', async () => {
      if (!api || !api.connections || !connSelectedId) return;
      const key = document.getElementById('connKey').value;
      const cur = connItems.find((x) => x.connectionId === connSelectedId);
      if (key && cur && cur.hasCredential) {
        if (!window.confirm(t('conn.overwriteKeyConfirm', '这条连接已经有 Key 了。继续保存会用你刚才输入的 Key 覆盖它 —— 确认要覆盖吗？'))) {
          return;
        }
      }
      const r = await api.connections.update(connSelectedId, connEditorFields(), key || undefined);
      if (!r || r.ok === false) return connSay(t('conn.saveFailedPrefix', '保存失败：') + ((r && r.error) || t('conn.unknownErr', '未知错误')));
      document.getElementById('connKey').value = '';
      connSay(t('conn.saved', '已保存'));
      await refreshConnections();
    });

    document.getElementById('connTest').addEventListener('click', async () => {
      if (!api || !api.connections) return;
      const cur = connSelectedId ? connItems.find((x) => x.connectionId === connSelectedId) : null;
      if (!cur) {
        return connSay(t('conn.testNeedCreate', '当前配置尚未建档，请先点击「＋ 新建连接」保存后再测试'));
      }
      const f = connEditorFields();
      const keyDraft = document.getElementById('connKey').value;
      const curProvider = ['deepseek', 'local', 'custom'].includes(cur.providerId) ? cur.providerId : 'custom';
      const curProtocol = cur.protocol === 'anthropic-native' ? 'anthropic-native' : 'openai-compatible';
      const dirty = keyDraft.length > 0 ||
        f.displayName !== String(cur.displayName || '').trim() ||
        f.providerId !== curProvider ||
        f.protocol !== curProtocol ||
        f.baseURL !== String(cur.baseURL || '').trim() ||
        f.model !== String(cur.activeModel || '').trim();
      if (dirty) {
        return connSay(t('conn.testNeedSave', '表单有未保存改动，请先点击「保存修改」或「＋ 新建连接」后再测试'));
      }
      connSay(t('conn.testing', '测试中…（可能发起一次极小计费请求）'));
      const r = await api.connections.test(connSelectedId);
      if (!r || r.ok === false) return connSay(t('conn.testFailedPrefix', '测试失败：') + ((r && r.error) || t('conn.unknownErr', '未知错误')));
      if (r.status === 'verified') connSay(t('conn.verifiedPrefix', '已验证成功（') + r.phase + '）');
      else if (r.status === 'failed') connSay(t('conn.verifiedFailed', '验证失败（{phase}）：{reason}', { phase: r.phase, reason: r.reason || '' }));
      else connSay(t('conn.unverified', '未验证（证据不足）：{detail}', { detail: r.reason || r.phase }));
      await refreshConnections();
    });

    document.getElementById('connActivate').addEventListener('click', async () => {
      if (!api || !api.connections || !connSelectedId) return;
      const r = await api.connections.activate(connSelectedId);
      if (!r || r.ok === false) return connSay(t('conn.switchFailedPrefix', '切换失败（保持原连接）：') + ((r && r.error) || t('conn.unknownErr', '未知错误')));
      connSay(r.swapped ? t('conn.switched', '已切换到该连接') : t('conn.alreadyActive', '该连接已是当前活动连接'));
      await refreshConnections();
      refreshStats();
    });

    function armDangerButton(btn, onFire) {
      if (!btn) return;
      let state = 'idle';
      let timer = null;
      let tick = null;
      let label = btn.textContent;
      const reset = () => {
        state = 'idle';
        if (timer) { clearTimeout(timer); timer = null; }
        if (tick) { clearInterval(tick); tick = null; }
        btn.classList.remove('armed', 'cooling');
        btn.disabled = false;
        btn.textContent = label;
      };
      btn.addEventListener('click', () => {
        if (state === 'cooling') return;
        if (state === 'idle') {
          state = 'cooling';
          label = btn.textContent;
          btn.classList.add('cooling');
          btn.disabled = true;
          let left = 5;
          btn.textContent = t('danger.cooling') + '（' + left + 's）';
          tick = setInterval(() => {
            left -= 1;
            if (left > 0) { btn.textContent = t('danger.cooling') + '（' + left + 's）'; return; }
            if (tick) { clearInterval(tick); tick = null; }
            state = 'armed';
            btn.disabled = false;
            btn.classList.remove('cooling');
            btn.classList.add('armed');
            btn.textContent = t('danger.armAgain');
            timer = setTimeout(reset, 8000);
          }, 1000);
          return;
        }
        reset();
        onFire();
      });
    }

    async function doDeleteConnection() {
      await deleteConnectionById(connSelectedId);
    }
    armDangerButton(document.getElementById('connDelete'), doDeleteConnection);

    async function saveSttConfig() {
      if (!api || !api.stt || typeof api.stt.setConfig !== 'function') return;
      const el = (id) => document.getElementById(id);
      const patch = {
        endpoint: el('sttUrl') ? el('sttUrl').value.trim() : '',
        model: el('sttModel') ? el('sttModel').value.trim() : '',
        lang: el('sttLang') ? el('sttLang').value : ''
      };
      const key = el('sttKey') ? el('sttKey').value.trim() : '';
      if (key) patch.credential = key;

      let r = null;
      try { r = await api.stt.setConfig(patch); } catch (e) { r = null; }
      const statusEl = document.getElementById('sttStatus');
      if (r && r.ok) {
        if (el('sttKey')) el('sttKey').value = '';
        if (statusEl) statusEl.textContent = t('stt.saved', '已保存');
        await refreshSttPanel();
      } else if (statusEl) {
        statusEl.textContent = r && r.errorType === 'config_write_failed'
          ? t('stt.configSaveFailed', '语音识别设置保存失败')
          : ((r && r.error) ? String(r.error) : t('stt.failed', '识别失败'));
      }
    }

    async function clearSttKey() {
      if (!api || !api.stt || typeof api.stt.clearKey !== 'function') return;
      try { await api.stt.clearKey(); } catch (e) { /* 清不掉就下次再清 */ }
      await refreshSttPanel();
    }

    {
      const presetEl = document.getElementById('sttPreset');
      if (presetEl) {
        presetEl.addEventListener('change', () => {
          const p = STT_PRESETS[presetEl.value];
          if (!p) return;
          const url = document.getElementById('sttUrl');
          const model = document.getElementById('sttModel');
          if (url) url.value = p.endpoint;
          if (model) model.value = p.model;
        });
      }
      const saveBtn = document.getElementById('sttSave');
      if (saveBtn) saveBtn.addEventListener('click', saveSttConfig);
      const clearBtn = document.getElementById('sttClearKey');
      if (clearBtn) clearBtn.addEventListener('click', clearSttKey);
      refreshSttPanel();
    }

    let previewStatusState = 'idle';
    const previewPlayer = (typeof window !== 'undefined' && window.TtsPlayer && typeof window.TtsPlayer.createTtsPlayer === 'function')
      ? window.TtsPlayer.createTtsPlayer({
          api,
          stripState: typeof stripState === 'function' ? stripState : null,
          onStart: () => {
            if (previewStatusState !== 'error') {
              previewStatusState = 'playing';
              const st = document.getElementById('ttsStatus');
              if (st) {
                st.classList.remove('is-warn');
                st.textContent = t('tts.previewing', '正在试听…');
              }
            }
          },
          onEnd: () => {
            if (previewStatusState === 'playing') {
              previewStatusState = 'idle';
              const st = document.getElementById('ttsStatus');
              if (st) {
                st.classList.remove('is-warn');
                st.textContent = t('tts.previewDone', '试听完成');
              }
            }
          },
          onError: (errType) => {
            previewStatusState = 'error';
            const st = document.getElementById('ttsStatus');
            if (st) {
              st.classList.add('is-warn');
              st.textContent = t('tts.previewFailed', '试听失败') + ' (' + errType + ')';
            }
          }
        })
      : null;

    function readTtsFormPatch() {
      const el = (id) => document.getElementById(id);
      const patch = {
        mode: el('ttsMode') ? el('ttsMode').value : 'off',
        provider: currentTtsProvider,
        autoSpeak: el('ttsAutoSpeak') ? el('ttsAutoSpeak').checked : true,
        endpoint: el('ttsUrl') ? el('ttsUrl').value.trim() : '',
        model: el('ttsModel') ? el('ttsModel').value.trim() : '',
        voice: el('ttsVoice') ? el('ttsVoice').value.trim() : '',
        speed: el('ttsSpeed') ? Number(el('ttsSpeed').value || 1.0) : 1.0,
        responseFormat: el('ttsFormat') ? el('ttsFormat').value : 'mp3',
        browserVoice: el('ttsBrowserVoice') ? el('ttsBrowserVoice').value : '',
        browserRate: el('ttsBrowserRate') ? Number(el('ttsBrowserRate').value || 1.0) : 1.0,
        browserPitch: el('ttsBrowserPitch') ? Number(el('ttsBrowserPitch').value || 1.0) : 1.0
      };
      const key = el('ttsKey') ? el('ttsKey').value.trim() : '';
      if (key) patch.credential = key;
      return patch;
    }

    async function saveTtsConfig(opts = {}) {
      const silentStatus = Boolean(opts && opts.silentStatus);
      if (!api || !api.tts || typeof api.tts.setConfig !== 'function') return false;
      const patch = readTtsFormPatch();
      let r = null;
      try { r = await api.tts.setConfig(patch); } catch { r = null; }
      const statusEl = document.getElementById('ttsStatus');
      if (r && r.ok) {
        const keyEl = document.getElementById('ttsKey');
        if (keyEl) keyEl.value = '';
        await refreshTtsPanel();
        if (previewPlayer && typeof previewPlayer.refreshConfig === 'function') {
          await previewPlayer.refreshConfig();
        }
        if (!silentStatus && statusEl) statusEl.textContent = t('tts.saved', '已保存');
        return true;
      }
      if (statusEl) {
        statusEl.textContent = (r && r.error) ? String(r.error) : t('tts.saveFailed', '声音输出设置保存失败');
      }
      return false;
    }

    async function clearTtsKey() {
      if (!api || !api.tts || typeof api.tts.clearKey !== 'function') return;
      try { await api.tts.clearKey(); } catch {}
      await refreshTtsPanel();
    }

    async function previewTts() {
      // 试听前先静默保存当前表单配置，随后直接走 TtsPlayer 试听短句（绝不调用 api.send / Brain.ask）
      const patch = readTtsFormPatch();
      const statusEl = document.getElementById('ttsStatus');
      if (patch.mode === 'off') {
        if (statusEl) statusEl.textContent = t('tts.previewNeedMode', '请先选择输出模式（云端 / 本地 / 浏览器内置）后再试听');
        return;
      }
      const ok = await saveTtsConfig({ silentStatus: true });
      if (!ok || !previewPlayer) return;
      previewStatusState = 'playing';
      if (statusEl) {
        statusEl.classList.remove('is-warn');
        statusEl.textContent = t('tts.previewing', '正在试听…');
      }
      previewPlayer.speakPreview(t('tts.previewSample', '你好呀，我是初澜。这段声音来自本地试听，不会写入记忆。'), patch);
    }

    {
      const ttsModeEl = document.getElementById('ttsMode');
      if (ttsModeEl) {
        ttsModeEl.addEventListener('change', () => {
          syncTtsModeVisibility();
          if (ttsModeEl.value === 'off') {
            previewStatusState = 'idle';
            if (previewPlayer) previewPlayer.stop('mode_off');
          }
          saveTtsConfig({ silentStatus: true });
        });
      }
      const ttsAutoEl = document.getElementById('ttsAutoSpeak');
      if (ttsAutoEl) {
        ttsAutoEl.addEventListener('change', () => {
          saveTtsConfig({ silentStatus: true });
        });
      }
      for (const id of ['ttsBrowserVoice', 'ttsBrowserRate', 'ttsBrowserPitch']) {
        const ctrl = document.getElementById(id);
        if (ctrl) {
          ctrl.addEventListener('change', () => {
            const m = document.getElementById('ttsMode');
            if (m && m.value === 'browser') saveTtsConfig({ silentStatus: true });
          });
        }
      }
      const ttsPresetEl = document.getElementById('ttsPreset');
      if (ttsPresetEl) {
        ttsPresetEl.addEventListener('change', () => {
          const p = TTS_PRESETS[ttsPresetEl.value];
          if (!p) return;
          const el = (id) => document.getElementById(id);
          currentTtsProvider = p.provider || 'openai';
          if (el('ttsMode')) el('ttsMode').value = p.mode;
          if (el('ttsUrl')) el('ttsUrl').value = p.endpoint;
          if (el('ttsModel')) el('ttsModel').value = p.model;
          if (el('ttsVoice')) el('ttsVoice').value = p.voice;
          syncTtsProviderPlaceholders();
          syncTtsModeVisibility();
        });
      }
      const ttsUrlEl = document.getElementById('ttsUrl');
      if (ttsUrlEl) {
        const onUrlInput = () => {
          const inferred = inferTtsProviderFromUrl(ttsUrlEl.value);
          if (inferred && inferred !== currentTtsProvider) {
            currentTtsProvider = inferred;
            syncTtsProviderPlaceholders();
          }
        };
        ttsUrlEl.addEventListener('input', onUrlInput);
        ttsUrlEl.addEventListener('change', onUrlInput);
      }
      const ttsSaveBtn = document.getElementById('ttsSave');
      if (ttsSaveBtn) ttsSaveBtn.addEventListener('click', () => saveTtsConfig());
      const ttsPreviewBtn = document.getElementById('ttsPreview');
      if (ttsPreviewBtn) ttsPreviewBtn.addEventListener('click', previewTts);
      const ttsStopBtn = document.getElementById('ttsStopPreview');
      if (ttsStopBtn) {
        ttsStopBtn.addEventListener('click', () => {
          previewStatusState = 'stopped';
          if (previewPlayer) previewPlayer.stop('preview_stop');
          else if (api && api.tts && typeof api.tts.stop === 'function') api.tts.stop('preview_stop');
          const st = document.getElementById('ttsStatus');
          if (st) {
            st.classList.remove('is-warn');
            st.textContent = t('tts.previewStopped', '已停止试听');
          }
        });
      }
      const ttsClearBtn = document.getElementById('ttsClearKey');
      if (ttsClearBtn) ttsClearBtn.addEventListener('click', clearTtsKey);
      if (typeof window !== 'undefined' && window.speechSynthesis && 'onvoiceschanged' in window.speechSynthesis) {
        window.speechSynthesis.addEventListener('voiceschanged', () => {
          const curSel = document.getElementById('ttsBrowserVoice');
          populateBrowserVoices(curSel ? curSel.value : '');
        });
      }
      refreshTtsPanel();
    }

    document.getElementById('keySave').addEventListener('click', async () => {
      const v = document.getElementById('keyInput').value.trim();
      if (!v) return;
      if (api) {
        const r = await api.setKey(v);
        if (r && r.ok === false) return say(t('say.saveKeyFailed', '保存 Key 失败：') + r.error);
        document.getElementById('keyInput').value = '';
        if (keyDetectHint) keyDetectHint.textContent = '';
        pendingQuickDetect = null;
      }
      refreshStats();
      await refreshConnections();
      say(t('say.nowCanTalk', '好啦，现在能跟我说话了~'));
    });

    document.getElementById('openCfg').addEventListener('click', () => api && api.openConfig());

    async function doResetSelf() {
      if (!api || !api.resetSelfLedger) return;
      const ok = window.confirm(t('danger.resetConfirm', '这会删除初澜出生以来的成长档案，并把她视为一次新的出生。确定继续吗？'));
      if (!ok) return;
      const res = await api.resetSelfLedger(true);
      if (!res || !res.ok) return say(t('say.resetFailed', '成长档案重置失败：') + ((res && res.error) || t('conn.unknownErr', '未知错误')));
      refreshStats();
      say(t('say.reacquaint', '好，我们从现在重新认识。'));
    }
    armDangerButton(document.getElementById('resetSelf'), doResetSelf);

    function openPanel() {
      closeOtherOverlays('panel');
      panel.classList.remove('hidden');
      syncMotionPriority();
      syncPanelViewport();
      refreshStats();
      refreshConnections();
      refreshMem();
      refreshTickets();
      const refreshWardrobeFn = getRefreshWardrobe();
      if (typeof refreshWardrobeFn === 'function') refreshWardrobeFn();
      renderSandboxPanel();
      refreshSttPanel();
      refreshTtsPanel();
    }

    function closePanel() {
      panel.classList.add('hidden');
      syncMotionPriority();
      syncPanelViewport();
    }
    if (panel) panel.addEventListener('contextmenu', (e) => { e.preventDefault(); closePanel(); });

    if (langSelect) {
      if (typeof UI_LOCALE !== 'undefined' && UI_LOCALE) langSelect.value = UI_LOCALE;
      langSelect.addEventListener('change', () => {
        setLocale(langSelect.value);
        renderI18nPanel();
        renderProviderPanel();
        const chatTitleEl = document.getElementById('chatTitle');
        if (chatTitleEl) chatTitleEl.textContent = t('chat.title');
        refreshConnections();
        refreshMem();
        refreshTickets();
        const refreshWardrobeFn = getRefreshWardrobe();
        if (typeof refreshWardrobeFn === 'function') refreshWardrobeFn();
        refreshStats();
      });
    }
    renderI18nPanel();
    renderProviderPanel();
    refreshConnections();

    return {
      openPanel,
      closePanel,
      selectPanelSection,
      renderI18nPanel,
      renderProviderPanel,
      renderTimezonePanel,
      renderSandboxPanel,
      refreshStats,
      refreshMem,
      refreshTickets,
      refreshConnections,
      refreshSttPanel,
      refreshTtsPanel,
      refreshLifeMechanisms,
      renderObsGroups,
      refreshDreams,
      setCompassBirthAt: (v) => { compassBirthAt = v; }
    };
  }

  if (typeof window !== 'undefined') {
    window.LifeUiSettings = { initSettings, PANEL_SECTIONS, STT_PRESETS, TTS_PRESETS };
  }
})();

(() => {
  /**
   * 衣柜面板、合法穿戴 ID 词表与成套穿搭智能建议控制器（UX-02b / P0-6）。
   */
  function initWardrobe(ctx) {
    const {
      api, t, say, setMarkContext, STATES,
      closeOtherOverlays, syncMotionPriority, syncPanelViewport,
      completeOutfit, planOutfit, bindPanelDrag
    } = ctx;

    let knownWear = new Set();
    let wearCandidates = [];

    function setKnownWear(ids) {
      knownWear = new Set(ids || []);
      wearCandidates = [...knownWear].map(id => 'wear:' + String(id).toLowerCase());
      setMarkContext({ STATES, knownWear, wearCandidates });
    }

    function wearIdsFrom(cat) {
      const itemIds = Object.keys(cat.items).flatMap(s => cat.items[s].map(i => i.id));
      const presetIds = Object.keys(cat.presets);
      const offIds = (cat.slots || [])
        .filter(s => !s.required)
        .map(s => 'off_' + String(s.id).toLowerCase());
      return itemIds.concat(presetIds, offIds);
    }

    /* ---------- 智能成套建议（v1.0 UX-02b / P0-6） ---------- */
    const wdSuggest = document.getElementById('wdSuggest');
    const wdSuggestText = document.getElementById('wdSuggestText');
    const wdSuggestBtn = document.getElementById('wdSuggestBtn');
    let wdAnchor = null;
    let wdPendingPlan = [];

    function wdCatalogLookup(cat) {
      const map = {};
      for (const [s, arr] of Object.entries((cat && cat.items) || {})) {
        for (const it of (arr || [])) map[it.id] = { slot: s, name: it.name };
      }
      return map;
    }

    function updateOutfitSuggest(cat) {
      if (!wdSuggest) return;
      wdPendingPlan = [];
      const hide = () => { wdSuggest.classList.add('hidden'); };
      if (!wdAnchor || !cat || !cat.equip) return hide();
      const lookup = wdCatalogLookup(cat);
      const desired = completeOutfit(cat.equip, lookup, wdAnchor);
      const plan = desired ? planOutfit(cat.equip, desired) : [];
      const names = plan
        .filter(p => !p.itemId.startsWith('off_'))
        .map(p => t('wardrobe.item.' + p.itemId, (lookup[p.itemId] && lookup[p.itemId].name) || p.itemId));
      if (!plan.length || !names.length) return hide();
      wdPendingPlan = plan;
      wdSuggestText.textContent = t('wardrobe.suggestPrefix') + names.join(' + ');
      wdSuggestBtn.textContent = t('wardrobe.applyComplete');
      wdSuggest.classList.remove('hidden');
    }

    if (wdSuggestBtn) wdSuggestBtn.addEventListener('click', async () => {
      const hint = document.getElementById('wdHint');
      let allOk = true;
      try {
        for (const op of wdPendingPlan) {
          const val = op.itemId.startsWith('off_') ? null : op.itemId;
          const r = await api.wardrobeSet(op.slot, val);
          if (!r || !r.ok) {
            if (hint) hint.textContent = t('wardrobe.completeFailed') + ((r && r.error) || '');
            allOk = false;
            break;
          }
        }
        if (allOk && hint) hint.textContent = t('wardrobe.completeSuccess');
      } catch (e) {
        if (hint) hint.textContent = t('wardrobe.completeFailed') + e.message;
      }
      wdAnchor = null;
      wdPendingPlan = [];
      if (wdSuggest) wdSuggest.classList.add('hidden');
      refreshWardrobe();
    });

    async function refreshWardrobe() {
      const presetBox = document.getElementById('wdPresets');
      const accBox = document.getElementById('wdAccessories');
      const accTitle = document.getElementById('wdAccessoriesTitle');
      const slotBox = document.getElementById('wdSlots');
      const nowBox = document.getElementById('wdCurrent');
      presetBox.textContent = '';
      if (accBox) accBox.textContent = '';
      slotBox.textContent = '';
      if (nowBox) nowBox.textContent = '';
      if (!api) {
        slotBox.textContent = t('wd.preview');
        const empty = document.createElement('div');
        empty.className = 'wd-empty';
        empty.textContent = t('wd.preview');
        presetBox.appendChild(empty);
        return;
      }
      let st;
      try { st = await api.wardrobeState(); } catch { st = null; }
      const cat = st && st.catalog;
      if (!cat) {
        slotBox.textContent = t('wd.notInit');
        const empty = document.createElement('div');
        empty.className = 'wd-empty';
        empty.textContent = t('wd.notInit');
        presetBox.appendChild(empty);
        return;
      }

      setKnownWear(wearIdsFrom(cat));

      if (nowBox) {
        nowBox.textContent = '';
        const headRow = document.createElement('div');
        headRow.className = 'wd-now-head';
        const head = document.createElement('span');
        head.className = 'wd-now-label';
        head.textContent = t('wd.now');
        headRow.appendChild(head);

        const chipsWrap = document.createElement('div');
        chipsWrap.className = 'wd-now-chips';
        const nameOf = {};
        for (const arr of Object.values(cat.items)) for (const i of arr) nameOf[i.id] = i.name;
        let equippedCount = 0;
        for (const s of cat.slots) {
          const id = cat.equip[s.id];
          if (!id) continue;
          equippedCount += 1;
          const chip = document.createElement('span');
          chip.className = 'wd-now-chip';
          chip.textContent = t('wardrobe.item.' + id, (nameOf[id] || id));
          chipsWrap.appendChild(chip);
        }
        if (equippedCount > 0) {
          const countEl = document.createElement('span');
          countEl.className = 'wd-now-count';
          countEl.textContent = String(equippedCount);
          headRow.appendChild(countEl);
        } else {
          const emptyNow = document.createElement('span');
          emptyNow.className = 'wd-now-empty';
          emptyNow.textContent = t('wd.emptyNow');
          chipsWrap.appendChild(emptyNow);
        }
        nowBox.appendChild(headRow);
        nowBox.appendChild(chipsWrap);
      }

      for (const [pid, pname] of Object.entries(cat.presets)) {
        const b = document.createElement('button');
        b.type = 'button';
        const isWip = Array.isArray(cat.wipPresets) && cat.wipPresets.includes(pid);
        const isOn = cat.preset === pid;
        const localizedPname = t('wardrobe.preset.' + pid, pname);
        b.textContent = isWip ? localizedPname + t('wardrobe.wipSuffix', ' (待制作)') : localizedPname;
        b.className = 'wd-preset' + (isOn ? ' on' : '') + (isWip ? ' wd-wip' : '');
        b.setAttribute('aria-pressed', isOn ? 'true' : 'false');
        if (isWip) {
          b.title = t('wardrobe.wipTitle', '点阵元素重构中，晚上台式机制作');
        }
        b.addEventListener('click', async () => {
          wdAnchor = null;
          if (isWip) {
            say(t('wardrobe.wipHint', '这两套衣服里面的点阵元素正在重做中，晚上换上~'));
            return;
          }
          const r = await api.wardrobePreset(pid);
          if (!r.ok) say(t('wardrobe.wearFailed', '这套我换不上：') + r.error);
          refreshWardrobe();
        });
        presetBox.appendChild(b);
      }

      if (accBox) {
        const accItems = (cat.items && cat.items.accessory) || [];
        const curAcc = cat.equip ? cat.equip.accessory : null;
        if (accTitle) accTitle.classList.toggle('hidden', accItems.length === 0);
        accBox.classList.toggle('hidden', accItems.length === 0);
        for (const it of accItems) {
          const b = document.createElement('button');
          b.type = 'button';
          const isOn = curAcc === it.id;
          b.className = 'wd-acc-btn' + (isOn ? ' on' : '');
          b.dataset.itemId = it.id;
          b.setAttribute('aria-pressed', isOn ? 'true' : 'false');
          b.textContent = t('wardrobe.item.' + it.id, it.name);
          b.addEventListener('click', async () => {
            wdAnchor = null;
            const nextVal = isOn ? null : it.id;
            const r = await api.wardrobeSet('accessory', nextVal);
            if (!r || !r.ok) {
              say((nextVal ? t('wardrobe.putOnFailed') : t('wardrobe.offFailed')) + ((r && r.error) || ''));
            }
            refreshWardrobe();
          });
          accBox.appendChild(b);
        }
      }

      for (const slot of cat.slots) {
        const items = cat.items[slot.id] || [];
        if (!items.length) continue;
        const row = document.createElement('div');
        row.className = 'wd-row';
        const label = document.createElement('span');
        label.className = 'wd-slot';
        label.textContent = t('wardrobe.slot.' + slot.id, slot.name);
        row.appendChild(label);

        const cur = cat.equip[slot.id];
        for (const it of items) {
          const b = document.createElement('button');
          b.className = 'wd-item' + (cur === it.id ? ' on' : '');
          const itemName = t('wardrobe.item.' + it.id, it.name);
          b.title = itemName + '（' + it.id + '）';
          if (it.file) {
            const im = document.createElement('img');
            im.src = 'assets/character/' + it.file;
            im.alt = '';
            b.appendChild(im);
          }
          const nm = document.createElement('span');
          nm.textContent = itemName;
          b.appendChild(nm);
          b.addEventListener('click', async () => {
            if (!slot.required && cur === it.id) {
              wdAnchor = null;
              const ro = await api.wardrobeSet(slot.id, null);
              if (!ro.ok) say(t('wardrobe.offFailed', '这件脱不掉：') + ro.error);
              refreshWardrobe();
              return;
            }
            wdAnchor = it.id;
            const target = { ...cat.equip, [slot.id]: it.id };
            if (slot.id === 'dress') { target.top = null; target.bottom = null; }
            if (slot.id === 'top' || slot.id === 'bottom') { target.dress = null; }
            /* 🔴 2026-12-01 审计 B4（P1）：`planOutfit` 只遍历 BASIC_SLOTS
             *   （socks / dress / top / bottom / outerwear / shoes），
             *   对 hair / hairAccessory / accessory 恒返回空数组 `[]`。
             *   于是这三类脱下之后在 UI 里**永远无法重新穿上**（点了没反应，连报错都没有）。
             *
             * ## 为什么只有上下装/连衣裙走 planOutfit
             *   那个函数的全部价值在 dress ↔ top/bottom 的互斥序：
             *   off_ 先行、逐槽落子，保证每个中间态都过既有校验器。
             *   头发、发饰、颈饰不参与任何互斥，走它只会得到空计划。
             *
             * ## 为什么不直接对全槽位都调 wardrobeSet
             *   那样会绕过互斥序：先穿 dress 再脱 top 的中间态会被校验器拒，
             *   用户看到的是「一键成套后某件没穿上」——所以两个分支都在。
             */
            const MUTEX_SLOTS = ['dress', 'top', 'bottom'];
            const plan = MUTEX_SLOTS.includes(slot.id)
              ? planOutfit(cat.equip, target)
              : [{ slot: slot.id, itemId: it.id }];
            let r = { ok: true };
            for (const op of plan) {
              r = await api.wardrobeSet(op.slot, op.itemId.startsWith('off_') ? null : op.itemId);
              if (!r.ok) break;
            }
            if (!r.ok) say(t('wardrobe.putOnFailed', '这件穿不上：') + r.error);
            refreshWardrobe();
          });
          row.appendChild(b);
        }
        if (!slot.required) {
          const off = document.createElement('button');
          off.textContent = t('wd.off');
          off.className = 'wd-off' + (cur ? '' : ' on');
          off.addEventListener('click', async () => {
            wdAnchor = null;
            const r = await api.wardrobeSet(slot.id, null);
            if (!r.ok) say(t('wardrobe.offFailed', '这件脱不掉：') + r.error);
            refreshWardrobe();
          });
          row.appendChild(off);
        }
        slotBox.appendChild(row);
      }

      updateOutfitSuggest(cat);
    }

    function toggleWardrobe(on) {
      const wd = document.getElementById('wardrobe');
      if (!wd) return;
      const showIt = on ?? wd.classList.contains('hidden');
      if (showIt) closeOtherOverlays('wardrobe');
      wd.classList.toggle('hidden', !showIt);
      if (showIt) refreshWardrobe();
      syncMotionPriority();
      syncPanelViewport();
    }

    const wdEl = document.getElementById('wardrobe');
    bindPanelDrag(wdEl);
    if (wdEl) {
      wdEl.addEventListener('contextmenu', (e) => { e.preventDefault(); toggleWardrobe(false); });
    }

    return {
      setKnownWear,
      wearIdsFrom,
      wdCatalogLookup,
      updateOutfitSuggest,
      refreshWardrobe,
      toggleWardrobe,
      getWearContext: () => ({ STATES, knownWear, wearCandidates })
    };
  }

  if (typeof window !== 'undefined') {
    window.LifeUiWardrobe = { initWardrobe };
  }
})();

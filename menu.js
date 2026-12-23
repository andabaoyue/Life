(() => {
  const api = window.deskpetMenu;
  const menuEl = document.getElementById('menu');

  if (api && typeof api.onRender === 'function') {
    api.onRender((payload) => {
      const labels = (payload && payload.labels && typeof payload.labels === 'object') ? payload.labels : {};
      for (const [act, text] of Object.entries(labels)) {
        if (typeof text !== 'string') continue;
        const item = menuEl ? menuEl.querySelector(`[data-act="${act}"]`) : null;
        if (item) item.textContent = text;
      }
    });
  }

  if (menuEl) {
    menuEl.addEventListener('click', (e) => {
      const item = (e.target && typeof e.target.closest === 'function') ? e.target.closest('[data-act]') : null;
      const act = (item && item.dataset && item.dataset.act) || '';
      if (!act) return;
      if (api && typeof api.select === 'function') api.select(act);
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && api && typeof api.close === 'function') {
      api.close();
    }
  });

  window.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (api && typeof api.close === 'function') api.close();
  });
})();

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('deskpetMenu', {
  onRender: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.removeAllListeners('menu-render');
    ipcRenderer.on('menu-render', (_e, payload) => cb(payload));
  },
  select: (act) => ipcRenderer.send('menu-select', String(act || '')),
  close: () => ipcRenderer.send('menu-close')
});

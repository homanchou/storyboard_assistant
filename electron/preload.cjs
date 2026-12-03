/**
 * What the app's pages may ask of the desktop app (the window is sandboxed: no Node here). See main.cjs.
 * Typed in src/editor/Updates.tsx.
 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('storyboardApp', {
  info: () => ipcRenderer.invoke('update:info'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateProgress: (callback) => {
    const f = (_e, p) => callback(p)
    ipcRenderer.on('update:progress', f)
    return () => ipcRenderer.removeListener('update:progress', f)
  },
})

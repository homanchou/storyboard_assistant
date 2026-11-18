const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('storyboardDesktop', {
  platform: process.platform,
  chooseProjectFolder: () => ipcRenderer.invoke('project:choose'),
  getCurrentProject: () => ipcRenderer.invoke('project:get-current'),
  refreshProject: () => ipcRenderer.invoke('project:refresh'),
  saveWorkspace: (workspace) => ipcRenderer.invoke('project:save-workspace', workspace),
  writeImport: (input) => ipcRenderer.invoke('project:write-import', input),
  saveGeneration: (input) => ipcRenderer.invoke('project:save-generation', input),
  showInFolder: (relativePath) => ipcRenderer.invoke('project:show-in-folder', relativePath),
  onProjectChanged: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('project:changed', listener)
    return () => ipcRenderer.removeListener('project:changed', listener)
  },
})

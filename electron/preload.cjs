const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('storyboardDesktop', {
  platform: process.platform,
  getAppState: () => ipcRenderer.invoke('app:get-state'),
  chooseWorkspaceRoot: () => ipcRenderer.invoke('settings:choose-workspace'),
  setWorkspaceRoot: (rootPath) => ipcRenderer.invoke('settings:set-workspace', rootPath),
  createProject: (input) => ipcRenderer.invoke('project:create', input),
  openProject: (rootPath) => ipcRenderer.invoke('project:open', rootPath),
  getCurrentProject: () => ipcRenderer.invoke('project:get-current'),
  refreshProject: () => ipcRenderer.invoke('project:refresh'),
  saveWorkspace: (workspace) => ipcRenderer.invoke('project:save-workspace', workspace),
  writeImport: (input) => ipcRenderer.invoke('project:write-import', input),
  saveGeneration: (input) => ipcRenderer.invoke('project:save-generation', input),
  showInFolder: (relativePath) => ipcRenderer.invoke('project:show-in-folder', relativePath),
  openProjectFolder: () => ipcRenderer.invoke('project:open-folder'),
  openWorkspaceFolder: () => ipcRenderer.invoke('workspace:open-folder'),
  onProjectChanged: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('project:changed', listener)
    return () => ipcRenderer.removeListener('project:changed', listener)
  },
})

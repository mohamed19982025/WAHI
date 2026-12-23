const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('posAPI', {
  verifyStartupPin: pin => ipcRenderer.invoke('auth:verify-startup-pin', pin),
  getSecuritySettings: () => ipcRenderer.invoke('security:get-settings'),
  updateSecuritySettings: settings => ipcRenderer.invoke('security:update-settings', settings),
  loadData: () => ipcRenderer.invoke('data:load'),
  saveData: data => ipcRenderer.invoke('data:save', data),
  loadShifts: () => ipcRenderer.invoke('shifts:load'),
  saveShifts: shifts => ipcRenderer.invoke('shifts:save', shifts),
  openShiftsFolder: () => ipcRenderer.invoke('shifts:open-folder'),
  listPrinters: () => ipcRenderer.invoke('printers:list'),
  printJob: payload => ipcRenderer.invoke('print:job', payload),
  exportBackup: () => ipcRenderer.invoke('backup:export'),
  importBackup: () => ipcRenderer.invoke('backup:import'),
  getRecoveryNotice: () => ipcRenderer.invoke('system:recovery-notice'),
  quitApp: () => ipcRenderer.invoke('app:quit')
});

const { contextBridge, ipcRenderer } = require('electron');

// 只暴露最小、安全的接口给渲染进程
contextBridge.exposeInMainWorld('electronAPI', {
  getData: () => ipcRenderer.invoke('data:get'),
  saveData: (data) => ipcRenderer.invoke('data:save', data),
  getDataPath: () => ipcRenderer.invoke('app:dataPath'),
  getLocation: () => ipcRenderer.invoke('data:location'),
  chooseDataDir: () => ipcRenderer.invoke('data:chooseDir'),
  resetDataDir: () => ipcRenderer.invoke('data:resetDir'),
  openDataFolder: () => ipcRenderer.invoke('data:openFolder'),
  openMini: (status) => ipcRenderer.invoke('mini:open', status),
  closeMini: () => ipcRenderer.invoke('mini:close'),
  getWeather: () => ipcRenderer.invoke('weather:get'),
  setWeatherCity: (city) => ipcRenderer.invoke('weather:setCity', city),
  getPrefs: () => ipcRenderer.invoke('app:prefs'),
  setViewPrefs: (prefs) => ipcRenderer.invoke('app:setViewPrefs', prefs),
  openGuide: () => ipcRenderer.invoke('app:openGuide'),
  setAutoLaunch: (v) => ipcRenderer.invoke('app:setAutoLaunch', v),
  setMiniOnBoot: (v, status) => ipcRenderer.invoke('app:setMiniOnBoot', v, status),
  exportData: (content, format) => ipcRenderer.invoke('data:export', content, format),
  importData: () => ipcRenderer.invoke('data:import'),
  onDataChanged: (cb) => { ipcRenderer.on('data:changed', () => cb()); },
  onMiniColumn: (cb) => { ipcRenderer.on('mini:column', (_e, status) => cb(status)); }
});

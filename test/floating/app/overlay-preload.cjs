'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('edge', {
  getState: () => ipcRenderer.invoke('test:state'),
  // What src/main/preload.cjs needs for the floating rings.
  floatStart: (providerId, at) => ipcRenderer.send('edge:float-start', providerId, at),
  floatMove: (at) => ipcRenderer.send('edge:float-move', at),
  floatEnd: (at) => ipcRenderer.send('edge:float-end', at),
  floatDock: (providerId, index) => ipcRenderer.send('edge:float-dock', providerId, index),
  onFloating: (callback) => {
    const listener = (_event, list) => callback(list);
    ipcRenderer.on('edge:floating', listener);
    return () => ipcRenderer.removeListener('edge:floating', listener);
  },
});

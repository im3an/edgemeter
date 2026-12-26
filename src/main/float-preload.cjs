'use strict';

// The only bridge between a floating ring and the main process (src/main/floating.js).

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('floatRing', {
  send: (message) => ipcRenderer.send('float:up', message),
  on: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('A callback is required');
    ipcRenderer.on('float:down', (_event, message) => callback(message));
  },
});

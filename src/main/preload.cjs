'use strict';

// The only bridge between the overlay page and the main process (docs/architecture.md).

const { contextBridge, ipcRenderer } = require('electron');

let interactive = false;

// The main process checks that this page is alive while it holds the clicks.
ipcRenderer.on('edge:ping', () => ipcRenderer.send('edge:pong', interactive));

const subscribe = (channel) => (callback) => {
  if (typeof callback !== 'function') throw new TypeError('A callback is required');
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
};

contextBridge.exposeInMainWorld('edge', {
  getState: () => ipcRenderer.invoke('edge:get-state'),
  saveSettings: (settings) => ipcRenderer.invoke('edge:save-settings', settings),
  refresh: () => ipcRenderer.invoke('edge:refresh'),
  setSecret: (providerId, value) => ipcRenderer.invoke('edge:set-secret', providerId, value),
  testProvider: (providerId) => ipcRenderer.invoke('edge:test-provider', providerId),
  getWelcome: () => ipcRenderer.invoke('edge:get-welcome'),
  connectClaudeLimits: () => ipcRenderer.invoke('edge:connect-claude-limits'),
  disconnectClaudeLimits: () => ipcRenderer.invoke('edge:disconnect-claude-limits'),
  setHotkeySuspended: (value) => ipcRenderer.send('edge:hotkey-suspended', Boolean(value)),
  answerRequest: (id, answer) => ipcRenderer.invoke('edge:answer-request', id, answer),
  connectPermissions: (tool) => ipcRenderer.invoke('edge:connect-permissions', tool),
  disconnectPermissions: (tool) => ipcRenderer.invoke('edge:disconnect-permissions', tool),
  getRules: () => ipcRenderer.invoke('edge:get-rules'),
  removeRule: (id) => ipcRenderer.invoke('edge:remove-rule', id),
  connectHiggsfield: () => ipcRenderer.invoke('edge:connect-higgsfield'),
  disconnectHiggsfield: () => ipcRenderer.invoke('edge:disconnect-higgsfield'),
  dragMedia: (id) => ipcRenderer.send('edge:drag-media', id),
  openMedia: (id, how = 'file') => ipcRenderer.invoke('edge:open-media', id, how),
  getMcp: () => ipcRenderer.invoke('edge:get-mcp'),
  checkMcp: (tool) => ipcRenderer.invoke('edge:check-mcp', tool),
  setMcp: (change) => ipcRenderer.invoke('edge:set-mcp', change),
  connectMcp: (tool) => ipcRenderer.invoke('edge:connect-mcp', tool),
  disconnectMcp: (tool) => ipcRenderer.invoke('edge:disconnect-mcp', tool),
  getPromptTargets: () => ipcRenderer.invoke('edge:get-prompt-targets'),
  startPrompt: (what) => ipcRenderer.invoke('edge:start-prompt', what),
  getProjects: () => ipcRenderer.invoke('edge:get-projects'),
  getProject: (id) => ipcRenderer.invoke('edge:get-project', id),
  resumeSession: (what) => ipcRenderer.invoke('edge:resume-session', what),
  setProject: (id, change) => ipcRenderer.invoke('edge:set-project', id, change),
  openProject: (id, how) => ipcRenderer.invoke('edge:open-project', id, how),
  clearProjects: () => ipcRenderer.invoke('edge:clear-projects'),
  onProjects: subscribe('edge:projects'),
  getInsights: (query) => ipcRenderer.invoke('edge:get-insights', query),
  getRecap: (span) => ipcRenderer.invoke('edge:get-recap', span),
  seenSession: (id) => ipcRenderer.send('edge:seen-session', id),
  clearHistory: () => ipcRenderer.invoke('edge:clear-history'),
  copyText: (text) => ipcRenderer.send('edge:copy-text', text),
  openTool: (providerId) => ipcRenderer.invoke('edge:open-tool', providerId),
  showMenu: (target) => ipcRenderer.send('edge:show-menu', target),
  listOpeners: () => ipcRenderer.invoke('edge:list-openers'),
  setInteractive: (value) => {
    interactive = Boolean(value);
    ipcRenderer.send('edge:interactive', interactive);
  },
  setKeyboard: (value) => ipcRenderer.send('edge:keyboard', Boolean(value)),
  drag: (phase, screenY) => ipcRenderer.send('edge:drag', phase, screenY),
  openExternal: (url) => ipcRenderer.send('edge:open-external', url),
  installUpdate: () => ipcRenderer.invoke('edge:install-update'),
  quit: () => ipcRenderer.send('edge:quit'),
  onSnapshot: subscribe('edge:snapshot'),
  onSettings: subscribe('edge:settings'),
  onCommand: subscribe('edge:command'),
  onRequests: subscribe('edge:requests'),
  floatStart: (providerId, start) => ipcRenderer.send('edge:float-start', providerId, start),
  floatMove: (point) => ipcRenderer.send('edge:float-move', point),
  floatEnd: (end) => ipcRenderer.send('edge:float-end', end),
  floatDock: (providerId, index) => ipcRenderer.send('edge:float-dock', providerId, index),
  floatAvoid: (box) => ipcRenderer.send('edge:float-avoid', box),
  onFloating: subscribe('edge:floating'),
});

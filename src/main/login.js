// Launch at login. The operating system is the source of truth: the user can change it in System Settings too.

export function createLogin({ app, platform, log = () => {} }) {
  const supported = app.isPackaged && platform === 'darwin';
  /** Registered, but switched off in System Settings (macOS 13 and later), counts as wanted: only the user can allow it there. */
  const read = () => {
    try {
      const { openAtLogin, status } = app.getLoginItemSettings();
      const needsApproval = status === 'requires-approval';
      return { wanted: openAtLogin === true || needsApproval, active: openAtLogin === true && !needsApproval, needsApproval };
    } catch (err) {
      log(`cannot read the login item: ${err.message}`);
      return { wanted: false, active: false, needsApproval: false };
    }
  };
  return {
    supported,
    state: (settings) => (supported ? read() : { wanted: settings.launchAtLogin, active: false, needsApproval: false }),
    /** Settings with launchAtLogin as it really is. Unpackaged, the stored value is kept and nothing is registered. */
    reflect(settings) {
      if (!supported) return settings;
      const actual = read().wanted;
      return actual === settings.launchAtLogin ? settings : { ...settings, launchAtLogin: actual };
    },
    /** Registers or removes the login item, only when that is a change. */
    apply(wanted) {
      if (!supported || read().wanted === wanted) return;
      try {
        app.setLoginItemSettings({ openAtLogin: wanted });
      } catch (err) {
        log(`cannot change the login item: ${err.message}`);
      }
    },
  };
}

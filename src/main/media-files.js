// What can be done with a finished picture or film: drag it out, open it, show it in the Finder, copy it.
// A page names it by its id; the paths come from the part that has fetched the files and never leave the main process.

import { pathToFileURL } from 'node:url';

const FILE_ITEM = 'electron application/osclipboard;format="public.file-url"';
const GONE = 'This file is not here. It may still be on its way.';

/** Something to hold while there is no small picture yet: macOS starts no drag without one. */
function plainIcon(nativeImage) {
  const size = 48;
  const bitmap = Buffer.alloc(size * size * 4, 0x80);
  return nativeImage.createFromBitmap(bitmap, { width: size, height: size });
}

/**
 * getPart(): the Higgsfield part (src/higgsfield/index.js) or null. webUrl(): where the browser goes.
 * electron: { shell, clipboard, ClipboardItem, nativeImage }
 */
export function createMediaFiles({ getPart, webUrl, electron, platform = process.platform, log = () => {} }) {
  const { shell, clipboard, ClipboardItem, nativeImage } = electron;
  const known = (id) => (getPart()?.view().results ?? []).find((r) => r.id === id) ?? null;
  const answer = (ok, message) => ({ ok, message });

  function iconOf(id) {
    const thumb = getPart()?.thumb?.(id);
    const image = thumb ? nativeImage.createFromPath(thumb) : null;
    if (!image || image.isEmpty()) return plainIcon(nativeImage);
    const { width, height } = image.getSize();
    return width >= height ? image.resize({ width: Math.min(width, 96) }) : image.resize({ height: Math.min(height, 96) });
  }

  async function copy(id, result) {
    if (result.type === 'image') {
      const image = nativeImage.createFromPath(getPart().file(id));
      if (!image.isEmpty()) {
        await clipboard.write([new ClipboardItem({ 'image/png': new Blob([image.toPNG()], { type: 'image/png' }) })]);
        return answer(true, 'Copied.');
      }
    }
    if (platform !== 'darwin') return answer(false, 'This kind of file cannot be copied here. Drag it instead.');
    const url = pathToFileURL(getPart().file(id)).href;
    await clipboard.write([new ClipboardItem({ [FILE_ITEM]: new Blob([url]) })]);
    return answer(true, 'Copied.');
  }

  return {
    /**
     * Called from `dragstart`, while the button is still down. hold(): makes the window ready for a drag of the system
     * and returns what to do afterwards (createDragHold below). Returns whether a drag has begun.
     */
    drag(id, contents, hold) {
      const file = known(id) && getPart().file(id, { copy: true });
      if (!file) return false;
      const release = hold();
      try {
        contents.startDrag({ file, icon: iconOf(id) });
        return true;
      } catch (err) {
        log(`drag: ${err.name}`);
        return false;
      } finally {
        release();
      }
    },
    async open(id, how) {
      const result = known(id);
      if (!result) return answer(false, 'This is not here any more.');
      try {
        if (how === 'web') {
          await shell.openExternal(webUrl());
          return answer(true, 'Opened Higgsfield.');
        }
        const file = getPart().file(id);
        if (!file) return answer(false, GONE);
        if (how === 'folder') {
          shell.showItemInFolder(file);
          return answer(true, 'Shown in the Finder.');
        }
        if (how === 'copy') return await copy(id, result);
        return await shell.openPath(file) === '' ? answer(true, 'Opened.') : answer(false, 'No app could open this file.');
      } catch (err) {
        log(`media: ${how}: ${err.name}`);
        return answer(false, 'That did not work.');
      }
    },
  };
}

/**
 * A drag of the system takes the pointer away from the page: the release of the button never gets there. On macOS
 * startDrag returns at once and the drag goes on. A window that takes clicks also takes what is dropped on it, and the
 * overlay is much larger than what can be seen of it. So the window lets everything through right away, and the page
 * gets the release (outside of itself, so that it is not a click) and is told that the pointer has left. When the
 * pointer comes back over the silhouette the guard finds out, as always.
 */
export function createDragHold({ win, guard, getCursor, resume = () => guard.start() }) {
  return () => {
    guard.stop();
    return () => {
      guard.dragging(false); // also forgets a pressed button
      letGo(win, getCursor());
      resume();
    };
  };
}

/** Tells a page that the button is up again and the pointer somewhere else. */
export function letGo(win, cursor) {
  if (win.isDestroyed()) return;
  const b = win.getBounds();
  win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: -10, y: -10, globalX: b.x - 10, globalY: b.y - 10 });
  win.webContents.sendInputEvent({ type: 'mouseLeave', x: cursor.x - b.x, y: cursor.y - b.y, globalX: cursor.x, globalY: cursor.y });
}

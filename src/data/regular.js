// Reading files somebody else may have put there. A named pipe under the name of a file would hold up fs.open for ever, and
// a few of them all threads the app has for files. So: opened without waiting, and only read if it is a file.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

const FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

/** A FileHandle to be closed by the caller. Throws if there is no regular file. */
export async function openRegular(file) {
  const handle = await open(file, FLAGS);
  try {
    if ((await handle.stat()).isFile()) return handle;
    throw Object.assign(new Error('not a file'), { code: 'ENOTFILE' });
  } catch (err) {
    await handle.close();
    throw err;
  }
}

/** The whole text of a small file. Throws if it is larger than `max` bytes. */
export async function readSmall(file, max) {
  const handle = await openRegular(file);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(max + 1), 0, max + 1, 0);
    if (bytesRead > max) throw Object.assign(new Error('too large'), { code: 'EFBIG' });
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** The folder a project folder of Gemini CLI belongs to, as the file .project_root in it says; '' if it does not. */
export const projectRoot = (dir) => readSmall(`${dir}/.project_root`, 4096).then((t) => t.trim(), () => '');

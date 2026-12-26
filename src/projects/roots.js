// Which project a folder belongs to: the main checkout of its repository, whatever worktree or subfolder of it somebody
// is in, else the folder a session was started in.
//
// Looks only for `.git` on the way up. Never lists a folder and opens nothing but the few lines with which a worktree
// says where its repository is: macOS asks the user before an app may read in Documents, Desktop or on another disk.
import fs from 'node:fs/promises';
import path from 'node:path';
import { readSmall } from '../data/regular.js';
import { isOdd } from '../main/projects.js';

const MAX_POINTER = 4096;
export const inside = (folder, file) => file === folder || file.startsWith(folder === path.sep ? folder : `${folder}${path.sep}`);
/** Something a log may name as a folder. */
export const usable = (folder) => typeof folder === 'string' && path.isAbsolute(folder) && folder.length <= 1024
  // eslint-disable-next-line no-control-regex
  && !/[\u0000-\u001f\u007f]/.test(folder);

const pointer = async (file) => (await readSmall(file, MAX_POINTER)).split('\n')[0].trim();
const kindOf = (file) => fs.stat(file).then((s) => (s.isDirectory() ? 'folder' : s.isFile() ? 'file' : null), () => null);

/**
 * The main checkout behind a `.git` file, null if the file belongs to a submodule, or `dir` if there is nothing better.
 * Such a file comes with any download and can name any place. So a worktree is only believed if the repository it names
 * knows it as well: in .../worktrees/<name>/gitdir stands where the worktree is.
 */
async function behind(dir) {
  try {
    const link = path.join(dir, '.git');
    const text = await pointer(link);
    if (!text.startsWith('gitdir:')) return dir;
    const gitDir = await fs.realpath(path.resolve(dir, text.slice(7).trim()));
    let common;
    try {
      common = await fs.realpath(path.resolve(gitDir, await pointer(path.join(gitDir, 'commondir'))));
    } catch (err) {
      // Part of the repository around it. A repository whose data lies elsewhere stays one of its own.
      return err.code === 'ENOENT' && gitDir.split(path.sep).includes('modules') ? null : dir;
    }
    if (path.dirname(gitDir) !== path.join(common, 'worktrees') || await kindOf(path.join(common, 'HEAD')) !== 'file') return dir;
    const back = await fs.realpath(path.resolve(gitDir, await pointer(path.join(gitDir, 'gitdir'))));
    if (back !== path.join(await fs.realpath(dir), '.git')) return dir; // the file itself, not a link to that of a real worktree
    // A bare repository has no checkout, and nobody works in its data. Only where it is hidden beside its worktrees the
    // folder that holds them all is what comes closest.
    return ['.git', '.bare'].includes(path.basename(common)) ? path.dirname(common) : dir;
  } catch {
    return dir;
  }
}

export function createRoots({ home }) {
  let realHome = null;
  /** What a folder is, by its number on the disk: it stays when the folder is renamed. */
  const markOf = async (folder) => fs.stat(folder).then((s) => (s.isDirectory() ? `${s.ino}-${Math.round(s.birthtimeMs)}` : null), () => null);

  /** @returns {Promise<string|null>} the main checkout `folder` lies in. A repository made of the whole home folder is none. */
  async function repositoryOf(folder, seen) {
    for (let at = folder; at !== path.dirname(at); at = path.dirname(at)) {
      if (inside(at, realHome)) return null;
      if (seen.has(at)) return seen.get(at);
      const git = await kindOf(path.join(at, '.git'));
      let found = null;
      if (git === 'folder' && await kindOf(path.join(at, '.git', 'HEAD'))) found = at;
      if (git === 'file') found = await behind(at);
      if (found && !inside(found, realHome) && !isOdd(found, realHome)) {
        seen.set(at, found);
        return found;
      }
    }
    return null;
  }

  return {
    markOf,
    home: async () => (realHome ??= await fs.realpath(home).catch(() => home)),
    isHome: (folder) => folder === (realHome ?? home),
    /**
     * cwd: the folder of a message, start: that in which its session was started, both as the log says.
     * { root } a project · { gone: true, root } the folder is not there now, root is what still stands around it, or null
     * · {} not a project
     * seen: a Map that remembers for one round.
     */
    async find(cwd, start, seen = new Map()) {
      realHome ??= await fs.realpath(home).catch(() => home);
      if (!usable(cwd)) return {};
      let real;
      try {
        real = await fs.realpath(cwd);
      } catch {
        // Deleted, renamed, or on a disk that is not connected.
        let at = path.resolve(cwd);
        while (at !== path.dirname(at)) {
          at = path.dirname(at);
          const above = await fs.realpath(at).catch(() => null);
          if (above) return { gone: true, root: isOdd(above, realHome) ? null : await repositoryOf(above, seen) };
        }
        return { gone: true, root: null };
      }
      if (isOdd(real, realHome) || await kindOf(real) !== 'folder') return {};
      const repository = await repositoryOf(real, seen);
      if (repository) return { root: repository };
      const begun = start && start !== cwd && usable(start) ? await fs.realpath(start).catch(() => null) : null;
      if (begun && !inside(begun, realHome) && !isOdd(begun, realHome) && inside(begun, real)) return { root: begun };
      return { root: real };
    },
  };
}

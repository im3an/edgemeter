// Parts of the app that a test may replace by one of its own.

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PARTS = {
  permissions: { file: '../permissions/index.js' },
  higgsfield: { file: '../higgsfield/index.js' },
  'mcp-overview': { file: '../mcp/overview.js' },
  'mcp-server': { file: '../mcp/server.js' },
  projects: { file: '../projects/index.js' },
  floating: { file: 'floating.js' },
  'quick-actions': { file: 'quick-actions.js' },
};

/** The module; in tests one named by EDGEMETER_PART_<NAME>. */
export async function loadPart(name, testing = false) {
  const { file } = PARTS[name];
  const override = testing && process.env[`EDGEMETER_PART_${name.replace(/\W/g, '_').toUpperCase()}`];
  const full = override ? path.resolve(override) : path.join(here, file);
  return import(pathToFileURL(full).href);
}

// Adapters turn a file into passages and put finals back. Built in: Markdown and plain text. Another format is a module
// with the same two exports, named with `--adapter <path>` (an absolute path or one relative to the working folder).
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as markdown from './markdown.mjs';
import * as text from './text.mjs';

export const BUILT_IN = { markdown, text };

/** The adapter for `file`: `name` if given (markdown, text, or a module path), else by extension. */
export async function adapterFor(file, name) {
  if (name && BUILT_IN[name]) return { name, ...BUILT_IN[name] };
  if (name) {
    const mod = await import(pathToFileURL(path.resolve(name)).href);
    if (typeof mod.passages !== 'function' || typeof mod.put !== 'function') throw new Error(`${name} is not an adapter: it needs passages(src) and put(src, finals, drafts)`);
    return { name: path.resolve(name), passages: mod.passages, put: mod.put };
  }
  if (/\.(md|markdown|mdx)$/i.test(file)) return { name: 'markdown', ...markdown };
  if (/\.txt$/i.test(file) || !path.extname(file)) return { name: 'text', ...text };
  throw new Error(`no adapter for ${path.basename(file)}: use --adapter markdown, text, or a module`);
}

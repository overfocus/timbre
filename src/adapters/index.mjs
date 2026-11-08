// Adapters turn a file into passages and put finals back. Built in: Markdown, plain text and lenov's edit proposals
// (docs/lenov-proposals.md). Another format is a module with the same two exports, named with `--adapter <path>` (an
// absolute path or one relative to the working folder). `passages(src, file)` gets the file's own path, for the
// adapters that read what surrounds it (lenov: the vault); `put(src, finals, drafts)` writes only the file.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as lenov from './lenov.mjs';
import * as markdown from './markdown.mjs';
import * as text from './text.mjs';

export const BUILT_IN = { markdown, text, lenov };

/** The adapter for `file`: `name` if given (markdown, text, lenov, or a module path), else by extension. */
export async function adapterFor(file, name) {
  if (name && BUILT_IN[name]) return { name, ...BUILT_IN[name] };
  if (name) {
    const mod = await import(pathToFileURL(path.resolve(name)).href);
    if (typeof mod.passages !== 'function' || typeof mod.put !== 'function') throw new Error(`${name} is not an adapter: it needs passages(src, file) and put(src, finals, drafts)`);
    return { name: path.resolve(name), passages: mod.passages, put: mod.put };
  }
  if (/\.(md|markdown|mdx)$/i.test(file)) return { name: 'markdown', ...markdown };
  if (/\.txt$/i.test(file) || !path.extname(file)) return { name: 'text', ...text };
  throw new Error(`no adapter for ${path.basename(file)}: use --adapter markdown, text, or a module`);
}

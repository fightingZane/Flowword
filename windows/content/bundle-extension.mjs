import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, relative, resolve } from 'node:path';

const source = resolve('.output/chrome-mv3');
const output = resolve(process.argv[2] ?? 'windows/publish');
const manifest = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'));
if (manifest.key || !manifest.permissions?.includes('nativeMessaging')) throw new Error('原生扩展包清单异常');
const files = Object.fromEntries(await Promise.all(
  (await readdir(source, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(async entry => {
    const path = join(entry.parentPath, entry.name);
    return [relative(source, path).replaceAll('\\', '/'), createHash('sha256').update(await readFile(path)).digest('hex')];
  }),
));
await mkdir(output, { recursive: true });
await cp(source, join(output, 'extension'), { recursive: true });
await writeFile(join(output, 'extension-index.json'), JSON.stringify({ version: manifest.version, files }, null, 2));

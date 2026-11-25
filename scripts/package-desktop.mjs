import { resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
process.env.ELECTRON_CACHE = resolve('.cache/electron');
process.env.ELECTRON_BUILDER_CACHE = resolve('.cache/electron-builder');
await mkdir(process.env.ELECTRON_BUILDER_CACHE,{recursive:true});
await writeFile(resolve(process.env.ELECTRON_BUILDER_CACHE,'package.json'),JSON.stringify({private:true,type:'commonjs'}));
const { build, Platform, Arch } = await import('electron-builder');
await build({ config: 'desktop/electron-builder.cjs', targets: Platform.WINDOWS.createTarget(['portable'], Arch.x64) });

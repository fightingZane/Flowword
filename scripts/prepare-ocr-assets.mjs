import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const PROJECT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// prepareOcrAssets 把固定版本OCR运行文件复制到项目public，root仅用于项目内脚本测试
// 训练数据和普通SIMD三类LSTM核心全部随包，不下载CDN文件，不写全局运行时或认证目录
export async function prepareOcrAssets(root = PROJECT) {
  const target = join(root, 'public', 'ocr'); await mkdir(target, { recursive: true });
  const library = dirname(require.resolve('tesseract.js/package.json'));
  const core = dirname(require.resolve('tesseract.js-core/package.json'));
  const language = dirname(require.resolve('@tesseract.js-data/eng/package.json'));
  const files = [[join(library, 'dist', 'worker.min.js'), 'worker.min.js'], [join(library, 'LICENSE.md'), 'TESSERACT-LICENSE.md'],
    [join(core, 'LICENSE'), 'CORE-LICENSE'], [join(language, '4.0.0_best_int', 'eng.traineddata.gz'), 'eng.traineddata.gz']];
  for (const stem of ['tesseract-core-lstm', 'tesseract-core-simd-lstm', 'tesseract-core-relaxedsimd-lstm']) {
    for (const suffix of ['.wasm.js', '.wasm']) files.push([join(core, stem + suffix), stem + suffix]);
  }
  let bytes = 0;
  for (const [source, name] of files) { await copyFile(source, join(target, name)); bytes += (await stat(source)).size; }
  const version = JSON.parse(await readFile(join(library, 'package.json'), 'utf8')).version;
  await writeFile(join(target, 'ASSETS.json'), JSON.stringify({ engine: 'Tesseract.js', version, language: 'eng', languagePackage: '@tesseract.js-data/eng@1.0.0', variant: '4.0.0_best_int', files: files.map(([, name]) => name), bytes, license: 'Apache-2.0', source: 'https://github.com/naptha/tesseract.js' }, null, 2) + '\n');
  return { files: files.length, bytes, directory: target };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(await prepareOcrAssets()));

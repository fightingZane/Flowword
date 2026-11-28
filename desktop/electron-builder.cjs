module.exports = {
  appId: 'local.flowword.desktop', productName: 'FloWord',
  directories: { output: 'desktop/release' },
  extraMetadata: { main: 'desktop/main.cjs', author: 'FloWord' },
  files: ['desktop/main.cjs', 'desktop/preload.cjs', 'desktop/content-preload.cjs', 'desktop/ocr-text.cjs', 'desktop/dist/**/*', 'scripts/codex-bridge.mjs', 'package.json'],
  asarUnpack: ['node_modules/tesseract.js/**', 'node_modules/tesseract.js-core/**', 'desktop/dist/ocr/**'],
  win: { target: ['portable'], icon:'public/icons/256.png', signExecutable:false },
  artifactName: 'FloWord-${version}-desktop-preview.exe',
};

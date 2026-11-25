module.exports = {
  appId: 'local.flowword.desktop', productName: 'FlowWord',
  directories: { output: 'desktop/release' },
  extraMetadata: { main: 'desktop/main.cjs', author: 'FlowWord' },
  files: ['desktop/main.cjs', 'desktop/preload.cjs', 'desktop/content-preload.cjs', 'desktop/dist/**/*', 'scripts/codex-bridge.mjs', 'package.json'],
  asarUnpack: ['node_modules/tesseract.js/**', 'node_modules/tesseract.js-core/**', 'desktop/dist/ocr/**'],
  win: { target: ['portable'], icon:'public/icons/256.png', signExecutable:false },
  artifactName: 'FlowWord-${version}-desktop-preview.exe',
};

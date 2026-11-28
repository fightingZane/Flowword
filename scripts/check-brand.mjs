import { readdir, readFile } from 'node:fs/promises';
import { extname, join, relative } from 'node:path';

// 检查对外界面文案是否统一使用「FloWord」（排除数据路径、可执行文件名、命名空间、Anki 牌组名、类名与注释等内部标识）
const ROOTS = ['src/ui', 'entrypoints', 'desktop/renderer', 'windows/FlowWord/UI'];
const EXTENSIONS = new Set(['.ts', '.tsx', '.cs', '.html']);

// 匹配常见对外界面文案属性或函数调用中出现的旧拼法 "FlowWord"
const UI_STRING_RE = /(?:Title\s*=|aria-label=|Balloon\(|Notice\(|Ui\.(?:Title|Subtitle|Strong|Text|Body2|Caption|Button|Link)\(|base\(|Header\s*=|Content\s*=|PlaceholderText\s*=|ShowTray\()[^\n;]*FlowWord/;
const ALLOWED_LINE_RE = /FlowWord\.exe|FlowWord\\|FlowWord\/|namespace FlowWord|using FlowWord|Anki|牌组|笔记类型|deck|model|SuggestedFileName|FlowWord-|FlowWordHostWindow|FloWordBallWindow|\/\/|\/\*/;

async function walk(dir) {
  const results = [];
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return results; }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...await walk(full));
    else if (EXTENSIONS.has(extname(entry.name))) results.push(full);
  }
  return results;
}

const violations = [];
for (const root of ROOTS) {
  for (const file of await walk(root)) {
    const text = await readFile(file, 'utf8');
    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (!UI_STRING_RE.test(line) || ALLOWED_LINE_RE.test(line)) return;
      violations.push(`${relative(process.cwd(), file)}:${index + 1}: ${line.trim()}`);
    });
  }
}

if (violations.length) {
  console.error('发现对外界面文案未使用统一品牌名「FloWord」：\n' + violations.join('\n'));
  process.exit(1);
}
console.log('PASS brand check: 对外界面文案已统一为 FloWord');

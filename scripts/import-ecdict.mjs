import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

// csvRows 逐行解析text，支持引号内逗号和换行，只用于固定词典离线导入
function* csvRows(text) {
  let quoted = false; let cell = ''; let row = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') { if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (!quoted && (char === ',' || char === '\n')) { row.push(cell.replace(/\r$/, '')); cell = ''; if (char === '\n') { yield row; row = []; } }
    else cell += char;
  }
  if (cell || row.length) { row.push(cell); yield row; }
}
const provenance = JSON.parse(await readFile('vendor/ecdict/source.json', 'utf8'));
const source = await readFile(process.argv[2] ?? 'vendor/ecdict/ecdict.csv');
const sourceSha256 = createHash('sha256').update(source).digest('hex');
if (sourceSha256 !== provenance.sourceSha256) throw new Error('ECDICT 源文件哈希与固定版本不符');
const rows = csvRows(source.toString('utf8')); const headers = rows.next().value;
const entries = new Map();
for (const row of rows) {
  const data = Object.fromEntries(headers.map((name, index) => [name, row[index] ?? '']));
  const word = data.word.trim().toLowerCase(); const rank = (value) => Number(value) > 0 && Number(value) <= 100000;
  if (!/^[a-z][a-z '\-]{0,79}$/.test(word) || !/[\u3400-\u9fff]/.test(data.translation) || !(rank(data.bnc) || rank(data.frq) || data.tag)) continue;
  const exams = data.tag.toLowerCase().split(/\s+/).filter(tag => ['cet4', 'cet6', 'ky', 'ielts', 'toefl'].includes(tag));
  if (!entries.has(word)) entries.set(word, { translation: data.translation.replace(/\\n/g, '\n').slice(0, 1800), phonetic: data.phonetic.slice(0, 120), ...(exams.length ? { exams: [...new Set(exams)] } : {}) });
}
await writeFile('vendor/ecdict/entries.json.gz', gzipSync(JSON.stringify(Object.fromEntries(entries)), { level: 9 }));
await writeFile('vendor/ecdict/source.json', JSON.stringify({ ...provenance, entries: entries.size, examTags: ['cet4', 'cet6', 'ky', 'ielts', 'toefl'] }, null, 2) + '\n');
console.log('Imported offline dictionary entries: ' + entries.size);

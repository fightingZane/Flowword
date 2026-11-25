import { readFile, writeFile, mkdir, cp } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

// 词典按首两字母分片，运行时只读命中分片，不解压或遍历整部词典
const entries = JSON.parse(gunzipSync(await readFile('vendor/ecdict/entries.json.gz')).toString('utf8'));
const shards = new Map();
for (const [word, meaning] of Object.entries(entries)) { const prefix = word.slice(0, 2).replace(/[^a-z]/g, '_'); const shard = shards.get(prefix) ?? {}; shard[word] = meaning; shards.set(prefix, shard); }
await mkdir('public/dictionary', { recursive: true });
for (const [prefix, shard] of shards) await writeFile('public/dictionary/' + prefix + '.json', JSON.stringify(shard));
await cp('vendor/ecdict/LICENSE', 'public/dictionary/LICENSE.txt');
await cp('vendor/ecdict/source.json', 'public/dictionary/source.json');
console.log('Prepared local dictionary shards: ' + shards.size);

# 离线参考词典

来源：https://github.com/skywind3000/ECDICT

固定提交：bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b

遵循上游MIT许可证，完整授权文本见LICENSE。词义是词典通用参考，未按当前句消歧，可能有过时或不适合当前语境的义项

entries.json.gz是从该提交的ecdict.csv筛选的57806条英文词和短语，只保留中文释义和音标。筛选条件是BNC/当代词频排名前100000或带考试标签，删除没有中文释义的条目；源文件哈希在source.json

运行时按首两字母读随包分片，最多缓存六片，不下载词库、不上传查词文本。开发构建自动运行prepare-dictionary.mjs，无需网络。若需要重新导入，可先从固定提交下载ecdict.csv至本目录，再运行node scripts/import-ecdict.mjs

export const LANGUAGES = [
  { code: 'en', name: '英语', english: 'English', script: 'latin' },
  { code: 'fr', name: '法语', english: 'French', script: 'latin' },
  { code: 'de', name: '德语', english: 'German', script: 'latin' },
  { code: 'es', name: '西班牙语', english: 'Spanish', script: 'latin' },
  { code: 'ru', name: '俄语', english: 'Russian', script: 'cyrillic' },
  { code: 'ja', name: '日语', english: 'Japanese', script: 'kana' },
  { code: 'ko', name: '韩语', english: 'Korean', script: 'hangul' },
] as const;
export type LanguageCode = typeof LANGUAGES[number]['code'];
export type TargetLanguage = 'zh-CN' | 'zh-TW';
export interface LanguageSettings { enabled: LanguageCode[]; primary: LanguageCode; detect: 'auto' | 'primary'; target: TargetLanguage }
export interface LanguagePair { source: LanguageCode; target: TargetLanguage }
export const DEFAULT_PAIR: LanguagePair = { source: 'en', target: 'zh-CN' };
export function isLanguage(value: unknown): value is LanguageCode {
  return LANGUAGES.some(language => language.code === value);
}
export function sanitizeLanguageSettings(value: unknown): LanguageSettings {
  const raw = value && typeof value === 'object' ? value as Partial<LanguageSettings> : {};
  const enabled = LANGUAGES.filter(language => Array.isArray(raw.enabled) && raw.enabled.includes(language.code)).map(language => language.code);
  if (!enabled.length) enabled.push('en');
  return {
    enabled,
    primary: raw.primary && enabled.includes(raw.primary) ? raw.primary : enabled[0]!,
    detect: raw.detect === 'primary' ? 'primary' : 'auto',
    target: raw.target === 'zh-TW' ? 'zh-TW' : 'zh-CN',
  };
}
const charHints = { en: /(?!)a/g, fr: /[éèêëàâçœùûïîô]/g, de: /[äöüß]/g, es: /[ñáíóú¿¡]/g };
const wordHints = {
  en: new Set('the and is are of to that you'.split(' ')),
  fr: new Set('le la les des est une et que pour pas'.split(' ')),
  de: new Set('der die das und ist nicht ein ich'.split(' ')),
  es: new Set('el los las que y es una por para no'.split(' ')),
};
export function legacyEnglishSelection(text: string): string | null {
  if (typeof text !== 'string' || text.length > 1500) return null;
  const cleaned = text.replace(/\s+/g, ' ').trim();
  const ascii = (cleaned.match(/[a-z]/gi) ?? []).length;
  const letters = (cleaned.match(/\p{L}/gu) ?? []).length;
  return ascii >= 2 && !/[\u3400-\u9fff]/.test(cleaned) && ascii >= letters * 0.9 ? cleaned : null;
}
export function detectLanguage(text: string, settings: LanguageSettings): LanguageCode | null {
  if (settings.enabled.length === 1 && settings.enabled[0] === 'en') return legacyEnglishSelection(text) ? 'en' : null;
  const value = text.normalize('NFC').toLowerCase();
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(value)) return accepts('ja', settings);
  if (/\p{Script=Hangul}/u.test(value)) return accepts('ko', settings);
  const letters = (value.match(/\p{L}/gu) ?? []).length;
  if ((value.match(/\p{Script=Cyrillic}/gu) ?? []).length > letters / 2) return accepts('ru', settings);
  if ((value.match(/\p{Script=Latin}/gu) ?? []).length <= letters / 2) return null;
  const latin = LANGUAGES.filter(language => language.script === 'latin' && settings.enabled.includes(language.code)).map(language => language.code as keyof typeof wordHints);
  if (settings.detect === 'primary') return latin.some(code => code === settings.primary) ? settings.primary : null;
  if (!latin.length) return null;
  const fallback = latin.find(code => code === settings.primary) ?? latin[0]!;
  const words = value.match(/\p{Script=Latin}+/gu) ?? [];
  if (words.length <= 1) return fallback;
  const scores = latin.map(code => ({
    code,
    score: 2 * (value.match(charHints[code]) ?? []).length + words.filter(word => wordHints[code].has(word)).length,
  })).sort((a, b) => b.score - a.score);
  const best = scores[0]!;
  return best.score && best.score !== scores[1]?.score ? best.code : fallback;
}
function accepts(code: LanguageCode, settings: LanguageSettings): LanguageCode | null {
  return (settings.detect === 'primary' ? code === settings.primary : settings.enabled.includes(code)) ? code : null;
}

export function entryIdentity(kind: string, canonical: string, language: LanguageCode = 'en'): string {
  const key = canonical.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  return language === 'en' ? kind + ':' + key : kind + ':' + language + ':' + key;
}

export function languageInstruction(instruction: string, pair: LanguagePair): string {
  if (pair.source === 'en' && pair.target === 'zh-CN') return instruction;
  const source = LANGUAGES.find(language => language.code === pair.source)!.english;
  const target = pair.target === 'zh-TW' ? 'Traditional Chinese' : 'Simplified Chinese';
  return instruction.replace(/\bEnglish\b/g, source)
    .replace(/(?:Simplified |Traditional )?\bChinese\b/g, target)
    .replace(/中文/g, pair.target === 'zh-TW' ? '繁體中文' : '简体中文');
}

export function cliLanguageFields(pair: LanguagePair): { sourceLanguage?: LanguageCode; targetLanguage?: TargetLanguage } {
  return pair.source === 'en' && pair.target === 'zh-CN' ? {} : { sourceLanguage: pair.source, targetLanguage: pair.target };
}

export function grammarFocus(language: LanguageCode): string {
  if (language === 'ja') return ' Explain particles and word order.';
  if (language === 'ko') return ' Explain particles and verb endings.';
  return language === 'en' ? '' : ' Explain gender, number, case and verb conjugation where relevant.';
}

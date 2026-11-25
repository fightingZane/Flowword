import { browser } from 'wxt/browser';

export const IMAGE_SETTINGS_KEY = 'flowword.image.settings.v1';
export interface ImageSettingsValue { enabled: boolean; autoTranslate: boolean }
export const DEFAULT_IMAGE_SETTINGS: ImageSettingsValue = { enabled: true, autoTranslate: true };

// sanitizeImageSettings 校验value图片设置，仅保留两个布尔项，不允许传OCR网址或模型密钥
// 缺失配置使用默认值，启用不等于自动截图，始终需要用户主动快捷键和框选
export function sanitizeImageSettings(value: unknown): ImageSettingsValue {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return { enabled: typeof input.enabled === 'boolean' ? input.enabled : DEFAULT_IMAGE_SETTINGS.enabled, autoTranslate: typeof input.autoTranslate === 'boolean' ? input.autoTranslate : DEFAULT_IMAGE_SETTINGS.autoTranslate };
}

// readImageSettings 读取本机图片功能开关，无参数，不读取翻译密钥或网页内容
export async function readImageSettings(): Promise<ImageSettingsValue> {
  return sanitizeImageSettings((await browser.storage.local.get(IMAGE_SETTINGS_KEY))[IMAGE_SETTINGS_KEY]);
}

// saveImageSettings 保存value图片偏好，只写本地storage，失败由界面显示
export async function saveImageSettings(value: ImageSettingsValue): Promise<void> {
  await browser.storage.local.set({ [IMAGE_SETTINGS_KEY]: sanitizeImageSettings(value) });
}

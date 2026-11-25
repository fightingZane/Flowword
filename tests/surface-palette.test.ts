import { expect, it } from 'vitest';
import { surfacePalette } from '../src/core/theme-palette';
it('外层实际深色时卡片背景不能继续使用浅蓝wash', () => {
  const result = surfacePalette({ paper: 'rgb(30, 34, 35)', ink: 'rgb(224, 235, 244)', wash: '#e0eef8', green: '#356b8b' });
  expect(result.wash).toBe('rgb(41, 45, 46)'); expect(result.green).toBe('#356b8b'); expect(result.muted).toBe('rgb(176, 185, 192)');
});
it('浅色仍产生相近柔和背景，透明背景不猜测底色', () => {
  expect(surfacePalette({ paper: '#ffffff', ink: '#000000' }).wash).toBe('rgb(241, 241, 241)');
  expect(surfacePalette({ paper: 'rgba(0, 0, 0, 0)', ink: '#ffffff', wash: 'old' }).wash).toBe('old');
});

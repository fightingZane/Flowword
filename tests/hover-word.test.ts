import { describe, expect, it } from 'vitest';
import { hoverWordAt } from '../src/core/hover-word';
// fixture 用受限DOM替身测试取词安全边界，text和offset对应浏览器caret位置，真实几何另由浏览器验收
function fixture(text = 'A vapor chamber works.', offset = 5, hidden = false, editing = false) {
  const hit: any = { nodeType: 1, parentElement: null, closest: () => editing ? hit : null, getRootNode: () => ({}), contains: () => true, hasAttribute: () => hidden, getAttribute: () => null };
  const node: any = { nodeType: 3, parentElement: hit, textContent: text };
  const doc: any = { elementFromPoint: () => hit, caretPositionFromPoint: () => ({ offsetNode: node, offset }), defaultView: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) }, createRange: () => ({ setStart() {}, setEnd() {}, getClientRects: () => [{ left: 0, right: 100, top: 0, bottom: 20, width: 100, height: 20 }] }) };
  return doc as Document;
}
describe('悬浮可见英文取词', () => {
  it('只取caret处完整英文词，保留连字符和撇号', () => { expect(hoverWordAt(fixture(), 10, 10)?.text).toBe('vapor'); expect(hoverWordAt(fixture("An ultra-thin design can't bend.", 7), 10, 10)?.text).toBe('ultra-thin'); expect(hoverWordAt(fixture("I can't stop.", 4), 10, 10)?.text).toBe("can't"); });
  it('拒绝编辑区隐藏节点和词内截断', () => { expect(hoverWordAt(fixture('secretWord', 5, true), 10, 10)).toBeNull(); expect(hoverWordAt(fixture('passwordWord', 5, false, true), 10, 10)).toBeNull(); expect(hoverWordAt(fixture('café', 2), 10, 10)).toBeNull(); });
  it('拒绝屏幕坐标没有真正命中文字的情况', () => { expect(hoverWordAt(fixture(), 200, 10)).toBeNull(); expect(hoverWordAt(fixture('a ' + 'b'.repeat(61), 10), 10, 10)).toBeNull(); });
});

import assert from 'node:assert/strict';

// A clickable button can still paint its label outside its background.
export async function checkApprovalLayout(page, sessionCommands) {
  const buttons = await page.locator('.actions > button').evaluateAll(elements =>
    elements.map(button => {
      const box = button.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(button);
      const text = range.getBoundingClientRect();
      return {
        label: button.textContent.trim(),
        lines: range.getClientRects().length,
        inset: Math.min(text.left - box.left, box.right - text.right, text.top - box.top, box.bottom - text.bottom),
      };
    }));
  assert.deepEqual(buttons.map(b => b.label), ['Deny', sessionCommands ? 'Allow session commands' : 'Allow']);
  for (const button of buttons) {
    assert.equal(button.lines, 1, `Wrapped approval label: ${button.label}`);
    assert.ok(button.inset >= 4, `Approval label needs padding: ${JSON.stringify(button)}`);
  }
}

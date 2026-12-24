import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateNoteBlocks, allocateNoteLines } from '../src/note-clamp.js';

test('leaves every note unclamped when the list already fits within its budget', () => {
  const result = allocateNoteLines({
    budget: 600,
    totalHeight: 520,
    notes: [{ height: 32 }, { height: 240 }, { height: 160 }],
    lineHeight: 16,
    minLines: 9,
  });
  assert.deepEqual(result, [null, null, null]);
});

test('keeps short notes unclamped and shares remaining space fairly among taller notes', () => {
  // Fixed chrome = 600 - (32 + 320 + 480) = -232? Use realistic numbers:
  // 3 cards with 80px chrome total -> totalHeight = 80 + 32 + 320 + 480 = 912.
  // Budget = 500 -> textBudget = 420.
  // Short note (32px <= 140px) stays unclamped; remaining = 388 across 2 notes -> 194px each -> floor(194/16) = 12 lines.
  const result = allocateNoteLines({
    budget: 500,
    totalHeight: 912,
    notes: [{ height: 320 }, { height: 32 }, { height: 480 }],
    lineHeight: 16,
    minLines: 9,
  });
  assert.deepEqual(result, [12, null, 12]);
});

test('gives a single long note all remaining space after shorter notes fit whole', () => {
  // Fixed chrome = 100, notes = [48, 64, 600] -> totalHeight = 812.
  // Budget = 450 -> textBudget = 350.
  // 48 <= 116.6 -> unclamped (rem 302, 2 left); 64 <= 151 -> unclamped (rem 238, 1 left);
  // 600 > 238 -> floor(238 / 16) = 14 lines.
  const result = allocateNoteLines({
    budget: 450,
    totalHeight: 812,
    notes: [{ height: 48 }, { height: 600 }, { height: 64 }],
    lineHeight: 16,
    minLines: 6,
  });
  assert.deepEqual(result, [null, 14, null]);
});

test('never collapses notes below minLines when a crowded list must scroll', () => {
  // 5 long notes (320px each) + 200px chrome = 1800px in a 600px viewport -> textBudget = 400 (80px each = 5 lines < 9).
  const result = allocateNoteLines({
    budget: 600,
    totalHeight: 1800,
    notes: Array.from({ length: 5 }, () => ({ height: 320 })),
    lineHeight: 16,
    minLines: 9,
  });
  assert.deepEqual(result, [9, 9, 9, 9, 9]);
});

test('falls back to minLines when fixed chrome alone exceeds the budget', () => {
  const result = allocateNoteLines({
    budget: 200,
    totalHeight: 500,
    notes: [{ height: 100 }, { height: 120 }],
    lineHeight: 16,
    minLines: 6,
  });
  assert.deepEqual(result, [6, 6]);
});

test('handles empty note lists and non-positive measurements safely', () => {
  assert.deepEqual(allocateNoteLines({ budget: 500, totalHeight: 0, notes: [], lineHeight: 16, minLines: 6 }), []);
  assert.deepEqual(allocateNoteLines({ budget: 0, totalHeight: 100, notes: [{ height: 80 }], lineHeight: 16, minLines: 6 }), [6]);
});

test('leaves a single-image note unclamped when it fits within the list budget', () => {
  const result = allocateNoteBlocks({
    budget: 700,
    totalHeight: 480,
    blocks: [{ kind: 'image', height: 420, minHeight: 120 }],
    lineHeight: 20,
    minLines: 6,
  });
  assert.deepEqual(result, [null]);
});

test('expands a single-image note into remaining space and falls back to minHeight when crowded', () => {
  // Fixed chrome = 280, image natural height = 420 -> totalHeight = 700.
  // Budget = 540 -> remaining = 260 -> image gets 260px instead of cropping all the way to 120px.
  assert.deepEqual(allocateNoteBlocks({
    budget: 540,
    totalHeight: 700,
    blocks: [{ kind: 'image', height: 420, minHeight: 120 }],
    lineHeight: 20,
    minLines: 6,
  }), [260]);

  // Crowded list: fixed chrome = 500 -> remaining = 40 < minHeight (120) -> falls back to 120px.
  assert.deepEqual(allocateNoteBlocks({
    budget: 540,
    totalHeight: 920,
    blocks: [{ kind: 'image', height: 420, minHeight: 120 }],
    lineHeight: 20,
    minLines: 6,
  }), [120]);
});

test('shares remaining space fairly between note text and single-image blocks', () => {
  // Fixed chrome = 60, short text = 40, long text = 320, single image = 400 -> totalHeight = 820.
  // Budget = 500 -> flexibleBudget = 440.
  // Short text (40 <= 146.6) stays unclamped -> remaining = 400 across 2 blocks -> 200px each.
  // Long text gets floor(200 / 20) = 10 lines; image gets 200px.
  const result = allocateNoteBlocks({
    budget: 500,
    totalHeight: 820,
    blocks: [
      { kind: 'text', height: 40 },
      { kind: 'text', height: 320 },
      { kind: 'image', height: 400, minHeight: 120 },
    ],
    lineHeight: 20,
    minLines: 6,
  });
  assert.deepEqual(result, [null, 10, 200]);
});

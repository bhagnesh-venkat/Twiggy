import test from 'node:test';
import assert from 'node:assert/strict';
import { stripForSpeech, getRecognitionClass, canSpeak } from '../src/voice.js';

test('markdown and symbols are removed before speaking', () => {
  assert.equal(stripForSpeech('I found **3 options**:\n- Masala Dosa (₹272)\n- Veg Kolhapuri (Rs 250) 🌶️'), 'I found 3 options: Masala Dosa (272 rupees) Veg Kolhapuri (250 rupees)');
});

test('rupee amounts are spoken as words, with or without a space or comma', () => {
  assert.equal(stripForSpeech('Total ₹3,430'), 'Total 3,430 rupees');
  assert.equal(stripForSpeech('Rs. 99 and Rs 120'), '99 rupees and 120 rupees');
});

test('long replies are cut at a sentence end', () => {
  const long = 'This is a sentence about food. '.repeat(40);
  const out = stripForSpeech(long, 200);
  assert.ok(out.length <= 200);
  assert.ok(out.endsWith('.'));
});

test('Hinglish and Hindi text survive', () => {
  assert.equal(stripForSpeech('Aapke liye yeh options hain'), 'Aapke liye yeh options hain');
  assert.equal(stripForSpeech('आपके लिए तीन विकल्प'), 'आपके लिए तीन विकल्प');
});

test('without a browser there is no voice and nothing crashes', () => {
  assert.equal(getRecognitionClass(), null);
  assert.equal(canSpeak(), false);
  assert.equal(stripForSpeech(null), '');
});

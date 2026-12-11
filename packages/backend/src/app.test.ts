import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';

describe('createApp', () => {
  it('builds an express app', () => {
    expect(typeof createApp().listen).toBe('function');
  });
});

// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { canvasStaging } from '../src/lib/canvasStaging';

describe('canvas staging', () => {
  beforeEach(() => {
    document.querySelectorAll('#canvas-staging').forEach((el) => el.remove());
  });

  it('creates one hidden, attached element that turns off LCD text smoothing', () => {
    const stage = canvasStaging();
    expect(stage.parentElement).toBe(document.body);
    expect(stage.id).toBe('canvas-staging');
    const style = stage.getAttribute('style') ?? '';
    expect(style).toContain('display: none');
    expect(style).toContain('-webkit-font-smoothing: antialiased');
  });

  it('reuses the same element and never leaves duplicates in the document', () => {
    const first = canvasStaging();
    const second = canvasStaging();
    expect(second).toBe(first);
    expect(document.querySelectorAll('#canvas-staging')).toHaveLength(1);
  });

  it('recreates the element if the app tore the old one down', () => {
    const first = canvasStaging();
    first.remove();
    const second = canvasStaging();
    expect(second).not.toBe(first);
    expect(second.isConnected).toBe(true);
  });
});

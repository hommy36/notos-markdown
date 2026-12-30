import { describe, expect, it } from 'vitest';
import { SLASH_ITEMS, filterSlashItems } from './slashMenuStore';

describe('slash menu filtering', () => {
  it('returns all items for an empty query', () => {
    expect(filterSlashItems('')).toHaveLength(SLASH_ITEMS.length);
  });

  it('filters by label and keyword', () => {
    expect(filterSlashItems('表格').map((i) => i.id)).toContain('table');
    expect(filterSlashItems('mermaid').map((i) => i.id)).toContain('mermaid');
    expect(filterSlashItems('h2').map((i) => i.id)).toContain('h2');
  });

  it('returns nothing for an unmatched query', () => {
    expect(filterSlashItems('zzzz')).toHaveLength(0);
  });

  it('has unique ids', () => {
    const ids = SLASH_ITEMS.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

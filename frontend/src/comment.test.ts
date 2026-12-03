import { describe, expect, it } from 'vitest';
import { splitCode } from './panel';

describe('changing a comment', () => {
  it('takes the code blocks at the end apart from the prose', () => {
    expect(splitCode('확인했습니다\n\n```sql\nSELECT 1;\n```\n\n```\nls -al\n```')).toEqual({
      prose: '확인했습니다',
      codes: [
        { lang: 'sql', code: 'SELECT 1;' },
        { lang: '', code: 'ls -al' },
      ],
    });
    expect(splitCode('그냥 글')).toEqual({ prose: '그냥 글', codes: [] });
  });
  it('leaves a block in the middle as plain text', () => {
    expect(splitCode('앞\n```\nx\n```\n뒤')).toBeNull();
    expect(splitCode('```\n닫히지 않음')).toBeNull();
  });
});

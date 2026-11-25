import { describe, expect, it } from 'vitest';
import {
  PROBLEM_CONTENT_TYPE,
  problemDetailsSchema,
  soldOutProblemSchema,
} from '../../packages/shared-types/src/index.js';

describe('REST problem+json contract (RFC 9457)', () => {
  it('parses a documented sold-out conflict with suggestions', () => {
    const problem = {
      type: 'https://rms.example/errors/sold-out',
      title: 'Item no longer available',
      status: 409,
      detail: "Beef Biryani was just 86'd",
      suggestions: ['00000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000007'],
    };

    const parsed = soldOutProblemSchema.parse(problem);
    expect(parsed.status).toBe(409);
    expect(parsed.suggestions).toHaveLength(2);
    expect(PROBLEM_CONTENT_TYPE).toBe('application/problem+json');
  });

  it('carries the offending line ids on the sold-out conflict (UI-18)', () => {
    const lineId = '00000000-0000-4000-8000-000000000021';
    const problem = {
      type: 'https://rms.example/errors/sold-out',
      title: 'Item no longer available',
      status: 409,
      detail: "Beef Biryani was just 86'd",
      suggestions: ['00000000-0000-4000-8000-000000000006'],
      sold_out_line_ids: [lineId],
    };

    expect(soldOutProblemSchema.parse(problem).sold_out_line_ids).toEqual([lineId]);
    // The extension is additive: a client that omits it still parses (empty list).
    expect(
      soldOutProblemSchema.parse({ ...problem, sold_out_line_ids: undefined }).sold_out_line_ids,
    ).toEqual([]);
  });

  it('requires an absolute type URI and a 4xx/5xx status', () => {
    expect(
      problemDetailsSchema.safeParse({
        type: 'not-a-uri',
        title: 'Bad',
        status: 409,
      }).success,
    ).toBe(false);

    expect(
      problemDetailsSchema.safeParse({
        type: 'https://rms.example/errors/rate-limited',
        title: 'Too many requests',
        status: 200,
      }).success,
    ).toBe(false);
  });

  it('does not require suggestions on a generic problem', () => {
    expect(
      problemDetailsSchema.safeParse({
        type: 'https://rms.example/errors/rate-limited',
        title: 'Too many requests',
        status: 429,
      }).success,
    ).toBe(true);
  });
});

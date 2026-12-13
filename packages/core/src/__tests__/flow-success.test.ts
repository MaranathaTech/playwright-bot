import { describe, it, expect } from 'vitest';
import { deriveSuccess } from '../explorer/flow-success.js';

const met = (confidence = 0.9) => ({ met: true, confidence, reason: 'r' });
const notMet = (confidence = 0.9) => ({ met: false, confidence, reason: 'r' });

describe('deriveSuccess', () => {
  it('trusts a successful outcome when nothing verified it', () => {
    expect(deriveSuccess('achieved', undefined, 0.6)).toEqual({ success: true, verified: undefined });
    expect(deriveSuccess('rejected_as_expected', undefined, 0.6)).toEqual({ success: true, verified: undefined });
  });

  it('confirms a successful outcome the verifier agrees with', () => {
    expect(deriveSuccess('achieved', met(), 0.6)).toEqual({ success: true, verified: true });
  });

  it('overrides a successful outcome the verifier confidently disputes', () => {
    expect(deriveSuccess('achieved', notMet(0.8), 0.6)).toEqual({ success: false, verified: false });
  });

  it('ignores low-confidence verdicts either way', () => {
    expect(deriveSuccess('achieved', notMet(0.3), 0.6)).toEqual({ success: true, verified: undefined });
    expect(deriveSuccess('achieved', met(0.3), 0.6)).toEqual({ success: true, verified: undefined });
  });

  it('treats the confidence threshold as inclusive', () => {
    expect(deriveSuccess('achieved', notMet(0.6), 0.6).success).toBe(false);
  });

  it('reports the verifier verdict for unsuccessful outcomes too', () => {
    expect(deriveSuccess('blocked', notMet(0.9), 0.6)).toEqual({ success: false, verified: false });
    expect(deriveSuccess('blocked', met(0.3), 0.6)).toEqual({ success: false, verified: undefined });
  });

  it('treats the threshold as inclusive for agreement too', () => {
    expect(deriveSuccess('achieved', met(0.6), 0.6)).toEqual({ success: true, verified: true });
  });

  it('requires a negative journey to end rejected; acceptance is a suspected app defect', () => {
    expect(deriveSuccess('rejected_as_expected', undefined, 0.6, 'negative')).toMatchObject({ success: true });
    expect(deriveSuccess('achieved', undefined, 0.6, 'negative')).toEqual({
      success: false, verified: undefined, suspectedDefect: 'the app accepted input this negative journey expected it to reject',
    });
  });

  it('requires a happy journey to be achieved; rejection is a suspected app defect', () => {
    expect(deriveSuccess('rejected_as_expected', met(), 0.6, 'happy')).toMatchObject({ success: false, suspectedDefect: expect.stringMatching(/rejected/) });
  });

  it('accepts either successful outcome for edge journeys and legacy flows', () => {
    expect(deriveSuccess('achieved', undefined, 0.6, 'edge').success).toBe(true);
    expect(deriveSuccess('rejected_as_expected', undefined, 0.6, 'edge').success).toBe(true);
    expect(deriveSuccess('rejected_as_expected', undefined, 0.6).success).toBe(true);
  });

  it('never turns an unsuccessful outcome into success', () => {
    for (const outcome of ['blocked', 'unexpected', 'incomplete', 'stopped'] as const) {
      expect(deriveSuccess(outcome, met(), 0.6).success).toBe(false);
    }
  });
});

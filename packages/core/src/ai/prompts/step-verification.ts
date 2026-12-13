import { truncate } from '../../util/text.js';

const MAX_SNAPSHOT_CHARS = 6_000;

export function buildStepVerificationPrompt(expectation: string, observedChange: string, afterSnapshot: string, afterUrl: string): string {
  return `You are an independent verifier checking a claim about a web page. The first screenshot is BEFORE an action, the second is AFTER it.

**Claim to verify:** ${expectation}

**What changed in the accessibility tree:** ${observedChange}
**URL after:** ${afterUrl}

**Accessibility tree after:**
\`\`\`
${truncate(afterSnapshot, MAX_SNAPSHOT_CHARS)}
\`\`\`

## Rules
- Judge only what is visible in the AFTER screenshot and tree. You do not know what anyone intended.
- met is about the intent of the claim (e.g. "the input was rejected with an error", "the user reached the dashboard"), even if the exact wording differs. Set met=true only if you can see clear evidence; do not give the benefit of the doubt.
- exactTextMatches says whether any quoted text in the claim appears verbatim.
- observedText quotes the relevant text actually visible (the real message, heading, or URL), so tests can assert on it.
- confidence (0-1) reflects how unambiguous the evidence is, not how plausible the claim sounds.
- reason quotes the visible text or state you relied on, or says what is missing.

Respond with ONLY a JSON object:
{ "met": true, "confidence": 0.0, "reason": "evidence", "exactTextMatches": false, "observedText": "text actually shown" }`;
}

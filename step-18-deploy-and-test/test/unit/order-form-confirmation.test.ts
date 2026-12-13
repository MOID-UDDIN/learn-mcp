import { describe, expect, it } from "vitest";
import { extractOrderConfirmationToken } from "../../src/widgets/order-form/confirmation";

describe("the order form confirmation challenge", () => {
  const challenge = "Create a demo order. Type CREATE to confirm. Ask the user for the confirmation text, then call the same tool with the same arguments, confirmation, and confirmation_token: v1.test-state.test-signature";

  it("reads the challenge from both a tool result and a wrapped host error", () => {
    expect(extractOrderConfirmationToken(challenge)).toBe("v1.test-state.test-signature");
    const wrapped = JSON.stringify({ detail: `INVALID_ARGUMENT: [TextContent(type='text', text='${challenge}', annotations=None)]` });
    expect(extractOrderConfirmationToken(wrapped)).toBe("v1.test-state.test-signature");
  });

  it("rejects unrelated errors and malformed challenges", () => {
    expect(extractOrderConfirmationToken("No approval for confirmation_token: v1.fake.token")).toBeUndefined();
    expect(extractOrderConfirmationToken(`${challenge}.extra`)).toBeUndefined();
    expect(extractOrderConfirmationToken(null)).toBeUndefined();
  });
});

/**
 * Parses the server's two-call confirmation challenge text so a widget can
 * complete the second call without copying tokens by hand.
 *
 * The server refusal ends with:
 *   ... confirmation_token: v1.<payload>.<signature>
 */
export function extractConfirmationToken(error: string | null): string | undefined {
  const challenge = /confirmation_token: (v1\.[\w-]+\.[\w-]+)(?=$|['"\s,\]})])/;
  return error?.match(challenge)?.[1];
}

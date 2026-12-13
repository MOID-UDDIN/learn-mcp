export function extractOrderConfirmationToken(error: string | null): string | undefined {
  const challenge = /Type CREATE to confirm\. Ask the user for the confirmation text, then call the same tool with the same arguments, confirmation, and confirmation_token: (v1\.[\w-]+\.[\w-]+)(?=$|['"\s,\]})])/;
  return error?.match(challenge)?.[1];
}

import { hashPassword, verifyPassword } from "better-auth/crypto";
import { DurableObject } from "cloudflare:workers";

// Private RPC only. The object's storage and the application's database bindings
// are not used. Better Auth retains control of validation and rate limiting.
export class PasswordKdf extends DurableObject {
  async hash(password: string): Promise<string> {
    return hashPassword(password);
  }

  async verify(input: { hash: string; password: string }): Promise<boolean> {
    return verifyPassword(input);
  }
}

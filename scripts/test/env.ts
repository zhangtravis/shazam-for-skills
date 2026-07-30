// Fails loudly on a missing variable rather than letting a test fail later
// with a confusing auth error. See CLAUDE.md's error-handling rule.
import 'dotenv/config';

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is not set. Copy scripts/.env.example to scripts/.env and fill it in.`,
    );
  }
  return value;
}

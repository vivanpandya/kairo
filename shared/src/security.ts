/**
 * Compact, maintained local blocklist of common/weak passphrases and predictable
 * keyboard patterns. Runs strictly in-process with zero external network calls.
 */
const COMMON_PASSWORDS = new Set<string>([
  'password1234567',
  'password12345678',
  'passwordpassword',
  '123456789012345',
  '1234567890123456',
  'qwertyuiopasdfg',
  'qwertyuiopasdfgh',
  'qwerty123456789',
  'letmein12345678',
  'welcome12345678',
  'iloveyou1234567',
  'admin1234567890',
  'changeme1234567',
  'monkey123456789',
  'dragon123456789',
  'princess1234567',
  'football1234567',
  'baseball1234567',
  'sunshine1234567',
  'trustno1trustno1',
  'correcthorsebatterystaple',
  'aaaaaaaaaaaaaaaa',
  '0000000000000000',
  '1111111111111111',
  'abc123abc123abc',
  'passw0rd1234567',
  'p@ssw0rd1234567',
  'kairo1234567890',
]);

export function isCommonPassword(password: string): boolean {
  const normalized = password.toLowerCase().replace(/[\s._-]+/g, '');
  if (COMMON_PASSWORDS.has(normalized)) return true;
  if (/^(.)\1{9,}$/.test(normalized)) return true;
  if (
    /^(0123456789|1234567890|abcdefghij|qwertyuiop)+$/.test(normalized) &&
    normalized.length >= 15
  ) {
    return true;
  }
  return false;
}

export interface PotentialSecretMatch {
  kind: string;
  warning: string;
}

/**
 * Local client-side heuristic warning for accidental secret pasting before
 * sending text to an AI provider. Returns a safe category label only — never
 * logs or telemeters the matched content.
 */
export function detectPotentialSecret(text: string): PotentialSecretMatch | null {
  if (/-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/.test(text)) {
    return {
      kind: 'private-key',
      warning: 'This message looks like it contains a private key.',
    };
  }
  if (/\bAIza[0-9A-Za-z_-]{30,}\b/.test(text)) {
    return {
      kind: 'google-api-key',
      warning: 'This message looks like it contains a Google API key.',
    };
  }
  if (/\bsk-[A-Za-z0-9_-]{24,}\b/.test(text)) {
    return {
      kind: 'api-key',
      warning: 'This message looks like it contains an API secret key.',
    };
  }
  if (/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/.test(text)) {
    return {
      kind: 'github-token',
      warning: 'This message looks like it contains a GitHub access token.',
    };
  }
  if (/\bAKIA[0-9A-Z]{16}\b/.test(text)) {
    return {
      kind: 'aws-key',
      warning: 'This message looks like it contains an AWS access key ID.',
    };
  }
  if (/\bmongodb(?:\+srv)?:\/\/[^/\s:@]+:[^@\s]+@/.test(text)) {
    return {
      kind: 'db-uri',
      warning: 'This message looks like it contains a database connection string with credentials.',
    };
  }
  if (/\bBearer\s+[A-Za-z0-9._-]{30,}\b/i.test(text)) {
    return {
      kind: 'bearer-token',
      warning: 'This message looks like it contains a bearer token.',
    };
  }
  return null;
}

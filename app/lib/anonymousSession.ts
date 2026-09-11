export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  /** Unix time in seconds, matching the hosted API contract. */
  expiresAt: number;
}

export interface SessionStorage {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
}

interface AnonymousSessionDependencies {
  storage: SessionStorage;
  create(): Promise<SessionTokens>;
  refresh(refreshToken: string): Promise<SessionTokens>;
  now?: () => number;
  expirySkewSeconds?: number;
}

interface PersistedSession {
  refreshToken: string;
  expiresAt: number;
}

function parsePersistedSession(value: string): PersistedSession {
  try {
    const parsed = JSON.parse(value) as Partial<PersistedSession>;
    if (typeof parsed.refreshToken !== 'string' || !parsed.refreshToken || typeof parsed.expiresAt !== 'number') {
      throw new Error('invalid fields');
    }
    return { refreshToken: parsed.refreshToken, expiresAt: parsed.expiresAt };
  } catch (error) {
    throw new Error('Stored anonymous session is corrupt; the saved credentials must be reset explicitly to create a new identity.', { cause: error });
  }
}

/**
 * Owns one anonymous identity. Access tokens stay in memory; only the refresh
 * token and expiry cross launches. A bad saved refresh token is deliberately
 * never replaced automatically because doing so would silently orphan the
 * user's existing attempts.
 */
export class AnonymousSessionManager {
  private readonly now: () => number;
  private readonly expirySkewSeconds: number;
  private current: SessionTokens | null = null;
  private needsPersistence = false;
  private operation: Promise<SessionTokens> | null = null;

  constructor(private readonly dependencies: AnonymousSessionDependencies) {
    this.now = dependencies.now ?? (() => Date.now() / 1_000);
    this.expirySkewSeconds = dependencies.expirySkewSeconds ?? 60;
  }

  async getAccessToken(): Promise<string> {
    if (this.current && this.current.expiresAt > this.now() + this.expirySkewSeconds) {
      if (this.needsPersistence) return (await this.runSingleFlight(() => this.accept(this.current!))).accessToken;
      return this.current.accessToken;
    }
    return (await this.runSingleFlight(() => this.initializeOrRefresh())).accessToken;
  }

  async refreshAfterUnauthorized(rejectedAccessToken: string): Promise<string> {
    if (!this.current) {
      await this.getAccessToken();
    }
    if (this.current?.accessToken !== rejectedAccessToken) {
      return this.current!.accessToken;
    }
    return (await this.runSingleFlight(() => this.refreshCurrent())).accessToken;
  }

  private runSingleFlight(operation: () => Promise<SessionTokens>): Promise<SessionTokens> {
    if (this.operation) return this.operation;
    this.operation = operation().finally(() => {
      this.operation = null;
    });
    return this.operation;
  }

  private async initializeOrRefresh(): Promise<SessionTokens> {
    if (this.current) return this.refreshCurrent();

    const savedValue = await this.dependencies.storage.read();
    const tokens = savedValue
      ? await this.dependencies.refresh(parsePersistedSession(savedValue).refreshToken)
      : await this.dependencies.create();
    return this.accept(tokens);
  }

  private async refreshCurrent(): Promise<SessionTokens> {
    if (!this.current) throw new Error('Anonymous session is not initialized.');
    return this.accept(await this.dependencies.refresh(this.current.refreshToken));
  }

  private async accept(tokens: SessionTokens): Promise<SessionTokens> {
    if (!tokens.accessToken || !tokens.refreshToken || !Number.isFinite(tokens.expiresAt)) {
      throw new Error('Anonymous session endpoint returned invalid credentials.');
    }
    // Retain a successfully issued identity in memory even if persistence
    // fails. The failed call still surfaces, but retrying it in this process
    // must not create another anonymous account.
    this.current = tokens;
    this.needsPersistence = true;
    await this.dependencies.storage.write(JSON.stringify({
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
    }));
    this.needsPersistence = false;
    return tokens;
  }
}

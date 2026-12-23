export class ReadOnlyViolationError extends Error {
  public readonly attemptedOperation: string;
  public readonly targetSystem: string;

  constructor(message: string, targetSystem: string, attemptedOperation: string) {
    super(message);
    this.name = 'ReadOnlyViolationError';
    this.targetSystem = targetSystem;
    this.attemptedOperation = attemptedOperation;
  }
}

const FORBIDDEN_SQL_KEYWORDS = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'CREATE',
  'REPLACE',
  'TRUNCATE',
  'ATTACH',
  'DETACH',
  'VACUUM',
  'REINDEX',
  'GRANT',
  'REVOKE',
  'MERGE',
  'CALL',
  'EXEC',
  'EXECUTE',
  'COPY',
];

const SAFE_PRAGMA_PATTERN = /^PRAGMA\s+(table_info|index_list|foreign_key_list|database_list)\s*(\([^)]*\))?\s*;?$/i;

/**
 * Strips single-quoted string literals and SQL comments so keyword checks
 * cannot be bypassed by comments or triggered falsely by literal values.
 */
function stripCommentsAndStrings(sql: string): { withoutComments: string; withoutStrings: string } {
  const withoutComments = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ')
    .trim();

  const withoutStrings = withoutComments.replace(/'(?:''|[^'])*'/g, "''");
  return { withoutComments, withoutStrings };
}

/**
 * Strictly validates that an arbitrary SQL query is 100% read-only.
 * Throws ReadOnlyViolationError on any mutating, multi-statement, or unsafe SQL.
 */
export function assertReadOnlySql(sql: string, targetSystem = 'timescale-grid-db'): string {
  if (!sql || !sql.trim()) {
    throw new ReadOnlyViolationError('Empty SQL query is not permitted.', targetSystem, sql);
  }

  const { withoutComments, withoutStrings } = stripCommentsAndStrings(sql);
  if (!withoutComments) {
    throw new ReadOnlyViolationError('Comment-only SQL query is not permitted.', targetSystem, sql);
  }

  // Block stacked / multi-statement SQL injection attempts
  const trimmedNoTrailingSemicolon = withoutStrings.replace(/;\s*$/, '');
  if (trimmedNoTrailingSemicolon.includes(';')) {
    throw new ReadOnlyViolationError(
      'Multi-statement SQL is blocked by read-only policy.',
      targetSystem,
      sql,
    );
  }

  const upper = trimmedNoTrailingSemicolon.trim().toUpperCase();

  if (upper.startsWith('PRAGMA')) {
    if (!SAFE_PRAGMA_PATTERN.test(trimmedNoTrailingSemicolon.trim())) {
      throw new ReadOnlyViolationError(
        `Unsafe PRAGMA blocked by read-only policy: ${trimmedNoTrailingSemicolon}`,
        targetSystem,
        sql,
      );
    }
    return withoutComments;
  }

  const allowedStarts = ['SELECT', 'WITH', 'EXPLAIN'];
  const startsAllowed = allowedStarts.some((kw) => new RegExp(`^${kw}\\b`).test(upper));
  if (!startsAllowed) {
    throw new ReadOnlyViolationError(
      `Only SELECT, WITH, EXPLAIN, or safe metadata PRAGMA queries are allowed. Blocked: ${upper.split(/\s+/)[0]}`,
      targetSystem,
      sql,
    );
  }

  for (const keyword of FORBIDDEN_SQL_KEYWORDS) {
    const pattern = new RegExp(`\\b${keyword}\\b`, 'i');
    if (pattern.test(upper)) {
      throw new ReadOnlyViolationError(
        `Forbidden mutating SQL keyword "${keyword}" detected and blocked.`,
        targetSystem,
        sql,
      );
    }
  }

  return withoutComments;
}

const ALLOWED_HTTP_METHODS = new Set(['GET', 'HEAD']);

/**
 * Strictly validates that an outbound HTTP request to an investigated system is read-only.
 */
export function assertReadOnlyHttpMethod(method: string, targetSystem: string, url: string): void {
  const normalized = method.trim().toUpperCase();
  if (!ALLOWED_HTTP_METHODS.has(normalized)) {
    throw new ReadOnlyViolationError(
      `HTTP method ${normalized} is blocked against ${targetSystem}; only GET/HEAD allowed.`,
      targetSystem,
      `${normalized} ${url}`,
    );
  }
}

export async function readOnlyFetch(
  targetSystem: string,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  assertReadOnlyHttpMethod(method, targetSystem, url);
  return fetch(url, { ...init, method });
}

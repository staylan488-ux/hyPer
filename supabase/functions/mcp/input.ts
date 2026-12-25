// Reading and checking what an assistant sent, shared by tools.ts and programs.ts.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ToolValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolValidationError';
  }
}

export function asRecord(value: unknown, label = 'arguments'): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ToolValidationError(`${label} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

export function parseUuidArg(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value.trim())) {
    throw new ToolValidationError(`${field} must be a valid UUID.`);
  }
  return value.trim();
}

export function parseNonEmptyString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string') {
    throw new ToolValidationError(`${field} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ToolValidationError(`${field} must not be empty.`);
  }
  if (trimmed.length > maxLength) {
    throw new ToolValidationError(`${field} must be at most ${maxLength} characters.`);
  }
  return trimmed;
}

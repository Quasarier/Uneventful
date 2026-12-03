export interface SafeErrorReport {
  event: 'http.server_error';
  correlationId: string;
  status: number;
  errorType: string;
  errorCode?: string;
  model?: string;
  table?: string;
  column?: string;
  field?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function safeIdentifier(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value)
    ? value
    : undefined;
}

export function scrubErrorReport(
  exception: unknown,
  correlationId: string,
  status: number,
): SafeErrorReport {
  const errorType =
    exception instanceof Error ? (safeIdentifier(exception.name) ?? 'Error') : 'UnknownError';
  const report: SafeErrorReport = {
    event: 'http.server_error',
    correlationId,
    status,
    errorType,
  };
  if (!isRecord(exception)) return report;

  if (
    typeof exception.code === 'string' &&
    (/^P\d{4}$/.test(exception.code) || /^[0-9A-Z]{5}$/.test(exception.code))
  ) {
    report.errorCode = exception.code;
  }
  if (!isRecord(exception.meta)) return report;
  const model = safeIdentifier(exception.meta.modelName);
  const table = safeIdentifier(exception.meta.table);
  const column = safeIdentifier(exception.meta.column);
  const field = safeIdentifier(exception.meta.field_name);
  if (model) report.model = model;
  if (table) report.table = table;
  if (column) report.column = column;
  if (field) report.field = field;
  return report;
}

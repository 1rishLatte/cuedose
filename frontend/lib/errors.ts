export class ApiError extends Error {
  code: string;
  status: number;
  details?: Record<string, unknown>;
  network: boolean;
  source?: string;

  constructor(
    code: string,
    message: string,
    status = 0,
    details?: Record<string, unknown>,
    network = false,
    source?: string,
  ) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.details = details;
    this.network = network;
    this.source = source;
  }
}

export function isNetworkLike(error: unknown): boolean {
  return error instanceof ApiError && (error.network || error.status >= 500 || error.status === 0);
}

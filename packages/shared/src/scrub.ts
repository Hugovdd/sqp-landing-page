// What the store keeps of an event. Error messages, paths and names are the
// artist's content, so nothing here tries to clean them up: each stored field is
// rebuilt from a fixed list or from our own installed files, and the rest is dropped.

import { ERROR_MESSAGE_MAX } from "./constants";

/** Error types stored by name. Any other name is stored as "Error". */
// prettier-ignore
const ERROR_TYPES = new Set([
  "AbortError", "AggregateError", "ConstraintError", "DataCloneError", "DataError",
  "EncodingError", "Error", "EvalError", "FfxConfigError", "IOError",
  "InvalidAccessError", "InvalidStateError", "NetworkError", "NotAllowedError",
  "NotFoundError", "NotReadableError", "NotSupportedError", "OperationError",
  "QuotaExceededError", "RangeError", "ReferenceError", "SecurityError",
  "SyntaxError", "TimeoutError", "TypeError", "URIError", "UnknownError",
  "VersionError", "ZodError",
]);

/** Error codes stored as sent: Node's system codes and the Altar Executor's own. */
// prettier-ignore
const ERROR_CODES = new Set([
  "EACCES", "EADDRINUSE", "EAGAIN", "EAI_AGAIN", "EBADF", "EBUSY", "ECONNABORTED",
  "ECONNREFUSED", "ECONNRESET", "EEXIST", "EHOSTUNREACH", "EINVAL", "EIO", "EISDIR",
  "ELOOP", "EMFILE", "ENAMETOOLONG", "ENETUNREACH", "ENFILE", "ENOENT", "ENOMEM",
  "ENOSPC", "ENOTDIR", "ENOTEMPTY", "ENOTFOUND", "EPERM", "EPIPE", "EROFS",
  "ETIMEDOUT", "EXDEV", "BUSY", "INVALID_ARGS", "LIMIT_EXCEEDED", "SCRIPT_RUNTIME",
  "SCRIPT_SYNTAX", "SERIALIZE_FAILED", "STALE_CONTEXT", "TIMEOUT", "UNKNOWN", "WEDGED",
]);

/** A frame that ends in one of our build's files: `<chunk>-<8 character hash>.js:<line>:<column>`. */
const FRAME_FILE =
  /([A-Za-z0-9_.-]{1,100}-[A-Za-z0-9_-]{8}\.[cm]?js:\d{1,7}:\d{1,7})\)?$/;
const PANEL_FOLDER = /[\\/]CEP[\\/]extensions[\\/]/;

export interface RawError {
  name?: string;
  code?: string;
  message?: string;
  stack?: string;
  action?: string;
}

export interface StoredError {
  name: string;
  /** Never the client's message: the code, then the top frame or the action. The dashboards group by it. */
  message: string;
  stack?: string;
  action?: string;
}

/** The code a client sent, or the one that starts a Node or React message. */
function errorCode(e: RawError): string | undefined {
  if (e.code)
    return ERROR_CODES.has(e.code) || /^REACT_\d{1,4}$/.test(e.code)
      ? e.code
      : undefined;
  const react = /^Minified React error #(\d{1,4});/.exec(e.message ?? "")?.[1];
  if (react) return `REACT_${react}`;
  const node = /^([A-Z_]+): /.exec(e.message ?? "")?.[1];
  return node && node.startsWith("E") && ERROR_CODES.has(node)
    ? node
    : undefined;
}

/** `file.js:line:column` per frame that runs from an installed panel's own folder. */
function frames(e: RawError): string[] {
  const message = e.message ?? "";
  let stack = e.stack ?? "";
  // A stack repeats its message, and one with line breaks can look like frames, so every copy is cut out.
  // A shortened message cannot be cut out whole, so that stack is dropped.
  if (message.length >= ERROR_MESSAGE_MAX) return [];
  if (/[\r\n]/.test(message)) stack = stack.split(message).join("\n");
  return stack.split(/\r?\n/).flatMap((line) => {
    const file = /^\s*at /.test(line) ? FRAME_FILE.exec(line) : null;
    if (!file) return [];
    // Only clients that send no message clean their own stack down to bare file names.
    const cleaned = !message && line.trim() === `at ${file[1]}`;
    const ours =
      PANEL_FOLDER.test(line) && /[\\/]/.test(line[file.index - 1] ?? "");
    return cleaned || ours ? [file[1]] : [];
  });
}

/** The row to store for an error: type, code, our own stack files and the action. */
export function scrubError(e: RawError): StoredError {
  const files = frames(e);
  // Every sender passes a function name or a pane name from its own source.
  const action = /^(?:[A-Za-z][\w.]{0,99}|Font Mapping)$/.test(e.action ?? "")
    ? e.action
    : undefined;
  return {
    name: ERROR_TYPES.has(e.name ?? "") ? e.name! : "Error",
    message:
      [errorCode(e), files[0] ?? action].filter(Boolean).join(" ") ||
      "no code or stack",
    stack: files.length
      ? files.map((file) => `at ${file}`).join("\n")
      : undefined,
    action,
  };
}

/**
 * A Command widget run is named `catalog:<kind>:<id>`, where the id is a preset or
 * script path, or a name from the artist's machine. Only the kind is stored.
 */
export function scrubTool(tool: string): string {
  return tool.startsWith("catalog:") ? tool.split(":", 2).join(":") : tool;
}

/** A team insert (`insert:<entry>:team[:<kind>]`) is counted without its action. Every other action is kept. */
export function scrubToolAction(tool: string, action: string | null) {
  return /^insert:[^:]+:team(?::|$)/.test(tool) ? null : action;
}

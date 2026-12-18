/*
 * One strict reader of one HTTP/1.1 response, for every caller that reads a raw pinned socket: its status, and its body
 * framed by a Content-Length, by chunks or by the connection's close. Each caller asks for `Connection: close`, keeps its
 * own byte ceiling and deadline, and treats a null as a failed call. Anything that could be read two ways is refused.
 */

interface HttpHead {
  readonly status: number;
  readonly headers: ReadonlyMap<string, string>;
  readonly bodyStart: number;
}

function readHead(bytes: Buffer): HttpHead | null | 'incomplete' {
  const boundary = bytes.indexOf('\r\n\r\n');
  if (boundary === -1) return 'incomplete';
  const lines = bytes.subarray(0, boundary).toString('latin1').split('\r\n');
  const status = /^HTTP\/1\.[01] ([0-9]{3})(?: [^\r\n]*)?$/u.exec(lines[0] ?? '');
  if (status?.[1] === undefined) return null;
  const headers = new Map<string, string>();
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':');
    if (colon < 1) return null;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    // A repeated framing header could be read two ways; it is refused rather than guessed.
    if ((name === 'content-length' || name === 'transfer-encoding') && headers.has(name)) return null;
    headers.set(name, value);
  }
  return { status: Number(status[1]), headers, bodyStart: boundary + 4 };
}

/**
 * After the last chunk: any trailer lines, then the blank line that ends the message and nothing after it. What is not
 * there yet is `incomplete`, and bytes past the end are null, since a close-delimited answer has no second message.
 * True when it ended well.
 */
function lastChunkEnds(bytes: Buffer, from: number): true | null | 'incomplete' {
  let at = from;
  for (;;) {
    const lineEnd = bytes.indexOf('\r\n', at);
    if (lineEnd === -1) return 'incomplete';
    if (lineEnd === at) return at + 2 === bytes.byteLength ? true : null;
    at = lineEnd + 2;
  }
}

/** A chunked body, decoded; `incomplete` until its last chunk, and null when it is not one. */
function dechunk(bytes: Buffer): Buffer | null | 'incomplete' {
  const parts: Buffer[] = [];
  let at = 0;
  for (;;) {
    const lineEnd = bytes.indexOf('\r\n', at);
    if (lineEnd === -1) return 'incomplete';
    const size = /^([0-9A-Fa-f]{1,8})(?:;[^\r\n]*)?$/u.exec(bytes.subarray(at, lineEnd).toString('latin1'));
    if (size?.[1] === undefined) return null;
    const length = Number.parseInt(size[1], 16);
    at = lineEnd + 2;
    if (length === 0) {
      const ended = lastChunkEnds(bytes, at);
      return ended === true ? Buffer.concat(parts) : ended;
    }
    if (bytes.byteLength < at + length + 2) return 'incomplete';
    parts.push(bytes.subarray(at, at + length));
    if (bytes.subarray(at + length, at + length + 2).toString('latin1') !== '\r\n') return null;
    at += length + 2;
  }
}

/**
 * One HTTP/1.1 response read strictly: its status and its body, framed by a Content-Length, by chunks, or by the
 * connection's close. `incomplete` while more bytes are needed; null when the bytes are not one well-framed response.
 */
export function readHttpResponse(
  bytes: Buffer,
  closed: boolean,
): { readonly status: number; readonly body: Buffer } | null | 'incomplete' {
  const head = readHead(bytes);
  if (head === null) return null;
  if (head === 'incomplete') return closed ? null : 'incomplete';
  const rest = bytes.subarray(head.bodyStart);
  const encoding = head.headers.get('transfer-encoding');
  const length = head.headers.get('content-length');
  if (encoding !== undefined && length !== undefined) return null;
  if (encoding !== undefined) {
    if (encoding.toLowerCase() !== 'chunked') return null;
    const body = dechunk(rest);
    if (body === 'incomplete') return closed ? null : 'incomplete';
    return body === null ? null : { status: head.status, body };
  }
  if (length !== undefined) {
    if (!/^[0-9]{1,9}$/u.test(length)) return null;
    const expected = Number(length);
    if (rest.byteLength < expected) return closed ? null : 'incomplete';
    if (closed && rest.byteLength > expected) return null;
    return { status: head.status, body: rest.subarray(0, expected) };
  }
  return closed ? { status: head.status, body: rest } : 'incomplete';
}

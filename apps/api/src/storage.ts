// Minimal fetch-based client for the private Supabase Storage "submissions" bucket.
// Configuration is read lazily; the service key is never logged or returned.

export const SUBMISSION_BUCKET = "submissions";
export const MAX_FILE_BYTES = 20971520;
export const ALLOWED_FILE_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/zip",
  "application/x-zip-compressed",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;

export const FILE_PATH_PATTERN =
  "^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}-[A-Za-z0-9._-]{1,120}$";

export class StorageError extends Error {}

type StorageConfig = { base: string; key: string };

function config(): StorageConfig | null {
  const url = process.env.SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;
  try {
    return { base: `${new URL(url).origin}/storage/v1`, key };
  } catch {
    return null;
  }
}

export function storageConfigured() {
  return config() !== null;
}

const FILE_PATH_REGEX = new RegExp(FILE_PATH_PATTERN);
const PREFIX_REGEX = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/$/;

function objectPath(path: string) {
  if (!FILE_PATH_REGEX.test(path)) throw new StorageError("Invalid storage path.");
  return path.split("/").map(encodeURIComponent).join("/");
}

async function call(
  path: string,
  init: { method: string; body?: unknown },
): Promise<{ status: number; data: unknown }> {
  const cfg = config();
  if (!cfg) throw new StorageError("Storage is not configured.");
  let response: Response;
  try {
    response = await fetch(`${cfg.base}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${cfg.key}`,
        apikey: cfg.key,
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new StorageError("Storage request failed.");
  }
  const data = await response.json().catch(() => null);
  return { status: response.status, data };
}

/** Full client URL the browser PUTs raw bytes to (token valid ~2h). */
export async function createUploadUrl(path: string) {
  const { status, data } = await call(
    `/object/upload/sign/${SUBMISSION_BUCKET}/${objectPath(path)}`,
    { method: "POST" },
  );
  const url = (data as { url?: unknown } | null)?.url;
  if (status < 200 || status >= 300 || typeof url !== "string")
    throw new StorageError("Could not create an upload URL.");
  return `${config()!.base}${url}`;
}

/** Returns object metadata, or null when the object does not exist. */
export async function getObjectInfo(path: string) {
  const { status, data } = await call(`/object/info/${SUBMISSION_BUCKET}/${objectPath(path)}`, {
    method: "GET",
  });
  if (status === 400 || status === 404) return null;
  if (status < 200 || status >= 300) throw new StorageError("Could not read object info.");
  const info = data as { size?: unknown; content_type?: unknown } | null;
  const size = Number(info?.size);
  if (!Number.isFinite(size) || typeof info?.content_type !== "string") return null;
  return { size, contentType: info.content_type };
}

export async function createDownloadUrl(path: string, fileName: string, expiresIn = 120) {
  const { status, data } = await call(`/object/sign/${SUBMISSION_BUCKET}/${objectPath(path)}`, {
    method: "POST",
    body: { expiresIn },
  });
  const signed = (data as { signedURL?: unknown } | null)?.signedURL;
  if (status < 200 || status >= 300 || typeof signed !== "string")
    throw new StorageError("Could not create a download URL.");
  return `${config()!.base}${signed}&download=${encodeURIComponent(fileName)}`;
}

/** Best effort: never throws. */
export async function deleteObject(path: string) {
  try {
    objectPath(path);
    await call(`/object/${SUBMISSION_BUCKET}`, { method: "DELETE", body: { prefixes: [path] } });
  } catch {
    // ignore
  }
}

/** Lists full object paths under a `<course>/<activity>/<student>/` prefix (max 100). */
export async function listObjects(prefix: string) {
  if (!PREFIX_REGEX.test(prefix)) throw new StorageError("Invalid storage prefix.");
  const { status, data } = await call(`/object/list/${SUBMISSION_BUCKET}`, {
    method: "POST",
    body: { prefix, limit: 100, offset: 0 },
  });
  if (status < 200 || status >= 300 || !Array.isArray(data))
    throw new StorageError("Could not list objects.");
  return data
    .map((item) => (item as { name?: unknown } | null)?.name)
    .filter((name): name is string => typeof name === "string")
    .map((name) => `${prefix}${name}`)
    .filter((path) => FILE_PATH_REGEX.test(path));
}

/** Best effort: deletes every given object, never throws. */
export async function deleteObjects(paths: string[]) {
  const valid = paths.filter((path) => FILE_PATH_REGEX.test(path));
  if (!valid.length) return;
  try {
    await call(`/object/${SUBMISSION_BUCKET}`, { method: "DELETE", body: { prefixes: valid } });
  } catch {
    // ignore
  }
}

/** Reads the first 16 bytes of an object, or null when it does not exist. */
export async function readObjectHead(path: string): Promise<Uint8Array | null> {
  const cfg = config();
  if (!cfg) throw new StorageError("Storage is not configured.");
  let response: Response;
  try {
    response = await fetch(
      `${cfg.base}/object/authenticated/${SUBMISSION_BUCKET}/${objectPath(path)}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${cfg.key}`, apikey: cfg.key, Range: "bytes=0-15" },
        signal: AbortSignal.timeout(10000),
      },
    );
  } catch (error) {
    if (error instanceof StorageError) throw error;
    throw new StorageError("Storage request failed.");
  }
  if (response.status === 400 || response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (response.status !== 200 && response.status !== 206) {
    await response.body?.cancel().catch(() => undefined);
    throw new StorageError("Could not read the object.");
  }
  try {
    // A server that ignores Range returns the whole file, so read only what is needed.
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array();
    const head = new Uint8Array(16);
    let length = 0;
    while (length < 16) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const take = Math.min(value.length, 16 - length);
      head.set(value.subarray(0, take), length);
      length += take;
    }
    await reader.cancel().catch(() => undefined);
    return head.subarray(0, length);
  } catch {
    throw new StorageError("Could not read the object.");
  }
}

const startsWith = (bytes: Uint8Array, offset: number, signature: number[]) =>
  bytes.length >= offset + signature.length && signature.every((b, i) => bytes[offset + i] === b);
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

/** Checks the leading bytes against the signature for the declared MIME type. */
export function matchesSignature(type: string, bytes: Uint8Array) {
  switch (type) {
    case "application/pdf":
      return startsWith(bytes, 0, ascii("%PDF-"));
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    case "application/zip":
    case "application/x-zip-compressed":
      return (
        startsWith(bytes, 0, [0x50, 0x4b, 0x03, 0x04]) ||
        startsWith(bytes, 0, [0x50, 0x4b, 0x05, 0x06])
      );
    case "image/png":
      return startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47]);
    case "image/jpeg":
      return startsWith(bytes, 0, [0xff, 0xd8, 0xff]);
    case "image/gif":
      return startsWith(bytes, 0, ascii("GIF8"));
    case "image/webp":
      return startsWith(bytes, 0, ascii("RIFF")) && startsWith(bytes, 8, ascii("WEBP"));
    default:
      return false;
  }
}

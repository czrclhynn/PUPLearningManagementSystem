import { Readable } from "node:stream";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { currentUser, reject, type User } from "./auth.js";

const contentType = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const maxBytes = 20 * 1024 * 1024;
const downloadChunkBytes = 512 * 1024;
const uuidPattern = "^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$";
const uuid = { type: "string", pattern: uuidPattern };
const uuidRegex = new RegExp(uuidPattern);
const object = (properties: object, required: string[] = []) =>
  ({ type: "object", properties, required, additionalProperties: false }) as const;

// Check the ZIP directory without extracting user-provided files.
export function isPowerPoint(file: Buffer) {
  const endSize = 22;
  if (file.length < endSize || file.readUInt32LE(0) !== 0x04034b50) return false;
  const last = file.length - endSize;
  const first = Math.max(0, last - 65535);
  for (let end = last; end >= first; end--) {
    if (
      file.readUInt32LE(end) !== 0x06054b50 ||
      end + endSize + file.readUInt16LE(end + 20) !== file.length
    )
      continue;
    const offset = file.readUInt32LE(end + 16);
    if (offset + file.readUInt32LE(end + 12) !== end || file.readUInt32LE(end + 4) !== 0)
      return false;
    const parts = new Set(["[Content_Types].xml", "_rels/.rels", "ppt/presentation.xml"]);
    let cursor = offset;
    for (let n = 0; n < file.readUInt16LE(end + 10); n++) {
      if (cursor + 46 > end || file.readUInt32LE(cursor) !== 0x02014b50) return false;
      const nameStart = cursor + 46;
      const nameEnd = nameStart + file.readUInt16LE(cursor + 28);
      cursor = nameEnd + file.readUInt16LE(cursor + 30) + file.readUInt16LE(cursor + 32);
      if (cursor > end) return false;
      const name = file.toString("utf8", nameStart, nameEnd);
      parts.delete(name);
      if (name.toLowerCase() === "ppt/vbaproject.bin") return false;
    }
    return cursor === end && parts.size === 0;
  }
  return false;
}

const courseAccess = `c.status = 'Active' AND (
  $2 = 'Administrator' OR ($2 = 'Instructor' AND c.instructor_id = $1) OR
  ($2 = 'Student' AND EXISTS (
    SELECT 1 FROM lms.enrollments e
    WHERE e.course_id = c.id AND e.student_id = $1 AND e.status = 'Active'
  ))
)`;
const materialColumns = "m.id, m.course_id, m.title, m.file_name, m.created_at";

function downloadFilename(filename: string) {
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="presentation.pptx"; filename*=UTF-8''${encoded}`;
}

async function* downloadChunks(pool: Pool, id: string, size: number) {
  for (let offset = 0; offset < size; offset += downloadChunkBytes) {
    const length = Math.min(size - offset, downloadChunkBytes);
    const { rows } = await pool.query<{ chunk: string }>(
      `SELECT encode(substring(file_content FROM $2 FOR $3), 'base64') AS chunk
       FROM lms.course_materials WHERE id = $1`,
      [id, offset + 1, length],
    );
    const chunk = Buffer.from(rows[0]?.chunk ?? "", "base64");
    if (chunk.length !== length) throw new Error("Could not read the presentation.");
    yield chunk;
  }
}

export function registerMaterials(app: FastifyInstance, pool: Pool) {
  app.register(
    async (routes) => {
      const users = new WeakMap<FastifyRequest, User>();
      routes.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        if (request.method === "POST" && user.role === "Student")
          return reject(reply, 403, "Staff access is required.");
        users.set(request, user);
      });
      routes.addContentTypeParser(contentType, { parseAs: "buffer" }, (_request, body, done) => {
        done(null, body);
      });

      routes.get<{ Querystring: { courseId?: string } }>(
        "/",
        { schema: { querystring: object({ courseId: uuid }) } },
        async (request) => {
          const user = users.get(request)!;
          const { rows } = await pool.query(
            `SELECT ${materialColumns}
             FROM lms.course_materials m JOIN lms.courses c ON c.id = m.course_id
             WHERE ${courseAccess} AND ($3::uuid IS NULL OR c.id = $3)
             ORDER BY m.created_at DESC, m.id`,
            [user.id, user.role, request.query.courseId ?? null],
          );
          return rows;
        },
      );
      routes.post<{
        Params: { courseId: string };
        Querystring: { title: string; filename: string };
        Body: Buffer;
      }>(
        "/courses/:courseId",
        {
          bodyLimit: maxBytes,
          schema: {
            params: object({ courseId: uuid }, ["courseId"]),
            querystring: object(
              {
                title: { type: "string", minLength: 1, maxLength: 160 },
                filename: { type: "string", minLength: 6, maxLength: 180 },
              },
              ["title", "filename"],
            ),
          },
          onRequest: async (request, reply) => {
            if (!uuidRegex.test(request.params.courseId))
              return reject(reply, 400, "Invalid course.");
            const user = users.get(request)!;
            const { rowCount } = await pool.query(
              `SELECT id FROM lms.courses c WHERE ${courseAccess} AND c.id = $3`,
              [user.id, user.role, request.params.courseId],
            );
            if (!rowCount) return reject(reply, 404, "Active course not found.");
          },
        },
        async (request, reply) => {
          const user = users.get(request)!;
          const title = request.query.title.trim();
          const filename = request.query.filename.trim();
          if (
            !title ||
            /\p{Cc}/u.test(title) ||
            !/^[^/\\\p{Cc}]+\.pptx$/iu.test(filename) ||
            !Buffer.isBuffer(request.body) ||
            !isPowerPoint(request.body)
          )
            return reject(reply, 422, "Enter a lesson title and choose a valid .pptx file.");
          const { rows } = await pool.query(
            `WITH course AS (
               SELECT c.id FROM lms.courses c WHERE ${courseAccess} AND c.id = $3 FOR SHARE
             ), uploaded AS (
               INSERT INTO lms.course_materials (course_id, uploaded_by, title, file_name, file_content)
               SELECT id, $1, $4, $5, $6 FROM course
               ON CONFLICT (course_id, lower(title)) DO NOTHING
               RETURNING id, course_id, title, file_name, created_at
             )
             SELECT EXISTS (SELECT 1 FROM course) AS allowed, (SELECT row_to_json(uploaded) FROM uploaded) AS material`,
            [user.id, user.role, request.params.courseId, title, filename, request.body],
          );
          if (!rows[0].allowed) return reject(reply, 404, "Active course not found.");
          if (!rows[0].material)
            return reject(reply, 409, "This course already has a material with that lesson title.");
          return reply.code(201).send(rows[0].material);
        },
      );
      routes.get<{ Params: { id: string } }>(
        "/:id/download",
        { schema: { params: object({ id: uuid }, ["id"]) } },
        async (request, reply) => {
          const user = users.get(request)!;
          const { rows } = await pool.query<{ file_name: string; size: number }>(
            `SELECT m.file_name, octet_length(m.file_content) AS size
             FROM lms.course_materials m JOIN lms.courses c ON c.id = m.course_id
             WHERE ${courseAccess} AND m.id = $3`,
            [user.id, user.role, request.params.id],
          );
          const material = rows[0];
          if (!material) return reject(reply, 404, "Learning material not found.");
          return reply
            .type(contentType)
            .header("Content-Disposition", downloadFilename(material.file_name))
            .header("Content-Length", material.size)
            .header("X-Content-Type-Options", "nosniff")
            .send(Readable.from(downloadChunks(pool, request.params.id, material.size)));
        },
      );
    },
    { prefix: "/materials" },
  );
}

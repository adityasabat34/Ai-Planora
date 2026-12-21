import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { createHash, randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { PrismaService } from '../src/database/prisma.service.js';
import { EventChatAttachmentService } from '../src/events/event-chat/attachments/event-chat-attachment.service.js';
import { MAX_CHAT_ATTACHMENT_BYTES, MAX_CHAT_IMAGE_BYTES } from '../src/events/event-chat/attachments/event-chat-upload.js';
import { EventChatViewOnceService } from '../src/events/event-chat/attachments/view-once/event-chat-view-once.service.js';
import { EventPhotosService } from '../src/events/event-photos/event-photos.service.js';
import { EventsCleanupService } from '../src/events/events-cleanup.service.js';
import { EVENT_TRASH_RETENTION_MS } from '../src/events/events.constants.js';
import { EventsModule } from '../src/events/events.module.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { emailVerifiedAt, verifiedEmailClaims } from './fixtures/verified-email.js';

const testDatabaseUrl = process.env.PLANORA_TEST_DATABASE_URL;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9ioAAAAASUVORK5CYII=', 'base64');
// Container signatures exercise type detection without depending on a video player.
const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
const webm = Buffer.from('1a45dfa3874282847765626d', 'hex');
const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
const r2Endpoint = 'https://planora-test-account.r2.cloudflarestorage.com';
const bucket = 'chat-images-test';
const r2Host = `${bucket}.planora-test-account.r2.cloudflarestorage.com`;

describe.runIf(testDatabaseUrl)('Private chat attachments and event photos with PostgreSQL', () => {
  let app: INestApplication;
  let db: PrismaClient;
  const ownerId = randomUUID();
  const attendeeId = randomUUID();
  const outsiderId = randomUUID();
  const otherId = randomUUID();
  let ownerCookie: string;
  let attendeeCookie: string;
  let outsiderCookie: string;
  let otherCookie: string;
  let socketUrl: string;
  const sockets = new Set<Socket>();
  const objects = new Map<string, { bytes: Buffer; headers: Headers; lastModified: Date }>();
  const pendingUploads = new Map<string, { key: string; headers: Headers; part?: { bytes: Buffer; etag: string } }>();
  let beforeRead: (() => Promise<void>) | undefined;
  let rejectCompletion = false;
  let rejectRead = false;
  let rejectDelete = false;
  let readRequests = 0;

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: testDatabaseUrl }) });
    const module = await Test.createTestingModule({ imports: [EventsModule] })
      .overrideProvider(PrismaService).useValue(db)
      .overrideProvider(ConfigService).useValue(new ConfigService({
        JWT_ACCESS_SECRET: 'event-chat-attachments-test-secret', NODE_ENV: 'test',
        R2_ENDPOINT: r2Endpoint, R2_BUCKET: bucket,
        R2_ACCESS_KEY_ID: 'test-r2-access-key-id', R2_SECRET_ACCESS_KEY: 'test-r2-secret-access-key',
      })).compile();
    app = module.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    socketUrl = `${await app.getUrl()}/event-chat`;
    const users = [ownerId, attendeeId, outsiderId, otherId];
    await db.user.createMany({ data: users.map(id => ({
      id, fullName: 'Attachment tester', username: id.replaceAll('-', '').slice(0, 30),
      email: `${id}@example.test`, signInMethod: 'PASSWORD', emailVerifiedAt,
    })) });
    const jwt = module.get(JwtService);
    [ownerCookie, attendeeCookie, outsiderCookie, otherCookie] = await Promise.all(
      users.map(async id => `access_token=${await jwt.signAsync(verifiedEmailClaims(id))}`),
    );
  });

  beforeEach(() => {
    objects.clear();
    pendingUploads.clear();
    beforeRead = undefined;
    rejectCompletion = false;
    rejectRead = false;
    rejectDelete = false;
    readRequests = 0;
    // The real S3 driver signs and formats the requests. Only the R2 transport is mocked.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.hostname !== r2Host) throw new Error('Unexpected storage request');
      const key = decodeURIComponent(url.pathname.slice(1));
      const uploadId = url.searchParams.get('uploadId');
      if (req.method === 'POST' && url.searchParams.has('uploads')) {
        const id = randomUUID();
        pendingUploads.set(id, { key, headers: req.headers });
        return new Response(`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
      }
      if (uploadId) {
        const pending = pendingUploads.get(uploadId);
        if (!pending || pending.key !== key) return new Response('<Error><Code>NoSuchUpload</Code></Error>', { status: 404 });
        if (req.method === 'PUT') {
          const bytes = Buffer.from(await req.arrayBuffer());
          const etag = `"${createHash('md5').update(bytes).digest('hex')}"`;
          pending.part = { bytes, etag };
          return new Response(null, { headers: { etag } });
        }
        if (req.method === 'POST') {
          if (rejectCompletion) return new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
          const xml = await req.text();
          const upload = pendingUploads.get(uploadId);
          if (!upload) return new Response('<Error><Code>NoSuchUpload</Code></Error>', { status: 404 });
          const { part } = upload;
          if (!part || !xml.includes(part.etag.replaceAll('"', '&quot;'))) {
            return new Response('<Error><Code>InvalidPart</Code></Error>', { status: 400 });
          }
          pendingUploads.delete(uploadId);
          objects.set(key, { bytes: part.bytes, headers: pending.headers, lastModified: new Date() });
          return new Response('<CompleteMultipartUploadResult/>');
        }
      }
      if (req.method === 'DELETE') {
        if (rejectDelete) return new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
        objects.delete(key);
        return new Response(null, { status: 204 });
      }
      if (req.method === 'GET' && url.searchParams.has('list-type')) {
        const entries = [...objects].map(([key, file]) =>
          `<Contents><Key>${key}</Key><LastModified>${file.lastModified.toISOString()}</LastModified></Contents>`);
        return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${entries.join('')}</ListBucketResult>`);
      }
      const file = objects.get(key);
      if (req.method === 'HEAD' && file) return new Response(null, { headers: {
        'Content-Type': file.headers.get('Content-Type')!, 'Content-Length': String(file.bytes.length),
      } });
      if (req.method === 'GET' && file) {
        readRequests++;
        if (rejectRead) return new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
        await beforeRead?.();
        return new Response(new Uint8Array(file.bytes), { headers: {
          'Content-Type': file.headers.get('Content-Type')!,
          'Content-Length': String(file.bytes.length),
          'Content-Disposition': url.searchParams.get('response-content-disposition')
            ?? file.headers.get('Content-Disposition')!,
        } });
      }
      throw new Error('Unexpected R2 operation');
    });
  });

  afterEach(() => {
    for (const socket of sockets) socket.disconnect();
    sockets.clear();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    try {
      await db?.user.deleteMany({ where: { id: { in: [ownerId, attendeeId, outsiderId, otherId] } } });
    } finally {
      await app?.close();
      await db?.$disconnect();
    }
  });

  function createEvent(ended = false) {
    const now = Date.now();
    return db.event.create({ data: {
      ownerId,
      title: 'Photos',
      scheduleVersion: 2,
      startTime: new Date(now - 60_000),
      endTime: new Date(now + (ended ? -30_000 : 60_000)),
      members: { create: { userId: attendeeId, confirmedScheduleVersion: 1 } },
    } });
  }

  const directUploadsPath = (eventId: string) => `/events/${eventId}/messages/attachment-uploads`;
  const requestUpload = (eventId: string, cookie: string, data: object) => request(app.getHttpServer())
    .post(directUploadsPath(eventId)).set('Cookie', cookie).send(data);
  const completeUpload = (eventId: string, cookie: string, upload: { id: string; uploadToken: string }, etag: string) =>
    request(app.getHttpServer()).post(`${directUploadsPath(eventId)}/${upload.id}/completions`)
      .set('Cookie', cookie).send({ uploadToken: upload.uploadToken, etag });
  async function putFile(upload: { url: string; method: 'PUT' }, bytes: Buffer) {
    const response = await fetch(upload.url, { method: upload.method, body: new Uint8Array(bytes) });
    expect(response.ok).toBe(true);
    return response.headers.get('etag')!;
  }
  async function sendAttachment(
    eventId: string, bytes: Buffer, contentType: string, { cookie = ownerCookie, fileName = 'my trip.txt', viewOnce = false } = {},
  ) {
    const { body: upload } = await requestUpload(eventId, cookie, {
      fileName, contentType, sizeBytes: bytes.length, viewOnce,
    }).expect(201);
    const etag = await putFile(upload, bytes);
    return completeUpload(eventId, cookie, upload, etag).expect(201).expect('Cache-Control', 'no-store');
  }
  const openPhoto = (path: string, cookie: string) => request(app.getHttpServer()).post(`${path}/openings`).set('Cookie', cookie);
  const markSeen = (path: string, cookie: string) => request(app.getHttpServer()).put(`${path}/seen`).set('Cookie', cookie);
  const addMember = (eventId: string, userId: string) =>
    db.eventMember.create({ data: { eventId, userId, confirmedScheduleVersion: 1 } });
  const get = (path: string, cookie: string) => request(app.getHttpServer()).get(path).set('Cookie', cookie);
  function connectSocket(cookie: string) {
    const socket = io(socketUrl, {
      transports: ['websocket'], forceNew: true, reconnection: false, autoConnect: false, timeout: 3000,
      extraHeaders: { Cookie: cookie },
    });
    sockets.add(socket);
    return new Promise<Socket>((resolve, reject) => {
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', reject);
      socket.connect();
    });
  }
  const joinChat = (socket: Socket, eventId: string) => socket.timeout(3000).emitWithAck('chat:join', { eventId });
  const removeAttendee = (eventId: string) => request(app.getHttpServer())
    .put(`/events/${eventId}/reconfirmation`).set('Cookie', attendeeCookie)
    .send({ status: 'DECLINED', scheduleVersion: 2 }).expect(204);

  it('saves a verified image and redirects authorized downloads straight to R2 for 60 seconds', async () => {
    const event = await createEvent();
    const response = await sendAttachment(event.id, png, 'image/png', { cookie: attendeeCookie });
    const [attachment] = response.body.attachments;
    const path = `/events/${event.id}/messages/${response.body.id}`;
    expect(response.headers.location).toBe(path);
    const key = `event-chat/${event.id}/${attachment.id}`;
    expect(attachment).toEqual({
      id: expect.any(String), fileName: 'my trip.png', contentType: 'image/png',
      sizeBytes: png.length, uploadedAt: expect.any(String),
    });
    expect(objects.get(key)?.bytes).toEqual(png);
    expect((await get(path, ownerCookie).expect(200)).body.attachments).toEqual([attachment]);
    const history = await get(`/events/${event.id}/messages`, ownerCookie).expect(200);
    expect(history.body.items[0].attachments).toEqual([attachment]);
    expect((await get('/event-chats/unread-counts', ownerCookie).expect(200)).body.items).toEqual([]);
    expect(await db.eventChatMessageRecipient.count({ where: { messageId: response.body.id, recipientId: ownerId } })).toBe(1);

    const previewPath = `${path}/attachments/${attachment.id}`;
    const downloadPath = `${previewPath}/download`;
    await get(downloadPath, outsiderCookie).expect(404);
    await get(downloadPath.replace(response.body.id, randomUUID()), ownerCookie).expect(404);
    await get(downloadPath.replace(event.id, randomUUID()), ownerCookie).expect(404);
    await get(downloadPath, attendeeCookie).expect(302);
    await db.event.update({ where: { id: event.id }, data: { endTime: new Date(Date.now() - 1_000) } });
    const download = await get(downloadPath, ownerCookie).expect(302).expect('Cache-Control', 'no-store');
    const signed = new URL(download.headers.location);
    expect(signed.hostname).toBe(r2Host);
    expect(signed.pathname).toBe(`/${key}`);
    expect(signed.searchParams.get('X-Amz-Expires')).toBe('60');
    expect(signed.searchParams.get('X-Amz-Signature')).toMatch(/^[a-f0-9]{64}$/);
    const file = await fetch(signed);
    expect(file.headers.get('Content-Disposition')).toBe('attachment; filename="my trip.png"');
    expect(Buffer.from(await file.arrayBuffer())).toEqual(png);

    await get(previewPath, '').expect(401);
    await get(previewPath, outsiderCookie).expect(404);
    await get(previewPath.replace(response.body.id, randomUUID()), ownerCookie).expect(404);
    await get(previewPath.replace(event.id, randomUUID()), ownerCookie).expect(404);
    const preview = await get(previewPath, ownerCookie).expect(302)
      .expect('Cache-Control', 'no-store').expect('Referrer-Policy', 'no-referrer');
    const previewUrl = new URL(preview.headers.location);
    expect(previewUrl.hostname).toBe(r2Host);
    expect(previewUrl.pathname).toBe(`/${key}`);
    expect(previewUrl.searchParams.get('X-Amz-Expires')).toBe('60');
    expect(previewUrl.searchParams.get('response-content-disposition')).toBe('inline');
    expect(previewUrl.searchParams.get('X-Amz-Signature')).not.toBe(signed.searchParams.get('X-Amz-Signature'));
    const inline = await fetch(previewUrl);
    expect(inline.headers.get('Content-Disposition')).toBe('inline');
    expect(inline.headers.get('Content-Type')).toBe('image/png');
    expect(Buffer.from(await inline.arrayBuffer())).toEqual(png);
    await get(previewPath, attendeeCookie).expect(302);

    await removeAttendee(event.id);
    await get(downloadPath, attendeeCookie).expect(404);
    await get(previewPath, attendeeCookie).expect(404);
    await get(downloadPath, ownerCookie).expect(302);
    await get(previewPath, ownerCookie).expect(302);
    await request(app.getHttpServer()).delete(`/events/${event.id}`).set('Cookie', ownerCookie).expect(204);
    await get(downloadPath, ownerCookie).expect(404);
    await get(previewPath, ownerCookie).expect(404);
    expect(objects.has(key)).toBe(true);
  });

  it.each([
    ['image/png', png],
    ['video/mp4', mp4],
  ] as const)('sends a committed %s to joined devices without refreshing text unread counts', async (mime, bytes) => {
    const event = await createEvent();
    const [sender, recipient, otherTab, outsider] = await Promise.all([
      connectSocket(ownerCookie), connectSocket(attendeeCookie), connectSocket(attendeeCookie), connectSocket(outsiderCookie),
    ]);
    expect(await joinChat(sender, event.id)).toEqual({ ok: true });
    expect(await joinChat(recipient, event.id)).toEqual({ ok: true });
    expect(await joinChat(outsider, event.id)).toEqual({ ok: false, code: 'EVENT_CHAT_NOT_FOUND' });
    const senderMessages = vi.fn();
    const recipientMessages = vi.fn();
    const unrelatedMessages = vi.fn();
    sender.on('chat:message', senderMessages);
    recipient.on('chat:message', recipientMessages);
    otherTab.on('chat:message', unrelatedMessages);
    outsider.on('chat:message', unrelatedMessages);
    const unreadLookup = vi.spyOn(app.get(NotificationsService), 'unreadChatUpdates');

    const response = await sendAttachment(event.id, bytes, mime);
    const { deliveryStatus, ...recipientMessage } = response.body;
    expect(deliveryStatus).toBe('PENDING');
    await vi.waitFor(() => {
      expect(senderMessages).toHaveBeenCalledExactlyOnceWith(response.body);
      expect(recipientMessages).toHaveBeenCalledExactlyOnceWith(recipientMessage);
    });
    const messageId: string = response.body.id;
    const attachmentId: string = response.body.attachments[0].id;
    expect(await db.eventChatAttachment.count({ where: { messageId, id: attachmentId } })).toBe(1);
    const path = `/events/${event.id}/messages/${messageId}`;
    expect((await get(path, attendeeCookie).expect(200)).body).toEqual(recipientMessage);

    const delivered = vi.fn();
    const read = vi.fn();
    sender.on('chat:delivery-status', delivered);
    sender.on('chat:read-receipt', read);
    expect(await recipient.timeout(3000).emitWithAck('chat:ack-delivery', { eventId: event.id, messageId }))
      .toMatchObject({ ok: true });
    expect(await recipient.timeout(3000).emitWithAck('chat:ack-read', { eventId: event.id, messageId }))
      .toMatchObject({ ok: true });
    await vi.waitFor(() => {
      expect(delivered).toHaveBeenCalledExactlyOnceWith({
        eventId: event.id, messageId, deliveryStatus: 'DELIVERED',
      });
      expect(read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        eventId: event.id, messageId, recipientId: attendeeId, readAt: expect.any(String),
      }));
    });
    await Promise.all([joinChat(otherTab, event.id), joinChat(outsider, event.id)]);
    expect(unrelatedMessages).not.toHaveBeenCalled();
    expect(unreadLookup).not.toHaveBeenCalled();
  });

  it.each([
    ['MP4', mp4, 'video/mp4', 'mp4'],
    ['WebM', webm, 'video/webm', 'webm'],
    ['PDF', pdf, 'application/pdf', 'pdf'],
  ] as const)('stores a %s with verified metadata and issues private preview and download links', async (_, bytes, mime, extension) => {
    const event = await createEvent();
    const sent = await sendAttachment(event.id, bytes, mime, { cookie: attendeeCookie, fileName: 'trip file.txt' });
    const [attachment] = sent.body.attachments;
    expect(attachment).toEqual({
      id: expect.any(String), fileName: `trip file.${extension}`, contentType: mime,
      sizeBytes: bytes.length, uploadedAt: expect.any(String),
    });
    const messagePath = `/events/${event.id}/messages/${sent.body.id}`;
    expect(sent.headers.location).toBe(messagePath);
    expect((await get(messagePath, ownerCookie).expect(200)).body.attachments).toEqual([attachment]);
    const filePath = `${messagePath}/attachments/${attachment.id}`;
    await get(filePath, outsiderCookie).expect(404);
    await get(`${filePath}/download`, outsiderCookie).expect(404);

    const fileRoutes = [[filePath, 'inline'], [`${filePath}/download`, `attachment; filename="trip file.${extension}"`]] as const;
    for (const [path, disposition] of fileRoutes) {
      const response = await get(path, ownerCookie).expect(302).expect('Cache-Control', 'no-store');
      const signedUrl = new URL(response.headers.location);
      expect(signedUrl.hostname).toBe(r2Host);
      expect(signedUrl.searchParams.get('X-Amz-Expires')).toBe('60');
      const file = await fetch(signedUrl);
      expect(file.headers.get('Content-Type')).toBe(mime);
      expect(file.headers.get('Content-Disposition')).toBe(disposition);
      expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
    }
  });

  it('accepts images and videos at their respective size limits', async () => {
    const event = await createEvent();
    const largestImage = Buffer.alloc(MAX_CHAT_IMAGE_BYTES);
    png.copy(largestImage);
    const image = await sendAttachment(event.id, largestImage, 'image/png');
    expect(image.body.attachments[0].sizeBytes).toBe(MAX_CHAT_IMAGE_BYTES);
    const largestVideo = Buffer.alloc(MAX_CHAT_ATTACHMENT_BYTES);
    mp4.copy(largestVideo);
    const video = await sendAttachment(event.id, largestVideo, 'video/mp4');
    expect(video.body.attachments[0].sizeBytes).toBe(MAX_CHAT_ATTACHMENT_BYTES);
  });

  it('returns 404 for the retired upload routes', async () => {
    const event = await createEvent();
    for (const route of ['images', 'attachments', 'view-once-photos']) {
      await request(app.getHttpServer()).post(`/events/${event.id}/messages/${route}`).set('Cookie', ownerCookie).expect(404);
    }
    expect(pendingUploads.size).toBe(0);
    expect(await db.eventChatMessage.count({ where: { eventId: event.id } })).toBe(0);
  });

  it('returns a temporary error when R2 refuses completion and leaves the chat unchanged', async () => {
    const event = await createEvent();
    const recipient = await connectSocket(attendeeCookie);
    expect(await joinChat(recipient, event.id)).toEqual({ ok: true });
    const images = vi.fn();
    recipient.on('chat:message', images);
    const { body: upload } = await requestUpload(event.id, ownerCookie, {
      fileName: 'photo.png', contentType: 'image/png', sizeBytes: png.length,
    }).expect(201);
    const etag = await putFile(upload, png);
    rejectCompletion = true;
    await completeUpload(event.id, ownerCookie, upload, etag).expect(503);
    expect(await joinChat(recipient, event.id)).toEqual({ ok: true });
    expect(images).not.toHaveBeenCalled();
    expect(objects.size).toBe(0);
    expect(await db.eventChatMessage.count({ where: { eventId: event.id } })).toBe(0);
  });

  it.each([
    ['image/png', false, png], ['video/mp4', false, mp4], ['video/webm', false, webm],
    ['application/pdf', false, pdf], ['image/png', true, png],
  ] as const)('posts one message for a direct %s upload with viewOnce=%s', async (mime, viewOnce, bytes) => {
    const event = await createEvent();
    const { body: upload } = await requestUpload(event.id, ownerCookie, {
      fileName: 'trip.txt', contentType: mime, sizeBytes: bytes.length, viewOnce,
    }).expect(201).expect('Cache-Control', 'no-store');
    const url = new URL(upload.url);
    expect(url.hostname).toBe(r2Host);
    expect(url.searchParams.get('partNumber')).toBe('1');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;host');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[a-f0-9]{64}$/);
    expect(upload.method).toBe('PUT');
    expect(objects.size).toBe(0);

    const etag = await putFile(upload, bytes);
    expect(objects.size).toBe(0);
    expect(await db.eventChatMessage.count({ where: { eventId: event.id } })).toBe(0);
    await completeUpload(event.id, attendeeCookie, upload, etag).expect(404);
    const attempts = await Promise.all([
      completeUpload(event.id, ownerCookie, upload, etag).expect(201),
      completeUpload(event.id, ownerCookie, upload, etag).expect(201),
    ]);
    expect(attempts[1].body.id).toBe(attempts[0].body.id);
    expect(await db.eventChatMessage.count({ where: { eventId: event.id } })).toBe(1);
    expect((await fetch(url, { method: upload.method, body: new Uint8Array(bytes) })).status).toBe(404);
    const [attachment] = attempts[0].body.attachments;
    expect(attachment.id).toBe(upload.id);
    if (viewOnce) {
      expect(attachment.viewOnce.status).toBe('SENT');
      const path = `${attempts[0].headers.location}/attachments/${attachment.id}`;
      await get(`${path}/download`, attendeeCookie).expect(404);
      await openPhoto(path, attendeeCookie).expect(200);
      await openPhoto(path, attendeeCookie).expect(409);
    } else {
      expect(attachment.contentType).toBe(mime);
      expect(attachment.sizeBytes).toBe(bytes.length);
    }
  });

  it('rejects invalid direct uploads and rechecks chat access before publishing', async () => {
    const event = await createEvent();
    const ended = await createEvent(true);
    const metadata = { fileName: 'photo.png', contentType: 'image/png', sizeBytes: png.length };
    await requestUpload(event.id, '', metadata).expect(401);
    await requestUpload(event.id, outsiderCookie, metadata).expect(404);
    await requestUpload(ended.id, ownerCookie, metadata).expect(409);
    await requestUpload(event.id, attendeeCookie, {}).expect(400);
    await requestUpload(event.id, attendeeCookie, { ...metadata, sizeBytes: -1 }).expect(400);
    await requestUpload(event.id, attendeeCookie, { ...metadata, sizeBytes: MAX_CHAT_IMAGE_BYTES + 1 }).expect(413);
    await requestUpload(event.id, attendeeCookie, {
      ...metadata, contentType: 'video/mp4', sizeBytes: MAX_CHAT_ATTACHMENT_BYTES + 1,
    }).expect(413);
    await requestUpload(event.id, attendeeCookie, { ...metadata, contentType: 'application/pdf', viewOnce: true }).expect(415);
    expect(pendingUploads.size).toBe(0);

    const { body: invalid } = await requestUpload(event.id, ownerCookie, metadata).expect(201);
    const wrongType = Buffer.alloc(png.length);
    pdf.copy(wrongType);
    await completeUpload(event.id, ownerCookie, invalid, await putFile(invalid, wrongType)).expect(415);

    const { body: valid } = await requestUpload(event.id, attendeeCookie, metadata).expect(201);
    const etag = await putFile(valid, png);
    // Revoke access after R2 completes, while the API is verifying bytes and before the database write.
    beforeRead = async () => { await removeAttendee(event.id); };
    await completeUpload(event.id, attendeeCookie, valid, etag).expect(404);
    expect(await db.eventChatMessage.count({ where: { eventId: event.id } })).toBe(0);
  });

  it('cleans up orphaned objects and permanently deleted event files', async () => {
    const event = await createEvent();
    await sendAttachment(event.id, png, 'image/png');
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const [retainedKey, retained] = [...objects][0]!;
    retained.lastModified = old;
    const orphanKey = `event-chat/${event.id}/${randomUUID()}`;
    const recentKey = `event-chat/${event.id}/${randomUUID()}`;
    objects.set(orphanKey, { ...retained });
    objects.set(recentKey, { ...retained, lastModified: new Date() });
    await request(app.getHttpServer()).delete(`/events/${event.id}`).set('Cookie', ownerCookie).expect(204);
    await app.get(EventChatAttachmentService).cleanupUnreferenced();
    expect([...objects.keys()].sort()).toEqual([retainedKey, recentKey].sort());
    await db.event.update({
      where: { id: event.id },
      data: { deletedAt: new Date(Date.now() - EVENT_TRASH_RETENTION_MS - 60_000) },
    });
    expect(await app.get(EventsCleanupService).cleanupExpiredEvents()).toEqual({ count: 1 });
    await app.get(EventChatAttachmentService).cleanupUnreferenced();
    expect([...objects.keys()]).toEqual([recentKey]);
  });

  it('shares a view-once placeholder live, grants one opening per original account, and records seen separately', async () => {
    const event = await createEvent();
    await addMember(event.id, otherId);
    const [sender, senderTab, recipient, otherTab, otherRecipient] = await Promise.all([
      connectSocket(ownerCookie), connectSocket(ownerCookie), connectSocket(attendeeCookie),
      connectSocket(attendeeCookie), connectSocket(otherCookie),
    ]);
    expect(await joinChat(sender, event.id)).toEqual({ ok: true });
    expect(await joinChat(recipient, event.id)).toEqual({ ok: true });
    const senderMessages = vi.fn();
    const recipientMessages = vi.fn();
    const senderSeen = vi.fn();
    const otherSeen = vi.fn();
    const openings = vi.fn();
    const otherOpenings = vi.fn();
    sender.on('chat:message', senderMessages).on('chat:seen-receipt', senderSeen);
    recipient.on('chat:message', recipientMessages);
    otherTab.on('chat:view-once-opened', openings).on('chat:seen-receipt', otherSeen);
    otherRecipient.on('chat:view-once-opened', otherOpenings);
    senderTab.on('chat:seen-receipt', otherSeen);

    const sent = await sendAttachment(event.id, png, 'image/png', { viewOnce: true });
    const readsBeforeOpen = readRequests;
    const messageId: string = sent.body.id;
    const attachmentId: string = sent.body.attachments[0].id;
    const messagePath = `/events/${event.id}/messages/${messageId}`;
    const photoPath = `${messagePath}/attachments/${attachmentId}`;
    const stored = await db.eventChatAttachment.findUniqueOrThrow({ where: { id: attachmentId }, include: { viewOnce: true } });
    const expiresAt = stored.viewOnce!.expiresAt;
    expect(expiresAt.getTime() - stored.uploadedAt.getTime()).toBe(24 * 60 * 60 * 1000);
    expect(sent.headers.location).toBe(messagePath);
    expect(sent.body.attachments).toEqual([{ id: attachmentId, viewOnce: { expiresAt: expiresAt.toISOString(), status: 'SENT' } }]);
    const recipientMessage = (await get(messagePath, attendeeCookie).expect(200)).body;
    expect(recipientMessage.attachments).toEqual([
      { id: attachmentId, viewOnce: { expiresAt: expiresAt.toISOString(), status: 'AVAILABLE' } },
    ]);
    await vi.waitFor(() => {
      expect(senderMessages).toHaveBeenCalledExactlyOnceWith(sent.body);
      expect(recipientMessages).toHaveBeenCalledExactlyOnceWith(recipientMessage);
    });

    await get(photoPath, attendeeCookie).expect(404);
    await get(`${photoPath}/download`, attendeeCookie).expect(404);
    await openPhoto(photoPath, ownerCookie).expect(404);
    await openPhoto(photoPath, outsiderCookie).expect(404);
    await addMember(event.id, outsiderId);
    expect((await get(messagePath, outsiderCookie).expect(200)).body.attachments[0].viewOnce.status).toBe('UNAVAILABLE');
    await openPhoto(photoPath, outsiderCookie).expect(404);
    await markSeen(photoPath, attendeeCookie).expect(404);
    expect(readRequests).toBe(readsBeforeOpen);
    expect(await recipient.timeout(3000).emitWithAck('chat:ack-delivery', { eventId: event.id, messageId }))
      .toMatchObject({ ok: true });
    expect(await recipient.timeout(3000).emitWithAck('chat:ack-read', { eventId: event.id, messageId }))
      .toEqual({ ok: false, code: 'MESSAGE_NOT_FOUND' });

    // Both requests must pass the initial access check before PostgreSQL picks the winner.
    let releaseReads!: () => void;
    const bothReads = new Promise<void>(resolve => { releaseReads = resolve; });
    beforeRead = async () => {
      if (readRequests === readsBeforeOpen + 2) releaseReads();
      await bothReads;
    };
    const attempts = await Promise.all([
      openPhoto(photoPath, attendeeCookie).timeout(4000),
      openPhoto(photoPath, attendeeCookie).timeout(4000),
    ]).finally(() => {
      releaseReads();
      beforeRead = undefined;
    });
    expect(attempts.map(response => response.status).sort((a, b) => a - b)).toEqual([200, 409]);
    const opened = attempts.find(response => response.status === 200)!;
    expect(opened.headers).toMatchObject({
      'cache-control': 'no-store', 'content-type': 'image/png', 'content-disposition': 'inline',
    });
    expect(opened.headers.location).toBeUndefined();
    expect(opened.body).toEqual(png);
    await openPhoto(photoPath, otherCookie).expect(200);
    expect(await db.eventChatViewOnceOpening.count({ where: { attachmentId } })).toBe(2);
    expect((await get(messagePath, attendeeCookie).expect(200)).body.attachments[0].viewOnce.status).toBe('OPENED');
    expect((await get(`${messagePath}/receipts`, ownerCookie).expect(200)).body.items)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: attendeeId, readAt: null, seenAt: null })]));

    const receipts = await Promise.all([markSeen(photoPath, attendeeCookie).expect(200), markSeen(photoPath, attendeeCookie).expect(200)]);
    expect(receipts[1].body).toEqual(receipts[0].body);
    const seenAt: string = receipts[0].body.seenAt;
    await vi.waitFor(() => {
      expect(senderSeen).toHaveBeenCalledExactlyOnceWith({ eventId: event.id, messageId, attachmentId, recipientId: attendeeId, seenAt });
      expect(openings).toHaveBeenCalledExactlyOnceWith({ eventId: event.id, messageId, attachmentId, openedAt: expect.any(String) });
    });
    await joinChat(otherTab, event.id);
    await joinChat(senderTab, event.id);
    expect(otherSeen).not.toHaveBeenCalled();
    expect(otherOpenings).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ attachmentId }));
    expect((await get(`${messagePath}/receipts`, ownerCookie).expect(200)).body.items)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ id: attendeeId, deliveryStatus: 'DELIVERED', readAt: null, seenAt }),
        expect.objectContaining({ id: otherId, readAt: null, seenAt: null }),
      ]));
  });

  it('denies new openings at expiry and preserves placeholders and receipts through R2 deletion', async () => {
    const event = await createEvent();
    await addMember(event.id, otherId);
    const sent = await sendAttachment(event.id, png, 'image/png', { viewOnce: true });
    const messageId: string = sent.body.id;
    const attachmentId: string = sent.body.attachments[0].id;
    const messagePath = `/events/${event.id}/messages/${messageId}`;
    const photoPath = `${messagePath}/attachments/${attachmentId}`;
    await db.event.update({ where: { id: event.id }, data: { endTime: new Date(Date.now() - 1000) } });
    await openPhoto(photoPath, attendeeCookie).expect(200);
    const seen = await markSeen(photoPath, attendeeCookie).expect(200);
    const where = { attachmentId_messageId: { attachmentId, messageId } };
    await db.eventChatViewOncePhoto.update({ where, data: { expiresAt: new Date(Date.now() - 1) } });
    const readsBeforeExpiry = readRequests;
    await openPhoto(photoPath, otherCookie).expect(410);
    expect(readRequests).toBe(readsBeforeExpiry);

    const cleanup = app.get(EventChatViewOnceService);
    rejectDelete = true;
    await cleanup.cleanupExpired();
    expect((await db.eventChatViewOncePhoto.findUniqueOrThrow({ where })).objectDeletedAt).toBeNull();
    expect(objects.size).toBe(1);
    rejectDelete = false;
    await cleanup.cleanupExpired();
    expect(objects.size).toBe(0);
    expect((await db.eventChatViewOncePhoto.findUniqueOrThrow({ where })).objectDeletedAt).toBeInstanceOf(Date);
    expect((await get(messagePath, attendeeCookie).expect(200)).body.attachments[0].viewOnce.status).toBe('OPENED');
    expect((await get(messagePath, otherCookie).expect(200)).body.attachments[0].viewOnce.status).toBe('EXPIRED');
    await openPhoto(photoPath, attendeeCookie).expect(409);
    await openPhoto(photoPath, otherCookie).expect(410);
    await markSeen(photoPath, attendeeCookie).expect(200, seen.body);
  });

  it('leaves the opening unused if R2 fails or the recipient loses access while loading the photo', async () => {
    const event = await createEvent();
    const sent = await sendAttachment(event.id, png, 'image/png', { viewOnce: true });
    const attachmentId: string = sent.body.attachments[0].id;
    const photoPath = `/events/${event.id}/messages/${sent.body.id}/attachments/${attachmentId}`;
    rejectRead = true;
    await openPhoto(photoPath, attendeeCookie).expect(503);
    expect(await db.eventChatViewOnceOpening.count({ where: { attachmentId } })).toBe(0);
    rejectRead = false;
    beforeRead = async () => { await removeAttendee(event.id); };
    await openPhoto(photoPath, attendeeCookie).expect(404);
    expect(await db.eventChatViewOnceOpening.count({ where: { attachmentId } })).toBe(0);
  });

  describe('event photos', () => {
    const gallery = (eventId: string) => `/events/${eventId}/photos`;
    const uploads = (eventId: string) => `/events/${eventId}/photo-uploads`;
    const requestPhotoUpload = (eventId: string, cookie = ownerCookie, sizeBytes = png.length) =>
      request(app.getHttpServer()).post(uploads(eventId)).set('Cookie', cookie)
        .send({ fileName: '../venue.txt', contentType: 'image/png', sizeBytes });
    const completePhoto = (eventId: string, upload: { id: string; uploadToken: string }, etag: string, cookie = ownerCookie) =>
      request(app.getHttpServer()).post(`${uploads(eventId)}/${upload.id}/completions`)
        .set('Cookie', cookie).send({ uploadToken: upload.uploadToken, etag });
    const removePhoto = (eventId: string, photoId: string, cookie = ownerCookie) =>
      request(app.getHttpServer()).delete(`${gallery(eventId)}/${photoId}`).set('Cookie', cookie);

    async function stagePhoto(eventId: string, bytes = png) {
      const { body: upload } = await requestPhotoUpload(eventId, ownerCookie, bytes.length).expect(201);
      const etag = await putFile(upload, bytes);
      return { upload, etag };
    }

    it('starts with an empty gallery and lets the organizer add a photo before the event starts', async () => {
      const now = Date.now();
      const event = await db.event.create({ data: {
        ownerId, title: 'Personal event', startTime: new Date(now + 60_000), endTime: new Date(now + 120_000),
      } });
      await get(gallery(event.id), ownerCookie).expect(200, []);

      const { upload, etag } = await stagePhoto(event.id);
      const putLifetime = Number(new URL(upload.url).searchParams.get('X-Amz-Expires'));
      expect(putLifetime).toBeGreaterThan(0);
      expect(putLifetime).toBeLessThanOrEqual(120);
      const { body: photo } = await completePhoto(event.id, upload, etag)
        .expect('Location', `${gallery(event.id)}/${upload.id}`).expect(201);
      expect(photo).toEqual({
        id: upload.id, eventId: event.id, fileName: 'venue.png', contentType: 'image/png',
        sizeBytes: png.length, uploadedAt: expect.any(String),
      });
      await completePhoto(event.id, upload, etag).expect(201, photo);

      await addMember(event.id, attendeeId);
      await get(gallery(event.id), attendeeCookie).expect(200, [photo]);
      const preview = await get(`${gallery(event.id)}/${photo.id}`, attendeeCookie).expect(302).expect('Cache-Control', 'no-store');
      const previewUrl = new URL(preview.headers.location);
      expect(previewUrl.searchParams.get('X-Amz-Expires')).toBe('60');
      expect(previewUrl.searchParams.get('response-content-disposition')).toBe('inline');
      expect(Buffer.from(await (await fetch(previewUrl)).arrayBuffer())).toEqual(png);

      await get(gallery(event.id), outsiderCookie).expect(404);
      await get(`${gallery(event.id)}/${photo.id}`, outsiderCookie).expect(404);
      expect(await db.eventChatMessage.count({ where: { eventId: event.id } })).toBe(0);
    });

    it('limits upload initiation and completion to the organizer while the event is active', async () => {
      const event = await createEvent();
      await requestPhotoUpload(event.id, attendeeCookie).expect(404);
      await requestPhotoUpload(event.id, outsiderCookie).expect(404);
      const { upload, etag } = await stagePhoto(event.id);
      await completePhoto(event.id, upload, etag, attendeeCookie).expect(404);

      beforeRead = async () => {
        await db.event.update({ where: { id: event.id }, data: { endTime: new Date(Date.now() - 1) } });
      };
      await completePhoto(event.id, upload, etag).expect(409);
      await requestPhotoUpload(event.id).expect(409);
      await get(gallery(event.id), attendeeCookie).expect(200, []);
    });

    it('enforces the 3 MB limit at initiation and verifies the stored size and image bytes', async () => {
      const event = await createEvent();
      await requestPhotoUpload(event.id, ownerCookie, 3_000_001).expect(400);
      const { body: wrongSize } = await requestPhotoUpload(event.id, ownerCookie, png.length - 1).expect(201);
      const pngTag = await putFile(wrongSize, png);
      await completePhoto(event.id, wrongSize, pngTag).expect(409);

      const mislabeled = await stagePhoto(event.id, pdf);
      await completePhoto(event.id, mislabeled.upload, mislabeled.etag).expect(415);
      await get(gallery(event.id), ownerCookie).expect(200, []);
    });

    it('serializes concurrent completions for the fifth slot and lets the organizer free that slot', async () => {
      const event = await createEvent();
      await db.eventPhoto.createMany({ data: Array.from({ length: 4 }, () => ({
        eventId: event.id, objectKey: `event-photos/${event.id}/${randomUUID()}`, fileName: 'venue.png',
        contentType: 'image/png', sizeBytes: png.length, uploadedAt: new Date(),
      })) });
      const staged = await Promise.all([stagePhoto(event.id), stagePhoto(event.id)]);
      let releaseReads!: () => void;
      const bothReads = new Promise<void>(resolve => { releaseReads = resolve; });
      beforeRead = async () => {
        if (readRequests === 2) releaseReads();
        await bothReads;
      };
      const results = await Promise.all(staged.map(({ upload, etag }) => completePhoto(event.id, upload, etag).timeout(5000)))
        .finally(() => { releaseReads(); beforeRead = undefined; });
      expect(results.map(({ status }) => status).sort((left, right) => left - right)).toEqual([201, 409]);
      const { body: saved } = results.find(({ status }) => status === 201)!;
      expect(await db.eventPhoto.count({ where: { eventId: event.id } })).toBe(5);
      await requestPhotoUpload(event.id).expect(409);
      await removePhoto(event.id, saved.id, attendeeCookie).expect(404);
      await removePhoto(event.id, saved.id).expect(204);
      await requestPhotoUpload(event.id).expect(201);
    }, 15_000);

    it('keeps existing photos viewable after the event ends and hides them after access loss or deletion', async () => {
      const event = await createEvent();
      const { upload, etag } = await stagePhoto(event.id);
      const { body: photo } = await completePhoto(event.id, upload, etag).expect(201);
      await db.event.update({ where: { id: event.id }, data: { endTime: new Date(Date.now() - 1) } });

      await get(`${gallery(event.id)}/${photo.id}`, attendeeCookie).expect(302);
      await completePhoto(event.id, upload, etag).expect(201, photo);
      await removeAttendee(event.id);
      await get(gallery(event.id), attendeeCookie).expect(404);
      await get(`${gallery(event.id)}/${photo.id}`, attendeeCookie).expect(404);

      await request(app.getHttpServer()).delete(`/events/${event.id}`).set('Cookie', ownerCookie).expect(204);
      await get(gallery(event.id), ownerCookie).expect(404);
      await request(app.getHttpServer()).post(`/events/${event.id}/restore`).set('Cookie', ownerCookie).expect(200);
      await get(gallery(event.id), ownerCookie).expect(200, [photo]);
    });

    it('cleans up a deleted photo after a storage failure and rejects replay of its upload token', async () => {
      const event = await createEvent();
      const { upload, etag } = await stagePhoto(event.id);
      await completePhoto(event.id, upload, etag).expect(201);
      const key = `event-photos/${event.id}/${upload.id}`;
      rejectDelete = true;
      await removePhoto(event.id, upload.id).expect(204);
      await completePhoto(event.id, upload, etag).expect(409);
      await get(gallery(event.id), ownerCookie).expect(200, []);
      expect(objects.has(key)).toBe(true);

      rejectDelete = false;
      objects.get(key)!.lastModified = new Date(Date.now() - 61 * 60 * 1000);
      await app.get(EventPhotosService).cleanupUnreferenced();
      expect(objects.has(key)).toBe(false);
    });
  });
});

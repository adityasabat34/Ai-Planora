# Planora deployment

| Component | Hosting provider |
| --- | --- |
| Frontend | Render |
| NestJS backend | Render |
| PostgreSQL database | Aiven |
| Chat attachment storage | Cloudflare R2 Standard |

## Group notices API

Use the access cookie for all notice routes. The signed-in account must have completed username setup.

| Route | Result |
| --- | --- |
| `POST /events/:eventId/notices` | The group organizer can post before or after the event ends. Send a plain-text `title` of 1–120 characters and `body` of 1–5,000 characters after trimming. Returns `201` with the saved notice and its `Location` header. |
| `GET /events/:eventId/notices` | The organizer and current members receive `{ items, nextCursor }` with the newest notices first. The default `limit` is 20 and the maximum is 100. Pass `nextCursor` as `cursor` to continue. An empty list has `items: []` and `nextCursor: null`. |
| `GET /events/:eventId/notices/:noticeId` | The organizer and current members can open a notice in the specified event. Returns `200` with the notice. |

Each notice includes `id`, `eventId`, `authorId`, `title`, `body`, and `createdAt`. Attendees awaiting reconfirmation can read notices. A pending invitation grants no access. Missing or inaccessible events or notices return `404`. Invalid inputs return `400`, missing or invalid authentication returns `401`, and incomplete username setup returns `403`.

### Notice comments

The organizer and current attendees can post and list comments, including attendees awaiting reconfirmation. Both actions stay available after the event ends. Losing membership removes access to the thread. Existing comments stay visible to the organizer and remaining members. Moving the event to Trash hides the thread until the event is restored.

| Route | Result |
| --- | --- |
| `POST /events/:eventId/notices/:noticeId/comments` | Send a plain-text `body` of 1–2,000 characters after trimming. Returns `201` with the saved comment. |
| `GET /events/:eventId/notices/:noticeId/comments` | Returns `200` with `{ items, nextCursor }`, oldest comments first. The default `limit` is 20 and the maximum is 100. Use `nextCursor` as `cursor` to continue. |

Each comment includes `id`, `noticeId`, `body`, `createdAt`, and its author's `id`, `fullName`, and `username` in `author`. An empty thread returns `items: []` and `nextCursor: null`. The same authentication and error statuses apply as for notices.

## Venue lookup API

The authenticated venue lookup routes let an account with a completed username search an address before creating an event and resolve the address near a manually placed pin. Configure `GEOAPIFY_API_KEY` in the backend to enable lookups.

| Route | Result |
| --- | --- |
| `GET /venues?q=...` | Accepts 3–200 characters after trimming. Returns up to five results with `name`, `address`, and `pin` containing `latitude` and `longitude`. |
| `GET /venues/address?latitude=...&longitude=...` | Returns the nearest `name` and `address` and the exact pin supplied in the request. A missing address returns `address: null` so the organizer can enter it manually. |

The shared `GEOAPIFY_LOOKUP_DAILY_LIMIT` defaults to 2,500 address requests over a rolling 24-hour period. Planora reserves one lookup in Redis before contacting Geoapify and permits up to five address requests per second. A reached limit returns `429`. An unavailable provider or Redis connection returns `503`. Geoapify and its required data-source attribution must appear with the address results. [Autocomplete API](https://apidocs.geoapify.com/docs/geocoding/address-autocomplete/) · [Reverse geocoding API](https://apidocs.geoapify.com/docs/geocoding/reverse-geocoding/)

## Event photos API

An event can have zero to five photos. The organizer can add JPEG, PNG, or WebP photos up to 3 MB each from event creation until its end time. The organizer can remove an existing photo and free its slot. Current attendees, including those awaiting reconfirmation, can view the gallery after the event ends. Moving the event to Trash hides its photos until restoration.

Event photos use the same [private R2 bucket configuration](#r2-configuration) as chat attachments. Send the access cookie with each Planora request. The account must have completed username setup.

| Route | Result |
| --- | --- |
| `POST /events/:eventId/photo-uploads` | Send `fileName`, `contentType`, and `sizeBytes`. Returns `201` with `id`, `url`, `method`, `expiresAt`, and `uploadToken`. The signed `PUT` lasts up to five minutes and expires by the event's scheduled end at issuance. |
| `POST /events/:eventId/photo-uploads/:photoId/completions` | After the direct `PUT`, send the `uploadToken` and R2's `etag` including quotes. Returns `201` with the saved photo and its `Location` header. Planora verifies file size, image type, ownership, upload deadline, and available gallery space. |
| `GET /events/:eventId/photos` | Returns `200` with the event's photos, oldest first. An empty gallery returns `[]`. |
| `GET /events/:eventId/photos/:photoId` | Returns `302` with an inline R2 preview link valid for 60 seconds. |
| `DELETE /events/:eventId/photos/:photoId` | Removes the photo from the gallery and returns `204`. The cleanup job retries deletion of unreferenced objects after a storage failure. |

Photo responses include `id`, `eventId`, `fileName`, `contentType`, `sizeBytes`, and `uploadedAt`. Invalid upload metadata returns `400`, inaccessible events and photos return `404`, closed upload windows or full galleries return `409`, and mismatched image bytes return `415`. A completion retry for a saved photo returns that photo while the organizer retains access. If R2 closed the session and the photo was never saved, the organizer can start a new upload.

## Private chat attachments

An `EventChatAttachment` belongs to one chat message. PostgreSQL stores the private object key, display file name, validated content type, size in bytes, and time R2 completed the upload. The parent message supplies the event and sender. Each upload request saves one file.

### R2 configuration

Use one private Standard bucket for chat attachments in each environment. Leave public access and public custom domains disabled. Give the backend Object Read & Write credentials scoped to that bucket. The backend uses the S3-compatible endpoint with region `auto`. [Cloudflare R2 authentication](https://developers.cloudflare.com/r2/api/tokens/) · [S3 API compatibility](https://developers.cloudflare.com/r2/api/s3/api/)

| Backend setting | Purpose |
| --- | --- |
| `R2_ENDPOINT` | Account's S3-compatible endpoint from Cloudflare |
| `R2_BUCKET` | Private chat attachment bucket |
| `R2_ACCESS_KEY_ID` | Access key scoped to that bucket |
| `R2_SECRET_ACCESS_KEY` | Secret access key stored in the backend environment |

Set the four values in the backend environment to enable attachment uploads, previews, and downloads. The chat attachment API returns `503` when storage is unconfigured. Planora generates object keys as `event-chat/<eventId>/<attachmentId>` using server-generated IDs. Chat responses expose the attachment ID and display metadata. The preview and download endpoints sign the object key only after checking access.

### Upload and access

The same flow handles regular images, MP4, WebM, PDFs, and view-once photos. Images can be up to 3,000,000 bytes. Videos and PDFs can be up to 10,000,000 bytes. View-once accepts JPEG, PNG, and WebP.

1. Send `POST /events/:eventId/messages/attachment-uploads` with the access cookie and JSON containing `fileName`, `contentType`, `sizeBytes`, and optional `viewOnce`. Planora checks access and returns `201` with `id`, `url`, `method`, `expiresAt`, and `uploadToken`.
2. Send the raw `File` as the body of a `PUT` to `url` within five minutes. The browser sets the signed `Content-Length` from the file. Read the `ETag` response header, including its quotes. The PUT uploads one part under a private R2 upload session. [Cloudflare multipart uploads](https://developers.cloudflare.com/r2/objects/upload-objects/#multipart-upload-details)
3. Send `POST /events/:eventId/messages/attachment-uploads/:id/completions` with the access cookie and JSON containing `uploadToken` and `etag`. The completion token lasts 15 minutes and is tied to the sender, event, and upload. Planora closes the R2 upload session, checks the stored file's size and actual type, and rechecks permission to post before saving and broadcasting the message. The response is `201` with the message `Location` and an `attachments` array. Attachment messages have empty `text` and appear in history and `chat:message`. A retry with the same valid token returns the saved message if it already exists and is still accessible.

In the R2 bucket's CORS policy, allow `PUT` from your frontend origins, allow the `Content-Type` request header, and expose the `ETag` response header. Keep any `GET` rules needed by your frontend. Keep automatic cleanup for incomplete multipart uploads enabled. The existing Planora cleanup handles completed objects without a saved message. [R2 CORS settings](https://developers.cloudflare.com/r2/buckets/cors/#use-cors-with-a-presigned-url) · [R2 incomplete upload cleanup](https://developers.cloudflare.com/r2/objects/upload-objects/#incomplete-upload-lifecycles)

### Preview and download

To preview a regular attachment, use `GET /events/:eventId/messages/:messageId/attachments/:attachmentId` with the access cookie. For the Download action, append `/download` to that path. Both routes check current event access and return `302` with a signed R2 link valid for **60 seconds from issuance** and `Cache-Control: no-store`. The preview requests inline display. The download uses the saved download filename. The browser gets the file directly from R2 using either link. [Cloudflare presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)

Use the stable Planora preview path to load an attachment or renew an expired link. Video playback depends on the browser supporting the file's codecs. If a video seek or retry uses an expired link, reload through Planora to get a fresh link. Socket.IO and message history carry the attachment ID, file name, type, size, and upload time.

Regular attachments stay available to current members after the chat closes or the sender leaves. If a link expires, a current member can request a fresh one. Planora denies new link requests from former members or for soft-deleted events. A link issued earlier may work for the rest of its 60-second lifetime. Link expiry leaves the file in R2.

Missing or malformed uploads return `400`, missing authentication returns `401`, and incomplete username setup returns `403`. Unavailable attachments and inaccessible chats return `404`. Uploading after the event ends returns `409`. Oversized files return `413` and unsupported file types return `415`. A storage failure returns `503`.

### File cleanup

PostgreSQL cascading deletes remove attachment metadata when the parent message is permanently deleted. The attachment cleanup job scans one page of the chat prefix every 10 minutes. It removes only objects at least one hour old whose keys have no attachment row. Files in the recycle bin stay available for restoration because their attachment rows still exist.

The same sweep removes completed uploads that never produced a chat message. R2 handles cleanup of abandoned upload sessions under the bucket's lifecycle policy.

### View-once photos

Set `viewOnce: true` when requesting a presigned upload for a JPEG, PNG, or WebP image up to 3 MB. After the upload is confirmed, the server returns `201` with a message `Location` and starts the 24-hour viewing window. Chat history and `chat:message` carry the attachment ID and `viewOnce: { expiresAt, status }`.

| Status | What to display |
| --- | --- |
| `SENT` | A sent placeholder for the sender |
| `AVAILABLE` | Open once for an original recipient with an unused opening |
| `OPENED` | Opened for a recipient who used their opening |
| `EXPIRED` | Expired after the deadline for a recipient with an unused opening |
| `UNAVAILABLE` | A placeholder for members who joined after the photo was sent |

Send `POST /events/:eventId/messages/:messageId/attachments/:attachmentId/openings` when the recipient taps **Open**. After checking current membership, Planora loads the private R2 object and rechecks membership and expiry before recording the opening. PostgreSQL accepts one record per recipient account for that photo. A successful request returns the image bytes with `200` and `Cache-Control: no-store`. An account that used its opening gets `409`, an eligible account past the deadline gets `410`, and an inaccessible photo returns `404`. View-once photos also return `404` from the regular preview and download routes.

Once the opening record commits, the account has used its opening even if the connection drops. A failed R2 read before the claim allows a retry. After the viewer successfully displays the photo, send `PUT /events/:eventId/messages/:messageId/attachments/:attachmentId/seen`. It returns the first saved `seenAt` on success and on retries. The sender's Message Info includes this timestamp.

The cleanup job deletes expired R2 objects and sets `objectDeletedAt` after deletion succeeds. The message, metadata, openings, and seen receipts stay in PostgreSQL. Access expires at the deadline, independent of the cleanup schedule.

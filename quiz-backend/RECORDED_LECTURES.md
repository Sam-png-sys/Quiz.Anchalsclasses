# Recorded lectures

## Cloudflare Stream setup

Set `VIDEO_PROVIDER=cloudflare_stream`, `CLOUDFLARE_STREAM_ACCOUNT_ID`, `CLOUDFLARE_STREAM_API_TOKEN`, and `CLOUDFLARE_STREAM_CUSTOMER_CODE` in the backend environment. The API token needs Stream read/write permission for the account. The customer code is the Cloudflare Stream playback subdomain code. Keep all values in the backend environment; do not add them to either client app. The `.env.example` values are documentation only.

The admin requests a one-time Cloudflare direct creator upload URL. The browser uploads the video bytes to Cloudflare with XHR progress reporting; the video never passes through FastAPI or MongoDB. A lecture document is created after that upload succeeds. Cloudflare playback tokens are minted on the authenticated lecture detail request and expire after one hour.

## API

All paths below are under the deployed `/api` prefix and require the existing Bearer JWT. Student endpoints accept authenticated users and return published lectures only. Admin endpoints additionally require the JWT `role=admin`.

| Method and path | Purpose |
| --- | --- |
| `GET /lectures/subjects` | Published subject list and lecture counts |
| `GET /lectures?subject_id=...` | Published lectures, optionally filtered by subject |
| `GET /lectures/{lecture_id}` | Published lecture details and one-hour signed playback URLs |
| `GET /lectures/{lecture_id}/progress` | Current student playback position |
| `POST /lectures/{lecture_id}/progress` | Save `{ "last_position": seconds, "completed": boolean }` |
| `GET /admin/lecture-catalog` | Existing course subjects and sub-subject chapters |
| `GET /admin/lectures` | Admin list including drafts |
| `POST /admin/lectures/upload` | Request direct Stream upload URL using `{ filename, content_type, file_size }` |
| `POST /admin/lectures` | Create lecture from `LectureInput` after upload |
| `PUT /admin/lectures/{id}` | Replace lecture metadata or video ID |
| `POST /admin/lectures/{id}/publish` | Set `{ "is_published": boolean }` |
| `DELETE /admin/lectures/{id}` | Delete Stream video, lecture and playback records |

Lecture documents are stored in `lectures` with title, description, existing course subject key/name, chapter key/name, thumbnail URL, Cloudflare Stream video ID/provider, optional duration, publication flag, and created/updated timestamps. Playback documents live in `lecture_progress`, unique by `{ student_id, lecture_id }`, with last position, completion state and update timestamp. Indexes are created at backend startup.

## Current catalog convention

Subjects are the subject objects already embedded in course documents; subject keys use `{course ObjectId}:{subject array index}`. Chapters map to the existing `subSubjects` string array. Add or edit the course catalog in the existing Course Management screen before creating lectures.

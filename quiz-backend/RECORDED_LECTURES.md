# Recorded lectures

## Vimeo videos

Admins add a Vimeo video ID or URL in Lecture Management. The backend stores its ID, optional unlisted-video privacy hash, and duration. Student lecture detail requests return a Vimeo player embed URL. Vimeo videos must allow embedding for playback in the app.

## API

All paths below are under the deployed `/api` prefix and require the existing Bearer JWT. Student endpoints accept authenticated users and return published lectures only. Admin endpoints additionally require the JWT `role=admin`.

| Method and path | Purpose |
| --- | --- |
| `GET /lectures/subjects` | Published subject list and lecture counts |
| `GET /lectures?subject_id=...` | Published lectures, optionally filtered by subject |
| `GET /lectures/{lecture_id}` | Published lecture details and Vimeo player embed URL |
| `GET /lectures/{lecture_id}/progress` | Current student playback position |
| `POST /lectures/{lecture_id}/progress` | Save `{ "last_position": seconds, "completed": boolean }` |
| `GET /admin/lecture-catalog` | Existing course subjects and sub-subject chapters |
| `GET /admin/lectures` | Admin list including drafts |
| `POST /admin/lectures` | Create a Vimeo lecture from `LectureInput` |
| `PUT /admin/lectures/{id}` | Replace lecture metadata or video ID |
| `POST /admin/lectures/{id}/publish` | Set `{ "is_published": boolean }` |
| `DELETE /admin/lectures/{id}` | Delete lecture and playback records |

Lecture documents are stored in `lectures` with title, description, course subject key/name, chapter key/name, thumbnail URL, Vimeo video ID, optional privacy hash and duration, publication flag, and created/updated timestamps. Playback records live in `lecture_progress`, unique by `{ student_id, lecture_id }`.

## Current catalog convention

Subjects are the subject objects already embedded in course documents; subject keys use `{course ObjectId}:{subject array index}`. Chapters map to the existing `subSubjects` string array. Add or edit the course catalog in the existing Course Management screen before creating lectures.

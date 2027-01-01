"""Recorded lecture APIs and Cloudflare Stream integration."""
import json
import os
import time
import urllib.error
import urllib.request
from datetime import datetime
from typing import Literal

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.config.database import lecture_collection, lecture_progress_collection, course_collection, users_collection
from app.dependencies.auth_dependency import admin_only, get_current_user

router = APIRouter(tags=["Recorded Lectures"])


class LectureInput(BaseModel):
    title: str = Field(min_length=1, max_length=180)
    description: str = Field(default="", max_length=5000)
    access_mode: Literal["selected_students", "all_students"] = "selected_students"
    allowed_student_ids: list[str] = Field(default_factory=list)
    course_id: str = Field(min_length=1)
    course_title: str = Field(min_length=1)
    subject_id: str = Field(min_length=1)
    subject_name: str = Field(min_length=1)
    chapter_id: str = Field(default="")
    chapter_name: str = Field(default="")
    thumbnail_url: str | None = None
    video_id: str = Field(min_length=1)
    video_provider: Literal["cloudflare_stream", "vimeo"] = "cloudflare_stream"
    vimeo_hash: str = ""
    duration: int | None = Field(default=None, ge=0)
    is_published: bool = False


class ProgressInput(BaseModel):
    last_position: int = Field(ge=0)
    completed: bool = False


def valid_id(value: str):
    if not ObjectId.is_valid(value):
        raise HTTPException(400, "Invalid lecture id")
    return ObjectId(value)


def serialize(doc):
    doc["_id"] = str(doc["_id"])
    for key in ("created_at", "updated_at"):
        if doc.get(key):
            doc[key] = doc[key].isoformat()
    return doc


def stream_request(path, method="GET", body=None):
    account = os.getenv("CLOUDFLARE_STREAM_ACCOUNT_ID")
    token = os.getenv("CLOUDFLARE_STREAM_API_TOKEN")
    if not account or not token:
        raise HTTPException(503, "Cloudflare Stream is not configured")
    req = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/accounts/{account}/stream{path}",
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method=method,
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            result = json.loads(response.read())
    except urllib.error.HTTPError as error:
        detail = error.read().decode(errors="replace")
        raise HTTPException(502, f"Video provider error: {detail[:500]}")
    except urllib.error.URLError as error:
        raise HTTPException(502, f"Video provider unavailable: {error.reason}")
    if not result.get("success"):
        raise HTTPException(502, "Video provider rejected the request")
    return result["result"]


def create_tus_upload_url(file_size: int, filename: str):
    account = os.getenv("CLOUDFLARE_STREAM_ACCOUNT_ID")
    token = os.getenv("CLOUDFLARE_STREAM_API_TOKEN")
    if not account or not token:
        raise HTTPException(503, "Cloudflare Stream is not configured")
    import base64
    name = base64.b64encode(filename.encode()).decode()
    duration = base64.b64encode(b"21600").decode()
    private = base64.b64encode(b"true").decode()
    req = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/accounts/{account}/stream?direct_user=true",
        headers={"Authorization": f"Bearer {token}", "Tus-Resumable": "1.0.0", "Upload-Length": str(file_size), "Upload-Metadata": f"name {name},maxdurationseconds {duration},requiresignedurls {private}"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            url = response.headers.get("Location")
            video_id = response.headers.get("stream-media-id")
    except urllib.error.HTTPError as error:
        detail = error.read().decode(errors="replace")
        raise HTTPException(502, f"Video provider error: {detail[:500]}")
    except urllib.error.URLError as error:
        raise HTTPException(502, f"Video provider unavailable: {error.reason}")
    if not url or not video_id:
        raise HTTPException(502, "Video provider did not return a resumable upload URL")
    return url, video_id


def student_lecture_filter(user=None):
    query = {"is_published": True}
    if not user or user.get("role") != "student":
        return query
    user_id = user.get("user_id")
    student = users_collection.find_one({"_id": ObjectId(user_id)}) if ObjectId.is_valid(user_id or "") else None
    allowed_courses = (student or {}).get("allowedCourses", [])
    allowed = list(course_collection.find({"title": {"$in": allowed_courses}}, {"_id": 1}))
    course_ids = [str(item["_id"]) for item in allowed]
    legacy_subject_ids = [
        {"subject_id": {"$regex": f"^{course_id}:"}}
        for course_id in course_ids
    ]
    course_conditions = [{"course_id": {"$in": course_ids}}, {"course_title": {"$in": allowed_courses}}]
    course_conditions.extend(legacy_subject_ids)
    legacy_access = {"access_mode": {"$exists": False}}
    if allowed_courses:
        legacy_access["$or"] = course_conditions
    return {"$and": [query, {"$or": [
        {"access_mode": "selected_students", "allowed_student_ids": user_id},
        {"access_mode": "all_students"},
        legacy_access,
    ]}]}


def verify_stream_video(video_id: str):
    video = stream_request(f"/{video_id}")
    if video.get("uid") != video_id:
        raise HTTPException(400, "Video ID was not found in the configured Stream account")
    return video


def normalize_vimeo_id(value: str):
    value = value.strip()
    match = __import__("re").search(r"(?:vimeo\.com/(?:video/)?|player\.vimeo\.com/video/)?(\d+)(?:/([A-Za-z0-9]+))?(?:\?h=([A-Za-z0-9]+))?", value)
    if not match:
        raise HTTPException(400, "Enter a valid Vimeo video ID or Vimeo URL")
    return match.group(1), match.group(3) or match.group(2)


def validate_catalog_selection(data: LectureInput):
    if data.access_mode == "selected_students" and not data.allowed_student_ids:
        raise HTTPException(400, "Choose at least one student or allow all students")
    if data.allowed_student_ids:
        student_ids = [ObjectId(value) for value in data.allowed_student_ids if ObjectId.is_valid(value)]
        if len(student_ids) != len(data.allowed_student_ids) or users_collection.count_documents({"_id": {"$in": student_ids}, "role": "student"}) != len(student_ids):
            raise HTTPException(400, "Choose valid student accounts")
    subject = next((item for item in lecture_catalog({}) if item["id"] == data.subject_id), None)
    if not subject or data.subject_name != subject["name"]:
        raise HTTPException(400, "Choose a subject from the course catalog")
    if subject["course_id"] != data.course_id or subject["course"] != data.course_title:
        raise HTTPException(400, "Choose a subject from the selected course")
    chapter = next((item for item in subject["chapters"] if item["id"] == data.chapter_id), None) if data.chapter_id else None
    if data.chapter_id and (not chapter or data.chapter_name != chapter["name"]):
        raise HTTPException(400, "Choose a chapter from the subject catalog")


@router.get("/lectures/subjects")
def lecture_subjects(user=Depends(get_current_user)):
    rows = lecture_collection.find(student_lecture_filter(user), {"course_id": 1, "course_title": 1, "subject_id": 1, "thumbnail_url": 1})
    grouped = {}
    for row in rows:
        course_id = row.get("course_id") or str(row.get("subject_id", "")).split(":", 1)[0]
        if not course_id:
            continue
        course = course_collection.find_one({"_id": ObjectId(course_id)}) if ObjectId.is_valid(course_id) else None
        title = row.get("course_title") or (course or {}).get("title") or "Course"
        group = grouped.setdefault(course_id, {"id": course_id, "name": title, "lecture_count": 0, "thumbnail_url": row.get("thumbnail_url")})
        group["lecture_count"] += 1
        if not group.get("thumbnail_url") and row.get("thumbnail_url"):
            group["thumbnail_url"] = row["thumbnail_url"]
    return sorted(grouped.values(), key=lambda item: item["name"].lower())


@router.get("/lectures")
def list_lectures(course_id: str | None = None, subject_id: str | None = None, user=Depends(get_current_user)):
    query = student_lecture_filter(user)
    if course_id:
        query.setdefault("$and", []).append({"$or": [{"course_id": course_id}, {"subject_id": {"$regex": f"^{course_id}:"}}]})
    if subject_id:
        query["subject_id"] = subject_id
    return [serialize(item) for item in lecture_collection.find(query).sort([("subject_name", 1), ("chapter_name", 1), ("created_at", -1)])]


@router.get("/lectures/{lecture_id}")
def get_lecture(lecture_id: str, user=Depends(get_current_user)):
    doc = lecture_collection.find_one({"_id": valid_id(lecture_id), **student_lecture_filter(user)})
    if not doc:
        raise HTTPException(404, "Lecture not found")
    customer = os.getenv("CLOUDFLARE_STREAM_CUSTOMER_CODE")
    if not customer:
        raise HTTPException(503, "Cloudflare Stream playback is not configured")
    result = serialize(doc)
    if doc.get("video_provider") == "vimeo":
        video_id, privacy_hash = normalize_vimeo_id(doc["video_id"])
        privacy_hash = privacy_hash or doc.get("vimeo_hash") or ""
        result["embed_url"] = f"https://player.vimeo.com/video/{video_id}" + (f"?h={privacy_hash}" if privacy_hash else "")
        result["playback_url"] = result["embed_url"]
        result["processing_status"] = "ready"
        return result
    video_info = verify_stream_video(doc["video_id"])
    result["processing_status"] = "ready" if video_info.get("readyToStream") else (video_info.get("status", {}).get("state") or "processing")
    if not video_info.get("readyToStream"):
        result["playback_url"] = None
        result["embed_url"] = None
        return result
    signed = stream_request(f"/{doc['video_id']}/token", "POST", {"exp": int(time.time()) + 3600})
    token = signed.get("token") if isinstance(signed, dict) else signed
    if not token:
        raise HTTPException(502, "Video provider did not return a playback token")
    result["playback_url"] = f"https://customer-{customer}.cloudflarestream.com/{token}/manifest/video.m3u8"
    result["embed_url"] = f"https://customer-{customer}.cloudflarestream.com/{token}/iframe"
    return result


@router.post("/lectures/{lecture_id}/progress")
def save_progress(lecture_id: str, data: ProgressInput, user=Depends(get_current_user)):
    doc_id = valid_id(lecture_id)
    if not lecture_collection.find_one({"_id": doc_id, **student_lecture_filter(user)}):
        raise HTTPException(404, "Lecture not found")
    student_id = user.get("user_id")
    if not student_id:
        raise HTTPException(401, "Invalid token")
    update = {"last_position": data.last_position, "completed": data.completed, "updated_at": datetime.utcnow()}
    lecture_progress_collection.update_one({"student_id": student_id, "lecture_id": str(doc_id)}, {"$set": update, "$setOnInsert": {"student_id": student_id, "lecture_id": str(doc_id)}}, upsert=True)
    return {"message": "Progress saved"}


@router.get("/lectures/{lecture_id}/progress")
def get_progress(lecture_id: str, user=Depends(get_current_user)):
    doc_id = valid_id(lecture_id)
    if not lecture_collection.find_one({"_id": doc_id, **student_lecture_filter(user)}):
        raise HTTPException(404, "Lecture not found")
    progress = lecture_progress_collection.find_one({"student_id": user.get("user_id"), "lecture_id": str(doc_id)}, {"_id": 0})
    return progress or {"last_position": 0, "completed": False}


@router.get("/admin/lectures")
def admin_lectures(user=Depends(admin_only)):
    return [serialize(item) for item in lecture_collection.find().sort("updated_at", -1)]


@router.get("/admin/lecture-catalog")
def lecture_catalog(user=Depends(admin_only)):
    courses = list(course_collection.find({}, {"title": 1, "subjects": 1}))
    catalog = []
    for course in courses:
        for index, subject in enumerate(course.get("subjects", [])):
            name = subject.get("name", "") if isinstance(subject, dict) else str(subject)
            if name:
                sid = f"{course['_id']}:{index}"
                subs = subject.get("subSubjects", []) if isinstance(subject, dict) else []
                catalog.append({"id": sid, "name": name, "course_id": str(course["_id"]), "course": course.get("title", ""), "chapters": [{"id": str(ch), "name": str(ch)} for ch in subs]})
    return catalog


@router.post("/admin/lectures/upload")
def create_upload_url(data: dict, user=Depends(admin_only)):
    try:
        size = int(data.get("file_size", 0))
    except (TypeError, ValueError):
        raise HTTPException(400, "Invalid file size")
    if size <= 0 or size > 30 * 1024 * 1024 * 1024:
        raise HTTPException(400, "Video size must be between 1 byte and 30 GB")
    if data.get("content_type") not in ("video/mp4", "video/quicktime", "video/webm", "video/x-matroska"):
        raise HTTPException(400, "Unsupported video type")
    filename = str(data.get("filename", "lecture"))[:180]
    if size > 200 * 1024 * 1024:
        upload_url, video_id = create_tus_upload_url(size, filename)
        return {"upload_url": upload_url, "video_id": video_id, "upload_protocol": "tus"}
    result = stream_request("?direct_user=true", "POST", {"maxDurationSeconds": 21600, "requireSignedURLs": True, "meta": {"name": filename}})
    return {"upload_url": result["uploadURL"], "video_id": result["uid"], "upload_protocol": "multipart"}


@router.post("/admin/lectures")
def create_lecture(data: LectureInput, user=Depends(admin_only)):
    validate_catalog_selection(data)
    video_id = data.video_id
    duration = data.duration
    if data.video_provider == "vimeo":
        video_id, privacy_hash = normalize_vimeo_id(data.video_id)
        privacy_hash = privacy_hash or data.vimeo_hash
    else:
        video = verify_stream_video(data.video_id)
        duration = duration or (round(video.get("duration")) if video.get("duration") else None)
    now = datetime.utcnow()
    doc = {**data.model_dump(), "video_id": video_id, "vimeo_hash": privacy_hash if data.video_provider == "vimeo" else "", "duration": duration, "created_at": now, "updated_at": now, "created_by": user.get("user_id")}
    result = lecture_collection.insert_one(doc)
    return {"lecture_id": str(result.inserted_id)}


@router.put("/admin/lectures/{lecture_id}")
def update_lecture(lecture_id: str, data: LectureInput, user=Depends(admin_only)):
    doc_id = valid_id(lecture_id)
    current = lecture_collection.find_one({"_id": doc_id})
    if not current:
        raise HTTPException(404, "Lecture not found")
    validate_catalog_selection(data)
    video_id = data.video_id
    duration = data.duration
    if data.video_provider == "vimeo":
        video_id, privacy_hash = normalize_vimeo_id(data.video_id)
        privacy_hash = privacy_hash or data.vimeo_hash
    else:
        video = verify_stream_video(data.video_id)
        duration = duration or (round(video.get("duration")) if video.get("duration") else None)
    lecture_collection.update_one({"_id": doc_id}, {"$set": {**data.model_dump(), "video_id": video_id, "vimeo_hash": privacy_hash if data.video_provider == "vimeo" else "", "duration": duration, "updated_at": datetime.utcnow()}})
    if current.get("video_provider") == "cloudflare_stream" and (current.get("video_id") != video_id or data.video_provider != "cloudflare_stream"):
        try:
            stream_request(f"/{current['video_id']}", "DELETE")
        except HTTPException:
            # Metadata is already updated; retain the new lecture if old media cleanup fails.
            pass
    return {"message": "Lecture updated"}


@router.post("/admin/lectures/{lecture_id}/publish")
def publish_lecture(lecture_id: str, data: dict, user=Depends(admin_only)):
    result = lecture_collection.update_one({"_id": valid_id(lecture_id)}, {"$set": {"is_published": bool(data.get("is_published")), "updated_at": datetime.utcnow()}})
    if not result.matched_count:
        raise HTTPException(404, "Lecture not found")
    return {"message": "Publication status updated"}


@router.delete("/admin/lectures/{lecture_id}")
def delete_lecture(lecture_id: str, user=Depends(admin_only)):
    doc_id = valid_id(lecture_id)
    lecture = lecture_collection.find_one({"_id": doc_id})
    if not lecture:
        raise HTTPException(404, "Lecture not found")
    if lecture.get("video_provider", "cloudflare_stream") == "cloudflare_stream":
        stream_request(f"/{lecture['video_id']}", "DELETE")
    lecture_collection.delete_one({"_id": doc_id})
    lecture_progress_collection.delete_many({"lecture_id": str(doc_id)})
    return {"message": "Lecture deleted", "video_id": lecture.get("video_id")}

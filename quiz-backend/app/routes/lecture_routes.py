"""Recorded lecture APIs and Cloudflare Stream integration."""
import json
import os
import time
import urllib.error
import urllib.request
from datetime import datetime

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.config.database import lecture_collection, lecture_progress_collection, course_collection
from app.dependencies.auth_dependency import admin_only, get_current_user

router = APIRouter(tags=["Recorded Lectures"])


class LectureInput(BaseModel):
    title: str = Field(min_length=1, max_length=180)
    description: str = Field(default="", max_length=5000)
    subject_id: str = Field(min_length=1)
    subject_name: str = Field(min_length=1)
    chapter_id: str = Field(default="")
    chapter_name: str = Field(default="")
    thumbnail_url: str | None = None
    video_id: str = Field(min_length=1)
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


def student_lecture_filter():
    return {"is_published": True}


def verify_stream_video(video_id: str):
    video = stream_request(f"/{video_id}")
    if video.get("uid") != video_id:
        raise HTTPException(400, "Video ID was not found in the configured Stream account")
    return video


def validate_catalog_selection(data: LectureInput):
    subject = next((item for item in lecture_catalog({}) if item["id"] == data.subject_id), None)
    if not subject or data.subject_name != subject["name"]:
        raise HTTPException(400, "Choose a subject from the course catalog")
    chapter = next((item for item in subject["chapters"] if item["id"] == data.chapter_id), None) if data.chapter_id else None
    if data.chapter_id and (not chapter or data.chapter_name != chapter["name"]):
        raise HTTPException(400, "Choose a chapter from the subject catalog")


@router.get("/lectures/subjects")
def lecture_subjects(user=Depends(get_current_user)):
    pipeline = [{"$match": student_lecture_filter()}, {"$group": {"_id": {"subject_id": "$subject_id", "subject_name": "$subject_name"}, "count": {"$sum": 1}, "thumbnail_url": {"$first": "$thumbnail_url"}}}, {"$sort": {"_id.subject_name": 1}}]
    return [{"id": row["_id"]["subject_id"], "name": row["_id"]["subject_name"], "lecture_count": row["count"], "thumbnail_url": row.get("thumbnail_url")} for row in lecture_collection.aggregate(pipeline)]


@router.get("/lectures")
def list_lectures(subject_id: str | None = None, user=Depends(get_current_user)):
    query = student_lecture_filter()
    if subject_id:
        query["subject_id"] = subject_id
    return [serialize(item) for item in lecture_collection.find(query).sort([("subject_name", 1), ("chapter_name", 1), ("created_at", -1)])]


@router.get("/lectures/{lecture_id}")
def get_lecture(lecture_id: str, user=Depends(get_current_user)):
    doc = lecture_collection.find_one({"_id": valid_id(lecture_id), **student_lecture_filter()})
    if not doc:
        raise HTTPException(404, "Lecture not found")
    customer = os.getenv("CLOUDFLARE_STREAM_CUSTOMER_CODE")
    if not customer:
        raise HTTPException(503, "Cloudflare Stream playback is not configured")
    video_info = verify_stream_video(doc["video_id"])
    result = serialize(doc)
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
    if not lecture_collection.find_one({"_id": doc_id, **student_lecture_filter()}):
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
    if not lecture_collection.find_one({"_id": doc_id, **student_lecture_filter()}):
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
                catalog.append({"id": sid, "name": name, "course": course.get("title", ""), "chapters": [{"id": str(ch), "name": str(ch)} for ch in subs]})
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
    video = verify_stream_video(data.video_id)
    now = datetime.utcnow()
    doc = {**data.model_dump(), "duration": data.duration or (round(video.get("duration")) if video.get("duration") else None), "video_provider": "cloudflare_stream", "created_at": now, "updated_at": now, "created_by": user.get("user_id")}
    result = lecture_collection.insert_one(doc)
    return {"lecture_id": str(result.inserted_id)}


@router.put("/admin/lectures/{lecture_id}")
def update_lecture(lecture_id: str, data: LectureInput, user=Depends(admin_only)):
    doc_id = valid_id(lecture_id)
    current = lecture_collection.find_one({"_id": doc_id})
    if not current:
        raise HTTPException(404, "Lecture not found")
    validate_catalog_selection(data)
    video = verify_stream_video(data.video_id)
    duration = data.duration or (round(video.get("duration")) if video.get("duration") else None)
    lecture_collection.update_one({"_id": doc_id}, {"$set": {**data.model_dump(), "duration": duration, "updated_at": datetime.utcnow()}})
    if current.get("video_id") != data.video_id:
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
    if lecture.get("video_provider") == "cloudflare_stream":
        stream_request(f"/{lecture['video_id']}", "DELETE")
    lecture_collection.delete_one({"_id": doc_id})
    lecture_progress_collection.delete_many({"lecture_id": str(doc_id)})
    return {"message": "Lecture deleted", "video_id": lecture.get("video_id")}
